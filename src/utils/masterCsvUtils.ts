import Papa from 'papaparse';
import type {
  MasterDepoEntry,
  MasterPcpEntry,
  MasterPrincipalCatalogEntry,
} from '../types';
import { formatSafeCsvCell } from './exportSafety';

export type MasterDatasetType =
  | 'master_pcp'
  | 'master_principal_catalog'
  | 'master_depo';

export type MasterImportTarget = 'auto' | MasterDatasetType;

export interface MasterFieldDiff {
  field: string;
  label: string;
  oldValue: string;
  newValue: string;
}

export interface MasterImportItemSummary {
  rowNumber: number;
  datasetType: MasterDatasetType;
  id: string;
  status: 'added' | 'updated' | 'unchanged' | 'invalid';
  title: string;
  subtitle: string;
  changedFields: MasterFieldDiff[];
  reason?: string;
}

export interface MasterCsvImportResult {
  fileName: string;
  detectedTarget: MasterImportTarget;
  totalRows: number;
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  invalidCount: number;
  countsByType: Record<
    MasterDatasetType,
    { added: number; updated: number; unchanged: number; invalid: number }
  >;
  items: MasterImportItemSummary[];
  warnings: string[];
  mergedDpsList: MasterPcpEntry[];
  mergedDepoList: MasterDepoEntry[];
  mergedPrincipalCatalog: MasterPrincipalCatalogEntry[];
}

export const ALL_MASTER_CSV_HEADERS = [
  'tipe_master',
  'id',
  'titik_kirim',
  'principal',
  'produk_ok',
  'divisi',
  'admin',
  'nd',
  'no_hp',
  'area',
  'alamat',
  'lat_long',
] as const;

export const MASTER_PCP_CSV_HEADERS = [
  'id',
  'titik_kirim',
  'principal',
  'produk_ok',
  'divisi',
  'admin',
  'nd',
  'no_hp',
] as const;

export const MASTER_CATALOG_CSV_HEADERS = [
  'id',
  'principal',
  'produk_ok',
  'divisi',
  'nd',
] as const;

export const MASTER_DEPO_CSV_HEADERS = [
  'id',
  'titik_kirim',
  'area',
  'alamat',
  'lat_long',
  'admin',
  'no_hp',
] as const;

const FORMULA_UNWRAP_REGEX = /^'([\s]*[=+\-@\t\r])/;

/**
 * Unwraps a single leading apostrophe inserted by `neutralizeSpreadsheetFormula`
 * during CSV export so re-importing an unmodified CSV matches existing Master Data identically.
 */
export function unwrapFormulaEscape(value: unknown): string {
  const str = String(value ?? '').trim();
  if (!str) return '';
  if (FORMULA_UNWRAP_REGEX.test(str)) {
    return str.slice(1).trim();
  }
  return str;
}

function trimToMax(value: string, maxLen: number): string {
  const s = value.trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * Ensures IDs strictly comply with Firestore document ID rules (`^[a-zA-Z0-9_\-]+$`, 1-128 chars).
 */
export function sanitizeMasterDocId(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 128);
}

export function resolveDepoRecordId(depo: MasterDepoEntry, fallbackIndex: number): string {
  const fromId = sanitizeMasterDocId(depo.id || '');
  if (fromId) return fromId;
  const fromTk = sanitizeMasterDocId(depo.titikKirim || '');
  if (fromTk) return fromTk;
  return `depo_${fallbackIndex + 1}`;
}

function buildCsvString(headers: readonly string[], rows: Array<Array<string | undefined>>): string {
  const headerLine = headers.map((h) => formatSafeCsvCell(h, { isHeader: true })).join(',');
  const dataLines = rows.map((row) =>
    row.map((cell) => formatSafeCsvCell(cell ?? '')).join(',')
  );
  return '\uFEFF' + [headerLine, ...dataLines].join('\r\n');
}

/**
 * Exports ALL saved Master Data (Master PCP, Master Principal Catalog, and Master Titik Kirim/Depo)
 * into one unified CSV with every column and each record's unique `id`.
 */
export function exportAllMasterToCsv(params: {
  dpsList: MasterPcpEntry[];
  depoList: MasterDepoEntry[];
  principalCatalog: MasterPrincipalCatalogEntry[];
}): string {
  const rows: Array<Array<string | undefined>> = [];

  params.dpsList.forEach((item, idx) => {
    const id = sanitizeMasterDocId(item.id) || `pcp_${idx + 1}`;
    rows.push([
      'master_pcp',
      id,
      item.titikKirim || 'DENPASAR',
      item.principal || '',
      item.prdOk || '',
      item.divisi || '',
      item.admin || '',
      item.nd || '',
      item.noHp || '',
      '',
      '',
      '',
    ]);
  });

  params.principalCatalog.forEach((cat, idx) => {
    const id = sanitizeMasterDocId(cat.id) || `cat_${idx + 1}`;
    rows.push([
      'master_principal_catalog',
      id,
      '',
      cat.principal || '',
      cat.prdOk || '',
      cat.divisi || '',
      '',
      cat.nd || '',
      '',
      '',
      '',
      '',
    ]);
  });

  params.depoList.forEach((depo, idx) => {
    const id = resolveDepoRecordId(depo, idx);
    rows.push([
      'master_depo',
      id,
      depo.titikKirim || '',
      '',
      '',
      '',
      depo.admint || '',
      '',
      depo.noHp || '',
      depo.area || '',
      depo.alamat || '',
      depo.latLong || '',
    ]);
  });

  return buildCsvString(ALL_MASTER_CSV_HEADERS, rows);
}

/**
 * Exports Master PCP (Principal, Produk Ok, Divisi, Admin, ND, Nomor HP & Titik Kirim) with unique `id`.
 */
export function exportMasterPcpToCsv(dpsList: MasterPcpEntry[]): string {
  const rows = dpsList.map((item, idx) => [
    sanitizeMasterDocId(item.id) || `pcp_${idx + 1}`,
    item.titikKirim || 'DENPASAR',
    item.principal || '',
    item.prdOk || '',
    item.divisi || '',
    item.admin || '',
    item.nd || '',
    item.noHp || '',
  ]);
  return buildCsvString(MASTER_PCP_CSV_HEADERS, rows);
}

/**
 * Exports Master Katalog Principal (Principal, Produk Ok, Divisi, ND) with unique `id`.
 */
export function exportMasterPrincipalCatalogToCsv(
  principalCatalog: MasterPrincipalCatalogEntry[]
): string {
  const rows = principalCatalog.map((cat, idx) => [
    sanitizeMasterDocId(cat.id) || `cat_${idx + 1}`,
    cat.principal || '',
    cat.prdOk || '',
    cat.divisi || '',
    cat.nd || '',
  ]);
  return buildCsvString(MASTER_CATALOG_CSV_HEADERS, rows);
}

/**
 * Exports Master Titik Kirim / Depo with unique `id`.
 */
export function exportMasterDepoToCsv(depoList: MasterDepoEntry[]): string {
  const rows = depoList.map((depo, idx) => [
    resolveDepoRecordId(depo, idx),
    depo.titikKirim || '',
    depo.area || '',
    depo.alamat || '',
    depo.latLong || '',
    depo.admint || '',
    depo.noHp || '',
  ]);
  return buildCsvString(MASTER_DEPO_CSV_HEADERS, rows);
}

export function downloadMasterCsv(csvContent: string, filename: string): void {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

function normalizeHeaderKey(rawHeader: string): string {
  return String(rawHeader || '')
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function pickCell(normalizedRow: Record<string, string>, aliases: string[]): string {
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(normalizedRow, alias)) {
      return normalizedRow[alias];
    }
  }
  return '';
}

function hasAnyHeader(headerSet: Set<string>, aliases: string[]): boolean {
  return aliases.some((a) => headerSet.has(a));
}

const HEADER_ALIASES = {
  tipeMaster: ['tipe_master', 'jenis_master', 'master_type', 'type', 'kategori_master', 'tabel'],
  id: ['id', 'id_unik', 'unique_id', 'kode_id', 'master_id', 'doc_id', 'uid'],
  titikKirim: ['titik_kirim', 'nama_titik_kirim', 'depo', 'cabang', 'lokasi'],
  principal: ['principal', 'nama_principal', 'master_principal'],
  prdOk: ['produk_ok', 'prd_ok', 'prod_ok', 'nama_produk_ok', 'kode_produk_ok'],
  divisi: ['divisi', 'nama_divisi', 'division'],
  admin: ['admin', 'admint', 'nama_admin', 'admin_default', 'nama_admin_default', 'pic'],
  nd: ['nd', 'kode_nd'],
  noHp: [
    'no_hp',
    'nomor_hp',
    'hp_admin',
    'nomor_hp_admin',
    'nomor_hp_wa_admin',
    'no_wa',
    'whatsapp',
    'no_telp',
    'telepon',
    'telp',
    'hp',
  ],
  area: ['area', 'kode_area'],
  alamat: ['alamat', 'alamat_lengkap', 'alamat_titik_kirim'],
  latLong: ['lat_long', 'latlong', 'long_lat', 'koordinat', 'long_lat_koordinat'],
};

function parseDatasetTypeValue(raw: string): MasterDatasetType | null {
  const norm = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  if (!norm) return null;
  if (
    norm === 'master_pcp' ||
    norm === 'pcp' ||
    norm === 'dps' ||
    norm === 'master_dps' ||
    norm === 'pcp_admin' ||
    norm === 'master_pcp_admin'
  ) {
    return 'master_pcp';
  }
  if (
    norm === 'master_principal_catalog' ||
    norm === 'principal_catalog' ||
    norm === 'katalog_principal' ||
    norm === 'master_principal' ||
    norm === 'catalog' ||
    norm === 'katalog'
  ) {
    return 'master_principal_catalog';
  }
  if (
    norm === 'master_depo' ||
    norm === 'depo' ||
    norm === 'titik_kirim' ||
    norm === 'master_titik_kirim'
  ) {
    return 'master_depo';
  }
  return null;
}

function inferDatasetTypeFromHeaders(headerSet: Set<string>): MasterDatasetType {
  const hasPrincipal = hasAnyHeader(headerSet, HEADER_ALIASES.principal);
  const hasPrdOk = hasAnyHeader(headerSet, HEADER_ALIASES.prdOk);
  const hasAdmin = hasAnyHeader(headerSet, HEADER_ALIASES.admin);
  const hasNoHp = hasAnyHeader(headerSet, HEADER_ALIASES.noHp);
  const hasTitikKirim = hasAnyHeader(headerSet, HEADER_ALIASES.titikKirim);
  const hasDepoSpecific =
    hasAnyHeader(headerSet, HEADER_ALIASES.area) ||
    hasAnyHeader(headerSet, HEADER_ALIASES.alamat) ||
    hasAnyHeader(headerSet, HEADER_ALIASES.latLong);

  if (hasDepoSpecific && !hasPrincipal && !hasPrdOk) {
    return 'master_depo';
  }
  if (hasAdmin || hasNoHp || hasTitikKirim) {
    return 'master_pcp';
  }
  if (hasPrincipal || hasPrdOk) {
    return 'master_principal_catalog';
  }
  return 'master_pcp';
}

function normVal(v: string | undefined): string {
  return String(v ?? '').trim();
}

function diffFields(
  specs: Array<{ field: string; label: string; oldVal: string | undefined; newVal: string | undefined }>
): MasterFieldDiff[] {
  const diffs: MasterFieldDiff[] = [];
  for (const s of specs) {
    const oldValue = normVal(s.oldVal);
    const newValue = normVal(s.newVal);
    if (oldValue !== newValue) {
      diffs.push({
        field: s.field,
        label: s.label,
        oldValue,
        newValue,
      });
    }
  }
  return diffs;
}

function generateUniqueId(
  prefix: 'pcp_imp' | 'cat_imp' | 'depo_imp',
  usedIds: Set<string>,
  seed: number
): string {
  let seq = seed;
  let candidate = `${prefix}_${Date.now()}_${seq}`;
  while (usedIds.has(candidate)) {
    seq += 1;
    candidate = `${prefix}_${Date.now()}_${seq}`;
  }
  usedIds.add(candidate);
  return candidate;
}

export function getMasterDatasetLabel(type: MasterDatasetType): string {
  switch (type) {
    case 'master_pcp':
      return 'Master PCP, Admin & No HP';
    case 'master_principal_catalog':
      return 'Master Katalog Principal';
    case 'master_depo':
      return 'Master Titik Kirim / Depo';
  }
}

/**
 * Parses a Master CSV string and diffs every row against current Master Data strictly by unique `id`:
 * - Existing `id` + ALL fields identical -> `unchanged` (not updated)
 * - Existing `id` + >=1 field differs -> `updated` (updates ONLY that record)
 * - `id` not found (or blank -> generates new unique `id`) -> `added` (inserts new record)
 * - Existing records absent from CSV are always preserved untouched.
 */
export function parseAndDiffMasterCsv(params: {
  csvText: string;
  fileName: string;
  target: MasterImportTarget;
  existingDpsList: MasterPcpEntry[];
  existingDepoList: MasterDepoEntry[];
  existingPrincipalCatalog: MasterPrincipalCatalogEntry[];
}): MasterCsvImportResult {
  const cleanedText = String(params.csvText || '').replace(/^\uFEFF/, '');
  const parsed = Papa.parse<Record<string, string>>(cleanedText, {
    header: true,
    skipEmptyLines: 'greedy',
  });

  const warnings: string[] = [];
  if (parsed.errors && parsed.errors.length > 0) {
    parsed.errors.slice(0, 5).forEach((err) => {
      warnings.push(
        `Peringatan parser baris ${typeof err.row === 'number' ? err.row + 2 : '?'}: ${err.message}`
      );
    });
  }

  const rawHeaders = parsed.meta.fields || [];
  const headerSet = new Set(rawHeaders.map(normalizeHeaderKey).filter(Boolean));
  const hasTipeMasterCol = hasAnyHeader(headerSet, HEADER_ALIASES.tipeMaster);
  const inferredDefaultType = inferDatasetTypeFromHeaders(headerSet);

  const mergedDpsList: MasterPcpEntry[] = params.existingDpsList.map((item) => ({ ...item }));
  const mergedDepoList: MasterDepoEntry[] = params.existingDepoList.map((item, idx) => ({
    ...item,
    id: resolveDepoRecordId(item, idx),
  }));
  const mergedPrincipalCatalog: MasterPrincipalCatalogEntry[] = params.existingPrincipalCatalog.map(
    (item) => ({ ...item })
  );

  const dpsIndexById = new Map<string, number>();
  mergedDpsList.forEach((item, idx) => {
    const id = sanitizeMasterDocId(item.id);
    if (id) dpsIndexById.set(id, idx);
  });

  const depoIndexById = new Map<string, number>();
  mergedDepoList.forEach((item, idx) => {
    const id = resolveDepoRecordId(item, idx);
    depoIndexById.set(id, idx);
  });

  const catalogIndexById = new Map<string, number>();
  mergedPrincipalCatalog.forEach((item, idx) => {
    const id = sanitizeMasterDocId(item.id);
    if (id) catalogIndexById.set(id, idx);
  });

  const usedDpsIds = new Set<string>(dpsIndexById.keys());
  const usedDepoIds = new Set<string>(depoIndexById.keys());
  const usedCatalogIds = new Set<string>(catalogIndexById.keys());

  // Track original existing records so duplicate IDs within the same CSV still diff cleanly
  const originalDpsById = new Map<string, MasterPcpEntry>(
    params.existingDpsList.map((d) => [sanitizeMasterDocId(d.id), d])
  );
  const originalDepoById = new Map<string, MasterDepoEntry>(
    mergedDepoList.map((d) => [d.id!, d])
  );
  const originalCatalogById = new Map<string, MasterPrincipalCatalogEntry>(
    params.existingPrincipalCatalog.map((c) => [sanitizeMasterDocId(c.id), c])
  );

  const seenInCsvByTypeAndId = new Map<string, number>();
  const items: MasterImportItemSummary[] = [];
  const countsByType: MasterCsvImportResult['countsByType'] = {
    master_pcp: { added: 0, updated: 0, unchanged: 0, invalid: 0 },
    master_principal_catalog: { added: 0, updated: 0, unchanged: 0, invalid: 0 },
    master_depo: { added: 0, updated: 0, unchanged: 0, invalid: 0 },
  };

  const rows = parsed.data || [];

  rows.forEach((rawRow, idx) => {
    const rowNumber = idx + 2; // 1-based CSV line including header
    const normalizedRow: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawRow || {})) {
      const normKey = normalizeHeaderKey(k);
      if (normKey) {
        normalizedRow[normKey] = unwrapFormulaEscape(v);
      }
    }

    // Skip completely empty rows
    const hasAnyValue = Object.values(normalizedRow).some((v) => v.length > 0);
    if (!hasAnyValue) return;

    // Determine datasetType for this row
    let rowType: MasterDatasetType;
    if (params.target !== 'auto') {
      rowType = params.target;
    } else if (hasTipeMasterCol) {
      const rawTypeVal = pickCell(normalizedRow, HEADER_ALIASES.tipeMaster);
      const parsedType = parseDatasetTypeValue(rawTypeVal);
      if (!parsedType) {
        items.push({
          rowNumber,
          datasetType: inferredDefaultType,
          id: pickCell(normalizedRow, HEADER_ALIASES.id) || '-',
          status: 'invalid',
          title: rawTypeVal || '(tipe_master kosong)',
          subtitle: 'Nilai kolom tipe_master tidak dikenali',
          changedFields: [],
          reason: `Nilai tipe_master "${rawTypeVal}" tidak valid. Gunakan: master_pcp, master_principal_catalog, atau master_depo.`,
        });
        countsByType[inferredDefaultType].invalid += 1;
        return;
      }
      rowType = parsedType;
    } else {
      rowType = inferredDefaultType;
    }

    const rawId = pickCell(normalizedRow, HEADER_ALIASES.id);
    const sanitizedId = sanitizeMasterDocId(rawId);
    if (rawId && !sanitizedId) {
      items.push({
        rowNumber,
        datasetType: rowType,
        id: rawId,
        status: 'invalid',
        title: pickCell(normalizedRow, HEADER_ALIASES.principal) || rawId,
        subtitle: getMasterDatasetLabel(rowType),
        changedFields: [],
        reason: 'Format ID unik hanya boleh berisi huruf, angka, tanda hubung (-), atau garis bawah (_).',
      });
      countsByType[rowType].invalid += 1;
      return;
    }

    if (sanitizedId) {
      const dupKey = `${rowType}::${sanitizedId}`;
      const prevRowNum = seenInCsvByTypeAndId.get(dupKey);
      if (prevRowNum !== undefined) {
        warnings.push(
          `ID duplikat "${sanitizedId}" (${getMasterDatasetLabel(rowType)}) ditemukan di baris ${prevRowNum} dan ${rowNumber}; baris terakhir (${rowNumber}) digunakan.`
        );
      }
      seenInCsvByTypeAndId.set(dupKey, rowNumber);
    }

    const hasTitikCol = hasAnyHeader(headerSet, HEADER_ALIASES.titikKirim);
    const hasDivisiCol = hasAnyHeader(headerSet, HEADER_ALIASES.divisi);
    const hasNdCol = hasAnyHeader(headerSet, HEADER_ALIASES.nd);
    const hasNoHpCol = hasAnyHeader(headerSet, HEADER_ALIASES.noHp);
    const hasAreaCol = hasAnyHeader(headerSet, HEADER_ALIASES.area);
    const hasAlamatCol = hasAnyHeader(headerSet, HEADER_ALIASES.alamat);
    const hasLatLongCol = hasAnyHeader(headerSet, HEADER_ALIASES.latLong);
    const hasAdminCol = hasAnyHeader(headerSet, HEADER_ALIASES.admin);

    if (rowType === 'master_pcp') {
      const existing = sanitizedId ? originalDpsById.get(sanitizedId) : undefined;
      const rawTitik = pickCell(normalizedRow, HEADER_ALIASES.titikKirim);
      const principal = trimToMax(pickCell(normalizedRow, HEADER_ALIASES.principal), 160);
      const prdOk = trimToMax(pickCell(normalizedRow, HEADER_ALIASES.prdOk), 160);
      const divisi = hasDivisiCol
        ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.divisi), 120)
        : existing?.divisi || '';
      const admin = trimToMax(pickCell(normalizedRow, HEADER_ALIASES.admin), 120);
      const nd = hasNdCol
        ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.nd), 80)
        : existing?.nd || '';
      const noHp = hasNoHpCol
        ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.noHp), 60)
        : existing?.noHp || '';

      const titikKirim = trimToMax(
        ((hasTitikCol && rawTitik ? rawTitik : '') || existing?.titikKirim || 'DENPASAR').toUpperCase(),
        160
      );

      if (!principal || !prdOk || !admin) {
        const missing: string[] = [];
        if (!principal) missing.push('Principal');
        if (!prdOk) missing.push('Produk Ok');
        if (!admin) missing.push('Admin');
        items.push({
          rowNumber,
          datasetType: rowType,
          id: sanitizedId || '(otomatis)',
          status: 'invalid',
          title: principal || prdOk || `Baris ${rowNumber}`,
          subtitle: `${titikKirim} • ${admin || '-'}`,
          changedFields: [],
          reason: `Kolom wajib kosong: ${missing.join(', ')}.`,
        });
        countsByType[rowType].invalid += 1;
        return;
      }

      if (existing) {
        const nextEntry: MasterPcpEntry = {
          id: sanitizedId,
          titikKirim,
          principal,
          prdOk,
          divisi: divisi || undefined,
          admin,
          nd: nd || undefined,
          noHp: noHp || undefined,
        };
        const diffs = diffFields([
          { field: 'titikKirim', label: 'Titik Kirim', oldVal: existing.titikKirim || 'DENPASAR', newVal: nextEntry.titikKirim },
          { field: 'principal', label: 'Principal', oldVal: existing.principal, newVal: nextEntry.principal },
          { field: 'prdOk', label: 'Produk Ok', oldVal: existing.prdOk, newVal: nextEntry.prdOk },
          { field: 'divisi', label: 'Divisi', oldVal: existing.divisi, newVal: nextEntry.divisi },
          { field: 'admin', label: 'Admin', oldVal: existing.admin, newVal: nextEntry.admin },
          { field: 'nd', label: 'ND', oldVal: existing.nd, newVal: nextEntry.nd },
          { field: 'noHp', label: 'Nomor HP', oldVal: existing.noHp, newVal: nextEntry.noHp },
        ]);

        const existingIdx = dpsIndexById.get(sanitizedId);
        if (diffs.length === 0) {
          // Restore untouched original if a prior duplicate row in CSV had touched it
          if (existingIdx !== undefined) {
            mergedDpsList[existingIdx] = { ...existing };
          }
          items.push({
            rowNumber,
            datasetType: rowType,
            id: sanitizedId,
            status: 'unchanged',
            title: `${principal} (${prdOk})`,
            subtitle: `${titikKirim} • Admin: ${admin}${noHp ? ` • ${noHp}` : ''}`,
            changedFields: [],
          });
          countsByType[rowType].unchanged += 1;
        } else {
          if (existingIdx !== undefined) {
            mergedDpsList[existingIdx] = nextEntry;
          }
          items.push({
            rowNumber,
            datasetType: rowType,
            id: sanitizedId,
            status: 'updated',
            title: `${principal} (${prdOk})`,
            subtitle: `${titikKirim} • Admin: ${admin}${noHp ? ` • ${noHp}` : ''}`,
            changedFields: diffs,
          });
          countsByType[rowType].updated += 1;
        }
      } else {
        const finalId = sanitizedId || generateUniqueId('pcp_imp', usedDpsIds, rowNumber);
        usedDpsIds.add(finalId);
        const newEntry: MasterPcpEntry = {
          id: finalId,
          titikKirim,
          principal,
          prdOk,
          divisi: divisi || undefined,
          admin,
          nd: nd || undefined,
          noHp: noHp || undefined,
        };
        const existingPendingIdx = dpsIndexById.get(finalId);
        if (existingPendingIdx !== undefined) {
          mergedDpsList[existingPendingIdx] = newEntry;
        } else {
          dpsIndexById.set(finalId, mergedDpsList.length);
          mergedDpsList.push(newEntry);
        }
        items.push({
          rowNumber,
          datasetType: rowType,
          id: finalId,
          status: 'added',
          title: `${principal} (${prdOk})`,
          subtitle: `${titikKirim} • Divisi: ${divisi || '-'} • Admin: ${admin}${noHp ? ` • ${noHp}` : ''}`,
          changedFields: [],
        });
        countsByType[rowType].added += 1;
      }
      return;
    }

    if (rowType === 'master_principal_catalog') {
      const existing = sanitizedId ? originalCatalogById.get(sanitizedId) : undefined;
      const principal = trimToMax(pickCell(normalizedRow, HEADER_ALIASES.principal), 160);
      const prdOk = trimToMax(pickCell(normalizedRow, HEADER_ALIASES.prdOk), 160);
      const divisi = hasDivisiCol
        ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.divisi), 120)
        : existing?.divisi || '';
      const nd = hasNdCol
        ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.nd), 80)
        : existing?.nd || '';

      if (!principal || !prdOk) {
        const missing: string[] = [];
        if (!principal) missing.push('Principal');
        if (!prdOk) missing.push('Produk Ok');
        items.push({
          rowNumber,
          datasetType: rowType,
          id: sanitizedId || '(otomatis)',
          status: 'invalid',
          title: principal || prdOk || `Baris ${rowNumber}`,
          subtitle: getMasterDatasetLabel(rowType),
          changedFields: [],
          reason: `Kolom wajib kosong: ${missing.join(', ')}.`,
        });
        countsByType[rowType].invalid += 1;
        return;
      }

      if (existing) {
        const nextEntry: MasterPrincipalCatalogEntry = {
          id: sanitizedId,
          principal,
          prdOk,
          divisi,
          nd: nd || undefined,
        };
        const diffs = diffFields([
          { field: 'principal', label: 'Principal', oldVal: existing.principal, newVal: nextEntry.principal },
          { field: 'prdOk', label: 'Produk Ok', oldVal: existing.prdOk, newVal: nextEntry.prdOk },
          { field: 'divisi', label: 'Divisi', oldVal: existing.divisi, newVal: nextEntry.divisi },
          { field: 'nd', label: 'ND', oldVal: existing.nd, newVal: nextEntry.nd },
        ]);
        const existingIdx = catalogIndexById.get(sanitizedId);
        if (diffs.length === 0) {
          if (existingIdx !== undefined) {
            mergedPrincipalCatalog[existingIdx] = { ...existing };
          }
          items.push({
            rowNumber,
            datasetType: rowType,
            id: sanitizedId,
            status: 'unchanged',
            title: `${principal} (${prdOk})`,
            subtitle: `Divisi: ${divisi || '-'}${nd ? ` • ND: ${nd}` : ''}`,
            changedFields: [],
          });
          countsByType[rowType].unchanged += 1;
        } else {
          if (existingIdx !== undefined) {
            mergedPrincipalCatalog[existingIdx] = nextEntry;
          }
          items.push({
            rowNumber,
            datasetType: rowType,
            id: sanitizedId,
            status: 'updated',
            title: `${principal} (${prdOk})`,
            subtitle: `Divisi: ${divisi || '-'}${nd ? ` • ND: ${nd}` : ''}`,
            changedFields: diffs,
          });
          countsByType[rowType].updated += 1;
        }
      } else {
        const finalId = sanitizedId || generateUniqueId('cat_imp', usedCatalogIds, rowNumber);
        usedCatalogIds.add(finalId);
        const newEntry: MasterPrincipalCatalogEntry = {
          id: finalId,
          principal,
          prdOk,
          divisi,
          nd: nd || undefined,
        };
        const existingPendingIdx = catalogIndexById.get(finalId);
        if (existingPendingIdx !== undefined) {
          mergedPrincipalCatalog[existingPendingIdx] = newEntry;
        } else {
          catalogIndexById.set(finalId, mergedPrincipalCatalog.length);
          mergedPrincipalCatalog.push(newEntry);
        }
        items.push({
          rowNumber,
          datasetType: rowType,
          id: finalId,
          status: 'added',
          title: `${principal} (${prdOk})`,
          subtitle: `Divisi: ${divisi || '-'}${nd ? ` • ND: ${nd}` : ''}`,
          changedFields: [],
        });
        countsByType[rowType].added += 1;
      }
      return;
    }

    // rowType === 'master_depo'
    const existing = sanitizedId ? originalDepoById.get(sanitizedId) : undefined;
    const titikKirim = trimToMax(
      pickCell(normalizedRow, HEADER_ALIASES.titikKirim).toUpperCase(),
      160
    );
    const rawArea = hasAreaCol
      ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.area).toUpperCase(), 160)
      : existing?.area || '';
    const alamat = hasAlamatCol
      ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.alamat), 500)
      : existing?.alamat || '';
    const latLong = hasLatLongCol
      ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.latLong), 120)
      : existing?.latLong || '';
    const admint = hasAdminCol
      ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.admin), 120)
      : existing?.admint || '';
    const noHp = hasNoHpCol
      ? trimToMax(pickCell(normalizedRow, HEADER_ALIASES.noHp), 60)
      : existing?.noHp || '';

    if (!titikKirim) {
      items.push({
        rowNumber,
        datasetType: rowType,
        id: sanitizedId || '(otomatis)',
        status: 'invalid',
        title: `Baris ${rowNumber}`,
        subtitle: getMasterDatasetLabel(rowType),
        changedFields: [],
        reason: 'Kolom wajib kosong: Titik Kirim.',
      });
      countsByType[rowType].invalid += 1;
      return;
    }

    const area = rawArea || existing?.area || titikKirim.slice(0, 3);
    const finalAdmint = admint || existing?.admint || '-';

    if (existing) {
      const nextEntry: MasterDepoEntry = {
        id: sanitizedId,
        titikKirim,
        area,
        alamat: alamat || undefined,
        latLong: latLong || undefined,
        admint: finalAdmint,
        noHp: noHp || undefined,
      };
      const diffs = diffFields([
        { field: 'titikKirim', label: 'Titik Kirim', oldVal: existing.titikKirim, newVal: nextEntry.titikKirim },
        { field: 'area', label: 'Kode Area', oldVal: existing.area, newVal: nextEntry.area },
        { field: 'alamat', label: 'Alamat', oldVal: existing.alamat, newVal: nextEntry.alamat },
        { field: 'latLong', label: 'Long / Lat', oldVal: existing.latLong, newVal: nextEntry.latLong },
        { field: 'admint', label: 'Admin', oldVal: existing.admint, newVal: nextEntry.admint },
        { field: 'noHp', label: 'Nomor HP', oldVal: existing.noHp, newVal: nextEntry.noHp },
      ]);
      const existingIdx = depoIndexById.get(sanitizedId);
      if (diffs.length === 0) {
        if (existingIdx !== undefined) {
          mergedDepoList[existingIdx] = { ...existing };
        }
        items.push({
          rowNumber,
          datasetType: rowType,
          id: sanitizedId,
          status: 'unchanged',
          title: `${titikKirim} (${area})`,
          subtitle: `Admin: ${finalAdmint}${noHp ? ` • ${noHp}` : ''}`,
          changedFields: [],
        });
        countsByType[rowType].unchanged += 1;
      } else {
        if (existingIdx !== undefined) {
          mergedDepoList[existingIdx] = nextEntry;
        }
        items.push({
          rowNumber,
          datasetType: rowType,
          id: sanitizedId,
          status: 'updated',
          title: `${titikKirim} (${area})`,
          subtitle: `Admin: ${finalAdmint}${noHp ? ` • ${noHp}` : ''}`,
          changedFields: diffs,
        });
        countsByType[rowType].updated += 1;
      }
    } else {
      const finalId = sanitizedId || generateUniqueId('depo_imp', usedDepoIds, rowNumber);
      usedDepoIds.add(finalId);
      const newEntry: MasterDepoEntry = {
        id: finalId,
        titikKirim,
        area,
        alamat: alamat || undefined,
        latLong: latLong || undefined,
        admint: finalAdmint,
        noHp: noHp || undefined,
      };
      const existingPendingIdx = depoIndexById.get(finalId);
      if (existingPendingIdx !== undefined) {
        mergedDepoList[existingPendingIdx] = newEntry;
      } else {
        depoIndexById.set(finalId, mergedDepoList.length);
        mergedDepoList.push(newEntry);
      }
      items.push({
        rowNumber,
        datasetType: rowType,
        id: finalId,
        status: 'added',
        title: `${titikKirim} (${area})`,
        subtitle: `Admin: ${finalAdmint}${noHp ? ` • ${noHp}` : ''}`,
        changedFields: [],
      });
      countsByType[rowType].added += 1;
    }
  });

  const addedCount =
    countsByType.master_pcp.added +
    countsByType.master_principal_catalog.added +
    countsByType.master_depo.added;
  const updatedCount =
    countsByType.master_pcp.updated +
    countsByType.master_principal_catalog.updated +
    countsByType.master_depo.updated;
  const unchangedCount =
    countsByType.master_pcp.unchanged +
    countsByType.master_principal_catalog.unchanged +
    countsByType.master_depo.unchanged;
  const invalidCount =
    countsByType.master_pcp.invalid +
    countsByType.master_principal_catalog.invalid +
    countsByType.master_depo.invalid;

  const detectedTarget: MasterImportTarget =
    params.target !== 'auto'
      ? params.target
      : hasTipeMasterCol
      ? 'auto'
      : inferredDefaultType;

  return {
    fileName: params.fileName,
    detectedTarget,
    totalRows: items.length,
    addedCount,
    updatedCount,
    unchangedCount,
    invalidCount,
    countsByType,
    items,
    warnings,
    mergedDpsList,
    mergedDepoList,
    mergedPrincipalCatalog,
  };
}
