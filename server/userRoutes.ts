import express from 'express';
import crypto from 'node:crypto';
import type { AppUserSession, MenuPermissionKey, UserRole } from '../src/types';
import {
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
} from '../src/utils/rbac';
import {
  SlidingWindowLimiter,
  requireActiveMembership,
  requireRbacAction,
  requireVerifiedTokenOnly,
} from './authMiddleware';
import { StoreError, type AppServerStore, type ServerAuthAdapter } from './store';

const VALID_ROLES: UserRole[] = ['viewer', 'operator', 'admin', 'super_admin'];

function toSession(m: {
  uid: string;
  username: string;
  fullName: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  allowedMenus: MenuPermissionKey[];
  mustResetPassword?: boolean;
  lastLoginAt?: string;
}): AppUserSession {
  return {
    id: m.uid,
    uid: m.uid,
    username: m.username,
    fullName: m.fullName,
    email: m.email,
    role: m.role,
    isActive: m.isActive,
    allowedMenus: m.allowedMenus,
    mustResetPassword: Boolean(m.mustResetPassword),
    lastLoginAt: m.lastLoginAt,
  };
}

function timingSafeTokenMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const DEFAULT_OWNER_EMAIL = 'tghsupriyadi@gmail.com';

export function createUserRouter(deps: {
  store: AppServerStore;
  authAdapter: ServerAuthAdapter;
  enrollmentToken?: string;
  ownerEmail?: string;
  loginLimiter?: SlidingWindowLimiter;
}): express.Router {
  const router = express.Router();
  const { store, authAdapter } = deps;
  const loginLimiter = deps.loginLimiter || new SlidingWindowLimiter();
  const configuredOwnerEmail = (
    deps.ownerEmail ??
    process.env.APP_OWNER_EMAIL ??
    DEFAULT_OWNER_EMAIL
  )
    .trim()
    .toLowerCase();

  /**
   * POST /api/auth/resolve-login
   * Resolves a normalized username to its Firebase Auth email without publishing
   * a username directory. Throttled per IP + username; returns generic error on miss/inactive.
   */
  router.post('/auth/resolve-login', async (req, res) => {
    const ip = String(req.ip || req.socket.remoteAddress || 'unknown');
    const rawIdentifier = String(req.body?.identifier || req.body?.username || '').trim();
    const normalized = normalizeUsernameStrict(rawIdentifier);

    const ipCheck = loginLimiter.check(`login_ip:${ip}`, 20, 60_000);
    const idCheck = loginLimiter.check(`login_id:${normalized || 'empty'}`, 8, 60_000);
    if (!ipCheck.allowed || !idCheck.allowed) {
      const retryAfter = Math.max(ipCheck.retryAfterSec, idCheck.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'Terlalu banyak percobaan login. Silakan tunggu sebentar sebelum mencoba lagi.',
        code: 'rate_limited',
      });
    }

    if (!normalized) {
      return res.status(400).json({
        error: 'Username atau password tidak valid.',
        code: 'invalid_credentials',
      });
    }

    // If user typed an email directly, pass it straight through to Firebase Auth
    if (normalized.includes('@')) {
      return res.json({ email: normalized });
    }

    if (!isValidUsername(normalized)) {
      return res.status(401).json({
        error: 'Username atau password tidak valid.',
        code: 'invalid_credentials',
      });
    }

    try {
      const reservation = await store.resolveUsernameReservation(normalized);
      if (!reservation) {
        return res.status(401).json({
          error: 'Username atau password tidak valid.',
          code: 'invalid_credentials',
        });
      }
      const membership = await store.getMembership(reservation.uid);
      if (!membership || !membership.isActive || !reservation.email) {
        return res.status(401).json({
          error: 'Username atau password tidak valid.',
          code: 'invalid_credentials',
        });
      }
      return res.json({ email: reservation.email });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      const isPermissionDenied = /PERMISSION_DENIED|insufficient permissions|code 7/i.test(msg);
      return res.status(503).json({
        error: isPermissionDenied
          ? 'Server belum memiliki izin akses IAM ke Firestore proyek Firebase Anda. Tambahkan role Cloud Datastore User dan Firebase Authentication Admin di Google Cloud IAM terlebih dahulu.'
          : 'Layanan autentikasi sementara tidak tersedia.',
        code: isPermissionDenied ? 'iam_permission_denied' : 'auth_unavailable',
      });
    }
  });

  /**
   * POST /api/auth/session
   * Verifies Firebase ID token + active server membership, updates ONLY `lastLoginAt`
   * using a trusted server timestamp, and returns the authoritative live session.
   */
  router.post(
    '/auth/session',
    requireActiveMembership(store, authAdapter),
    async (req, res) => {
      try {
        const touchLogin = Boolean(req.body?.recordLogin);
        const nowIso = new Date().toISOString();
        const membership = touchLogin
          ? await store.touchLastLogin(req.principal!.uid, nowIso)
          : req.principal!.membership;

        return res.json({ session: toSession(membership) });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal memverifikasi sesi akun.' });
      }
    }
  );

  /**
   * POST /api/auth/enroll-first-admin
   * One-time trusted enrollment gated by server-only INITIAL_ADMIN_ENROLLMENT_TOKEN
   * and an atomic zero-super-admin transaction. NEVER runs automatically on empty/offline DB.
   */
  router.post(
    '/auth/enroll-first-admin',
    requireVerifiedTokenOnly(authAdapter),
    async (req, res) => {
      const configuredToken =
        deps.enrollmentToken ?? process.env.INITIAL_ADMIN_ENROLLMENT_TOKEN ?? '';
      const providedToken = String(
        req.headers['x-enrollment-token'] || req.body?.enrollmentToken || ''
      ).trim();

      if (!configuredToken || !timingSafeTokenMatch(configuredToken, providedToken)) {
        return res.status(403).json({
          error: 'Token pendaftaran awal tidak valid atau pendaftaran awal telah dinonaktifkan.',
          code: 'invalid_enrollment_token',
        });
      }

      const username = normalizeUsernameStrict(String(req.body?.username || ''));
      const fullName = String(req.body?.fullName || '').trim();
      const email = String(req.verifiedEmail || req.body?.email || '').trim().toLowerCase();

      if (!isValidUsername(username) || !fullName || !email.includes('@')) {
        return res.status(400).json({
          error: 'Username, nama lengkap, dan email terverifikasi wajib diisi.',
          code: 'invalid_payload',
        });
      }

      try {
        const membership = await store.enrollFirstSuperAdmin({
          uid: req.verifiedUid!,
          username,
          fullName,
          email,
          nowIso: new Date().toISOString(),
        });
        return res.status(201).json({ session: toSession(membership) });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        return res.status(500).json({ error: 'Gagal menyelesaikan pendaftaran Super Admin awal.' });
      }
    }
  );

  /**
   * POST /api/auth/enroll-owner-admin
   * One-time trusted enrollment exclusively for the verified Google Cloud / Firebase project owner.
   * Requires:
   *  - Verified Google Sign-In ID token matching configuredOwnerEmail with email_verified === true
   *  - Zero active super_admin memberships (enforced atomically inside Firestore transaction)
   * Optionally attaches a user-supplied password (min 8 chars) to Firebase Auth so the owner
   * can sign in using username + password as well as Google Sign-In.
   */
  router.post(
    '/auth/enroll-owner-admin',
    requireVerifiedTokenOnly(authAdapter),
    async (req, res) => {
      const verifiedEmail = String(req.verifiedEmail || '').trim().toLowerCase();
      if (
        !configuredOwnerEmail ||
        verifiedEmail !== configuredOwnerEmail ||
        !req.verifiedEmailVerified ||
        req.verifiedSignInProvider !== 'google.com'
      ) {
        return res.status(403).json({
          error:
            'Aktivasi awal hanya diizinkan untuk akun Google terverifikasi milik pemilik proyek Firebase.',
          code: 'owner_verification_required',
        });
      }

      const username = normalizeUsernameStrict(String(req.body?.username || ''));
      const fullName = String(req.body?.fullName || '').trim();
      const password = typeof req.body?.password === 'string' ? req.body.password : '';

      if (!isValidUsername(username)) {
        return res.status(400).json({
          error:
            'Username wajib 3-40 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
          code: 'invalid_username',
        });
      }
      if (!fullName || fullName.length > 100) {
        return res.status(400).json({
          error: 'Nama lengkap wajib diisi (maksimal 100 karakter).',
          code: 'invalid_full_name',
        });
      }
      if (password && password.length < 8) {
        return res.status(400).json({
          error: 'Password minimal 8 karakter.',
          code: 'weak_password',
        });
      }

      try {
        const membership = await store.enrollFirstSuperAdmin({
          uid: req.verifiedUid!,
          username,
          fullName,
          email: verifiedEmail,
          nowIso: new Date().toISOString(),
        });

        let passwordLinked = false;
        let warning: string | undefined;
        if (password) {
          try {
            await authAdapter.updateAuthUser(req.verifiedUid!, {
              password,
              displayName: fullName,
            });
            passwordLinked = true;
          } catch {
            warning =
              'Akun Super Admin aktif via Google Sign-In, tetapi password belum dapat ditautkan. Pastikan provider Email/Password sudah diaktifkan di Firebase Console, lalu atur password di menu Users & Role.';
          }
        }

        return res.status(201).json({
          session: toSession(membership),
          passwordLinked,
          warning,
        });
      } catch (err) {
        if (err instanceof StoreError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        const msg = err instanceof Error ? err.message : '';
        const isPermissionDenied = /PERMISSION_DENIED|insufficient permissions|code 7/i.test(msg);
        return res.status(isPermissionDenied ? 503 : 500).json({
          error: isPermissionDenied
            ? 'Server belum memiliki izin akses IAM ke Firestore/Firebase Auth. Tambahkan role IAM di Google Cloud Console terlebih dahulu.'
            : 'Gagal menyelesaikan aktivasi Super Admin awal.',
          code: isPermissionDenied ? 'iam_permission_denied' : 'enroll_failed',
        });
      }
    }
  );

  // =========================================================================
  // SUPER ADMIN USER MANAGEMENT (/api/admin/users)
  // =========================================================================
  const guardUsers = [
    requireActiveMembership(store, authAdapter),
    requireRbacAction('manage_users'),
  ];

  router.get('/admin/users', ...guardUsers, async (_req, res) => {
    try {
      const users = await store.listMemberships();
      return res.json({ users });
    } catch {
      return res.status(500).json({ error: 'Gagal memuat daftar user.' });
    }
  });

  router.post('/admin/users', ...guardUsers, async (req, res) => {
    const username = normalizeUsernameStrict(String(req.body?.username || ''));
    const fullName = String(req.body?.fullName || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const role = String(req.body?.role || 'operator') as UserRole;
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const isActive = req.body?.isActive !== false;
    const rawAllowedMenus = req.body?.allowedMenus;

    if (!isValidUsername(username)) {
      return res.status(400).json({
        error: 'Username wajib 3-40 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).',
      });
    }
    if (!fullName) {
      return res.status(400).json({ error: 'Nama lengkap wajib diisi.' });
    }
    if (!email || !email.includes('@')) {
      return res.status(400).json({
        error: 'Email akun Firebase Auth wajib diisi (untuk akun lama tanpa email, gunakan undangan terverifikasi).',
      });
    }
    if (!VALID_ROLES.includes(role)) {
      return res.status(400).json({ error: 'Role tidak valid.' });
    }
    if (password && password.length < 8) {
      return res.status(400).json({ error: 'Password awal minimal 8 karakter.' });
    }

    // Reserve check before creating Auth account so we minimize orphan Auth users
    const existingRes = await store.resolveUsernameReservation(username);
    if (existingRes) {
      return res.status(409).json({
        error: `Username "${username}" sudah digunakan oleh akun lain.`,
        code: 'username_taken',
      });
    }

    let createdUid: string | null = null;
    try {
      const authCreated = await authAdapter.createAuthUser({
        email,
        password: password || undefined,
        displayName: fullName,
        disabled: !isActive,
      });
      createdUid = authCreated.uid;

      const nowIso = new Date().toISOString();
      const membership = await store.createMembershipAtomic(
        {
          uid: createdUid,
          username,
          fullName,
          email,
          role,
          isActive,
          allowedMenus: sanitizeAllowedMenus(role, rawAllowedMenus),
          mustResetPassword: !password,
          invitationPending: !password,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        req.principal!.uid
      );

      let resetLink: string | null = null;
      if (!password && authAdapter.generatePasswordResetLink) {
        resetLink = await authAdapter.generatePasswordResetLink(email);
      }

      return res.status(201).json({
        user: membership,
        invitationLinkGenerated: Boolean(resetLink),
      });
    } catch (err) {
      // Rollback Firebase Auth account if atomic membership reservation failed
      if (createdUid) {
        try {
          await authAdapter.deleteAuthUser(createdUid);
        } catch {
          // Best-effort cleanup
        }
      }
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(400).json({
        error: 'Gagal membuat akun user. Pastikan email belum terdaftar dan format data valid.',
      });
    }
  });

  router.patch('/admin/users/:uid', ...guardUsers, async (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!targetUid) {
      return res.status(400).json({ error: 'UID user tidak valid.' });
    }

    const patch: {
      username?: string;
      fullName?: string;
      email?: string;
      role?: UserRole;
      allowedMenus?: MenuPermissionKey[];
      isActive?: boolean;
      mustResetPassword?: boolean;
    } = {};

    if (req.body?.username !== undefined) patch.username = String(req.body.username);
    if (req.body?.fullName !== undefined) patch.fullName = String(req.body.fullName);
    if (req.body?.email !== undefined) patch.email = String(req.body.email);
    if (req.body?.role !== undefined) {
      const r = String(req.body.role) as UserRole;
      if (!VALID_ROLES.includes(r)) {
        return res.status(400).json({ error: 'Role tidak valid.' });
      }
      patch.role = r;
    }
    if (req.body?.allowedMenus !== undefined) patch.allowedMenus = req.body.allowedMenus;
    if (req.body?.isActive !== undefined) patch.isActive = Boolean(req.body.isActive);
    if (req.body?.mustResetPassword !== undefined) {
      patch.mustResetPassword = Boolean(req.body.mustResetPassword);
    }

    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';
    if (newPassword && newPassword.length < 8) {
      return res.status(400).json({ error: 'Password baru minimal 8 karakter.' });
    }

    try {
      const updated = await store.updateMembershipAtomic(
        targetUid,
        patch,
        req.principal!.uid,
        new Date().toISOString()
      );

      // Sync Firebase Auth profile & revoke tokens if disabled or role/password changed
      await authAdapter.updateAuthUser(targetUid, {
        email: patch.email ? updated.email : undefined,
        displayName: patch.fullName ? updated.fullName : undefined,
        password: newPassword || undefined,
        disabled: !updated.isActive,
      });

      if (!updated.isActive || newPassword || patch.role !== undefined) {
        await authAdapter.revokeRefreshTokens(targetUid);
      }

      return res.json({ user: updated });
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal memperbarui data user.' });
    }
  });

  router.delete('/admin/users/:uid', ...guardUsers, async (req, res) => {
    const targetUid = String(req.params.uid || '').trim();
    if (!targetUid) {
      return res.status(400).json({ error: 'UID user tidak valid.' });
    }
    if (targetUid === req.principal!.uid) {
      return res.status(409).json({
        error: 'Anda tidak dapat menghapus akun Anda sendiri yang sedang login.',
        code: 'cannot_delete_self',
      });
    }

    try {
      await store.deleteMembershipAtomic(targetUid, req.principal!.uid, new Date().toISOString());
      try {
        await authAdapter.revokeRefreshTokens(targetUid);
        await authAdapter.deleteAuthUser(targetUid);
      } catch {
        // Membership already atomically deleted; auth cleanup failure shouldn't resurrect access
      }
      return res.json({ deleted: true });
    } catch (err) {
      if (err instanceof StoreError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      return res.status(500).json({ error: 'Gagal menghapus user.' });
    }
  });

  return router;
}
