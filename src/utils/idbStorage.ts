import { ClosingDataset, ProcessedOrderRow, ProcessedReturRow } from '../types';
import {
  CONFIGURED_FIRESTORE_DATABASE_ID,
  FIREBASE_PROJECT_ID,
} from '../firebase';
import {
  packItemsIntoByteBoundedChunksAsync,
  type DatasetKind,
  type ByteBoundedChunk,
} from './datasetVersioning';

const DB_NAME = 'AppCekIDH_LocalDB';
const DB_VERSION = 3;
const STORE_NAME = 'datasets';
const CLOSING_STORE_NAME = 'closing_chunks';
const PENDING_QUEUE_STORE = 'pending_uploads';
const RECOVERY_STORE = 'legacy_recovery';

export interface StorageScopeContext {
  projectId: string;
  databaseId: string;
  uid: string;
}

export function getDefaultStorageScope(uid: string): StorageScopeContext {
  return {
    projectId: FIREBASE_PROJECT_ID,
    databaseId: CONFIGURED_FIRESTORE_DATABASE_ID,
    uid: String(uid || '').trim(),
  };
}

export function buildStoragePrefix(ctx: StorageScopeContext, scope: string): string {
  if (!ctx.uid) {
    throw new Error('UID pengguna wajib tersedia untuk mengakses cache lokal terisolasi.');
  }
  return `${ctx.projectId}:${ctx.databaseId}:${ctx.uid}:${scope}`;
}

export interface VersionedLocalPointer {
  versionId: string;
  revision: number;
  clearEpoch: number;
  fileName: string;
  rowCount: number;
  chunkCount: number;
  updatedAt: string;
  extra?: Record<string, unknown>;
}

export interface PendingUploadJob {
  jobId: string;
  scopePrefix: string;
  dataset: DatasetKind;
  uploadId: string;
  baseRevision: number;
  clearEpoch: number;
  fileName: string;
  contentHash: string;
  rowCount: number;
  checksum: string;
  meta?: Record<string, unknown>;
  chunks: ByteBoundedChunk<unknown>[];
  createdAt: string;
  lastError?: string;
}

/**
 * Abstract KV driver interface allowing deterministic unit tests for QuotaExceededError,
 * transaction aborts, missing chunks, and cross-user isolation without browser IDB.
 */
export interface VersionedKvDriver {
  get<T>(storeName: string, key: string): Promise<T | undefined>;
  put(storeName: string, key: string, value: unknown): Promise<void>;
  delete(storeName: string, key: string): Promise<void>;
  keys(storeName: string): Promise<string[]>;
}

/**
 * Pure versioned staging storage manager built on top of `VersionedKvDriver`.
 * Guarantees:
 *  - New chunks are staged under a fresh `versionId` WITHOUT deleting the active version.
 *  - Every staged chunk `0..chunkCount-1` is verified before committing the active pointer.
 *  - On any error (e.g. `QuotaExceededError` or abort), staged chunks are rolled back and
 *    the previous committed pointer + chunks remain completely intact.
 *  - Readers verify ALL chunks exist before returning data (refusing partial/corrupt reads).
 */
export class VersionedScopedStorage {
  private driver: VersionedKvDriver;

  constructor(driver: VersionedKvDriver) {
    this.driver = driver;
  }

  private pointerKey(ctx: StorageScopeContext, scope: string): string {
    return `${buildStoragePrefix(ctx, scope)}:pointer`;
  }

  private chunkKey(ctx: StorageScopeContext, scope: string, versionId: string, idx: number): string {
    return `${buildStoragePrefix(ctx, scope)}:v:${versionId}:c:${idx}`;
  }

  async saveVersionedChunks<T>(params: {
    ctx: StorageScopeContext;
    scope: string;
    storeName?: string;
    items: T[];
    fileName: string;
    revision: number;
    clearEpoch: number;
    extra?: Record<string, unknown>;
    maxChunkBytes?: number;
  }): Promise<VersionedLocalPointer> {
    const storeName = params.storeName || CLOSING_STORE_NAME;
    const versionId = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const chunks = await packItemsIntoByteBoundedChunksAsync(params.items, {
      maxChunkBytes: params.maxChunkBytes,
    });
    const chunkCount = chunks.length;
    const prevPointer = await this.driver.get<VersionedLocalPointer>(
      STORE_NAME,
      this.pointerKey(params.ctx, params.scope)
    );

    const stagedKeys: string[] = [];
    try {
      // 1. Stage all chunks under new versionId (active data untouched!) and release references promptly
      for (let i = 0; i < chunkCount; i++) {
        const chunk = chunks[i];
        const key = this.chunkKey(params.ctx, params.scope, versionId, chunk.chunkIndex);
        await this.driver.put(storeName, key, chunk.items);
        stagedKeys.push(key);
        chunk.items = [];
        if (i % 10 === 9) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      // 2. Verify every expected chunk exists before pointer swap
      for (let i = 0; i < chunkCount; i++) {
        const verifyKey = this.chunkKey(params.ctx, params.scope, versionId, i);
        const present = await this.driver.get(storeName, verifyKey);
        if (!Array.isArray(present)) {
          throw new Error(`Verifikasi cache lokal gagal: chunk ke-${i + 1} tidak ditemukan.`);
        }
        if (i % 12 === 11) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      // 3. Commit pointer atomically
      const nextPointer: VersionedLocalPointer = {
        versionId,
        revision: params.revision,
        clearEpoch: params.clearEpoch,
        fileName: params.fileName,
        rowCount: params.items.length,
        chunkCount,
        updatedAt: new Date().toISOString(),
        extra: params.extra,
      };
      await this.driver.put(STORE_NAME, this.pointerKey(params.ctx, params.scope), nextPointer);

      // 4. Clean up superseded version chunks AFTER pointer commit
      if (prevPointer && prevPointer.versionId && prevPointer.versionId !== versionId) {
        for (let i = 0; i < prevPointer.chunkCount; i++) {
          const oldKey = this.chunkKey(params.ctx, params.scope, prevPointer.versionId, i);
          try {
            await this.driver.delete(storeName, oldKey);
          } catch {
            // Non-fatal stale cleanup
          }
        }
      }

      return nextPointer;
    } catch (err) {
      // Rollback ONLY the newly staged chunks; keep previous committed pointer intact!
      for (const key of stagedKeys) {
        try {
          await this.driver.delete(storeName, key);
        } catch {
          // Best-effort rollback
        }
      }
      throw err;
    }
  }

  async loadVersionedChunks<T>(params: {
    ctx: StorageScopeContext;
    scope: string;
    storeName?: string;
  }): Promise<{ pointer: VersionedLocalPointer; items: T[] } | null> {
    const storeName = params.storeName || CLOSING_STORE_NAME;
    const pointer = await this.driver.get<VersionedLocalPointer>(
      STORE_NAME,
      this.pointerKey(params.ctx, params.scope)
    );
    if (!pointer) return null;

    const items: T[] = [];
    for (let i = 0; i < pointer.chunkCount; i++) {
      const key = this.chunkKey(params.ctx, params.scope, pointer.versionId, i);
      const chunk = await this.driver.get<T[]>(storeName, key);
      if (!Array.isArray(chunk)) {
        throw new Error(
          `Cache lokal ${params.scope} rusak atau tidak lengkap (chunk ke-${i + 1} dari ${pointer.chunkCount} hilang).`
        );
      }
      for (const row of chunk) {
        items.push(row);
      }
      if (i % 12 === 11) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    if (items.length !== pointer.rowCount) {
      throw new Error(
        `Integritas cache lokal ${params.scope} tidak cocok (${items.length} baris terbaca, seharusnya ${pointer.rowCount}).`
      );
    }

    return { pointer, items };
  }

  async clearScope(ctx: StorageScopeContext, scope: string, storeName = CLOSING_STORE_NAME): Promise<void> {
    const prefix = `${buildStoragePrefix(ctx, scope)}:`;
    const pointerKey = this.pointerKey(ctx, scope);
    await this.driver.delete(STORE_NAME, pointerKey);

    const chunkKeys = await this.driver.keys(storeName);
    for (const k of chunkKeys) {
      if (k.startsWith(prefix)) {
        await this.driver.delete(storeName, k);
      }
    }
  }

  async clearAllUserCaches(ctx: StorageScopeContext): Promise<void> {
    const userPrefix = `${ctx.projectId}:${ctx.databaseId}:${ctx.uid}:`;
    for (const store of [STORE_NAME, CLOSING_STORE_NAME]) {
      const keys = await this.driver.keys(store);
      for (const k of keys) {
        if (k.startsWith(userPrefix)) {
          await this.driver.delete(store, k);
        }
      }
    }
  }

  async enqueuePendingUpload(ctx: StorageScopeContext, job: Omit<PendingUploadJob, 'scopePrefix'>): Promise<void> {
    const scopePrefix = buildStoragePrefix(ctx, 'pending');
    const key = `${scopePrefix}:${job.jobId}`;
    await this.driver.put(PENDING_QUEUE_STORE, key, { ...job, scopePrefix });
  }

  async listPendingUploads(ctx: StorageScopeContext): Promise<PendingUploadJob[]> {
    const scopePrefix = `${buildStoragePrefix(ctx, 'pending')}:`;
    const keys = await this.driver.keys(PENDING_QUEUE_STORE);
    const out: PendingUploadJob[] = [];
    for (const k of keys) {
      if (k.startsWith(scopePrefix)) {
        const val = await this.driver.get<PendingUploadJob>(PENDING_QUEUE_STORE, k);
        if (val) out.push(val);
      }
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async removePendingUpload(ctx: StorageScopeContext, jobId: string): Promise<void> {
    const key = `${buildStoragePrefix(ctx, 'pending')}:${jobId}`;
    await this.driver.delete(PENDING_QUEUE_STORE, key);
  }
}

/**
 * Browser IndexedDB driver implementation awaiting transaction completion (`tx.oncomplete`).
 */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak tersedia pada lingkungan ini.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
      if (!db.objectStoreNames.contains(CLOSING_STORE_NAME)) {
        db.createObjectStore(CLOSING_STORE_NAME);
      }
      if (!db.objectStoreNames.contains(PENDING_QUEUE_STORE)) {
        db.createObjectStore(PENDING_QUEUE_STORE);
      }
      if (!db.objectStoreNames.contains(RECOVERY_STORE)) {
        db.createObjectStore(RECOVERY_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Gagal membuka IndexedDB.'));
  });
}

function createIndexedDbDriver(): VersionedKvDriver {
  return {
    async get<T>(storeName: string, key: string): Promise<T | undefined> {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result as T | undefined);
        req.onerror = () => reject(req.error);
      });
    },
    async put(storeName: string, key: string, value: unknown): Promise<void> {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).put(value, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write error'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
      });
    },
    async delete(storeName: string, key: string): Promise<void> {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB delete error'));
      });
    },
    async keys(storeName: string): Promise<string[]> {
      const db = await openDB();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAllKeys();
        req.onsuccess = () => resolve((req.result || []).map((k) => String(k)));
        req.onerror = () => reject(req.error);
      });
    },
  };
}

let singletonStorage: VersionedScopedStorage | null = null;
function getBrowserStorage(): VersionedScopedStorage {
  if (!singletonStorage) {
    singletonStorage = new VersionedScopedStorage(createIndexedDbDriver());
  }
  return singletonStorage;
}

/**
 * Detects pre-upgrade un-namespaced legacy business datasets (`current_orders`, `current_retur`,
 * `closing_meta_v2`) in IndexedDB and moves them into the restricted `legacy_recovery` store
 * for owner reconciliation WITHOUT exposing them to unauthenticated or unauthorized sessions.
 */
export async function preserveLegacyBusinessDataToRecovery(): Promise<{
  archivedKeys: string[];
}> {
  if (typeof indexedDB === 'undefined') return { archivedKeys: [] };
  const driver = createIndexedDbDriver();
  const legacyKeys = ['current_orders', 'current_retur', 'closing_meta_v2'];
  const archivedKeys: string[] = [];

  for (const key of legacyKeys) {
    try {
      const existing = await driver.get(STORE_NAME, key);
      if (existing !== undefined) {
        const recoveryKey = `recovery_${key}_${Date.now()}`;
        await driver.put(RECOVERY_STORE, recoveryKey, {
          legacyKey: key,
          archivedAt: new Date().toISOString(),
          payload: existing,
        });
        await driver.delete(STORE_NAME, key);
        archivedKeys.push(key);
      }
    } catch {
      // Best-effort legacy archival
    }
  }
  return { archivedKeys };
}

export async function saveOrdersToIDB(
  uid: string,
  orders: ProcessedOrderRow[],
  fileName: string,
  revision = 0,
  clearEpoch = 0
): Promise<VersionedLocalPointer> {
  return getBrowserStorage().saveVersionedChunks({
    ctx: getDefaultStorageScope(uid),
    scope: 'orders',
    items: orders,
    fileName,
    revision,
    clearEpoch,
  });
}

export async function loadOrdersFromIDB(uid: string): Promise<{
  orders: ProcessedOrderRow[];
  fileName: string;
  revision: number;
  clearEpoch: number;
} | null> {
  const loaded = await getBrowserStorage().loadVersionedChunks<ProcessedOrderRow>({
    ctx: getDefaultStorageScope(uid),
    scope: 'orders',
  });
  if (!loaded) return null;
  return {
    orders: loaded.items,
    fileName: loaded.pointer.fileName,
    revision: loaded.pointer.revision,
    clearEpoch: loaded.pointer.clearEpoch,
  };
}

export async function clearOrdersFromIDB(uid: string): Promise<void> {
  await getBrowserStorage().clearScope(getDefaultStorageScope(uid), 'orders');
}

export async function saveReturToIDB(
  uid: string,
  returRows: ProcessedReturRow[],
  fileName: string,
  revision = 0,
  clearEpoch = 0
): Promise<VersionedLocalPointer> {
  return getBrowserStorage().saveVersionedChunks({
    ctx: getDefaultStorageScope(uid),
    scope: 'retur',
    items: returRows,
    fileName,
    revision,
    clearEpoch,
  });
}

export async function loadReturFromIDB(uid: string): Promise<{
  returRows: ProcessedReturRow[];
  fileName: string;
  revision: number;
  clearEpoch: number;
} | null> {
  const loaded = await getBrowserStorage().loadVersionedChunks<ProcessedReturRow>({
    ctx: getDefaultStorageScope(uid),
    scope: 'retur',
  });
  if (!loaded) return null;
  return {
    returRows: loaded.items,
    fileName: loaded.pointer.fileName,
    revision: loaded.pointer.revision,
    clearEpoch: loaded.pointer.clearEpoch,
  };
}

export async function clearReturFromIDB(uid: string): Promise<void> {
  await getBrowserStorage().clearScope(getDefaultStorageScope(uid), 'retur');
}

export async function saveClosingToIDB(
  uid: string,
  dataset: ClosingDataset,
  revision = 0,
  clearEpoch = 0
): Promise<VersionedLocalPointer> {
  return getBrowserStorage().saveVersionedChunks({
    ctx: getDefaultStorageScope(uid),
    scope: 'closing',
    items: dataset.compactLines,
    fileName: dataset.batches[dataset.batches.length - 1]?.fileName || '',
    revision,
    clearEpoch,
    extra: {
      headers: dataset.headers,
      batches: dataset.batches,
    },
  });
}

export async function loadClosingFromIDB(uid: string): Promise<{
  dataset: ClosingDataset;
  revision: number;
  clearEpoch: number;
} | null> {
  const loaded = await getBrowserStorage().loadVersionedChunks<string>({
    ctx: getDefaultStorageScope(uid),
    scope: 'closing',
  });
  if (!loaded) return null;
  const extra = loaded.pointer.extra || {};
  return {
    dataset: {
      headers: Array.isArray(extra.headers) ? (extra.headers as string[]) : [],
      compactLines: loaded.items,
      batches: Array.isArray(extra.batches)
        ? (extra.batches as ClosingDataset['batches'])
        : [],
      revision: loaded.pointer.revision,
    },
    revision: loaded.pointer.revision,
    clearEpoch: loaded.pointer.clearEpoch,
  };
}

export async function clearClosingFromIDB(uid: string): Promise<void> {
  await getBrowserStorage().clearScope(getDefaultStorageScope(uid), 'closing');
}

export async function clearAllUserCachesInIDB(uid: string): Promise<void> {
  if (!uid) return;
  await getBrowserStorage().clearAllUserCaches(getDefaultStorageScope(uid));
}

export async function enqueuePendingUploadJob(
  uid: string,
  job: Omit<PendingUploadJob, 'scopePrefix'>
): Promise<void> {
  await getBrowserStorage().enqueuePendingUpload(getDefaultStorageScope(uid), job);
}

export async function listPendingUploadJobs(uid: string): Promise<PendingUploadJob[]> {
  return getBrowserStorage().listPendingUploads(getDefaultStorageScope(uid));
}

export async function removePendingUploadJob(uid: string, jobId: string): Promise<void> {
  await getBrowserStorage().removePendingUpload(getDefaultStorageScope(uid), jobId);
}
