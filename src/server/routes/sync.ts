import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { SyncEvent, SyncRun, SyncRunStatus, SyncTrigger } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import type { Db } from '../db.js';
import { notifySyncRun } from '../notifications/telegram.js';
import { listUpcomingRuns } from '../scheduler.js';
import { runSyncRule, syncEventBus } from '../sync-engine.js';

export function createSyncRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.post('/sync/rules/:id', async (c) => {
    const user = getRequestUser(c);
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean };
    const rule = db.getSyncRule(id, user.id);
    if (!rule) {
      return c.json({ error: 'Sync rule not found.' }, 404);
    }

    try {
      const run = await runSyncRule(
        {
          db,
          onRunFinished: async (finished) => {
            await notifySyncRun(db, finished, undefined, user.id);
          },
        },
        id,
        { dryRun: Boolean(body.dryRun), trigger: 'manual' }
      );
      return c.json({ run });
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : 'Failed to run sync.' },
        409
      );
    }
  });

  app.post('/sync/all', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json().catch(() => ({}))) as { dryRun?: boolean };
    const dryRun = Boolean(body.dryRun);
    const enabledRules = db.listSyncRules(user.id).filter((r) => r.enabled);
    const runs: SyncRun[] = [];

    for (const rule of enabledRules) {
      try {
        const run = await runSyncRule(
          {
            db,
            onRunFinished: async (finished) => {
              await notifySyncRun(db, finished, undefined, user.id);
            },
          },
          rule.id,
          { dryRun, trigger: 'manual' }
        );
        runs.push(run);
      } catch {
        // Already running or error persisted on run
      }
    }

    return c.json({ runs, count: runs.length });
  });

  app.get('/sync/upcoming', (c) => {
    const user = getRequestUser(c);
    return c.json({ upcoming: listUpcomingRuns(db, user.id), now: new Date().toISOString() });
  });

  app.get('/sync/runs', (c) => {
    const user = getRequestUser(c);
    const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
    const perRepoRaw = Number(c.req.query('perRepo') ?? 0);
    const perRepo = Number.isFinite(perRepoRaw) && perRepoRaw > 0 ? Math.floor(perRepoRaw) : undefined;
    const repoSlug = c.req.query('repoSlug')?.trim() || undefined;
    const status = (c.req.query('status')?.trim() || undefined) as SyncRunStatus | undefined;
    const trigger = (c.req.query('trigger')?.trim() || undefined) as SyncTrigger | undefined;

    const result = db.querySyncRuns({
      userId: user.id,
      limit,
      offset,
      repoSlug,
      status,
      trigger,
      perRepo,
    });
    const totalAll = perRepo
      ? db.querySyncRuns({ userId: user.id, limit: 1, offset: 0, repoSlug, status, trigger }).total
      : result.total;

    return c.json({
      runs: result.runs,
      total: result.total,
      totalAll,
      hasMore: result.hasMore,
    });
  });

  app.get('/sync/runs/:id', (c) => {
    const user = getRequestUser(c);
    const run = db.getSyncRun(c.req.param('id'), user.id);
    if (!run) {
      return c.json({ error: 'Sync run not found.' }, 404);
    }
    return c.json({ run });
  });

  app.get('/sync/events', (c) => {
    const user = getRequestUser(c);
    return streamSSE(c, async (stream) => {
      const onEvent = (event: SyncEvent) => {
        if (event.userId && event.userId !== user.id) return;
        void stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      };

      syncEventBus.on('sync', onEvent);

      // Keepalive heartbeat every 20s
      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: '{}' });
      }, 20_000);

      stream.onAbort(() => {
        clearInterval(heartbeat);
        syncEventBus.off('sync', onEvent);
      });

      await new Promise<void>((resolve) => {
        stream.onAbort(() => resolve());
      });
    });
  });

  return app;
}
