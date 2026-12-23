import { ClosingDataset } from '../types';
import {
  formatShortDateDMY,
  getTodayWitaIso,
  INDONESIAN_MONTH_NAMES,
  subtractMonthsIso,
  toIsoDateString,
} from './dateUtils';
import {
  buildStableOutletKey,
  classifyOrderStatus,
  parseNormalizedNumber,
} from './parsingUtils';

export type ClosingPeriodKey = '3m' | '6m' | '1y' | '2y' | 'all';

export const CLOSING_PERIOD_OPTIONS: Array<{
  key: ClosingPeriodKey;
  label: string;
  shortLabel: string;
  months: number;
}> = [
  { key: '3m', label: '3 Bulan Terakhir', shortLabel: '3 Bulan', months: 3 },
  { key: '6m', label: '6 Bulan Terakhir', shortLabel: '6 Bulan', months: 6 },
  { key: '1y', label: '1 Tahun Terakhir', shortLabel: '1 Tahun', months: 12 },
  { key: '2y', label: '2 Tahun Terakhir', shortLabel: '2 Tahun', months: 24 },
  { key: 'all', label: 'Semua Periode', shortLabel: 'Semua', months: 0 },
];

export interface DivisionMetric {
  divisi: string;
  rowCount: number;
  uniquePoCount: number;
  missingPoRowCount: number;
  sharePoPct: number;
  shareRowPct: number;
  totalAmount: number;
  uniqueOutlets: number;
  topPrincipal: string;
}

export interface OutletDivisionBreakdown {
  divisi: string;
  rowCount: number;
  uniquePoCount: number;
  sharePoPct: number;
  shareRowPct: number;
  totalAmount: number;
  topPrincipal: string;
}

export interface OutletMetric {
  /** Stable key separating distinct outlets that share the same display name */
  outletKey: string;
  outletName: string;
  idPelanggan?: string;
  titikKirim: string;
  rowCount: number;
  uniquePoCount: number;
  missingPoRowCount: number;
  sharePoPct: number;
  shareRowPct: number;
  totalAmount: number;
  topDivisi: string;
  topDivisiPoCount: number;
  topDivisiRowCount: number;
  divisions: OutletDivisionBreakdown[];
}

export interface MonthlyClosingPoint {
  monthKey: string; // YYYY-MM
  label: string;
  rowCount: number;
  uniquePoCount: number;
  openRows: number;
  confirmedRows: number;
  canceledRows: number;
  unknownStatusRows: number;
  totalAmount: number;
}

export interface PrincipalClosingMetric {
  principal: string;
  prdOk: string;
  divisi: string;
  rowCount: number;
  uniquePoCount: number;
  totalAmount: number;
}

export interface TitikKirimClosingMetric {
  titikKirim: string;
  rowCount: number;
  uniquePoCount: number;
  openRows: number;
  totalAmount: number;
}

export interface ClosingPeriodAnalytics {
  period: ClosingPeriodKey;
  periodLabel: string;
  referenceDateIso: string;
  cutoffDateIso: string;
  periodStartLabel: string;
  periodEndLabel: string;
  datasetDateMinLabel: string;
  datasetDateMaxLabel: string;
  totalDatasetRows: number;
  matchedRows: number;
  /** Count of distinct NON-BLANK PO numbers only */
  uniquePoCount: number;
  /** Rows in the period with blank/missing PO number (kept separate from uniquePoCount!) */
  missingPoRowCount: number;
  openRows: number;
  confirmedRows: number;
  canceledRows: number;
  unknownStatusRows: number;
  uniqueOutletsCount: number;
  uniqueDivisionsCount: number;
  hasAmountColumn: boolean;
  amountColumnName: string;
  totalAmount: number;
  divisions: DivisionMetric[];
  outlets: OutletMetric[];
  monthlyTrend: MonthlyClosingPoint[];
  topPrincipals: PrincipalClosingMetric[];
  topTitikKirim: TitikKirimClosingMetric[];
}

function findHeaderIndex(headers: string[], candidates: string[]): number {
  const lower = headers.map((h) => (h || '').trim().toLowerCase());
  for (const c of candidates) {
    const idx = lower.indexOf(c.toLowerCase());
    if (idx >= 0) return idx;
  }
  for (const c of candidates) {
    const t = c.toLowerCase();
    const idx = lower.findIndex((h) => h.includes(t));
    if (idx >= 0) return idx;
  }
  return -1;
}

function formatMonthKeyShort(monthKey: string): string {
  const [yStr, mStr] = monthKey.split('-');
  const mIdx = Number(mStr) - 1;
  const monthName = INDONESIAN_MONTH_NAMES[mIdx];
  if (!monthName) return monthKey;
  return `${monthName.slice(0, 3)} ${yStr}`;
}

function findTopMapKey(map: Map<string, number>): string {
  let bestKey = '-';
  let bestCount = -1;
  map.forEach((count, key) => {
    if (count > bestCount) {
      bestCount = count;
      bestKey = key;
    }
  });
  return bestKey;
}

export function computeClosingPeriodAnalytics(
  dataset: ClosingDataset,
  period: ClosingPeriodKey = '3m',
  options?: { referenceDateOverrideIso?: string }
): ClosingPeriodAnalytics {
  const periodMeta =
    CLOSING_PERIOD_OPTIONS.find((p) => p.key === period) || CLOSING_PERIOD_OPTIONS[0];

  if (!dataset || !Array.isArray(dataset.compactLines) || dataset.compactLines.length === 0) {
    return {
      period,
      periodLabel: periodMeta.label,
      referenceDateIso: '',
      cutoffDateIso: '',
      periodStartLabel: '-',
      periodEndLabel: '-',
      datasetDateMinLabel: '-',
      datasetDateMaxLabel: '-',
      totalDatasetRows: 0,
      matchedRows: 0,
      uniquePoCount: 0,
      missingPoRowCount: 0,
      openRows: 0,
      confirmedRows: 0,
      canceledRows: 0,
      unknownStatusRows: 0,
      uniqueOutletsCount: 0,
      uniqueDivisionsCount: 0,
      hasAmountColumn: false,
      amountColumnName: '',
      totalAmount: 0,
      divisions: [],
      outlets: [],
      monthlyTrend: [],
      topPrincipals: [],
      topTitikKirim: [],
    };
  }

  const headers = dataset.headers || [];
  const lines = dataset.compactLines;

  const tglPoIdx = findHeaderIndex(headers, ['TGL PO']);
  const rawDateIdx = findHeaderIndex(headers, [
    'Tanggal',
    'Tanggal PO',
    'Tanggal Order',
    'Tanggal Transaksi',
    'Order Date',
    'Date',
    'Tgl',
  ]);
  const divisiIdx = findHeaderIndex(headers, ['Divisi', 'Division']);
  const outletIdx = findHeaderIndex(headers, [
    'Nama Pelanggan',
    'Nama Outlet',
    'Pelanggan',
    'Outlet',
    'Toko',
    'Customer',
  ]);
  const customerIdIdx = findHeaderIndex(headers, [
    'ID di distributor',
    'ID Pelanggan',
    'IDH ID',
    'Kode Toko',
    'Kode Pelanggan',
  ]);
  const alamatIdx = findHeaderIndex(headers, ['Alamat Pelanggan', 'Alamat']);
  const kotaIdx = findHeaderIndex(headers, ['Kota/Kab Pelanggan', 'Kota']);
  const poIdx = findHeaderIndex(headers, ['IDH #PO', 'Nomor PO', 'No PO', 'No. PO', 'PO']);
  const principalIdx = findHeaderIndex(headers, ['Principal', 'Nama Principal']);
  const prdOkIdx = findHeaderIndex(headers, ['Produk Ok', 'ProdOk', 'Prod Ok']);
  const titikKirimIdx = findHeaderIndex(headers, ['Titik Kirim', 'Depo', 'Area']);
  const statusIdx = findHeaderIndex(headers, [
    'Status Produk',
    'Status Item',
    'Status Order',
    'Status',
  ]);
  const amountIdx = findHeaderIndex(headers, [
    'Total Harga',
    'Grand Total',
    'Total Nilai',
    'Subtotal',
    'Sub Total',
    'Total Order',
    'Total',
    'Nilai',
    'Amount',
    'Harga Total',
  ]);

  // Pass 1: Determine exact dataset min/max date using strict calendar validation
  const dateCache = new Map<string, string>();
  const resolveIso = (raw: string): string => {
    if (!raw) return '';
    const cached = dateCache.get(raw);
    if (cached !== undefined) return cached;
    const iso = toIsoDateString(raw);
    if (dateCache.size < 20000) dateCache.set(raw, iso);
    return iso;
  };

  let minDatasetIso = '';
  let maxDatasetIso = '';
  const lineIsoDates = new Array<string>(lines.length);

  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split('\t');
    const rawDateStr =
      (tglPoIdx >= 0 ? parts[tglPoIdx] : '') || (rawDateIdx >= 0 ? parts[rawDateIdx] : '');
    const iso = resolveIso(rawDateStr || '');
    lineIsoDates[i] = iso;
    if (iso) {
      if (!minDatasetIso || iso < minDatasetIso) minDatasetIso = iso;
      if (!maxDatasetIso || iso > maxDatasetIso) maxDatasetIso = iso;
    }
  }

  // Use Bali WITA (Asia/Makassar) business date as fallback, and month-end clamped subtraction!
  const todayWitaIso = getTodayWitaIso();
  const referenceDateIso = options?.referenceDateOverrideIso || maxDatasetIso || todayWitaIso;
  const cutoffDateIso =
    periodMeta.months > 0 ? subtractMonthsIso(referenceDateIso, periodMeta.months) : '';

  const allPoSet = new Set<string>();

  interface DivAcc {
    rowCount: number;
    poSet: Set<string>;
    missingPoRowCount: number;
    outletKeys: Set<string>;
    totalAmount: number;
    principalCounts: Map<string, number>;
  }
  interface OutletDivAcc {
    rowCount: number;
    poSet: Set<string>;
    totalAmount: number;
    principalCounts: Map<string, number>;
  }
  interface OutletAcc {
    outletKey: string;
    outletName: string;
    idPelanggan?: string;
    titikKirim: string;
    rowCount: number;
    poSet: Set<string>;
    missingPoRowCount: number;
    totalAmount: number;
    divisions: Map<string, OutletDivAcc>;
  }
  interface MonthAcc {
    rowCount: number;
    poSet: Set<string>;
    openRows: number;
    confirmedRows: number;
    canceledRows: number;
    unknownStatusRows: number;
    totalAmount: number;
  }
  interface PrincipalAcc {
    prdOk: string;
    divisi: string;
    rowCount: number;
    poSet: Set<string>;
    totalAmount: number;
  }
  interface TkAcc {
    rowCount: number;
    poSet: Set<string>;
    openRows: number;
    totalAmount: number;
  }

  const divMap = new Map<string, DivAcc>();
  const outletMap = new Map<string, OutletAcc>();
  const monthMap = new Map<string, MonthAcc>();
  const principalMap = new Map<string, PrincipalAcc>();
  const tkMap = new Map<string, TkAcc>();

  let matchedRows = 0;
  let missingPoRowCount = 0;
  let openRows = 0;
  let confirmedRows = 0;
  let canceledRows = 0;
  let unknownStatusRows = 0;
  let totalAmount = 0;
  let matchedMinIso = '';
  let matchedMaxIso = '';

  for (let i = 0; i < lines.length; i++) {
    const iso = lineIsoDates[i];
    if (cutoffDateIso) {
      if (!iso || iso < cutoffDateIso || iso > referenceDateIso) {
        continue;
      }
    }

    matchedRows++;
    if (iso) {
      if (!matchedMinIso || iso < matchedMinIso) matchedMinIso = iso;
      if (!matchedMaxIso || iso > matchedMaxIso) matchedMaxIso = iso;
    }

    const parts = lines[i].split('\t');
    const rawDivisi = (divisiIdx >= 0 ? parts[divisiIdx] : '').trim();
    const divisi = rawDivisi && rawDivisi !== '-' ? rawDivisi : 'Lainnya / Belum Termapping';

    const rawOutlet = (outletIdx >= 0 ? parts[outletIdx] : '').trim();
    const rawCustomerId = (customerIdIdx >= 0 ? parts[customerIdIdx] : '').trim();
    const rawAlamat = (alamatIdx >= 0 ? parts[alamatIdx] : '').trim();
    const rawKota = (kotaIdx >= 0 ? parts[kotaIdx] : '').trim();
    const rawTk =
      (titikKirimIdx >= 0 ? parts[titikKirimIdx] : '').trim().toUpperCase() || 'DENPASAR';

    // Preserve distinct outlets sharing identical display names across different customer IDs or depots!
    const { key: outletKey, displayLabel: outletDisplayLabel } = buildStableOutletKey({
      idPelanggan: rawCustomerId,
      namaToko: rawOutlet && rawOutlet !== '-' ? rawOutlet : '(Tanpa Nama Toko)',
      titikKirim: rawTk,
      alamat: rawAlamat,
      kota: rawKota,
    });

    const rawPo = (poIdx >= 0 ? parts[poIdx] : '').trim();
    const hasPo = Boolean(rawPo && rawPo !== '-');
    if (hasPo) {
      allPoSet.add(rawPo);
    } else {
      missingPoRowCount++;
    }

    const rawPrincipal = (principalIdx >= 0 ? parts[principalIdx] : '').trim() || '-';
    const rawPrdOk = (prdOkIdx >= 0 ? parts[prdOkIdx] : '').trim() || '-';

    const statusRaw = (statusIdx >= 0 ? parts[statusIdx] : '').trim();
    const statusKind = classifyOrderStatus(statusRaw);
    if (statusKind === 'open') openRows++;
    else if (statusKind === 'confirmed') confirmedRows++;
    else if (statusKind === 'canceled') canceledRows++;
    else unknownStatusRows++;

    const rowAmt = amountIdx >= 0 ? parseNormalizedNumber(parts[amountIdx]) : 0;
    totalAmount += rowAmt;

    // 1. Division aggregation
    let dAcc = divMap.get(divisi);
    if (!dAcc) {
      dAcc = {
        rowCount: 0,
        poSet: new Set<string>(),
        missingPoRowCount: 0,
        outletKeys: new Set<string>(),
        totalAmount: 0,
        principalCounts: new Map<string, number>(),
      };
      divMap.set(divisi, dAcc);
    }
    dAcc.rowCount++;
    if (hasPo) dAcc.poSet.add(rawPo);
    else dAcc.missingPoRowCount++;
    dAcc.outletKeys.add(outletKey);
    dAcc.totalAmount += rowAmt;
    dAcc.principalCounts.set(rawPrincipal, (dAcc.principalCounts.get(rawPrincipal) || 0) + 1);

    // 2. Outlet aggregation (keyed by stable outletKey, NEVER rawOutlet alone!)
    let oAcc = outletMap.get(outletKey);
    if (!oAcc) {
      oAcc = {
        outletKey,
        outletName: outletDisplayLabel,
        idPelanggan: rawCustomerId || undefined,
        titikKirim: rawTk,
        rowCount: 0,
        poSet: new Set<string>(),
        missingPoRowCount: 0,
        totalAmount: 0,
        divisions: new Map<string, OutletDivAcc>(),
      };
      outletMap.set(outletKey, oAcc);
    }
    oAcc.rowCount++;
    if (hasPo) oAcc.poSet.add(rawPo);
    else oAcc.missingPoRowCount++;
    oAcc.totalAmount += rowAmt;

    let odAcc = oAcc.divisions.get(divisi);
    if (!odAcc) {
      odAcc = {
        rowCount: 0,
        poSet: new Set<string>(),
        totalAmount: 0,
        principalCounts: new Map<string, number>(),
      };
      oAcc.divisions.set(divisi, odAcc);
    }
    odAcc.rowCount++;
    if (hasPo) odAcc.poSet.add(rawPo);
    odAcc.totalAmount += rowAmt;
    odAcc.principalCounts.set(rawPrincipal, (odAcc.principalCounts.get(rawPrincipal) || 0) + 1);

    // 3. Monthly trend
    if (iso && iso.length >= 7) {
      const mKey = iso.slice(0, 7);
      let mAcc = monthMap.get(mKey);
      if (!mAcc) {
        mAcc = {
          rowCount: 0,
          poSet: new Set<string>(),
          openRows: 0,
          confirmedRows: 0,
          canceledRows: 0,
          unknownStatusRows: 0,
          totalAmount: 0,
        };
        monthMap.set(mKey, mAcc);
      }
      mAcc.rowCount++;
      if (hasPo) mAcc.poSet.add(rawPo);
      mAcc.totalAmount += rowAmt;
      if (statusKind === 'open') mAcc.openRows++;
      else if (statusKind === 'confirmed') mAcc.confirmedRows++;
      else if (statusKind === 'canceled') mAcc.canceledRows++;
      else mAcc.unknownStatusRows++;
    }

    // 4. Principal
    let pAcc = principalMap.get(rawPrincipal);
    if (!pAcc) {
      pAcc = {
        prdOk: rawPrdOk,
        divisi,
        rowCount: 0,
        poSet: new Set<string>(),
        totalAmount: 0,
      };
      principalMap.set(rawPrincipal, pAcc);
    }
    pAcc.rowCount++;
    if (hasPo) pAcc.poSet.add(rawPo);
    pAcc.totalAmount += rowAmt;

    // 5. Titik Kirim
    let tAcc = tkMap.get(rawTk);
    if (!tAcc) {
      tAcc = { rowCount: 0, poSet: new Set<string>(), openRows: 0, totalAmount: 0 };
      tkMap.set(rawTk, tAcc);
    }
    tAcc.rowCount++;
    if (hasPo) tAcc.poSet.add(rawPo);
    if (statusKind === 'open') tAcc.openRows++;
    tAcc.totalAmount += rowAmt;
  }

  const totalUniquePo = allPoSet.size;
  const safeRowDenom = matchedRows || 1;
  const safePoDenom = totalUniquePo || 1;

  const divisions: DivisionMetric[] = Array.from(divMap.entries())
    .map(([divisi, acc]) => ({
      divisi,
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      missingPoRowCount: acc.missingPoRowCount,
      sharePoPct: Number(((acc.poSet.size / safePoDenom) * 100).toFixed(1)),
      shareRowPct: Number(((acc.rowCount / safeRowDenom) * 100).toFixed(1)),
      totalAmount: acc.totalAmount,
      uniqueOutlets: acc.outletKeys.size,
      topPrincipal: findTopMapKey(acc.principalCounts),
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

  const outlets: OutletMetric[] = Array.from(outletMap.values())
    .map((acc) => {
      const outletPoTotal = acc.poSet.size || 1;
      const outletRowTotal = acc.rowCount || 1;
      const divList: OutletDivisionBreakdown[] = Array.from(acc.divisions.entries())
        .map(([divisi, dAcc]) => ({
          divisi,
          rowCount: dAcc.rowCount,
          uniquePoCount: dAcc.poSet.size,
          sharePoPct: Number(((dAcc.poSet.size / outletPoTotal) * 100).toFixed(1)),
          shareRowPct: Number(((dAcc.rowCount / outletRowTotal) * 100).toFixed(1)),
          totalAmount: dAcc.totalAmount,
          topPrincipal: findTopMapKey(dAcc.principalCounts),
        }))
        .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

      const topDiv = divList[0];
      return {
        outletKey: acc.outletKey,
        outletName: acc.outletName,
        idPelanggan: acc.idPelanggan,
        titikKirim: acc.titikKirim,
        rowCount: acc.rowCount,
        uniquePoCount: acc.poSet.size,
        missingPoRowCount: acc.missingPoRowCount,
        sharePoPct: Number(((acc.poSet.size / safePoDenom) * 100).toFixed(1)),
        shareRowPct: Number(((acc.rowCount / safeRowDenom) * 100).toFixed(1)),
        totalAmount: acc.totalAmount,
        topDivisi: topDiv ? topDiv.divisi : '-',
        topDivisiPoCount: topDiv ? topDiv.uniquePoCount : 0,
        topDivisiRowCount: topDiv ? topDiv.rowCount : 0,
        divisions: divList,
      };
    })
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

  const monthlyTrend: MonthlyClosingPoint[] = Array.from(monthMap.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([monthKey, acc]) => ({
      monthKey,
      label: formatMonthKeyShort(monthKey),
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      openRows: acc.openRows,
      confirmedRows: acc.confirmedRows,
      canceledRows: acc.canceledRows,
      unknownStatusRows: acc.unknownStatusRows,
      totalAmount: acc.totalAmount,
    }));

  const topPrincipals: PrincipalClosingMetric[] = Array.from(principalMap.entries())
    .map(([principal, acc]) => ({
      principal,
      prdOk: acc.prdOk,
      divisi: acc.divisi,
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      totalAmount: acc.totalAmount,
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount)
    .slice(0, 15);

  const topTitikKirim: TitikKirimClosingMetric[] = Array.from(tkMap.entries())
    .map(([titikKirim, acc]) => ({
      titikKirim,
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      openRows: acc.openRows,
      totalAmount: acc.totalAmount,
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

  return {
    period,
    periodLabel: periodMeta.label,
    referenceDateIso,
    cutoffDateIso,
    periodStartLabel: matchedMinIso
      ? formatShortDateDMY(matchedMinIso)
      : cutoffDateIso
      ? formatShortDateDMY(cutoffDateIso)
      : '-',
    periodEndLabel: matchedMaxIso
      ? formatShortDateDMY(matchedMaxIso)
      : referenceDateIso
      ? formatShortDateDMY(referenceDateIso)
      : '-',
    datasetDateMinLabel: minDatasetIso ? formatShortDateDMY(minDatasetIso) : '-',
    datasetDateMaxLabel: maxDatasetIso ? formatShortDateDMY(maxDatasetIso) : '-',
    totalDatasetRows: lines.length,
    matchedRows,
    uniquePoCount: totalUniquePo,
    missingPoRowCount,
    openRows,
    confirmedRows,
    canceledRows,
    unknownStatusRows,
    uniqueOutletsCount: outlets.length,
    uniqueDivisionsCount: divisions.length,
    hasAmountColumn: amountIdx >= 0 && totalAmount !== 0,
    amountColumnName: amountIdx >= 0 ? headers[amountIdx] : '',
    totalAmount,
    divisions,
    outlets,
    monthlyTrend,
    topPrincipals,
    topTitikKirim,
  };
}

export function aggregateDivisionsForSelectedOutlets(
  selectedOutlets: OutletMetric[]
): Array<{
  divisi: string;
  rowCount: number;
  uniquePoCount: number;
  totalAmount: number;
  outletCount: number;
  sharePoPct: number;
  shareRowPct: number;
}> {
  if (!selectedOutlets || selectedOutlets.length === 0) return [];
  const map = new Map<
    string,
    { rowCount: number; uniquePoCount: number; totalAmount: number; outletCount: number }
  >();
  let grandPo = 0;
  let grandRow = 0;

  for (const outlet of selectedOutlets) {
    for (const d of outlet.divisions) {
      grandPo += d.uniquePoCount;
      grandRow += d.rowCount;
      const prev = map.get(d.divisi);
      if (prev) {
        prev.rowCount += d.rowCount;
        prev.uniquePoCount += d.uniquePoCount;
        prev.totalAmount += d.totalAmount;
        prev.outletCount += 1;
      } else {
        map.set(d.divisi, {
          rowCount: d.rowCount,
          uniquePoCount: d.uniquePoCount,
          totalAmount: d.totalAmount,
          outletCount: 1,
        });
      }
    }
  }

  return Array.from(map.entries())
    .map(([divisi, acc]) => ({
      divisi,
      rowCount: acc.rowCount,
      uniquePoCount: acc.uniquePoCount,
      totalAmount: acc.totalAmount,
      outletCount: acc.outletCount,
      sharePoPct: Number(((acc.uniquePoCount / (grandPo || 1)) * 100).toFixed(1)),
      shareRowPct: Number(((acc.rowCount / (grandRow || 1)) * 100).toFixed(1)),
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);
}
