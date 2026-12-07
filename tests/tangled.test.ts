import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDb } from '../src/server/db.js';
import { normalizeKnotOrigin, parseTangledGitRefsBytes } from '../src/server/providers/tangled.js';

describe('Tangled git refs parser', () => {
  it('parses base64 git show-ref output into branches and tags while filtering peeled tags', () => {
    const raw = [
      '264b87526a01b2ede9df766b3292f92fd0518326 refs/heads/main',
      '4a0de78658a52a12568619dc14c64f9556219fa8 refs/heads/feat/sync',
      'c8d0d0ca1efa0cb5029cc8ee3ff21fa05ec835db refs/tags/v1.0.0',
      '32c670bb983ecab05760f1835dde23cec77ad4a2 refs/tags/v1.0.0^{}',
      '231d9a7632e66f7f40ec7cbedcc89e23227ec87a refs/remotes/origin/main',
    ].join('\n');

    const b64 = Buffer.from(raw, 'utf8').toString('base64');
    const parsed = parseTangledGitRefsBytes(b64);

    expect(parsed.branches).toEqual([
      { name: 'feat/sync', sha: '4a0de78658a52a12568619dc14c64f9556219fa8' },
      { name: 'main', sha: '264b87526a01b2ede9df766b3292f92fd0518326' },
    ]);
    expect(parsed.tags).toEqual([
      { name: 'v1.0.0', sha: 'c8d0d0ca1efa0cb5029cc8ee3ff21fa05ec835db' },
    ]);
  });

  it('returns empty arrays for blank input', () => {
    expect(parseTangledGitRefsBytes('')).toEqual({ branches: [], tags: [] });
  });

  it('normalizes Knot v1.20 subpath endpoints (/repo/<id>) down to knot origin', () => {
    expect(normalizeKnotOrigin('https://knot1.tangled.sh/repo/76duudyru2pqjwluky7seaaumu')).toBe(
      'https://knot1.tangled.sh'
    );
    expect(normalizeKnotOrigin('knot1.tangled.sh')).toBe('https://knot1.tangled.sh');
    expect(normalizeKnotOrigin('https://knot1.tangled.sh/')).toBe('https://knot1.tangled.sh');
  });
});

describe('Encrypted SQLite DB', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('encrypts credentials at rest, updates metadata properly, and cascades deletes', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gitsync-db-test-'));
    tempDirs.push(dir);
    const db = createDb(dir);

    const gh = db.createProfile(
      { name: 'GitHub', provider: 'github', username: 'alice', transport: 'https' },
      { token: 'ghp_super_secret_token' }
    );
    const tngl = db.createProfile(
      { name: 'Tangled', provider: 'tangled', username: 'alice.bsky.social', knotUrl: 'https://knot1.tangled.sh' },
      { token: 'app-pass-1234', did: 'did:plc:abc123' }
    );

    expect(gh.hasCredentials).toBe(true);
    // Raw secret is never exposed on Profile
    expect(JSON.stringify(gh)).not.toContain('ghp_super_secret_token');

    const loaded = db.getProfileWithCredentials(gh.id);
    expect(loaded?.credentials.token).toBe('ghp_super_secret_token');

    // Verify metadata update does not clobber columns
    const updated = db.updateProfile(tngl.id, {
      did: 'did:plc:xyz789',
      lastVerifiedAt: '2026-12-07T15:00:00Z',
    });
    expect(updated?.did).toBe('did:plc:xyz789');
    expect(updated?.lastVerifiedAt).toBe('2026-12-07T15:00:00Z');
    expect(updated?.name).toBe('Tangled');

    // Sync rule & cascade delete
    const rule = db.upsertSyncRule({
      repoSlug: 'Demo-Repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      enabled: true,
      direction: 'bidirectional',
      branchScope: 'main_only',
      branches: ['main'],
    });
    expect(rule.repoSlug).toBe('demo-repo');
    expect(db.listSyncRules()).toHaveLength(1);

    db.deleteProfile(tngl.id);
    expect(db.listProfiles()).toHaveLength(1);
    expect(db.listSyncRules()).toHaveLength(0);

    // Shallow repo cache refresh preserves previously cached branch refs
    db.saveRepoCache(gh.id, [
      {
        remoteId: '1',
        profileId: gh.id,
        provider: 'github',
        name: 'demo',
        fullName: 'alice/demo',
        description: '',
        isPrivate: false,
        isFork: false,
        isArchived: false,
        defaultBranch: 'main',
        cloneUrlHttps: '',
        cloneUrlSsh: '',
        webUrl: '',
        branches: [{ name: 'main', sha: 'abc1234' }],
      },
    ]);
    db.saveRepoCache(gh.id, [
      {
        remoteId: '1',
        profileId: gh.id,
        provider: 'github',
        name: 'demo',
        fullName: 'alice/demo',
        description: 'updated desc',
        isPrivate: false,
        isFork: false,
        isArchived: false,
        defaultBranch: 'main',
        cloneUrlHttps: '',
        cloneUrlSsh: '',
        webUrl: '',
        // branches intentionally omitted (shallow list refresh)
      },
    ]);
    const cached = db.getRepoCache(gh.id)?.repos[0];
    expect(cached?.description).toBe('updated desc');
    expect(cached?.branches).toEqual([{ name: 'main', sha: 'abc1234' }]);

    db.close();
  });
});
