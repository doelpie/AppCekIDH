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
  normalizeRequestedGeminiScopes,
  type GeminiHistoryMessage,
  type GeminiServiceOptions,
} from './server/geminiService';
import {
  UserTokenFirestoreRestStore,
  verifyFirebaseTokenWithoutIam,
  type GeminiDatasetStore,
} from './server/firestoreRestAdapter';
import { canPerformAction } from './src/utils/rbac';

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
  useUserTokenRestForGemini?: boolean;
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
   * - Verifies active Firebase ID token + active membership + ask_gemini RBAC
   * - Rejects client-supplied totals / arbitrary context payloads
   * - Derives authoritative, PII-redacted aggregates server-side from committed datasets for authorized scopes only
   */
  const geminiAuthMiddlewares = options.useUserTokenRestForGemini
    ? [
        async (req: express.Request, res: express.Response, next: express.NextFunction) => {
          const authHeader = String(req.headers.authorization || '').trim();
          const match = /^Bearer\s+(.+)$/i.exec(authHeader);
          const idToken = match ? match[1].trim() : '';
          if (!idToken) {
            return res.status(401).json({
              error: 'Autentikasi diperlukan. Silakan login terlebih dahulu.',
              code: 'unauthenticated',
            });
          }
          try {
            const decoded = await verifyFirebaseTokenWithoutIam(idToken);
            if (!decoded.uid || decoded.isAnonymous || decoded.disabled) {
              return res.status(401).json({
                error: 'Identitas tidak valid atau anonim tidak diizinkan.',
                code: 'invalid_identity',
              });
            }
            const restStore = new UserTokenFirestoreRestStore(idToken);
            const membership = await restStore.getMembership(decoded.uid);
            if (!membership || !membership.isActive) {
              return res.status(403).json({
                error: 'Akses ditolak. Akun Anda tidak aktif atau belum terdaftar.',
                code: 'membership_inactive_or_missing',
              });
            }
            if (!canPerformAction(membership, 'ask_gemini')) {
              return res.status(403).json({
                error: 'Anda tidak memiliki izin untuk menggunakan Asisten AI Gemini.',
                code: 'forbidden',
              });
            }
            req.principal = {
              uid: membership.uid,
              role: membership.role,
              allowedMenus: membership.allowedMenus,
              isActive: membership.isActive,
              username: membership.username,
              fullName: membership.fullName,
              email: membership.email,
              membership,
            };
            res.locals.userRestStore = restStore;
            return next();
          } catch {
            return res.status(401).json({
              error: 'Token sesi tidak valid atau kedaluwarsa. Silakan login kembali.',
              code: 'token_invalid',
            });
          }
        },
      ]
    : [
        requireActiveMembership(options.store, options.authAdapter),
        requireRbacAction('ask_gemini'),
      ];

  app.post('/api/gemini/report', ...geminiAuthMiddlewares, async (req, res) => {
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

    const requestedScopes = normalizeRequestedGeminiScopes(req.body?.requestedScopes);

    const clientAbort = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) {
        clientAbort.abort();
      }
    });

    try {
      const activeGeminiService = res.locals.userRestStore
        ? new GeminiReportingService(res.locals.userRestStore as GeminiDatasetStore, options.geminiOptions)
        : geminiService;

      const result = await activeGeminiService.handleReportRequest({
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
    } catch (err) {
      const safeName = err instanceof Error ? err.name : 'UnknownError';
      console.error('[AppCekIDH] Unhandled Express /api/gemini/report error:', safeName);
      return res.status(500).json({
        error: 'Terjadi kesalahan internal saat memproses laporan Gemini. Silakan coba lagi sebentar.',
        code: 'internal_server_error',
      });
    }
  });

  return app;
}

async function startServer() {
  const PORT = 3000;
  const { store, authAdapter } = createFirebaseAdminRuntime();
  const app = createApp({ store, authAdapter, useUserTokenRestForGemini: true });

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
