import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  Profile,
  ProfileCredentials,
  RemoteRepo,
  SyncEvent,
  SyncRefChange,
  SyncRule,
  SyncRun,
  SyncRunStatus,
  SyncTrigger,
} from '../shared/types.js';
import { getDataDir } from './crypto.js';
import { DEFAULT_USER_ID, type GitSyncDb } from './db.js';
import { getProvider } from './providers/index.js';
import type { GitProvider, GitTransportAuth } from './providers/types.js';

const execFileAsync = promisify(execFile);

export const syncEventBus = new EventEmitter();
syncEventBus.setMaxListeners(100);

const activeRuleLocks = new Set<string>();

export interface SyncEngineDeps {
  db: GitSyncDb;
  dataDir?: string;
  resolveProvider?: (type: Profile['provider']) => GitProvider;
  onRunFinished?: (run: SyncRun) => void | Promise<void>;
}

export function diagnoseGitError(stderr: string): string | null {
  const s = stderr.toLowerCase();
  if (s.includes('protected branch') || s.includes('gh006') || s.includes('pre-receive hook declined')) {
    return 'Target branch is protected. Adjust branch protection rules or use a token with bypass rights.';
  }
  if (s.includes('non-fast-forward') || s.includes('fetch first') || s.includes('[rejected]')) {
    return 'Target branch has commits not present on source. Merge locally or enable force-push (one-way only).';
  }
  if (s.includes('permission denied (publickey)') || s.includes('host key verification failed')) {
    return 'SSH authentication failed. Verify the SSH key is registered on the target server.';
  }
  if (s.includes('authentication failed') || s.includes('invalid username or password') || s.includes('401') || s.includes('403')) {
    return 'Authentication rejected. Re-verify your token or App Password in Profiles.';
  }
  if (s.includes('repository not found') || s.includes('404')) {
    return 'Repository not found on remote. Check repository permissions or enable Auto-create missing repo.';
  }
  if (s.includes('http 413') || s.includes('error: 413') || s.includes('payload too large')) {
    return 'Remote HTTPS proxy rejected the push size (HTTP 413 Payload Too Large). Switch this profile to SSH transport (Profiles → Edit) to push large repositories without HTTP size limits.';
  }
  if (s.includes('429') || s.includes('rate limit')) {
    return 'Provider API rate limit reached. Wait a few minutes and retry.';
  }
  return null;
}

function isBenignEmptyFetch(stderr: string): boolean {
  const s = stderr.toLowerCase();
  return (
    s.includes('empty repository') ||
    s.includes("couldn't find remote ref") ||
    s.includes('no matching refs')
  );
}

async function detectLfsPointers(repoDir: string, sha: string): Promise<boolean> {
  const res = await runGit(repoDir, ['show', `${sha}:.gitattributes`]);
  if (res.exitCode !== 0) return false;
  return res.stdout.includes('filter=lfs');
}

export interface RunSyncOptions {
  dryRun?: boolean;
  trigger?: SyncTrigger;
}

function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length > 0) {
      out = out.split(secret).join('***');
    }
  }
  return out;
}

function shellQuoteSingle(val: string): string {
  return `'${val.replace(/'/g, `'\\''`)}'`;
}

export async function runGit(
  cwd: string,
  args: string[],
  auth?: GitTransportAuth
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  const fullArgs: string[] = [];
  const secrets = auth?.secretsToRedact ?? [];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };

  let askPassPath: string | undefined;

  if (auth?.httpHeaders) {
    for (const [key, value] of Object.entries(auth.httpHeaders)) {
      fullArgs.push('-c', `http.extraHeader=${key}: ${value}`);
    }
  }

  if (auth?.basicAuth) {
    const tmpDir = path.join(os.tmpdir(), 'gitsync-askpass');
    mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
    askPassPath = path.join(tmpDir, `askpass-${randomUUID()}.sh`);
    const script = [
      '#!/bin/sh',
      'case "$1" in',
      '  *Username*|*username*) printf "%s\\n" "$GITSYNC_AUTH_USER" ;;',
      '  *) printf "%s\\n" "$GITSYNC_AUTH_PASS" ;;',
      'esac',
      '',
    ].join('\n');
    writeFileSync(askPassPath, script, { mode: 0o700 });
    chmodSync(askPassPath, 0o700);
    env.GIT_ASKPASS = askPassPath;
    env.GITSYNC_AUTH_USER = auth.basicAuth.username;
    env.GITSYNC_AUTH_PASS = auth.basicAuth.password;
  }

  if (auth?.sshKeyPath) {
    env.GIT_SSH_COMMAND = `ssh -i ${shellQuoteSingle(auth.sshKeyPath)} -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=accept-new`;
  } else if (auth?.remoteUrl && /^(git@|ssh:\/\/)/.test(auth.remoteUrl)) {
    env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new';
  }

  if (auth?.remoteUrl && /^https?:\/\//i.test(auth.remoteUrl)) {
    fullArgs.push('-c', 'http.postBuffer=524288000');
  }

  fullArgs.push(...args);

  try {
    const { stdout, stderr } = await execFileAsync('git', fullArgs, {
      cwd,
      env,
      maxBuffer: 16 * 1024 * 1024,
    });
    return {
      stdout: redactSecrets(stdout, secrets),
      stderr: redactSecrets(stderr, secrets),
      exitCode: 0,
    };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; code?: number | string; message?: string };
    return {
      stdout: redactSecrets(String(e.stdout ?? ''), secrets),
      stderr: redactSecrets(String(e.stderr ?? e.message ?? ''), secrets),
      exitCode: typeof e.code === 'number' ? e.code : 1,
    };
  } finally {
    if (askPassPath) {
      try {
        rmSync(askPassPath, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  }
}

async function ensureBareMirrorDir(dataDir: string, userId: string, key: string): Promise<string> {
  const safeUser = userId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeKey = key.replace(/[^a-zA-Z0-9._-]/g, '_');
  const repoDir = path.join(dataDir, 'repos', safeUser, `${safeKey}.git`);
  if (!existsSync(path.join(repoDir, 'HEAD'))) {
    mkdirSync(repoDir, { recursive: true });
    const res = await runGit(repoDir, ['init', '--bare']);
    if (res.exitCode !== 0) {
      throw new Error(`Failed to initialize bare cache repo: ${res.stderr}`);
    }
  }
  return repoDir;
}

async function listPrefixRefs(repoDir: string, prefix: string): Promise<Map<string, string>> {
  const res = await runGit(repoDir, [
    'for-each-ref',
    '--format=%(refname) %(objectname)',
    prefix,
  ]);
  const map = new Map<string, string>();
  if (res.exitCode !== 0) return map;
  for (const line of res.stdout.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const space = trimmed.indexOf(' ');
    if (space === -1) continue;
    const refname = trimmed.slice(0, space);
    const sha = trimmed.slice(space + 1).trim();
    if (refname.startsWith(prefix)) {
      map.set(refname.slice(prefix.length), sha);
    }
  }
  return map;
}

async function isAncestor(repoDir: string, ancestorSha: string, descendantSha: string): Promise<boolean> {
  const res = await runGit(repoDir, ['merge-base', '--is-ancestor', ancestorSha, descendantSha]);
  return res.exitCode === 0;
}

async function clearRefNamespace(repoDir: string, prefix: string): Promise<void> {
  const existing = await listPrefixRefs(repoDir, prefix);
  for (const name of existing.keys()) {
    await runGit(repoDir, ['update-ref', '-d', `${prefix}${name}`]);
  }
}

function selectTargetBranches(
  rule: SyncRule,
  branchesA: Map<string, string>,
  branchesB: Map<string, string>,
  defaultBranchA?: string,
  defaultBranchB?: string
): string[] {
  if (rule.branchScope === 'selected') {
    return Array.from(new Set(rule.branches.map((b) => b.trim()).filter(Boolean)));
  }

  if (rule.branchScope === 'main_only') {
    const explicit = rule.branches[0]?.trim();
    if (explicit) return [explicit];

    const preferred =
      rule.direction === 'b_to_a'
        ? defaultBranchB || defaultBranchA
        : defaultBranchA || defaultBranchB;

    if (preferred && (branchesA.has(preferred) || branchesB.has(preferred))) {
      return [preferred];
    }
    if (branchesA.has('main') || branchesB.has('main')) return ['main'];
    if (branchesA.has('master') || branchesB.has('master')) return ['master'];
    const first = branchesA.keys().next().value ?? branchesB.keys().next().value;
    return first ? [first] : [preferred || 'main'];
  }

  // 'all'
  const union = new Set<string>();
  if (rule.direction === 'a_to_b' || rule.direction === 'bidirectional') {
    for (const b of branchesA.keys()) union.add(b);
  }
  if (rule.direction === 'b_to_a' || rule.direction === 'bidirectional') {
    for (const b of branchesB.keys()) union.add(b);
  }
  return Array.from(union).sort();
}

function findRepoInList(repos: RemoteRepo[], slug: string, overrideName?: string): RemoteRepo | null {
  const target = (overrideName || slug).trim().toLowerCase();
  return repos.find((r) => r.name.toLowerCase() === target) ?? null;
}

export async function runSyncRule(
  deps: SyncEngineDeps,
  ruleId: string,
  options: RunSyncOptions = {}
): Promise<SyncRun> {
  const { db } = deps;
  const dataDir = deps.dataDir ?? getDataDir();
  const resolveProvider = deps.resolveProvider ?? getProvider;
  const dryRun = Boolean(options.dryRun);

  const rule = db.getSyncRule(ruleId);
  if (!rule) {
    throw new Error(`Sync rule not found: ${ruleId}`);
  }
  const userId = db.getSyncRuleUserId(ruleId) ?? DEFAULT_USER_ID;

  if (activeRuleLocks.has(ruleId)) {
    throw new Error(`Sync already running for ${rule.repoSlug}`);
  }
  activeRuleLocks.add(ruleId);

  const run: SyncRun = {
    id: randomUUID(),
    ruleId: rule.id,
    repoSlug: rule.repoSlug,
    profileAId: rule.profileAId,
    profileBId: rule.profileBId,
    direction: rule.direction,
    branchScope: rule.branchScope,
    dryRun,
    trigger: options.trigger ?? 'manual',
    status: 'running',
    summary: 'Starting sync…',
    changes: [],
    logs: [],
    startedAt: new Date().toISOString(),
  };

  db.insertSyncRun(run, userId);

  const emit = (event: SyncEvent) => {
    syncEventBus.emit('sync', { ...event, userId });
  };

  const log = (message: string, updateSummary = false) => {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${message}`;
    run.logs.push(line);
    if (updateSummary && run.status === 'running') {
      run.summary = message;
    }
    db.updateSyncRun(run);
    emit({
      type: 'log',
      runId: run.id,
      ruleId: rule.id,
      repoSlug: rule.repoSlug,
      timestamp: new Date().toISOString(),
      message: line,
    });
  };

  emit({
    type: 'run_started',
    runId: run.id,
    ruleId: rule.id,
    repoSlug: rule.repoSlug,
    timestamp: run.startedAt,
    run: { ...run },
  });

  try {
    const entryA = db.getProfileWithCredentials(rule.profileAId, userId);
    const entryB = db.getProfileWithCredentials(rule.profileBId, userId);
    if (!entryA || !entryB) {
      throw new Error('One or both profiles referenced by this sync rule no longer exist.');
    }

    const profileA = entryA.profile;
    const profileB = entryB.profile;
    let credsA: ProfileCredentials = { ...entryA.credentials };
    let credsB: ProfileCredentials = { ...entryB.credentials };

    const providerA = resolveProvider(profileA.provider);
    const providerB = resolveProvider(profileB.provider);

    const persistCreds = (
      profileId: string,
      current: ProfileCredentials,
      patch?: Partial<ProfileCredentials>
    ): ProfileCredentials => {
      if (!patch || Object.keys(patch).length === 0) return current;
      const merged = { ...current, ...patch };
      db.updateProfile(profileId, {}, merged);
      return merged;
    };

    log(
      `${dryRun ? '[DRY RUN] ' : ''}Syncing ${rule.repoSlug} between ${profileA.name} (${profileA.provider}) and ${profileB.name} (${profileB.provider}) — direction=${rule.direction}, scope=${rule.branchScope}`
    );

    // Resolve repository presence on A and B (from cache first, refresh if missing)
    const resolveRepo = async (
      profile: Profile,
      creds: ProfileCredentials,
      provider: GitProvider,
      overrideName?: string
    ): Promise<{ repo: RemoteRepo | null; creds: ProfileCredentials }> => {
      const cached = db.getRepoCache(profile.id);
      if (cached) {
        const hit = findRepoInList(cached.repos, rule.repoSlug, overrideName);
        if (hit) return { repo: hit, creds };
      }
      log(`Refreshing repository list for ${profile.name}…`);
      const listed = await provider.listRepos(profile, creds, { includeRefs: false });
      const nextCreds = persistCreds(profile.id, creds, listed.updatedCredentials);
      db.saveRepoCache(profile.id, listed.repos);
      return { repo: findRepoInList(listed.repos, rule.repoSlug, overrideName), creds: nextCreds };
    };

    const resA = await resolveRepo(profileA, credsA, providerA, rule.repoNameA);
    let repoA = resA.repo;
    credsA = resA.creds;

    const resB = await resolveRepo(profileB, credsB, providerB, rule.repoNameB);
    let repoB = resB.repo;
    credsB = resB.creds;

    if (!repoA && !repoB) {
      throw new Error(`Repository "${rule.repoSlug}" does not exist on either ${profileA.name} or ${profileB.name}.`);
    }

    // Check read-only write constraints
    if ((rule.direction === 'a_to_b' || rule.direction === 'bidirectional') && profileB.readOnly) {
      throw new Error(`Profile "${profileB.name}" is configured as read-only and cannot receive pushes.`);
    }
    if ((rule.direction === 'b_to_a' || rule.direction === 'bidirectional') && profileA.readOnly) {
      throw new Error(`Profile "${profileA.name}" is configured as read-only and cannot receive pushes.`);
    }

    // Privacy guard: private repo -> public-only provider (e.g. Tangled)
    const writingAtoB = rule.direction === 'a_to_b' || rule.direction === 'bidirectional';
    const writingBtoA = rule.direction === 'b_to_a' || rule.direction === 'bidirectional';

    if (writingAtoB && repoA?.isPrivate && !providerB.supportsPrivateRepos && !rule.allowPublicMirror) {
      throw new Error(
        `Blocked for safety: "${repoA.fullName}" is PRIVATE on ${profileA.name}, but ${profileB.name} (${profileB.provider}) only hosts public repositories. Enable "Allow public mirror" in sync preferences if you intend to publish it.`
      );
    }
    if (writingBtoA && repoB?.isPrivate && !providerA.supportsPrivateRepos && !rule.allowPublicMirror) {
      throw new Error(
        `Blocked for safety: "${repoB.fullName}" is PRIVATE on ${profileB.name}, but ${profileA.name} (${profileA.provider}) only hosts public repositories. Enable "Allow public mirror" in sync preferences if you intend to publish it.`
      );
    }

    // Handle missing repo creation
    let targetCreatedOnA = false;
    let targetCreatedOnB = false;

    if (!repoB && writingAtoB && repoA) {
      if (!rule.autoCreateMissing) {
        throw new Error(
          `Repository "${rule.repoNameB || repoA.name}" does not exist on ${profileB.name}. Enable "Auto-create missing repo" to provision it automatically.`
        );
      }
      const createPrivate =
        !providerB.supportsPrivateRepos
          ? false
          : rule.targetVisibility === 'private'
            ? true
            : rule.targetVisibility === 'public'
              ? false
              : repoA.isPrivate;

      if (dryRun) {
        log(`[DRY RUN] Would create repository "${rule.repoNameB || repoA.name}" (${createPrivate ? 'private' : 'public'}) on ${profileB.name}`);
        targetCreatedOnB = true;
      } else {
        log(`Creating repository "${rule.repoNameB || repoA.name}" (${createPrivate ? 'private' : 'public'}) on ${profileB.name}…`);
        const created = await providerB.createRepo(profileB, credsB, {
          name: rule.repoNameB || repoA.name,
          description: repoA.description,
          isPrivate: createPrivate,
          defaultBranch: repoA.defaultBranch || 'main',
        });
        credsB = persistCreds(profileB.id, credsB, created.updatedCredentials);
        repoB = created.repo;
        targetCreatedOnB = true;
        const cachedB = db.getRepoCache(profileB.id)?.repos ?? [];
        db.saveRepoCache(profileB.id, [...cachedB.filter((r) => r.name.toLowerCase() !== repoB!.name.toLowerCase()), repoB]);
        log(`Created ${repoB.fullName} (${repoB.webUrl})`);
      }
    }

    if (!repoA && writingBtoA && repoB) {
      if (!rule.autoCreateMissing) {
        throw new Error(
          `Repository "${rule.repoNameA || repoB.name}" does not exist on ${profileA.name}. Enable "Auto-create missing repo" to provision it automatically.`
        );
      }
      const createPrivate =
        !providerA.supportsPrivateRepos
          ? false
          : rule.targetVisibility === 'private'
            ? true
            : rule.targetVisibility === 'public'
              ? false
              : repoB.isPrivate;

      if (dryRun) {
        log(`[DRY RUN] Would create repository "${rule.repoNameA || repoB.name}" (${createPrivate ? 'private' : 'public'}) on ${profileA.name}`);
        targetCreatedOnA = true;
      } else {
        log(`Creating repository "${rule.repoNameA || repoB.name}" (${createPrivate ? 'private' : 'public'}) on ${profileA.name}…`);
        const created = await providerA.createRepo(profileA, credsA, {
          name: rule.repoNameA || repoB.name,
          description: repoB.description,
          isPrivate: createPrivate,
          defaultBranch: repoB.defaultBranch || 'main',
        });
        credsA = persistCreds(profileA.id, credsA, created.updatedCredentials);
        repoA = created.repo;
        targetCreatedOnA = true;
        const cachedA = db.getRepoCache(profileA.id)?.repos ?? [];
        db.saveRepoCache(profileA.id, [...cachedA.filter((r) => r.name.toLowerCase() !== repoA!.name.toLowerCase()), repoA]);
        log(`Created ${repoA.fullName} (${repoA.webUrl})`);
      }
    }

    if (!repoA && rule.direction === 'a_to_b') {
      throw new Error(`Source repository "${rule.repoSlug}" does not exist on ${profileA.name}.`);
    }
    if (!repoB && rule.direction === 'b_to_a') {
      throw new Error(`Source repository "${rule.repoSlug}" does not exist on ${profileB.name}.`);
    }

    const repoDir = await ensureBareMirrorDir(
      dataDir,
      userId,
      `${rule.profileAId}__${rule.profileBId}__${rule.repoSlug}`
    );

    await clearRefNamespace(repoDir, 'refs/remotes/side_a/');
    await clearRefNamespace(repoDir, 'refs/remotes/side_b/');
    await clearRefNamespace(repoDir, 'refs/tags_a/');
    await clearRefNamespace(repoDir, 'refs/tags_b/');

    // Fetch refs from side A
    if (repoA) {
      const fetchAuthRes = await providerA.getGitTransportAuth(profileA, credsA, repoA, 'fetch');
      credsA = persistCreds(profileA.id, credsA, fetchAuthRes.updatedCredentials);
      log(`Fetching refs from ${profileA.name} (${repoA.fullName})…`, true);
      const refspecs = ['+refs/heads/*:refs/remotes/side_a/*'];
      if (rule.syncTags) refspecs.push('+refs/tags/*:refs/tags_a/*');
      const fetchA = await runGit(
        repoDir,
        ['fetch', '--no-tags', '--prune', fetchAuthRes.auth.remoteUrl, ...refspecs],
        fetchAuthRes.auth
      );
      if (fetchA.exitCode !== 0 && !targetCreatedOnA && !isBenignEmptyFetch(fetchA.stderr)) {
        const hint = diagnoseGitError(fetchA.stderr);
        throw new Error(
          `Failed fetching from ${profileA.name}: ${fetchA.stderr.trim()}${hint ? ` — ${hint}` : ''}`
        );
      }
    }

    // Fetch refs from side B
    if (repoB) {
      const fetchAuthRes = await providerB.getGitTransportAuth(profileB, credsB, repoB, 'fetch');
      credsB = persistCreds(profileB.id, credsB, fetchAuthRes.updatedCredentials);
      log(`Fetching refs from ${profileB.name} (${repoB.fullName})…`, true);
      const refspecs = ['+refs/heads/*:refs/remotes/side_b/*'];
      if (rule.syncTags) refspecs.push('+refs/tags/*:refs/tags_b/*');
      const fetchB = await runGit(
        repoDir,
        ['fetch', '--no-tags', '--prune', fetchAuthRes.auth.remoteUrl, ...refspecs],
        fetchAuthRes.auth
      );
      if (fetchB.exitCode !== 0 && !targetCreatedOnB && !isBenignEmptyFetch(fetchB.stderr)) {
        const hint = diagnoseGitError(fetchB.stderr);
        throw new Error(
          `Failed fetching from ${profileB.name}: ${fetchB.stderr.trim()}${hint ? ` — ${hint}` : ''}`
        );
      }
    }

    const branchesA = await listPrefixRefs(repoDir, 'refs/remotes/side_a/');
    const branchesB = await listPrefixRefs(repoDir, 'refs/remotes/side_b/');
    const tagsA = rule.syncTags ? await listPrefixRefs(repoDir, 'refs/tags_a/') : new Map<string, string>();
    const tagsB = rule.syncTags ? await listPrefixRefs(repoDir, 'refs/tags_b/') : new Map<string, string>();

    log(
      `Fetched ${branchesA.size} branch(es) from ${profileA.name}, ${branchesB.size} branch(es) from ${profileB.name}`
    );

    // Handle empty source repo cleanly (unborn HEAD / 0 commits)
    if (
      (rule.direction === 'a_to_b' && branchesA.size === 0) ||
      (rule.direction === 'b_to_a' && branchesB.size === 0) ||
      (rule.direction === 'bidirectional' && branchesA.size === 0 && branchesB.size === 0)
    ) {
      run.status = 'success';
      run.summary = `${dryRun ? 'Dry run: ' : ''}Source repository is empty (0 branches)`;
      run.finishedAt = new Date().toISOString();
      log(run.summary);
      return run;
    }

    // Warn if Git LFS pointers are detected in .gitattributes
    const sampleSha =
      branchesA.get(repoA?.defaultBranch ?? 'main') ??
      branchesA.values().next().value ??
      branchesB.get(repoB?.defaultBranch ?? 'main') ??
      branchesB.values().next().value;
    if (sampleSha && (await detectLfsPointers(repoDir, sampleSha))) {
      log(
        'WARNING: .gitattributes uses Git LFS (filter=lfs). Standard git sync transfers pointer files only; LFS binary objects are not mirrored.'
      );
    }

    const targetBranches = selectTargetBranches(
      rule,
      branchesA,
      branchesB,
      repoA?.defaultBranch,
      repoB?.defaultBranch
    );

    interface PlannedPush {
      refspec: string;
      refDisplay: string;
      action: SyncRefChange['action'];
      oldSha?: string;
      newSha: string;
      detail?: string;
    }

    const pushesToB: PlannedPush[] = [];
    const pushesToA: PlannedPush[] = [];

    const planOneWayBranch = async (
      branch: string,
      srcBranches: Map<string, string>,
      dstBranches: Map<string, string>,
      srcPrefix: string,
      fromId: string,
      toId: string,
      pushList: PlannedPush[]
    ) => {
      const srcSha = srcBranches.get(branch);
      const dstSha = dstBranches.get(branch);
      if (!srcSha) {
        run.changes.push({
          ref: `refs/heads/${branch}`,
          action: 'skipped',
          fromProfileId: fromId,
          toProfileId: toId,
          detail: 'Branch not present on source',
        });
        return;
      }
      if (dstSha === srcSha) {
        run.changes.push({
          ref: `refs/heads/${branch}`,
          action: 'up_to_date',
          fromProfileId: fromId,
          toProfileId: toId,
          oldSha: dstSha,
          newSha: srcSha,
        });
        return;
      }
      if (!dstSha) {
        pushList.push({
          refspec: `${srcPrefix}${branch}:refs/heads/${branch}`,
          refDisplay: `refs/heads/${branch}`,
          action: 'created',
          newSha: srcSha,
        });
        return;
      }
      const ff = await isAncestor(repoDir, dstSha, srcSha);
      if (ff) {
        pushList.push({
          refspec: `${srcPrefix}${branch}:refs/heads/${branch}`,
          refDisplay: `refs/heads/${branch}`,
          action: 'fast_forwarded',
          oldSha: dstSha,
          newSha: srcSha,
        });
        return;
      }
      if (rule.forcePush) {
        pushList.push({
          refspec: `+${srcPrefix}${branch}:refs/heads/${branch}`,
          refDisplay: `refs/heads/${branch}`,
          action: 'pushed',
          oldSha: dstSha,
          newSha: srcSha,
          detail: 'Force-pushed diverged branch',
        });
      } else {
        run.changes.push({
          ref: `refs/heads/${branch}`,
          action: 'conflict',
          fromProfileId: fromId,
          toProfileId: toId,
          oldSha: dstSha,
          newSha: srcSha,
          detail: `Non-fast-forward update rejected (${dstSha.slice(0, 7)} vs ${srcSha.slice(0, 7)}). Enable force-push for one-way mirror or merge locally.`,
        });
        log(`CONFLICT on ${branch}: destination ${dstSha.slice(0, 7)} is not an ancestor of source ${srcSha.slice(0, 7)}`);
      }
    };

    for (const branch of targetBranches) {
      if (rule.direction === 'a_to_b') {
        await planOneWayBranch(
          branch,
          branchesA,
          branchesB,
          'refs/remotes/side_a/',
          profileA.id,
          profileB.id,
          pushesToB
        );
      } else if (rule.direction === 'b_to_a') {
        await planOneWayBranch(
          branch,
          branchesB,
          branchesA,
          'refs/remotes/side_b/',
          profileB.id,
          profileA.id,
          pushesToA
        );
      } else {
        // Bidirectional: fast-forward whichever side is behind, create missing, flag true divergence
        const shaA = branchesA.get(branch);
        const shaB = branchesB.get(branch);
        if (shaA && shaB && shaA === shaB) {
          run.changes.push({
            ref: `refs/heads/${branch}`,
            action: 'up_to_date',
            fromProfileId: profileA.id,
            toProfileId: profileB.id,
            oldSha: shaA,
            newSha: shaB,
          });
        } else if (shaA && !shaB) {
          pushesToB.push({
            refspec: `refs/remotes/side_a/${branch}:refs/heads/${branch}`,
            refDisplay: `refs/heads/${branch}`,
            action: 'created',
            newSha: shaA,
          });
        } else if (!shaA && shaB) {
          pushesToA.push({
            refspec: `refs/remotes/side_b/${branch}:refs/heads/${branch}`,
            refDisplay: `refs/heads/${branch}`,
            action: 'created',
            newSha: shaB,
          });
        } else if (shaA && shaB) {
          const aBehindB = await isAncestor(repoDir, shaA, shaB);
          const bBehindA = await isAncestor(repoDir, shaB, shaA);
          if (bBehindA) {
            pushesToB.push({
              refspec: `refs/remotes/side_a/${branch}:refs/heads/${branch}`,
              refDisplay: `refs/heads/${branch}`,
              action: 'fast_forwarded',
              oldSha: shaB,
              newSha: shaA,
            });
          } else if (aBehindB) {
            pushesToA.push({
              refspec: `refs/remotes/side_b/${branch}:refs/heads/${branch}`,
              refDisplay: `refs/heads/${branch}`,
              action: 'fast_forwarded',
              oldSha: shaA,
              newSha: shaB,
            });
          } else {
            run.changes.push({
              ref: `refs/heads/${branch}`,
              action: 'conflict',
              fromProfileId: profileA.id,
              toProfileId: profileB.id,
              oldSha: shaA,
              newSha: shaB,
              detail: `Diverged on both sides (${profileA.name}: ${shaA.slice(0, 7)}, ${profileB.name}: ${shaB.slice(0, 7)}). Merge locally before syncing.`,
            });
            log(
              `CONFLICT on ${branch}: diverged (${profileA.name}=${shaA.slice(0, 7)}, ${profileB.name}=${shaB.slice(0, 7)})`
            );
          }
        }
      }
    }

    // Plan one-way deleted branch pruning (only when branchScope === 'all', never deleting target default branch)
    if (rule.pruneDeletedBranches && rule.branchScope === 'all' && rule.direction !== 'bidirectional') {
      if (rule.direction === 'a_to_b') {
        const protectedDefault = repoB?.defaultBranch || repoA?.defaultBranch || 'main';
        for (const [branch, oldSha] of branchesB.entries()) {
          if (!branchesA.has(branch)) {
            if (branch === protectedDefault) {
              log(`Skipping prune of default branch "${branch}" on ${profileB.name}`);
              continue;
            }
            pushesToB.push({
              refspec: `:refs/heads/${branch}`,
              refDisplay: `refs/heads/${branch}`,
              action: 'deleted',
              oldSha,
              newSha: '0000000',
              detail: `Pruned stale branch deleted on ${profileA.name}`,
            });
          }
        }
      } else if (rule.direction === 'b_to_a') {
        const protectedDefault = repoA?.defaultBranch || repoB?.defaultBranch || 'main';
        for (const [branch, oldSha] of branchesA.entries()) {
          if (!branchesB.has(branch)) {
            if (branch === protectedDefault) {
              log(`Skipping prune of default branch "${branch}" on ${profileA.name}`);
              continue;
            }
            pushesToA.push({
              refspec: `:refs/heads/${branch}`,
              refDisplay: `refs/heads/${branch}`,
              action: 'deleted',
              oldSha,
              newSha: '0000000',
              detail: `Pruned stale branch deleted on ${profileB.name}`,
            });
          }
        }
      }
    }

    // Plan tag syncs
    if (rule.syncTags) {
      if (writingAtoB) {
        for (const [tag, shaA] of tagsA.entries()) {
          const shaB = tagsB.get(tag);
          if (!shaB) {
            pushesToB.push({
              refspec: `refs/tags_a/${tag}:refs/tags/${tag}`,
              refDisplay: `refs/tags/${tag}`,
              action: 'created',
              newSha: shaA,
            });
          } else if (shaB !== shaA) {
            if (rule.direction === 'a_to_b' && rule.forcePush) {
              pushesToB.push({
                refspec: `+refs/tags_a/${tag}:refs/tags/${tag}`,
                refDisplay: `refs/tags/${tag}`,
                action: 'pushed',
                oldSha: shaB,
                newSha: shaA,
                detail: 'Force-updated moved tag',
              });
            } else {
              run.changes.push({
                ref: `refs/tags/${tag}`,
                action: 'conflict',
                fromProfileId: profileA.id,
                toProfileId: profileB.id,
                oldSha: shaB,
                newSha: shaA,
                detail: 'Tag points to different commits on each server',
              });
            }
          }
        }
      }
      if (writingBtoA) {
        for (const [tag, shaB] of tagsB.entries()) {
          const shaA = tagsA.get(tag);
          if (!shaA) {
            pushesToA.push({
              refspec: `refs/tags_b/${tag}:refs/tags/${tag}`,
              refDisplay: `refs/tags/${tag}`,
              action: 'created',
              newSha: shaB,
            });
          } else if (shaA !== shaB && rule.direction === 'b_to_a' && rule.forcePush) {
            pushesToA.push({
              refspec: `+refs/tags_b/${tag}:refs/tags/${tag}`,
              refDisplay: `refs/tags/${tag}`,
              action: 'pushed',
              oldSha: shaA,
              newSha: shaB,
              detail: 'Force-updated moved tag',
            });
          }
        }
      }
    }

    const executePushes = async (
      targetProfile: Profile,
      targetCreds: ProfileCredentials,
      targetProvider: GitProvider,
      targetRepo: RemoteRepo | null,
      fromProfile: Profile,
      pushes: PlannedPush[]
    ): Promise<ProfileCredentials> => {
      if (pushes.length === 0) return targetCreds;

      if (dryRun) {
        for (const p of pushes) {
          log(
            `[DRY RUN] Would push ${p.refDisplay} (${p.action}${p.oldSha ? ` ${p.oldSha.slice(0, 7)}→` : ' '}${p.newSha.slice(0, 7)}) to ${targetProfile.name}`
          );
          run.changes.push({
            ref: p.refDisplay,
            action: p.action,
            fromProfileId: fromProfile.id,
            toProfileId: targetProfile.id,
            oldSha: p.oldSha,
            newSha: p.newSha,
            detail: p.detail ? `[dry-run] ${p.detail}` : '[dry-run]',
          });
        }
        return targetCreds;
      }

      if (!targetRepo) {
        throw new Error(`Target repo missing on ${targetProfile.name}`);
      }

      const pushAuthRes = await targetProvider.getGitTransportAuth(
        targetProfile,
        targetCreds,
        targetRepo,
        'push'
      );
      const nextCreds = persistCreds(targetProfile.id, targetCreds, pushAuthRes.updatedCredentials);

      log(`Pushing ${pushes.length} ref(s) to ${targetProfile.name} (${targetRepo.fullName})…`, true);
      let pushRes = await runGit(
        repoDir,
        ['push', pushAuthRes.auth.remoteUrl, ...pushes.map((p) => p.refspec)],
        pushAuthRes.auth
      );

      // Automatic fallback to SSH when an HTTPS reverse proxy rejects a large packfile (HTTP 413)
      const isHttp413 =
        pushRes.exitCode !== 0 &&
        targetProfile.transport === 'https' &&
        Boolean(targetRepo.cloneUrlSsh) &&
        /http 413|error:\s*413|payload too large/i.test(pushRes.stderr);

      if (isHttp413) {
        log(
          `HTTPS push hit HTTP 413 (payload too large) — retrying automatically over SSH (${targetRepo.cloneUrlSsh})…`,
          true
        );
        const sshAuthRes = await targetProvider.getGitTransportAuth(
          { ...targetProfile, transport: 'ssh' },
          nextCreds,
          targetRepo,
          'push'
        );
        pushRes = await runGit(
          repoDir,
          ['push', sshAuthRes.auth.remoteUrl, ...pushes.map((p) => p.refspec)],
          sshAuthRes.auth
        );
      }

      if (pushRes.exitCode !== 0) {
        const hint = diagnoseGitError(pushRes.stderr);
        const detail = hint ? `${pushRes.stderr.trim()} — ${hint}` : pushRes.stderr.trim();
        log(`Push to ${targetProfile.name} failed: ${detail}`);
        for (const p of pushes) {
          run.changes.push({
            ref: p.refDisplay,
            action: 'error',
            fromProfileId: fromProfile.id,
            toProfileId: targetProfile.id,
            oldSha: p.oldSha,
            newSha: p.newSha,
            detail,
          });
        }
      } else {
        for (const p of pushes) {
          log(
            `Pushed ${p.refDisplay} (${p.action}${p.oldSha ? ` ${p.oldSha.slice(0, 7)}→` : ' '}${p.newSha.slice(0, 7)}) → ${targetProfile.name}`
          );
          run.changes.push({
            ref: p.refDisplay,
            action: p.action,
            fromProfileId: fromProfile.id,
            toProfileId: targetProfile.id,
            oldSha: p.oldSha,
            newSha: p.newSha,
            detail: p.detail,
          });
        }
      }
      return nextCreds;
    };

    credsB = await executePushes(profileB, credsB, providerB, repoB, profileA, pushesToB);
    credsA = await executePushes(profileA, credsA, providerA, repoA, profileB, pushesToA);

    // Update cached branch refs for A and B immediately so Compare reflects the post-sync state
    if (!dryRun) {
      const applyChangesToMap = (
        base: Map<string, string>,
        targetProfileId: string
      ): Array<{ name: string; sha: string }> => {
        const next = new Map(base);
        for (const ch of run.changes) {
          if (ch.toProfileId !== targetProfileId || !ch.ref.startsWith('refs/heads/')) continue;
          const branch = ch.ref.slice('refs/heads/'.length);
          if (ch.action === 'created' || ch.action === 'fast_forwarded' || ch.action === 'pushed') {
            if (ch.newSha) next.set(branch, ch.newSha);
          } else if (ch.action === 'deleted') {
            next.delete(branch);
          }
        }
        return Array.from(next.entries())
          .map(([name, sha]) => ({ name, sha }))
          .sort((a, b) => a.name.localeCompare(b.name));
      };

      const updateCachedRepoBranches = (profileId: string, repo: RemoteRepo | null, base: Map<string, string>) => {
        if (!repo) return;
        const cached = db.getRepoCache(profileId);
        if (!cached) return;
        const updatedBranches = applyChangesToMap(base, profileId);
        const nextRepos = cached.repos.map((r) =>
          r.name.toLowerCase() === repo.name.toLowerCase()
            ? { ...r, branches: updatedBranches }
            : r
        );
        db.saveRepoCache(profileId, nextRepos);
      };

      updateCachedRepoBranches(profileA.id, repoA, branchesA);
      updateCachedRepoBranches(profileB.id, repoB, branchesB);
    }

    // Optional one-way default branch alignment
    if (!dryRun && rule.syncDefaultBranch && rule.direction !== 'bidirectional') {
      if (
        rule.direction === 'a_to_b' &&
        repoA?.defaultBranch &&
        repoB &&
        repoB.defaultBranch !== repoA.defaultBranch &&
        branchesA.has(repoA.defaultBranch) &&
        providerB.setDefaultBranch
      ) {
        try {
          log(`Updating default branch on ${profileB.name} to "${repoA.defaultBranch}"…`);
          const res = await providerB.setDefaultBranch(profileB, credsB, repoB, repoA.defaultBranch);
          credsB = persistCreds(profileB.id, credsB, res.updatedCredentials);
        } catch (err) {
          log(`Warning: could not update default branch on ${profileB.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (
        rule.direction === 'b_to_a' &&
        repoB?.defaultBranch &&
        repoA &&
        repoA.defaultBranch !== repoB.defaultBranch &&
        branchesB.has(repoB.defaultBranch) &&
        providerA.setDefaultBranch
      ) {
        try {
          log(`Updating default branch on ${profileA.name} to "${repoB.defaultBranch}"…`);
          const res = await providerA.setDefaultBranch(profileA, credsA, repoA, repoB.defaultBranch);
          credsA = persistCreds(profileA.id, credsA, res.updatedCredentials);
        } catch (err) {
          log(`Warning: could not update default branch on ${profileA.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }

    // Determine final run status
    const hasError = run.changes.some((c) => c.action === 'error');
    const hasConflict = run.changes.some((c) => c.action === 'conflict');
    const pushedCount = run.changes.filter(
      (c) =>
        c.action === 'created' ||
        c.action === 'fast_forwarded' ||
        c.action === 'pushed' ||
        c.action === 'deleted'
    ).length;
    const conflictCount = run.changes.filter((c) => c.action === 'conflict').length;
    const errorCount = run.changes.filter((c) => c.action === 'error').length;

    let status: SyncRunStatus = 'success';
    if (hasError && pushedCount > 0) status = 'partial';
    else if (hasError) status = 'error';
    else if (hasConflict) status = 'conflict';

    const prefix = dryRun ? 'Dry run: ' : '';
    if (status === 'success') {
      run.summary =
        pushedCount > 0
          ? `${prefix}Synced ${pushedCount} ref(s)${targetCreatedOnA || targetCreatedOnB ? ' (created missing repo)' : ''}`
          : `${prefix}Already up to date`;
    } else if (status === 'conflict') {
      run.summary = `${prefix}${pushedCount} synced, ${conflictCount} conflict(s) require manual merge`;
    } else if (status === 'partial') {
      run.summary = `${prefix}${pushedCount} synced, ${errorCount} failed`;
    } else {
      run.summary = `${prefix}Push failed (${errorCount} error(s))`;
    }

    run.status = status;
    run.finishedAt = new Date().toISOString();
    log(`Finished: ${run.summary}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    run.status = 'error';
    run.summary = msg;
    run.finishedAt = new Date().toISOString();
    log(`ERROR: ${msg}`);
  } finally {
    activeRuleLocks.delete(ruleId);
    db.updateSyncRun(run);
    if (!dryRun) {
      db.updateSyncRuleRunState(rule.id, {
        lastRunAt: run.finishedAt ?? new Date().toISOString(),
        lastStatus: run.status,
        lastMessage: run.summary,
      });
    }
    emit({
      type: 'run_finished',
      runId: run.id,
      ruleId: rule.id,
      repoSlug: rule.repoSlug,
      timestamp: run.finishedAt ?? new Date().toISOString(),
      run: { ...run },
    });
    if (!dryRun && deps.onRunFinished) {
      try {
        await deps.onRunFinished({ ...run });
      } catch {
        // Notification errors must never break sync completion
      }
    }
  }

  return run;
}

export function isRuleRunning(ruleId: string): boolean {
  return activeRuleLocks.has(ruleId);
}
