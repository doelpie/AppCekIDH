import type { NextFunction, Request, Response } from 'express';
import type { AppUserRecord, MenuPermissionKey } from '../src/types';
import {
  canPerformAction,
  type AuthorizationSubject,
  type RbacAction,
} from '../src/utils/rbac.js';
import type { AppServerStore, ServerAuthAdapter } from './store';

export interface AuthenticatedPrincipal extends AuthorizationSubject {
  username: string;
  fullName: string;
  email: string;
  membership: AppUserRecord;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: AuthenticatedPrincipal;
      verifiedUid?: string;
      verifiedEmail?: string;
      verifiedEmailVerified?: boolean;
      verifiedSignInProvider?: string;
    }
  }
}

export class SlidingWindowLimiter {
  private buckets = new Map<string, number[]>();

  public check(key: string, maxRequests: number, windowMs: number, now = Date.now()): {
    allowed: boolean;
    retryAfterSec: number;
  } {
    const cutoff = now - windowMs;
    const list = (this.buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (list.length >= maxRequests) {
      const oldest = list[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      this.buckets.set(key, list);
      return { allowed: false, retryAfterSec };
    }
    list.push(now);
    this.buckets.set(key, list);
    return { allowed: true, retryAfterSec: 0 };
  }

  public reset(): void {
    this.buckets.clear();
  }
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1].trim() : null;
}

/**
 * Verifies a Firebase ID token ONLY (used by initial enrollment endpoint before membership exists).
 * Always checks revocation (`checkRevoked: true`) and rejects anonymous providers.
 */
export function requireVerifiedTokenOnly(authAdapter: ServerAuthAdapter) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Autentikasi diperlukan. Silakan login terlebih dahulu.',
        code: 'unauthenticated',
      });
    }

    try {
      const decoded = await authAdapter.verifyIdToken(token, true);
      if (!decoded.uid || decoded.isAnonymous || decoded.disabled) {
        return res.status(401).json({
          error: 'Sesi akun tidak valid atau telah dicabut. Silakan login ulang.',
          code: 'invalid_identity',
        });
      }
      req.verifiedUid = decoded.uid;
      req.verifiedEmail = decoded.email || '';
      req.verifiedEmailVerified = Boolean(decoded.emailVerified);
      req.verifiedSignInProvider = decoded.signInProvider || '';
      return next();
    } catch {
      return res.status(401).json({
        error: 'Token sesi tidak valid, kedaluwarsa, atau telah dicabut.',
        code: 'token_invalid_or_revoked',
      });
    }
  };
}

/**
 * Verifies Firebase ID token (revocation-checked, non-anonymous) AND loads live active
 * membership from server store. Denies unknown, disabled, stale, or revoked identities.
 */
export function requireActiveMembership(store: AppServerStore, authAdapter: ServerAuthAdapter) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Autentikasi diperlukan. Silakan login terlebih dahulu.',
        code: 'unauthenticated',
      });
    }

    try {
      const decoded = await authAdapter.verifyIdToken(token, true);
      if (!decoded.uid || decoded.isAnonymous || decoded.disabled) {
        return res.status(401).json({
          error: 'Identitas tidak valid atau anonim tidak diizinkan.',
          code: 'invalid_identity',
        });
      }

      const membership = await store.getMembership(decoded.uid);
      if (!membership || !membership.isActive) {
        return res.status(403).json({
          error: 'Akses ditolak. Akun Anda tidak terdaftar atau sedang dinonaktifkan.',
          code: 'membership_inactive_or_missing',
        });
      }

      req.verifiedUid = decoded.uid;
      req.verifiedEmail = decoded.email || membership.email;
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
      return next();
    } catch {
      return res.status(401).json({
        error: 'Token sesi tidak valid, kedaluwarsa, atau telah dicabut.',
        code: 'token_invalid_or_revoked',
      });
    }
  };
}

export function requireRbacAction(
  action: RbacAction,
  options?: { targetMenu?: MenuPermissionKey }
) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.principal) {
      return res.status(401).json({
        error: 'Autentikasi diperlukan.',
        code: 'unauthenticated',
      });
    }
    if (!canPerformAction(req.principal, action, options)) {
      return res.status(403).json({
        error: 'Anda tidak memiliki izin untuk melakukan tindakan ini.',
        code: 'forbidden',
      });
    }
    return next();
  };
}
