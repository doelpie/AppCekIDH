import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const GEMINI_MODEL = 'gemini-helium';

interface ChatHistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}

interface GeminiReportRequestBody {
  question?: unknown;
  history?: unknown;
  context?: unknown;
}

const SYSTEM_INSTRUCTION = [
  'Anda adalah Analis Operasional & Laporan Instan untuk aplikasi Cek Order IDH Delta Bali.',
  'Jawab selalu dalam Bahasa Indonesia yang jelas, ringkas, terstruktur, dan langsung dapat ditindaklanjuti oleh tim operasional/manajemen.',
  'Gunakan HANYA angka, nama divisi, nama toko/outlet, principal, admin, titik kirim, nomor PO, dan periode yang tersedia pada DATA KONTEKS JSON yang diberikan.',
  'Jangan pernah mengarang angka, nama toko, atau transaksi yang tidak ada dalam konteks. Jika data untuk bagian tertentu masih kosong (0 baris / belum diupload), sampaikan dengan jujur bahwa data belum tersedia dan sarankan menu terkait untuk menguploadnya.',
  'Saat menyajikan peringkat divisi, toko, admin, atau perbandingan periode (3 Bulan, 6 Bulan, 1 Tahun, 2 Tahun), tampilkan angka spesifik (PO Unik, jumlah baris, persentase share, dan nilai bila tersedia) menggunakan tabel Markdown yang rapi atau daftar poin terstruktur.',
  'Di akhir laporan yang sifatnya eksekutif atau analitis, sertakan 2-3 poin rekomendasi tindak lanjut yang konkret.'
].join('\n');

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

function sanitizeHistory(raw: unknown): ChatHistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const clean: ChatHistoryTurn[] = [];
  for (const item of raw.slice(-10)) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const role = rec.role === 'assistant' ? 'assistant' : rec.role === 'user' ? 'user' : null;
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!role || !text) continue;
    clean.push({
      role,
      text: text.slice(0, 3500)
    });
  }
  return clean;
}

function extractUpstreamError(err: unknown): { status: number; message: string } {
  const rec = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const rawStatus =
    typeof rec.status === 'number'
      ? rec.status
      : typeof rec.statusCode === 'number'
      ? rec.statusCode
      : 500;
  const rawMsg =
    typeof rec.message === 'string'
      ? rec.message
      : err instanceof Error
      ? err.message
      : 'Terjadi kesalahan saat menghubungi layanan Gemini.';

  const upper = rawMsg.toUpperCase();
  if (
    rawStatus === 400 ||
    rawStatus === 401 ||
    rawStatus === 403 ||
    upper.includes('API_KEY_INVALID') ||
    upper.includes('API KEY') ||
    upper.includes('PERMISSION_DENIED') ||
    upper.includes('UNAUTHENTICATED')
  ) {
    return {
      status: rawStatus === 400 ? 400 : 403,
      message:
        'API key Gemini tidak valid atau belum memiliki izin. Silakan periksa konfigurasi GEMINI_API_KEY di Settings > Secrets.'
    };
  }

  if (rawStatus === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper.includes('QUOTA')) {
    return {
      status: 429,
      message:
        'Kuota permintaan Gemini sedang penuh (rate limit / quota tercapai). Silakan coba beberapa saat lagi.'
    };
  }

  return {
    status: rawStatus >= 400 && rawStatus < 600 ? rawStatus : 502,
    message: 'Layanan Gemini sedang mengalami gangguan sementara. Silakan coba ulang beberapa saat lagi.'
  };
}

function isTransientError(err: unknown): boolean {
  const rec = (err && typeof err === 'object' ? err : {}) as Record<string, unknown>;
  const status = typeof rec.status === 'number' ? rec.status : 0;
  if (status >= 500 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : '';
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('timeout') ||
    msg.includes('econnreset')
  );
}

async function generateReportWithRetry(
  ai: GoogleGenAI,
  inputPrompt: string
): Promise<string> {
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const interaction = await ai.interactions.create({
        model: GEMINI_MODEL,
        input: inputPrompt,
        system_instruction: SYSTEM_INSTRUCTION,
        generation_config: {
          thinking_level: 'low'
        },
        store: false
      });

      const text =
        typeof (interaction as { output_text?: unknown }).output_text === 'string'
          ? (interaction as { output_text: string }).output_text.trim()
          : '';

      if (text) return text;

      // Fallback extraction from outputs array if output_text helper is absent
      const outputs = (interaction as { outputs?: Array<{ type?: string; text?: string }> }).outputs;
      if (Array.isArray(outputs)) {
        const joined = outputs
          .filter((o) => o && o.type === 'text' && typeof o.text === 'string')
          .map((o) => o.text)
          .join('\n')
          .trim();
        if (joined) return joined;
      }

      return 'Gemini tidak mengembalikan teks jawaban. Silakan coba ajukan pertanyaan yang lebih spesifik.';
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientError(err)) {
        const delayMs = 600 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw err;
    }
  }

  throw lastError;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // Health & Gemini availability check (never leaks key value)
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      geminiConfigured: Boolean((process.env.GEMINI_API_KEY || '').trim()),
      model: GEMINI_MODEL
    });
  });

  // Server-side Gemini instant report endpoint
  app.post('/api/gemini/report', async (req: Request, res: Response) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Integrasi Gemini belum aktif karena GEMINI_API_KEY belum terkonfigurasi di server. Tambahkan GEMINI_API_KEY melalui Settings > Secrets.'
      });
      return;
    }

    const body = (req.body || {}) as GeminiReportRequestBody;
    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) {
      res.status(400).json({ error: 'Pertanyaan tidak boleh kosong.' });
      return;
    }
    if (question.length > 2000) {
      res.status(400).json({ error: 'Pertanyaan terlalu panjang (maksimal 2.000 karakter).' });
      return;
    }

    const contextObj =
      body.context && typeof body.context === 'object' && !Array.isArray(body.context)
        ? body.context
        : {};
    let serializedContext = '{}';
    try {
      serializedContext = JSON.stringify(contextObj);
    } catch {
      res.status(400).json({ error: 'Format konteks laporan tidak valid.' });
      return;
    }

    // Cap context payload safely to prevent runaway prompt sizes
    const MAX_CONTEXT_CHARS = 160_000;
    if (serializedContext.length > MAX_CONTEXT_CHARS) {
      serializedContext = serializedContext.slice(0, MAX_CONTEXT_CHARS);
    }

    const history = sanitizeHistory(body.history);
    const historyBlock =
      history.length > 0
        ? [
            '=== RIWAYAT PERCAKAPAN SEBELUMNYA ===',
            ...history.map((turn) =>
              `${turn.role === 'user' ? 'Pengguna' : 'Asisten'}: ${turn.text}`
            ),
            ''
          ].join('\n')
        : '';

    const composedInput = [
      '=== DATA KONTEKS APLIKASI IDH DELTA BALI (REALTIME) ===',
      serializedContext,
      '',
      historyBlock,
      '=== PERTANYAAN PENGGUNA SAAT INI ===',
      question
    ].join('\n');

    try {
      const answer = await generateReportWithRetry(ai, composedInput);
      res.json({
        answer,
        model: GEMINI_MODEL,
        generatedAt: new Date().toISOString()
      });
    } catch (err) {
      const mapped = extractUpstreamError(err);
      console.error('[Gemini Report API Error]', mapped.status, err instanceof Error ? err.message : err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server Cek Order IDH berjalan pada http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
