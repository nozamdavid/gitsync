import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Profile, ProfileCredentials, RemoteRepo } from '../src/shared/types.js';
import { createDb } from '../src/server/db.js';
import type { CreateRepoOptions, GitProvider } from '../src/server/providers/types.js';
import { diagnoseGitError, runGit, runSyncRule } from '../src/server/sync-engine.js';

async function gitOk(cwd: string, args: string[]): Promise<string> {
  const res = await runGit(cwd, args);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  }
  return res.stdout.trim();
}

async function initBareRemote(root: string, name: string): Promise<string> {
  const dir = path.join(root, `${name}.git`);
  const res = await runGit(root, ['init', '--bare', '--initial-branch=main', dir]);
  if (res.exitCode !== 0) throw new Error(res.stderr);
  return dir;
}

async function makeLocalWorkingRepo(root: string, name: string): Promise<string> {
  const dir = path.join(root, name);
  await gitOk(root, ['init', '--initial-branch=main', dir]);
  await gitOk(dir, ['config', 'user.email', 'test@gitsync.local']);
  await gitOk(dir, ['config', 'user.name', 'GitSync Test']);
  return dir;
}

async function commitFile(dir: string, filename: string, content: string, message: string): Promise<string> {
  writeFileSync(path.join(dir, filename), content, 'utf8');
  await gitOk(dir, ['add', filename]);
  await gitOk(dir, ['commit', '-m', message]);
  return gitOk(dir, ['rev-parse', 'HEAD']);
}

async function listRemoteBranches(bareDir: string): Promise<Record<string, string>> {
  const out = await gitOk(bareDir, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads']);
  const result: Record<string, string> = {};
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [name, sha] = line.trim().split(' ');
    result[name] = sha;
  }
  return result;
}

async function listRemoteTags(bareDir: string): Promise<Record<string, string>> {
  const out = await gitOk(bareDir, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/tags']);
  const result: Record<string, string> = {};
  for (const line of out.split('\n')) {
    if (!line.trim()) continue;
    const [name, sha] = line.trim().split(' ');
    result[name] = sha;
  }
  return result;
}

function makeLocalProvider(
  root: string,
  reposMap: Map<string, RemoteRepo[]>,
  supportsPrivateRepos: boolean
): GitProvider {
  return {
    supportsPrivateRepos,
    async verifyAuth(profile) {
      return { valid: true, username: profile.username };
    },
    async listRepos(profile: Profile) {
      return { repos: reposMap.get(profile.id) ?? [] };
    },
    async getRepoRefs(_profile, _creds, repo) {
      const branchesObj = await listRemoteBranches(repo.cloneUrlHttps);
      const tagsObj = await listRemoteTags(repo.cloneUrlHttps);
      return {
        branches: Object.entries(branchesObj).map(([name, sha]) => ({ name, sha })),
        tags: Object.entries(tagsObj).map(([name, sha]) => ({ name, sha })),
        defaultBranch: repo.defaultBranch,
      };
    },
    async createRepo(profile: Profile, _creds: ProfileCredentials, options: CreateRepoOptions) {
      const bareDir = await initBareRemote(root, `${profile.id}-${options.name}`);
      const repo: RemoteRepo = {
        remoteId: bareDir,
        profileId: profile.id,
        provider: profile.provider,
        name: options.name,
        fullName: `${profile.username}/${options.name}`,
        description: options.description ?? '',
        isPrivate: Boolean(options.isPrivate),
        isFork: false,
        isArchived: false,
        defaultBranch: options.defaultBranch ?? 'main',
        cloneUrlHttps: bareDir,
        cloneUrlSsh: bareDir,
        webUrl: `file://${bareDir}`,
      };
      const current = reposMap.get(profile.id) ?? [];
      reposMap.set(profile.id, [...current, repo]);
      return { repo };
    },
    async getGitTransportAuth(_profile, _creds, repo) {
      return {
        auth: {
          remoteUrl: repo.cloneUrlHttps,
          secretsToRedact: [],
        },
      };
    },
  };
}

describe('sync-engine end-to-end with real git repositories', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('syncs one-way main_only vs all branches + tags, and auto-creates missing target repo', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-e2e-'));
    tempDirs.push(tmp);

    const db = createDb(path.join(tmp, 'data'));
    const profA = db.createProfile(
      { name: 'GitHub', provider: 'github', username: 'alice' },
      { token: 'tok-a' }
    );
    const profB = db.createProfile(
      { name: 'Tangled', provider: 'tangled', username: 'alice.bsky.social' },
      { token: 'tok-b' }
    );

    // Seed remote A with main, feature branch, and a tag
    const bareA = await initBareRemote(tmp, 'remoteA-demo');
    const work = await makeLocalWorkingRepo(tmp, 'workA');
    const mainSha = await commitFile(work, 'README.md', '# Demo\n', 'initial commit');
    await gitOk(work, ['tag', 'v1.0.0']);
    await gitOk(work, ['checkout', '-b', 'feature/x']);
    const featSha = await commitFile(work, 'feat.txt', 'hello\n', 'feature commit');
    await gitOk(work, ['remote', 'add', 'origin', bareA]);
    await gitOk(work, ['push', 'origin', 'main', 'feature/x', '--tags']);

    const reposMap = new Map<string, RemoteRepo[]>([
      [
        profA.id,
        [
          {
            remoteId: 'a1',
            profileId: profA.id,
            provider: 'github',
            name: 'demo',
            fullName: 'alice/demo',
            description: 'Demo repo',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareA,
            cloneUrlSsh: bareA,
            webUrl: `file://${bareA}`,
          },
        ],
      ],
      [profB.id, []], // Missing on B!
    ]);

    const providerA = makeLocalProvider(tmp, reposMap, true);
    const providerB = makeLocalProvider(tmp, reposMap, false);
    const resolveProvider = (type: Profile['provider']) => (type === 'github' ? providerA : providerB);

    // 1. One-way main_only with autoCreateMissing
    const rule = db.upsertSyncRule({
      repoSlug: 'demo',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'main_only',
      syncTags: false,
      autoCreateMissing: true,
    });

    const run1 = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run1.status).toBe('success');

    const createdB = reposMap.get(profB.id)?.[0];
    expect(createdB).toBeDefined();
    expect(await listRemoteBranches(createdB!.cloneUrlHttps)).toEqual({ main: mainSha });
    expect(await listRemoteTags(createdB!.cloneUrlHttps)).toEqual({});

    // 2. Switch to all branches + tags and sync again
    db.upsertSyncRule({
      id: rule.id,
      repoSlug: 'demo',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
      syncTags: true,
      autoCreateMissing: true,
    });

    const run2 = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run2.status).toBe('success');
    expect(await listRemoteBranches(createdB!.cloneUrlHttps)).toEqual({
      main: mainSha,
      'feature/x': featSha,
    });
    expect(await listRemoteTags(createdB!.cloneUrlHttps)).toEqual({ 'v1.0.0': mainSha });

    db.close();
  });

  it('handles bidirectional fast-forward sync AND safely detects true divergence conflicts', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-bidi-'));
    tempDirs.push(tmp);

    const db = createDb(path.join(tmp, 'data'));
    const profA = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const profB = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    const bareA = await initBareRemote(tmp, 'A-app');
    const bareB = await initBareRemote(tmp, 'B-app');

    // Common base commit on both A and B
    const workA = await makeLocalWorkingRepo(tmp, 'workA');
    await commitFile(workA, 'base.txt', 'v1\n', 'base');
    await gitOk(workA, ['remote', 'add', 'a', bareA]);
    await gitOk(workA, ['remote', 'add', 'b', bareB]);
    await gitOk(workA, ['push', 'a', 'main']);
    await gitOk(workA, ['push', 'b', 'main']);

    // Side A advances main + adds branch from-a
    const mainASha = await commitFile(workA, 'a.txt', 'from a\n', 'advance main on A');
    await gitOk(workA, ['push', 'a', 'main']);
    await gitOk(workA, ['checkout', '-b', 'from-a']);
    const branchASha = await commitFile(workA, 'fa.txt', 'fa\n', 'branch on A');
    await gitOk(workA, ['push', 'a', 'from-a']);

    // Side B adds branch from-b
    const workB = path.join(tmp, 'workB');
    await gitOk(tmp, ['clone', bareB, workB]);
    await gitOk(workB, ['config', 'user.email', 'test@gitsync.local']);
    await gitOk(workB, ['config', 'user.name', 'GitSync Test']);
    await gitOk(workB, ['checkout', '-b', 'from-b']);
    const branchBSha = await commitFile(workB, 'fb.txt', 'fb\n', 'branch on B');
    await gitOk(workB, ['push', 'origin', 'from-b']);

    const reposMap = new Map<string, RemoteRepo[]>([
      [
        profA.id,
        [
          {
            remoteId: 'a',
            profileId: profA.id,
            provider: 'github',
            name: 'app',
            fullName: 'alice/app',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareA,
            cloneUrlSsh: bareA,
            webUrl: `file://${bareA}`,
          },
        ],
      ],
      [
        profB.id,
        [
          {
            remoteId: 'b',
            profileId: profB.id,
            provider: 'tangled',
            name: 'app',
            fullName: 'alice.tngl.sh/app',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareB,
            cloneUrlSsh: bareB,
            webUrl: `file://${bareB}`,
          },
        ],
      ],
    ]);

    const providerA = makeLocalProvider(tmp, reposMap, true);
    const providerB = makeLocalProvider(tmp, reposMap, false);
    const resolveProvider = (type: Profile['provider']) => (type === 'github' ? providerA : providerB);

    const rule = db.upsertSyncRule({
      repoSlug: 'app',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'bidirectional',
      branchScope: 'all',
      syncTags: false,
      autoCreateMissing: false,
    });

    // Sync 1: fast-forwards main A->B, creates from-a on B, creates from-b on A!
    const run1 = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run1.status).toBe('success');

    const expected = { main: mainASha, 'from-a': branchASha, 'from-b': branchBSha };
    expect(await listRemoteBranches(bareA)).toEqual(expected);
    expect(await listRemoteBranches(bareB)).toEqual(expected);

    // Now create a TRUE divergence on `main`: different commits on A and B!
    await gitOk(workA, ['checkout', 'main']);
    const divergeA = await commitFile(workA, 'conflict.txt', 'side A\n', 'diverge A');
    await gitOk(workA, ['push', 'a', 'main']);

    await gitOk(workB, ['fetch', 'origin']);
    await gitOk(workB, ['checkout', 'main']);
    await gitOk(workB, ['reset', '--hard', 'origin/main']);
    const divergeB = await commitFile(workB, 'conflict.txt', 'side B\n', 'diverge B');
    await gitOk(workB, ['push', 'origin', 'main']);

    const run2 = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run2.status).toBe('conflict');
    expect(run2.changes.some((c) => c.ref === 'refs/heads/main' && c.action === 'conflict')).toBe(true);

    // Neither side was clobbered!
    expect((await listRemoteBranches(bareA)).main).toBe(divergeA);
    expect((await listRemoteBranches(bareB)).main).toBe(divergeB);

    db.close();
  });

  it('blocks mirroring a private repo to a public-only provider unless allowPublicMirror is explicitly enabled', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-priv-'));
    tempDirs.push(tmp);

    const db = createDb(path.join(tmp, 'data'));
    const profA = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const profB = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    const bareA = await initBareRemote(tmp, 'A-secret');
    const reposMap = new Map<string, RemoteRepo[]>([
      [
        profA.id,
        [
          {
            remoteId: 'a',
            profileId: profA.id,
            provider: 'github',
            name: 'secret',
            fullName: 'alice/secret',
            description: '',
            isPrivate: true,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareA,
            cloneUrlSsh: bareA,
            webUrl: `file://${bareA}`,
          },
        ],
      ],
      [profB.id, []],
    ]);

    const providerA = makeLocalProvider(tmp, reposMap, true);
    const providerB = makeLocalProvider(tmp, reposMap, false);
    const resolveProvider = (type: Profile['provider']) => (type === 'github' ? providerA : providerB);

    const rule = db.upsertSyncRule({
      repoSlug: 'secret',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
      autoCreateMissing: true,
      allowPublicMirror: false,
    });

    const run = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run.status).toBe('error');
    expect(run.summary).toContain('PRIVATE');
    expect(reposMap.get(profB.id)).toHaveLength(0);

    db.close();
  });

  it('prunes deleted branches on one-way sync while protecting default branch, and detects Git LFS pointers', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-prune-'));
    tempDirs.push(tmp);

    const db = createDb(path.join(tmp, 'data'));
    const profA = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const profB = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    const bareA = await initBareRemote(tmp, 'A-prune');
    const bareB = await initBareRemote(tmp, 'B-prune');

    // Create repo with .gitattributes containing LFS + main + stale branch
    const work = await makeLocalWorkingRepo(tmp, 'workPrune');
    const mainSha = await commitFile(work, '.gitattributes', '*.bin filter=lfs diff=lfs merge=lfs -text\n', 'add lfs attrs');
    await gitOk(work, ['remote', 'add', 'a', bareA]);
    await gitOk(work, ['remote', 'add', 'b', bareB]);
    await gitOk(work, ['push', 'a', 'main']);
    await gitOk(work, ['push', 'b', 'main']);

    await gitOk(work, ['checkout', '-b', 'stale-branch']);
    await commitFile(work, 'old.txt', 'old\n', 'stale commit');
    // Push stale-branch ONLY to B (simulating it was deleted on A)
    await gitOk(work, ['push', 'b', 'stale-branch']);

    const reposMap = new Map<string, RemoteRepo[]>([
      [
        profA.id,
        [
          {
            remoteId: 'a',
            profileId: profA.id,
            provider: 'github',
            name: 'prune-demo',
            fullName: 'alice/prune-demo',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareA,
            cloneUrlSsh: bareA,
            webUrl: `file://${bareA}`,
          },
        ],
      ],
      [
        profB.id,
        [
          {
            remoteId: 'b',
            profileId: profB.id,
            provider: 'tangled',
            name: 'prune-demo',
            fullName: 'alice.tngl.sh/prune-demo',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareB,
            cloneUrlSsh: bareB,
            webUrl: `file://${bareB}`,
          },
        ],
      ],
    ]);

    const providerA = makeLocalProvider(tmp, reposMap, true);
    const providerB = makeLocalProvider(tmp, reposMap, false);
    const resolveProvider = (type: Profile['provider']) => (type === 'github' ? providerA : providerB);

    const rule = db.upsertSyncRule({
      repoSlug: 'prune-demo',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
      pruneDeletedBranches: true,
    });

    const run = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run.status).toBe('success');
    expect(run.changes.some((c) => c.ref === 'refs/heads/stale-branch' && c.action === 'deleted')).toBe(true);
    expect(run.logs.some((l) => l.includes('Git LFS'))).toBe(true);
    expect(await listRemoteBranches(bareB)).toEqual({ main: mainSha });

    db.close();
  });

  it('handles empty source repository cleanly without failing', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-empty-'));
    tempDirs.push(tmp);

    const db = createDb(path.join(tmp, 'data'));
    const profA = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const profB = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    const bareA = await initBareRemote(tmp, 'A-empty');
    const bareB = await initBareRemote(tmp, 'B-empty');

    const reposMap = new Map<string, RemoteRepo[]>([
      [
        profA.id,
        [
          {
            remoteId: 'a',
            profileId: profA.id,
            provider: 'github',
            name: 'empty-repo',
            fullName: 'alice/empty-repo',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareA,
            cloneUrlSsh: bareA,
            webUrl: `file://${bareA}`,
          },
        ],
      ],
      [
        profB.id,
        [
          {
            remoteId: 'b',
            profileId: profB.id,
            provider: 'tangled',
            name: 'empty-repo',
            fullName: 'alice.tngl.sh/empty-repo',
            description: '',
            isPrivate: false,
            isFork: false,
            isArchived: false,
            defaultBranch: 'main',
            cloneUrlHttps: bareB,
            cloneUrlSsh: bareB,
            webUrl: `file://${bareB}`,
          },
        ],
      ],
    ]);

    const providerA = makeLocalProvider(tmp, reposMap, true);
    const providerB = makeLocalProvider(tmp, reposMap, false);
    const resolveProvider = (type: Profile['provider']) => (type === 'github' ? providerA : providerB);

    const rule = db.upsertSyncRule({
      repoSlug: 'empty-repo',
      profileAId: profA.id,
      profileBId: profB.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
    });

    const run = await runSyncRule({ db, dataDir: path.join(tmp, 'data'), resolveProvider }, rule.id);
    expect(run.status).toBe('success');
    expect(run.summary).toContain('empty');

    db.close();
  });

  it('classifies common git errors into actionable hints', () => {
    expect(diagnoseGitError('remote: error: GH006: Protected branch update failed')).toContain('protected');
    expect(diagnoseGitError('Permission denied (publickey).')).toContain('SSH');
    expect(diagnoseGitError('! [rejected] main -> main (non-fast-forward)')).toContain('force-push');
    expect(diagnoseGitError('fatal: Authentication failed for https://...')).toContain('Authentication');
    expect(diagnoseGitError('error: RPC failed; HTTP 413 curl 22 The requested URL returned error: 413')).toContain('SSH');
  });

  it('marks orphaned running sync runs as interrupted on startup', () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'gitsync-interrupted-'));
    tempDirs.push(tmp);
    const db = createDb(tmp);
    db.insertSyncRun({
      id: 'orphan-1',
      ruleId: 'r1',
      repoSlug: 'big-repo',
      profileAId: 'a',
      profileBId: 'b',
      direction: 'a_to_b',
      branchScope: 'all',
      dryRun: false,
      trigger: 'scheduler',
      status: 'running',
      summary: 'Starting sync…',
      changes: [],
      logs: [],
      startedAt: '2026-12-07T17:00:00.000Z',
    });
    expect(db.markInterruptedRuns()).toBe(1);
    const updated = db.getSyncRun('orphan-1');
    expect(updated?.status).toBe('error');
    expect(updated?.summary).toContain('Interrupted');
    expect(updated?.finishedAt).toBeDefined();
    db.close();
  });
});
