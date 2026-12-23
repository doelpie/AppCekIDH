import fs from 'node:fs';
import path from 'node:path';
import type { MenuPermissionKey, UserRole } from '../src/types';
import {
  encodeUsernameReservationKey,
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
} from '../src/utils/rbac';

export interface LegacyAppUserInput {
  id?: string;
  username?: string;
  fullName?: string;
  email?: string;
  role?: string;
  passwordHash?: string;
  passwordSalt?: string;
  isActive?: boolean;
  allowedMenus?: string[];
  createdAt?: string;
  updatedAt?: string;
}

export interface OwnerRoleApproval {
  username: string;
  approvedRole: UserRole;
  verifiedEmail?: string;
  approvedByOwner: boolean;
}

export interface MigrationPlannedAccount {
  legacyId: string;
  normalizedUsername: string;
  reservationKey: string;
  legacyLossyKey: string;
  proposedRole: UserRole | 'PENDING_OWNER_APPROVAL';
  legacyRoleWasSuperAdmin: boolean;
  allowedMenus: MenuPermissionKey[];
  isActive: boolean;
  hasVerifiedEmail: boolean;
  onboardingPath: 'password_reset_required' | 'owner_assisted_invite_reset';
  mustResetPassword: true;
  passwordMigrated: false;
  warnings: string[];
}

export interface MigrationCollisionReport {
  type: 'exact_normalized_collision' | 'legacy_lossy_dot_underscore_collision';
  key: string;
  usernames: string[];
  legacyIds: string[];
  resolutionRequired: string;
}

export interface MigrationDryRunReport {
  dryRun: true;
  generatedAt: string;
  summary: {
    totalInputRecords: number;
    validCandidates: number;
    exactCollisions: number;
    dotUnderscoreDistinctPairs: number;
    legacySuperAdminsRequiringApproval: number;
    accountsWithoutEmail: number;
    passwordsStrippedCount: number;
    invalidUsernamesCount: number;
  };
  collisions: MigrationCollisionReport[];
  invalidRecords: Array<{ legacyId: string; reason: string }>;
  plannedAccounts: MigrationPlannedAccount[];
}

const VALID_ROLES: UserRole[] = ['viewer', 'operator', 'admin', 'super_admin'];

function computeLegacyLossyDocId(username: string): string {
  return `user_${String(username || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`;
}

/**
 * Pure dry-run analyzer for migrating legacy `app_users` records into Firebase Auth +
 * UID-keyed `memberships/{uid}` + lossless `username_reservations/{hexKey}`.
 *
 * Security invariants enforced:
 *  1. NEVER migrates `passwordHash` or `passwordSalt` (all accounts require credential reset).
 *  2. NEVER trusts legacy `super_admin` flags automatically without explicit owner approval.
 *  3. Keeps dotted (`budi.admin`) and underscored (`budi_admin`) usernames distinct while
 *     reporting any legacy lossy-ID overlap for audit visibility.
 *  4. Routes accounts without email to verified invitation / owner-assisted reset.
 *  5. Emits ZERO passwords, hashes, emails, or personal contact data in the dry-run summary.
 */
export function analyzeLegacyUsersForMigration(
  legacyUsers: LegacyAppUserInput[],
  ownerApprovals: OwnerRoleApproval[] = []
): MigrationDryRunReport {
  const approvalByUsername = new Map<string, OwnerRoleApproval>();
  for (const appr of ownerApprovals) {
    if (appr.approvedByOwner && appr.username) {
      approvalByUsername.set(normalizeUsernameStrict(appr.username), appr);
    }
  }

  const byReservationKey = new Map<string, Array<{ username: string; legacyId: string }>>();
  const byLegacyLossyKey = new Map<string, Array<{ username: string; legacyId: string }>>();
  const invalidRecords: Array<{ legacyId: string; reason: string }> = [];
  const plannedAccounts: MigrationPlannedAccount[] = [];

  let passwordsStrippedCount = 0;
  let legacySuperAdminsRequiringApproval = 0;
  let accountsWithoutEmail = 0;

  legacyUsers.forEach((raw, idx) => {
    const legacyId = String(raw.id || `legacy_row_${idx + 1}`);
    if (raw.passwordHash || raw.passwordSalt) {
      passwordsStrippedCount++;
    }

    const normalizedUsername = normalizeUsernameStrict(String(raw.username || ''));
    if (!isValidUsername(normalizedUsername)) {
      invalidRecords.push({
        legacyId,
        reason: 'Username tidak memenuhi format aman (3-40 karakter a-z, 0-9, titik, garis bawah, tanda hubung).',
      });
      return;
    }

    const reservationKey = encodeUsernameReservationKey(normalizedUsername);
    const legacyLossyKey = computeLegacyLossyDocId(normalizedUsername);

    const resList = byReservationKey.get(reservationKey) || [];
    resList.push({ username: normalizedUsername, legacyId });
    byReservationKey.set(reservationKey, resList);

    const lossyList = byLegacyLossyKey.get(legacyLossyKey) || [];
    lossyList.push({ username: normalizedUsername, legacyId });
    byLegacyLossyKey.set(legacyLossyKey, lossyList);

    const rawRole = String(raw.role || 'viewer').trim().toLowerCase() as UserRole;
    const validLegacyRole: UserRole = VALID_ROLES.includes(rawRole) ? rawRole : 'viewer';
    const legacyRoleWasSuperAdmin = validLegacyRole === 'super_admin';
    const ownerApproval = approvalByUsername.get(normalizedUsername);

    const warnings: string[] = [];
    let proposedRole: UserRole | 'PENDING_OWNER_APPROVAL';

    if (legacyRoleWasSuperAdmin) {
      if (ownerApproval && ownerApproval.approvedByOwner && VALID_ROLES.includes(ownerApproval.approvedRole)) {
        proposedRole = ownerApproval.approvedRole;
      } else {
        proposedRole = 'PENDING_OWNER_APPROVAL';
        legacySuperAdminsRequiringApproval++;
        warnings.push(
          'Flag super_admin legacy TIDAK dipercaya otomatis; wajib verifikasi & persetujuan pemilik sebelum aktivasi.'
        );
      }
    } else {
      proposedRole =
        ownerApproval && ownerApproval.approvedByOwner && VALID_ROLES.includes(ownerApproval.approvedRole)
          ? ownerApproval.approvedRole
          : validLegacyRole;
    }

    const candidateEmail = String(ownerApproval?.verifiedEmail || raw.email || '').trim().toLowerCase();
    const hasVerifiedEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidateEmail);
    if (!hasVerifiedEmail) {
      accountsWithoutEmail++;
      warnings.push(
        'Akun tidak memiliki email valid; migrasikan melalui undangan email terverifikasi atau reset berbantuan pemilik.'
      );
    }

    const effectiveMenuRole: UserRole =
      proposedRole === 'PENDING_OWNER_APPROVAL' ? 'viewer' : proposedRole;

    plannedAccounts.push({
      legacyId,
      normalizedUsername,
      reservationKey,
      legacyLossyKey,
      proposedRole,
      legacyRoleWasSuperAdmin,
      allowedMenus: sanitizeAllowedMenus(effectiveMenuRole, raw.allowedMenus),
      isActive: raw.isActive !== false && proposedRole !== 'PENDING_OWNER_APPROVAL',
      hasVerifiedEmail,
      onboardingPath: hasVerifiedEmail ? 'password_reset_required' : 'owner_assisted_invite_reset',
      mustResetPassword: true,
      passwordMigrated: false,
      warnings,
    });
  });

  const collisions: MigrationCollisionReport[] = [];
  let exactCollisions = 0;
  let dotUnderscoreDistinctPairs = 0;

  for (const [key, list] of byReservationKey.entries()) {
    if (list.length > 1) {
      exactCollisions++;
      collisions.push({
        type: 'exact_normalized_collision',
        key,
        usernames: Array.from(new Set(list.map((i) => i.username))),
        legacyIds: list.map((i) => i.legacyId),
        resolutionRequired: 'Hapus atau ubah username duplikat sebelum migrasi.',
      });
    }
  }

  for (const [lossyKey, list] of byLegacyLossyKey.entries()) {
    const distinctUsernames = Array.from(new Set(list.map((i) => i.username)));
    if (distinctUsernames.length > 1) {
      dotUnderscoreDistinctPairs++;
      collisions.push({
        type: 'legacy_lossy_dot_underscore_collision',
        key: lossyKey,
        usernames: distinctUsernames,
        legacyIds: list.map((i) => i.legacyId),
        resolutionRequired:
          'Skema baru memisahkan username titik & garis bawah secara lossless. Pastikan masing-masing memperoleh UID & email unik.',
      });
    }
  }

  return {
    dryRun: true,
    generatedAt: new Date().toISOString(),
    summary: {
      totalInputRecords: legacyUsers.length,
      validCandidates: plannedAccounts.length,
      exactCollisions,
      dotUnderscoreDistinctPairs,
      legacySuperAdminsRequiringApproval,
      accountsWithoutEmail,
      passwordsStrippedCount,
      invalidUsernamesCount: invalidRecords.length,
    },
    collisions,
    invalidRecords,
    plannedAccounts,
  };
}

// CLI entrypoint (dry-run only; never writes to Firebase or prints PII/passwords)
function runCli() {
  const args = process.argv.slice(2);
  const inputFlagIdx = args.indexOf('--input');
  const approvalsFlagIdx = args.indexOf('--approvals');
  const outputFlagIdx = args.indexOf('--output');

  if (inputFlagIdx === -1 || !args[inputFlagIdx + 1]) {
    console.log(
      'Penggunaan: npx tsx scripts/migrateUsersDryRun.ts --input <legacy_app_users.json> [--approvals <owner_approvals.json>] [--output <report.json>]'
    );
    process.exit(0);
  }

  const inputPath = path.resolve(process.cwd(), args[inputFlagIdx + 1]);
  const legacyUsers = JSON.parse(fs.readFileSync(inputPath, 'utf8')) as LegacyAppUserInput[];

  let ownerApprovals: OwnerRoleApproval[] = [];
  if (approvalsFlagIdx !== -1 && args[approvalsFlagIdx + 1]) {
    const approvalsPath = path.resolve(process.cwd(), args[approvalsFlagIdx + 1]);
    ownerApprovals = JSON.parse(fs.readFileSync(approvalsPath, 'utf8')) as OwnerRoleApproval[];
  }

  const report = analyzeLegacyUsersForMigration(legacyUsers, ownerApprovals);

  if (outputFlagIdx !== -1 && args[outputFlagIdx + 1]) {
    const outPath = path.resolve(process.cwd(), args[outputFlagIdx + 1]);
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
    console.log(`Dry-run selesai. Laporan tersimpan di ${outPath}`);
  } else {
    // Print sanitized summary counts only (never raw PII)
    console.log(JSON.stringify(report.summary, null, 2));
  }
}

const isDirectCli =
  process.argv[1] &&
  path.resolve(process.argv[1]).endsWith(path.join('scripts', 'migrateUsersDryRun.ts'));

if (isDirectCli) {
  runCli();
}
