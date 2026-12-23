import Papa from 'papaparse';
import {
  RawCsvRow,
  ProcessedOrderRow,
  MasterPcpEntry,
  MasterDepoEntry,
  AdminResolutionMode,
  RawReturCsvRow,
  ProcessedReturRow,
  CsvImportValidationSummary,
  OrderGroupingMode,
} from '../types';
import { buildLookupIndex, processOrderRow, accumulateReturRawRow } from './lookup';

export interface ParseProgress {
  loadedRows: number;
  rawRowsRead?: number;
  bytesRead?: number;
  totalBytes?: number;
  percent: number;
  status: 'idle' | 'parsing' | 'syncing' | 'completed' | 'error';
  errorMessage?: string;
  isCompacted?: boolean;
}

export interface LargeCsvParseOptions {
  /**
   * Explicit grouping behavior independent of file size:
   * - 'raw_all' (default): Preserve every valid row without silent size-based deduplication.
   * - 'compact_po': Explicitly group identical (PO + Principal + Status + TGL PO + Titik Kirim) rows.
   */
  mode?: OrderGroupingMode;
  /** Optional raw CSV text parsing mode for unit tests or in-memory strings */
  isRawCsvText?: boolean;
}

const STREAM_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB stream chunks

export function parseCsvFileWithSummary(
  fileOrUrl: File | string,
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto',
  onProgress?: (progress: ParseProgress) => void,
  options: LargeCsvParseOptions = { mode: 'raw_all' }
): Promise<{ rows: ProcessedOrderRow[]; summary: CsvImportValidationSummary }> {
  return new Promise((resolve, reject) => {
    const lookup = buildLookupIndex(dpsMaster, depoMaster);
    const results: ProcessedOrderRow[] = [];
    const seenCompactKeys = new Set<string>();
    const businessDupCounters = new Map<string, number>();

    const isFile = typeof fileOrUrl !== 'string';
    const fileName = isFile ? fileOrUrl.name : 'imported.csv';
    const totalBytes = isFile ? fileOrUrl.size : 0;
    const isLargeFile = totalBytes > 5 * 1024 * 1024;
    // Explicit grouping ONLY — NEVER silently switch behavior based on file size or row count!
    const shouldDeduplicate = options.mode === 'compact_po';

    let rawRowCount = 0;
    let skippedRows = 0;
    let duplicateRows = 0;
    let unknownStatusRows = 0;
    let missingPoRows = 0;
    let invalidDateRows = 0;
    const parserErrors: string[] = [];
    const warnings: string[] = [];
    let bytesProcessed = 0;

    const processRowObject = (raw: RawCsvRow) => {
      if (!raw || typeof raw !== 'object') {
        skippedRows++;
        return;
      }
      const po = (raw['IDH #PO'] || raw['Nomor PO'] || '').trim();
      const tgl = (raw['Tanggal'] || raw['TGL PO'] || '').trim();
      const princ = (raw['Principal'] || raw['Nama Principal'] || '').trim();
      if (!po && !tgl && !princ) {
        skippedRows++;
        return;
      }

      rawRowCount++;

      // Deterministic occurrence counter for identical business tuples
      const tupleKey = `${po}|${princ}|${tgl}|${raw['Nama Pelanggan'] || ''}|${raw['Titik Kirim'] || ''}`;
      const seq = businessDupCounters.get(tupleKey) || 0;
      businessDupCounters.set(tupleKey, seq + 1);

      const processed = processOrderRow(raw, seq, lookup, adminMode);

      if (processed.needsStatusReview) unknownStatusRows++;
      if (processed.isMissingPo) missingPoRows++;
      if (tgl && (!processed.tglPoIdh || processed.tglPoIdh === '-')) invalidDateRows++;

      if (shouldDeduplicate) {
        const dedupKey = `${processed.noPoIdh}|${processed.principal}|${processed.statusProduk}|${processed.tglPoIdh}|${processed.titikKirim}`;
        if (seenCompactKeys.has(dedupKey)) {
          duplicateRows++;
          return;
        }
        seenCompactKeys.add(dedupKey);
      }

      results.push(processed);
    };

    const onChunk = (resultsChunk: Papa.ParseResult<RawCsvRow>, parser: Papa.Parser) => {
      try {
        if (Array.isArray(resultsChunk.errors) && resultsChunk.errors.length > 0) {
          for (const e of resultsChunk.errors) {
            if (parserErrors.length < 25) {
              parserErrors.push(`Baris ${e.row ?? '?'}: ${e.message}`);
            }
          }
        }
        const rows = resultsChunk.data;
        if (Array.isArray(rows)) {
          for (let i = 0; i < rows.length; i++) {
            processRowObject(rows[i]);
          }
        }

        bytesProcessed += STREAM_CHUNK_SIZE;
        const pct =
          totalBytes > 0
            ? Math.min(98, Math.round((Math.min(bytesProcessed, totalBytes) / totalBytes) * 100))
            : Math.min(95, Math.round((rawRowCount / 50000) * 100));

        onProgress?.({
          loadedRows: results.length,
          rawRowsRead: rawRowCount,
          bytesRead: Math.min(bytesProcessed, totalBytes),
          totalBytes,
          percent: Math.max(2, pct),
          status: 'parsing',
          isCompacted: shouldDeduplicate,
        });

        if (isLargeFile && parser && typeof parser.pause === 'function') {
          parser.pause();
          setTimeout(() => parser.resume(), 0);
        }
      } catch (err: unknown) {
        parser?.abort();
        reject(
          new Error(
            `Gagal memproses potongan CSV: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    };

    const onComplete = () => {
      seenCompactKeys.clear();
      businessDupCounters.clear();
      if (unknownStatusRows > 0) {
        warnings.push(
          `${unknownStatusRows} baris memiliki status tidak standar dan ditandai "Perlu Review" (tidak otomatis dianggap OPEN).`
        );
      }
      if (missingPoRows > 0) {
        warnings.push(`${missingPoRows} baris tidak memiliki Nomor PO.`);
      }
      if (invalidDateRows > 0) {
        warnings.push(`${invalidDateRows} baris memiliki format tanggal tidak valid dan dikosongkan.`);
      }

      const summary: CsvImportValidationSummary = {
        fileName,
        totalRawRows: rawRowCount + skippedRows,
        acceptedRows: results.length,
        skippedRows,
        duplicateRows,
        rejectedRows: 0,
        unknownStatusRows,
        missingPoRows,
        invalidDateRows,
        parserErrors,
        warnings,
      };

      onProgress?.({
        loadedRows: results.length,
        rawRowsRead: rawRowCount,
        bytesRead: totalBytes,
        totalBytes,
        percent: 100,
        status: 'completed',
        isCompacted: shouldDeduplicate,
      });

      resolve({ rows: results, summary });
    };

    const onError = (err: Error) => {
      seenCompactKeys.clear();
      businessDupCounters.clear();
      onProgress?.({
        loadedRows: results.length,
        rawRowsRead: rawRowCount,
        percent: 0,
        status: 'error',
        errorMessage: err.message,
      });
      reject(err);
    };

    if (typeof fileOrUrl === 'string' && !options.isRawCsvText) {
      Papa.parse<RawCsvRow>(fileOrUrl, {
        download: true,
        header: true,
        skipEmptyLines: 'greedy',
        chunkSize: STREAM_CHUNK_SIZE,
        chunk: onChunk,
        complete: onComplete,
        error: onError,
      });
    } else if (typeof fileOrUrl === 'string' && options.isRawCsvText) {
      // Synchronous string parse (Node/test friendly)
      const parsed = Papa.parse<RawCsvRow>(fileOrUrl, {
        header: true,
        skipEmptyLines: 'greedy',
      });
      if (Array.isArray(parsed.errors)) {
        for (const e of parsed.errors) {
          if (parserErrors.length < 25) parserErrors.push(`Baris ${e.row ?? '?'}: ${e.message}`);
        }
      }
      for (const r of parsed.data || []) {
        processRowObject(r);
      }
      onComplete();
    } else {
      Papa.parse<RawCsvRow>(fileOrUrl, {
        header: true,
        skipEmptyLines: 'greedy',
        chunkSize: STREAM_CHUNK_SIZE,
        chunk: onChunk,
        complete: onComplete,
        error: onError,
      });
    }
  });
}

export async function parseCsvFile(
  fileOrUrl: File | string,
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto',
  onProgress?: (progress: ParseProgress) => void,
  options: LargeCsvParseOptions = { mode: 'raw_all' }
): Promise<ProcessedOrderRow[]> {
  const { rows } = await parseCsvFileWithSummary(
    fileOrUrl,
    dpsMaster,
    depoMaster,
    adminMode,
    onProgress,
    options
  );
  return rows;
}

export function parseReturCsvFileWithSummary(
  fileOrUrlOrString: File | string,
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto',
  isRawCsvText = false,
  onProgress?: (progress: ParseProgress) => void
): Promise<{ rows: ProcessedReturRow[]; summary: CsvImportValidationSummary }> {
  return new Promise((resolve, reject) => {
    const lookup = buildLookupIndex(dpsMaster, depoMaster);
    const grouped = new Map<string, ProcessedReturRow>();

    const isFile = typeof fileOrUrlOrString !== 'string';
    const fileName = isFile ? fileOrUrlOrString.name : 'retur.csv';
    const totalBytes = isFile ? fileOrUrlOrString.size : 0;
    const isLargeFile = totalBytes > 5 * 1024 * 1024;
    let rawRowCount = 0;
    let skippedRows = 0;
    const parserErrors: string[] = [];
    let bytesProcessed = 0;

    const handleRows = (rows: RawReturCsvRow[]) => {
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r) {
          skippedRows++;
          continue;
        }
        rawRowCount++;
        const accepted = accumulateReturRawRow(r, grouped, lookup, adminMode);
        if (!accepted) skippedRows++;
      }
    };

    const onChunk = (resultsChunk: Papa.ParseResult<RawReturCsvRow>, parser: Papa.Parser) => {
      try {
        if (Array.isArray(resultsChunk.errors)) {
          for (const e of resultsChunk.errors) {
            if (parserErrors.length < 25) parserErrors.push(`Baris ${e.row ?? '?'}: ${e.message}`);
          }
        }
        if (Array.isArray(resultsChunk.data)) {
          handleRows(resultsChunk.data);
        }

        bytesProcessed += STREAM_CHUNK_SIZE;
        onProgress?.({
          loadedRows: grouped.size,
          rawRowsRead: rawRowCount,
          bytesRead: Math.min(bytesProcessed, totalBytes),
          totalBytes,
          percent:
            totalBytes > 0
              ? Math.min(98, Math.round((Math.min(bytesProcessed, totalBytes) / totalBytes) * 100))
              : 50,
          status: 'parsing',
        });

        if (isLargeFile && parser && typeof parser.pause === 'function') {
          parser.pause();
          setTimeout(() => parser.resume(), 0);
        }
      } catch (err: unknown) {
        parser?.abort();
        reject(
          new Error(`Gagal memproses CSV Retur: ${err instanceof Error ? err.message : String(err)}`)
        );
      }
    };

    const onComplete = () => {
      const finalRows = Array.from(grouped.values());
      const summary: CsvImportValidationSummary = {
        fileName,
        totalRawRows: rawRowCount,
        acceptedRows: finalRows.length,
        skippedRows,
        duplicateRows: 0,
        rejectedRows: 0,
        unknownStatusRows: 0,
        missingPoRows: 0,
        invalidDateRows: 0,
        parserErrors,
        warnings:
          finalRows.length === 0
            ? ['Tidak ditemukan pengajuan Retur & Tukar berstatus "Belum dikonfirmasi".']
            : [],
      };
      onProgress?.({
        loadedRows: finalRows.length,
        rawRowsRead: rawRowCount,
        bytesRead: totalBytes,
        totalBytes,
        percent: 100,
        status: 'completed',
      });
      resolve({ rows: finalRows, summary });
    };

    const onError = (err: Error) => reject(err);

    if (typeof fileOrUrlOrString === 'string' && !isRawCsvText) {
      Papa.parse<RawReturCsvRow>(fileOrUrlOrString, {
        download: true,
        header: true,
        skipEmptyLines: 'greedy',
        chunkSize: STREAM_CHUNK_SIZE,
        chunk: onChunk,
        complete: onComplete,
        error: onError,
      });
    } else if (typeof fileOrUrlOrString === 'string' && isRawCsvText) {
      const parsed = Papa.parse<RawReturCsvRow>(fileOrUrlOrString, {
        header: true,
        skipEmptyLines: 'greedy',
      });
      if (Array.isArray(parsed.errors)) {
        for (const e of parsed.errors) {
          if (parserErrors.length < 25) parserErrors.push(`Baris ${e.row ?? '?'}: ${e.message}`);
        }
      }
      handleRows(parsed.data || []);
      onComplete();
    } else {
      Papa.parse<RawReturCsvRow>(fileOrUrlOrString, {
        header: true,
        skipEmptyLines: 'greedy',
        chunkSize: STREAM_CHUNK_SIZE,
        chunk: onChunk,
        complete: onComplete,
        error: onError,
      });
    }
  });
}

export async function parseReturCsvFile(
  fileOrUrlOrString: File | string,
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto',
  isRawCsvText = false,
  onProgress?: (progress: ParseProgress) => void
): Promise<ProcessedReturRow[]> {
  const { rows } = await parseReturCsvFileWithSummary(
    fileOrUrlOrString,
    dpsMaster,
    depoMaster,
    adminMode,
    isRawCsvText,
    onProgress
  );
  return rows;
}
