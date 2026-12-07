import type { UpcomingRun } from '../shared/types.js';
import { DEFAULT_USER_ID, type GitSyncDb } from './db.js';
import {
  getTelegramConfig,
  notifySyncRun,
  runDriftCheck,
} from './notifications/telegram.js';
import { isRuleRunning, runSyncRule } from './sync-engine.js';

export function listUpcomingRuns(
  db: GitSyncDb,
  userIdOrNowMs: string | number = DEFAULT_USER_ID,
  maybeNowMs?: number
): UpcomingRun[] {
  const userId = typeof userIdOrNowMs === 'string' ? userIdOrNowMs : DEFAULT_USER_ID;
  const nowMs =
    typeof userIdOrNowMs === 'number' ? userIdOrNowMs : (maybeNowMs ?? Date.now());
  const upcoming: UpcomingRun[] = [];

  for (const rule of db.listSyncRules(userId)) {
    if (!rule.enabled || rule.intervalMinutes <= 0) continue;
    const dueMs = rule.intervalMinutes * 60_000;
    const lastMs = rule.lastRunAt ? Date.parse(rule.lastRunAt) : 0;
    const nextMs = lastMs ? lastMs + dueMs : nowMs;
    upcoming.push({
      kind: 'rule_sync',
      id: rule.id,
      label: rule.repoSlug,
      repoSlug: rule.repoSlug,
      profileAId: rule.profileAId,
      profileBId: rule.profileBId,
      direction: rule.direction,
      branchScope: rule.branchScope,
      intervalMinutes: rule.intervalMinutes,
      lastRunAt: rule.lastRunAt,
      nextRunAt: new Date(nextMs).toISOString(),
      dueNow: nextMs <= nowMs,
    });
  }

  const tg = getTelegramConfig(db, userId);
  if (
    tg.enabled &&
    tg.hasBotToken &&
    tg.chatId &&
    tg.notifyOnDrift &&
    tg.driftCheckIntervalMinutes > 0
  ) {
    const dueMs = tg.driftCheckIntervalMinutes * 60_000;
    const lastMs = tg.lastDriftCheckAt ? Date.parse(tg.lastDriftCheckAt) : 0;
    const nextMs = lastMs ? lastMs + dueMs : nowMs;
    upcoming.push({
      kind: 'drift_check',
      id: 'telegram-drift-check',
      label: 'Telegram Drift Check',
      intervalMinutes: tg.driftCheckIntervalMinutes,
      lastRunAt: tg.lastDriftCheckAt,
      nextRunAt: new Date(nextMs).toISOString(),
      dueNow: nextMs <= nowMs,
    });
  }

  upcoming.sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt));
  return upcoming;
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private tickRunning = false;
  private driftCheckRunning = new Set<string>();
  private readonly db: GitSyncDb;
  private readonly tickMs: number;

  constructor(db: GitSyncDb, tickMs = 30_000) {
    this.db = db;
    this.tickMs = tickMs;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.tickMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.tickRunning) return;
    this.tickRunning = true;
    try {
      await this.runTickBody();
    } finally {
      this.tickRunning = false;
    }
  }

  private async runTickBody(): Promise<void> {
    const now = Date.now();
    const users = this.db.listUsers();
    const userIds = users.length > 0 ? users.map((u) => u.id) : [DEFAULT_USER_ID];

    for (const userId of userIds) {
      const rules = this.db.listSyncRules(userId);

      // 1. Scheduled repository syncs for this user
      for (const rule of rules) {
        if (!rule.enabled || rule.intervalMinutes <= 0) continue;
        if (isRuleRunning(rule.id)) continue;

        const lastMs = rule.lastRunAt ? Date.parse(rule.lastRunAt) : 0;
        const dueMs = rule.intervalMinutes * 60_000;
        if (!lastMs || now - lastMs >= dueMs) {
          try {
            await runSyncRule(
              {
                db: this.db,
                onRunFinished: async (run) => {
                  await notifySyncRun(this.db, run, undefined, userId);
                },
              },
              rule.id,
              { dryRun: false, trigger: 'scheduler' }
            );
          } catch {
            // Errors are already recorded on the SyncRun & SyncRule
          }
        }
      }

      // 2. Periodic drift monitoring & Telegram alerts for this user
      const tg = getTelegramConfig(this.db, userId);
      if (
        tg.enabled &&
        tg.hasBotToken &&
        tg.chatId &&
        tg.notifyOnDrift &&
        tg.driftCheckIntervalMinutes > 0 &&
        !this.driftCheckRunning.has(userId)
      ) {
        const lastCheckMs = tg.lastDriftCheckAt ? Date.parse(tg.lastDriftCheckAt) : 0;
        const dueMs = tg.driftCheckIntervalMinutes * 60_000;
        if (!lastCheckMs || now - lastCheckMs >= dueMs) {
          this.driftCheckRunning.add(userId);
          try {
            await runDriftCheck(this.db, { userId, refresh: true });
          } catch {
            // Errors are recorded in notification log / telegram lastError
          } finally {
            this.driftCheckRunning.delete(userId);
          }
        }
      }
    }
  }
}
