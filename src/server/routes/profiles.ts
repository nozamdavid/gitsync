import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import type { CreateProfileInput, ProfileCredentials, UpdateProfileInput } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import type { Db } from '../db.js';
import {
  detectGhCli,
  getGhCliToken,
  pollGitHubDeviceFlow,
  startGitHubDeviceFlow,
} from '../providers/github.js';
import { getProvider } from '../providers/index.js';
import {
  detectTgCli,
  getTgCliSession,
  listTangledSshKeys,
  probeTangledKnot,
  registerTangledSshKey,
} from '../providers/tangled.js';

export function createProfilesRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/profiles', (c) => {
    const user = getRequestUser(c);
    return c.json({ profiles: db.listProfiles(user.id) });
  });

  app.post('/profiles', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as CreateProfileInput & { skipVerify?: boolean };
    if (!body.name?.trim() || !body.provider) {
      return c.json({ error: 'Profile name and provider are required.' }, 400);
    }

    if (body.sshKeyPath?.trim() && !user.isAdmin) {
      return c.json(
        { error: 'Using local server SSH key paths is restricted to the server admin.' },
        403
      );
    }

    const readOnly = Boolean(body.readOnly || (!body.token && body.transport !== 'ssh'));
    const credentials: ProfileCredentials = body.token ? { token: body.token.trim() } : {};
    const provider = getProvider(body.provider);

    let verifiedUsername = body.username?.trim() ?? '';
    let verifiedDid: string | undefined;
    let verifiedAvatar: string | undefined;
    let verifiedAt: string | undefined;
    let lastError: string | undefined;

    if (!body.skipVerify) {
      try {
        const check = await provider.verifyAuth(
          {
            username: verifiedUsername,
            baseUrl: body.baseUrl?.trim() || undefined,
            knotUrl: body.knotUrl?.trim() || undefined,
            readOnly,
          },
          credentials
        );
        if (!check.valid) {
          return c.json({ error: check.error || 'Authentication verification failed.' }, 400);
        }
        verifiedUsername = check.username || verifiedUsername;
        verifiedDid = check.did;
        verifiedAvatar = check.avatarUrl;
        verifiedAt = new Date().toISOString();
        if (check.updatedCredentials) {
          Object.assign(credentials, check.updatedCredentials);
        }
        if (check.pdsUrl) {
          credentials.pdsUrl = check.pdsUrl;
        }
        if (check.did) {
          credentials.did = check.did;
        }
      } catch (err) {
        return c.json(
          { error: err instanceof Error ? err.message : 'Failed to verify credentials.' },
          400
        );
      }
    }

    const created = db.createProfile(
      {
        name: body.name.trim(),
        provider: body.provider,
        username: verifiedUsername,
        baseUrl: body.baseUrl?.trim() || undefined,
        knotUrl:
          body.provider === 'tangled'
            ? body.knotUrl?.trim() || 'https://knot1.tangled.sh'
            : body.knotUrl?.trim() || undefined,
        transport: body.transport ?? 'https',
        sshKeyPath: user.isAdmin ? body.sshKeyPath?.trim() || undefined : undefined,
        readOnly,
      },
      credentials,
      user.id
    );

    const updated =
      db.updateProfile(
        created.id,
        {
          did: verifiedDid ?? null,
          avatarUrl: verifiedAvatar ?? null,
          lastVerifiedAt: verifiedAt ?? null,
          lastError: lastError ?? null,
        },
        undefined,
        user.id
      ) ?? created;

    return c.json({ profile: updated }, 201);
  });

  app.patch('/profiles/:id', async (c) => {
    const user = getRequestUser(c);
    const id = c.req.param('id');
    const existing = db.getProfileWithCredentials(id, user.id);
    if (!existing) {
      return c.json({ error: 'Profile not found.' }, 404);
    }

    const body = (await c.req.json()) as UpdateProfileInput;
    if (body.sshKeyPath !== undefined && body.sshKeyPath.trim() && !user.isAdmin) {
      return c.json(
        { error: 'Using local server SSH key paths is restricted to the server admin.' },
        403
      );
    }

    const credsPatch: Partial<ProfileCredentials> | undefined =
      body.token !== undefined
        ? {
            token: body.token.trim(),
            accessJwt: '',
            refreshJwt: '',
          }
        : undefined;

    const updated = db.updateProfile(
      id,
      {
        name: body.name?.trim(),
        username: body.username?.trim(),
        baseUrl: body.baseUrl !== undefined ? body.baseUrl.trim() || undefined : undefined,
        knotUrl: body.knotUrl !== undefined ? body.knotUrl.trim() || undefined : undefined,
        transport: body.transport,
        sshKeyPath:
          body.sshKeyPath !== undefined
            ? user.isAdmin
              ? body.sshKeyPath.trim() || undefined
              : undefined
            : undefined,
        readOnly: body.readOnly,
      },
      credsPatch,
      user.id
    );

    return c.json({ profile: updated });
  });

  app.delete('/profiles/:id', (c) => {
    const user = getRequestUser(c);
    const id = c.req.param('id');
    const deleted = db.deleteProfile(id, user.id);
    if (!deleted) {
      return c.json({ error: 'Profile not found.' }, 404);
    }
    return c.json({ deleted: true });
  });

  app.post('/profiles/:id/verify', async (c) => {
    const user = getRequestUser(c);
    const id = c.req.param('id');
    const entry = db.getProfileWithCredentials(id, user.id);
    if (!entry) {
      return c.json({ error: 'Profile not found.' }, 404);
    }

    const provider = getProvider(entry.profile.provider);
    try {
      const check = await provider.verifyAuth(entry.profile, entry.credentials);
      if (!check.valid) {
        const updated = db.updateProfile(
          id,
          { lastError: check.error || 'Verification failed' },
          undefined,
          user.id
        );
        return c.json({ valid: false, error: check.error, profile: updated }, 400);
      }

      const credsPatch: Partial<ProfileCredentials> = {
        ...(check.updatedCredentials ?? {}),
        ...(check.pdsUrl ? { pdsUrl: check.pdsUrl } : {}),
        ...(check.did ? { did: check.did } : {}),
      };

      const updated = db.updateProfile(
        id,
        {
          username: check.username || entry.profile.username,
          did: check.did ?? entry.profile.did ?? null,
          avatarUrl: check.avatarUrl ?? entry.profile.avatarUrl ?? null,
          lastVerifiedAt: new Date().toISOString(),
          lastError: null,
        },
        Object.keys(credsPatch).length > 0 ? credsPatch : undefined,
        user.id
      );

      return c.json({ valid: true, profile: updated });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verification failed';
      const updated = db.updateProfile(id, { lastError: msg }, undefined, user.id);
      return c.json({ valid: false, error: msg, profile: updated }, 400);
    }
  });

  // --- GitHub Auth Helpers ---

  app.get('/auth/github/gh-cli', async (c) => {
    const user = getRequestUser(c);
    if (!user.isAdmin) {
      return c.json({ error: 'Host gh CLI access is restricted to the server admin.' }, 403);
    }
    const status = await detectGhCli();
    return c.json(status);
  });

  app.post('/auth/github/gh-cli/import', async (c) => {
    const user = getRequestUser(c);
    if (!user.isAdmin) {
      return c.json({ error: 'Host gh CLI import is restricted to the server admin.' }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      transport?: 'https' | 'ssh';
      sshKeyPath?: string;
    };
    try {
      const { token, username, avatarUrl } = await getGhCliToken();
      const created = db.createProfile(
        {
          name: body.name?.trim() || `GitHub (${username})`,
          provider: 'github',
          username,
          transport: body.transport ?? 'https',
          sshKeyPath: body.sshKeyPath?.trim() || undefined,
          readOnly: false,
        },
        { token },
        user.id
      );
      const updated =
        db.updateProfile(
          created.id,
          {
            avatarUrl: avatarUrl ?? null,
            lastVerifiedAt: new Date().toISOString(),
            lastError: null,
          },
          undefined,
          user.id
        ) ?? created;
      return c.json({ profile: updated }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to import token from gh CLI.' },
        400
      );
    }
  });

  app.post('/auth/github/device/start', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { clientId?: string };
    const clientId = body.clientId?.trim() || process.env.GITHUB_CLIENT_ID?.trim();
    if (!clientId) {
      return c.json(
        { error: 'GitHub OAuth App Client ID is required (or set GITHUB_CLIENT_ID env var).' },
        400
      );
    }
    try {
      const result = await startGitHubDeviceFlow(clientId);
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to start GitHub Device Flow.' },
        400
      );
    }
  });

  app.post('/auth/github/device/poll', async (c) => {
    const body = (await c.req.json()) as { clientId?: string; deviceCode?: string };
    const clientId = body.clientId?.trim() || process.env.GITHUB_CLIENT_ID?.trim();
    if (!clientId || !body.deviceCode) {
      return c.json({ error: 'clientId and deviceCode are required.' }, 400);
    }
    try {
      const result = await pollGitHubDeviceFlow(clientId, body.deviceCode);
      return c.json(result);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed polling GitHub Device Flow.' },
        400
      );
    }
  });

  // --- Tangled Helpers ---

  app.get('/auth/tangled/tg-cli', async (c) => {
    const user = getRequestUser(c);
    if (!user.isAdmin) {
      return c.json({ error: 'Host tg CLI access is restricted to the server admin.' }, 403);
    }
    const status = await detectTgCli();
    return c.json(status);
  });

  app.post('/auth/tangled/tg-cli/import', async (c) => {
    const user = getRequestUser(c);
    if (!user.isAdmin) {
      return c.json({ error: 'Host tg CLI import is restricted to the server admin.' }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      account?: string;
      name?: string;
      knotUrl?: string;
      transport?: 'https' | 'ssh';
      sshKeyPath?: string;
    };
    try {
      const session = await getTgCliSession(body.account?.trim() || undefined);
      const created = db.createProfile(
        {
          name: body.name?.trim() || `Tangled (${session.handle})`,
          provider: 'tangled',
          username: session.handle,
          knotUrl: body.knotUrl?.trim() || 'https://knot1.tangled.sh',
          transport: body.transport ?? 'https',
          sshKeyPath: body.sshKeyPath?.trim() || undefined,
          readOnly: false,
        },
        {
          authSource: 'tg-cli',
          tgAccount: session.did,
          accessJwt: session.accessJwt,
          did: session.did,
          pdsUrl: session.pdsUrl,
        },
        user.id
      );
      const updated =
        db.updateProfile(
          created.id,
          {
            did: session.did,
            avatarUrl: session.avatarUrl ?? null,
            lastVerifiedAt: new Date().toISOString(),
            lastError: null,
          },
          undefined,
          user.id
        ) ?? created;
      return c.json({ profile: updated }, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to import session from tg CLI.' },
        400
      );
    }
  });

  app.post('/auth/tangled/probe-knot', async (c) => {
    const body = (await c.req.json()) as { knotUrl?: string };
    const knotUrl = body.knotUrl?.trim() || 'https://knot1.tangled.sh';
    try {
      const info = await probeTangledKnot(knotUrl);
      return c.json(info);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to probe Tangled Knot server.' },
        400
      );
    }
  });

  app.get('/profiles/:id/tangled/ssh-keys', async (c) => {
    const user = getRequestUser(c);
    const entry = db.getProfileWithCredentials(c.req.param('id'), user.id);
    if (!entry || entry.profile.provider !== 'tangled') {
      return c.json({ error: 'Tangled profile not found.' }, 404);
    }
    try {
      const keys = await listTangledSshKeys(entry.profile, entry.credentials);
      return c.json({ keys });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to list Tangled SSH keys.' },
        400
      );
    }
  });

  app.post('/profiles/:id/tangled/ssh-keys', async (c) => {
    const user = getRequestUser(c);
    const entry = db.getProfileWithCredentials(c.req.param('id'), user.id);
    if (!entry || entry.profile.provider !== 'tangled') {
      return c.json({ error: 'Tangled profile not found.' }, 404);
    }
    const body = (await c.req.json()) as { name?: string; publicKey?: string };
    if (!body.name?.trim() || !body.publicKey?.trim()) {
      return c.json({ error: 'Key name and publicKey are required.' }, 400);
    }
    try {
      const result = await registerTangledSshKey(
        entry.profile,
        entry.credentials,
        body.name.trim(),
        body.publicKey.trim()
      );
      return c.json(result, 201);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to register SSH key on Tangled.' },
        400
      );
    }
  });

  // --- Local SSH Public Keys Helper (admin only; read-only metadata of ~/.ssh/*.pub) ---

  app.get('/system/ssh-keys', (c) => {
    const user = getRequestUser(c);
    if (!user.isAdmin) {
      return c.json({ error: 'Host SSH key listing is restricted to the server admin.' }, 403);
    }
    const sshDir = path.join(os.homedir(), '.ssh');
    if (!existsSync(sshDir)) {
      return c.json({ keys: [] });
    }
    try {
      const files = readdirSync(sshDir).filter((f) => f.endsWith('.pub'));
      const keys = files.map((file) => {
        const pubPath = path.join(sshDir, file);
        const privatePath = pubPath.slice(0, -4);
        const publicKey = readFileSync(pubPath, 'utf8').trim();
        return {
          name: file.slice(0, -4),
          publicKeyPath: pubPath,
          privateKeyPath: existsSync(privatePath) ? privatePath : undefined,
          publicKey,
        };
      });
      return c.json({ keys });
    } catch {
      return c.json({ keys: [] });
    }
  });

  return app;
}
