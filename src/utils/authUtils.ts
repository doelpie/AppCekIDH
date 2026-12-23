import {
  AppUserSession,
  MenuPermissionKey,
  UserRole,
} from '../types';
import { auth } from '../firebase';
import {
  ALL_MENU_KEYS,
  ROLE_DEFAULT_MENUS,
  canAccessMenuStrict,
  canPerformAction,
  encodeUsernameReservationKey,
  getAuthorizedDataScopes,
  getDefaultMenuForSubject,
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
  type RbacAction,
} from './rbac';

export const USER_ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  operator: 'Operator',
  viewer: 'Viewer (Read-Only)',
};

export const ROLE_LABELS = USER_ROLE_LABELS;

export const ROLE_ORDER: UserRole[] = ['super_admin', 'admin', 'operator', 'viewer'];

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  super_admin:
    'Akses penuh ke seluruh modul, manajemen Users & Role, Master PCP/Depo/Principal, upload, clear dataset, dan AI Reporting.',
  admin:
    'Mengelola Master PCP/Depo/Principal, upload/publikasi CSV, clear dataset eksplisit, follow-up WA, ekspor, dan AI Reporting.',
  operator:
    'Mengunggah CSV transaksi/retur/closing, menarik PO Open dari Closing, dan konfirmasi tindak lanjut WA sesuai izin menu.',
  viewer:
    'Hanya membaca data, melihat grafik & pivot, mengekspor laporan aman, serta bertanya ke asisten AI sesuai izin menu.',
};

export const MENU_PERMISSION_LABELS: Record<MenuPermissionKey, string> = {
  dashboard: 'Dashboard',
  transaksi: 'Daftar Transaksi',
  retur: 'Retur & Tukar',
  closing: 'Data Closing IDH',
  followup: 'Monitoring Follow-Up',
  master: 'Master PCP & Depo',
  users: 'Manajemen Users & Role',
};

export const MENU_LABELS = MENU_PERMISSION_LABELS;

export const normalizeUsername = normalizeUsernameStrict;

export function validateUsername(raw: string): string | null {
  const norm = normalizeUsernameStrict(raw);
  if (!norm) return 'Username wajib diisi.';
  if (norm.length < 3 || norm.length > 40) {
    return 'Username harus terdiri dari 3 hingga 40 karakter.';
  }
  if (!isValidUsername(norm)) {
    return 'Username hanya boleh berisi huruf kecil, angka, titik (.), garis bawah (_), atau strip (-), tanpa titik berurutan.';
  }
  return null;
}

export function validatePassword(raw: string, isOptionalForEdit = false): string | null {
  if (!raw) {
    return isOptionalForEdit ? null : 'Password awal wajib diisi.';
  }
  if (raw.length < 10) {
    return 'Password minimal 10 karakter demi keamanan akun.';
  }
  if (raw.length > 128) {
    return 'Password maksimal 128 karakter.';
  }
  return null;
}

export {
  ALL_MENU_KEYS,
  ROLE_DEFAULT_MENUS,
  encodeUsernameReservationKey,
  getAuthorizedDataScopes,
  getDefaultMenuForSubject,
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
};

/**
 * Legacy browser storage keys that previously held cached user directories,
 * password hashes, or unverified client-side session roles.
 * Always purged on startup and logout.
 */
const LEGACY_CREDENTIAL_STORAGE_KEYS = [
  'app_idh_users_cache_v1',
  'app_idh_user_session_v1',
];

export function purgeLegacyAuthStorage(): void {
  try {
    for (const key of LEGACY_CREDENTIAL_STORAGE_KEYS) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors in restricted iframes
  }
}

export function canAccessMenu(
  session: AppUserSession | null | undefined,
  menu: MenuPermissionKey
): boolean {
  if (!session) return false;
  return canAccessMenuStrict(
    {
      uid: session.uid || session.id,
      role: session.role,
      allowedMenus: session.allowedMenus,
      isActive: session.isActive,
    },
    menu
  );
}

export function canUserPerformAction(
  session: AppUserSession | null | undefined,
  action: RbacAction,
  options?: { targetMenu?: MenuPermissionKey }
): boolean {
  if (!session) return false;
  return canPerformAction(
    {
      uid: session.uid || session.id,
      role: session.role,
      allowedMenus: session.allowedMenus,
      isActive: session.isActive,
    },
    action,
    options
  );
}

export function canManageUsers(session: AppUserSession | null | undefined): boolean {
  return canUserPerformAction(session, 'manage_users');
}

export function canEditMasterData(session: AppUserSession | null | undefined): boolean {
  return canUserPerformAction(session, 'edit_master');
}

export function canUploadData(session: AppUserSession | null | undefined): boolean {
  return (
    canUserPerformAction(session, 'import_orders') ||
    canUserPerformAction(session, 'import_retur') ||
    canUserPerformAction(session, 'append_closing')
  );
}

export function canClearDataset(
  session: AppUserSession | null | undefined,
  dataset: 'orders' | 'retur' | 'closing'
): boolean {
  if (dataset === 'orders') return canUserPerformAction(session, 'clear_orders');
  if (dataset === 'retur') return canUserPerformAction(session, 'clear_retur');
  return canUserPerformAction(session, 'clear_closing');
}

export function getFirstAccessibleMenu(
  session: AppUserSession | null | undefined
): MenuPermissionKey | null {
  if (!session) return null;
  return getDefaultMenuForSubject({
    uid: session.uid || session.id,
    role: session.role,
    allowedMenus: session.allowedMenus,
    isActive: session.isActive,
  });
}

export const getFirstAllowedMainTab = getFirstAccessibleMenu;

/**
 * Retrieves a fresh Firebase ID token for authenticated server API requests.
 * Returns null if signed out or anonymous.
 */
export async function getAuthBearerToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export async function authorizedFetch(
  input: RequestInfo | URL,
  init: RequestInit = {},
  options?: { forceRefreshToken?: boolean }
): Promise<Response> {
  const token = await getAuthBearerToken(Boolean(options?.forceRefreshToken));
  if (!token) {
    throw new Error('Sesi autentikasi tidak tersedia. Silakan login kembali.');
  }

  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type') && !(init.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  return fetch(input, {
    ...init,
    headers,
  });
}
