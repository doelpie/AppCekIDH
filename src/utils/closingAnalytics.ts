import { ClosingDataset } from '../types';
import { formatShortDateDMY, INDONESIAN_MONTH_NAMES, toIsoDateString } from './dateUtils';
import { isStatusBlankOrEmpty } from './lookup';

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
  { key: 'all', label: 'Semua Periode', shortLabel: 'Semua', months: 0 }
];

export interface DivisionMetric {
  divisi: string;
  rowCount: number;
  uniquePoCount: number;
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
  outletName: string;
  titikKirim: string;
  rowCount: number;
  uniquePoCount: number;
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
  label: string; // e.g. "Okt 2026"
  rowCount: number;
  uniquePoCount: number;
  openRows: number;
  confirmedRows: number;
  canceledRows: number;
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
  uniquePoCount: number;
  openRows: number;
  confirmedRows: number;
  canceledRows: number;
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

function parseLooseNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-') return 0;
  const cleaned = trimmed.replace(/[RpIDR\s]/gi, '');
  if (!cleaned) return 0;

  // Handle Indonesian formatting like 1.250.000,50 vs US 1,250,000.50
  const dotCount = (cleaned.match(/\./g) || []).length;
  const commaCount = (cleaned.match(/,/g) || []).length;
  let normalized = cleaned;
  if (dotCount > 1 && commaCount <= 1) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (commaCount > 1 && dotCount <= 1) {
    normalized = cleaned.replace(/,/g, '');
  } else if (dotCount === 1 && commaCount === 1) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (commaCount === 1 && dotCount === 0) {
    const afterComma = cleaned.split(',')[1] || '';
    normalized = afterComma.length === 3 ? cleaned.replace(/,/g, '') : cleaned.replace(',', '.');
  }

  const num = Number(normalized);
  return Number.isFinite(num) ? num : 0;
}

function subtractMonthsIso(isoDate: string, months: number): string {
  if (!isoDate || months <= 0) return '';
  const parts = isoDate.split('-').map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return '';
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  dt.setMonth(dt.getMonth() - months);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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
  period: ClosingPeriodKey = '3m'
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
      openRows: 0,
      confirmedRows: 0,
      canceledRows: 0,
      uniqueOutletsCount: 0,
      uniqueDivisionsCount: 0,
      hasAmountColumn: false,
      amountColumnName: '',
      totalAmount: 0,
      divisions: [],
      outlets: [],
      monthlyTrend: [],
      topPrincipals: [],
      topTitikKirim: []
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
    'Tgl'
  ]);
  const divisiIdx = findHeaderIndex(headers, ['Divisi', 'Division']);
  const outletIdx = findHeaderIndex(headers, [
    'Nama Pelanggan',
    'Nama Outlet',
    'Pelanggan',
    'Outlet',
    'Toko',
    'Customer'
  ]);
  const poIdx = findHeaderIndex(headers, ['IDH #PO', 'Nomor PO', 'No PO', 'No. PO', 'PO']);
  const principalIdx = findHeaderIndex(headers, ['Principal', 'Nama Principal']);
  const prdOkIdx = findHeaderIndex(headers, ['Produk Ok', 'ProdOk', 'Prod Ok']);
  const titikKirimIdx = findHeaderIndex(headers, ['Titik Kirim', 'Depo', 'Area']);
  const statusIdx = findHeaderIndex(headers, ['Status Produk', 'Status Item', 'Status Order', 'Status']);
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
    'Harga Total'
  ]);

  // Pass 1: Determine exact dataset min/max date so 3m/6m/1y/2y anchors reliably to latest data date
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

  const todayIso = new Date().toISOString().slice(0, 10);
  const referenceDateIso = maxDatasetIso || todayIso;
  const cutoffDateIso =
    periodMeta.months > 0 ? subtractMonthsIso(referenceDateIso, periodMeta.months) : '';

  // Pass 2: Aggregate metrics for rows inside the selected period
  const allPoSet = new Set<string>();

  interface DivAcc {
    rowCount: number;
    poSet: Set<string>;
    outlets: Set<string>;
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
    titikKirim: string;
    rowCount: number;
    poSet: Set<string>;
    totalAmount: number;
    divisions: Map<string, OutletDivAcc>;
  }
  interface MonthAcc {
    rowCount: number;
    poSet: Set<string>;
    openRows: number;
    confirmedRows: number;
    canceledRows: number;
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
  let openRows = 0;
  let confirmedRows = 0;
  let canceledRows = 0;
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
    const outletName = rawOutlet && rawOutlet !== '-' ? rawOutlet : '(Tanpa Nama Toko)';

    const rawPo = (poIdx >= 0 ? parts[poIdx] : '').trim();
    const poKey = rawPo || `ROW_${i}`;
    allPoSet.add(poKey);

    const rawPrincipal = (principalIdx >= 0 ? parts[principalIdx] : '').trim() || '-';
    const rawPrdOk = (prdOkIdx >= 0 ? parts[prdOkIdx] : '').trim() || '-';
    const rawTk =
      (titikKirimIdx >= 0 ? parts[titikKirimIdx] : '').trim().toUpperCase() || 'DENPASAR';

    const statusRaw = (statusIdx >= 0 ? parts[statusIdx] : '').trim();
    const statusLower = statusRaw.toLowerCase();
    const isBlank = isStatusBlankOrEmpty(statusRaw);
    if (isBlank) {
      openRows++;
    } else if (statusLower === 'confirmed' || statusLower === 'valid') {
      confirmedRows++;
    } else if (statusLower === 'canceled' || statusLower === 'cancelled') {
      canceledRows++;
    }

    const rowAmt = amountIdx >= 0 ? parseLooseNumber(parts[amountIdx]) : 0;
    totalAmount += rowAmt;

    // 1. Division aggregation
    let dAcc = divMap.get(divisi);
    if (!dAcc) {
      dAcc = {
        rowCount: 0,
        poSet: new Set<string>(),
        outlets: new Set<string>(),
        totalAmount: 0,
        principalCounts: new Map<string, number>()
      };
      divMap.set(divisi, dAcc);
    }
    dAcc.rowCount++;
    dAcc.poSet.add(poKey);
    dAcc.outlets.add(outletName);
    dAcc.totalAmount += rowAmt;
    dAcc.principalCounts.set(rawPrincipal, (dAcc.principalCounts.get(rawPrincipal) || 0) + 1);

    // 2. Outlet aggregation + Outlet->Division breakdown
    let oAcc = outletMap.get(outletName);
    if (!oAcc) {
      oAcc = {
        titikKirim: rawTk,
        rowCount: 0,
        poSet: new Set<string>(),
        totalAmount: 0,
        divisions: new Map<string, OutletDivAcc>()
      };
      outletMap.set(outletName, oAcc);
    }
    oAcc.rowCount++;
    oAcc.poSet.add(poKey);
    oAcc.totalAmount += rowAmt;

    let odAcc = oAcc.divisions.get(divisi);
    if (!odAcc) {
      odAcc = {
        rowCount: 0,
        poSet: new Set<string>(),
        totalAmount: 0,
        principalCounts: new Map<string, number>()
      };
      oAcc.divisions.set(divisi, odAcc);
    }
    odAcc.rowCount++;
    odAcc.poSet.add(poKey);
    odAcc.totalAmount += rowAmt;
    odAcc.principalCounts.set(rawPrincipal, (odAcc.principalCounts.get(rawPrincipal) || 0) + 1);

    // 3. Monthly trend aggregation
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
          totalAmount: 0
        };
        monthMap.set(mKey, mAcc);
      }
      mAcc.rowCount++;
      mAcc.poSet.add(poKey);
      mAcc.totalAmount += rowAmt;
      if (isBlank) mAcc.openRows++;
      else if (statusLower === 'confirmed' || statusLower === 'valid') mAcc.confirmedRows++;
      else if (statusLower === 'canceled' || statusLower === 'cancelled') mAcc.canceledRows++;
    }

    // 4. Principal aggregation
    let pAcc = principalMap.get(rawPrincipal);
    if (!pAcc) {
      pAcc = {
        prdOk: rawPrdOk,
        divisi,
        rowCount: 0,
        poSet: new Set<string>(),
        totalAmount: 0
      };
      principalMap.set(rawPrincipal, pAcc);
    }
    pAcc.rowCount++;
    pAcc.poSet.add(poKey);
    pAcc.totalAmount += rowAmt;

    // 5. Titik Kirim aggregation
    let tAcc = tkMap.get(rawTk);
    if (!tAcc) {
      tAcc = { rowCount: 0, poSet: new Set<string>(), openRows: 0, totalAmount: 0 };
      tkMap.set(rawTk, tAcc);
    }
    tAcc.rowCount++;
    tAcc.poSet.add(poKey);
    if (isBlank) tAcc.openRows++;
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
      sharePoPct: Number(((acc.poSet.size / safePoDenom) * 100).toFixed(1)),
      shareRowPct: Number(((acc.rowCount / safeRowDenom) * 100).toFixed(1)),
      totalAmount: acc.totalAmount,
      uniqueOutlets: acc.outlets.size,
      topPrincipal: findTopMapKey(acc.principalCounts)
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

  const outlets: OutletMetric[] = Array.from(outletMap.entries())
    .map(([outletName, acc]) => {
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
          topPrincipal: findTopMapKey(dAcc.principalCounts)
        }))
        .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);

      const topDiv = divList[0];
      return {
        outletName,
        titikKirim: acc.titikKirim,
        rowCount: acc.rowCount,
        uniquePoCount: acc.poSet.size,
        sharePoPct: Number(((acc.poSet.size / safePoDenom) * 100).toFixed(1)),
        shareRowPct: Number(((acc.rowCount / safeRowDenom) * 100).toFixed(1)),
        totalAmount: acc.totalAmount,
        topDivisi: topDiv ? topDiv.divisi : '-',
        topDivisiPoCount: topDiv ? topDiv.uniquePoCount : 0,
        topDivisiRowCount: topDiv ? topDiv.rowCount : 0,
        divisions: divList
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
      totalAmount: acc.totalAmount
    }));

  const topPrincipals: PrincipalClosingMetric[] = Array.from(principalMap.entries())
    .map(([principal, acc]) => ({
      principal,
      prdOk: acc.prdOk,
      divisi: acc.divisi,
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      totalAmount: acc.totalAmount
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount)
    .slice(0, 15);

  const topTitikKirim: TitikKirimClosingMetric[] = Array.from(tkMap.entries())
    .map(([titikKirim, acc]) => ({
      titikKirim,
      rowCount: acc.rowCount,
      uniquePoCount: acc.poSet.size,
      openRows: acc.openRows,
      totalAmount: acc.totalAmount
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
    openRows,
    confirmedRows,
    canceledRows,
    uniqueOutletsCount: outlets.length,
    uniqueDivisionsCount: divisions.length,
    hasAmountColumn: amountIdx >= 0 && totalAmount > 0,
    amountColumnName: amountIdx >= 0 ? headers[amountIdx] : '',
    totalAmount,
    divisions,
    outlets,
    monthlyTrend,
    topPrincipals,
    topTitikKirim
  };
}

/**
 * Aggregates division rankings across one or more user-selected outlets.
 */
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
          outletCount: 1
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
      shareRowPct: Number(((acc.rowCount / (grandRow || 1)) * 100).toFixed(1))
    }))
    .sort((a, b) => b.uniquePoCount - a.uniquePoCount || b.rowCount - a.rowCount);
}
