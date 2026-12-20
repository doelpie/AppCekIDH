import Papa from 'papaparse';
import {
  AdminResolutionMode,
  ClosingDataset,
  ClosingRow,
  MasterDepoEntry,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry
} from '../types';
import {
  buildLookupIndex,
  normalizePrincipalKey,
  resolveEffectivePrincipal,
  resolveOrderAdminAndPhone,
  MONDELEZ_CADBURY_PRINCIPAL
} from './lookup';
import { formatShortDateDMY } from './dateUtils';
import { ParseProgress } from './csvParser';

export const CLOSING_ENRICHED_COLUMNS = ['TGL PO', 'Produk Ok', 'Divisi', 'ND', 'Admint'] as const;

const MONDELEZ_CADBURY_MASTER_KEY = 'PT MONDELEZ INDONESIA (CADBURY)';

interface PrincipalLookupValue {
  prdOk: string;
  divisi: string;
  nd: string;
}

// Larger 8MB chunks + time-sliced yielding = 3x-4x faster CSV upload parsing on 50MB-500MB files
const STREAM_CHUNK_SIZE = 8 * 1024 * 1024;
const YIELD_INTERVAL_MS = 120;

/**
 * Fast-path cell sanitizer: avoids regex execution on the 99.9% of cells without tabs/newlines.
 */
export function sanitizeClosingCell(val: unknown): string {
  if (val === undefined || val === null) return '';
  const s = typeof val === 'string' ? val : String(val);
  if (s.length === 0) return '';
  const trimmed = s.trim();
  if (
    trimmed.indexOf('\t') !== -1 ||
    trimmed.indexOf('\n') !== -1 ||
    trimmed.indexOf('\r') !== -1
  ) {
    return trimmed.replace(/[\t\n\r]+/g, ' ');
  }
  return trimmed;
}

export function decodeClosingLine(line: string, expectedCols?: number): string[] {
  const parts = line ? line.split('\t') : [];
  if (expectedCols !== undefined && parts.length < expectedCols) {
    while (parts.length < expectedCols) {
      parts.push('');
    }
  }
  return parts;
}

export function convertLegacyRowsToCompactLines(
  headers: string[],
  legacyRows: ClosingRow[]
): string[] {
  const lines = new Array<string>(legacyRows.length);
  const colLen = headers.length;
  for (let i = 0; i < legacyRows.length; i++) {
    const r = legacyRows[i] || {};
    const cells = new Array<string>(colLen);
    for (let c = 0; c < colLen; c++) {
      cells[c] = sanitizeClosingCell(r[headers[c]]);
    }
    lines[i] = cells.join('\t');
  }
  return lines;
}

/**
 * Builds an O(1)-cached Principal lookup index prioritizing Data Master Principal
 * (principalCatalog) with fallback to Master PCP (dpsMaster) for completeness.
 * Handles explicit alias matching for "Mondelez (Cadbury)" <-> "PT. MONDELEZ INDONESIA (CADBURY)".
 */
export function buildPrincipalCatalogLookup(
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = []
) {
  const exactMap = new Map<string, PrincipalLookupValue>();
  const orderedEntries: Array<{ key: string; value: PrincipalLookupValue }> = [];

  const registerEntry = (principal: string, prdOk?: string, divisi?: string, nd?: string) => {
    const key = normalizePrincipalKey(principal);
    if (!key) return;

    const existing = exactMap.get(key);
    if (existing) {
      if (!existing.prdOk && prdOk?.trim()) existing.prdOk = prdOk.trim();
      if (!existing.divisi && divisi?.trim()) existing.divisi = divisi.trim();
      if (!existing.nd && nd?.trim()) existing.nd = nd.trim();
      return;
    }

    const val: PrincipalLookupValue = {
      prdOk: (prdOk || '').trim(),
      divisi: (divisi || '').trim(),
      nd: (nd || '').trim()
    };
    exactMap.set(key, val);
    orderedEntries.push({ key, value: val });
  };

  for (const item of principalCatalog) {
    registerEntry(item.principal, item.prdOk, item.divisi, item.nd);
  }

  for (const item of dpsMaster) {
    registerEntry(item.principal, item.prdOk, item.divisi, item.nd);
  }

  orderedEntries.sort((a, b) => b.key.length - a.key.length);

  const memo = new Map<string, PrincipalLookupValue>();
  const isCadburyMondelezKey = (k: string): boolean =>
    k.includes('MONDELEZ') && k.includes('CADBURY');

  const lookupPrincipal = (rawPrincipal: string): PrincipalLookupValue => {
    const cleanRaw = (rawPrincipal || '').trim();
    if (!cleanRaw) {
      return { prdOk: '-', divisi: '-', nd: '-' };
    }
    const cached = memo.get(cleanRaw);
    if (cached) return cached;

    const key = normalizePrincipalKey(cleanRaw);
    if (!key) {
      const emptyVal = { prdOk: '-', divisi: '-', nd: '-' };
      memo.set(cleanRaw, emptyVal);
      return emptyVal;
    }

    // 1. Exact match
    const exact = exactMap.get(key);
    if (exact) {
      const result: PrincipalLookupValue = {
        prdOk: exact.prdOk || '-',
        divisi: exact.divisi || '-',
        nd: exact.nd || '-'
      };
      memo.set(cleanRaw, result);
      return result;
    }

    // 2. Explicit Mondelez (Cadbury) alias match -> PT. MONDELEZ INDONESIA (CADBURY)
    const wantCadbury = isCadburyMondelezKey(key);
    if (wantCadbury) {
      const exactCadbury = exactMap.get(MONDELEZ_CADBURY_MASTER_KEY);
      if (exactCadbury) {
        const result: PrincipalLookupValue = {
          prdOk: exactCadbury.prdOk || '-',
          divisi: exactCadbury.divisi || '-',
          nd: exactCadbury.nd || '-'
        };
        memo.set(cleanRaw, result);
        return result;
      }
      for (let i = 0; i < orderedEntries.length; i++) {
        if (isCadburyMondelezKey(orderedEntries[i].key)) {
          const v = orderedEntries[i].value;
          const result: PrincipalLookupValue = {
            prdOk: v.prdOk || '-',
            divisi: v.divisi || '-',
            nd: v.nd || '-'
          };
          memo.set(cleanRaw, result);
          return result;
        }
      }
    }

    // 3. Sorted substring fallback (preventing Cadbury/non-Cadbury cross-match)
    for (let i = 0; i < orderedEntries.length; i++) {
      const candidate = orderedEntries[i];
      if (!candidate.key) continue;
      if (wantCadbury !== isCadburyMondelezKey(candidate.key)) continue;
      if (key.includes(candidate.key) || candidate.key.includes(key)) {
        const result: PrincipalLookupValue = {
          prdOk: candidate.value.prdOk || '-',
          divisi: candidate.value.divisi || '-',
          nd: candidate.value.nd || '-'
        };
        memo.set(cleanRaw, result);
        return result;
      }
    }

    const unmatched = { prdOk: '-', divisi: '-', nd: '-' };
    memo.set(cleanRaw, unmatched);
    return unmatched;
  };

  return { lookupPrincipal };
}

export function findPrincipalColumnName(headers: string[]): string | null {
  const exactPriority = ['Principal', 'Nama Principal', 'PRINCIPAL', 'NAMA PRINCIPAL'];
  for (const candidate of exactPriority) {
    const hit = headers.find((h) => h.trim() === candidate);
    if (hit) return hit;
  }
  const caseInsensitive = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    return lower === 'principal' || lower === 'nama principal';
  });
  if (caseInsensitive) return caseInsensitive;

  const partial = headers.find((h) => h.trim().toLowerCase().includes('principal'));
  return partial || null;
}

export function findProductColumnName(headers: string[]): string | null {
  const exactPriority = [
    'Nama Barang',
    'Nama Produk',
    'Produk',
    'Nama Item',
    'Product Name',
    'Product',
    'Item Name',
    'NAMA BARANG',
    'NAMA PRODUK',
    'PRODUK'
  ];
  for (const candidate of exactPriority) {
    const hit = headers.find((h) => h.trim() === candidate);
    if (hit) return hit;
  }
  const caseInsensitive = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    if (lower === 'produk ok' || lower === 'status produk' || lower === 'prodok') return false;
    return (
      lower === 'nama barang' ||
      lower === 'nama produk' ||
      lower === 'produk' ||
      lower === 'nama item' ||
      lower === 'product name' ||
      lower === 'product' ||
      lower === 'item name'
    );
  });
  if (caseInsensitive) return caseInsensitive;

  const partial = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    if (
      lower === 'produk ok' ||
      lower === 'status produk' ||
      lower === 'prodok' ||
      lower.includes('kode') ||
      lower.includes('id ')
    ) {
      return false;
    }
    return lower.includes('nama barang') || lower.includes('nama produk') || lower.includes('nama item');
  });
  return partial || null;
}

export function findTitikKirimColumnName(headers: string[]): string | null {
  const exactPriority = ['Titik Kirim', 'TITIK KIRIM', 'Depo', 'Area'];
  for (const candidate of exactPriority) {
    const hit = headers.find((h) => h.trim() === candidate);
    if (hit) return hit;
  }
  const caseInsensitive = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    return lower === 'titik kirim' || lower === 'depo' || lower === 'area';
  });
  if (caseInsensitive) return caseInsensitive;

  const partial = headers.find((h) => h.trim().toLowerCase().includes('titik kirim'));
  return partial || null;
}

/**
 * Locates the source date column (e.g. "Tanggal", "Tanggal PO", "Tanggal Order", "Order Date")
 * used to derive the Short Date "TGL PO" (dd-mm-yyyy) column.
 */
export function findDateColumnName(headers: string[]): string | null {
  const exactPriority = [
    'Tanggal',
    'TANGGAL',
    'Tanggal PO',
    'Tanggal Order',
    'Tanggal Transaksi',
    'Order Date',
    'Date',
    'Tgl',
    'Created At'
  ];
  for (const candidate of exactPriority) {
    const hit = headers.find((h) => h.trim() === candidate);
    if (hit) return hit;
  }
  const caseInsensitive = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    if (lower === 'tgl po') return false;
    return (
      lower === 'tanggal' ||
      lower === 'tanggal po' ||
      lower === 'tanggal order' ||
      lower === 'tanggal transaksi' ||
      lower === 'order date' ||
      lower === 'date' ||
      lower === 'tgl'
    );
  });
  if (caseInsensitive) return caseInsensitive;

  const partial = headers.find((h) => {
    const lower = h.trim().toLowerCase();
    if (lower === 'tgl po') return false;
    return lower.includes('tanggal') || lower.includes('tgl') || lower.includes('date');
  });
  return partial || null;
}

export function ensureEnrichedHeaders(rawHeaders: string[]): string[] {
  const seen = new Set<string>();
  const finalHeaders: string[] = [];

  for (const h of rawHeaders) {
    const clean = (h || '').trim();
    if (!clean) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      finalHeaders.push(clean);
    }
  }

  for (const col of CLOSING_ENRICHED_COLUMNS) {
    if (!seen.has(col)) {
      seen.add(col);
      finalHeaders.push(col);
    }
  }

  return finalHeaders;
}

/**
 * Merges existingHeaders and newHeaders while strictly keeping existingHeaders at their original
 * indices (0 .. existingHeaders.length - 1) so previously encoded compactLines remain 100% aligned!
 */
export function mergeClosingHeaders(existingHeaders: string[], newHeaders: string[]): string[] {
  const seen = new Set<string>();
  const baseHeaders: string[] = [];

  for (const h of existingHeaders) {
    const clean = (h || '').trim();
    if (!clean) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      baseHeaders.push(clean);
    }
  }

  for (const h of newHeaders) {
    const clean = (h || '').trim();
    if (!clean) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      baseHeaders.push(clean);
    }
  }

  for (const col of CLOSING_ENRICHED_COLUMNS) {
    if (!seen.has(col)) {
      seen.add(col);
      baseHeaders.push(col);
    }
  }

  return baseHeaders;
}

/**
 * Checks whether a ClosingDataset already contains all enriched columns
 * (`TGL PO`, `Produk Ok`, `Divisi`, `ND`, `Admint`).
 */
export function hasAllEnrichedColumns(headers: string[]): boolean {
  if (!headers || headers.length === 0) return false;
  for (const col of CLOSING_ENRICHED_COLUMNS) {
    if (!headers.includes(col)) return false;
  }
  return true;
}

/**
 * Fast linear check to see if any cached Closing line still has Mondelez + Cadbury
 * without the rewritten "Mondelez (Cadbury)" Principal.
 */
export function needsMondelezCadburyUpgrade(dataset: ClosingDataset): boolean {
  if (!dataset || !dataset.compactLines || dataset.compactLines.length === 0) return false;
  const principalCol = findPrincipalColumnName(dataset.headers);
  const productCol = findProductColumnName(dataset.headers);
  if (!principalCol || !productCol) return false;
  const principalIdx = dataset.headers.indexOf(principalCol);
  const productIdx = dataset.headers.indexOf(productCol);
  if (principalIdx < 0 || productIdx < 0) return false;

  const lines = dataset.compactLines;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Ultra-fast substring pre-filter before splitting
    const lower = line.toLowerCase();
    if (lower.indexOf('cadbury') === -1 || lower.indexOf('mondelez') === -1) continue;
    const parts = line.split('\t');
    const pVal = (parts[principalIdx] || '').trim();
    const prodVal = (parts[productIdx] || '').trim();
    if (
      pVal !== MONDELEZ_CADBURY_PRINCIPAL &&
      pVal.toLowerCase().includes('mondelez') &&
      prodVal.toLowerCase().includes('cadbury')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Streams ALL rows and ALL columns of an IDH Transaction CSV using header:false array mode
 * (3x-4x faster with zero per-row JS object allocation!), directly into compact tab-separated
 * lines aligned to `mergedHeaders`, enriched with:
 * - Auto Principal rewrite: Mondelez + Cadbury -> "Mondelez (Cadbury)"
 * - TGL PO (Short Date dd-mm-yyyy parsed from Tanggal)
 * - Produk Ok, Divisi, ND (looked up from Principal against Data Master Principal)
 * - Admint (looked up from Titik Kirim + Principal against Master PCP & Depo)
 */
export function parseClosingCsvFile(
  file: File,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = [],
  existingHeaders: string[] = [],
  onProgress?: (progress: ParseProgress) => void,
  depoMaster: MasterDepoEntry[] = [],
  adminMode: AdminResolutionMode = 'auto'
): Promise<{
  mergedHeaders: string[];
  fileHeaders: string[];
  newCompactLines: string[];
  matchedCount: number;
}> {
  return new Promise((resolve, reject) => {
    const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
    const adminLookup = buildLookupIndex(dpsMaster, depoMaster);
    const newCompactLines: string[] = [];
    let headerParsed = false;
    let rawHeaderCount = 0;
    let fileHeaders: string[] = [];
    let mergedHeaders: string[] = [];
    let principalRawIdx = -1;
    let productRawIdx = -1;
    let titikKirimRawIdx = -1;
    let dateRawIdx = -1;

    // Pre-mapped column instructions for ultra-fast row encoding:
    // -1 = Produk Ok, -2 = Divisi, -3 = ND, -4 = TGL PO (dd-mm-yyyy), -5 = Admint, >=0 = index into raw row, -99 = absent
    let colSourceMap: Int32Array = new Int32Array(0);

    let rawRowCount = 0;
    let matchedCount = 0;
    let bytesProcessed = 0;
    let lastYieldTime = performance.now();
    const totalBytes = file.size;

    Papa.parse<string[]>(file, {
      header: false,
      skipEmptyLines: 'greedy',
      chunkSize: STREAM_CHUNK_SIZE,
      chunk: (resultsChunk, parser) => {
        try {
          const chunkRows = resultsChunk.data;
          if (!Array.isArray(chunkRows) || chunkRows.length === 0) return;

          let startRow = 0;
          if (!headerParsed) {
            const firstRow = chunkRows[0];
            if (!Array.isArray(firstRow) || firstRow.length === 0) return;

            const rawHeaders: string[] = [];
            const trimmedRawToIndex = new Map<string, number>();

            for (let r = 0; r < firstRow.length; r++) {
              // Strip UTF-8 BOM from first header cell if present
              let clean = sanitizeClosingCell(firstRow[r]);
              if (r === 0 && clean.charCodeAt(0) === 0xfeff) {
                clean = clean.slice(1).trim();
              }
              rawHeaders.push(clean);
              if (clean && !trimmedRawToIndex.has(clean)) {
                trimmedRawToIndex.set(clean, r);
              }
            }

            rawHeaderCount = rawHeaders.length;
            const nonEmptyHeaders = rawHeaders.filter(Boolean);
            fileHeaders = ensureEnrichedHeaders(nonEmptyHeaders);
            mergedHeaders = mergeClosingHeaders(existingHeaders, fileHeaders);

            const principalColName = findPrincipalColumnName(nonEmptyHeaders);
            principalRawIdx = principalColName ? (trimmedRawToIndex.get(principalColName) ?? -1) : -1;

            const productColName = findProductColumnName(nonEmptyHeaders);
            productRawIdx = productColName ? (trimmedRawToIndex.get(productColName) ?? -1) : -1;

            const titikKirimColName = findTitikKirimColumnName(nonEmptyHeaders);
            titikKirimRawIdx = titikKirimColName ? (trimmedRawToIndex.get(titikKirimColName) ?? -1) : -1;

            const dateColName = findDateColumnName(nonEmptyHeaders);
            dateRawIdx = dateColName ? (trimmedRawToIndex.get(dateColName) ?? -1) : -1;

            colSourceMap = new Int32Array(mergedHeaders.length);
            for (let m = 0; m < mergedHeaders.length; m++) {
              const mh = mergedHeaders[m];
              if (mh === 'Produk Ok') {
                colSourceMap[m] = -1;
              } else if (mh === 'Divisi') {
                colSourceMap[m] = -2;
              } else if (mh === 'ND') {
                colSourceMap[m] = -3;
              } else if (mh === 'TGL PO') {
                colSourceMap[m] = -4;
              } else if (mh === 'Admint') {
                colSourceMap[m] = -5;
              } else {
                const rawIdx = trimmedRawToIndex.get(mh);
                colSourceMap[m] = rawIdx !== undefined ? rawIdx : -99;
              }
            }

            headerParsed = true;
            startRow = 1;
          }

          const mergedLen = mergedHeaders.length;
          if (mergedLen === 0) return;

          // Reuse a single temporary cell array per chunk to minimize GC pressure
          const outCells = new Array<string>(mergedLen);

          for (let i = startRow; i < chunkRows.length; i++) {
            const rawRow = chunkRows[i];
            if (!Array.isArray(rawRow) || rawRow.length === 0) continue;

            // Quick emptiness check
            let hasAnyValue = false;
            const checkLen = Math.min(rawRow.length, rawHeaderCount);
            for (let r = 0; r < checkLen; r++) {
              const cell = rawRow[r];
              if (cell !== undefined && cell !== null && cell !== '') {
                hasAnyValue = true;
                break;
              }
            }
            if (!hasAnyValue) continue;
            rawRowCount++;

            const rawPrincipalVal =
              principalRawIdx >= 0 ? sanitizeClosingCell(rawRow[principalRawIdx]) : '';
            const rawProductVal =
              productRawIdx >= 0 ? sanitizeClosingCell(rawRow[productRawIdx]) : '';
            const effectivePrincipal = resolveEffectivePrincipal(rawPrincipalVal, rawProductVal);

            const titikKirimVal =
              titikKirimRawIdx >= 0
                ? sanitizeClosingCell(rawRow[titikKirimRawIdx]).toUpperCase() || 'DENPASAR'
                : 'DENPASAR';

            const lookedUp = lookupPrincipal(effectivePrincipal);
            const resolvedAdmin = resolveOrderAdminAndPhone(
              titikKirimVal,
              effectivePrincipal,
              adminLookup,
              adminMode
            );
            const finalPrdOk = lookedUp.prdOk !== '-' ? lookedUp.prdOk : resolvedAdmin.prodOk;
            const finalDivisi = lookedUp.divisi !== '-' ? lookedUp.divisi : resolvedAdmin.divisi;
            const finalNd = lookedUp.nd !== '-' ? lookedUp.nd : resolvedAdmin.nd;
            const finalAdmint = resolvedAdmin.admint || '-';

            if (finalPrdOk !== '-' || finalDivisi !== '-' || finalNd !== '-') {
              matchedCount++;
            }

            const tglPoVal =
              dateRawIdx >= 0 ? formatShortDateDMY(rawRow[dateRawIdx]) : '';

            for (let m = 0; m < mergedLen; m++) {
              const src = colSourceMap[m];
              if (src >= 0) {
                outCells[m] =
                  src === principalRawIdx
                    ? effectivePrincipal
                    : sanitizeClosingCell(rawRow[src]);
              } else if (src === -1) {
                outCells[m] = finalPrdOk;
              } else if (src === -2) {
                outCells[m] = finalDivisi;
              } else if (src === -3) {
                outCells[m] = finalNd;
              } else if (src === -4) {
                outCells[m] = tglPoVal;
              } else if (src === -5) {
                outCells[m] = finalAdmint;
              } else {
                outCells[m] = '';
              }
            }

            newCompactLines.push(outCells.join('\t'));
          }

          bytesProcessed += STREAM_CHUNK_SIZE;
          const now = performance.now();
          if (now - lastYieldTime >= YIELD_INTERVAL_MS) {
            lastYieldTime = now;
            const pct =
              totalBytes > 0
                ? Math.min(98, Math.round((Math.min(bytesProcessed, totalBytes) / totalBytes) * 100))
                : 50;

            if (onProgress) {
              onProgress({
                loadedRows: newCompactLines.length,
                rawRowsRead: rawRowCount,
                bytesRead: Math.min(bytesProcessed, totalBytes),
                totalBytes,
                percent: Math.max(2, pct),
                status: 'parsing'
              });
            }

            if (parser && typeof parser.pause === 'function') {
              parser.pause();
              setTimeout(() => parser.resume(), 0);
            }
          }
        } catch (err: any) {
          parser?.abort();
          reject(new Error(`Gagal memproses CSV Closing: ${err?.message || String(err)}`));
        }
      },
      complete: () => {
        if (onProgress) {
          onProgress({
            loadedRows: newCompactLines.length,
            rawRowsRead: rawRowCount,
            bytesRead: totalBytes,
            totalBytes,
            percent: 100,
            status: 'completed'
          });
        }
        resolve({
          mergedHeaders,
          fileHeaders,
          newCompactLines,
          matchedCount
        });
      },
      error: (err) => {
        reject(new Error(err.message || 'Gagal membaca file CSV Closing'));
      }
    });
  });
}

/**
 * Re-applies Mondelez+Cadbury auto-rewrite, Data Master Principal lookup (Produk Ok, Divisi, ND),
 * Admint lookup (per Titik Kirim + Principal), AND Short Date TGL PO (dd-mm-yyyy)
 * onto an existing ClosingDataset without allocating duplicate lines when values are unchanged.
 */
export function reapplyPrincipalLookupToClosingDataset(
  dataset: ClosingDataset,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = [],
  depoMaster: MasterDepoEntry[] = [],
  adminMode: AdminResolutionMode = 'auto'
): ClosingDataset {
  if (!dataset || !dataset.compactLines || dataset.compactLines.length === 0) return dataset;

  const headers = ensureEnrichedHeaders(dataset.headers);
  const principalCol = findPrincipalColumnName(headers);
  const productCol = findProductColumnName(headers);
  const titikKirimCol = findTitikKirimColumnName(headers);
  const dateCol = findDateColumnName(headers);

  const principalIdx = principalCol ? headers.indexOf(principalCol) : -1;
  const productIdx = productCol ? headers.indexOf(productCol) : -1;
  const titikKirimIdx = titikKirimCol ? headers.indexOf(titikKirimCol) : -1;
  const dateIdx = dateCol ? headers.indexOf(dateCol) : -1;
  const tglPoIdx = headers.indexOf('TGL PO');
  const prdOkIdx = headers.indexOf('Produk Ok');
  const divisiIdx = headers.indexOf('Divisi');
  const ndIdx = headers.indexOf('ND');
  const admintIdx = headers.indexOf('Admint');

  const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
  const adminLookup = buildLookupIndex(dpsMaster, depoMaster);
  const srcLines = dataset.compactLines;
  const colLen = headers.length;
  let anyChanged = headers.length !== dataset.headers.length;
  const outLines = new Array<string>(srcLines.length);

  for (let i = 0; i < srcLines.length; i++) {
    const line = srcLines[i];
    const parts = line.split('\t');

    const rawPrincipal = principalIdx >= 0 ? (parts[principalIdx] || '') : '';
    const rawProduct = productIdx >= 0 ? (parts[productIdx] || '') : '';
    const effectivePrincipal =
      principalIdx >= 0 ? resolveEffectivePrincipal(rawPrincipal, rawProduct) : rawPrincipal;
    const principalTextDiffers = principalIdx >= 0 && effectivePrincipal !== rawPrincipal;

    const titikKirimVal =
      titikKirimIdx >= 0 ? (parts[titikKirimIdx] || '').trim().toUpperCase() || 'DENPASAR' : 'DENPASAR';

    let finalPrdOk = prdOkIdx >= 0 ? parts[prdOkIdx] || '-' : '-';
    let finalDivisi = divisiIdx >= 0 ? parts[divisiIdx] || '-' : '-';
    let finalNd = ndIdx >= 0 ? parts[ndIdx] || '-' : '-';
    let finalAdmint = admintIdx >= 0 ? parts[admintIdx] || '-' : '-';

    if (principalIdx >= 0) {
      const lookedUp = lookupPrincipal(effectivePrincipal);
      const resolvedAdmin = resolveOrderAdminAndPhone(
        titikKirimVal,
        effectivePrincipal,
        adminLookup,
        adminMode
      );
      finalPrdOk = lookedUp.prdOk !== '-' ? lookedUp.prdOk : resolvedAdmin.prodOk;
      finalDivisi = lookedUp.divisi !== '-' ? lookedUp.divisi : resolvedAdmin.divisi;
      finalNd = lookedUp.nd !== '-' ? lookedUp.nd : resolvedAdmin.nd;
      finalAdmint = resolvedAdmin.admint || '-';
    }

    const derivedTglPo =
      dateIdx >= 0 && tglPoIdx >= 0 ? formatShortDateDMY(parts[dateIdx] || '') : parts[tglPoIdx] || '';

    const needsPad = parts.length < colLen;
    const lookupDiffers =
      principalIdx >= 0 &&
      ((prdOkIdx >= 0 && parts[prdOkIdx] !== finalPrdOk) ||
        (divisiIdx >= 0 && parts[divisiIdx] !== finalDivisi) ||
        (ndIdx >= 0 && parts[ndIdx] !== finalNd) ||
        (admintIdx >= 0 && parts[admintIdx] !== finalAdmint));
    const tglPoDiffers = tglPoIdx >= 0 && dateIdx >= 0 && parts[tglPoIdx] !== derivedTglPo;

    if (!needsPad && !principalTextDiffers && !lookupDiffers && !tglPoDiffers) {
      outLines[i] = line;
    } else {
      anyChanged = true;
      while (parts.length < colLen) parts.push('');
      if (principalIdx >= 0 && principalTextDiffers) {
        parts[principalIdx] = effectivePrincipal;
      }
      if (principalIdx >= 0) {
        if (prdOkIdx >= 0) parts[prdOkIdx] = finalPrdOk;
        if (divisiIdx >= 0) parts[divisiIdx] = finalDivisi;
        if (ndIdx >= 0) parts[ndIdx] = finalNd;
        if (admintIdx >= 0) parts[admintIdx] = finalAdmint;
      }
      if (tglPoIdx >= 0 && dateIdx >= 0) {
        parts[tglPoIdx] = derivedTglPo;
      }
      outLines[i] = parts.join('\t');
    }
  }

  if (!anyChanged) return dataset;

  return {
    ...dataset,
    headers,
    compactLines: outLines
  };
}
