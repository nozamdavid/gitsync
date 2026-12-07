import { Hono } from 'hono';
import type { BatchSyncRuleInput, SyncRule, UpsertSyncRuleInput } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import type { Db } from '../db.js';

export function createRulesRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/rules', (c) => {
    const user = getRequestUser(c);
    return c.json({ rules: db.listSyncRules(user.id) });
  });

  app.post('/rules', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as UpsertSyncRuleInput;
    if (!body.repoSlug?.trim() || !body.profileAId || !body.profileBId) {
      return c.json({ error: 'repoSlug, profileAId, and profileBId are required.' }, 400);
    }
    if (body.profileAId === body.profileBId) {
      return c.json({ error: 'Source and target profiles must be different.' }, 400);
    }

    const profileA = db.getProfile(body.profileAId, user.id);
    const profileB = db.getProfile(body.profileBId, user.id);
    if (!profileA || !profileB) {
      return c.json({ error: 'Both profiles must exist.' }, 404);
    }

    const isBidi = body.direction === 'bidirectional';

    const rule = db.upsertSyncRule(
      {
        ...body,
        repoSlug: body.repoSlug.trim().toLowerCase(),
        branches: (body.branches ?? []).map((b) => b.trim()).filter(Boolean),
        forcePush: isBidi ? false : Boolean(body.forcePush),
        pruneDeletedBranches: isBidi ? false : Boolean(body.pruneDeletedBranches),
        syncDefaultBranch: isBidi ? false : Boolean(body.syncDefaultBranch),
        intervalMinutes: Math.max(0, Number(body.intervalMinutes ?? 0) || 0),
      },
      user.id
    );

    return c.json({ rule });
  });

  app.post('/rules/batch', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as BatchSyncRuleInput;
    if (!Array.isArray(body.repoSlugs) || body.repoSlugs.length === 0) {
      return c.json({ error: 'Select at least one repository.' }, 400);
    }
    if (!body.profileAId || !body.profileBId || body.profileAId === body.profileBId) {
      return c.json({ error: 'Choose two distinct profiles for the batch sync rule.' }, 400);
    }
    const profileA = db.getProfile(body.profileAId, user.id);
    const profileB = db.getProfile(body.profileBId, user.id);
    if (!profileA || !profileB) {
      return c.json({ error: 'Both profiles must exist.' }, 404);
    }

    const isBidi = body.direction === 'bidirectional';
    const created: SyncRule[] = [];
    for (const rawSlug of body.repoSlugs) {
      const slug = rawSlug.trim().toLowerCase();
      if (!slug) continue;
      const rule = db.upsertSyncRule(
        {
          repoSlug: slug,
          profileAId: body.profileAId,
          profileBId: body.profileBId,
          enabled: body.enabled,
          direction: body.direction,
          branchScope: body.branchScope,
          branches: (body.branches ?? []).map((b) => b.trim()).filter(Boolean),
          syncTags: body.syncTags ?? true,
          autoCreateMissing: body.autoCreateMissing ?? true,
          targetVisibility: body.targetVisibility ?? 'match_source',
          allowPublicMirror: Boolean(body.allowPublicMirror),
          forcePush: isBidi ? false : Boolean(body.forcePush),
          pruneDeletedBranches: isBidi ? false : Boolean(body.pruneDeletedBranches),
          syncDefaultBranch: isBidi ? false : Boolean(body.syncDefaultBranch),
          intervalMinutes: Math.max(0, Number(body.intervalMinutes ?? 0) || 0),
        },
        user.id
      );
      created.push(rule);
    }

    return c.json({ rules: created, count: created.length });
  });

  app.get('/rules/export', (c) => {
    const user = getRequestUser(c);
    const profiles = db.listProfiles(user.id);
    const profileNameById = new Map(
      profiles.map((p) => [p.id, { name: p.name, provider: p.provider, username: p.username }])
    );
    const rules = db.listSyncRules(user.id).map((r) => ({
      repoSlug: r.repoSlug,
      profileA: profileNameById.get(r.profileAId) ?? { id: r.profileAId },
      profileB: profileNameById.get(r.profileBId) ?? { id: r.profileBId },
      profileAId: r.profileAId,
      profileBId: r.profileBId,
      repoNameA: r.repoNameA,
      repoNameB: r.repoNameB,
      enabled: r.enabled,
      direction: r.direction,
      branchScope: r.branchScope,
      branches: r.branches,
      syncTags: r.syncTags,
      autoCreateMissing: r.autoCreateMissing,
      targetVisibility: r.targetVisibility,
      allowPublicMirror: r.allowPublicMirror,
      forcePush: r.forcePush,
      pruneDeletedBranches: r.pruneDeletedBranches,
      syncDefaultBranch: r.syncDefaultBranch,
      intervalMinutes: r.intervalMinutes,
    }));

    return c.json({
      version: 1,
      exportedAt: new Date().toISOString(),
      rules,
    });
  });

  app.post('/rules/import', async (c) => {
    const user = getRequestUser(c);
    const body = (await c.req.json()) as {
      rules?: Array<
        UpsertSyncRuleInput & {
          profileA?: { name?: string; provider?: string; username?: string };
          profileB?: { name?: string; provider?: string; username?: string };
        }
      >;
    };

    if (!Array.isArray(body.rules)) {
      return c.json({ error: 'Expected JSON payload with a "rules" array.' }, 400);
    }

    const profiles = db.listProfiles(user.id);
    const resolveProfileId = (
      id?: string,
      hint?: { name?: string; provider?: string; username?: string }
    ): string | null => {
      if (id && profiles.some((p) => p.id === id)) return id;
      if (hint?.provider && hint?.username) {
        const byUser = profiles.find(
          (p) =>
            p.provider === hint.provider &&
            p.username.toLowerCase() === hint.username!.toLowerCase()
        );
        if (byUser) return byUser.id;
      }
      if (hint?.name) {
        const byName = profiles.find((p) => p.name.toLowerCase() === hint.name!.toLowerCase());
        if (byName) return byName.id;
      }
      return null;
    };

    let imported = 0;
    const skipped: string[] = [];

    for (const item of body.rules) {
      const aId = resolveProfileId(item.profileAId, item.profileA);
      const bId = resolveProfileId(item.profileBId, item.profileB);
      if (!item.repoSlug || !aId || !bId || aId === bId) {
        skipped.push(item.repoSlug || '(unnamed)');
        continue;
      }
      db.upsertSyncRule(
        {
          repoSlug: item.repoSlug,
          profileAId: aId,
          profileBId: bId,
          repoNameA: item.repoNameA,
          repoNameB: item.repoNameB,
          enabled: item.enabled ?? true,
          direction: item.direction ?? 'bidirectional',
          branchScope: item.branchScope ?? 'all',
          branches: item.branches ?? [],
          syncTags: item.syncTags ?? true,
          autoCreateMissing: item.autoCreateMissing ?? true,
          targetVisibility: item.targetVisibility ?? 'match_source',
          allowPublicMirror: Boolean(item.allowPublicMirror),
          forcePush: Boolean(item.forcePush),
          pruneDeletedBranches: Boolean(item.pruneDeletedBranches),
          syncDefaultBranch: Boolean(item.syncDefaultBranch),
          intervalMinutes: item.intervalMinutes ?? 0,
        },
        user.id
      );
      imported += 1;
    }

    return c.json({ imported, skipped });
  });

  app.delete('/rules/:id', (c) => {
    const user = getRequestUser(c);
    const id = c.req.param('id');
    const deleted = db.deleteSyncRule(id, user.id);
    if (!deleted) {
      return c.json({ error: 'Sync rule not found.' }, 404);
    }
    return c.json({ deleted: true });
  });

  return app;
}
