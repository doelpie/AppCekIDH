import React, { useMemo, useState, useEffect } from 'react';
import { toSafeExcelCellValue } from '../utils/exportSafety';
import { getTodayWitaIso } from '../utils/dateUtils';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Cell
} from 'recharts';
import {
  Calendar,
  TrendingUp,
  Store,
  Layers,
  Search,
  X,
  Download,
  Sparkles,
  CheckSquare,
  Square,
  RotateCcw
} from 'lucide-react';
import { ClosingDataset } from '../types';
import {
  CLOSING_PERIOD_OPTIONS,
  ClosingPeriodKey,
  OutletMetric,
  aggregateDivisionsForSelectedOutlets,
  computeClosingPeriodAnalytics
} from '../utils/closingAnalytics';

interface ClosingPeriodAnalyticsPanelProps {
  dataset: ClosingDataset;
  onShowToast: (msg: string) => void;
  onOpenGemini?: (initialPrompt?: string) => void;
}

const DIVISION_BAR_COLORS = [
  '#005b64',
  '#0d7a85',
  '#14919b',
  '#26a69a',
  '#f39c12',
  '#e67e22',
  '#3b82f6',
  '#6366f1',
  '#64748b',
  '#94a3b8'
];

function formatCompactNumber(val: number): string {
  return Math.round(val).toLocaleString('id-ID');
}

function formatRupiahShort(val: number): string {
  if (!Number.isFinite(val) || val === 0) return 'Rp 0';
  if (Math.abs(val) >= 1_000_000_000) {
    return `Rp ${(val / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} M`;
  }
  if (Math.abs(val) >= 1_000_000) {
    return `Rp ${(val / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} Jt`;
  }
  return `Rp ${Math.round(val).toLocaleString('id-ID')}`;
}

export const ClosingPeriodAnalyticsPanel: React.FC<ClosingPeriodAnalyticsPanelProps> = ({
  dataset,
  onShowToast,
  onOpenGemini
}) => {
  const [period, setPeriod] = useState<ClosingPeriodKey>('3m');
  const [metricMode, setMetricMode] = useState<'po' | 'rows'>('po');
  const [storeSearch, setStoreSearch] = useState('');
  const [selectedStoreKeys, setSelectedStoreKeys] = useState<string[]>([]);
  const [hasUserEditedStores, setHasUserEditedStores] = useState(false);

  const analytics = useMemo(
    () => computeClosingPeriodAnalytics(dataset, period),
    [dataset, period]
  );

  // Auto-select top 3 outlets when period or dataset changes if user hasn't explicitly customized or previous selections vanished
  useEffect(() => {
    const validSet = new Set(analytics.outlets.map((o) => o.outletKey));
    const stillValid = selectedStoreKeys.filter((key) => validSet.has(key));
    if (!hasUserEditedStores || stillValid.length === 0) {
      const defaults = analytics.outlets.slice(0, 3).map((o) => o.outletKey);
      setSelectedStoreKeys(defaults);
    } else if (stillValid.length !== selectedStoreKeys.length) {
      setSelectedStoreKeys(stillValid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analytics.outlets, period]);

  const filteredOutlets = useMemo(() => {
    const q = storeSearch.trim().toLowerCase();
    if (!q) return analytics.outlets.slice(0, 120);
    return analytics.outlets
      .filter(
        (o) =>
          o.outletName.toLowerCase().includes(q) ||
          o.titikKirim.toLowerCase().includes(q) ||
          o.topDivisi.toLowerCase().includes(q)
      )
      .slice(0, 120);
  }, [analytics.outlets, storeSearch]);

  const selectedOutlets = useMemo(() => {
    if (selectedStoreKeys.length === 0) return [] as OutletMetric[];
    const map = new Map<string, OutletMetric>();
    for (const o of analytics.outlets) {
      map.set(o.outletKey, o);
    }
    return selectedStoreKeys
      .map((key) => map.get(key))
      .filter((o): o is OutletMetric => Boolean(o));
  }, [analytics.outlets, selectedStoreKeys]);

  const combinedSelectedStoreDivisions = useMemo(
    () => aggregateDivisionsForSelectedOutlets(selectedOutlets),
    [selectedOutlets]
  );

  const topDivisionsChartData = useMemo(() => {
    return analytics.divisions.slice(0, 10).map((d) => ({
      name: d.divisi.length > 22 ? `${d.divisi.slice(0, 21)}…` : d.divisi,
      fullName: d.divisi,
      value: metricMode === 'po' ? d.uniquePoCount : d.rowCount,
      poCount: d.uniquePoCount,
      rowCount: d.rowCount,
      sharePct: metricMode === 'po' ? d.sharePoPct : d.shareRowPct
    }));
  }, [analytics.divisions, metricMode]);

  const selectedStoreDivChartData = useMemo(() => {
    return combinedSelectedStoreDivisions.slice(0, 10).map((d) => ({
      name: d.divisi.length > 22 ? `${d.divisi.slice(0, 21)}…` : d.divisi,
      fullName: d.divisi,
      value: metricMode === 'po' ? d.uniquePoCount : d.rowCount,
      poCount: d.uniquePoCount,
      rowCount: d.rowCount,
      sharePct: metricMode === 'po' ? d.sharePoPct : d.shareRowPct,
      outletCount: d.outletCount
    }));
  }, [combinedSelectedStoreDivisions, metricMode]);

  const toggleStoreSelection = (outletKey: string) => {
    setHasUserEditedStores(true);
    setSelectedStoreKeys((prev) =>
      prev.includes(outletKey)
        ? prev.filter((item) => item !== outletKey)
        : [...prev, outletKey]
    );
  };

  const handleSelectTopN = (n: number) => {
    setHasUserEditedStores(true);
    setSelectedStoreKeys(analytics.outlets.slice(0, n).map((o) => o.outletKey));
  };

  const handleResetStores = () => {
    setHasUserEditedStores(true);
    setSelectedStoreKeys([]);
  };

  const handleExportExcel = async () => {
    if (analytics.matchedRows === 0) {
      onShowToast('Tidak ada data closing pada periode ini untuk diekspor.');
      return;
    }

    try {
      const mod = await import('exceljs');
      const ExcelJS = (mod.default || mod) as typeof import('exceljs');
      const wb = new ExcelJS.Workbook();
      wb.creator = 'AppCekIDH';
      wb.created = new Date();

      const addSafeSheet = (
        name: string,
        headers: string[],
        rows: Array<Array<string | number>>
      ) => {
        const ws = wb.addWorksheet(name);
        ws.addRow(headers.map((h) => toSafeExcelCellValue(h, { isHeader: true })));
        ws.getRow(1).font = { bold: true };
        for (const r of rows) {
          ws.addRow(
            r.map((val) => {
              if (typeof val === 'number' && Number.isFinite(val)) return val;
              return toSafeExcelCellValue(String(val ?? ''), { isHeader: false, forceText: true });
            })
          );
        }
      };

      const divHeaders = [
        'Peringkat',
        'Periode',
        'Rentang_Tanggal',
        'Divisi',
        'PO_Unik',
        'Baris_Tanpa_PO',
        'Total_Baris',
        'Porsi_PO_Persen',
        'Jumlah_Toko_Aktif',
        'Principal_Utama',
        ...(analytics.hasAmountColumn ? ['Total_Nilai'] : [])
      ];
      addSafeSheet(
        'Ringkasan_Divisi',
        divHeaders,
        analytics.divisions.map((d, idx) => [
          idx + 1,
          analytics.periodLabel,
          `${analytics.periodStartLabel} s/d ${analytics.periodEndLabel}`,
          d.divisi,
          d.uniquePoCount,
          d.missingPoRowCount,
          d.rowCount,
          d.sharePoPct,
          d.uniqueOutlets,
          d.topPrincipal,
          ...(analytics.hasAmountColumn ? [Math.round(d.totalAmount)] : [])
        ])
      );

      const outletHeaders = [
        'Peringkat',
        'Nama_Toko',
        'Titik_Kirim',
        'PO_Unik',
        'Baris_Tanpa_PO',
        'Total_Baris',
        'Porsi_PO_Persen',
        'Divisi_Terbanyak',
        'PO_Divisi_Terbanyak',
        ...(analytics.hasAmountColumn ? ['Total_Nilai'] : [])
      ];
      addSafeSheet(
        'Top_Toko',
        outletHeaders,
        analytics.outlets.slice(0, 500).map((o, idx) => [
          idx + 1,
          o.outletName,
          o.titikKirim,
          o.uniquePoCount,
          o.missingPoRowCount,
          o.rowCount,
          o.sharePoPct,
          o.topDivisi,
          o.topDivisiPoCount,
          ...(analytics.hasAmountColumn ? [Math.round(o.totalAmount)] : [])
        ])
      );

      const detailRows: Array<Array<string | number>> = [];
      for (const o of selectedOutlets) {
        for (const d of o.divisions) {
          detailRows.push([
            o.outletName,
            o.titikKirim,
            o.uniquePoCount,
            d.divisi,
            d.uniquePoCount,
            d.rowCount,
            d.sharePoPct,
            d.topPrincipal
          ]);
        }
      }
      addSafeSheet(
        'Divisi_Toko_Terpilih',
        detailRows.length > 0
          ? [
              'Nama_Toko',
              'Titik_Kirim',
              'Total_PO_Toko',
              'Divisi',
              'PO_Divisi',
              'Baris_Divisi',
              'Porsi_Di_Toko_Persen',
              'Principal_Utama'
            ]
          : ['Info'],
        detailRows.length > 0 ? detailRows : [['Belum ada toko yang dipilih.']]
      );

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      const safePeriod = period.toUpperCase();
      const filename = `Laporan_Closing_IDH_${safePeriod}_${getTodayWitaIso()}.xlsx`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onShowToast(`Laporan Analisis Closing (${analytics.periodLabel}) berhasil diunduh.`);
    } catch (err) {
      onShowToast(
        `Gagal mengekspor laporan Excel: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };

  const topDivision = analytics.divisions[0];
  const topOutlet = analytics.outlets[0];

  return (
    <div className="space-y-4">
      {/* Period Selector & Actions Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Calendar className="w-4 h-4 text-[#005b64]" />
              <span>Laporan Periode Closing IDH — Divisi &amp; Toko Terbanyak</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
              Rentang Aktif: <strong className="text-slate-700">{analytics.periodStartLabel}</strong> s/d{' '}
              <strong className="text-slate-700">{analytics.periodEndLabel}</strong> · Data Tersedia:{' '}
              {analytics.datasetDateMinLabel} s/d {analytics.datasetDateMaxLabel}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Metric Toggle */}
            <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200 text-xs">
              <button
                type="button"
                onClick={() => setMetricMode('po')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                  metricMode === 'po'
                    ? 'bg-white text-[#005b64] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                PO Unik
              </button>
              <button
                type="button"
                onClick={() => setMetricMode('rows')}
                className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                  metricMode === 'rows'
                    ? 'bg-white text-[#005b64] shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Baris Item
              </button>
            </div>

            {onOpenGemini && (
              <button
                type="button"
                onClick={() =>
                  onOpenGemini(
                    `Buatkan analisis lengkap Closing IDH periode ${analytics.periodLabel}: divisi apa yang terbanyak orderannya, 5 toko terbanyak transaksinya, dan divisi dominan di masing-masing toko tersebut.`
                  )
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-300" />
                <span>Tanya Gemini</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportExcel}
              disabled={analytics.matchedRows === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-colors disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5 text-[#005b64]" />
              <span>Export Excel</span>
            </button>
          </div>
        </div>

        {/* Segmented Period Buttons: 3B / 6B / 1T / 2T / Semua */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
          {CLOSING_PERIOD_OPTIONS.map((opt) => {
            const active = period === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setPeriod(opt.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors border ${
                  active
                    ? 'bg-[#005b64] text-white border-[#005b64]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-[#005b64] hover:text-[#005b64]'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Total Order ({analytics.periodLabel})
          </p>
          <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
            {formatCompactNumber(analytics.uniquePoCount)}{' '}
            <span className="text-xs font-semibold text-slate-500">PO</span>
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {formatCompactNumber(analytics.matchedRows)} baris · {formatCompactNumber(analytics.uniqueOutletsCount)} toko aktif
            {analytics.missingPoRowCount > 0
              ? ` · ${formatCompactNumber(analytics.missingPoRowCount)} tanpa No PO`
              : ''}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Divisi Terbanyak Orderannya
          </p>
          <p className="text-lg font-black text-[#005b64] mt-1 truncate" title={topDivision?.divisi || '-'}>
            {topDivision ? topDivision.divisi : '-'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {topDivision
              ? `${formatCompactNumber(topDivision.uniquePoCount)} PO (${topDivision.sharePoPct}%) · ${formatCompactNumber(topDivision.rowCount)} baris`
              : 'Belum ada data di periode ini'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Toko Transaksi Terbanyak
          </p>
          <p className="text-lg font-black text-slate-900 mt-1 truncate" title={topOutlet?.outletName || '-'}>
            {topOutlet ? topOutlet.outletName : '-'}
          </p>
          <p className="text-xs text-slate-500 mt-1 tabular-nums truncate">
            {topOutlet
              ? `${formatCompactNumber(topOutlet.uniquePoCount)} PO · Dominan: ${topOutlet.topDivisi}`
              : 'Belum ada data di periode ini'}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            {analytics.hasAmountColumn ? `Estimasi Nilai (${analytics.amountColumnName})` : 'Status & Cakupan Divisi'}
          </p>
          {analytics.hasAmountColumn ? (
            <>
              <p className="text-xl font-black text-slate-900 mt-1 tabular-nums">
                {formatRupiahShort(analytics.totalAmount)}
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                {analytics.uniqueDivisionsCount} divisi · OPEN: {formatCompactNumber(analytics.openRows)} baris
              </p>
            </>
          ) : (
            <>
              <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">
                {analytics.uniqueDivisionsCount}{' '}
                <span className="text-xs font-semibold text-slate-500">Divisi</span>
              </p>
              <p className="text-xs text-slate-500 mt-1 tabular-nums">
                Confirmed: {formatCompactNumber(analytics.confirmedRows)} · OPEN: {formatCompactNumber(analytics.openRows)}
                {analytics.unknownStatusRows > 0
                  ? ` · Review: ${formatCompactNumber(analytics.unknownStatusRows)}`
                  : ''}
              </p>
            </>
          )}
        </div>
      </div>

      {analytics.matchedRows === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
          <p className="text-sm font-bold text-slate-700">
            Tidak ada data Closing IDH yang masuk pada rentang {analytics.periodLabel}.
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Coba pilih rentang periode lebih panjang (misal 1 Tahun, 2 Tahun, atau Semua Periode).
          </p>
        </div>
      ) : (
        <>
          {/* SECTION 1: Divisi Orderan Terbanyak */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-[#005b64]" />
                <h4 className="text-sm font-bold text-slate-900">
                  Peringkat Divisi Terbanyak Orderannya ({analytics.periodLabel})
                </h4>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">
                Menampilkan {analytics.divisions.length} divisi · Urut berdasarkan{' '}
                {metricMode === 'po' ? 'Jumlah PO Unik' : 'Total Baris Item'}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              {/* Bar Chart Top 10 Divisions */}
              <div className="lg:col-span-6 p-4">
                <p className="text-xs font-bold text-slate-700 mb-3">
                  Grafik Top 10 Divisi ({metricMode === 'po' ? 'PO Unik' : 'Baris Item'})
                </p>
                <div className="h-[320px] w-full">
                  <ResponsiveContainer width="100%" height={320} minWidth={0}>
                    <BarChart
                      data={topDivisionsChartData}
                      layout="vertical"
                      margin={{ top: 4, right: 24, left: 10, bottom: 4 }}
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
                        width={130}
                        tick={{ fontSize: 11, fill: '#334155', fontWeight: 600 }}
                      />
                      <Tooltip
                        formatter={(value: unknown, _name: unknown, item: { payload?: { poCount?: number; rowCount?: number; sharePct?: number } }) => {
                          const p = item?.payload;
                          const num = typeof value === 'number' ? value : Number(value) || 0;
                          return [
                            `${num.toLocaleString('id-ID')} (${p?.sharePct ?? 0}%) · ${p?.poCount?.toLocaleString('id-ID') ?? 0} PO / ${p?.rowCount?.toLocaleString('id-ID') ?? 0} baris`,
                            metricMode === 'po' ? 'PO Unik' : 'Baris Item'
                          ];
                        }}
                        labelFormatter={(_label: unknown, payload: ReadonlyArray<{ payload?: { fullName?: string } }>) =>
                          payload?.[0]?.payload?.fullName || ''
                        }
                        contentStyle={{
                          borderRadius: '8px',
                          borderColor: '#cbd5e1',
                          fontSize: '12px'
                        }}
                      />
                      <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={24} isAnimationActive={false}>
                        {topDivisionsChartData.map((entry, idx) => (
                          <Cell
                            key={entry.fullName}
                            fill={DIVISION_BAR_COLORS[idx % DIVISION_BAR_COLORS.length]}
                          />
                        ))}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              {/* Ranked Division Table */}
              <div className="lg:col-span-6 overflow-x-auto max-h-[372px] overflow-y-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="sticky top-0 bg-slate-50 text-slate-600 font-bold border-b border-slate-200 z-10">
                    <tr>
                      <th className="px-3 py-2.5 w-9 text-center">#</th>
                      <th className="px-3 py-2.5">Divisi</th>
                      <th className="px-3 py-2.5 text-right">PO Unik</th>
                      <th className="px-3 py-2.5 text-right">Baris</th>
                      <th className="px-3 py-2.5 text-right">Porsi</th>
                      <th className="px-3 py-2.5 text-right">Toko</th>
                      <th className="px-3 py-2.5">Principal Utama</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analytics.divisions.map((d, idx) => (
                      <tr key={d.divisi} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2 text-center font-bold text-slate-400 tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2 font-bold text-slate-800">{d.divisi}</td>
                        <td className="px-3 py-2 text-right font-bold text-[#005b64] tabular-nums">
                          {formatCompactNumber(d.uniquePoCount)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600 tabular-nums">
                          {formatCompactNumber(d.rowCount)}
                        </td>
                        <td className="px-3 py-2 text-right text-slate-700 font-semibold tabular-nums">
                          {(metricMode === 'po' ? d.sharePoPct : d.shareRowPct).toFixed(1)}%
                        </td>
                        <td className="px-3 py-2 text-right text-slate-600 tabular-nums">
                          {formatCompactNumber(d.uniqueOutlets)}
                        </td>
                        <td className="px-3 py-2 text-slate-600 truncate max-w-[160px]" title={d.topPrincipal}>
                          {d.topPrincipal}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* SECTION 2: Pilih Toko Terbanyak & Analisis Divisi Dominan di Toko Tersebut */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Store className="w-4 h-4 text-[#005b64]" />
                <h4 className="text-sm font-bold text-slate-900">
                  Pilih Toko Transaksi Terbanyak &amp; Cek Divisi yang Paling Banyak Diambil
                </h4>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="text-slate-500 mr-1 tabular-nums">
                  Terpilih: <strong className="text-[#005b64]">{selectedOutlets.length}</strong> toko
                </span>
                <button
                  type="button"
                  onClick={() => handleSelectTopN(5)}
                  className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:border-[#005b64] hover:text-[#005b64] font-semibold text-slate-700"
                >
                  Pilih Top 5
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTopN(10)}
                  className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:border-[#005b64] hover:text-[#005b64] font-semibold text-slate-700"
                >
                  Pilih Top 10
                </button>
                <button
                  type="button"
                  onClick={handleResetStores}
                  className="px-2 py-1 rounded-md bg-white border border-slate-200 hover:bg-slate-100 text-slate-600 flex items-center gap-1"
                  title="Kosongkan pilihan toko"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
              {/* Left 5 cols: Searchable Multi-Select Store List */}
              <div className="lg:col-span-5 p-4 flex flex-col">
                <div className="relative mb-3">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={storeSearch}
                    onChange={(e) => setStoreSearch(e.target.value)}
                    placeholder="Cari nama toko, titik kirim, atau divisi..."
                    className="w-full pl-8 pr-8 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-[#005b64] focus:bg-white"
                  />
                  {storeSearch && (
                    <button
                      type="button"
                      onClick={() => setStoreSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-500 mb-2 px-1">
                  <span>Klik toko untuk mencentang / membandingkan</span>
                  <span className="tabular-nums">
                    {filteredOutlets.length} dari {analytics.outlets.length} toko
                  </span>
                </div>

                <div className="flex-1 max-h-[540px] overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {filteredOutlets.length === 0 ? (
                    <p className="text-xs text-slate-400 text-center py-8">
                      Toko tidak ditemukan.
                    </p>
                  ) : (
                    filteredOutlets.map((outlet, idx) => {
                      const isChecked = selectedStoreKeys.includes(outlet.outletKey);
                      return (
                        <button
                          key={outlet.outletKey}
                          type="button"
                          onClick={() => toggleStoreSelection(outlet.outletKey)}
                          className={`w-full text-left px-3 py-2.5 flex items-start gap-2.5 transition-colors ${
                            isChecked ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="mt-0.5 shrink-0 text-[#005b64]">
                            {isChecked ? (
                              <CheckSquare className="w-4 h-4" />
                            ) : (
                              <Square className="w-4 h-4 text-slate-300" />
                            )}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-800 truncate">
                                <span className="text-slate-400 font-semibold mr-1 tabular-nums">
                                  #{idx + 1}
                                </span>
                                {outlet.outletName}
                              </span>
                              <span className="text-xs font-black text-[#005b64] shrink-0 tabular-nums">
                                {metricMode === 'po'
                                  ? `${formatCompactNumber(outlet.uniquePoCount)} PO`
                                  : `${formatCompactNumber(outlet.rowCount)} brs`}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5 truncate tabular-nums">
                              {outlet.titikKirim} · Dominan:{' '}
                              <strong className="text-slate-700">{outlet.topDivisi}</strong> (
                              {formatCompactNumber(outlet.topDivisiPoCount)} PO)
                            </p>
                          </div>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right 7 cols: Division Breakdown for Selected Stores */}
              <div className="lg:col-span-7 p-4 space-y-4">
                {selectedOutlets.length === 0 ? (
                  <div className="py-16 text-center text-slate-500 space-y-2">
                    <TrendingUp className="w-8 h-8 mx-auto text-slate-300" />
                    <p className="text-sm font-bold text-slate-700">
                      Pilih satu atau beberapa toko di sebelah kiri
                    </p>
                    <p className="text-xs max-w-md mx-auto">
                      Centang toko yang ingin dianalisis untuk melihat divisi apa saja yang paling
                      banyak diambil oleh toko tersebut.
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Combined Chart across Selected Stores */}
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                        <p className="text-xs font-bold text-slate-800">
                          Gabungan Divisi Terbanyak dari {selectedOutlets.length} Toko Terpilih
                        </p>
                        {onOpenGemini && (
                          <button
                            type="button"
                            onClick={() => {
                              const names = selectedOutlets
                                .slice(0, 5)
                                .map((o) => o.outletName)
                                .join(', ');
                              onOpenGemini(
                                `Analisis transaksi periode ${analytics.periodLabel} khusus untuk toko berikut: ${names}. Divisi apa saja yang paling banyak diambil masing-masing toko dan peluang cross-selling apa yang terlihat?`
                              );
                            }}
                            className="text-[11px] font-bold text-[#005b64] hover:underline flex items-center gap-1"
                          >
                            <Sparkles className="w-3 h-3 text-amber-500" />
                            <span>Analisis Toko Terpilih dengan Gemini</span>
                          </button>
                        )}
                      </div>

                      <div className="h-[230px] w-full">
                        <ResponsiveContainer width="100%" height={230} minWidth={0}>
                          <BarChart
                            data={selectedStoreDivChartData}
                            layout="vertical"
                            margin={{ top: 4, right: 24, left: 10, bottom: 4 }}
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
                              width={125}
                              tick={{ fontSize: 11, fill: '#334155', fontWeight: 600 }}
                            />
                            <Tooltip
                              formatter={(value: unknown, _name: unknown, item: { payload?: { sharePct?: number; outletCount?: number } }) => {
                                const num = typeof value === 'number' ? value : Number(value) || 0;
                                return [
                                  `${num.toLocaleString('id-ID')} (${item?.payload?.sharePct ?? 0}%) · diambil ${item?.payload?.outletCount ?? 0} toko`,
                                  metricMode === 'po' ? 'PO Unik' : 'Baris Item'
                                ];
                              }}
                              labelFormatter={(_label: unknown, payload: ReadonlyArray<{ payload?: { fullName?: string } }>) =>
                                payload?.[0]?.payload?.fullName || ''
                              }
                              contentStyle={{
                                borderRadius: '8px',
                                borderColor: '#cbd5e1',
                                fontSize: '12px'
                              }}
                            />
                            <Bar dataKey="value" radius={[0, 4, 4, 0]} maxBarSize={22} fill="#005b64" isAnimationActive={false}>
                              {selectedStoreDivChartData.map((entry, idx) => (
                                <Cell
                                  key={entry.fullName}
                                  fill={idx === 0 ? '#005b64' : idx === 1 ? '#f39c12' : '#14919b'}
                                />
                              ))}
                            </Bar>
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>

                    {/* Per-Store Detailed Division Ranking */}
                    <div className="space-y-3 max-h-[340px] overflow-y-auto pr-1">
                      <p className="text-xs font-bold text-slate-700 sticky top-0 bg-white py-1 border-b border-slate-100">
                        Rincian Divisi Terbanyak per Toko Terpilih
                      </p>
                      {selectedOutlets.map((outlet) => (
                        <div
                          key={outlet.outletKey}
                          className="border border-slate-200 rounded-lg overflow-hidden"
                        >
                          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-slate-900 truncate">
                                {outlet.outletName}
                              </p>
                              <p className="text-[11px] text-slate-500 tabular-nums">
                                {outlet.titikKirim} · Total {formatCompactNumber(outlet.uniquePoCount)} PO ({formatCompactNumber(outlet.rowCount)} baris)
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => toggleStoreSelection(outlet.outletKey)}
                              className="text-[11px] text-slate-400 hover:text-rose-600 font-semibold"
                            >
                              Lepas
                            </button>
                          </div>

                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-left border-collapse">
                              <thead className="bg-white text-[11px] text-slate-500 border-b border-slate-100">
                                <tr>
                                  <th className="px-3 py-1.5 font-semibold">Divisi</th>
                                  <th className="px-3 py-1.5 font-semibold text-right">PO Unik</th>
                                  <th className="px-3 py-1.5 font-semibold text-right">Baris</th>
                                  <th className="px-3 py-1.5 font-semibold text-right">Porsi Toko</th>
                                  <th className="px-3 py-1.5 font-semibold">Principal Utama</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {outlet.divisions.slice(0, 6).map((div, dIdx) => (
                                  <tr key={div.divisi} className={dIdx === 0 ? 'bg-teal-50/40' : ''}>
                                    <td className="px-3 py-1.5 font-bold text-slate-800">
                                      {dIdx === 0 ? `★ ${div.divisi}` : div.divisi}
                                    </td>
                                    <td className="px-3 py-1.5 text-right font-bold text-[#005b64] tabular-nums">
                                      {formatCompactNumber(div.uniquePoCount)}
                                    </td>
                                    <td className="px-3 py-1.5 text-right text-slate-600 tabular-nums">
                                      {formatCompactNumber(div.rowCount)}
                                    </td>
                                    <td className="px-3 py-1.5 text-right font-semibold text-slate-700 tabular-nums">
                                      {div.sharePoPct.toFixed(1)}%
                                    </td>
                                    <td className="px-3 py-1.5 text-slate-600 truncate max-w-[150px]" title={div.topPrincipal}>
                                      {div.topPrincipal}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
