import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Copy,
  Check,
  MessageSquare,
  Send,
  Smartphone,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Users
} from 'lucide-react';
import { ProcessedOrderRow } from '../types';
import {
  formatSingleRowForWhatsApp,
  formatMultipleRowsForWhatsApp,
  getUniquePoRows,
  generateWhatsAppWebUrl,
  copyToClipboard,
  groupOrderRowsByRecipient,
  splitWhatsAppMessageIntoParts
} from '../utils/whatsappFormatter';

interface WhatsAppPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  rows: ProcessedOrderRow[];
  mode: 'single' | 'batch';
  canConfirmFollowUp?: boolean;
  onConfirmSent?: (rows: ProcessedOrderRow[]) => Promise<void>;
}

export const WhatsAppPreviewModal: React.FC<WhatsAppPreviewModalProps> = ({
  isOpen,
  onClose,
  rows,
  mode,
  canConfirmFollowUp = true,
  onConfirmSent
}) => {
  const [copiedPartKey, setCopiedPartKey] = useState<string | null>(null);
  const [isCopying, setIsCopying] = useState(false);
  const [deduplicatePo, setDeduplicatePo] = useState(false);
  const [customNote, setCustomNote] = useState('');
  const [customTitle, setCustomTitle] = useState('');
  const [selectedBatchIdx, setSelectedBatchIdx] = useState(0);
  const [selectedPartIdx, setSelectedPartIdx] = useState(0);
  const [confirmedRowIds, setConfirmedRowIds] = useState<Set<string>>(new Set());
  const [selectedRowIdsForConfirm, setSelectedRowIdsForConfirm] = useState<Set<string>>(new Set());
  const [isConfirming, setIsConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);

  const recipientBatches = useMemo(() => {
    if (!isOpen || rows.length === 0) return [];
    return groupOrderRowsByRecipient(rows);
  }, [isOpen, rows]);

  useEffect(() => {
    setCopiedPartKey(null);
    setSelectedBatchIdx(0);
    setSelectedPartIdx(0);
    setConfirmedRowIds(new Set());
    setConfirmError(null);
  }, [rows, mode, isOpen]);

  const activeBatch = recipientBatches[selectedBatchIdx] || recipientBatches[0] || null;

  useEffect(() => {
    setSelectedPartIdx(0);
    setConfirmError(null);
    if (activeBatch) {
      setSelectedRowIdsForConfirm(new Set(activeBatch.rows.map((r) => r.rowId)));
    } else {
      setSelectedRowIdsForConfirm(new Set());
    }
  }, [activeBatch]);

  const effectiveBatchRows = useMemo(() => {
    if (!activeBatch) return [];
    if (mode === 'single') return activeBatch.rows.slice(0, 1);
    return deduplicatePo ? getUniquePoRows(activeBatch.rows) : activeBatch.rows;
  }, [activeBatch, mode, deduplicatePo]);

  const messageParts = useMemo(() => {
    if (!isOpen || effectiveBatchRows.length === 0) return [];
    const fullText =
      mode === 'single'
        ? formatSingleRowForWhatsApp(effectiveBatchRows[0], {
            includeHeader: true,
            customNote
          })
        : formatMultipleRowsForWhatsApp(effectiveBatchRows, {
            title: customTitle || undefined,
            deduplicateByPo: false
          });
    return splitWhatsAppMessageIntoParts(fullText, 3500);
  }, [isOpen, effectiveBatchRows, mode, customNote, customTitle]);

  const activePartText = messageParts[selectedPartIdx] || messageParts[0] || '';
  const activePartNumber = selectedPartIdx + 1;
  const totalParts = messageParts.length;

  if (!isOpen || rows.length === 0 || !activeBatch || !activePartText) return null;

  const recipientPhone = activeBatch.normalizedPhone || activeBatch.hpAdminRaw || '';
  const waUrl = generateWhatsAppWebUrl(recipientPhone, activePartText);

  const partKey = `${activeBatch.groupKey}:${activePartNumber}`;
  const isBatchAlreadyConfirmed = activeBatch.rows.every((r) => confirmedRowIds.has(r.rowId));
  const selectedRowsInActiveBatch = activeBatch.rows.filter((r) =>
    selectedRowIdsForConfirm.has(r.rowId)
  );

  // Copy is strictly non-destructive: NEVER marks rows as followed-up automatically.
  const handleCopyPart = async () => {
    setIsCopying(true);
    try {
      const success = await copyToClipboard(activePartText);
      if (success) {
        setCopiedPartKey(partKey);
        window.setTimeout(() => setCopiedPartKey(null), 2500);
      }
    } finally {
      setIsCopying(false);
    }
  };

  const handleToggleRowForConfirm = (rowId: string) => {
    setSelectedRowIdsForConfirm((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) next.delete(rowId);
      else next.add(rowId);
      return next;
    });
  };

  const handleExplicitConfirmSent = async () => {
    if (!onConfirmSent || !canConfirmFollowUp) return;
    const targets = selectedRowsInActiveBatch;
    if (targets.length === 0) {
      setConfirmError('Pilih minimal 1 baris PO untuk dikonfirmasi sudah terkirim.');
      return;
    }

    setConfirmError(null);
    setIsConfirming(true);
    try {
      await onConfirmSent(targets);
      setConfirmedRowIds((prev) => {
        const next = new Set(prev);
        for (const r of targets) next.add(r.rowId);
        return next;
      });
    } catch (err: unknown) {
      // Do NOT mark locally confirmed if server write fails
      setConfirmError(
        err instanceof Error
          ? err.message
          : 'Gagal menyimpan konfirmasi tindak lanjut ke server. Status belum diubah.'
      );
    } finally {
      setIsConfirming(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
      <div className="bg-slate-900 border border-slate-700/80 rounded-2xl w-full max-w-3xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between bg-slate-950/60">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">
                {mode === 'single'
                  ? `Pratinjau Pesan WhatsApp PO #${activeBatch.rows[0].noPoIdh}`
                  : `Pratinjau Share WA (${rows.length.toLocaleString('id-ID')} baris · ${recipientBatches.length} Penerima)`}
              </h3>
              <p className="text-xs text-slate-400">
                Membuka pratinjau, menyalin teks, atau membuka WhatsApp tidak otomatis mengubah status Follow-Up. Konfirmasi hanya dilakukan setelah Anda klik tombol konfirmasi.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Recipient Batch Selector when multiple admins/phones are selected */}
        {recipientBatches.length > 1 && (
          <div className="px-6 py-3 bg-amber-950/30 border-b border-amber-700/40 space-y-2">
            <div className="flex items-center gap-2 text-xs text-amber-300 font-semibold">
              <Users className="w-4 h-4 shrink-0" />
              <span>
                Pilihan mencakup {recipientBatches.length} penerima berbeda — pesan dipisah otomatis per Admin &amp; Nomor HP agar tidak salah kirim:
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {recipientBatches.map((batch, idx) => {
                const isConfirmed = batch.rows.every((r) => confirmedRowIds.has(r.rowId));
                const batchPhone = batch.normalizedPhone || batch.hpAdminRaw || '';
                return (
                  <button
                    key={batch.groupKey}
                    type="button"
                    onClick={() => setSelectedBatchIdx(idx)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors flex items-center gap-1.5 ${
                      idx === selectedBatchIdx
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500'
                    }`}
                  >
                    <span>
                      {batch.admint} ({batchPhone || 'Tanpa No HP'}) · {batch.rows.length}
                    </span>
                    {isConfirmed && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-200" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {/* Recipient Verification Card */}
          <div className="p-3.5 rounded-xl bg-slate-800/70 border border-slate-700 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="space-y-0.5">
              <p className="text-slate-400 font-semibold">Penerima Tujuan Batch Ini:</p>
              <p className="text-white font-bold text-sm">
                {activeBatch.admint}{' '}
                <span className="font-mono text-emerald-400">
                  {recipientPhone ? `(${recipientPhone})` : '(Nomor HP belum tersedia)'}
                </span>
              </p>
              <p className="text-[11px] text-slate-400">
                Jumlah baris: {activeBatch.rows.length.toLocaleString('id-ID')} · Bagian pesan:{' '}
                {messageParts.length}
              </p>
            </div>

            {activeBatch.warnings.length > 0 && (
              <div className="p-2.5 rounded-lg bg-amber-950/60 border border-amber-600/50 text-amber-200 text-[11px] flex items-start gap-2 max-w-md">
                <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                <div>
                  {activeBatch.warnings.map((w, i) => (
                    <p key={i}>{w}</p>
                  ))}
                </div>
              </div>
            )}
          </div>

          {mode === 'batch' && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs bg-slate-800/50 p-3 rounded-xl border border-slate-700/60">
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer font-medium">
                <input
                  type="checkbox"
                  checked={deduplicatePo}
                  onChange={(e) => setDeduplicatePo(e.target.checked)}
                  className="rounded bg-slate-700 border-slate-600 text-emerald-600 focus:ring-emerald-500"
                />
                <span>Gabungkan Nomor PO yang sama (1 Nomor PO = 1 entri pesan)</span>
              </label>
              <span className="text-emerald-400 font-semibold">
                {effectiveBatchRows.length.toLocaleString('id-ID')} entri siap dikirim
              </span>
            </div>
          )}

          {/* Custom Note / Title Input */}
          {mode === 'single' ? (
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">
                Catatan Tambahan (Opsional):
              </label>
              <input
                type="text"
                value={customNote}
                onChange={(e) => setCustomNote(e.target.value)}
                placeholder="Contoh: Mohon segera ditindaklanjuti..."
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-semibold text-slate-400 mb-1">
                Judul Pesan Kustom (Opsional):
              </label>
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder={`DAFTAR ORDER IDH (${effectiveBatchRows.length} ORDERAN PO IDH)`}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>
          )}

          {/* Multi-part Selector if message exceeds safe WhatsApp URL length */}
          {messageParts.length > 1 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-amber-300">
                Pesan dipecah menjadi {messageParts.length} bagian bernomor agar tidak ada baris yang terpotong oleh batas URL WhatsApp:
              </p>
              <div className="flex flex-wrap gap-1.5">
                {messageParts.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setSelectedPartIdx(idx)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                      idx === selectedPartIdx
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-slate-800 text-slate-300 border-slate-700 hover:border-slate-500'
                    }`}
                  >
                    Bagian {idx + 1}/{totalParts}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* WhatsApp Preview Box */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span className="font-semibold flex items-center gap-1">
                <Smartphone className="w-3.5 h-3.5 text-emerald-400" />
                Tampilan Format Chat WhatsApp
                {totalParts > 1 ? ` (Bagian ${activePartNumber}/${totalParts})` : ''}
              </span>
              <span className="text-[11px] text-slate-500">
                {activePartText.length.toLocaleString('id-ID')} karakter
              </span>
            </div>

            <div className="bg-[#0b141a] border border-[#202c33] rounded-xl p-4 font-mono text-xs text-[#e9edef] whitespace-pre-wrap leading-relaxed shadow-inner max-h-[260px] overflow-y-auto selection:bg-emerald-600 selection:text-white">
              {activePartText}
            </div>
          </div>

          {/* Subset Selection for Explicit Confirmation */}
          {canConfirmFollowUp && onConfirmSent && activeBatch.rows.length > 1 && (
            <div className="bg-slate-800/50 border border-slate-700/70 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-300">
                  Pilih PO yang benar-benar sudah terkirim ({selectedRowsInActiveBatch.length}/{activeBatch.rows.length}):
                </span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedRowIdsForConfirm(new Set(activeBatch.rows.map((r) => r.rowId)))
                    }
                    className="text-emerald-400 hover:underline font-semibold"
                  >
                    Pilih Semua
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRowIdsForConfirm(new Set())}
                    className="text-slate-400 hover:underline font-semibold"
                  >
                    Kosongkan
                  </button>
                </div>
              </div>
              <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                {activeBatch.rows.slice(0, 100).map((r) => (
                  <label
                    key={r.rowId}
                    className="flex items-center gap-2 px-2 py-1 rounded bg-slate-900/60 text-slate-300 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={selectedRowIdsForConfirm.has(r.rowId)}
                      onChange={() => handleToggleRowForConfirm(r.rowId)}
                      className="accent-emerald-500"
                    />
                    <span className="font-mono truncate">#{r.noPoIdh || '(Tanpa PO)'}</span>
                    <span className="text-slate-400 truncate">· {r.namaPelanggan}</span>
                  </label>
                ))}
                {activeBatch.rows.length > 100 && (
                  <p className="col-span-full text-slate-400 italic">
                    +{activeBatch.rows.length - 100} baris lainnya termasuk dalam pilihan batch.
                  </p>
                )}
              </div>
            </div>
          )}

          {confirmError && (
            <div className="p-3 rounded-xl bg-rose-950/70 border border-rose-500/50 text-rose-200 text-xs flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{confirmError}</span>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-4 border-t border-slate-800 bg-slate-950/60 flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-300 transition-colors"
          >
            Tutup
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleCopyPart}
              disabled={isCopying}
              className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold transition-all shadow-md ${
                copiedPartKey === partKey
                  ? 'bg-emerald-600 text-white ring-2 ring-emerald-400'
                  : 'bg-slate-700 hover:bg-slate-600 text-white'
              }`}
            >
              {copiedPartKey === partKey ? (
                <>
                  <Check className="w-4 h-4" />
                  <span>Tersalin!</span>
                </>
              ) : (
                <>
                  <Copy className="w-4 h-4" />
                  <span>
                    {totalParts > 1
                      ? `Salin Bagian ${activePartNumber}/${totalParts}`
                      : 'Salin Pesan'}
                  </span>
                </>
              )}
            </button>

            <a
              href={waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#25D366] hover:bg-[#20ba59] text-slate-950 text-xs font-bold shadow-md transition-all"
              title={`Buka WhatsApp untuk ${activeBatch.admint}`}
            >
              <Send className="w-4 h-4" />
              <span>
                Buka WA{' '}
                {totalParts > 1
                  ? `(Bag. ${activePartNumber}/${totalParts})`
                  : recipientPhone
                  ? `(${recipientPhone})`
                  : ''}
              </span>
            </a>

            {canConfirmFollowUp && onConfirmSent && (
              <button
                type="button"
                onClick={handleExplicitConfirmSent}
                disabled={isConfirming || selectedRowsInActiveBatch.length === 0}
                className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold shadow-md transition-all disabled:opacity-50 ${
                  isBatchAlreadyConfirmed
                    ? 'bg-emerald-700 text-emerald-100 border border-emerald-400/50'
                    : 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                }`}
              >
                {isConfirming ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>
                  {isBatchAlreadyConfirmed
                    ? 'Terkonfirmasi Terkirim'
                    : `Konfirmasi Sudah Terkirim (${selectedRowsInActiveBatch.length})`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
