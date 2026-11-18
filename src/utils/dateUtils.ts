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
