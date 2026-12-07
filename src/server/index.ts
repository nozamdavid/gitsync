import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createAtprotoOAuthManager, type AtprotoOAuthManager } from './auth/atproto-oauth.js';
import { requireAuth, type AppEnv } from './auth/middleware.js';
import { createDb, type Db } from './db.js';
import { setAtprotoOAuthBridge } from './providers/tangled.js';
import { createAuthRouter } from './routes/auth.js';
import { createCompareRouter } from './routes/compare.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createProfilesRouter } from './routes/profiles.js';
import { createRulesRouter } from './routes/rules.js';
import { createSyncRouter } from './routes/sync.js';
import { createPublicWebhooksRouter, createWebhooksRouter } from './routes/webhooks.js';
import { SyncScheduler } from './scheduler.js';

export interface CreateAppOptions {
  oauth?: AtprotoOAuthManager;
  port?: number;
}

export function createApp(db: Db, options?: CreateAppOptions): Hono {
  const app = new Hono();
  const oauth = options?.oauth ?? createAtprotoOAuthManager(db, { port: options?.port });
  setAtprotoOAuthBridge(oauth);

  app.use('/api/*', cors());

  // Public health check
  app.get('/api/health', (c) => {
    return c.json({ ok: true, timestamp: new Date().toISOString() });
  });

  // Public auth routes & ATProto OAuth client metadata
  app.route('/', createAuthRouter(db, oauth));

  // Public incoming webhook trigger routes (authenticated via HMAC secret, not user session)
  app.route('/api', createPublicWebhooksRouter(db));

  // All remaining /api/* endpoints require an authenticated user session
  const authedApi = new Hono<AppEnv>();
  authedApi.use('*', requireAuth(db));
  authedApi.route('/', createProfilesRouter(db));
  authedApi.route('/', createCompareRouter(db));
  authedApi.route('/', createRulesRouter(db));
  authedApi.route('/', createSyncRouter(db));
  authedApi.route('/', createNotificationsRouter(db));
  authedApi.route('/', createWebhooksRouter(db));
  app.route('/api', authedApi);

  // Serve project assets (icon.svg)
  app.use('/assets/*', serveStatic({ root: './' }));

  // Serve built web UI in production if present
  const webDist = path.join(process.cwd(), 'dist', 'web');
  if (existsSync(webDist)) {
    app.use('/*', serveStatic({ root: './dist/web' }));
    app.get('*', (c) => {
      const indexHtml = path.join(webDist, 'index.html');
      if (existsSync(indexHtml)) {
        return c.html(readFileSync(indexHtml, 'utf8'));
      }
      return c.text('GitSync API running. Run `npm run build` to build the web UI.', 404);
    });
  }

  return app;
}

const isMain =
  process.argv[1] &&
  (process.argv[1].endsWith('/index.ts') || process.argv[1].endsWith('/index.js'));

if (isMain) {
  const db = createDb();
  const interrupted = db.markInterruptedRuns();
  if (interrupted > 0) {
    console.log(`Marked ${interrupted} interrupted sync run(s) from previous session as error.`);
  }
  db.pruneExpiredSessions();

  const port = Number(process.env.PORT ?? 4170);
  const hostname = process.env.HOST ?? '127.0.0.1';
  const app = createApp(db, { port });
  const scheduler = new SyncScheduler(db);
  scheduler.start();

  serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`GitSync server listening on http://${hostname}:${info.port}`);
  });
}
