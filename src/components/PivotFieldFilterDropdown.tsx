import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, ChevronDown, Filter, Check } from 'lucide-react';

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
  variant?: 'zone_filter' | 'zone_compact' | 'table_report_bar' | 'table_header_light' | 'table_header_dark';
  /**
   * Optional custom label shown on the trigger (e.g. field name in Report Filter bar).
   */
  triggerLabel?: string;
}

const INITIAL_RENDER_LIMIT = 250;
const LOAD_MORE_STEP = 400;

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

  const isFiltered = Array.isArray(selectedValues) && selectedValues.length > 0;

  const updatePosition = useCallback(() => {
    const btn = triggerRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popoverWidth = 304;
    const popoverEstHeight = 380;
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

    if (Array.isArray(selectedValues) && selectedValues.length > 0) {
      const validSet = new Set<string>();
      const uniqueLookup = new Set(uniques);
      for (const v of selectedValues) {
        if (uniqueLookup.has(v)) validSet.add(v);
      }
      setDraftSelected(validSet.size > 0 ? validSet : new Set(uniques));
    } else {
      setDraftSelected(new Set(uniques));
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

  const filteredValues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return allUniqueValues;
    return allUniqueValues.filter((v) => v.toLowerCase().includes(q));
  }, [allUniqueValues, searchQuery]);

  const isSearching = searchQuery.trim().length > 0;

  // Check whether all currently visible (or searched) items are checked
  const filteredCheckedCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < filteredValues.length; i++) {
      if (draftSelected.has(filteredValues[i])) count++;
    }
    return count;
  }, [filteredValues, draftSelected]);

  const allFilteredChecked =
    filteredValues.length > 0 && filteredCheckedCount === filteredValues.length;
  const someFilteredChecked =
    filteredCheckedCount > 0 && filteredCheckedCount < filteredValues.length;

  const handleToggleMasterCheckbox = () => {
    if (isSearching) {
      // Excel behavior when searching: toggle all search matches
      setDraftSelected((prev) => {
        const next = new Set(prev);
        if (allFilteredChecked) {
          for (const v of filteredValues) next.delete(v);
        } else {
          for (const v of filteredValues) next.add(v);
        }
        return next;
      });
    } else {
      if (draftSelected.size === allUniqueValues.length) {
        setDraftSelected(new Set());
      } else {
        setDraftSelected(new Set(allUniqueValues));
      }
    }
  };

  const handleSelectOnlySearchMatches = () => {
    setDraftSelected(new Set(filteredValues));
  };

  const handleToggleSingle = (val: string) => {
    setDraftSelected((prev) => {
      const next = new Set(prev);
      if (next.has(val)) {
        next.delete(val);
      } else {
        next.add(val);
      }
      return next;
    });
  };

  const handleClearAll = () => {
    setDraftSelected(new Set());
  };

  const handleSelectAllAndApply = () => {
    onApply(undefined);
    setIsOpen(false);
  };

  const handleApply = () => {
    if (draftSelected.size === 0) return;
    if (draftSelected.size >= allUniqueValues.length) {
      onApply(undefined);
    } else {
      // Keep canonical sorted order from allUniqueValues
      const ordered = allUniqueValues.filter((v) => draftSelected.has(v));
      onApply(ordered);
    }
    setIsOpen(false);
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
            <Filter className={`w-3 h-3 shrink-0 ${isFiltered ? 'text-[#005b64]' : 'text-slate-400'}`} />
            <span className="truncate font-semibold text-slate-800">{triggerLabel || field}:</span>
            <span className={`truncate ${isFiltered ? 'text-[#005b64] font-bold' : 'text-slate-500'}`}>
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
              isFiltered
                ? 'bg-[#005b64] text-white'
                : 'bg-slate-100 text-slate-600'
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

  const renderedSlice = filteredValues.slice(0, visibleLimit);
  const remainingCount = filteredValues.length - renderedSlice.length;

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
              width: 304,
              zIndex: 9999
            }}
            className="bg-white border border-slate-300 rounded-xl shadow-2xl flex flex-col text-left text-slate-800"
          >
            {/* Header */}
            <div className="px-3 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50 rounded-t-xl">
              <div className="min-w-0">
                <p className="text-xs font-bold text-slate-800 truncate" title={field}>
                  Filter: {field}
                </p>
                <p className="text-[10px] text-slate-500 tabular-nums">
                  {allUniqueValues.length.toLocaleString('id-ID')} nilai unik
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
                  placeholder={`Cari di ${field}...`}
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
                  <input
                    type="checkbox"
                    checked={allFilteredChecked}
                    ref={(el) => {
                      if (el) el.indeterminate = someFilteredChecked;
                    }}
                    onChange={handleToggleMasterCheckbox}
                    className="rounded border-slate-300 text-[#005b64] focus:ring-[#005b64]"
                  />
                  <span className="truncate">
                    {isSearching
                      ? `Pilih Semua Hasil (${filteredValues.length})`
                      : `(Pilih Semua)`}
                  </span>
                </label>

                <div className="flex items-center gap-2 shrink-0">
                  {isSearching && filteredValues.length > 0 && (
                    <button
                      type="button"
                      onClick={handleSelectOnlySearchMatches}
                      className="text-amber-700 font-semibold hover:underline"
                      title="Hanya centang hasil pencarian ini dan hapus centang lainnya"
                    >
                      Hanya Ini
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
            </div>

            {/* Scrollable Checkbox Values List */}
            <div className="max-h-56 overflow-y-auto px-2 py-1.5 space-y-0.5 tabular-nums">
              {renderedSlice.length === 0 ? (
                <p className="text-xs text-slate-400 text-center py-6">
                  Tidak ada nilai cocok dengan "{searchQuery}".
                </p>
              ) : (
                <>
                  {renderedSlice.map((val) => {
                    const checked = draftSelected.has(val);
                    return (
                      <label
                        key={val}
                        className={`flex items-center gap-2 text-xs px-2 py-1 rounded-md cursor-pointer transition-colors ${
                          checked ? 'text-slate-800 hover:bg-teal-50/50' : 'text-slate-500 hover:bg-slate-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleSingle(val)}
                          className="rounded border-slate-300 text-[#005b64] focus:ring-[#005b64] shrink-0"
                        />
                        <span className="truncate" title={val}>
                          {val}
                        </span>
                      </label>
                    );
                  })}

                  {remainingCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setVisibleLimit((prev) => prev + LOAD_MORE_STEP)}
                      className="w-full mt-1 py-1.5 text-[11px] font-semibold text-[#005b64] bg-teal-50/70 hover:bg-teal-100/70 rounded-md transition-colors"
                    >
                      Tampilkan +{Math.min(LOAD_MORE_STEP, remainingCount)} lagi (tersisa{' '}
                      {remainingCount.toLocaleString('id-ID')})
                    </button>
                  )}
                </>
              )}
            </div>

            {/* Footer */}
            <div className="px-3 py-2.5 border-t border-slate-200 bg-slate-50 rounded-b-xl flex items-center justify-between gap-2">
              <div className="text-[11px] tabular-nums min-w-0">
                {draftSelected.size === 0 ? (
                  <span className="text-rose-600 font-semibold">Pilih minimal 1</span>
                ) : draftSelected.size >= allUniqueValues.length ? (
                  <span className="text-slate-600 font-medium">Semua dipilih</span>
                ) : (
                  <span className="text-[#005b64] font-bold">
                    {draftSelected.size.toLocaleString('id-ID')} /{' '}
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
                  disabled={draftSelected.size === 0}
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
