import { Hono } from 'hono';
import type { UpsertSyncRuleInput } from '../../shared/types.js';
import type { Db } from '../db.js';

export function createRulesRouter(db: Db): Hono {
  const app = new Hono();

  app.get('/rules', (c) => {
    return c.json({ rules: db.listSyncRules() });
  });

  app.post('/rules', async (c) => {
    const body = (await c.req.json()) as UpsertSyncRuleInput;
    if (!body.repoSlug?.trim() || !body.profileAId || !body.profileBId) {
      return c.json({ error: 'repoSlug, profileAId, and profileBId are required.' }, 400);
    }
    if (body.profileAId === body.profileBId) {
      return c.json({ error: 'Source and target profiles must be different.' }, 400);
    }

    const profileA = db.getProfile(body.profileAId);
    const profileB = db.getProfile(body.profileBId);
    if (!profileA || !profileB) {
      return c.json({ error: 'Both profiles must exist.' }, 404);
    }

    // Never allow forcePush in bidirectional mode
    const safeForcePush = body.direction === 'bidirectional' ? false : Boolean(body.forcePush);

    const rule = db.upsertSyncRule({
      ...body,
      repoSlug: body.repoSlug.trim().toLowerCase(),
      branches: (body.branches ?? []).map((b) => b.trim()).filter(Boolean),
      forcePush: safeForcePush,
      intervalMinutes: Math.max(0, Number(body.intervalMinutes ?? 0) || 0),
    });

    return c.json({ rule });
  });

  app.delete('/rules/:id', (c) => {
    const id = c.req.param('id');
    const existing = db.getSyncRule(id);
    if (!existing) {
      return c.json({ error: 'Sync rule not found.' }, 404);
    }
    db.deleteSyncRule(id);
    return c.json({ deleted: true });
  });

  return app;
}
