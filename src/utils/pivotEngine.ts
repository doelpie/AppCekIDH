import { PivotAggregation, PivotConfig, PivotValueConfig } from '../types';
import { compareSmartValues } from './dateUtils';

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
   * Indices into `dataset.compactLines` that passed all active Pivot Filters
   * (across Filters, Rows, and Columns).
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

// WeakMap cache so opening any Filter/Row/Column dropdown is instant (0ms) after first scan
const uniqueValuesCache = new WeakMap<string[], Map<string, string[]>>();

/**
 * Fast-path numeric parser for standard numbers (e.g. "150000", "25.5", "-40")
 * with full fallback for Indonesian/international formatted strings ("150.000", "150,000.50", "Rp 25.000").
 */
export function parsePivotNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const s0 = raw.trim();
  const len = s0.length;
  if (len === 0 || (len === 1 && s0.charCodeAt(0) === 45)) return null;

  // Ultra-fast charCode path for plain integer/decimal numbers without commas or currency prefixes
  let simpleDots = 0;
  let simpleDotPos = -1;
  let isSimple = true;
  let startIdx = 0;
  const c0 = s0.charCodeAt(0);
  if (c0 === 43 || c0 === 45) startIdx = 1;
  if (startIdx >= len) return null;

  for (let i = startIdx; i < len; i++) {
    const ch = s0.charCodeAt(i);
    if (ch >= 48 && ch <= 57) continue;
    if (ch === 46) {
      simpleDots++;
      simpleDotPos = i;
      if (simpleDots > 1) {
        isSimple = false;
        break;
      }
      continue;
    }
    isSimple = false;
    break;
  }

  if (isSimple) {
    if (simpleDots === 0) {
      const n = Number(s0);
      return Number.isFinite(n) ? n : null;
    }
    // Single dot: treat as Indonesian thousands separator if 3 digits after dot and integer part != "0"
    const decLen = len - 1 - simpleDotPos;
    const intLen = simpleDotPos - startIdx;
    if (decLen === 3 && intLen >= 1 && !(intLen === 1 && s0.charCodeAt(startIdx) === 48)) {
      const n = Number(s0.slice(0, simpleDotPos) + s0.slice(simpleDotPos + 1));
      return Number.isFinite(n) ? n : null;
    }
    const n = Number(s0);
    return Number.isFinite(n) ? n : null;
  }

  // Fallback for formatted strings: "Rp 25.000", "150,000.50", "(12.500)", "10%"
  let s = s0.replace(/^(rp\.?|idr)\s*/i, '').replace(/\s+/g, '');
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
 * so the UI suggests "Sum" by default for numeric columns and "Count" for text/ID/Date columns.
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
 * Extracts a single column's value from a compact tab-separated line without splitting the entire line.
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
 * Returns sorted unique values for a given column across all compactLines (cached per compactLines reference).
 * Sorts dd-mm-yyyy dates chronologically and all other values naturally.
 */
export function getUniqueColumnValues(
  headers: string[],
  compactLines: string[],
  field: string
): string[] {
  const colIdx = headers.indexOf(field);
  if (colIdx < 0) return [];

  let fieldCache = uniqueValuesCache.get(compactLines);
  if (fieldCache) {
    const cached = fieldCache.get(field);
    if (cached) return cached;
  } else {
    fieldCache = new Map<string, string[]>();
    uniqueValuesCache.set(compactLines, fieldCache);
  }

  const set = new Set<string>();
  const total = compactLines.length;
  for (let i = 0; i < total; i++) {
    const raw = extractColumnFromCompactLine(compactLines[i], colIdx).trim();
    set.add(raw === '' ? EMPTY_CELL_LABEL : raw);
  }
  const sorted = Array.from(set).sort(compareSmartValues);
  fieldCache.set(field, sorted);
  return sorted;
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

  const trimmed = rawVal ? rawVal.trim() : '';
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
 * Computes an Excel-style Pivot Table directly over compact tab-separated lines:
 * - Applies filters across Filters, Rows, AND Columns
 * - Extracts ONLY the columns needed by the current Pivot config (no full-line split('\t')!)
 * - Rolls up Row Totals, Column Totals, and Grand Totals after the main loop for 4x faster speed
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

  // 1. Pre-resolve active filters across ALL zones: Filters + Rows + Columns + any active filterSelections
  const filterCandidateFields = new Set<string>([
    ...config.filterFields,
    ...config.rowFields,
    ...config.colFields,
    ...Object.keys(config.filterSelections || {})
  ]);

  const activeFilters: Array<{ colIdx: number; allowed: Set<string> }> = [];
  for (const field of filterCandidateFields) {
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

  // Build compact extraction plan: ONLY slice the columns actually used by this Pivot!
  const neededSet = new Set<number>();
  for (let i = 0; i < activeFilters.length; i++) neededSet.add(activeFilters[i].colIdx);
  for (let i = 0; i < rowColIndices.length; i++) if (rowColIndices[i] >= 0) neededSet.add(rowColIndices[i]);
  for (let i = 0; i < colColIndices.length; i++) if (colColIndices[i] >= 0) neededSet.add(colColIndices[i]);
  for (let i = 0; i < valueColIndices.length; i++) if (valueColIndices[i] >= 0) neededSet.add(valueColIndices[i]);

  const sortedNeededCols = Array.from(neededSet).sort((a, b) => a - b);
  const neededCount = sortedNeededCols.length;
  const maxNeededCol = neededCount > 0 ? sortedNeededCols[neededCount - 1] : -1;

  // Map original colIdx -> compact slot in extractedVals[]
  const colToSlot = new Int32Array(Math.max(1, maxNeededCol + 1)).fill(-1);
  for (let s = 0; s < neededCount; s++) {
    colToSlot[sortedNeededCols[s]] = s;
  }

  const filterSlots = activeFilters.map((af) => ({
    slot: colToSlot[af.colIdx],
    allowed: af.allowed
  }));
  const rowSlots = rowColIndices.map((ci) => (ci >= 0 ? colToSlot[ci] : -1));
  const colSlots = colColIndices.map((ci) => (ci >= 0 ? colToSlot[ci] : -1));
  const valSlots = valueColIndices.map((ci) => (ci >= 0 ? colToSlot[ci] : ci));

  const extractedVals = new Array<string>(neededCount);

  const rowGroupMap = new Map<string, string[]>();
  const colGroupMap = new Map<string, string[]>();

  const cellBuckets = new Map<string, AccumulatorBucket>();
  // Only needed during the hot loop when a metric uses `count_distinct`
  const distinctRowTotalBuckets = new Map<string, AccumulatorBucket>();
  const distinctColTotalBuckets = new Map<string, AccumulatorBucket>();
  const distinctGrandTotalBuckets = new Map<string, AccumulatorBucket>();

  const filteredLineIndices: number[] = [];
  const totalLines = compactLines.length;
  const numFilters = filterSlots.length;
  const numVals = effectiveValues.length;
  const numRows = rowSlots.length;
  const numCols = colSlots.length;

  for (let lineIdx = 0; lineIdx < totalLines; lineIdx++) {
    const line = compactLines[lineIdx];

    // Fast single-pass selective column extraction (stops immediately at maxNeededCol!)
    if (neededCount > 0) {
      let curCol = 0;
      let startPos = 0;
      let nextNeedIdx = 0;
      let targetCol = sortedNeededCols[0];

      while (nextNeedIdx < neededCount) {
        const tabIdx = line.indexOf('\t', startPos);
        if (curCol === targetCol) {
          extractedVals[nextNeedIdx] =
            tabIdx === -1 ? line.slice(startPos) : line.slice(startPos, tabIdx);
          nextNeedIdx++;
          if (nextNeedIdx >= neededCount) break;
          targetCol = sortedNeededCols[nextNeedIdx];
        }
        if (tabIdx === -1) {
          while (nextNeedIdx < neededCount) {
            extractedVals[nextNeedIdx++] = '';
          }
          break;
        }
        startPos = tabIdx + 1;
        curCol++;
      }
    }

    // Check active filters (Filters + Rows + Columns)
    if (numFilters > 0) {
      let passedFilter = true;
      for (let f = 0; f < numFilters; f++) {
        const fs = filterSlots[f];
        const raw = extractedVals[fs.slot];
        const val = raw ? raw.trim() || EMPTY_CELL_LABEL : EMPTY_CELL_LABEL;
        if (!fs.allowed.has(val)) {
          passedFilter = false;
          break;
        }
      }
      if (!passedFilter) continue;
    }

    filteredLineIndices.push(lineIdx);

    // Resolve row key
    let rowKey = '__ALL_ROWS__';
    if (hasRows) {
      if (numRows === 1) {
        const s0 = rowSlots[0];
        const v = s0 >= 0 ? (extractedVals[s0] || '').trim() : '';
        rowKey = v === '' ? EMPTY_CELL_LABEL : v;
        if (!rowGroupMap.has(rowKey)) {
          rowGroupMap.set(rowKey, [rowKey]);
        }
      } else {
        const rLabels = new Array<string>(numRows);
        for (let r = 0; r < numRows; r++) {
          const sl = rowSlots[r];
          const v = sl >= 0 ? (extractedVals[sl] || '').trim() : '';
          rLabels[r] = v === '' ? EMPTY_CELL_LABEL : v;
        }
        rowKey = rLabels.join(KEY_SEP);
        if (!rowGroupMap.has(rowKey)) {
          rowGroupMap.set(rowKey, rLabels);
        }
      }
    } else if (!rowGroupMap.has(rowKey)) {
      rowGroupMap.set(rowKey, ['Total']);
    }

    // Resolve column key
    let colKey = '__ALL_COLS__';
    if (hasCols) {
      if (numCols === 1) {
        const s0 = colSlots[0];
        const v = s0 >= 0 ? (extractedVals[s0] || '').trim() : '';
        colKey = v === '' ? EMPTY_CELL_LABEL : v;
        if (!colGroupMap.has(colKey)) {
          colGroupMap.set(colKey, [colKey]);
        }
      } else {
        const cLabels = new Array<string>(numCols);
        for (let c = 0; c < numCols; c++) {
          const sl = colSlots[c];
          const v = sl >= 0 ? (extractedVals[sl] || '').trim() : '';
          cLabels[c] = v === '' ? EMPTY_CELL_LABEL : v;
        }
        colKey = cLabels.join(KEY_SEP);
        if (!colGroupMap.has(colKey)) {
          colGroupMap.set(colKey, cLabels);
        }
      }
    } else if (!colGroupMap.has(colKey)) {
      colGroupMap.set(colKey, []);
    }

    // Accumulate ONLY the cell bucket inside the hot loop (1 Map lookup instead of 4!)
    for (let vIdx = 0; vIdx < numVals; vIdx++) {
      const vc = effectiveValues[vIdx];
      const needsDistinct = vc.agg === 'count_distinct';
      const valSlot = valSlots[vIdx];
      const rawVal = valSlot === -1 ? '1' : valSlot >= 0 ? extractedVals[valSlot] : '';

      const cellKey = `${rowKey}${CELL_SEP}${colKey}${CELL_SEP}${vc.id}`;
      let cBucket = cellBuckets.get(cellKey);
      if (!cBucket) {
        cBucket = createBucket(needsDistinct);
        cellBuckets.set(cellKey, cBucket);
      }
      updateBucket(cBucket, rawVal, vc);

      // Distinct counts are non-additive across cells, so maintain union buckets only for count_distinct
      if (needsDistinct) {
        const rtKey = `${rowKey}${CELL_SEP}${vc.id}`;
        let rtBucket = distinctRowTotalBuckets.get(rtKey);
        if (!rtBucket) {
          rtBucket = createBucket(true);
          distinctRowTotalBuckets.set(rtKey, rtBucket);
        }
        updateBucket(rtBucket, rawVal, vc);

        const ctKey = `${colKey}${CELL_SEP}${vc.id}`;
        let ctBucket = distinctColTotalBuckets.get(ctKey);
        if (!ctBucket) {
          ctBucket = createBucket(true);
          distinctColTotalBuckets.set(ctKey, ctBucket);
        }
        updateBucket(ctBucket, rawVal, vc);

        let gtBucket = distinctGrandTotalBuckets.get(vc.id);
        if (!gtBucket) {
          gtBucket = createBucket(true);
          distinctGrandTotalBuckets.set(vc.id, gtBucket);
        }
        updateBucket(gtBucket, rawVal, vc);
      }
    }
  }

  // Ensure at least 1 default colGroup exists when filteredLineIndices is empty so headers render cleanly
  if (colGroupMap.size === 0 && !hasCols) {
    colGroupMap.set('__ALL_COLS__', []);
  }

  // 3. Sort row groups & column groups smartly (chronologically for dd-mm-yyyy dates!)
  const sortGroupEntries = (map: Map<string, string[]>): PivotGroupEntry[] => {
    return Array.from(map.entries())
      .map(([key, labels]) => ({ key, labels }))
      .sort((a, b) => {
        const len = Math.min(a.labels.length, b.labels.length);
        for (let i = 0; i < len; i++) {
          const cmp = compareSmartValues(a.labels[i], b.labels[i]);
          if (cmp !== 0) return cmp;
        }
        return a.labels.length - b.labels.length;
      });
  };

  const rowGroups = sortGroupEntries(rowGroupMap);
  const allColGroups = sortGroupEntries(colGroupMap);
  const truncatedColGroupCount = Math.max(0, allColGroups.length - MAX_COL_GROUPS);
  const colGroups = allColGroups.slice(0, MAX_COL_GROUPS);

  // 4. Finalize numeric outputs & roll up additive Row/Col/Grand totals in < 1ms
  const cellValues: Record<string, number> = {};
  const rowTotals: Record<string, number> = {};
  const colTotals: Record<string, number> = {};
  const grandTotals: Record<string, number> = {};

  for (const vc of effectiveValues) {
    if (vc.agg === 'count_distinct') {
      grandTotals[vc.id] = finalizeBucket(distinctGrandTotalBuckets.get(vc.id), vc.agg);
      for (const rg of rowGroups) {
        const rtKey = `${rg.key}${CELL_SEP}${vc.id}`;
        rowTotals[rtKey] = finalizeBucket(distinctRowTotalBuckets.get(rtKey), vc.agg);
      }
      for (const cg of colGroups) {
        const ctKey = `${cg.key}${CELL_SEP}${vc.id}`;
        colTotals[ctKey] = finalizeBucket(distinctColTotalBuckets.get(ctKey), vc.agg);
        for (const rg of rowGroups) {
          const cellKey = `${rg.key}${CELL_SEP}${cg.key}${CELL_SEP}${vc.id}`;
          const bucket = cellBuckets.get(cellKey);
          if (bucket) {
            cellValues[cellKey] = finalizeBucket(bucket, vc.agg);
          }
        }
      }
    } else {
      // Additive rollup across ALL colGroups (even truncated ones) so Grand Totals stay 100% exact!
      const gtAcc = createBucket(false);
      const colAccMap = new Map<string, AccumulatorBucket>();

      for (const rg of rowGroups) {
        const rowAcc = createBucket(false);

        for (const cg of allColGroups) {
          const cellKey = `${rg.key}${CELL_SEP}${cg.key}${CELL_SEP}${vc.id}`;
          const bucket = cellBuckets.get(cellKey);
          if (!bucket) continue;

          cellValues[cellKey] = finalizeBucket(bucket, vc.agg);

          rowAcc.sum += bucket.sum;
          rowAcc.count += bucket.count;
          rowAcc.numericCount += bucket.numericCount;

          gtAcc.sum += bucket.sum;
          gtAcc.count += bucket.count;
          gtAcc.numericCount += bucket.numericCount;

          let cAcc = colAccMap.get(cg.key);
          if (!cAcc) {
            cAcc = createBucket(false);
            colAccMap.set(cg.key, cAcc);
          }
          cAcc.sum += bucket.sum;
          cAcc.count += bucket.count;
          cAcc.numericCount += bucket.numericCount;
        }

        const rtKey = `${rg.key}${CELL_SEP}${vc.id}`;
        rowTotals[rtKey] = finalizeBucket(rowAcc, vc.agg);
      }

      for (const cg of colGroups) {
        const ctKey = `${cg.key}${CELL_SEP}${vc.id}`;
        colTotals[ctKey] = finalizeBucket(colAccMap.get(cg.key), vc.agg);
      }

      grandTotals[vc.id] = finalizeBucket(gtAcc, vc.agg);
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
