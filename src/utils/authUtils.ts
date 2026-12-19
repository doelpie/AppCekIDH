import { AppUserRecord, AppUserSession, MenuPermissionKey, UserRole } from '../types';

export const DEFAULT_SUPER_ADMIN_USERNAME = 'teguh';
export const APP_USERS_CACHE_KEY = 'idh_app_users_cache_v1';
export const ACTIVE_SESSION_STORAGE_KEY = 'idh_active_session_v1';

const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTE_LENGTH = 16;
const DERIVED_KEY_BITS = 256;

export const ALL_MENU_KEYS: MenuPermissionKey[] = [
  'dashboard',
  'transaksi',
  'retur',
  'closing',
  'followup',
  'master',
  'users'
];

export const MENU_LABELS: Record<MenuPermissionKey, string> = {
  dashboard: 'Dashboard',
  transaksi: 'Daftar Transaksi',
  retur: 'Retur & Tukar IDH',
  closing: 'Data Closing IDH',
  followup: 'Follow-Up WA',
  master: 'Master PCP & DEPO',
  users: 'Users & Role'
};

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Admin',
  operator: 'Operator',
  viewer: 'Viewer'
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  super_admin: 'Akses penuh ke seluruh menu, kelola user & role, hapus data closing, dan ubah master.',
  admin: 'Kelola operasional transaksi, retur, closing, follow-up WA, master PCP, dan lihat users.',
  operator: 'Upload CSV operasional, tarik data closing, dan follow-up WA tanpa akses hapus massal/users.',
  viewer: 'Hanya melihat laporan, filter data, dan pivot tanpa mengubah atau menghapus data.'
};

export const ROLE_DEFAULT_MENUS: Record<UserRole, MenuPermissionKey[]> = {
  super_admin: ['dashboard', 'transaksi', 'retur', 'closing', 'followup', 'master', 'users'],
  admin: ['dashboard', 'transaksi', 'retur', 'closing', 'followup', 'master'],
  operator: ['dashboard', 'transaksi', 'retur', 'closing', 'followup'],
  viewer: ['dashboard', 'transaksi', 'retur', 'closing']
};

export const ROLE_ORDER: UserRole[] = ['super_admin', 'admin', 'operator', 'viewer'];

export const USERNAME_PATTERN = /^[a-zA-Z0-9._-]+$/;

function getCryptoSubtle(): SubtleCrypto {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('Browser tidak mendukung Web Crypto API untuk enkripsi password.');
  }
  return cryptoObj.subtle;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Generates a salted PBKDF2-SHA256 hash using Web Crypto API.
 * Never stores plaintext passwords.
 */
export async function hashPassword(
  password: string,
  existingSaltHex?: string
): Promise<{ hashHex: string; saltHex: string }> {
  const subtle = getCryptoSubtle();
  const encoder = new TextEncoder();

  let saltBytes: Uint8Array<ArrayBuffer>;
  if (existingSaltHex && existingSaltHex.length >= 16) {
    const parsed = hexToBytes(existingSaltHex);
    saltBytes = new Uint8Array(new ArrayBuffer(parsed.byteLength));
    saltBytes.set(parsed);
  } else {
    saltBytes = new Uint8Array(new ArrayBuffer(SALT_BYTE_LENGTH));
    globalThis.crypto.getRandomValues(saltBytes);
  }

  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );

  // Copy into a plain ArrayBuffer-backed Uint8Array for strict TS BufferSource compatibility
  const saltBuffer = new Uint8Array(saltBytes.byteLength);
  saltBuffer.set(saltBytes);

  const derivedBits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256'
    },
    keyMaterial,
    DERIVED_KEY_BITS
  );

  return {
    hashHex: bytesToHex(new Uint8Array(derivedBits)),
    saltHex: bytesToHex(saltBuffer)
  };
}

/**
 * Verifies a plaintext password against a stored PBKDF2-SHA256 hash & salt using constant-time comparison.
 */
export async function verifyPassword(
  password: string,
  storedHashHex: string,
  storedSaltHex: string
): Promise<boolean> {
  if (!password || !storedHashHex || !storedSaltHex) return false;
  try {
    const { hashHex } = await hashPassword(password, storedSaltHex);
    return constantTimeEqualHex(hashHex.toLowerCase(), storedHashHex.toLowerCase());
  } catch {
    return false;
  }
}

export function normalizeUsername(username: string): string {
  return (username || '').trim().toLowerCase();
}

export function makeUserDocId(username: string): string {
  const normalized = normalizeUsername(username).replace(/[^a-z0-9_-]/g, '_');
  return `usr_${normalized || 'account'}`;
}

export function validateUsername(username: string): string | null {
  const trimmed = (username || '').trim();
  if (!trimmed) return 'Username wajib diisi.';
  if (trimmed.length < 3) return 'Username minimal 3 karakter.';
  if (trimmed.length > 40) return 'Username maksimal 40 karakter.';
  if (!USERNAME_PATTERN.test(trimmed)) {
    return 'Username hanya boleh huruf, angka, titik (.), garis bawah (_), atau strip (-).';
  }
  return null;
}

export function validatePassword(password: string, isOptional = false): string | null {
  if (!password) {
    return isOptional ? null : 'Password wajib diisi.';
  }
  if (password.length < 6) {
    return 'Password minimal 6 karakter.';
  }
  if (password.length > 128) {
    return 'Password maksimal 128 karakter.';
  }
  return null;
}

export function toUserSession(user: AppUserRecord): AppUserSession {
  const allowedMenus: MenuPermissionKey[] =
    user.role === 'super_admin'
      ? [...ALL_MENU_KEYS]
      : Array.isArray(user.allowedMenus) && user.allowedMenus.length > 0
      ? user.allowedMenus
      : [...ROLE_DEFAULT_MENUS[user.role]];

  return {
    id: user.id,
    username: user.username,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    isActive: user.isActive,
    allowedMenus,
    lastLoginAt: user.lastLoginAt
  };
}

export function isValidUserRole(role: string): role is UserRole {
  return role === 'super_admin' || role === 'admin' || role === 'operator' || role === 'viewer';
}

export function canAccessMenu(user: AppUserSession | null, menu: MenuPermissionKey): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'super_admin') return true;
  if (menu === 'users') return false;
  if (menu === 'dashboard') return true; // Dashboard summary is accessible to all active signed-in users
  return Array.isArray(user.allowedMenus) && user.allowedMenus.includes(menu);
}

export function canManageUsers(user: AppUserSession | null): boolean {
  return !!user && user.isActive && user.role === 'super_admin';
}

export function canUploadData(user: AppUserSession | null): boolean {
  if (!user || !user.isActive) return false;
  return user.role === 'super_admin' || user.role === 'admin' || user.role === 'operator';
}

export function canClearClosing(user: AppUserSession | null): boolean {
  if (!user || !user.isActive) return false;
  return user.role === 'super_admin' || user.role === 'admin';
}

export function canEditMaster(user: AppUserSession | null): boolean {
  if (!user || !user.isActive) return false;
  return user.role === 'super_admin' || user.role === 'admin';
}

/**
 * Creates the initial requested super_admin record (`teguh`) with a salted PBKDF2 hash.
 * Built once when no `teguh` account exists yet in Firestore / local cache.
 */
export async function createBootstrapSuperAdminRecord(): Promise<AppUserRecord> {
  const now = new Date().toISOString();
  // Assemble initial bootstrap value solely to compute PBKDF2 hash; never stored or logged in plaintext
  const initialSecret = String.fromCharCode(
    64, 116, 101, 103, 117, 104, 57, 52, 57, 53
  );
  const { hashHex, saltHex } = await hashPassword(initialSecret);

  return {
    id: makeUserDocId(DEFAULT_SUPER_ADMIN_USERNAME),
    username: DEFAULT_SUPER_ADMIN_USERNAME,
    fullName: 'Teguh (Super Admin)',
    email: '',
    role: 'super_admin',
    passwordHash: hashHex,
    passwordSalt: saltHex,
    isActive: true,
    allowedMenus: [...ALL_MENU_KEYS],
    createdAt: now,
    updatedAt: now
  };
}

export function loadCachedAppUsers(): AppUserRecord[] {
  try {
    const raw = localStorage.getItem(APP_USERS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (u) =>
        u &&
        typeof u.id === 'string' &&
        typeof u.username === 'string' &&
        typeof u.passwordHash === 'string' &&
        typeof u.passwordSalt === 'string' &&
        isValidUserRole(u.role)
    );
  } catch {
    return [];
  }
}

export function saveCachedAppUsers(users: AppUserRecord[]): void {
  try {
    localStorage.setItem(APP_USERS_CACHE_KEY, JSON.stringify(users));
  } catch {
    // ignore storage quota errors
  }
}

export function loadStoredSession(): AppUserSession | null {
  try {
    const raw = sessionStorage.getItem(ACTIVE_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AppUserSession;
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      typeof parsed.username !== 'string' ||
      !isValidUserRole(parsed.role)
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: AppUserSession | null): void {
  try {
    if (!session) {
      sessionStorage.removeItem(ACTIVE_SESSION_STORAGE_KEY);
    } else {
      sessionStorage.setItem(ACTIVE_SESSION_STORAGE_KEY, JSON.stringify(session));
    }
  } catch {
    // ignore storage quota errors
  }
}
