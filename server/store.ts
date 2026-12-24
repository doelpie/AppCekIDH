import { initializeApp, getApps, getApp, type App as AdminApp } from 'firebase-admin/app';
import { getAuth, type Auth as AdminAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore as AdminFirestore } from 'firebase-admin/firestore';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AppUserRecord,
  MasterDepoEntry,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry,
  MenuPermissionKey,
  ProcessedOrderRow,
  ProcessedReturRow,
  UserRole,
} from '../src/types';
import {
  DATASET_SCHEMA_VERSION,
  MAX_CHUNK_UTF8_BYTES,
  computeChunkManifestChecksum,
  stripUndefinedDeep,
  utf8ByteLength,
  type DatasetKind,
  type DatasetManifest,
  type DatasetPointer,
} from '../src/utils/datasetVersioning';
import {
  encodeUsernameReservationKey,
  isValidUsername,
  normalizeUsernameStrict,
  sanitizeAllowedMenus,
} from '../src/utils/rbac';

export const REQUIRED_DATABASE_ID = 'cekorderidhlookup';

export type FollowUpRecordStatus = 'pending' | 'wa_sent' | 'confirmed' | 'canceled';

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
  status: FollowUpRecordStatus;
  notes: string;
  followedUpAt: string;
  updatedAt: string;
  updatedByUid: string;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  actorUid: string;
  targetId?: string;
  summary: string;
  createdAt: string;
}

export interface VerifiedIdTokenResult {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  signInProvider?: string;
  isAnonymous: boolean;
  disabled?: boolean;
}

export interface ServerAuthAdapter {
  verifyIdToken(token: string, checkRevoked: boolean): Promise<VerifiedIdTokenResult>;
  createAuthUser(params: {
    email: string;
    password?: string;
    displayName: string;
    disabled?: boolean;
  }): Promise<{ uid: string }>;
  updateAuthUser(
    uid: string,
    params: { email?: string; password?: string; displayName?: string; disabled?: boolean }
  ): Promise<void>;
  deleteAuthUser(uid: string): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
  generatePasswordResetLink?(email: string): Promise<string | null>;
}

export interface UsernameReservationRecord {
  username: string;
  uid: string;
  email: string;
  updatedAt: string;
}

export interface StoredChunkDoc {
  chunkDocId: string;
  dataset: DatasetKind;
  uploadId: string;
  chunkIndex: number;
  status: 'staging' | 'committed' | 'aborted';
  checksum: string;
  byteSize: number;
  items: unknown[];
  createdByUid: string;
  createdAt: string;
}

export interface PublishedDatasetResult {
  pointer: DatasetPointer;
  manifest: DatasetManifest | null;
  items: unknown[];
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
}

export interface MasterDataBundle {
  dpsList: MasterPcpEntry[];
  depoList: MasterDepoEntry[];
  principalCatalog: MasterPrincipalCatalogEntry[];
  revision: number;
  updatedAt: string;
}

export class StoreError extends Error {
  statusCode: number;
  code: string;
  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface AppServerStore {
  // Identity & Membership
  getMembership(uid: string): Promise<AppUserRecord | null>;
  listMemberships(): Promise<AppUserRecord[]>;
  resolveUsernameReservation(normalizedUsername: string): Promise<UsernameReservationRecord | null>;
  touchLastLogin(uid: string, nowIso: string): Promise<AppUserRecord>;
  enrollFirstSuperAdmin(record: {
    uid: string;
    username: string;
    fullName: string;
    email: string;
    nowIso: string;
  }): Promise<AppUserRecord>;
  createMembershipAtomic(
    record: Omit<AppUserRecord, 'id'>,
    actorUid: string
  ): Promise<AppUserRecord>;
  updateMembershipAtomic(
    uid: string,
    patch: {
      username?: string;
      fullName?: string;
      email?: string;
      role?: UserRole;
      allowedMenus?: MenuPermissionKey[];
      isActive?: boolean;
      mustResetPassword?: boolean;
      invitationPending?: boolean;
    },
    actorUid: string,
    nowIso: string
  ): Promise<AppUserRecord>;
  deleteMembershipAtomic(uid: string, actorUid: string, nowIso: string): Promise<void>;

  // Versioned Datasets (Orders, Retur, Closing)
  getDatasetPointer(dataset: DatasetKind): Promise<DatasetPointer>;
  initStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    baseRevision: number;
    clientClearEpoch?: number;
    rowCount: number;
    expectedChunkCount: number;
    checksum: string;
    fileName: string;
    contentHash: string;
    createdByUid: string;
    nowIso: string;
    meta?: Record<string, unknown>;
  }): Promise<{ manifest: DatasetManifest; duplicateSkipped?: boolean }>;
  writeStageChunk(params: {
    dataset: DatasetKind;
    uploadId: string;
    chunkIndex: number;
    checksum: string;
    items: unknown[];
    actorUid: string;
    nowIso: string;
  }): Promise<void>;
  commitStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<{ pointer: DatasetPointer; manifest: DatasetManifest }>;
  abortStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<void>;
  getPublishedDataset(dataset: DatasetKind): Promise<PublishedDatasetResult>;
  clearDatasetAtomic(params: {
    dataset: DatasetKind;
    baseRevision: number;
    reason?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<DatasetPointer>;

  // Master Data
  getMasterData(): Promise<MasterDataBundle>;
  replaceMasterDataAtomic(params: {
    dpsList: MasterPcpEntry[];
    depoList: MasterDepoEntry[];
    principalCatalog: MasterPrincipalCatalogEntry[];
    actorUid: string;
    nowIso: string;
  }): Promise<MasterDataBundle>;

  // Follow-ups
  listFollowUps(): Promise<FollowUpRecord[]>;
  upsertFollowUpsAtomic(params: {
    records: Array<Omit<FollowUpRecord, 'updatedAt' | 'updatedByUid'>>;
    preserveConfirmedAndNotes: boolean;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord[]>;
  updateFollowUpStatus(params: {
    docId: string;
    status?: FollowUpRecordStatus;
    notes?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord>;
  deleteFollowUp(docId: string, actorUid: string, nowIso: string): Promise<void>;

  // Audit
  appendAuditLog(entry: Omit<AuditLogEntry, 'id'>): Promise<void>;
  listAuditLogs(limit?: number): Promise<AuditLogEntry[]>;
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

function chunkCollectionName(dataset: DatasetKind): string {
  if (dataset === 'orders') return 'uploaded_orders_chunks';
  if (dataset === 'retur') return 'uploaded_retur_chunks';
  return 'closing_idh_chunks';
}

function makeChunkDocId(uploadId: string, chunkIndex: number): string {
  return `${uploadId}_chunk_${String(chunkIndex).padStart(5, '0')}`;
}

/**
 * In-memory atomic store for local development & automated tests.
 * Uses a simple promise mutex to serialize critical sections cleanly so concurrent
 * tests (e.g. two simultaneous demotions of the last super_admin, or concurrent publishes)
 * behave deterministically just like Firestore transactions.
 */
export class InMemoryAppServerStore implements AppServerStore {
  private memberships = new Map<string, AppUserRecord>();
  private usernameReservations = new Map<string, UsernameReservationRecord>();
  private pointers = new Map<DatasetKind, DatasetPointer>([
    ['orders', defaultPointer('orders')],
    ['retur', defaultPointer('retur')],
    ['closing', defaultPointer('closing')],
  ]);
  private manifests = new Map<string, DatasetManifest>();
  private chunks = new Map<string, StoredChunkDoc>();
  private masterData: MasterDataBundle = {
    dpsList: [],
    depoList: [],
    principalCatalog: [],
    revision: 0,
    updatedAt: '',
  };
  private followUps = new Map<string, FollowUpRecord>();
  private auditLogs: AuditLogEntry[] = [];
  private mutex: Promise<void> = Promise.resolve();

  private runExclusive<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.mutex.then(() => fn());
    this.mutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  /** Test helper to simulate corrupt/missing chunk in storage */
  public __deleteChunkForTest(uploadId: string, chunkIndex: number): void {
    this.chunks.delete(makeChunkDocId(uploadId, chunkIndex));
  }

  /** Test helper to inspect raw chunk count */
  public __getChunksForUpload(uploadId: string): StoredChunkDoc[] {
    return Array.from(this.chunks.values()).filter((c) => c.uploadId === uploadId);
  }

  async getMembership(uid: string): Promise<AppUserRecord | null> {
    const rec = this.memberships.get(uid);
    return rec ? structuredClone(rec) : null;
  }

  async listMemberships(): Promise<AppUserRecord[]> {
    return Array.from(this.memberships.values()).map((r) => structuredClone(r));
  }

  async resolveUsernameReservation(
    normalizedUsername: string
  ): Promise<UsernameReservationRecord | null> {
    const key = encodeUsernameReservationKey(normalizedUsername);
    const rec = this.usernameReservations.get(key);
    return rec ? structuredClone(rec) : null;
  }

  async touchLastLogin(uid: string, nowIso: string): Promise<AppUserRecord> {
    return this.runExclusive(() => {
      const existing = this.memberships.get(uid);
      if (!existing) {
        throw new StoreError(403, 'membership_not_found', 'Akun tidak memiliki keanggotaan aktif.');
      }
      if (!existing.isActive) {
        throw new StoreError(403, 'membership_inactive', 'Akun sedang dinonaktifkan.');
      }
      const updated: AppUserRecord = {
        ...existing,
        lastLoginAt: nowIso,
      };
      this.memberships.set(uid, updated);
      return structuredClone(updated);
    });
  }

  async enrollFirstSuperAdmin(record: {
    uid: string;
    username: string;
    fullName: string;
    email: string;
    nowIso: string;
  }): Promise<AppUserRecord> {
    return this.runExclusive(() => {
      const activeSuperAdmins = Array.from(this.memberships.values()).filter(
        (m) => m.isActive && m.role === 'super_admin'
      );
      if (activeSuperAdmins.length > 0) {
        throw new StoreError(
          409,
          'already_enrolled',
          'Super Admin aktif sudah terdaftar. Pendaftaran awal hanya berlaku satu kali.'
        );
      }

      const username = normalizeUsernameStrict(record.username);
      if (!isValidUsername(username)) {
        throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
      }
      const resKey = encodeUsernameReservationKey(username);
      if (this.usernameReservations.has(resKey)) {
        throw new StoreError(409, 'username_taken', 'Username sudah digunakan.');
      }

      const membership: AppUserRecord = {
        id: record.uid,
        uid: record.uid,
        username,
        fullName: record.fullName.trim(),
        email: record.email.trim().toLowerCase(),
        role: 'super_admin',
        isActive: true,
        allowedMenus: sanitizeAllowedMenus('super_admin'),
        mustResetPassword: false,
        invitationPending: false,
        createdAt: record.nowIso,
        updatedAt: record.nowIso,
        lastLoginAt: record.nowIso,
      };

      this.memberships.set(record.uid, membership);
      this.usernameReservations.set(resKey, {
        username,
        uid: record.uid,
        email: membership.email,
        updatedAt: record.nowIso,
      });
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'enroll_first_super_admin',
        actorUid: record.uid,
        targetId: record.uid,
        summary: `Initial super_admin enrolled (${username})`,
        createdAt: record.nowIso,
      });
      return structuredClone(membership);
    });
  }

  async createMembershipAtomic(
    record: Omit<AppUserRecord, 'id'>,
    actorUid: string
  ): Promise<AppUserRecord> {
    return this.runExclusive(() => {
      const username = normalizeUsernameStrict(record.username);
      if (!isValidUsername(username)) {
        throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
      }
      if (this.memberships.has(record.uid)) {
        throw new StoreError(409, 'uid_exists', 'Keanggotaan untuk UID ini sudah ada.');
      }
      const resKey = encodeUsernameReservationKey(username);
      if (this.usernameReservations.has(resKey)) {
        throw new StoreError(409, 'username_taken', 'Username sudah terdaftar oleh akun lain.');
      }

      const membership: AppUserRecord = {
        ...record,
        id: record.uid,
        username,
        email: record.email.trim().toLowerCase(),
        allowedMenus: sanitizeAllowedMenus(record.role, record.allowedMenus),
      };

      this.memberships.set(record.uid, membership);
      this.usernameReservations.set(resKey, {
        username,
        uid: record.uid,
        email: membership.email,
        updatedAt: record.updatedAt,
      });
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'create_user',
        actorUid,
        targetId: record.uid,
        summary: `Created membership role=${membership.role}`,
        createdAt: record.updatedAt,
      });
      return structuredClone(membership);
    });
  }

  async updateMembershipAtomic(
    uid: string,
    patch: {
      username?: string;
      fullName?: string;
      email?: string;
      role?: UserRole;
      allowedMenus?: MenuPermissionKey[];
      isActive?: boolean;
      mustResetPassword?: boolean;
      invitationPending?: boolean;
    },
    actorUid: string,
    nowIso: string
  ): Promise<AppUserRecord> {
    return this.runExclusive(() => {
      const existing = this.memberships.get(uid);
      if (!existing) {
        throw new StoreError(404, 'user_not_found', 'User tidak ditemukan.');
      }

      const nextRole = patch.role ?? existing.role;
      const nextActive = patch.isActive ?? existing.isActive;

      // Atomic guard: NEVER remove or deactivate the last active super_admin
      if (
        existing.role === 'super_admin' &&
        existing.isActive &&
        (nextRole !== 'super_admin' || !nextActive)
      ) {
        const otherActiveSuperAdmins = Array.from(this.memberships.values()).filter(
          (m) => m.uid !== uid && m.role === 'super_admin' && m.isActive
        );
        if (otherActiveSuperAdmins.length === 0) {
          throw new StoreError(
            409,
            'last_super_admin',
            'Tidak dapat menonaktifkan atau menurunkan role Super Admin aktif terakhir.'
          );
        }
      }

      let nextUsername = existing.username;
      if (patch.username !== undefined) {
        const candidate = normalizeUsernameStrict(patch.username);
        if (!isValidUsername(candidate)) {
          throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
        }
        if (candidate !== existing.username) {
          const newKey = encodeUsernameReservationKey(candidate);
          const taken = this.usernameReservations.get(newKey);
          if (taken && taken.uid !== uid) {
            throw new StoreError(409, 'username_taken', 'Username sudah terdaftar oleh akun lain.');
          }
          const oldKey = encodeUsernameReservationKey(existing.username);
          this.usernameReservations.delete(oldKey);
          nextUsername = candidate;
        }
      }

      const nextEmail =
        patch.email !== undefined ? patch.email.trim().toLowerCase() : existing.email;

      const updated: AppUserRecord = {
        ...existing,
        username: nextUsername,
        fullName: patch.fullName !== undefined ? patch.fullName.trim() : existing.fullName,
        email: nextEmail,
        role: nextRole,
        isActive: nextActive,
        allowedMenus: sanitizeAllowedMenus(
          nextRole,
          patch.allowedMenus !== undefined ? patch.allowedMenus : existing.allowedMenus
        ),
        mustResetPassword:
          patch.mustResetPassword !== undefined
            ? patch.mustResetPassword
            : existing.mustResetPassword,
        invitationPending:
          patch.invitationPending !== undefined
            ? patch.invitationPending
            : existing.invitationPending,
        updatedAt: nowIso,
      };

      this.memberships.set(uid, updated);
      this.usernameReservations.set(encodeUsernameReservationKey(nextUsername), {
        username: nextUsername,
        uid,
        email: nextEmail,
        updatedAt: nowIso,
      });
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'update_user',
        actorUid,
        targetId: uid,
        summary: `Updated membership role=${updated.role} active=${updated.isActive}`,
        createdAt: nowIso,
      });
      return structuredClone(updated);
    });
  }

  async deleteMembershipAtomic(uid: string, actorUid: string, nowIso: string): Promise<void> {
    return this.runExclusive(() => {
      const existing = this.memberships.get(uid);
      if (!existing) {
        throw new StoreError(404, 'user_not_found', 'User tidak ditemukan.');
      }
      if (existing.role === 'super_admin' && existing.isActive) {
        const otherActiveSuperAdmins = Array.from(this.memberships.values()).filter(
          (m) => m.uid !== uid && m.role === 'super_admin' && m.isActive
        );
        if (otherActiveSuperAdmins.length === 0) {
          throw new StoreError(
            409,
            'last_super_admin',
            'Tidak dapat menghapus Super Admin aktif terakhir.'
          );
        }
      }

      this.memberships.delete(uid);
      this.usernameReservations.delete(encodeUsernameReservationKey(existing.username));
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'delete_user',
        actorUid,
        targetId: uid,
        summary: `Deleted membership role=${existing.role}`,
        createdAt: nowIso,
      });
    });
  }

  async getDatasetPointer(dataset: DatasetKind): Promise<DatasetPointer> {
    return structuredClone(this.pointers.get(dataset) || defaultPointer(dataset));
  }

  async initStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    baseRevision: number;
    clientClearEpoch?: number;
    rowCount: number;
    expectedChunkCount: number;
    checksum: string;
    fileName: string;
    contentHash: string;
    createdByUid: string;
    nowIso: string;
    meta?: Record<string, unknown>;
  }): Promise<{ manifest: DatasetManifest; duplicateSkipped?: boolean }> {
    return this.runExclusive(() => {
      const pointer = this.pointers.get(params.dataset) || defaultPointer(params.dataset);

      // Protect against stale queued jobs resurrecting data after an explicit Clear
      if (
        params.clientClearEpoch !== undefined &&
        params.clientClearEpoch < pointer.clearEpoch
      ) {
        throw new StoreError(
          409,
          'stale_clear_epoch',
          'Data telah dibersihkan oleh admin setelah unggahan ini diantrekan. Unggahan lama dibatalkan agar data tidak muncul kembali.'
        );
      }

      if (params.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Konflik revisi dataset (${params.dataset}): revisi server ${pointer.revision}, revisi klien ${params.baseRevision}. Muat ulang data terbaru sebelum memublikasikan.`
        );
      }

      // Idempotent retry: if this exact uploadId was already committed, return it
      const existingManifest = this.manifests.get(params.uploadId);
      if (existingManifest && existingManifest.status === 'committed') {
        return { manifest: structuredClone(existingManifest), duplicateSkipped: true };
      }

      // Duplicate Closing content-hash detection
      if (
        params.dataset === 'closing' &&
        params.contentHash &&
        (pointer.committedContentHashes || []).includes(params.contentHash)
      ) {
        throw new StoreError(
          409,
          'duplicate_closing_file',
          `File "${params.fileName}" terdeteksi duplikat (konten identik sudah pernah diunggah ke Data Closing IDH).`
        );
      }

      const manifest: DatasetManifest = {
        schemaVersion: DATASET_SCHEMA_VERSION,
        dataset: params.dataset,
        uploadId: params.uploadId,
        revision: pointer.revision + 1,
        baseRevision: params.baseRevision,
        previousUploadId: pointer.activeUploadId,
        status: 'staging',
        rowCount: params.rowCount,
        expectedChunkCount: params.expectedChunkCount,
        checksum: params.checksum,
        fileName: params.fileName,
        contentHash: params.contentHash,
        createdByUid: params.createdByUid,
        createdAt: params.nowIso,
        meta: params.meta ? stripUndefinedDeep(params.meta) : undefined,
      };

      this.manifests.set(params.uploadId, manifest);
      return { manifest: structuredClone(manifest) };
    });
  }

  async writeStageChunk(params: {
    dataset: DatasetKind;
    uploadId: string;
    chunkIndex: number;
    checksum: string;
    items: unknown[];
    actorUid: string;
    nowIso: string;
  }): Promise<void> {
    return this.runExclusive(() => {
      const manifest = this.manifests.get(params.uploadId);
      if (!manifest || manifest.dataset !== params.dataset) {
        throw new StoreError(404, 'manifest_not_found', 'Sesi staging upload tidak ditemukan.');
      }
      if (manifest.status !== 'staging') {
        throw new StoreError(409, 'manifest_not_staging', 'Sesi upload tidak lagi dalam status staging.');
      }
      if (manifest.createdByUid !== params.actorUid) {
        throw new StoreError(403, 'staging_owner_mismatch', 'Hanya pengunggah awal yang dapat mengirim chunk ini.');
      }
      if (
        !Number.isInteger(params.chunkIndex) ||
        params.chunkIndex < 0 ||
        params.chunkIndex >= manifest.expectedChunkCount
      ) {
        throw new StoreError(400, 'invalid_chunk_index', 'Indeks chunk di luar jangkauan manifest.');
      }

      const cleanedItems = stripUndefinedDeep(params.items);
      const serialized = JSON.stringify(cleanedItems);
      const byteSize = utf8ByteLength(serialized);
      if (byteSize > MAX_CHUNK_UTF8_BYTES) {
        throw new StoreError(
          413,
          'chunk_too_large',
          `Ukuran chunk melebihi batas aman (${Math.ceil(byteSize / 1024)} KiB > ${Math.floor(MAX_CHUNK_UTF8_BYTES / 1024)} KiB).`
        );
      }

      const chunkDocId = makeChunkDocId(params.uploadId, params.chunkIndex);
      this.chunks.set(chunkDocId, {
        chunkDocId,
        dataset: params.dataset,
        uploadId: params.uploadId,
        chunkIndex: params.chunkIndex,
        status: 'staging',
        checksum: params.checksum,
        byteSize,
        items: cleanedItems,
        createdByUid: params.actorUid,
        createdAt: params.nowIso,
      });
    });
  }

  async commitStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<{ pointer: DatasetPointer; manifest: DatasetManifest }> {
    return this.runExclusive(() => {
      const manifest = this.manifests.get(params.uploadId);
      if (!manifest || manifest.dataset !== params.dataset) {
        throw new StoreError(404, 'manifest_not_found', 'Manifest upload tidak ditemukan.');
      }
      if (manifest.status === 'committed') {
        const ptr = this.pointers.get(params.dataset) || defaultPointer(params.dataset);
        return { pointer: structuredClone(ptr), manifest: structuredClone(manifest) };
      }
      if (manifest.status !== 'staging') {
        throw new StoreError(409, 'manifest_aborted', 'Sesi upload sudah dibatalkan.');
      }
      if (manifest.createdByUid !== params.actorUid) {
        throw new StoreError(403, 'staging_owner_mismatch', 'Hanya pengunggah awal yang dapat memublikasikan sesi ini.');
      }

      const pointer = this.pointers.get(params.dataset) || defaultPointer(params.dataset);
      if (manifest.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Publikasi ditolak karena ada pembaruan lain yang lebih baru (revisi server ${pointer.revision}, revisi dasar ${manifest.baseRevision}).`
        );
      }

      // Verify EVERY expected chunk exists and checksum matches manifest
      const stagedChunks: StoredChunkDoc[] = [];
      let totalRows = 0;
      for (let i = 0; i < manifest.expectedChunkCount; i++) {
        const chunk = this.chunks.get(makeChunkDocId(params.uploadId, i));
        if (!chunk) {
          throw new StoreError(
            422,
            'incomplete_chunks',
            `Publikasi dibatalkan: chunk ke-${i + 1} dari ${manifest.expectedChunkCount} tidak ditemukan.`
          );
        }
        stagedChunks.push(chunk);
        totalRows += chunk.items.length;
      }

      if (totalRows !== manifest.rowCount) {
        throw new StoreError(
          422,
          'row_count_mismatch',
          `Jumlah baris chunk (${totalRows}) tidak cocok dengan manifest (${manifest.rowCount}).`
        );
      }

      const actualChecksum = computeChunkManifestChecksum(
        stagedChunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
      );
      if (manifest.expectedChunkCount > 0 && actualChecksum !== manifest.checksum) {
        throw new StoreError(
          422,
          'checksum_mismatch',
          'Checksum integritas chunk tidak cocok dengan manifest.'
        );
      }

      // Commit chunks + manifest + pointer atomically
      for (const chunk of stagedChunks) {
        chunk.status = 'committed';
      }

      const committedManifest: DatasetManifest = {
        ...manifest,
        status: 'committed',
        committedAt: params.nowIso,
      };
      this.manifests.set(params.uploadId, committedManifest);

      let nextPointer: DatasetPointer;
      if (params.dataset === 'closing') {
        const existingBatches = [...(pointer.committedBatchIds || []), params.uploadId];
        const existingHashes = [
          ...(pointer.committedContentHashes || []),
          ...(manifest.contentHash ? [manifest.contentHash] : []),
        ];
        const existingHeaders = Array.isArray(pointer.headers) ? [...pointer.headers] : [];
        const newHeaders = Array.isArray(manifest.meta?.headers)
          ? (manifest.meta?.headers as string[])
          : [];
        const mergedHeaders = [...existingHeaders];
        for (const h of newHeaders) {
          if (!mergedHeaders.includes(h)) mergedHeaders.push(h);
        }

        nextPointer = {
          dataset: 'closing',
          activeUploadId: params.uploadId,
          previousUploadId: pointer.activeUploadId,
          revision: pointer.revision + 1,
          clearEpoch: pointer.clearEpoch,
          rowCount: pointer.rowCount + manifest.rowCount,
          chunkCount: pointer.chunkCount + manifest.expectedChunkCount,
          fileName: manifest.fileName,
          updatedAt: params.nowIso,
          updatedByUid: params.actorUid,
          committedBatchIds: existingBatches,
          committedContentHashes: existingHashes,
          headers: mergedHeaders,
        };
      } else {
        nextPointer = {
          dataset: params.dataset,
          activeUploadId: params.uploadId,
          previousUploadId: pointer.activeUploadId,
          revision: pointer.revision + 1,
          clearEpoch: pointer.clearEpoch,
          rowCount: manifest.rowCount,
          chunkCount: manifest.expectedChunkCount,
          fileName: manifest.fileName,
          updatedAt: params.nowIso,
          updatedByUid: params.actorUid,
        };
      }

      this.pointers.set(params.dataset, nextPointer);
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: `commit_${params.dataset}`,
        actorUid: params.actorUid,
        targetId: params.uploadId,
        summary: `Committed ${params.dataset} rev=${nextPointer.revision} rows=${manifest.rowCount} chunks=${manifest.expectedChunkCount}`,
        createdAt: params.nowIso,
      });

      return {
        pointer: structuredClone(nextPointer),
        manifest: structuredClone(committedManifest),
      };
    });
  }

  async abortStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<void> {
    return this.runExclusive(() => {
      const manifest = this.manifests.get(params.uploadId);
      if (!manifest || manifest.dataset !== params.dataset) return;
      if (manifest.status === 'committed') return;
      manifest.status = 'aborted';
      for (let i = 0; i < manifest.expectedChunkCount; i++) {
        this.chunks.delete(makeChunkDocId(params.uploadId, i));
      }
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: `abort_${params.dataset}`,
        actorUid: params.actorUid,
        targetId: params.uploadId,
        summary: `Aborted staging upload`,
        createdAt: params.nowIso,
      });
    });
  }

  async getPublishedDataset(dataset: DatasetKind): Promise<PublishedDatasetResult> {
    const pointer = structuredClone(this.pointers.get(dataset) || defaultPointer(dataset));

    if (dataset === 'closing') {
      const batchIds = pointer.committedBatchIds || [];
      if (batchIds.length === 0) {
        return { pointer, manifest: null, items: [], batchesMeta: [], headers: pointer.headers || [] };
      }

      const allItems: unknown[] = [];
      const batchesMeta: PublishedDatasetResult['batchesMeta'] = [];
      let lastManifest: DatasetManifest | null = null;

      for (const batchId of batchIds) {
        const manifest = this.manifests.get(batchId);
        if (!manifest || manifest.status !== 'committed') {
          throw new StoreError(
            500,
            'corrupted_dataset_manifest',
            `Manifest Closing terkomit (${batchId}) tidak lengkap atau rusak.`
          );
        }
        lastManifest = manifest;
        const batchChunks: StoredChunkDoc[] = [];
        for (let i = 0; i < manifest.expectedChunkCount; i++) {
          const chunk = this.chunks.get(makeChunkDocId(batchId, i));
          if (!chunk || chunk.status !== 'committed') {
            throw new StoreError(
              500,
              'missing_committed_chunk',
              `Data Closing tidak lengkap: chunk ke-${i + 1} dari ${manifest.expectedChunkCount} pada batch ${batchId} hilang.`
            );
          }
          batchChunks.push(chunk);
        }
        for (const c of batchChunks) {
          for (const item of c.items) {
            allItems.push(item);
          }
        }
        batchesMeta.push({
          uploadId: manifest.uploadId,
          fileName: manifest.fileName,
          uploadedAt: manifest.committedAt || manifest.createdAt,
          rowCount: manifest.rowCount,
          columnCount: Array.isArray(manifest.meta?.headers)
            ? (manifest.meta.headers as string[]).length
            : (pointer.headers || []).length,
          contentHash: manifest.contentHash,
          revision: manifest.revision,
        });
      }

      return {
        pointer,
        manifest: lastManifest ? structuredClone(lastManifest) : null,
        items: allItems,
        batchesMeta,
        headers: pointer.headers || [],
      };
    }

    // Orders & Retur: single active committed uploadId
    if (!pointer.activeUploadId) {
      return { pointer, manifest: null, items: [], batchesMeta: [] };
    }

    const manifest = this.manifests.get(pointer.activeUploadId);
    if (!manifest || manifest.status !== 'committed') {
      throw new StoreError(
        500,
        'corrupted_dataset_manifest',
        `Manifest aktif untuk ${dataset} tidak valid.`
      );
    }

    const items: unknown[] = [];
    for (let i = 0; i < manifest.expectedChunkCount; i++) {
      const chunk = this.chunks.get(makeChunkDocId(manifest.uploadId, i));
      if (!chunk || chunk.status !== 'committed') {
        throw new StoreError(
          500,
          'missing_committed_chunk',
          `Dataset ${dataset} tidak lengkap: chunk ke-${i + 1} dari ${manifest.expectedChunkCount} hilang.`
        );
      }
      for (const item of chunk.items) {
        items.push(item);
      }
    }

    return {
      pointer,
      manifest: structuredClone(manifest),
      items,
      batchesMeta: [
        {
          uploadId: manifest.uploadId,
          fileName: manifest.fileName,
          uploadedAt: manifest.committedAt || manifest.createdAt,
          rowCount: manifest.rowCount,
          columnCount: 0,
          contentHash: manifest.contentHash,
          revision: manifest.revision,
        },
      ],
    };
  }

  async clearDatasetAtomic(params: {
    dataset: DatasetKind;
    baseRevision: number;
    reason?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<DatasetPointer> {
    return this.runExclusive(() => {
      const pointer = this.pointers.get(params.dataset) || defaultPointer(params.dataset);
      if (params.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Clear ditolak karena revisi berubah (server ${pointer.revision}, klien ${params.baseRevision}).`
        );
      }

      const cleared: DatasetPointer = {
        dataset: params.dataset,
        activeUploadId: null,
        previousUploadId: pointer.activeUploadId,
        revision: pointer.revision + 1,
        clearEpoch: pointer.clearEpoch + 1,
        rowCount: 0,
        chunkCount: 0,
        fileName: '',
        updatedAt: params.nowIso,
        updatedByUid: params.actorUid,
        committedBatchIds: [],
        committedContentHashes: [],
        headers: [],
      };
      this.pointers.set(params.dataset, cleared);
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: `clear_${params.dataset}`,
        actorUid: params.actorUid,
        targetId: pointer.activeUploadId || undefined,
        summary: `Cleared ${params.dataset} (prevRows=${pointer.rowCount}, clearEpoch=${cleared.clearEpoch})`,
        createdAt: params.nowIso,
      });
      return structuredClone(cleared);
    });
  }

  async getMasterData(): Promise<MasterDataBundle> {
    return structuredClone(this.masterData);
  }

  async replaceMasterDataAtomic(params: {
    dpsList: MasterPcpEntry[];
    depoList: MasterDepoEntry[];
    principalCatalog: MasterPrincipalCatalogEntry[];
    actorUid: string;
    nowIso: string;
  }): Promise<MasterDataBundle> {
    return this.runExclusive(() => {
      this.masterData = {
        dpsList: stripUndefinedDeep(params.dpsList),
        depoList: stripUndefinedDeep(params.depoList),
        principalCatalog: stripUndefinedDeep(params.principalCatalog),
        revision: this.masterData.revision + 1,
        updatedAt: params.nowIso,
      };
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'replace_master_data',
        actorUid: params.actorUid,
        summary: `Updated master rev=${this.masterData.revision} (dps=${params.dpsList.length}, depo=${params.depoList.length}, catalog=${params.principalCatalog.length})`,
        createdAt: params.nowIso,
      });
      return structuredClone(this.masterData);
    });
  }

  async listFollowUps(): Promise<FollowUpRecord[]> {
    return Array.from(this.followUps.values()).map((r) => structuredClone(r));
  }

  async upsertFollowUpsAtomic(params: {
    records: Array<Omit<FollowUpRecord, 'updatedAt' | 'updatedByUid'>>;
    preserveConfirmedAndNotes: boolean;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord[]> {
    return this.runExclusive(() => {
      const saved: FollowUpRecord[] = [];
      for (const incoming of params.records) {
        const existing = this.followUps.get(incoming.docId);
        let nextStatus = incoming.status;
        let nextNotes = incoming.notes || '';
        if (params.preserveConfirmedAndNotes && existing) {
          if (existing.status === 'confirmed' && incoming.status === 'wa_sent') {
            nextStatus = 'confirmed';
          }
          if (existing.notes && !incoming.notes) {
            nextNotes = existing.notes;
          }
        }
        const record: FollowUpRecord = stripUndefinedDeep({
          ...incoming,
          status: nextStatus,
          notes: nextNotes,
          updatedAt: params.nowIso,
          updatedByUid: params.actorUid,
        });
        this.followUps.set(record.docId, record);
        saved.push(structuredClone(record));
      }
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'upsert_followups',
        actorUid: params.actorUid,
        summary: `Upserted ${saved.length} follow-up records`,
        createdAt: params.nowIso,
      });
      return saved;
    });
  }

  async updateFollowUpStatus(params: {
    docId: string;
    status?: FollowUpRecordStatus;
    notes?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord> {
    return this.runExclusive(() => {
      const existing = this.followUps.get(params.docId);
      if (!existing) {
        throw new StoreError(404, 'followup_not_found', 'Catatan follow-up tidak ditemukan.');
      }
      const updated: FollowUpRecord = {
        ...existing,
        status: params.status ?? existing.status,
        notes: params.notes !== undefined ? params.notes : existing.notes,
        updatedAt: params.nowIso,
        updatedByUid: params.actorUid,
      };
      this.followUps.set(params.docId, updated);
      return structuredClone(updated);
    });
  }

  async deleteFollowUp(docId: string, actorUid: string, nowIso: string): Promise<void> {
    return this.runExclusive(() => {
      this.followUps.delete(docId);
      this.auditLogs.push({
        id: `audit_${Date.now()}_${this.auditLogs.length}`,
        action: 'delete_followup',
        actorUid,
        targetId: docId,
        summary: 'Deleted follow-up record',
        createdAt: nowIso,
      });
    });
  }

  async appendAuditLog(entry: Omit<AuditLogEntry, 'id'>): Promise<void> {
    this.auditLogs.push({
      ...entry,
      id: `audit_${Date.now()}_${this.auditLogs.length}`,
    });
  }

  async listAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
    return this.auditLogs.slice(-limit).map((l) => structuredClone(l));
  }
}

/**
 * Firestore Admin SDK implementation targeting explicitly named database `cekorderidhlookup`.
 */
export class FirestoreAppServerStore implements AppServerStore {
  private db: AdminFirestore;

  constructor(db: AdminFirestore) {
    this.db = db;
  }

  private async commitBatchWithFreshRetry(
    operations: Array<(batch: FirebaseFirestore.WriteBatch) => void>
  ): Promise<void> {
    const MAX_OPS_PER_BATCH = 400;
    for (let offset = 0; offset < operations.length; offset += MAX_OPS_PER_BATCH) {
      const slice = operations.slice(offset, offset + MAX_OPS_PER_BATCH);
      let attempt = 0;
      while (attempt < 4) {
        attempt++;
        // CRITICAL: Always construct a FRESH WriteBatch on every retry!
        const batch = this.db.batch();
        for (const op of slice) op(batch);
        try {
          await batch.commit();
          break;
        } catch (err) {
          if (attempt >= 4) throw err;
          await new Promise((r) => setTimeout(r, 250 * Math.pow(2, attempt - 1)));
        }
      }
    }
  }

  async getMembership(uid: string): Promise<AppUserRecord | null> {
    const snap = await this.db.collection('memberships').doc(uid).get();
    if (!snap.exists) return null;
    const data = snap.data() as AppUserRecord;
    return { ...data, id: snap.id, uid: snap.id };
  }

  async listMemberships(): Promise<AppUserRecord[]> {
    const snap = await this.db.collection('memberships').get();
    return snap.docs.map((d) => ({ ...(d.data() as AppUserRecord), id: d.id, uid: d.id }));
  }

  async resolveUsernameReservation(
    normalizedUsername: string
  ): Promise<UsernameReservationRecord | null> {
    const key = encodeUsernameReservationKey(normalizedUsername);
    const snap = await this.db.collection('username_reservations').doc(key).get();
    if (!snap.exists) return null;
    return snap.data() as UsernameReservationRecord;
  }

  async touchLastLogin(uid: string, nowIso: string): Promise<AppUserRecord> {
    const ref = this.db.collection('memberships').doc(uid);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new StoreError(403, 'membership_not_found', 'Akun tidak memiliki keanggotaan aktif.');
      }
      const existing = snap.data() as AppUserRecord;
      if (!existing.isActive) {
        throw new StoreError(403, 'membership_inactive', 'Akun sedang dinonaktifkan.');
      }
      tx.update(ref, { lastLoginAt: nowIso });
      return { ...existing, id: uid, uid, lastLoginAt: nowIso };
    });
  }

  async enrollFirstSuperAdmin(record: {
    uid: string;
    username: string;
    fullName: string;
    email: string;
    nowIso: string;
  }): Promise<AppUserRecord> {
    const username = normalizeUsernameStrict(record.username);
    if (!isValidUsername(username)) {
      throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
    }
    const resKey = encodeUsernameReservationKey(username);
    const superAdminQuery = this.db
      .collection('memberships')
      .where('role', '==', 'super_admin')
      .where('isActive', '==', true);
    const resRef = this.db.collection('username_reservations').doc(resKey);
    const memberRef = this.db.collection('memberships').doc(record.uid);
    const auditRef = this.db.collection('audit_logs').doc();

    return this.db.runTransaction(async (tx) => {
      const existingSupers = await tx.get(superAdminQuery);
      if (!existingSupers.empty) {
        throw new StoreError(409, 'already_enrolled', 'Super Admin aktif sudah terdaftar.');
      }
      const resSnap = await tx.get(resRef);
      if (resSnap.exists) {
        throw new StoreError(409, 'username_taken', 'Username sudah digunakan.');
      }

      const membership: AppUserRecord = {
        id: record.uid,
        uid: record.uid,
        username,
        fullName: record.fullName.trim(),
        email: record.email.trim().toLowerCase(),
        role: 'super_admin',
        isActive: true,
        allowedMenus: sanitizeAllowedMenus('super_admin'),
        mustResetPassword: false,
        invitationPending: false,
        createdAt: record.nowIso,
        updatedAt: record.nowIso,
        lastLoginAt: record.nowIso,
      };
      tx.set(memberRef, stripUndefinedDeep(membership));
      tx.set(resRef, {
        username,
        uid: record.uid,
        email: membership.email,
        updatedAt: record.nowIso,
      });
      tx.set(auditRef, {
        action: 'enroll_first_super_admin',
        actorUid: record.uid,
        targetId: record.uid,
        summary: `Initial super_admin enrolled (${username})`,
        createdAt: record.nowIso,
      });
      return membership;
    });
  }

  async createMembershipAtomic(
    record: Omit<AppUserRecord, 'id'>,
    actorUid: string
  ): Promise<AppUserRecord> {
    const username = normalizeUsernameStrict(record.username);
    if (!isValidUsername(username)) {
      throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
    }
    const resKey = encodeUsernameReservationKey(username);
    const memberRef = this.db.collection('memberships').doc(record.uid);
    const resRef = this.db.collection('username_reservations').doc(resKey);
    const auditRef = this.db.collection('audit_logs').doc();

    return this.db.runTransaction(async (tx) => {
      const [memberSnap, resSnap] = await Promise.all([tx.get(memberRef), tx.get(resRef)]);
      if (memberSnap.exists) {
        throw new StoreError(409, 'uid_exists', 'Keanggotaan untuk UID ini sudah ada.');
      }
      if (resSnap.exists) {
        throw new StoreError(409, 'username_taken', 'Username sudah terdaftar oleh akun lain.');
      }

      const membership: AppUserRecord = stripUndefinedDeep({
        ...record,
        id: record.uid,
        username,
        email: record.email.trim().toLowerCase(),
        allowedMenus: sanitizeAllowedMenus(record.role, record.allowedMenus),
      });
      tx.set(memberRef, membership);
      tx.set(resRef, {
        username,
        uid: record.uid,
        email: membership.email,
        updatedAt: record.updatedAt,
      });
      tx.set(auditRef, {
        action: 'create_user',
        actorUid,
        targetId: record.uid,
        summary: `Created membership role=${membership.role}`,
        createdAt: record.updatedAt,
      });
      return membership;
    });
  }

  async updateMembershipAtomic(
    uid: string,
    patch: {
      username?: string;
      fullName?: string;
      email?: string;
      role?: UserRole;
      allowedMenus?: MenuPermissionKey[];
      isActive?: boolean;
      mustResetPassword?: boolean;
      invitationPending?: boolean;
    },
    actorUid: string,
    nowIso: string
  ): Promise<AppUserRecord> {
    const memberRef = this.db.collection('memberships').doc(uid);
    const superAdminQuery = this.db
      .collection('memberships')
      .where('role', '==', 'super_admin')
      .where('isActive', '==', true);
    const auditRef = this.db.collection('audit_logs').doc();

    return this.db.runTransaction(async (tx) => {
      const memberSnap = await tx.get(memberRef);
      if (!memberSnap.exists) {
        throw new StoreError(404, 'user_not_found', 'User tidak ditemukan.');
      }
      const existing = memberSnap.data() as AppUserRecord;
      const nextRole = patch.role ?? existing.role;
      const nextActive = patch.isActive ?? existing.isActive;

      if (
        existing.role === 'super_admin' &&
        existing.isActive &&
        (nextRole !== 'super_admin' || !nextActive)
      ) {
        const superSnap = await tx.get(superAdminQuery);
        const others = superSnap.docs.filter((d) => d.id !== uid);
        if (others.length === 0) {
          throw new StoreError(
            409,
            'last_super_admin',
            'Tidak dapat menonaktifkan atau menurunkan role Super Admin aktif terakhir.'
          );
        }
      }

      let nextUsername = existing.username;
      const oldResRef = this.db
        .collection('username_reservations')
        .doc(encodeUsernameReservationKey(existing.username));
      let newResRef = oldResRef;

      if (patch.username !== undefined) {
        const candidate = normalizeUsernameStrict(patch.username);
        if (!isValidUsername(candidate)) {
          throw new StoreError(400, 'invalid_username', 'Format username tidak valid.');
        }
        if (candidate !== existing.username) {
          newResRef = this.db
            .collection('username_reservations')
            .doc(encodeUsernameReservationKey(candidate));
          const newResSnap = await tx.get(newResRef);
          if (newResSnap.exists && (newResSnap.data() as UsernameReservationRecord).uid !== uid) {
            throw new StoreError(409, 'username_taken', 'Username sudah terdaftar oleh akun lain.');
          }
          nextUsername = candidate;
        }
      }

      const nextEmail =
        patch.email !== undefined ? patch.email.trim().toLowerCase() : existing.email;

      const updated: AppUserRecord = stripUndefinedDeep({
        ...existing,
        id: uid,
        uid,
        username: nextUsername,
        fullName: patch.fullName !== undefined ? patch.fullName.trim() : existing.fullName,
        email: nextEmail,
        role: nextRole,
        isActive: nextActive,
        allowedMenus: sanitizeAllowedMenus(
          nextRole,
          patch.allowedMenus !== undefined ? patch.allowedMenus : existing.allowedMenus
        ),
        mustResetPassword:
          patch.mustResetPassword !== undefined
            ? patch.mustResetPassword
            : existing.mustResetPassword,
        invitationPending:
          patch.invitationPending !== undefined
            ? patch.invitationPending
            : existing.invitationPending,
        updatedAt: nowIso,
      });

      if (nextUsername !== existing.username) {
        tx.delete(oldResRef);
      }
      tx.set(newResRef, {
        username: nextUsername,
        uid,
        email: nextEmail,
        updatedAt: nowIso,
      });
      tx.set(memberRef, updated);
      tx.set(auditRef, {
        action: 'update_user',
        actorUid,
        targetId: uid,
        summary: `Updated membership role=${updated.role} active=${updated.isActive}`,
        createdAt: nowIso,
      });
      return updated;
    });
  }

  async deleteMembershipAtomic(uid: string, actorUid: string, nowIso: string): Promise<void> {
    const memberRef = this.db.collection('memberships').doc(uid);
    const superAdminQuery = this.db
      .collection('memberships')
      .where('role', '==', 'super_admin')
      .where('isActive', '==', true);
    const auditRef = this.db.collection('audit_logs').doc();

    await this.db.runTransaction(async (tx) => {
      const memberSnap = await tx.get(memberRef);
      if (!memberSnap.exists) {
        throw new StoreError(404, 'user_not_found', 'User tidak ditemukan.');
      }
      const existing = memberSnap.data() as AppUserRecord;
      if (existing.role === 'super_admin' && existing.isActive) {
        const superSnap = await tx.get(superAdminQuery);
        if (superSnap.docs.filter((d) => d.id !== uid).length === 0) {
          throw new StoreError(
            409,
            'last_super_admin',
            'Tidak dapat menghapus Super Admin aktif terakhir.'
          );
        }
      }
      const resRef = this.db
        .collection('username_reservations')
        .doc(encodeUsernameReservationKey(existing.username));
      tx.delete(memberRef);
      tx.delete(resRef);
      tx.set(auditRef, {
        action: 'delete_user',
        actorUid,
        targetId: uid,
        summary: `Deleted membership role=${existing.role}`,
        createdAt: nowIso,
      });
    });
  }

  async getDatasetPointer(dataset: DatasetKind): Promise<DatasetPointer> {
    const snap = await this.db.collection('dataset_pointers').doc(dataset).get();
    if (!snap.exists) return defaultPointer(dataset);
    return snap.data() as DatasetPointer;
  }

  async initStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    baseRevision: number;
    clientClearEpoch?: number;
    rowCount: number;
    expectedChunkCount: number;
    checksum: string;
    fileName: string;
    contentHash: string;
    createdByUid: string;
    nowIso: string;
    meta?: Record<string, unknown>;
  }): Promise<{ manifest: DatasetManifest; duplicateSkipped?: boolean }> {
    const pointerRef = this.db.collection('dataset_pointers').doc(params.dataset);
    const manifestRef = this.db.collection('dataset_manifests').doc(params.uploadId);

    return this.db.runTransaction(async (tx) => {
      const [ptrSnap, manSnap] = await Promise.all([tx.get(pointerRef), tx.get(manifestRef)]);
      const pointer = ptrSnap.exists
        ? (ptrSnap.data() as DatasetPointer)
        : defaultPointer(params.dataset);

      if (
        params.clientClearEpoch !== undefined &&
        params.clientClearEpoch < pointer.clearEpoch
      ) {
        throw new StoreError(
          409,
          'stale_clear_epoch',
          'Data telah dibersihkan setelah unggahan ini diantrekan. Unggahan lama dibatalkan.'
        );
      }

      if (params.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Konflik revisi dataset (${params.dataset}): revisi server ${pointer.revision}, revisi klien ${params.baseRevision}.`
        );
      }

      if (manSnap.exists) {
        const existing = manSnap.data() as DatasetManifest;
        if (existing.status === 'committed') {
          return { manifest: existing, duplicateSkipped: true };
        }
      }

      if (
        params.dataset === 'closing' &&
        params.contentHash &&
        (pointer.committedContentHashes || []).includes(params.contentHash)
      ) {
        throw new StoreError(
          409,
          'duplicate_closing_file',
          `File "${params.fileName}" terdeteksi duplikat (konten identik sudah pernah diunggah).`
        );
      }

      const manifest: DatasetManifest = stripUndefinedDeep({
        schemaVersion: DATASET_SCHEMA_VERSION,
        dataset: params.dataset,
        uploadId: params.uploadId,
        revision: pointer.revision + 1,
        baseRevision: params.baseRevision,
        previousUploadId: pointer.activeUploadId,
        status: 'staging',
        rowCount: params.rowCount,
        expectedChunkCount: params.expectedChunkCount,
        checksum: params.checksum,
        fileName: params.fileName,
        contentHash: params.contentHash,
        createdByUid: params.createdByUid,
        createdAt: params.nowIso,
        meta: params.meta,
      });

      tx.set(manifestRef, manifest);
      return { manifest };
    });
  }

  async writeStageChunk(params: {
    dataset: DatasetKind;
    uploadId: string;
    chunkIndex: number;
    checksum: string;
    items: unknown[];
    actorUid: string;
    nowIso: string;
  }): Promise<void> {
    const manifestSnap = await this.db.collection('dataset_manifests').doc(params.uploadId).get();
    if (!manifestSnap.exists) {
      throw new StoreError(404, 'manifest_not_found', 'Sesi staging upload tidak ditemukan.');
    }
    const manifest = manifestSnap.data() as DatasetManifest;
    if (manifest.dataset !== params.dataset || manifest.status !== 'staging') {
      throw new StoreError(409, 'manifest_not_staging', 'Sesi upload tidak lagi dalam status staging.');
    }
    if (manifest.createdByUid !== params.actorUid) {
      throw new StoreError(403, 'staging_owner_mismatch', 'Hanya pengunggah awal yang dapat mengirim chunk ini.');
    }
    if (
      !Number.isInteger(params.chunkIndex) ||
      params.chunkIndex < 0 ||
      params.chunkIndex >= manifest.expectedChunkCount
    ) {
      throw new StoreError(400, 'invalid_chunk_index', 'Indeks chunk tidak valid.');
    }

    const cleanedItems = stripUndefinedDeep(params.items);
    const serialized = JSON.stringify(cleanedItems);
    const byteSize = utf8ByteLength(serialized);
    if (byteSize > MAX_CHUNK_UTF8_BYTES) {
      throw new StoreError(413, 'chunk_too_large', 'Ukuran chunk melebihi batas aman Firestore.');
    }

    const col = chunkCollectionName(params.dataset);
    const chunkDocId = makeChunkDocId(params.uploadId, params.chunkIndex);
    await this.db.collection(col).doc(chunkDocId).set({
      chunkDocId,
      dataset: params.dataset,
      uploadId: params.uploadId,
      chunkIndex: params.chunkIndex,
      status: 'staging',
      checksum: params.checksum,
      byteSize,
      items: cleanedItems,
      createdByUid: params.actorUid,
      createdAt: params.nowIso,
    });
  }

  async commitStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<{ pointer: DatasetPointer; manifest: DatasetManifest }> {
    const manifestRef = this.db.collection('dataset_manifests').doc(params.uploadId);
    const pointerRef = this.db.collection('dataset_pointers').doc(params.dataset);
    const col = this.db.collection(chunkCollectionName(params.dataset));

    const manifestSnap = await manifestRef.get();
    if (!manifestSnap.exists) {
      throw new StoreError(404, 'manifest_not_found', 'Manifest upload tidak ditemukan.');
    }
    const manifest = manifestSnap.data() as DatasetManifest;
    if (manifest.status === 'committed') {
      const pointer = await this.getDatasetPointer(params.dataset);
      return { pointer, manifest };
    }
    if (manifest.status !== 'staging') {
      throw new StoreError(409, 'manifest_aborted', 'Sesi upload sudah dibatalkan.');
    }
    if (manifest.createdByUid !== params.actorUid) {
      throw new StoreError(403, 'staging_owner_mismatch', 'Hanya pengunggah awal yang dapat memublikasikan sesi ini.');
    }

    // Verify all chunks exist & verify checksum + row counts
    const chunkMeta: Array<{ chunkIndex: number; checksum: string; ref: FirebaseFirestore.DocumentReference }> = [];
    let totalRows = 0;
    for (let i = 0; i < manifest.expectedChunkCount; i++) {
      const ref = col.doc(makeChunkDocId(params.uploadId, i));
      const snap = await ref.get();
      if (!snap.exists) {
        throw new StoreError(
          422,
          'incomplete_chunks',
          `Chunk ke-${i + 1} dari ${manifest.expectedChunkCount} tidak ditemukan.`
        );
      }
      const data = snap.data() as StoredChunkDoc;
      totalRows += Array.isArray(data.items) ? data.items.length : 0;
      chunkMeta.push({ chunkIndex: i, checksum: data.checksum, ref });
    }

    if (totalRows !== manifest.rowCount) {
      throw new StoreError(422, 'row_count_mismatch', 'Jumlah baris chunk tidak cocok dengan manifest.');
    }
    const actualChecksum = computeChunkManifestChecksum(
      chunkMeta.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
    );
    if (manifest.expectedChunkCount > 0 && actualChecksum !== manifest.checksum) {
      throw new StoreError(422, 'checksum_mismatch', 'Checksum integritas chunk tidak cocok.');
    }

    // Mark chunks committed via fresh retryable batches
    await this.commitBatchWithFreshRetry(
      chunkMeta.map((c) => (batch) => batch.update(c.ref, { status: 'committed' }))
    );

    // Atomic pointer CAS update
    const auditRef = this.db.collection('audit_logs').doc();
    return this.db.runTransaction(async (tx) => {
      const [ptrSnap, freshManSnap] = await Promise.all([tx.get(pointerRef), tx.get(manifestRef)]);
      const pointer = ptrSnap.exists
        ? (ptrSnap.data() as DatasetPointer)
        : defaultPointer(params.dataset);
      const freshManifest = freshManSnap.data() as DatasetManifest;

      if (freshManifest.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Publikasi ditolak karena revisi berubah (server ${pointer.revision}, dasar ${freshManifest.baseRevision}).`
        );
      }

      const committedManifest: DatasetManifest = {
        ...freshManifest,
        status: 'committed',
        committedAt: params.nowIso,
      };

      let nextPointer: DatasetPointer;
      if (params.dataset === 'closing') {
        const mergedHeaders = [...(pointer.headers || [])];
        const newHeaders = Array.isArray(freshManifest.meta?.headers)
          ? (freshManifest.meta.headers as string[])
          : [];
        for (const h of newHeaders) {
          if (!mergedHeaders.includes(h)) mergedHeaders.push(h);
        }
        nextPointer = {
          dataset: 'closing',
          activeUploadId: params.uploadId,
          previousUploadId: pointer.activeUploadId,
          revision: pointer.revision + 1,
          clearEpoch: pointer.clearEpoch,
          rowCount: pointer.rowCount + freshManifest.rowCount,
          chunkCount: pointer.chunkCount + freshManifest.expectedChunkCount,
          fileName: freshManifest.fileName,
          updatedAt: params.nowIso,
          updatedByUid: params.actorUid,
          committedBatchIds: [...(pointer.committedBatchIds || []), params.uploadId],
          committedContentHashes: [
            ...(pointer.committedContentHashes || []),
            ...(freshManifest.contentHash ? [freshManifest.contentHash] : []),
          ],
          headers: mergedHeaders,
        };
      } else {
        nextPointer = {
          dataset: params.dataset,
          activeUploadId: params.uploadId,
          previousUploadId: pointer.activeUploadId,
          revision: pointer.revision + 1,
          clearEpoch: pointer.clearEpoch,
          rowCount: freshManifest.rowCount,
          chunkCount: freshManifest.expectedChunkCount,
          fileName: freshManifest.fileName,
          updatedAt: params.nowIso,
          updatedByUid: params.actorUid,
        };
      }

      tx.set(manifestRef, stripUndefinedDeep(committedManifest));
      tx.set(pointerRef, stripUndefinedDeep(nextPointer));
      tx.set(auditRef, {
        action: `commit_${params.dataset}`,
        actorUid: params.actorUid,
        targetId: params.uploadId,
        summary: `Committed ${params.dataset} rev=${nextPointer.revision} rows=${freshManifest.rowCount}`,
        createdAt: params.nowIso,
      });

      return { pointer: nextPointer, manifest: committedManifest };
    });
  }

  async abortStageUpload(params: {
    dataset: DatasetKind;
    uploadId: string;
    actorUid: string;
    nowIso: string;
  }): Promise<void> {
    const manifestRef = this.db.collection('dataset_manifests').doc(params.uploadId);
    const snap = await manifestRef.get();
    if (!snap.exists) return;
    const manifest = snap.data() as DatasetManifest;
    if (manifest.status === 'committed') return;
    await manifestRef.update({ status: 'aborted' });
    const col = this.db.collection(chunkCollectionName(params.dataset));
    const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
    for (let i = 0; i < manifest.expectedChunkCount; i++) {
      const ref = col.doc(makeChunkDocId(params.uploadId, i));
      ops.push((b) => b.delete(ref));
    }
    await this.commitBatchWithFreshRetry(ops);
  }

  async getPublishedDataset(dataset: DatasetKind): Promise<PublishedDatasetResult> {
    const pointer = await this.getDatasetPointer(dataset);
    const col = this.db.collection(chunkCollectionName(dataset));

    if (dataset === 'closing') {
      const batchIds = pointer.committedBatchIds || [];
      const items: unknown[] = [];
      const batchesMeta: PublishedDatasetResult['batchesMeta'] = [];
      let lastManifest: DatasetManifest | null = null;

      for (const batchId of batchIds) {
        const manSnap = await this.db.collection('dataset_manifests').doc(batchId).get();
        if (!manSnap.exists) {
          throw new StoreError(500, 'corrupted_dataset_manifest', `Manifest Closing ${batchId} tidak ditemukan.`);
        }
        const manifest = manSnap.data() as DatasetManifest;
        if (manifest.status !== 'committed') {
          throw new StoreError(500, 'corrupted_dataset_manifest', `Manifest Closing ${batchId} belum terkomit.`);
        }
        lastManifest = manifest;

        for (let i = 0; i < manifest.expectedChunkCount; i++) {
          const chunkSnap = await col.doc(makeChunkDocId(batchId, i)).get();
          if (!chunkSnap.exists) {
            throw new StoreError(
              500,
              'missing_committed_chunk',
              `Chunk Closing ke-${i + 1} pada batch ${batchId} hilang.`
            );
          }
          const chunkData = chunkSnap.data() as StoredChunkDoc;
          if (chunkData.status !== 'committed') {
            throw new StoreError(500, 'missing_committed_chunk', `Chunk Closing belum terkomit.`);
          }
          for (const item of chunkData.items || []) items.push(item);
        }

        batchesMeta.push({
          uploadId: manifest.uploadId,
          fileName: manifest.fileName,
          uploadedAt: manifest.committedAt || manifest.createdAt,
          rowCount: manifest.rowCount,
          columnCount: (pointer.headers || []).length,
          contentHash: manifest.contentHash,
          revision: manifest.revision,
        });
      }

      return { pointer, manifest: lastManifest, items, batchesMeta, headers: pointer.headers || [] };
    }

    if (!pointer.activeUploadId) {
      return { pointer, manifest: null, items: [], batchesMeta: [] };
    }

    const manSnap = await this.db.collection('dataset_manifests').doc(pointer.activeUploadId).get();
    if (!manSnap.exists) {
      throw new StoreError(500, 'corrupted_dataset_manifest', `Manifest aktif ${dataset} tidak ditemukan.`);
    }
    const manifest = manSnap.data() as DatasetManifest;
    const items: unknown[] = [];
    for (let i = 0; i < manifest.expectedChunkCount; i++) {
      const chunkSnap = await col.doc(makeChunkDocId(manifest.uploadId, i)).get();
      if (!chunkSnap.exists) {
        throw new StoreError(500, 'missing_committed_chunk', `Chunk ${dataset} ke-${i + 1} hilang.`);
      }
      const chunkData = chunkSnap.data() as StoredChunkDoc;
      if (chunkData.status !== 'committed') {
        throw new StoreError(500, 'missing_committed_chunk', `Chunk ${dataset} belum terkomit.`);
      }
      for (const item of chunkData.items || []) items.push(item);
    }

    return {
      pointer,
      manifest,
      items,
      batchesMeta: [
        {
          uploadId: manifest.uploadId,
          fileName: manifest.fileName,
          uploadedAt: manifest.committedAt || manifest.createdAt,
          rowCount: manifest.rowCount,
          columnCount: 0,
          contentHash: manifest.contentHash,
          revision: manifest.revision,
        },
      ],
    };
  }

  async clearDatasetAtomic(params: {
    dataset: DatasetKind;
    baseRevision: number;
    reason?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<DatasetPointer> {
    const pointerRef = this.db.collection('dataset_pointers').doc(params.dataset);
    const auditRef = this.db.collection('audit_logs').doc();

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(pointerRef);
      const pointer = snap.exists ? (snap.data() as DatasetPointer) : defaultPointer(params.dataset);
      if (params.baseRevision !== pointer.revision) {
        throw new StoreError(
          409,
          'revision_conflict',
          `Clear ditolak karena revisi berubah (server ${pointer.revision}, klien ${params.baseRevision}).`
        );
      }

      const cleared: DatasetPointer = {
        dataset: params.dataset,
        activeUploadId: null,
        previousUploadId: pointer.activeUploadId,
        revision: pointer.revision + 1,
        clearEpoch: pointer.clearEpoch + 1,
        rowCount: 0,
        chunkCount: 0,
        fileName: '',
        updatedAt: params.nowIso,
        updatedByUid: params.actorUid,
        committedBatchIds: [],
        committedContentHashes: [],
        headers: [],
      };
      tx.set(pointerRef, cleared);
      tx.set(auditRef, {
        action: `clear_${params.dataset}`,
        actorUid: params.actorUid,
        targetId: pointer.activeUploadId || '',
        summary: `Cleared ${params.dataset} (prevRows=${pointer.rowCount}, clearEpoch=${cleared.clearEpoch})`,
        createdAt: params.nowIso,
      });
      return cleared;
    });
  }

  async getMasterData(): Promise<MasterDataBundle> {
    const [dpsSnap, depoSnap, catSnap, metaSnap] = await Promise.all([
      this.db.collection('master_pcp').get(),
      this.db.collection('master_depo').get(),
      this.db.collection('master_principal_catalog').get(),
      this.db.collection('system_meta').doc('master_revision').get(),
    ]);
    const meta = metaSnap.exists ? (metaSnap.data() as { revision?: number; updatedAt?: string }) : {};
    return {
      dpsList: dpsSnap.docs.map((d) => ({ ...(d.data() as MasterPcpEntry), id: d.id })),
      depoList: depoSnap.docs.map((d) => ({ ...(d.data() as MasterDepoEntry), id: d.id })),
      principalCatalog: catSnap.docs.map((d) => ({
        ...(d.data() as MasterPrincipalCatalogEntry),
        id: d.id,
      })),
      revision: meta.revision || 0,
      updatedAt: meta.updatedAt || '',
    };
  }

  async replaceMasterDataAtomic(params: {
    dpsList: MasterPcpEntry[];
    depoList: MasterDepoEntry[];
    principalCatalog: MasterPrincipalCatalogEntry[];
    actorUid: string;
    nowIso: string;
  }): Promise<MasterDataBundle> {
    const syncCollection = async <T extends { id?: string }>(
      colName: string,
      items: T[],
      fallbackKey: (item: T, idx: number) => string
    ) => {
      const col = this.db.collection(colName);
      const existingSnap = await col.get();
      const incomingIds = new Set<string>();
      const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];

      items.forEach((item, idx) => {
        const docId = (item.id || fallbackKey(item, idx)).replace(/[/\\]/g, '_');
        incomingIds.add(docId);
        const ref = col.doc(docId);
        const cleaned = stripUndefinedDeep({ ...item, id: docId });
        ops.push((b) => b.set(ref, cleaned));
      });

      // Delete removed entries so deletions sync cleanly!
      for (const docSnap of existingSnap.docs) {
        if (!incomingIds.has(docSnap.id)) {
          ops.push((b) => b.delete(docSnap.ref));
        }
      }
      await this.commitBatchWithFreshRetry(ops);
    };

    await syncCollection('master_pcp', params.dpsList, (_, idx) => `pcp_${idx}`);
    await syncCollection(
      'master_depo',
      params.depoList,
      (d, idx) => d.titikKirim || `depo_${idx}`
    );
    await syncCollection(
      'master_principal_catalog',
      params.principalCatalog,
      (_, idx) => `cat_${idx}`
    );

    const metaRef = this.db.collection('system_meta').doc('master_revision');
    const revision = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(metaRef);
      const nextRev = ((snap.data()?.revision as number) || 0) + 1;
      tx.set(metaRef, { revision: nextRev, updatedAt: params.nowIso, updatedByUid: params.actorUid });
      tx.set(this.db.collection('audit_logs').doc(), {
        action: 'replace_master_data',
        actorUid: params.actorUid,
        summary: `Updated master rev=${nextRev}`,
        createdAt: params.nowIso,
      });
      return nextRev;
    });

    return {
      dpsList: stripUndefinedDeep(params.dpsList),
      depoList: stripUndefinedDeep(params.depoList),
      principalCatalog: stripUndefinedDeep(params.principalCatalog),
      revision,
      updatedAt: params.nowIso,
    };
  }

  async listFollowUps(): Promise<FollowUpRecord[]> {
    const snap = await this.db.collection('follow_up_orders').get();
    return snap.docs.map((d) => ({ ...(d.data() as FollowUpRecord), docId: d.id }));
  }

  async upsertFollowUpsAtomic(params: {
    records: Array<Omit<FollowUpRecord, 'updatedAt' | 'updatedByUid'>>;
    preserveConfirmedAndNotes: boolean;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord[]> {
    const col = this.db.collection('follow_up_orders');
    const existingMap = new Map<string, FollowUpRecord>();
    if (params.preserveConfirmedAndNotes) {
      const snap = await col.get();
      for (const d of snap.docs) {
        existingMap.set(d.id, d.data() as FollowUpRecord);
      }
    }

    const saved: FollowUpRecord[] = [];
    const ops: Array<(b: FirebaseFirestore.WriteBatch) => void> = [];
    for (const incoming of params.records) {
      const existing = existingMap.get(incoming.docId);
      let nextStatus = incoming.status;
      let nextNotes = incoming.notes || '';
      if (params.preserveConfirmedAndNotes && existing) {
        if (existing.status === 'confirmed' && incoming.status === 'wa_sent') {
          nextStatus = 'confirmed';
        }
        if (existing.notes && !incoming.notes) {
          nextNotes = existing.notes;
        }
      }
      const record: FollowUpRecord = stripUndefinedDeep({
        ...incoming,
        status: nextStatus,
        notes: nextNotes,
        updatedAt: params.nowIso,
        updatedByUid: params.actorUid,
      });
      saved.push(record);
      const ref = col.doc(record.docId);
      ops.push((b) => b.set(ref, record));
    }
    await this.commitBatchWithFreshRetry(ops);
    await this.appendAuditLog({
      action: 'upsert_followups',
      actorUid: params.actorUid,
      summary: `Upserted ${saved.length} follow-up records`,
      createdAt: params.nowIso,
    });
    return saved;
  }

  async updateFollowUpStatus(params: {
    docId: string;
    status?: FollowUpRecordStatus;
    notes?: string;
    actorUid: string;
    nowIso: string;
  }): Promise<FollowUpRecord> {
    const ref = this.db.collection('follow_up_orders').doc(params.docId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new StoreError(404, 'followup_not_found', 'Catatan follow-up tidak ditemukan.');
      }
      const existing = snap.data() as FollowUpRecord;
      const updated: FollowUpRecord = {
        ...existing,
        status: params.status ?? existing.status,
        notes: params.notes !== undefined ? params.notes : existing.notes,
        updatedAt: params.nowIso,
        updatedByUid: params.actorUid,
      };
      tx.set(ref, stripUndefinedDeep(updated));
      return updated;
    });
  }

  async deleteFollowUp(docId: string, actorUid: string, nowIso: string): Promise<void> {
    await this.db.collection('follow_up_orders').doc(docId).delete();
    await this.appendAuditLog({
      action: 'delete_followup',
      actorUid,
      targetId: docId,
      summary: 'Deleted follow-up record',
      createdAt: nowIso,
    });
  }

  async appendAuditLog(entry: Omit<AuditLogEntry, 'id'>): Promise<void> {
    await this.db.collection('audit_logs').add(stripUndefinedDeep(entry));
  }

  async listAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
    const snap = await this.db
      .collection('audit_logs')
      .orderBy('createdAt', 'desc')
      .limit(limit)
      .get();
    return snap.docs.map((d) => ({ ...(d.data() as Omit<AuditLogEntry, 'id'>), id: d.id }));
  }
}

export class FirebaseServerAuthAdapter implements ServerAuthAdapter {
  private adminAuth: AdminAuth;

  constructor(adminAuth: AdminAuth) {
    this.adminAuth = adminAuth;
  }

  async verifyIdToken(token: string, checkRevoked: boolean): Promise<VerifiedIdTokenResult> {
    const decoded = await this.adminAuth.verifyIdToken(token, checkRevoked);
    const provider = decoded.firebase?.sign_in_provider;
    return {
      uid: decoded.uid,
      email: decoded.email,
      emailVerified: Boolean(decoded.email_verified),
      signInProvider: provider,
      isAnonymous: provider === 'anonymous',
    };
  }

  async createAuthUser(params: {
    email: string;
    password?: string;
    displayName: string;
    disabled?: boolean;
  }): Promise<{ uid: string }> {
    const user = await this.adminAuth.createUser({
      email: params.email,
      password: params.password,
      displayName: params.displayName,
      disabled: Boolean(params.disabled),
    });
    return { uid: user.uid };
  }

  async updateAuthUser(
    uid: string,
    params: { email?: string; password?: string; displayName?: string; disabled?: boolean }
  ): Promise<void> {
    await this.adminAuth.updateUser(uid, stripUndefinedDeep(params));
  }

  async deleteAuthUser(uid: string): Promise<void> {
    await this.adminAuth.deleteUser(uid);
  }

  async revokeRefreshTokens(uid: string): Promise<void> {
    await this.adminAuth.revokeRefreshTokens(uid);
  }

  async generatePasswordResetLink(email: string): Promise<string | null> {
    try {
      return await this.adminAuth.generatePasswordResetLink(email);
    } catch {
      return null;
    }
  }
}

function readFirebaseProjectConfig(): { projectId: string; firestoreDatabaseId: string } {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as {
    projectId?: string;
    firestoreDatabaseId?: string;
  };
  const projectId = String(raw.projectId || '').trim();
  const firestoreDatabaseId = String(raw.firestoreDatabaseId || '').trim();
  if (!projectId) {
    throw new Error('firebase-applet-config.json missing projectId');
  }
  if (!firestoreDatabaseId || firestoreDatabaseId !== REQUIRED_DATABASE_ID) {
    throw new Error(
      `Invalid firestoreDatabaseId: expected "${REQUIRED_DATABASE_ID}", got "${firestoreDatabaseId || '(default)'}"`
    );
  }
  return { projectId, firestoreDatabaseId };
}

export function createFirebaseAdminRuntime(): {
  adminApp: AdminApp;
  store: FirestoreAppServerStore;
  authAdapter: FirebaseServerAuthAdapter;
} {
  const { projectId, firestoreDatabaseId } = readFirebaseProjectConfig();
  const adminApp = getApps().length === 0 ? initializeApp({ projectId }) : getApp();
  const db = getFirestore(adminApp, firestoreDatabaseId);
  const adminAuth = getAuth(adminApp);
  return {
    adminApp,
    store: new FirestoreAppServerStore(db),
    authAdapter: new FirebaseServerAuthAdapter(adminAuth),
  };
}

export type { ProcessedOrderRow, ProcessedReturRow };
