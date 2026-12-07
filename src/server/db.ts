import { randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { decryptJson, encryptJson, getDataDir } from './crypto.js';
import type {
  CreateProfileInput,
  Profile,
  ProfileCredentials,
  SyncRule,
  SyncRun,
  SyncRunStatus,
  UpdateProfileInput,
  UpsertSyncRuleInput,
  RemoteRepo,
} from '../shared/types.js';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  did TEXT,
  base_url TEXT,
  knot_url TEXT,
  transport TEXT NOT NULL DEFAULT 'https',
  ssh_key_path TEXT,
  encrypted_credentials TEXT,
  read_only INTEGER NOT NULL DEFAULT 0,
  avatar_url TEXT,
  last_verified_at TEXT,
  last_synced_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_rules (
  id TEXT PRIMARY KEY,
  repo_slug TEXT NOT NULL,
  profile_a_id TEXT NOT NULL,
  profile_b_id TEXT NOT NULL,
  repo_name_a TEXT,
  repo_name_b TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  direction TEXT NOT NULL DEFAULT 'bidirectional',
  branch_scope TEXT NOT NULL DEFAULT 'all',
  branches_json TEXT NOT NULL DEFAULT '[]',
  sync_tags INTEGER NOT NULL DEFAULT 1,
  auto_create_missing INTEGER NOT NULL DEFAULT 1,
  target_visibility TEXT NOT NULL DEFAULT 'match_source',
  allow_public_mirror INTEGER NOT NULL DEFAULT 0,
  force_push INTEGER NOT NULL DEFAULT 0,
  interval_minutes INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  last_status TEXT,
  last_message TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_rules_slug ON sync_rules (repo_slug);

CREATE TABLE IF NOT EXISTS sync_runs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  repo_slug TEXT NOT NULL,
  profile_a_id TEXT NOT NULL,
  profile_b_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  branch_scope TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  changes_json TEXT NOT NULL DEFAULT '[]',
  logs_json TEXT NOT NULL DEFAULT '[]',
  started_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sync_runs_started ON sync_runs (started_at DESC);

CREATE TABLE IF NOT EXISTS repo_cache (
  profile_id TEXT PRIMARY KEY,
  repos_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
`;

export interface ProfileMetaPatch {
  did?: string | null;
  avatarUrl?: string | null;
  lastVerifiedAt?: string | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

export interface Db {
  listProfiles(): Profile[];
  getProfile(id: string): Profile | null;
  getProfileWithCredentials(id: string): { profile: Profile; credentials: ProfileCredentials } | null;
  createProfile(input: CreateProfileInput, credentials: ProfileCredentials): Profile;
  updateProfile(
    id: string,
    patch: UpdateProfileInput & ProfileMetaPatch,
    credentialsPatch?: Partial<ProfileCredentials>
  ): Profile | null;
  deleteProfile(id: string): void;

  listSyncRules(): SyncRule[];
  getSyncRule(id: string): SyncRule | null;
  upsertSyncRule(input: UpsertSyncRuleInput): SyncRule;
  deleteSyncRule(id: string): void;
  updateSyncRuleRunState(
    id: string,
    state: { lastRunAt?: string; lastStatus?: SyncRunStatus; lastMessage?: string }
  ): void;

  insertSyncRun(run: SyncRun): SyncRun;
  updateSyncRun(run: SyncRun): void;
  listSyncRuns(limit?: number, repoSlug?: string): SyncRun[];
  getSyncRun(id: string): SyncRun | null;

  saveRepoCache(profileId: string, repos: RemoteRepo[]): void;
  getRepoCache(profileId: string): { repos: RemoteRepo[]; fetchedAt: string } | null;

  close(): void;
}

export type GitSyncDb = Db;

export function createDb(dataDir?: string): Db {
  const keyDir = dataDir && dataDir !== ':memory:' ? dataDir : undefined;
  const dbPath = dataDir === ':memory:' ? ':memory:' : path.join(dataDir ?? getDataDir(), 'gitsync.db');
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec('PRAGMA journal_mode = WAL;');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  sqlite.exec(SCHEMA);

  const now = () => new Date().toISOString();

  // ---------- profiles ----------

  interface ProfileRow {
    id: string;
    name: string;
    provider: string;
    username: string;
    did: string | null;
    base_url: string | null;
    knot_url: string | null;
    transport: string;
    ssh_key_path: string | null;
    encrypted_credentials: string | null;
    read_only: number;
    avatar_url: string | null;
    last_verified_at: string | null;
    last_synced_at: string | null;
    last_error: string | null;
    created_at: string;
    updated_at: string;
  }

  function rowToProfile(row: ProfileRow): Profile {
    return {
      id: row.id,
      name: row.name,
      provider: row.provider as Profile['provider'],
      username: row.username,
      did: row.did ?? undefined,
      baseUrl: row.base_url ?? undefined,
      knotUrl: row.knot_url ?? undefined,
      transport: row.transport as Profile['transport'],
      sshKeyPath: row.ssh_key_path ?? undefined,
      hasCredentials: Boolean(row.encrypted_credentials),
      readOnly: Boolean(row.read_only),
      avatarUrl: row.avatar_url ?? undefined,
      lastVerifiedAt: row.last_verified_at ?? undefined,
      lastSyncedAt: row.last_synced_at ?? undefined,
      lastError: row.last_error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  function readCredentials(encrypted: string | null): ProfileCredentials {
    if (!encrypted) {
      return {};
    }
    try {
      return decryptJson<ProfileCredentials>(encrypted, keyDir);
    } catch {
      // Key rotated or corrupted store: treat as no credentials rather than crashing.
      return {};
    }
  }

  function getProfileRow(id: string): ProfileRow | null {
    const stmt = sqlite.prepare('SELECT * FROM profiles WHERE id = ?');
    const row = stmt.get(id) as ProfileRow | undefined;
    return row ?? null;
  }

  const listProfiles = (): Profile[] =>
    (sqlite.prepare('SELECT * FROM profiles ORDER BY created_at ASC').all() as unknown as ProfileRow[]).map(
      rowToProfile
    );

  const getProfile = (id: string): Profile | null => {
    const row = getProfileRow(id);
    return row ? rowToProfile(row) : null;
  };

  const getProfileWithCredentials = (
    id: string
  ): { profile: Profile; credentials: ProfileCredentials } | null => {
    const row = getProfileRow(id);
    if (!row) return null;
    return { profile: rowToProfile(row), credentials: readCredentials(row.encrypted_credentials) };
  };

  const createProfile = (input: CreateProfileInput, credentials: ProfileCredentials): Profile => {
    const timestamp = now();
    const id = randomUUID();
    // hasCredentials reflects whether a usable token is stored.
    const hasCreds = Boolean(credentials.token || credentials.accessJwt);
    const encrypted = hasCreds ? encryptJson(credentials, keyDir) : null;
    sqlite
      .prepare(
        `INSERT INTO profiles
          (id, name, provider, username, did, base_url, knot_url, transport, ssh_key_path,
           encrypted_credentials, read_only, avatar_url, last_verified_at, last_synced_at,
           last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.provider,
        input.username ?? '',
        credentials.did ?? null,
        input.baseUrl ?? null,
        input.knotUrl ?? null,
        input.transport ?? 'https',
        input.sshKeyPath ?? null,
        encrypted,
        input.readOnly ? 1 : 0,
        null,
        null,
        null,
        null,
        timestamp,
        timestamp
      );
    const row = getProfileRow(id);
    if (!row) throw new Error(`Profile ${id} disappeared right after insert`);
    // rowToProfile derives hasCredentials from encrypted_credentials; for a
    // read-only profile with no token the stored value is null, which matches.
    return rowToProfile(row);
  };

  const updateProfile = (
    id: string,
    patch: UpdateProfileInput & ProfileMetaPatch,
    credentialsPatch?: Partial<ProfileCredentials>
  ): Profile | null => {
    const row = getProfileRow(id);
    if (!row) return null;

    const sets: string[] = [];
    const values: SQLInputValue[] = [];
    const push = (column: string, value: SQLInputValue) => {
      sets.push(`${column} = ?`);
      values.push(value);
    };

    if (patch.name !== undefined) push('name', patch.name);
    if (patch.username !== undefined) push('username', patch.username);
    if (patch.baseUrl !== undefined) push('base_url', patch.baseUrl ?? null);
    if (patch.knotUrl !== undefined) push('knot_url', patch.knotUrl ?? null);
    if (patch.transport !== undefined) push('transport', patch.transport);
    if (patch.sshKeyPath !== undefined) push('ssh_key_path', patch.sshKeyPath ?? null);
    if (patch.readOnly !== undefined) push('read_only', patch.readOnly ? 1 : 0);
    if (patch.did !== undefined) push('did', patch.did ?? null);
    if (patch.avatarUrl !== undefined) push('avatar_url', patch.avatarUrl ?? null);
    if (patch.lastVerifiedAt !== undefined) push('last_verified_at', patch.lastVerifiedAt ?? null);
    if (patch.lastSyncedAt !== undefined) push('last_synced_at', patch.lastSyncedAt ?? null);
    if (patch.lastError !== undefined) push('last_error', patch.lastError ?? null);

    let credentials = readCredentials(row.encrypted_credentials);
    if (credentialsPatch) {
      credentials = { ...credentials, ...credentialsPatch };
      // Remove explicitly-cleared keys (undefined in the patch means "leave as-is",
      // so clearing a credential is done by passing an empty string, which we drop).
      for (const key of Object.keys(credentials) as Array<keyof ProfileCredentials>) {
        if (credentials[key] === '' || credentials[key] === undefined) {
          delete credentials[key];
        }
      }
      const hasCreds = Boolean(credentials.token || credentials.accessJwt);
      push('encrypted_credentials', hasCreds ? encryptJson(credentials, keyDir) : null);
    }

    push('updated_at', now());
    values.push(id);
    sqlite.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).run(...values);

    const updated = getProfileRow(id);
    return updated ? rowToProfile(updated) : null;
  };

  const deleteProfile = (id: string): void => {
    // Remove rules referencing this profile on either side first.
    sqlite
      .prepare('DELETE FROM sync_rules WHERE profile_a_id = ? OR profile_b_id = ?')
      .run(id, id);
    sqlite.prepare('DELETE FROM repo_cache WHERE profile_id = ?').run(id);
    sqlite.prepare('DELETE FROM profiles WHERE id = ?').run(id);
  };

  // ---------- sync rules ----------

  interface RuleRow {
    id: string;
    repo_slug: string;
    profile_a_id: string;
    profile_b_id: string;
    repo_name_a: string | null;
    repo_name_b: string | null;
    enabled: number;
    direction: string;
    branch_scope: string;
    branches_json: string;
    sync_tags: number;
    auto_create_missing: number;
    target_visibility: string;
    allow_public_mirror: number;
    force_push: number;
    interval_minutes: number;
    last_run_at: string | null;
    last_status: string | null;
    last_message: string | null;
    created_at: string;
    updated_at: string;
  }

  function rowToRule(row: RuleRow): SyncRule {
    return {
      id: row.id,
      repoSlug: row.repo_slug,
      profileAId: row.profile_a_id,
      profileBId: row.profile_b_id,
      repoNameA: row.repo_name_a ?? undefined,
      repoNameB: row.repo_name_b ?? undefined,
      enabled: Boolean(row.enabled),
      direction: row.direction as SyncRule['direction'],
      branchScope: row.branch_scope as SyncRule['branchScope'],
      branches: JSON.parse(row.branches_json) as string[],
      syncTags: Boolean(row.sync_tags),
      autoCreateMissing: Boolean(row.auto_create_missing),
      targetVisibility: row.target_visibility as SyncRule['targetVisibility'],
      allowPublicMirror: Boolean(row.allow_public_mirror),
      forcePush: Boolean(row.force_push),
      intervalMinutes: row.interval_minutes,
      lastRunAt: row.last_run_at ?? undefined,
      lastStatus: (row.last_status as SyncRunStatus | null) ?? undefined,
      lastMessage: row.last_message ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const getRuleRow = (id: string): RuleRow | null => {
    const row = sqlite.prepare('SELECT * FROM sync_rules WHERE id = ?').get(id) as
      | RuleRow
      | undefined;
    return row ?? null;
  };

  const listSyncRules = (): SyncRule[] =>
    (sqlite.prepare('SELECT * FROM sync_rules ORDER BY repo_slug ASC').all() as unknown as RuleRow[]).map(
      rowToRule
    );

  const getSyncRule = (id: string): SyncRule | null => {
    const row = getRuleRow(id);
    return row ? rowToRule(row) : null;
  };

  const upsertSyncRule = (input: UpsertSyncRuleInput): SyncRule => {
    const timestamp = now();
    if (input.id) {
      const existing = getRuleRow(input.id);
      if (existing) {
        sqlite
          .prepare(
            `UPDATE sync_rules SET
              repo_slug = ?, profile_a_id = ?, profile_b_id = ?, repo_name_a = ?, repo_name_b = ?,
              enabled = ?, direction = ?, branch_scope = ?, branches_json = ?, sync_tags = ?,
              auto_create_missing = ?, target_visibility = ?, allow_public_mirror = ?,
              force_push = ?, interval_minutes = ?, updated_at = ?
            WHERE id = ?`
          )
          .run(
            input.repoSlug.toLowerCase(),
            input.profileAId,
            input.profileBId,
            input.repoNameA ?? null,
            input.repoNameB ?? null,
            input.enabled ? 1 : 0,
            input.direction,
            input.branchScope,
            JSON.stringify(input.branches ?? []),
            (input.syncTags ?? true) ? 1 : 0,
            (input.autoCreateMissing ?? true) ? 1 : 0,
            input.targetVisibility ?? 'match_source',
            (input.allowPublicMirror ?? false) ? 1 : 0,
            (input.forcePush ?? false) ? 1 : 0,
            input.intervalMinutes ?? 0,
            timestamp,
            input.id
          );
        const updated = getRuleRow(input.id);
        if (updated) return rowToRule(updated);
      }
    }
    const id = input.id ?? randomUUID();
    sqlite
      .prepare(
        `INSERT INTO sync_rules
          (id, repo_slug, profile_a_id, profile_b_id, repo_name_a, repo_name_b, enabled,
           direction, branch_scope, branches_json, sync_tags, auto_create_missing,
           target_visibility, allow_public_mirror, force_push, interval_minutes,
           last_run_at, last_status, last_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.repoSlug.toLowerCase(),
        input.profileAId,
        input.profileBId,
        input.repoNameA ?? null,
        input.repoNameB ?? null,
        input.enabled ? 1 : 0,
        input.direction,
        input.branchScope,
        JSON.stringify(input.branches ?? []),
        (input.syncTags ?? true) ? 1 : 0,
        (input.autoCreateMissing ?? true) ? 1 : 0,
        input.targetVisibility ?? 'match_source',
        (input.allowPublicMirror ?? false) ? 1 : 0,
        (input.forcePush ?? false) ? 1 : 0,
        input.intervalMinutes ?? 0,
        null,
        null,
        null,
        timestamp,
        timestamp
      );
    const row = getRuleRow(id);
    if (!row) throw new Error(`Sync rule ${id} disappeared right after insert`);
    return rowToRule(row);
  };

  const deleteSyncRule = (id: string): void => {
    sqlite.prepare('DELETE FROM sync_rules WHERE id = ?').run(id);
  };

  const updateSyncRuleRunState = (
    id: string,
    state: { lastRunAt?: string; lastStatus?: SyncRunStatus; lastMessage?: string }
  ): void => {
    const row = getRuleRow(id);
    if (!row) return;
    sqlite
      .prepare('UPDATE sync_rules SET last_run_at = ?, last_status = ?, last_message = ?, updated_at = ? WHERE id = ?')
      .run(
        state.lastRunAt ?? row.last_run_at,
        state.lastStatus ?? row.last_status,
        state.lastMessage ?? row.last_message,
        now(),
        id
      );
  };

  // ---------- sync runs ----------

  interface RunRow {
    id: string;
    rule_id: string;
    repo_slug: string;
    profile_a_id: string;
    profile_b_id: string;
    direction: string;
    branch_scope: string;
    dry_run: number;
    status: string;
    summary: string;
    changes_json: string;
    logs_json: string;
    started_at: string;
    finished_at: string | null;
  }

  function rowToRun(row: RunRow): SyncRun {
    return {
      id: row.id,
      ruleId: row.rule_id,
      repoSlug: row.repo_slug,
      profileAId: row.profile_a_id,
      profileBId: row.profile_b_id,
      direction: row.direction as SyncRun['direction'],
      branchScope: row.branch_scope as SyncRun['branchScope'],
      dryRun: Boolean(row.dry_run),
      status: row.status as SyncRunStatus,
      summary: row.summary,
      changes: JSON.parse(row.changes_json) as SyncRun['changes'],
      logs: JSON.parse(row.logs_json) as string[],
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  const insertSyncRun = (run: SyncRun): SyncRun => {
    sqlite
      .prepare(
        `INSERT INTO sync_runs
          (id, rule_id, repo_slug, profile_a_id, profile_b_id, direction, branch_scope,
           dry_run, status, summary, changes_json, logs_json, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        run.ruleId,
        run.repoSlug,
        run.profileAId,
        run.profileBId,
        run.direction,
        run.branchScope,
        run.dryRun ? 1 : 0,
        run.status,
        run.summary,
        JSON.stringify(run.changes ?? []),
        JSON.stringify(run.logs ?? []),
        run.startedAt,
        run.finishedAt ?? null
      );
    return run;
  };

  const updateSyncRun = (run: SyncRun): void => {
    sqlite
      .prepare(
        `UPDATE sync_runs SET
          status = ?, summary = ?, changes_json = ?, logs_json = ?, finished_at = ?
        WHERE id = ?`
      )
      .run(
        run.status,
        run.summary,
        JSON.stringify(run.changes ?? []),
        JSON.stringify(run.logs ?? []),
        run.finishedAt ?? null,
        run.id
      );
  };

  const listSyncRuns = (limit = 50, repoSlug?: string): SyncRun[] => {
    const effectiveLimit = Math.max(1, limit);
    const rows = repoSlug
      ? (sqlite
          .prepare(
            'SELECT * FROM sync_runs WHERE repo_slug = ? ORDER BY started_at DESC LIMIT ?'
          )
          .all(repoSlug, effectiveLimit) as unknown as RunRow[])
      : (sqlite
          .prepare('SELECT * FROM sync_runs ORDER BY started_at DESC LIMIT ?')
          .all(effectiveLimit) as unknown as RunRow[]);
    return rows.map(rowToRun);
  };

  const getSyncRun = (id: string): SyncRun | null => {
    const row = sqlite.prepare('SELECT * FROM sync_runs WHERE id = ?').get(id) as
      | RunRow
      | undefined;
    return row ? rowToRun(row) : null;
  };

  // ---------- repo cache ----------

  const saveRepoCache = (profileId: string, repos: RemoteRepo[]): void => {
    sqlite
      .prepare(
        `INSERT INTO repo_cache (profile_id, repos_json, fetched_at)
         VALUES (?, ?, ?)
         ON CONFLICT (profile_id) DO UPDATE SET repos_json = excluded.repos_json, fetched_at = excluded.fetched_at`
      )
      .run(profileId, JSON.stringify(repos), now());
  };

  const getRepoCache = (profileId: string): { repos: RemoteRepo[]; fetchedAt: string } | null => {
    const row = sqlite
      .prepare('SELECT repos_json, fetched_at FROM repo_cache WHERE profile_id = ?')
      .get(profileId) as { repos_json: string; fetched_at: string } | undefined;
    if (!row) return null;
    return { repos: JSON.parse(row.repos_json) as RemoteRepo[], fetchedAt: row.fetched_at };
  };

  return {
    listProfiles,
    getProfile,
    getProfileWithCredentials,
    createProfile,
    updateProfile,
    deleteProfile,
    listSyncRules,
    getSyncRule,
    upsertSyncRule,
    deleteSyncRule,
    updateSyncRuleRunState,
    insertSyncRun,
    updateSyncRun,
    listSyncRuns,
    getSyncRun,
    saveRepoCache,
    getRepoCache,
    close: () => sqlite.close(),
  };
}

let defaultDb: Db | undefined;

/** Shared singleton database for the running server. */
export function getDb(): Db {
  if (!defaultDb) {
    defaultDb = createDb();
  }
  return defaultDb;
}

/** Close and reset the singleton (useful for tests). */
export function resetDb(): void {
  if (defaultDb) {
    defaultDb.close();
    defaultDb = undefined;
  }
}
