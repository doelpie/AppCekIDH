import React, { useState, useMemo, useRef } from 'react';
import {
  UploadCloud,
  Trash2,
  RefreshCw,
  Table2,
  Filter,
  Rows3,
  Columns3,
  Calculator,
  Play,
  RotateCcw,
  Download,
  Search,
  X,
  ChevronUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  FileSpreadsheet,
  Layers,
  Check,
  AlertTriangle,
  Database,
  ArrowUpDown,
  Eye,
  Clock
} from 'lucide-react';
import {
  ClosingDataset,
  PivotAggregation,
  PivotConfig,
  PivotValueConfig
} from '../types';
import { ParseProgress } from '../utils/csvParser';
import { CLOSING_ENRICHED_COLUMNS } from '../utils/closingParser';
import {
  computePivotTable,
  detectNumericColumns,
  getUniqueColumnValues,
  formatPivotMetricLabel,
  formatPivotNumber,
  getPivotCellValue,
  getPivotRowTotal,
  getPivotColTotal,
  buildPivotCsvBlob,
  buildRawClosingCsvBlob,
  PivotResult
} from '../utils/pivotEngine';

interface ClosingIdhViewProps {
  dataset: ClosingDataset;
  isLoading: boolean;
  isClearing: boolean;
  isRefreshing: boolean;
  progress: ParseProgress | null;
  onUploadClosingCsv: (files: File[]) => void;
  onClearAllClosing: () => Promise<void>;
  onRefreshFromFirebase: () => Promise<void>;
  onShowToast: (msg: string) => void;
}

type PivotZone = 'filters' | 'rows' | 'cols' | 'values';

const ENRICHED_SET = new Set<string>(CLOSING_ENRICHED_COLUMNS);

export const ClosingIdhView: React.FC<ClosingIdhViewProps> = ({
  dataset,
  isLoading,
  isClearing,
  isRefreshing,
  progress,
  onUploadClosingCsv,
  onClearAllClosing,
  onRefreshFromFirebase,
  onShowToast
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Upload UI & modals state
  const [isDragOver, setIsDragOver] = useState(false);
  const [showUploadDropzone, setShowUploadDropzone] = useState(false);
  const [showBatchHistory, setShowBatchHistory] = useState(false);
  const [showClearConfirm, setShowClearConfirm] = useState(false);

  // Field list search & filter
  const [fieldSearch, setFieldSearch] = useState('');
  const [fieldTypeFilter, setFieldTypeFilter] = useState<'all' | 'lookup' | 'numeric'>('all');

  // Drag-and-drop state for Pivot Builder
  const [draggedField, setDraggedField] = useState<string | null>(null);
  const [activeDropZone, setActiveDropZone] = useState<PivotZone | null>(null);

  // Filter checklist popover state
  const [openFilterField, setOpenFilterField] = useState<string | null>(null);
  const [filterOptionSearch, setFilterOptionSearch] = useState('');

  // Draft Pivot Configuration (editable freely WITHOUT rendering data until "Tampilkan Data" is clicked!)
  const [pivotConfig, setPivotConfig] = useState<PivotConfig>({
    filterFields: [],
    filterSelections: {},
    rowFields: [],
    colFields: [],
    valueFields: []
  });

  // Explicit Display Gate (Requirement #6: data ONLY displays after clicking "Tampilkan Data")
  const [renderedState, setRenderedState] = useState<{
    config: PivotConfig;
    result: PivotResult;
    datasetRowCountSnapshot: number;
    generatedAt: string;
  } | null>(null);
  const [hasUnappliedChanges, setHasUnappliedChanges] = useState<boolean>(false);
  const [configError, setConfigError] = useState<string | null>(null);

  // Output view mode (Pivot Table vs Raw All Columns — both inside the gated output after clicking Tampilkan Data)
  const [outputViewMode, setOutputViewMode] = useState<'pivot' | 'raw'>('pivot');

  // Output table search, sort, pagination
  const [pivotRowSearch, setPivotRowSearch] = useState('');
  const [pivotSort, setPivotSort] = useState<{
    type: 'label' | 'total';
    index: number;
    valId?: string;
    dir: 'asc' | 'desc';
  } | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Raw data search & pagination
  const [rawSearch, setRawSearch] = useState('');
  const [rawPage, setRawPage] = useState(1);
  const [rawPageSize, setRawPageSize] = useState(50);

  // Auto-detect numeric columns for smart Sum vs Count defaults
  const numericColumns = useMemo(
    () => detectNumericColumns(dataset.headers, dataset.rows),
    [dataset.headers, dataset.rows]
  );

  // Check if dataset changed since last "Tampilkan Data" click
  const isDataUpdatedSinceRender =
    renderedState !== null && renderedState.datasetRowCountSnapshot !== dataset.rows.length;

  // Filtered field list for PivotTable Fields sidebar
  const visibleFields = useMemo(() => {
    const q = fieldSearch.trim().toLowerCase();
    return dataset.headers.filter((h) => {
      if (fieldTypeFilter === 'lookup' && !ENRICHED_SET.has(h)) return false;
      if (fieldTypeFilter === 'numeric' && !numericColumns.has(h)) return false;
      if (q && !h.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [dataset.headers, fieldSearch, fieldTypeFilter, numericColumns]);

  // Unique values for whichever Filter field dropdown is currently open
  const openFilterUniqueValues = useMemo(() => {
    if (!openFilterField) return [];
    return getUniqueColumnValues(dataset.rows, openFilterField);
  }, [dataset.rows, openFilterField]);

  const filteredOpenFilterValues = useMemo(() => {
    const q = filterOptionSearch.trim().toLowerCase();
    if (!q) return openFilterUniqueValues;
    return openFilterUniqueValues.filter((v) => v.toLowerCase().includes(q));
  }, [openFilterUniqueValues, filterOptionSearch]);

  // Helper to update pivot config & mark dirty (never auto-renders!)
  const updateConfig = (updater: (prev: PivotConfig) => PivotConfig) => {
    setPivotConfig((prev) => updater(prev));
    setConfigError(null);
    if (renderedState !== null) {
      setHasUnappliedChanges(true);
    }
  };

  // Assign a field to a Pivot Zone
  const handleAddFieldToZone = (field: string, zone: PivotZone) => {
    updateConfig((prev) => {
      if (zone === 'filters') {
        if (prev.filterFields.includes(field)) return prev;
        return { ...prev, filterFields: [...prev.filterFields, field] };
      }
      if (zone === 'rows') {
        if (prev.rowFields.includes(field)) return prev;
        return {
          ...prev,
          rowFields: [...prev.rowFields, field],
          colFields: prev.colFields.filter((c) => c !== field)
        };
      }
      if (zone === 'cols') {
        if (prev.colFields.includes(field)) return prev;
        return {
          ...prev,
          colFields: [...prev.colFields, field],
          rowFields: prev.rowFields.filter((r) => r !== field)
        };
      }
      // Values: allow adding multiple aggregations (e.g. Sum + Count of same or different column)
      const defaultAgg: PivotAggregation = numericColumns.has(field) ? 'sum' : 'count';
      const alreadyHasSame = prev.valueFields.some(
        (v) => v.field === field && v.agg === defaultAgg
      );
      const nextAgg: PivotAggregation = alreadyHasSame
        ? defaultAgg === 'sum'
          ? 'count'
          : 'sum'
        : defaultAgg;

      const newVal: PivotValueConfig = {
        id: `val_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        field,
        agg: nextAgg
      };
      return {
        ...prev,
        valueFields: [...prev.valueFields, newVal]
      };
    });
  };

  const handleRemoveFromZone = (zone: PivotZone, keyOrId: string) => {
    updateConfig((prev) => {
      if (zone === 'filters') {
        const nextSel = { ...prev.filterSelections };
        delete nextSel[keyOrId];
        if (openFilterField === keyOrId) setOpenFilterField(null);
        return {
          ...prev,
          filterFields: prev.filterFields.filter((f) => f !== keyOrId),
          filterSelections: nextSel
        };
      }
      if (zone === 'rows') {
        return { ...prev, rowFields: prev.rowFields.filter((f) => f !== keyOrId) };
      }
      if (zone === 'cols') {
        return { ...prev, colFields: prev.colFields.filter((f) => f !== keyOrId) };
      }
      return { ...prev, valueFields: prev.valueFields.filter((v) => v.id !== keyOrId) };
    });
  };

  const handleMoveItem = (zone: 'rows' | 'cols' | 'values', index: number, dir: -1 | 1) => {
    updateConfig((prev) => {
      if (zone === 'values') {
        const arr = [...prev.valueFields];
        const target = index + dir;
        if (target < 0 || target >= arr.length) return prev;
        [arr[index], arr[target]] = [arr[target], arr[index]];
        return { ...prev, valueFields: arr };
      }
      const key = zone === 'rows' ? 'rowFields' : 'colFields';
      const arr = [...prev[key]];
      const target = index + dir;
      if (target < 0 || target >= arr.length) return prev;
      [arr[index], arr[target]] = [arr[target], arr[index]];
      return { ...prev, [key]: arr };
    });
  };

  const handleChangeValueAgg = (valId: string, agg: PivotAggregation) => {
    updateConfig((prev) => ({
      ...prev,
      valueFields: prev.valueFields.map((v) => (v.id === valId ? { ...v, agg } : v))
    }));
  };

  const handleToggleFilterValue = (field: string, value: string, allUnique: string[]) => {
    updateConfig((prev) => {
      const current = prev.filterSelections[field];
      // Empty / undefined means "All selected"
      let nextSet: Set<string>;
      if (!current || current.length === 0) {
        nextSet = new Set(allUnique);
        nextSet.delete(value);
      } else {
        nextSet = new Set(current);
        if (nextSet.has(value)) {
          nextSet.delete(value);
        } else {
          nextSet.add(value);
        }
      }

      // If all items are selected again, store empty array to represent "All"
      const nextList = nextSet.size === allUnique.length ? [] : Array.from(nextSet);
      return {
        ...prev,
        filterSelections: {
          ...prev.filterSelections,
          [field]: nextList
        }
      };
    });
  };

  const handleSetFilterAll = (field: string) => {
    updateConfig((prev) => {
      const nextSel = { ...prev.filterSelections };
      delete nextSel[field];
      return { ...prev, filterSelections: nextSel };
    });
  };

  const handleSelectOnlyFilteredOptions = (field: string, subset: string[]) => {
    updateConfig((prev) => ({
      ...prev,
      filterSelections: {
        ...prev.filterSelections,
        [field]: subset
      }
    }));
  };

  // Drag & drop handlers for Pivot Builder
  const handleDragStartField = (e: React.DragEvent, field: string) => {
    setDraggedField(field);
    e.dataTransfer.setData('text/plain', field);
    e.dataTransfer.effectAllowed = 'copyMove';
  };

  const handleDropToZone = (e: React.DragEvent, zone: PivotZone) => {
    e.preventDefault();
    const field = draggedField || e.dataTransfer.getData('text/plain');
    setActiveDropZone(null);
    setDraggedField(null);
    if (field && dataset.headers.includes(field)) {
      handleAddFieldToZone(field, zone);
    }
  };

  // Quick Pivot Preset (populates config ONLY; does NOT display data until user clicks "Tampilkan Data")
  const handleApplyPreset = (preset: 'divisi_nd' | 'produk_titik' | 'principal_status') => {
    const findHeader = (candidates: string[]) =>
      candidates.find((c) => dataset.headers.includes(c)) ||
      dataset.headers.find((h) =>
        candidates.some((c) => h.toLowerCase() === c.toLowerCase())
      );

    const firstNumeric = Array.from(numericColumns)[0];
    const poCol = findHeader(['IDH #PO', 'Nomor PO']) || dataset.headers[0];
    const titikCol = findHeader(['Titik Kirim']);
    const statusCol = findHeader(['Status Produk', 'Status Order']);
    const principalCol = findHeader(['Principal', 'Nama Principal']);

    if (preset === 'divisi_nd') {
      updateConfig(() => ({
        filterFields: statusCol ? [statusCol] : [],
        filterSelections: {},
        rowFields: ['Divisi', 'Produk Ok'].filter((c) => dataset.headers.includes(c)),
        colFields: ['ND'].filter((c) => dataset.headers.includes(c)),
        valueFields: firstNumeric
          ? [
              { id: 'preset_sum', field: firstNumeric, agg: 'sum' },
              { id: 'preset_cnt', field: poCol || 'Principal', agg: 'count' }
            ]
          : [{ id: 'preset_cnt', field: poCol || 'Principal', agg: 'count' }]
      }));
    } else if (preset === 'produk_titik') {
      updateConfig(() => ({
        filterFields: ['ND', 'Divisi'].filter((c) => dataset.headers.includes(c)),
        filterSelections: {},
        rowFields: ['Produk Ok'].filter((c) => dataset.headers.includes(c)),
        colFields: titikCol ? [titikCol] : [],
        valueFields: firstNumeric
          ? [{ id: 'preset_sum2', field: firstNumeric, agg: 'sum' }]
          : [{ id: 'preset_cnt2', field: poCol || 'Produk Ok', agg: 'count' }]
      }));
    } else {
      updateConfig(() => ({
        filterFields: ['Divisi'].filter((c) => dataset.headers.includes(c)),
        filterSelections: {},
        rowFields: [principalCol || 'Produk Ok'].filter((c) => dataset.headers.includes(c)),
        colFields: statusCol ? [statusCol] : [],
        valueFields: [{ id: 'preset_cnt3', field: poCol || 'Produk Ok', agg: 'count' }]
      }));
    }
    onShowToast('Preset Pivot diterapkan. Klik "Tampilkan Data" untuk melihat hasilnya.');
  };

  const handleResetPivotConfig = () => {
    setPivotConfig({
      filterFields: [],
      filterSelections: {},
      rowFields: [],
      colFields: [],
      valueFields: []
    });
    setRenderedState(null);
    setHasUnappliedChanges(false);
    setConfigError(null);
    setOpenFilterField(null);
    setPivotRowSearch('');
    setPivotSort(null);
  };

  // THE EXPLICIT TRIGGER BUTTON: Tampilkan Data
  const handleShowPivotData = () => {
    if (dataset.rows.length === 0) {
      setConfigError('Belum ada data Closing IDH. Silakan upload file CSV terlebih dahulu.');
      return;
    }

    const hasAnyPivotSelection =
      pivotConfig.rowFields.length > 0 ||
      pivotConfig.colFields.length > 0 ||
      pivotConfig.valueFields.length > 0 ||
      pivotConfig.filterFields.length > 0;

    if (!hasAnyPivotSelection) {
      setConfigError(
        'Pilih minimal satu judul kolom untuk dimasukkan ke area Filter, Baris, Kolom, atau Values terlebih dahulu.'
      );
      return;
    }

    // Snapshot config deeply so subsequent edits don't mutate the displayed table until user clicks Tampilkan Data again
    const configSnapshot: PivotConfig = {
      filterFields: [...pivotConfig.filterFields],
      filterSelections: Object.fromEntries(
        Object.entries(pivotConfig.filterSelections).map(([k, v]) => [k, [...v]])
      ),
      rowFields: [...pivotConfig.rowFields],
      colFields: [...pivotConfig.colFields],
      valueFields: pivotConfig.valueFields.map((v) => ({ ...v }))
    };

    const result = computePivotTable(dataset.rows, configSnapshot);
    setRenderedState({
      config: configSnapshot,
      result,
      datasetRowCountSnapshot: dataset.rows.length,
      generatedAt: new Date().toLocaleTimeString('id-ID')
    });
    setHasUnappliedChanges(false);
    setConfigError(null);
    setCurrentPage(1);
    setRawPage(1);
    setPivotSort(null);
  };

  // File upload handlers (CSV drop & file input)
  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files).filter(
        (f) =>
          f.name.toLowerCase().endsWith('.csv') ||
          f.type.includes('csv') ||
          f.type.includes('text')
      );
      if (files.length > 0) {
        onUploadClosingCsv(files);
        setShowUploadDropzone(false);
      } else {
        onShowToast('Mohon pilih file berekstensi .csv');
      }
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      const files = Array.from(e.target.files);
      onUploadClosingCsv(files);
      setShowUploadDropzone(false);
      e.target.value = '';
    }
  };

  // Clear all Closing data confirmation
  const handleConfirmClearAll = async () => {
    setShowClearConfirm(false);
    await onClearAllClosing();
    setRenderedState(null);
    setHasUnappliedChanges(false);
    setPivotConfig({
      filterFields: [],
      filterSelections: {},
      rowFields: [],
      colFields: [],
      valueFields: []
    });
  };

  // Search & Sort on rendered Pivot rows
  const displayedPivotRows = useMemo(() => {
    if (!renderedState) return [];
    const { result } = renderedState;
    const q = pivotRowSearch.trim().toLowerCase();

    let list = result.rowGroups;
    if (q) {
      list = list.filter((rg) => rg.labels.some((lbl) => lbl.toLowerCase().includes(q)));
    }

    if (pivotSort) {
      const dirMult = pivotSort.dir === 'asc' ? 1 : -1;
      list = [...list].sort((a, b) => {
        if (pivotSort.type === 'label') {
          const la = a.labels[pivotSort.index] || '';
          const lb = b.labels[pivotSort.index] || '';
          return la.localeCompare(lb, 'id-ID', { numeric: true }) * dirMult;
        }
        if (pivotSort.type === 'total' && pivotSort.valId) {
          const va = getPivotRowTotal(result, a.key, pivotSort.valId);
          const vb = getPivotRowTotal(result, b.key, pivotSort.valId);
          return (va - vb) * dirMult;
        }
        return 0;
      });
    }

    return list;
  }, [renderedState, pivotRowSearch, pivotSort]);

  const totalPivotPages = Math.max(1, Math.ceil(displayedPivotRows.length / pageSize));
  const paginatedPivotRows = useMemo(() => {
    if (pageSize >= 999999) return displayedPivotRows;
    const start = (currentPage - 1) * pageSize;
    return displayedPivotRows.slice(start, start + pageSize);
  }, [displayedPivotRows, currentPage, pageSize]);

  // Filtered raw rows for the secondary "Detail Data Lengkap (Semua Kolom)" tab
  const displayedRawRows = useMemo(() => {
    if (!renderedState) return [];
    const rows = renderedState.result.filteredRows;
    const q = rawSearch.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      dataset.headers.some((h) => (row[h] || '').toLowerCase().includes(q))
    );
  }, [renderedState, rawSearch, dataset.headers]);

  const totalRawPages = Math.max(1, Math.ceil(displayedRawRows.length / rawPageSize));
  const paginatedRawRows = useMemo(() => {
    const start = (rawPage - 1) * rawPageSize;
    return displayedRawRows.slice(start, start + rawPageSize);
  }, [displayedRawRows, rawPage, rawPageSize]);

  // Export CSV handlers
  const handleExportPivotCsv = () => {
    if (!renderedState) return;
    const blob = buildPivotCsvBlob(renderedState.result, renderedState.config);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Pivot_Closing_IDH_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast('Hasil Pivot Table Closing IDH berhasil diekspor ke CSV!');
  };

  const handleExportRawCsv = () => {
    if (!renderedState) return;
    const blob = buildRawClosingCsvBlob(dataset.headers, renderedState.result.filteredRows);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Data_Closing_IDH_Lengkap_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    onShowToast(
      `Berhasil mengekspor ${renderedState.result.filteredRows.length.toLocaleString('id-ID')} baris lengkap Closing IDH ke CSV!`
    );
  };

  const toggleSortLabel = (idx: number) => {
    setPivotSort((prev) => {
      if (prev && prev.type === 'label' && prev.index === idx) {
        return { ...prev, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      return { type: 'label', index: idx, dir: 'asc' };
    });
  };

  const toggleSortTotal = (valId: string) => {
    setPivotSort((prev) => {
      if (prev && prev.type === 'total' && prev.valId === valId) {
        return { ...prev, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
      }
      return { type: 'total', index: 0, valId, dir: 'desc' };
    });
  };

  const formatMb = (bytes?: number) => {
    if (!bytes) return '';
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const getFieldAssignments = (field: string): string[] => {
    const tags: string[] = [];
    if (pivotConfig.filterFields.includes(field)) tags.push('F');
    if (pivotConfig.rowFields.includes(field)) tags.push('B');
    if (pivotConfig.colFields.includes(field)) tags.push('K');
    if (pivotConfig.valueFields.some((v) => v.field === field)) tags.push('V');
    return tags;
  };

  return (
    <div className="space-y-4">
      {/* Hidden multi-file CSV input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
      />

      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
        <div>
          <h2 className="text-xl sm:text-2xl font-black text-slate-800 tracking-tight">
            Data Closing IDH
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5 tabular-nums">
            <span>
              Total Akumulasi:{' '}
              <strong className="text-slate-800 font-semibold">
                {dataset.rows.length.toLocaleString('id-ID')} baris
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-800 font-semibold">{dataset.headers.length}</strong>{' '}
              kolom (termasuk Produk Ok, Divisi, ND)
            </span>
            <span aria-hidden="true">·</span>
            <span>
              <strong className="text-slate-800 font-semibold">{dataset.batches.length}</strong>{' '}
              file terakumulasi di Firebase
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isLoading || isClearing}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-bold shadow-xs transition-all whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Upload CSV Transaksi IDH baru untuk ditambahkan ke data Closing (akumulatif, tidak menghapus data lama)"
          >
            <UploadCloud className="w-4 h-4" />
            <span>Upload CSV Transaksi IDH (Akumulasi)</span>
          </button>

          {dataset.rows.length > 0 && (
            <button
              onClick={() => setShowUploadDropzone((v) => !v)}
              disabled={isLoading}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-[#005b64]" />
              <span>{showUploadDropzone ? 'Tutup Dropzone' : 'Dropzone CSV'}</span>
            </button>
          )}

          {dataset.batches.length > 0 && (
            <button
              onClick={() => setShowBatchHistory((v) => !v)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all whitespace-nowrap shrink-0 tabular-nums"
            >
              <Clock className="w-3.5 h-3.5 text-slate-500" />
              <span>Riwayat ({dataset.batches.length})</span>
            </button>
          )}

          <button
            onClick={onRefreshFromFirebase}
            disabled={isRefreshing || isLoading || isClearing}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold transition-all whitespace-nowrap shrink-0 disabled:opacity-50"
            title="Muat ulang data Closing IDH terbaru dari Firebase"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span>Sinkron Cloud</span>
          </button>

          <button
            onClick={() => setShowClearConfirm(true)}
            disabled={isClearing || isLoading || dataset.rows.length === 0}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-xs transition-all whitespace-nowrap shrink-0 disabled:opacity-40"
            title="Hapus seluruh data Closing IDH dari Firebase dan browser"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Semua Data Closing</span>
          </button>
        </div>
      </div>

      {/* Collapsible Upload Batch History */}
      {showBatchHistory && dataset.batches.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
              <Layers className="w-4 h-4 text-[#005b64]" />
              Riwayat File CSV Terakumulasi di Firebase
            </h3>
            <button
              onClick={() => setShowBatchHistory(false)}
              className="p-1 text-slate-400 hover:text-slate-700 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto text-xs">
            {dataset.batches.map((b, i) => (
              <div
                key={b.uploadId}
                className="py-2 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono text-slate-400 tabular-nums w-6">
                    {String(i + 1).padStart(2, '0')}.
                  </span>
                  <span className="font-semibold text-slate-800 truncate">{b.fileName}</span>
                </div>
                <div className="flex items-center gap-2 text-slate-500 tabular-nums shrink-0">
                  <span className="font-semibold text-[#005b64]">
                    +{b.rowCount.toLocaleString('id-ID')} baris
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{b.columnCount} kolom</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {b.uploadedAt ? new Date(b.uploadedAt).toLocaleString('id-ID') : '-'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Upload Progress Bar */}
      {isLoading && progress && (
        <div className="bg-white border border-teal-300 rounded-xl p-4 shadow-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-800">
              {progress.status === 'syncing'
                ? 'Menambahkan batch data Closing baru ke Firebase (Mode Akumulasi — data lama tetap aman)...'
                : 'Membaca seluruh baris & kolom CSV + Lookup Produk Ok, Divisi, ND dari Master Principal...'}
            </span>
            <span className="text-xs font-mono font-bold text-[#005b64] tabular-nums">
              {progress.percent}% · {progress.loadedRows.toLocaleString('id-ID')} baris
            </span>
          </div>
          <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
            <div
              className="bg-gradient-to-r from-[#005b64] to-[#f39c12] h-full rounded-full transition-all duration-200"
              style={{ width: `${Math.max(4, progress.percent)}%` }}
            />
          </div>
          {progress.totalBytes && progress.totalBytes > 0 && (
            <p className="text-[11px] text-slate-500 tabular-nums">
              Ukuran dibaca: {formatMb(progress.bytesRead)} / {formatMb(progress.totalBytes)}
            </p>
          )}
        </div>
      )}

      {/* Drag & Drop Upload Zone (Shown automatically when empty, or toggled when populated) */}
      {(dataset.rows.length === 0 || showUploadDropzone) && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          {dataset.rows.length === 0 && (
            <div className="bg-gradient-to-r from-[#005b64] to-[#00474f] text-white rounded-xl p-5 sm:p-6">
              <h3 className="text-lg sm:text-xl font-extrabold tracking-tight">
                Penampungan Akumulatif Data Closing IDH &amp; Pivot Dinamis
              </h3>
              <p className="text-xs sm:text-sm text-teal-100/90 mt-1.5 leading-relaxed max-w-3xl">
                Upload file CSV Transaksi IDH satu per satu atau sekaligus. Setiap upload baru akan{' '}
                <strong className="text-amber-300">ditambahkan (akumulasi) ke Firebase</strong>{' '}
                tanpa menghapus data lama. Seluruh baris dan kolom CSV ditampung utuh, lalu
                dilengkapi otomatis dengan kolom{' '}
                <strong className="text-white">Produk Ok</strong>,{' '}
                <strong className="text-white">Divisi</strong>, dan{' '}
                <strong className="text-white">ND</strong> berdasarkan pencocokan kolom{' '}
                <strong className="text-white">Principal</strong> di Data Master Principal.
              </p>
            </div>
          )}

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragOver(true);
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={handleFileDrop}
            onClick={() => !isLoading && fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-xl p-8 text-center cursor-pointer transition-all ${
              isLoading
                ? 'opacity-50 pointer-events-none border-slate-200'
                : isDragOver
                ? 'border-[#005b64] bg-teal-50/50'
                : 'border-slate-300 hover:border-[#005b64] hover:bg-slate-50'
            }`}
          >
            <div className="flex flex-col items-center justify-center space-y-2.5">
              <div className="w-12 h-12 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center text-[#005b64]">
                <UploadCloud className="w-6 h-6" />
              </div>
              <p className="text-sm font-bold text-slate-800">
                Tarik &amp; letakkan file CSV Transaksi IDH di sini, atau{' '}
                <span className="text-[#005b64] underline">Pilih File CSV</span>
              </p>
              <p className="text-xs text-slate-500 max-w-xl">
                {dataset.rows.length > 0
                  ? `Data lama (${dataset.rows.length.toLocaleString('id-ID')} baris) tetap tersimpan di Firebase. File baru yang diupload akan digabungkan ke data Closing.`
                  : 'Semua baris & semua kolom CSV akan tersimpan penuh beserta lookup Produk Ok, Divisi, dan ND.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Excel-Style Pivot Table Designer (Active whenever Closing data exists) */}
      {dataset.rows.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Designer Header */}
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Table2 className="w-4 h-4 text-[#005b64]" />
              <h3 className="text-sm font-bold text-slate-800">
                Pengaturan Pivot Table (Seperti Microsoft Excel)
              </h3>
              <span className="text-xs text-slate-500 hidden sm:inline">
                — Tarik kolom atau klik F / B / K / V untuk mengatur tampilan
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-slate-400 text-[11px] mr-1">Preset Cepat:</span>
              <button
                onClick={() => handleApplyPreset('divisi_nd')}
                className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:border-[#005b64] hover:text-[#005b64] text-slate-600 font-medium transition-colors whitespace-nowrap"
              >
                Divisi &amp; Produk Ok × ND
              </button>
              <button
                onClick={() => handleApplyPreset('produk_titik')}
                className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:border-[#005b64] hover:text-[#005b64] text-slate-600 font-medium transition-colors whitespace-nowrap"
              >
                Produk Ok × Titik Kirim
              </button>
              <button
                onClick={() => handleApplyPreset('principal_status')}
                className="px-2.5 py-1 rounded-md bg-white border border-slate-200 hover:border-[#005b64] hover:text-[#005b64] text-slate-600 font-medium transition-colors whitespace-nowrap"
              >
                Principal × Status
              </button>
            </div>
          </div>

          {/* Main 12-Col Pivot Builder Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* LEFT 4 COLS: Daftar Semua Judul Kolom (PivotTable Fields) */}
            <div className="lg:col-span-4 p-4 flex flex-col">
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-bold text-slate-700">
                  Daftar Judul Kolom ({dataset.headers.length})
                </span>
                <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md text-[11px]">
                  <button
                    onClick={() => setFieldTypeFilter('all')}
                    className={`px-2 py-0.5 rounded font-medium transition-colors ${
                      fieldTypeFilter === 'all'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Semua
                  </button>
                  <button
                    onClick={() => setFieldTypeFilter('lookup')}
                    className={`px-2 py-0.5 rounded font-medium transition-colors ${
                      fieldTypeFilter === 'lookup'
                        ? 'bg-white text-[#005b64] shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Lookup (3)
                  </button>
                  <button
                    onClick={() => setFieldTypeFilter('numeric')}
                    className={`px-2 py-0.5 rounded font-medium transition-colors ${
                      fieldTypeFilter === 'numeric'
                        ? 'bg-white text-slate-900 shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Angka
                  </button>
                </div>
              </div>

              <div className="relative mb-2.5">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={fieldSearch}
                  onChange={(e) => setFieldSearch(e.target.value)}
                  placeholder="Cari nama kolom CSV / Lookup..."
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-[#005b64] focus:bg-white"
                />
                {fieldSearch && (
                  <button
                    onClick={() => setFieldSearch('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Scrollable Field List */}
              <div className="flex-1 max-h-[340px] overflow-y-auto space-y-1 pr-1">
                {visibleFields.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">
                    Kolom tidak ditemukan.
                  </p>
                ) : (
                  visibleFields.map((field) => {
                    const isLookup = ENRICHED_SET.has(field);
                    const isNum = numericColumns.has(field);
                    const assigned = getFieldAssignments(field);

                    return (
                      <div
                        key={field}
                        draggable
                        onDragStart={(e) => handleDragStartField(e, field)}
                        onDragEnd={() => {
                          setDraggedField(null);
                          setActiveDropZone(null);
                        }}
                        className={`group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs cursor-grab active:cursor-grabbing transition-colors ${
                          isLookup
                            ? 'bg-teal-50/60 border-teal-200/80 hover:border-[#005b64]'
                            : assigned.length > 0
                            ? 'bg-slate-50 border-slate-300'
                            : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <GripVertical className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <div className="min-w-0">
                            <p
                              className={`font-semibold truncate ${
                                isLookup ? 'text-[#005b64]' : 'text-slate-700'
                              }`}
                              title={field}
                            >
                              {field}
                            </p>
                            <p className="text-[10px] text-slate-400 leading-tight">
                              {isLookup
                                ? 'Lookup Master Principal'
                                : isNum
                                ? 'Angka (Sum / Count)'
                                : 'Teks (Count)'}
                              {assigned.length > 0 ? ` · Aktif: ${assigned.join(', ')}` : ''}
                            </p>
                          </div>
                        </div>

                        {/* Quick 1-click Zone Assignment Buttons */}
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleAddFieldToZone(field, 'filters')}
                            title="Tambahkan ke Filters"
                            className={`w-6 h-6 rounded text-[10px] font-bold transition-colors ${
                              pivotConfig.filterFields.includes(field)
                                ? 'bg-slate-800 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-800 hover:text-white'
                            }`}
                          >
                            F
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddFieldToZone(field, 'rows')}
                            title="Tambahkan ke Baris (Rows)"
                            className={`w-6 h-6 rounded text-[10px] font-bold transition-colors ${
                              pivotConfig.rowFields.includes(field)
                                ? 'bg-[#005b64] text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-[#005b64] hover:text-white'
                            }`}
                          >
                            B
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddFieldToZone(field, 'cols')}
                            title="Tambahkan ke Kolom (Columns)"
                            className={`w-6 h-6 rounded text-[10px] font-bold transition-colors ${
                              pivotConfig.colFields.includes(field)
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-indigo-600 hover:text-white'
                            }`}
                          >
                            K
                          </button>
                          <button
                            type="button"
                            onClick={() => handleAddFieldToZone(field, 'values')}
                            title="Tambahkan ke Values (Sum / Count)"
                            className={`w-6 h-6 rounded text-[10px] font-bold transition-colors ${
                              pivotConfig.valueFields.some((v) => v.field === field)
                                ? 'bg-amber-500 text-white'
                                : 'bg-slate-100 text-slate-600 hover:bg-amber-500 hover:text-white'
                            }`}
                          >
                            V
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-2 pt-2 border-t border-slate-100">
                Keterangan tombol cepat: <strong>F</strong> Filter · <strong>B</strong> Baris ·{' '}
                <strong>K</strong> Kolom · <strong>V</strong> Values (Sum/Count)
              </p>
            </div>

            {/* RIGHT 8 COLS: 4 Excel Pivot Quadrants */}
            <div className="lg:col-span-8 p-4 flex flex-col justify-between gap-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* QUADRANT 1: FILTERS */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setActiveDropZone('filters');
                  }}
                  onDragLeave={() => setActiveDropZone(null)}
                  onDrop={(e) => handleDropToZone(e, 'filters')}
                  className={`rounded-lg border p-3 min-h-[152px] flex flex-col transition-colors ${
                    activeDropZone === 'filters'
                      ? 'border-[#005b64] bg-teal-50/40'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Filter className="w-3.5 h-3.5 text-slate-600" />
                      Filters (Filter Data)
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {pivotConfig.filterFields.length} kolom
                    </span>
                  </div>

                  {pivotConfig.filterFields.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-md p-3 text-center">
                      Tarik kolom ke sini atau klik tombol <strong>F</strong> untuk menyaring data
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {pivotConfig.filterFields.map((field) => {
                        const selected = pivotConfig.filterSelections[field] || [];
                        const isOpen = openFilterField === field;
                        return (
                          <div key={field} className="relative">
                            <div className="flex items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-md px-2.5 py-1.5 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setOpenFilterField(isOpen ? null : field);
                                  setFilterOptionSearch('');
                                }}
                                className="flex-1 flex items-center justify-between gap-2 text-left min-w-0"
                              >
                                <span className="font-semibold text-slate-800 truncate">
                                  {field}
                                </span>
                                <span className="text-[11px] text-[#005b64] font-medium whitespace-nowrap shrink-0">
                                  {selected.length === 0
                                    ? 'Semua nilai'
                                    : `${selected.length} dipilih`}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleRemoveFromZone('filters', field)}
                                className="p-0.5 text-slate-400 hover:text-rose-600 rounded"
                                title="Hapus dari Filters"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            {/* Excel-like Multi-Select Filter Popover */}
                            {isOpen && (
                              <div className="mt-1 bg-white border border-slate-300 rounded-lg shadow-lg p-2.5 z-30 relative">
                                <div className="flex items-center justify-between gap-2 mb-2">
                                  <span className="text-[11px] font-bold text-slate-700 truncate">
                                    Pilih nilai: {field}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setOpenFilterField(null)}
                                    className="text-[11px] font-semibold text-[#005b64] hover:underline"
                                  >
                                    Selesai
                                  </button>
                                </div>
                                <input
                                  type="text"
                                  value={filterOptionSearch}
                                  onChange={(e) => setFilterOptionSearch(e.target.value)}
                                  placeholder="Cari nilai filter..."
                                  className="w-full px-2 py-1 text-xs border border-slate-200 rounded mb-2 focus:outline-none focus:border-[#005b64]"
                                />
                                <div className="flex items-center justify-between text-[11px] mb-1.5 pb-1 border-b border-slate-100">
                                  <button
                                    type="button"
                                    onClick={() => handleSetFilterAll(field)}
                                    className="text-[#005b64] font-semibold hover:underline"
                                  >
                                    Pilih Semua ({openFilterUniqueValues.length})
                                  </button>
                                  {filterOptionSearch.trim() && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleSelectOnlyFilteredOptions(
                                          field,
                                          filteredOpenFilterValues
                                        )
                                      }
                                      className="text-amber-700 font-semibold hover:underline"
                                    >
                                      Pilih hasil cari ({filteredOpenFilterValues.length})
                                    </button>
                                  )}
                                </div>
                                <div className="max-h-40 overflow-y-auto space-y-1">
                                  {filteredOpenFilterValues.slice(0, 200).map((val) => {
                                    const isChecked =
                                      selected.length === 0 || selected.includes(val);
                                    return (
                                      <label
                                        key={val}
                                        className="flex items-center gap-2 text-xs text-slate-700 hover:bg-slate-50 px-1 py-0.5 rounded cursor-pointer"
                                      >
                                        <input
                                          type="checkbox"
                                          checked={isChecked}
                                          onChange={() =>
                                            handleToggleFilterValue(
                                              field,
                                              val,
                                              openFilterUniqueValues
                                            )
                                          }
                                          className="rounded border-slate-300 text-[#005b64] focus:ring-[#005b64]"
                                        />
                                        <span className="truncate">{val}</span>
                                      </label>
                                    );
                                  })}
                                  {filteredOpenFilterValues.length > 200 && (
                                    <p className="text-[10px] text-slate-400 px-1 pt-1">
                                      Menampilkan 200 dari {filteredOpenFilterValues.length} nilai.
                                      Gunakan kolom pencarian untuk menyaring lebih spesifik.
                                    </p>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* QUADRANT 2: COLUMNS (KOLOM) */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setActiveDropZone('cols');
                  }}
                  onDragLeave={() => setActiveDropZone(null)}
                  onDrop={(e) => handleDropToZone(e, 'cols')}
                  className={`rounded-lg border p-3 min-h-[152px] flex flex-col transition-colors ${
                    activeDropZone === 'cols'
                      ? 'border-indigo-500 bg-indigo-50/40'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Columns3 className="w-3.5 h-3.5 text-indigo-600" />
                      Columns (Kolom Horizontal)
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {pivotConfig.colFields.length} kolom
                    </span>
                  </div>

                  {pivotConfig.colFields.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-md p-3 text-center">
                      Tarik kolom ke sini atau klik <strong>K</strong> (opsional, misal: ND / Titik Kirim)
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {pivotConfig.colFields.map((field, idx) => (
                        <div
                          key={field}
                          className="flex items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-md px-2.5 py-1.5 text-xs"
                        >
                          <span className="font-semibold text-slate-800 truncate">{field}</span>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveItem('cols', idx, -1)}
                              disabled={idx === 0}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveItem('cols', idx, 1)}
                              disabled={idx === pivotConfig.colFields.length - 1}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveFromZone('cols', field)}
                              className="p-0.5 text-slate-400 hover:text-rose-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* QUADRANT 3: ROWS (BARIS) */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setActiveDropZone('rows');
                  }}
                  onDragLeave={() => setActiveDropZone(null)}
                  onDrop={(e) => handleDropToZone(e, 'rows')}
                  className={`rounded-lg border p-3 min-h-[152px] flex flex-col transition-colors ${
                    activeDropZone === 'rows'
                      ? 'border-[#005b64] bg-teal-50/40'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Rows3 className="w-3.5 h-3.5 text-[#005b64]" />
                      Rows (Baris Vertikal)
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {pivotConfig.rowFields.length} kolom
                    </span>
                  </div>

                  {pivotConfig.rowFields.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-md p-3 text-center">
                      Tarik kolom ke sini atau klik <strong>B</strong> (misal: Divisi, Produk Ok, Principal)
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {pivotConfig.rowFields.map((field, idx) => (
                        <div
                          key={field}
                          className="flex items-center justify-between gap-1.5 bg-white border border-slate-200 rounded-md px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="text-[10px] font-mono text-slate-400">{idx + 1}.</span>
                            <span className="font-semibold text-slate-800 truncate">{field}</span>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveItem('rows', idx, -1)}
                              disabled={idx === 0}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveItem('rows', idx, 1)}
                              disabled={idx === pivotConfig.rowFields.length - 1}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveFromZone('rows', field)}
                              className="p-0.5 text-slate-400 hover:text-rose-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* QUADRANT 4: VALUES (SUM / COUNT) */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setActiveDropZone('values');
                  }}
                  onDragLeave={() => setActiveDropZone(null)}
                  onDrop={(e) => handleDropToZone(e, 'values')}
                  className={`rounded-lg border p-3 min-h-[152px] flex flex-col transition-colors ${
                    activeDropZone === 'values'
                      ? 'border-amber-500 bg-amber-50/40'
                      : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-xs font-bold text-slate-700 flex items-center gap-1.5">
                      <Calculator className="w-3.5 h-3.5 text-amber-600" />
                      Values (Sum / Count)
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums">
                      {pivotConfig.valueFields.length} metrik
                    </span>
                  </div>

                  {pivotConfig.valueFields.length === 0 ? (
                    <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400 border border-dashed border-slate-200 rounded-md p-3 text-center">
                      Tarik kolom ke sini atau klik <strong>V</strong> untuk menampilkan Sum atau Count
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {pivotConfig.valueFields.map((valCfg, idx) => (
                        <div
                          key={valCfg.id}
                          className="flex items-center justify-between gap-2 bg-white border border-slate-200 rounded-md px-2.5 py-1.5 text-xs"
                        >
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <select
                              value={valCfg.agg}
                              onChange={(e) =>
                                handleChangeValueAgg(valCfg.id, e.target.value as PivotAggregation)
                              }
                              aria-label={`Fungsi agregasi untuk ${valCfg.field}`}
                              className="bg-amber-50 border border-amber-300 text-amber-900 font-bold text-[11px] rounded px-1.5 py-0.5 focus:outline-none focus:border-[#005b64]"
                            >
                              <option value="sum">Sum</option>
                              <option value="count">Count</option>
                              <option value="count_distinct">Count Unik</option>
                              <option value="avg">Average</option>
                            </select>
                            <span className="font-semibold text-slate-800 truncate">
                              {valCfg.field}
                            </span>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveItem('values', idx, -1)}
                              disabled={idx === 0}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveItem('values', idx, 1)}
                              disabled={idx === pivotConfig.valueFields.length - 1}
                              className="p-0.5 text-slate-400 hover:text-slate-700 disabled:opacity-30"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveFromZone('values', valCfg.id)}
                              className="p-0.5 text-slate-400 hover:text-rose-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Explicit "Tampilkan Data" Action Footer */}
              <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleResetPivotConfig}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-600 text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Pengaturan</span>
                  </button>

                  {configError && (
                    <span className="text-xs font-semibold text-rose-600 flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      {configError}
                    </span>
                  )}

                  {!configError && (hasUnappliedChanges || isDataUpdatedSinceRender) && (
                    <span className="text-xs font-semibold text-amber-700">
                      Pengaturan atau data berubah — klik Tampilkan Data untuk memperbarui hasil.
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleShowPivotData}
                  className={`flex items-center gap-2 px-5 py-2.5 rounded-lg text-white text-xs sm:text-sm font-bold shadow-sm transition-all active:scale-95 whitespace-nowrap shrink-0 ${
                    hasUnappliedChanges || isDataUpdatedSinceRender
                      ? 'bg-[#f39c12] hover:bg-[#e67e22]'
                      : 'bg-[#005b64] hover:bg-[#00474f]'
                  }`}
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>Tampilkan Data</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* OUTPUT SECTION — Strictly hidden until user clicks "Tampilkan Data" */}
      {dataset.rows.length > 0 && !renderedState && (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center">
          <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
            <Eye className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-slate-800">
            Data Belum Ditampilkan
          </h3>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
            Atur judul kolom pada bagian <strong>Filters</strong>, <strong>Rows (Baris)</strong>,{' '}
            <strong>Columns (Kolom)</strong>, dan <strong>Values (Sum / Count)</strong> di atas,
            lalu klik tombol <strong>Tampilkan Data</strong> untuk memproses dan menampilkan tabel
            Pivot.
          </p>
        </div>
      )}

      {/* RENDERED PIVOT TABLE / RAW DATA OUTPUT */}
      {dataset.rows.length > 0 && renderedState && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {/* Output Toolbar */}
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              {/* Segmented View Switcher */}
              <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg text-xs">
                <button
                  type="button"
                  onClick={() => setOutputViewMode('pivot')}
                  className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                    outputViewMode === 'pivot'
                      ? 'bg-white text-[#005b64] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Hasil Pivot Table
                </button>
                <button
                  type="button"
                  onClick={() => setOutputViewMode('raw')}
                  className={`px-3 py-1 rounded-md font-semibold transition-colors whitespace-nowrap ${
                    outputViewMode === 'raw'
                      ? 'bg-white text-[#005b64] shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Detail Semua Kolom ({renderedState.result.filteredRowCount.toLocaleString('id-ID')})
                </button>
              </div>

              {/* Clean Unboxed Metadata */}
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <span>
                  Sumber terfilter:{' '}
                  <strong className="text-slate-800">
                    {renderedState.result.filteredRowCount.toLocaleString('id-ID')}
                  </strong>{' '}
                  baris
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Baris Pivot:{' '}
                  <strong className="text-slate-800">
                    {renderedState.result.rowGroups.length.toLocaleString('id-ID')}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>Diperbarui {renderedState.generatedAt}</span>
                {renderedState.result.usedAutoCount && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#005b64] font-medium">
                      Values otomatis: Count of Baris
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={outputViewMode === 'pivot' ? pivotRowSearch : rawSearch}
                  onChange={(e) => {
                    if (outputViewMode === 'pivot') {
                      setPivotRowSearch(e.target.value);
                      setCurrentPage(1);
                    } else {
                      setRawSearch(e.target.value);
                      setRawPage(1);
                    }
                  }}
                  placeholder={
                    outputViewMode === 'pivot' ? 'Cari baris Pivot...' : 'Cari di semua kolom...'
                  }
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-[#005b64] w-48"
                />
              </div>

              <button
                type="button"
                onClick={
                  outputViewMode === 'pivot' ? handleExportPivotCsv : handleExportRawCsv
                }
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>
                  {outputViewMode === 'pivot' ? 'Export Pivot CSV' : 'Export Semua Kolom CSV'}
                </span>
              </button>
            </div>
          </div>

          {renderedState.result.truncatedColGroupCount > 0 && outputViewMode === 'pivot' && (
            <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-800">
              Kolom Pivot memiliki lebih dari 150 kombinasi unik. Menampilkan 150 kolom pertama (+
              {renderedState.result.truncatedColGroupCount.toLocaleString('id-ID')} kolom lainnya
              disembunyikan agar tampilan tetap cepat). Gunakan Filter untuk mempersempit kolom.
            </div>
          )}

          {/* MODE 1: EXCEL-STYLE PIVOT TABLE */}
          {outputViewMode === 'pivot' ? (
            <>
              <div className="overflow-x-auto max-h-[620px] overflow-y-auto">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 z-20">
                    {/* Tier 1 Header: Row Labels + Column Group Spans + Row Grand Total */}
                    {renderedState.config.colFields.length > 0 && (
                      <tr className="bg-[#005b64] text-white">
                        <th
                          colSpan={Math.max(1, renderedState.config.rowFields.length)}
                          className="px-3 py-2 text-left font-bold border-r border-teal-700/60 whitespace-nowrap sticky left-0 z-30 bg-[#005b64]"
                        >
                          {renderedState.config.colFields.join(' / ')}
                        </th>
                        {renderedState.result.colGroups.map((cg) => (
                          <th
                            key={cg.key}
                            colSpan={renderedState.result.effectiveValues.length}
                            className="px-3 py-2 text-center font-bold border-r border-teal-700/60 whitespace-nowrap"
                          >
                            {cg.labels.join(' / ')}
                          </th>
                        ))}
                        <th
                          colSpan={renderedState.result.effectiveValues.length}
                          className="px-3 py-2 text-center font-extrabold bg-[#00444b] whitespace-nowrap"
                        >
                          Grand Total
                        </th>
                      </tr>
                    )}

                    {/* Tier 2 Header: Row Field Names + Individual Value Metric Headers */}
                    <tr className="bg-slate-100 text-slate-700 border-b border-slate-300">
                      {(renderedState.config.rowFields.length > 0
                        ? renderedState.config.rowFields
                        : ['Ringkasan']
                      ).map((rf, idx) => (
                        <th
                          key={rf}
                          onClick={() => toggleSortLabel(idx)}
                          className={`px-3 py-2.5 text-left font-bold border-r border-slate-200 whitespace-nowrap cursor-pointer hover:bg-slate-200/70 select-none ${
                            idx === 0 ? 'sticky left-0 z-30 bg-slate-100' : ''
                          }`}
                        >
                          <div className="flex items-center gap-1">
                            <span>{rf}</span>
                            <ArrowUpDown className="w-3 h-3 text-slate-400" />
                          </div>
                        </th>
                      ))}

                      {renderedState.result.colGroups.map((cg) =>
                        renderedState.result.effectiveValues.map((vc) => (
                          <th
                            key={`${cg.key}__${vc.id}`}
                            onClick={() =>
                              renderedState.config.colFields.length === 0
                                ? toggleSortTotal(vc.id)
                                : undefined
                            }
                            className={`px-3 py-2.5 text-right font-bold border-r border-slate-200 whitespace-nowrap ${
                              renderedState.config.colFields.length === 0
                                ? 'cursor-pointer hover:bg-slate-200/70 select-none'
                                : ''
                            }`}
                          >
                            <div className="inline-flex items-center justify-end gap-1">
                              <span>{formatPivotMetricLabel(vc)}</span>
                              {renderedState.config.colFields.length === 0 && (
                                <ArrowUpDown className="w-3 h-3 text-slate-400" />
                              )}
                            </div>
                          </th>
                        ))
                      )}

                      {renderedState.config.colFields.length > 0 &&
                        renderedState.result.effectiveValues.map((vc) => (
                          <th
                            key={`gt__${vc.id}`}
                            onClick={() => toggleSortTotal(vc.id)}
                            className="px-3 py-2.5 text-right font-extrabold text-[#005b64] bg-teal-50/70 border-l border-slate-300 whitespace-nowrap cursor-pointer hover:bg-teal-100/70 select-none"
                          >
                            <div className="inline-flex items-center justify-end gap-1">
                              <span>{formatPivotMetricLabel(vc)}</span>
                              <ArrowUpDown className="w-3 h-3 text-[#005b64]" />
                            </div>
                          </th>
                        ))}
                    </tr>
                  </thead>

                  <tbody className="divide-y divide-slate-100">
                    {paginatedPivotRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={
                            Math.max(1, renderedState.config.rowFields.length) +
                            renderedState.result.colGroups.length *
                              renderedState.result.effectiveValues.length +
                            (renderedState.config.colFields.length > 0
                              ? renderedState.result.effectiveValues.length
                              : 0)
                          }
                          className="px-4 py-8 text-center text-slate-400"
                        >
                          Tidak ada data yang cocok dengan filter atau pencarian saat ini.
                        </td>
                      </tr>
                    ) : (
                      paginatedPivotRows.map((rg, rIdx) => (
                        <tr
                          key={rg.key}
                          className="hover:bg-teal-50/30 transition-colors"
                        >
                          {rg.labels.map((label, lIdx) => (
                            <td
                              key={`${rg.key}_l_${lIdx}`}
                              className={`px-3 py-2 font-medium text-slate-800 border-r border-slate-100 whitespace-nowrap ${
                                lIdx === 0
                                  ? 'sticky left-0 z-10 bg-white font-semibold'
                                  : ''
                              } ${rIdx % 2 === 1 && lIdx === 0 ? 'bg-slate-50/70' : ''}`}
                            >
                              {label}
                            </td>
                          ))}

                          {renderedState.result.colGroups.map((cg) =>
                            renderedState.result.effectiveValues.map((vc) => {
                              const num = getPivotCellValue(
                                renderedState.result,
                                rg.key,
                                cg.key,
                                vc.id
                              );
                              return (
                                <td
                                  key={`${rg.key}_${cg.key}_${vc.id}`}
                                  className={`px-3 py-2 text-right font-mono border-r border-slate-100 whitespace-nowrap ${
                                    num === 0 ? 'text-slate-300' : 'text-slate-800'
                                  }`}
                                >
                                  {formatPivotNumber(num, vc.agg)}
                                </td>
                              );
                            })
                          )}

                          {renderedState.config.colFields.length > 0 &&
                            renderedState.result.effectiveValues.map((vc) => {
                              const rt = getPivotRowTotal(renderedState.result, rg.key, vc.id);
                              return (
                                <td
                                  key={`${rg.key}_rt_${vc.id}`}
                                  className="px-3 py-2 text-right font-mono font-bold text-[#005b64] bg-teal-50/30 border-l border-slate-200 whitespace-nowrap"
                                >
                                  {formatPivotNumber(rt, vc.agg)}
                                </td>
                              );
                            })}
                        </tr>
                      ))
                    )}
                  </tbody>

                  {/* Sticky Bottom Grand Total Row */}
                  <tfoot className="sticky bottom-0 z-20">
                    <tr className="bg-slate-800 text-white font-bold border-t-2 border-slate-700">
                      {(renderedState.config.rowFields.length > 0
                        ? renderedState.config.rowFields
                        : ['Ringkasan']
                      ).map((rf, idx) => (
                        <td
                          key={`foot_${rf}`}
                          className={`px-3 py-2.5 text-left whitespace-nowrap border-r border-slate-700 ${
                            idx === 0 ? 'sticky left-0 z-30 bg-slate-800' : ''
                          }`}
                        >
                          {idx === 0 ? 'Grand Total' : ''}
                        </td>
                      ))}

                      {renderedState.result.colGroups.map((cg) =>
                        renderedState.result.effectiveValues.map((vc) => (
                          <td
                            key={`ct_${cg.key}_${vc.id}`}
                            className="px-3 py-2.5 text-right font-mono border-r border-slate-700 whitespace-nowrap"
                          >
                            {formatPivotNumber(
                              getPivotColTotal(renderedState.result, cg.key, vc.id),
                              vc.agg
                            )}
                          </td>
                        ))
                      )}

                      {renderedState.config.colFields.length > 0 &&
                        renderedState.result.effectiveValues.map((vc) => (
                          <td
                            key={`gt_all_${vc.id}`}
                            className="px-3 py-2.5 text-right font-mono text-amber-300 bg-slate-900 border-l border-slate-700 whitespace-nowrap"
                          >
                            {formatPivotNumber(renderedState.result.grandTotals[vc.id], vc.agg)}
                          </td>
                        ))}
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Pivot Pagination Footer */}
              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <div className="flex items-center gap-2">
                  <span>
                    Menampilkan{' '}
                    <strong>{paginatedPivotRows.length.toLocaleString('id-ID')}</strong> dari{' '}
                    <strong>{displayedPivotRows.length.toLocaleString('id-ID')}</strong> baris
                    Pivot
                  </span>
                  <select
                    value={pageSize}
                    onChange={(e) => {
                      setPageSize(Number(e.target.value));
                      setCurrentPage(1);
                    }}
                    className="bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                  >
                    <option value={50}>50 / hal</option>
                    <option value={100}>100 / hal</option>
                    <option value={250}>250 / hal</option>
                    <option value={999999}>Semua</option>
                  </select>
                </div>

                {pageSize < 999999 && totalPivotPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      disabled={currentPage <= 1}
                      className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2">
                      Hal {currentPage} / {totalPivotPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCurrentPage((p) => Math.min(totalPivotPages, p + 1))}
                      disabled={currentPage >= totalPivotPages}
                      className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </>
          ) : (
            /* MODE 2: DETAIL SEMUA KOLOM (ALL RAW COLUMNS + PRODUK OK, DIVISI, ND) */
            <>
              <div className="overflow-x-auto max-h-[620px] overflow-y-auto">
                <table className="w-full text-xs border-collapse tabular-nums">
                  <thead className="sticky top-0 z-20 bg-slate-100 border-b border-slate-300">
                    <tr>
                      <th className="px-3 py-2.5 text-left font-bold text-slate-600 border-r border-slate-200 whitespace-nowrap">
                        #
                      </th>
                      {dataset.headers.map((h) => {
                        const isEnriched = ENRICHED_SET.has(h);
                        return (
                          <th
                            key={h}
                            className={`px-3 py-2.5 text-left font-bold border-r border-slate-200 whitespace-nowrap ${
                              isEnriched
                                ? 'bg-teal-50 text-[#005b64]'
                                : 'text-slate-700'
                            }`}
                          >
                            {h}
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedRawRows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={dataset.headers.length + 1}
                          className="px-4 py-8 text-center text-slate-400"
                        >
                          Tidak ada baris yang cocok.
                        </td>
                      </tr>
                    ) : (
                      paginatedRawRows.map((row, idx) => (
                        <tr key={idx} className="hover:bg-slate-50">
                          <td className="px-3 py-1.5 text-slate-400 font-mono border-r border-slate-100 whitespace-nowrap">
                            {(rawPage - 1) * rawPageSize + idx + 1}
                          </td>
                          {dataset.headers.map((h) => {
                            const isEnriched = ENRICHED_SET.has(h);
                            return (
                              <td
                                key={h}
                                className={`px-3 py-1.5 border-r border-slate-100 whitespace-nowrap max-w-[280px] truncate ${
                                  isEnriched
                                    ? 'bg-teal-50/30 font-semibold text-[#005b64]'
                                    : 'text-slate-700'
                                }`}
                                title={row[h] || ''}
                              >
                                {row[h] || '-'}
                              </td>
                            );
                          })}
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <div className="flex items-center gap-2">
                  <span>
                    Menampilkan{' '}
                    <strong>{paginatedRawRows.length.toLocaleString('id-ID')}</strong> dari{' '}
                    <strong>{displayedRawRows.length.toLocaleString('id-ID')}</strong> baris
                    lengkap
                  </span>
                  <select
                    value={rawPageSize}
                    onChange={(e) => {
                      setRawPageSize(Number(e.target.value));
                      setRawPage(1);
                    }}
                    className="bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                  >
                    <option value={50}>50 / hal</option>
                    <option value={100}>100 / hal</option>
                    <option value={250}>250 / hal</option>
                  </select>
                </div>

                {totalRawPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setRawPage((p) => Math.max(1, p - 1))}
                      disabled={rawPage <= 1}
                      className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2">
                      Hal {rawPage} / {totalRawPages}
                    </span>
                    <button
                      type="button"
                      onClick={() => setRawPage((p) => Math.min(totalRawPages, p + 1))}
                      disabled={rawPage >= totalRawPages}
                      className="p-1.5 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* In-App Confirmation Modal for Clear All Closing Data (no window.confirm) */}
      {showClearConfirm && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Clear Semua Data Closing IDH?
                </h3>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  Tindakan ini akan menghapus seluruh{' '}
                  <strong>{dataset.rows.length.toLocaleString('id-ID')} baris</strong> data
                  akumulasi Closing IDH ({dataset.batches.length} file) secara permanen dari
                  Firebase dan penyimpanan lokal browser. Data Master Principal dan Daftar
                  Transaksi tidak akan terpengaruh.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-semibold"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleConfirmClearAll}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Ya, Hapus Semua Data Closing</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
