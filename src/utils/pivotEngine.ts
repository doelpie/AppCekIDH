import { ClosingRow, PivotAggregation, PivotConfig, PivotValueConfig } from '../types';

export const EMPTY_CELL_LABEL = '(Kosong)';
const KEY_SEP = '\u001f';
const CELL_SEP = '\u001e';
const MAX_COL_GROUPS = 150;

export interface PivotGroupEntry {
  key: string;
  labels: string[];
}

export interface PivotResult {
  filteredRowCount: number;
  filteredRows: ClosingRow[];
  rowGroups: PivotGroupEntry[];
  colGroups: PivotGroupEntry[];
  truncatedColGroupCount: number;
  effectiveValues: PivotValueConfig[];
  usedAutoCount: boolean;
  cellValues: Record<string, number>;
  rowTotals: Record<string, number>;
  colTotals: Record<string, number>;
  grandTotals: Record<string, number>;
  computeTimeMs: number;
}

/**
 * Parses Indonesian/international numeric strings (e.g. "150000", "150.000", "150,000.50", "Rp 25.000").
 */
export function parsePivotNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  let s = raw.trim();
  if (!s || s === '-') return null;

  // Strip currency prefix & spaces
  s = s.replace(/^(rp\.?|idr)\s*/i, '').replace(/\s+/g, '');
  // Handle accounting negatives like (12500)
  let isNegative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    isNegative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith('%')) {
    s = s.slice(0, -1);
  }

  // Must only contain digits, leading +/-, dots, and commas
  if (!/^[+-]?[\d.,]+$/.test(s)) return null;

  const hasDot = s.includes('.');
  const hasComma = s.includes(',');

  let normalized = s;

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Indonesian/EU format: 1.250.000,50
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else {
      // US format: 1,250,000.50
      normalized = s.replace(/,/g, '');
    }
  } else if (hasDot) {
    const dotCount = (s.match(/\./g) || []).length;
    if (dotCount > 1) {
      // Multiple dots = thousands separator (e.g. 1.250.000)
      normalized = s.replace(/\./g, '');
    } else {
      const parts = s.split('.');
      const intPart = parts[0].replace(/^[+-]/, '');
      const decPart = parts[1] || '';
      // If exactly 3 digits after dot and integer part is non-zero (e.g., 15.000), treat as thousands
      if (decPart.length === 3 && intPart.length >= 1 && intPart !== '0') {
        normalized = s.replace(/\./g, '');
      }
    }
  } else if (hasComma) {
    const commaCount = (s.match(/,/g) || []).length;
    if (commaCount > 1) {
      normalized = s.replace(/,/g, '');
    } else {
      const parts = s.split(',');
      const intPart = parts[0].replace(/^[+-]/, '');
      const decPart = parts[1] || '';
      if (decPart.length === 3 && intPart.length >= 1 && intPart !== '0') {
        normalized = s.replace(/,/g, '');
      } else {
        normalized = s.replace(',', '.');
      }
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  return isNegative ? -Math.abs(num) : num;
}

const LIKELY_ID_COLUMN_PATTERN =
  /(^id$|\bid\b|po\b|hp\b|telepon|telp|phone|kode|code|nomor|no\.|tanggal|tgl|waktu|date|zip|pos)/i;

/**
 * Detects which columns are primarily numeric (excluding ID/phone/date columns)
 * so the UI can suggest "Sum" by default for numeric columns and "Count" for text/ID columns.
 */
export function detectNumericColumns(headers: string[], rows: ClosingRow[]): Set<string> {
  const numericSet = new Set<string>();
  if (rows.length === 0) return numericSet;

  const sampleLimit = Math.min(rows.length, 300);

  for (const h of headers) {
    if (LIKELY_ID_COLUMN_PATTERN.test(h)) continue;

    let nonEmpty = 0;
    let numericHits = 0;

    for (let i = 0; i < sampleLimit; i++) {
      const val = rows[i][h];
      if (!val || !val.trim() || val.trim() === '-') continue;
      nonEmpty++;
      if (parsePivotNumber(val) !== null) {
        numericHits++;
      }
    }

    if (nonEmpty > 0 && numericHits / nonEmpty >= 0.85) {
      numericSet.add(h);
    }
  }

  return numericSet;
}

/**
 * Returns sorted unique values for a given column (used for Excel-like Filter checklists).
 */
export function getUniqueColumnValues(rows: ClosingRow[], field: string): string[] {
  const set = new Set<string>();
  for (let i = 0; i < rows.length; i++) {
    const raw = (rows[i][field] || '').trim();
    set.add(raw === '' ? EMPTY_CELL_LABEL : raw);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'id-ID', { numeric: true }));
}

export function getAggregationLabel(agg: PivotAggregation): string {
  switch (agg) {
    case 'sum':
      return 'Sum';
    case 'count':
      return 'Count';
    case 'count_distinct':
      return 'Count Unik';
    case 'avg':
      return 'Average';
    default:
      return 'Count';
  }
}

export function formatPivotMetricLabel(v: PivotValueConfig): string {
  if (v.field === '__ROW__') {
    return 'Count of Baris';
  }
  return `${getAggregationLabel(v.agg)} of ${v.field}`;
}

export function formatPivotNumber(val: number | undefined, agg: PivotAggregation): string {
  if (val === undefined || val === null || Number.isNaN(val)) return '0';
  if (agg === 'count' || agg === 'count_distinct') {
    return Math.round(val).toLocaleString('id-ID');
  }
  const isInt = Math.abs(val - Math.round(val)) < 1e-6;
  return val.toLocaleString('id-ID', {
    minimumFractionDigits: isInt ? 0 : 2,
    maximumFractionDigits: 2
  });
}

interface AccumulatorBucket {
  sum: number;
  count: number;
  numericCount: number;
  distinct?: Set<string>;
}

function createBucket(needsDistinct: boolean): AccumulatorBucket {
  return {
    sum: 0,
    count: 0,
    numericCount: 0,
    distinct: needsDistinct ? new Set<string>() : undefined
  };
}

function updateBucket(
  bucket: AccumulatorBucket,
  rawVal: string | undefined,
  valConfig: PivotValueConfig
) {
  if (valConfig.field === '__ROW__') {
    bucket.count += 1;
    return;
  }

  const trimmed = (rawVal || '').trim();
  if (valConfig.agg === 'count') {
    if (trimmed !== '') {
      bucket.count += 1;
    }
    return;
  }

  if (valConfig.agg === 'count_distinct') {
    if (trimmed !== '' && bucket.distinct) {
      bucket.distinct.add(trimmed);
    }
    return;
  }

  // sum or avg
  const parsed = parsePivotNumber(trimmed);
  if (parsed !== null) {
    bucket.sum += parsed;
    bucket.numericCount += 1;
  }
}

function finalizeBucket(bucket: AccumulatorBucket | undefined, agg: PivotAggregation): number {
  if (!bucket) return 0;
  if (agg === 'sum') return bucket.sum;
  if (agg === 'count') return bucket.count;
  if (agg === 'count_distinct') return bucket.distinct ? bucket.distinct.size : 0;
  if (agg === 'avg') return bucket.numericCount > 0 ? bucket.sum / bucket.numericCount : 0;
  return 0;
}

/**
 * Computes an Excel-style Pivot Table over ClosingRow[] according to PivotConfig.
 */
export function computePivotTable(rows: ClosingRow[], config: PivotConfig): PivotResult {
  const startTime = performance.now();

  // 1. Apply active Filter fields
  const activeFilterSets: Array<{ field: string; allowed: Set<string> }> = [];
  for (const field of config.filterFields) {
    const selected = config.filterSelections[field];
    if (Array.isArray(selected) && selected.length > 0) {
      activeFilterSets.push({ field, allowed: new Set(selected) });
    }
  }

  const filteredRows: ClosingRow[] =
    activeFilterSets.length === 0
      ? rows
      : rows.filter((row) => {
          for (let f = 0; f < activeFilterSets.length; f++) {
            const { field, allowed } = activeFilterSets[f];
            const val = (row[field] || '').trim() || EMPTY_CELL_LABEL;
            if (!allowed.has(val)) return false;
          }
          return true;
        });

  // 2. Determine effective Values
  const usedAutoCount = config.valueFields.length === 0;
  const effectiveValues: PivotValueConfig[] = usedAutoCount
    ? [{ id: '__auto_count', field: '__ROW__', agg: 'count' }]
    : config.valueFields;

  const hasRows = config.rowFields.length > 0;
  const hasCols = config.colFields.length > 0;

  const rowGroupMap = new Map<string, string[]>();
  const colGroupMap = new Map<string, string[]>();

  const cellBuckets = new Map<string, AccumulatorBucket>();
  const rowTotalBuckets = new Map<string, AccumulatorBucket>();
  const colTotalBuckets = new Map<string, AccumulatorBucket>();
  const grandTotalBuckets = new Map<string, AccumulatorBucket>();

  for (let i = 0; i < filteredRows.length; i++) {
    const row = filteredRows[i];

    // Resolve row key
    let rowKey = '__ALL_ROWS__';
    if (hasRows) {
      const rLabels = new Array<string>(config.rowFields.length);
      for (let r = 0; r < config.rowFields.length; r++) {
        const v = (row[config.rowFields[r]] || '').trim();
        rLabels[r] = v === '' ? EMPTY_CELL_LABEL : v;
      }
      rowKey = rLabels.join(KEY_SEP);
      if (!rowGroupMap.has(rowKey)) {
        rowGroupMap.set(rowKey, rLabels);
      }
    } else if (!rowGroupMap.has(rowKey)) {
      rowGroupMap.set(rowKey, ['Total']);
    }

    // Resolve column key
    let colKey = '__ALL_COLS__';
    if (hasCols) {
      const cLabels = new Array<string>(config.colFields.length);
      for (let c = 0; c < config.colFields.length; c++) {
        const v = (row[config.colFields[c]] || '').trim();
        cLabels[c] = v === '' ? EMPTY_CELL_LABEL : v;
      }
      colKey = cLabels.join(KEY_SEP);
      if (!colGroupMap.has(colKey)) {
        colGroupMap.set(colKey, cLabels);
      }
    } else if (!colGroupMap.has(colKey)) {
      colGroupMap.set(colKey, []);
    }

    // Accumulate each Value metric
    for (let vIdx = 0; vIdx < effectiveValues.length; vIdx++) {
      const vc = effectiveValues[vIdx];
      const needsDistinct = vc.agg === 'count_distinct';
      const rawVal = vc.field === '__ROW__' ? '1' : row[vc.field];

      const cellKey = `${rowKey}${CELL_SEP}${colKey}${CELL_SEP}${vc.id}`;
      let cBucket = cellBuckets.get(cellKey);
      if (!cBucket) {
        cBucket = createBucket(needsDistinct);
        cellBuckets.set(cellKey, cBucket);
      }
      updateBucket(cBucket, rawVal, vc);

      const rtKey = `${rowKey}${CELL_SEP}${vc.id}`;
      let rtBucket = rowTotalBuckets.get(rtKey);
      if (!rtBucket) {
        rtBucket = createBucket(needsDistinct);
        rowTotalBuckets.set(rtKey, rtBucket);
      }
      updateBucket(rtBucket, rawVal, vc);

      const ctKey = `${colKey}${CELL_SEP}${vc.id}`;
      let ctBucket = colTotalBuckets.get(ctKey);
      if (!ctBucket) {
        ctBucket = createBucket(needsDistinct);
        colTotalBuckets.set(ctKey, ctBucket);
      }
      updateBucket(ctBucket, rawVal, vc);

      let gtBucket = grandTotalBuckets.get(vc.id);
      if (!gtBucket) {
        gtBucket = createBucket(needsDistinct);
        grandTotalBuckets.set(vc.id, gtBucket);
      }
      updateBucket(gtBucket, rawVal, vc);
    }
  }

  // 3. Sort row groups & column groups naturally
  const sortGroupEntries = (map: Map<string, string[]>): PivotGroupEntry[] => {
    return Array.from(map.entries())
      .map(([key, labels]) => ({ key, labels }))
      .sort((a, b) => {
        const len = Math.min(a.labels.length, b.labels.length);
        for (let i = 0; i < len; i++) {
          const cmp = a.labels[i].localeCompare(b.labels[i], 'id-ID', { numeric: true });
          if (cmp !== 0) return cmp;
        }
        return a.labels.length - b.labels.length;
      });
  };

  const rowGroups = sortGroupEntries(rowGroupMap);
  const allColGroups = sortGroupEntries(colGroupMap);
  const truncatedColGroupCount = Math.max(0, allColGroups.length - MAX_COL_GROUPS);
  const colGroups = allColGroups.slice(0, MAX_COL_GROUPS);

  // 4. Finalize numeric outputs
  const cellValues: Record<string, number> = {};
  const rowTotals: Record<string, number> = {};
  const colTotals: Record<string, number> = {};
  const grandTotals: Record<string, number> = {};

  for (const vc of effectiveValues) {
    grandTotals[vc.id] = finalizeBucket(grandTotalBuckets.get(vc.id), vc.agg);

    for (const rg of rowGroups) {
      const rtKey = `${rg.key}${CELL_SEP}${vc.id}`;
      rowTotals[rtKey] = finalizeBucket(rowTotalBuckets.get(rtKey), vc.agg);
    }

    for (const cg of colGroups) {
      const ctKey = `${cg.key}${CELL_SEP}${vc.id}`;
      colTotals[ctKey] = finalizeBucket(colTotalBuckets.get(ctKey), vc.agg);

      for (const rg of rowGroups) {
        const cellKey = `${rg.key}${CELL_SEP}${cg.key}${CELL_SEP}${vc.id}`;
        const bucket = cellBuckets.get(cellKey);
        if (bucket) {
          cellValues[cellKey] = finalizeBucket(bucket, vc.agg);
        }
      }
    }
  }

  return {
    filteredRowCount: filteredRows.length,
    filteredRows,
    rowGroups,
    colGroups,
    truncatedColGroupCount,
    effectiveValues,
    usedAutoCount,
    cellValues,
    rowTotals,
    colTotals,
    grandTotals,
    computeTimeMs: Math.max(1, Math.round(performance.now() - startTime))
  };
}

export function getPivotCellValue(
  result: PivotResult,
  rowKey: string,
  colKey: string,
  valId: string
): number {
  return result.cellValues[`${rowKey}${CELL_SEP}${colKey}${CELL_SEP}${valId}`] || 0;
}

export function getPivotRowTotal(result: PivotResult, rowKey: string, valId: string): number {
  return result.rowTotals[`${rowKey}${CELL_SEP}${valId}`] || 0;
}

export function getPivotColTotal(result: PivotResult, colKey: string, valId: string): number {
  return result.colTotals[`${colKey}${CELL_SEP}${valId}`] || 0;
}

function escapeCsvCell(val: string | number): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildPivotCsvBlob(result: PivotResult, config: PivotConfig): Blob {
  const hasCols = config.colFields.length > 0;
  const rowHeaderCols = config.rowFields.length > 0 ? config.rowFields : ['Ringkasan'];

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

  const lines: string[] = ['\uFEFF' + headerRow.map(escapeCsvCell).join(',')];

  for (const rg of result.rowGroups) {
    const rowCells: Array<string | number> = [...rg.labels];
    for (const cg of result.colGroups) {
      for (const vc of result.effectiveValues) {
        rowCells.push(getPivotCellValue(result, rg.key, cg.key, vc.id));
      }
    }
    if (hasCols) {
      for (const vc of result.effectiveValues) {
        rowCells.push(getPivotRowTotal(result, rg.key, vc.id));
      }
    }
    lines.push(rowCells.map(escapeCsvCell).join(','));
  }

  // Grand total row
  const gtCells: Array<string | number> = rowHeaderCols.map((_, idx) =>
    idx === 0 ? 'Grand Total' : ''
  );
  for (const cg of result.colGroups) {
    for (const vc of result.effectiveValues) {
      gtCells.push(getPivotColTotal(result, cg.key, vc.id));
    }
  }
  if (hasCols) {
    for (const vc of result.effectiveValues) {
      gtCells.push(result.grandTotals[vc.id] || 0);
    }
  }
  lines.push(gtCells.map(escapeCsvCell).join(','));

  return new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
}

export function buildRawClosingCsvBlob(headers: string[], rows: ClosingRow[]): Blob {
  const chunks: string[] = ['\uFEFF' + headers.map(escapeCsvCell).join(',') + '\n'];
  const batchLines: string[] = [];

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const line = headers.map((h) => escapeCsvCell(row[h] ?? '')).join(',');
    batchLines.push(line);
    if (batchLines.length >= 2000) {
      chunks.push(batchLines.join('\n') + '\n');
      batchLines.length = 0;
    }
  }

  if (batchLines.length > 0) {
    chunks.push(batchLines.join('\n'));
  }

  return new Blob(chunks, { type: 'text/csv;charset=utf-8;' });
}
