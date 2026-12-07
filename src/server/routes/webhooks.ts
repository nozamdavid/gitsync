import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import type { WebhookConfig, WebhookConfigInput } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import { DEFAULT_USER_ID, type Db } from '../db.js';
import { notifySyncRun } from '../notifications/telegram.js';
import { isRuleRunning, runSyncRule } from '../sync-engine.js';

const WEBHOOK_SETTINGS_KEY = 'webhook_config';

interface StoredWebhookConfig {
  enabled: boolean;
  secret?: string;
  lastTriggeredAt?: string;
  lastRepoSlug?: string;
}

function readWebhookConfig(db: Db, userId = DEFAULT_USER_ID): StoredWebhookConfig {
  return db.getSetting<StoredWebhookConfig>(WEBHOOK_SETTINGS_KEY, userId) ?? { enabled: false };
}

function toPublicWebhookConfig(stored: StoredWebhookConfig): WebhookConfig {
  return {
    enabled: stored.enabled,
    hasSecret: Boolean(stored.secret),
    lastTriggeredAt: stored.lastTriggeredAt,
    lastRepoSlug: stored.lastRepoSlug,
  };
}

export function verifyWebhookSignature(
  rawBody: string,
  secret: string,
  headers: {
    githubSig?: string | null;
    gitlabToken?: string | null;
    gitsyncToken?: string | null;
  }
): boolean {
  if (headers.githubSig) {
    const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const a = Buffer.from(headers.githubSig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  const directToken = headers.gitlabToken || headers.gitsyncToken;
  if (directToken) {
    const a = Buffer.from(directToken);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  }
  return false;
}

export function extractWebhookRepoSlug(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as Record<string, unknown>;

  // GitHub & Gitea/Forgejo: { repository: { name: "repo" } }
  const repo = obj.repository;
  if (repo && typeof repo === 'object' && typeof (repo as { name?: unknown }).name === 'string') {
    return (repo as { name: string }).name.trim().toLowerCase();
  }

  // GitLab: { project: { path: "repo", name: "Repo" } }
  const project = obj.project;
  if (project && typeof project === 'object') {
    const p = project as { path?: unknown; name?: unknown };
    if (typeof p.path === 'string' && p.path.trim()) return p.path.trim().toLowerCase();
    if (typeof p.name === 'string' && p.name.trim()) return p.name.trim().toLowerCase();
  }

  // Tangled / generic custom webhook: { repoSlug: "repo" } or { repo: { slug: "repo" } }
  if (typeof obj.repoSlug === 'string' && obj.repoSlug.trim()) {
    return obj.repoSlug.trim().toLowerCase();
  }
  if (
    obj.repo &&
    typeof obj.repo === 'object' &&
    typeof (obj.repo as { slug?: unknown }).slug === 'string'
  ) {
    return (obj.repo as { slug: string }).slug.trim().toLowerCase();
  }

  return null;
}

async function handleWebhookTrigger(db: Db, c: Context, userId: string) {
  const stored = readWebhookConfig(db, userId);
  if (!stored.enabled) {
    return c.json({ error: 'Incoming webhooks are disabled in Settings.' }, 403);
  }

  const rawBody = await c.req.text();
  if (stored.secret) {
    const ok = verifyWebhookSignature(rawBody, stored.secret, {
      githubSig:
        c.req.header('x-hub-signature-256') ?? c.req.header('x-gitea-signature-256'),
      gitlabToken: c.req.header('x-gitlab-token'),
      gitsyncToken: c.req.header('x-gitsync-token'),
    });
    if (!ok) {
      return c.json({ error: 'Invalid webhook signature or token.' }, 401);
    }
  }

  let payload: unknown;
  try {
    payload = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return c.json({ error: 'Invalid JSON payload.' }, 400);
  }

  const repoSlug = extractWebhookRepoSlug(payload);
  if (!repoSlug) {
    return c.json({ accepted: false, reason: 'No repository name found in webhook payload.' }, 200);
  }

  const matchingRules = db
    .listSyncRules(userId)
    .filter(
      (r) =>
        r.enabled &&
        (r.repoSlug.toLowerCase() === repoSlug ||
          r.repoNameA?.toLowerCase() === repoSlug ||
          r.repoNameB?.toLowerCase() === repoSlug)
    );

  db.setSetting(
    WEBHOOK_SETTINGS_KEY,
    { ...stored, lastTriggeredAt: new Date().toISOString(), lastRepoSlug: repoSlug },
    true,
    userId
  );

  const triggeredRuleIds: string[] = [];
  for (const rule of matchingRules) {
    if (isRuleRunning(rule.id)) continue;
    triggeredRuleIds.push(rule.id);
    void runSyncRule(
      {
        db,
        onRunFinished: (run) => notifySyncRun(db, run, undefined, userId).then(() => undefined),
      },
      rule.id,
      { dryRun: false, trigger: 'webhook' }
    );
  }

  return c.json({ accepted: true, repoSlug, triggeredRuleIds }, 202);
}

/** Public webhook trigger endpoints (authenticated via webhook HMAC secret, not browser cookie). */
export function createPublicWebhooksRouter(db: Db): Hono {
  const app = new Hono();

  app.post('/webhooks/trigger/:userId', async (c) => {
    const userId = c.req.param('userId');
    return handleWebhookTrigger(db, c, userId);
  });

  // Legacy single-user fallback endpoint: routes to the server admin user (or DEFAULT_USER_ID in unit tests)
  app.post('/webhooks/trigger', async (c) => {
    const users = db.listUsers();
    const admin = users.find((u) => u.isAdmin) ?? users[0];
    const targetUserId = admin?.id ?? DEFAULT_USER_ID;
    return handleWebhookTrigger(db, c, targetUserId);
  });

  return app;
}

/** Authenticated webhook configuration endpoints (scoped to the signed-in user). */
export function createWebhooksRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/webhooks/config', (c) => {
    const user = getRequestUser(c);
    return c.json({ config: toPublicWebhookConfig(readWebhookConfig(db, user.id)) });
  });

  app.put('/webhooks/config', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as WebhookConfigInput;
    const current = readWebhookConfig(db, user.id);
    let generatedSecret: string | undefined;

    let nextSecret = current.secret;
    if (body.rotateSecret) {
      generatedSecret = randomBytes(24).toString('hex');
      nextSecret = generatedSecret;
    } else if (body.secret !== undefined) {
      nextSecret = body.secret.trim() || undefined;
    }

    const next: StoredWebhookConfig = {
      ...current,
      enabled: body.enabled !== undefined ? Boolean(body.enabled) : current.enabled,
      secret: nextSecret,
    };
    db.setSetting(WEBHOOK_SETTINGS_KEY, next, true, user.id);

    return c.json({
      config: toPublicWebhookConfig(next),
      ...(generatedSecret ? { generatedSecret } : {}),
    });
  });

  return app;
}
