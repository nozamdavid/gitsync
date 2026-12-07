import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  RefreshCw,
  Terminal,
  XCircle,
} from 'lucide-react';
import type { Profile, SyncRun, SyncRunStatus } from '../../shared/types';

export interface ActivityViewProps {
  runs: SyncRun[];
  profiles: Profile[];
  loading: boolean;
  onRefresh: () => void;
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

function formatDuration(start: string, end?: string): string {
  if (!end) return 'in progress';
  const ms = Math.max(0, Date.parse(end) - Date.parse(start));
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ActivityView({
  runs,
  profiles,
  loading,
  onRefresh,
  liveLogsByRun,
}: ActivityViewProps) {
  const [expandedId, setExpandedId] = useState<string | null>(runs[0]?.id ?? null);
  const autoExpandedRef = useRef(false);
  const [statusFilter, setStatusFilter] = useState<'all' | SyncRunStatus>('all');

  useEffect(() => {
    if (!autoExpandedRef.current && expandedId === null && runs.length > 0) {
      autoExpandedRef.current = true;
      setExpandedId(runs[0].id);
    }
  }, [runs, expandedId]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const filtered =
    statusFilter === 'all' ? runs : runs.filter((r) => r.status === statusFilter);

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
            Execution history, ref-level push details, conflict reports, and live git logs.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | SyncRunStatus)}
            className="gs-select"
            aria-label="Filter runs by status"
          >
            <option value="all">All statuses ({runs.length})</option>
            <option value="success">Success</option>
            <option value="conflict">Conflict</option>
            <option value="error">Error</option>
            <option value="running">Running</option>
          </select>
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="gs-btn"
          >
            <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        {filtered.length === 0 ? (
          <div
            className="rounded-lg border px-6 py-10 text-center max-w-lg mx-auto mt-8"
            style={{
              background: 'var(--bg-subtle)',
              borderColor: 'var(--border)',
            }}
          >
            <Terminal size={22} className="mx-auto mb-2.5" style={{ color: 'var(--fg-muted)' }} />
            <div className="text-[14px] font-medium" style={{ color: 'var(--fg)' }}>
              No sync runs recorded yet
            </div>
            <p className="text-[13px] mt-1" style={{ color: 'var(--fg-secondary)' }}>
              Configure a sync rule on any repository and run a Dry Run or Sync Now to inspect push
              activity here.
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
            {filtered.map((run) => {
              const expanded = expandedId === run.id;
              const meta = statusMeta(run.status);
              const profA = profileMap.get(run.profileAId);
              const profB = profileMap.get(run.profileBId);
              const logs = liveLogsByRun[run.id] ?? run.logs;

              return (
                <div key={run.id} style={{ borderColor: 'var(--border)' }}>
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : run.id)}
                    className="w-full flex items-center gap-3 px-4 py-3 text-left transition-colors cursor-pointer hover:bg-[var(--bg-hover)]"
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

                    <span className="font-mono text-[13px] font-medium" style={{ color: 'var(--fg)' }}>
                      {run.repoSlug}
                    </span>

                    {run.dryRun && (
                      <span
                        className="px-1.5 py-0.5 text-[11px] font-mono rounded"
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
                    >
                      {new Date(run.startedAt).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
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
          </div>
        )}
      </div>
    </div>
  );
}
