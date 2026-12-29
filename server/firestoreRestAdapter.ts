import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json';
import type { AppUserRecord } from '../src/types';
import { sanitizeAllowedMenus } from '../src/utils/rbac';
import {
  decodeChunkItemsPayload,
  extractLegacyDatasetBatches,
  mergeClosingBatchDatasets,
  type DatasetKind,
  type DatasetManifest,
  type DatasetPointer,
} from '../src/utils/datasetVersioning';
import {
  InMemoryAppServerStore,
  REQUIRED_DATABASE_ID,
  type AppServerStore,
  type PublishedDatasetResult,
  type ServerAuthAdapter,
  type VerifiedIdTokenResult,
} from './store';

interface FirestoreRestValue {
  nullValue?: null;
  booleanValue?: boolean;
  integerValue?: string;
  doubleValue?: number;
  stringValue?: string;
  timestampValue?: string;
  arrayValue?: { values?: FirestoreRestValue[] };
  mapValue?: { fields?: Record<string, FirestoreRestValue> };
}

interface FirestoreRestDoc {
  name?: string;
  fields?: Record<string, FirestoreRestValue>;
}

function decodeFirestoreValue(val: FirestoreRestValue | undefined): unknown {
  if (!val) return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const out: Record<string, unknown> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreDoc(doc: FirestoreRestDoc): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fields = doc.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

function getValidatedProjectConfig(): { projectId: string; databaseId: string } {
  const projectId = String(firebaseConfig.projectId || '').trim();
  const databaseId = String(firebaseConfig.firestoreDatabaseId || '').trim();
  if (!projectId) {
    throw new Error('firebase-applet-config.json missing projectId');
  }
  if (!databaseId || databaseId !== REQUIRED_DATABASE_ID) {
    throw new Error(
      `Invalid firestoreDatabaseId: expected "${REQUIRED_DATABASE_ID}", got "${databaseId || '(default)'}"`
    );
  }
  return { projectId, databaseId };
}

/**
 * Verifies a Firebase ID token using ONLY Google's public JWKS certificates (no IAM,
 * no service account key required). Works identically on Vercel, AI Studio, and Cloud Run.
 */
export async function verifyFirebaseTokenWithoutIam(token: string): Promise<VerifiedIdTokenResult> {
  const { projectId } = getValidatedProjectConfig();
  const adminApp = getApps().length === 0 ? initializeApp({ projectId }) : getApp();
  const decoded = await getAuth(adminApp).verifyIdToken(token);
  const provider = decoded.firebase?.sign_in_provider;
  return {
    uid: decoded.uid,
    email: decoded.email,
    emailVerified: Boolean(decoded.email_verified),
    signInProvider: provider,
    isAnonymous: provider === 'anonymous',
  };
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

/**
 * Read-only Firestore REST store that authenticates every request with the caller's
 * verified Firebase ID token. Firestore itself enforces `firestore.rules` for the caller,
 * requiring ZERO IAM grants and ZERO service account keys on Vercel or AI Studio.
 */
export class UserTokenFirestoreRestStore extends InMemoryAppServerStore implements AppServerStore {
  private readonly baseUrl: string;
  private readonly idToken: string;

  constructor(idToken: string) {
    super();
    const { projectId, databaseId } = getValidatedProjectConfig();
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
    this.idToken = idToken;
  }

  private async fetchDoc(docPath: string): Promise<Record<string, unknown> | null> {
    const res = await fetch(`${this.baseUrl}/${docPath}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.idToken}`,
      },
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Firestore REST GET ${docPath} failed (${res.status})`);
    }
    const json = (await res.json()) as FirestoreRestDoc;
    return decodeFirestoreDoc(json);
  }

  private async listCollectionDocs(
    colName: string,
    initialPageSize = 15
  ): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
    const allDocs: Array<{ id: string; data: Record<string, unknown> }> = [];
    let pageToken = '';
    let pageSize = initialPageSize;
    const MAX_PAGES = 300;

    for (let page = 0; page < MAX_PAGES; page++) {
      const qs = new URLSearchParams({ pageSize: String(pageSize) });
      if (pageToken) qs.set('pageToken', pageToken);

      const res = await fetch(`${this.baseUrl}/${encodeURIComponent(colName)}?${qs.toString()}`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.idToken}`,
        },
      });
      if (res.status === 404 || res.status === 403) break;
      if (!res.ok) {
        if (res.status === 400 && pageSize > 1) {
          pageSize = Math.max(1, Math.floor(pageSize / 2));
          continue;
        }
        break;
      }
      const json = (await res.json()) as {
        documents?: FirestoreRestDoc[];
        nextPageToken?: string;
      };
      const docs = json.documents || [];
      for (const d of docs) {
        const nameParts = String(d.name || '').split('/');
        const id = nameParts[nameParts.length - 1] || '';
        allDocs.push({ id, data: decodeFirestoreDoc(d) });
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }

    return allDocs;
  }

  async getMembership(uid: string): Promise<AppUserRecord | null> {
    const data = await this.fetchDoc(`memberships/${encodeURIComponent(uid)}`);
    if (!data) return null;
    const rec = data as unknown as AppUserRecord;
    return {
      ...rec,
      id: uid,
      uid,
      allowedMenus: sanitizeAllowedMenus(rec.role, rec.allowedMenus),
    };
  }

  private async fetchCommittedChunks(
    dataset: DatasetKind,
    uploadId: string,
    expectedChunkCount: number
  ): Promise<unknown[]> {
    const col = chunkCollectionName(dataset);
    const items: unknown[] = [];
    const CONCURRENCY = 10;

    for (let start = 0; start < expectedChunkCount; start += CONCURRENCY) {
      const end = Math.min(expectedChunkCount, start + CONCURRENCY);
      const batchPromises: Array<Promise<{ idx: number; items: unknown[] }>> = [];
      for (let idx = start; idx < end; idx++) {
        const chunkId = makeChunkDocId(uploadId, idx);
        batchPromises.push(
          (async () => {
            const docData = await this.fetchDoc(`${col}/${encodeURIComponent(chunkId)}`);
            if (!docData || docData.status !== 'committed') {
              return { idx, items: [] };
            }
            const decoded = decodeChunkItemsPayload(docData);
            return { idx, items: decoded || [] };
          })()
        );
      }
      const results = await Promise.all(batchPromises);
      results.sort((a, b) => a.idx - b.idx);
      for (const r of results) {
        for (const it of r.items) items.push(it);
      }
    }
    return items;
  }

  async getPublishedDataset(dataset: DatasetKind): Promise<PublishedDatasetResult> {
    const ptrData = await this.fetchDoc(`dataset_pointers/${encodeURIComponent(dataset)}`);
    const pointer: DatasetPointer = ptrData
      ? { ...defaultPointer(dataset), ...(ptrData as unknown as DatasetPointer) }
      : defaultPointer(dataset);

    if (dataset !== 'closing' && !ptrData) {
      const legacyDocs = await this.listCollectionDocs(legacyBatchCollectionName(dataset));
      if (legacyDocs.length > 0) {
        const extracted = extractLegacyDatasetBatches(dataset, legacyDocs);
        if (extracted.items.length > 0) {
          const legacyPtr: DatasetPointer = {
            ...pointer,
            rowCount: extracted.items.length,
            chunkCount: legacyDocs.length,
            fileName: extracted.fileName,
            updatedAt: extracted.updatedAt,
          };
          return {
            pointer: legacyPtr,
            manifest: null,
            items: extracted.items,
            batchesMeta: extracted.batchesMeta,
          };
        }
      }
    }

    if (dataset === 'closing') {
      let legacyPart: {
        headers: string[];
        items: string[];
        batchesMeta: PublishedDatasetResult['batchesMeta'];
      } | null = null;

      if (pointer.clearEpoch === 0) {
        const legacyDocs = await this.listCollectionDocs(legacyBatchCollectionName('closing'));
        if (legacyDocs.length > 0) {
          const extracted = extractLegacyDatasetBatches<string>('closing', legacyDocs);
          if (extracted.items.length > 0) {
            legacyPart = {
              headers: extracted.headers,
              items: extracted.items,
              batchesMeta: extracted.batchesMeta,
            };
          }
        }
      }

      const batchIds = pointer.committedBatchIds || [];
      const v2Items: string[] = [];
      const v2BatchesMeta: PublishedDatasetResult['batchesMeta'] = [];
      let lastManifest: DatasetManifest | null = null;

      for (const batchId of batchIds) {
        const mData = await this.fetchDoc(`dataset_manifests/${encodeURIComponent(batchId)}`);
        if (!mData || mData.status !== 'committed') continue;
        const manifest = mData as unknown as DatasetManifest;
        lastManifest = manifest;
        const chunkItems = await this.fetchCommittedChunks(
          'closing',
          batchId,
          Number(manifest.expectedChunkCount || 0)
        );
        for (const it of chunkItems) v2Items.push(String(it));
        v2BatchesMeta.push({
          uploadId: manifest.uploadId,
          fileName: manifest.fileName,
          uploadedAt: manifest.committedAt || manifest.createdAt,
          rowCount: manifest.rowCount,
          columnCount: Array.isArray(manifest.meta?.headers)
            ? (manifest.meta.headers as string[]).length
            : (pointer.headers || []).length,
          contentHash: manifest.contentHash || '',
          revision: manifest.revision,
        });
      }

      const merged = mergeClosingBatchDatasets(
        legacyPart,
        v2Items.length > 0 || v2BatchesMeta.length > 0
          ? {
              headers: pointer.headers || [],
              items: v2Items,
              batchesMeta: v2BatchesMeta,
            }
          : null
      );

      return {
        pointer: {
          ...pointer,
          rowCount: merged.items.length,
          headers: merged.headers,
        },
        manifest: lastManifest,
        items: merged.items,
        batchesMeta: merged.batchesMeta,
        headers: merged.headers,
      };
    }

    if (!pointer.activeUploadId) {
      return { pointer, manifest: null, items: [], batchesMeta: [] };
    }

    const mData = await this.fetchDoc(
      `dataset_manifests/${encodeURIComponent(pointer.activeUploadId)}`
    );
    if (!mData || mData.status !== 'committed') {
      return { pointer, manifest: null, items: [], batchesMeta: [] };
    }
    const manifest = mData as unknown as DatasetManifest;
    const items = await this.fetchCommittedChunks(
      dataset,
      manifest.uploadId,
      Number(manifest.expectedChunkCount || 0)
    );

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
          contentHash: manifest.contentHash || '',
          revision: manifest.revision,
        },
      ],
    };
  }
}

export function createZeroIamAuthAdapter(): ServerAuthAdapter {
  return {
    verifyIdToken(token: string) {
      return verifyFirebaseTokenWithoutIam(token);
    },
    async createAuthUser() {
      throw new Error('Not supported in zero-IAM mode');
    },
    async updateAuthUser() {
      throw new Error('Not supported in zero-IAM mode');
    },
    async deleteAuthUser() {
      throw new Error('Not supported in zero-IAM mode');
    },
    async revokeRefreshTokens() {
      throw new Error('Not supported in zero-IAM mode');
    },
  };
}
