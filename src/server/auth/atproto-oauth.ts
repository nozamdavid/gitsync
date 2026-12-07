import {
  atprotoLoopbackClientMetadata,
  buildAtprotoLoopbackClientId,
  JoseKey,
  NodeOAuthClient,
  type NodeOAuthClientOptions,
  type NodeSavedSession,
  type NodeSavedState,
  type RuntimeLock,
} from '@atproto/oauth-client-node';
import type { Db } from '../db.js';

export type AtprotoClientMetadata = NodeOAuthClientOptions['clientMetadata'];

export interface AtprotoOAuthConfig {
  mode: 'native' | 'web';
  callbackUrl: string;
  scope: string;
  clientMetadata: AtprotoClientMetadata;
}

export interface AtprotoOAuthManager {
  readonly config: AtprotoOAuthConfig;
  getClient(): Promise<NodeOAuthClient>;
  getJwks(): Promise<{ keys: Record<string, unknown>[] }>;
  authorize(handleOrDid: string): Promise<{ url: string }>;
  callback(params: URLSearchParams): Promise<{
    did: string;
    pdsUrl?: string;
    scope?: string;
  }>;
  fetchPds(did: string, path: string, init?: RequestInit): Promise<Response>;
  hasSession(did: string): Promise<boolean>;
  revokeSession(did: string): Promise<void>;
}

/**
 * Granular ATProto OAuth scopes covering only what GitSync actually needs:
 * - `atproto`: base identity & DID verification
 * - `repo:org.tangled.repo.declaration`: publish Tangled repo declarations on PDS
 * - `repo:org.tangled.key.sshKey`: register SSH public keys on PDS
 * - `rpc:org.tangled.repo.createRepo?aud=*`: mint service-auth JWTs to create repos on any Knot
 * - `rpc:org.tangled.git.receivePack?aud=*`: mint service-auth JWTs for HTTPS git pushes to any Knot
 * - `rpc:org.tangled.git.setDefaultBranch?aud=*`: mint service-auth JWTs to update default branch on any Knot
 */
export const DEFAULT_ATPROTO_OAUTH_SCOPE = [
  'atproto',
  'repo:org.tangled.repo.declaration',
  'repo:org.tangled.key.sshKey',
  'rpc:org.tangled.repo.createRepo?aud=*',
  'rpc:org.tangled.git.receivePack?aud=*',
  'rpc:org.tangled.git.setDefaultBranch?aud=*',
].join(' ');

const SYSTEM_SETTINGS_USER_ID = '__system__';
const OAUTH_JWK_SETTING_KEY = 'atproto_oauth_private_jwk';
const OAUTH_KEY_ID = 'gitsync-oauth-1';

function isHttpsUrl(url: string): url is `https://${string}` {
  return url.startsWith('https://');
}

export function resolveAtprotoOAuthConfig(options?: {
  port?: number;
  publicUrl?: string;
  mode?: string;
  scope?: string;
}): AtprotoOAuthConfig {
  const port = options?.port ?? (Number(process.env.PORT ?? 4170) || 4170);
  const publicUrl = (options?.publicUrl ?? process.env.PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  const rawMode = (options?.mode ?? process.env.ATPROTO_OAUTH_MODE ?? '').trim().toLowerCase();
  const scope =
    (options?.scope ?? process.env.ATPROTO_OAUTH_SCOPE ?? DEFAULT_ATPROTO_OAUTH_SCOPE).trim() ||
    DEFAULT_ATPROTO_OAUTH_SCOPE;

  // Use confidential web OAuth whenever an HTTPS PUBLIC_URL is configured (unless forced to native).
  const canUseWeb = isHttpsUrl(publicUrl);
  const mode: 'native' | 'web' =
    rawMode === 'web' && canUseWeb
      ? 'web'
      : rawMode === 'native' || !canUseWeb
        ? 'native'
        : 'web';

  if (mode === 'web' && isHttpsUrl(publicUrl)) {
    const callbackUrl: `https://${string}` = `${publicUrl}/api/auth/atproto/callback`;
    const jwksUri: `https://${string}` = `${publicUrl}/oauth/jwks.json`;
    const logoUri: `https://${string}` = `${publicUrl}/assets/icon.svg`;
    const clientMetadata: AtprotoClientMetadata = {
      client_id: `${publicUrl}/oauth/client-metadata.json`,
      client_name: 'GitSync',
      client_uri: publicUrl,
      logo_uri: logoUri,
      redirect_uris: [callbackUrl],
      scope,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256',
      jwks_uri: jwksUri,
      dpop_bound_access_tokens: true,
    };
    return { mode, callbackUrl, scope, clientMetadata };
  }

  const callbackUrl: `http://127.0.0.1:${string}` = `http://127.0.0.1:${port}/api/auth/atproto/callback`;
  const clientId = buildAtprotoLoopbackClientId({
    scope,
    redirect_uris: [callbackUrl],
  });
  const baseMetadata = atprotoLoopbackClientMetadata(clientId);
  const clientMetadata: AtprotoClientMetadata = {
    ...baseMetadata,
    client_name: 'GitSync',
  };

  return {
    mode: 'native',
    callbackUrl,
    scope,
    clientMetadata,
  };
}

/** Load or generate a persistent ES256 private JWK stored encrypted in SQLite. */
async function loadOrCreateClientKey(db: Db): Promise<JoseKey> {
  const envJwk = process.env.ATPROTO_OAUTH_PRIVATE_JWK?.trim();
  if (envJwk) {
    return JoseKey.fromImportable(envJwk);
  }

  const stored = db.getSetting<Record<string, unknown>>(
    OAUTH_JWK_SETTING_KEY,
    SYSTEM_SETTINGS_USER_ID
  );
  if (stored && typeof stored === 'object' && stored.kty) {
    try {
      return await JoseKey.fromImportable(stored as Parameters<typeof JoseKey.fromImportable>[0]);
    } catch {
      // Regenerate below if stored key is unreadable
    }
  }

  const generated = await JoseKey.generate(['ES256'], OAUTH_KEY_ID);
  const privateJwk = generated.privateJwk;
  if (!privateJwk) {
    throw new Error('Failed to export generated ES256 private JWK');
  }
  db.setSetting(
    OAUTH_JWK_SETTING_KEY,
    privateJwk as unknown as Record<string, unknown>,
    true,
    SYSTEM_SETTINGS_USER_ID
  );
  return generated;
}

/** Simple in-process mutex per key to avoid concurrent DPoP refresh races. */
function createInProcessLock(): RuntimeLock {
  const chains = new Map<string, Promise<unknown>>();
  return async <T>(key: string, fn: () => PromiseLike<T> | T): Promise<T> => {
    const prev = chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const combined = prev.catch(() => undefined).then(() => next);
    chains.set(key, combined);

    await prev.catch(() => undefined);
    try {
      return await fn();
    } finally {
      release();
      if (chains.get(key) === combined) {
        chains.delete(key);
      }
    }
  };
}

export function createAtprotoOAuthManager(
  db: Db,
  options?: {
    port?: number;
    publicUrl?: string;
    mode?: string;
    scope?: string;
  }
): AtprotoOAuthManager {
  const config = resolveAtprotoOAuthConfig(options);
  const requestLock = createInProcessLock();
  let clientPromise: Promise<NodeOAuthClient> | null = null;

  const getClient = (): Promise<NodeOAuthClient> => {
    if (!clientPromise) {
      clientPromise = (async () => {
        const keyset = config.mode === 'web' ? [await loadOrCreateClientKey(db)] : undefined;
        return new NodeOAuthClient({
          clientMetadata: config.clientMetadata,
          ...(keyset ? { keyset } : {}),
          requestLock,
          stateStore: {
            async get(key: string): Promise<NodeSavedState | undefined> {
              return (db.getOAuthState(key) as NodeSavedState | null) ?? undefined;
            },
            async set(key: string, value: NodeSavedState): Promise<void> {
              db.setOAuthState(key, value as unknown as Record<string, unknown>);
            },
            async del(key: string): Promise<void> {
              db.deleteOAuthState(key);
            },
          },
          sessionStore: {
            async get(sub: string): Promise<NodeSavedSession | undefined> {
              return (db.getOAuthSession(sub) as NodeSavedSession | null) ?? undefined;
            },
            async set(sub: string, value: NodeSavedSession): Promise<void> {
              db.setOAuthSession(sub, value as unknown as Record<string, unknown>);
            },
            async del(sub: string): Promise<void> {
              db.deleteOAuthSession(sub);
            },
          },
        });
      })();
    }
    return clientPromise;
  };

  const getJwks = async (): Promise<{ keys: Record<string, unknown>[] }> => {
    if (config.mode !== 'web') {
      return { keys: [] };
    }
    const client = await getClient();
    const jwks = client.jwks;
    return {
      keys: (jwks?.keys ?? []) as unknown as Record<string, unknown>[],
    };
  };

  const authorize = async (handleOrDid: string): Promise<{ url: string }> => {
    const input = handleOrDid.trim().replace(/^@+/, '');
    if (!input) {
      throw new Error('Enter your ATProto handle (e.g. alice.bsky.social or your domain) or DID.');
    }
    const client = await getClient();
    const url = await client.authorize(input, {
      scope: config.scope,
    });
    return { url: url.toString() };
  };

  const callback = async (
    params: URLSearchParams
  ): Promise<{ did: string; pdsUrl?: string; scope?: string }> => {
    const client = await getClient();
    const { session } = await client.callback(params);
    const tokenInfo = await session.getTokenInfo(false).catch(() => null);
    const pdsUrl =
      typeof tokenInfo?.aud === 'string' && tokenInfo.aud.startsWith('http')
        ? tokenInfo.aud.replace(/\/+$/, '')
        : undefined;
    return {
      did: session.did,
      pdsUrl,
      scope: tokenInfo?.scope,
    };
  };

  const fetchPds = async (did: string, path: string, init?: RequestInit): Promise<Response> => {
    const client = await getClient();
    const session = await client.restore(did);
    return session.fetchHandler(path, init);
  };

  const hasSession = async (did: string): Promise<boolean> => {
    const stored = db.getOAuthSession(did);
    if (!stored) return false;
    try {
      const client = await getClient();
      await client.restore(did);
      return true;
    } catch {
      return false;
    }
  };

  const revokeSession = async (did: string): Promise<void> => {
    try {
      const client = await getClient();
      await client.revoke(did);
    } catch {
      db.deleteOAuthSession(did);
    }
  };

  return {
    config,
    getClient,
    getJwks,
    authorize,
    callback,
    fetchPds,
    hasSession,
    revokeSession,
  };
}
