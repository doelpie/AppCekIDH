/**
 * Strict calendar date utilities for AppCekIDH (Bali / WITA Asia/Makassar business timezone).
 * - Rejects impossible calendar dates (e.g. 31-02-2026, 2026-02-30, 31-04-2026).
 * - Clamps rolling month subtractions to month end (May 31 - 3m -> Feb 28 / Feb 29, never Mar 3).
 */

export const BUSINESS_TIMEZONE = 'Asia/Makassar';

export interface CalendarDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
}

const MONTH_NAME_MAP: Record<string, number> = {
  jan: 1,
  januari: 1,
  january: 1,
  feb: 2,
  februari: 2,
  february: 2,
  mar: 3,
  maret: 3,
  march: 3,
  apr: 4,
  april: 4,
  mei: 5,
  may: 5,
  jun: 6,
  juni: 6,
  june: 6,
  jul: 7,
  juli: 7,
  july: 7,
  agu: 8,
  agt: 8,
  agustus: 8,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  okt: 10,
  oktober: 10,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  des: 12,
  desember: 12,
  dec: 12,
  december: 12,
};

const ID_MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'Mei',
  'Jun',
  'Jul',
  'Agu',
  'Sep',
  'Okt',
  'Nov',
  'Des',
];

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (month < 1 || month > 12) return 0;
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  const maxDay = daysInMonth(year, month);
  return day >= 1 && day <= maxDay;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * Strictly parses common IDH date strings into verified `{ year, month, day }` parts.
 * Returns `null` for blank, malformed, or impossible dates (e.g. `31-02-2026`, `2026-02-30`).
 */
export function parseStrictCalendarDate(raw: string | null | undefined): CalendarDateParts | null {
  const input = String(raw ?? '').trim();
  if (!input || input === '-' || input === '--') return null;

  // Strip time portion separated by space or 'T'
  const datePart = input.split(/[T\s]+/)[0].trim();

  // 1. ISO YYYY-MM-DD or YYYY/MM/DD
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(datePart);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    return isValidCalendarDate(year, month, day) ? { year, month, day } : null;
  }

  // 2. DMY DD-MM-YYYY or DD/MM/YYYY (or DD.MM.YYYY)
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(datePart);
  if (m) {
    const first = Number(m[1]);
    const second = Number(m[2]);
    const year = Number(m[3]);
    // Indonesian ERP default is DD-MM-YYYY; only reject if impossible calendar date
    if (isValidCalendarDate(year, second, first)) {
      return { year, month: second, day: first };
    }
    // If first <= 12 and second > 12 (explicit US MM/DD/YYYY with day > 12), support it safely
    if (first >= 1 && first <= 12 && second > 12 && isValidCalendarDate(year, first, second)) {
      return { year, month: first, day: second };
    }
    return null;
  }

  // 3. DD-MMM-YYYY or "DD MMM YYYY" (e.g., "12 Mei 2026" or "12-Feb-2026")
  m = /^(\d{1,2})[\s\-/]+([A-Za-z]+)[\s\-/,]+(\d{4})/.exec(input);
  if (m) {
    const day = Number(m[1]);
    const monthKey = m[2].toLowerCase();
    const month = MONTH_NAME_MAP[monthKey];
    const year = Number(m[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // 4. "MMM DD, YYYY"
  m = /^([A-Za-z]+)[\s]+(\d{1,2}),?[\s]+(\d{4})/.exec(input);
  if (m) {
    const month = MONTH_NAME_MAP[m[1].toLowerCase()];
    const day = Number(m[2]);
    const year = Number(m[3]);
    if (month && isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  return null;
}

/**
 * Converts a date string to strict ISO `YYYY-MM-DD`. Returns `''` if invalid or impossible.
 */
export function toIsoDateString(raw: string | null | undefined): string {
  const parts = parseStrictCalendarDate(raw);
  if (!parts) return '';
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/**
 * Converts a date string to strict Indonesian short date `DD-MM-YYYY`.
 * Returns `''` if invalid or impossible (never passes through invalid dates like `31-02-2026`).
 */
export function formatShortDateDMY(raw: string | null | undefined): string {
  const parts = parseStrictCalendarDate(raw);
  if (!parts) return '';
  return `${pad2(parts.day)}-${pad2(parts.month)}-${parts.year}`;
}

/**
 * Returns a sortable numeric key `YYYYMMDD`, or `0` if invalid.
 */
export function parseDMYToSortKey(raw: string | null | undefined): number {
  const parts = parseStrictCalendarDate(raw);
  if (!parts) return 0;
  return parts.year * 10000 + parts.month * 100 + parts.day;
}

/**
 * Returns a UTC-midnight Date object representing the calendar date, or `null` if invalid.
 */
export function parseDMYToDateObj(raw: string | null | undefined): Date | null {
  const parts = parseStrictCalendarDate(raw);
  if (!parts) return null;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
}

/**
 * Formats a date string to readable Indonesian format e.g. `01 Mar 2026`.
 */
export function formatDateID(raw: string | null | undefined): string {
  const parts = parseStrictCalendarDate(raw);
  if (!parts) return '-';
  return `${pad2(parts.day)} ${ID_MONTH_SHORT[parts.month - 1]} ${parts.year}`;
}

/**
 * Returns today's calendar date in Bali WITA (`Asia/Makassar`) as `YYYY-MM-DD`.
 */
export function getTodayWitaIso(now: Date = new Date()): string {
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: BUSINESS_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    const formatted = formatter.format(now);
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
      return formatted;
    }
  } catch {
    // Fallback to UTC+8 offset if Intl timezone data is unavailable
  }
  const witaMs = now.getTime() + 8 * 60 * 60 * 1000;
  const d = new Date(witaMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function getTodayWitaDMY(now: Date = new Date()): string {
  return formatShortDateDMY(getTodayWitaIso(now));
}

/**
 * Subtracts `months` calendar months from an ISO date `YYYY-MM-DD` with strict month-end clamping:
 * - `subtractMonthsIso('2026-05-31', 3)` -> `'2026-02-28'` (NOT `'2026-03-03'`)
 * - `subtractMonthsIso('2024-05-31', 3)` -> `'2024-02-29'` (leap year)
 */
export function subtractMonthsIso(isoDate: string, months: number): string {
  const parts = parseStrictCalendarDate(isoDate);
  if (!parts) return '';

  const totalMonths = parts.year * 12 + (parts.month - 1) - months;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const maxDay = daysInMonth(targetYear, targetMonth);
  const clampedDay = Math.min(parts.day, maxDay);

  return `${targetYear}-${pad2(targetMonth)}-${pad2(clampedDay)}`;
}

export const INDONESIAN_MONTH_NAMES: readonly string[] = [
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
  'Desember',
];

export function formatIsoToSlashDate(iso: string, style: 'DMY' | 'MDY' = 'DMY'): string {
  const parts = parseStrictCalendarDate(iso);
  if (!parts) return '';
  if (style === 'MDY') {
    return `${pad2(parts.month)}/${pad2(parts.day)}/${parts.year}`;
  }
  return `${pad2(parts.day)}/${pad2(parts.month)}/${parts.year}`;
}

export function isDateWithinRange(
  dateStr: string,
  startIso?: string,
  endIso?: string
): boolean {
  const hasStart = Boolean(startIso && startIso.trim());
  const hasEnd = Boolean(endIso && endIso.trim());
  if (!hasStart && !hasEnd) return true;

  const rowKey = parseDMYToSortKey(dateStr);
  if (rowKey === 0) return false;

  if (hasStart) {
    const startKey = parseDMYToSortKey(startIso);
    if (startKey > 0 && rowKey < startKey) return false;
  }
  if (hasEnd) {
    const endKey = parseDMYToSortKey(endIso);
    if (endKey > 0 && rowKey > endKey) return false;
  }
  return true;
}

export function sortOrderRowsByDate<
  T extends { tglPoIdh?: string; noPoIdh?: string }
>(rows: T[], dir: 'asc' | 'desc' = 'desc'): T[] {
  const mul = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const ka = parseDMYToSortKey(a.tglPoIdh);
    const kb = parseDMYToSortKey(b.tglPoIdh);
    if (ka !== kb) return (ka - kb) * mul;
    return String(a.noPoIdh || '').localeCompare(String(b.noPoIdh || ''), 'id');
  });
}

export function sortReturRowsByDate<
  T extends { tglPengajuan?: string; nomorPengajuan?: string }
>(rows: T[], dir: 'asc' | 'desc' = 'desc'): T[] {
  const mul = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const ka = parseDMYToSortKey(a.tglPengajuan);
    const kb = parseDMYToSortKey(b.tglPengajuan);
    if (ka !== kb) return (ka - kb) * mul;
    return String(a.nomorPengajuan || '').localeCompare(String(b.nomorPengajuan || ''), 'id');
  });
}

export function compareSmartValues(a: string, b: string): number {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  if (sa === sb) return 0;
  if (sa === '(Kosong)') return 1;
  if (sb === '(Kosong)') return -1;

  const da = parseDMYToSortKey(sa);
  const db = parseDMYToSortKey(sb);
  if (da > 0 && db > 0) return da - db;

  const na = Number(sa.replace(/,/g, '.'));
  const nb = Number(sb.replace(/,/g, '.'));
  if (!Number.isNaN(na) && !Number.isNaN(nb) && sa.trim() !== '' && sb.trim() !== '') {
    return na - nb;
  }

  return sa.localeCompare(sb, 'id', { numeric: true, sensitivity: 'base' });
}

export interface DateDayNode {
  key: string;
  day: number;
  label: string;
  shortDate: string;
  rawValues: string[];
  searchTokens: string;
}

export interface DateMonthNode {
  key: string;
  month: number;
  label: string;
  rawValues: string[];
  searchTokens: string;
  days: DateDayNode[];
}

export interface DateYearNode {
  key: string;
  year: number;
  label: string;
  rawValues: string[];
  months: DateMonthNode[];
}

export interface DateFilterHierarchy {
  years: DateYearNode[];
  otherValues: string[];
}

/**
 * Builds an Excel-like Year -> Month -> Day filter hierarchy if a majority of non-empty values
 * parse cleanly as strict calendar dates. Returns `null` for non-date columns.
 */
export function buildDateFilterHierarchy(values: string[]): DateFilterHierarchy | null {
  if (!Array.isArray(values) || values.length === 0) return null;

  let parsedCount = 0;
  let nonEmptyCount = 0;

  const yearMap = new Map<
    number,
    Map<number, Map<number, { rawValues: Set<string>; shortDate: string }>>
  >();
  const otherValues: string[] = [];

  for (const val of values) {
    if (!val || val === '(Kosong)') {
      otherValues.push(val);
      continue;
    }
    nonEmptyCount++;
    const parts = parseStrictCalendarDate(val);
    if (!parts) {
      otherValues.push(val);
      continue;
    }

    parsedCount++;
    let mMap = yearMap.get(parts.year);
    if (!mMap) {
      mMap = new Map();
      yearMap.set(parts.year, mMap);
    }
    let dMap = mMap.get(parts.month);
    if (!dMap) {
      dMap = new Map();
      mMap.set(parts.month, dMap);
    }
    let dEntry = dMap.get(parts.day);
    if (!dEntry) {
      dEntry = {
        rawValues: new Set<string>(),
        shortDate: `${pad2(parts.day)}-${pad2(parts.month)}-${parts.year}`,
      };
      dMap.set(parts.day, dEntry);
    }
    dEntry.rawValues.add(val);
  }

  if (parsedCount === 0 || nonEmptyCount === 0) return null;
  if (parsedCount / nonEmptyCount < 0.6) return null;

  const years: DateYearNode[] = Array.from(yearMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([year, mMap]) => {
      const yearRaw: string[] = [];
      const months: DateMonthNode[] = Array.from(mMap.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([month, dMap]) => {
          const monthName = INDONESIAN_MONTH_NAMES[month - 1] || pad2(month);
          const monthShort = ID_MONTH_SHORT[month - 1] || pad2(month);
          const monthRaw: string[] = [];

          const days: DateDayNode[] = Array.from(dMap.entries())
            .sort((a, b) => a[0] - b[0])
            .map(([day, dEntry]) => {
              const rawList = Array.from(dEntry.rawValues);
              for (const rv of rawList) {
                monthRaw.push(rv);
                yearRaw.push(rv);
              }
              const dayStr = pad2(day);
              return {
                key: `${year}-${pad2(month)}-${dayStr}`,
                day,
                label: dayStr,
                shortDate: dEntry.shortDate,
                rawValues: rawList,
                searchTokens:
                  `${dayStr} ${day} ${dEntry.shortDate} ${monthName} ${monthShort} ${year} ${rawList.join(' ')}`.toLowerCase(),
              };
            });

          return {
            key: `${year}-${pad2(month)}`,
            month,
            label: monthName,
            rawValues: monthRaw,
            searchTokens: `${monthName} ${monthShort} ${pad2(month)} ${year}`.toLowerCase(),
            days,
          };
        });

      return {
        key: String(year),
        year,
        label: String(year),
        rawValues: yearRaw,
        months,
      };
    });

  return { years, otherValues };
}

