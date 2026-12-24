import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createFirebaseAdminRuntime,
  type AppServerStore,
  type ServerAuthAdapter,
} from './server/store';
import {
  requireActiveMembership,
  requireRbacAction,
  type SlidingWindowLimiter,
} from './server/authMiddleware';
import { createUserRouter } from './server/userRoutes';
import { createDataRouter } from './server/dataRoutes';
import {
  GeminiReportingService,
  type GeminiHistoryMessage,
  type GeminiServiceOptions,
} from './server/geminiService';
import type { GeminiDataScope } from './src/utils/rbac';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export interface CreateAppOptions {
  store: AppServerStore;
  authAdapter: ServerAuthAdapter;
  geminiOptions?: GeminiServiceOptions;
  enrollmentToken?: string;
  ownerEmail?: string;
  loginLimiter?: SlidingWindowLimiter;
  trustProxyHops?: number;
}

export function createApp(options: CreateAppOptions): express.Express {
  const app = express();

  const proxyHops =
    options.trustProxyHops !== undefined
      ? options.trustProxyHops
      : Number(process.env.TRUST_PROXY_HOPS || 0);
  if (Number.isInteger(proxyHops) && proxyHops > 0) {
    app.set('trust proxy', proxyHops);
  } else {
    app.set('trust proxy', false);
  }

  // Conservative JSON payload cap (chunks are <= 400 KiB; allow headroom for master/followup payloads)
  app.use(express.json({ limit: '2mb' }));

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use(
    '/api',
    createUserRouter({
      store: options.store,
      authAdapter: options.authAdapter,
      enrollmentToken: options.enrollmentToken,
      ownerEmail: options.ownerEmail,
      loginLimiter: options.loginLimiter,
    })
  );

  app.use(
    '/api',
    createDataRouter({
      store: options.store,
      authAdapter: options.authAdapter,
    })
  );

  const geminiService = new GeminiReportingService(options.store, options.geminiOptions);

  /**
   * POST /api/gemini/report
   * - Requires verified active Firebase ID token (revocation-checked) + active membership + ask_gemini RBAC
   * - Rejects client-supplied totals / arbitrary context payloads
   * - Derives authoritative, PII-redacted aggregates server-side from committed datasets for authorized scopes only
   */
  app.post(
    '/api/gemini/report',
    requireActiveMembership(options.store, options.authAdapter),
    requireRbacAction('ask_gemini'),
    async (req, res) => {
      // Strictly reject client-supplied context or totals to prevent spoofing/prompt poisoning
      if (req.body?.context !== undefined || req.body?.totals !== undefined) {
        return res.status(400).json({
          error:
            'Klien tidak diperbolehkan mengirim ringkasan atau total data mentah. Server menghitung agregat resmi secara otomatis.',
          code: 'client_context_rejected',
        });
      }

      const rawQuestion = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
      if (!rawQuestion) {
        return res.status(400).json({
          error: 'Pertanyaan tidak boleh kosong.',
          code: 'empty_question',
        });
      }
      if (rawQuestion.length > 2000) {
        return res.status(400).json({
          error: 'Pertanyaan terlalu panjang (maksimal 2.000 karakter).',
          code: 'question_too_long',
        });
      }

      const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
      const history: GeminiHistoryMessage[] = rawHistory
        .slice(-10)
        .filter(
          (item: unknown): item is { role: string; text: string } =>
            Boolean(item) &&
            typeof (item as { text?: unknown }).text === 'string' &&
            ((item as { role?: unknown }).role === 'user' ||
              (item as { role?: unknown }).role === 'assistant')
        )
        .map((item: { role: string; text: string }) => ({
          role: item.role === 'assistant' ? 'assistant' : 'user',
          text: item.text,
        }));

      const validScopes: GeminiDataScope[] = ['transaksi', 'retur', 'closing'];
      const requestedScopes = Array.isArray(req.body?.requestedScopes)
        ? (req.body.requestedScopes as unknown[]).filter(
            (s): s is GeminiDataScope =>
              typeof s === 'string' && validScopes.includes(s as GeminiDataScope)
          )
        : undefined;

      const clientAbort = new AbortController();
      req.on('close', () => {
        if (!res.writableEnded) {
          clientAbort.abort();
        }
      });

      const result = await geminiService.handleReportRequest({
        principal: req.principal!,
        clientIp: String(req.ip || req.socket.remoteAddress || 'unknown'),
        question: rawQuestion,
        history,
        requestedScopes,
        clientAbortSignal: clientAbort.signal,
      });

      if (!result.ok) {
        if (result.retryAfterSec) {
          res.setHeader('Retry-After', String(result.retryAfterSec));
        }
        return res.status(result.statusCode).json({
          error: result.error,
          code: result.code,
        });
      }

      return res.json({
        answer: result.answer,
        authorizedScopes: result.authorizedScopes,
      });
    }
  );

  return app;
}

async function startServer() {
  const PORT = 3000;
  const { store, authAdapter } = createFirebaseAdminRuntime();
  const app = createApp({ store, authAdapter });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AppCekIDH server listening on http://localhost:${PORT}`);
  });
}

// Only start HTTP listener when executed as the entrypoint (never when imported by tests)
const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectExecution) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err instanceof Error ? err.message : 'unknown_error');
    process.exit(1);
  });
}
