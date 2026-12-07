import type { GitSyncDb } from './db.js';
import { isRuleRunning, runSyncRule } from './sync-engine.js';

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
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
    const now = Date.now();
    const rules = this.db.listSyncRules();
    for (const rule of rules) {
      if (!rule.enabled || rule.intervalMinutes <= 0) continue;
      if (isRuleRunning(rule.id)) continue;

      const lastMs = rule.lastRunAt ? Date.parse(rule.lastRunAt) : 0;
      const dueMs = rule.intervalMinutes * 60_000;
      if (!lastMs || now - lastMs >= dueMs) {
        try {
          await runSyncRule({ db: this.db }, rule.id, { dryRun: false });
        } catch {
          // Errors are already recorded on the SyncRun & SyncRule
        }
      }
    }
  }
}
