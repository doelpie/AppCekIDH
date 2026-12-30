import { initializeApp, deleteApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  documentId,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  setDoc,
  startAfter,
  updateDoc,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type WriteBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  firebaseClientConfig,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type {
  AppUserRecord,
  AppUserSession,
  ClosingDataset,
  MasterDepoEntry,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry,
  MenuPermissionKey,
  ProcessedOrderRow,
  ProcessedReturRow,
  UserRole,
} from '../types';
import {
  DATASET_SCHEMA_VERSION,
  MAX_CHUNK_UTF8_BYTES,
  computeChunkManifestChecksum,
  computeContentHash,
  decodeChunkItemsPayload,
  extractLegacyDatasetBatches,
  generateUploadId,
  mergeClosingBatchDatasets,
  packItemsIntoByteBoundedChunksAsync,
  stripUndefinedDeep,
  trimUtf8,
  utf8ByteLength,
  type DatasetKind,
  type DatasetManifest,
  type DatasetPointer,
} from '../utils/datasetVersioning';
import { canAccessMenu } from '../utils/authUtils';
import {
  canPerformAction,
  encodeUsernameReservationKey,
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
} from '../utils/rbac';

export const INTERNAL_AUTH_DOMAIN = 'idh.internal';
const OWNER_EMAIL = 'tghsupriyadi@gmail.com';

export type FollowUpStatus = 'pending' | 'wa_sent' | 'confirmed' | 'canceled';

export interface FollowUpRecord {
  docId: string;
  targetType: 'order' | 'retur';
  businessId: string;
  noPoIdh: string;
  principal: string;
  prodOk: string;
  namaPelanggan: string;
  titikKirim: string;
  admint: string;
  hpAdmin?: string;
  status: FollowUpStatus;
  notes: string;
  followedUpAt: string;
  updatedAt: string;
  updatedByUid?: string;
}

export interface ApiErrorDetail extends Error {
  status?: number;
  code?: string;
}

function createServiceError(status: number, code: string, message: string): ApiErrorDetail {
  const err = new Error(message) as ApiErrorDetail;
  err.status = status;
  err.code = code;
  return err;
}

function isPermissionDeniedError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err);
  return code === 'permission-denied' || /Missing or insufficient permissions/i.test(msg);
}

function isQuotaExceededFirestoreError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err);
  return code === 'resource-exhausted' || /quota exceeded|resource[- ]exhausted/i.test(msg);
}

function isPayloadTooLargeFirestoreError(err: unknown): boolean {
  const code = (err as { code?: string })?.code || '';
  const msg = err instanceof Error ? err.message : String(err);
  return (
    code === 'invalid-argument' &&
    /too many index entries|maximum size|exceeds the maximum|too large/i.test(msg)
  );
}

function classifyAndThrowFirestoreError(
  err: unknown,
  op: OperationType,
  path: string
): never {
  if ((err as ApiErrorDetail)?.status) {
    throw err;
  }
  if (isPermissionDeniedError(err)) {
    try {
      handleFirestoreError(err, op, path);
    } catch {
      // Diagnostic already logged by handleFirestoreError; throw typed 403 so UI never misqueues it
    }
    throw createServiceError(
      403,
      'permission-denied',
      `Izin Firestore ditolak (${op} pada ${path}). Pastikan akun Anda aktif dan memiliki izin pada menu ini, lalu muat ulang halaman.`
    );
  }
  if (isQuotaExceededFirestoreError(err)) {
    throw createServiceError(
      429,
      'quota_exceeded',
      'Batas kuota harian Firebase Firestore tercapai. Tunggu reset kuota atau upgrade paket Firebase Anda.'
    );
  }
  if (isPayloadTooLargeFirestoreError(err)) {
    throw createServiceError(
      413,
      'payload_too_large',
      'Paket data melebihi batas ukuran/indeks dokumen Firestore. Gunakan mode "Ringkas per PO" untuk CSV sangat besar.'
    );
  }
  throw err;
}

function sanitizeDocId(raw: string, fallbackPrefix: string, index: number): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '_')
    .slice(0, 120);
  return cleaned.length > 0 ? cleaned : `${fallbackPrefix}_${index + 1}`;
}

function trimStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function chunkCollectionName(dataset: DatasetKind): string {
  if (dataset === 'orders') return 'uploaded_orders_chunks';
  if (dataset === 'retur') return 'uploaded_retur_chunks';
  return 'closing_idh_chunks';
}

function legacyBatchCollectionName(dataset: DatasetKind): string {
  if (dataset === 'orders') return 'uploaded_orders_batches';
  if (dataset === 'retur') return 'uploaded_retur_batches';
  return 'closing_idh_batches';
}

function makeChunkDocId(uploadId: string, chunkIndex: number): string {
  return `${uploadId}_chunk_${String(chunkIndex).padStart(5, '0')}`;
}

function defaultPointer(dataset: DatasetKind): DatasetPointer {
  return {
    dataset,
    activeUploadId: null,
    previousUploadId: null,
    revision: 0,
    clearEpoch: 0,
    rowCount: 0,
    chunkCount: 0,
    fileName: '',
    updatedAt: '',
    updatedByUid: '',
    committedBatchIds: [],
    committedContentHashes: [],
    headers: [],
  };
}

function toSession(m: AppUserRecord): AppUserSession {
  return {
    id: m.uid,
    uid: m.uid,
    username: m.username,
    fullName: m.fullName,
    email: m.email,
    role: m.role,
    isActive: m.isActive,
    allowedMenus: sanitizeAllowedMenus(m.role, m.allowedMenus),
    mustResetPassword: Boolean(m.mustResetPassword),
    lastLoginAt: m.lastLoginAt,
  };
}

function isTransactionTooBigError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /transaction too big|decrease transaction size|request payload size exceeds/i.test(msg);
}

function isQueryMemoryLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /attempted to use .* MiB|memory limit|128\.00 MiB|exceeded memory/i.test(msg);
}

async function commitSingleSliceWithRetry(
  slice: Array<(batch: WriteBatch) => void>,
  pathLabel: string
): Promise<void> {
  if (slice.length === 0) return;
  let attempt = 0;
  while (attempt < 4) {
    attempt++;
    const batch = writeBatch(db);
    for (const op of slice) op(batch);
    try {
      await batch.commit();
      return;
    } catch (err) {
      if (isTransactionTooBigError(err) && slice.length > 1) {
        // Automatically bisect oversized writeBatch slices so we never fail Firestore's 10 MiB transaction limit
        const mid = Math.ceil(slice.length / 2);
        await commitSingleSliceWithRetry(slice.slice(0, mid), pathLabel);
        await commitSingleSliceWithRetry(slice.slice(mid), pathLabel);
        return;
      }
      if (
        isPermissionDeniedError(err) ||
        isQuotaExceededFirestoreError(err) ||
        isPayloadTooLargeFirestoreError(err)
      ) {
        classifyAndThrowFirestoreError(err, OperationType.WRITE, pathLabel);
      }
      if (attempt >= 4) throw err;
      await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt - 1)));
    }
  }
}

async function commitBatchesWithFreshRetry(
  operations: Array<(batch: WriteBatch) => void>,
  pathLabel: string,
  maxOpsPerBatch = 100
): Promise<void> {
  const safeBatchSize = Math.max(1, Math.min(350, maxOpsPerBatch));
  for (let offset = 0; offset < operations.length; offset += safeBatchSize) {
    const slice = operations.slice(offset, offset + safeBatchSize);
    await commitSingleSliceWithRetry(slice, pathLabel);
  }
}

async function appendClientAuditLog(
  action: string,
  summary: string,
  targetId?: string
): Promise<void> {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  try {
    const logId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await setDoc(
      doc(db, 'audit_logs', logId),
      stripUndefinedDeep({
        action: trimStr(action, 80),
        actorUid: uid,
        targetId: targetId ? trimStr(targetId, 160) : undefined,
        summary: trimStr(summary, 500),
        createdAt: new Date().toISOString(),
      })
    );
  } catch {
    // Non-fatal audit append failure
  }
}

async function withBoundedTransientRetry<T>(
  operation: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt < maxAttempts) {
    attempt++;
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const status = (err as ApiErrorDetail)?.status;
      if (
        isPermissionDeniedError(err) ||
        isQuotaExceededFirestoreError(err) ||
        isPayloadTooLargeFirestoreError(err)
      ) {
        throw err;
      }
      if (status && status >= 400 && status < 500 && status !== 408) {
        throw err;
      }
      if (attempt >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

/**
 * Deterministically maps a login identifier to a Firebase Auth email without
 * exposing any unauthenticated Firestore username lookup directory.
 * - If identifier contains "@", uses that email directly.
 * - Otherwise, maps normalized username to `<username>@idh.internal`.
 */
export function usernameToAuthEmail(identifier: string): string {
  const clean = String(identifier || '').trim().toLowerCase();
  if (!clean) return '';
  if (clean.includes('@')) return clean;
  const normalized = normalizeUsernameStrict(clean);
  if (!isValidUsername(normalized)) return '';
  return `${normalized}@${INTERNAL_AUTH_DOMAIN}`;
}

async function createSecondaryAuthAccount(params: {
  email: string;
  password: string;
  allowReuseIfPasswordMatches?: boolean;
}): Promise<{ uid: string }> {
  const secondaryAppName = `idh_secondary_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const secondaryApp = initializeApp(firebaseClientConfig, secondaryAppName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    try {
      const cred = await createUserWithEmailAndPassword(
        secondaryAuth,
        params.email,
        params.password
      );
      return { uid: cred.user.uid };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/email-already-in-use' && params.allowReuseIfPasswordMatches) {
        const existingCred = await signInWithEmailAndPassword(
          secondaryAuth,
          params.email,
          params.password
        );
        return { uid: existingCred.user.uid };
      }
      throw err;
    }
  } finally {
    await signOut(secondaryAuth).catch(() => undefined);
    await deleteApp(secondaryApp).catch(() => undefined);
  }
}

// =========================================================================
// AUTH & USER ADMINISTRATION (DIRECT CLIENT FIREBASE SDK + FIRESTORE RULES)
// =========================================================================

export async function resolveLoginIdentifier(identifier: string): Promise<{ email: string }> {
  const email = usernameToAuthEmail(identifier);
  if (!email) {
    throw createServiceError(401, 'invalid_credentials', 'Username atau password tidak valid.');
  }
  return { email };
}

async function getCallerMembershipOrThrow(): Promise<AppUserRecord> {
  const user = auth.currentUser;
  if (!user || user.isAnonymous) {
    throw createServiceError(401, 'unauthenticated', 'Autentikasi diperlukan. Silakan login.');
  }
  const path = `memberships/${user.uid}`;
  try {
    const snap = await getDocFromServer(doc(db, 'memberships', user.uid));
    if (!snap.exists()) {
      throw createServiceError(
        403,
        'membership_inactive_or_missing',
        'Akses ditolak. Akun Anda belum terdaftar sebagai anggota aktif.'
      );
    }
    const data = snap.data() as AppUserRecord;
    if (!data.isActive) {
      throw createServiceError(
        403,
        'membership_inactive_or_missing',
        'Akun Anda sedang dinonaktifkan. Hubungi Super Admin.'
      );
    }
    return {
      ...data,
      id: snap.id,
      uid: snap.id,
      allowedMenus: sanitizeAllowedMenus(data.role, data.allowedMenus),
    };
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.GET, path);
    }
    throw err;
  }
}

export async function verifyServerSession(recordLogin = false): Promise<AppUserSession> {
  const membership = await getCallerMembershipOrThrow();
  if (recordLogin) {
    const nowIso = new Date().toISOString();
    try {
      await updateDoc(doc(db, 'memberships', membership.uid), { lastLoginAt: nowIso });
      membership.lastLoginAt = nowIso;
    } catch {
      // Non-fatal if lastLoginAt update fails transiently
    }
  }
  return toSession(membership);
}

/**
 * One-time trusted activation exclusively for the verified Google project owner (`tghsupriyadi@gmail.com`).
 * Enforced in Firestore Security Rules via immutable `system_meta/enrollment` lock.
 * Also optionally provisions a linked `<username>@idh.internal` Firebase Auth password account
 * so the owner can sign in using username + password on Vercel & AI Studio without Admin SDK.
 */
export async function enrollOwnerSuperAdmin(payload: {
  username: string;
  fullName: string;
  password?: string;
}): Promise<{ session: AppUserSession; passwordLinked: boolean; warning?: string }> {
  const fbUser = auth.currentUser;
  if (!fbUser || fbUser.isAnonymous) {
    throw createServiceError(401, 'unauthenticated', 'Silakan verifikasi akun Google terlebih dahulu.');
  }
  const verifiedEmail = String(fbUser.email || '').trim().toLowerCase();
  const isGoogleProvider = fbUser.providerData?.some((p) => p.providerId === 'google.com');
  if (verifiedEmail !== OWNER_EMAIL || !fbUser.emailVerified || !isGoogleProvider) {
    throw createServiceError(
      403,
      'owner_verification_required',
      `Aktivasi awal hanya diizinkan untuk akun Google terverifikasi milik pemilik proyek (${OWNER_EMAIL}).`
    );
  }

  const username = normalizeUsernameStrict(payload.username);
  const fullName = trimStr(payload.fullName, 100);
  const password = typeof payload.password === 'string' ? payload.password : '';

  if (!isValidUsername(username)) {
    throw createServiceError(
      400,
      'invalid_username',
      'Username wajib 3-40 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).'
    );
  }
  if (!fullName) {
    throw createServiceError(400, 'invalid_full_name', 'Nama lengkap wajib diisi.');
  }
  if (password && password.length < 8) {
    throw createServiceError(400, 'weak_password', 'Password minimal 8 karakter.');
  }

  const nowIso = new Date().toISOString();
  const resKey = encodeUsernameReservationKey(username);
  const lockRef = doc(db, 'system_meta', 'enrollment');
  const ownerMemberRef = doc(db, 'memberships', fbUser.uid);
  const resRef = doc(db, 'username_reservations', resKey);

  const ownerMembership: AppUserRecord = {
    id: fbUser.uid,
    uid: fbUser.uid,
    username,
    fullName,
    email: verifiedEmail,
    role: 'super_admin',
    isActive: true,
    allowedMenus: sanitizeAllowedMenus('super_admin'),
    mustResetPassword: false,
    invitationPending: false,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastLoginAt: nowIso,
  };

  try {
    await runTransaction(db, async (tx) => {
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists()) {
        throw createServiceError(
          409,
          'already_enrolled',
          'Super Admin awal sudah pernah diaktifkan sebelumnya. Silakan login dengan akun Anda.'
        );
      }

      tx.set(lockRef, {
        superAdminUid: fbUser.uid,
        ownerEmail: verifiedEmail,
        username,
        createdAt: nowIso,
      });
      tx.set(ownerMemberRef, stripUndefinedDeep(ownerMembership));
      tx.set(resRef, {
        username,
        uid: fbUser.uid,
        email: verifiedEmail,
        updatedAt: nowIso,
      });
    });
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      throw createServiceError(
        403,
        'enrollment_denied',
        'Aktivasi awal ditolak oleh aturan Firestore (mungkin Super Admin sudah pernah diaktifkan atau aturan Firestore belum di-deploy).'
      );
    }
    throw err;
  }

  await appendClientAuditLog(
    'enroll_first_super_admin',
    `Initial super_admin enrolled (${username})`,
    fbUser.uid
  );

  // Optionally create linked `<username>@idh.internal` password credential via secondary Firebase App
  let passwordLinked = false;
  let warning: string | undefined;
  if (password) {
    const authEmail = usernameToAuthEmail(username);
    try {
      const { uid: usernameUid } = await createSecondaryAuthAccount({
        email: authEmail,
        password,
        allowReuseIfPasswordMatches: true,
      });

      const linkedMembership: AppUserRecord & { authEmail: string; linkedOwnerUid: string } = {
        id: usernameUid,
        uid: usernameUid,
        username,
        fullName,
        email: verifiedEmail,
        authEmail,
        linkedOwnerUid: fbUser.uid,
        role: 'super_admin',
        isActive: true,
        allowedMenus: sanitizeAllowedMenus('super_admin'),
        mustResetPassword: false,
        invitationPending: false,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastLoginAt: nowIso,
      };
      await setDoc(doc(db, 'memberships', usernameUid), stripUndefinedDeep(linkedMembership));
      passwordLinked = true;
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        warning =
          'Super Admin aktif via Google Sign-In, tetapi login Email/Password belum diaktifkan di Firebase Console -> Authentication -> Sign-in method.';
      } else if (code === 'auth/email-already-in-use') {
        warning =
          'Super Admin aktif via Google Sign-In. Username login tersebut sudah pernah didaftarkan sebelumnya dengan password berbeda.';
      } else {
        warning =
          'Super Admin aktif via Google Sign-In, tetapi penautan password username belum berhasil.';
      }
    }
  }

  return {
    session: toSession(ownerMembership),
    passwordLinked,
    warning,
  };
}

export async function fetchUsersFromServer(): Promise<AppUserRecord[]> {
  const path = 'memberships';
  try {
    const snap = await getDocs(query(collection(db, path), limit(500)));
    const list: AppUserRecord[] = [];
    snap.forEach((d) => {
      const data = d.data() as AppUserRecord;
      list.push({
        ...data,
        id: d.id,
        uid: d.id,
        allowedMenus: sanitizeAllowedMenus(data.role, data.allowedMenus),
      });
    });
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
    throw err;
  }
}

export interface CreateUserPayload {
  username: string;
  fullName: string;
  email: string;
  role: UserRole;
  password?: string;
  isActive: boolean;
  allowedMenus: MenuPermissionKey[];
  mustResetPassword?: boolean;
}

export interface UpdateUserPayload {
  username?: string;
  fullName?: string;
  email?: string;
  role?: UserRole;
  newPassword?: string;
  isActive?: boolean;
  allowedMenus?: MenuPermissionKey[];
  mustResetPassword?: boolean;
}

export async function createUserOnServer(
  payload: CreateUserPayload
): Promise<{ user: AppUserRecord; invitationLinkGenerated: boolean }> {
  const caller = await getCallerMembershipOrThrow();
  if (!canPerformAction(caller, 'manage_users')) {
    throw createServiceError(403, 'forbidden', 'Hanya Super Admin yang dapat membuat user baru.');
  }

  const username = normalizeUsernameStrict(payload.username);
  const fullName = trimStr(payload.fullName, 100);
  const contactEmail = trimStr(payload.email, 150).toLowerCase();
  const password = typeof payload.password === 'string' ? payload.password : '';

  if (!isValidUsername(username)) {
    throw createServiceError(
      400,
      'invalid_username',
      'Username wajib 3-40 karakter (huruf kecil, angka, titik, garis bawah, atau tanda hubung).'
    );
  }
  if (!fullName) {
    throw createServiceError(400, 'invalid_full_name', 'Nama lengkap wajib diisi.');
  }
  if (!password || password.length < 8) {
    throw createServiceError(
      400,
      'weak_password',
      'Password awal minimal 8 karakter wajib diisi agar akun dapat langsung login.'
    );
  }

  const resKey = encodeUsernameReservationKey(username);
  const resRef = doc(db, 'username_reservations', resKey);
  const existingRes = await getDoc(resRef);
  if (existingRes.exists()) {
    throw createServiceError(
      409,
      'username_taken',
      `Username "${username}" sudah digunakan oleh akun lain.`
    );
  }

  const authEmail = usernameToAuthEmail(username);
  let createdUid = '';
  try {
    const created = await createSecondaryAuthAccount({
      email: authEmail,
      password,
    });
    createdUid = created.uid;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/email-already-in-use') {
      throw createServiceError(
        409,
        'username_taken',
        `Username "${username}" sudah terdaftar di Firebase Auth.`
      );
    }
    if (code === 'auth/operation-not-allowed') {
      throw createServiceError(
        400,
        'provider_disabled',
        'Aktifkan provider Email/Password terlebih dahulu di Firebase Console -> Authentication -> Sign-in method.'
      );
    }
    throw createServiceError(400, 'auth_create_failed', 'Gagal membuat kredensial user di Firebase Auth.');
  }

  const nowIso = new Date().toISOString();
  const membership: AppUserRecord & { authEmail: string } = {
    id: createdUid,
    uid: createdUid,
    username,
    fullName,
    email: contactEmail.includes('@') ? contactEmail : authEmail,
    authEmail,
    role: payload.role,
    isActive: payload.isActive !== false,
    allowedMenus: sanitizeAllowedMenus(payload.role, payload.allowedMenus),
    mustResetPassword: Boolean(payload.mustResetPassword),
    invitationPending: false,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  try {
    await runTransaction(db, async (tx) => {
      const checkRes = await tx.get(resRef);
      if (checkRes.exists()) {
        throw createServiceError(409, 'username_taken', 'Username sudah digunakan oleh akun lain.');
      }
      tx.set(doc(db, 'memberships', createdUid), stripUndefinedDeep(membership));
      tx.set(resRef, {
        username,
        uid: createdUid,
        email: membership.email,
        updatedAt: nowIso,
      });
    });
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.CREATE, `memberships/${createdUid}`);
    }
    throw err;
  }

  await appendClientAuditLog('create_user', `Created user ${username} (${membership.role})`, createdUid);
  return { user: membership, invitationLinkGenerated: false };
}

export async function updateUserOnServer(
  uid: string,
  payload: UpdateUserPayload
): Promise<AppUserRecord> {
  const caller = await getCallerMembershipOrThrow();
  if (!canPerformAction(caller, 'manage_users')) {
    throw createServiceError(403, 'forbidden', 'Hanya Super Admin yang dapat mengubah data user.');
  }

  const allUsers = await fetchUsersFromServer();
  const existing = allUsers.find((u) => u.uid === uid);
  if (!existing) {
    throw createServiceError(404, 'user_not_found', 'User tidak ditemukan.');
  }

  const nextRole = payload.role ?? existing.role;
  const nextActive = payload.isActive !== undefined ? Boolean(payload.isActive) : existing.isActive;

  // Guard: never remove or deactivate the last active super_admin
  if (
    existing.role === 'super_admin' &&
    existing.isActive &&
    (nextRole !== 'super_admin' || !nextActive)
  ) {
    const otherActiveSupers = allUsers.filter(
      (u) => u.uid !== uid && u.role === 'super_admin' && u.isActive
    );
    if (otherActiveSupers.length === 0) {
      throw createServiceError(
        409,
        'last_super_admin',
        'Tidak dapat menonaktifkan atau menurunkan role Super Admin aktif terakhir.'
      );
    }
  }

  const nowIso = new Date().toISOString();
  const nextUsername =
    payload.username !== undefined ? normalizeUsernameStrict(payload.username) : existing.username;
  if (!isValidUsername(nextUsername)) {
    throw createServiceError(400, 'invalid_username', 'Format username tidak valid.');
  }

  const updated: AppUserRecord = {
    ...existing,
    username: nextUsername,
    fullName: payload.fullName !== undefined ? trimStr(payload.fullName, 100) : existing.fullName,
    email:
      payload.email !== undefined
        ? trimStr(payload.email, 150).toLowerCase()
        : existing.email,
    role: nextRole,
    isActive: nextActive,
    allowedMenus: sanitizeAllowedMenus(
      nextRole,
      payload.allowedMenus !== undefined ? payload.allowedMenus : existing.allowedMenus
    ),
    mustResetPassword:
      payload.mustResetPassword !== undefined
        ? Boolean(payload.mustResetPassword)
        : Boolean(existing.mustResetPassword),
    updatedAt: nowIso,
  };

  // Password change support in client Firebase Auth
  if (payload.newPassword && payload.newPassword.length > 0) {
    if (payload.newPassword.length < 8) {
      throw createServiceError(400, 'weak_password', 'Password baru minimal 8 karakter.');
    }
    if (auth.currentUser && auth.currentUser.uid === uid) {
      try {
        await updatePassword(auth.currentUser, payload.newPassword);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/requires-recent-login') {
          throw createServiceError(
            401,
            'requires_recent_login',
            'Demi keamanan, silakan logout lalu login kembali sebelum mengganti password Anda sendiri.'
          );
        }
        throw createServiceError(400, 'password_update_failed', 'Gagal memperbarui password akun.');
      }
    } else if (updated.email && !updated.email.endsWith(`@${INTERNAL_AUTH_DOMAIN}`)) {
      await sendPasswordResetEmail(auth, updated.email).catch(() => undefined);
    } else {
      throw createServiceError(
        400,
        'password_reset_self_only',
        'Untuk keamanan Firebase Auth, penggantian password langsung hanya dapat dilakukan untuk akun Anda sendiri atau reset melalui Firebase Console.'
      );
    }
  }

  try {
    await runTransaction(db, async (tx) => {
      const memberRef = doc(db, 'memberships', uid);
      if (nextUsername !== existing.username) {
        const newResRef = doc(db, 'username_reservations', encodeUsernameReservationKey(nextUsername));
        const taken = await tx.get(newResRef);
        if (taken.exists() && taken.data().uid !== uid) {
          throw createServiceError(409, 'username_taken', 'Username sudah digunakan akun lain.');
        }
        tx.delete(doc(db, 'username_reservations', encodeUsernameReservationKey(existing.username)));
        tx.set(newResRef, {
          username: nextUsername,
          uid,
          email: updated.email,
          updatedAt: nowIso,
        });
      }
      tx.update(
        memberRef,
        stripUndefinedDeep({
          username: updated.username,
          fullName: updated.fullName,
          email: updated.email,
          role: updated.role,
          isActive: updated.isActive,
          allowedMenus: updated.allowedMenus,
          mustResetPassword: updated.mustResetPassword,
          updatedAt: updated.updatedAt,
        })
      );
    });
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `memberships/${uid}`);
    }
    throw err;
  }

  await appendClientAuditLog(
    'update_user',
    `Updated user ${updated.username} role=${updated.role} active=${updated.isActive}`,
    uid
  );
  return updated;
}

export async function deleteUserOnServer(uid: string): Promise<void> {
  const caller = await getCallerMembershipOrThrow();
  if (!canPerformAction(caller, 'manage_users')) {
    throw createServiceError(403, 'forbidden', 'Hanya Super Admin yang dapat menghapus user.');
  }
  if (uid === caller.uid) {
    throw createServiceError(
      409,
      'cannot_delete_self',
      'Anda tidak dapat menghapus akun Anda sendiri yang sedang login.'
    );
  }

  const allUsers = await fetchUsersFromServer();
  const target = allUsers.find((u) => u.uid === uid);
  if (!target) {
    throw createServiceError(404, 'user_not_found', 'User tidak ditemukan.');
  }

  if (target.role === 'super_admin' && target.isActive) {
    const otherSupers = allUsers.filter(
      (u) => u.uid !== uid && u.role === 'super_admin' && u.isActive
    );
    if (otherSupers.length === 0) {
      throw createServiceError(
        409,
        'last_super_admin',
        'Tidak dapat menghapus Super Admin aktif terakhir.'
      );
    }
  }

  try {
    await runTransaction(db, async (tx) => {
      tx.delete(doc(db, 'memberships', uid));
      const resRef = doc(db, 'username_reservations', encodeUsernameReservationKey(target.username));
      const resSnap = await tx.get(resRef);
      if (resSnap.exists() && resSnap.data().uid === uid) {
        tx.delete(resRef);
      }
    });
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.DELETE, `memberships/${uid}`);
    }
    throw err;
  }

  await appendClientAuditLog('delete_user', `Deleted user ${target.username}`, uid);
}

// =========================================================================
// BOOTSTRAP & AUTHORIZED DATASET FETCHES (CLIENT FIRESTORE SDK)
// =========================================================================

export interface LocalDatasetVersionHint {
  revision: number;
  clearEpoch: number;
  rowCount: number;
}

export interface PublishedDatasetResponse<T> {
  pointer: DatasetPointer;
  items: T[];
  batchesMeta: Array<{
    uploadId: string;
    fileName: string;
    uploadedAt: string;
    rowCount: number;
    columnCount: number;
    contentHash: string;
    revision: number;
  }>;
  headers?: string[];
  unchanged?: boolean;
}

export interface BootstrapPayload {
  master: {
    dpsList: MasterPcpEntry[];
    depoList: MasterDepoEntry[];
    principalCatalog: MasterPrincipalCatalogEntry[];
    revision: number;
    updatedAt: string;
  } | null;
  orders: PublishedDatasetResponse<ProcessedOrderRow> | null;
  retur: PublishedDatasetResponse<ProcessedReturRow> | null;
  closing: PublishedDatasetResponse<string> | null;
  followUps: FollowUpRecord[] | null;
}

export interface BootstrapOptions {
  includeClosing?: boolean;
  knownLocalVersions?: Partial<Record<DatasetKind, LocalDatasetVersionHint>>;
}

async function fetchChunksByDeterministicIds(
  dataset: DatasetKind,
  uploadId: string,
  expectedChunkCount: number
): Promise<unknown[]> {
  const colName = chunkCollectionName(dataset);
  const items: unknown[] = [];
  const CONCURRENCY = 12;

  for (let start = 0; start < expectedChunkCount; start += CONCURRENCY) {
    const end = Math.min(expectedChunkCount, start + CONCURRENCY);
    const promises: Array<Promise<{ idx: number; items: unknown[] }>> = [];
    for (let idx = start; idx < end; idx++) {
      const chunkDocId = makeChunkDocId(uploadId, idx);
      promises.push(
        (async () => {
          const snap = await getDoc(doc(db, colName, chunkDocId));
          if (!snap.exists()) {
            throw createServiceError(
              500,
              'missing_committed_chunk',
              `Dataset ${dataset} tidak lengkap: chunk ke-${idx + 1} dari ${expectedChunkCount} hilang.`
            );
          }
          const data = snap.data() as {
            status?: string;
            payloadJson?: unknown;
            items?: unknown;
          };
          const decodedItems = decodeChunkItemsPayload(data);
          if (data.status !== 'committed' || !decodedItems) {
            throw createServiceError(
              500,
              'corrupted_chunk',
              `Chunk ke-${idx + 1} pada dataset ${dataset} tidak valid.`
            );
          }
          return { idx, items: decodedItems };
        })()
      );
    }

    const batchResults = await Promise.all(promises);
    batchResults.sort((a, b) => a.idx - b.idx);
    for (const r of batchResults) {
      for (const it of r.items) items.push(it);
    }
  }
  return items;
}

async function fetchLegacyDatasetFallback<T>(
  dataset: DatasetKind,
  basePointer: DatasetPointer,
  signal?: AbortSignal
): Promise<PublishedDatasetResponse<T> | null> {
  const legacyCol = legacyBatchCollectionName(dataset);
  try {
    // Cursor-based pagination with per-page streaming extraction:
    // 1. Avoids Firestore's 128 MiB per-query memory cap on large legacy collections.
    // 2. Discards each raw Firestore snapshot immediately after extraction to prevent Chrome OOM ("Aw, Snap!").
    // 3. Yields to the event loop between pages so the main thread stays responsive (zero Long Tasks).
    let pageSize = dataset === 'closing' ? 8 : 15;
    const MAX_PAGES = 400;
    let lastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
    let docCount = 0;

    const streamedItems: T[] = [];
    let streamedHeaders: string[] = [];
    let streamedFileName = '';
    let streamedUpdatedAt = '';
    const streamedBatchesMeta: PublishedDatasetResponse<T>['batchesMeta'] = [];

    for (let page = 0; page < MAX_PAGES; page++) {
      if (signal?.aborted) return null;

      let snap: QuerySnapshot<DocumentData>;
      while (true) {
        try {
          const q = lastDoc
            ? query(
                collection(db, legacyCol),
                orderBy(documentId()),
                startAfter(lastDoc),
                limit(pageSize)
              )
            : query(collection(db, legacyCol), orderBy(documentId()), limit(pageSize));
          snap = await getDocs(q);
          break;
        } catch (pageErr) {
          if (isQueryMemoryLimitError(pageErr) && pageSize > 1) {
            pageSize = Math.max(1, Math.floor(pageSize / 2));
            continue;
          }
          throw pageErr;
        }
      }

      if (snap.empty) break;

      const pageDocs: Array<{ id: string; data: Record<string, unknown> }> = [];
      snap.forEach((d) => {
        pageDocs.push({ id: d.id, data: (d.data() || {}) as Record<string, unknown> });
      });
      docCount += pageDocs.length;

      // Extract immediately per page and release raw Firestore doc payloads for GC
      const extracted = extractLegacyDatasetBatches<T>(dataset, pageDocs);
      pageDocs.length = 0;

      if (extracted.headers.length > 0 && streamedHeaders.length === 0) {
        streamedHeaders = extracted.headers;
      }
      if (extracted.fileName && !streamedFileName) {
        streamedFileName = extracted.fileName;
      }
      if (extracted.updatedAt && extracted.updatedAt > streamedUpdatedAt) {
        streamedUpdatedAt = extracted.updatedAt;
      }
      for (const it of extracted.items) streamedItems.push(it);
      for (const meta of extracted.batchesMeta) streamedBatchesMeta.push(meta);

      if (snap.size < pageSize) break;
      lastDoc = snap.docs[snap.docs.length - 1];

      // Yield to browser main thread & GC between pages
      await new Promise((r) => setTimeout(r, 0));
    }

    if (docCount === 0 || streamedItems.length === 0) return null;

    const hydratedPointer: DatasetPointer = {
      ...basePointer,
      revision: basePointer.revision,
      clearEpoch: basePointer.clearEpoch,
      rowCount: streamedItems.length,
      chunkCount: docCount,
      fileName: streamedFileName || basePointer.fileName,
      updatedAt: streamedUpdatedAt || basePointer.updatedAt,
      headers: dataset === 'closing' ? streamedHeaders : basePointer.headers,
    };

    return {
      pointer: hydratedPointer,
      items: streamedItems,
      batchesMeta: streamedBatchesMeta,
      headers: dataset === 'closing' ? streamedHeaders : undefined,
    };
  } catch (err) {
    // Non-fatal fallback failure — never break authorized bootstrap if legacy collection is empty/inaccessible
    console.warn(`[AppCekIDH] Legacy fallback read skipped for ${legacyCol}:`, err);
    return null;
  }
}

export async function fetchPublishedDatasetFromServer<T>(
  dataset: DatasetKind,
  signal?: AbortSignal,
  knownLocalVersion?: LocalDatasetVersionHint
): Promise<PublishedDatasetResponse<T>> {
  const ptrPath = `dataset_pointers/${dataset}`;
  let pointer: DatasetPointer = defaultPointer(dataset);
  let pointerExists = false;

  try {
    const ptrSnap = await getDoc(doc(db, 'dataset_pointers', dataset));
    if (ptrSnap.exists()) {
      pointerExists = true;
      pointer = { ...defaultPointer(dataset), ...(ptrSnap.data() as DatasetPointer) };
    }
  } catch (err) {
    classifyAndThrowFirestoreError(err, OperationType.GET, ptrPath);
  }

  // Fast-path cache hit: skip downloading tens/hundreds of MiB when local IDB already holds
  // the exact latest server revision & clearEpoch!
  if (
    knownLocalVersion &&
    knownLocalVersion.revision === pointer.revision &&
    knownLocalVersion.clearEpoch === pointer.clearEpoch &&
    (pointer.revision > 0 || knownLocalVersion.rowCount > 0)
  ) {
    return {
      pointer,
      items: [],
      batchesMeta: [],
      headers: dataset === 'closing' ? pointer.headers : undefined,
      unchanged: true,
    };
  }

  // Orders & Retur (replace-mode): fall back to pre-v2 legacy batches ONLY when v2 pointer
  // has never been created yet (never resurrects data after a v2 upload or explicit Clear).
  if (dataset !== 'closing' && !pointerExists) {
    const legacy = await fetchLegacyDatasetFallback<T>(dataset, pointer, signal);
    if (legacy) {
      return legacy;
    }
  }

  if (dataset === 'closing') {
    // Closing is append-only: preserve pre-v2 legacy `closing_idh_batches` until an Admin
    // explicitly clears Closing (`clearEpoch > 0`), and seamlessly append any v2 batches after it!
    const legacyClosing =
      pointer.clearEpoch === 0
        ? await fetchLegacyDatasetFallback<string>('closing', pointer, signal)
        : null;

    const batchIds = pointer.committedBatchIds || [];
    const v2Items: string[] = [];
    const v2BatchesMeta: PublishedDatasetResponse<T>['batchesMeta'] = [];

    for (const batchId of batchIds) {
      const mSnap = await getDoc(doc(db, 'dataset_manifests', batchId));
      if (!mSnap.exists()) {
        throw createServiceError(
          500,
          'corrupted_dataset_manifest',
          `Manifest Closing terkomit (${batchId}) tidak ditemukan.`
        );
      }
      const manifest = mSnap.data() as DatasetManifest;
      if (manifest.status !== 'committed') {
        throw createServiceError(
          500,
          'corrupted_dataset_manifest',
          `Manifest Closing (${batchId}) belum berstatus committed.`
        );
      }
      const chunkItems = await fetchChunksByDeterministicIds(
        'closing',
        batchId,
        manifest.expectedChunkCount
      );
      for (const it of chunkItems) v2Items.push(String(it));
      v2BatchesMeta.push({
        uploadId: manifest.uploadId,
        fileName: manifest.fileName,
        uploadedAt: manifest.committedAt || manifest.createdAt,
        rowCount: manifest.rowCount,
        columnCount: Array.isArray(manifest.meta?.headers)
          ? (manifest.meta?.headers as string[]).length
          : (pointer.headers || []).length,
        contentHash: manifest.contentHash || '',
        revision: manifest.revision,
      });
    }

    const merged = mergeClosingBatchDatasets(
      legacyClosing
        ? {
            headers: legacyClosing.headers || [],
            items: legacyClosing.items,
            batchesMeta: legacyClosing.batchesMeta,
          }
        : null,
      v2Items.length > 0 || v2BatchesMeta.length > 0
        ? {
            headers: pointer.headers || [],
            items: v2Items,
            batchesMeta: v2BatchesMeta,
          }
        : null
    );

    const effectivePointer: DatasetPointer = {
      ...pointer,
      rowCount: merged.items.length,
      headers: merged.headers,
      fileName: pointer.fileName || legacyClosing?.pointer.fileName || '',
    };

    return {
      pointer: effectivePointer,
      items: merged.items as unknown as T[],
      batchesMeta: merged.batchesMeta,
      headers: merged.headers,
    };
  }

  // Orders & Retur: single active committed uploadId
  if (!pointer.activeUploadId) {
    return { pointer, items: [], batchesMeta: [] };
  }

  const mSnap = await getDoc(doc(db, 'dataset_manifests', pointer.activeUploadId));
  if (!mSnap.exists()) {
    throw createServiceError(
      500,
      'corrupted_dataset_manifest',
      `Manifest aktif untuk ${dataset} tidak ditemukan.`
    );
  }
  const manifest = mSnap.data() as DatasetManifest;
  if (manifest.status !== 'committed') {
    throw createServiceError(
      500,
      'corrupted_dataset_manifest',
      `Manifest aktif untuk ${dataset} belum berstatus committed.`
    );
  }

  const chunkItems = await fetchChunksByDeterministicIds(
    dataset,
    manifest.uploadId,
    manifest.expectedChunkCount
  );

  return {
    pointer,
    items: chunkItems as T[],
    batchesMeta: [
      {
        uploadId: manifest.uploadId,
        fileName: manifest.fileName,
        uploadedAt: manifest.committedAt || manifest.createdAt,
        rowCount: manifest.rowCount,
        columnCount: 0,
        contentHash: manifest.contentHash || '',
        revision: manifest.revision,
      },
    ],
  };
}

async function fetchMasterDataDirect(): Promise<NonNullable<BootstrapPayload['master']>> {
  try {
    const [pcpSnap, depoSnap, catSnap] = await Promise.all([
      getDocs(query(collection(db, 'master_pcp'), limit(2000))),
      getDocs(query(collection(db, 'master_depo'), limit(2000))),
      getDocs(query(collection(db, 'master_principal_catalog'), limit(2000))),
    ]);

    const dpsList: MasterPcpEntry[] = [];
    pcpSnap.forEach((d) => dpsList.push({ ...(d.data() as MasterPcpEntry), id: d.id }));

    const depoList: MasterDepoEntry[] = [];
    depoSnap.forEach((d) => depoList.push({ ...(d.data() as MasterDepoEntry), id: d.id }));

    const principalCatalog: MasterPrincipalCatalogEntry[] = [];
    catSnap.forEach((d) =>
      principalCatalog.push({ ...(d.data() as MasterPrincipalCatalogEntry), id: d.id })
    );

    return {
      dpsList,
      depoList,
      principalCatalog,
      revision: dpsList.length + depoList.length + principalCatalog.length,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'master_pcp');
    }
    throw err;
  }
}

async function fetchFollowUpsDirect(): Promise<FollowUpRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'follow_up_orders'), limit(5000)));
    const list: FollowUpRecord[] = [];
    snap.forEach((d) => list.push({ ...(d.data() as FollowUpRecord), docId: d.id }));
    return list;
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.LIST, 'follow_up_orders');
    }
    throw err;
  }
}

export async function fetchAuthorizedBootstrap(
  signal?: AbortSignal,
  options?: BootstrapOptions
): Promise<BootstrapPayload> {
  const membership = await getCallerMembershipOrThrow();
  const includeClosing = options?.includeClosing !== false;
  const known = options?.knownLocalVersions;

  const canReadMaster =
    canAccessMenu(membership, 'master') ||
    canAccessMenu(membership, 'transaksi') ||
    canAccessMenu(membership, 'retur') ||
    canAccessMenu(membership, 'closing');
  const canReadOrders = canAccessMenu(membership, 'transaksi');
  const canReadRetur = canAccessMenu(membership, 'retur');
  const canReadClosing = includeClosing && canAccessMenu(membership, 'closing');
  const canReadFollowUps =
    canAccessMenu(membership, 'followup') && (canReadOrders || canReadRetur);

  const [master, orders, retur, closing, followUps] = await Promise.all([
    canReadMaster ? fetchMasterDataDirect() : Promise.resolve(null),
    canReadOrders
      ? fetchPublishedDatasetFromServer<ProcessedOrderRow>('orders', signal, known?.orders)
      : Promise.resolve(null),
    canReadRetur
      ? fetchPublishedDatasetFromServer<ProcessedReturRow>('retur', signal, known?.retur)
      : Promise.resolve(null),
    canReadClosing
      ? fetchPublishedDatasetFromServer<string>('closing', signal, known?.closing)
      : Promise.resolve(null),
    canReadFollowUps ? fetchFollowUpsDirect() : Promise.resolve(null),
  ]);

  return { master, orders, retur, closing, followUps };
}

// =========================================================================
// VERSIONED STAGING & ATOMIC PUBLISH (CLIENT FIRESTORE SDK + CAS LOCK)
// =========================================================================

export interface StagedPublishResult {
  uploadId: string;
  pointer: DatasetPointer;
  rowCount: number;
  chunkCount: number;
  duplicateSkipped?: boolean;
}

export async function publishVersionedDatasetToServer<T>(params: {
  dataset: DatasetKind;
  items: T[];
  fileName: string;
  baseRevision: number;
  clientClearEpoch?: number;
  uploadId?: string;
  contentHash?: string;
  source?: string;
  meta?: Record<string, unknown>;
  onProgress?: (percent: number, message: string) => void;
}): Promise<StagedPublishResult> {
  const caller = await getCallerMembershipOrThrow();
  const uid = caller.uid;

  const uploadId = sanitizeDocId(params.uploadId || generateUploadId(params.dataset), params.dataset, 0);
  const safeFileName = trimUtf8(params.fileName, 260);

  params.onProgress?.(3, 'Menyiapkan & mengompresi paket data...');
  // Yield one tick so React paints the progress bar immediately before packing large CSVs
  await new Promise((r) => setTimeout(r, 0));

  const chunks = await packItemsIntoByteBoundedChunksAsync(params.items, {
    onPackProgress: (done, total) => {
      const packPct = 3 + Math.round((done / Math.max(1, total)) * 9);
      params.onProgress?.(
        packPct,
        `Menyiapkan paket data (${done.toLocaleString('id-ID')} / ${total.toLocaleString('id-ID')} baris)...`
      );
    },
  });

  const checksum = computeChunkManifestChecksum(
    chunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
  );
  const contentHash =
    params.contentHash ||
    computeContentHash([params.dataset, String(params.items.length), checksum]);
  const nowIso = new Date().toISOString();
  const colName = chunkCollectionName(params.dataset);
  const ptrRef = doc(db, 'dataset_pointers', params.dataset);
  const manifestRef = doc(db, 'dataset_manifests', uploadId);

  params.onProgress?.(14, 'Membuat sesi staging aman di Firestore...');

  // 1. Verify current pointer (CAS revision, clearEpoch, duplicate Closing hash) & create staging manifest
  let ptrSnap;
  try {
    ptrSnap = await getDoc(ptrRef);
  } catch (err) {
    classifyAndThrowFirestoreError(err, OperationType.GET, `dataset_pointers/${params.dataset}`);
  }

  const pointer = ptrSnap.exists()
    ? { ...defaultPointer(params.dataset), ...(ptrSnap.data() as DatasetPointer) }
    : defaultPointer(params.dataset);

  if (
    params.clientClearEpoch !== undefined &&
    params.clientClearEpoch < pointer.clearEpoch
  ) {
    throw createServiceError(
      409,
      'stale_clear_epoch',
      'Data telah dibersihkan oleh admin setelah unggahan ini diantrekan. Unggahan lama dibatalkan agar data tidak muncul kembali.'
    );
  }
  if (params.baseRevision !== pointer.revision) {
    throw createServiceError(
      409,
      'revision_conflict',
      `Konflik revisi dataset (${params.dataset}): revisi server ${pointer.revision}, revisi klien ${params.baseRevision}. Muat ulang data terbaru sebelum memublikasikan.`
    );
  }

  const existingManifestSnap = await getDoc(manifestRef);
  if (existingManifestSnap.exists()) {
    const existingManifest = existingManifestSnap.data() as DatasetManifest;
    if (existingManifest.status === 'committed') {
      params.onProgress?.(100, 'Batch sudah terpublikasi sebelumnya (idempoten).');
      return {
        uploadId,
        pointer,
        rowCount: params.items.length,
        chunkCount: chunks.length,
        duplicateSkipped: true,
      };
    }
  }

  if (
    params.dataset === 'closing' &&
    contentHash &&
    (pointer.committedContentHashes || []).includes(contentHash)
  ) {
    throw createServiceError(
      409,
      'duplicate_closing_file',
      `File "${safeFileName}" terdeteksi duplikat (konten identik sudah pernah diunggah ke Data Closing IDH).`
    );
  }

  const manifestDoc: DatasetManifest = {
    schemaVersion: DATASET_SCHEMA_VERSION,
    dataset: params.dataset,
    uploadId,
    revision: Math.trunc(pointer.revision + 1),
    baseRevision: Math.trunc(params.baseRevision),
    previousUploadId: pointer.activeUploadId,
    status: 'staging',
    rowCount: Math.trunc(params.items.length),
    expectedChunkCount: Math.trunc(chunks.length),
    checksum: trimStr(checksum, 128),
    fileName: safeFileName,
    contentHash: trimStr(contentHash, 128),
    createdByUid: uid,
    createdAt: nowIso,
    meta: params.meta ? stripUndefinedDeep(params.meta) : undefined,
  };

  try {
    await setDoc(manifestRef, stripUndefinedDeep(manifestDoc));
  } catch (err) {
    classifyAndThrowFirestoreError(err, OperationType.CREATE, `dataset_manifests/${uploadId}`);
  }

  // 2. Upload each byte-bounded chunk as compact `payloadJson` (zero nested-map Firestore index overhead)
  //    using bounded parallel workers (6x faster than sequential writes)
  const uploadedChunkIds: string[] = [];
  try {
    const UPLOAD_CONCURRENCY = 6;
    let nextIdx = 0;
    let completedCount = 0;
    let firstWorkerError: unknown = null;

    const uploadWorker = async () => {
      while (nextIdx < chunks.length && !firstWorkerError) {
        const myIdx = nextIdx++;
        const chunk = chunks[myIdx];
        const payloadJson = JSON.stringify(chunk.items);
        const byteSize = utf8ByteLength(payloadJson);
        if (byteSize > MAX_CHUNK_UTF8_BYTES) {
          throw createServiceError(
            413,
            'chunk_too_large',
            `Ukuran paket data ke-${myIdx + 1} melebihi batas aman (${Math.ceil(byteSize / 1024)} KiB).`
          );
        }

        const chunkDocId = makeChunkDocId(uploadId, chunk.chunkIndex);
        await withBoundedTransientRetry(async () => {
          try {
            // Write each chunk ONCE with status='committed' (atomic visibility is gated by
            // dataset_manifests/{uploadId}='staging' and dataset_pointers/{dataset} CAS flip).
            // This avoids Firestore's 10 MiB writeBatch transaction limit and cuts write units by 50%.
            await setDoc(doc(db, colName, chunkDocId), {
              chunkDocId,
              dataset: params.dataset,
              uploadId,
              chunkIndex: Math.trunc(chunk.chunkIndex),
              status: 'committed',
              checksum: trimStr(chunk.checksum, 128),
              byteSize: Math.trunc(byteSize),
              encoding: 'json_v1',
              itemCount: Math.trunc(chunk.items.length),
              payloadJson,
              createdByUid: uid,
              createdAt: nowIso,
            });
          } catch (err) {
            classifyAndThrowFirestoreError(err, OperationType.CREATE, `${colName}/${chunkDocId}`);
          }
        });

        uploadedChunkIds.push(chunkDocId);
        completedCount += 1;
        const pct = 15 + Math.round((completedCount / Math.max(1, chunks.length)) * 77);
        params.onProgress?.(
          pct,
          `Mengunggah paket ${completedCount}/${chunks.length} (${Math.ceil(byteSize / 1024)} KiB)...`
        );
      }
    };

    const workerCount = Math.min(UPLOAD_CONCURRENCY, Math.max(1, chunks.length));
    await Promise.all(
      Array.from({ length: workerCount }, () =>
        uploadWorker().catch((err) => {
          if (!firstWorkerError) firstWorkerError = err;
          throw err;
        })
      )
    );

    // 3. Atomic CAS transaction: flip manifest -> committed and pointer -> revision + 1
    //    (Touches ONLY 2 small metadata docs ~12 KiB, never exceeding Firestore's 10 MiB transaction limit!)
    params.onProgress?.(94, 'Memublikasikan versi baru secara atomik...');
    const committedAt = new Date().toISOString();
    let nextPointer: DatasetPointer;
    try {
      nextPointer = await runTransaction(db, async (tx) => {
        const livePtrSnap = await tx.get(ptrRef);
        const livePtr = livePtrSnap.exists()
          ? { ...defaultPointer(params.dataset), ...(livePtrSnap.data() as DatasetPointer) }
          : defaultPointer(params.dataset);

        if (livePtr.revision !== params.baseRevision) {
          throw createServiceError(
            409,
            'revision_conflict',
            `Publikasi ditolak karena ada pembaruan lain yang lebih baru (revisi server ${livePtr.revision}, revisi dasar ${params.baseRevision}).`
          );
        }

        let updatedPointer: DatasetPointer;
        if (params.dataset === 'closing') {
          const existingBatches = [...(livePtr.committedBatchIds || []), uploadId];
          const existingHashes = [
            ...(livePtr.committedContentHashes || []),
            ...(contentHash ? [contentHash] : []),
          ];
          const existingHeaders = Array.isArray(livePtr.headers) ? [...livePtr.headers] : [];
          const newHeaders = Array.isArray(params.meta?.headers)
            ? (params.meta?.headers as string[])
            : [];
          const mergedHeaders = [...existingHeaders];
          for (const h of newHeaders) {
            if (!mergedHeaders.includes(h)) mergedHeaders.push(h);
          }

          updatedPointer = {
            dataset: 'closing',
            activeUploadId: uploadId,
            previousUploadId: livePtr.activeUploadId,
            revision: Math.trunc(livePtr.revision + 1),
            clearEpoch: Math.trunc(livePtr.clearEpoch),
            rowCount: Math.trunc(livePtr.rowCount + params.items.length),
            chunkCount: Math.trunc(livePtr.chunkCount + chunks.length),
            fileName: safeFileName,
            updatedAt: committedAt,
            updatedByUid: uid,
            committedBatchIds: existingBatches,
            committedContentHashes: existingHashes,
            headers: mergedHeaders,
          };
        } else {
          updatedPointer = {
            dataset: params.dataset,
            activeUploadId: uploadId,
            previousUploadId: livePtr.activeUploadId,
            revision: Math.trunc(livePtr.revision + 1),
            clearEpoch: Math.trunc(livePtr.clearEpoch),
            rowCount: Math.trunc(params.items.length),
            chunkCount: Math.trunc(chunks.length),
            fileName: safeFileName,
            updatedAt: committedAt,
            updatedByUid: uid,
          };
        }

        tx.update(manifestRef, { status: 'committed', committedAt });
        tx.set(ptrRef, stripUndefinedDeep(updatedPointer));
        return updatedPointer;
      });
    } catch (err) {
      classifyAndThrowFirestoreError(err, OperationType.WRITE, `dataset_pointers/${params.dataset}`);
    }

    await appendClientAuditLog(
      `commit_${params.dataset}`,
      `Committed ${params.dataset} rev=${nextPointer.revision} rows=${params.items.length} chunks=${chunks.length}`,
      uploadId
    );

    params.onProgress?.(100, 'Tersinkron penuh!');
    return {
      uploadId,
      pointer: nextPointer,
      rowCount: params.items.length,
      chunkCount: chunks.length,
    };
  } catch (err) {
    // Best-effort abort & cleanup of uploaded chunks in tiny 6-doc batches (<= 2.4 MiB << 10 MiB limit);
    // active published pointer remains untouched.
    try {
      await updateDoc(manifestRef, { status: 'aborted' }).catch(() => undefined);
      if (uploadedChunkIds.length > 0) {
        const cleanupOps = uploadedChunkIds.map((chunkDocId) => (batch: WriteBatch) => {
          batch.delete(doc(db, colName, chunkDocId));
        });
        await commitBatchesWithFreshRetry(cleanupOps, colName, 6).catch(() => undefined);
      }
    } catch {
      // Ignore abort cleanup failure
    }
    throw err;
  }
}

export async function clearDatasetOnServer(params: {
  dataset: DatasetKind;
  baseRevision: number;
  reason?: string;
}): Promise<DatasetPointer> {
  const caller = await getCallerMembershipOrThrow();
  const uid = caller.uid;
  const ptrRef = doc(db, 'dataset_pointers', params.dataset);
  const nowIso = new Date().toISOString();

  try {
    const cleared = await runTransaction(db, async (tx) => {
      const snap = await tx.get(ptrRef);
      const current = snap.exists()
        ? { ...defaultPointer(params.dataset), ...(snap.data() as DatasetPointer) }
        : defaultPointer(params.dataset);

      if (params.baseRevision !== current.revision) {
        throw createServiceError(
          409,
          'revision_conflict',
          `Clear ditolak karena revisi berubah (server ${current.revision}, klien ${params.baseRevision}).`
        );
      }

      const next: DatasetPointer = {
        dataset: params.dataset,
        activeUploadId: null,
        previousUploadId: current.activeUploadId,
        revision: Math.trunc(current.revision + 1),
        clearEpoch: Math.trunc(current.clearEpoch + 1),
        rowCount: 0,
        chunkCount: 0,
        fileName: '',
        updatedAt: nowIso,
        updatedByUid: uid,
        committedBatchIds: [],
        committedContentHashes: [],
        headers: [],
      };
      tx.set(ptrRef, stripUndefinedDeep(next));
      return next;
    });

    await appendClientAuditLog(
      `clear_${params.dataset}`,
      `Cleared ${params.dataset} (clearEpoch=${cleared.clearEpoch})`,
      params.dataset
    );
    return cleared;
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `dataset_pointers/${params.dataset}`);
    }
    throw err;
  }
}

// =========================================================================
// MASTER DATA & FOLLOW-UP MUTATIONS (CLIENT FIRESTORE SDK)
// =========================================================================

export async function syncMasterDataToServer(params: {
  dpsList: MasterPcpEntry[];
  depoList: MasterDepoEntry[];
  principalCatalog: MasterPrincipalCatalogEntry[];
}): Promise<{
  dpsList: MasterPcpEntry[];
  depoList: MasterDepoEntry[];
  principalCatalog: MasterPrincipalCatalogEntry[];
  revision: number;
  updatedAt: string;
}> {
  const nowIso = new Date().toISOString();

  const normalizedDps: MasterPcpEntry[] = params.dpsList.map((item, idx) => ({
    id: sanitizeDocId(item.id, 'pcp', idx),
    titikKirim: trimStr(item.titikKirim, 160),
    principal: trimStr(item.principal, 160),
    prdOk: trimStr(item.prdOk, 160),
    divisi: item.divisi ? trimStr(item.divisi, 120) : undefined,
    admin: trimStr(item.admin, 120),
    nd: item.nd ? trimStr(item.nd, 80) : undefined,
    noHp: item.noHp ? trimStr(item.noHp, 60) : undefined,
  }));

  const normalizedDepo: MasterDepoEntry[] = params.depoList.map((item, idx) => ({
    id: sanitizeDocId(item.id || item.titikKirim, 'depo', idx),
    titikKirim: trimStr(item.titikKirim, 160),
    area: trimStr(item.area, 160),
    alamat: item.alamat ? trimStr(item.alamat, 500) : undefined,
    latLong: item.latLong ? trimStr(item.latLong, 120) : undefined,
    admint: trimStr(item.admint, 120),
    noHp: item.noHp ? trimStr(item.noHp, 60) : undefined,
  }));

  const normalizedCatalog: MasterPrincipalCatalogEntry[] = params.principalCatalog.map(
    (item, idx) => ({
      id: sanitizeDocId(item.id, 'cat', idx),
      principal: trimStr(item.principal, 160),
      prdOk: trimStr(item.prdOk, 160),
      divisi: trimStr(item.divisi, 120),
      nd: item.nd ? trimStr(item.nd, 80) : undefined,
    })
  );

  const [existingPcp, existingDepo, existingCat] = await Promise.all([
    getDocs(collection(db, 'master_pcp')),
    getDocs(collection(db, 'master_depo')),
    getDocs(collection(db, 'master_principal_catalog')),
  ]);

  const ops: Array<(batch: WriteBatch) => void> = [];

  const nextPcpIds = new Set(normalizedDps.map((d) => d.id));
  existingPcp.forEach((d) => {
    if (!nextPcpIds.has(d.id)) ops.push((b) => b.delete(d.ref));
  });
  for (const item of normalizedDps) {
    ops.push((b) =>
      b.set(doc(db, 'master_pcp', item.id), stripUndefinedDeep({ ...item, updatedAt: nowIso }))
    );
  }

  const nextDepoIds = new Set(normalizedDepo.map((d) => d.id!));
  existingDepo.forEach((d) => {
    if (!nextDepoIds.has(d.id)) ops.push((b) => b.delete(d.ref));
  });
  for (const item of normalizedDepo) {
    ops.push((b) =>
      b.set(doc(db, 'master_depo', item.id!), stripUndefinedDeep({ ...item, updatedAt: nowIso }))
    );
  }

  const nextCatIds = new Set(normalizedCatalog.map((d) => d.id));
  existingCat.forEach((d) => {
    if (!nextCatIds.has(d.id)) ops.push((b) => b.delete(d.ref));
  });
  for (const item of normalizedCatalog) {
    ops.push((b) =>
      b.set(
        doc(db, 'master_principal_catalog', item.id),
        stripUndefinedDeep({ ...item, updatedAt: nowIso })
      )
    );
  }

  await commitBatchesWithFreshRetry(ops, 'master_pcp');
  await appendClientAuditLog(
    'replace_master_data',
    `Updated master (dps=${normalizedDps.length}, depo=${normalizedDepo.length}, catalog=${normalizedCatalog.length})`
  );

  return {
    dpsList: normalizedDps,
    depoList: normalizedDepo,
    principalCatalog: normalizedCatalog,
    revision: Date.now(),
    updatedAt: nowIso,
  };
}

export async function confirmFollowUpsOnServer(params: {
  records: Array<Omit<FollowUpRecord, 'updatedAt' | 'updatedByUid'>>;
  preserveConfirmedAndNotes?: boolean;
}): Promise<FollowUpRecord[]> {
  const caller = await getCallerMembershipOrThrow();
  const uid = caller.uid;
  const nowIso = new Date().toISOString();
  const preserve = params.preserveConfirmedAndNotes !== false;

  const existingList = await fetchFollowUpsDirect();
  const existingMap = new Map(existingList.map((r) => [r.docId, r]));

  const saved: FollowUpRecord[] = [];
  const ops: Array<(batch: WriteBatch) => void> = [];

  for (let i = 0; i < params.records.length; i++) {
    const incoming = params.records[i];
    const docId = sanitizeDocId(incoming.docId, 'fu', i);
    const existing = existingMap.get(docId);

    let nextStatus = incoming.status;
    let nextNotes = trimStr(incoming.notes || '', 1000);
    if (preserve && existing) {
      if (existing.status === 'confirmed' && incoming.status === 'wa_sent') {
        nextStatus = 'confirmed';
      }
      if (existing.notes && !nextNotes) {
        nextNotes = trimStr(existing.notes, 1000);
      }
    }

    const record: FollowUpRecord = stripUndefinedDeep({
      docId,
      targetType: incoming.targetType === 'retur' ? 'retur' : 'order',
      businessId: trimStr(incoming.businessId || docId, 160),
      noPoIdh: trimStr(incoming.noPoIdh, 120),
      principal: trimStr(incoming.principal, 160),
      prodOk: trimStr(incoming.prodOk, 160),
      namaPelanggan: trimStr(incoming.namaPelanggan, 200),
      titikKirim: trimStr(incoming.titikKirim, 160),
      admint: trimStr(incoming.admint, 120),
      hpAdmin: incoming.hpAdmin ? trimStr(incoming.hpAdmin, 40) : undefined,
      status: nextStatus,
      notes: nextNotes,
      followedUpAt: trimStr(incoming.followedUpAt || nowIso, 64),
      updatedAt: nowIso,
      updatedByUid: uid,
    });

    saved.push(record);
    ops.push((b) => b.set(doc(db, 'follow_up_orders', docId), record));
  }

  await commitBatchesWithFreshRetry(ops, 'follow_up_orders');
  await appendClientAuditLog('upsert_followups', `Upserted ${saved.length} follow-up records`);
  return saved;
}

export async function updateFollowUpOnServer(
  docId: string,
  patch: { status?: FollowUpStatus; notes?: string }
): Promise<FollowUpRecord> {
  const caller = await getCallerMembershipOrThrow();
  const uid = caller.uid;
  const nowIso = new Date().toISOString();
  const ref = doc(db, 'follow_up_orders', docId);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      throw createServiceError(404, 'followup_not_found', 'Catatan follow-up tidak ditemukan.');
    }
    const existing = snap.data() as FollowUpRecord;
    const updated: FollowUpRecord = {
      ...existing,
      docId,
      status: patch.status ?? existing.status,
      notes: patch.notes !== undefined ? trimStr(patch.notes, 1000) : existing.notes || '',
      updatedAt: nowIso,
      updatedByUid: uid,
    };

    await updateDoc(
      ref,
      stripUndefinedDeep({
        status: updated.status,
        notes: updated.notes,
        updatedAt: updated.updatedAt,
        updatedByUid: updated.updatedByUid,
      })
    );
    return updated;
  } catch (err) {
    if ((err as ApiErrorDetail)?.status) throw err;
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.UPDATE, `follow_up_orders/${docId}`);
    }
    throw err;
  }
}

export async function deleteFollowUpOnServer(docId: string): Promise<void> {
  const path = `follow_up_orders/${docId}`;
  try {
    await deleteDoc(doc(db, 'follow_up_orders', docId));
    await appendClientAuditLog('delete_followup', 'Deleted follow-up record', docId);
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      handleFirestoreError(err, OperationType.DELETE, path);
    }
    throw err;
  }
}

/**
 * Helper converting Published Closing response into ClosingDataset structure.
 */
export function publishedClosingToDataset(
  published: PublishedDatasetResponse<string> | null
): ClosingDataset {
  if (!published) {
    return { headers: [], compactLines: [], batches: [], revision: 0 };
  }
  return {
    headers: published.headers || published.pointer.headers || [],
    compactLines: published.items || [],
    batches: (published.batchesMeta || []).map((b) => ({
      id: b.uploadId,
      uploadId: b.uploadId,
      fileName: b.fileName,
      uploadedAt: b.uploadedAt,
      rowCount: b.rowCount,
      columnCount: b.columnCount,
      contentHash: b.contentHash,
      revision: b.revision,
    })),
    revision: published.pointer.revision,
  };
}
