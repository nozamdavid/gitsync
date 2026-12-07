import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createAtprotoOAuthManager,
  DEFAULT_ATPROTO_OAUTH_SCOPE,
  resolveAtprotoOAuthConfig,
} from '../src/server/auth/atproto-oauth.js';
import { SESSION_COOKIE_NAME } from '../src/server/auth/middleware.js';
import { createDb } from '../src/server/db.js';
import { createApp } from '../src/server/index.js';
import { ensureUserTangledProfile } from '../src/server/routes/auth.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitsync-multiuser-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('ATProto OAuth client metadata config', () => {
  it('defaults to native loopback client metadata with granular Tangled scopes when PUBLIC_URL is not set', () => {
    const cfg = resolveAtprotoOAuthConfig({ port: 4170, publicUrl: '', mode: '' });
    expect(cfg.mode).toBe('native');
    expect(cfg.callbackUrl).toBe('http://127.0.0.1:4170/api/auth/atproto/callback');
    expect(cfg.scope).toBe(DEFAULT_ATPROTO_OAUTH_SCOPE);
    expect(cfg.scope).toContain('repo:org.tangled.repo.declaration');
    expect(cfg.scope).toContain('repo:org.tangled.key.sshKey');
    expect(cfg.scope).toContain('rpc:org.tangled.repo.createRepo?aud=*');
    expect(cfg.scope).toContain('rpc:org.tangled.git.receivePack?aud=*');
    expect(cfg.scope).toContain('rpc:org.tangled.git.setDefaultBranch?aud=*');
    expect(cfg.clientMetadata.application_type).toBe('native');
    expect(cfg.clientMetadata.token_endpoint_auth_method).toBe('none');
    expect(cfg.clientMetadata.dpop_bound_access_tokens).toBe(true);
    expect(cfg.clientMetadata.redirect_uris).toEqual([
      'http://127.0.0.1:4170/api/auth/atproto/callback',
    ]);
  });

  it('switches cleanly to confidential web client metadata with JWKS when PUBLIC_URL is configured', async () => {
    const cfg = resolveAtprotoOAuthConfig({
      port: 4170,
      publicUrl: 'https://gitsync.example.com/',
      mode: '',
    });
    expect(cfg.mode).toBe('web');
    expect(cfg.callbackUrl).toBe('https://gitsync.example.com/api/auth/atproto/callback');
    expect(cfg.clientMetadata.application_type).toBe('web');
    expect(cfg.clientMetadata.client_id).toBe(
      'https://gitsync.example.com/oauth/client-metadata.json'
    );
    expect(cfg.clientMetadata.token_endpoint_auth_method).toBe('private_key_jwt');
    expect(cfg.clientMetadata.token_endpoint_auth_signing_alg).toBe('ES256');
    expect(cfg.clientMetadata.jwks_uri).toBe('https://gitsync.example.com/oauth/jwks.json');

    // Verify /oauth/jwks.json serves public-only EC JWK and persists across manager reloads
    const tmpDir = makeTempDir();
    const db = createDb(tmpDir);
    try {
      const oauth = createAtprotoOAuthManager(db, {
        publicUrl: 'https://gitsync.example.com',
        mode: 'web',
      });
      const app = createApp(db, { oauth });
      const res = await app.request('/oauth/jwks.json');
      expect(res.status).toBe(200);
      const jwks = (await res.json()) as { keys: Array<Record<string, unknown>> };
      expect(jwks.keys).toHaveLength(1);
      expect(jwks.keys[0].kty).toBe('EC');
      expect(jwks.keys[0].crv).toBe('P-256');
      expect(jwks.keys[0].d).toBeUndefined();

      // Reload manager with same DB: must reuse the exact same JWK
      const oauth2 = createAtprotoOAuthManager(db, {
        publicUrl: 'https://gitsync.example.com',
        mode: 'web',
      });
      const jwks2 = await oauth2.getJwks();
      expect(jwks2.keys[0].x).toBe(jwks.keys[0].x);
    } finally {
      db.close();
    }
  });

  it('honors forced native mode even when PUBLIC_URL is present', () => {
    const cfg = resolveAtprotoOAuthConfig({
      port: 4170,
      publicUrl: 'https://gitsync.example.com',
      mode: 'native',
    });
    expect(cfg.mode).toBe('native');
    expect(cfg.clientMetadata.application_type).toBe('native');
  });
});

describe('Legacy single-user database migration', () => {
  it('preserves existing profiles, rules, runs, settings, and drift state under the Tangled DID owner', () => {
    const tmpDir = makeTempDir();
    const dbPath = path.join(tmpDir, 'gitsync.db');

    // Seed a legacy pre-multiuser SQLite database
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE profiles (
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
      CREATE TABLE sync_rules (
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
        prune_deleted_branches INTEGER NOT NULL DEFAULT 0,
        sync_default_branch INTEGER NOT NULL DEFAULT 0,
        interval_minutes INTEGER NOT NULL DEFAULT 0,
        last_run_at TEXT,
        last_status TEXT,
        last_message TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE sync_runs (
        id TEXT PRIMARY KEY,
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
      CREATE TABLE repo_cache (
        profile_id TEXT PRIMARY KEY,
        repos_json TEXT NOT NULL,
        fetched_at TEXT NOT NULL
      );
      CREATE TABLE app_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        encrypted INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE notification_log (
        id TEXT PRIMARY KEY,
        channel TEXT NOT NULL,
        kind TEXT NOT NULL,
        repo_slug TEXT,
        fingerprint TEXT,
        message TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE drift_state (
        repo_slug TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        last_alerted_at TEXT NOT NULL,
        resolved_at TEXT
      );
    `);

    const ts = '2026-10-01T00:00:00.000Z';
    legacy
      .prepare(
        `INSERT INTO profiles (id, name, provider, username, did, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run('prof-gh', 'GitHub (owner)', 'github', 'ownergh', null, ts, ts);
    legacy
      .prepare(
        `INSERT INTO profiles (id, name, provider, username, did, knot_url, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'prof-tg',
        'Tangled (owner.example)',
        'tangled',
        'owner.example',
        'did:plc:owner123456',
        'https://knot1.tangled.sh',
        ts,
        ts
      );
    legacy
      .prepare(
        `INSERT INTO sync_rules (id, repo_slug, profile_a_id, profile_b_id, interval_minutes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run('rule-1', 'my-repo', 'prof-gh', 'prof-tg', 30, ts, ts);
    legacy
      .prepare(
        `INSERT INTO sync_runs (id, rule_id, repo_slug, profile_a_id, profile_b_id, direction, branch_scope, status, summary, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run('run-1', 'rule-1', 'my-repo', 'prof-gh', 'prof-tg', 'bidirectional', 'all', 'success', 'Synced 1 ref', ts);
    legacy
      .prepare(
        `INSERT INTO app_settings (key, value_json, encrypted, updated_at)
         VALUES (?, ?, 0, ?)`
      )
      .run('custom_pref', JSON.stringify({ theme: 'dark' }), ts);
    legacy
      .prepare(
        `INSERT INTO drift_state (repo_slug, fingerprint, last_alerted_at)
         VALUES (?, ?, ?)`
      )
      .run('my-repo', 'fp-123', ts);
    legacy.close();

    // Open with multi-user createDb
    const db = createDb(tmpDir);
    try {
      const owner = db.getUserByDid('did:plc:owner123456');
      expect(owner).not.toBeNull();
      expect(owner!.isAdmin).toBe(true);
      expect(owner!.handle).toBe('owner.example');

      const profiles = db.listProfiles(owner!.id);
      expect(profiles.map((p) => p.id).sort()).toEqual(['prof-gh', 'prof-tg']);

      const rules = db.listSyncRules(owner!.id);
      expect(rules).toHaveLength(1);
      expect(rules[0].id).toBe('rule-1');
      expect(rules[0].intervalMinutes).toBe(30);

      const runs = db.listSyncRuns(10, undefined, owner!.id);
      expect(runs).toHaveLength(1);
      expect(runs[0].id).toBe('run-1');

      expect(db.getSetting<{ theme: string }>('custom_pref', owner!.id)).toEqual({ theme: 'dark' });
      expect(db.getDriftState('my-repo', owner!.id)?.fingerprint).toBe('fp-123');

      // When owner signs in via ATProto OAuth, their existing Tangled profile is updated in place (same ID)
      ensureUserTangledProfile(db, owner!, { authMethod: 'atproto_oauth' });
      const afterProfiles = db.listProfiles(owner!.id);
      expect(afterProfiles).toHaveLength(2);
      const tangledAfter = db.getProfileWithCredentials('prof-tg', owner!.id);
      expect(tangledAfter?.profile.hasCredentials).toBe(true);
      expect(tangledAfter?.credentials.authSource).toBe('atproto-oauth');
    } finally {
      db.close();
    }
  });
});

describe('Multi-user HTTP isolation & admin gating', () => {
  it('enforces auth, isolates data between users, and restricts host CLI/SSH routes to admins', async () => {
    const db = createDb(':memory:');
    try {
      const app = createApp(db);

      // 1. Public endpoints work without session
      const healthRes = await app.request('/api/health');
      expect(healthRes.status).toBe(200);

      const metaRes = await app.request('/oauth/client-metadata.json');
      expect(metaRes.status).toBe(200);
      const meta = (await metaRes.json()) as { application_type: string };
      expect(meta.application_type).toBe('native');

      const meUnauth = await app.request('/api/auth/me');
      expect(meUnauth.status).toBe(200);
      expect((await meUnauth.json()) as { authenticated: boolean }).toMatchObject({
        authenticated: false,
      });

      // 2. Protected endpoints reject unauthenticated requests
      expect((await app.request('/api/profiles')).status).toBe(401);
      expect((await app.request('/api/rules')).status).toBe(401);
      expect((await app.request('/api/sync/runs')).status).toBe(401);

      // 3. Create Admin (User A) and Non-Admin (User B)
      const userA = db.upsertUser({
        did: 'did:plc:usera',
        handle: 'alice.example',
        isAdmin: true,
        authMethod: 'atproto_oauth',
      });
      const userB = db.upsertUser({
        did: 'did:plc:userb',
        handle: 'bob.example',
        isAdmin: false,
        authMethod: 'atproto_oauth',
      });
      const sessA = db.createUserSession(userA.id);
      const sessB = db.createUserSession(userB.id);
      const cookieA = `${SESSION_COOKIE_NAME}=${sessA.sessionId}`;
      const cookieB = `${SESSION_COOKIE_NAME}=${sessB.sessionId}`;

      // User A creates two profiles and a rule
      const pA1 = db.createProfile(
        { name: 'Alice GH', provider: 'github', username: 'alice', readOnly: true },
        {},
        userA.id
      );
      const pA2 = db.createProfile(
        { name: 'Alice TG', provider: 'tangled', username: 'alice.example', readOnly: true },
        {},
        userA.id
      );
      const ruleA = db.upsertSyncRule(
        {
          repoSlug: 'secret-repo',
          profileAId: pA1.id,
          profileBId: pA2.id,
          enabled: true,
          direction: 'a_to_b',
          branchScope: 'all',
        },
        userA.id
      );

      // User A sees their profiles & rules
      const listA = await app.request('/api/profiles', { headers: { Cookie: cookieA } });
      expect(listA.status).toBe(200);
      expect(((await listA.json()) as { profiles: unknown[] }).profiles).toHaveLength(2);

      // User B sees none of User A's profiles or rules
      const listB = await app.request('/api/profiles', { headers: { Cookie: cookieB } });
      expect(listB.status).toBe(200);
      expect(((await listB.json()) as { profiles: unknown[] }).profiles).toHaveLength(0);

      const rulesB = await app.request('/api/rules', { headers: { Cookie: cookieB } });
      expect(rulesB.status).toBe(200);
      expect(((await rulesB.json()) as { rules: unknown[] }).rules).toHaveLength(0);

      // User B cannot modify or delete User A's resources
      const delProfileCross = await app.request(`/api/profiles/${pA1.id}`, {
        method: 'DELETE',
        headers: { Cookie: cookieB },
      });
      expect(delProfileCross.status).toBe(404);

      const delRuleCross = await app.request(`/api/rules/${ruleA.id}`, {
        method: 'DELETE',
        headers: { Cookie: cookieB },
      });
      expect(delRuleCross.status).toBe(404);

      const syncRuleCross = await app.request(`/api/sync/rules/${ruleA.id}`, {
        method: 'POST',
        headers: { Cookie: cookieB, 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true }),
      });
      expect(syncRuleCross.status).toBe(404);

      // Admin gating on host SSH endpoint
      expect(
        (await app.request('/api/system/ssh-keys', { headers: { Cookie: cookieB } })).status
      ).toBe(403);
      expect(
        (await app.request('/api/system/ssh-keys', { headers: { Cookie: cookieA } })).status
      ).toBe(200);

      // Non-admin cannot set local host sshKeyPath
      const sshPathAttempt = await app.request('/api/profiles', {
        method: 'POST',
        headers: { Cookie: cookieB, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Sneaky',
          provider: 'github',
          username: 'bob',
          sshKeyPath: '/home/david/.ssh/id_ed25519',
          skipVerify: true,
        }),
      });
      expect(sshPathAttempt.status).toBe(403);

      // Logout invalidates session
      const logoutRes = await app.request('/api/auth/logout', {
        method: 'POST',
        headers: { Cookie: cookieB },
      });
      expect(logoutRes.status).toBe(200);
      expect((await app.request('/api/profiles', { headers: { Cookie: cookieB } })).status).toBe(
        401
      );
    } finally {
      db.close();
    }
  });
});
