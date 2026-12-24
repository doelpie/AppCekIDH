import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  UserTokenFirestoreRestStore,
  verifyFirebaseTokenWithoutIam,
} from '../../server/firestoreRestAdapter';
import {
  GeminiReportingService,
  type GeminiHistoryMessage,
} from '../../server/geminiService';
import { canPerformAction, type GeminiDataScope } from '../../src/utils/rbac';

interface VercelRequest extends IncomingMessage {
  body?: Record<string, unknown>;
}

interface VercelResponse extends ServerResponse {
  status: (code: number) => VercelResponse;
  json: (payload: unknown) => void;
}

function sendJson(res: VercelResponse, statusCode: number, payload: unknown) {
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(statusCode).json(payload);
    return;
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: VercelRequest): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Metode tidak diizinkan.' });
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

  const validScopes: GeminiDataScope[] = ['transaksi', 'retur', 'closing'];
  const requestedScopes = Array.isArray(body.requestedScopes)
    ? (body.requestedScopes as unknown[]).filter(
        (s): s is GeminiDataScope =>
          typeof s === 'string' && validScopes.includes(s as GeminiDataScope)
      )
    : undefined;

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
}
