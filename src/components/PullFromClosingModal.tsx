import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Database,
  Table2,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Calendar,
  ArrowRight,
  Layers,
  GitMerge,
  RefreshCw
} from 'lucide-react';
import {
  AdminResolutionMode,
  ClosingDataset,
  MasterDepoEntry,
  MasterPcpEntry,
  ProcessedOrderRow
} from '../types';
import {
  ClosingToOrdersSummary,
  extractOrdersFromClosingDataset
} from '../utils/closingToOrders';

interface PullFromClosingModalProps {
  isOpen: boolean;
  onClose: () => void;
  closingDataset: ClosingDataset;
  dpsMaster: MasterPcpEntry[];
  depoMaster: MasterDepoEntry[];
  adminMode: AdminResolutionMode;
  existingOrderCount: number;
  onApplyOrders: (
    rows: ProcessedOrderRow[],
    importMode: 'replace' | 'merge',
    scopeMode: 'open_only' | 'all',
    summary: ClosingToOrdersSummary
  ) => Promise<void> | void;
  onGoToClosingTab: () => void;
}

export const PullFromClosingModal: React.FC<PullFromClosingModalProps> = ({
  isOpen,
  onClose,
  closingDataset,
  dpsMaster,
  depoMaster,
  adminMode,
  existingOrderCount,
  onApplyOrders,
  onGoToClosingTab
}) => {
  const [scopeMode, setScopeMode] = useState<'open_only' | 'all'>('open_only');
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('replace');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isApplying, setIsApplying] = useState(false);

  const hasClosingData = closingDataset.compactLines.length > 0;

  // Reset options each time modal opens
  useEffect(() => {
    if (isOpen) {
      setScopeMode('open_only');
      setImportMode(existingOrderCount > 0 ? 'replace' : 'replace');
      setStartDate('');
      setEndDate('');
    }
  }, [isOpen, existingOrderCount]);

  const summary = useMemo<ClosingToOrdersSummary | null>(() => {
    if (!isOpen || !hasClosingData) return null;
    return extractOrdersFromClosingDataset(closingDataset, dpsMaster, depoMaster, adminMode, {
      onlyOpen: scopeMode === 'open_only',
      startDate,
      endDate,
      deduplicate: true
    });
  }, [isOpen, hasClosingData, closingDataset, dpsMaster, depoMaster, adminMode, scopeMode, startDate, endDate]);

  if (!isOpen) return null;

  const previewRows = summary ? summary.rows.slice(0, 12) : [];

  const handleConfirmApply = async () => {
    if (!summary || summary.rows.length === 0) return;
    setIsApplying(true);
    try {
      await onApplyOrders(summary.rows, importMode, scopeMode, summary);
      onClose();
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 bg-[#005b64] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-white/15 flex items-center justify-center">
              <Database className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-bold leading-snug">
                Ambil Data dari Data Closing IDH
              </h3>
              <p className="text-[11px] text-teal-100">
                Pindai otomatis transaksi yang masih OPEN / belum dikonfirmasi dari data akumulatif Closing IDH.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={isApplying}
            className="p-1.5 rounded-lg hover:bg-white/10 text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
          {!hasClosingData ? (
            <div className="py-10 px-6 text-center bg-slate-50 rounded-xl border border-dashed border-slate-300">
              <Table2 className="w-10 h-10 text-slate-400 mx-auto mb-3" />
              <h4 className="text-sm font-bold text-slate-800">
                Data Closing IDH Masih Kosong
              </h4>
              <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                Silakan upload file CSV transaksi pada menu <strong>Data Closing IDH</strong> terlebih dahulu agar sistem dapat mengecek daftar transaksi yang masih OPEN atau belum dikonfirmasi.
              </p>
              <button
                onClick={() => {
                  onClose();
                  onGoToClosingTab();
                }}
                className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#005b64] hover:bg-[#00474f] text-white font-bold text-xs shadow-sm"
              >
                <span>Buka Menu Data Closing IDH</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : summary ? (
            <>
              {/* Scan Results KPI */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <p className="text-[10px] font-bold text-slate-500 uppercase">Total Baris Closing</p>
                  <p className="text-lg font-black text-slate-800 tabular-nums mt-0.5">
                    {summary.totalClosingRows.toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-300">
                  <p className="text-[10px] font-bold text-amber-800 uppercase">Baris OPEN / Kosong</p>
                  <p className="text-lg font-black text-amber-700 tabular-nums mt-0.5">
                    {summary.rawOpenRows.toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-teal-50 border border-teal-200">
                  <p className="text-[10px] font-bold text-[#005b64] uppercase">PO Unik OPEN</p>
                  <p className="text-lg font-black text-[#005b64] tabular-nums mt-0.5">
                    {summary.uniqueOpenPoCount.toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <p className="text-[10px] font-bold text-emerald-700 uppercase">Confirmed</p>
                  <p className="text-lg font-black text-emerald-700 tabular-nums mt-0.5">
                    {summary.rawConfirmedRows.toLocaleString('id-ID')}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                  <p className="text-[10px] font-bold text-rose-700 uppercase">Canceled</p>
                  <p className="text-lg font-black text-rose-700 tabular-nums mt-0.5">
                    {summary.rawCanceledRows.toLocaleString('id-ID')}
                  </p>
                </div>
              </div>

              {/* Status Check Notice */}
              {summary.rawUnknownStatusRows > 0 && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    Ditemukan <strong>{summary.rawUnknownStatusRows.toLocaleString('id-ID')} baris</strong> dengan nilai status tidak dikenal (ditandai <strong>Perlu Review</strong> dan tidak otomatis dianggap OPEN).
                  </p>
                </div>
              )}

              {summary.rawOpenRows > 0 ? (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p className="leading-relaxed">
                    Ditemukan{' '}
                    <strong>{summary.uniqueOpenPoCount.toLocaleString('id-ID')} PO unik OPEN</strong>{' '}
                    ({summary.rawOpenRows.toLocaleString('id-ID')} baris belum dikonfirmasi) di kolom{' '}
                    <strong className="font-mono">{summary.statusColumnName || 'Status Produk'}</strong>
                    {summary.dateMin && summary.dateMax
                      ? ` pada rentang tanggal ${summary.dateMin} s/d ${summary.dateMax}.`
                      : '.'}
                  </p>
                </div>
              ) : (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <p>
                    Tidak ada transaksi berstatus OPEN / belum dikonfirmasi pada Data Closing IDH saat ini. Anda tetap bisa memilih <strong>Semua Status</strong> jika ingin memuat seluruh riwayat PO ke Daftar Transaksi.
                  </p>
                </div>
              )}

              {/* Extraction Options */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <label className="block font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                    <Layers className="w-3.5 h-3.5 text-[#005b64]" />
                    <span>Cakupan Status Transaksi</span>
                  </label>
                  <select
                    value={scopeMode}
                    onChange={(e) => setScopeMode(e.target.value as 'open_only' | 'all')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  >
                    <option value="open_only">Hanya OPEN / Belum Dikonfirmasi</option>
                    <option value="all">Semua Status (OPEN + Confirmed + Canceled)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                    <GitMerge className="w-3.5 h-3.5 text-[#005b64]" />
                    <span>Mode Muat ke Daftar Transaksi</span>
                  </label>
                  <select
                    value={importMode}
                    onChange={(e) => setImportMode(e.target.value as 'replace' | 'merge')}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white font-semibold focus:outline-none focus:ring-2 focus:ring-[#005b64]/20 focus:border-[#005b64]"
                  >
                    <option value="replace">Ganti Data Daftar Transaksi Saat Ini</option>
                    <option value="merge" disabled={existingOrderCount === 0}>
                      Gabungkan Tanpa Duplikat ({existingOrderCount.toLocaleString('id-ID')} aktif)
                    </option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1.5 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-[#005b64]" />
                    <span>Filter Rentang TGL PO (Opsional)</span>
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px]"
                    />
                    <span className="text-slate-400">-</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white text-[11px]"
                    />
                  </div>
                </div>
              </div>

              {/* Preview Table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="font-bold text-slate-700">
                    Pratinjau Hasil Ekstraksi ({summary.extractedCount.toLocaleString('id-ID')} order PO terdeduplikasi)
                  </span>
                  {(startDate || endDate) && (
                    <button
                      type="button"
                      onClick={() => {
                        setStartDate('');
                        setEndDate('');
                      }}
                      className="text-[11px] font-semibold text-[#005b64] hover:underline inline-flex items-center gap-1"
                    >
                      <RefreshCw className="w-3 h-3" /> Reset Tanggal
                    </button>
                  )}
                </div>

                {previewRows.length === 0 ? (
                  <div className="py-8 text-center text-slate-400">
                    Tidak ada transaksi yang cocok dengan filter yang dipilih.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-60">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead className="sticky top-0 bg-slate-100 text-slate-600 font-bold border-b border-slate-200">
                        <tr>
                          <th className="py-2 px-3">TGL PO</th>
                          <th className="py-2 px-3">No. PO</th>
                          <th className="py-2 px-3">Principal</th>
                          <th className="py-2 px-3">Produk Ok</th>
                          <th className="py-2 px-3">Outlet</th>
                          <th className="py-2 px-3">Titik Kirim</th>
                          <th className="py-2 px-3">Admin</th>
                          <th className="py-2 px-3">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {previewRows.map((row) => (
                          <tr key={row.rowId} className="hover:bg-slate-50">
                            <td className="py-1.5 px-3 whitespace-nowrap font-mono">{row.tglPoIdh}</td>
                            <td className="py-1.5 px-3 whitespace-nowrap font-mono font-bold text-slate-800">
                              {row.noPoIdh}
                            </td>
                            <td className="py-1.5 px-3 max-w-[160px] truncate">{row.principal}</td>
                            <td className="py-1.5 px-3 whitespace-nowrap">{row.prodOk}</td>
                            <td className="py-1.5 px-3 max-w-[160px] truncate">{row.namaPelanggan}</td>
                            <td className="py-1.5 px-3 whitespace-nowrap">{row.titikKirim}</td>
                            <td className="py-1.5 px-3 whitespace-nowrap">{row.admint}</td>
                            <td className="py-1.5 px-3 whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                                  row.statusKind === 'open'
                                    ? 'bg-amber-100 text-amber-800'
                                    : row.statusKind === 'confirmed'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : row.statusKind === 'unknown'
                                    ? 'bg-purple-100 text-purple-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {row.statusProduk}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0">
          <p className="text-[11px] text-slate-500">
            Data Closing IDH asli tidak akan terhapus atau berubah.
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              disabled={isApplying}
              className="px-4 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-100"
            >
              Tutup
            </button>
            <button
              onClick={handleConfirmApply}
              disabled={!summary || summary.rows.length === 0 || isApplying}
              className="px-4 py-2 rounded-lg bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-sm flex items-center gap-1.5 disabled:opacity-50 disabled:pointer-events-none"
            >
              {isApplying ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Memuat Data...</span>
                </>
              ) : (
                <>
                  <span>
                    Ambil &amp; Tampilkan ({summary ? summary.extractedCount.toLocaleString('id-ID') : 0})
                  </span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
