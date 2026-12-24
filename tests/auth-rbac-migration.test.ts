import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { createApp } from '../server';
import {
  InMemoryAppServerStore,
  type ServerAuthAdapter,
  type VerifiedIdTokenResult,
} from '../server/store';
import { SlidingWindowLimiter } from '../server/authMiddleware';
import {
  canPerformAction,
  encodeUsernameReservationKey,
  normalizeUsernameStrict,
} from '../src/utils/rbac';
import { analyzeLegacyUsersForMigration } from '../scripts/migrateUsersDryRun';

function createMockAuthAdapter(tokens: Record<string, VerifiedIdTokenResult | 'revoked'>): ServerAuthAdapter {
  let nextUid = 100;
  return {
    async verifyIdToken(token: string, checkRevoked: boolean): Promise<VerifiedIdTokenResult> {
      const entry = tokens[token];
      if (!entry) throw new Error('auth/invalid-id-token');
      if (entry === 'revoked') {
        if (checkRevoked) throw new Error('auth/id-token-revoked');
        return { uid: 'revoked_uid', isAnonymous: false };
      }
      return entry;
    },
    async createAuthUser(params) {
      const uid = `uid_created_${++nextUid}`;
      tokens[`tok_${uid}`] = { uid, email: params.email, isAnonymous: false, disabled: params.disabled };
      return { uid };
    },
    async updateAuthUser() {},
    async deleteAuthUser() {},
    async revokeRefreshTokens() {},
    async generatePasswordResetLink(email: string) {
      return `https://example.invalid/reset?email=${encodeURIComponent(email)}`;
    },
  };
}

describe('Auth, RBAC, Atomic Username Reservation, Enrollment & Dry-Run Migration', () => {
  it('denies missing, invalid, anonymous, unknown, disabled, and revoked identities', async () => {
    const store = new InMemoryAppServerStore();
    const now = new Date().toISOString();

    await store.createMembershipAtomic(
      {
        uid: 'uid_disabled',
        username: 'disabled.user',
        fullName: 'Disabled User',
        email: 'disabled@example.test',
        role: 'operator',
        isActive: false,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );
    await store.createMembershipAtomic(
      {
        uid: 'uid_revoked',
        username: 'revoked.user',
        fullName: 'Revoked User',
        email: 'revoked@example.test',
        role: 'admin',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );

    const authAdapter = createMockAuthAdapter({
      tok_anon: { uid: 'anon_1', isAnonymous: true },
      tok_unknown: { uid: 'uid_no_membership', email: 'ghost@example.test', isAnonymous: false },
      tok_disabled: { uid: 'uid_disabled', email: 'disabled@example.test', isAnonymous: false },
      tok_revoked: 'revoked',
    });

    const app = createApp({ store, authAdapter });

    // Missing token -> 401
    const rMissing = await request(app).get('/api/data/bootstrap');
    assert.equal(rMissing.status, 401);

    // Invalid token -> 401
    const rInvalid = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer bad_token');
    assert.equal(rInvalid.status, 401);

    // Anonymous token -> 401/403 denied
    const rAnon = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer tok_anon');
    assert.ok(rAnon.status === 401 || rAnon.status === 403);

    // Unknown UID (no membership doc) -> 403
    const rUnknown = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer tok_unknown');
    assert.equal(rUnknown.status, 403);

    // Disabled membership -> 403
    const rDisabled = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer tok_disabled');
    assert.equal(rDisabled.status, 403);

    // Revoked token -> 401
    const rRevoked = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer tok_revoked');
    assert.equal(rRevoked.status, 401);
  });

  it('enforces viewer read-only RBAC and dual-permission pull_closing_to_orders', async () => {
    const store = new InMemoryAppServerStore();
    const now = new Date().toISOString();

    await store.createMembershipAtomic(
      {
        uid: 'uid_viewer',
        username: 'viewer.satu',
        fullName: 'Viewer Satu',
        email: 'viewer@example.test',
        role: 'viewer',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi', 'retur', 'closing'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );

    const authAdapter = createMockAuthAdapter({
      tok_viewer: { uid: 'uid_viewer', email: 'viewer@example.test', isAnonymous: false },
    });
    const app = createApp({ store, authAdapter });

    // Viewer can read bootstrap
    const rBoot = await request(app)
      .get('/api/data/bootstrap')
      .set('Authorization', 'Bearer tok_viewer');
    assert.equal(rBoot.status, 200);

    // Viewer cannot stage uploads
    const rUpload = await request(app)
      .post('/api/data/orders/stage/init')
      .set('Authorization', 'Bearer tok_viewer')
      .send({ uploadId: 'u1', baseRevision: 0, rowCount: 1, expectedChunkCount: 1, checksum: 'abc' });
    assert.equal(rUpload.status, 403);

    // Viewer cannot clear datasets
    const rClear = await request(app)
      .post('/api/data/orders/clear')
      .set('Authorization', 'Bearer tok_viewer')
      .send({ baseRevision: 0 });
    assert.equal(rClear.status, 403);

    // Dual-permission check for pull_closing_to_orders:
    const operatorOnlyTransaksi = {
      uid: 'uid_op_1',
      role: 'operator' as const,
      isActive: true,
      allowedMenus: ['dashboard', 'transaksi'] as Array<'dashboard' | 'transaksi'>,
    };
    const operatorBoth = {
      uid: 'uid_op_2',
      role: 'operator' as const,
      isActive: true,
      allowedMenus: ['dashboard', 'transaksi', 'closing'] as Array<'dashboard' | 'transaksi' | 'closing'>,
    };
    assert.equal(canPerformAction(operatorOnlyTransaksi, 'pull_closing_to_orders'), false);
    assert.equal(canPerformAction(operatorBoth, 'pull_closing_to_orders'), true);
  });

  it('keeps dotted and underscored usernames distinct and throttles resolve-login without directory leaks', async () => {
    const store = new InMemoryAppServerStore();
    const now = new Date().toISOString();

    assert.notEqual(
      encodeUsernameReservationKey('budi.admin'),
      encodeUsernameReservationKey('budi_admin')
    );

    await store.createMembershipAtomic(
      {
        uid: 'uid_dot',
        username: 'budi.admin',
        fullName: 'Budi Dot',
        email: 'budi.dot@example.test',
        role: 'operator',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );
    await store.createMembershipAtomic(
      {
        uid: 'uid_under',
        username: 'budi_admin',
        fullName: 'Budi Underscore',
        email: 'budi.under@example.test',
        role: 'operator',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi'],
        createdAt: now,
        updatedAt: now,
      },
      'system'
    );

    // Duplicate exact normalized username is rejected atomically
    await assert.rejects(
      () =>
        store.createMembershipAtomic(
          {
            uid: 'uid_dup',
            username: 'BUDI.ADMIN',
            fullName: 'Dup',
            email: 'dup@example.test',
            role: 'viewer',
            isActive: true,
            allowedMenus: ['dashboard'],
            createdAt: now,
            updatedAt: now,
          },
          'system'
        ),
      /sudah terdaftar/i
    );

    const authAdapter = createMockAuthAdapter({});
    const app = createApp({ store, authAdapter, loginLimiter: new SlidingWindowLimiter() });

    const r1 = await request(app).post('/api/auth/resolve-login').send({ identifier: 'budi.admin' });
    assert.equal(r1.status, 200);
    assert.equal(r1.body.email, 'budi.dot@example.test');

    const r2 = await request(app).post('/api/auth/resolve-login').send({ identifier: 'budi_admin' });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.email, 'budi.under@example.test');

    // Missing username returns generic 401 and eventually 429 on rapid bursts
    let saw429 = false;
    for (let i = 0; i < 12; i++) {
      const rMiss = await request(app)
        .post('/api/auth/resolve-login')
        .send({ identifier: 'nonexistent.user' });
      if (rMiss.status === 429) {
        saw429 = true;
        break;
      }
      assert.equal(rMiss.status, 401);
    }
    assert.equal(saw429, true, 'Expected rate limit (429) on repeated failed login lookups');
  });

  it('enforces one-time trusted super_admin enrollment and prevents removing last active super_admin', async () => {
    const store = new InMemoryAppServerStore();
    const authAdapter = createMockAuthAdapter({
      tok_first: { uid: 'uid_first', email: 'first@example.test', isAnonymous: false },
      tok_second: { uid: 'uid_second', email: 'second@example.test', isAnonymous: false },
    });
    const app = createApp({
      store,
      authAdapter,
      enrollmentToken: 'one-time-enroll-secret-xyz',
    });

    // Wrong enrollment token -> 403
    const rBadToken = await request(app)
      .post('/api/auth/enroll-first-admin')
      .set('Authorization', 'Bearer tok_first')
      .send({ enrollmentToken: 'wrong', username: 'owner.utama', fullName: 'Owner Utama' });
    assert.equal(rBadToken.status, 403);

    // Valid first enrollment -> 201
    const rOk = await request(app)
      .post('/api/auth/enroll-first-admin')
      .set('Authorization', 'Bearer tok_first')
      .send({
        enrollmentToken: 'one-time-enroll-secret-xyz',
        username: 'owner.utama',
        fullName: 'Owner Utama',
      });
    assert.equal(rOk.status, 201);
    assert.equal(rOk.body.session.role, 'super_admin');

    // Second enrollment attempt -> 409 (already initialized!)
    const rSecond = await request(app)
      .post('/api/auth/enroll-first-admin')
      .set('Authorization', 'Bearer tok_second')
      .send({
        enrollmentToken: 'one-time-enroll-secret-xyz',
        username: 'second.owner',
        fullName: 'Second Owner',
      });
    assert.equal(rSecond.status, 409);

    // Cannot demote or disable or delete the sole active super_admin
    const rDemote = await request(app)
      .patch('/api/admin/users/uid_first')
      .set('Authorization', 'Bearer tok_first')
      .send({ role: 'admin' });
    assert.equal(rDemote.status, 409);

    const rDisable = await request(app)
      .patch('/api/admin/users/uid_first')
      .set('Authorization', 'Bearer tok_first')
      .send({ isActive: false });
    assert.equal(rDisable.status, 409);

    const rDelete = await request(app)
      .delete('/api/admin/users/uid_first')
      .set('Authorization', 'Bearer tok_first');
    assert.equal(rDelete.status, 409);

    // Add second super_admin, then attempt concurrent demotion of BOTH: at least one MUST fail!
    const now = new Date().toISOString();
    await store.createMembershipAtomic(
      {
        uid: 'uid_second',
        username: 'owner.kedua',
        fullName: 'Owner Kedua',
        email: 'second@example.test',
        role: 'super_admin',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi', 'retur', 'closing', 'followup', 'master', 'users'],
        createdAt: now,
        updatedAt: now,
      },
      'uid_first'
    );

    const [p1, p2] = await Promise.allSettled([
      store.updateMembershipAtomic('uid_first', { role: 'admin' }, 'uid_first', new Date().toISOString()),
      store.updateMembershipAtomic('uid_second', { role: 'admin' }, 'uid_second', new Date().toISOString()),
    ]);
    const succeeded = [p1, p2].filter((p) => p.status === 'fulfilled').length;
    const failed = [p1, p2].filter((p) => p.status === 'rejected').length;
    assert.equal(succeeded, 1);
    assert.equal(failed, 1);

    const remainingSuperAdmins = (await store.listMemberships()).filter(
      (u) => u.isActive && u.role === 'super_admin'
    );
    assert.equal(remainingSuperAdmins.length, 1);
  });

  it('produces safe dry-run migration report with collision detection, owner approval gate, no password migration, and no-email handling', () => {
    const report = analyzeLegacyUsersForMigration(
      [
        {
          id: 'leg_1',
          username: 'budi.admin',
          email: 'budi.dot@example.test',
          role: 'super_admin',
          passwordHash: 'sha256:should_never_migrate',
          passwordSalt: 'salt123',
          isActive: true,
        },
        {
          id: 'leg_2',
          username: 'budi_admin',
          email: 'budi.under@example.test',
          role: 'operator',
          passwordHash: 'sha256:should_never_migrate_2',
          isActive: true,
        },
        {
          id: 'leg_3',
          username: 'BUDI.ADMIN',
          email: 'dup@example.test',
          role: 'viewer',
          isActive: true,
        },
        {
          id: 'leg_4',
          username: 'tanpa.email',
          role: 'operator',
          isActive: true,
        },
      ],
      [] // No owner approvals yet
    );

    assert.equal(report.dryRun, true);
    assert.equal(report.summary.exactCollisions, 1);
    assert.equal(report.summary.dotUnderscoreDistinctPairs, 1);
    assert.equal(report.summary.legacySuperAdminsRequiringApproval, 1);
    assert.equal(report.summary.accountsWithoutEmail, 1);
    assert.equal(report.summary.passwordsStrippedCount, 2);

    // Every planned account MUST require password reset and NEVER migrate passwords
    for (const acc of report.plannedAccounts) {
      assert.equal(acc.passwordMigrated, false);
      assert.equal(acc.mustResetPassword, true);
    }

    // Legacy super_admin without owner approval must NOT become super_admin automatically
    const legacySuper = report.plannedAccounts.find(
      (a) => a.normalizedUsername === normalizeUsernameStrict('budi.admin') && a.legacyId === 'leg_1'
    );
    assert.ok(legacySuper);
    assert.equal(legacySuper.proposedRole, 'PENDING_OWNER_APPROVAL');

    // Account without email routed to owner_assisted_invite_reset
    const noEmail = report.plannedAccounts.find((a) => a.normalizedUsername === 'tanpa.email');
    assert.ok(noEmail);
    assert.equal(noEmail.onboardingPath, 'owner_assisted_invite_reset');

    // Verify no password hashes leaked anywhere in serialized dry-run report
    const serialized = JSON.stringify(report);
    assert.equal(serialized.includes('should_never_migrate'), false);
    assert.equal(serialized.includes('salt123'), false);
  });

  it('allows one-time owner enrollment ONLY for verified Google owner email and blocks replay', async () => {
    const store = new InMemoryAppServerStore();
    let updatedPasswordUid = '';
    const authAdapter: ServerAuthAdapter = {
      ...createMockAuthAdapter({
        tok_stranger: {
          uid: 'uid_stranger',
          email: 'stranger@example.test',
          emailVerified: true,
          signInProvider: 'google.com',
          isAnonymous: false,
        },
        tok_owner_unverified: {
          uid: 'uid_owner',
          email: 'owner@example.test',
          emailVerified: false,
          signInProvider: 'google.com',
          isAnonymous: false,
        },
        tok_owner_password_provider: {
          uid: 'uid_owner',
          email: 'owner@example.test',
          emailVerified: true,
          signInProvider: 'password',
          isAnonymous: false,
        },
        tok_owner_google: {
          uid: 'uid_owner',
          email: 'owner@example.test',
          emailVerified: true,
          signInProvider: 'google.com',
          isAnonymous: false,
        },
      }),
      async updateAuthUser(uid, params) {
        if (params.password) updatedPasswordUid = uid;
      },
    };

    const app = createApp({
      store,
      authAdapter,
      ownerEmail: 'owner@example.test',
    });

    // Stranger with verified Google token -> 403
    const rStranger = await request(app)
      .post('/api/auth/enroll-owner-admin')
      .set('Authorization', 'Bearer tok_stranger')
      .send({ username: 'teguh', fullName: 'Stranger', password: 'StrongPassword#2026' });
    assert.equal(rStranger.status, 403);

    // Owner with unverified email -> 403
    const rUnverified = await request(app)
      .post('/api/auth/enroll-owner-admin')
      .set('Authorization', 'Bearer tok_owner_unverified')
      .send({ username: 'teguh', fullName: 'Owner', password: 'StrongPassword#2026' });
    assert.equal(rUnverified.status, 403);

    // Owner with non-Google provider -> 403
    const rNonGoogle = await request(app)
      .post('/api/auth/enroll-owner-admin')
      .set('Authorization', 'Bearer tok_owner_password_provider')
      .send({ username: 'teguh', fullName: 'Owner', password: 'StrongPassword#2026' });
    assert.equal(rNonGoogle.status, 403);

    // Verified Google owner -> 201 + password linked + username resolvable
    const rOk = await request(app)
      .post('/api/auth/enroll-owner-admin')
      .set('Authorization', 'Bearer tok_owner_google')
      .send({ username: 'teguh', fullName: 'Teguh Owner', password: 'StrongPassword#2026' });
    assert.equal(rOk.status, 201);
    assert.equal(rOk.body.session.role, 'super_admin');
    assert.equal(rOk.body.session.username, 'teguh');
    assert.equal(rOk.body.passwordLinked, true);
    assert.equal(updatedPasswordUid, 'uid_owner');

    const rResolve = await request(app)
      .post('/api/auth/resolve-login')
      .send({ identifier: 'teguh' });
    assert.equal(rResolve.status, 200);
    assert.equal(rResolve.body.email, 'owner@example.test');

    // Second enrollment attempt -> 409 already_enrolled
    const rReplay = await request(app)
      .post('/api/auth/enroll-owner-admin')
      .set('Authorization', 'Bearer tok_owner_google')
      .send({ username: 'teguh2', fullName: 'Teguh Owner', password: 'StrongPassword#2026' });
    assert.equal(rReplay.status, 409);
  });
});
