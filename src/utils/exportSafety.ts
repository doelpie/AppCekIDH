/**
 * Export safety helpers to prevent spreadsheet formula injection (CSV/XLSX)
 * while preserving signed numeric values and leading-zero identifiers.
 */

const FORMULA_PREFIX_REGEX = /^[\s]*[=+\-@\t\r]/;
const NUMERIC_LITERAL_REGEX = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;

/**
 * Neutralizes dangerous leading characters (`=`, `+`, `-`, `@`, `\t`, `\r`) in
 * free-text or header cells so Excel/LibreOffice/Google Sheets never execute formulas.
 *
 * - Pure numeric primitives (`number`) are untouched when used in ExcelJS typed cells.
 * - Strings that represent genuine signed numbers are only left unprefixed when
 *   `preserveNumericString` is explicitly true; free text and headers ALWAYS neutralize.
 */
export function neutralizeSpreadsheetFormula(
  value: string,
  options?: { preserveNumericString?: boolean }
): string {
  const str = String(value ?? '');
  if (str.length === 0) return '';

  if (options?.preserveNumericString) {
    const trimmed = str.trim();
    // Preserve genuine signed numbers like "-15000" or "-12.5" only when explicitly requested
    // and without leading zeros that look like IDs (e.g. "00123") or phone prefixes ("+628...")
    if (
      NUMERIC_LITERAL_REGEX.test(trimmed) &&
      !trimmed.startsWith('+') &&
      !(trimmed.startsWith('0') && trimmed.length > 1 && !trimmed.startsWith('0.'))
    ) {
      return str;
    }
  }

  // Check raw leading character OR leading whitespace followed by formula trigger
  if (
    str.startsWith('=') ||
    str.startsWith('+') ||
    str.startsWith('-') ||
    str.startsWith('@') ||
    str.startsWith('\t') ||
    str.startsWith('\r') ||
    FORMULA_PREFIX_REGEX.test(str)
  ) {
    return `'${str}`;
  }

  return str;
}

/**
 * Safe CSV cell formatting with RFC 4180 quoting and formula injection neutralization.
 */
export function formatSafeCsvCell(
  value: unknown,
  options?: { isHeader?: boolean; isNumeric?: boolean; delimiter?: string }
): string {
  if (value === null || value === undefined) return '""';

  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '""';
    return `"${String(value)}"`;
  }

  const raw = String(value);
  const safe = neutralizeSpreadsheetFormula(raw, {
    preserveNumericString: Boolean(options?.isNumeric && !options?.isHeader),
  });
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

/**
 * Prepares a typed ExcelJS cell value:
 * - Genuine finite numbers remain numeric (`number`) so Excel calculates SUM/charts cleanly.
 * - Strings (including headers, free text, leading-zero IDs, and phone numbers) remain text
 *   with formula-trigger prefixes neutralized.
 */
export function toSafeExcelCellValue(
  value: unknown,
  options?: { isHeader?: boolean; forceText?: boolean }
): string | number {
  if (value === null || value === undefined) return '';
  if (!options?.forceText && !options?.isHeader && typeof value === 'number') {
    return Number.isFinite(value) ? value : 0;
  }
  const str = String(value);
  return neutralizeSpreadsheetFormula(str, { preserveNumericString: false });
}

/**
 * Detects whether a header or column represents an identifier/phone/code that must
 * NEVER be coerced into a JavaScript number (preserving leading zeros & long digit strings).
 */
export function isIdentifierColumnHeader(header: string): boolean {
  const norm = String(header || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!norm) return false;
  return (
    norm.includes('no po') ||
    norm.includes('nomor po') ||
    norm.includes('no order') ||
    norm.includes('no retur') ||
    norm.includes('no faktur') ||
    norm.includes('invoice') ||
    norm.includes('id pelanggan') ||
    norm.includes('kode toko') ||
    norm.includes('kode pelanggan') ||
    norm.includes('kode produk') ||
    norm.includes('sku') ||
    norm.includes('barcode') ||
    norm.includes('telepon') ||
    norm.includes('telp') ||
    norm.includes('no hp') ||
    norm.includes('hp admin') ||
    norm.includes('whatsapp') ||
    norm === 'id' ||
    norm === 'kode'
  );
}
