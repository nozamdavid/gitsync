import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AuthStatusResponse, AuthUser, ProfileCredentials } from '../../shared/types.js';
import type { Db } from '../db.js';
import { loginAtprotoWithPassword, resolveAtprotoAccount } from '../providers/tangled.js';
import type { AtprotoOAuthManager } from '../auth/atproto-oauth.js';
import {
  clearSessionCookie,
  resolveSessionUser,
  SESSION_COOKIE_NAME,
  setSessionCookie,
} from '../auth/middleware.js';

interface EnsureTangledProfileOptions {
  authMethod: 'atproto_oauth' | 'atproto_password';
  appPassword?: string;
  accessJwt?: string;
  refreshJwt?: string;
}

/**
 * Automatically link or provision a Tangled profile for the signed-in ATProto user.
 * If the user already has a Tangled profile matching their DID (e.g. migrated from
 * single-user mode), update it in place so existing sync rules keep working untouched.
 */
export function ensureUserTangledProfile(
  db: Db,
  user: AuthUser,
  options: EnsureTangledProfileOptions
): void {
  const existingProfiles = db.listProfiles(user.id);
  const existing = existingProfiles.find(
    (p) =>
      p.provider === 'tangled' &&
      ((p.did && p.did === user.did) ||
        p.username.trim().toLowerCase() === user.handle.trim().toLowerCase())
  );

  const nowIso = new Date().toISOString();

  if (existing) {
    const full = db.getProfileWithCredentials(existing.id, user.id);
    const currentCreds = full?.credentials ?? {};
    let credsPatch: Partial<ProfileCredentials> | undefined;

    if (options.authMethod === 'atproto_oauth') {
      credsPatch = {
        authSource: 'atproto-oauth',
        did: user.did,
        ...(user.pdsUrl ? { pdsUrl: user.pdsUrl } : {}),
        // Clear stale tg-cli / jwt tokens so OAuth DPoP session is used authoritatively
        tgAccount: '',
        accessJwt: '',
        refreshJwt: '',
      };
    } else if (options.appPassword) {
      // Preserve an active OAuth or tg-cli session if already working, otherwise store App Password credentials
      if (currentCreds.authSource !== 'atproto-oauth' && currentCreds.authSource !== 'tg-cli') {
        credsPatch = {
          token: options.appPassword,
          ...(options.accessJwt ? { accessJwt: options.accessJwt } : {}),
          ...(options.refreshJwt ? { refreshJwt: options.refreshJwt } : {}),
          did: user.did,
          ...(user.pdsUrl ? { pdsUrl: user.pdsUrl } : {}),
        };
      }
    }

    db.updateProfile(
      existing.id,
      {
        username: user.handle,
        did: user.did,
        ...(user.avatarUrl ? { avatarUrl: user.avatarUrl } : {}),
        readOnly: false,
        lastVerifiedAt: nowIso,
        lastError: null,
      },
      credsPatch,
      user.id
    );
    return;
  }

  const credentials: ProfileCredentials =
    options.authMethod === 'atproto_oauth'
      ? {
          authSource: 'atproto-oauth',
          did: user.did,
          ...(user.pdsUrl ? { pdsUrl: user.pdsUrl } : {}),
        }
      : {
          token: options.appPassword,
          ...(options.accessJwt ? { accessJwt: options.accessJwt } : {}),
          ...(options.refreshJwt ? { refreshJwt: options.refreshJwt } : {}),
          did: user.did,
          ...(user.pdsUrl ? { pdsUrl: user.pdsUrl } : {}),
        };

  const created = db.createProfile(
    {
      name: `Tangled (${user.handle})`,
      provider: 'tangled',
      username: user.handle,
      knotUrl: 'https://knot1.tangled.sh',
      transport: 'https',
      readOnly: false,
    },
    credentials,
    user.id
  );

  db.updateProfile(
    created.id,
    {
      did: user.did,
      avatarUrl: user.avatarUrl ?? null,
      lastVerifiedAt: nowIso,
      lastError: null,
    },
    undefined,
    user.id
  );
}

export function createAuthRouter(db: Db, oauth: AtprotoOAuthManager): Hono {
  const app = new Hono();

  // Public ATProto OAuth client metadata document & JWKS (for confidential private_key_jwt)
  app.get('/oauth/client-metadata.json', (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    return c.json(oauth.config.clientMetadata);
  });

  app.get('/oauth/jwks.json', async (c) => {
    c.header('Cache-Control', 'public, max-age=300');
    const jwks = await oauth.getJwks();
    return c.json(jwks);
  });

  app.get('/api/auth/me', (c) => {
    const user = resolveSessionUser(db, c);
    const body: AuthStatusResponse = {
      authenticated: Boolean(user),
      user,
      oauthMode: oauth.config.mode,
      oauthCallbackUrl: oauth.config.callbackUrl,
    };
    return c.json(body);
  });

  app.post('/api/auth/atproto/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { handle?: string };
    const handle = body.handle?.trim();
    if (!handle) {
      return c.json({ error: 'Enter your ATProto handle (e.g. alice.bsky.social) or DID.' }, 400);
    }
    try {
      const { url } = await oauth.authorize(handle);
      return c.json({
        url,
        oauthMode: oauth.config.mode,
        callbackUrl: oauth.config.callbackUrl,
      });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'Failed to start ATProto OAuth sign-in.',
        },
        400
      );
    }
  });

  app.get('/api/auth/atproto/callback', async (c) => {
    const url = new URL(c.req.url);
    const params = url.searchParams;

    if (params.get('error')) {
      const desc = params.get('error_description') || params.get('error') || 'OAuth authorization failed';
      return c.redirect(`/?auth_error=${encodeURIComponent(desc)}`);
    }

    try {
      const { did, pdsUrl } = await oauth.callback(params);
      const account = await resolveAtprotoAccount(did, pdsUrl).catch(() => ({
        did,
        handle: did,
        pdsUrl: pdsUrl ?? '',
        avatarUrl: undefined,
      }));

      const ownerDid = process.env.GITSYNC_OWNER_DID?.trim();
      const user = db.upsertUser({
        did: account.did,
        handle: account.handle,
        avatarUrl: account.avatarUrl,
        pdsUrl: account.pdsUrl || pdsUrl,
        isAdmin: ownerDid && ownerDid === account.did ? true : undefined,
        authMethod: 'atproto_oauth',
      });

      if (user.isAdmin) {
        db.claimLegacyOwnerData(user.id);
      }

      ensureUserTangledProfile(db, user, { authMethod: 'atproto_oauth' });

      const { sessionId, expiresAt } = db.createUserSession(user.id);
      setSessionCookie(c, sessionId, expiresAt);
      return c.redirect('/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'ATProto OAuth callback failed';
      return c.redirect(`/?auth_error=${encodeURIComponent(msg)}`);
    }
  });

  app.post('/api/auth/atproto/password', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      handle?: string;
      password?: string;
      pdsUrl?: string;
    };
    const handle = body.handle?.trim();
    const password = body.password?.trim();
    if (!handle || !password) {
      return c.json({ error: 'ATProto handle (or DID) and App Password are required.' }, 400);
    }

    try {
      const login = await loginAtprotoWithPassword(handle, password, body.pdsUrl?.trim() || undefined);
      const ownerDid = process.env.GITSYNC_OWNER_DID?.trim();
      const user = db.upsertUser({
        did: login.did,
        handle: login.handle,
        avatarUrl: login.avatarUrl,
        pdsUrl: login.pdsUrl,
        isAdmin: ownerDid && ownerDid === login.did ? true : undefined,
        authMethod: 'atproto_password',
      });

      if (user.isAdmin) {
        db.claimLegacyOwnerData(user.id);
      }

      ensureUserTangledProfile(db, user, {
        authMethod: 'atproto_password',
        appPassword: password,
        accessJwt: login.accessJwt,
        refreshJwt: login.refreshJwt,
      });

      const { sessionId, expiresAt } = db.createUserSession(user.id);
      setSessionCookie(c, sessionId, expiresAt);

      return c.json({
        authenticated: true,
        user,
        oauthMode: oauth.config.mode,
        oauthCallbackUrl: oauth.config.callbackUrl,
      });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : 'ATProto sign-in failed. Check your handle and App Password.',
        },
        401
      );
    }
  });

  app.post('/api/auth/logout', (c) => {
    const sessionId = getCookie(c, SESSION_COOKIE_NAME);
    if (sessionId) {
      db.deleteUserSession(sessionId);
    }
    clearSessionCookie(c);
    return c.json({ ok: true });
  });

  return app;
}
