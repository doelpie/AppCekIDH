import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, ChevronDown, Filter, Check, Calendar, Plus, Minus } from 'lucide-react';
import {
  buildDateFilterHierarchy,
  DateFilterHierarchy,
  DateYearNode,
  DateMonthNode
} from '../utils/dateUtils';

export interface PivotFieldFilterDropdownProps {
  field: string;
  /**
   * Lazy getter so unique values are computed/cached ONLY when the user actually opens this dropdown.
   */
  getUniqueValues: (field: string) => string[];
  /**
   * Currently committed selection for this field. Empty array or undefined = All selected.
   */
  selectedValues: string[] | undefined;
  /**
   * Called when user clicks "Terapkan". Passes `undefined` when all items are selected (no filter),
   * or the explicit array of checked values.
   */
  onApply: (nextSelected: string[] | undefined) => void;
  /**
   * Visual variant for trigger button depending on where the dropdown sits.
   */
  variant?:
    | 'zone_filter'
    | 'zone_compact'
    | 'table_report_bar'
    | 'table_header_light'
    | 'table_header_dark';
  /**
   * Optional custom label shown on the trigger (e.g. field name in Report Filter bar).
   */
  triggerLabel?: string;
}

const INITIAL_RENDER_LIMIT = 250;
const LOAD_MORE_STEP = 400;

interface TriCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  className?: string;
}

const TriCheckbox: React.FC<TriCheckboxProps> = ({
  checked,
  indeterminate = false,
  onChange,
  className = ''
}) => {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      className={`rounded border-slate-400 text-[#005b64] focus:ring-[#005b64] cursor-pointer shrink-0 ${className}`}
    />
  );
};

export const PivotFieldFilterDropdown: React.FC<PivotFieldFilterDropdownProps> = ({
  field,
  getUniqueValues,
  selectedValues,
  onApply,
  variant = 'zone_compact',
  triggerLabel
}) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [isOpen, setIsOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openUpward: boolean }>({
    top: 0,
    left: 0,
    openUpward: false
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_RENDER_LIMIT);
  const [allUniqueValues, setAllUniqueValues] = useState<string[]>([]);
  const [draftSelected, setDraftSelected] = useState<Set<string>>(new Set());
  // Tracks whether search results should merge with prior selections (Excel "Add current selection to filter")
  const [mergeSearchWithExisting, setMergeSearchWithExisting] = useState(false);
  const [hadInitialPartialFilter, setHadInitialPartialFilter] = useState(false);

  // Collapsible tree state for Date columns: years expanded by default, months collapsed by default (matching Excel!)
  const [expandedYears, setExpandedYears] = useState<Set<string>>(new Set());
  const [expandedMonths, setExpandedMonths] = useState<Set<string>>(new Set());

  const isFiltered = Array.isArray(selectedValues) && selectedValues.length > 0;

  // Detect if this column is a Short Date / Date / DateTime column
  const dateHierarchy: DateFilterHierarchy | null = useMemo(
    () => buildDateFilterHierarchy(allUniqueValues),
    [allUniqueValues]
  );

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popoverWidth = 324;
    const popoverEstHeight = 420;
    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    let left = rect.left;
    if (left + popoverWidth > viewportW - 12) {
      left = Math.max(12, rect.right - popoverWidth);
    }
    if (left < 12) left = 12;

    const spaceBelow = viewportH - rect.bottom;
    const openUpward = spaceBelow < popoverEstHeight && rect.top > spaceBelow;
    const top = openUpward
      ? Math.max(12, rect.top - Math.min(popoverEstHeight, rect.top - 12))
      : Math.min(viewportH - 60, rect.bottom + 4);

    setCoords({ top, left, openUpward });
  }, []);

  const handleOpen = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isOpen) {
      setIsOpen(false);
      return;
    }

    const uniques = getUniqueValues(field);
    setAllUniqueValues(uniques);

    const hasPartial = Array.isArray(selectedValues) && selectedValues.length > 0;
    setHadInitialPartialFilter(hasPartial);
    setMergeSearchWithExisting(false);

    if (hasPartial) {
      const validSet = new Set<string>();
      const uniqueLookup = new Set(uniques);
      for (const v of selectedValues!) {
        if (uniqueLookup.has(v)) validSet.add(v);
      }
      setDraftSelected(validSet.size > 0 ? validSet : new Set(uniques));
    } else {
      setDraftSelected(new Set(uniques));
    }

    // Initialize Excel date tree expansion: expand all Years by default so Months are visible immediately
    const hierarchy = buildDateFilterHierarchy(uniques);
    if (hierarchy) {
      setExpandedYears(new Set(hierarchy.years.map((y) => y.key)));
      setExpandedMonths(new Set());
    } else {
      setExpandedYears(new Set());
      setExpandedMonths(new Set());
    }

    setSearchQuery('');
    setVisibleLimit(INITIAL_RENDER_LIMIT);
    updatePosition();
    setIsOpen(true);
  };

  // Focus search input on open & reposition on scroll/resize
  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    const handleOutsideClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        popoverRef.current &&
        !popoverRef.current.contains(target) &&
        triggerRef.current &&
        !triggerRef.current.contains(target)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };

    const handleViewportChange = () => updatePosition();

    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [isOpen, updatePosition]);

  const isSearching = searchQuery.trim().length > 0;
  const searchLower = searchQuery.trim().toLowerCase();

  // Filtered Date Hierarchy when searching inside a Date column
  const filteredDateTree = useMemo<{
    years: DateYearNode[];
    otherValues: string[];
    matchedRawValues: string[];
  } | null>(() => {
    if (!dateHierarchy) return null;

    if (!isSearching) {
      return {
        years: dateHierarchy.years,
        otherValues: dateHierarchy.otherValues,
        matchedRawValues: allUniqueValues
      };
    }

    const matchedYears: DateYearNode[] = [];
    const matchedRaw: string[] = [];

    for (const yNode of dateHierarchy.years) {
      const yearMatches = yNode.label.includes(searchLower);
      if (yearMatches) {
        matchedYears.push(yNode);
        for (const rv of yNode.rawValues) matchedRaw.push(rv);
        continue;
      }

      const matchedMonths: DateMonthNode[] = [];
      const yRaw: string[] = [];

      for (const mNode of yNode.months) {
        const monthMatches = mNode.searchTokens.includes(searchLower);
        if (monthMatches) {
          matchedMonths.push(mNode);
          for (const rv of mNode.rawValues) {
            yRaw.push(rv);
            matchedRaw.push(rv);
          }
          continue;
        }

        const matchedDays = mNode.days.filter((dNode) =>
          dNode.searchTokens.includes(searchLower)
        );
        if (matchedDays.length > 0) {
          const mRaw: string[] = [];
          for (const dNode of matchedDays) {
            for (const rv of dNode.rawValues) {
              mRaw.push(rv);
              yRaw.push(rv);
              matchedRaw.push(rv);
            }
          }
          matchedMonths.push({
            ...mNode,
            days: matchedDays,
            rawValues: mRaw
          });
        }
      }

      if (matchedMonths.length > 0) {
        matchedYears.push({
          ...yNode,
          months: matchedMonths,
          rawValues: yRaw
        });
      }
    }

    const matchedOthers = dateHierarchy.otherValues.filter((v) =>
      v.toLowerCase().includes(searchLower)
    );
    for (const ov of matchedOthers) matchedRaw.push(ov);

    return {
      years: matchedYears,
      otherValues: matchedOthers,
      matchedRawValues: matchedRaw
    };
  }, [dateHierarchy, isSearching, searchLower, allUniqueValues]);

  // Filtered flat values for non-date columns
  const filteredFlatValues = useMemo(() => {
    if (dateHierarchy) return [];
    if (!isSearching) return allUniqueValues;
    return allUniqueValues.filter((v) => v.toLowerCase().includes(searchLower));
  }, [dateHierarchy, allUniqueValues, isSearching, searchLower]);

  // Unified list of currently visible/matched raw values (works for both Date Tree & flat list)
  const visibleMatchedValues = useMemo(() => {
    if (filteredDateTree) return filteredDateTree.matchedRawValues;
    return filteredFlatValues;
  }, [filteredDateTree, filteredFlatValues]);

  // Helper to inspect checkbox state for any list of rawValues
  const getGroupCheckState = useCallback(
    (vals: string[]): { checked: boolean; indeterminate: boolean; checkedCount: number } => {
      if (vals.length === 0) return { checked: false, indeterminate: false, checkedCount: 0 };
      let count = 0;
      for (let i = 0; i < vals.length; i++) {
        if (draftSelected.has(vals[i])) count++;
      }
      return {
        checked: count === vals.length,
        indeterminate: count > 0 && count < vals.length,
        checkedCount: count
      };
    },
    [draftSelected]
  );

  const toggleValuesBatch = useCallback((vals: string[], forceCheck?: boolean) => {
    setDraftSelected((prev) => {
      const next = new Set(prev);
      let allChecked = true;
      for (let i = 0; i < vals.length; i++) {
        if (!prev.has(vals[i])) {
          allChecked = false;
          break;
        }
      }
      const shouldAdd = forceCheck !== undefined ? forceCheck : !allChecked;
      for (let i = 0; i < vals.length; i++) {
        if (shouldAdd) {
          next.add(vals[i]);
        } else {
          next.delete(vals[i]);
        }
      }
      return next;
    });
  }, []);

  const masterState = useMemo(
    () => getGroupCheckState(visibleMatchedValues),
    [getGroupCheckState, visibleMatchedValues]
  );

  // EXCEL-EXACT EFFECTIVE SELECTION TO COMMIT ON "Terapkan":
  // When searching (and NOT merging with existing), Excel applies ONLY the checked items
  // among the search matches so typing a search query + clicking "Terapkan" actually filters!
  const effectiveCommitSet = useMemo(() => {
    if (!isSearching) {
      return draftSelected;
    }
    const visibleChecked = new Set<string>();
    for (let i = 0; i < visibleMatchedValues.length; i++) {
      const v = visibleMatchedValues[i];
      if (draftSelected.has(v)) {
        visibleChecked.add(v);
      }
    }
    if (mergeSearchWithExisting && hadInitialPartialFilter && Array.isArray(selectedValues)) {
      const merged = new Set<string>(selectedValues);
      visibleChecked.forEach((v) => merged.add(v));
      return merged;
    }
    return visibleChecked;
  }, [
    isSearching,
    draftSelected,
    visibleMatchedValues,
    mergeSearchWithExisting,
    hadInitialPartialFilter,
    selectedValues
  ]);

  const handleToggleMasterCheckbox = () => {
    if (isSearching) {
      toggleValuesBatch(visibleMatchedValues);
    } else {
      if (draftSelected.size === allUniqueValues.length) {
        setDraftSelected(new Set());
      } else {
        setDraftSelected(new Set(allUniqueValues));
      }
    }
  };

  const handleClearAll = () => {
    if (isSearching) {
      toggleValuesBatch(visibleMatchedValues, false);
    } else {
      setDraftSelected(new Set());
    }
  };

  const handleSelectAllAndApply = () => {
    onApply(undefined);
    setIsOpen(false);
  };

  const handleApply = () => {
    if (effectiveCommitSet.size === 0) return;
    if (effectiveCommitSet.size >= allUniqueValues.length) {
      onApply(undefined);
    } else {
      const ordered = allUniqueValues.filter((v) => effectiveCommitSet.has(v));
      onApply(ordered);
    }
    setIsOpen(false);
  };

  const toggleExpandYear = (yearKey: string) => {
    setExpandedYears((prev) => {
      const next = new Set(prev);
      if (next.has(yearKey)) next.delete(yearKey);
      else next.add(yearKey);
      return next;
    });
  };

  const toggleExpandMonth = (monthKey: string) => {
    setExpandedMonths((prev) => {
      const next = new Set(prev);
      if (next.has(monthKey)) next.delete(monthKey);
      else next.add(monthKey);
      return next;
    });
  };

  const renderTrigger = () => {
    const activeCount = selectedValues?.length || 0;

    if (variant === 'table_report_bar') {
      return (
        <button
          ref={triggerRef}
          type="button"
          onClick={handleOpen}
          className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition-colors min-w-[155px] max-w-[260px] ${
            isFiltered
              ? 'bg-teal-50 border-[#005b64] text-[#005b64] font-semibold'
              : 'bg-white border-slate-300 text-slate-700 hover:border-[#005b64]'
          }`}
          title={`Filter kolom ${field}`}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Filter
              className={`w-3 h-3 shrink-0 ${isFiltered ? 'text-[#005b64]' : 'text-slate-400'}`}
            />
            <span className="truncate font-semibold text-slate-800">{triggerLabel || field}:</span>
            <span
              className={`truncate ${isFiltered ? 'text-[#005b64] font-bold' : 'text-slate-500'}`}
            >
              {isFiltered
                ? activeCount === 1
                  ? selectedValues![0]
                  : `${activeCount} dipilih`
                : '(Semua)'}
            </span>
          </div>
          <ChevronDown className="w-3.5 h-3.5 shrink-0 text-slate-500" />
        </button>
      );
    }

    if (variant === 'table_header_dark') {
      return (
        <button
          ref={triggerRef}
          type="button"
          onClick={handleOpen}
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-bold transition-colors whitespace-nowrap ${
            isFiltered
              ? 'bg-amber-400 text-slate-900 hover:bg-amber-300'
              : 'bg-white/15 text-white hover:bg-white/25'
          }`}
          title={`Filter kolom ${field} (${isFiltered ? `${activeCount} dipilih` : 'Semua'})`}
        >
          <span>{triggerLabel || field}</span>
          {isFiltered ? (
            <span className="text-[10px] font-extrabold">({activeCount})</span>
          ) : null}
          {isFiltered ? <Filter className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      );
    }

    if (variant === 'table_header_light') {
      return (
        <button
          ref={triggerRef}
          type="button"
          onClick={handleOpen}
          className={`inline-flex items-center justify-center gap-0.5 px-1.5 py-0.5 rounded border text-[10px] font-bold transition-colors shrink-0 ${
            isFiltered
              ? 'bg-[#005b64] border-[#005b64] text-white'
              : 'bg-white border-slate-300 text-slate-600 hover:border-[#005b64] hover:text-[#005b64]'
          }`}
          title={`Filter ${field} (${isFiltered ? `${activeCount} dipilih` : 'Semua nilai'})`}
        >
          {isFiltered ? (
            <>
              <Filter className="w-2.5 h-2.5" />
              <span>{activeCount}</span>
            </>
          ) : (
            <ChevronDown className="w-3 h-3" />
          )}
        </button>
      );
    }

    if (variant === 'zone_filter') {
      return (
        <button
          ref={triggerRef}
          type="button"
          onClick={handleOpen}
          className={`flex-1 flex items-center justify-between gap-2 text-left min-w-0 px-1.5 py-0.5 rounded transition-colors ${
            isFiltered ? 'bg-teal-50/80' : 'hover:bg-slate-50'
          }`}
          title={`Klik untuk membuka dropdown filter ${field}`}
        >
          <span className="font-semibold text-slate-800 truncate">{field}</span>
          <span
            className={`inline-flex items-center gap-1 text-[11px] font-semibold whitespace-nowrap shrink-0 px-1.5 py-0.5 rounded ${
              isFiltered ? 'bg-[#005b64] text-white' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {isFiltered ? `${activeCount} dipilih` : 'Semua'}
            <ChevronDown className="w-3 h-3" />
          </span>
        </button>
      );
    }

    // Default: zone_compact (used inside Rows & Columns quadrants)
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={handleOpen}
        className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-semibold transition-colors whitespace-nowrap shrink-0 ${
          isFiltered
            ? 'bg-[#005b64] border-[#005b64] text-white'
            : 'bg-slate-50 border-slate-200 text-slate-600 hover:border-[#005b64] hover:text-[#005b64]'
        }`}
        title={`Filter nilai pada kolom ${field} (${isFiltered ? `${activeCount} dipilih` : 'Semua'})`}
      >
        <Filter className="w-2.5 h-2.5" />
        <span>{isFiltered ? `${activeCount}` : 'Filter'}</span>
        <ChevronDown className="w-2.5 h-2.5" />
      </button>
    );
  };

  const renderedFlatSlice = filteredFlatValues.slice(0, visibleLimit);
  const remainingFlatCount = filteredFlatValues.length - renderedFlatSlice.length;

  return (
    <>
      {renderTrigger()}

      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: 324,
              zIndex: 9999
            }}
            className="bg-white border border-slate-300 rounded-xl shadow-2xl flex flex-col text-left text-slate-800"
          >
            {/* Header */}
            <div className="px-3 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50 rounded-t-xl">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800 truncate flex items-center gap-1.5" title={field}>
                  {dateHierarchy && <Calendar className="w-3.5 h-3.5 text-[#005b64] shrink-0" />}
                  <span className="truncate">Filter: {field}</span>
                </p>
                <p className="text-[10px] text-slate-500 tabular-nums">
                  {dateHierarchy
                    ? `Filter Tanggal: ${dateHierarchy.years.length} tahun · ${allUniqueValues.length.toLocaleString('id-ID')} tanggal`
                    : `${allUniqueValues.length.toLocaleString('id-ID')} nilai unik`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded"
                aria-label="Tutup filter"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Search Input */}
            <div className="p-2.5 border-b border-slate-100 space-y-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setVisibleLimit(INITIAL_RENDER_LIMIT);
                  }}
                  placeholder={
                    dateHierarchy
                      ? 'Cari tahun, bulan (mis. Mei / August), tgl...'
                      : `Cari di ${field}...`
                  }
                  className="w-full pl-8 pr-7 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-[#005b64] focus:bg-white"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Excel Master Checkbox & Quick Controls */}
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <label className="flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer select-none min-w-0">
                  <TriCheckbox
                    checked={masterState.checked}
                    indeterminate={masterState.indeterminate}
                    onChange={handleToggleMasterCheckbox}
                  />
                  <span className="truncate">
                    {isSearching
                      ? `(Pilih Semua Hasil: ${visibleMatchedValues.length})`
                      : `(Pilih Semua)`}
                  </span>
                </label>

                <div className="flex items-center gap-2 shrink-0">
                  {dateHierarchy && (
                    <button
                      type="button"
                      onClick={() => {
                        const allMonthKeys: string[] = [];
                        dateHierarchy.years.forEach((y) =>
                          y.months.forEach((m) => allMonthKeys.push(m.key))
                        );
                        if (expandedMonths.size >= allMonthKeys.length && allMonthKeys.length > 0) {
                          setExpandedMonths(new Set());
                        } else {
                          setExpandedYears(new Set(dateHierarchy.years.map((y) => y.key)));
                          setExpandedMonths(new Set(allMonthKeys));
                        }
                      }}
                      className="text-[#005b64] font-semibold hover:underline"
                      title="Buka / tutup semua bulan dan tanggal"
                    >
                      {expandedMonths.size > 0 ? 'Ringkas' : 'Buka Tgl'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleClearAll}
                    className="text-slate-500 hover:text-rose-600 font-semibold hover:underline"
                  >
                    Kosongkan
                  </button>
                </div>
              </div>

              {/* Excel-style optional merge checkbox when searching over an existing partial filter */}
              {isSearching && hadInitialPartialFilter && visibleMatchedValues.length > 0 && (
                <label className="flex items-center gap-1.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2 py-1 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={mergeSearchWithExisting}
                    onChange={(e) => setMergeSearchWithExisting(e.target.checked)}
                    className="rounded border-amber-400 text-[#005b64] focus:ring-[#005b64]"
                  />
                  <span>Gabungkan dengan pilihan filter sebelumnya</span>
                </label>
              )}
            </div>

            {/* BODY: EXCEL HIERARCHICAL DATE TREE OR FLAT CHECKBOX LIST */}
            <div className="max-h-64 overflow-y-auto px-2.5 py-2 tabular-nums">
              {filteredDateTree ? (
                /* EXCEL-STYLE DATE TREE: YEAR -> MONTH -> DAY */
                filteredDateTree.years.length === 0 && filteredDateTree.otherValues.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">
                    Tidak ada tanggal cocok dengan &ldquo;{searchQuery}&rdquo;.
                  </p>
                ) : (
                  <div className="space-y-0.5 text-xs select-none">
                    {filteredDateTree.years.map((yNode) => {
                      const yState = getGroupCheckState(yNode.rawValues);
                      const isYearExpanded = isSearching || expandedYears.has(yNode.key);

                      return (
                        <div key={yNode.key}>
                          {/* Level 1: YEAR */}
                          <div className="flex items-center gap-1.5 py-1 px-1 rounded hover:bg-teal-50/60 transition-colors">
                            <button
                              type="button"
                              onClick={() => toggleExpandYear(yNode.key)}
                              className="w-4 h-4 rounded-[3px] border border-slate-400 bg-white hover:border-[#005b64] text-slate-600 flex items-center justify-center shrink-0"
                              aria-label={isYearExpanded ? `Tutup tahun ${yNode.label}` : `Buka tahun ${yNode.label}`}
                            >
                              {isYearExpanded ? (
                                <Minus className="w-2.5 h-2.5 stroke-[2.5]" />
                              ) : (
                                <Plus className="w-2.5 h-2.5 stroke-[2.5]" />
                              )}
                            </button>

                            <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                              <TriCheckbox
                                checked={yState.checked}
                                indeterminate={yState.indeterminate}
                                onChange={() => toggleValuesBatch(yNode.rawValues)}
                              />
                              <span className="font-bold text-slate-800">{yNode.label}</span>
                              <span className="text-[10px] text-slate-400 ml-auto">
                                {yNode.months.length} bln
                              </span>
                            </label>
                          </div>

                          {/* Level 2: MONTHS */}
                          {isYearExpanded && (
                            <div className="ml-2 pl-3.5 border-l border-dotted border-slate-300 space-y-0.5">
                              {yNode.months.map((mNode) => {
                                const mState = getGroupCheckState(mNode.rawValues);
                                const isMonthExpanded =
                                  (isSearching &&
                                    !yNode.label.includes(searchLower) &&
                                    !mNode.searchTokens.includes(searchLower)) ||
                                  expandedMonths.has(mNode.key);

                                return (
                                  <div key={mNode.key}>
                                    <div className="flex items-center gap-1.5 py-1 px-1 rounded hover:bg-teal-50/60 transition-colors">
                                      <button
                                        type="button"
                                        onClick={() => toggleExpandMonth(mNode.key)}
                                        className="w-4 h-4 rounded-[3px] border border-slate-400 bg-white hover:border-[#005b64] text-slate-600 flex items-center justify-center shrink-0"
                                        aria-label={
                                          isMonthExpanded
                                            ? `Tutup bulan ${mNode.label}`
                                            : `Buka bulan ${mNode.label}`
                                        }
                                      >
                                        {isMonthExpanded ? (
                                          <Minus className="w-2.5 h-2.5 stroke-[2.5]" />
                                        ) : (
                                          <Plus className="w-2.5 h-2.5 stroke-[2.5]" />
                                        )}
                                      </button>

                                      <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                                        <TriCheckbox
                                          checked={mState.checked}
                                          indeterminate={mState.indeterminate}
                                          onChange={() => toggleValuesBatch(mNode.rawValues)}
                                        />
                                        <span className="font-semibold text-slate-700 truncate">
                                          {mNode.label}
                                        </span>
                                        <span className="text-[10px] text-slate-400 ml-auto shrink-0">
                                          {mNode.days.length} tgl
                                        </span>
                                      </label>
                                    </div>

                                    {/* Level 3: DAYS / TANGGAL */}
                                    {isMonthExpanded && (
                                      <div className="ml-2 pl-4 border-l border-dotted border-slate-300 space-y-0.5 my-0.5">
                                        {mNode.days.map((dNode) => {
                                          const dState = getGroupCheckState(dNode.rawValues);
                                          return (
                                            <label
                                              key={dNode.key}
                                              className={`flex items-center gap-2 py-0.5 px-1.5 rounded cursor-pointer transition-colors ${
                                                dState.checked
                                                  ? 'text-slate-800 hover:bg-teal-50/50'
                                                  : 'text-slate-500 hover:bg-slate-50'
                                              }`}
                                            >
                                              <TriCheckbox
                                                checked={dState.checked}
                                                indeterminate={dState.indeterminate}
                                                onChange={() => toggleValuesBatch(dNode.rawValues)}
                                              />
                                              <span className="font-mono font-semibold text-slate-700 w-5">
                                                {dNode.label}
                                              </span>
                                              <span className="text-[11px] text-slate-500">
                                                {dNode.shortDate}
                                              </span>
                                              {dNode.rawValues.length > 1 && (
                                                <span className="text-[10px] text-slate-400 ml-auto">
                                                  ({dNode.rawValues.length})
                                                </span>
                                              )}
                                            </label>
                                          );
                                        })}
                                      </div>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {/* Any (Kosong) or non-date edge entries at bottom, just like Excel's (Blanks) */}
                    {filteredDateTree.otherValues.length > 0 && (
                      <div className="pt-1 mt-1 border-t border-slate-100 space-y-0.5">
                        {filteredDateTree.otherValues.map((ov) => {
                          const checked = draftSelected.has(ov);
                          return (
                            <label
                              key={ov}
                              className="flex items-center gap-2 py-1 px-1.5 rounded cursor-pointer hover:bg-slate-50 text-slate-600"
                            >
                              <TriCheckbox
                                checked={checked}
                                onChange={() => toggleValuesBatch([ov])}
                              />
                              <span className="truncate italic">{ov}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )
              ) : renderedFlatSlice.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">
                  Tidak ada nilai cocok dengan &ldquo;{searchQuery}&rdquo;.
                </p>
              ) : (
                /* STANDARD FLAT CHECKBOX LIST FOR TEXT/NUMERIC COLUMNS */
                <div className="space-y-0.5">
                  {renderedFlatSlice.map((val) => {
                    const checked = draftSelected.has(val);
                    return (
                      <label
                        key={val}
                        className={`flex items-center gap-2 text-xs px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          checked
                            ? 'text-slate-800 hover:bg-teal-50/50'
                            : 'text-slate-500 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleValuesBatch([val])}
                          className="rounded border-slate-300 text-[#005b64] focus:ring-[#005b64] shrink-0"
                        />
                        <span className="truncate" title={val}>
                          {val}
                        </span>
                      </label>
                    );
                  })}

                  {remainingFlatCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((prev) => prev + LOAD_MORE_STEP)}
                      className="w-full mt-1 py-1.5 text-[11px] font-semibold text-[#005b64] bg-teal-50/70 hover:bg-teal-100/70 rounded-md transition-colors"
                    >
                      Tampilkan +{Math.min(LOAD_MORE_STEP, remainingFlatCount)} lagi (tersisa{' '}
                      {remainingFlatCount.toLocaleString('id-ID')})
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Footer */}
            <div className="px-3 py-2.5 border-t border-slate-200 bg-slate-50 rounded-b-xl flex items-center justify-between gap-2">
              <div className="text-[11px] tabular-nums min-w-0">
                {effectiveCommitSet.size === 0 ? (
                  <span className="text-rose-600 font-semibold">Pilih minimal 1</span>
                ) : effectiveCommitSet.size >= allUniqueValues.length ? (
                  <span className="text-slate-600 font-medium">Semua dipilih</span>
                ) : (
                  <span className="text-[#005b64] font-bold">
                    {effectiveCommitSet.size.toLocaleString('id-ID')} /{' '}
                    {allUniqueValues.length.toLocaleString('id-ID')} dipilih
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {isFiltered && (
                  <button
                    type="button"
                    onClick={handleSelectAllAndApply}
                    className="px-2 py-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-200/70 rounded-md transition-colors"
                  >
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="px-2.5 py-1 text-xs font-semibold text-slate-600 bg-white border border-slate-300 hover:bg-slate-100 rounded-md transition-colors"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={effectiveCommitSet.size === 0}
                  onClick={handleApply}
                  className="inline-flex items-center gap-1 px-3 py-1 text-xs font-bold text-white bg-[#005b64] hover:bg-[#00474f] rounded-md transition-colors disabled:opacity-40"
                >
                  <Check className="w-3 h-3 stroke-[3]" />
                  <span>Terapkan</span>
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
