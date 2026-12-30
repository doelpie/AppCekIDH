import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  UserTokenFirestoreRestStore,
  verifyFirebaseTokenWithoutIam,
} from '../../server/firestoreRestAdapter.js';
import {
  GeminiReportingService,
  normalizeRequestedGeminiScopes,
  type GeminiHistoryMessage,
} from '../../server/geminiService.js';
import { canPerformAction } from '../../src/utils/rbac.js';

interface VercelRequest extends IncomingMessage {
  body?: unknown;
}

interface VercelResponse extends ServerResponse {
  status?: (code: number) => VercelResponse;
  json?: (payload: unknown) => void;
}

function sendJson(res: VercelResponse, statusCode: number, payload: unknown) {
  if (res.writableEnded) return;
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    const withStatus = res.status(statusCode);
    if (typeof withStatus?.json === 'function') {
      withStatus.json(payload);
      return;
    }
    res.json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: VercelRequest): Promise<Record<string, unknown>> {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body as Record<string, unknown>;
    }
    if (typeof req.body === 'string' && req.body.trim()) {
      try {
        const parsed = JSON.parse(req.body);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
    if (Buffer.isBuffer(req.body) && req.body.length > 0) {
      try {
        const parsed = JSON.parse(req.body.toString('utf8'));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
  }

  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  try {
    if (req.method !== 'POST') {
      return sendJson(res, 405, { error: 'Metode tidak diizinkan.', code: 'method_not_allowed' });
    }

    const authHeader = String(req.headers.authorization || '').trim();
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    const idToken = match ? match[1].trim() : '';
    if (!idToken) {
      return sendJson(res, 401, {
        error: 'Autentikasi diperlukan. Silakan login terlebih dahulu.',
        code: 'unauthenticated',
      });
    }

    let uid = '';
    try {
      const decoded = await verifyFirebaseTokenWithoutIam(idToken);
      if (!decoded.uid || decoded.isAnonymous || decoded.disabled) {
        return sendJson(res, 401, {
          error: 'Identitas tidak valid atau anonim tidak diizinkan.',
          code: 'invalid_identity',
        });
      }
      uid = decoded.uid;
    } catch {
      return sendJson(res, 401, {
        error: 'Token sesi tidak valid atau kedaluwarsa. Silakan login kembali.',
        code: 'token_invalid',
      });
    }

    const store = new UserTokenFirestoreRestStore(idToken);
    let membership;
    try {
      membership = await store.getMembership(uid);
    } catch {
      return sendJson(res, 403, {
        error: 'Gagal memverifikasi keanggotaan aktif pada database cekorderidhlookup.',
        code: 'membership_check_failed',
      });
    }

    if (!membership || !membership.isActive) {
      return sendJson(res, 403, {
        error: 'Akses ditolak. Akun Anda tidak aktif atau belum terdaftar.',
        code: 'membership_inactive_or_missing',
      });
    }

    if (!canPerformAction(membership, 'ask_gemini')) {
      return sendJson(res, 403, {
        error: 'Anda tidak memiliki izin untuk menggunakan Asisten AI Gemini.',
        code: 'forbidden',
      });
    }

    const body = await readJsonBody(req);
    if (body.context !== undefined || body.totals !== undefined) {
      return sendJson(res, 400, {
        error:
          'Klien tidak diperbolehkan mengirim ringkasan atau total data mentah. Server menghitung agregat resmi secara otomatis.',
        code: 'client_context_rejected',
      });
    }

    const rawQuestion = typeof body.question === 'string' ? body.question.trim() : '';
    if (!rawQuestion) {
      return sendJson(res, 400, {
        error: 'Pertanyaan tidak boleh kosong.',
        code: 'empty_question',
      });
    }
    if (rawQuestion.length > 2000) {
      return sendJson(res, 400, {
        error: 'Pertanyaan terlalu panjang (maksimal 2.000 karakter).',
        code: 'question_too_long',
      });
    }

    const rawHistory = Array.isArray(body.history) ? body.history : [];
    const history: GeminiHistoryMessage[] = rawHistory
      .slice(-10)
      .filter(
        (item: unknown): item is { role: string; text: string } =>
          Boolean(item) &&
          typeof (item as { text?: unknown }).text === 'string' &&
          ((item as { role?: unknown }).role === 'user' ||
            (item as { role?: unknown }).role === 'assistant')
      )
      .map((item) => ({
        role: item.role === 'assistant' ? 'assistant' : 'user',
        text: item.text,
      }));

    const requestedScopes = normalizeRequestedGeminiScopes(body.requestedScopes);

    const forwardedFor = String(req.headers['x-forwarded-for'] || '');
    const clientIp = forwardedFor.split(',')[0]?.trim() || req.socket?.remoteAddress || 'unknown';

    const geminiService = new GeminiReportingService(store);
    const result = await geminiService.handleReportRequest({
      principal: {
        uid: membership.uid,
        role: membership.role,
        allowedMenus: membership.allowedMenus,
        isActive: membership.isActive,
      },
      clientIp,
      question: rawQuestion,
      history,
      requestedScopes,
    });

    if (!result.ok) {
      if (result.retryAfterSec) {
        res.setHeader('Retry-After', String(result.retryAfterSec));
      }
      return sendJson(res, result.statusCode, {
        error: result.error,
        code: result.code,
      });
    }

    return sendJson(res, 200, {
      answer: result.answer,
      authorizedScopes: result.authorizedScopes,
    });
  } catch (err) {
    const safeName = err instanceof Error ? err.name : 'UnknownError';
    console.error('[AppCekIDH] Unhandled /api/gemini/report error:', safeName);
    return sendJson(res, 500, {
      error: 'Terjadi kesalahan internal saat memproses laporan Gemini. Silakan coba lagi sebentar.',
      code: 'internal_server_error',
    });
  }
}
