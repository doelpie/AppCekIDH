import React, { useMemo, useState } from 'react';
import {
  Users,
  UserPlus,
  Search,
  Shield,
  ShieldCheck,
  Edit3,
  Trash2,
  KeyRound,
  CheckCircle2,
  XCircle,
  X,
  Eye,
  EyeOff,
  Loader2,
  AlertCircle,
  Lock,
  RefreshCw
} from 'lucide-react';
import {
  AppUserRecord,
  AppUserSession,
  MenuPermissionKey,
  UserRole
} from '../types';
import {
  ALL_MENU_KEYS,
  MENU_LABELS,
  ROLE_DEFAULT_MENUS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  ROLE_ORDER,
  normalizeUsername,
  validatePassword,
  validateUsername
} from '../utils/authUtils';
import {
  CreateUserPayload,
  UpdateUserPayload
} from '../services/firestoreService';

interface UsersManagementViewProps {
  users: AppUserRecord[];
  currentUser: AppUserSession;
  onCreateUser: (payload: CreateUserPayload) => Promise<void>;
  onUpdateUser: (uid: string, payload: UpdateUserPayload) => Promise<void>;
  onDeleteUser: (uid: string) => Promise<void>;
  onRefreshUsers?: () => Promise<void>;
  onShowToast: (msg: string) => void;
}

const ROLE_BADGE_CLASSES: Record<UserRole, string> = {
  super_admin: 'bg-teal-900 text-amber-300 border-teal-800',
  admin: 'bg-teal-50 text-[#005b64] border-teal-200',
  operator: 'bg-amber-50 text-amber-800 border-amber-200',
  viewer: 'bg-slate-100 text-slate-700 border-slate-200'
};

interface UserFormState {
  mode: 'create' | 'edit';
  editingUid: string | null;
  username: string;
  fullName: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  allowedMenus: MenuPermissionKey[];
  password: string;
  confirmPassword: string;
  requirePasswordReset: boolean;
}

const EMPTY_FORM: UserFormState = {
  mode: 'create',
  editingUid: null,
  username: '',
  fullName: '',
  email: '',
  role: 'operator',
  isActive: true,
  allowedMenus: [...ROLE_DEFAULT_MENUS.operator],
  password: '',
  confirmPassword: '',
  requirePasswordReset: false
};

function formatLastLogin(iso?: string): string {
  if (!iso) return 'Belum pernah';
  try {
    const dt = new Date(iso);
    if (isNaN(dt.getTime())) return '-';
    return dt.toLocaleString('id-ID', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  } catch {
    return '-';
  }
}

export const UsersManagementView: React.FC<UsersManagementViewProps> = ({
  users,
  currentUser,
  onCreateUser,
  onUpdateUser,
  onDeleteUser,
  onRefreshUsers,
  onShowToast
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [form, setForm] = useState<UserFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isSaving, setIsSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<AppUserRecord | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [togglingUid, setTogglingUid] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const isSuperAdmin = currentUser.role === 'super_admin';

  const stats = useMemo(() => {
    const total = users.length;
    const active = users.filter((u) => u.isActive).length;
    const superAdmins = users.filter((u) => u.role === 'super_admin' && u.isActive).length;
    const inactive = total - active;
    return { total, active, superAdmins, inactive };
  }, [users]);

  const filteredUsers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'all' && u.role !== roleFilter) return false;
      if (statusFilter === 'active' && !u.isActive) return false;
      if (statusFilter === 'inactive' && u.isActive) return false;
      if (q) {
        const hit =
          u.username.toLowerCase().includes(q) ||
          u.fullName.toLowerCase().includes(q) ||
          (u.email || '').toLowerCase().includes(q) ||
          ROLE_LABELS[u.role].toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [users, searchQuery, roleFilter, statusFilter]);

  const openCreateModal = () => {
    setForm({
      ...EMPTY_FORM,
      role: 'operator',
      allowedMenus: [...ROLE_DEFAULT_MENUS.operator]
    });
    setFormError(null);
    setShowPassword(false);
    setIsFormOpen(true);
  };

  const openEditModal = (user: AppUserRecord) => {
    setForm({
      mode: 'edit',
      editingUid: user.uid,
      username: user.username,
      fullName: user.fullName,
      email: user.email || '',
      role: user.role,
      isActive: user.isActive,
      allowedMenus:
        user.role === 'super_admin'
          ? [...ALL_MENU_KEYS]
          : Array.isArray(user.allowedMenus) && user.allowedMenus.length > 0
          ? [...user.allowedMenus]
          : [...ROLE_DEFAULT_MENUS[user.role]],
      password: '',
      confirmPassword: '',
      requirePasswordReset: Boolean(user.mustResetPassword)
    });
    setFormError(null);
    setShowPassword(false);
    setIsFormOpen(true);
  };

  const handleRoleChange = (nextRole: UserRole) => {
    setForm((prev) => ({
      ...prev,
      role: nextRole,
      allowedMenus: [...ROLE_DEFAULT_MENUS[nextRole]]
    }));
  };

  const handleToggleMenuPermission = (menuKey: MenuPermissionKey) => {
    if (form.role === 'super_admin') return;
    if (menuKey === 'users') return;
    setForm((prev) => {
      const has = prev.allowedMenus.includes(menuKey);
      const nextMenus = has
        ? prev.allowedMenus.filter((m) => m !== menuKey)
        : [...prev.allowedMenus, menuKey];
      return { ...prev, allowedMenus: nextMenus };
    });
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const usernameErr = validateUsername(form.username);
    if (usernameErr) {
      setFormError(usernameErr);
      return;
    }

    const cleanFullName = form.fullName.trim();
    if (!cleanFullName) {
      setFormError('Nama lengkap wajib diisi.');
      return;
    }
    if (cleanFullName.length > 120) {
      setFormError('Nama lengkap maksimal 120 karakter.');
      return;
    }

    const cleanEmail = form.email.trim().toLowerCase();
    if (form.mode === 'create' && !cleanEmail.includes('@')) {
      setFormError('Email valid wajib diisi untuk autentikasi Firebase Auth.');
      return;
    }
    if (cleanEmail.length > 160) {
      setFormError('Email maksimal 160 karakter.');
      return;
    }

    const normalizedUser = normalizeUsername(form.username);
    const duplicate = users.find(
      (u) => normalizeUsername(u.username) === normalizedUser && u.uid !== form.editingUid
    );
    if (duplicate) {
      setFormError(`Username "${form.username.trim()}" sudah terdaftar.`);
      return;
    }

    const pwdErr = validatePassword(form.password, form.mode === 'edit');
    if (pwdErr) {
      setFormError(pwdErr);
      return;
    }

    if (form.password && form.password !== form.confirmPassword) {
      setFormError('Konfirmasi password tidak cocok.');
      return;
    }

    if (form.mode === 'edit' && form.editingUid) {
      const targetUser = users.find((u) => u.uid === form.editingUid);
      const otherActiveSuperAdmins = users.filter(
        (u) => u.uid !== form.editingUid && u.role === 'super_admin' && u.isActive
      ).length;
      if (
        targetUser?.role === 'super_admin' &&
        (form.role !== 'super_admin' || !form.isActive) &&
        otherActiveSuperAdmins === 0
      ) {
        setFormError('Minimal harus ada 1 akun Super Admin yang aktif.');
        return;
      }
    }

    if (form.role !== 'super_admin' && form.allowedMenus.length === 0) {
      setFormError('Pilih minimal 1 akses menu untuk user ini.');
      return;
    }

    setIsSaving(true);
    try {
      const allowedMenus =
        form.role === 'super_admin'
          ? [...ALL_MENU_KEYS]
          : form.allowedMenus.filter((m) => m !== 'users');

      if (form.mode === 'create') {
        await onCreateUser({
          username: form.username.trim(),
          fullName: cleanFullName,
          email: cleanEmail,
          password: form.password,
          role: form.role,
          isActive: form.isActive,
          allowedMenus,
          mustResetPassword: form.requirePasswordReset
        });
        setIsFormOpen(false);
        onShowToast(
          `User "${form.username.trim()}" (${ROLE_LABELS[form.role]}) berhasil dibuat di server.`
        );
      } else if (form.editingUid) {
        await onUpdateUser(form.editingUid, {
          fullName: cleanFullName,
          email: cleanEmail || undefined,
          role: form.role,
          isActive: form.isActive,
          allowedMenus,
          newPassword: form.password || undefined,
          mustResetPassword: form.requirePasswordReset
        });
        setIsFormOpen(false);
        onShowToast(`Data user "${form.username}" berhasil diperbarui.`);
      }
    } catch (err: unknown) {
      setFormError(
        `Gagal menyimpan user: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleToggleActive = async (user: AppUserRecord) => {
    if (!isSuperAdmin) return;
    if (user.uid === currentUser.uid && user.isActive) {
      onShowToast('Anda tidak dapat menonaktifkan akun Anda sendiri yang sedang digunakan.');
      return;
    }
    const otherActiveSuperAdmins = users.filter(
      (u) => u.uid !== user.uid && u.role === 'super_admin' && u.isActive
    ).length;
    if (user.role === 'super_admin' && user.isActive && otherActiveSuperAdmins === 0) {
      onShowToast('Minimal harus ada 1 akun Super Admin yang aktif.');
      return;
    }

    setTogglingUid(user.uid);
    try {
      await onUpdateUser(user.uid, { isActive: !user.isActive });
      onShowToast(
        `User "${user.username}" ${!user.isActive ? 'diaktifkan' : 'dinonaktifkan'}.`
      );
    } catch (err: unknown) {
      onShowToast(
        `Gagal mengubah status user: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setTogglingUid(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await onDeleteUser(deleteTarget.uid);
      onShowToast(`User "${deleteTarget.username}" berhasil dihapus.`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      onShowToast(
        `Gagal menghapus user: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsDeleting(false);
    }
  };

  const handleRefresh = async () => {
    if (!onRefreshUsers) return;
    setIsRefreshing(true);
    try {
      await onRefreshUsers();
    } finally {
      setIsRefreshing(false);
    }
  };

  if (!isSuperAdmin) {
    return (
      <div className="max-w-xl mx-auto mt-10 bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-xs">
        <div className="w-12 h-12 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto mb-3">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-800">Akses Terbatas</h2>
        <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
          Halaman <strong>Users &amp; Role</strong> hanya dapat diakses oleh akun dengan role{' '}
          <strong>Super Admin</strong>.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight flex items-center gap-2">
            <Users className="w-6 h-6 text-[#005b64]" />
            <span>Manajemen Users &amp; Role</span>
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Akun dikelola via Firebase Authentication dengan UID tetap &amp; reservasi username atomik di server.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {onRefreshUsers && (
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>Muat Ulang</span>
            </button>
          )}
          <button
            type="button"
            onClick={openCreateModal}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold shadow-sm transition-all active:scale-95"
          >
            <UserPlus className="w-4 h-4" />
            <span>Tambah User Baru</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Total Akun
          </p>
          <p className="text-2xl font-black text-slate-800 tabular-nums mt-1">{stats.total}</p>
        </div>
        <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-2xs">
          <p className="text-[11px] font-semibold text-emerald-700 uppercase tracking-wide">
            Akun Aktif
          </p>
          <p className="text-2xl font-black text-emerald-700 tabular-nums mt-1">{stats.active}</p>
        </div>
        <div className="bg-white rounded-xl border border-teal-200 p-4 shadow-2xs">
          <p className="text-[11px] font-semibold text-[#005b64] uppercase tracking-wide">
            Super Admin Aktif
          </p>
          <p className="text-2xl font-black text-[#005b64] tabular-nums mt-1">
            {stats.superAdmins}
          </p>
        </div>
        <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
          <p className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">
            Nonaktif
          </p>
          <p className="text-2xl font-black text-slate-600 tabular-nums mt-1">{stats.inactive}</p>
        </div>
      </div>

      {/* Search & Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-3.5 shadow-2xs flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari username, nama lengkap, atau email..."
            className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
          />
        </div>

        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
          className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
        >
          <option value="all">Semua Role</option>
          {ROLE_ORDER.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </select>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | 'active' | 'inactive')}
          className="px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
        >
          <option value="all">Semua Status</option>
          <option value="active">Aktif</option>
          <option value="inactive">Nonaktif</option>
        </select>
      </div>

      {/* Users Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[11px] font-bold tracking-wider">
                <th className="py-3 px-4">Username</th>
                <th className="py-3 px-4">Nama Lengkap</th>
                <th className="py-3 px-4">Role</th>
                <th className="py-3 px-4">Akses Menu</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Login Terakhir</th>
                <th className="py-3 px-4 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    Tidak ada akun yang cocok dengan filter pencarian.
                  </td>
                </tr>
              ) : (
                filteredUsers.map((user) => {
                  const isSelf = user.uid === currentUser.uid;
                  const isLastActiveSuperAdmin =
                    user.role === 'super_admin' &&
                    user.isActive &&
                    stats.superAdmins <= 1;
                  const disableDelete = isSelf || isLastActiveSuperAdmin;
                  const menus =
                    user.role === 'super_admin'
                      ? ALL_MENU_KEYS
                      : user.allowedMenus || ROLE_DEFAULT_MENUS[user.role];

                  return (
                    <tr key={user.uid} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 font-mono font-bold text-slate-800 whitespace-nowrap">
                        <div className="flex items-center gap-2">
                          <span>{user.username}</span>
                          {isSelf && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-50 text-[#005b64] border border-teal-200 text-[10px] font-sans font-bold">
                              Anda
                            </span>
                          )}
                          {user.mustResetPassword && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-sans font-bold">
                              Wajib Reset
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-slate-800">{user.fullName}</p>
                        {user.email && (
                          <p className="text-[11px] text-slate-400">{user.email}</p>
                        )}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded border text-[11px] font-bold ${
                            ROLE_BADGE_CLASSES[user.role]
                          }`}
                        >
                          {user.role === 'super_admin' ? (
                            <ShieldCheck className="w-3 h-3" />
                          ) : (
                            <Shield className="w-3 h-3" />
                          )}
                          <span>{ROLE_LABELS[user.role]}</span>
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1 max-w-xs">
                          {user.role === 'super_admin' ? (
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                              Semua Menu (Penuh)
                            </span>
                          ) : (
                            menus.map((mk) => (
                              <span
                                key={mk}
                                className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium"
                              >
                                {MENU_LABELS[mk] || mk}
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(user)}
                          disabled={togglingUid === user.uid || isSelf || isLastActiveSuperAdmin}
                          title={
                            isSelf
                              ? 'Tidak dapat menonaktifkan akun sendiri'
                              : isLastActiveSuperAdmin
                              ? 'Minimal 1 Super Admin harus tetap aktif'
                              : 'Klik untuk ubah status aktif'
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border transition-all disabled:opacity-60 ${
                            user.isActive
                              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                              : 'bg-slate-100 text-slate-500 border-slate-300 hover:bg-slate-200'
                          }`}
                        >
                          {togglingUid === user.uid ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : user.isActive ? (
                            <CheckCircle2 className="w-3 h-3" />
                          ) : (
                            <XCircle className="w-3 h-3" />
                          )}
                          <span>{user.isActive ? 'Aktif' : 'Nonaktif'}</span>
                        </button>
                      </td>
                      <td className="py-3 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                        {formatLastLogin(user.lastLoginAt)}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openEditModal(user)}
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:text-[#005b64] hover:border-teal-300 hover:bg-teal-50 transition-colors"
                            title="Edit user / reset password"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(user)}
                            disabled={disableDelete}
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-rose-600 hover:border-rose-300 hover:bg-rose-50 transition-colors disabled:opacity-35 disabled:pointer-events-none"
                            title={
                              isLastActiveSuperAdmin
                                ? 'Super Admin aktif terakhir dilindungi'
                                : isSelf
                                ? 'Tidak dapat menghapus akun yang sedang login'
                                : 'Hapus user'
                            }
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Role Reference Legend */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-2xs">
        <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wide mb-3">
          Panduan Hak Akses Role
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {ROLE_ORDER.map((r) => (
            <div key={r} className="p-3 rounded-lg bg-slate-50 border border-slate-200/80">
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-bold mb-1.5 ${ROLE_BADGE_CLASSES[r]}`}
              >
                {ROLE_LABELS[r]}
              </span>
              <p className="text-[11px] text-slate-600 leading-relaxed">{ROLE_DESCRIPTIONS[r]}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Create / Edit User Modal */}
      {isFormOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 bg-[#005b64] text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                {form.mode === 'create' ? (
                  <UserPlus className="w-5 h-5 text-amber-300" />
                ) : (
                  <KeyRound className="w-5 h-5 text-amber-300" />
                )}
                <div>
                  <h3 className="text-sm font-bold leading-none">
                    {form.mode === 'create' ? 'Tambah User Baru' : `Edit User: ${form.username}`}
                  </h3>
                  <p className="text-[11px] text-teal-100 mt-1">
                    Atur profil, email Firebase Auth, role, dan hak akses menu.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSubmitForm} className="p-5 overflow-y-auto space-y-4 text-xs">
              {formError && (
                <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 font-semibold flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Username *</label>
                  <input
                    type="text"
                    value={form.username}
                    onChange={(e) => setForm((p) => ({ ...p, username: e.target.value }))}
                    disabled={form.mode === 'edit'}
                    placeholder="cth: budi.admin atau budi_admin"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64] disabled:bg-slate-100 disabled:text-slate-500"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Nama Lengkap *</label>
                  <input
                    type="text"
                    value={form.fullName}
                    onChange={(e) => setForm((p) => ({ ...p, fullName: e.target.value }))}
                    placeholder="cth: Budi Santoso"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Email Firebase Auth {form.mode === 'create' ? '*' : ''}
                  </label>
                  <input
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((p) => ({ ...p, email: e.target.value }))}
                    placeholder="nama@perusahaan.id"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Role *</label>
                  <select
                    value={form.role}
                    onChange={(e) => handleRoleChange(e.target.value as UserRole)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  >
                    {ROLE_ORDER.map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABELS[r]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Password Fields */}
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700">
                    {form.mode === 'create'
                      ? 'Password Awal * (Min. 10 karakter)'
                      : 'Reset Password (kosongkan jika tidak diubah)'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#005b64] hover:underline"
                  >
                    {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showPassword ? 'Sembunyikan' : 'Lihat'}</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => setForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder={
                      form.mode === 'create' ? 'Min. 10 karakter' : 'Password baru (opsional)'
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={form.confirmPassword}
                    onChange={(e) => setForm((p) => ({ ...p, confirmPassword: e.target.value }))}
                    placeholder="Ulangi password"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  />
                </div>
              </div>

              {/* Menu Permissions */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-bold text-slate-700">Akses Menu</label>
                  {form.role === 'super_admin' && (
                    <span className="text-[11px] text-[#005b64] font-semibold">
                      Super Admin otomatis memiliki semua akses
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_MENU_KEYS.map((menuKey) => {
                    const checked =
                      form.role === 'super_admin' || form.allowedMenus.includes(menuKey);
                    const disabled =
                      form.role === 'super_admin' || menuKey === 'users';
                    return (
                      <label
                        key={menuKey}
                        className={`flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer transition-colors ${
                          checked
                            ? 'bg-teal-50/70 border-teal-300 text-teal-900 font-semibold'
                            : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                        } ${disabled ? 'opacity-70 cursor-not-allowed' : ''}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={disabled}
                          onChange={() => handleToggleMenuPermission(menuKey)}
                          className="accent-[#005b64]"
                        />
                        <span>{MENU_LABELS[menuKey]}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Status Toggles */}
              <div className="space-y-2 pt-1">
                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.isActive}
                    onChange={(e) => setForm((p) => ({ ...p, isActive: e.target.checked }))}
                    className="w-4 h-4 accent-[#005b64]"
                  />
                  <span className="font-semibold text-slate-700">
                    Akun aktif (dapat digunakan untuk login)
                  </span>
                </label>

                <label className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={form.requirePasswordReset}
                    onChange={(e) =>
                      setForm((p) => ({ ...p, requirePasswordReset: e.target.checked }))
                    }
                    className="w-4 h-4 accent-[#005b64]"
                  />
                  <span className="font-semibold text-slate-700">
                    Tandai wajib reset kredensial
                  </span>
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsFormOpen(false)}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-5 py-2 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white font-bold shadow-xs flex items-center gap-1.5 disabled:opacity-60"
                >
                  {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{form.mode === 'create' ? 'Simpan User' : 'Simpan Perubahan'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-md p-6">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-rose-100 text-rose-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-800">Hapus Akun User?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Akun <strong className="font-mono text-slate-900">{deleteTarget.username}</strong> ({deleteTarget.fullName}) akan dihapus permanen beserta keanggotaan &amp; reservasi username-nya.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 mt-6">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                disabled={isDeleting}
                className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmDelete}
                disabled={isDeleting}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-60"
              >
                {isDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Ya, Hapus User</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
