import React, { useRef, useState } from 'react';
import {
  UploadCloud,
  FileText,
  CheckCircle,
  ArrowRight,
  Zap,
  Info,
  Database,
  Cpu,
  Table2,
  AlertCircle,
  Lock
} from 'lucide-react';
import { ParseProgress } from '../utils/csvParser';
import { OrderGroupingMode } from '../types';

interface FileUploadProps {
  onFileUpload: (file: File) => void;
  onLoadSample: () => void;
  onPullFromClosing?: () => void;
  closingRowCount?: number;
  canUpload?: boolean;
  groupingMode?: OrderGroupingMode;
  onChangeGroupingMode?: (mode: OrderGroupingMode) => void;
  progress: ParseProgress | null;
  isLoading: boolean;
}

export const FileUpload: React.FC<FileUploadProps> = ({
  onFileUpload,
  onLoadSample,
  onPullFromClosing,
  closingRowCount = 0,
  canUpload = true,
  groupingMode = 'raw_all',
  onChangeGroupingMode,
  progress,
  isLoading
}) => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (!canUpload) return;
    setFileError(null);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.name.toLowerCase().endsWith('.csv') || file.type.includes('csv') || file.type.includes('text')) {
        onFileUpload(file);
      } else {
        setFileError('Mohon pilih file berekstensi .csv');
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFileError(null);
    if (e.target.files && e.target.files.length > 0) {
      onFileUpload(e.target.files[0]);
      e.target.value = '';
    }
  };

  const formatMb = (bytes?: number) => {
    if (!bytes) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="max-w-5xl mx-auto my-6 px-4">
      {/* Welcome Banner */}
      <div className="bg-gradient-to-r from-[#005b64] to-[#00474f] text-white rounded-2xl p-6 sm:p-8 shadow-md mb-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-teal-100 text-xs font-semibold backdrop-blur-xs">
              <CheckCircle className="w-3.5 h-3.5" /> IDH Distribution &amp; Logistics Hub • Delta Bali
            </div>
            <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              Upload Penuh Order IDH (Hingga 800 MB+)
            </h2>
            <p className="text-sm text-teal-100/90 leading-relaxed">
              Mendukung file CSV harian maupun gabungan closing bulanan (<strong className="text-amber-300">5 MB – 100 MB – 800 MB</strong>) dengan teknologi <strong className="text-white">Chunked Streaming 2MB &amp; Kompresi 8-Kolom</strong>.
              Hanya memproses <strong className="text-white">TGL PO (tanpa jam), Nomor PO, Nama Outlet, ProdOk, Nama Principal, Titik Kirim, Nama Admint, dan Status Produk (OPEN)</strong> tanpa nama produk sehingga ringan di sistem dan database Firebase.
            </p>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex flex-col gap-2 shrink-0 bg-white/10 p-4 rounded-xl border border-white/20 backdrop-blur-xs min-w-[260px]">
            <span className="text-xs font-semibold text-teal-100 flex items-center gap-1.5">
              <Zap className="w-4 h-4 text-amber-300" /> Cepat Mulai:
            </span>
            {onPullFromClosing && (
              <button
                onClick={onPullFromClosing}
                disabled={isLoading}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-white text-[#005b64] hover:bg-teal-50 active:scale-95 font-bold text-xs shadow-md transition-all disabled:opacity-50 disabled:pointer-events-none"
              >
                <Table2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>Ambil dari Data Closing IDH</span>
                {closingRowCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded bg-teal-100 text-[#005b64] text-[10px] font-bold tabular-nums">
                    {closingRowCount.toLocaleString('id-ID')}
                  </span>
                )}
              </button>
            )}
            <button
              onClick={() => onLoadSample()}
              disabled={isLoading}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#f39c12] hover:bg-[#e67e22] active:scale-95 text-white font-bold text-xs shadow-md transition-all disabled:opacity-50 disabled:pointer-events-none"
            >
              <FileText className="w-4 h-4" />
              <span>Pratinjau Data Sampel (Terisolasi)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
            <span className="text-[11px] text-teal-200 text-center">
              Mode sampel hanya lokal &amp; tidak menimpa data server
            </span>
          </div>
        </div>

        {/* Info Bar */}
        <div className="mt-6 pt-5 border-t border-white/15 flex flex-wrap items-center justify-between gap-4 text-xs text-teal-100">
          <div className="flex flex-wrap items-center gap-2">
            <Cpu className="w-4 h-4 text-amber-300" />
            <span className="font-semibold text-white">Engine Anti-Hang (File Besar 100–800 MB):</span>
            <span className="px-2.5 py-0.5 rounded bg-[#f39c12] text-white font-bold">
              Stream 2MB/Chunk + Hybrid IndexedDB &amp; Cloud Firestore
            </span>
          </div>

          <div className="flex items-center gap-1.5 text-teal-200">
            <Info className="w-3.5 h-3.5 text-amber-300" />
            <span>Master PCP aktif: 87 Principal DPS &amp; 4 DEPO</span>
          </div>
        </div>
      </div>

      {fileError && (
        <div className="mb-4 p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{fileError}</span>
        </div>
      )}

      {/* Drag & Drop Area */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (canUpload) setIsDragOver(true);
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleDrop}
        onClick={() => canUpload && !isLoading && fileInputRef.current?.click()}
        className={`relative border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center transition-all duration-200 group bg-white shadow-xs ${
          !canUpload
            ? 'opacity-70 cursor-not-allowed border-slate-200 bg-slate-50'
            : isLoading
            ? 'opacity-60 pointer-events-none border-slate-200'
            : isDragOver
            ? 'border-[#005b64] bg-teal-50/50 scale-[1.01] cursor-pointer'
            : 'border-slate-300 hover:border-[#005b64] hover:bg-slate-50 cursor-pointer'
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,text/csv"
          onChange={handleFileInputChange}
          disabled={!canUpload}
          className="hidden"
        />

        <div className="flex flex-col items-center justify-center space-y-3">
          <div className="w-16 h-16 rounded-2xl bg-teal-50 border border-teal-200 flex items-center justify-center text-[#005b64] group-hover:scale-105 group-hover:bg-teal-100 transition-all">
            {canUpload ? <UploadCloud className="w-8 h-8" /> : <Lock className="w-8 h-8 text-slate-400" />}
          </div>

          <div className="space-y-1">
            {canUpload ? (
              <>
                <p className="text-base sm:text-lg font-bold text-slate-800">
                  Tarik &amp; Letakkan file CSV baru di sini, atau <span className="text-[#005b64] underline">Pilih File CSV</span>
                </p>
                <p className="text-xs sm:text-sm text-slate-500">
                  Validasi akan ditampilkan sebelum publikasi. Data aktif tetap aman jika upload dibatalkan atau gagal.
                </p>
              </>
            ) : (
              <>
                <p className="text-base font-bold text-slate-700">
                  Mode Lihat Saja (Viewer)
                </p>
                <p className="text-xs text-slate-500">
                  Akun Anda tidak memiliki izin upload file CSV baru. Anda tetap dapat mengecek Data Closing IDH jika diizinkan.
                </p>
              </>
            )}
          </div>
          {canUpload && onChangeGroupingMode && (
            <div
              onClick={(e) => e.stopPropagation()}
              className="mt-3 inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700"
            >
              <span className="font-semibold">Mode Grouping Baris:</span>
              <select
                value={groupingMode}
                onChange={(e) => onChangeGroupingMode(e.target.value as OrderGroupingMode)}
                className="bg-white border border-slate-300 rounded-md px-2 py-1 text-xs font-semibold text-slate-800"
              >
                <option value="compact_po">Ringkas per PO + Principal + Status (Disarankan untuk CSV Besar)</option>
                <option value="raw_all">Pertahankan Semua Baris (Tanpa Kompresi)</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Loading Progress Bar */}
      {isLoading && progress && (
        <div className="mt-6 bg-white border border-teal-300 rounded-xl p-5 shadow-md space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <div className="w-3 h-3 rounded-full bg-[#005b64] animate-pulse" />
              <span className="text-sm font-bold text-slate-800">
                {progress.status === 'syncing'
                  ? 'Menghapus data lama & menyinkronkan kompresi ke Firebase...'
                  : 'Streaming potongan CSV & Lookup Master PCP (Tanpa Nama Produk)...'}
              </span>
            </div>
            <span className="text-xs font-mono font-bold text-[#005b64]">
              {progress.percent}% • {progress.loadedRows.toLocaleString('id-ID')} ORDERAN PO IDH
            </span>
          </div>

          <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-[#005b64] to-[#f39c12] h-full rounded-full transition-all duration-300 ease-out"
              style={{ width: `${Math.max(5, progress.percent)}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 pt-1">
            <span>
              {progress.rawRowsRead
                ? `Baris CSV dibaca: ${progress.rawRowsRead.toLocaleString('id-ID')} baris`
                : 'Memproses baris CSV...'}
              {progress.totalBytes && progress.totalBytes > 0
                ? ` (${formatMb(progress.bytesRead)} / ${formatMb(progress.totalBytes)})`
                : ''}
            </span>
            {progress.isCompacted && (
              <span className="text-teal-700 font-semibold flex items-center gap-1">
                <Database className="w-3 h-3" /> Kompresi Cerdas 8-Kolom Aktif (Hemat Memori &amp; Database)
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
