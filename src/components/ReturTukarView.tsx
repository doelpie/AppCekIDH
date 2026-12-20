import React, { useState, useRef, useMemo, useEffect } from 'react';
import {
  Zap,
  SquarePen,
  Copy,
  Check,
  Share2,
  UploadCloud,
  X,
  MessageSquare,
  Send,
  Smartphone,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Search,
  Download,
  AlertCircle,
  RotateCcw,
  CheckCircle,
  Cpu,
  Info,
  Database,
  Store,
  MessageCircle,
  ArrowUpDown,
  Flame,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { ProcessedReturRow } from '../types';
import { ParseProgress } from '../utils/csvParser';
import {
  formatSingleReturForWhatsApp,
  formatMultipleReturForWhatsApp,
  copyToClipboard,
  generateWhatsAppWebUrl
} from '../utils/whatsappFormatter';
import { isDateWithinRange, sortReturRowsByDate } from '../utils/dateUtils';
import { countFollowUpStats, matchesFollowUpFilter } from '../utils/followUpUtils';
import { DateRangeCalendarPicker } from './DateRangeCalendarPicker';
import { LoadingOverlay } from './LoadingOverlay';

interface ReturTukarViewProps {
  returRows: ProcessedReturRow[];
  activeReturFileName: string;
  isLoading: boolean;
  returProgress?: ParseProgress | null;
  onUploadReturCsv: (file: File) => void;
  onResetReturData: () => void;
  onShowToast: (msg: string) => void;
  followedUpReturIds?: Set<string>;
  onMarkReturFollowedUp?: (rows: ProcessedReturRow[]) => void;
}

export const ReturTukarView: React.FC<ReturTukarViewProps> = ({
  returRows,
  activeReturFileName,
  isLoading,
  returProgress,
  onUploadReturCsv,
  onResetReturData,
  onShowToast,
  followedUpReturIds = new Set(),
  onMarkReturFollowedUp
}) => {
  // Filter states matching Daftar Transaksi FilterBar
  const [isFilterExpanded, setIsFilterExpanded] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [tipeFilter, setTipeFilter] = useState<'all' | 'retur_only' | 'tukar_only'>('all');
  const [followUpFilter, setFollowUpFilter] = useState<'all' | 'followed' | 'unfollowed'>('all');
  const [dateFilter, setDateFilter] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [principalFilter, setPrincipalFilter] = useState('');
  const [titikKirimFilter, setTitikKirimFilter] = useState('');
  const [admintFilter, setAdmintFilter] = useState('');

  // Selection & pagination states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [isPageLoading, setIsPageLoading] = useState<boolean>(false);
  const [loadingPageNumber, setLoadingPageNumber] = useState<number>(1);
  const pageTimerRef = useRef<number | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  useEffect(() => {
    return () => {
      if (pageTimerRef.current !== null) {
        window.clearTimeout(pageTimerRef.current);
      }
    };
  }, []);

  const navigateReturPage = (nextPage: number, nextSize?: number) => {
    if (pageTimerRef.current !== null) {
      window.clearTimeout(pageTimerRef.current);
    }
    setLoadingPageNumber(nextPage);
    setIsPageLoading(true);
    if (nextSize !== undefined) {
      setPageSize(nextSize);
    }
    setCurrentPage(nextPage);
    requestAnimationFrame(() => {
      pageTimerRef.current = window.setTimeout(() => {
        setIsPageLoading(false);
        pageTimerRef.current = null;
      }, 190);
    });
  };

  const [waModalState, setWaModalState] = useState<{
    isOpen: boolean;
    rows: ProcessedReturRow[];
    mode: 'single' | 'batch';
  }>({
    isOpen: false,
    rows: [],
    mode: 'single'
  });
  const [modalCopied, setModalCopied] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const formatMb = (bytes?: number) => {
    if (!bytes) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Safely filter only "Belum dikonfirmasi"
  const unconfirmedRows = useMemo(() => {
    return returRows.filter((r) => {
      const st = (r.statusKonfirmasi || r.statusRetur || '').trim().toLowerCase();
      return st === 'belum dikonfirmasi';
    });
  }, [returRows]);

  // Distinct dropdown lists (same as Daftar Transaksi)
  const availableDates = useMemo(() => {
    const set = new Set<string>();
    unconfirmedRows.forEach((r) => {
      if (r.tglPengajuan && r.tglPengajuan !== '-') set.add(r.tglPengajuan);
    });
    return Array.from(set).sort().reverse();
  }, [unconfirmedRows]);

  const availablePrincipals = useMemo(() => {
    const set = new Set<string>();
    unconfirmedRows.forEach((r) => {
      if (r.principal && r.principal !== '-') set.add(r.principal);
    });
    return Array.from(set).sort();
  }, [unconfirmedRows]);

  const availableTitikKirim = useMemo(() => {
    const set = new Set<string>();
    unconfirmedRows.forEach((r) => {
      if (r.titikKirim) set.add(r.titikKirim);
    });
    return Array.from(set).sort();
  }, [unconfirmedRows]);

  const availableAdmins = useMemo(() => {
    const set = new Set<string>();
    unconfirmedRows.forEach((r) => {
      if (r.admint && r.admint !== '-') set.add(r.admint);
    });
    return Array.from(set).sort();
  }, [unconfirmedRows]);

  const tipeScopedRows = useMemo(() => {
    return unconfirmedRows.filter((row) => {
      if (tipeFilter === 'retur_only' && row.sumRetur <= 0) return false;
      if (tipeFilter === 'tukar_only' && row.sumTukar <= 0) return false;
      return true;
    });
  }, [unconfirmedRows, tipeFilter]);

  const followUpStats = useMemo(
    () => countFollowUpStats(tipeScopedRows, (r) => r.idPengajuan, followedUpReturIds),
    [tipeScopedRows, followedUpReturIds]
  );

  // Filtered rows with calendar date range + all filters + chronological sorting (oldest -> newest by default)
  const filteredRows = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const matched = tipeScopedRows.filter((row) => {
      if (!matchesFollowUpFilter(row.idPengajuan, followedUpReturIds, followUpFilter)) {
        return false;
      }

      if (dateFilter && row.tglPengajuan !== dateFilter) return false;
      if ((startDate || endDate) && !isDateWithinRange(row.tglPengajuan, startDate, endDate)) {
        return false;
      }
      if (principalFilter && row.principal !== principalFilter) return false;
      if (titikKirimFilter && row.titikKirim !== titikKirimFilter) return false;
      if (admintFilter && row.admint !== admintFilter) return false;

      if (q) {
        const matchId = (row.idPengajuan || '').toLowerCase().includes(q);
        const matchCust = (row.namaPelanggan || '').toLowerCase().includes(q);
        const matchPrinc = (row.principal || '').toLowerCase().includes(q);
        const matchAdmin = (row.admint || '').toLowerCase().includes(q);
        const matchProdOk = (row.prodOk || '').toLowerCase().includes(q);
        const matchTitik = (row.titikKirim || '').toLowerCase().includes(q);
        const matchTgl = (row.tglPengajuan || '').toLowerCase().includes(q);
        if (
          !matchId &&
          !matchCust &&
          !matchPrinc &&
          !matchAdmin &&
          !matchProdOk &&
          !matchTitik &&
          !matchTgl
        ) {
          return false;
        }
      }
      return true;
    });

    return sortReturRowsByDate(matched, sortOrder);
  }, [
    tipeScopedRows,
    followUpFilter,
    followedUpReturIds,
    dateFilter,
    startDate,
    endDate,
    sortOrder,
    principalFilter,
    titikKirimFilter,
    admintFilter,
    searchQuery
  ]);

  const isAnyFilterActive =
    tipeFilter !== 'all' ||
    followUpFilter !== 'all' ||
    dateFilter !== '' ||
    startDate !== '' ||
    endDate !== '' ||
    principalFilter !== '' ||
    titikKirimFilter !== '' ||
    admintFilter !== '' ||
    searchQuery !== '' ||
    selectedIds.size > 0;

  const handleResetFilters = () => {
    setTipeFilter('all');
    setFollowUpFilter('all');
    setDateFilter('');
    setStartDate('');
    setEndDate('');
    setPrincipalFilter('');
    setTitikKirimFilter('');
    setAdmintFilter('');
    setSearchQuery('');
    setSelectedIds(new Set());
    setCurrentPage(1);
  };

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const paginatedRows = filteredRows.slice(startIndex, startIndex + pageSize);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setCurrentPage(1);
      setSelectedIds(new Set());
      onUploadReturCsv(e.target.files[0]);
      e.target.value = '';
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const file = e.dataTransfer.files[0];
      if (file.name.toLowerCase().endsWith('.csv') || file.type.includes('csv') || file.type.includes('text')) {
        setCurrentPage(1);
        setSelectedIds(new Set());
        onUploadReturCsv(file);
      } else {
        onShowToast('Mohon pilih file berekstensi .csv');
      }
    }
  };

  // Selection handlers
  const handleToggleSelectRow = (idPengajuan: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(idPengajuan)) {
        next.delete(idPengajuan);
      } else {
        next.add(idPengajuan);
      }
      return next;
    });
  };

  const isAllCurrentPageSelected =
    paginatedRows.length > 0 && paginatedRows.every((r) => selectedIds.has(r.idPengajuan));

  const handleToggleSelectAll = () => {
    if (isAllCurrentPageSelected) {
      setSelectedIds(new Set());
    } else {
      // Only select the rows on the active page and page number
      setSelectedIds(new Set(paginatedRows.map((r) => r.idPengajuan)));
    }
  };

  const handleQuickCopySingle = async (row: ProcessedReturRow) => {
    const text = formatSingleReturForWhatsApp(row);
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(row.idPengajuan);
      if (onMarkReturFollowedUp) onMarkReturFollowedUp([row]);
      onShowToast(`Format WA Retur No. ${row.idPengajuan} berhasil disalin & ditandai Sudah Follow-Up WA!`);
      setTimeout(() => setCopiedId(null), 2500);
    }
  };

  const handleDirectWaRetur = async (row: ProcessedReturRow) => {
    const text = formatSingleReturForWhatsApp(row);
    await copyToClipboard(text);
    if (onMarkReturFollowedUp) onMarkReturFollowedUp([row]);
    const adminPhone = row.hpAdmin || '';
    const url = generateWhatsAppWebUrl(adminPhone, text);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleExportReturCsv = () => {
    if (filteredRows.length === 0) {
      onShowToast('Tidak ada data Retur & Tukar untuk diekspor.');
      return;
    }

    const headers = [
      'ID Pengajuan',
      'Waktu Pengajuan',
      'TGL Pengajuan',
      'Nama Pelanggan',
      'Nama Principal',
      'ProdOk',
      'Titik Kirim',
      'Nama Admint',
      'Sum Retur',
      'Sum Tukar',
      'Status Konfirmasi',
      'Status Dari Pelanggan'
    ];

    const escapeCsv = (val: string | number | undefined) => {
      const s = String(val ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };

    const blobParts: BlobPart[] = [headers.join(',') + '\n'];
    const CHUNK = 3000;

    for (let i = 0; i < filteredRows.length; i += CHUNK) {
      const slice = filteredRows.slice(i, i + CHUNK);
      const lines = slice.map((r) =>
        [
          escapeCsv(r.idPengajuan),
          escapeCsv(r.waktuPengajuan),
          escapeCsv(r.tglPengajuan),
          escapeCsv(r.namaPelanggan),
          escapeCsv(r.principal),
          escapeCsv(r.prodOk),
          escapeCsv(r.titikKirim),
          escapeCsv(r.admint),
          escapeCsv(r.sumRetur),
          escapeCsv(r.sumTukar),
          escapeCsv(r.statusKonfirmasi || r.statusRetur || 'Belum dikonfirmasi'),
          escapeCsv(r.statusDariPelanggan)
        ].join(',')
      );
      blobParts.push(lines.join('\n') + '\n');
    }

    const blob = new Blob(blobParts, { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Retur_Tukar_IDH_${dateFilter || 'Semua_Tgl'}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(`CSV Retur & Tukar (${filteredRows.length.toLocaleString('id-ID')} pengajuan) berhasil didownload!`);
  };

  // Visual preview capped at 100 items so modal never lags on large Retur files
  const modalPreviewText = useMemo(() => {
    if (!waModalState.isOpen || waModalState.rows.length === 0) return '';
    return waModalState.mode === 'single'
      ? formatSingleReturForWhatsApp(waModalState.rows[0])
      : formatMultipleReturForWhatsApp(waModalState.rows, undefined, 100);
  }, [waModalState]);

  const handleModalCopy = async () => {
    const fullText =
      waModalState.mode === 'single'
        ? formatSingleReturForWhatsApp(waModalState.rows[0])
        : formatMultipleReturForWhatsApp(waModalState.rows);
    const ok = await copyToClipboard(fullText);
    if (ok) {
      setModalCopied(true);
      if (onMarkReturFollowedUp) onMarkReturFollowedUp(waModalState.rows);
      onShowToast(
        `Format WhatsApp Retur & Tukar (${waModalState.rows.length.toLocaleString('id-ID')} pengajuan) disalin & ditandai Sudah Follow-Up WA!`
      );
      setTimeout(() => setModalCopied(false), 2500);
    }
  };

  const handleModalShareWa = async () => {
    const fullText =
      waModalState.mode === 'single'
        ? formatSingleReturForWhatsApp(waModalState.rows[0])
        : formatMultipleReturForWhatsApp(waModalState.rows);
    await copyToClipboard(fullText);
    if (onMarkReturFollowedUp) onMarkReturFollowedUp(waModalState.rows);
    const adminPhone = waModalState.rows[0]?.hpAdmin || '';
    const url = generateWhatsAppWebUrl(adminPhone, fullText);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  // 1. EMPTY / UPLOAD STATE (Just like FileUpload in Daftar Transaksi!)
  if (unconfirmedRows.length === 0) {
    return (
      <div className="max-w-5xl mx-auto my-6 px-4">
        {/* Welcome Banner */}
        <div className="bg-gradient-to-r from-[#005b64] to-[#00474f] text-white rounded-2xl p-6 sm:p-8 shadow-md mb-6">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="space-y-2 max-w-2xl">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/15 text-teal-100 text-xs font-semibold backdrop-blur-xs">
                <CheckCircle className="w-3.5 h-3.5" /> IDH Distribution &amp; Logistics Hub • Retur &amp; Tukar Barang
              </div>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
                Upload CSV Retur &amp; Tukar IDH (Hingga 500 MB+)
              </h2>
              <p className="text-sm text-teal-100/90 leading-relaxed">
                Upload file export <code className="text-amber-300 font-mono bg-black/20 px-1.5 py-0.5 rounded text-xs">storeretur-idh_*.csv</code>.
                Sistem otomatis menyaring pengajuan berstatus <strong className="text-amber-300">⚡ Belum dikonfirmasi</strong> secara real-time saat streaming, mencocokkan <strong className="text-white">ProdOk, Titik Kirim, &amp; Nama Admint</strong> dari Master PCP, serta menghapus data lama di Firebase untuk digantikan dengan data baru.
              </p>
            </div>

            <div className="flex flex-col gap-2 shrink-0 bg-white/10 p-4 rounded-xl border border-white/20 backdrop-blur-xs">
              <span className="text-xs font-semibold text-teal-100 flex items-center gap-1.5">
                <RotateCcw className="w-4 h-4 text-amber-300" /> Upload File CSV Retur:
              </span>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isLoading}
                className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#f39c12] hover:bg-[#e67e22] active:scale-95 text-white font-bold text-sm shadow-md transition-all disabled:opacity-50"
              >
                <UploadCloud className="w-4 h-4" />
                <span>Pilih File CSV Retur &amp; Tukar</span>
              </button>
              <span className="text-[11px] text-teal-200 text-center">
                Otomatis hapus data lama &amp; sinkron Firebase
              </span>
            </div>
          </div>

          <div className="mt-6 pt-5 border-t border-white/15 flex flex-wrap items-center justify-between gap-4 text-xs text-teal-100">
            <div className="flex flex-wrap items-center gap-2">
              <Cpu className="w-4 h-4 text-amber-300" />
              <span className="font-semibold text-white">Streaming Filter Real-Time (5 MB – 500 MB):</span>
              <span className="px-2.5 py-0.5 rounded bg-[#f39c12] text-white font-bold">
                Hanya Menampilkan &amp; Menyimpan Status &quot;Belum dikonfirmasi&quot;
              </span>
            </div>

            <div className="flex items-center gap-1.5 text-teal-200">
              <Info className="w-3.5 h-3.5 text-amber-300" />
              <span>Master PCP aktif: 87 Principal DPS &amp; 4 DEPO</span>
            </div>
          </div>
        </div>

        {/* Drag & Drop Area */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={handleDrop}
          onClick={() => !isLoading && fileInputRef.current?.click()}
          className={`relative border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center cursor-pointer transition-all duration-200 group bg-white shadow-xs ${
            isLoading
              ? 'opacity-60 pointer-events-none border-slate-200'
              : isDragOver
              ? 'border-[#005b64] bg-teal-50/50 scale-[1.01]'
              : 'border-slate-300 hover:border-[#005b64] hover:bg-slate-50'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={handleFileChange}
            className="hidden"
          />

          <div className="flex flex-col items-center justify-center space-y-3">
            <div className="w-16 h-16 rounded-2xl bg-teal-50 border border-teal-200 flex items-center justify-center text-[#005b64] group-hover:scale-105 group-hover:bg-teal-100 transition-all">
              <UploadCloud className="w-8 h-8" />
            </div>

            <div className="space-y-1">
              <p className="text-base sm:text-lg font-bold text-slate-800">
                Tarik &amp; Letakkan file CSV Retur &amp; Tukar di sini, atau{' '}
                <span className="text-[#005b64] underline">Pilih File CSV</span>
              </p>
              <p className="text-xs sm:text-sm text-slate-500">
                Format CSV: <code className="bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">storeretur-idh_*.csv</code> (Mendukung ukuran besar 100 MB – 500 MB)
              </p>
            </div>
          </div>
        </div>

        {/* Loading Progress Bar */}
        {isLoading && returProgress && (
          <div className="mt-6 bg-white border border-teal-300 rounded-xl p-5 shadow-md space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-3 h-3 rounded-full bg-[#005b64] animate-pulse" />
                <span className="text-sm font-bold text-slate-800">
                  Streaming CSV Retur &amp; Menyaring Status &quot;Belum dikonfirmasi&quot;...
                </span>
              </div>
              <span className="text-xs font-mono font-bold text-[#005b64]">
                {returProgress.percent}% • {returProgress.loadedRows.toLocaleString('id-ID')} Pengajuan Aktif
              </span>
            </div>

            <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden">
              <div
                className="bg-gradient-to-r from-[#005b64] to-[#f5a623] h-full rounded-full transition-all duration-300 ease-out"
                style={{ width: `${Math.max(5, returProgress.percent)}%` }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between text-[11px] text-slate-500 pt-1">
              <span>
                Baris CSV dibaca: {(returProgress.rawRowsRead || 0).toLocaleString('id-ID')} baris
                {returProgress.totalBytes && returProgress.totalBytes > 0
                  ? ` (${formatMb(returProgress.bytesRead)} / ${formatMb(returProgress.totalBytes)})`
                  : ''}
              </span>
              <span className="text-teal-700 font-semibold flex items-center gap-1">
                <Database className="w-3 h-3" /> Otomatis Hapus Data Lama &amp; Sinkron ke Firebase
              </span>
            </div>
          </div>
        )}
      </div>
    );
  }

  // 2. ACTIVE DATA VIEW WITH FULL FILTER BAR & UPLOAD NEW CSV BUTTON
  const returCount = unconfirmedRows.filter((r) => r.sumRetur > 0).length;
  const tukarCount = unconfirmedRows.filter((r) => r.sumTukar > 0).length;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Header Title Bar (Same structure as Daftar Transaksi) */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-slate-200">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
            Daftar Retur &amp; Tukar Barang Pelanggan
          </h2>
          <div className="w-12 h-0.5 bg-[#005b64] mt-1 mb-1" />
          <p className="text-xs text-slate-500">
            File Aktif:{' '}
            <strong className="text-slate-800 font-medium">
              {activeReturFileName || 'Data Retur & Tukar IDH'}
            </strong>{' '}
            •{' '}
            <span className="text-emerald-700 font-semibold">
              Tersinkron Penuh dengan Firebase &amp; IndexedDB ({unconfirmedRows.length.toLocaleString('id-ID')} Pengajuan Belum Dikonfirmasi)
            </span>
          </p>
        </div>

        {/* Upload CSV Retur Baru Button: clears Firebase data & opens upload screen */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onResetReturData}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition-all active:scale-95"
            title="Hapus data Retur lama dari Firebase dan siap upload file CSV Retur & Tukar baru"
          >
            <UploadCloud className="w-4 h-4" />
            <span>Upload File CSV Retur Baru</span>
          </button>
        </div>
      </div>

      {/* KPI Summary Cards (Same pattern as StatsCards in Daftar Transaksi) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => {
            setTipeFilter('all');
            setCurrentPage(1);
          }}
          className={`text-left p-3 rounded-xl border transition-all ${
            tipeFilter === 'all'
              ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-400 shadow-xs'
              : 'bg-white border-slate-200 hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1">
              <Zap className="w-3.5 h-3.5 fill-amber-500 text-amber-600" /> Belum Dikonfirmasi
            </span>
            <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
              {unconfirmedRows.length.toLocaleString('id-ID')}
            </span>
            <span className="text-[10px] text-amber-700 font-bold">Pengajuan</span>
          </div>
          <p className="text-[10px] text-slate-500 mt-0.5 truncate">Semua perlu tindakan WA</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setTipeFilter('retur_only');
            setCurrentPage(1);
          }}
          className={`text-left p-3 rounded-xl border transition-all ${
            tipeFilter === 'retur_only'
              ? 'bg-teal-50 border-[#005b64] ring-2 ring-[#005b64] shadow-xs'
              : 'bg-white border-slate-200 hover:border-teal-300'
          }`}
        >
          <span className="text-[10px] font-bold uppercase tracking-wider text-[#005b64] flex items-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" /> Ada Retur (Σ Retur &gt; 0)
          </span>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
              {returCount.toLocaleString('id-ID')}
            </span>
            <span className="text-[10px] text-slate-500 font-bold">Pengajuan</span>
          </div>
          <p className="text-[10px] text-slate-500 mt-0.5 truncate">Pengajuan retur barang</p>
        </button>

        <button
          type="button"
          onClick={() => {
            setTipeFilter('tukar_only');
            setCurrentPage(1);
          }}
          className={`text-left p-3 rounded-xl border transition-all ${
            tipeFilter === 'tukar_only'
              ? 'bg-blue-50 border-blue-400 ring-2 ring-blue-400 shadow-xs'
              : 'bg-white border-slate-200 hover:border-blue-300'
          }`}
        >
          <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 flex items-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" /> Ada Tukar (Σ Tukar &gt; 0)
          </span>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
              {tukarCount.toLocaleString('id-ID')}
            </span>
            <span className="text-[10px] text-slate-500 font-bold">Pengajuan</span>
          </div>
          <p className="text-[10px] text-slate-500 mt-0.5 truncate">Pengajuan tukar guling</p>
        </button>

        <div className="p-3 rounded-xl border bg-white border-slate-200">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
            <Store className="w-3.5 h-3.5 text-teal-600" /> Principal Terkait
          </span>
          <div className="mt-1 flex items-baseline gap-1">
            <span className="text-xl sm:text-2xl font-extrabold text-slate-900">
              {availablePrincipals.length.toLocaleString('id-ID')}
            </span>
            <span className="text-[10px] text-slate-500 font-bold">Principal</span>
          </div>
          <p className="text-[10px] text-slate-500 mt-0.5 truncate">Terhubung Master PCP</p>
        </div>
      </div>

      {/* Filter / Export Bar (Exact same features & layout as FilterBar in Daftar Transaksi!) */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs">
        {/* Top Bar */}
        <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 rounded-t-xl flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setIsFilterExpanded(!isFilterExpanded)}
              className="flex items-center gap-1.5 text-xs font-bold text-[#005b64] hover:text-[#00474f]"
            >
              <span className="w-5 h-5 rounded bg-teal-100 flex items-center justify-center text-xs font-bold">
                {isFilterExpanded ? '−' : '+'}
              </span>
              <span className="text-sm">Filter / Export CSV</span>
            </button>
            <span className="text-xs text-slate-500 font-medium">
              ({filteredRows.length.toLocaleString('id-ID')} dari{' '}
              {unconfirmedRows.length.toLocaleString('id-ID')} Pengajuan Retur &amp; Tukar IDH)
            </span>
          </div>

          {/* Share WA & Export CSV Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-teal-50 hover:bg-teal-100 text-[#005b64] border border-teal-300 text-xs font-bold transition-all"
              title="Ubah urutan tanggal pengajuan Retur & Tukar"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              <span>
                Urutan TGL: {sortOrder === 'asc' ? 'Terlama → Terbaru' : 'Terbaru → Terlama'}
              </span>
            </button>
            {selectedIds.size > 0 ? (
              <button
                type="button"
                onClick={() => {
                  const selectedList = unconfirmedRows.filter((r) =>
                    selectedIds.has(r.idPengajuan)
                  );
                  if (selectedList.length === 0) return;
                  if (onMarkReturFollowedUp) onMarkReturFollowedUp(selectedList);
                  setModalCopied(false);
                  setWaModalState({
                    isOpen: true,
                    rows: selectedList,
                    mode: 'batch'
                  });
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-xs active:scale-95 transition-all"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>Share WA Terpilih ({selectedIds.size.toLocaleString('id-ID')} Pengajuan)</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (filteredRows.length === 0) {
                    onShowToast('Tidak ada data Retur & Tukar untuk di-share.');
                    return;
                  }
                  if (onMarkReturFollowedUp) onMarkReturFollowedUp(filteredRows);
                  setModalCopied(false);
                  setWaModalState({
                    isOpen: true,
                    rows: filteredRows,
                    mode: 'batch'
                  });
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-xs active:scale-95 transition-all"
                title="Salin semua pengajuan Retur & Tukar yang difilter ke chat WhatsApp & tandai Sudah Follow-Up WA"
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Share Semua WA ({filteredRows.length.toLocaleString('id-ID')} Pengajuan)</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportReturCsv}
              className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-semibold shadow-xs transition-all"
              title="Download semua baris CSV Retur & Tukar yang difilter"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Semua CSV ({filteredRows.length.toLocaleString('id-ID')})</span>
            </button>
          </div>
        </div>

        {/* Main Filter Content */}
        {isFilterExpanded && (
          <div className="p-4 space-y-3 bg-white">
            {/* Row 1: Search & Tipe Pengajuan Tabs */}
            <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setCurrentPage(1);
                  }}
                  placeholder="Cari No. Pengajuan / Nama Pelanggan / ProdOk / Principal / Admint..."
                  className="w-full bg-slate-50 border border-slate-300 rounded-lg pl-10 pr-9 py-2 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[#005b64] focus:bg-white transition-all font-medium"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setCurrentPage(1);
                    }}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>

              {/* Filter Tabs */}
              <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 shrink-0 text-xs font-semibold overflow-x-auto">
                <button
                  type="button"
                  onClick={() => {
                    setTipeFilter('all');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                    tipeFilter === 'all'
                      ? 'bg-amber-500 text-white font-bold shadow-xs'
                      : 'text-amber-800 hover:bg-amber-100/60'
                  }`}
                >
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Semua Belum Dikonfirmasi</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTipeFilter('retur_only');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                    tipeFilter === 'retur_only'
                      ? 'bg-[#005b64] text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  Ada Retur (Σ Retur &gt; 0)
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTipeFilter('tukar_only');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                    tipeFilter === 'tukar_only'
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  Ada Tukar (Σ Tukar &gt; 0)
                </button>
              </div>
            </div>

            {/* Row 1B: Quick Filter Status Follow-Up WA */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <Flame className="w-4 h-4 text-amber-500" />
                <span>Filter Status Follow-Up WA Retur &amp; Tukar:</span>
              </div>

              <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold overflow-x-auto">
                <button
                  type="button"
                  onClick={() => {
                    setFollowUpFilter('all');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                    followUpFilter === 'all'
                      ? 'bg-[#005b64] text-white font-bold shadow-xs'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                  }`}
                >
                  Semua ({followUpStats.total.toLocaleString('id-ID')})
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFollowUpFilter('unfollowed');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                    followUpFilter === 'unfollowed'
                      ? 'bg-amber-500 text-white font-bold shadow-xs'
                      : 'text-amber-800 hover:bg-amber-100/60'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5" />
                  <span>Belum Ter-Follow Up WA ({followUpStats.unfollowed.toLocaleString('id-ID')})</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFollowUpFilter('followed');
                    setCurrentPage(1);
                  }}
                  className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                    followUpFilter === 'followed'
                      ? 'bg-emerald-600 text-white font-bold shadow-xs'
                      : 'text-emerald-800 hover:bg-emerald-100/60'
                  }`}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Sudah Ter-Follow Up WA ({followUpStats.followed.toLocaleString('id-ID')})</span>
                </button>
              </div>
            </div>

            {/* Row 2: 6-Column Dropdowns (Calendar Range TGL Pengajuan, Urutan Tanggal, Nama Principal, Titik Kirim, Nama Admint, Reset) */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100 text-xs items-end">
              {/* 1. Filter Range TGL Pengajuan (Kalender 2 Bulan) */}
              <div>
                <DateRangeCalendarPicker
                  label="Range TGL Pengajuan:"
                  startDate={startDate}
                  endDate={endDate}
                  availableDates={availableDates}
                  onChangeRange={(s, e) => {
                    setStartDate(s);
                    setEndDate(e);
                    setDateFilter('');
                    setCurrentPage(1);
                  }}
                />
              </div>

              {/* 2. Urutkan Tanggal Pengajuan */}
              <div>
                <label className="block text-[11px] font-bold text-[#005b64] mb-1">
                  Urutkan Tanggal:
                </label>
                <select
                  value={sortOrder}
                  onChange={(e) => {
                    setSortOrder(e.target.value as 'asc' | 'desc');
                    setCurrentPage(1);
                  }}
                  className="w-full bg-teal-50/60 border border-teal-300 rounded px-2.5 py-1.5 text-xs text-slate-800 font-bold focus:outline-none focus:ring-1 focus:ring-[#005b64]"
                >
                  <option value="asc">Terlama → Terbaru (Asc)</option>
                  <option value="desc">Terbaru → Terlama (Desc)</option>
                </select>
              </div>

              {/* 3. Nama Principal */}
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Nama Principal:
                </label>
                <select
                  value={principalFilter}
                  onChange={(e) => {
                    setPrincipalFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
                >
                  <option value="">Semua Principal ({availablePrincipals.length})</option>
                  {availablePrincipals.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              {/* 3. Titik Kirim */}
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Titik Kirim:
                </label>
                <select
                  value={titikKirimFilter}
                  onChange={(e) => {
                    setTitikKirimFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
                >
                  <option value="">Semua Titik Kirim</option>
                  {availableTitikKirim.map((tk) => (
                    <option key={tk} value={tk}>
                      {tk || 'DENPASAR'}
                    </option>
                  ))}
                </select>
              </div>

              {/* 4. Nama Admint */}
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">
                  Nama Admint:
                </label>
                <select
                  value={admintFilter}
                  onChange={(e) => {
                    setAdmintFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
                >
                  <option value="">Semua Admint ({availableAdmins.length})</option>
                  {availableAdmins.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>

              {/* 5. Reset Filter */}
              <div className="flex items-end">
                {isAnyFilterActive ? (
                  <button
                    type="button"
                    onClick={handleResetFilters}
                    className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 text-xs font-bold text-rose-600 transition-all"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Reset Filter</span>
                  </button>
                ) : (
                  <div className="w-full text-center py-1.5 text-xs text-slate-400 italic">
                    Semua Retur &amp; Tukar ditampilkan
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Main Table Card matching the screenshot */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden flex flex-col">
        {/* Sub-header Controls */}
        <div className="p-3.5 bg-slate-50/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2">
            <span className="text-slate-600 font-medium">
              Menampilkan{' '}
              <strong className="text-slate-900">
                {filteredRows.length === 0 ? 0 : startIndex + 1}
              </strong>{' '}
              -{' '}
              <strong className="text-slate-900">
                {Math.min(startIndex + pageSize, filteredRows.length)}
              </strong>{' '}
              dari{' '}
              <strong className="text-[#005b64] font-bold">
                {filteredRows.length.toLocaleString('id-ID')}
              </strong>{' '}
              Pengajuan Belum Dikonfirmasi
            </span>
            {selectedIds.size > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-teal-100 text-[#005b64] font-bold">
                {selectedIds.size.toLocaleString('id-ID')} dipilih (Halaman {safePage})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-slate-500">
            <span>Tampilkan per halaman:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                const newSize = Number(e.target.value);
                const wasPageChecked = isAllCurrentPageSelected;
                navigateReturPage(1, newSize);
                if (wasPageChecked) {
                  setSelectedIds(
                    new Set(filteredRows.slice(0, newSize).map((r) => r.idPengajuan))
                  );
                }
              }}
              className="bg-white border border-slate-300 rounded px-2 py-1 text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
            >
              <option value={25}>25 baris</option>
              <option value={50}>50 baris</option>
              <option value={100}>100 baris</option>
              <option value={250}>250 baris</option>
            </select>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto relative min-h-[260px]">
          {isPageLoading && (
            <LoadingOverlay
              variant="table_overlay"
              title={`Memuat Halaman ${loadingPageNumber}...`}
              subtitle="Menampilkan data Retur & Tukar..."
            />
          )}
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#005b64] text-white text-xs font-bold uppercase tracking-wide">
                <th className="py-3.5 px-3 w-10 text-center">
                  <input
                    type="checkbox"
                    checked={isAllCurrentPageSelected}
                    onChange={handleToggleSelectAll}
                    className="rounded border-white/40 text-teal-700 focus:ring-teal-500 cursor-pointer"
                    title={`Pilih semua ${paginatedRows.length} pengajuan pada Halaman ${safePage} ini`}
                  />
                </th>
                <th
                  onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                  className="py-3.5 px-4 text-center sm:text-left cursor-pointer hover:bg-[#00474f] select-none transition-colors"
                  title="Klik untuk mengurutkan berdasarkan Tanggal Terlama / Terbaru"
                >
                  <div className="inline-flex items-center gap-1.5">
                    <span>WAKTU</span>
                    <ArrowUpDown className="w-3.5 h-3.5 text-amber-300" />
                    <span className="text-[9px] bg-white/15 px-1.5 py-0.2 rounded text-teal-100">
                      {sortOrder === 'asc' ? 'Terlama → Baru' : 'Terbaru → Lama'}
                    </span>
                  </div>
                </th>
                <th className="py-3.5 px-4 text-center sm:text-left">PELANGGAN</th>
                <th className="py-3.5 px-4 text-center">Σ RETUR</th>
                <th className="py-3.5 px-4 text-center">Σ TUKAR</th>
                <th className="py-3.5 px-4 text-center">STATUS KONFIRMASI</th>
                <th className="py-3.5 px-4 text-center">STATUS DARI PELANGGAN</th>
                <th className="py-3.5 px-4 text-center">ATUR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {paginatedRows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-16 text-center text-slate-500">
                    Tidak ada pengajuan Retur &amp; Tukar berstatus &quot;Belum dikonfirmasi&quot; yang cocok dengan filter.
                  </td>
                </tr>
              ) : (
                paginatedRows.map((row, idx) => {
                  const hasNumericPrefix = /^\d+/.test((row.namaPelanggan || '').trim());
                  const isRowCopied = copiedId === row.idPengajuan;
                  const isSelected = selectedIds.has(row.idPengajuan);

                  return (
                    <tr
                      key={row.idPengajuan}
                      className={`${
                        isSelected
                          ? 'bg-amber-100/70'
                          : idx % 2 === 1
                          ? 'bg-[#f2f2f2]'
                          : 'bg-white'
                      } hover:bg-teal-50/40 transition-colors align-top`}
                    >
                      {/* Checkbox */}
                      <td className="py-3.5 px-3 text-center pt-4">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectRow(row.idPengajuan)}
                          className="rounded border-slate-300 text-[#005b64] focus:ring-[#005b64] cursor-pointer"
                        />
                      </td>

                      {/* WAKTU Column */}
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className="flex flex-col items-start space-y-1">
                          <span className="text-[#007b88] font-medium text-xs">
                            No. {row.idPengajuan}
                          </span>
                          <span className="text-[#007b88] text-xs">
                            {row.waktuPengajuan}
                          </span>
                          <span className="inline-block bg-[#f8e694] text-slate-900 font-bold text-[11px] px-2 py-0.5 rounded uppercase tracking-tight shadow-2xs">
                            {row.principal}
                          </span>
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <span className="px-1.5 py-0.2 rounded bg-teal-50 text-[#005b64] border border-teal-200 text-[10px] font-bold">
                              {row.prodOk}
                            </span>
                            {row.divisi && row.divisi !== '-' && (
                              <span className="px-1.5 py-0.2 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-semibold">
                                Div: {row.divisi}
                              </span>
                            )}
                            <span className="px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold">
                              {row.titikKirim}
                            </span>
                            <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] font-bold">
                              {row.admint}
                            </span>
                            {row.hpAdmin && (
                              <span className="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-mono font-bold">
                                WA: {row.hpAdmin}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>

                      {/* PELANGGAN Column */}
                      <td className="py-3.5 px-4">
                        <div className="flex items-center flex-wrap gap-1 pt-0.5">
                          <span className="text-[#007b88] font-medium text-xs">
                            {row.namaPelanggan}
                          </span>
                          {hasNumericPrefix && (
                            <span className="inline-flex items-center justify-center w-5 h-5 rounded bg-[#005b64] text-white text-[11px] font-bold leading-none">
                              I
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Σ RETUR Column */}
                      <td className="py-3.5 px-4 text-center font-medium text-slate-800 text-xs pt-4">
                        {row.sumRetur}
                      </td>

                      {/* Σ TUKAR Column */}
                      <td className="py-3.5 px-4 text-center font-medium text-slate-800 text-xs pt-4">
                        {row.sumTukar}
                      </td>

                      {/* STATUS KONFIRMASI Column */}
                      <td className="py-3.5 px-4 text-center pt-3">
                        <div className="flex flex-col items-center gap-1">
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#f5a623] text-slate-950 font-bold text-xs shadow-2xs whitespace-nowrap">
                            <Zap className="w-3.5 h-3.5 fill-slate-950 text-slate-950" />
                            <span>Belum dikonfirmasi</span>
                          </span>
                          {followedUpReturIds.has(row.idPengajuan) && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 whitespace-nowrap">
                              <Flame className="w-3 h-3 text-amber-600" />
                              <span>FB: WA Terkirim</span>
                            </span>
                          )}
                        </div>
                      </td>

                      {/* STATUS DARI PELANGGAN Column */}
                      <td className="py-3.5 px-4 text-center text-slate-600 text-xs pt-4">
                        {row.statusDariPelanggan || ''}
                      </td>

                      {/* ATUR Column */}
                      <td className="py-3.5 px-4 text-center pt-3">
                        <div className="inline-flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleQuickCopySingle(row)}
                            className={`px-2 py-1 rounded text-[11px] font-bold flex items-center gap-1 transition-all ${
                              isRowCopied
                                ? 'bg-emerald-600 text-white'
                                : 'bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300'
                            }`}
                            title="Copy Format WA Retur & Tukar ini"
                          >
                            {isRowCopied ? (
                              <>
                                <Check className="w-3 h-3" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy className="w-3 h-3" />
                                <span>Copy</span>
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDirectWaRetur(row)}
                            className="p-1.5 rounded bg-[#25D366] hover:bg-[#20ba59] text-white shadow-xs transition-all"
                            title={`Chat WA ke Admin: ${row.admint} (${row.hpAdmin || 'Pilih Kontak'})`}
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setModalCopied(false);
                              setWaModalState({
                                isOpen: true,
                                rows: [row],
                                mode: 'single'
                              });
                            }}
                            className="p-1 text-[#005b64] hover:text-[#003d44] hover:bg-slate-200/60 rounded transition-colors"
                            title="Detail & Share Format WhatsApp"
                          >
                            <SquarePen className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        {totalPages > 1 && (
          <div className="p-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
            <div>
              Halaman <strong className="text-slate-900">{safePage}</strong> dari{' '}
              <strong className="text-slate-900">{totalPages}</strong>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => navigateReturPage(1)}
                disabled={safePage === 1}
                className="px-2.5 py-1 rounded bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 disabled:opacity-40 font-medium"
              >
                Awal
              </button>
              <button
                type="button"
                onClick={() => navigateReturPage(Math.max(1, safePage - 1))}
                disabled={safePage === 1}
                className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="px-3 py-1 font-mono font-bold text-[#005b64] bg-teal-50 border border-teal-200 rounded">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => navigateReturPage(Math.min(totalPages, safePage + 1))}
                disabled={safePage === totalPages}
                className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigateReturPage(totalPages)}
                disabled={safePage === totalPages}
                className="px-2.5 py-1 rounded bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 disabled:opacity-40 font-medium"
              >
                Akhir
              </button>
            </div>
          </div>
        )}
      </div>

      {/* WhatsApp Preview & Share Modal for Retur & Tukar */}
      {waModalState.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    {waModalState.mode === 'single'
                      ? `Format WA Retur & Tukar No. ${waModalState.rows[0]?.idPengajuan}`
                      : `Share Semua Retur & Tukar (${waModalState.rows.length.toLocaleString('id-ID')} Pengajuan Belum Dikonfirmasi)`}
                  </h3>
                  <p className="text-xs text-slate-400">
                    Siap disalin atau dikirim langsung ke WhatsApp
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWaModalState((prev) => ({ ...prev, isOpen: false }))}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              {waModalState.mode === 'single' && waModalState.rows[0] && (
                <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-3.5 text-xs text-slate-200 space-y-1">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-bold text-amber-300">
                      No. {waModalState.rows[0].idPengajuan} • {waModalState.rows[0].waktuPengajuan}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-bold">
                      ⚡ {waModalState.rows[0].statusKonfirmasi || waModalState.rows[0].statusRetur || 'Belum dikonfirmasi'}
                    </span>
                  </div>
                  <p>
                    <strong>Pelanggan:</strong> {waModalState.rows[0].namaPelanggan} |{' '}
                    <strong>Principal:</strong> {waModalState.rows[0].principal}
                  </p>
                  <p>
                    <strong>ProdOk:</strong> {waModalState.rows[0].prodOk} |{' '}
                    <strong>Titik Kirim:</strong> {waModalState.rows[0].titikKirim} |{' '}
                    <strong>Admint:</strong> {waModalState.rows[0].admint}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="font-semibold flex items-center gap-1">
                    <Smartphone className="w-3.5 h-3.5 text-emerald-400" /> Format Pesan WhatsApp:
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Total: {waModalState.rows.length.toLocaleString('id-ID')} Pengajuan
                  </span>
                </div>
                <div className="bg-[#0b141a] border border-[#202c33] rounded-xl p-4 font-mono text-xs text-[#e9edef] whitespace-pre-wrap leading-relaxed max-h-[320px] overflow-y-auto">
                  {modalPreviewText}
                </div>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setWaModalState((prev) => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300"
              >
                Tutup
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleModalCopy}
                  className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs font-bold transition-all ${
                    modalCopied
                      ? 'bg-emerald-600 text-white'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  }`}
                >
                  {modalCopied ? (
                    <>
                      <Check className="w-4 h-4 stroke-[3]" />
                      <span>Tersalin!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>Copy ke Format WA ({waModalState.rows.length.toLocaleString('id-ID')})</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleModalShareWa}
                  className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#25D366] hover:bg-[#20ba59] text-slate-950 text-xs font-bold transition-all"
                  title={`Buka Chat WhatsApp ke Admin ${waModalState.rows[0]?.admint || ''} (${waModalState.rows[0]?.hpAdmin || ''})`}
                >
                  <Send className="w-4 h-4" />
                  <span>
                    Share ke WA Admin {waModalState.rows[0]?.hpAdmin ? `(${waModalState.rows[0].hpAdmin})` : ''}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
