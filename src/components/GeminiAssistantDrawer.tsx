import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Sparkles,
  X,
  Send,
  Copy,
  Check,
  RotateCcw,
  AlertCircle,
  Loader2
} from 'lucide-react';
import {
  ClosingDataset,
  ProcessedOrderRow,
  ProcessedReturRow
} from '../types';
import { buildIdhAiReportContext } from '../utils/geminiReportContext';

interface GeminiAssistantDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  initialPrompt?: string;
  onConsumeInitialPrompt?: () => void;
  orders: ProcessedOrderRow[];
  activeOrderFileName: string;
  returRows: ProcessedReturRow[];
  activeReturFileName: string;
  closingDataset: ClosingDataset;
  followUpMap: Map<string, string>;
  followedUpReturIds: Set<string>;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  isError?: boolean;
}

const QUICK_PROMPTS = [
  {
    label: 'Ringkasan Eksekutif IDH',
    prompt:
      'Buatkan ringkasan eksekutif lengkap mencakup status PO Transaksi IDH (OPEN vs Confirmed), Retur & Tukar yang belum dikonfirmasi, serta performa Data Closing IDH.'
  },
  {
    label: 'Divisi & Toko Terbanyak (3 Bulan)',
    prompt:
      'Berdasarkan Data Closing IDH 3 bulan terakhir, divisi apa yang terbanyak orderannya dan 5 toko apa saja yang paling banyak transaksinya beserta divisi dominannya?'
  },
  {
    label: 'Perbandingan Closing 6B vs 1T',
    prompt:
      'Bandingkan performa Data Closing IDH antara periode 6 bulan terakhir dan 1 tahun terakhir (total PO, divisi utama, dan toko teratas).'
  },
  {
    label: 'Prioritas PO OPEN per Admin',
    prompt:
      'Siapa Admin dan Titik Kirim dengan tanggungan PO Transaksi IDH berstatus OPEN terbanyak yang belum difollow-up WA?'
  },
  {
    label: 'Laporan Retur & Tukar',
    prompt:
      'Buatkan laporan ringkas pengajuan Retur & Tukar IDH saat ini: principal terbanyak, outlet terbanyak, dan status tindak lanjutnya.'
  }
];

function renderInlineFormatting(text: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-bold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded bg-slate-100 text-[#005b64] font-mono text-[11px]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

/**
 * Safe Markdown renderer (React elements only, never dangerouslySetInnerHTML).
 * Supports headings, bullet/numbered lists, paragraphs, and Markdown tables.
 */
const FormattedReportText: React.FC<{ content: string }> = ({ content }) => {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();

    if (!line) {
      i++;
      continue;
    }

    // Markdown table block
    if (
      line.startsWith('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|/.test(lines[i + 1].trim())
    ) {
      const headerCells = line
        .split('|')
        .map((c) => c.trim())
        .filter((c, idx, arr) => !(idx === 0 && c === '') && !(idx === arr.length - 1 && c === ''));
      i += 2; // skip header + separator
      const bodyRows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        const rowCells = lines[i]
          .trim()
          .split('|')
          .map((c) => c.trim())
          .filter((c, idx, arr) => !(idx === 0 && c === '') && !(idx === arr.length - 1 && c === ''));
        bodyRows.push(rowCells);
        i++;
      }

      blocks.push(
        <div key={`tbl-${i}`} className="my-2 overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-[11px] text-left border-collapse">
            <thead className="bg-slate-50 text-slate-700 font-bold border-b border-slate-200">
              <tr>
                {headerCells.map((cell, ci) => (
                  <th key={ci} className="px-2.5 py-1.5 whitespace-nowrap">
                    {renderInlineFormatting(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bodyRows.map((r, ri) => (
                <tr key={ri} className="hover:bg-slate-50/70">
                  {r.map((cell, ci) => (
                    <td key={ci} className="px-2.5 py-1.5 text-slate-700 tabular-nums">
                      {renderInlineFormatting(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings
    if (line.startsWith('### ')) {
      blocks.push(
        <h4 key={`h3-${i}`} className="text-xs font-extrabold text-[#005b64] mt-3 mb-1">
          {renderInlineFormatting(line.slice(4))}
        </h4>
      );
      i++;
      continue;
    }
    if (line.startsWith('## ')) {
      blocks.push(
        <h3 key={`h2-${i}`} className="text-xs font-black text-slate-900 mt-3 mb-1.5 border-b border-slate-100 pb-1">
          {renderInlineFormatting(line.slice(3))}
        </h3>
      );
      i++;
      continue;
    }
    if (line.startsWith('# ')) {
      blocks.push(
        <h2 key={`h1-${i}`} className="text-sm font-black text-slate-900 mt-2 mb-1.5">
          {renderInlineFormatting(line.slice(2))}
        </h2>
      );
      i++;
      continue;
    }

    // Bullet list
    if (/^[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${i}`} className="list-disc pl-4 space-y-1 my-1.5 text-xs text-slate-700">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineFormatting(item)}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${i}`} className="list-decimal pl-4 space-y-1 my-1.5 text-xs text-slate-700">
          {items.map((item, idx) => (
            <li key={idx} className="leading-relaxed">
              {renderInlineFormatting(item)}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    // Normal paragraph
    blocks.push(
      <p key={`p-${i}`} className="text-xs text-slate-700 leading-relaxed my-1">
        {renderInlineFormatting(line)}
      </p>
    );
    i++;
  }

  return <div className="space-y-0.5">{blocks}</div>;
};

export const GeminiAssistantDrawer: React.FC<GeminiAssistantDrawerProps> = ({
  isOpen,
  onClose,
  initialPrompt,
  onConsumeInitialPrompt,
  orders,
  activeOrderFileName,
  returRows,
  activeReturFileName,
  closingDataset,
  followUpMap,
  followedUpReturIds
}) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const scrollEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isSending]);

  const sendQuestion = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || isSending) return;

      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: question,
        timestamp: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
      };

      const historySnapshot = messages
        .filter((m) => !m.isError)
        .slice(-8)
        .map((m) => ({ role: m.role, text: m.text }));

      setMessages((prev) => [...prev, userMsg]);
      setInput('');
      setIsSending(true);

      try {
        const context = buildIdhAiReportContext({
          orders,
          activeOrderFileName,
          returRows,
          activeReturFileName,
          closingDataset,
          followUpMap,
          followedUpReturIds,
          question
        });

        const res = await fetch('/api/gemini/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question,
            history: historySnapshot,
            context
          })
        });

        const data = (await res.json().catch(() => ({}))) as {
          answer?: string;
          error?: string;
        };

        if (!res.ok || data.error) {
          throw new Error(
            data.error || `Gagal mendapatkan laporan dari Gemini (HTTP ${res.status}).`
          );
        }

        const assistantMsg: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.answer || 'Tidak ada jawaban yang dihasilkan.',
          timestamp: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })
        };
        setMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        const errMsg =
          err instanceof Error
            ? err.message
            : 'Gagal menghubungi server laporan Gemini. Pastikan koneksi server aktif.';
        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: errMsg,
            timestamp: new Date().toLocaleTimeString('id-ID', {
              hour: '2-digit',
              minute: '2-digit'
            }),
            isError: true
          }
        ]);
      } finally {
        setIsSending(false);
      }
    },
    [
      isSending,
      messages,
      orders,
      activeOrderFileName,
      returRows,
      activeReturFileName,
      closingDataset,
      followUpMap,
      followedUpReturIds
    ]
  );

  // Trigger initialPrompt automatically if passed when drawer opens
  useEffect(() => {
    if (isOpen && initialPrompt && initialPrompt.trim()) {
      const promptToRun = initialPrompt.trim();
      onConsumeInitialPrompt?.();
      sendQuestion(promptToRun);
    } else if (isOpen) {
      window.setTimeout(() => inputRef.current?.focus(), 120);
    }
  }, [isOpen, initialPrompt, onConsumeInitialPrompt, sendQuestion]);

  const handleCopyMessage = async (msg: ChatMessage) => {
    try {
      await navigator.clipboard.writeText(msg.text);
      setCopiedId(msg.id);
      window.setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // clipboard fallback unavailable
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/45 backdrop-blur-xs"
      />

      {/* Slide-over panel */}
      <aside className="relative z-10 w-full max-w-2xl bg-white h-full shadow-2xl border-l border-slate-200 flex flex-col">
        {/* Header */}
        <div className="px-5 py-4 bg-[#005b64] text-white flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h2 className="text-base font-black tracking-tight flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
              <span>Asisten Laporan Instan Gemini</span>
            </h2>
            <p className="text-[11px] text-teal-100 mt-0.5 tabular-nums truncate">
              PO: {orders.length.toLocaleString('id-ID')} · Retur: {returRows.length.toLocaleString('id-ID')} · Closing:{' '}
              {closingDataset.compactLines.length.toLocaleString('id-ID')} baris
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setMessages([])}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                title="Mulai percakapan baru"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
              title="Tutup panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Messages Area */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#f8fafc]">
          {messages.length === 0 ? (
            <div className="space-y-4 py-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5">
                <p className="text-sm font-bold text-slate-900">
                  Tanyakan laporan apa pun terkait data IDH Anda
                </p>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Gemini membaca ringkasan real-time dari <strong>PO Transaksi IDH</strong>,{' '}
                  <strong>Retur &amp; Tukar</strong>, dan <strong>Data Closing IDH</strong> (periode
                  3 Bulan, 6 Bulan, 1 Tahun, dan 2 Tahun) untuk menjawab pertanyaan dan menyusun
                  laporan instan secara akurat.
                </p>
              </div>

              <div>
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Template Laporan Instan
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {QUICK_PROMPTS.map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      onClick={() => sendQuestion(q.prompt)}
                      disabled={isSending}
                      className="text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-[#005b64] hover:bg-teal-50/30 transition-colors"
                    >
                      <p className="text-xs font-bold text-[#005b64]">{q.label}</p>
                      <p className="text-[11px] text-slate-500 mt-1 line-clamp-2">{q.prompt}</p>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-xl px-4 py-3 ${
                    msg.role === 'user'
                      ? 'bg-[#005b64] text-white text-xs font-medium'
                      : msg.isError
                      ? 'bg-rose-50 border border-rose-200 text-rose-800 text-xs'
                      : 'bg-white border border-slate-200 text-slate-800 w-full'
                  }`}
                >
                  {msg.role === 'user' ? (
                    <p className="whitespace-pre-wrap leading-relaxed">{msg.text}</p>
                  ) : msg.isError ? (
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      <p className="leading-relaxed font-medium">{msg.text}</p>
                    </div>
                  ) : (
                    <>
                      <FormattedReportText content={msg.text} />
                      <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-400">
                        <span>Laporan Gemini · {msg.timestamp}</span>
                        <button
                          type="button"
                          onClick={() => handleCopyMessage(msg)}
                          className="flex items-center gap-1 text-slate-500 hover:text-[#005b64] font-semibold"
                        >
                          {copiedId === msg.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span className="text-emerald-700">Tersalin</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Salin Laporan</span>
                            </>
                          )}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            ))
          )}

          {isSending && (
            <div className="flex items-center gap-2.5 px-4 py-3 rounded-xl bg-white border border-slate-200 text-xs text-slate-600 w-fit">
              <Loader2 className="w-4 h-4 text-[#005b64] animate-spin" />
              <span>Gemini sedang menganalisis data PO, Retur &amp; Closing IDH...</span>
            </div>
          )}

          <div ref={scrollEndRef} />
        </div>

        {/* Input Composer */}
        <div className="p-3.5 bg-white border-t border-slate-200 shrink-0">
          {messages.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-2.5 mb-1">
              {QUICK_PROMPTS.slice(0, 3).map((q) => (
                <button
                  key={q.label}
                  type="button"
                  onClick={() => sendQuestion(q.prompt)}
                  disabled={isSending}
                  className="px-2.5 py-1 rounded-md bg-slate-100 hover:bg-teal-50 hover:text-[#005b64] text-[11px] font-semibold text-slate-600 whitespace-nowrap transition-colors"
                >
                  {q.label}
                </button>
              ))}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendQuestion(input);
            }}
            className="flex items-end gap-2"
          >
            <textarea
              ref={inputRef}
              rows={2}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  sendQuestion(input);
                }
              }}
              placeholder="Contoh: Divisi apa yang paling banyak order 6 bulan terakhir? Atau cek PO OPEN untuk toko X..."
              disabled={isSending}
              className="flex-1 resize-none rounded-xl border border-slate-300 focus:border-[#005b64] focus:outline-none px-3.5 py-2.5 text-xs text-slate-800 bg-slate-50 focus:bg-white disabled:opacity-50"
            />
            <button
              type="submit"
              disabled={isSending || !input.trim()}
              className="px-4 py-2.5 h-[56px] rounded-xl bg-[#005b64] hover:bg-[#00474f] text-white font-bold text-xs flex items-center gap-1.5 disabled:opacity-40 transition-colors shrink-0"
            >
              <Send className="w-4 h-4" />
              <span className="hidden sm:inline">Kirim</span>
            </button>
          </form>
        </div>
      </aside>
    </div>
  );
};
