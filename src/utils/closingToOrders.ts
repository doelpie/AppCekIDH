import {
  AdminResolutionMode,
  ClosingDataset,
  MasterDepoEntry,
  MasterPcpEntry,
  ProcessedOrderRow,
} from '../types';
import {
  buildLookupIndex,
  resolveEffectivePrincipal,
  resolveOrderAdminAndPhone,
} from './lookup';
import { formatShortDateDMY, isDateWithinRange, toIsoDateString } from './dateUtils';
import { buildOrderBusinessId, classifyOrderStatus } from './parsingUtils';

export interface ClosingExtractOptions {
  onlyOpen?: boolean;
  startDate?: string;
  endDate?: string;
  deduplicate?: boolean;
}

export interface ClosingToOrdersSummary {
  totalClosingRows: number;
  rawOpenRows: number;
  rawConfirmedRows: number;
  rawCanceledRows: number;
  rawUnknownStatusRows: number;
  missingPoRows: number;
  uniqueOpenPoCount: number;
  uniqueAllPoCount: number;
  extractedCount: number;
  hasStatusColumn: boolean;
  statusColumnName: string;
  dateMin: string;
  dateMax: string;
  rows: ProcessedOrderRow[];
}

function findHeaderIndex(headers: string[], candidates: string[]): number {
  const lowerHeaders = headers.map((h) => (h || '').trim().toLowerCase());
  for (const cand of candidates) {
    const idx = lowerHeaders.indexOf(cand.toLowerCase());
    if (idx >= 0) return idx;
  }
  for (const cand of candidates) {
    const target = cand.toLowerCase();
    const idx = lowerHeaders.findIndex((h) => h.includes(target));
    if (idx >= 0) return idx;
  }
  return -1;
}

export function extractOrdersFromClosingDataset(
  dataset: ClosingDataset,
  dpsMaster: MasterPcpEntry[],
  depoMaster: MasterDepoEntry[],
  adminMode: AdminResolutionMode = 'auto',
  options: ClosingExtractOptions = {}
): ClosingToOrdersSummary {
  const onlyOpen = options.onlyOpen !== false;
  const deduplicate = options.deduplicate !== false;
  const startDate = options.startDate || '';
  const endDate = options.endDate || '';

  if (!dataset || !Array.isArray(dataset.compactLines) || dataset.compactLines.length === 0) {
    return {
      totalClosingRows: 0,
      rawOpenRows: 0,
      rawConfirmedRows: 0,
      rawCanceledRows: 0,
      rawUnknownStatusRows: 0,
      missingPoRows: 0,
      uniqueOpenPoCount: 0,
      uniqueAllPoCount: 0,
      extractedCount: 0,
      hasStatusColumn: false,
      statusColumnName: '',
      dateMin: '',
      dateMax: '',
      rows: [],
    };
  }

  const headers = dataset.headers || [];
  const tglPoColIdx = findHeaderIndex(headers, ['TGL PO']);
  const dateColIdx = findHeaderIndex(headers, [
    'Tanggal',
    'Tanggal PO',
    'Tanggal Order',
    'Tanggal Transaksi',
    'Order Date',
    'Date',
    'Tgl',
  ]);
  const poColIdx = findHeaderIndex(headers, [
    'IDH #PO',
    'Nomor PO',
    'No PO',
    'No. PO',
    'No PO IDH',
    'PO',
  ]);
  const statusProdukIdx = findHeaderIndex(headers, [
    'Status Produk',
    'Status Item',
    'Product Status',
  ]);
  const statusFallbackIdx =
    statusProdukIdx >= 0
      ? statusProdukIdx
      : findHeaderIndex(headers, ['Status Order', 'Status']);
  const principalIdx = findHeaderIndex(headers, ['Principal', 'Nama Principal']);
  const productIdx = findHeaderIndex(headers, [
    'Nama Barang',
    'Nama Produk',
    'Produk',
    'Nama Item',
    'Product Name',
    'Product',
  ]);
  const prodOkIdx = findHeaderIndex(headers, ['Produk Ok', 'ProdOk', 'Prod Ok', 'Prd Ok']);
  const customerNameIdx = findHeaderIndex(headers, [
    'Nama Pelanggan',
    'Nama Outlet',
    'Pelanggan',
    'Outlet',
  ]);
  const customerIdIdx = findHeaderIndex(headers, [
    'ID di distributor',
    'IDH ID',
    'ID Pelanggan',
  ]);
  const customerHpIdx = findHeaderIndex(headers, [
    'HP Pelanggan',
    'HP Ter-Verifikasi',
    'No HP Pelanggan',
    'No. HP',
  ]);
  const customerAddrIdx = findHeaderIndex(headers, ['Alamat Pelanggan', 'Alamat']);
  const titikKirimIdx = findHeaderIndex(headers, ['Titik Kirim', 'Depo', 'Area']);

  const lookup = buildLookupIndex(dpsMaster, depoMaster);
  const seenExtractKeys = new Set<string>();
  const duplicateCounters = new Map<string, number>();
  const uniqueOpenPoSet = new Set<string>();
  const uniqueAllPoSet = new Set<string>();

  const rows: ProcessedOrderRow[] = [];
  let rawOpenRows = 0;
  let rawConfirmedRows = 0;
  let rawCanceledRows = 0;
  let rawUnknownStatusRows = 0;
  let missingPoRows = 0;
  let minIso = '';
  let maxIso = '';

  const lines = dataset.compactLines;
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split('\t');

    const rawTglPo = tglPoColIdx >= 0 ? (parts[tglPoColIdx] || '').trim() : '';
    const rawDate = dateColIdx >= 0 ? (parts[dateColIdx] || '').trim() : '';
    const normalizedTgl = formatShortDateDMY(rawTglPo) || formatShortDateDMY(rawDate);
    const resolvedDateStr = normalizedTgl || '-';

    const isoDate = toIsoDateString(normalizedTgl);
    if (isoDate) {
      if (!minIso || isoDate < minIso) minIso = isoDate;
      if (!maxIso || isoDate > maxIso) maxIso = isoDate;
    }

    const poRaw = (poColIdx >= 0 ? parts[poColIdx] : '').trim();
    const rawPrincipal = (principalIdx >= 0 ? parts[principalIdx] : '').trim();
    const rawProduct = (productIdx >= 0 ? parts[productIdx] : '').trim();
    const principalRaw = resolveEffectivePrincipal(rawPrincipal, rawProduct);
    if (!poRaw && !principalRaw && !normalizedTgl) {
      continue;
    }

    const statusRaw = statusFallbackIdx >= 0 ? (parts[statusFallbackIdx] || '').trim() : '';
    const statusKind = classifyOrderStatus(statusRaw);
    const isOpen = statusKind === 'open';

    if (statusKind === 'open') {
      rawOpenRows++;
      if (poRaw) uniqueOpenPoSet.add(poRaw);
    } else if (statusKind === 'confirmed') {
      rawConfirmedRows++;
    } else if (statusKind === 'canceled') {
      rawCanceledRows++;
    } else {
      rawUnknownStatusRows++;
    }

    if (poRaw) uniqueAllPoSet.add(poRaw);
    else missingPoRows++;

    if (onlyOpen && !isOpen) continue;

    if ((startDate || endDate) && !isDateWithinRange(resolvedDateStr, startDate, endDate)) {
      continue;
    }

    const titikKirimRaw =
      (titikKirimIdx >= 0 ? parts[titikKirimIdx] : '').trim().toUpperCase() || 'DENPASAR';
    const statusProdukLabel = isOpen ? 'OPEN' : statusRaw;
    const noPoIdh = poRaw || '-';
    const principalLabel = principalRaw || '-';

    if (deduplicate) {
      const dedupKey = `${noPoIdh}|${principalLabel}|${statusProdukLabel}|${resolvedDateStr}|${titikKirimRaw}`;
      if (seenExtractKeys.has(dedupKey)) continue;
      seenExtractKeys.add(dedupKey);
    }

    const resolved = resolveOrderAdminAndPhone(titikKirimRaw, principalRaw, lookup, adminMode);
    const closingProdOk = prodOkIdx >= 0 ? (parts[prodOkIdx] || '').trim() : '';
    const finalProdOk =
      resolved.prodOk && resolved.prodOk !== '-'
        ? resolved.prodOk
        : closingProdOk && closingProdOk !== '-'
        ? closingProdOk
        : '-';

    const namaPelanggan =
      (customerNameIdx >= 0 ? (parts[customerNameIdx] || '').trim() : '') || '-';
    const idPelanggan = customerIdIdx >= 0 ? (parts[customerIdIdx] || '').trim() : '';
    const hpPelanggan = customerHpIdx >= 0 ? (parts[customerHpIdx] || '').trim() : '';
    const alamatPelanggan = customerAddrIdx >= 0 ? (parts[customerAddrIdx] || '').trim() : '';

    const tupleKey = `${poRaw}|${principalLabel}|${idPelanggan || namaPelanggan}|${titikKirimRaw}|${resolvedDateStr}`;
    const dupSeq = duplicateCounters.get(tupleKey) || 0;
    duplicateCounters.set(tupleKey, dupSeq + 1);

    rows.push({
      rowId: buildOrderBusinessId(
        {
          noPo: poRaw,
          principal: principalLabel,
          idPelanggan,
          namaToko: namaPelanggan,
          titikKirim: titikKirimRaw,
          tanggal: resolvedDateStr,
          produk: rawProduct,
        },
        dupSeq
      ),
      tglPoIdh: resolvedDateStr,
      noPoIdh,
      prodOk: finalProdOk,
      divisi: resolved.divisi !== '-' ? resolved.divisi : undefined,
      principal: principalLabel,
      namaProduk: rawProduct || undefined,
      namaPelanggan,
      idPelanggan: idPelanggan || undefined,
      hpPelanggan: hpPelanggan || undefined,
      alamatPelanggan: alamatPelanggan || undefined,
      titikKirim: titikKirimRaw,
      admint: resolved.admint || '-',
      hpAdmin: resolved.hpAdmin || '',
      adminPhoneWarning: resolved.adminPhoneWarning,
      statusProduk: statusProdukLabel,
      rawStatusProduk: statusRaw,
      statusKind,
      isStatusBlank: isOpen,
      needsStatusReview: statusKind === 'unknown',
      isMissingPo: !poRaw,
    });
  }

  return {
    totalClosingRows: lines.length,
    rawOpenRows,
    rawConfirmedRows,
    rawCanceledRows,
    rawUnknownStatusRows,
    missingPoRows,
    uniqueOpenPoCount: uniqueOpenPoSet.size,
    uniqueAllPoCount: uniqueAllPoSet.size,
    extractedCount: rows.length,
    hasStatusColumn: statusFallbackIdx >= 0,
    statusColumnName: statusFallbackIdx >= 0 ? headers[statusFallbackIdx] : '',
    dateMin: minIso ? formatShortDateDMY(minIso) : '',
    dateMax: maxIso ? formatShortDateDMY(maxIso) : '',
    rows,
  };
}
