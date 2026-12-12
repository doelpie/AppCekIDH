import Papa from 'papaparse';
import {
  ClosingDataset,
  ClosingRow,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry
} from '../types';
import { normalizePrincipalKey } from './lookup';
import { ParseProgress } from './csvParser';

export const CLOSING_ENRICHED_COLUMNS = ['Produk Ok', 'Divisi', 'ND'] as const;

interface PrincipalLookupValue {
  prdOk: string;
  divisi: string;
  nd: string;
}

const STREAM_CHUNK_SIZE = 2 * 1024 * 1024;
const FIVE_MB = 5 * 1024 * 1024;

export function sanitizeClosingCell(val: unknown): string {
  if (val === undefined || val === null) return '';
  return String(val).replace(/[\t\n\r]/g, ' ').trim();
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

    for (let i = 0; i < orderedEntries.length; i++) {
      const candidate = orderedEntries[i];
      if (candidate.key && (key.includes(candidate.key) || candidate.key.includes(key))) {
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
 * Streams ALL rows and ALL columns of an IDH Transaction CSV directly into compact tab-separated
 * lines aligned to `mergedHeaders` (avoiding huge JS object heaps and 1GB structured clone errors),
 * enriched with Produk Ok, Divisi, and ND from Data Master Principal.
 */
export function parseClosingCsvFile(
  file: File,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = [],
  existingHeaders: string[] = [],
  onProgress?: (progress: ParseProgress) => void
): Promise<{
  mergedHeaders: string[];
  fileHeaders: string[];
  newCompactLines: string[];
  matchedCount: number;
}> {
  return new Promise((resolve, reject) => {
    const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
    const newCompactLines: string[] = [];
    let rawHeaders: string[] = [];
    let fileHeaders: string[] = [];
    let mergedHeaders: string[] = [];
    let principalRawCol: string | null = null;

    // Pre-mapped column instructions for ultra-fast row encoding
    // -1 = Produk Ok, -2 = Divisi, -3 = ND, >=0 = index into rawHeaders, -99 = absent in this file
    let colSourceMap: Int32Array = new Int32Array(0);

    let rawRowCount = 0;
    let matchedCount = 0;
    let bytesProcessed = 0;
    const totalBytes = file.size;
    const isLargeFile = totalBytes > FIVE_MB;

    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: 'greedy',
      chunkSize: STREAM_CHUNK_SIZE,
      chunk: (resultsChunk, parser) => {
        try {
          if (rawHeaders.length === 0) {
            const fields = resultsChunk.meta?.fields || [];
            if (fields.length > 0) {
              rawHeaders = fields.filter((f) => Boolean(f && f.trim()));
            } else if (resultsChunk.data.length > 0) {
              rawHeaders = Object.keys(resultsChunk.data[0] || {}).filter((f) =>
                Boolean(f && f.trim())
              );
            }

            fileHeaders = ensureEnrichedHeaders(rawHeaders);
            mergedHeaders = mergeClosingHeaders(existingHeaders, fileHeaders);
            principalRawCol = findPrincipalColumnName(rawHeaders);

            const trimmedRawToIndex = new Map<string, number>();
            for (let r = 0; r < rawHeaders.length; r++) {
              const clean = rawHeaders[r].trim();
              if (!trimmedRawToIndex.has(clean)) {
                trimmedRawToIndex.set(clean, r);
              }
            }

            colSourceMap = new Int32Array(mergedHeaders.length);
            for (let m = 0; m < mergedHeaders.length; m++) {
              const mh = mergedHeaders[m];
              if (mh === 'Produk Ok') {
                colSourceMap[m] = -1;
              } else if (mh === 'Divisi') {
                colSourceMap[m] = -2;
              } else if (mh === 'ND') {
                colSourceMap[m] = -3;
              } else {
                const rawIdx = trimmedRawToIndex.get(mh);
                colSourceMap[m] = rawIdx !== undefined ? rawIdx : -99;
              }
            }
          }

          const chunkData = resultsChunk.data;
          if (Array.isArray(chunkData) && mergedHeaders.length > 0) {
            const mergedLen = mergedHeaders.length;
            const rawLen = rawHeaders.length;
            const tempRawVals = new Array<string>(rawLen);

            for (let i = 0; i < chunkData.length; i++) {
              const raw = chunkData[i];
              if (!raw || typeof raw !== 'object') continue;

              let hasAnyValue = false;
              for (let r = 0; r < rawLen; r++) {
                const v = sanitizeClosingCell(raw[rawHeaders[r]]);
                if (v !== '') hasAnyValue = true;
                tempRawVals[r] = v;
              }

              if (!hasAnyValue) continue;
              rawRowCount++;

              const principalVal = principalRawCol ? sanitizeClosingCell(raw[principalRawCol]) : '';
              const lookedUp = lookupPrincipal(principalVal);
              if (lookedUp.prdOk !== '-' || lookedUp.divisi !== '-' || lookedUp.nd !== '-') {
                matchedCount++;
              }

              const outCells = new Array<string>(mergedLen);
              for (let m = 0; m < mergedLen; m++) {
                const src = colSourceMap[m];
                if (src >= 0) {
                  outCells[m] = tempRawVals[src];
                } else if (src === -1) {
                  outCells[m] = lookedUp.prdOk;
                } else if (src === -2) {
                  outCells[m] = lookedUp.divisi;
                } else if (src === -3) {
                  outCells[m] = lookedUp.nd;
                } else {
                  outCells[m] = '';
                }
              }

              newCompactLines.push(outCells.join('\t'));
            }
          }

          bytesProcessed += STREAM_CHUNK_SIZE;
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

          if (isLargeFile && parser && typeof parser.pause === 'function') {
            parser.pause();
            setTimeout(() => parser.resume(), 0);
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
 * Re-applies Data Master Principal lookup (Produk Ok, Divisi, ND) onto an existing ClosingDataset
 * in-place without allocating duplicate strings when values are unchanged.
 */
export function reapplyPrincipalLookupToClosingDataset(
  dataset: ClosingDataset,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = []
): ClosingDataset {
  if (!dataset || !dataset.compactLines || dataset.compactLines.length === 0) return dataset;

  const headers = ensureEnrichedHeaders(dataset.headers);
  const principalCol = findPrincipalColumnName(headers);
  if (!principalCol) {
    return { ...dataset, headers };
  }

  const principalIdx = headers.indexOf(principalCol);
  const prdOkIdx = headers.indexOf('Produk Ok');
  const divisiIdx = headers.indexOf('Divisi');
  const ndIdx = headers.indexOf('ND');
  if (principalIdx < 0 || prdOkIdx < 0 || divisiIdx < 0 || ndIdx < 0) {
    return { ...dataset, headers };
  }

  const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
  const srcLines = dataset.compactLines;
  const colLen = headers.length;
  let anyChanged = headers.length !== dataset.headers.length;
  const outLines = new Array<string>(srcLines.length);

  for (let i = 0; i < srcLines.length; i++) {
    const line = srcLines[i];
    const parts = line.split('\t');
    const principalVal = parts[principalIdx] || '';
    const lookedUp = lookupPrincipal(principalVal);

    const needsPad = parts.length < colLen;
    const valueDiffers =
      parts[prdOkIdx] !== lookedUp.prdOk ||
      parts[divisiIdx] !== lookedUp.divisi ||
      parts[ndIdx] !== lookedUp.nd;

    if (!needsPad && !valueDiffers) {
      outLines[i] = line;
    } else {
      anyChanged = true;
      while (parts.length < colLen) parts.push('');
      parts[prdOkIdx] = lookedUp.prdOk;
      parts[divisiIdx] = lookedUp.divisi;
      parts[ndIdx] = lookedUp.nd;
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
