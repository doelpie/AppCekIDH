import { ProcessedOrderRow, ProcessedReturRow } from '../types';

const isoDateMemo = new Map<string, string>();
const timestampMemo = new Map<string, number>();

/**
 * Converts a date string like "20-10-2026", "20-10-2026 23:26:52 WITA", "2026-10-20", or "10/20/2026"
 * into normalized "YYYY-MM-DD" format for accurate chronological comparison and calendar filtering.
 */
export function toIsoDateString(rawDateStr: string | undefined): string {
  if (!rawDateStr) return '';
  const trimmed = rawDateStr.trim();
  if (!trimmed || trimmed === '-') return '';

  const cached = isoDateMemo.get(trimmed);
  if (cached !== undefined) return cached;

  const datePart = trimmed.split(/[\sT]+/)[0];
  const parts = datePart.split(/[-/.]/);
  let result = '';

  if (parts.length === 3) {
    const p0 = parseInt(parts[0], 10);
    const p1 = parseInt(parts[1], 10);
    const p2 = parseInt(parts[2], 10);

    if (parts[0].length === 4 && !isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      // YYYY-MM-DD
      result = `${String(p0).padStart(4, '0')}-${String(p1).padStart(2, '0')}-${String(p2).padStart(2, '0')}`;
    } else if (parts[2].length === 4 && !isNaN(p0) && !isNaN(p1) && !isNaN(p2)) {
      // Indonesian CSV standard: DD-MM-YYYY (or MM/DD/YYYY if p0 <= 12 and p1 > 12)
      let day = p0;
      let month = p1;
      const year = p2;
      if (month > 12 && day <= 12) {
        day = p1;
        month = p0;
      }
      result = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }

  if (!result) {
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      result = `${y}-${m}-${d}`;
    }
  }

  isoDateMemo.set(trimmed, result);
  return result;
}

/**
 * Converts a date or datetime string into a numeric epoch timestamp for sorting oldest -> newest.
 */
export function toDateTimestamp(rawDateStr: string | undefined): number {
  if (!rawDateStr) return Number.MAX_SAFE_INTEGER;
  const trimmed = rawDateStr.trim();
  if (!trimmed || trimmed === '-') return Number.MAX_SAFE_INTEGER;

  const cached = timestampMemo.get(trimmed);
  if (cached !== undefined) return cached;

  const isoDate = toIsoDateString(trimmed);
  if (!isoDate) {
    timestampMemo.set(trimmed, Number.MAX_SAFE_INTEGER);
    return Number.MAX_SAFE_INTEGER;
  }

  // Extract optional time HH:mm(:ss) if present (e.g., in waktuPengajuan "23-10-2026 14:32:10 WITA")
  let timeSuffix = 'T00:00:00';
  const timeMatch = trimmed.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (timeMatch) {
    const hh = String(parseInt(timeMatch[1], 10)).padStart(2, '0');
    const mm = String(parseInt(timeMatch[2], 10)).padStart(2, '0');
    const ss = timeMatch[3] ? String(parseInt(timeMatch[3], 10)).padStart(2, '0') : '00';
    timeSuffix = `T${hh}:${mm}:${ss}`;
  }

  const ts = new Date(`${isoDate}${timeSuffix}`).getTime();
  const finalTs = isNaN(ts) ? Number.MAX_SAFE_INTEGER : ts;
  timestampMemo.set(trimmed, finalTs);
  return finalTs;
}

/**
 * Checks if a row's date falls within [startDateIso, endDateIso] (inclusive, format YYYY-MM-DD).
 */
export function isDateWithinRange(
  rawDateStr: string | undefined,
  startDateIso?: string,
  endDateIso?: string
): boolean {
  if (!startDateIso && !endDateIso) return true;
  const rowIso = toIsoDateString(rawDateStr);
  if (!rowIso) return false;

  if (startDateIso && endDateIso) {
    const minIso = startDateIso <= endDateIso ? startDateIso : endDateIso;
    const maxIso = startDateIso <= endDateIso ? endDateIso : startDateIso;
    return rowIso >= minIso && rowIso <= maxIso;
  }
  if (startDateIso) {
    return rowIso >= startDateIso;
  }
  if (endDateIso) {
    return rowIso <= endDateIso;
  }
  return true;
}

/**
 * Sorts ProcessedOrderRow[] chronologically by TGL PO (and PO number as tie-breaker).
 * Default direction is 'asc' (tanggal terlama sampai tanggal terbaru).
 */
export function sortOrderRowsByDate(
  rows: ProcessedOrderRow[],
  direction: 'asc' | 'desc' = 'asc'
): ProcessedOrderRow[] {
  if (rows.length <= 1) return rows;
  const copy = [...rows];
  const mult = direction === 'asc' ? 1 : -1;

  copy.sort((a, b) => {
    const tsA = toDateTimestamp(a.tglPoIdh);
    const tsB = toDateTimestamp(b.tglPoIdh);
    if (tsA !== tsB) {
      return (tsA - tsB) * mult;
    }
    return (a.noPoIdh || '').localeCompare(b.noPoIdh || '', undefined, { numeric: true }) * mult;
  });

  return copy;
}

/**
 * Sorts ProcessedReturRow[] chronologically by Waktu / TGL Pengajuan (and ID Pengajuan as tie-breaker).
 * Default direction is 'asc' (tanggal terlama sampai tanggal terbaru).
 */
export function sortReturRowsByDate(
  rows: ProcessedReturRow[],
  direction: 'asc' | 'desc' = 'asc'
): ProcessedReturRow[] {
  if (rows.length <= 1) return rows;
  const copy = [...rows];
  const mult = direction === 'asc' ? 1 : -1;

  copy.sort((a, b) => {
    const tsA = toDateTimestamp(a.waktuPengajuan || a.tglPengajuan);
    const tsB = toDateTimestamp(b.waktuPengajuan || b.tglPengajuan);
    if (tsA !== tsB) {
      return (tsA - tsB) * mult;
    }
    return (
      (a.idPengajuan || '').localeCompare(b.idPengajuan || '', undefined, { numeric: true }) * mult
    );
  });

  return copy;
}

/**
 * Formats an ISO date "YYYY-MM-DD" into "MM/DD/YYYY" (matching the screenshot footer) or "DD/MM/YYYY"
 */
export function formatIsoToSlashDate(iso: string, style: 'MDY' | 'DMY' = 'DMY'): string {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return style === 'MDY' ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

const shortDmyMemo = new Map<string, string>();
const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1, januari: 1, january: 1,
  feb: 2, februari: 2, february: 2,
  mar: 3, maret: 3, march: 3,
  apr: 4, april: 4,
  mei: 5, may: 5,
  jun: 6, juni: 6, june: 6,
  jul: 7, juli: 7, july: 7,
  agu: 8, agt: 8, agustus: 8, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  okt: 10, oktober: 10, oct: 10, october: 10,
  nov: 11, nop: 11, november: 11, nopember: 11,
  des: 12, desember: 12, dec: 12, december: 12
};

/**
 * Converts any raw date/datetime string (e.g. "2026-05-15 14:22:00", "15-05-2026 23:26:52 WITA",
 * "15/05/2026", "15 Mei 2026") into clean Short Date "dd-mm-yyyy" (e.g. "15-05-2026").
 * Memoized for O(1) throughput across 500,000+ CSV rows.
 */
export function formatShortDateDMY(rawDateStr: string | undefined): string {
  if (!rawDateStr) return '';
  const trimmed = rawDateStr.trim();
  if (!trimmed || trimmed === '-') return '';

  const cached = shortDmyMemo.get(trimmed);
  if (cached !== undefined) return cached;

  let result = '';

  // Fast path: already dd-mm-yyyy
  if (
    trimmed.length === 10 &&
    trimmed.charCodeAt(2) === 45 &&
    trimmed.charCodeAt(5) === 45
  ) {
    const d = Number(trimmed.slice(0, 2));
    const m = Number(trimmed.slice(3, 5));
    const y = Number(trimmed.slice(6, 10));
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      result = trimmed;
    }
  }

  // Fast path: YYYY-MM-DD (with optional time suffix)
  if (
    !result &&
    trimmed.length >= 10 &&
    (trimmed.charCodeAt(4) === 45 || trimmed.charCodeAt(4) === 47) &&
    (trimmed.charCodeAt(7) === 45 || trimmed.charCodeAt(7) === 47)
  ) {
    const y = Number(trimmed.slice(0, 4));
    const m = Number(trimmed.slice(5, 7));
    const d = Number(trimmed.slice(8, 10));
    if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      result = `${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
    }
  }

  // Fast path: DD-MM-YYYY or DD/MM/YYYY (with optional time suffix)
  if (!result) {
    const iso = toIsoDateString(trimmed);
    if (iso && iso.length === 10) {
      const y = iso.slice(0, 4);
      const m = iso.slice(5, 7);
      const d = iso.slice(8, 10);
      result = `${d}-${m}-${y}`;
    }
  }

  // Fallback: Indonesian/English text dates like "15 Mei 2026" or "5 Jan 2026 10:00"
  if (!result) {
    const textMatch = trimmed.match(/^(\d{1,2})\s+([a-zA-Z]+)\s+(\d{4})/);
    if (textMatch) {
      const d = parseInt(textMatch[1], 10);
      const m = MONTH_NAME_MAP[textMatch[2].toLowerCase()];
      const y = parseInt(textMatch[3], 10);
      if (m && d >= 1 && d <= 31 && y >= 1900 && y <= 2100) {
        result = `${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
      }
    }
  }

  if (shortDmyMemo.size > 50000) {
    shortDmyMemo.clear();
  }
  shortDmyMemo.set(trimmed, result);
  return result;
}

/**
 * Parses a strict "dd-mm-yyyy" string into a numeric sortable key (YYYYMMDD) or -1 if not a DMY date.
 */
export function parseDMYToSortKey(val: string): number {
  if (!val || val.length !== 10 || val.charCodeAt(2) !== 45 || val.charCodeAt(5) !== 45) {
    return -1;
  }
  const d = Number(val.slice(0, 2));
  const m = Number(val.slice(3, 5));
  const y = Number(val.slice(6, 10));
  if (
    !Number.isInteger(d) ||
    !Number.isInteger(m) ||
    !Number.isInteger(y) ||
    y < 1900 ||
    y > 2100 ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > 31
  ) {
    return -1;
  }
  return y * 10000 + m * 100 + d;
}

/**
 * Parses a strict "dd-mm-yyyy" string into a local JS Date (for native Excel Short Date export).
 */
export function parseDMYToDateObj(val: string): Date | null {
  if (!val || val.length !== 10 || val.charCodeAt(2) !== 45 || val.charCodeAt(5) !== 45) {
    return null;
  }
  const d = Number(val.slice(0, 2));
  const m = Number(val.slice(3, 5));
  const y = Number(val.slice(6, 10));
  if (
    !Number.isInteger(d) ||
    !Number.isInteger(m) ||
    !Number.isInteger(y) ||
    y < 1900 ||
    y > 2100 ||
    m < 1 ||
    m > 12 ||
    d < 1 ||
    d > 31
  ) {
    return null;
  }
  return new Date(y, m - 1, d);
}

/**
 * Smart comparator: sorts "dd-mm-yyyy" values chronologically (oldest -> newest)
 * and falls back to Indonesian natural numeric locale sorting for all other strings.
 */
export function compareSmartValues(a: string, b: string): number {
  const ka = parseDMYToSortKey(a);
  const kb = parseDMYToSortKey(b);
  if (ka !== -1 && kb !== -1) {
    return ka - kb;
  }
  return a.localeCompare(b, 'id-ID', { numeric: true });
}

export interface ParsedDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

export interface DateDayNode {
  key: string; // YYYY-MM-DD
  day: number;
  label: string; // e.g. "05"
  shortDate: string; // e.g. "05-08-2026"
  rawValues: string[];
  searchTokens: string;
}

export interface DateMonthNode {
  key: string; // YYYY-MM
  year: number;
  month: number;
  label: string; // Indonesian month name e.g. "Agustus"
  englishName: string; // English month name e.g. "August"
  days: DateDayNode[];
  rawValues: string[];
  searchTokens: string;
}

export interface DateYearNode {
  key: string; // YYYY
  year: number;
  label: string; // "2026"
  months: DateMonthNode[];
  rawValues: string[];
}

export interface DateFilterHierarchy {
  years: DateYearNode[];
  otherValues: string[]; // e.g. "(Kosong)" or any non-date edge strings
  totalDateValues: number;
}

export const INDONESIAN_MONTH_NAMES: string[] = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember'
];

export const ENGLISH_MONTH_NAMES: string[] = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const dt = new Date(year, month - 1, day);
  return dt.getFullYear() === year && dt.getMonth() === month - 1 && dt.getDate() === day;
}

/**
 * Strictly parses date or datetime strings into { year, month, day } without falsely matching
 * plain numbers, PO codes, or phone numbers.
 * Supports: "dd-mm-yyyy", "dd/mm/yyyy", "yyyy-mm-dd", "dd-mm-yyyy HH:mm:ss WITA",
 * "yyyy-mm-ddTHH:mm:ss", and text dates like "15 Mei 2026" / "15 August 2026".
 */
export function parseAnyDateParts(raw: string | undefined): ParsedDateParts | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-' || trimmed === '(Kosong)') return null;

  // Must contain a separator (-, /, ., or space) and not be a long plain code
  if (trimmed.length < 8 || trimmed.length > 40) return null;

  // 1. Fast path: strict DD-MM-YYYY (e.g. TGL PO "15-05-2026")
  if (
    trimmed.length === 10 &&
    (trimmed.charCodeAt(2) === 45 || trimmed.charCodeAt(2) === 47) &&
    (trimmed.charCodeAt(5) === 45 || trimmed.charCodeAt(5) === 47)
  ) {
    const d = Number(trimmed.slice(0, 2));
    const m = Number(trimmed.slice(3, 5));
    const y = Number(trimmed.slice(6, 10));
    if (isValidCalendarDate(y, m, d)) {
      return { year: y, month: m, day: d };
    }
    // Check MM/DD/YYYY swap if p0 <= 12 and p1 > 12
    if (isValidCalendarDate(y, d, m)) {
      return { year: y, month: d, day: m };
    }
  }

  // 2. Date or DateTime starting with YYYY-MM-DD or YYYY/MM/DD
  const ymdMatch = trimmed.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[\sT].*)?$/);
  if (ymdMatch) {
    const y = parseInt(ymdMatch[1], 10);
    const m = parseInt(ymdMatch[2], 10);
    const d = parseInt(ymdMatch[3], 10);
    if (isValidCalendarDate(y, m, d)) {
      return { year: y, month: m, day: d };
    }
  }

  // 3. Date or DateTime starting with DD-MM-YYYY or DD/MM/YYYY (Indonesian standard)
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})(?:[\sT].*)?$/);
  if (dmyMatch) {
    const p0 = parseInt(dmyMatch[1], 10);
    const p1 = parseInt(dmyMatch[2], 10);
    const y = parseInt(dmyMatch[3], 10);
    if (p1 <= 12 && isValidCalendarDate(y, p1, p0)) {
      return { year: y, month: p1, day: p0 };
    }
    if (p0 <= 12 && isValidCalendarDate(y, p0, p1)) {
      return { year: y, month: p0, day: p1 };
    }
  }

  // 4. Text date like "15 Mei 2026", "5 Aug 2026 10:00", or "August 15, 2026"
  const textDmy = trimmed.match(/^(\d{1,2})[\s-]+([a-zA-Z]+)[\s-]+(\d{4})(?:[\sT].*)?$/);
  if (textDmy) {
    const d = parseInt(textDmy[1], 10);
    const m = MONTH_NAME_MAP[textDmy[2].toLowerCase()];
    const y = parseInt(textDmy[3], 10);
    if (m && isValidCalendarDate(y, m, d)) {
      return { year: y, month: m, day: d };
    }
  }

  const textMdy = trimmed.match(/^([a-zA-Z]+)\s+(\d{1,2}),?\s+(\d{4})(?:[\sT].*)?$/);
  if (textMdy) {
    const m = MONTH_NAME_MAP[textMdy[1].toLowerCase()];
    const d = parseInt(textMdy[2], 10);
    const y = parseInt(textMdy[3], 10);
    if (m && isValidCalendarDate(y, m, d)) {
      return { year: y, month: m, day: d };
    }
  }

  return null;
}

/**
 * Inspects a column's unique values. If >= 80% of non-empty values are valid dates/short-dates/timestamps,
 * builds an Excel-style Year -> Month -> Day tree so users can check/uncheck by Year, Month, or Day.
 * Returns null for non-date columns.
 */
export function buildDateFilterHierarchy(uniqueValues: string[]): DateFilterHierarchy | null {
  if (!uniqueValues || uniqueValues.length === 0) return null;

  // Quick sample check first so huge non-date columns (e.g. 50,000 customer names) bail out in < 0.2ms
  let sampleNonEmpty = 0;
  let sampleDateHits = 0;
  const sampleLimit = Math.min(uniqueValues.length, 60);
  const step = Math.max(1, Math.floor(uniqueValues.length / sampleLimit));
  for (let i = 0; i < uniqueValues.length && sampleNonEmpty < sampleLimit; i += step) {
    const v = uniqueValues[i];
    if (!v || v === '(Kosong)' || v === '-') continue;
    sampleNonEmpty++;
    if (parseAnyDateParts(v) !== null) {
      sampleDateHits++;
    }
  }

  if (sampleNonEmpty === 0 || sampleDateHits / sampleNonEmpty < 0.8) {
    return null;
  }

  // Full pass to group every unique value into Year -> Month -> Day
  const yearMap = new Map<
    number,
    Map<number, Map<number, string[]>>
  >();
  const otherValues: string[] = [];
  let totalDateValues = 0;
  let totalNonEmpty = 0;

  for (let i = 0; i < uniqueValues.length; i++) {
    const raw = uniqueValues[i];
    if (!raw || raw === '(Kosong)' || raw === '-') {
      otherValues.push(raw);
      continue;
    }
    totalNonEmpty++;
    const parts = parseAnyDateParts(raw);
    if (!parts) {
      otherValues.push(raw);
      continue;
    }

    totalDateValues++;
    let monthMap = yearMap.get(parts.year);
    if (!monthMap) {
      monthMap = new Map();
      yearMap.set(parts.year, monthMap);
    }
    let dayMap = monthMap.get(parts.month);
    if (!dayMap) {
      dayMap = new Map();
      monthMap.set(parts.month, dayMap);
    }
    let bucket = dayMap.get(parts.day);
    if (!bucket) {
      bucket = [];
      dayMap.set(parts.day, bucket);
    }
    bucket.push(raw);
  }

  if (totalNonEmpty === 0 || totalDateValues / totalNonEmpty < 0.8) {
    return null;
  }

  const sortedYears = Array.from(yearMap.keys()).sort((a, b) => a - b);
  const years: DateYearNode[] = sortedYears.map((year) => {
    const monthMap = yearMap.get(year)!;
    const sortedMonths = Array.from(monthMap.keys()).sort((a, b) => a - b);
    const yearRawValues: string[] = [];

    const months: DateMonthNode[] = sortedMonths.map((month) => {
      const dayMap = monthMap.get(month)!;
      const sortedDays = Array.from(dayMap.keys()).sort((a, b) => a - b);
      const idName = INDONESIAN_MONTH_NAMES[month - 1] || String(month);
      const enName = ENGLISH_MONTH_NAMES[month - 1] || String(month);
      const mmPad = String(month).padStart(2, '0');
      const monthRawValues: string[] = [];

      const days: DateDayNode[] = sortedDays.map((day) => {
        const rawVals = dayMap.get(day)!;
        const ddPad = String(day).padStart(2, '0');
        const shortDate = `${ddPad}-${mmPad}-${year}`;
        for (let k = 0; k < rawVals.length; k++) {
          monthRawValues.push(rawVals[k]);
          yearRawValues.push(rawVals[k]);
        }
        return {
          key: `${year}-${mmPad}-${ddPad}`,
          day,
          label: ddPad,
          shortDate,
          rawValues: rawVals,
          searchTokens: `${ddPad} ${day} ${shortDate} ${ddPad}/${mmPad}/${year} ${year}-${mmPad}-${ddPad} ${idName.toLowerCase()} ${enName.toLowerCase()} ${year} ${rawVals.join(' ').toLowerCase()}`
        };
      });

      return {
        key: `${year}-${mmPad}`,
        year,
        month,
        label: idName,
        englishName: enName,
        days,
        rawValues: monthRawValues,
        searchTokens: `${idName.toLowerCase()} ${enName.toLowerCase()} ${mmPad} ${month} ${year} ${mmPad}-${year}`
      };
    });

    return {
      key: String(year),
      year,
      label: String(year),
      months,
      rawValues: yearRawValues
    };
  });

  return {
    years,
    otherValues,
    totalDateValues
  };
}


