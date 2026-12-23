import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc } from 'firebase/firestore';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST || '';

describe('Firestore Security Rules (firestore.rules)', () => {
  let testEnv: RulesTestEnvironment | null = null;

  before(async () => {
    if (!emulatorHost) return;
    const [host, portStr] = emulatorHost.split(':');
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: 'appcekidh-rules-test',
      firestore: {
        host,
        port: Number(portStr || 8080),
        rules,
      },
    });
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  it('verifies default-deny, zero public allows, anonymous rejection, and role-scoped reads across all collections', async (t) => {
    if (!emulatorHost || !testEnv) {
      t.skip(
        'BLOCKED: FIRESTORE_EMULATOR_HOST tidak aktif (Java/Firebase Emulator tidak terpasang di lingkungan sandbox ini). Jalankan dengan `firebase emulators:exec --only firestore "npm run test:rules"` pada lingkungan yang memiliki JDK.'
      );
      return;
    }

    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'memberships', 'uid_viewer'), {
        uid: 'uid_viewer',
        role: 'viewer',
        isActive: true,
        allowedMenus: ['dashboard', 'transaksi'],
      });
      await setDoc(doc(db, 'memberships', 'uid_disabled'), {
        uid: 'uid_disabled',
        role: 'admin',
        isActive: false,
        allowedMenus: ['dashboard', 'transaksi'],
      });
      await setDoc(doc(db, 'test', 'connection'), { ok: true });
      await setDoc(doc(db, 'app_users', 'legacy_1'), { username: 'legacy' });
      await setDoc(doc(db, 'username_reservations', 'hex1'), { uid: 'uid_viewer' });
      await setDoc(doc(db, 'dataset_pointers', 'orders'), { revision: 1 });
      await setDoc(doc(db, 'uploaded_orders_batches', 'b1'), { rows: [] });
      await setDoc(doc(db, 'uploaded_retur_batches', 'r1'), { rows: [] });
      await setDoc(doc(db, 'closing_idh_batches', 'c1'), { lines: [] });
      await setDoc(doc(db, 'follow_up_orders', 'fu1'), { status: 'wa_sent' });
      await setDoc(doc(db, 'master_pcp', 'm1'), { principal: 'P1' });
      await setDoc(doc(db, 'audit_logs', 'a1'), { action: 'clear' });
    });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const anonDb = testEnv
      .authenticatedContext('uid_anon', { firebase: { sign_in_provider: 'anonymous' } })
      .firestore();
    const disabledDb = testEnv.authenticatedContext('uid_disabled').firestore();
    const viewerDb = testEnv.authenticatedContext('uid_viewer').firestore();

    // Unauthenticated & anonymous & disabled MUST be denied everywhere (including test/connection & app_users!)
    for (const db of [unauthDb, anonDb, disabledDb]) {
      await assertFails(getDoc(doc(db, 'test', 'connection')));
      await assertFails(getDoc(doc(db, 'app_users', 'legacy_1')));
      await assertFails(getDoc(doc(db, 'username_reservations', 'hex1')));
      await assertFails(getDoc(doc(db, 'dataset_pointers', 'orders')));
      await assertFails(getDoc(doc(db, 'uploaded_orders_batches', 'b1')));
      await assertFails(getDoc(doc(db, 'uploaded_retur_batches', 'r1')));
      await assertFails(getDoc(doc(db, 'closing_idh_batches', 'c1')));
      await assertFails(getDoc(doc(db, 'follow_up_orders', 'fu1')));
      await assertFails(getDoc(doc(db, 'master_pcp', 'm1')));
      await assertFails(getDoc(doc(db, 'audit_logs', 'a1')));
    }

    // Active viewer can read own membership & authorized orders pointer,
    // NEVER write client-side, NEVER read unauthorized closing/retur/app_users/username_reservations/audit_logs
    await assertSucceeds(getDoc(doc(viewerDb, 'memberships', 'uid_viewer')));
    await assertFails(getDoc(doc(viewerDb, 'memberships', 'uid_disabled')));
    await assertSucceeds(getDoc(doc(viewerDb, 'dataset_pointers', 'orders')));
    await assertFails(getDoc(doc(viewerDb, 'closing_idh_batches', 'c1')));
    await assertFails(getDoc(doc(viewerDb, 'uploaded_retur_batches', 'r1')));
    await assertFails(getDoc(doc(viewerDb, 'app_users', 'legacy_1')));
    await assertFails(getDoc(doc(viewerDb, 'username_reservations', 'hex1')));
    await assertFails(getDoc(doc(viewerDb, 'audit_logs', 'a1')));

    // Client-side direct writes are DENIED (must go through server Admin SDK)
    await assertFails(setDoc(doc(viewerDb, 'memberships', 'uid_viewer'), { role: 'super_admin' }));
    await assertFails(setDoc(doc(viewerDb, 'uploaded_orders_batches', 'b2'), { rows: [] }));
    await assertFails(setDoc(doc(viewerDb, 'master_pcp', 'm2'), { principal: 'HACK' }));
    assert.ok(true);
  });
});
