import React, { useState } from 'react';
import {
  Hexagon,
  Lock,
  User,
  Eye,
  EyeOff,
  Loader2,
  AlertCircle,
  ShieldCheck,
  LogIn,
  KeyRound,
  ArrowLeft,
  UserCheck
} from 'lucide-react';
import {
  GoogleAuthProvider,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut
} from 'firebase/auth';
import { auth } from '../firebase';
import { AppUserSession } from '../types';
import {
  enrollOwnerSuperAdmin,
  resolveLoginIdentifier,
  verifyServerSession
} from '../services/firestoreService';

interface LoginViewProps {
  isFirebaseConnected: boolean;
  authNotice?: string | null;
  onAuthFlowChange?: (busy: boolean) => void;
  onLoginSuccess: (session: AppUserSession, notice?: string) => Promise<void> | void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  isFirebaseConnected,
  authNotice,
  onAuthFlowChange,
  onLoginSuccess
}) => {
  const [mode, setMode] = useState<'login' | 'enroll_owner'>('login');

  // Login state
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // One-time owner enrollment state (no credentials ever prefilled/hardcoded)
  const [enrollUsername, setEnrollUsername] = useState('');
  const [enrollFullName, setEnrollFullName] = useState('');
  const [enrollPassword, setEnrollPassword] = useState('');
  const [showEnrollPassword, setShowEnrollPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanIdentifier = identifier.trim();
    if (!cleanIdentifier || !password) {
      setErrorMsg('Masukkan username atau email dan password Anda.');
      return;
    }

    setIsSubmitting(true);
    onAuthFlowChange?.(true);
    try {
      let loginEmail = cleanIdentifier.includes('@') ? cleanIdentifier.toLowerCase() : '';
      if (!loginEmail) {
        const resolved = await resolveLoginIdentifier(cleanIdentifier);
        if (!resolved.email) {
          setErrorMsg('Username/email atau password tidak sesuai.');
          return;
        }
        loginEmail = resolved.email;
      }

      await signInWithEmailAndPassword(auth, loginEmail, password);

      const session = await verifyServerSession(true);
      if (!session || !session.isActive) {
        await signOut(auth).catch(() => undefined);
        setErrorMsg('Akun tidak memiliki akses aktif. Hubungi Super Admin.');
        return;
      }

      await onLoginSuccess(session);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      const message = err instanceof Error ? err.message : '';

      if (code === 'auth/too-many-requests' || /terlalu banyak/i.test(message)) {
        setErrorMsg('Terlalu banyak percobaan login. Silakan tunggu beberapa saat.');
      } else if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'domain ini';
        setErrorMsg(
          `Domain "${host}" belum diizinkan di Firebase Authentication. Tambahkan domain tersebut di Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else if (code === 'auth/operation-not-allowed') {
        setErrorMsg(
          'Login Email/Password belum diaktifkan di Firebase Console. Silakan aktifkan provider Email/Password atau gunakan tombol Masuk dengan Google.'
        );
      } else if (
        code.startsWith('auth/') ||
        /tidak sesuai|tidak valid|invalid/i.test(message)
      ) {
        setErrorMsg('Username/email atau password tidak sesuai.');
      } else if (message) {
        setErrorMsg(message);
      } else {
        setErrorMsg('Gagal memverifikasi akun. Silakan coba lagi.');
      }
      await signOut(auth).catch(() => undefined);
    } finally {
      onAuthFlowChange?.(false);
      setIsSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setIsGoogleSubmitting(true);
    onAuthFlowChange?.(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);

      const session = await verifyServerSession(true);
      if (!session || !session.isActive) {
        await signOut(auth).catch(() => undefined);
        setErrorMsg(
          'Akun Google Anda belum terdaftar sebagai anggota aktif. Jika ini pertama kali Anda mengaktifkan aplikasi sebagai pemilik proyek, gunakan menu "Aktivasi Pertama Kali Super Admin" di bawah.'
        );
        return;
      }

      await onLoginSuccess(session);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      const status =
        typeof err === 'object' && err !== null && 'status' in err
          ? Number((err as { status?: unknown }).status)
          : 0;
      const message = err instanceof Error ? err.message : '';

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Jendela login Google ditutup sebelum selesai.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg('Popup login Google diblokir oleh browser. Izinkan popup lalu coba lagi.');
      } else if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'domain ini';
        setErrorMsg(
          `Domain "${host}" belum terdaftar di Firebase Authentication. Tambahkan "${host}" pada Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else if (status === 403 || code === 'membership_inactive_or_missing') {
        setErrorMsg(
          'Akun Google ini belum terdaftar sebagai anggota aktif. Jika Anda pemilik proyek yang baru pertama kali setup, klik "Aktivasi Pertama Kali Super Admin" di bawah.'
        );
      } else if (message) {
        setErrorMsg(message);
      } else {
        setErrorMsg('Gagal masuk menggunakan akun Google.');
      }
      await signOut(auth).catch(() => undefined);
    } finally {
      onAuthFlowChange?.(false);
      setIsGoogleSubmitting(false);
    }
  };

  const handleOwnerEnrollSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanUsername = enrollUsername.trim();
    const cleanFullName = enrollFullName.trim();
    if (!cleanUsername || !cleanFullName) {
      setErrorMsg('Username dan nama lengkap wajib diisi.');
      return;
    }
    if (enrollPassword && enrollPassword.length < 8) {
      setErrorMsg('Password minimal 8 karakter.');
      return;
    }

    setIsSubmitting(true);
    onAuthFlowChange?.(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);

      const res = await enrollOwnerSuperAdmin({
        username: cleanUsername,
        fullName: cleanFullName,
        password: enrollPassword || undefined
      });

      const notice = res.warning
        ? res.warning
        : res.passwordLinked
          ? `Super Admin "${res.session.username}" berhasil diaktifkan! Anda kini dapat login dengan username + password atau Google.`
          : `Super Admin "${res.session.username}" berhasil diaktifkan via Google Sign-In.`;

      await onLoginSuccess(res.session, notice);
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      const message = err instanceof Error ? err.message : '';

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Verifikasi Google dibatalkan sebelum selesai.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg('Popup verifikasi Google diblokir oleh browser. Izinkan popup lalu coba lagi.');
      } else if (code === 'auth/unauthorized-domain') {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'domain ini';
        setErrorMsg(
          `Domain "${host}" belum terdaftar di Firebase Authentication. Tambahkan "${host}" pada Firebase Console -> Authentication -> Settings -> Authorized domains.`
        );
      } else if (message) {
        setErrorMsg(message);
      } else {
        setErrorMsg('Gagal mengaktifkan Super Admin awal.');
      }
      await signOut(auth).catch(() => undefined);
    } finally {
      onAuthFlowChange?.(false);
      setIsSubmitting(false);
    }
  };

  const busy = isSubmitting || isGoogleSubmitting;

  return (
    <div className="min-h-screen bg-[#f4f6f8] flex items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-4xl bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden grid grid-cols-1 md:grid-cols-12">
        {/* Left Brand Panel */}
        <div className="md:col-span-5 bg-gradient-to-br from-[#005b64] via-[#004f57] to-[#003b42] text-white p-8 flex flex-col justify-between relative overflow-hidden">
          <div className="absolute -top-16 -right-16 w-48 h-48 rounded-full bg-white/5 pointer-events-none" />
          <div className="absolute -bottom-20 -left-16 w-56 h-56 rounded-full bg-[#f39c12]/15 pointer-events-none" />

          <div className="relative z-10">
            <div className="flex items-center gap-2.5 mb-8">
              <div className="w-10 h-10 rounded-lg bg-white text-[#005b64] flex items-center justify-center shadow-sm">
                <Hexagon className="w-7 h-7 stroke-[2.5]" />
              </div>
              <div className="flex flex-col leading-none">
                <span className="text-2xl font-black tracking-tight font-mono">
                  IDH<span className="text-teal-200">.ID</span>
                </span>
                <span className="text-[10px] text-teal-100/90 uppercase tracking-wider mt-1 font-semibold">
                  Delta Bali • Cek Order
                </span>
              </div>
            </div>

            <h1 className="text-2xl font-extrabold tracking-tight leading-snug mb-3">
              Portal Kontrol Transaksi &amp; Data Closing IDH
            </h1>
            <p className="text-xs text-teal-100/90 leading-relaxed">
              Kelola pengecekan Order PO, Retur &amp; Tukar, Data Closing akumulatif dengan Pivot Excel, serta tindak lanjut WhatsApp dalam satu sistem terintegrasi.
            </p>
          </div>

          <div className="relative z-10 mt-8 pt-5 border-t border-white/15 space-y-2">
            <div className="flex items-center gap-2 text-xs text-teal-100">
              <ShieldCheck className="w-4 h-4 text-[#f39c12] shrink-0" />
              <span>Autentikasi Firebase Auth &amp; otorisasi server terverifikasi</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-teal-200/80">
              <span
                className={`w-2 h-2 rounded-full ${
                  isFirebaseConnected ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              <span>
                {isFirebaseConnected
                  ? 'Layanan autentikasi siap digunakan'
                  : 'Menunggu verifikasi koneksi server'}
              </span>
            </div>
          </div>
        </div>

        {/* Right Form Panel */}
        <div className="md:col-span-7 p-7 sm:p-10 flex flex-col justify-center">
          {mode === 'login' ? (
            <>
              <div className="mb-6">
                <h2 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
                  Masuk ke Aplikasi
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  Masukkan username atau email terdaftar beserta password akun IDH Anda.
                </p>
              </div>

              {authNotice && !errorMsg && (
                <div className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>{authNotice}</span>
                </div>
              )}

              {errorMsg && (
                <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <div>
                  <label
                    htmlFor="login-username"
                    className="block text-xs font-bold text-slate-700 mb-1.5"
                  >
                    Username atau Email
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-username"
                      type="text"
                      autoComplete="username"
                      autoFocus
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="cth: teguh atau nama@perusahaan.id"
                      disabled={busy}
                      className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#005b64]/30 focus:border-[#005b64] disabled:bg-slate-50 transition-all"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-bold text-slate-700 mb-1.5"
                  >
                    Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                    <input
                      id="login-password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Masukkan password"
                      disabled={busy}
                      className="w-full pl-10 pr-11 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#005b64]/30 focus:border-[#005b64] disabled:bg-slate-50 transition-all"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                      aria-label={showPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full mt-2 py-2.5 px-4 rounded-xl bg-[#005b64] hover:bg-[#00474f] active:scale-[0.99] text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition-all disabled:opacity-60 disabled:pointer-events-none"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Memverifikasi Akun...</span>
                    </>
                  ) : (
                    <>
                      <LogIn className="w-4 h-4" />
                      <span>Masuk ke Sistem</span>
                    </>
                  )}
                </button>
              </form>

              <div className="my-5 flex items-center gap-3">
                <div className="h-px flex-1 bg-slate-200" />
                <span className="text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                  atau
                </span>
                <div className="h-px flex-1 bg-slate-200" />
              </div>

              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={busy}
                className="w-full py-2.5 px-4 rounded-xl bg-white hover:bg-slate-50 border border-slate-300 text-slate-700 font-bold text-sm flex items-center justify-center gap-2.5 transition-all disabled:opacity-60 disabled:pointer-events-none"
              >
                {isGoogleSubmitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin text-[#005b64]" />
                    <span>Menghubungkan Google...</span>
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
                      />
                    </svg>
                    <span>Masuk dengan Google</span>
                  </>
                )}
              </button>

              <div className="mt-6 pt-4 border-t border-slate-100 flex flex-col items-center gap-2 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setMode('enroll_owner');
                  }}
                  disabled={busy}
                  className="text-xs font-bold text-[#005b64] hover:text-[#004148] inline-flex items-center gap-1.5 transition-colors"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Aktivasi Pertama Kali Super Admin (Pemilik Proyek)</span>
                </button>
                <p className="text-[11px] text-slate-400">
                  Belum memiliki akun atau perlu reset akses? Hubungi <strong className="text-slate-600">Super Admin</strong> Delta Group Bali.
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="mb-5">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setMode('login');
                  }}
                  disabled={busy}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-500 hover:text-slate-800 mb-3"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Kembali ke Halaman Login</span>
                </button>
                <h2 className="text-xl font-black text-slate-800 tracking-tight">
                  Aktivasi Super Admin Awal
                </h2>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  Hanya berlaku <strong>satu kali</strong> sebelum ada Super Admin aktif. Anda akan diminta memverifikasi akun Google pemilik proyek untuk mengikat username &amp; password secara aman di Firebase Auth.
                </p>
              </div>

              {errorMsg && (
                <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <form onSubmit={handleOwnerEnrollSubmit} className="space-y-3.5">
                <div>
                  <label
                    htmlFor="enroll-username"
                    className="block text-xs font-bold text-slate-700 mb-1"
                  >
                    Username Login
                  </label>
                  <input
                    id="enroll-username"
                    type="text"
                    value={enrollUsername}
                    onChange={(e) => setEnrollUsername(e.target.value)}
                    placeholder="cth: teguh"
                    disabled={busy}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#005b64]/30 focus:border-[#005b64]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="enroll-fullname"
                    className="block text-xs font-bold text-slate-700 mb-1"
                  >
                    Nama Lengkap
                  </label>
                  <input
                    id="enroll-fullname"
                    type="text"
                    value={enrollFullName}
                    onChange={(e) => setEnrollFullName(e.target.value)}
                    placeholder="cth: Teguh Supriyadi"
                    disabled={busy}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#005b64]/30 focus:border-[#005b64]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="enroll-password"
                    className="block text-xs font-bold text-slate-700 mb-1"
                  >
                    Password Login (min. 8 karakter)
                  </label>
                  <div className="relative">
                    <input
                      id="enroll-password"
                      type={showEnrollPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={enrollPassword}
                      onChange={(e) => setEnrollPassword(e.target.value)}
                      placeholder="Buat password kuat untuk login username"
                      disabled={busy}
                      className="w-full pl-3.5 pr-11 py-2.5 rounded-xl border border-slate-300 text-sm text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#005b64]/30 focus:border-[#005b64]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowEnrollPassword((prev) => !prev)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 p-1"
                      aria-label={showEnrollPassword ? 'Sembunyikan password' : 'Tampilkan password'}
                    >
                      {showEnrollPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">
                    Demi keamanan data, sangat disarankan menggunakan password baru yang unik dan tidak pernah ditulis di kode atau chat.
                  </p>
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full mt-2 py-2.5 px-4 rounded-xl bg-[#005b64] hover:bg-[#00474f] text-white font-bold text-sm shadow-md flex items-center justify-center gap-2 transition-all disabled:opacity-60 disabled:pointer-events-none"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Memverifikasi &amp; Mengaktifkan...</span>
                    </>
                  ) : (
                    <>
                      <UserCheck className="w-4 h-4" />
                      <span>Verifikasi Google &amp; Aktifkan Super Admin</span>
                    </>
                  )}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
