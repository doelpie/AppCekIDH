import { stableHashHex } from './parsingUtils.js';

export type DatasetKind = 'orders' | 'retur' | 'closing';

export type SyncStatusCode =
  | 'idle'
  | 'local_saved'
  | 'pending_sync'
  | 'syncing'
  | 'synced'
  | 'conflict'
  | 'error';

export interface DatasetSyncStatus {
  code: SyncStatusCode;
  label: string;
  detail?: string;
  revision?: number;
  updatedAt?: string;
}

export interface DatasetManifest {
  schemaVersion: number;
  dataset: DatasetKind;
  uploadId: string;
  revision: number;
  baseRevision: number;
  previousUploadId: string | null;
  status: 'staging' | 'committed' | 'aborted';
  rowCount: number;
  expectedChunkCount: number;
  checksum: string;
  fileName: string;
  contentHash: string;
  createdByUid: string;
  createdAt: string;
  committedAt?: string;
  /** Optional extra metadata (e.g., Closing headers, files appended, open/unknown counts) */
  meta?: Record<string, unknown>;
}

export interface DatasetPointer {
  dataset: DatasetKind;
  activeUploadId: string | null;
  previousUploadId: string | null;
  revision: number;
  clearEpoch: number;
  rowCount: number;
  chunkCount: number;
  fileName: string;
  updatedAt: string;
  updatedByUid: string;
  /** For append-only Closing: list of committed upload IDs and their content hashes */
  committedBatchIds?: string[];
  committedContentHashes?: string[];
  headers?: string[];
}

export interface ByteBoundedChunk<T> {
  chunkIndex: number;
  items: T[];
  byteSize: number;
  checksum: string;
}

export const DATASET_SCHEMA_VERSION = 2;
/**
 * Safe byte budget per Firestore document chunk (well below 1 MiB hard limit,
 * leaving headroom for document metadata, field names, and Firestore encoding overhead).
 */
export const MAX_CHUNK_UTF8_BYTES = 400 * 1024; // 400 KiB
export const MAX_SINGLE_ROW_UTF8_BYTES = 350 * 1024; // 350 KiB

const textEncoder = new TextEncoder();

export function utf8ByteLength(str: string): number {
  return textEncoder.encode(str).byteLength;
}

/**
 * Recursively strips `undefined` values from objects and converts non-finite numbers
 * to `0` so Firestore never throws on optional fields such as Retur `divisi?: string`.
 */
export function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

/**
 * Splits an array of items into chunks strictly bounded by serialized UTF-8 byte size.
 * Rejects any single row whose serialized size exceeds `maxSingleRowBytes`.
 */
export function packItemsIntoByteBoundedChunks<T>(
  items: T[],
  options?: { maxChunkBytes?: number; maxSingleRowBytes?: number }
): ByteBoundedChunk<T>[] {
  const maxChunkBytes = options?.maxChunkBytes ?? MAX_CHUNK_UTF8_BYTES;
  const maxSingleRowBytes = Math.min(
    options?.maxSingleRowBytes ?? MAX_SINGLE_ROW_UTF8_BYTES,
    maxChunkBytes
  );

  if (items.length === 0) {
    return [];
  }

  const chunks: ByteBoundedChunk<T>[] = [];
  let currentItems: T[] = [];
  let currentBytes = 2; // "[]"

  const flushChunk = () => {
    if (currentItems.length === 0) return;
    const serialized = JSON.stringify(currentItems);
    chunks.push({
      chunkIndex: chunks.length,
      items: currentItems,
      byteSize: utf8ByteLength(serialized),
      checksum: stableHashHex(serialized),
    });
    currentItems = [];
    currentBytes = 2;
  };

  for (let i = 0; i < items.length; i++) {
    const cleaned = stripUndefinedDeep(items[i]);
    const serializedRow = JSON.stringify(cleaned);
    const rowBytes = utf8ByteLength(serializedRow) + 1; // +1 for comma

    if (rowBytes > maxSingleRowBytes) {
      throw new Error(
        `Baris ke-${i + 1} terlalu besar (${Math.ceil(rowBytes / 1024)} KiB, batas ${Math.floor(maxSingleRowBytes / 1024)} KiB). Silakan ringkas kolom teks yang terlalu panjang.`
      );
    }

    if (currentItems.length > 0 && currentBytes + rowBytes > maxChunkBytes) {
      flushChunk();
    }

    currentItems.push(cleaned);
    currentBytes += rowBytes;
  }

  flushChunk();
  return chunks;
}

export function computeChunkManifestChecksum(
  chunks: Array<{ chunkIndex: number; checksum: string }>
): string {
  const sorted = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  return stableHashHex(sorted.map((c) => `${c.chunkIndex}:${c.checksum}`).join('|'));
}

export function computeContentHash(parts: string[]): string {
  return stableHashHex(parts.join('\n'));
}

export function generateUploadId(prefix: DatasetKind): string {
  const ts = Date.now().toString(36);
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(6)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
      : Math.random().toString(16).slice(2, 14).padEnd(12, '0');
  return `${prefix}_${ts}_${rand}`;
}

export function formatSyncStatusLabel(code: SyncStatusCode): string {
  switch (code) {
    case 'local_saved':
      return 'Tersimpan lokal';
    case 'pending_sync':
      return 'Menunggu sinkronisasi';
    case 'syncing':
      return 'Menyinkronkan...';
    case 'synced':
      return 'Tersinkron penuh';
    case 'conflict':
      return 'Konflik revisi';
    case 'error':
      return 'Gagal sinkronisasi';
    default:
      return 'Siap';
  }
}

/**
 * Trims a string so its UTF-8 byte length never exceeds `maxBytes`
 * (matching Firestore Security Rules `string.size()` which counts UTF-8 bytes).
 */
export function trimUtf8(val: unknown, maxBytes: number): string {
  const s = String(val ?? '').trim();
  if (utf8ByteLength(s) <= maxBytes) return s;
  let end = Math.min(s.length, maxBytes);
  while (end > 0 && utf8ByteLength(s.slice(0, end)) > maxBytes) {
    end -= 1;
  }
  return s.slice(0, end);
}

/**
 * Decodes chunk items from either compact `payloadJson` (encoding: 'json_v1', zero nested-map
 * Firestore index overhead) or legacy `items` array format.
 */
export function decodeChunkItemsPayload<T = unknown>(data: {
  payloadJson?: unknown;
  items?: unknown;
}): T[] | null {
  if (typeof data.payloadJson === 'string') {
    try {
      const parsed = JSON.parse(data.payloadJson);
      return Array.isArray(parsed) ? (parsed as T[]) : null;
    } catch {
      return null;
    }
  }
  if (Array.isArray(data.items)) {
    return data.items as T[];
  }
  return null;
}

/**
 * Non-blocking async variant of `packItemsIntoByteBoundedChunks` that yields to the
 * event loop every ~2,500 rows so the UI stays responsive on huge CSVs (100k+ rows).
 */
export async function packItemsIntoByteBoundedChunksAsync<T>(
  items: T[],
  options?: {
    maxChunkBytes?: number;
    maxSingleRowBytes?: number;
    onPackProgress?: (processed: number, total: number) => void;
  }
): Promise<ByteBoundedChunk<T>[]> {
  const maxChunkBytes = options?.maxChunkBytes ?? MAX_CHUNK_UTF8_BYTES;
  const maxSingleRowBytes = Math.min(
    options?.maxSingleRowBytes ?? MAX_SINGLE_ROW_UTF8_BYTES,
    maxChunkBytes
  );

  if (items.length === 0) {
    return [];
  }

  const chunks: ByteBoundedChunk<T>[] = [];
  let currentItems: T[] = [];
  let currentBytes = 2;

  const flushChunk = () => {
    if (currentItems.length === 0) return;
    const serialized = JSON.stringify(currentItems);
    chunks.push({
      chunkIndex: chunks.length,
      items: currentItems,
      byteSize: utf8ByteLength(serialized),
      checksum: stableHashHex(serialized),
    });
    currentItems = [];
    currentBytes = 2;
  };

  const YIELD_EVERY = 2500;
  for (let i = 0; i < items.length; i++) {
    const cleaned = stripUndefinedDeep(items[i]);
    const serializedRow = JSON.stringify(cleaned);
    const rowBytes = utf8ByteLength(serializedRow) + 1;

    if (rowBytes > maxSingleRowBytes) {
      throw new Error(
        `Baris ke-${i + 1} terlalu besar (${Math.ceil(rowBytes / 1024)} KiB, batas ${Math.floor(maxSingleRowBytes / 1024)} KiB). Silakan ringkas kolom teks yang terlalu panjang.`
      );
    }

    if (currentItems.length > 0 && currentBytes + rowBytes > maxChunkBytes) {
      flushChunk();
    }

    currentItems.push(cleaned);
    currentBytes += rowBytes;

    if ((i + 1) % YIELD_EVERY === 0) {
      options?.onPackProgress?.(i + 1, items.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  flushChunk();
  options?.onPackProgress?.(items.length, items.length);
  return chunks;
}

export interface LegacyBatchExtractionResult<T> {
  items: T[];
  fileName: string;
  updatedAt: string;
  headers: string[];
  batchesMeta: Array<{
    uploadId: string;
    fileName: string;
    uploadedAt: string;
    rowCount: number;
    columnCount: number;
    contentHash: string;
    revision: number;
  }>;
}

function parseNumericOrderHint(id: string, data: Record<string, unknown>): number {
  const candidates = [data.batchIndex, data.chunkIndex, data.index, data.order, data.seq];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) return c;
    if (typeof c === 'string' && /^\d+$/.test(c.trim())) return Number(c.trim());
  }
  const m = id.match(/(\d+)(?!.*\d)/);
  if (m) return Number(m[1]);
  return Number.MAX_SAFE_INTEGER;
}

function tryExtractArrayFromLegacyDoc(
  dataset: DatasetKind,
  data: Record<string, unknown>,
  mergedHeaders: string[]
): unknown[] {
  if (typeof data.payloadJson === 'string') {
    const decoded = decodeChunkItemsPayload(data);
    if (decoded) return decoded;
  }

  const fieldOrder =
    dataset === 'closing'
      ? ['compactLines', 'lines', 'items', 'rows', 'data']
      : ['rows', 'items', 'data', 'orders', 'returRows', 'records'];

  for (const key of fieldOrder) {
    const val = data[key];
    if (Array.isArray(val) && val.length > 0) {
      if (dataset === 'closing' && typeof val[0] === 'object' && val[0] !== null) {
        // Legacy Closing rows stored as objects instead of tab-delimited compactLines
        const docHeaders = Array.isArray(data.headers)
          ? data.headers.map((h) => String(h))
          : mergedHeaders.length > 0
            ? mergedHeaders
            : Object.keys(val[0] as Record<string, unknown>);
        for (const h of docHeaders) {
          if (!mergedHeaders.includes(h)) mergedHeaders.push(h);
        }
        return (val as Array<Record<string, unknown>>).map((rowObj) =>
          mergedHeaders.map((h) => String(rowObj[h] ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')
        );
      }
      return val;
    }
  }
  return [];
}

/**
 * Extracts and orders legacy pre-v2 batch documents from `uploaded_orders_batches`,
 * `uploaded_retur_batches`, or `closing_idh_batches` so historical data remains visible
 * before a v2 dataset pointer is created.
 */
export function extractLegacyDatasetBatches<T>(
  dataset: DatasetKind,
  docs: Array<{ id: string; data: Record<string, unknown> }>
): LegacyBatchExtractionResult<T> {
  if (docs.length === 0) {
    return { items: [], fileName: '', updatedAt: '', headers: [], batchesMeta: [] };
  }

  let fileName = '';
  let updatedAt = '';
  const mergedHeaders: string[] = [];
  const dataDocs: Array<{ id: string; data: Record<string, unknown> }> = [];

  for (const entry of docs) {
    const d = entry.data || {};
    if (Array.isArray(d.headers)) {
      for (const h of d.headers) {
        const hs = String(h);
        if (hs && !mergedHeaders.includes(hs)) mergedHeaders.push(hs);
      }
    }
    const candidateFile = String(d.fileName || d.activeFileName || '').trim();
    if (candidateFile && !fileName) fileName = candidateFile;
    const candidateTime = String(d.updatedAt || d.uploadedAt || d.createdAt || '').trim();
    if (candidateTime && candidateTime > updatedAt) updatedAt = candidateTime;

    const lowerId = entry.id.toLowerCase();
    const isMetaDoc =
      lowerId === 'meta' ||
      lowerId === 'metadata' ||
      lowerId === 'info' ||
      d.isMeta === true;
    if (!isMetaDoc) {
      dataDocs.push(entry);
    }
  }

  dataDocs.sort((a, b) => {
    const ordA = parseNumericOrderHint(a.id, a.data);
    const ordB = parseNumericOrderHint(b.id, b.data);
    if (ordA !== ordB) return ordA - ordB;
    return a.id.localeCompare(b.id);
  });

  const allItems: T[] = [];
  const batchesMeta: LegacyBatchExtractionResult<T>['batchesMeta'] = [];

  for (const entry of dataDocs) {
    const extracted = tryExtractArrayFromLegacyDoc(dataset, entry.data, mergedHeaders);
    if (extracted.length === 0) continue;

    if (dataset === 'closing' && Array.isArray(entry.data.headers) && mergedHeaders.length > 0) {
      const docHeaders = (entry.data.headers as unknown[]).map((h) => String(h));
      const needsRemap =
        docHeaders.length !== mergedHeaders.length ||
        docHeaders.some((h, idx) => h !== mergedHeaders[idx]);

      if (needsRemap && typeof extracted[0] === 'string') {
        const colIdxMap = mergedHeaders.map((h) => docHeaders.indexOf(h));
        for (const rawLine of extracted as string[]) {
          const cols = rawLine.split('\t');
          const aligned = colIdxMap.map((idx) => (idx >= 0 ? (cols[idx] ?? '') : '')).join('\t');
          allItems.push(aligned as unknown as T);
        }
      } else {
        for (const it of extracted) allItems.push(it as T);
      }
    } else {
      for (const it of extracted) allItems.push(it as T);
    }

    const batchFile = String(entry.data.fileName || fileName || `Legacy ${dataset}`).trim();
    const batchTime = String(
      entry.data.uploadedAt || entry.data.updatedAt || entry.data.createdAt || updatedAt || ''
    ).trim();
    if (batchFile && !fileName) fileName = batchFile;

    batchesMeta.push({
      uploadId: String(entry.data.uploadId || entry.id),
      fileName: batchFile,
      uploadedAt: batchTime,
      rowCount: extracted.length,
      columnCount: mergedHeaders.length,
      contentHash: String(entry.data.contentHash || ''),
      revision: 0,
    });
  }

  return {
    items: allItems,
    fileName: fileName || (allItems.length > 0 ? `Data Cloud (${dataset})` : ''),
    updatedAt,
    headers: mergedHeaders,
    batchesMeta,
  };
}

export interface ClosingDatasetPart {
  headers: string[];
  items: string[];
  batchesMeta: Array<{
    uploadId: string;
    fileName: string;
    uploadedAt: string;
    rowCount: number;
    columnCount: number;
    contentHash: string;
    revision: number;
  }>;
}

function alignClosingLinesToHeaders(
  lines: string[],
  sourceHeaders: string[],
  targetHeaders: string[]
): string[] {
  if (lines.length === 0) return [];
  const sameOrder =
    sourceHeaders.length === targetHeaders.length &&
    sourceHeaders.every((h, idx) => h === targetHeaders[idx]);
  if (sameOrder) return lines;

  if (sourceHeaders.length === 0) {
    const targetLen = targetHeaders.length;
    return lines.map((ln) => {
      const parts = ln.split('\t');
      while (parts.length < targetLen) parts.push('');
      return parts.join('\t');
    });
  }

  const indexMap = targetHeaders.map((h) => sourceHeaders.indexOf(h));
  return lines.map((ln) => {
    const cols = ln.split('\t');
    return indexMap.map((idx) => (idx >= 0 ? (cols[idx] ?? '') : '')).join('\t');
  });
}

/**
 * Merges two Closing dataset parts (e.g., pre-v2 legacy `closing_idh_batches` +
 * newly appended v2 `closing_idh_chunks`) while preserving column alignment across headers.
 */
export function mergeClosingBatchDatasets(
  first: ClosingDatasetPart | null,
  second: ClosingDatasetPart | null
): ClosingDatasetPart {
  if (!first || (first.items.length === 0 && first.batchesMeta.length === 0)) {
    return second || { headers: [], items: [], batchesMeta: [] };
  }
  if (!second || (second.items.length === 0 && second.batchesMeta.length === 0)) {
    return first;
  }

  const mergedHeaders: string[] = [];
  for (const h of first.headers) {
    if (h && !mergedHeaders.includes(h)) mergedHeaders.push(h);
  }
  for (const h of second.headers) {
    if (h && !mergedHeaders.includes(h)) mergedHeaders.push(h);
  }

  const alignedFirst = alignClosingLinesToHeaders(first.items, first.headers, mergedHeaders);
  const alignedSecond = alignClosingLinesToHeaders(second.items, second.headers, mergedHeaders);

  const items: string[] = [];
  for (const ln of alignedFirst) items.push(ln);
  for (const ln of alignedSecond) items.push(ln);

  return {
    headers: mergedHeaders,
    items,
    batchesMeta: [...first.batchesMeta, ...second.batchesMeta],
  };
}


