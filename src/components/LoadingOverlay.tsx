import React from 'react';
import { Loader2, Table2, Database } from 'lucide-react';

export interface LoadingOverlayProps {
  variant: 'fullscreen_boot' | 'page_transition' | 'table_overlay' | 'pivot_computing';
  title?: string;
  subtitle?: string;
}

/**
 * Reusable branded loading animations (IDH Teal #005b64 + Warm Amber #f39c12)
 * used for initial app data boot, menu/page transitions, table pagination, and Pivot computation.
 */
export const LoadingOverlay: React.FC<LoadingOverlayProps> = ({
  variant,
  title,
  subtitle
}) => {
  if (variant === 'fullscreen_boot') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed inset-0 z-[100] bg-slate-50/95 backdrop-blur-sm flex items-center justify-center p-6"
      >
        <div className="bg-white border border-slate-200 rounded-2xl shadow-2xl max-w-md w-full p-7 text-center space-y-5">
          {/* Dual concentric animated rings */}
          <div className="relative w-16 h-16 mx-auto flex items-center justify-center">
            <div className="absolute inset-0 rounded-full border-[3px] border-teal-100" />
            <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#005b64] border-r-[#005b64] animate-spin" />
            <div
              className="absolute inset-2 rounded-full border-[2.5px] border-transparent border-b-[#f39c12] animate-spin"
              style={{ animationDirection: 'reverse', animationDuration: '1.1s' }}
            />
            <Database className="w-6 h-6 text-[#005b64]" />
          </div>

          <div className="space-y-1.5">
            <h2 className="text-base sm:text-lg font-extrabold text-slate-800 tracking-tight">
              {title || 'Memuat Data IDH...'}
            </h2>
            <p className="text-xs text-slate-500 leading-relaxed">
              {subtitle ||
                'Sedang membaca data tersimpan & menyinkronkan dengan Firebase. Mohon tunggu sebentar...'}
            </p>
          </div>

          {/* Animated indeterminate loading bar */}
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div className="h-full w-1/2 bg-gradient-to-r from-[#005b64] via-teal-500 to-[#f39c12] rounded-full animate-[pulse_1.2s_ease-in-out_infinite] translate-x-1/2" />
          </div>

          {/* Three pulsing loading dots */}
          <div className="flex items-center justify-center gap-1.5 pt-0.5">
            <span className="w-2 h-2 rounded-full bg-[#005b64] animate-bounce [animation-delay:-0.25s]" />
            <span className="w-2 h-2 rounded-full bg-teal-500 animate-bounce [animation-delay:-0.12s]" />
            <span className="w-2 h-2 rounded-full bg-[#f39c12] animate-bounce" />
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'page_transition') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="absolute inset-0 z-40 bg-[#f4f6f8]/85 backdrop-blur-[2px] flex items-center justify-center p-6 min-h-[360px]"
      >
        <div className="bg-white border border-slate-200 rounded-xl shadow-lg px-6 py-5 flex items-center gap-4 max-w-sm w-full">
          <div className="relative w-10 h-10 flex items-center justify-center shrink-0">
            <div className="absolute inset-0 rounded-full border-[3px] border-teal-100" />
            <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#005b64] border-r-[#f39c12] animate-spin" />
            <Loader2 className="w-4 h-4 text-[#005b64] animate-spin" />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-800 truncate">
              {title || 'Memuat Halaman...'}
            </p>
            <p className="text-xs text-slate-500 truncate">
              {subtitle || 'Menyiapkan tampilan data...'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  if (variant === 'pivot_computing') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="bg-white border border-teal-200 rounded-xl p-10 flex flex-col items-center justify-center text-center space-y-4 shadow-xs"
      >
        <div className="relative w-14 h-14 flex items-center justify-center">
          <div className="absolute inset-0 rounded-full border-[3px] border-teal-100" />
          <div className="absolute inset-0 rounded-full border-[3px] border-transparent border-t-[#005b64] border-r-[#005b64] animate-spin" />
          <div
            className="absolute inset-2 rounded-full border-[2px] border-transparent border-b-[#f39c12] animate-spin"
            style={{ animationDirection: 'reverse', animationDuration: '0.9s' }}
          />
          <Table2 className="w-5 h-5 text-[#005b64]" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-bold text-slate-800">
            {title || 'Memproses Data Pivot Closing IDH...'}
          </p>
          <p className="text-xs text-slate-500 max-w-md">
            {subtitle ||
              'Sedang menerapkan filter, mengelompokkan baris & kolom, serta menghitung Sum / Count...'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-[#005b64] animate-bounce [animation-delay:-0.25s]" />
          <span className="w-2 h-2 rounded-full bg-teal-500 animate-bounce [animation-delay:-0.12s]" />
          <span className="w-2 h-2 rounded-full bg-[#f39c12] animate-bounce" />
        </div>
      </div>
    );
  }

  // Default: 'table_overlay' (for pagination page switches & quick table updates)
  return (
    <div
      role="status"
      aria-live="polite"
      className="absolute inset-0 z-30 bg-white/80 backdrop-blur-[1.5px] flex items-center justify-center"
    >
      <div className="bg-white border border-teal-200 shadow-lg rounded-xl px-4 py-3 flex items-center gap-3">
        <Loader2 className="w-5 h-5 text-[#005b64] animate-spin shrink-0" />
        <div className="text-left">
          <p className="text-xs font-bold text-slate-800">
            {title || 'Memuat halaman data...'}
          </p>
          {subtitle && <p className="text-[11px] text-slate-500">{subtitle}</p>}
        </div>
      </div>
    </div>
  );
};
