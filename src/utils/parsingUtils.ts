/**
 * Shared typed parsing helpers for AppCekIDH:
 * - Consistent Indonesian & international numeric parsing (`Rp 25.000` -> 25000, `1,5` -> 1.5, negatives, 0)
 * - Explicit order status classification (unknown statuses flagged for review, never auto-OPEN)
 * - Stable outlet identity keys preventing merges of distinct outlets with identical names
 * - Deterministic path-safe business IDs invariant across row reorders
 */

export type NormalizedOrderStatusKind = 'open' | 'confirmed' | 'canceled' | 'unknown';

export interface ParsedNumberResult {
  value: number;
  valid: boolean;
  ambiguous: boolean;
  raw: string;
}

/**
 * Parses currency & numeric values consistently across Indonesian (`Rp 25.000`, `1.250.000,50`, `1,5`)
 * and international (`25,000.50`, `1250.75`) formats, including negatives (`-10.000`, `(10.000)`) and zero.
 *
 * Ambiguity rule for single separator with exactly 3 trailing digits:
 * - `Rp 25.000` or `25.000` (dot + 3 digits, integer currency/qty context in Indonesian IDH data) -> 25000
 * - `25,000` (comma + 3 digits) -> 25000 (marked `ambiguous: true` if no currency prefix)
 * - `1,5` or `1,25` (comma + 1..2 digits) -> 1.5 / 1.25
 * - `1.5` or `1.25` (dot + 1..2 digits) -> 1.5 / 1.25
 */
export function parseNormalizedNumberDetailed(rawInput: unknown): ParsedNumberResult {
  if (typeof rawInput === 'number') {
    return {
      value: Number.isFinite(rawInput) ? rawInput : 0,
      valid: Number.isFinite(rawInput),
      ambiguous: false,
      raw: String(rawInput),
    };
  }

  const raw = String(rawInput ?? '').trim();
  if (!raw || raw === '-' || raw === '--' || raw.toLowerCase() === 'n/a') {
    return { value: 0, valid: false, ambiguous: false, raw };
  }

  let working = raw;
  let negative = false;

  // Accounting negative format: (25.000) or (Rp 25.000)
  if (working.startsWith('(') && working.endsWith(')')) {
    negative = true;
    working = working.slice(1, -1).trim();
  }

  const hadCurrencyPrefix = /\b(?:rp|idr)\b\.?/i.test(working);
  // Strip currency label (Rp, Rp., IDR) and whitespace
  working = working.replace(/\b(?:rp|idr)\b\.?/gi, '').replace(/\s+/g, '');

  // Leading sign
  if (working.startsWith('-')) {
    negative = !negative;
    working = working.slice(1);
  } else if (working.startsWith('+')) {
    working = working.slice(1);
  }

  // Trailing minus sign (rare ERP exports)
  if (working.endsWith('-')) {
    negative = !negative;
    working = working.slice(0, -1);
  }

  // Strip stray characters except digits, dot, comma
  if (!/^[0-9.,]+$/.test(working)) {
    return { value: 0, valid: false, ambiguous: false, raw };
  }

  const dotMatches = working.match(/\./g) || [];
  const commaMatches = working.match(/,/g) || [];
  const dotCount = dotMatches.length;
  const commaCount = commaMatches.length;

  let normalized = working;
  let ambiguous = false;

  if (dotCount > 0 && commaCount > 0) {
    // Both separators exist: the LAST separator is the decimal separator
    const lastDot = working.lastIndexOf('.');
    const lastComma = working.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Indonesian style: 1.250.000,50
      normalized = working.replace(/\./g, '').replace(',', '.');
    } else {
      // International style: 1,250,000.50
      normalized = working.replace(/,/g, '');
    }
  } else if (commaCount > 1) {
    // Multiple commas -> thousands separators (1,250,000)
    normalized = working.replace(/,/g, '');
  } else if (dotCount > 1) {
    // Multiple dots -> thousands separators (1.250.000)
    normalized = working.replace(/\./g, '');
  } else if (commaCount === 1) {
    const [left, right] = working.split(',');
    if (right.length === 3 && left.length >= 1 && left !== '0') {
      // e.g. "25,000" -> thousands separator
      normalized = left + right;
      ambiguous = !hadCurrencyPrefix;
    } else {
      // e.g. "1,5" or "0,25" -> decimal comma
      normalized = `${left}.${right}`;
    }
  } else if (dotCount === 1) {
    const [left, right] = working.split('.');
    if (right.length === 3 && left.length >= 1 && left !== '0') {
      // Indonesian Rupiah / quantity thousands: "Rp 25.000" or "25.000" -> 25000
      normalized = left + right;
      ambiguous = !hadCurrencyPrefix;
    } else {
      // Decimal dot: "1.5", "0.25", "25000.00"
      normalized = `${left}.${right}`;
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) {
    return { value: 0, valid: false, ambiguous, raw };
  }
  const signed = negative ? -Math.abs(parsed) : parsed;
  // Avoid -0
  return {
    value: Object.is(signed, -0) ? 0 : signed,
    valid: true,
    ambiguous,
    raw,
  };
}

export function parseNormalizedNumber(rawInput: unknown): number {
  return parseNormalizedNumberDetailed(rawInput).value;
}

/**
 * Classifies an order status string explicitly.
 * - Blank / null / '-' / 'open' / 'pending' / 'menunggu' / 'belum dikonfirmasi' -> 'open'
 * - 'konfirmasi' / 'dikonfirmasi' / 'confirmed' / 'selesai' / 'diproses' / 'terkirim' / 'delivered' / 'done' / 'closed' -> 'confirmed'
 * - 'batal' / 'dibatalkan' / 'cancel' / 'canceled' / 'cancelled' / 'tolak' / 'ditolak' / 'reject' -> 'canceled'
 * - ANY other non-empty unrecognized value -> 'unknown' (flagged for review, NEVER silently treated as OPEN!)
 */
export function classifyOrderStatus(rawStatus: string | null | undefined): NormalizedOrderStatusKind {
  const s = String(rawStatus ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!s || s === '-' || s === '--' || s === 'null' || s === 'undefined' || s === 'nan') {
    return 'open';
  }
  if (
    s === 'open' ||
    s === 'pending' ||
    s === 'menunggu' ||
    s === 'menunggu konfirmasi' ||
    s === 'belum konfirmasi' ||
    s === 'belum dikonfirmasi' ||
    s === 'baru' ||
    s === 'new' ||
    s === 'draft'
  ) {
    return 'open';
  }
  if (
    s === 'konfirmasi' ||
    s === 'dikonfirmasi' ||
    s === 'terkonfirmasi' ||
    s === 'confirmed' ||
    s === 'diproses' ||
    s === 'proses' ||
    s === 'processing' ||
    s === 'selesai' ||
    s === 'terkirim' ||
    s === 'dikirim' ||
    s === 'delivered' ||
    s === 'shipped' ||
    s === 'done' ||
    s === 'completed' ||
    s === 'complete' ||
    s === 'closed' ||
    s === 'close' ||
    s === 'success' ||
    s === 'berhasil' ||
    s === 'invoiced' ||
    s === 'approved' ||
    s === 'disetujui'
  ) {
    return 'confirmed';
  }
  if (
    s === 'batal' ||
    s === 'dibatalkan' ||
    s === 'cancel' ||
    s === 'canceled' ||
    s === 'cancelled' ||
    s === 'tolak' ||
    s === 'ditolak' ||
    s === 'reject' ||
    s === 'rejected' ||
    s === 'void' ||
    s === 'gagal' ||
    s === 'failed'
  ) {
    return 'canceled';
  }
  return 'unknown';
}

/**
 * Builds a stable outlet identity key that NEVER merges two distinct outlets
 * sharing the same display name in different depots/cities/customer IDs.
 */
export function buildStableOutletKey(params: {
  idPelanggan?: string;
  namaToko?: string;
  titikKirim?: string;
  alamat?: string;
  kota?: string;
}): { key: string; displayLabel: string } {
  const idPel = String(params.idPelanggan ?? '').trim();
  const nama = String(params.namaToko ?? '').trim() || 'Toko Tanpa Nama';
  const depot = String(params.titikKirim ?? '').trim();
  const kota = String(params.kota ?? '').trim();
  const alamat = String(params.alamat ?? '').trim();

  const norm = (v: string) => v.toLowerCase().replace(/\s+/g, ' ').trim();

  if (idPel) {
    const key = `id:${norm(idPel)}|depot:${norm(depot || '-')}`;
    const suffix = depot ? ` [${depot}]` : '';
    return { key, displayLabel: `${nama} (${idPel})${suffix}` };
  }

  const locationDiscriminator = norm(depot || kota || alamat || '-');
  const key = `name:${norm(nama)}|loc:${locationDiscriminator}`;
  const suffix = depot || kota ? ` [${depot || kota}]` : '';
  return { key, displayLabel: `${nama}${suffix}` };
}

/**
 * Deterministic 64-bit-ish hex hash (dual FNV-1a) safe for Firestore document IDs and
 * invariant across row reorderings when built from business fields.
 */
export function stableHashHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + ((i + 1) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${p1}${p2}`;
}

/**
 * Builds a deterministic, path-safe business key for an Order row.
 * Uses business fields (noPo, principal, idPelanggan, titikKirim, namaToko, produk/tanggal)
 * plus occurrence index only if exact duplicate business tuples exist in the same import.
 */
export function buildOrderBusinessId(
  fields: {
    noPo?: string;
    principal?: string;
    idPelanggan?: string;
    namaToko?: string;
    titikKirim?: string;
    tanggal?: string;
    produk?: string;
    nominal?: number;
  },
  duplicateSeq = 0
): string {
  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const parts = [
    norm(fields.noPo),
    norm(fields.principal),
    norm(fields.idPelanggan || fields.namaToko),
    norm(fields.titikKirim),
    norm(fields.tanggal),
    norm(fields.produk),
    String(Number.isFinite(fields.nominal) ? Math.round((fields.nominal || 0) * 100) : 0),
    String(duplicateSeq),
  ];
  return `ord_${stableHashHex(parts.join('|'))}`;
}

/**
 * Builds a deterministic, path-safe business key for a Retur row.
 */
export function buildReturBusinessId(
  fields: {
    noRetur?: string;
    principal?: string;
    idPelanggan?: string;
    namaToko?: string;
    titikKirim?: string;
    tanggal?: string;
  },
  duplicateSeq = 0
): string {
  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const parts = [
    norm(fields.noRetur),
    norm(fields.principal),
    norm(fields.idPelanggan || fields.namaToko),
    norm(fields.titikKirim),
    norm(fields.tanggal),
    String(duplicateSeq),
  ];
  return `ret_${stableHashHex(parts.join('|'))}`;
}
