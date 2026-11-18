import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { toIsoDateString, formatIsoToSlashDate } from '../utils/dateUtils';

interface DateRangeCalendarPickerProps {
  label?: string;
  startDate: string; // YYYY-MM-DD or ''
  endDate: string; // YYYY-MM-DD or ''
  onChangeRange: (startIso: string, endIso: string) => void;
  availableDates?: string[]; // Raw dates from CSV so we can auto-open on the data's month and highlight dates with data
}

const MONTH_NAMES_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

const DAY_HEADERS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];

interface CalendarCell {
  iso: string;
  day: number;
  isCurrentMonth: boolean;
}

function buildMonthGrid(year: number, month: number): CalendarCell[] {
  const firstDayOfWeek = new Date(year, month, 1).getDay(); // 0 (Su) .. 6 (Sa)
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const daysInPrevMonth = new Date(year, month, 0).getDate();

  const cells: CalendarCell[] = [];

  // Leading days from previous month
  const prevMonth = month === 0 ? 11 : month - 1;
  const prevYear = month === 0 ? year - 1 : year;
  for (let i = firstDayOfWeek - 1; i >= 0; i--) {
    const d = daysInPrevMonth - i;
    const iso = `${prevYear}-${String(prevMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ iso, day: d, isCurrentMonth: false });
  }

  // Current month days
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    cells.push({ iso, day: d, isCurrentMonth: true });
  }

  // Trailing days from next month to complete 42 cells (6 rows x 7 cols)
  const nextMonth = month === 11 ? 0 : month + 1;
  const nextYear = month === 11 ? year + 1 : year;
  let nextDay = 1;
  while (cells.length < 42) {
    const iso = `${nextYear}-${String(nextMonth + 1).padStart(2, '0')}-${String(nextDay).padStart(2, '0')}`;
    cells.push({ iso, day: nextDay, isCurrentMonth: false });
    nextDay++;
  }

  return cells;
}

export const DateRangeCalendarPicker: React.FC<DateRangeCalendarPickerProps> = ({
  label = 'Filter TGL PO:',
  startDate,
  endDate,
  onChangeRange,
  availableDates = []
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  // Convert availableDates into a Set of YYYY-MM-DD for quick lookup and initial month detection
  const availableIsoSet = useMemo(() => {
    const set = new Set<string>();
    availableDates.forEach((d) => {
      const iso = toIsoDateString(d);
      if (iso) set.add(iso);
    });
    return set;
  }, [availableDates]);

  const sortedAvailableIsos = useMemo(() => {
    return Array.from(availableIsoSet).sort();
  }, [availableIsoSet]);

  // Determine default initial month/year from active filter or dataset's earliest date
  const getInitialYearMonth = (): { year: number; month: number } => {
    const refIso =
      startDate ||
      (sortedAvailableIsos.length > 0 ? sortedAvailableIsos[0] : '') ||
      new Date().toISOString().slice(0, 10);
    const parts = refIso.split('-');
    const y = parseInt(parts[0], 10);
    const m = parseInt(parts[1], 10) - 1;
    if (!isNaN(y) && !isNaN(m) && m >= 0 && m <= 11) {
      return { year: y, month: m };
    }
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  };

  const [leftYear, setLeftYear] = useState<number>(() => getInitialYearMonth().year);
  const [leftMonth, setLeftMonth] = useState<number>(() => getInitialYearMonth().month);
  const [rightYear, setRightYear] = useState<number>(() => {
    const init = getInitialYearMonth();
    return init.month === 11 ? init.year + 1 : init.year;
  });
  const [rightMonth, setRightMonth] = useState<number>(() => {
    const init = getInitialYearMonth();
    return init.month === 11 ? 0 : init.month + 1;
  });

  // Temporary selection states inside the open calendar before clicking "Apply"
  const [tempStart, setTempStart] = useState<string>(startDate);
  const [tempEnd, setTempEnd] = useState<string>(endDate);
  const [selectionStep, setSelectionStep] = useState<'start' | 'end'>('start');
  const [hoverIso, setHoverIso] = useState<string>('');

  // Time display inputs (matching screenshot 0 : 00 and 23 : 59)
  const [startHour, setStartHour] = useState('0');
  const [startMin, setStartMin] = useState('00');
  const [endHour, setEndHour] = useState('23');
  const [endMin, setEndMin] = useState('59');

  // Sync temp state when opening popover
  useEffect(() => {
    if (isOpen) {
      setTempStart(startDate);
      setTempEnd(endDate || startDate);
      setSelectionStep('start');

      const init = getInitialYearMonth();
      setLeftYear(init.year);
      setLeftMonth(init.month);
      setRightYear(init.month === 11 ? init.year + 1 : init.year);
      setRightMonth(init.month === 11 ? 0 : init.month + 1);
    }
  }, [isOpen, startDate, endDate]);

  // Close on outside click
  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  const yearOptions = useMemo(() => {
    const years: number[] = [];
    for (let y = 2020; y <= 2030; y++) {
      years.push(y);
    }
    return years;
  }, []);

  const leftCells = useMemo(() => buildMonthGrid(leftYear, leftMonth), [leftYear, leftMonth]);
  const rightCells = useMemo(() => buildMonthGrid(rightYear, rightMonth), [rightYear, rightMonth]);

  const handlePrevLeft = () => {
    const newLeftMonth = leftMonth === 0 ? 11 : leftMonth - 1;
    const newLeftYear = leftMonth === 0 ? leftYear - 1 : leftYear;
    setLeftMonth(newLeftMonth);
    setLeftYear(newLeftYear);

    const newRightMonth = newLeftMonth === 11 ? 0 : newLeftMonth + 1;
    const newRightYear = newLeftMonth === 11 ? newLeftYear + 1 : newLeftYear;
    setRightMonth(newRightMonth);
    setRightYear(newRightYear);
  };

  const handleNextRight = () => {
    const newRightMonth = rightMonth === 11 ? 0 : rightMonth + 1;
    const newRightYear = rightMonth === 11 ? rightYear + 1 : rightYear;
    setRightMonth(newRightMonth);
    setRightYear(newRightYear);

    const newLeftMonth = newRightMonth === 0 ? 11 : newRightMonth - 1;
    const newLeftYear = newRightMonth === 0 ? newRightYear - 1 : newRightYear;
    setLeftMonth(newLeftMonth);
    setLeftYear(newLeftYear);
  };

  const handleDayClick = (iso: string) => {
    if (selectionStep === 'start' || (!tempStart && !tempEnd)) {
      setTempStart(iso);
      setTempEnd(iso);
      setSelectionStep('end');
    } else {
      if (iso < tempStart) {
        setTempEnd(tempStart);
        setTempStart(iso);
      } else {
        setTempEnd(iso);
      }
      setSelectionStep('start');
    }
  };

  const handleSelectFullMonth = (year: number, month: number) => {
    const lastDay = new Date(year, month + 1, 0).getDate();
    const s = `${year}-${String(month + 1).padStart(2, '0')}-01`;
    const e = `${year}-${String(month + 1).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
    setTempStart(s);
    setTempEnd(e);
    setSelectionStep('start');
  };

  const handleApply = () => {
    if (tempStart && tempEnd) {
      const s = tempStart <= tempEnd ? tempStart : tempEnd;
      const e = tempStart <= tempEnd ? tempEnd : tempStart;
      onChangeRange(s, e);
    } else if (tempStart) {
      onChangeRange(tempStart, tempStart);
    } else {
      onChangeRange('', '');
    }
    setIsOpen(false);
  };

  const handleClear = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setTempStart('');
    setTempEnd('');
    onChangeRange('', '');
    setIsOpen(false);
  };

  // Effective preview range (while hovering on step 'end')
  const effectiveStart = useMemo(() => {
    if (selectionStep === 'end' && tempStart && hoverIso) {
      return hoverIso < tempStart ? hoverIso : tempStart;
    }
    return tempStart;
  }, [tempStart, hoverIso, selectionStep]);

  const effectiveEnd = useMemo(() => {
    if (selectionStep === 'end' && tempStart && hoverIso) {
      return hoverIso < tempStart ? tempStart : hoverIso;
    }
    return tempEnd || tempStart;
  }, [tempStart, tempEnd, hoverIso, selectionStep]);

  const hasActiveRange = Boolean(startDate || endDate);

  const buttonLabel = useMemo(() => {
    if (!startDate && !endDate) {
      return `Semua Tanggal (${availableIsoSet.size} Tgl)`;
    }
    if (startDate && endDate && startDate !== endDate) {
      return `${formatIsoToSlashDate(startDate, 'DMY')} - ${formatIsoToSlashDate(endDate, 'DMY')}`;
    }
    return formatIsoToSlashDate(startDate || endDate, 'DMY');
  }, [startDate, endDate, availableIsoSet.size]);

  const footerRangeLabel = useMemo(() => {
    if (!effectiveStart && !effectiveEnd) return 'Semua Tanggal';
    const s = formatIsoToSlashDate(effectiveStart, 'MDY');
    const e = formatIsoToSlashDate(effectiveEnd || effectiveStart, 'MDY');
    return `${s} - ${e}`;
  }, [effectiveStart, effectiveEnd]);

  const renderCalendarGrid = (cells: CalendarCell[]) => {
    return (
      <div className="select-none">
        {/* Weekday Header */}
        <div className="grid grid-cols-7 mb-1">
          {DAY_HEADERS.map((dayName) => (
            <div
              key={dayName}
              className="text-center py-1.5 text-[11px] font-bold text-slate-800"
            >
              {dayName}
            </div>
          ))}
        </div>

        {/* 6x7 Days Grid */}
        <div className="grid grid-cols-7 gap-y-1">
          {cells.map((cell, idx) => {
            const isStart = Boolean(effectiveStart && cell.iso === effectiveStart);
            const isEnd = Boolean(effectiveEnd && cell.iso === effectiveEnd);
            const isSelectedEdge = isStart || isEnd;
            const isInRange = Boolean(
              effectiveStart &&
                effectiveEnd &&
                cell.iso > effectiveStart &&
                cell.iso < effectiveEnd
            );
            const hasData = availableIsoSet.has(cell.iso);

            return (
              <button
                key={`${cell.iso}_${idx}`}
                type="button"
                onClick={() => handleDayClick(cell.iso)}
                onMouseEnter={() => {
                  if (selectionStep === 'end') setHoverIso(cell.iso);
                }}
                onMouseLeave={() => {
                  if (selectionStep === 'end') setHoverIso('');
                }}
                className={`relative h-8 text-xs flex items-center justify-center transition-colors ${
                  isSelectedEdge
                    ? 'bg-[#0077b6] text-white font-bold rounded shadow-2xs z-10'
                    : isInRange
                    ? 'bg-[#dceefb] text-slate-900 font-semibold'
                    : !cell.isCurrentMonth
                    ? 'text-slate-300 hover:bg-slate-100'
                    : hasData
                    ? 'bg-[#f1f3f5] hover:bg-slate-200 text-slate-900 font-semibold rounded-xs'
                    : 'text-slate-700 hover:bg-slate-100 rounded-xs'
                }`}
                title={
                  hasData
                    ? `${cell.iso} (Ada data transaksi)`
                    : cell.iso
                }
              >
                <span>{cell.day}</span>
                {hasData && !isSelectedEdge && cell.isCurrentMonth && (
                  <span className="w-1 h-1 rounded-full bg-[#005b64] absolute bottom-0.5" />
                )}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="relative" ref={containerRef}>
      <label className="block text-[11px] font-bold text-[#005b64] mb-1 flex items-center gap-1">
        <Calendar className="w-3 h-3" />
        <span>{label}</span>
      </label>

      {/* Trigger Button */}
      <div className="relative flex items-center">
        <button
          type="button"
          onClick={() => setIsOpen(!isOpen)}
          className={`w-full text-left rounded px-2.5 py-1.5 text-xs font-bold flex items-center justify-between gap-1.5 transition-all border ${
            hasActiveRange
              ? 'bg-teal-50 border-[#005b64] text-[#005b64] ring-1 ring-[#005b64]/30'
              : 'bg-teal-50/60 border-teal-300 text-slate-800 hover:border-[#005b64]'
          }`}
        >
          <span className="truncate">{buttonLabel}</span>
          <Calendar className="w-3.5 h-3.5 text-[#005b64] shrink-0" />
        </button>

        {hasActiveRange && (
          <button
            type="button"
            onClick={handleClear}
            className="absolute right-7 p-0.5 rounded-full bg-rose-100 hover:bg-rose-200 text-rose-600 transition-colors"
            title="Hapus Filter Tanggal (Tampilkan Semua Tanggal)"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Calendar Range Popover Modal matching attached image */}
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-900/30 backdrop-blur-[1px] sm:bg-transparent sm:backdrop-blur-none sm:block sm:static">
          <div className="bg-white border border-slate-300 rounded-xl shadow-2xl w-full max-w-[620px] sm:w-[600px] sm:absolute sm:left-0 sm:top-full sm:mt-1.5 z-50 overflow-hidden animate-fade-in">
            {/* Dual Calendars Container */}
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-6 bg-white">
              {/* LEFT CALENDAR */}
              <div>
                <div className="flex items-center justify-between gap-1.5 mb-2 bg-slate-50 p-1.5 rounded-lg border border-slate-200/80">
                  <button
                    type="button"
                    onClick={handlePrevLeft}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700 transition-colors"
                    title="Bulan Sebelumnya"
                  >
                    <ChevronLeft className="w-4 h-4 stroke-[2.5]" />
                  </button>

                  <div className="flex items-center gap-1.5 flex-1 justify-center">
                    <select
                      value={leftMonth}
                      onChange={(e) => {
                        const m = Number(e.target.value);
                        setLeftMonth(m);
                        if (leftYear === rightYear && m >= rightMonth) {
                          setRightMonth(m === 11 ? 0 : m + 1);
                          if (m === 11) setRightYear(leftYear + 1);
                        }
                      }}
                      className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#0077b6]"
                    >
                      {MONTH_NAMES_SHORT.map((mName, idx) => (
                        <option key={mName} value={idx}>
                          {mName}
                        </option>
                      ))}
                    </select>

                    <select
                      value={leftYear}
                      onChange={(e) => {
                        const y = Number(e.target.value);
                        setLeftYear(y);
                        if (y > rightYear || (y === rightYear && leftMonth >= rightMonth)) {
                          setRightYear(leftMonth === 11 ? y + 1 : y);
                          setRightMonth(leftMonth === 11 ? 0 : leftMonth + 1);
                        }
                      }}
                      className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#0077b6]"
                    >
                      {yearOptions.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleSelectFullMonth(leftYear, leftMonth)}
                    className="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-[#0077b6] border border-sky-200 text-[10px] font-bold"
                    title={`Pilih seluruh bulan ${MONTH_NAMES_SHORT[leftMonth]} ${leftYear}`}
                  >
                    1 Bln
                  </button>
                </div>

                {renderCalendarGrid(leftCells)}

                {/* Start Time Display matching screenshot (0 : 00) */}
                <div className="mt-3 flex items-center justify-center gap-1.5">
                  <input
                    type="text"
                    value={startHour}
                    onChange={(e) => setStartHour(e.target.value)}
                    className="w-12 h-8 text-center bg-[#efefef] border border-slate-200 rounded text-xs font-semibold text-slate-800"
                  />
                  <span className="font-bold text-slate-600">:</span>
                  <input
                    type="text"
                    value={startMin}
                    onChange={(e) => setStartMin(e.target.value)}
                    className="w-12 h-8 text-center bg-[#efefef] border border-slate-200 rounded text-xs font-semibold text-slate-800"
                  />
                </div>
              </div>

              {/* RIGHT CALENDAR */}
              <div>
                <div className="flex items-center justify-between gap-1.5 mb-2 bg-slate-50 p-1.5 rounded-lg border border-slate-200/80">
                  <button
                    type="button"
                    onClick={() => handleSelectFullMonth(rightYear, rightMonth)}
                    className="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-[#0077b6] border border-sky-200 text-[10px] font-bold"
                    title={`Pilih seluruh bulan ${MONTH_NAMES_SHORT[rightMonth]} ${rightYear}`}
                  >
                    1 Bln
                  </button>

                  <div className="flex items-center gap-1.5 flex-1 justify-center">
                    <select
                      value={rightMonth}
                      onChange={(e) => setRightMonth(Number(e.target.value))}
                      className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#0077b6]"
                    >
                      {MONTH_NAMES_SHORT.map((mName, idx) => (
                        <option key={mName} value={idx}>
                          {mName}
                        </option>
                      ))}
                    </select>

                    <select
                      value={rightYear}
                      onChange={(e) => setRightYear(Number(e.target.value))}
                      className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#0077b6]"
                    >
                      {yearOptions.map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={handleNextRight}
                    className="p-1 rounded hover:bg-slate-200 text-slate-700 transition-colors"
                    title="Bulan Berikutnya"
                  >
                    <ChevronRight className="w-4 h-4 stroke-[2.5]" />
                  </button>
                </div>

                {renderCalendarGrid(rightCells)}

                {/* End Time Display matching screenshot (23 : 59) */}
                <div className="mt-3 flex items-center justify-center gap-1.5">
                  <input
                    type="text"
                    value={endHour}
                    onChange={(e) => setEndHour(e.target.value)}
                    className="w-12 h-8 text-center bg-[#efefef] border border-slate-200 rounded text-xs font-semibold text-slate-800"
                  />
                  <span className="font-bold text-slate-600">:</span>
                  <input
                    type="text"
                    value={endMin}
                    onChange={(e) => setEndMin(e.target.value)}
                    className="w-12 h-8 text-center bg-[#efefef] border border-slate-200 rounded text-xs font-semibold text-slate-800"
                  />
                </div>
              </div>
            </div>

            {/* Bottom Footer Bar with Range Display + Cancel & Apply Buttons */}
            <div className="px-4 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setTempStart('');
                  setTempEnd('');
                  onChangeRange('', '');
                  setIsOpen(false);
                }}
                className="text-xs font-bold text-[#005b64] hover:underline"
              >
                Tampilkan Semua Tanggal
              </button>

              <div className="flex items-center gap-2 ml-auto">
                <span className="text-xs font-semibold text-slate-800 mr-1 font-mono">
                  {footerRangeLabel}
                </span>

                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="px-4 py-2 rounded bg-[#e04646] hover:bg-[#c93737] text-white text-xs font-bold transition-colors shadow-2xs"
                >
                  Cancel
                </button>

                <button
                  type="button"
                  onClick={handleApply}
                  className="px-4 py-2 rounded bg-[#009926] hover:bg-[#007d1f] text-white text-xs font-bold transition-colors shadow-2xs"
                >
                  Apply
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
