import * as XLSX from 'xlsx';
import { ClosingDataset, PivotConfig } from '../types';
import {
  PivotGroupEntry,
  PivotResult,
  formatPivotMetricLabel,
  getPivotCellValue,
  getPivotColTotal,
  getPivotRowTotal,
  parsePivotNumber
} from './pivotEngine';
import { decodeClosingLine } from './closingParser';
import { parseDMYToDateObj } from './dateUtils';

export interface ClosingReportContext {
  dataset: ClosingDataset;
  config: PivotConfig;
  result: PivotResult;
  /**
   * The exact Pivot rows currently displayed (respecting search & sort).
   */
  displayedPivotRows: PivotGroupEntry[];
  /**
   * The exact line indices into dataset.compactLines currently displayed in Detail view.
   */
  displayedDetailLineIndices: number[];
  /**
   * The columns chosen by the user to be displayed/exported in Detail Data.
   */
  selectedDetailColumns: string[];
  pivotSearchQuery?: string;
  detailSearchQuery?: string;
}

const MAX_EXCEL_DETAIL_ROWS = 100000;

function formatTimestampForFilename(): string {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}${min}`;
}

function summarizeActiveFilters(config: PivotConfig): string {
  const allFilterableFields = Array.from(
    new Set<string>([...config.filterFields, ...config.rowFields, ...config.colFields])
  );
  const parts: string[] = [];
  for (const f of allFilterableFields) {
    const sel = config.filterSelections[f];
    if (Array.isArray(sel) && sel.length > 0) {
      if (sel.length <= 5) {
        parts.push(`${f}: ${sel.join(', ')}`);
      } else {
        parts.push(`${f}: ${sel.slice(0, 5).join(', ')} (+${sel.length - 5} lainnya)`);
      }
    } else if (config.filterFields.includes(f)) {
      parts.push(`${f}: Semua`);
    }
  }
  return parts.length > 0 ? parts.join(' | ') : 'Semua Data (Tanpa Filter)';
}

function toExcelCellValue(val: string, isDateCol: boolean): string | Date {
  if (!isDateCol || !val) return val;
  const d = parseDMYToDateObj(val);
  return d || val;
}

function applyShortDateNumberFormat(ws: XLSX.WorkSheet, colIndices: number[], startRow: number, endRow: number): void {
  if (colIndices.length === 0) return;
  for (let r = startRow; r <= endRow; r++) {
    for (let i = 0; i < colIndices.length; i++) {
      const addr = XLSX.utils.encode_cell({ r, c: colIndices[i] });
      const cell = ws[addr];
      if (cell && cell.t === 'd') {
        cell.z = 'dd-mm-yyyy';
      }
    }
  }
}

function summarizeBatches(dataset: ClosingDataset): string {
  if (dataset.batches.length === 0) return '-';
  return dataset.batches
    .map((b) => b.fileName.replace(/\s*\([\d.,]+\s*MB\)$/i, ''))
    .join(', ');
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function roundNumeric(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.abs(val - Math.round(val)) < 1e-6 ? Math.round(val) : Number(val.toFixed(2));
}

function buildPivotWorksheet(ctx: ClosingReportContext): XLSX.WorkSheet {
  const { dataset, config, result, displayedPivotRows, pivotSearchQuery } = ctx;
  const hasCols = config.colFields.length > 0;
  const rowHeaderCols = config.rowFields.length > 0 ? config.rowFields : ['Ringkasan'];
  const valCount = result.effectiveValues.length;

  const aoa: Array<Array<string | number | Date>> = [];
  const merges: XLSX.Range[] = [];
  const rowFieldIsDate = rowHeaderCols.map((h) => h === 'TGL PO');

  // Report Metadata Header Block
  aoa.push(['REPORT CLOSING IDH - DELTA GROUP DENPASAR BALI']);
  aoa.push([`Waktu Unduh Report`, new Date().toLocaleString('id-ID')]);
  aoa.push([
    `File CSV Terakumulasi (${dataset.batches.length} file)`,
    summarizeBatches(dataset)
  ]);
  aoa.push([
    `Total Data Terproses`,
    `${result.filteredRowCount.toLocaleString('id-ID')} baris terfilter (dari ${dataset.compactLines.length.toLocaleString('id-ID')} total baris akumulasi)`
  ]);
  aoa.push([`Filter Aktif`, summarizeActiveFilters(config)]);
  aoa.push([
    `Susunan Pivot`,
    `Baris: ${rowHeaderCols.join(', ')} | Kolom: ${
      hasCols ? config.colFields.join(', ') : '(Tanpa Pemisah Kolom)'
    } | Values: ${result.effectiveValues.map(formatPivotMetricLabel).join(', ')}`
  ]);
  if (pivotSearchQuery && pivotSearchQuery.trim()) {
    aoa.push([`Filter Pencarian Baris Pivot`, pivotSearchQuery.trim()]);
  }
  aoa.push([]); // Blank separator row

  // Table Headers
  if (hasCols) {
    // Tier 1 Header: Merged Column Groups
    const tier1RowIdx = aoa.length;
    const tier1: Array<string | number | Date> = new Array(rowHeaderCols.length).fill('');
    tier1[0] = config.colFields.join(' / ');
    if (rowHeaderCols.length > 1) {
      merges.push({
        s: { r: tier1RowIdx, c: 0 },
        e: { r: tier1RowIdx, c: rowHeaderCols.length - 1 }
      });
    }

    let currentColCursor = rowHeaderCols.length;
    const singleDateColGroup = config.colFields.length === 1 && config.colFields[0] === 'TGL PO';
    for (const cg of result.colGroups) {
      const grpLabel = cg.labels.join(' / ');
      tier1.push(singleDateColGroup ? toExcelCellValue(grpLabel, true) : grpLabel);
      for (let v = 1; v < valCount; v++) tier1.push('');
      if (valCount > 1) {
        merges.push({
          s: { r: tier1RowIdx, c: currentColCursor },
          e: { r: tier1RowIdx, c: currentColCursor + valCount - 1 }
        });
      }
      currentColCursor += valCount;
    }

    tier1.push('Grand Total');
    for (let v = 1; v < valCount; v++) tier1.push('');
    if (valCount > 1) {
      merges.push({
        s: { r: tier1RowIdx, c: currentColCursor },
        e: { r: tier1RowIdx, c: currentColCursor + valCount - 1 }
      });
    }
    aoa.push(tier1);
  }

  // Tier 2 Header: Row Field Names + Metric Names
  const tier2: Array<string | number | Date> = [...rowHeaderCols];
  for (let c = 0; c < result.colGroups.length; c++) {
    for (const vc of result.effectiveValues) {
      tier2.push(formatPivotMetricLabel(vc));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      tier2.push(`Total ${formatPivotMetricLabel(vc)}`);
    }
  }
  aoa.push(tier2);

  const bodyStartRow = aoa.length;

  // Body Rows (respecting user's displayedPivotRows search & sort!)
  for (const rg of displayedPivotRows) {
    const rowArr: Array<string | number | Date> = rg.labels.map((lbl, idx) =>
      toExcelCellValue(lbl, Boolean(rowFieldIsDate[idx]))
    );
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        rowArr.push(roundNumeric(getPivotCellValue(result, rg.key, cg.key, vc.id)));
      }
    }
    if (hasCols) {
      for (const vc of result.effectiveValues) {
        rowArr.push(roundNumeric(getPivotRowTotal(result, rg.key, vc.id)));
      }
    }
    aoa.push(rowArr);
  }

  const bodyEndRow = aoa.length - 1;

  // If user searched/subsetted Pivot rows, include Subtotal of Displayed Rows first
  const isSearchFiltered = displayedPivotRows.length < result.rowGroups.length;
  if (isSearchFiltered && displayedPivotRows.length > 0) {
    const subRow: Array<string | number | Date> = rowHeaderCols.map((_, idx) =>
      idx === 0 ? `Subtotal Baris Ditampilkan (${displayedPivotRows.length} baris)` : ''
    );
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        let sumDisplayed = 0;
        for (const rg of displayedPivotRows) {
          sumDisplayed += getPivotCellValue(result, rg.key, cg.key, vc.id);
        }
        subRow.push(
          vc.agg === 'avg' && displayedPivotRows.length > 0
            ? roundNumeric(sumDisplayed / displayedPivotRows.length)
            : roundNumeric(sumDisplayed)
        );
      }
    }
    if (hasCols) {
      for (const vc of result.effectiveValues) {
        let sumDisplayedTotal = 0;
        for (const rg of displayedPivotRows) {
          sumDisplayedTotal += getPivotRowTotal(result, rg.key, vc.id);
        }
        subRow.push(
          vc.agg === 'avg' && displayedPivotRows.length > 0
            ? roundNumeric(sumDisplayedTotal / displayedPivotRows.length)
            : roundNumeric(sumDisplayedTotal)
        );
      }
    }
    aoa.push(subRow);
  }

  // Overall Grand Total Row
  const gtRow: Array<string | number | Date> = rowHeaderCols.map((_, idx) =>
    idx === 0 ? 'Grand Total' : ''
  );
  for (const cg of result.colGroups) {
    for (const vc of result.effectiveValues) {
      gtRow.push(roundNumeric(getPivotColTotal(result, cg.key, vc.id)));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      gtRow.push(roundNumeric(result.grandTotals[vc.id] || 0));
    }
  }
  aoa.push(gtRow);

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
  if (merges.length > 0) {
    ws['!merges'] = merges;
  }

  // Format native Excel Short Date (dd-mm-yyyy) on TGL PO row/column cells
  const dateRowColIndices: number[] = [];
  rowFieldIsDate.forEach((isD, idx) => {
    if (isD) dateRowColIndices.push(idx);
  });
  if (dateRowColIndices.length > 0 && bodyEndRow >= bodyStartRow) {
    applyShortDateNumberFormat(ws, dateRowColIndices, bodyStartRow, bodyEndRow);
  }
  if (hasCols && config.colFields.length === 1 && config.colFields[0] === 'TGL PO') {
    const tier1RowIdx = bodyStartRow - 2;
    const colHeaderDateCols: number[] = [];
    for (let i = 0; i < result.colGroups.length; i++) {
      colHeaderDateCols.push(rowHeaderCols.length + i * valCount);
    }
    applyShortDateNumberFormat(ws, colHeaderDateCols, tier1RowIdx, tier1RowIdx);
  }

  // Compute readable auto column widths
  const totalCols = tier2.length;
  const colWidths: XLSX.ColInfo[] = [];
  for (let c = 0; c < totalCols; c++) {
    let maxLen = String(tier2[c] || '').length;
    const sampleLimit = Math.min(aoa.length, 250);
    for (let r = 8; r < sampleLimit; r++) {
      const cellVal = aoa[r]?.[c];
      if (cellVal !== undefined && cellVal !== null) {
        const strLen =
          cellVal instanceof Date
            ? 12
            : typeof cellVal === 'number'
            ? cellVal.toLocaleString('id-ID').length + 2
            : String(cellVal).length;
        if (strLen > maxLen) maxLen = strLen;
      }
    }
    colWidths.push({ wch: Math.min(48, Math.max(12, maxLen + 3)) });
  }
  ws['!cols'] = colWidths;

  return ws;
}

function buildDetailWorksheet(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): { ws: XLSX.WorkSheet; exportedRows: number; wasTruncated: boolean } {
  const { dataset, config, displayedDetailLineIndices, selectedDetailColumns, detailSearchQuery } =
    ctx;
  const colsToExport =
    selectedDetailColumns.length > 0 ? selectedDetailColumns : dataset.headers;

  const colIndices = colsToExport.map((colName) => dataset.headers.indexOf(colName));
  const isColNumeric = colsToExport.map((colName) => numericColSet.has(colName));
  const isColDate = colsToExport.map((colName) => colName === 'TGL PO');

  const totalMatching = displayedDetailLineIndices.length;
  const rowsToWrite = Math.min(totalMatching, MAX_EXCEL_DETAIL_ROWS);
  const wasTruncated = totalMatching > MAX_EXCEL_DETAIL_ROWS;

  const aoa: Array<Array<string | number | Date>> = [];
  aoa.push(['REPORT DETAIL DATA CLOSING IDH - KOLOM TERPILIH']);
  aoa.push([`Waktu Unduh Report`, new Date().toLocaleString('id-ID')]);
  aoa.push([`Filter Aktif`, summarizeActiveFilters(config)]);
  if (detailSearchQuery && detailSearchQuery.trim()) {
    aoa.push([`Pencarian Detail`, detailSearchQuery.trim()]);
  }
  aoa.push([
    `Jumlah Baris & Kolom`,
    `${rowsToWrite.toLocaleString('id-ID')} baris${
      wasTruncated
        ? ` (dibatasi 100.000 baris pertama untuk format .xlsx dari total ${totalMatching.toLocaleString(
            'id-ID'
          )} baris; gunakan format CSV untuk 100% baris tanpa batas)`
        : ''
    } · ${colsToExport.length} kolom dipilih`
  ]);
  aoa.push([]);

  // Header row
  aoa.push(['No', ...colsToExport]);
  const detailStartRow = aoa.length;

  const totalHeadersLen = dataset.headers.length;
  for (let i = 0; i < rowsToWrite; i++) {
    const lineIdx = displayedDetailLineIndices[i];
    const cells = decodeClosingLine(dataset.compactLines[lineIdx], totalHeadersLen);
    const outRow: Array<string | number | Date> = [i + 1];

    for (let c = 0; c < colsToExport.length; c++) {
      const cIdx = colIndices[c];
      const rawVal = cIdx >= 0 ? cells[cIdx] || '' : '';
      if (isColDate[c] && rawVal !== '') {
        outRow.push(toExcelCellValue(rawVal, true));
      } else if (isColNumeric[c] && rawVal !== '') {
        const parsed = parsePivotNumber(rawVal);
        outRow.push(parsed !== null ? parsed : rawVal);
      } else {
        outRow.push(rawVal);
      }
    }
    aoa.push(outRow);
  }

  const ws = XLSX.utils.aoa_to_sheet(aoa, { cellDates: true });
  const detailDateColPositions: number[] = [];
  isColDate.forEach((isD, idx) => {
    if (isD) detailDateColPositions.push(idx + 1); // +1 for 'No' column
  });
  if (detailDateColPositions.length > 0 && rowsToWrite > 0) {
    applyShortDateNumberFormat(ws, detailDateColPositions, detailStartRow, detailStartRow + rowsToWrite - 1);
  }

  ws['!cols'] = [
    { wch: 8 },
    ...colsToExport.map((h) => ({ wch: Math.min(42, Math.max(14, h.length + 4)) }))
  ];

  return { ws, exportedRows: rowsToWrite, wasTruncated };
}

/**
 * 1. Download Report Closing Pivot as Native Excel (.xlsx)
 */
export function downloadClosingPivotExcel(ctx: ClosingReportContext): string {
  const wb = XLSX.utils.book_new();
  const wsPivot = buildPivotWorksheet(ctx);
  XLSX.utils.book_append_sheet(wb, wsPivot, 'Report Pivot Closing');

  const filename = `Report_Closing_IDH_Pivot_${formatTimestampForFilename()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return filename;
}

/**
 * 2. Download Complete Report Closing (2 Sheets: Pivot Summary + Filtered Selected Columns Detail) as Excel (.xlsx)
 */
export function downloadClosingFullWorkbookExcel(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): { filename: string; exportedDetailRows: number; wasTruncated: boolean } {
  const wb = XLSX.utils.book_new();
  const wsPivot = buildPivotWorksheet(ctx);
  XLSX.utils.book_append_sheet(wb, wsPivot, 'Summary Pivot Closing');

  const { ws: wsDetail, exportedRows, wasTruncated } = buildDetailWorksheet(ctx, numericColSet);
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Data Terpilih');

  const filename = `Report_Closing_IDH_Lengkap_${formatTimestampForFilename()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return { filename, exportedDetailRows: exportedRows, wasTruncated };
}

/**
 * 3. Download Filtered Detail Data (Selected Columns) as Excel (.xlsx)
 */
export function downloadClosingDetailExcel(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): { filename: string; exportedDetailRows: number; wasTruncated: boolean } {
  const wb = XLSX.utils.book_new();
  const { ws: wsDetail, exportedRows, wasTruncated } = buildDetailWorksheet(ctx, numericColSet);
  XLSX.utils.book_append_sheet(wb, wsDetail, 'Detail Data Closing');

  const filename = `Report_Closing_IDH_Detail_${formatTimestampForFilename()}.xlsx`;
  XLSX.writeFile(wb, filename);
  return { filename, exportedDetailRows: exportedRows, wasTruncated };
}

/**
 * 4. Download Report Closing Pivot as UTF-8 BOM CSV (.csv)
 */
export function downloadClosingPivotCsv(ctx: ClosingReportContext): string {
  const { dataset, config, result, displayedPivotRows, pivotSearchQuery } = ctx;
  const hasCols = config.colFields.length > 0;
  const rowHeaderCols = config.rowFields.length > 0 ? config.rowFields : ['Ringkasan'];

  const lines: string[] = [];
  lines.push(
    '\uFEFF' + ['REPORT CLOSING IDH - DELTA GROUP DENPASAR BALI'].map(escapeCsvCell).join(',')
  );
  lines.push(['Waktu Unduh Report', new Date().toLocaleString('id-ID')].map(escapeCsvCell).join(','));
  lines.push(
    [`File CSV Terakumulasi (${dataset.batches.length} file)`, summarizeBatches(dataset)]
      .map(escapeCsvCell)
      .join(',')
  );
  lines.push(
    [
      'Total Baris Terfilter',
      `${result.filteredRowCount} dari ${dataset.compactLines.length} baris`
    ]
      .map(escapeCsvCell)
      .join(',')
  );
  lines.push(['Filter Aktif', summarizeActiveFilters(config)].map(escapeCsvCell).join(','));
  if (pivotSearchQuery && pivotSearchQuery.trim()) {
    lines.push(['Pencarian Baris Pivot', pivotSearchQuery.trim()].map(escapeCsvCell).join(','));
  }
  lines.push('');

  const headerRow: string[] = [...rowHeaderCols];
  for (const cg of result.colGroups) {
    const colPrefix = hasCols ? cg.labels.join(' / ') : '';
    for (const vc of result.effectiveValues) {
      const metric = formatPivotMetricLabel(vc);
      headerRow.push(colPrefix ? `${colPrefix} - ${metric}` : metric);
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      headerRow.push(`Grand Total - ${formatPivotMetricLabel(vc)}`);
    }
  }
  lines.push(headerRow.map(escapeCsvCell).join(','));

  for (const rg of displayedPivotRows) {
    const rowCells: Array<string | number> = [...rg.labels];
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        rowCells.push(roundNumeric(getPivotCellValue(result, rg.key, cg.key, vc.id)));
      }
    }
    if (hasCols) {
      for (const vc of result.effectiveValues) {
        rowCells.push(roundNumeric(getPivotRowTotal(result, rg.key, vc.id)));
      }
    }
    lines.push(rowCells.map(escapeCsvCell).join(','));
  }

  const gtCells: Array<string | number> = rowHeaderCols.map((_, idx) =>
    idx === 0 ? 'Grand Total' : ''
  );
  for (const cg of result.colGroups) {
    for (const vc of result.effectiveValues) {
      gtCells.push(roundNumeric(getPivotColTotal(result, cg.key, vc.id)));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      gtCells.push(roundNumeric(result.grandTotals[vc.id] || 0));
    }
  }
  lines.push(gtCells.map(escapeCsvCell).join(','));

  const filename = `Report_Closing_IDH_Pivot_${formatTimestampForFilename()}.csv`;
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * 5. Download Unlimited Filtered Detail Data (Selected Columns) as Chunked Streaming CSV (.csv)
 * Handles 500,000 - 1,000,000+ rows without exceeding browser memory!
 */
export function downloadClosingDetailCsv(ctx: ClosingReportContext): string {
  const { dataset, displayedDetailLineIndices, selectedDetailColumns } = ctx;
  const colsToExport =
    selectedDetailColumns.length > 0 ? selectedDetailColumns : dataset.headers;
  const colIndices = colsToExport.map((colName) => dataset.headers.indexOf(colName));

  const blobParts: BlobPart[] = [
    '\uFEFF' + colsToExport.map(escapeCsvCell).join(',') + '\n'
  ];

  const batchLines: string[] = [];
  const totalHeadersLen = dataset.headers.length;

  for (let i = 0; i < displayedDetailLineIndices.length; i++) {
    const lineIdx = displayedDetailLineIndices[i];
    const cells = decodeClosingLine(dataset.compactLines[lineIdx], totalHeadersLen);
    const outCells = new Array<string>(colsToExport.length);

    for (let c = 0; c < colsToExport.length; c++) {
      const cIdx = colIndices[c];
      outCells[c] = escapeCsvCell(cIdx >= 0 ? cells[cIdx] || '' : '');
    }

    batchLines.push(outCells.join(','));
    if (batchLines.length >= 4000) {
      blobParts.push(batchLines.join('\n') + '\n');
      batchLines.length = 0;
    }
  }

  if (batchLines.length > 0) {
    blobParts.push(batchLines.join('\n'));
  }

  const filename = `Report_Closing_IDH_Detail_${formatTimestampForFilename()}.csv`;
  const blob = new Blob(blobParts, { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}
