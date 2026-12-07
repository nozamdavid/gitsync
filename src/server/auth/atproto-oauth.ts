import {
  atprotoLoopbackClientMetadata,
  buildAtprotoLoopbackClientId,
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

const DEFAULT_SCOPE = 'atproto transition:generic';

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
    (options?.scope ?? process.env.ATPROTO_OAUTH_SCOPE ?? DEFAULT_SCOPE).trim() || DEFAULT_SCOPE;

  // Default to native loopback mode unless an HTTPS PUBLIC_URL is configured and mode isn't forced to native.
  const canUseWeb = isHttpsUrl(publicUrl);
  const mode: 'native' | 'web' =
    rawMode === 'web' && canUseWeb
      ? 'web'
      : rawMode === 'native' || !canUseWeb
        ? 'native'
        : 'web';

  if (mode === 'web' && isHttpsUrl(publicUrl)) {
    const callbackUrl: `https://${string}` = `${publicUrl}/api/auth/atproto/callback`;
    const clientMetadata: AtprotoClientMetadata = {
      client_id: `${publicUrl}/oauth/client-metadata.json`,
      client_name: 'GitSync',
      client_uri: publicUrl,
      redirect_uris: [callbackUrl],
      scope,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      application_type: 'web',
      token_endpoint_auth_method: 'none',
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
      clientPromise = Promise.resolve(
        new NodeOAuthClient({
          clientMetadata: config.clientMetadata,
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
        })
      );
    }
    return clientPromise;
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
    authorize,
    callback,
    fetchPds,
    hasSession,
    revokeSession,
  };
}
