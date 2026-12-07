import { Hono } from 'hono';
import type { Profile, RemoteRepo } from '../../shared/types.js';
import { getRequestUser, type AppEnv } from '../auth/middleware.js';
import type { Db } from '../db.js';
import { buildComparison, computeBranchDiffs } from '../diff.js';
import { getProvider } from '../providers/index.js';

export function createCompareRouter(db: Db): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.get('/compare', async (c) => {
    const user = getRequestUser(c);
    const profileIdsParam = c.req.query('profileIds');
    const refresh = c.req.query('refresh') === '1' || c.req.query('refresh') === 'true';
    const includeRefs =
      c.req.query('includeRefs') === '1' || c.req.query('includeRefs') === 'true';

    const allProfiles = db.listProfiles(user.id);
    const selectedIds = profileIdsParam
      ? profileIdsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

    const profiles: Profile[] = selectedIds
      ? allProfiles.filter((p) => selectedIds.includes(p.id))
      : allProfiles;

    const reposByProfile = new Map<string, RemoteRepo[]>();
    const fetchedAts: string[] = [];
    const errors: Array<{ profileId: string; profileName: string; message: string }> = [];

    await Promise.all(
      profiles.map(async (profile) => {
        const cached = db.getRepoCache(profile.id);
        const hasCachedRefs = cached?.repos.every((r) => Array.isArray(r.branches)) ?? false;

        if (!refresh && cached && (!includeRefs || hasCachedRefs)) {
          reposByProfile.set(profile.id, cached.repos);
          fetchedAts.push(cached.fetchedAt);
          return;
        }

        const entry = db.getProfileWithCredentials(profile.id, user.id);
        if (!entry) return;
        const provider = getProvider(profile.provider);
        try {
          const res = await provider.listRepos(entry.profile, entry.credentials, {
            includeRefs,
          });
          if (res.updatedCredentials && Object.keys(res.updatedCredentials).length > 0) {
            db.updateProfile(profile.id, { lastError: null }, res.updatedCredentials, user.id);
          } else {
            db.updateProfile(profile.id, { lastError: null }, undefined, user.id);
          }
          db.saveRepoCache(profile.id, res.repos);
          const updatedCache = db.getRepoCache(profile.id);
          reposByProfile.set(profile.id, updatedCache?.repos ?? res.repos);
          if (updatedCache?.fetchedAt) fetchedAts.push(updatedCache.fetchedAt);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Failed to list repositories';
          db.updateProfile(profile.id, { lastError: message }, undefined, user.id);
          errors.push({ profileId: profile.id, profileName: profile.name, message });
          if (cached) {
            reposByProfile.set(profile.id, cached.repos);
            fetchedAts.push(cached.fetchedAt);
          } else {
            reposByProfile.set(profile.id, []);
          }
        }
      })
    );

    // Report the oldest cache timestamp among selected profiles so the UI reflects real freshness.
    const oldestFetchedAt =
      fetchedAts.length > 0
        ? fetchedAts.reduce((oldest, ts) => (Date.parse(ts) < Date.parse(oldest) ? ts : oldest))
        : new Date().toISOString();

    const rules = db.listSyncRules(user.id);
    const result = buildComparison({
      profiles: db.listProfiles(user.id).filter((p) => profiles.some((sel) => sel.id === p.id)),
      reposByProfile,
      rules,
      errors,
      fetchedAt: oldestFetchedAt,
    });

    return c.json(result);
  });

  app.get('/compare/:slug/branches', async (c) => {
    const user = getRequestUser(c);
    const slug = c.req.param('slug').trim().toLowerCase();
    const profiles = db.listProfiles(user.id);
    const rules = db.listSyncRules(user.id).filter((r) => r.repoSlug.toLowerCase() === slug);

    const nameOverrides = new Map<string, string>();
    for (const rule of rules) {
      if (rule.repoNameA) nameOverrides.set(rule.profileAId, rule.repoNameA.toLowerCase());
      if (rule.repoNameB) nameOverrides.set(rule.profileBId, rule.repoNameB.toLowerCase());
    }

    const presence: Record<string, RemoteRepo | null> = {};
    const errors: Array<{ profileId: string; message: string }> = [];

    await Promise.all(
      profiles.map(async (profile) => {
        const cached = db.getRepoCache(profile.id);
        const targetSlug = nameOverrides.get(profile.id) ?? slug;
        const repo = cached?.repos.find((r) => r.name.toLowerCase() === targetSlug) ?? null;
        if (!repo) {
          presence[profile.id] = null;
          return;
        }

        const entry = db.getProfileWithCredentials(profile.id, user.id);
        if (!entry) {
          presence[profile.id] = repo;
          return;
        }

        const provider = getProvider(profile.provider);
        try {
          const refs = await provider.getRepoRefs(entry.profile, entry.credentials, repo);
          const updatedRepo: RemoteRepo = {
            ...repo,
            branches: refs.branches,
            tags: refs.tags,
            defaultBranch: refs.defaultBranch || repo.defaultBranch,
          };
          presence[profile.id] = updatedRepo;

          if (cached) {
            const nextRepos = cached.repos.map((r) =>
              r.name.toLowerCase() === targetSlug ? updatedRepo : r
            );
            db.saveRepoCache(profile.id, nextRepos);
          }
        } catch (err) {
          errors.push({
            profileId: profile.id,
            message: err instanceof Error ? err.message : 'Failed to fetch branch refs',
          });
          presence[profile.id] = repo;
        }
      })
    );

    const { branchDiffs } = computeBranchDiffs(profiles, presence);
    return c.json({ slug, presence, branchDiffs, errors });
  });

  return app;
}
