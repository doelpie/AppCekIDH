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
      // Fill any missing field without overwriting already matched values from Master Principal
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

  // Primary source: Data Master Principal
  for (const item of principalCatalog) {
    registerEntry(item.principal, item.prdOk, item.divisi, item.nd);
  }

  // Fallback source: Master PCP (in case any Principal or ND only exists there)
  for (const item of dpsMaster) {
    registerEntry(item.principal, item.prdOk, item.divisi, item.nd);
  }

  // Sort longer keys first so substring fallback matches the most specific principal name first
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

export function mergeClosingHeaders(existingHeaders: string[], newHeaders: string[]): string[] {
  const seen = new Set<string>();
  const baseHeaders: string[] = [];

  for (const h of [...existingHeaders, ...newHeaders]) {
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
 * Parses ALL rows and ALL columns of an IDH Transaction CSV without omitting any column or row,
 * then enriches each row with Produk Ok, Divisi, and ND looked up from Data Master Principal.
 */
export function parseClosingCsvFile(
  file: File,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = [],
  onProgress?: (progress: ParseProgress) => void
): Promise<{ headers: string[]; rows: ClosingRow[]; matchedCount: number }> {
  return new Promise((resolve, reject) => {
    const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
    const rows: ClosingRow[] = [];
    let rawHeaders: string[] = [];
    let finalHeaders: string[] = [];
    let principalCol: string | null = null;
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
            finalHeaders = ensureEnrichedHeaders(rawHeaders);
            principalCol = findPrincipalColumnName(rawHeaders);
          }

          const chunkData = resultsChunk.data;
          if (Array.isArray(chunkData)) {
            for (let i = 0; i < chunkData.length; i++) {
              const raw = chunkData[i];
              if (!raw || typeof raw !== 'object') continue;

              // Check if row has at least one non-empty cell across any column
              let hasAnyValue = false;
              const record: ClosingRow = {};

              for (let c = 0; c < rawHeaders.length; c++) {
                const colName = rawHeaders[c];
                const rawVal = raw[colName];
                const strVal =
                  rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
                if (strVal !== '') hasAnyValue = true;
                record[colName.trim()] = strVal;
              }

              if (!hasAnyValue) continue;
              rawRowCount++;

              const principalValue = principalCol ? record[principalCol.trim()] || '' : '';
              const lookedUp = lookupPrincipal(principalValue);
              if (lookedUp.prdOk !== '-' || lookedUp.divisi !== '-' || lookedUp.nd !== '-') {
                matchedCount++;
              }

              record['Produk Ok'] = lookedUp.prdOk;
              record['Divisi'] = lookedUp.divisi;
              record['ND'] = lookedUp.nd;

              rows.push(record);
            }
          }

          bytesProcessed += STREAM_CHUNK_SIZE;
          const pct =
            totalBytes > 0
              ? Math.min(98, Math.round((Math.min(bytesProcessed, totalBytes) / totalBytes) * 100))
              : 50;

          if (onProgress) {
            onProgress({
              loadedRows: rows.length,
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
            loadedRows: rows.length,
            rawRowsRead: rawRowCount,
            bytesRead: totalBytes,
            totalBytes,
            percent: 100,
            status: 'completed'
          });
        }
        resolve({
          headers: finalHeaders,
          rows,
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
 * Re-applies Data Master Principal lookup (Produk Ok, Divisi, ND) onto an existing ClosingDataset.
 */
export function reapplyPrincipalLookupToClosingDataset(
  dataset: ClosingDataset,
  principalCatalog: MasterPrincipalCatalogEntry[],
  dpsMaster: MasterPcpEntry[] = []
): ClosingDataset {
  if (!dataset || dataset.rows.length === 0) return dataset;
  const { lookupPrincipal } = buildPrincipalCatalogLookup(principalCatalog, dpsMaster);
  const headers = ensureEnrichedHeaders(dataset.headers);
  const principalCol = findPrincipalColumnName(headers);

  if (!principalCol) {
    return { ...dataset, headers };
  }

  const updatedRows = dataset.rows.map((row) => {
    const principalVal = row[principalCol] || '';
    const lookedUp = lookupPrincipal(principalVal);
    return {
      ...row,
      'Produk Ok': lookedUp.prdOk,
      Divisi: lookedUp.divisi,
      ND: lookedUp.nd
    };
  });

  return {
    ...dataset,
    headers,
    rows: updatedRows
  };
}
