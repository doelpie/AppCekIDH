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
  LogIn
} from 'lucide-react';
import { signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth } from '../firebase';
import { AppUserSession } from '../types';
import { resolveLoginIdentifier, verifyServerSession } from '../services/firestoreService';

interface LoginViewProps {
  isFirebaseConnected: boolean;
  authNotice?: string | null;
  onLoginSuccess: (session: AppUserSession) => Promise<void> | void;
}

export const LoginView: React.FC<LoginViewProps> = ({
  isFirebaseConnected,
  authNotice,
  onLoginSuccess
}) => {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanIdentifier = identifier.trim();
    if (!cleanIdentifier || !password) {
      setErrorMsg('Masukkan username atau email dan password Anda.');
      return;
    }

    setIsSubmitting(true);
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
      setIsSubmitting(false);
    }
  };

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

        {/* Right Login Form Panel */}
        <div className="md:col-span-7 p-7 sm:p-10 flex flex-col justify-center">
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

          <form onSubmit={handleSubmit} className="space-y-4">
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
                  placeholder="cth: budi.admin atau budi@perusahaan.id"
                  disabled={isSubmitting}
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
                  disabled={isSubmitting}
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
              disabled={isSubmitting}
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

          <p className="mt-6 text-[11px] text-slate-400 text-center">
            Belum memiliki akun atau perlu reset akses? Hubungi <strong className="text-slate-600">Super Admin</strong> Delta Group Bali.
          </p>
        </div>
      </div>
    </div>
  );
};
