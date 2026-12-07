import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RemoteRepo } from '../src/shared/types.js';
import { createDb } from '../src/server/db.js';
import { listUpcomingRuns } from '../src/server/scheduler.js';
import {
  detectTelegramChats,
  escapeTelegramHtml,
  getTelegramConfig,
  notifySyncRun,
  runDriftCheck,
  updateTelegramConfig,
} from '../src/server/notifications/telegram.js';

describe('Telegram notifications & drift monitoring', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('escapes HTML safely and encrypts bot token at rest', () => {
    expect(escapeTelegramHtml('<a & b>')).toBe('&lt;a &amp; b&gt;');

    const dir = mkdtempSync(path.join(os.tmpdir(), 'gitsync-tg-'));
    tempDirs.push(dir);
    const db = createDb(dir);

    const cfg = updateTelegramConfig(db, {
      enabled: true,
      botToken: '123456:SUPER_SECRET_BOT_TOKEN',
      chatId: '987654321',
      cooldownMinutes: 60,
    });
    expect(cfg.enabled).toBe(true);
    expect(cfg.hasBotToken).toBe(true);
    expect(cfg.chatId).toBe('987654321');
    expect(JSON.stringify(getTelegramConfig(db))).not.toContain('SUPER_SECRET_BOT_TOKEN');

    db.close();
  });

  it('auto-detects Telegram chats from getUpdates', async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          result: [
            {
              message: {
                chat: { id: 111222, type: 'private', first_name: 'David', username: 'david' },
              },
            },
            {
              message: {
                message_thread_id: 42,
                chat: { id: -100999888, type: 'supergroup', title: 'Dev Alerts' },
              },
            },
          ],
        }),
        { status: 200 }
      )) as typeof fetch;

    const chats = await detectTelegramChats('token', mockFetch);
    expect(chats).toHaveLength(2);
    expect(chats[0]).toEqual({
      chatId: '111222',
      type: 'private',
      title: 'David',
      username: 'david',
      messageThreadId: undefined,
    });
    expect(chats[1].messageThreadId).toBe('42');
  });

  it('deduplicates repeated drift alerts within cooldown, re-alerts on new commits, and sends resolved alert', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gitsync-drift-'));
    tempDirs.push(dir);
    const db = createDb(dir);

    const gh = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const tngl = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    db.upsertSyncRule({
      repoSlug: 'demo',
      profileAId: gh.id,
      profileBId: tngl.id,
      enabled: true,
      direction: 'bidirectional',
      branchScope: 'main_only',
    });

    updateTelegramConfig(db, {
      enabled: true,
      botToken: '123:ABC',
      chatId: '555',
      notifyOnDrift: true,
      notifyOnResolved: true,
      cooldownMinutes: 60,
    });

    const sentMessages: string[] = [];
    const mockFetch: typeof fetch = (async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { text: string };
      sentMessages.push(body.text);
      return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), {
        status: 200,
      });
    }) as typeof fetch;

    const makeRepo = (pid: string, provider: 'github' | 'tangled', sha: string): RemoteRepo => ({
      remoteId: pid,
      profileId: pid,
      provider,
      name: 'demo',
      fullName: `alice/demo`,
      description: '',
      isPrivate: false,
      isFork: false,
      isArchived: false,
      defaultBranch: 'main',
      cloneUrlHttps: '',
      cloneUrlSsh: '',
      webUrl: '',
      branches: [{ name: 'main', sha }],
    });

    // 1. Diverged state -> sends 1 alert
    db.saveRepoCache(gh.id, [makeRepo(gh.id, 'github', 'aaaa111')]);
    db.saveRepoCache(tngl.id, [makeRepo(tngl.id, 'tangled', 'bbbb222')]);

    const check1 = await runDriftCheck(db, { refresh: false, fetchFn: mockFetch });
    expect(check1.drifted).toHaveLength(1);
    expect(check1.notificationsSent).toBe(1);
    expect(sentMessages).toHaveLength(1);
    expect(sentMessages[0]).toContain('Out of Sync');

    // 2. Identical drift within cooldown -> suppressed (no spam!)
    const check2 = await runDriftCheck(db, { refresh: false, fetchFn: mockFetch });
    expect(check2.drifted).toHaveLength(1);
    expect(check2.notificationsSent).toBe(0);
    expect(check2.notificationsSuppressed).toBe(1);
    expect(sentMessages).toHaveLength(1);

    // 3. New commit arrives -> fingerprint changes -> alerts immediately!
    db.saveRepoCache(gh.id, [makeRepo(gh.id, 'github', 'cccc333')]);
    const check3 = await runDriftCheck(db, { refresh: false, fetchFn: mockFetch });
    expect(check3.notificationsSent).toBe(1);
    expect(sentMessages).toHaveLength(2);

    // 4. Both sides match -> sends Back in Sync resolved notification!
    db.saveRepoCache(tngl.id, [makeRepo(tngl.id, 'tangled', 'cccc333')]);
    const check4 = await runDriftCheck(db, { refresh: false, fetchFn: mockFetch });
    expect(check4.drifted).toHaveLength(0);
    expect(check4.resolvedSlugs).toEqual(['demo']);
    expect(check4.notificationsSent).toBe(1);
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[2]).toContain('Back in Sync');

    // 5. Conflict notification on sync run
    await notifySyncRun(
      db,
      {
        id: 'run-1',
        ruleId: 'rule-1',
        repoSlug: 'demo',
        profileAId: gh.id,
        profileBId: tngl.id,
        direction: 'bidirectional',
        branchScope: 'all',
        dryRun: false,
        status: 'conflict',
        summary: '0 synced, 1 conflict(s)',
        changes: [
          {
            ref: 'refs/heads/main',
            action: 'conflict',
            fromProfileId: gh.id,
            toProfileId: tngl.id,
            oldSha: 'aaaa111',
            newSha: 'bbbb222',
          },
        ],
        logs: [],
        startedAt: new Date().toISOString(),
      },
      mockFetch
    );
    expect(sentMessages).toHaveLength(4);
    expect(sentMessages[3]).toContain('Conflict');

    db.close();
  });

  it('lists upcoming scheduled rule syncs and drift checks chronologically and persists run triggers', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'gitsync-upcoming-'));
    tempDirs.push(dir);
    const db = createDb(dir);

    const gh = db.createProfile({ name: 'GitHub', provider: 'github', username: 'alice' }, { token: 'a' });
    const tngl = db.createProfile({ name: 'Tangled', provider: 'tangled', username: 'alice.tngl.sh' }, { token: 'b' });

    const nowMs = Date.parse('2026-12-07T18:00:00.000Z');
    const ruleSlow = db.upsertSyncRule({
      repoSlug: 'slow-repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'main_only',
      intervalMinutes: 60,
    });
    db.updateSyncRuleRunState(ruleSlow.id, { lastRunAt: '2026-12-07T17:30:00.000Z' }); // due 18:30

    const ruleFast = db.upsertSyncRule({
      repoSlug: 'fast-repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      enabled: true,
      direction: 'bidirectional',
      branchScope: 'all',
      intervalMinutes: 15,
    });
    db.updateSyncRuleRunState(ruleFast.id, { lastRunAt: '2026-12-07T17:50:00.000Z' }); // due 18:05

    // Disabled / manual-only rules should not appear in upcoming
    db.upsertSyncRule({
      repoSlug: 'manual-repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      enabled: true,
      direction: 'a_to_b',
      branchScope: 'all',
      intervalMinutes: 0,
    });

    updateTelegramConfig(db, {
      enabled: true,
      botToken: '123:ABC',
      chatId: '555',
      notifyOnDrift: true,
      driftCheckIntervalMinutes: 30,
    });

    const upcoming = listUpcomingRuns(db, nowMs);
    expect(upcoming.map((u) => u.label)).toEqual([
      'Telegram Drift Check', // never ran -> due now (18:00)
      'fast-repo',            // due 18:05
      'slow-repo',            // due 18:30
    ]);
    expect(upcoming[0].dueNow).toBe(true);
    expect(upcoming[1].dueNow).toBe(false);

    // Verify trigger persistence on sync_runs
    db.insertSyncRun({
      id: 'r-sched',
      ruleId: ruleFast.id,
      repoSlug: 'fast-repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      direction: 'bidirectional',
      branchScope: 'all',
      dryRun: false,
      trigger: 'scheduler',
      status: 'success',
      summary: 'Up to date',
      changes: [],
      logs: [],
      startedAt: '2026-12-07T17:50:00.000Z',
    });
    expect(db.getSyncRun('r-sched')?.trigger).toBe('scheduler');

    // Verify perRepo=2 cap and pagination
    for (let i = 1; i <= 4; i++) {
      db.insertSyncRun({
        id: `r-fast-${i}`,
        ruleId: ruleFast.id,
        repoSlug: 'fast-repo',
        profileAId: gh.id,
        profileBId: tngl.id,
        direction: 'bidirectional',
        branchScope: 'all',
        dryRun: false,
        trigger: 'manual',
        status: 'success',
        summary: `Run ${i}`,
        changes: [],
        logs: [],
        startedAt: `2026-12-07T18:0${i}:00.000Z`,
      });
    }
    db.insertSyncRun({
      id: 'r-slow-1',
      ruleId: ruleSlow.id,
      repoSlug: 'slow-repo',
      profileAId: gh.id,
      profileBId: tngl.id,
      direction: 'a_to_b',
      branchScope: 'main_only',
      dryRun: false,
      trigger: 'scheduler',
      status: 'success',
      summary: 'Slow 1',
      changes: [],
      logs: [],
      startedAt: '2026-12-07T18:02:30.000Z',
    });

    const capped = db.querySyncRuns({ perRepo: 2, limit: 10, offset: 0 });
    expect(capped.total).toBe(3); // 2 latest of fast-repo + 1 of slow-repo
    expect(capped.runs.map((r) => r.id)).toEqual(['r-fast-4', 'r-fast-3', 'r-slow-1']);

    const paged1 = db.querySyncRuns({ limit: 2, offset: 0 });
    expect(paged1.total).toBe(6);
    expect(paged1.hasMore).toBe(true);
    expect(paged1.runs).toHaveLength(2);

    const paged3 = db.querySyncRuns({ limit: 2, offset: 4 });
    expect(paged3.hasMore).toBe(false);
    expect(paged3.runs).toHaveLength(2);

    db.close();
  });
});
