import React, { useState } from 'react';
import {
  Search,
  X,
  Copy,
  Download,
  Share2,
  AlertCircle,
  ArrowUpDown,
  Flame,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { FilterState } from '../types';
import { DateRangeCalendarPicker } from './DateRangeCalendarPicker';

interface FilterBarProps {
  filter: FilterState;
  onFilterChange: (newFilter: Partial<FilterState>) => void;
  onResetFilters: () => void;
  principals: string[];
  titikKirimList: string[];
  adminList: string[];
  availableDates: string[];
  filteredCount: number;
  totalCount: number;
  followedUpCount?: number;
  unfollowedCount?: number;
  onBatchCopyWhatsApp: () => void;
  onExportCsv: () => void;
  selectedRowsCount: number;
  onCopySelectedWhatsApp: () => void;
}

export const FilterBar: React.FC<FilterBarProps> = ({
  filter,
  onFilterChange,
  onResetFilters,
  principals,
  titikKirimList,
  adminList,
  availableDates,
  filteredCount,
  totalCount,
  followedUpCount = 0,
  unfollowedCount = 0,
  onBatchCopyWhatsApp,
  onExportCsv,
  selectedRowsCount,
  onCopySelectedWhatsApp
}) => {
  const [isFilterExpanded, setIsFilterExpanded] = useState(true);

  const followUpFilter = filter.followUpFilter || 'all';

  const isAnyFilterActive =
    filter.statusFilter !== 'all' ||
    followUpFilter !== 'all' ||
    filter.principal !== '' ||
    filter.titikKirim !== '' ||
    filter.admint !== '' ||
    filter.dateFilter !== '' ||
    Boolean(filter.startDate) ||
    Boolean(filter.endDate) ||
    filter.searchQuery !== '' ||
    selectedRowsCount > 0;

  const sortOrder = filter.sortOrder || 'asc';

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-xs mb-5">
      {/* Top Bar: "Filter/Export CSV" */}
      <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 rounded-t-xl flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            onClick={() => setIsFilterExpanded(!isFilterExpanded)}
            className="flex items-center gap-1.5 text-xs font-bold text-[#005b64] hover:text-[#00474f]"
          >
            <span className="w-5 h-5 rounded bg-teal-100 flex items-center justify-center text-xs font-bold">
              {isFilterExpanded ? '−' : '+'}
            </span>
            <span className="text-sm">Filter / Export CSV</span>
          </button>
          <span className="text-xs text-slate-500 font-medium">
            ({filteredCount.toLocaleString('id-ID')} dari {totalCount.toLocaleString('id-ID')} ORDERAN PO IDH)
          </span>
        </div>

        {/* Quick Export & Batch Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Date Sort Toggle Button */}
          <button
            type="button"
            onClick={() =>
              onFilterChange({
                sortOrder: sortOrder === 'asc' ? 'desc' : 'asc'
              })
            }
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-teal-50 hover:bg-teal-100 text-[#005b64] border border-teal-300 text-xs font-bold transition-all"
            title="Ubah urutan tanggal PO pada tabel"
          >
            <ArrowUpDown className="w-3.5 h-3.5" />
            <span>
              Urutan TGL: {sortOrder === 'asc' ? 'Terlama → Terbaru' : 'Terbaru → Terlama'}
            </span>
          </button>

          {selectedRowsCount > 0 ? (
            <button
              onClick={onCopySelectedWhatsApp}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-xs active:scale-95 transition-all"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>
                Share WA Terpilih ({selectedRowsCount.toLocaleString('id-ID')} ORDERAN PO IDH)
              </span>
            </button>
          ) : (
            <button
              onClick={onBatchCopyWhatsApp}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#f39c12] hover:bg-[#e67e22] text-white text-xs font-bold shadow-xs active:scale-95 transition-all"
              title="Salin semua ORDERAN PO IDH yang difilter ke chat WhatsApp & tandai Sudah Follow-Up WA"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share Semua WA ({filteredCount.toLocaleString('id-ID')} ORDERAN PO IDH)</span>
            </button>
          )}

          <button
            onClick={onExportCsv}
            className="flex items-center gap-1 px-3 py-1.5 rounded bg-[#005b64] hover:bg-[#00474f] text-white text-xs font-semibold shadow-xs transition-all"
            title="Download semua baris CSV yang difilter"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Semua CSV ({filteredCount.toLocaleString('id-ID')})</span>
          </button>
        </div>
      </div>

      {/* Main Filter Content */}
      {isFilterExpanded && (
        <div className="p-4 space-y-3 bg-white rounded-b-xl">
          {/* Row 1: Search & Status Selector */}
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            {/* Search Input */}
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filter.searchQuery}
                onChange={(e) => onFilterChange({ searchQuery: e.target.value })}
                placeholder="Cari Nomor PO / Nama Outlet / ProdOk / Principal / Admint..."
                className="w-full bg-slate-50 border border-slate-300 rounded-lg pl-10 pr-9 py-2 text-xs text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-[#005b64] focus:bg-white transition-all font-medium"
              />
              {filter.searchQuery && (
                <button
                  onClick={() => onFilterChange({ searchQuery: '' })}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            {/* Status Tabs */}
            <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 shrink-0 text-xs font-semibold overflow-x-auto">
              <button
                type="button"
                onClick={() => onFilterChange({ statusFilter: 'blank_only' })}
                className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                  filter.statusFilter === 'blank_only'
                    ? 'bg-amber-500 text-white font-bold shadow-xs'
                    : 'text-amber-800 hover:bg-amber-100/60'
                }`}
              >
                <AlertCircle className="w-3.5 h-3.5" />
                <span>Status OPEN (Blank)</span>
              </button>

              <button
                type="button"
                onClick={() => onFilterChange({ statusFilter: 'all' })}
                className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                  filter.statusFilter === 'all'
                    ? 'bg-[#005b64] text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Semua Status
              </button>

              <button
                type="button"
                onClick={() => onFilterChange({ statusFilter: 'confirmed' })}
                className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                  filter.statusFilter === 'confirmed'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Confirmed
              </button>

              <button
                type="button"
                onClick={() => onFilterChange({ statusFilter: 'canceled' })}
                className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                  filter.statusFilter === 'canceled'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Canceled
              </button>
            </div>
          </div>

          {/* Row 1B: Quick Filter Status Follow-Up WA */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <Flame className="w-4 h-4 text-amber-500" />
              <span>Filter Status Follow-Up WA:</span>
            </div>

            <div className="inline-flex rounded-lg bg-slate-100 p-1 border border-slate-200 text-xs font-semibold overflow-x-auto">
              <button
                type="button"
                onClick={() => onFilterChange({ followUpFilter: 'all' })}
                className={`px-3 py-1.5 rounded transition-all whitespace-nowrap ${
                  followUpFilter === 'all'
                    ? 'bg-[#005b64] text-white font-bold shadow-xs'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Semua ({totalCount.toLocaleString('id-ID')})
              </button>

              <button
                type="button"
                onClick={() => onFilterChange({ followUpFilter: 'unfollowed' })}
                className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                  followUpFilter === 'unfollowed'
                    ? 'bg-amber-500 text-white font-bold shadow-xs'
                    : 'text-amber-800 hover:bg-amber-100/60'
                }`}
              >
                <Clock className="w-3.5 h-3.5" />
                <span>Belum Ter-Follow Up WA ({unfollowedCount.toLocaleString('id-ID')})</span>
              </button>

              <button
                type="button"
                onClick={() => onFilterChange({ followUpFilter: 'followed' })}
                className={`px-3 py-1.5 rounded transition-all flex items-center gap-1.5 whitespace-nowrap ${
                  followUpFilter === 'followed'
                    ? 'bg-emerald-600 text-white font-bold shadow-xs'
                    : 'text-emerald-800 hover:bg-emerald-100/60'
                }`}
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>Sudah Ter-Follow Up WA ({followedUpCount.toLocaleString('id-ID')})</span>
              </button>
            </div>
          </div>

          {/* Row 2: Calendar Range Picker + Follow-Up Dropdown + Principal + Titik Kirim + Admint + Urutan + Reset */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 pt-2 border-t border-slate-100 text-xs">
            {/* 1. Filter Range TGL PO (Kalender 2 Bulan) */}
            <div>
              <DateRangeCalendarPicker
                label="Filter Range TGL PO:"
                startDate={filter.startDate || ''}
                endDate={filter.endDate || ''}
                availableDates={availableDates}
                onChangeRange={(startIso, endIso) =>
                  onFilterChange({
                    startDate: startIso,
                    endDate: endIso,
                    dateFilter: ''
                  })
                }
              />
            </div>

            {/* 2. Urutan Tanggal */}
            <div>
              <label className="block text-[11px] font-bold text-[#005b64] mb-1">
                Urutkan Tanggal PO:
              </label>
              <select
                value={sortOrder}
                onChange={(e) =>
                  onFilterChange({ sortOrder: e.target.value as 'asc' | 'desc' })
                }
                className="w-full bg-teal-50/60 border border-teal-300 rounded px-2.5 py-1.5 text-xs text-slate-800 font-bold focus:outline-none focus:ring-1 focus:ring-[#005b64]"
              >
                <option value="asc">Terlama → Terbaru (Asc)</option>
                <option value="desc">Terbaru → Terlama (Desc)</option>
              </select>
            </div>

            {/* 3. Status Follow-Up WA */}
            <div>
              <label className="block text-[11px] font-bold text-emerald-700 mb-1">
                Status Follow-Up WA:
              </label>
              <select
                value={followUpFilter}
                onChange={(e) =>
                  onFilterChange({
                    followUpFilter: e.target.value as 'all' | 'followed' | 'unfollowed'
                  })
                }
                className="w-full bg-emerald-50/60 border border-emerald-300 rounded px-2.5 py-1.5 text-xs text-slate-800 font-bold focus:outline-none focus:ring-1 focus:ring-[#005b64]"
              >
                <option value="all">Semua ({totalCount.toLocaleString('id-ID')})</option>
                <option value="unfollowed">
                  Belum Follow-Up WA ({unfollowedCount.toLocaleString('id-ID')})
                </option>
                <option value="followed">
                  Sudah Follow-Up WA ({followedUpCount.toLocaleString('id-ID')})
                </option>
              </select>
            </div>

            {/* 4. Principal */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Nama Principal:
              </label>
              <select
                value={filter.principal}
                onChange={(e) => onFilterChange({ principal: e.target.value })}
                className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
              >
                <option value="">Semua Principal ({principals.length})</option>
                {principals.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>

            {/* 5. Titik Kirim */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Titik Kirim:
              </label>
              <select
                value={filter.titikKirim}
                onChange={(e) => onFilterChange({ titikKirim: e.target.value })}
                className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
              >
                <option value="">Semua Titik Kirim</option>
                {titikKirimList.map((tk) => (
                  <option key={tk} value={tk}>
                    {tk || 'DENPASAR'}
                  </option>
                ))}
              </select>
            </div>

            {/* 6. ADMINT */}
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                Nama Admint:
              </label>
              <select
                value={filter.admint}
                onChange={(e) => onFilterChange({ admint: e.target.value })}
                className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs text-slate-700 font-medium focus:outline-none focus:ring-1 focus:ring-[#005b64]"
              >
                <option value="">Semua Admint ({adminList.length})</option>
                {adminList.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>

            {/* 7. Reset */}
            <div className="flex items-end">
              {isAnyFilterActive ? (
                <button
                  onClick={onResetFilters}
                  className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded bg-slate-100 hover:bg-slate-200 border border-slate-300 text-xs font-bold text-rose-600 transition-all"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Reset Filter</span>
                </button>
              ) : (
                <div className="w-full text-center py-1.5 text-xs text-slate-400 italic">
                  Semua PO IDH ditampilkan
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
