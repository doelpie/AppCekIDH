import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppUserRecord } from '../src/types';
import { sanitizeAllowedMenus } from '../src/utils/rbac.js';
import {
  decodeChunkItemsPayload,
  extractLegacyDatasetBatches,
  mergeClosingBatchDatasets,
  type DatasetKind,
  type DatasetManifest,
  type DatasetPointer,
} from '../src/utils/datasetVersioning.js';
import type {
  PublishedDatasetResult,
  ServerAuthAdapter,
  VerifiedIdTokenResult,
} from './store';

const REQUIRED_DATABASE_ID = 'cekorderidhlookup';
const DEFAULT_PUBLIC_PROJECT_ID = 'virtual-ellipse-138923';
const GOOGLE_X509_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface GeminiDatasetStore {
  getPublishedDataset(dataset: DatasetKind): Promise<
    PublishedDatasetResult & {
      partialLegacyNote?: string;
    }
  >;
}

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

let cachedProjectConfig: { projectId: string; databaseId: string } | null = null;

/**
 * Resolves Firebase public projectId & named databaseId without bare ESM JSON imports
 * (which crash Node 20/22 ESM on Vercel with ERR_IMPORT_ATTRIBUTE_MISSING).
 */
export function getValidatedProjectConfig(): { projectId: string; databaseId: string } {
  if (cachedProjectConfig) return cachedProjectConfig;

  let fileConfig: { projectId?: string; firestoreDatabaseId?: string } | null = null;
  const candidatePaths: string[] = [path.resolve(process.cwd(), 'firebase-applet-config.json')];
  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    candidatePaths.push(path.resolve(currentDir, '../firebase-applet-config.json'));
  } catch {
    // Ignore if import.meta.url is non-file in a custom bundler
  }

  for (const candidate of candidatePaths) {
    try {
      if (fs.existsSync(candidate)) {
        fileConfig = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        break;
      }
    } catch {
      // Try next candidate or safe env/default fallback
    }
  }

  const projectId = String(
    fileConfig?.projectId ||
      process.env.FIREBASE_PROJECT_ID ||
      process.env.VITE_FIREBASE_PROJECT_ID ||
      DEFAULT_PUBLIC_PROJECT_ID
  ).trim();
  const databaseId = String(
    fileConfig?.firestoreDatabaseId ||
      process.env.FIRESTORE_DATABASE_ID ||
      REQUIRED_DATABASE_ID
  ).trim();

  if (!projectId) {
    throw new Error('Firebase projectId is missing.');
  }
  if (!databaseId || databaseId !== REQUIRED_DATABASE_ID) {
    throw new Error(
      `Invalid firestoreDatabaseId: expected "${REQUIRED_DATABASE_ID}", got "${databaseId || '(default)'}"`
    );
  }

  cachedProjectConfig = { projectId, databaseId };
  return cachedProjectConfig;
}

// ---------------------------------------------------------------------------
// Zero-dependency cryptographic Firebase ID Token verifier (RS256 + Google x509)
// ---------------------------------------------------------------------------

interface CachedGoogleCerts {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let cachedGoogleCerts: CachedGoogleCerts | null = null;

async function getGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedGoogleCerts && now < cachedGoogleCerts.expiresAtMs) {
    return cachedGoogleCerts.certs;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(GOOGLE_X509_CERTS_URL, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch Google x509 certs (HTTP ${res.status})`);
    }
    const certs = (await res.json()) as Record<string, string>;
    const cacheControl = res.headers.get('cache-control') || '';
    const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
    const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;
    cachedGoogleCerts = {
      certs,
      expiresAtMs: now + maxAgeSec * 1000,
    };
    return certs;
  } finally {
    clearTimeout(timer);
  }
}

function decodeBase64UrlJson<T>(segment: string): T {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  const raw = Buffer.from(normalized + pad, 'base64').toString('utf8');
  return JSON.parse(raw) as T;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const pad = normalized.length % 4 === 0 ? '' : '='.repeat(4 - (normalized.length % 4));
  return Buffer.from(normalized + pad, 'base64');
}

interface FirebaseJwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

interface FirebaseJwtPayload {
  aud?: string;
  iss?: string;
  sub?: string;
  user_id?: string;
  exp?: number;
  iat?: number;
  auth_time?: number;
  email?: string;
  email_verified?: boolean;
  firebase?: {
    sign_in_provider?: string;
  };
}

/**
 * Cryptographically verifies a Firebase ID token using ONLY Node's built-in `node:crypto`
 * and Google's official public x509 certificates (`securetoken@system.gserviceaccount.com`).
 * Requires ZERO IAM permissions, ZERO service account keys, and ZERO `firebase-admin` runtime imports.
 */
export async function verifyFirebaseTokenWithoutIam(token: string): Promise<VerifiedIdTokenResult> {
  const trimmed = String(token || '').trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1]) {
    throw new Error('Malformed Firebase ID token.');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  const header = decodeBase64UrlJson<FirebaseJwtHeader>(headerSeg);
  const payload = decodeBase64UrlJson<FirebaseJwtPayload>(payloadSeg);
  const { projectId } = getValidatedProjectConfig();

  const nowSec = Math.floor(Date.now() / 1000);
  const clockSkewSec = 300;
  const isEmulatorMode = Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST);

  if (isEmulatorMode && header.alg === 'none') {
    // Allow unsigned Firebase Auth Emulator tokens ONLY when FIREBASE_AUTH_EMULATOR_HOST is explicitly set
  } else {
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
      throw new Error('Invalid JWT header algorithm or kid.');
    }
    if (!sigSeg) {
      throw new Error('Missing JWT signature.');
    }

    let certs = await getGooglePublicCerts(false);
    let certPem = certs[header.kid];
    if (!certPem) {
      // Handle Google key rotation by refreshing once
      certs = await getGooglePublicCerts(true);
      certPem = certs[header.kid];
    }
    if (!certPem) {
      throw new Error('Unknown Firebase signing key id (kid).');
    }

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerSeg}.${payloadSeg}`);
    verifier.end();
    const isValidSig = verifier.verify(certPem, decodeBase64UrlBuffer(sigSeg));
    if (!isValidSig) {
      throw new Error('Invalid Firebase ID token signature.');
    }
  }

  const expectedIssuer = `https://securetoken.google.com/${projectId}`;
  if (payload.aud !== projectId) {
    throw new Error('Invalid Firebase ID token audience.');
  }
  if (payload.iss !== expectedIssuer) {
    throw new Error('Invalid Firebase ID token issuer.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + clockSkewSec) {
    throw new Error('Invalid Firebase ID token issued-at timestamp.');
  }
  if (payload.auth_time !== undefined && (typeof payload.auth_time !== 'number' || payload.auth_time > nowSec + clockSkewSec)) {
    throw new Error('Invalid Firebase ID token auth_time.');
  }

  const uid = typeof payload.sub === 'string' && payload.sub.length > 0 && payload.sub.length <= 128
    ? payload.sub
    : '';
  if (!uid) {
    throw new Error('Invalid Firebase ID token subject (sub).');
  }

  const provider = payload.firebase?.sign_in_provider;
  return {
    uid,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified: Boolean(payload.email_verified),
    signInProvider: provider,
    isAnonymous: provider === 'anonymous',
  };
}

// ---------------------------------------------------------------------------
// Budgeted Read-Only Firestore REST Store (User-Token Authenticated)
// ---------------------------------------------------------------------------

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

async function fetchWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 8000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export interface LegacyReadBudgetOptions {
  maxDurationMs?: number;
  maxRawBytes?: number;
  maxPages?: number;
  initialPageSize?: number;
}

/**
 * Read-only Firestore REST store that authenticates every request with the caller's
 * verified Firebase ID token. Firestore itself enforces `firestore.rules` for the caller,
 * requiring ZERO IAM grants, ZERO service account keys, and ZERO `firebase-admin` imports.
 */
export class UserTokenFirestoreRestStore implements GeminiDatasetStore {
  private readonly baseUrl: string;
  private readonly idToken: string;

  constructor(idToken: string) {
    const { projectId, databaseId } = getValidatedProjectConfig();
    const emulatorHost = (process.env.FIRESTORE_EMULATOR_HOST || '').trim();
    const origin = emulatorHost
      ? `http://${emulatorHost.replace(/^https?:\/\//, '')}`
      : 'https://firestore.googleapis.com';
    this.baseUrl = `${origin}/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
    this.idToken = idToken;
  }

  private async fetchDoc(docPath: string, timeoutMs = 8000): Promise<Record<string, unknown> | null> {
    const res = await fetchWithTimeout(
      `${this.baseUrl}/${docPath}`,
      { Authorization: `Bearer ${this.idToken}` },
      timeoutMs
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Firestore REST GET ${docPath} failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as FirestoreRestDoc;
    return decodeFirestoreDoc(json);
  }

  /**
   * Streams & extracts legacy pre-v2 batch collections page-by-page within strict time and memory
   * budgets so 128+ MiB historical collections NEVER trigger Vercel serverless timeouts or OOMs.
   */
  private async readLegacyDatasetBudgeted<T>(
    dataset: DatasetKind,
    options: LegacyReadBudgetOptions = {}
  ): Promise<{
    items: T[];
    headers: string[];
    fileName: string;
    updatedAt: string;
    batchesMeta: PublishedDatasetResult['batchesMeta'];
    docCount: number;
    truncated: boolean;
  }> {
    const colName = legacyBatchCollectionName(dataset);
    const maxDurationMs = options.maxDurationMs ?? 5500;
    const maxRawBytes = options.maxRawBytes ?? 16 * 1024 * 1024;
    const maxPages = options.maxPages ?? 35;
    let pageSize = options.initialPageSize ?? 10;

    const startedAt = Date.now();
    let totalRawBytes = 0;
    let pageToken = '';
    let docCount = 0;
    let truncated = false;

    const items: T[] = [];
    let headers: string[] = [];
    let fileName = '';
    let updatedAt = '';
    const batchesMeta: PublishedDatasetResult['batchesMeta'] = [];

    for (let page = 0; page < maxPages; page++) {
      const elapsed = Date.now() - startedAt;
      if (elapsed >= maxDurationMs || totalRawBytes >= maxRawBytes) {
        truncated = true;
        break;
      }

      const remainingMs = Math.max(1500, maxDurationMs - elapsed + 1000);
      const qs = new URLSearchParams({ pageSize: String(pageSize) });
      if (pageToken) qs.set('pageToken', pageToken);

      let res: Response;
      try {
        res = await fetchWithTimeout(
          `${this.baseUrl}/${encodeURIComponent(colName)}?${qs.toString()}`,
          { Authorization: `Bearer ${this.idToken}` },
          Math.min(6000, remainingMs)
        );
      } catch {
        truncated = true;
        break;
      }

      if (res.status === 404 || res.status === 403) break;
      if (!res.ok) {
        if ((res.status === 400 || res.status === 500 || res.status === 503) && pageSize > 1) {
          pageSize = Math.max(1, Math.floor(pageSize / 2));
          continue;
        }
        truncated = docCount > 0;
        break;
      }

      const rawText = await res.text();
      totalRawBytes += Buffer.byteLength(rawText, 'utf8');

      let json: { documents?: FirestoreRestDoc[]; nextPageToken?: string };
      try {
        json = JSON.parse(rawText) as { documents?: FirestoreRestDoc[]; nextPageToken?: string };
      } catch {
        truncated = true;
        break;
      }

      const docs = json.documents || [];
      if (docs.length === 0) break;

      const pageDecoded = docs.map((d) => {
        const nameParts = String(d.name || '').split('/');
        const id = nameParts[nameParts.length - 1] || '';
        return { id, data: decodeFirestoreDoc(d) };
      });
      docCount += pageDecoded.length;

      // Extract immediately per page so raw FirestoreRestDoc payloads can be GC'd right away
      const extracted = extractLegacyDatasetBatches<T>(dataset, pageDecoded);
      if (extracted.headers.length > 0 && headers.length === 0) {
        headers = extracted.headers;
      }
      if (extracted.fileName && !fileName) {
        fileName = extracted.fileName;
      }
      if (extracted.updatedAt && extracted.updatedAt > updatedAt) {
        updatedAt = extracted.updatedAt;
      }
      for (const it of extracted.items) items.push(it);
      for (const meta of extracted.batchesMeta) batchesMeta.push(meta);

      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;

      if (page === maxPages - 1) {
        truncated = true;
      }
    }

    return {
      items,
      headers,
      fileName,
      updatedAt,
      batchesMeta,
      docCount,
      truncated,
    };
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
    expectedChunkCount: number,
    deadlineMs: number
  ): Promise<{ items: unknown[]; truncated: boolean }> {
    const col = chunkCollectionName(dataset);
    const items: unknown[] = [];
    const CONCURRENCY = 8;
    let truncated = false;

    for (let start = 0; start < expectedChunkCount; start += CONCURRENCY) {
      if (Date.now() > deadlineMs) {
        truncated = true;
        break;
      }
      const end = Math.min(expectedChunkCount, start + CONCURRENCY);
      const batchPromises: Array<Promise<{ idx: number; items: unknown[] }>> = [];
      for (let idx = start; idx < end; idx++) {
        const chunkId = makeChunkDocId(uploadId, idx);
        batchPromises.push(
          (async () => {
            const docData = await this.fetchDoc(`${col}/${encodeURIComponent(chunkId)}`, 6000);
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
    return { items, truncated };
  }

  async getPublishedDataset(dataset: DatasetKind): Promise<
    PublishedDatasetResult & {
      partialLegacyNote?: string;
    }
  > {
    const datasetDeadlineMs = Date.now() + 6500;
    const ptrData = await this.fetchDoc(`dataset_pointers/${encodeURIComponent(dataset)}`);
    const pointer: DatasetPointer = ptrData
      ? { ...defaultPointer(dataset), ...(ptrData as unknown as DatasetPointer) }
      : defaultPointer(dataset);

    if (dataset !== 'closing' && !ptrData) {
      const legacy = await this.readLegacyDatasetBudgeted(dataset, {
        maxDurationMs: 3800,
        maxRawBytes: 12 * 1024 * 1024,
      });
      if (legacy.items.length > 0) {
        const legacyPtr: DatasetPointer = {
          ...pointer,
          rowCount: legacy.items.length,
          chunkCount: legacy.docCount,
          fileName: legacy.fileName,
          updatedAt: legacy.updatedAt,
        };
        return {
          pointer: legacyPtr,
          manifest: null,
          items: legacy.items,
          batchesMeta: legacy.batchesMeta,
          partialLegacyNote: legacy.truncated
            ? `Sebagian data historis ${dataset} dipotong untuk menjaga kecepatan respons server (${legacy.items.length} baris dianalisis).`
            : undefined,
        };
      }
    }

    if (dataset === 'closing') {
      const batchIds = pointer.committedBatchIds || [];
      const v2Items: string[] = [];
      const v2BatchesMeta: PublishedDatasetResult['batchesMeta'] = [];
      let lastManifest: DatasetManifest | null = null;
      let v2Truncated = false;

      // Read committed v2 closing batches first (newest & compact)
      for (const batchId of batchIds) {
        if (Date.now() > datasetDeadlineMs) {
          v2Truncated = true;
          break;
        }
        const mData = await this.fetchDoc(`dataset_manifests/${encodeURIComponent(batchId)}`);
        if (!mData || mData.status !== 'committed') continue;
        const manifest = mData as unknown as DatasetManifest;
        lastManifest = manifest;
        const chunkRes = await this.fetchCommittedChunks(
          'closing',
          batchId,
          Number(manifest.expectedChunkCount || 0),
          datasetDeadlineMs
        );
        if (chunkRes.truncated) v2Truncated = true;
        for (const it of chunkRes.items) v2Items.push(String(it));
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

      let legacyPart: {
        headers: string[];
        items: string[];
        batchesMeta: PublishedDatasetResult['batchesMeta'];
      } | null = null;
      let legacyTruncated = false;

      if (pointer.clearEpoch === 0) {
        const remainingBudgetMs = Math.max(2000, datasetDeadlineMs - Date.now());
        const legacy = await this.readLegacyDatasetBudgeted<string>('closing', {
          maxDurationMs: Math.min(3500, remainingBudgetMs),
          maxRawBytes: 10 * 1024 * 1024,
          maxPages: 15,
          initialPageSize: 8,
        });
        legacyTruncated = legacy.truncated;
        if (legacy.items.length > 0) {
          legacyPart = {
            headers: legacy.headers,
            items: legacy.items,
            batchesMeta: legacy.batchesMeta,
          };
        }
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

      let partialLegacyNote: string | undefined;
      if (legacyTruncated || v2Truncated) {
        partialLegacyNote = `Karena koleksi Closing IDH sangat besar, ringkasan ini mencakup ${merged.items.length.toLocaleString('id-ID')} baris terverifikasi dari ${merged.batchesMeta.length} batch yang berhasil dibaca dalam batas waktu server.`;
      }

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
        partialLegacyNote,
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
    const chunkRes = await this.fetchCommittedChunks(
      dataset,
      manifest.uploadId,
      Number(manifest.expectedChunkCount || 0),
      datasetDeadlineMs
    );

    return {
      pointer,
      manifest,
      items: chunkRes.items,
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
      partialLegacyNote: chunkRes.truncated
        ? `Sebagian chunk ${dataset} dilewati karena batas waktu baca server (${chunkRes.items.length} baris dianalisis).`
        : undefined,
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
