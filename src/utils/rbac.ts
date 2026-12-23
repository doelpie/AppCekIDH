import type { MenuPermissionKey, UserRole } from '../types';

export type AppMenuKey = MenuPermissionKey;

export type RbacAction =
  | 'view_dashboard'
  | 'view_transaksi'
  | 'view_retur'
  | 'view_closing'
  | 'view_followup'
  | 'view_master'
  | 'view_users'
  | 'import_orders'
  | 'import_retur'
  | 'append_closing'
  | 'pull_closing_to_orders'
  | 'confirm_followup'
  | 'edit_master'
  | 'clear_orders'
  | 'clear_retur'
  | 'clear_closing'
  | 'export_data'
  | 'manage_users'
  | 'ask_gemini';

export interface AuthorizationSubject {
  uid: string;
  role: UserRole;
  allowedMenus: MenuPermissionKey[];
  isActive: boolean;
}

export const ALL_MENU_KEYS: MenuPermissionKey[] = [
  'dashboard',
  'transaksi',
  'retur',
  'closing',
  'followup',
  'master',
  'users',
];

export const ROLE_DEFAULT_MENUS: Record<UserRole, MenuPermissionKey[]> = {
  super_admin: ['dashboard', 'transaksi', 'retur', 'closing', 'followup', 'master', 'users'],
  admin: ['dashboard', 'transaksi', 'retur', 'closing', 'followup', 'master'],
  operator: ['dashboard', 'transaksi', 'retur', 'closing', 'followup'],
  viewer: ['dashboard', 'transaksi', 'retur', 'closing', 'followup'],
};

/**
 * Baseline capability matrix per role.
 * Effective permission is ALWAYS the strict intersection of:
 *   1) subject.isActive === true
 *   2) role allows the action
 *   3) subject.allowedMenus includes EVERY required menu for the action
 */
export const ROLE_ACTION_MATRIX: Record<UserRole, ReadonlySet<RbacAction>> = {
  viewer: new Set<RbacAction>([
    'view_dashboard',
    'view_transaksi',
    'view_retur',
    'view_closing',
    'view_followup',
    'export_data',
    'ask_gemini',
  ]),
  operator: new Set<RbacAction>([
    'view_dashboard',
    'view_transaksi',
    'view_retur',
    'view_closing',
    'view_followup',
    'import_orders',
    'import_retur',
    'append_closing',
    'pull_closing_to_orders',
    'confirm_followup',
    'export_data',
    'ask_gemini',
  ]),
  admin: new Set<RbacAction>([
    'view_dashboard',
    'view_transaksi',
    'view_retur',
    'view_closing',
    'view_followup',
    'view_master',
    'import_orders',
    'import_retur',
    'append_closing',
    'pull_closing_to_orders',
    'confirm_followup',
    'edit_master',
    'clear_orders',
    'clear_retur',
    'clear_closing',
    'export_data',
    'ask_gemini',
  ]),
  super_admin: new Set<RbacAction>([
    'view_dashboard',
    'view_transaksi',
    'view_retur',
    'view_closing',
    'view_followup',
    'view_master',
    'view_users',
    'import_orders',
    'import_retur',
    'append_closing',
    'pull_closing_to_orders',
    'confirm_followup',
    'edit_master',
    'clear_orders',
    'clear_retur',
    'clear_closing',
    'export_data',
    'manage_users',
    'ask_gemini',
  ]),
};

/**
 * Required menu scopes per action.
 * Notice:
 *  - pull_closing_to_orders requires BOTH 'closing' (source) AND 'transaksi' (destination).
 *  - view_dashboard requires explicit 'dashboard' menu permission (no unconditional bypass).
 *  - confirm_followup requires 'followup' AND the target module ('transaksi' or 'retur').
 */
const ACTION_REQUIRED_MENUS: Partial<Record<RbacAction, MenuPermissionKey[]>> = {
  view_dashboard: ['dashboard'],
  view_transaksi: ['transaksi'],
  view_retur: ['retur'],
  view_closing: ['closing'],
  view_followup: ['followup'],
  view_master: ['master'],
  view_users: ['users'],
  import_orders: ['transaksi'],
  import_retur: ['retur'],
  append_closing: ['closing'],
  pull_closing_to_orders: ['closing', 'transaksi'],
  edit_master: ['master'],
  clear_orders: ['transaksi'],
  clear_retur: ['retur'],
  clear_closing: ['closing'],
  manage_users: ['users'],
};

export function sanitizeAllowedMenus(role: UserRole, rawMenus?: unknown): MenuPermissionKey[] {
  const validSet = new Set<MenuPermissionKey>(ALL_MENU_KEYS);
  const roleAllowed = new Set<MenuPermissionKey>(ROLE_DEFAULT_MENUS[role] || []);

  if (!Array.isArray(rawMenus)) {
    return Array.from(roleAllowed);
  }

  const filtered: MenuPermissionKey[] = [];
  for (const item of rawMenus) {
    if (typeof item === 'string' && validSet.has(item as MenuPermissionKey)) {
      const menu = item as MenuPermissionKey;
      if (roleAllowed.has(menu) && !filtered.includes(menu)) {
        filtered.push(menu);
      }
    }
  }
  return filtered;
}

export function canAccessMenuStrict(
  subject: AuthorizationSubject | null | undefined,
  menu: MenuPermissionKey
): boolean {
  if (!subject || !subject.isActive) return false;
  const roleMenus = ROLE_DEFAULT_MENUS[subject.role];
  if (!roleMenus || !roleMenus.includes(menu)) return false;
  return Array.isArray(subject.allowedMenus) && subject.allowedMenus.includes(menu);
}

export function canPerformAction(
  subject: AuthorizationSubject | null | undefined,
  action: RbacAction,
  options?: { targetMenu?: MenuPermissionKey }
): boolean {
  if (!subject || !subject.isActive) return false;
  const roleCaps = ROLE_ACTION_MATRIX[subject.role];
  if (!roleCaps || !roleCaps.has(action)) return false;

  if (action === 'confirm_followup') {
    if (!canAccessMenuStrict(subject, 'followup')) {
      // Allow operator/admin who has direct target menu ('transaksi' or 'retur') AND followup
      // Strict rule: must hold 'followup' OR explicit target menu? Wait: require BOTH if followup is a menu,
      // OR allow if targetMenu is authorized and role has confirm_followup + (followup or targetMenu).
      // To prevent privilege leak when 'followup' menu is explicitly revoked, require BOTH 'followup' AND target module!
      return false;
    }
    if (options?.targetMenu) {
      return canAccessMenuStrict(subject, options.targetMenu);
    }
    return (
      canAccessMenuStrict(subject, 'transaksi') ||
      canAccessMenuStrict(subject, 'retur')
    );
  }

  if (action === 'view_followup') {
    if (!canAccessMenuStrict(subject, 'followup')) return false;
    if (options?.targetMenu) {
      return canAccessMenuStrict(subject, options.targetMenu);
    }
    return (
      canAccessMenuStrict(subject, 'transaksi') ||
      canAccessMenuStrict(subject, 'retur')
    );
  }

  if (action === 'export_data') {
    if (options?.targetMenu) {
      return canAccessMenuStrict(subject, options.targetMenu);
    }
    return (
      canAccessMenuStrict(subject, 'transaksi') ||
      canAccessMenuStrict(subject, 'retur') ||
      canAccessMenuStrict(subject, 'closing')
    );
  }

  if (action === 'ask_gemini') {
    return getAuthorizedDataScopes(subject).length > 0;
  }

  const requiredMenus = ACTION_REQUIRED_MENUS[action];
  if (requiredMenus && requiredMenus.length > 0) {
    return requiredMenus.every((menu) => canAccessMenuStrict(subject, menu));
  }

  return true;
}

export type GeminiDataScope = 'transaksi' | 'retur' | 'closing';

export function getAuthorizedDataScopes(
  subject: AuthorizationSubject | null | undefined
): GeminiDataScope[] {
  if (!subject || !subject.isActive) return [];
  const scopes: GeminiDataScope[] = [];
  if (canAccessMenuStrict(subject, 'transaksi')) scopes.push('transaksi');
  if (canAccessMenuStrict(subject, 'retur')) scopes.push('retur');
  if (canAccessMenuStrict(subject, 'closing')) scopes.push('closing');
  return scopes;
}

export function getDefaultMenuForSubject(
  subject: AuthorizationSubject | null | undefined
): MenuPermissionKey | null {
  if (!subject || !subject.isActive) return null;
  const order: MenuPermissionKey[] = [
    'dashboard',
    'transaksi',
    'retur',
    'closing',
    'followup',
    'master',
    'users',
  ];
  for (const menu of order) {
    if (canAccessMenuStrict(subject, menu)) return menu;
  }
  return null;
}

/**
 * Normalize username while PRESERVING dots, underscores, and hyphens as distinct characters.
 * Valid format: 3..40 chars matching ^[a-z0-9._-]+$
 */
export const USERNAME_PATTERN = /^[a-z0-9._-]{3,40}$/;

export function normalizeUsernameStrict(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidUsername(raw: string): boolean {
  const normalized = normalizeUsernameStrict(raw);
  return (
    USERNAME_PATTERN.test(normalized) &&
    !normalized.startsWith('.') &&
    !normalized.endsWith('.') &&
    !normalized.includes('..')
  );
}

/**
 * Lossless, Firestore-safe reservation document ID for a normalized username.
 * Encodes each UTF-8 byte as lowercase hex prefixed with "u_" so:
 *   - "budi.admin" -> "u_627564692e61646d696e"
 *   - "budi_admin" -> "u_627564695f61646d696e"
 * Zero collisions between dots, underscores, hyphens, or any characters.
 */
export function encodeUsernameReservationKey(rawUsername: string): string {
  const normalized = normalizeUsernameStrict(rawUsername);
  const bytes = new TextEncoder().encode(normalized);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `u_${hex}`;
}

export function decodeUsernameReservationKey(key: string): string | null {
  if (!key || !key.startsWith('u_')) return null;
  const hex = key.slice(2);
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}
