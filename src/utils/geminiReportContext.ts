import { ClosingDataset, ProcessedOrderRow, ProcessedReturRow } from '../types';
import {
  ClosingPeriodAnalytics,
  computeClosingPeriodAnalytics
} from './closingAnalytics';

export interface IdhAiReportContext {
  generatedAt: string;
  activeOrderFileName: string;
  activeReturFileName: string;
  transaksiPo: {
    totalOrders: number;
    openCount: number;
    confirmedCount: number;
    canceledCount: number;
    followedUpOpenCount: number;
    unfollowedOpenCount: number;
    topAdminsWithOpen: Array<{ admin: string; openCount: number; totalCount: number }>;
    topPrincipalsWithOpen: Array<{ principal: string; prodOk: string; openCount: number; totalCount: number }>;
    byTitikKirim: Array<{ titikKirim: string; totalCount: number; openCount: number; confirmedCount: number }>;
    topOutlets: Array<{ namaPelanggan: string; totalCount: number; openCount: number }>;
    matchedSamples: Array<{
      tglPo: string;
      noPo: string;
      principal: string;
      prodOk: string;
      outlet: string;
      titikKirim: string;
      admin: string;
      status: string;
      followedUp: boolean;
    }>;
  };
  returTukar: {
    totalPengajuan: number;
    totalItemRetur: number;
    totalItemTukar: number;
    totalQtyRetur: number;
    totalQtyTukar: number;
    followedUpCount: number;
    unfollowedCount: number;
    topPrincipals: Array<{ principal: string; pengajuanCount: number; sumRetur: number; sumTukar: number }>;
    byTitikKirim: Array<{ titikKirim: string; pengajuanCount: number }>;
    topOutlets: Array<{ namaPelanggan: string; pengajuanCount: number; sumRetur: number; sumTukar: number }>;
    matchedSamples: Array<{
      idPengajuan: string;
      tgl: string;
      outlet: string;
      principal: string;
      titikKirim: string;
      admin: string;
      sumRetur: number;
      sumTukar: number;
      status: string;
    }>;
  };
  closingIdh: {
    totalAccumulatedRows: number;
    totalFiles: number;
    dateRange: string;
    periods: Record<
      '3m' | '6m' | '1y' | '2y' | 'all',
      {
        periodLabel: string;
        window: string;
        matchedRows: number;
        uniquePoCount: number;
        openRows: number;
        confirmedRows: number;
        canceledRows: number;
        totalAmount: number;
        topDivisions: Array<{ divisi: string; uniquePoCount: number; rowCount: number; sharePoPct: number; topPrincipal: string }>;
        topOutlets: Array<{
          outletName: string;
          titikKirim: string;
          uniquePoCount: number;
          rowCount: number;
          topDivisions: Array<{ divisi: string; uniquePoCount: number; sharePoPct: number }>;
        }>;
      }
    >;
    monthlyTrendLast12: Array<{
      month: string;
      uniquePoCount: number;
      rowCount: number;
      openRows: number;
      totalAmount: number;
    }>;
    matchedOutletsFromQuestion: Array<{
      outletName: string;
      titikKirim: string;
      uniquePoCount: number;
      rowCount: number;
      divisions: Array<{ divisi: string; uniquePoCount: number; rowCount: number; sharePoPct: number }>;
    }>;
  };
}

function extractSearchKeywords(question: string): string[] {
  const stopWords = new Set([
    'yang', 'dan', 'atau', 'dari', 'untuk', 'pada', 'dengan', 'apa', 'saja', 'mana',
    'berapa', 'tolong', 'buatkan', 'buat', 'laporan', 'data', 'closing', 'idh', 'order',
    'transaksi', 'retur', 'tukar', 'divisi', 'toko', 'outlet', 'bulan', 'tahun', 'terakhir',
    'paling', 'banyak', 'terbanyak', 'masih', 'belum', 'open', 'status', 'admin', 'principal',
    'ringkasan', 'summary', 'cek', 'tampilkan', 'lihat', 'ada', 'ini', 'itu', 'di', 'ke'
  ]);
  return (question || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s.-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w))
    .slice(0, 6);
}

function compactPeriod(a: ClosingPeriodAnalytics) {
  return {
    periodLabel: a.periodLabel,
    window: `${a.periodStartLabel} s/d ${a.periodEndLabel}`,
    matchedRows: a.matchedRows,
    uniquePoCount: a.uniquePoCount,
    openRows: a.openRows,
    confirmedRows: a.confirmedRows,
    canceledRows: a.canceledRows,
    totalAmount: Math.round(a.totalAmount),
    topDivisions: a.divisions.slice(0, 8).map((d) => ({
      divisi: d.divisi,
      uniquePoCount: d.uniquePoCount,
      rowCount: d.rowCount,
      sharePoPct: d.sharePoPct,
      topPrincipal: d.topPrincipal
    })),
    topOutlets: a.outlets.slice(0, 10).map((o) => ({
      outletName: o.outletName,
      titikKirim: o.titikKirim,
      uniquePoCount: o.uniquePoCount,
      rowCount: o.rowCount,
      topDivisions: o.divisions.slice(0, 3).map((d) => ({
        divisi: d.divisi,
        uniquePoCount: d.uniquePoCount,
        sharePoPct: d.sharePoPct
      }))
    }))
  };
}

export function buildIdhAiReportContext(params: {
  orders: ProcessedOrderRow[];
  activeOrderFileName: string;
  returRows: ProcessedReturRow[];
  activeReturFileName: string;
  closingDataset: ClosingDataset;
  followUpMap: Map<string, string>;
  followedUpReturIds: Set<string>;
  question: string;
}): IdhAiReportContext {
  const {
    orders,
    activeOrderFileName,
    returRows,
    activeReturFileName,
    closingDataset,
    followUpMap,
    followedUpReturIds,
    question
  } = params;

  const keywords = extractSearchKeywords(question);

  // 1. Transaksi PO Summary
  let openCount = 0;
  let confirmedCount = 0;
  let canceledCount = 0;
  let followedUpOpenCount = 0;

  const adminMap = new Map<string, { openCount: number; totalCount: number }>();
  const princMap = new Map<string, { prodOk: string; openCount: number; totalCount: number }>();
  const tkOrderMap = new Map<string, { totalCount: number; openCount: number; confirmedCount: number }>();
  const outletOrderMap = new Map<string, { totalCount: number; openCount: number }>();
  const matchedOrderSamples: IdhAiReportContext['transaksiPo']['matchedSamples'] = [];

  for (let i = 0; i < orders.length; i++) {
    const r = orders[i];
    const stLower = (r.statusProduk || '').toLowerCase();
    if (r.isStatusBlank) {
      openCount++;
      if (followUpMap.has(r.rowId)) followedUpOpenCount++;
    } else if (stLower === 'confirmed' || stLower === 'valid') {
      confirmedCount++;
    } else if (stLower === 'canceled' || stLower === 'cancelled') {
      canceledCount++;
    }

    const adm = r.admint || '-';
    const aAcc = adminMap.get(adm) || { openCount: 0, totalCount: 0 };
    aAcc.totalCount++;
    if (r.isStatusBlank) aAcc.openCount++;
    adminMap.set(adm, aAcc);

    const pr = r.principal || '-';
    const pAcc = princMap.get(pr) || { prodOk: r.prodOk || '-', openCount: 0, totalCount: 0 };
    pAcc.totalCount++;
    if (r.isStatusBlank) pAcc.openCount++;
    princMap.set(pr, pAcc);

    const tk = r.titikKirim || 'DENPASAR';
    const tAcc = tkOrderMap.get(tk) || { totalCount: 0, openCount: 0, confirmedCount: 0 };
    tAcc.totalCount++;
    if (r.isStatusBlank) tAcc.openCount++;
    else if (stLower === 'confirmed' || stLower === 'valid') tAcc.confirmedCount++;
    tkOrderMap.set(tk, tAcc);

    const out = r.namaPelanggan || '-';
    const oAcc = outletOrderMap.get(out) || { totalCount: 0, openCount: 0 };
    oAcc.totalCount++;
    if (r.isStatusBlank) oAcc.openCount++;
    outletOrderMap.set(out, oAcc);

    if (matchedOrderSamples.length < 20) {
      const matchesKeyword =
        keywords.length === 0
          ? r.isStatusBlank
          : keywords.some((kw) =>
              `${r.noPoIdh} ${r.principal} ${r.prodOk} ${r.namaPelanggan} ${r.admint} ${r.titikKirim} ${r.tglPoIdh}`
                .toLowerCase()
                .includes(kw)
            );
      if (matchesKeyword) {
        matchedOrderSamples.push({
          tglPo: r.tglPoIdh,
          noPo: r.noPoIdh,
          principal: r.principal,
          prodOk: r.prodOk,
          outlet: r.namaPelanggan,
          titikKirim: r.titikKirim,
          admin: r.admint,
          status: r.statusProduk,
          followedUp: followUpMap.has(r.rowId)
        });
      }
    }
  }

  // 2. Retur & Tukar Summary
  let totalItemRetur = 0;
  let totalItemTukar = 0;
  let totalQtyRetur = 0;
  let totalQtyTukar = 0;
  let followedUpReturCount = 0;

  const returPrincMap = new Map<string, { pengajuanCount: number; sumRetur: number; sumTukar: number }>();
  const returTkMap = new Map<string, number>();
  const returOutletMap = new Map<string, { pengajuanCount: number; sumRetur: number; sumTukar: number }>();
  const matchedReturSamples: IdhAiReportContext['returTukar']['matchedSamples'] = [];

  for (let i = 0; i < returRows.length; i++) {
    const r = returRows[i];
    totalItemRetur += r.sumRetur || 0;
    totalItemTukar += r.sumTukar || 0;
    totalQtyRetur += r.totalQtyRetur || 0;
    totalQtyTukar += r.totalQtyTukar || 0;
    if (followedUpReturIds.has(r.idPengajuan)) followedUpReturCount++;

    const pr = r.principal || '-';
    const rp = returPrincMap.get(pr) || { pengajuanCount: 0, sumRetur: 0, sumTukar: 0 };
    rp.pengajuanCount++;
    rp.sumRetur += r.sumRetur || 0;
    rp.sumTukar += r.sumTukar || 0;
    returPrincMap.set(pr, rp);

    const tk = r.titikKirim || 'DENPASAR';
    returTkMap.set(tk, (returTkMap.get(tk) || 0) + 1);

    const out = r.namaPelanggan || '-';
    const ro = returOutletMap.get(out) || { pengajuanCount: 0, sumRetur: 0, sumTukar: 0 };
    ro.pengajuanCount++;
    ro.sumRetur += r.sumRetur || 0;
    ro.sumTukar += r.sumTukar || 0;
    returOutletMap.set(out, ro);

    if (matchedReturSamples.length < 15) {
      const matchesKeyword =
        keywords.length === 0 ||
        keywords.some((kw) =>
          `${r.idPengajuan} ${r.namaPelanggan} ${r.principal} ${r.titikKirim} ${r.admint}`
            .toLowerCase()
            .includes(kw)
        );
      if (matchesKeyword) {
        matchedReturSamples.push({
          idPengajuan: r.idPengajuan,
          tgl: r.tglPengajuan,
          outlet: r.namaPelanggan,
          principal: r.principal,
          titikKirim: r.titikKirim,
          admin: r.admint,
          sumRetur: r.sumRetur,
          sumTukar: r.sumTukar,
          status: r.statusKonfirmasi
        });
      }
    }
  }

  // 3. Closing IDH Multi-Period Summary
  const pAll = computeClosingPeriodAnalytics(closingDataset, 'all');
  const p3m = computeClosingPeriodAnalytics(closingDataset, '3m');
  const p6m = computeClosingPeriodAnalytics(closingDataset, '6m');
  const p1y = computeClosingPeriodAnalytics(closingDataset, '1y');
  const p2y = computeClosingPeriodAnalytics(closingDataset, '2y');

  const matchedOutletsFromQuestion =
    keywords.length === 0
      ? []
      : pAll.outlets
          .filter((o) =>
            keywords.some((kw) => o.outletName.toLowerCase().includes(kw))
          )
          .slice(0, 8)
          .map((o) => ({
            outletName: o.outletName,
            titikKirim: o.titikKirim,
            uniquePoCount: o.uniquePoCount,
            rowCount: o.rowCount,
            divisions: o.divisions.slice(0, 6).map((d) => ({
              divisi: d.divisi,
              uniquePoCount: d.uniquePoCount,
              rowCount: d.rowCount,
              sharePoPct: d.sharePoPct
            }))
          }));

  return {
    generatedAt: new Date().toISOString(),
    activeOrderFileName: activeOrderFileName || '(Belum ada data PO)',
    activeReturFileName: activeReturFileName || '(Belum ada data Retur)',
    transaksiPo: {
      totalOrders: orders.length,
      openCount,
      confirmedCount,
      canceledCount,
      followedUpOpenCount,
      unfollowedOpenCount: Math.max(0, openCount - followedUpOpenCount),
      topAdminsWithOpen: Array.from(adminMap.entries())
        .map(([admin, v]) => ({ admin, ...v }))
        .sort((a, b) => b.openCount - a.openCount || b.totalCount - a.totalCount)
        .slice(0, 12),
      topPrincipalsWithOpen: Array.from(princMap.entries())
        .map(([principal, v]) => ({ principal, ...v }))
        .sort((a, b) => b.openCount - a.openCount || b.totalCount - a.totalCount)
        .slice(0, 12),
      byTitikKirim: Array.from(tkOrderMap.entries())
        .map(([titikKirim, v]) => ({ titikKirim, ...v }))
        .sort((a, b) => b.totalCount - a.totalCount),
      topOutlets: Array.from(outletOrderMap.entries())
        .map(([namaPelanggan, v]) => ({ namaPelanggan, ...v }))
        .sort((a, b) => b.totalCount - a.totalCount)
        .slice(0, 10),
      matchedSamples: matchedOrderSamples
    },
    returTukar: {
      totalPengajuan: returRows.length,
      totalItemRetur,
      totalItemTukar,
      totalQtyRetur,
      totalQtyTukar,
      followedUpCount: followedUpReturCount,
      unfollowedCount: Math.max(0, returRows.length - followedUpReturCount),
      topPrincipals: Array.from(returPrincMap.entries())
        .map(([principal, v]) => ({ principal, ...v }))
        .sort((a, b) => b.pengajuanCount - a.pengajuanCount)
        .slice(0, 10),
      byTitikKirim: Array.from(returTkMap.entries())
        .map(([titikKirim, pengajuanCount]) => ({ titikKirim, pengajuanCount }))
        .sort((a, b) => b.pengajuanCount - a.pengajuanCount),
      topOutlets: Array.from(returOutletMap.entries())
        .map(([namaPelanggan, v]) => ({ namaPelanggan, ...v }))
        .sort((a, b) => b.pengajuanCount - a.pengajuanCount)
        .slice(0, 10),
      matchedSamples: matchedReturSamples
    },
    closingIdh: {
      totalAccumulatedRows: closingDataset.compactLines.length,
      totalFiles: closingDataset.batches.length,
      dateRange: `${pAll.datasetDateMinLabel} s/d ${pAll.datasetDateMaxLabel}`,
      periods: {
        '3m': compactPeriod(p3m),
        '6m': compactPeriod(p6m),
        '1y': compactPeriod(p1y),
        '2y': compactPeriod(p2y),
        all: compactPeriod(pAll)
      },
      monthlyTrendLast12: pAll.monthlyTrend.slice(-12).map((m) => ({
        month: m.label,
        uniquePoCount: m.uniquePoCount,
        rowCount: m.rowCount,
        openRows: m.openRows,
        totalAmount: Math.round(m.totalAmount)
      })),
      matchedOutletsFromQuestion
    }
  };
}
