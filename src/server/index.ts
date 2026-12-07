import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { createDb, type Db } from './db.js';
import { createCompareRouter } from './routes/compare.js';
import { createNotificationsRouter } from './routes/notifications.js';
import { createProfilesRouter } from './routes/profiles.js';
import { createRulesRouter } from './routes/rules.js';
import { createSyncRouter } from './routes/sync.js';
import { createWebhooksRouter } from './routes/webhooks.js';
import { SyncScheduler } from './scheduler.js';

export function createApp(db: Db): Hono {
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/api/health', (c) => {
    return c.json({ ok: true, timestamp: new Date().toISOString() });
  });

  app.route('/api', createProfilesRouter(db));
  app.route('/api', createCompareRouter(db));
  app.route('/api', createRulesRouter(db));
  app.route('/api', createSyncRouter(db));
  app.route('/api', createNotificationsRouter(db));
  app.route('/api', createWebhooksRouter(db));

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
  const app = createApp(db);
  const scheduler = new SyncScheduler(db);
  scheduler.start();

  const port = Number(process.env.PORT ?? 4170);
  const hostname = process.env.HOST ?? '127.0.0.1';

  serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`GitSync server listening on http://${hostname}:${info.port}`);
  });
}
