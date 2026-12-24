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
import { authorizedFetch } from '../utils/authUtils';
import {
  computeChunkManifestChecksum,
  computeContentHash,
  generateUploadId,
  packItemsIntoByteBoundedChunks,
  type DatasetKind,
  type DatasetPointer,
} from '../utils/datasetVersioning';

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

async function parseApiResponse<T>(res: Response): Promise<T> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  if (!res.ok) {
    const err = new Error(
      typeof body.error === 'string'
        ? body.error
        : `Permintaan gagal dengan status ${res.status}.`
    ) as ApiErrorDetail;
    err.status = res.status;
    err.code = typeof body.code === 'string' ? body.code : 'api_error';
    throw err;
  }
  return body as T;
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
      // Never retry client/conflict/auth/validation errors (4xx except 429/408)
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        throw err;
      }
      if (attempt >= maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, 300 * Math.pow(2, attempt - 1)));
    }
  }
  throw lastError;
}

// =========================================================================
// AUTH & USER ADMINISTRATION API
// =========================================================================

export async function resolveLoginIdentifier(identifier: string): Promise<{ email: string }> {
  const res = await fetch('/api/auth/resolve-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier }),
  });
  return parseApiResponse<{ email: string }>(res);
}

export async function verifyServerSession(recordLogin = false): Promise<AppUserSession> {
  const res = await authorizedFetch('/api/auth/session', {
    method: 'POST',
    body: JSON.stringify({ recordLogin }),
  });
  const data = await parseApiResponse<{ session: AppUserSession }>(res);
  return data.session;
}

export async function enrollOwnerSuperAdmin(payload: {
  username: string;
  fullName: string;
  password?: string;
}): Promise<{ session: AppUserSession; passwordLinked: boolean; warning?: string }> {
  const res = await authorizedFetch('/api/auth/enroll-owner-admin', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return parseApiResponse<{ session: AppUserSession; passwordLinked: boolean; warning?: string }>(
    res
  );
}

export async function fetchUsersFromServer(): Promise<AppUserRecord[]> {
  const res = await authorizedFetch('/api/admin/users', { method: 'GET' });
  const data = await parseApiResponse<{ users: AppUserRecord[] }>(res);
  return data.users || [];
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
  const res = await authorizedFetch('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return parseApiResponse<{ user: AppUserRecord; invitationLinkGenerated: boolean }>(res);
}

export async function updateUserOnServer(
  uid: string,
  payload: UpdateUserPayload
): Promise<AppUserRecord> {
  const res = await authorizedFetch(`/api/admin/users/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  const data = await parseApiResponse<{ user: AppUserRecord }>(res);
  return data.user;
}

export async function deleteUserOnServer(uid: string): Promise<void> {
  const res = await authorizedFetch(`/api/admin/users/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
  });
  await parseApiResponse<{ deleted: boolean }>(res);
}

// =========================================================================
// BOOTSTRAP & AUTHORIZED DATASET FETCHES
// =========================================================================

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

export async function fetchAuthorizedBootstrap(signal?: AbortSignal): Promise<BootstrapPayload> {
  const res = await authorizedFetch('/api/data/bootstrap', { method: 'GET', signal });
  return parseApiResponse<BootstrapPayload>(res);
}

export async function fetchPublishedDatasetFromServer<T>(
  dataset: DatasetKind,
  signal?: AbortSignal
): Promise<PublishedDatasetResponse<T>> {
  const res = await authorizedFetch(`/api/data/${dataset}/published`, { method: 'GET', signal });
  return parseApiResponse<PublishedDatasetResponse<T>>(res);
}

// =========================================================================
// VERSIONED STAGING & ATOMIC PUBLISH (ZERO AUTO-CLEAR, ZERO SILENT CAPS)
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
  const uploadId = params.uploadId || generateUploadId(params.dataset);
  const chunks = packItemsIntoByteBoundedChunks(params.items);
  const checksum = computeChunkManifestChecksum(
    chunks.map((c) => ({ chunkIndex: c.chunkIndex, checksum: c.checksum }))
  );
  const contentHash =
    params.contentHash ||
    computeContentHash([
      params.dataset,
      String(params.items.length),
      checksum,
    ]);

  params.onProgress?.(5, 'Membuat sesi staging aman di server...');

  // 1. Initialize staging manifest (does NOT touch active published data!)
  const initRes = await authorizedFetch(`/api/data/${params.dataset}/stage/init`, {
    method: 'POST',
    body: JSON.stringify({
      uploadId,
      baseRevision: params.baseRevision,
      clientClearEpoch: params.clientClearEpoch,
      rowCount: params.items.length,
      expectedChunkCount: chunks.length,
      checksum,
      fileName: params.fileName,
      contentHash,
      source: params.source,
      meta: params.meta,
    }),
  });
  const initData = await parseApiResponse<{
    manifest: { uploadId: string };
    duplicateSkipped?: boolean;
  }>(initRes);

  if (initData.duplicateSkipped) {
    const published = await fetchPublishedDatasetFromServer<T>(params.dataset);
    params.onProgress?.(100, 'Batch sudah terpublikasi sebelumnya (idempoten).');
    return {
      uploadId,
      pointer: published.pointer,
      rowCount: params.items.length,
      chunkCount: chunks.length,
      duplicateSkipped: true,
    };
  }

  // 2. Upload each byte-bounded chunk with fresh retry on transient failures
  try {
    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      await withBoundedTransientRetry(async () => {
        const chunkRes = await authorizedFetch(
          `/api/data/${params.dataset}/stage/${encodeURIComponent(uploadId)}/chunk/${chunk.chunkIndex}`,
          {
            method: 'POST',
            body: JSON.stringify({
              checksum: chunk.checksum,
              items: chunk.items,
              source: params.source,
            }),
          }
        );
        await parseApiResponse<{ ok: boolean }>(chunkRes);
      });

      const pct = 10 + Math.round(((i + 1) / Math.max(1, chunks.length)) * 80);
      params.onProgress?.(
        pct,
        `Mengunggah chunk ${i + 1}/${chunks.length} (${Math.ceil(chunk.byteSize / 1024)} KiB)...`
      );
    }

    // 3. Atomic commit & verification on server
    params.onProgress?.(95, 'Memverifikasi integritas & memublikasikan versi baru...');
    const commitRes = await authorizedFetch(
      `/api/data/${params.dataset}/stage/${encodeURIComponent(uploadId)}/commit`,
      {
        method: 'POST',
        body: JSON.stringify({ source: params.source }),
      }
    );
    const committed = await parseApiResponse<{ pointer: DatasetPointer }>(commitRes);
    params.onProgress?.(100, 'Tersinkron penuh!');

    return {
      uploadId,
      pointer: committed.pointer,
      rowCount: params.items.length,
      chunkCount: chunks.length,
    };
  } catch (err) {
    // Best-effort abort of incomplete staging session; active published data remains untouched
    try {
      await authorizedFetch(
        `/api/data/${params.dataset}/stage/${encodeURIComponent(uploadId)}/abort`,
        { method: 'POST' }
      );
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
  const res = await authorizedFetch(`/api/data/${params.dataset}/clear`, {
    method: 'POST',
    body: JSON.stringify({
      baseRevision: params.baseRevision,
      reason: params.reason,
    }),
  });
  const data = await parseApiResponse<{ pointer: DatasetPointer }>(res);
  return data.pointer;
}

// =========================================================================
// MASTER DATA & FOLLOW-UP MUTATIONS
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
  const res = await authorizedFetch('/api/data/master', {
    method: 'PUT',
    body: JSON.stringify(params),
  });
  const data = await parseApiResponse<{
    master: {
      dpsList: MasterPcpEntry[];
      depoList: MasterDepoEntry[];
      principalCatalog: MasterPrincipalCatalogEntry[];
      revision: number;
      updatedAt: string;
    };
  }>(res);
  return data.master;
}

export async function confirmFollowUpsOnServer(params: {
  records: Array<Omit<FollowUpRecord, 'updatedAt' | 'updatedByUid'>>;
  preserveConfirmedAndNotes?: boolean;
}): Promise<FollowUpRecord[]> {
  const res = await authorizedFetch('/api/data/followups/confirm', {
    method: 'POST',
    body: JSON.stringify({
      records: params.records,
      preserveConfirmedAndNotes: params.preserveConfirmedAndNotes !== false,
    }),
  });
  const data = await parseApiResponse<{ followUps: FollowUpRecord[] }>(res);
  return data.followUps || [];
}

export async function updateFollowUpOnServer(
  docId: string,
  patch: { status?: FollowUpStatus; notes?: string }
): Promise<FollowUpRecord> {
  const res = await authorizedFetch(`/api/data/followups/${encodeURIComponent(docId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  const data = await parseApiResponse<{ followUp: FollowUpRecord }>(res);
  return data.followUp;
}

export async function deleteFollowUpOnServer(docId: string): Promise<void> {
  const res = await authorizedFetch(`/api/data/followups/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
  await parseApiResponse<{ deleted: boolean }>(res);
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
    batches: published.batchesMeta.map((b) => ({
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
