import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Play,
  RefreshCw,
  Terminal,
  User,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  Profile,
  SyncRun,
  SyncRunStatus,
  SyncTrigger,
  UpcomingRun,
} from '../../shared/types';
import { api } from '../lib/api';

export interface ActivityViewProps {
  runs: SyncRun[];
  upcoming: UpcomingRun[];
  profiles: Profile[];
  loading: boolean;
  runningRuleIds: Set<string>;
  onRefresh: () => void;
  onRunRule: (ruleId: string) => Promise<void>;
  onRunDriftCheck: () => Promise<void>;
  liveLogsByRun: Record<string, string[]>;
}

function statusMeta(status: SyncRunStatus): {
  label: string;
  color: string;
  bg: string;
  border: string;
} {
  switch (status) {
    case 'success':
      return {
        label: 'Success',
        color: 'var(--success)',
        bg: 'var(--success-soft)',
        border: 'var(--success-border)',
      };
    case 'conflict':
      return {
        label: 'Conflict',
        color: 'var(--warning)',
        bg: 'var(--warning-soft)',
        border: 'var(--warning-border)',
      };
    case 'partial':
      return {
        label: 'Partial',
        color: 'var(--warning)',
        bg: 'var(--warning-soft)',
        border: 'var(--warning-border)',
      };
    case 'error':
      return {
        label: 'Error',
        color: 'var(--danger)',
        bg: 'var(--danger-soft)',
        border: 'var(--danger-border)',
      };
    case 'running':
      return {
        label: 'Running',
        color: 'var(--accent-fg)',
        bg: 'var(--accent-soft)',
        border: 'var(--border-strong)',
      };
  }
}

function triggerMeta(trigger?: SyncTrigger): {
  label: string;
  icon: typeof User;
  tone: 'neutral' | 'accent';
} {
  switch (trigger) {
    case 'scheduler':
      return { label: 'Scheduled', icon: CalendarClock, tone: 'accent' };
    case 'webhook':
      return { label: 'Webhook', icon: Webhook, tone: 'accent' };
    default:
      return { label: 'Manual', icon: User, tone: 'neutral' };
  }
}

function formatDuration(start: string, end?: string): string {
  if (!end) return 'in progress';
  const ms = Math.max(0, Date.parse(end) - Date.parse(start));
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatCountdown(nextRunAt: string, nowMs: number): string {
  const diffMs = Date.parse(nextRunAt) - nowMs;
  if (diffMs <= 15_000) return 'due now';
  const totalSec = Math.round(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 1) return `in ${totalSec}s`;
  if (mins < 2) return remSec > 0 ? `in 1m ${remSec}s` : 'in 1m';
  if (mins < 60) return `in ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `in ${hrs}h ${remMins}m` : `in ${hrs}h`;
}

function formatRunTime(iso: string, nowMs: number): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return iso;
  const diffMs = Math.max(0, nowMs - ts);
  const sixHoursMs = 6 * 60 * 60_000;
  if (diffMs < sixHoursMs) {
    const totalSec = Math.floor(diffMs / 1000);
    if (totalSec < 45) return 'just now';
    const mins = Math.floor(totalSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return remMins > 0 ? `${hrs}h ${remMins}m ago` : `${hrs}h ago`;
  }
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatInterval(minutes: number): string {
  if (minutes < 60) return `every ${minutes}m`;
  const hrs = minutes / 60;
  return Number.isInteger(hrs) ? `every ${hrs}h` : `every ${minutes}m`;
}

export function ActivityView({
  runs,
  upcoming,
  profiles,
  loading,
  runningRuleIds,
  onRefresh,
  onRunRule,
  onRunDriftCheck,
  liveLogsByRun,
}: ActivityViewProps) {
  const PAGE_SIZE = 20;
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [page, setPage] = useState(0);
  const [pagedRuns, setPagedRuns] = useState<SyncRun[]>([]);
  const [totalRuns, setTotalRuns] = useState(0);
  const [totalAllRuns, setTotalAllRuns] = useState(0);
  const [loadingPage, setLoadingPage] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | SyncRunStatus>('all');
  const [triggerFilter, setTriggerFilter] = useState<'all' | SyncTrigger>('all');
  const [runningDrift, setRunningDrift] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(id);
  }, []);

  const fetchHistoryPage = useCallback(async () => {
    setLoadingPage(true);
    try {
      const res = await api.listRuns({
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        perRepo: showAllHistory ? undefined : 2,
        status: statusFilter === 'all' ? undefined : statusFilter,
        trigger: triggerFilter === 'all' ? undefined : triggerFilter,
      });
      setPagedRuns(res.runs);
      setTotalRuns(res.total);
      setTotalAllRuns(res.totalAll);
    } catch {
      // keep existing runs on transient failure
    } finally {
      setLoadingPage(false);
    }
  }, [page, showAllHistory, statusFilter, triggerFilter]);

  // Refetch whenever pagination, filters, or live runs stream changes
  const latestRunSignature = runs[0] ? `${runs[0].id}:${runs[0].status}:${runs[0].finishedAt ?? ''}` : '';
  useEffect(() => {
    void fetchHistoryPage();
  }, [fetchHistoryPage, latestRunSignature]);

  const imminentCutoffMs = 2 * 60_000;
  const imminentUpcoming = upcoming.filter(
    (item) => Date.parse(item.nextRunAt) - nowMs < imminentCutoffMs
  );
  const visibleUpcoming = showAllUpcoming ? upcoming : imminentUpcoming;
  const hiddenUpcomingCount = Math.max(0, upcoming.length - imminentUpcoming.length);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const liveById = new Map(runs.map((r) => [r.id, r]));
  const displayedRuns = pagedRuns.map((r) => liveById.get(r.id) ?? r);
  const totalPages = Math.max(1, Math.ceil(totalRuns / PAGE_SIZE));
  const hiddenOlderByPerRepo = !showAllHistory ? Math.max(0, totalAllRuns - totalRuns) : 0;

  const handleRunDrift = async () => {
    setRunningDrift(true);
    try {
      await onRunDriftCheck();
    } finally {
      setRunningDrift(false);
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0">
      <header
        className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
            Sync Activity
          </h1>
          <p className="text-[13px] mt-0.5" style={{ color: 'var(--fg-secondary)' }}>
            Upcoming scheduled runs, manual vs. automated triggers, ref-level diffs, and live git logs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={triggerFilter}
            onChange={(e) => {
              setTriggerFilter(e.target.value as 'all' | SyncTrigger);
              setPage(0);
            }}
            className="gs-select"
            aria-label="Filter runs by trigger"
          >
            <option value="all">All triggers</option>
            <option value="manual">Manual</option>
            <option value="scheduler">Scheduled</option>
            <option value="webhook">Webhook</option>
          </select>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as 'all' | SyncRunStatus);
              setPage(0);
            }}
            className="gs-select"
            aria-label="Filter runs by status"
          >
            <option value="all">All statuses ({totalAllRuns || runs.length})</option>
            <option value="success">Success</option>
            <option value="conflict">Conflict</option>
            <option value="error">Error</option>
            <option value="running">Running</option>
          </select>
          <button
            type="button"
            onClick={() => {
              onRefresh();
              void fetchHistoryPage();
            }}
            disabled={loading || loadingPage}
            className="gs-btn"
          >
            <RefreshCw size={14} className={loading || loadingPage ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-6">
        {/* Coming Soon / Upcoming Scheduled Runs */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <CalendarClock size={15} style={{ color: 'var(--accent)' }} />
              <h2 className="text-[13.5px] font-semibold" style={{ color: 'var(--fg)' }}>
                Coming Soon
              </h2>
              <span
                className="px-1.5 py-0.5 text-[11px] font-mono rounded-full tabular-nums"
                style={{ background: 'var(--bg-muted)', color: 'var(--fg-secondary)' }}
                title={`${imminentUpcoming.length} due in under 2m, ${upcoming.length} total scheduled`}
              >
                {showAllUpcoming ? upcoming.length : imminentUpcoming.length}
              </span>
            </div>
            <div className="flex items-center gap-2.5">
              {hiddenUpcomingCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAllUpcoming((v) => !v)}
                  className="gs-btn gs-btn-ghost gs-btn-sm"
                >
                  {showAllUpcoming ? 'Show < 2m only' : `Show all (${upcoming.length})`}
                </button>
              )}
              <span className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                Scheduler checks every 30s
              </span>
            </div>
          </div>

          {upcoming.length === 0 ? (
            <div
              className="rounded-lg border px-4 py-3 text-[12.5px]"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg-subtle)',
                color: 'var(--fg-secondary)',
              }}
            >
              No scheduled runs queued yet. Set an auto-sync interval on any repository rule or
              enable periodic drift checks in <span className="font-medium">Alerts &amp; Settings</span>.
            </div>
          ) : visibleUpcoming.length === 0 ? (
            <div
              className="rounded-lg border px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[12.5px]"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg-subtle)',
                color: 'var(--fg-secondary)',
              }}
            >
              <span>
                No runs in the next 2 minutes. Next up:{' '}
                <span className="font-mono font-medium" style={{ color: 'var(--fg)' }}>
                  {upcoming[0].label}
                </span>{' '}
                ({formatCountdown(upcoming[0].nextRunAt, nowMs)}).
              </span>
              <button
                type="button"
                onClick={() => setShowAllUpcoming(true)}
                className="gs-btn gs-btn-sm"
              >
                Show {hiddenUpcomingCount} more
              </button>
            </div>
          ) : (
            <div
              className="rounded-lg border overflow-hidden divide-y"
              style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
            >
              {visibleUpcoming.map((item) => {
                const profA = item.profileAId ? profileMap.get(item.profileAId) : undefined;
                const profB = item.profileBId ? profileMap.get(item.profileBId) : undefined;
                const isRunning =
                  item.kind === 'rule_sync' ? runningRuleIds.has(item.id) : runningDrift;
                const countdown = formatCountdown(item.nextRunAt, nowMs);
                const dueSoon = countdown === 'due now';

                return (
                  <div
                    key={`${item.kind}:${item.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
                    style={{ borderColor: 'var(--border)' }}
                  >
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-mono font-medium shrink-0"
                        style={
                          dueSoon
                            ? {
                                background: 'var(--accent-soft)',
                                color: 'var(--accent-fg)',
                                border: '1px solid var(--border-strong)',
                              }
                            : {
                                background: 'var(--bg-muted)',
                                color: 'var(--fg)',
                              }
                        }
                      >
                        <Clock size={11} />
                        {countdown}
                      </span>

                      {item.kind === 'drift_check' ? (
                        <span
                          className="inline-flex items-center gap-1.5 text-[13px] font-medium"
                          style={{ color: 'var(--fg)' }}
                        >
                          <Bell size={13} style={{ color: 'var(--accent)' }} />
                          {item.label}
                        </span>
                      ) : (
                        <>
                          <span
                            className="font-mono text-[13px] font-medium"
                            style={{ color: 'var(--fg)' }}
                          >
                            {item.repoSlug}
                          </span>
                          <span
                            className="inline-flex items-center gap-1 text-[12px]"
                            style={{ color: 'var(--fg-secondary)' }}
                          >
                            <span>{profA?.name ?? 'A'}</span>
                            {item.direction === 'a_to_b' && <ArrowRight size={12} />}
                            {item.direction === 'b_to_a' && <ArrowLeft size={12} />}
                            {item.direction === 'bidirectional' && <ArrowLeftRight size={12} />}
                            <span>{profB?.name ?? 'B'}</span>
                          </span>
                        </>
                      )}

                      <span
                        className="px-1.5 py-0.5 rounded text-[11px] font-mono"
                        style={{ background: 'var(--bg-subtle)', color: 'var(--fg-muted)', border: '1px solid var(--border)' }}
                      >
                        {formatInterval(item.intervalMinutes)}
                      </span>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      <span
                        className="text-[11.5px] font-mono hidden sm:inline"
                        style={{ color: 'var(--fg-muted)' }}
                        title={new Date(item.nextRunAt).toLocaleString()}
                      >
                        {new Date(item.nextRunAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() =>
                          item.kind === 'drift_check'
                            ? void handleRunDrift()
                            : void onRunRule(item.id)
                        }
                        className="gs-btn gs-btn-sm"
                      >
                        {isRunning ? (
                          <RefreshCw size={12} className="animate-spin" />
                        ) : (
                          <Play size={12} />
                        )}
                        {isRunning ? 'Running…' : 'Run now'}
                      </button>
                    </div>
                  </div>
                );
              })}
              {!showAllUpcoming && hiddenUpcomingCount > 0 && (
                <div
                  className="px-4 py-2 flex items-center justify-between text-[12px]"
                  style={{ background: 'var(--bg-subtle)', borderColor: 'var(--border)', color: 'var(--fg-muted)' }}
                >
                  <span>
                    {hiddenUpcomingCount} later scheduled {hiddenUpcomingCount === 1 ? 'run' : 'runs'} hidden
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAllUpcoming(true)}
                    className="gs-btn gs-btn-ghost gs-btn-sm"
                  >
                    Show more
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Past & Live Runs */}
        <section>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
            <div className="flex items-center gap-2">
              <Terminal size={15} style={{ color: 'var(--fg-muted)' }} />
              <h2 className="text-[13.5px] font-semibold" style={{ color: 'var(--fg)' }}>
                Run History
              </h2>
              <span
                className="px-1.5 py-0.5 text-[11px] font-mono rounded-full tabular-nums"
                style={{ background: 'var(--bg-muted)', color: 'var(--fg-secondary)' }}
              >
                {totalRuns}
              </span>
              {!showAllHistory && (
                <span className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                  (max 2 per repo)
                </span>
              )}
            </div>

            {(hiddenOlderByPerRepo > 0 || showAllHistory) && (
              <button
                type="button"
                onClick={() => {
                  setShowAllHistory((v) => !v);
                  setPage(0);
                }}
                className="gs-btn gs-btn-ghost gs-btn-sm"
              >
                {showAllHistory ? 'Show max 2 / repo' : `Show all history (${totalAllRuns})`}
              </button>
            )}
          </div>

          {displayedRuns.length === 0 ? (
            <div
              className="rounded-lg border px-6 py-10 text-center max-w-lg mx-auto mt-4"
              style={{
                background: 'var(--bg-subtle)',
                borderColor: 'var(--border)',
              }}
            >
              <Terminal size={22} className="mx-auto mb-2.5" style={{ color: 'var(--fg-muted)' }} />
              <div className="text-[14px] font-medium" style={{ color: 'var(--fg)' }}>
                {totalAllRuns === 0 && runs.length === 0
                  ? 'No sync runs recorded yet'
                  : 'No runs match the active filters'}
              </div>
              <p className="text-[13px] mt-1" style={{ color: 'var(--fg-secondary)' }}>
                {totalAllRuns === 0 && runs.length === 0
                  ? 'Configure a sync rule on any repository and run a Dry Run or Sync Now to inspect push activity here.'
                  : 'Try clearing the status or trigger filter to see all recorded runs.'}
              </p>
            </div>
          ) : (
            <div
              className="rounded-lg border overflow-hidden divide-y"
              style={{
                borderColor: 'var(--border)',
                background: 'var(--bg)',
              }}
            >
              {displayedRuns.map((run) => {
                const expanded = expandedId === run.id;
                const meta = statusMeta(run.status);
                const trig = triggerMeta(run.trigger);
                const TrigIcon = trig.icon;
                const profA = profileMap.get(run.profileAId);
                const profB = profileMap.get(run.profileBId);
                const logs = liveLogsByRun[run.id] ?? run.logs;

                return (
                  <div key={run.id} style={{ borderColor: 'var(--border)' }}>
                    <button
                      type="button"
                      onClick={() => setExpandedId(expanded ? null : run.id)}
                      className="w-full flex items-center gap-2.5 px-4 py-3 text-left transition-colors cursor-pointer hover:bg-[var(--bg-hover)]"
                    >
                      <span style={{ color: 'var(--fg-muted)' }}>
                        {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                      </span>

                      <span
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium shrink-0"
                        style={{
                          color: meta.color,
                          background: meta.bg,
                          border: `1px solid ${meta.border}`,
                        }}
                      >
                        {run.status === 'success' && <CheckCircle2 size={12} />}
                        {(run.status === 'conflict' || run.status === 'partial') && (
                          <AlertTriangle size={12} />
                        )}
                        {run.status === 'error' && <XCircle size={12} />}
                        {run.status === 'running' && <RefreshCw size={12} className="animate-spin" />}
                        {meta.label}
                      </span>

                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium shrink-0"
                        style={
                          trig.tone === 'accent'
                            ? {
                                background: 'var(--accent-soft)',
                                color: 'var(--accent-fg)',
                              }
                            : {
                                background: 'var(--bg-muted)',
                                color: 'var(--fg-secondary)',
                              }
                        }
                        title={`Triggered by ${trig.label.toLowerCase()}`}
                      >
                        <TrigIcon size={11} />
                        {trig.label}
                      </span>

                      <span className="font-mono text-[13px] font-medium shrink-0" style={{ color: 'var(--fg)' }}>
                        {run.repoSlug}
                      </span>

                      {run.dryRun && (
                        <span
                          className="px-1.5 py-0.5 text-[11px] font-mono rounded shrink-0"
                          style={{
                            background: 'var(--bg-muted)',
                            color: 'var(--fg-secondary)',
                          }}
                        >
                          dry-run
                        </span>
                      )}

                      <span
                        className="inline-flex items-center gap-1 text-[12px] shrink-0"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        <span>{profA?.name ?? 'A'}</span>
                        {run.direction === 'a_to_b' && <ArrowRight size={12} />}
                        {run.direction === 'b_to_a' && <ArrowLeft size={12} />}
                        {run.direction === 'bidirectional' && <ArrowLeftRight size={12} />}
                        <span>{profB?.name ?? 'B'}</span>
                      </span>

                      <span
                        className="flex-1 text-[12.5px] truncate"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        {run.summary}
                      </span>

                      <span
                        className="inline-flex items-center gap-1 text-[11.5px] font-mono shrink-0"
                        style={{ color: 'var(--fg-muted)' }}
                      >
                        <Clock size={12} />
                        {formatDuration(run.startedAt, run.finishedAt)}
                      </span>

                      <span
                        className="text-[11.5px] font-mono shrink-0 hidden sm:inline"
                        style={{ color: 'var(--fg-muted)' }}
                        title={new Date(run.startedAt).toLocaleString()}
                      >
                        {formatRunTime(run.startedAt, nowMs)}
                      </span>
                    </button>

                    {expanded && (
                      <div
                        className="px-4 pb-4 pt-3 border-t space-y-3"
                        style={{
                          background: 'var(--bg-subtle)',
                          borderColor: 'var(--border)',
                        }}
                      >
                        {run.changes.length > 0 && (
                          <div>
                            <div
                              className="text-[11.5px] font-semibold uppercase tracking-wider mb-1.5"
                              style={{ color: 'var(--fg-muted)' }}
                            >
                              Ref Changes ({run.changes.length})
                            </div>
                            <div
                              className="rounded-md border overflow-hidden divide-y text-[12px]"
                              style={{
                                borderColor: 'var(--border)',
                                background: 'var(--bg)',
                              }}
                            >
                              {run.changes.map((ch, idx) => (
                                <div
                                  key={`${ch.ref}-${idx}`}
                                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
                                  style={{ borderColor: 'var(--border)' }}
                                >
                                  <span className="font-mono font-medium" style={{ color: 'var(--fg)' }}>
                                    {ch.ref}
                                  </span>
                                  <div className="flex items-center gap-2 font-mono text-[11.5px]">
                                    {ch.oldSha && ch.action !== 'deleted' && (
                                      <span style={{ color: 'var(--fg-muted)' }}>
                                        {ch.oldSha.slice(0, 7)} →
                                      </span>
                                    )}
                                    {ch.action === 'deleted' && ch.oldSha && (
                                      <span className="line-through" style={{ color: 'var(--fg-muted)' }}>
                                        {ch.oldSha.slice(0, 7)}
                                      </span>
                                    )}
                                    {ch.newSha && ch.action !== 'deleted' && (
                                      <span style={{ color: 'var(--fg)' }}>{ch.newSha.slice(0, 7)}</span>
                                    )}
                                    <span
                                      className="px-1.5 py-0.5 rounded font-sans font-medium"
                                      style={{
                                        background:
                                          ch.action === 'conflict' || ch.action === 'deleted'
                                            ? 'var(--warning-soft)'
                                            : ch.action === 'error'
                                              ? 'var(--danger-soft)'
                                              : ch.action === 'up_to_date' || ch.action === 'skipped'
                                                ? 'var(--bg-muted)'
                                                : 'var(--success-soft)',
                                        color:
                                          ch.action === 'conflict' || ch.action === 'deleted'
                                            ? 'var(--warning)'
                                            : ch.action === 'error'
                                              ? 'var(--danger)'
                                              : ch.action === 'up_to_date' || ch.action === 'skipped'
                                                ? 'var(--fg-secondary)'
                                                : 'var(--success)',
                                      }}
                                    >
                                      {ch.action.replace('_', ' ')}
                                    </span>
                                  </div>
                                  {ch.detail && (
                                    <div
                                      className="w-full text-[11.5px]"
                                      style={{ color: 'var(--fg-secondary)' }}
                                    >
                                      {ch.detail}
                                    </div>
                                  )}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        <div>
                          <div
                            className="text-[11.5px] font-semibold uppercase tracking-wider mb-1.5"
                            style={{ color: 'var(--fg-muted)' }}
                          >
                            Log Output
                          </div>
                          <pre
                            className="rounded-md border p-3 text-[12px] font-mono overflow-x-auto max-h-64 overflow-y-auto m-0 leading-relaxed"
                            style={{
                              borderColor: 'var(--border)',
                              background: 'var(--bg)',
                              color: 'var(--fg-secondary)',
                            }}
                          >
                            {logs.length > 0 ? logs.join('\n') : '(no log lines)'}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Footer: Show more + pagination */}
              {(totalPages > 1 || hiddenOlderByPerRepo > 0) && (
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
                  style={{
                    background: 'var(--bg-subtle)',
                    borderColor: 'var(--border)',
                    color: 'var(--fg-muted)',
                  }}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="tabular-nums">
                      Showing {page * PAGE_SIZE + 1}–{Math.min(totalRuns, (page + 1) * PAGE_SIZE)} of{' '}
                      {totalRuns}
                    </span>
                    {hiddenOlderByPerRepo > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          setShowAllHistory(true);
                          setPage(0);
                        }}
                        className="gs-btn gs-btn-sm"
                      >
                        Show more ({hiddenOlderByPerRepo} older)
                      </button>
                    )}
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={page === 0 || loadingPage}
                        onClick={() => setPage((p) => Math.max(0, p - 1))}
                        className="gs-btn gs-btn-sm"
                      >
                        <ChevronLeft size={13} />
                        Prev
                      </button>
                      <span className="px-2 font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--fg-secondary)' }}>
                        {page + 1} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={page + 1 >= totalPages || loadingPage}
                        onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                        className="gs-btn gs-btn-sm"
                      >
                        Next
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
