import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { decryptJson, encryptJson, getDataDir } from './crypto.js';
import type {
  AuthUser,
  CreateProfileInput,
  NotificationRecord,
  Profile,
  ProfileCredentials,
  RemoteRepo,
  SyncRule,
  SyncRun,
  SyncRunStatus,
  SyncTrigger,
  UpdateProfileInput,
  UpsertSyncRuleInput,
} from '../shared/types.js';

export const DEFAULT_USER_ID = 'default';
export const LEGACY_OWNER_USER_ID = 'legacy-owner';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  did TEXT NOT NULL UNIQUE,
  handle TEXT NOT NULL,
  display_name TEXT,
  avatar_url TEXT,
  pds_url TEXT,
  is_admin INTEGER NOT NULL DEFAULT 0,
  auth_method TEXT NOT NULL DEFAULT 'atproto_oauth',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions (user_id);

CREATE TABLE IF NOT EXISTS oauth_states (
  key TEXT PRIMARY KEY,
  value_encrypted TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_sessions (
  did TEXT PRIMARY KEY,
  value_encrypted TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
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
  user_id TEXT NOT NULL DEFAULT 'default',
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
  prune_deleted_branches INTEGER NOT NULL DEFAULT 0,
  sync_default_branch INTEGER NOT NULL DEFAULT 0,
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
  user_id TEXT NOT NULL DEFAULT 'default',
  rule_id TEXT NOT NULL,
  repo_slug TEXT NOT NULL,
  profile_a_id TEXT NOT NULL,
  profile_b_id TEXT NOT NULL,
  direction TEXT NOT NULL,
  branch_scope TEXT NOT NULL,
  dry_run INTEGER NOT NULL DEFAULT 0,
  trigger_source TEXT NOT NULL DEFAULT 'manual',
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

CREATE TABLE IF NOT EXISTS app_settings (
  user_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  encrypted INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS notification_log (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  channel TEXT NOT NULL,
  kind TEXT NOT NULL,
  repo_slug TEXT,
  fingerprint TEXT,
  message TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notification_log_created ON notification_log (created_at DESC);

CREATE TABLE IF NOT EXISTS drift_state (
  user_id TEXT NOT NULL,
  repo_slug TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  last_alerted_at TEXT NOT NULL,
  resolved_at TEXT,
  PRIMARY KEY (user_id, repo_slug)
);
`;

export interface ProfileMetaPatch {
  did?: string | null;
  avatarUrl?: string | null;
  lastVerifiedAt?: string | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

export interface QuerySyncRunsOptions {
  userId?: string;
  limit?: number;
  offset?: number;
  repoSlug?: string;
  status?: SyncRunStatus;
  trigger?: SyncTrigger;
  perRepo?: number;
}

export interface UpsertUserInput {
  did: string;
  handle: string;
  displayName?: string;
  avatarUrl?: string;
  pdsUrl?: string;
  isAdmin?: boolean;
  authMethod: 'atproto_oauth' | 'atproto_password';
}

export interface Db {
  // Users & sessions
  upsertUser(input: UpsertUserInput): AuthUser;
  getUserById(id: string): AuthUser | null;
  getUserByDid(did: string): AuthUser | null;
  listUsers(): AuthUser[];
  countUsers(): number;
  claimLegacyOwnerData(targetUserId: string): number;

  createUserSession(userId: string, ttlDays?: number): { sessionId: string; expiresAt: string };
  getUserBySessionId(sessionId: string): AuthUser | null;
  deleteUserSession(sessionId: string): void;
  pruneExpiredSessions(): number;

  // ATProto OAuth stores (encrypted at rest)
  getOAuthState(key: string): Record<string, unknown> | null;
  setOAuthState(key: string, value: Record<string, unknown>): void;
  deleteOAuthState(key: string): void;
  getOAuthSession(did: string): Record<string, unknown> | null;
  setOAuthSession(did: string, value: Record<string, unknown>): void;
  deleteOAuthSession(did: string): void;

  // Profiles
  listProfiles(userId?: string): Profile[];
  getProfile(id: string, userId?: string): Profile | null;
  getProfileWithCredentials(
    id: string,
    userId?: string
  ): { profile: Profile; credentials: ProfileCredentials } | null;
  createProfile(input: CreateProfileInput, credentials: ProfileCredentials, userId?: string): Profile;
  updateProfile(
    id: string,
    patch: UpdateProfileInput & ProfileMetaPatch,
    credentialsPatch?: Partial<ProfileCredentials>,
    userId?: string
  ): Profile | null;
  deleteProfile(id: string, userId?: string): boolean;

  // Sync rules
  listSyncRules(userId?: string): SyncRule[];
  getSyncRule(id: string, userId?: string): SyncRule | null;
  getSyncRuleUserId(id: string): string | null;
  upsertSyncRule(input: UpsertSyncRuleInput, userId?: string): SyncRule;
  deleteSyncRule(id: string, userId?: string): boolean;
  updateSyncRuleRunState(
    id: string,
    state: { lastRunAt?: string; lastStatus?: SyncRunStatus; lastMessage?: string },
    userId?: string
  ): void;

  // Sync runs
  insertSyncRun(run: SyncRun, userId?: string): SyncRun;
  updateSyncRun(run: SyncRun): void;
  markInterruptedRuns(): number;
  listSyncRuns(limit?: number, repoSlug?: string, userId?: string): SyncRun[];
  querySyncRuns(options?: QuerySyncRunsOptions): { runs: SyncRun[]; total: number; hasMore: boolean };
  getSyncRun(id: string, userId?: string): SyncRun | null;

  // Repo cache (keyed by profile_id, which belongs to a single user)
  saveRepoCache(profileId: string, repos: RemoteRepo[]): void;
  getRepoCache(profileId: string): { repos: RemoteRepo[]; fetchedAt: string } | null;

  // Settings
  getSetting<T>(key: string, userId?: string): T | null;
  setSetting<T>(key: string, value: T, encrypted?: boolean, userId?: string): void;

  // Notifications & drift state
  insertNotification(record: NotificationRecord, userId?: string): NotificationRecord;
  listNotifications(limit?: number, userId?: string): NotificationRecord[];

  getDriftState(
    repoSlug: string,
    userId?: string
  ): { repoSlug: string; fingerprint: string; lastAlertedAt: string; resolvedAt?: string } | null;
  listActiveDriftStates(
    userId?: string
  ): Array<{ repoSlug: string; fingerprint: string; lastAlertedAt: string }>;
  upsertDriftState(repoSlug: string, fingerprint: string, lastAlertedAt: string, userId?: string): void;
  markDriftResolved(repoSlug: string, resolvedAt: string, userId?: string): void;

  close(): void;
}

export type GitSyncDb = Db;

function tableColumns(sqlite: DatabaseSync, tableName: string): string[] {
  return (
    sqlite.prepare(`PRAGMA table_info(${tableName})`).all() as unknown as Array<{ name: string }>
  ).map((c) => c.name);
}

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

  // ---------- Safe additive migrations for existing single-user databases ----------
  const ruleCols = tableColumns(sqlite, 'sync_rules');
  if (!ruleCols.includes('prune_deleted_branches')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN prune_deleted_branches INTEGER NOT NULL DEFAULT 0;');
  }
  if (!ruleCols.includes('sync_default_branch')) {
    sqlite.exec('ALTER TABLE sync_rules ADD COLUMN sync_default_branch INTEGER NOT NULL DEFAULT 0;');
  }
  const runCols = tableColumns(sqlite, 'sync_runs');
  if (!runCols.includes('trigger_source')) {
    sqlite.exec("ALTER TABLE sync_runs ADD COLUMN trigger_source TEXT NOT NULL DEFAULT 'manual';");
  }

  // Multi-user migration: detect whether this is a legacy single-user DB lacking user_id columns
  const profileCols = tableColumns(sqlite, 'profiles');
  const notifCols = tableColumns(sqlite, 'notification_log');
  const settingsCols = tableColumns(sqlite, 'app_settings');
  const driftCols = tableColumns(sqlite, 'drift_state');

  const needsMultiUserMigration =
    !profileCols.includes('user_id') ||
    !ruleCols.includes('user_id') ||
    !runCols.includes('user_id') ||
    !notifCols.includes('user_id') ||
    !settingsCols.includes('user_id') ||
    !driftCols.includes('user_id');

  if (needsMultiUserMigration) {
    sqlite.exec('BEGIN IMMEDIATE;');
    try {
      if (!profileCols.includes('user_id')) {
        sqlite.exec(`ALTER TABLE profiles ADD COLUMN user_id TEXT NOT NULL DEFAULT '${LEGACY_OWNER_USER_ID}';`);
      }
      if (!ruleCols.includes('user_id')) {
        sqlite.exec(`ALTER TABLE sync_rules ADD COLUMN user_id TEXT NOT NULL DEFAULT '${LEGACY_OWNER_USER_ID}';`);
      }
      if (!runCols.includes('user_id')) {
        sqlite.exec(`ALTER TABLE sync_runs ADD COLUMN user_id TEXT NOT NULL DEFAULT '${LEGACY_OWNER_USER_ID}';`);
      }
      if (!notifCols.includes('user_id')) {
        sqlite.exec(
          `ALTER TABLE notification_log ADD COLUMN user_id TEXT NOT NULL DEFAULT '${LEGACY_OWNER_USER_ID}';`
        );
      }

      // Check whether any legacy data exists
      const profileCount = Number(
        (sqlite.prepare('SELECT COUNT(*) AS cnt FROM profiles').get() as { cnt: number }).cnt ?? 0
      );
      const settingsCount = Number(
        (sqlite.prepare('SELECT COUNT(*) AS cnt FROM app_settings').get() as { cnt: number }).cnt ?? 0
      );

      let ownerUserId = LEGACY_OWNER_USER_ID;

      if (profileCount > 0 || settingsCount > 0) {
        // Resolve the existing single-user owner from GITSYNC_OWNER_DID or an existing Tangled profile DID
        const envDid = process.env.GITSYNC_OWNER_DID?.trim();
        const tangledRow = sqlite
          .prepare(
            `SELECT username, did, base_url, avatar_url, encrypted_credentials
             FROM profiles
             WHERE provider = 'tangled' AND did IS NOT NULL AND did != ''
             ORDER BY created_at ASC
             LIMIT 1`
          )
          .get() as
          | {
              username: string;
              did: string;
              base_url: string | null;
              avatar_url: string | null;
              encrypted_credentials: string | null;
            }
          | undefined;

        const ownerDid = envDid || tangledRow?.did?.trim();
        if (ownerDid) {
          const existingOwner = sqlite
            .prepare('SELECT id FROM users WHERE did = ?')
            .get(ownerDid) as { id: string } | undefined;

          if (existingOwner) {
            ownerUserId = existingOwner.id;
          } else {
            const creds = tangledRow ? readCredentials(tangledRow.encrypted_credentials) : {};
            const ownerHandle =
              process.env.GITSYNC_OWNER_HANDLE?.trim() || tangledRow?.username?.trim() || ownerDid;
            const ownerPds = tangledRow?.base_url || creds.pdsUrl || null;
            const ts = now();
            ownerUserId = randomUUID();
            sqlite
              .prepare(
                `INSERT INTO users
                  (id, did, handle, display_name, avatar_url, pds_url, is_admin, auth_method, created_at, updated_at)
                 VALUES (?, ?, ?, NULL, ?, ?, 1, 'atproto_oauth', ?, ?)`
              )
              .run(ownerUserId, ownerDid, ownerHandle, tangledRow?.avatar_url ?? null, ownerPds, ts, ts);
          }

          sqlite
            .prepare(`UPDATE profiles SET user_id = ? WHERE user_id IN (?, ?)`)
            .run(ownerUserId, LEGACY_OWNER_USER_ID, DEFAULT_USER_ID);
          sqlite
            .prepare(`UPDATE sync_rules SET user_id = ? WHERE user_id IN (?, ?)`)
            .run(ownerUserId, LEGACY_OWNER_USER_ID, DEFAULT_USER_ID);
          sqlite
            .prepare(`UPDATE sync_runs SET user_id = ? WHERE user_id IN (?, ?)`)
            .run(ownerUserId, LEGACY_OWNER_USER_ID, DEFAULT_USER_ID);
          sqlite
            .prepare(`UPDATE notification_log SET user_id = ? WHERE user_id IN (?, ?)`)
            .run(ownerUserId, LEGACY_OWNER_USER_ID, DEFAULT_USER_ID);
        }
      }

      if (!settingsCols.includes('user_id')) {
        sqlite.exec(`
          ALTER TABLE app_settings RENAME TO app_settings_legacy;
          CREATE TABLE app_settings (
            user_id TEXT NOT NULL,
            key TEXT NOT NULL,
            value_json TEXT NOT NULL,
            encrypted INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, key)
          );
        `);
        sqlite
          .prepare(
            `INSERT INTO app_settings (user_id, key, value_json, encrypted, updated_at)
             SELECT ?, key, value_json, encrypted, updated_at FROM app_settings_legacy`
          )
          .run(ownerUserId);
        sqlite.exec('DROP TABLE app_settings_legacy;');
      }

      if (!driftCols.includes('user_id')) {
        sqlite.exec(`
          ALTER TABLE drift_state RENAME TO drift_state_legacy;
          CREATE TABLE drift_state (
            user_id TEXT NOT NULL,
            repo_slug TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            last_alerted_at TEXT NOT NULL,
            resolved_at TEXT,
            PRIMARY KEY (user_id, repo_slug)
          );
        `);
        sqlite
          .prepare(
            `INSERT INTO drift_state (user_id, repo_slug, fingerprint, last_alerted_at, resolved_at)
             SELECT ?, repo_slug, fingerprint, last_alerted_at, resolved_at FROM drift_state_legacy`
          )
          .run(ownerUserId);
        sqlite.exec('DROP TABLE drift_state_legacy;');
      }

      sqlite.exec('COMMIT;');
    } catch (err) {
      sqlite.exec('ROLLBACK;');
      throw err;
    }
  }

  // User-scoped indexes (safe to run after migration)
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_profiles_user ON profiles (user_id);');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_sync_rules_user ON sync_rules (user_id, repo_slug);');
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_sync_runs_user_started ON sync_runs (user_id, started_at DESC);');
  sqlite.exec(
    'CREATE INDEX IF NOT EXISTS idx_notification_log_user_created ON notification_log (user_id, created_at DESC);'
  );

  // ---------- users & sessions ----------

  interface UserRow {
    id: string;
    did: string;
    handle: string;
    display_name: string | null;
    avatar_url: string | null;
    pds_url: string | null;
    is_admin: number;
    auth_method: string;
    created_at: string;
    updated_at: string;
  }

  function rowToUser(row: UserRow): AuthUser {
    return {
      id: row.id,
      did: row.did,
      handle: row.handle,
      displayName: row.display_name ?? undefined,
      avatarUrl: row.avatar_url ?? undefined,
      pdsUrl: row.pds_url ?? undefined,
      isAdmin: Boolean(row.is_admin),
      authMethod: row.auth_method === 'atproto_password' ? 'atproto_password' : 'atproto_oauth',
      createdAt: row.created_at,
    };
  }

  const getUserById = (id: string): AuthUser | null => {
    const row = sqlite.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row ? rowToUser(row) : null;
  };

  const getUserByDid = (did: string): AuthUser | null => {
    const row = sqlite.prepare('SELECT * FROM users WHERE did = ?').get(did) as UserRow | undefined;
    return row ? rowToUser(row) : null;
  };

  const listUsers = (): AuthUser[] =>
    (sqlite.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as unknown as UserRow[]).map(
      rowToUser
    );

  const countUsers = (): number => {
    const row = sqlite.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number };
    return Number(row?.cnt ?? 0);
  };

  const upsertUser = (input: UpsertUserInput): AuthUser => {
    const ts = now();
    const existing = sqlite.prepare('SELECT * FROM users WHERE did = ?').get(input.did) as
      | UserRow
      | undefined;

    if (existing) {
      const nextAdmin = input.isAdmin !== undefined ? (input.isAdmin ? 1 : 0) : existing.is_admin;
      sqlite
        .prepare(
          `UPDATE users SET
            handle = ?,
            display_name = ?,
            avatar_url = ?,
            pds_url = ?,
            is_admin = ?,
            auth_method = ?,
            updated_at = ?
           WHERE id = ?`
        )
        .run(
          input.handle || existing.handle,
          input.displayName !== undefined ? input.displayName : existing.display_name,
          input.avatarUrl !== undefined ? input.avatarUrl : existing.avatar_url,
          input.pdsUrl !== undefined ? input.pdsUrl : existing.pds_url,
          nextAdmin,
          input.authMethod,
          ts,
          existing.id
        );
      return getUserById(existing.id)!;
    }

    const id = randomUUID();
    const isFirstUser = countUsers() === 0;
    const isAdmin = input.isAdmin !== undefined ? input.isAdmin : isFirstUser;
    sqlite
      .prepare(
        `INSERT INTO users
          (id, did, handle, display_name, avatar_url, pds_url, is_admin, auth_method, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.did,
        input.handle,
        input.displayName ?? null,
        input.avatarUrl ?? null,
        input.pdsUrl ?? null,
        isAdmin ? 1 : 0,
        input.authMethod,
        ts,
        ts
      );
    return getUserById(id)!;
  };

  const claimLegacyOwnerData = (targetUserId: string): number => {
    let total = 0;
    for (const table of ['profiles', 'sync_rules', 'sync_runs', 'notification_log']) {
      const res = sqlite
        .prepare(`UPDATE ${table} SET user_id = ? WHERE user_id = ?`)
        .run(targetUserId, LEGACY_OWNER_USER_ID);
      total += Number(res.changes ?? 0);
    }
    const settingsRes = sqlite
      .prepare(`UPDATE OR IGNORE app_settings SET user_id = ? WHERE user_id = ?`)
      .run(targetUserId, LEGACY_OWNER_USER_ID);
    total += Number(settingsRes.changes ?? 0);
    const driftRes = sqlite
      .prepare(`UPDATE OR IGNORE drift_state SET user_id = ? WHERE user_id = ?`)
      .run(targetUserId, LEGACY_OWNER_USER_ID);
    total += Number(driftRes.changes ?? 0);
    return total;
  };

  const createUserSession = (
    userId: string,
    ttlDays = 30
  ): { sessionId: string; expiresAt: string } => {
    const sessionId = randomBytes(32).toString('base64url');
    const createdAt = now();
    const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60_000).toISOString();
    sqlite
      .prepare(
        `INSERT INTO user_sessions (id, user_id, created_at, expires_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(sessionId, userId, createdAt, expiresAt, createdAt);
    return { sessionId, expiresAt };
  };

  const getUserBySessionId = (sessionId: string): AuthUser | null => {
    if (!sessionId) return null;
    const row = sqlite
      .prepare('SELECT id, user_id, expires_at FROM user_sessions WHERE id = ?')
      .get(sessionId) as { id: string; user_id: string; expires_at: string } | undefined;
    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      sqlite.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId);
      return null;
    }
    sqlite.prepare('UPDATE user_sessions SET last_seen_at = ? WHERE id = ?').run(now(), sessionId);
    return getUserById(row.user_id);
  };

  const deleteUserSession = (sessionId: string): void => {
    sqlite.prepare('DELETE FROM user_sessions WHERE id = ?').run(sessionId);
  };

  const pruneExpiredSessions = (): number => {
    const res = sqlite.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now());
    return Number(res.changes ?? 0);
  };

  // ---------- OAuth state & session stores ----------

  const getOAuthState = (key: string): Record<string, unknown> | null => {
    const row = sqlite
      .prepare('SELECT value_encrypted FROM oauth_states WHERE key = ?')
      .get(key) as { value_encrypted: string } | undefined;
    if (!row) return null;
    try {
      return decryptJson<Record<string, unknown>>(row.value_encrypted, keyDir);
    } catch {
      return null;
    }
  };

  const setOAuthState = (key: string, value: Record<string, unknown>): void => {
    const encrypted = encryptJson(value, keyDir);
    sqlite
      .prepare(
        `INSERT INTO oauth_states (key, value_encrypted, created_at)
         VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value_encrypted = excluded.value_encrypted, created_at = excluded.created_at`
      )
      .run(key, encrypted, now());
  };

  const deleteOAuthState = (key: string): void => {
    sqlite.prepare('DELETE FROM oauth_states WHERE key = ?').run(key);
  };

  const getOAuthSession = (did: string): Record<string, unknown> | null => {
    const row = sqlite
      .prepare('SELECT value_encrypted FROM oauth_sessions WHERE did = ?')
      .get(did) as { value_encrypted: string } | undefined;
    if (!row) return null;
    try {
      return decryptJson<Record<string, unknown>>(row.value_encrypted, keyDir);
    } catch {
      return null;
    }
  };

  const setOAuthSession = (did: string, value: Record<string, unknown>): void => {
    const encrypted = encryptJson(value, keyDir);
    sqlite
      .prepare(
        `INSERT INTO oauth_sessions (did, value_encrypted, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (did) DO UPDATE SET value_encrypted = excluded.value_encrypted, updated_at = excluded.updated_at`
      )
      .run(did, encrypted, now());
  };

  const deleteOAuthSession = (did: string): void => {
    sqlite.prepare('DELETE FROM oauth_sessions WHERE did = ?').run(did);
  };

  // ---------- profiles ----------

  interface ProfileRow {
    id: string;
    user_id: string;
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

  function hasUsableCredentials(credentials: ProfileCredentials): boolean {
    return Boolean(
      credentials.token ||
        credentials.accessJwt ||
        credentials.authSource === 'tg-cli' ||
        credentials.authSource === 'atproto-oauth'
    );
  }

  function getProfileRow(id: string, userId?: string): ProfileRow | null {
    const row = userId
      ? (sqlite
          .prepare('SELECT * FROM profiles WHERE id = ? AND user_id = ?')
          .get(id, userId) as ProfileRow | undefined)
      : (sqlite.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as ProfileRow | undefined);
    return row ?? null;
  }

  const listProfiles = (userId = DEFAULT_USER_ID): Profile[] =>
    (
      sqlite
        .prepare('SELECT * FROM profiles WHERE user_id = ? ORDER BY created_at ASC')
        .all(userId) as unknown as ProfileRow[]
    ).map(rowToProfile);

  const getProfile = (id: string, userId?: string): Profile | null => {
    const row = getProfileRow(id, userId);
    return row ? rowToProfile(row) : null;
  };

  const getProfileWithCredentials = (
    id: string,
    userId?: string
  ): { profile: Profile; credentials: ProfileCredentials } | null => {
    const row = getProfileRow(id, userId);
    if (!row) return null;
    return { profile: rowToProfile(row), credentials: readCredentials(row.encrypted_credentials) };
  };

  const createProfile = (
    input: CreateProfileInput,
    credentials: ProfileCredentials,
    userId = DEFAULT_USER_ID
  ): Profile => {
    const timestamp = now();
    const id = randomUUID();
    const encrypted = hasUsableCredentials(credentials) ? encryptJson(credentials, keyDir) : null;
    sqlite
      .prepare(
        `INSERT INTO profiles
          (id, user_id, name, provider, username, did, base_url, knot_url, transport, ssh_key_path,
           encrypted_credentials, read_only, avatar_url, last_verified_at, last_synced_at,
           last_error, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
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
    return rowToProfile(row);
  };

  const updateProfile = (
    id: string,
    patch: UpdateProfileInput & ProfileMetaPatch,
    credentialsPatch?: Partial<ProfileCredentials>,
    userId?: string
  ): Profile | null => {
    const row = getProfileRow(id, userId);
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
      for (const key of Object.keys(credentials) as Array<keyof ProfileCredentials>) {
        if (credentials[key] === '' || credentials[key] === undefined) {
          delete credentials[key];
        }
      }
      push(
        'encrypted_credentials',
        hasUsableCredentials(credentials) ? encryptJson(credentials, keyDir) : null
      );
    }

    push('updated_at', now());
    values.push(id);
    sqlite.prepare(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`).run(...values);

    const updated = getProfileRow(id, userId);
    return updated ? rowToProfile(updated) : null;
  };

  const deleteProfile = (id: string, userId?: string): boolean => {
    const row = getProfileRow(id, userId);
    if (!row) return false;
    sqlite
      .prepare('DELETE FROM sync_rules WHERE profile_a_id = ? OR profile_b_id = ?')
      .run(id, id);
    sqlite.prepare('DELETE FROM repo_cache WHERE profile_id = ?').run(id);
    sqlite.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    return true;
  };

  // ---------- sync rules ----------

  interface RuleRow {
    id: string;
    user_id: string;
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
    prune_deleted_branches: number;
    sync_default_branch: number;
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
      pruneDeletedBranches: Boolean(row.prune_deleted_branches),
      syncDefaultBranch: Boolean(row.sync_default_branch),
      intervalMinutes: row.interval_minutes,
      lastRunAt: row.last_run_at ?? undefined,
      lastStatus: (row.last_status as SyncRunStatus | null) ?? undefined,
      lastMessage: row.last_message ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const getRuleRow = (id: string, userId?: string): RuleRow | null => {
    const row = userId
      ? (sqlite
          .prepare('SELECT * FROM sync_rules WHERE id = ? AND user_id = ?')
          .get(id, userId) as RuleRow | undefined)
      : (sqlite.prepare('SELECT * FROM sync_rules WHERE id = ?').get(id) as RuleRow | undefined);
    return row ?? null;
  };

  const listSyncRules = (userId = DEFAULT_USER_ID): SyncRule[] =>
    (
      sqlite
        .prepare('SELECT * FROM sync_rules WHERE user_id = ? ORDER BY repo_slug ASC')
        .all(userId) as unknown as RuleRow[]
    ).map(rowToRule);

  const getSyncRule = (id: string, userId?: string): SyncRule | null => {
    const row = getRuleRow(id, userId);
    return row ? rowToRule(row) : null;
  };

  const getSyncRuleUserId = (id: string): string | null => {
    const row = sqlite.prepare('SELECT user_id FROM sync_rules WHERE id = ?').get(id) as
      | { user_id: string }
      | undefined;
    return row?.user_id ?? null;
  };

  const upsertSyncRule = (input: UpsertSyncRuleInput, userId = DEFAULT_USER_ID): SyncRule => {
    const timestamp = now();
    const normalizedSlug = input.repoSlug.trim().toLowerCase();
    const isBidi = input.direction === 'bidirectional';
    const safeForcePush = isBidi ? 0 : (input.forcePush ?? false) ? 1 : 0;
    const safePrune = isBidi ? 0 : (input.pruneDeletedBranches ?? false) ? 1 : 0;
    const safeSyncDef = isBidi ? 0 : (input.syncDefaultBranch ?? false) ? 1 : 0;

    let targetId = input.id;
    if (!targetId) {
      const existingByPair = sqlite
        .prepare(
          `SELECT id FROM sync_rules
           WHERE user_id = ?
             AND repo_slug = ?
             AND ((profile_a_id = ? AND profile_b_id = ?) OR (profile_a_id = ? AND profile_b_id = ?))
           LIMIT 1`
        )
        .get(
          userId,
          normalizedSlug,
          input.profileAId,
          input.profileBId,
          input.profileBId,
          input.profileAId
        ) as { id: string } | undefined;
      if (existingByPair) {
        targetId = existingByPair.id;
      }
    }

    if (targetId) {
      const existing = getRuleRow(targetId, userId);
      if (existing) {
        sqlite
          .prepare(
            `UPDATE sync_rules SET
              repo_slug = ?, profile_a_id = ?, profile_b_id = ?, repo_name_a = ?, repo_name_b = ?,
              enabled = ?, direction = ?, branch_scope = ?, branches_json = ?, sync_tags = ?,
              auto_create_missing = ?, target_visibility = ?, allow_public_mirror = ?,
              force_push = ?, prune_deleted_branches = ?, sync_default_branch = ?,
              interval_minutes = ?, updated_at = ?
            WHERE id = ? AND user_id = ?`
          )
          .run(
            normalizedSlug,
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
            safeForcePush,
            safePrune,
            safeSyncDef,
            input.intervalMinutes ?? 0,
            timestamp,
            targetId,
            userId
          );
        const updated = getRuleRow(targetId, userId);
        if (updated) return rowToRule(updated);
      }
    }

    const id = targetId && !getRuleRow(targetId) ? targetId : randomUUID();
    sqlite
      .prepare(
        `INSERT INTO sync_rules
          (id, user_id, repo_slug, profile_a_id, profile_b_id, repo_name_a, repo_name_b, enabled,
           direction, branch_scope, branches_json, sync_tags, auto_create_missing,
           target_visibility, allow_public_mirror, force_push, prune_deleted_branches,
           sync_default_branch, interval_minutes,
           last_run_at, last_status, last_message, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        userId,
        normalizedSlug,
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
        safeForcePush,
        safePrune,
        safeSyncDef,
        input.intervalMinutes ?? 0,
        null,
        null,
        null,
        timestamp,
        timestamp
      );
    const row = getRuleRow(id, userId);
    if (!row) throw new Error(`Sync rule ${id} disappeared right after insert`);
    return rowToRule(row);
  };

  const deleteSyncRule = (id: string, userId?: string): boolean => {
    const res = userId
      ? sqlite.prepare('DELETE FROM sync_rules WHERE id = ? AND user_id = ?').run(id, userId)
      : sqlite.prepare('DELETE FROM sync_rules WHERE id = ?').run(id);
    return Number(res.changes ?? 0) > 0;
  };

  const updateSyncRuleRunState = (
    id: string,
    state: { lastRunAt?: string; lastStatus?: SyncRunStatus; lastMessage?: string },
    userId?: string
  ): void => {
    const row = getRuleRow(id, userId);
    if (!row) return;
    sqlite
      .prepare(
        'UPDATE sync_rules SET last_run_at = ?, last_status = ?, last_message = ?, updated_at = ? WHERE id = ?'
      )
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
    user_id: string;
    rule_id: string;
    repo_slug: string;
    profile_a_id: string;
    profile_b_id: string;
    direction: string;
    branch_scope: string;
    dry_run: number;
    trigger_source: string;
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
      trigger: (row.trigger_source as SyncRun['trigger']) || 'manual',
      status: row.status as SyncRunStatus,
      summary: row.summary,
      changes: JSON.parse(row.changes_json) as SyncRun['changes'],
      logs: JSON.parse(row.logs_json) as string[],
      startedAt: row.started_at,
      finishedAt: row.finished_at ?? undefined,
    };
  }

  const insertSyncRun = (run: SyncRun, userId = DEFAULT_USER_ID): SyncRun => {
    sqlite
      .prepare(
        `INSERT INTO sync_runs
          (id, user_id, rule_id, repo_slug, profile_a_id, profile_b_id, direction, branch_scope,
           dry_run, trigger_source, status, summary, changes_json, logs_json, started_at, finished_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        run.id,
        userId,
        run.ruleId,
        run.repoSlug,
        run.profileAId,
        run.profileBId,
        run.direction,
        run.branchScope,
        run.dryRun ? 1 : 0,
        run.trigger ?? 'manual',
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

  const markInterruptedRuns = (): number => {
    const timestamp = now();
    const res = sqlite
      .prepare(
        `UPDATE sync_runs
         SET status = 'error',
             summary = 'Interrupted by server restart',
             finished_at = ?
         WHERE status = 'running'`
      )
      .run(timestamp);
    return Number(res.changes ?? 0);
  };

  const listSyncRuns = (limit = 50, repoSlug?: string, userId = DEFAULT_USER_ID): SyncRun[] => {
    const effectiveLimit = Math.max(1, limit);
    const rows = repoSlug
      ? (sqlite
          .prepare(
            'SELECT * FROM sync_runs WHERE user_id = ? AND repo_slug = ? ORDER BY started_at DESC LIMIT ?'
          )
          .all(userId, repoSlug, effectiveLimit) as unknown as RunRow[])
      : (sqlite
          .prepare('SELECT * FROM sync_runs WHERE user_id = ? ORDER BY started_at DESC LIMIT ?')
          .all(userId, effectiveLimit) as unknown as RunRow[]);
    return rows.map(rowToRun);
  };

  const querySyncRuns = (
    options: QuerySyncRunsOptions = {}
  ): { runs: SyncRun[]; total: number; hasMore: boolean } => {
    const userId = options.userId ?? DEFAULT_USER_ID;
    const limit = Math.min(200, Math.max(1, options.limit ?? 50));
    const offset = Math.max(0, options.offset ?? 0);
    const perRepo = options.perRepo && options.perRepo > 0 ? Math.floor(options.perRepo) : 0;

    const where: string[] = ['user_id = ?'];
    const params: SQLInputValue[] = [userId];
    if (options.repoSlug) {
      where.push('repo_slug = ?');
      params.push(options.repoSlug.trim().toLowerCase());
    }
    if (options.status) {
      where.push('status = ?');
      params.push(options.status);
    }
    if (options.trigger) {
      where.push('trigger_source = ?');
      params.push(options.trigger);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;

    if (perRepo > 0) {
      const cte = `
        WITH ranked AS (
          SELECT *, ROW_NUMBER() OVER (PARTITION BY repo_slug ORDER BY started_at DESC) AS rn
          FROM sync_runs
          ${whereSql}
        )
      `;
      const countRow = sqlite
        .prepare(`${cte} SELECT COUNT(*) AS cnt FROM ranked WHERE rn <= ?`)
        .get(...params, perRepo) as { cnt: number } | undefined;
      const total = Number(countRow?.cnt ?? 0);
      const rows = sqlite
        .prepare(
          `${cte} SELECT * FROM ranked WHERE rn <= ? ORDER BY started_at DESC LIMIT ? OFFSET ?`
        )
        .all(...params, perRepo, limit, offset) as unknown as RunRow[];
      return {
        runs: rows.map(rowToRun),
        total,
        hasMore: offset + rows.length < total,
      };
    }

    const countRow = sqlite
      .prepare(`SELECT COUNT(*) AS cnt FROM sync_runs ${whereSql}`)
      .get(...params) as { cnt: number } | undefined;
    const total = Number(countRow?.cnt ?? 0);
    const rows = sqlite
      .prepare(`SELECT * FROM sync_runs ${whereSql} ORDER BY started_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as unknown as RunRow[];
    return {
      runs: rows.map(rowToRun),
      total,
      hasMore: offset + rows.length < total,
    };
  };

  const getSyncRun = (id: string, userId?: string): SyncRun | null => {
    const row = userId
      ? (sqlite
          .prepare('SELECT * FROM sync_runs WHERE id = ? AND user_id = ?')
          .get(id, userId) as RunRow | undefined)
      : (sqlite.prepare('SELECT * FROM sync_runs WHERE id = ?').get(id) as RunRow | undefined);
    return row ? rowToRun(row) : null;
  };

  // ---------- repo cache ----------

  const saveRepoCache = (profileId: string, repos: RemoteRepo[]): void => {
    const existing = getRepoCache(profileId);
    const prevBySlug = new Map<string, RemoteRepo>();
    for (const r of existing?.repos ?? []) {
      prevBySlug.set(r.name.toLowerCase(), r);
    }
    const merged = repos.map((repo) => {
      const prev = prevBySlug.get(repo.name.toLowerCase());
      if (!prev) return repo;
      return {
        ...repo,
        branches: repo.branches !== undefined ? repo.branches : prev.branches,
        tags: repo.tags !== undefined ? repo.tags : prev.tags,
      };
    });

    sqlite
      .prepare(
        `INSERT INTO repo_cache (profile_id, repos_json, fetched_at)
         VALUES (?, ?, ?)
         ON CONFLICT (profile_id) DO UPDATE SET repos_json = excluded.repos_json, fetched_at = excluded.fetched_at`
      )
      .run(profileId, JSON.stringify(merged), now());
  };

  const getRepoCache = (profileId: string): { repos: RemoteRepo[]; fetchedAt: string } | null => {
    const row = sqlite
      .prepare('SELECT repos_json, fetched_at FROM repo_cache WHERE profile_id = ?')
      .get(profileId) as { repos_json: string; fetched_at: string } | undefined;
    if (!row) return null;
    return { repos: JSON.parse(row.repos_json) as RemoteRepo[], fetchedAt: row.fetched_at };
  };

  // ---------- app settings ----------

  const getSetting = <T>(key: string, userId = DEFAULT_USER_ID): T | null => {
    const row = sqlite
      .prepare('SELECT value_json, encrypted FROM app_settings WHERE user_id = ? AND key = ?')
      .get(userId, key) as { value_json: string; encrypted: number } | undefined;
    if (!row) return null;
    try {
      if (row.encrypted) {
        return decryptJson<T>(row.value_json, keyDir);
      }
      return JSON.parse(row.value_json) as T;
    } catch {
      return null;
    }
  };

  const setSetting = <T>(
    key: string,
    value: T,
    encrypted = false,
    userId = DEFAULT_USER_ID
  ): void => {
    const serialized = encrypted ? encryptJson(value, keyDir) : JSON.stringify(value);
    sqlite
      .prepare(
        `INSERT INTO app_settings (user_id, key, value_json, encrypted, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, key) DO UPDATE SET
           value_json = excluded.value_json,
           encrypted = excluded.encrypted,
           updated_at = excluded.updated_at`
      )
      .run(userId, key, serialized, encrypted ? 1 : 0, now());
  };

  // ---------- notification log & drift state ----------

  interface NotifRow {
    id: string;
    user_id: string;
    channel: string;
    kind: string;
    repo_slug: string | null;
    fingerprint: string | null;
    message: string;
    status: string;
    error: string | null;
    created_at: string;
  }

  const insertNotification = (
    record: NotificationRecord,
    userId = DEFAULT_USER_ID
  ): NotificationRecord => {
    sqlite
      .prepare(
        `INSERT INTO notification_log (id, user_id, channel, kind, repo_slug, fingerprint, message, status, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        userId,
        record.channel,
        record.kind,
        record.repoSlug ?? null,
        record.fingerprint ?? null,
        record.message,
        record.status,
        record.error ?? null,
        record.createdAt
      );
    return record;
  };

  const listNotifications = (limit = 50, userId = DEFAULT_USER_ID): NotificationRecord[] => {
    const rows = sqlite
      .prepare('SELECT * FROM notification_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, Math.max(1, limit)) as unknown as NotifRow[];
    return rows.map((r) => ({
      id: r.id,
      channel: 'telegram',
      kind: r.kind as NotificationRecord['kind'],
      repoSlug: r.repo_slug ?? undefined,
      fingerprint: r.fingerprint ?? undefined,
      message: r.message,
      status: r.status as NotificationRecord['status'],
      error: r.error ?? undefined,
      createdAt: r.created_at,
    }));
  };

  const getDriftState = (repoSlug: string, userId = DEFAULT_USER_ID) => {
    const row = sqlite
      .prepare(
        'SELECT repo_slug, fingerprint, last_alerted_at, resolved_at FROM drift_state WHERE user_id = ? AND repo_slug = ?'
      )
      .get(userId, repoSlug.toLowerCase()) as
      | { repo_slug: string; fingerprint: string; last_alerted_at: string; resolved_at: string | null }
      | undefined;
    if (!row) return null;
    return {
      repoSlug: row.repo_slug,
      fingerprint: row.fingerprint,
      lastAlertedAt: row.last_alerted_at,
      resolvedAt: row.resolved_at ?? undefined,
    };
  };

  const listActiveDriftStates = (userId = DEFAULT_USER_ID) => {
    const rows = sqlite
      .prepare(
        'SELECT repo_slug, fingerprint, last_alerted_at FROM drift_state WHERE user_id = ? AND resolved_at IS NULL'
      )
      .all(userId) as unknown as Array<{
      repo_slug: string;
      fingerprint: string;
      last_alerted_at: string;
    }>;
    return rows.map((r) => ({
      repoSlug: r.repo_slug,
      fingerprint: r.fingerprint,
      lastAlertedAt: r.last_alerted_at,
    }));
  };

  const upsertDriftState = (
    repoSlug: string,
    fingerprint: string,
    lastAlertedAt: string,
    userId = DEFAULT_USER_ID
  ): void => {
    sqlite
      .prepare(
        `INSERT INTO drift_state (user_id, repo_slug, fingerprint, last_alerted_at, resolved_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT (user_id, repo_slug) DO UPDATE SET
           fingerprint = excluded.fingerprint,
           last_alerted_at = excluded.last_alerted_at,
           resolved_at = NULL`
      )
      .run(userId, repoSlug.toLowerCase(), fingerprint, lastAlertedAt);
  };

  const markDriftResolved = (
    repoSlug: string,
    resolvedAt: string,
    userId = DEFAULT_USER_ID
  ): void => {
    sqlite
      .prepare('UPDATE drift_state SET resolved_at = ? WHERE user_id = ? AND repo_slug = ?')
      .run(resolvedAt, userId, repoSlug.toLowerCase());
  };

  return {
    upsertUser,
    getUserById,
    getUserByDid,
    listUsers,
    countUsers,
    claimLegacyOwnerData,
    createUserSession,
    getUserBySessionId,
    deleteUserSession,
    pruneExpiredSessions,
    getOAuthState,
    setOAuthState,
    deleteOAuthState,
    getOAuthSession,
    setOAuthSession,
    deleteOAuthSession,
    listProfiles,
    getProfile,
    getProfileWithCredentials,
    createProfile,
    updateProfile,
    deleteProfile,
    listSyncRules,
    getSyncRule,
    getSyncRuleUserId,
    upsertSyncRule,
    deleteSyncRule,
    updateSyncRuleRunState,
    insertSyncRun,
    updateSyncRun,
    markInterruptedRuns,
    listSyncRuns,
    querySyncRuns,
    getSyncRun,
    saveRepoCache,
    getRepoCache,
    getSetting,
    setSetting,
    insertNotification,
    listNotifications,
    getDriftState,
    listActiveDriftStates,
    upsertDriftState,
    markDriftResolved,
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
