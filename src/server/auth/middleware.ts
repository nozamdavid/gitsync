import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { AuthUser } from '../../shared/types.js';
import type { Db } from '../db.js';

export const SESSION_COOKIE_NAME = 'gitsync_session';

export interface AppEnv {
  Variables: {
    user: AuthUser;
  };
}

export function isSecureRequest(c: Context): boolean {
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  try {
    if (new URL(c.req.url).protocol === 'https:') return true;
  } catch {
    // ignore
  }
  const publicUrl = process.env.PUBLIC_URL?.trim();
  if (publicUrl?.startsWith('https://')) {
    const host = c.req.header('x-forwarded-host') || c.req.header('host') || '';
    try {
      if (host && new URL(publicUrl).host === host) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

export function setSessionCookie(c: Context, sessionId: string, expiresAt: string): void {
  const maxAge = Math.max(60, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000));
  setCookie(c, SESSION_COOKIE_NAME, sessionId, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: isSecureRequest(c),
    path: '/',
    maxAge,
  });
}

export function clearSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
}

export function resolveSessionUser(db: Db, c: Context): AuthUser | null {
  const sessionId = getCookie(c, SESSION_COOKIE_NAME);
  if (!sessionId) return null;
  return db.getUserBySessionId(sessionId);
}

export function getRequestUser(c: Context<AppEnv>): AuthUser {
  return c.get('user');
}

export function requireAuth(db: Db): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = resolveSessionUser(db, c);
    if (!user) {
      return c.json({ error: 'Authentication required. Sign in with ATProto to continue.' }, 401);
    }
    c.set('user', user);
    await next();
  };
}
