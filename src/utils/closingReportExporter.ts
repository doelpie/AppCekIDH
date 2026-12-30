import type ExcelJS from 'exceljs';

async function loadExcelJs(): Promise<typeof ExcelJS> {
  const mod = await import('exceljs');
  return (mod.default || mod) as unknown as typeof ExcelJS;
}
import { ClosingDataset, PivotConfig } from '../types';
import {
  PivotGroupEntry,
  PivotResult,
  formatPivotMetricLabel,
  getPivotCellValue,
  getPivotColTotal,
  getPivotRowTotal,
  parsePivotNumber,
} from './pivotEngine';
import { decodeClosingLine } from './closingParser';
import { getTodayWitaIso, parseDMYToDateObj } from './dateUtils';
import {
  formatSafeCsvCell,
  isIdentifierColumnHeader,
  neutralizeSpreadsheetFormula,
  toSafeExcelCellValue,
} from './exportSafety';

export interface ClosingReportContext {
  dataset: ClosingDataset;
  config: PivotConfig;
  result: PivotResult;
  displayedPivotRows: PivotGroupEntry[];
  displayedDetailLineIndices: number[];
  selectedDetailColumns: string[];
  pivotSearchQuery?: string;
  detailSearchQuery?: string;
}

const MAX_EXCEL_DETAIL_ROWS = 100000;

function formatTimestampForFilename(): string {
  const now = new Date();
  const datePart = getTodayWitaIso(now);
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `${datePart}_${hh}${min}`;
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

function roundNumeric(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.abs(val - Math.round(val)) < 1e-6 ? Math.round(val) : Number(val.toFixed(2));
}

function safeDateOrTextCell(raw: string, isDateCol: boolean): Date | string {
  if (!raw) return '';
  if (isDateCol) {
    const d = parseDMYToDateObj(raw);
    if (d) return d;
  }
  return neutralizeSpreadsheetFormula(raw, { preserveNumericString: false });
}

function populatePivotWorksheet(wb: ExcelJS.Workbook, sheetName: string, ctx: ClosingReportContext): void {
  const ws = wb.addWorksheet(sheetName);
  const { dataset, config, result, displayedPivotRows, pivotSearchQuery } = ctx;
  const hasCols = config.colFields.length > 0;
  const rowHeaderCols = config.rowFields.length > 0 ? config.rowFields : ['Ringkasan'];
  const valCount = result.effectiveValues.length;
  const rowFieldIsDate = rowHeaderCols.map((h) => h === 'TGL PO');

  ws.addRow([toSafeExcelCellValue('REPORT CLOSING IDH - DELTA GROUP DENPASAR BALI', { isHeader: true })]);
  ws.addRow(['Waktu Unduh Report', new Date().toLocaleString('id-ID')]);
  ws.addRow([
    `File CSV Terakumulasi (${dataset.batches.length} file)`,
    toSafeExcelCellValue(summarizeBatches(dataset), { forceText: true }),
  ]);
  ws.addRow([
    'Total Data Terproses',
    `${result.filteredRowCount.toLocaleString('id-ID')} baris terfilter (dari ${dataset.compactLines.length.toLocaleString('id-ID')} total baris akumulasi)`,
  ]);
  ws.addRow(['Filter Aktif', toSafeExcelCellValue(summarizeActiveFilters(config), { forceText: true })]);
  ws.addRow([
    'Susunan Pivot',
    toSafeExcelCellValue(
      `Baris: ${rowHeaderCols.join(', ')} | Kolom: ${
        hasCols ? config.colFields.join(', ') : '(Tanpa Pemisah Kolom)'
      } | Values: ${result.effectiveValues.map(formatPivotMetricLabel).join(', ')}`,
      { forceText: true }
    ),
  ]);
  if (pivotSearchQuery && pivotSearchQuery.trim()) {
    ws.addRow(['Filter Pencarian Baris Pivot', toSafeExcelCellValue(pivotSearchQuery.trim(), { forceText: true })]);
  }
  ws.addRow([]);

  if (hasCols) {
    const tier1: Array<string | Date> = new Array(rowHeaderCols.length).fill('');
    tier1[0] = neutralizeSpreadsheetFormula(config.colFields.join(' / '));

    const singleDateColGroup = config.colFields.length === 1 && config.colFields[0] === 'TGL PO';
    for (const cg of result.colGroups) {
      const grpLabel = cg.labels.join(' / ');
      tier1.push(safeDateOrTextCell(grpLabel, singleDateColGroup));
      for (let v = 1; v < valCount; v++) tier1.push('');
    }
    tier1.push('Grand Total');
    for (let v = 1; v < valCount; v++) tier1.push('');

    const addedTier1 = ws.addRow(tier1);
    const tier1RowNum = addedTier1.number;
    if (rowHeaderCols.length > 1) {
      ws.mergeCells(tier1RowNum, 1, tier1RowNum, rowHeaderCols.length);
    }
    let cursor = rowHeaderCols.length + 1;
    for (let i = 0; i < result.colGroups.length; i++) {
      if (valCount > 1) {
        ws.mergeCells(tier1RowNum, cursor, tier1RowNum, cursor + valCount - 1);
      }
      if (singleDateColGroup) {
        addedTier1.getCell(cursor).numFmt = 'dd-mm-yyyy';
      }
      cursor += valCount;
    }
    if (valCount > 1) {
      ws.mergeCells(tier1RowNum, cursor, tier1RowNum, cursor + valCount - 1);
    }
    addedTier1.font = { bold: true };
  }

  const tier2: string[] = rowHeaderCols.map((h) => neutralizeSpreadsheetFormula(h));
  for (let c = 0; c < result.colGroups.length; c++) {
    for (const vc of result.effectiveValues) {
      tier2.push(neutralizeSpreadsheetFormula(formatPivotMetricLabel(vc)));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      tier2.push(neutralizeSpreadsheetFormula(`Total ${formatPivotMetricLabel(vc)}`));
    }
  }
  const tier2Row = ws.addRow(tier2);
  tier2Row.font = { bold: true };

  for (const rg of displayedPivotRows) {
    const rowArr: Array<string | number | Date> = rg.labels.map((lbl, idx) =>
      safeDateOrTextCell(lbl, Boolean(rowFieldIsDate[idx]))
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
    const added = ws.addRow(rowArr);
    rowFieldIsDate.forEach((isD, idx) => {
      if (isD && added.getCell(idx + 1).value instanceof Date) {
        added.getCell(idx + 1).numFmt = 'dd-mm-yyyy';
      }
    });
  }

  const isSearchFiltered = displayedPivotRows.length < result.rowGroups.length;
  if (isSearchFiltered && displayedPivotRows.length > 0) {
    const subRow: Array<string | number> = rowHeaderCols.map((_, idx) =>
      idx === 0 ? `Subtotal Baris Ditampilkan (${displayedPivotRows.length} baris)` : ''
    );
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        let sumDisplayed = 0;
        for (const rg of displayedPivotRows) {
          sumDisplayed += getPivotCellValue(result, rg.key, cg.key, vc.id);
        }
        subRow.push(
          vc.agg === 'avg'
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
          vc.agg === 'avg'
            ? roundNumeric(sumDisplayedTotal / displayedPivotRows.length)
            : roundNumeric(sumDisplayedTotal)
        );
      }
    }
    const sub = ws.addRow(subRow);
    sub.font = { bold: true };
  }

  const gtRow: Array<string | number> = rowHeaderCols.map((_, idx) =>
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
  const gt = ws.addRow(gtRow);
  gt.font = { bold: true };

  ws.columns.forEach((col, i) => {
    const headerLen = String(tier2[i] || '').length;
    col.width = Math.min(48, Math.max(14, headerLen + 4));
  });
}

function populateDetailWorksheet(
  wb: ExcelJS.Workbook,
  sheetName: string,
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): { exportedRows: number; wasTruncated: boolean } {
  const ws = wb.addWorksheet(sheetName);
  const { dataset, config, displayedDetailLineIndices, selectedDetailColumns, detailSearchQuery } =
    ctx;
  const colsToExport = selectedDetailColumns.length > 0 ? selectedDetailColumns : dataset.headers;
  const colIndices = colsToExport.map((colName) => dataset.headers.indexOf(colName));
  const isColIdentifier = colsToExport.map((colName) => isIdentifierColumnHeader(colName));
  const isColNumeric = colsToExport.map(
    (colName, idx) => !isColIdentifier[idx] && numericColSet.has(colName)
  );
  const isColDate = colsToExport.map((colName) => colName === 'TGL PO');

  const totalMatching = displayedDetailLineIndices.length;
  const rowsToWrite = Math.min(totalMatching, MAX_EXCEL_DETAIL_ROWS);
  const wasTruncated = totalMatching > MAX_EXCEL_DETAIL_ROWS;

  ws.addRow(['REPORT DETAIL DATA CLOSING IDH - KOLOM TERPILIH']);
  ws.addRow(['Waktu Unduh Report', new Date().toLocaleString('id-ID')]);
  ws.addRow(['Filter Aktif', toSafeExcelCellValue(summarizeActiveFilters(config), { forceText: true })]);
  if (detailSearchQuery && detailSearchQuery.trim()) {
    ws.addRow(['Pencarian Detail', toSafeExcelCellValue(detailSearchQuery.trim(), { forceText: true })]);
  }
  ws.addRow([
    'Jumlah Baris & Kolom',
    `${rowsToWrite.toLocaleString('id-ID')} baris${
      wasTruncated
        ? ` (dibatasi ${MAX_EXCEL_DETAIL_ROWS.toLocaleString('id-ID')} baris pertama untuk .xlsx dari total ${totalMatching.toLocaleString('id-ID')} baris; gunakan CSV untuk 100% baris)`
        : ''
    } · ${colsToExport.length} kolom dipilih`,
  ]);
  ws.addRow([]);

  const safeHeaders = ['No', ...colsToExport.map((h) => neutralizeSpreadsheetFormula(h))];
  const headerRow = ws.addRow(safeHeaders);
  headerRow.font = { bold: true };

  const totalHeadersLen = dataset.headers.length;
  for (let i = 0; i < rowsToWrite; i++) {
    const lineIdx = displayedDetailLineIndices[i];
    const cells = decodeClosingLine(dataset.compactLines[lineIdx], totalHeadersLen);
    const outRow: Array<string | number | Date> = [i + 1];

    for (let c = 0; c < colsToExport.length; c++) {
      const cIdx = colIndices[c];
      const rawVal = cIdx >= 0 ? cells[cIdx] || '' : '';
      if (isColDate[c] && rawVal !== '') {
        outRow.push(safeDateOrTextCell(rawVal, true));
      } else if (isColIdentifier[c]) {
        // Always keep IDs/POs/phones as explicit text so leading zeros are NEVER stripped!
        outRow.push(neutralizeSpreadsheetFormula(rawVal, { preserveNumericString: false }));
      } else if (isColNumeric[c] && rawVal !== '') {
        const parsed = parsePivotNumber(rawVal);
        outRow.push(
          parsed !== null ? parsed : neutralizeSpreadsheetFormula(rawVal, { preserveNumericString: false })
        );
      } else {
        outRow.push(neutralizeSpreadsheetFormula(rawVal, { preserveNumericString: false }));
      }
    }
    const added = ws.addRow(outRow);
    for (let c = 0; c < colsToExport.length; c++) {
      const cell = added.getCell(c + 2);
      if (isColDate[c] && cell.value instanceof Date) {
        cell.numFmt = 'dd-mm-yyyy';
      } else if (isColIdentifier[c]) {
        cell.numFmt = '@';
      }
    }
  }

  ws.columns = [
    { width: 8 },
    ...colsToExport.map((h) => ({ width: Math.min(42, Math.max(14, h.length + 4)) })),
  ];

  return { exportedRows: rowsToWrite, wasTruncated };
}

/**
 * Pure buffer builders (testable in Node without browser DOM!).
 */
export async function buildClosingPivotWorkbookBuffer(ctx: ClosingReportContext): Promise<ArrayBuffer> {
  const Excel = await loadExcelJs();
  const wb = new Excel.Workbook();
  populatePivotWorksheet(wb, 'Report Pivot Closing', ctx);
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

export async function buildClosingDetailWorkbookBuffer(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): Promise<{ buffer: ArrayBuffer; exportedRows: number; wasTruncated: boolean }> {
  const Excel = await loadExcelJs();
  const wb = new Excel.Workbook();
  const { exportedRows, wasTruncated } = populateDetailWorksheet(
    wb,
    'Detail Data Closing',
    ctx,
    numericColSet
  );
  const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  return { buffer, exportedRows, wasTruncated };
}

export async function buildClosingFullWorkbookBuffer(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): Promise<{ buffer: ArrayBuffer; exportedRows: number; wasTruncated: boolean }> {
  const Excel = await loadExcelJs();
  const wb = new Excel.Workbook();
  populatePivotWorksheet(wb, 'Summary Pivot Closing', ctx);
  const { exportedRows, wasTruncated } = populateDetailWorksheet(
    wb,
    'Detail Data Terpilih',
    ctx,
    numericColSet
  );
  const buffer = (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  return { buffer, exportedRows, wasTruncated };
}

export async function downloadClosingPivotExcel(ctx: ClosingReportContext): Promise<string> {
  const buffer = await buildClosingPivotWorkbookBuffer(ctx);
  const filename = `Report_Closing_IDH_Pivot_${formatTimestampForFilename()}.xlsx`;
  triggerBlobDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename
  );
  return filename;
}

export async function downloadClosingFullWorkbookExcel(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): Promise<{ filename: string; exportedDetailRows: number; wasTruncated: boolean }> {
  const { buffer, exportedRows, wasTruncated } = await buildClosingFullWorkbookBuffer(
    ctx,
    numericColSet
  );
  const filename = `Report_Closing_IDH_Lengkap_${formatTimestampForFilename()}.xlsx`;
  triggerBlobDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename
  );
  return { filename, exportedDetailRows: exportedRows, wasTruncated };
}

export async function downloadClosingDetailExcel(
  ctx: ClosingReportContext,
  numericColSet: Set<string>
): Promise<{ filename: string; exportedDetailRows: number; wasTruncated: boolean }> {
  const { buffer, exportedRows, wasTruncated } = await buildClosingDetailWorkbookBuffer(
    ctx,
    numericColSet
  );
  const filename = `Report_Closing_IDH_Detail_${formatTimestampForFilename()}.xlsx`;
  triggerBlobDownload(
    new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }),
    filename
  );
  return { filename, exportedDetailRows: exportedRows, wasTruncated };
}

export function buildClosingPivotCsvText(ctx: ClosingReportContext): string {
  const { dataset, config, result, displayedPivotRows, pivotSearchQuery } = ctx;
  const hasCols = config.colFields.length > 0;
  const rowHeaderCols = config.rowFields.length > 0 ? config.rowFields : ['Ringkasan'];

  const lines: string[] = [];
  lines.push(
    '\uFEFF' + formatSafeCsvCell('REPORT CLOSING IDH - DELTA GROUP DENPASAR BALI', { isHeader: true })
  );
  lines.push(
    [formatSafeCsvCell('Waktu Unduh Report'), formatSafeCsvCell(new Date().toLocaleString('id-ID'))].join(',')
  );
  lines.push(
    [
      formatSafeCsvCell(`File CSV Terakumulasi (${dataset.batches.length} file)`),
      formatSafeCsvCell(summarizeBatches(dataset)),
    ].join(',')
  );
  lines.push(
    [
      formatSafeCsvCell('Total Baris Terfilter'),
      formatSafeCsvCell(`${result.filteredRowCount} dari ${dataset.compactLines.length} baris`),
    ].join(',')
  );
  lines.push(
    [formatSafeCsvCell('Filter Aktif'), formatSafeCsvCell(summarizeActiveFilters(config))].join(',')
  );
  if (pivotSearchQuery && pivotSearchQuery.trim()) {
    lines.push(
      [formatSafeCsvCell('Pencarian Baris Pivot'), formatSafeCsvCell(pivotSearchQuery.trim())].join(',')
    );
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
  lines.push(headerRow.map((h) => formatSafeCsvCell(h, { isHeader: true })).join(','));

  for (const rg of displayedPivotRows) {
    const rowCells: string[] = rg.labels.map((l) => formatSafeCsvCell(l));
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        rowCells.push(formatSafeCsvCell(roundNumeric(getPivotCellValue(result, rg.key, cg.key, vc.id))));
      }
    }
    if (hasCols) {
      for (const vc of result.effectiveValues) {
        rowCells.push(formatSafeCsvCell(roundNumeric(getPivotRowTotal(result, rg.key, vc.id))));
      }
    }
    lines.push(rowCells.join(','));
  }

  const gtCells: string[] = rowHeaderCols.map((_, idx) =>
    formatSafeCsvCell(idx === 0 ? 'Grand Total' : '')
  );
  for (const cg of result.colGroups) {
    for (const vc of result.effectiveValues) {
      gtCells.push(formatSafeCsvCell(roundNumeric(getPivotColTotal(result, cg.key, vc.id))));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      gtCells.push(formatSafeCsvCell(roundNumeric(result.grandTotals[vc.id] || 0)));
    }
  }
  lines.push(gtCells.join(','));

  return lines.join('\n');
}

export function downloadClosingPivotCsv(ctx: ClosingReportContext): string {
  const filename = `Report_Closing_IDH_Pivot_${formatTimestampForFilename()}.csv`;
  const blob = new Blob([buildClosingPivotCsvText(ctx)], { type: 'text/csv;charset=utf-8;' });
  triggerBlobDownload(blob, filename);
  return filename;
}

export function downloadClosingDetailCsv(ctx: ClosingReportContext): string {
  const { dataset, displayedDetailLineIndices, selectedDetailColumns } = ctx;
  const colsToExport = selectedDetailColumns.length > 0 ? selectedDetailColumns : dataset.headers;
  const colIndices = colsToExport.map((colName) => dataset.headers.indexOf(colName));

  const blobParts: BlobPart[] = [
    '\uFEFF' + colsToExport.map((h) => formatSafeCsvCell(h, { isHeader: true })).join(',') + '\n',
  ];

  const batchLines: string[] = [];
  const totalHeadersLen = dataset.headers.length;

  for (let i = 0; i < displayedDetailLineIndices.length; i++) {
    const lineIdx = displayedDetailLineIndices[i];
    const cells = decodeClosingLine(dataset.compactLines[lineIdx], totalHeadersLen);
    const outCells = new Array<string>(colsToExport.length);

    for (let c = 0; c < colsToExport.length; c++) {
      const cIdx = colIndices[c];
      outCells[c] = formatSafeCsvCell(cIdx >= 0 ? cells[cIdx] || '' : '');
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
