import React, { useDeferredValue, useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip
} from 'recharts';
import {
  LayoutDashboard,
  Sparkles,
  ShoppingCart,
  RotateCcw,
  Table2,
  MessageSquare,
  ArrowRight,
  Store,
  Users,
  Layers,
  TrendingUp
} from 'lucide-react';
import {
  ClosingDataset,
  MainTabKey,
  ProcessedOrderRow,
  ProcessedReturRow
} from '../types';
import {
  CLOSING_PERIOD_OPTIONS,
  ClosingPeriodKey,
  computeClosingPeriodAnalytics
} from '../utils/closingAnalytics';
import { isCompletedFollowUpStatus } from '../utils/followUpUtils';

interface DashboardViewProps {
  orders: ProcessedOrderRow[];
  activeOrderFileName: string;
  returRows: ProcessedReturRow[];
  activeReturFileName: string;
  closingDataset: ClosingDataset;
  followUpMap: Map<string, string>;
  followedUpReturIds: Set<string>;
  canSeeTransaksi?: boolean;
  canSeeRetur?: boolean;
  canSeeClosing?: boolean;
  canSeeFollowUp?: boolean;
  canAskGemini?: boolean;
  onNavigateTab: (tab: MainTabKey) => void;
  onOpenFollowUpModal: () => void;
  onOpenGemini: (initialPrompt?: string) => void;
}

const PIE_COLORS = ['#f59e0b', '#005b64', '#94a3b8'];

function fmt(n: number): string {
  return Math.round(n).toLocaleString('id-ID');
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  orders,
  activeOrderFileName,
  returRows,
  activeReturFileName,
  closingDataset,
  followUpMap,
  followedUpReturIds,
  canSeeTransaksi = true,
  canSeeRetur = true,
  canSeeClosing = true,
  canSeeFollowUp = true,
  canAskGemini = true,
  onNavigateTab,
  onOpenFollowUpModal,
  onOpenGemini
}) => {
  const [closingPeriod, setClosingPeriod] = useState<ClosingPeriodKey>('6m');
  const [poChartView, setPoChartView] = useState<'titik_kirim' | 'principal'>('titik_kirim');
  const deferredClosingDataset = useDeferredValue(closingDataset);
  const deferredClosingPeriod = useDeferredValue(closingPeriod);

  const closingAnalytics = useMemo(
    () =>
      canSeeClosing
        ? computeClosingPeriodAnalytics(deferredClosingDataset, deferredClosingPeriod)
        : computeClosingPeriodAnalytics({ headers: [], compactLines: [], batches: [] }, deferredClosingPeriod),
    [deferredClosingDataset, deferredClosingPeriod, canSeeClosing]
  );

  // Compute PO Transaksi metrics
  const poMetrics = useMemo(() => {
    let openCount = 0;
    let confirmedCount = 0;
    let canceledCount = 0;
    let unknownCount = 0;
    let followedOpenCount = 0;

    const adminMap = new Map<string, { open: number; total: number }>();
    const titikMap = new Map<string, { open: number; confirmed: number; total: number }>();
    const principalMap = new Map<string, { open: number; confirmed: number; total: number }>();

    const sourceOrders = canSeeTransaksi ? orders : [];
    for (const row of sourceOrders) {
      const isOpen = row.statusKind ? row.statusKind === 'open' : row.isStatusBlank;
      const isConfirmed =
        row.statusKind
          ? row.statusKind === 'confirmed'
          : (row.statusProduk || '').trim().toLowerCase() === 'confirmed';
      const isCanceled =
        row.statusKind
          ? row.statusKind === 'canceled'
          : (row.statusProduk || '').trim().toLowerCase() === 'canceled';

      if (isOpen) {
        openCount++;
        if (isCompletedFollowUpStatus(followUpMap.get(row.rowId))) followedOpenCount++;
      } else if (isConfirmed) {
        confirmedCount++;
      } else if (isCanceled) {
        canceledCount++;
      } else {
        unknownCount++;
      }

      const adm = row.admint || 'Tidak Terpetakan';
      const aPrev = adminMap.get(adm) || { open: 0, total: 0 };
      aPrev.total++;
      if (isOpen) aPrev.open++;
      adminMap.set(adm, aPrev);

      const tk = row.titikKirim || 'Lainnya';
      const tPrev = titikMap.get(tk) || { open: 0, confirmed: 0, total: 0 };
      tPrev.total++;
      if (isOpen) tPrev.open++;
      if (isConfirmed) tPrev.confirmed++;
      titikMap.set(tk, tPrev);

      const pr = row.prodOk && row.prodOk !== '-' ? row.prodOk : row.principal || 'Lainnya';
      const pPrev = principalMap.get(pr) || { open: 0, confirmed: 0, total: 0 };
      pPrev.total++;
      if (isOpen) pPrev.open++;
      if (isConfirmed) pPrev.confirmed++;
      principalMap.set(pr, pPrev);
    }

    const followUpPct =
      openCount > 0 ? Number(((followedOpenCount / openCount) * 100).toFixed(1)) : 100;

    const statusPieData = [
      { name: 'OPEN (Belum Konfirmasi)', value: openCount },
      { name: 'Confirmed', value: confirmedCount },
      { name: 'Canceled', value: canceledCount }
    ].filter((d) => d.value > 0);

    const byTitikKirim = Array.from(titikMap.entries())
      .map(([name, v]) => ({
        name: name.length > 16 ? `${name.slice(0, 15)}…` : name,
        fullName: name,
        open: v.open,
        confirmed: v.confirmed,
        total: v.total
      }))
      .sort((a, b) => b.open - a.open || b.total - a.total)
      .slice(0, 8);

    const byPrincipal = Array.from(principalMap.entries())
      .map(([name, v]) => ({
        name: name.length > 18 ? `${name.slice(0, 17)}…` : name,
        fullName: name,
        open: v.open,
        confirmed: v.confirmed,
        total: v.total
      }))
      .sort((a, b) => b.open - a.open || b.total - a.total)
      .slice(0, 8);

    const topAdminsOpen = Array.from(adminMap.entries())
      .map(([admin, v]) => ({
        admin,
        open: v.open,
        total: v.total,
        openPct: v.total > 0 ? Number(((v.open / v.total) * 100).toFixed(1)) : 0
      }))
      .filter((a) => a.open > 0)
      .sort((a, b) => b.open - a.open || b.total - a.total)
      .slice(0, 6);

    return {
      total: sourceOrders.length,
      openCount,
      confirmedCount,
      canceledCount,
      unknownCount,
      followedOpenCount,
      unfollowedOpenCount: Math.max(0, openCount - followedOpenCount),
      followUpPct,
      statusPieData,
      byTitikKirim,
      byPrincipal,
      topAdminsOpen
    };
  }, [orders, followUpMap, canSeeTransaksi]);

  // Compute Retur & Tukar metrics
  const returMetrics = useMemo(() => {
    const sourceRetur = canSeeRetur ? returRows : [];
    let followed = 0;
    let totalQtyRetur = 0;
    let totalQtyTukar = 0;
    for (const r of sourceRetur) {
      if (followedUpReturIds.has(r.idPengajuan)) followed++;
      totalQtyRetur += r.sumRetur || 0;
      totalQtyTukar += r.sumTukar || 0;
    }
    return {
      total: sourceRetur.length,
      followed,
      unfollowed: Math.max(0, sourceRetur.length - followed),
      totalQtyRetur,
      totalQtyTukar
    };
  }, [returRows, followedUpReturIds, canSeeRetur]);

  const topDivisionsChart = useMemo(() => {
    return closingAnalytics.divisions.slice(0, 8).map((d) => ({
      name: d.divisi.length > 18 ? `${d.divisi.slice(0, 17)}…` : d.divisi,
      fullName: d.divisi,
      po: d.uniquePoCount,
      rows: d.rowCount,
      sharePct: d.sharePoPct
    }));
  }, [closingAnalytics.divisions]);

  const activePoBarData =
    poChartView === 'titik_kirim' ? poMetrics.byTitikKirim : poMetrics.byPrincipal;

  const topDivisiClosing = closingAnalytics.divisions[0];

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 tracking-tight flex items-center gap-2">
            <LayoutDashboard className="w-6 h-6 text-[#005b64]" />
            <span>Dashboard Ringkasan IDH</span>
          </h1>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {canSeeTransaksi && (
              <>
                Transaksi PO: <strong className="text-slate-700">{fmt(poMetrics.total)}</strong>
                {activeOrderFileName
                  ? ` (${activeOrderFileName.slice(0, 34)}${activeOrderFileName.length > 34 ? '…' : ''})`
                  : ''}
              </>
            )}
            {canSeeRetur && (
              <>
                {canSeeTransaksi ? ' · ' : ''}Retur:{' '}
                <strong className="text-slate-700">{fmt(returMetrics.total)}</strong>
                {activeReturFileName ? ' aktif' : ''}
              </>
            )}
            {canSeeClosing && (
              <>
                {canSeeTransaksi || canSeeRetur ? ' · ' : ''}Closing Akumulatif:{' '}
                <strong className="text-slate-700">{fmt(closingDataset.compactLines.length)} baris</strong>
              </>
            )}
          </p>
        </div>

        {canAskGemini && (
          <button
            type="button"
            onClick={() =>
              onOpenGemini(
                'Buatkan ringkasan eksekutif operasional IDH hari ini sesuai cakupan data yang saya miliki.'
              )
            }
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold transition-colors"
          >
            <Sparkles className="w-4 h-4 text-amber-300" />
            <span>Buat Laporan Instan dengan Gemini</span>
          </button>
        )}
      </div>

      {/* Executive KPI Cards — rendered strictly per allowed menu */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5">
        {canSeeTransaksi && (
          <button
            type="button"
            onClick={() => onNavigateTab('transaksi')}
            className="text-left bg-white border border-slate-200 hover:border-[#005b64] rounded-xl p-4 transition-colors group"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                PO Transaksi OPEN
              </span>
              <ShoppingCart className="w-4 h-4 text-amber-500" />
            </div>
            <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
              {fmt(poMetrics.openCount)}
            </p>
            <p className="text-xs text-slate-500 mt-1 tabular-nums flex items-center justify-between">
              <span>dari {fmt(poMetrics.total)} total PO</span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#005b64] transition-colors" />
            </p>
          </button>
        )}

        {canSeeFollowUp && canSeeTransaksi && (
          <button
            type="button"
            onClick={onOpenFollowUpModal}
            className="text-left bg-white border border-slate-200 hover:border-[#005b64] rounded-xl p-4 transition-colors group"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Progres Follow-Up WA
              </span>
              <MessageSquare className="w-4 h-4 text-[#005b64]" />
            </div>
            <p className="text-2xl font-black text-[#005b64] mt-1.5 tabular-nums">
              {poMetrics.followUpPct}%
            </p>
            <p className="text-xs text-slate-500 mt-1 tabular-nums flex items-center justify-between">
              <span>
                Sudah: {fmt(poMetrics.followedOpenCount)} · Sisa: {fmt(poMetrics.unfollowedOpenCount)}
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#005b64] transition-colors" />
            </p>
          </button>
        )}

        {canSeeRetur && (
          <button
            type="button"
            onClick={() => onNavigateTab('retur')}
            className="text-left bg-white border border-slate-200 hover:border-[#005b64] rounded-xl p-4 transition-colors group"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Retur &amp; Tukar Pending
              </span>
              <RotateCcw className="w-4 h-4 text-amber-600" />
            </div>
            <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
              {fmt(returMetrics.total)}
            </p>
            <p className="text-xs text-slate-500 mt-1 tabular-nums flex items-center justify-between">
              <span>
                Belum FU: {fmt(returMetrics.unfollowed)} · Qty R/T: {fmt(returMetrics.totalQtyRetur)}/{fmt(returMetrics.totalQtyTukar)}
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#005b64] transition-colors" />
            </p>
          </button>
        )}

        {canSeeClosing && (
          <button
            type="button"
            onClick={() => onNavigateTab('closing')}
            className="text-left bg-white border border-slate-200 hover:border-[#005b64] rounded-xl p-4 transition-colors group"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Data Closing ({closingAnalytics.periodLabel})
              </span>
              <Table2 className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="text-2xl font-black text-slate-900 mt-1.5 tabular-nums">
              {fmt(closingAnalytics.uniquePoCount)}{' '}
              <span className="text-xs font-semibold text-slate-500">PO</span>
            </p>
            <p className="text-xs text-slate-500 mt-1 truncate flex items-center justify-between gap-2">
              <span className="truncate">
                {topDivisiClosing
                  ? `Divisi #1: ${topDivisiClosing.divisi} (${topDivisiClosing.sharePoPct}%)`
                  : 'Belum ada data Closing'}
              </span>
              <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#005b64] shrink-0" />
            </p>
          </button>
        )}
      </div>

      {/* Chart Row 1: Monthly Closing Trend + PO Status Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Monthly Closing Trend */}
        {canSeeClosing && (
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <TrendingUp className="w-4 h-4 text-[#005b64]" />
                <span>Tren Bulanan Closing IDH</span>
              </h2>
              <p className="text-[11px] text-slate-500 tabular-nums">
                {closingAnalytics.periodStartLabel} s/d {closingAnalytics.periodEndLabel} ·{' '}
                {fmt(closingAnalytics.matchedRows)} baris
              </p>
            </div>
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 border border-slate-200 rounded-lg text-[11px]">
              {CLOSING_PERIOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setClosingPeriod(opt.key)}
                  className={`px-2 py-1 rounded-md font-bold transition-colors ${
                    closingPeriod === opt.key
                      ? 'bg-white text-[#005b64] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {opt.shortLabel}
                </button>
              ))}
            </div>
          </div>

          {closingAnalytics.monthlyTrend.length === 0 ? (
            <div className="h-[250px] flex flex-col items-center justify-center text-center text-slate-400 space-y-2">
              <p className="text-xs font-semibold text-slate-600">
                Belum ada data Closing IDH untuk ditampilkan pada grafik tren bulanan.
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('closing')}
                className="px-3 py-1.5 rounded-lg bg-[#005b64] text-white text-xs font-bold"
              >
                Upload CSV di Data Closing IDH
              </button>
            </div>
          ) : (
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height={250} minWidth={0}>
                <AreaChart
                  data={closingAnalytics.monthlyTrend}
                  margin={{ top: 8, right: 16, left: 0, bottom: 4 }}
                >
                  <defs>
                    <linearGradient id="closingPoFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#005b64" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#005b64" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v: number) => v.toLocaleString('id-ID')}
                  />
                  <Tooltip
                    formatter={(value: unknown, name: unknown) => [
                      (typeof value === 'number' ? value : Number(value) || 0).toLocaleString('id-ID'),
                      name === 'uniquePoCount' ? 'PO Unik' : 'Total Baris'
                    ]}
                    contentStyle={{ borderRadius: '8px', borderColor: '#cbd5e1', fontSize: '12px' }}
                  />
                  <Area
                    type="monotone"
                    dataKey="uniquePoCount"
                    name="uniquePoCount"
                    stroke="#005b64"
                    strokeWidth={2.5}
                    fill="url(#closingPoFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
        )}

        {/* PO Status Distribution Donut */}
        {canSeeTransaksi && (
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Status PO Transaksi Aktif</h2>
              <p className="text-[11px] text-slate-500">Distribusi OPEN, Confirmed &amp; Canceled</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('transaksi')}
              className="text-[11px] font-bold text-[#005b64] hover:underline"
            >
              Buka Transaksi
            </button>
          </div>

          {poMetrics.total === 0 ? (
            <div className="flex-1 min-h-[250px] flex flex-col items-center justify-center text-center space-y-2">
              <p className="text-xs font-semibold text-slate-600">
                Belum ada file PO Transaksi IDH yang dimuat.
              </p>
              <button
                type="button"
                onClick={() => onNavigateTab('transaksi')}
                className="px-3 py-1.5 rounded-lg bg-[#005b64] text-white text-xs font-bold"
              >
                Upload / Ambil dari Closing
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 items-center gap-3 flex-1">
              <div className="h-[220px] w-full">
                <ResponsiveContainer width="100%" height={220} minWidth={0}>
                  <PieChart>
                    <Pie
                      data={poMetrics.statusPieData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={82}
                      paddingAngle={2}
                      isAnimationActive={false}
                    >
                      {poMetrics.statusPieData.map((entry, idx) => (
                        <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(value: unknown) =>
                        (typeof value === 'number' ? value : Number(value) || 0).toLocaleString('id-ID')
                      }
                      contentStyle={{ borderRadius: '8px', borderColor: '#cbd5e1', fontSize: '12px' }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              <div className="space-y-2.5 text-xs">
                {[
                  { label: 'OPEN (Belum Konfirmasi)', val: poMetrics.openCount, color: '#f59e0b' },
                  { label: 'Confirmed', val: poMetrics.confirmedCount, color: '#005b64' },
                  { label: 'Canceled', val: poMetrics.canceledCount, color: '#94a3b8' }
                ].map((item) => {
                  const pct = poMetrics.total > 0 ? ((item.val / poMetrics.total) * 100).toFixed(1) : '0.0';
                  return (
                    <div key={item.label} className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 last:border-b-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: item.color }}
                        />
                        <span className="text-slate-700 font-medium truncate">{item.label}</span>
                      </div>
                      <div className="text-right shrink-0 tabular-nums">
                        <span className="font-bold text-slate-900">{fmt(item.val)}</span>
                        <span className="text-slate-400 ml-1">({pct}%)</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Chart Row 2: Top Divisions (Closing) + PO OPEN by Titik Kirim / Principal */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Top Divisions Closing */}
        {canSeeClosing && (
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[#005b64]" />
                <span>Divisi Orderan Terbanyak ({closingAnalytics.periodLabel})</span>
              </h2>
              <p className="text-[11px] text-slate-500">Top 8 Divisi berdasarkan jumlah PO Unik Closing</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigateTab('closing')}
              className="text-[11px] font-bold text-[#005b64] hover:underline shrink-0"
            >
              Lihat Analisis Lengkap
            </button>
          </div>

          {topDivisionsChart.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-slate-400">
              Data Closing belum tersedia pada periode ini.
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height={260} minWidth={0}>
                <BarChart
                  data={topDivisionsChart}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 8, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v: number) => v.toLocaleString('id-ID')}
                  />
                  <YAxis
                    type="category"
                    dataKey="name"
                    width={120}
                    tick={{ fontSize: 11, fill: '#334155', fontWeight: 600 }}
                  />
                  <Tooltip
                    formatter={(value: unknown, _name: unknown, item: { payload?: { sharePct?: number; rows?: number } }) => {
                      const num = typeof value === 'number' ? value : Number(value) || 0;
                      return [
                        `${num.toLocaleString('id-ID')} PO (${item?.payload?.sharePct ?? 0}%) · ${item?.payload?.rows?.toLocaleString('id-ID') ?? 0} baris`,
                        'PO Unik'
                      ];
                    }}
                    labelFormatter={(_label: unknown, payload: ReadonlyArray<{ payload?: { fullName?: string } }>) =>
                      payload?.[0]?.payload?.fullName || ''
                    }
                    contentStyle={{ borderRadius: '8px', borderColor: '#cbd5e1', fontSize: '12px' }}
                  />
                  <Bar
                    dataKey="po"
                    fill="#005b64"
                    radius={[0, 4, 4, 0]}
                    maxBarSize={22}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
        )}

        {/* PO Breakdown by Titik Kirim / Principal */}
        {canSeeTransaksi && (
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Beban PO OPEN vs Confirmed
              </h2>
              <p className="text-[11px] text-slate-500">Top 8 berdasarkan jumlah status OPEN terbanyak</p>
            </div>
            <div className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg text-[11px]">
              <button
                type="button"
                onClick={() => setPoChartView('titik_kirim')}
                className={`px-2.5 py-1 rounded-md font-bold transition-colors ${
                  poChartView === 'titik_kirim'
                    ? 'bg-white text-[#005b64] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Per Titik Kirim
              </button>
              <button
                type="button"
                onClick={() => setPoChartView('principal')}
                className={`px-2.5 py-1 rounded-md font-bold transition-colors ${
                  poChartView === 'principal'
                    ? 'bg-white text-[#005b64] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Per Principal
              </button>
            </div>
          </div>

          {activePoBarData.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-xs text-slate-400">
              Belum ada data PO Transaksi IDH yang dimuat.
            </div>
          ) : (
            <div className="h-[260px] w-full">
              <ResponsiveContainer width="100%" height={260} minWidth={0}>
                <BarChart
                  data={activePoBarData}
                  margin={{ top: 4, right: 16, left: 0, bottom: 20 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fontSize: 10, fill: '#475569' }}
                    interval={0}
                    angle={-20}
                    textAnchor="end"
                    height={50}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    tickFormatter={(v: number) => v.toLocaleString('id-ID')}
                  />
                  <Tooltip
                    formatter={(value: unknown, name: unknown) => [
                      (typeof value === 'number' ? value : Number(value) || 0).toLocaleString('id-ID'),
                      name === 'open' ? 'Status OPEN' : 'Confirmed'
                    ]}
                    labelFormatter={(_label: unknown, payload: ReadonlyArray<{ payload?: { fullName?: string } }>) =>
                      payload?.[0]?.payload?.fullName || ''
                    }
                    contentStyle={{ borderRadius: '8px', borderColor: '#cbd5e1', fontSize: '12px' }}
                  />
                  <Bar
                    dataKey="open"
                    stackId="a"
                    fill="#f59e0b"
                    maxBarSize={32}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="confirmed"
                    stackId="a"
                    fill="#005b64"
                    radius={[4, 4, 0, 0]}
                    maxBarSize={32}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
        )}
      </div>

      {/* Actionable Tables Row 3: Top 5 Stores + Top Admins with Pending OPEN PO */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Top 5 Outlets (Closing) */}
        {canSeeClosing && (
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Store className="w-4 h-4 text-[#005b64]" />
              <span>Top 5 Toko Transaksi Terbanyak ({closingAnalytics.periodLabel})</span>
            </h3>
            <button
              type="button"
              onClick={() => onNavigateTab('closing')}
              className="text-[11px] font-bold text-[#005b64] hover:underline"
            >
              Pilih &amp; Bandingkan Toko
            </button>
          </div>
          {closingAnalytics.outlets.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-400">
              Belum ada data Closing IDH untuk menampilkan peringkat toko.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Nama Toko / Outlet</th>
                    <th className="px-3 py-2">Divisi Dominan</th>
                    <th className="px-3 py-2 text-right">PO Unik</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {closingAnalytics.outlets.slice(0, 5).map((o, idx) => (
                    <tr key={o.outletKey} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5 font-bold text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="px-3 py-2.5">
                        <p className="font-bold text-slate-800 truncate max-w-[200px]" title={o.outletName}>
                          {o.outletName}
                        </p>
                        <p className="text-[11px] text-slate-400">{o.titikKirim}</p>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="font-semibold text-slate-700">{o.topDivisi}</span>
                        <span className="text-[11px] text-slate-400 ml-1 tabular-nums">
                          ({fmt(o.topDivisiPoCount)} PO)
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-black text-[#005b64] tabular-nums">
                        {fmt(o.uniquePoCount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}

        {/* Admin Priority Follow-Up */}
        {canSeeTransaksi && (
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <Users className="w-4 h-4 text-amber-600" />
              <span>Prioritas Tindak Lanjut Admin (PO Status OPEN)</span>
            </h3>
            {canAskGemini && (
              <button
                type="button"
                onClick={() =>
                  onOpenGemini(
                    'Buat daftar prioritas tindak lanjut PO OPEN per Titik Kirim dan Principal dari data Transaksi IDH saat ini.'
                  )
                }
                className="text-[11px] font-bold text-[#005b64] hover:underline flex items-center gap-1"
              >
                <Sparkles className="w-3 h-3 text-amber-500" />
                <span>Ringkas via Gemini</span>
              </button>
            )}
          </div>
          {poMetrics.topAdminsOpen.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-400">
              {poMetrics.total === 0
                ? 'Belum ada data PO Transaksi IDH yang dimuat.'
                : 'Semua PO pada data transaksi saat ini sudah terkonfirmasi.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="bg-slate-50 text-[11px] text-slate-500 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">Admin (ADMINT)</th>
                    <th className="px-3 py-2 text-right">PO OPEN</th>
                    <th className="px-3 py-2 text-right">Total PO</th>
                    <th className="px-3 py-2 text-right">Rasio OPEN</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {poMetrics.topAdminsOpen.map((a) => (
                    <tr key={a.admin} className="hover:bg-slate-50">
                      <td className="px-3 py-2.5 font-bold text-slate-800">{a.admin}</td>
                      <td className="px-3 py-2.5 text-right font-black text-amber-600 tabular-nums">
                        {fmt(a.open)}
                      </td>
                      <td className="px-3 py-2.5 text-right text-slate-600 tabular-nums">
                        {fmt(a.total)}
                      </td>
                      <td className="px-3 py-2.5 text-right font-semibold text-slate-700 tabular-nums">
                        {a.openPct.toFixed(1)}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
};
