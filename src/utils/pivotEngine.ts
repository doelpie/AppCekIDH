import { PivotAggregation, PivotConfig, PivotValueConfig } from '../types';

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
  /**
   * Indices into `dataset.compactLines` that passed all active Pivot Filters.
   * Takes ~4-8 bytes per row instead of cloning hundreds of thousands of row objects.
   */
  filteredLineIndices: number[];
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

  s = s.replace(/^(rp\.?|idr)\s*/i, '').replace(/\s+/g, '');
  let isNegative = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    isNegative = true;
    s = s.slice(1, -1);
  }
  if (s.endsWith('%')) {
    s = s.slice(0, -1);
  }

  if (!/^[+-]?[\d.,]+$/.test(s)) return null;

  const hasDot = s.includes('.');
  const hasComma = s.includes(',');

  let normalized = s;

  if (hasDot && hasComma) {
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastComma > lastDot) {
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = s.replace(/,/g, '');
    }
  } else if (hasDot) {
    const dotCount = (s.match(/\./g) || []).length;
    if (dotCount > 1) {
      normalized = s.replace(/\./g, '');
    } else {
      const parts = s.split('.');
      const intPart = parts[0].replace(/^[+-]/, '');
      const decPart = parts[1] || '';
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
 * Detects which columns are primarily numeric across sampled compactLines
 * so the UI suggests "Sum" by default for numeric columns and "Count" for text/ID columns.
 */
export function detectNumericColumns(headers: string[], compactLines: string[]): Set<string> {
  const numericSet = new Set<string>();
  if (compactLines.length === 0 || headers.length === 0) return numericSet;

  const sampleCount = Math.min(compactLines.length, 300);
  const step = Math.max(1, Math.floor(compactLines.length / sampleCount));
  const sampledRows: string[][] = [];

  for (let i = 0; i < compactLines.length && sampledRows.length < sampleCount; i += step) {
    sampledRows.push(compactLines[i].split('\t'));
  }

  for (let colIdx = 0; colIdx < headers.length; colIdx++) {
    const h = headers[colIdx];
    if (LIKELY_ID_COLUMN_PATTERN.test(h)) continue;

    let nonEmpty = 0;
    let numericHits = 0;

    for (let s = 0; s < sampledRows.length; s++) {
      const val = sampledRows[s][colIdx];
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
 * Extracts a single column's value from a compact tab-separated line without splitting the entire line
 * when scanning a single column across hundreds of thousands of rows!
 */
export function extractColumnFromCompactLine(line: string, targetColIndex: number): string {
  if (targetColIndex < 0 || !line) return '';
  let currentCol = 0;
  let startPos = 0;
  const len = line.length;

  while (currentCol < targetColIndex && startPos <= len) {
    const tabIdx = line.indexOf('\t', startPos);
    if (tabIdx === -1) {
      return '';
    }
    startPos = tabIdx + 1;
    currentCol++;
  }

  const endTab = line.indexOf('\t', startPos);
  return endTab === -1 ? line.slice(startPos) : line.slice(startPos, endTab);
}

/**
 * Returns sorted unique values for a given column across all compactLines (used for Filter checklists).
 */
export function getUniqueColumnValues(
  headers: string[],
  compactLines: string[],
  field: string
): string[] {
  const colIdx = headers.indexOf(field);
  if (colIdx < 0) return [];

  const set = new Set<string>();
  for (let i = 0; i < compactLines.length; i++) {
    const raw = extractColumnFromCompactLine(compactLines[i], colIdx).trim();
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
 * Computes an Excel-style Pivot Table directly over compact tab-separated lines
 * with O(1) integer column indexing and minimal memory allocation.
 */
export function computePivotTable(
  headers: string[],
  compactLines: string[],
  config: PivotConfig
): PivotResult {
  const startTime = performance.now();

  const headerToIndex = new Map<string, number>();
  for (let i = 0; i < headers.length; i++) {
    headerToIndex.set(headers[i], i);
  }

  // 1. Pre-resolve Filter column indices & allowed sets
  const activeFilters: Array<{ colIdx: number; allowed: Set<string> }> = [];
  for (const field of config.filterFields) {
    const selected = config.filterSelections[field];
    const colIdx = headerToIndex.get(field);
    if (colIdx !== undefined && Array.isArray(selected) && selected.length > 0) {
      activeFilters.push({ colIdx, allowed: new Set(selected) });
    }
  }

  // 2. Determine effective Values & their column indices
  const usedAutoCount = config.valueFields.length === 0;
  const effectiveValues: PivotValueConfig[] = usedAutoCount
    ? [{ id: '__auto_count', field: '__ROW__', agg: 'count' }]
    : config.valueFields;

  const valueColIndices = effectiveValues.map((vc) =>
    vc.field === '__ROW__' ? -1 : (headerToIndex.get(vc.field) ?? -2)
  );

  const rowColIndices = config.rowFields.map((rf) => headerToIndex.get(rf) ?? -1);
  const colColIndices = config.colFields.map((cf) => headerToIndex.get(cf) ?? -1);

  const hasRows = rowColIndices.length > 0;
  const hasCols = colColIndices.length > 0;

  const rowGroupMap = new Map<string, string[]>();
  const colGroupMap = new Map<string, string[]>();

  const cellBuckets = new Map<string, AccumulatorBucket>();
  const rowTotalBuckets = new Map<string, AccumulatorBucket>();
  const colTotalBuckets = new Map<string, AccumulatorBucket>();
  const grandTotalBuckets = new Map<string, AccumulatorBucket>();

  const filteredLineIndices: number[] = [];

  for (let lineIdx = 0; lineIdx < compactLines.length; lineIdx++) {
    const cells = compactLines[lineIdx].split('\t');

    // Check active filters first
    let passedFilter = true;
    for (let f = 0; f < activeFilters.length; f++) {
      const { colIdx, allowed } = activeFilters[f];
      const val = (cells[colIdx] || '').trim() || EMPTY_CELL_LABEL;
      if (!allowed.has(val)) {
        passedFilter = false;
        break;
      }
    }
    if (!passedFilter) continue;

    filteredLineIndices.push(lineIdx);

    // Resolve row key
    let rowKey = '__ALL_ROWS__';
    if (hasRows) {
      const rLabels = new Array<string>(rowColIndices.length);
      for (let r = 0; r < rowColIndices.length; r++) {
        const cIdx = rowColIndices[r];
        const v = cIdx >= 0 ? (cells[cIdx] || '').trim() : '';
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
      const cLabels = new Array<string>(colColIndices.length);
      for (let c = 0; c < colColIndices.length; c++) {
        const cIdx = colColIndices[c];
        const v = cIdx >= 0 ? (cells[cIdx] || '').trim() : '';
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
      const valColIdx = valueColIndices[vIdx];
      const rawVal = valColIdx === -1 ? '1' : valColIdx >= 0 ? cells[valColIdx] : '';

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

  // Ensure at least 1 default colGroup exists when filteredLineIndices is empty so headers still render cleanly
  if (colGroupMap.size === 0 && !hasCols) {
    colGroupMap.set('__ALL_COLS__', []);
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
    filteredRowCount: filteredLineIndices.length,
    filteredLineIndices,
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
