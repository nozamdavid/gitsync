import type { UpcomingRun } from '../shared/types.js';
import type { GitSyncDb } from './db.js';
import {
  getTelegramConfig,
  notifySyncRun,
  runDriftCheck,
} from './notifications/telegram.js';
import { isRuleRunning, runSyncRule } from './sync-engine.js';

export function listUpcomingRuns(db: GitSyncDb, nowMs = Date.now()): UpcomingRun[] {
  const upcoming: UpcomingRun[] = [];

  for (const rule of db.listSyncRules()) {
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

  const tg = getTelegramConfig(db);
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
  private driftCheckRunning = false;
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
    const rules = this.db.listSyncRules();

    // 1. Scheduled repository syncs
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
                await notifySyncRun(this.db, run);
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

    // 2. Periodic drift monitoring & Telegram alerts
    const tg = getTelegramConfig(this.db);
    if (
      tg.enabled &&
      tg.hasBotToken &&
      tg.chatId &&
      tg.notifyOnDrift &&
      tg.driftCheckIntervalMinutes > 0 &&
      !this.driftCheckRunning
    ) {
      const lastCheckMs = tg.lastDriftCheckAt ? Date.parse(tg.lastDriftCheckAt) : 0;
      const dueMs = tg.driftCheckIntervalMinutes * 60_000;
      if (!lastCheckMs || now - lastCheckMs >= dueMs) {
        this.driftCheckRunning = true;
        try {
          await runDriftCheck(this.db, { refresh: true });
        } catch {
          // Errors are recorded in notification log / telegram lastError
        } finally {
          this.driftCheckRunning = false;
        }
      }
    }
  }
}
