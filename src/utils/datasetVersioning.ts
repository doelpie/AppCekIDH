import { stableHashHex } from './parsingUtils';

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
