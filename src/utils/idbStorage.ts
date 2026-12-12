import {
  ProcessedOrderRow,
  ProcessedReturRow,
  ClosingDataset,
  ClosingUploadBatchMeta,
  ClosingRow
} from '../types';
import { convertLegacyRowsToCompactLines, ensureEnrichedHeaders } from './closingParser';

const DB_NAME = 'CekOrderIDHLookup_LargeCacheDB';
const DB_VERSION = 2;
const STORE_ORDERS = 'orders_store';
const STORE_RETUR = 'retur_store';
const STORE_CLOSING = 'closing_store';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak didukung di browser ini'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ORDERS)) {
        db.createObjectStore(STORE_ORDERS);
      }
      if (!db.objectStoreNames.contains(STORE_RETUR)) {
        db.createObjectStore(STORE_RETUR);
      }
      if (!db.objectStoreNames.contains(STORE_CLOSING)) {
        db.createObjectStore(STORE_CLOSING);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveOrdersToIndexedDB(
  rows: ProcessedOrderRow[],
  fileName: string
): Promise<void> {
  try {
    const db = await openDatabase();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_ORDERS, 'readwrite');
      const store = tx.objectStore(STORE_ORDERS);
      store.clear();
      store.put({ rows, fileName, updatedAt: Date.now() }, 'current_orders');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  } catch (err) {
    console.warn('IndexedDB saveOrders warning:', err);
  }
}

export async function loadOrdersFromIndexedDB(): Promise<{
  rows: ProcessedOrderRow[];
  fileName: string;
} | null> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_ORDERS, 'readonly');
      const store = tx.objectStore(STORE_ORDERS);
      const req = store.get('current_orders');
      req.onsuccess = () => {
        db.close();
        const res = req.result;
        if (res && Array.isArray(res.rows) && res.rows.length > 0) {
          resolve({ rows: res.rows, fileName: res.fileName || 'Data CSV Tersimpan' });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch (err) {
    return null;
  }
}

export async function clearOrdersInIndexedDB(): Promise<void> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_ORDERS, 'readwrite');
      tx.objectStore(STORE_ORDERS).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch (err) {
    // ignore
  }
}

export async function saveReturToIndexedDB(
  rows: ProcessedReturRow[],
  fileName: string
): Promise<void> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_RETUR, 'readwrite');
      const store = tx.objectStore(STORE_RETUR);
      store.clear();
      store.put({ rows, fileName, updatedAt: Date.now() }, 'current_retur');
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch (err) {
    console.warn('IndexedDB saveRetur warning:', err);
  }
}

export async function loadReturFromIndexedDB(): Promise<{
  rows: ProcessedReturRow[];
  fileName: string;
} | null> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_RETUR, 'readonly');
      const store = tx.objectStore(STORE_RETUR);
      const req = store.get('current_retur');
      req.onsuccess = () => {
        db.close();
        const res = req.result;
        if (res && Array.isArray(res.rows) && res.rows.length > 0) {
          resolve({ rows: res.rows, fileName: res.fileName || 'Retur & Tukar IDH' });
        } else {
          resolve(null);
        }
      };
      req.onerror = () => {
        db.close();
        resolve(null);
      };
    });
  } catch (err) {
    return null;
  }
}

export async function clearReturInIndexedDB(): Promise<void> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_RETUR, 'readwrite');
      tx.objectStore(STORE_RETUR).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch (err) {
    // ignore
  }
}

const IDB_CLOSING_META_KEY = 'closing_meta_v2';
const IDB_CLOSING_LEGACY_KEY = 'current_closing';
// 10,000 compact tab-separated lines per record (~2-3 MB per put(), 400x below browser 1GB structured-clone limit)
const IDB_CLOSING_CHUNK_LINES = 10000;
const IDB_CHUNKS_PER_TX = 10;

interface ClosingIdbMetaV2 {
  version: 2;
  headers: string[];
  batches: ClosingUploadBatchMeta[];
  totalChunks: number;
  totalRows: number;
  updatedAt: number;
}

function getClosingChunkKey(chunkIndex: number): string {
  return `closing_chunk_${chunkIndex}`;
}

function readIdbKey<T>(db: IDBDatabase, storeName: string, key: string): Promise<T | undefined> {
  return new Promise((resolve) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => resolve(undefined);
  });
}

function writeIdbEntries(
  db: IDBDatabase,
  storeName: string,
  entries: Array<{ key: string; value: unknown }>,
  clearFirst = false
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    if (clearFirst) {
      store.clear();
    }
    for (let i = 0; i < entries.length; i++) {
      store.put(entries[i].value, entries[i].key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('Gagal menulis ke IndexedDB'));
  });
}

/**
 * Saves an entire ClosingDataset in small 10,000-line chunks so IDBObjectStore.put NEVER exceeds
 * the browser ~1GB structured clone limit, even on multi-gigabyte accumulated Closing datasets.
 */
export async function saveClosingToIndexedDB(dataset: ClosingDataset): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    const lines = dataset.compactLines || [];

    if (lines.length === 0) {
      await writeIdbEntries(db, STORE_CLOSING, [], true);
      return;
    }

    const totalChunks = Math.ceil(lines.length / IDB_CLOSING_CHUNK_LINES);

    // Clear store on first transaction batch, then write 10 chunks (~25MB) per transaction
    for (let startChunk = 0; startChunk < totalChunks; startChunk += IDB_CHUNKS_PER_TX) {
      const endChunk = Math.min(startChunk + IDB_CHUNKS_PER_TX, totalChunks);
      const txEntries: Array<{ key: string; value: unknown }> = [];

      for (let c = startChunk; c < endChunk; c++) {
        const slice = lines.slice(
          c * IDB_CLOSING_CHUNK_LINES,
          (c + 1) * IDB_CLOSING_CHUNK_LINES
        );
        txEntries.push({
          key: getClosingChunkKey(c),
          value: slice
        });
      }

      await writeIdbEntries(db, STORE_CLOSING, txEntries, startChunk === 0);
    }

    const meta: ClosingIdbMetaV2 = {
      version: 2,
      headers: dataset.headers,
      batches: dataset.batches,
      totalChunks,
      totalRows: lines.length,
      updatedAt: Date.now()
    };
    await writeIdbEntries(db, STORE_CLOSING, [{ key: IDB_CLOSING_META_KEY, value: meta }], false);
  } catch (err) {
    console.warn('IndexedDB saveClosing chunked warning:', err);
  } finally {
    if (db) db.close();
  }
}

/**
 * Appends ONLY the newly uploaded CSV's compactLines as new chunks in IndexedDB without rewriting
 * previously uploaded months (e.g. appending Closing Juni onto Closing Mei in O(newRows) time).
 */
export async function appendClosingToIndexedDB(
  newCompactLines: string[],
  updatedHeaders: string[],
  updatedBatches: ClosingUploadBatchMeta[],
  fullFallbackDataset: ClosingDataset
): Promise<void> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();
    const existingMeta = await readIdbKey<ClosingIdbMetaV2>(
      db,
      STORE_CLOSING,
      IDB_CLOSING_META_KEY
    );

    // If no v2 metadata exists yet (first upload or unmigrated legacy store), write clean full v2 store
    if (!existingMeta || existingMeta.version !== 2) {
      db.close();
      db = null;
      await saveClosingToIndexedDB(fullFallbackDataset);
      return;
    }

    const baseChunkIdx = existingMeta.totalChunks || 0;
    const addedChunks = Math.ceil(newCompactLines.length / IDB_CLOSING_CHUNK_LINES);

    for (let offset = 0; offset < addedChunks; offset += IDB_CHUNKS_PER_TX) {
      const endOffset = Math.min(offset + IDB_CHUNKS_PER_TX, addedChunks);
      const txEntries: Array<{ key: string; value: unknown }> = [];

      for (let c = offset; c < endOffset; c++) {
        const slice = newCompactLines.slice(
          c * IDB_CLOSING_CHUNK_LINES,
          (c + 1) * IDB_CLOSING_CHUNK_LINES
        );
        txEntries.push({
          key: getClosingChunkKey(baseChunkIdx + c),
          value: slice
        });
      }

      await writeIdbEntries(db, STORE_CLOSING, txEntries, false);
    }

    const updatedMeta: ClosingIdbMetaV2 = {
      version: 2,
      headers: updatedHeaders,
      batches: updatedBatches,
      totalChunks: baseChunkIdx + addedChunks,
      totalRows: fullFallbackDataset.compactLines.length,
      updatedAt: Date.now()
    };
    await writeIdbEntries(
      db,
      STORE_CLOSING,
      [{ key: IDB_CLOSING_META_KEY, value: updatedMeta }],
      false
    );
  } catch (err) {
    console.warn('IndexedDB appendClosing warning:', err);
  } finally {
    if (db) db.close();
  }
}

export async function loadClosingFromIndexedDB(): Promise<ClosingDataset | null> {
  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase();

    // 1. Check v2 chunked metadata first
    const meta = await readIdbKey<ClosingIdbMetaV2>(db, STORE_CLOSING, IDB_CLOSING_META_KEY);
    if (meta && meta.version === 2 && meta.totalChunks > 0) {
      const compactLines: string[] = [];
      const READ_BATCH = 20;

      for (let start = 0; start < meta.totalChunks; start += READ_BATCH) {
        const end = Math.min(start + READ_BATCH, meta.totalChunks);
        const batchChunks = await new Promise<string[][]>((resolve) => {
          const tx = db!.transaction(STORE_CLOSING, 'readonly');
          const store = tx.objectStore(STORE_CLOSING);
          const results: string[][] = new Array(end - start);
          let remaining = end - start;

          for (let c = start; c < end; c++) {
            const idx = c - start;
            const req = store.get(getClosingChunkKey(c));
            req.onsuccess = () => {
              results[idx] = Array.isArray(req.result) ? req.result : [];
              remaining--;
              if (remaining === 0) resolve(results);
            };
            req.onerror = () => {
              results[idx] = [];
              remaining--;
              if (remaining === 0) resolve(results);
            };
          }
        });

        for (let b = 0; b < batchChunks.length; b++) {
          const lines = batchChunks[b];
          for (let i = 0; i < lines.length; i++) {
            compactLines.push(lines[i]);
          }
        }
      }

      if (compactLines.length > 0) {
        return {
          headers: Array.isArray(meta.headers) ? meta.headers : [],
          compactLines,
          batches: Array.isArray(meta.batches) ? meta.batches : []
        };
      }
    }

    // 2. Automatic migration from legacy v1 'current_closing' (e.g. already-uploaded Closing Mei)
    const legacy = await readIdbKey<{
      headers?: string[];
      rows?: ClosingRow[];
      compactLines?: string[];
      batches?: ClosingUploadBatchMeta[];
    }>(db, STORE_CLOSING, IDB_CLOSING_LEGACY_KEY);

    db.close();
    db = null;

    if (legacy) {
      const headers = ensureEnrichedHeaders(Array.isArray(legacy.headers) ? legacy.headers : []);
      let compactLines: string[] = [];
      if (Array.isArray(legacy.compactLines) && legacy.compactLines.length > 0) {
        compactLines = legacy.compactLines;
      } else if (Array.isArray(legacy.rows) && legacy.rows.length > 0) {
        compactLines = convertLegacyRowsToCompactLines(headers, legacy.rows);
      }

      if (compactLines.length > 0) {
        const migrated: ClosingDataset = {
          headers,
          compactLines,
          batches: Array.isArray(legacy.batches) ? legacy.batches : []
        };
        // Replace legacy single-blob store with chunked v2 format immediately
        await saveClosingToIndexedDB(migrated);
        return migrated;
      }
    }

    return null;
  } catch (err) {
    console.warn('IndexedDB loadClosing warning:', err);
    return null;
  } finally {
    if (db) db.close();
  }
}

export async function clearClosingInIndexedDB(): Promise<void> {
  try {
    const db = await openDatabase();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_CLOSING, 'readwrite');
      tx.objectStore(STORE_CLOSING).clear();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    });
  } catch (err) {
    // ignore
  }
}

