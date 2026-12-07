import { describe, expect, it } from 'vitest';
import type { Profile, RemoteRepo, SyncRule } from '../src/shared/types.js';
import { buildComparison } from '../src/server/diff.js';

function makeProfile(overrides: Partial<Profile> & Pick<Profile, 'id' | 'name' | 'provider'>): Profile {
  return {
    username: overrides.name.toLowerCase(),
    transport: 'https',
    hasCredentials: true,
    readOnly: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeRepo(overrides: Partial<RemoteRepo> & Pick<RemoteRepo, 'profileId' | 'provider' | 'name'>): RemoteRepo {
  return {
    remoteId: `${overrides.profileId}-${overrides.name}`,
    fullName: `user/${overrides.name}`,
    description: '',
    isPrivate: false,
    isFork: false,
    isArchived: false,
    defaultBranch: 'main',
    cloneUrlHttps: `https://example.com/${overrides.name}.git`,
    cloneUrlSsh: `git@example.com:user/${overrides.name}.git`,
    webUrl: `https://example.com/user/${overrides.name}`,
    ...overrides,
  };
}

describe('buildComparison', () => {
  it('detects missing repos, synced repos, and diverged branches across GitHub and Tangled', () => {
    const gh = makeProfile({ id: 'p-gh', name: 'GitHub', provider: 'github', username: 'alice' });
    const tngl = makeProfile({ id: 'p-tngl', name: 'Tangled', provider: 'tangled', username: 'alice.bsky.social' });

    const reposByProfile = new Map<string, RemoteRepo[]>([
      [
        gh.id,
        [
          makeRepo({
            profileId: gh.id,
            provider: 'github',
            name: 'synced-app',
            branches: [{ name: 'main', sha: '1111111' }],
          }),
          makeRepo({
            profileId: gh.id,
            provider: 'github',
            name: 'diverged-lib',
            branches: [
              { name: 'main', sha: 'aaaaaaa' },
              { name: 'feat-x', sha: 'ccccccc' },
            ],
          }),
          makeRepo({
            profileId: gh.id,
            provider: 'github',
            name: 'secret-notes',
            isPrivate: true,
            branches: [{ name: 'main', sha: '9999999' }],
          }),
        ],
      ],
      [
        tngl.id,
        [
          makeRepo({
            profileId: tngl.id,
            provider: 'tangled',
            name: 'Synced-App', // case-insensitive match
            branches: [{ name: 'main', sha: '1111111' }],
          }),
          makeRepo({
            profileId: tngl.id,
            provider: 'tangled',
            name: 'diverged-lib',
            branches: [{ name: 'main', sha: 'bbbbbbb' }],
          }),
          makeRepo({
            profileId: tngl.id,
            provider: 'tangled',
            name: 'tangled-only',
            branches: [{ name: 'main', sha: '2222222' }],
          }),
        ],
      ],
    ]);

    const res = buildComparison({
      profiles: [gh, tngl],
      reposByProfile,
      rules: [],
    });

    expect(res.summary.total).toBe(4);
    expect(res.summary.diverged).toBe(1);
    expect(res.summary.missingSome).toBe(2);
    expect(res.summary.synced).toBe(1);

    // Diverged comes first
    expect(res.rows[0].slug).toBe('diverged-lib');
    expect(res.rows[0].diffStatus).toBe('diverged');
    expect(res.rows[0].branchDiffs).toEqual([
      { branch: 'main', shas: { 'p-gh': 'aaaaaaa', 'p-tngl': 'bbbbbbb' }, status: 'diverged' },
      { branch: 'feat-x', shas: { 'p-gh': 'ccccccc', 'p-tngl': null }, status: 'missing_some' },
    ]);

    // Private GitHub repo flags privacy warning when Tangled is in the comparison
    const secret = res.rows.find((r) => r.slug === 'secret-notes');
    expect(secret?.diffStatus).toBe('missing_some');
    expect(secret?.missingProfileIds).toEqual(['p-tngl']);
    expect(secret?.hasPrivacyWarning).toBe(true);

    // Synced repo matched case-insensitively
    const synced = res.rows.find((r) => r.slug === 'synced-app');
    expect(synced?.diffStatus).toBe('synced');
    expect(synced?.presentCount).toBe(2);
  });

  it('supports 3+ profiles and respects custom repoName overrides from rules', () => {
    const gh = makeProfile({ id: 'p-gh', name: 'GitHub', provider: 'github' });
    const tngl = makeProfile({ id: 'p-tngl', name: 'Tangled', provider: 'tangled' });
    const cb = makeProfile({ id: 'p-cb', name: 'Codeberg', provider: 'gitea' });

    const rule: SyncRule = {
      id: 'r1',
      repoSlug: 'my-tool',
      profileAId: gh.id,
      profileBId: tngl.id,
      repoNameB: 'my-tool-mirror',
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
      branches: [],
      syncTags: true,
      autoCreateMissing: true,
      targetVisibility: 'match_source',
      allowPublicMirror: false,
      forcePush: false,
      pruneDeletedBranches: false,
      syncDefaultBranch: false,
      intervalMinutes: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };

    const res = buildComparison({
      profiles: [gh, tngl, cb],
      reposByProfile: new Map([
        [gh.id, [makeRepo({ profileId: gh.id, provider: 'github', name: 'my-tool', branches: [{ name: 'main', sha: 'abc' }] })]],
        [tngl.id, [makeRepo({ profileId: tngl.id, provider: 'tangled', name: 'my-tool-mirror', branches: [{ name: 'main', sha: 'abc' }] })]],
        [cb.id, [makeRepo({ profileId: cb.id, provider: 'gitea', name: 'my-tool', branches: [{ name: 'main', sha: 'abc' }] })]],
      ]),
      rules: [rule],
    });

    const row = res.rows.find((r) => r.slug === 'my-tool');
    expect(row).toBeDefined();
    expect(row?.presentCount).toBe(3);
    expect(row?.diffStatus).toBe('synced');
    expect(row?.hasMissing).toBe(false);
    expect(row?.hasDiverged).toBe(false);
    expect(row?.presence[tngl.id]?.name).toBe('my-tool-mirror');
    expect(res.summary.enabledRules).toBe(1);
  });

  it('flags BOTH hasDiverged and hasMissing when a repo differs across 2 profiles and is missing on a 3rd', () => {
    const gh = makeProfile({ id: 'p-gh', name: 'GitHub', provider: 'github' });
    const tngl = makeProfile({ id: 'p-tngl', name: 'Tangled', provider: 'tangled' });
    const cb = makeProfile({ id: 'p-cb', name: 'Codeberg', provider: 'gitea' });

    const res = buildComparison({
      profiles: [gh, tngl, cb],
      reposByProfile: new Map([
        [
          gh.id,
          [
            makeRepo({
              profileId: gh.id,
              provider: 'github',
              name: 'gitsync',
              branches: [
                { name: 'main', sha: 'aaaa111' },
                { name: 'feat/tg', sha: 'cccc333' },
              ],
            }),
          ],
        ],
        [
          tngl.id,
          [
            makeRepo({
              profileId: tngl.id,
              provider: 'tangled',
              name: 'gitsync',
              branches: [{ name: 'main', sha: 'bbbb222' }],
            }),
          ],
        ],
        [cb.id, []],
      ]),
      rules: [],
    });

    expect(res.summary.diverged).toBe(1);
    expect(res.summary.missingSome).toBe(1);
    const row = res.rows[0];
    expect(row.hasDiverged).toBe(true);
    expect(row.hasMissing).toBe(true);
    expect(row.divergedBranchCount).toBe(2);
    expect(row.missingProfileIds).toEqual([cb.id]);
    expect(row.diffStatus).toBe('diverged');
  });
});
