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
  Clock,
  Trash2,
  AlertTriangle,
  ExternalLink
} from 'lucide-react';
import { ProcessedReturRow } from '../types';
import { FollowUpRecord } from '../services/firestoreService';
import { ParseProgress } from '../utils/csvParser';
import {
  formatSingleReturForWhatsApp,
  formatMultipleReturForWhatsApp,
  copyToClipboard,
  generateWhatsAppWebUrl,
  groupReturRowsByRecipient,
  splitWhatsAppMessageIntoParts
} from '../utils/whatsappFormatter';
import { getTodayWitaIso, isDateWithinRange, sortReturRowsByDate } from '../utils/dateUtils';
import { formatSafeCsvCell } from '../utils/exportSafety';
import {
  countCompletedReturFollowUps,
  getReturFollowUpDocId,
  isRecordFollowedUp,
  matchesFollowUpFilter
} from '../utils/followUpUtils';
import { DateRangeCalendarPicker } from './DateRangeCalendarPicker';
import { LoadingOverlay } from './LoadingOverlay';

interface ReturTukarViewProps {
  returRows: ProcessedReturRow[];
  activeReturFileName: string;
  isLoading: boolean;
  returProgress?: ParseProgress | null;
  canUploadRetur?: boolean;
  canClearRetur?: boolean;
  canConfirmFollowUp?: boolean;
  syncStatusLabel?: string;
  onUploadReturCsv: (file: File) => void;
  onClearReturData?: () => Promise<void>;
  onShowToast: (msg: string) => void;
  followUpMap?: Map<string, FollowUpRecord>;
  onConfirmReturSent?: (rows: ProcessedReturRow[]) => Promise<void>;
}

export const ReturTukarView: React.FC<ReturTukarViewProps> = ({
  returRows,
  activeReturFileName,
  isLoading,
  returProgress,
  canUploadRetur = true,
  canClearRetur = false,
  canConfirmFollowUp = true,
  syncStatusLabel,
  onUploadReturCsv,
  onClearReturData,
  onShowToast,
  followUpMap = new Map(),
  onConfirmReturSent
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
  const [activeRecipientIdx, setActiveRecipientIdx] = useState(0);
  const [copiedPartKey, setCopiedPartKey] = useState<string | null>(null);
  const [confirmedRecipientKeys, setConfirmedRecipientKeys] = useState<Set<string>>(new Set());
  const [confirmingRecipientKey, setConfirmingRecipientKey] = useState<string | null>(null);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [selectedConfirmIds, setSelectedConfirmIds] = useState<Set<string>>(new Set());
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isClearingRetur, setIsClearingRetur] = useState(false);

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

  const followUpStats = useMemo(() => {
    const counts = countCompletedReturFollowUps(tipeScopedRows, followUpMap);
    return {
      total: tipeScopedRows.length,
      followed: counts.followedCount,
      unfollowed: counts.unfollowedCount
    };
  }, [tipeScopedRows, followUpMap]);

  // Filtered rows with calendar date range + all filters + chronological sorting (oldest -> newest by default)
  const filteredRows = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    const matched = tipeScopedRows.filter((row) => {
      const docId = getReturFollowUpDocId(row);
      if (!matchesFollowUpFilter(docId, followUpFilter, followUpMap)) {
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
    followUpMap,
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

  // Non-destructive quick copy (never auto-marks follow-up!)
  const handleQuickCopySingle = async (row: ProcessedReturRow) => {
    const text = formatSingleReturForWhatsApp(row);
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(row.idPengajuan);
      onShowToast(
        `Format WA Retur No. ${row.idPengajuan} berhasil disalin. Buka pratinjau WA untuk konfirmasi kirim.`
      );
      setTimeout(() => setCopiedId(null), 2500);
    }
  };

  // Opens safe recipient-split preview modal instead of window.open or auto-marking
  const openReturWaModal = (rows: ProcessedReturRow[], mode: 'single' | 'batch') => {
    setActiveRecipientIdx(0);
    setCopiedPartKey(null);
    setConfirmedRecipientKeys(new Set());
    setConfirmError(null);
    setSelectedConfirmIds(new Set(rows.map((r) => r.idPengajuan)));
    setWaModalState({
      isOpen: true,
      rows,
      mode
    });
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

    const blobParts: BlobPart[] = [
      '\uFEFF' + headers.map((h) => formatSafeCsvCell(h, { isHeader: true })).join(',') + '\n'
    ];
    const CHUNK = 3000;

    for (let i = 0; i < filteredRows.length; i += CHUNK) {
      const slice = filteredRows.slice(i, i + CHUNK);
      const lines = slice.map((r) =>
        [
          formatSafeCsvCell(r.idPengajuan),
          formatSafeCsvCell(r.waktuPengajuan),
          formatSafeCsvCell(r.tglPengajuan),
          formatSafeCsvCell(r.namaPelanggan),
          formatSafeCsvCell(r.principal),
          formatSafeCsvCell(r.prodOk),
          formatSafeCsvCell(r.titikKirim),
          formatSafeCsvCell(r.admint),
          formatSafeCsvCell(r.sumRetur),
          formatSafeCsvCell(r.sumTukar),
          formatSafeCsvCell(r.statusKonfirmasi || r.statusRetur || 'Belum dikonfirmasi'),
          formatSafeCsvCell(r.statusDariPelanggan)
        ].join(',')
      );
      blobParts.push(lines.join('\n') + '\n');
    }

    const blob = new Blob(blobParts, { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Retur_Tukar_IDH_${dateFilter || 'Semua_Tgl'}_${getTodayWitaIso()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(
      `CSV Retur & Tukar (${filteredRows.length.toLocaleString('id-ID')} pengajuan) berhasil didownload dengan perlindungan formula!`
    );
  };

  // Recipient-split groups & numbered message parts (never mixes admins, never drops rows!)
  const recipientGroups = useMemo(
    () => (waModalState.isOpen ? groupReturRowsByRecipient(waModalState.rows) : []),
    [waModalState.isOpen, waModalState.rows]
  );

  const safeRecipientIdx = Math.min(activeRecipientIdx, Math.max(0, recipientGroups.length - 1));
  const activeGroup = recipientGroups[safeRecipientIdx] || null;

  const activeFullText = useMemo(() => {
    if (!activeGroup || activeGroup.rows.length === 0) return '';
    return activeGroup.rows.length === 1
      ? formatSingleReturForWhatsApp(activeGroup.rows[0])
      : formatMultipleReturForWhatsApp(activeGroup.rows);
  }, [activeGroup]);

  const activeMessageParts = useMemo(
    () => (activeFullText ? splitWhatsAppMessageIntoParts(activeFullText) : []),
    [activeFullText]
  );

  const handleCopyReturPart = async (partText: string, partKey: string) => {
    const ok = await copyToClipboard(partText);
    if (ok) {
      setCopiedPartKey(partKey);
      onShowToast('Teks WA berhasil disalin (belum ditandai terkirim sebelum dikonfirmasi).');
      setTimeout(() => setCopiedPartKey(null), 2200);
    }
  };

  const handleConfirmRecipientSent = async () => {
    if (!activeGroup || !onConfirmReturSent || !canConfirmFollowUp) return;
    const rowsToConfirm = activeGroup.rows.filter((r) => selectedConfirmIds.has(r.idPengajuan));
    if (rowsToConfirm.length === 0) {
      setConfirmError('Pilih minimal 1 pengajuan untuk dikonfirmasi sebagai terkirim.');
      return;
    }
    setConfirmError(null);
    setConfirmingRecipientKey(activeGroup.groupKey);
    try {
      await onConfirmReturSent(rowsToConfirm);
      setConfirmedRecipientKeys((prev) => new Set(prev).add(activeGroup.groupKey));
      onShowToast(
        `${rowsToConfirm.length.toLocaleString('id-ID')} pengajuan Retur & Tukar untuk ${activeGroup.admint} berhasil dikonfirmasi!`
      );
    } catch (err: unknown) {
      // Rollback UI confirmation state on server error
      const msg = err instanceof Error ? err.message : 'Gagal menyimpan konfirmasi ke server.';
      setConfirmError(msg);
    } finally {
      setConfirmingRecipientKey(null);
    }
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
                onClick={() => canUploadRetur && fileInputRef.current?.click()}
                disabled={isLoading || !canUploadRetur}
                className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-[#f39c12] hover:bg-[#e67e22] active:scale-95 text-white font-bold text-sm shadow-md transition-all disabled:opacity-50"
              >
                <UploadCloud className="w-4 h-4" />
                <span>{canUploadRetur ? 'Pilih File CSV Retur & Tukar' : 'Mode Baca Saja'}</span>
              </button>
              <span className="text-[11px] text-teal-200 text-center">
                Validasi dulu sebelum dipublikasikan secara atomik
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
              {syncStatusLabel || 'Tersinkron Penuh'} ({unconfirmedRows.length.toLocaleString('id-ID')} Pengajuan Belum Dikonfirmasi)
            </span>
          </p>
        </div>

        {/* Non-destructive Upload CSV Retur Baru + separate elevated Clear Retur */}
        <div className="flex flex-wrap items-center gap-2">
          {canUploadRetur && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isLoading}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold shadow-xs transition-all active:scale-95 disabled:opacity-50"
              title="Pilih file CSV Retur baru (data aktif tetap aman sampai Anda menekan Publikasikan)"
            >
              <UploadCloud className="w-4 h-4" />
              <span>Upload File CSV Retur Baru</span>
            </button>
          )}
          {canClearRetur && onClearReturData && (
            <button
              type="button"
              onClick={() => setShowClearConfirm(true)}
              disabled={isLoading || isClearingRetur}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition-all disabled:opacity-50"
              title="Kosongkan seluruh data Retur & Tukar (khusus Admin / Super Admin)"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Data Retur</span>
            </button>
          )}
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
                  openReturWaModal(selectedList, 'batch');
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
                  openReturWaModal(filteredRows, 'batch');
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-xs active:scale-95 transition-all"
                title="Buka pratinjau WhatsApp per penerima (dipisah per Admin, konfirmasi pengiriman manual)"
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
                          {isRecordFollowedUp(getReturFollowUpDocId(row), followUpMap) && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300 whitespace-nowrap">
                              <Flame className="w-3 h-3 text-amber-600" />
                              <span>WA Terkonfirmasi</span>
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
                            title="Salin Format WA Retur & Tukar ini (tidak otomatis menandai terkirim)"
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
                            onClick={() => openReturWaModal([row], 'single')}
                            className="p-1.5 rounded bg-[#25D366] hover:bg-[#20ba59] text-white shadow-xs transition-all"
                            title={`Pratinjau & kirim WA ke Admin: ${row.admint} (${row.hpAdmin || 'Pilih Kontak'})`}
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => openReturWaModal([row], 'single')}
                            className="p-1 text-[#005b64] hover:text-[#003d44] hover:bg-slate-200/60 rounded transition-colors"
                            title="Detail & Pratinjau WhatsApp"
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

      {/* WhatsApp Preview & Share Modal for Retur & Tukar (Recipient-Split + Multi-Part + Explicit Confirmation) */}
      {waModalState.isOpen && activeGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-3xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-400 border border-amber-500/30 flex items-center justify-center">
                  <MessageSquare className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">
                    Pratinjau WA Retur &amp; Tukar ({waModalState.rows.length.toLocaleString('id-ID')} Pengajuan)
                  </h3>
                  <p className="text-xs text-slate-400">
                    Dipisah per Admin penerima ({recipientGroups.length} penerima) • Konfirmasi terkirim manual setelah pesan dikirim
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

            {/* Recipient selector tabs if multiple admins */}
            {recipientGroups.length > 1 && (
              <div className="px-6 py-2.5 bg-slate-950/40 border-b border-slate-800 flex flex-wrap gap-1.5">
                {recipientGroups.map((grp, idx) => {
                  const isActive = idx === safeRecipientIdx;
                  const isConfirmed = confirmedRecipientKeys.has(grp.groupKey);
                  return (
                    <button
                      key={grp.groupKey}
                      type="button"
                      onClick={() => {
                        setActiveRecipientIdx(idx);
                        setConfirmError(null);
                      }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors ${
                        isActive
                          ? 'bg-amber-500 text-slate-950'
                          : 'bg-slate-800 text-slate-200 hover:bg-slate-700'
                      }`}
                    >
                      <span>{grp.admint}</span>
                      <span className="opacity-75">({grp.rows.length})</span>
                      {isConfirmed && <Check className="w-3.5 h-3.5 text-emerald-400" />}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="p-6 overflow-y-auto space-y-4 flex-1">
              {/* Recipient metadata & warnings */}
              <div className="bg-slate-800/70 border border-slate-700 rounded-xl p-3.5 text-xs text-slate-200 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong>Admin Penerima:</strong>{' '}
                    <span className="text-amber-300 font-bold">{activeGroup.admint}</span>
                  </span>
                  <span className="font-mono text-emerald-400">
                    WA: {activeGroup.normalizedPhone ? `+${activeGroup.normalizedPhone}` : 'Nomor WA belum valid'}
                  </span>
                </div>
                {activeGroup.warnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="flex items-start gap-1.5 text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5 text-[11px]"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>

              {/* Numbered Message Parts */}
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span className="font-semibold flex items-center gap-1">
                    <Smartphone className="w-3.5 h-3.5 text-emerald-400" />
                    Format Pesan WhatsApp ({activeMessageParts.length} bagian)
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {activeGroup.rows.length.toLocaleString('id-ID')} Pengajuan
                  </span>
                </div>

                {activeMessageParts.map((partText, idx) => {
                  const partKey = `${activeGroup.groupKey}_${idx}`;
                  const waUrl = activeGroup.hasValidRecipientPhone
                    ? generateWhatsAppWebUrl(activeGroup.normalizedPhone, partText)
                    : '';
                  const isCopied = copiedPartKey === partKey;

                  return (
                    <div
                      key={partKey}
                      className="bg-[#0b141a] border border-[#202c33] rounded-xl p-3.5 space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-teal-300">
                          {activeMessageParts.length > 1
                            ? `Bagian ${idx + 1} dari ${activeMessageParts.length}`
                            : 'Pesan Lengkap'}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleCopyReturPart(partText, partKey)}
                            className={`px-2.5 py-1 rounded text-[11px] font-bold flex items-center gap-1 transition-colors ${
                              isCopied
                                ? 'bg-emerald-600 text-white'
                                : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                            }`}
                          >
                            {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            <span>{isCopied ? 'Tersalin' : 'Salin Bagian'}</span>
                          </button>

                          {waUrl ? (
                            <a
                              href={waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="px-2.5 py-1 rounded bg-[#25D366] hover:bg-[#20ba59] text-slate-950 text-[11px] font-bold flex items-center gap-1 transition-colors"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>Buka WA {activeMessageParts.length > 1 ? `(${idx + 1}/${activeMessageParts.length})` : ''}</span>
                            </a>
                          ) : (
                            <span className="text-[11px] text-rose-400 font-semibold">
                              Nomor WA tidak tersedia
                            </span>
                          )}
                        </div>
                      </div>
                      <pre className="font-mono text-xs text-[#e9edef] whitespace-pre-wrap leading-relaxed max-h-[220px] overflow-y-auto">
                        {partText}
                      </pre>
                    </div>
                  );
                })}
              </div>

              {/* Subset confirmation list */}
              {activeGroup.rows.length > 1 && (
                <div className="bg-slate-800/50 border border-slate-700 rounded-xl p-3 space-y-2">
                  <p className="text-[11px] font-bold text-slate-300">
                    Pilih pengajuan yang benar-benar sudah dikirim ke {activeGroup.admint}:
                  </p>
                  <div className="max-h-32 overflow-y-auto space-y-1 text-xs text-slate-200">
                    {activeGroup.rows.map((r) => (
                      <label key={r.idPengajuan} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={selectedConfirmIds.has(r.idPengajuan)}
                          onChange={() =>
                            setSelectedConfirmIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(r.idPengajuan)) next.delete(r.idPengajuan);
                              else next.add(r.idPengajuan);
                              return next;
                            })
                          }
                          className="rounded border-slate-600 text-emerald-500"
                        />
                        <span className="font-mono text-amber-300">No. {r.idPengajuan}</span>
                        <span className="truncate text-slate-300">{r.namaPelanggan}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {confirmError && (
                <div className="bg-rose-500/15 border border-rose-500/40 text-rose-200 rounded-xl p-3 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{confirmError}</span>
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setWaModalState((prev) => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300"
              >
                Tutup
              </button>

              {canConfirmFollowUp && onConfirmReturSent && (
                <button
                  type="button"
                  onClick={handleConfirmRecipientSent}
                  disabled={
                    confirmingRecipientKey === activeGroup.groupKey ||
                    confirmedRecipientKeys.has(activeGroup.groupKey)
                  }
                  className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-xs font-bold transition-all disabled:opacity-60 ${
                    confirmedRecipientKeys.has(activeGroup.groupKey)
                      ? 'bg-emerald-700 text-white'
                      : 'bg-emerald-500 hover:bg-emerald-400 text-slate-950'
                  }`}
                >
                  <Send className="w-4 h-4" />
                  <span>
                    {confirmedRecipientKeys.has(activeGroup.groupKey)
                      ? `Terkonfirmasi untuk ${activeGroup.admint}`
                      : confirmingRecipientKey === activeGroup.groupKey
                      ? 'Menyimpan ke Server...'
                      : `Konfirmasi Terkirim (${activeGroup.rows.filter((r) => selectedConfirmIds.has(r.idPengajuan)).length} Pengajuan)`}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Elevated Clear Data Retur Confirmation Modal */}
      {showClearConfirm && onClearReturData && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">Clear Semua Data Retur &amp; Tukar?</h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Tindakan ini akan mengosongkan dataset aktif{' '}
                  <strong>{unconfirmedRows.length.toLocaleString('id-ID')} pengajuan</strong> Retur &amp; Tukar di server dan cache lokal dengan pencatatan audit.
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                disabled={isClearingRetur}
                className="px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isClearingRetur}
                onClick={async () => {
                  setIsClearingRetur(true);
                  try {
                    await onClearReturData();
                    setShowClearConfirm(false);
                  } finally {
                    setIsClearingRetur(false);
                  }
                }}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isClearingRetur ? 'Menghapus...' : 'Ya, Clear Data Retur'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
