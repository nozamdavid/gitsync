import { useEffect, useRef } from 'react';
import { Loader2, ScrollText, Square } from 'lucide-react';
import type { SyncRefChange, SyncRun } from '../../../shared/types';

export interface SyncOutputPanelProps {
  run: SyncRun | null;
  liveLogs: string[];
}

const ACTION_STYLES: Record<SyncRefChange['action'], React.CSSProperties> = {
  pushed: { background: 'var(--accent-soft)', color: 'var(--accent-fg)' },
  created: { background: 'var(--success-soft)', color: 'var(--success)' },
  fast_forwarded: { background: 'var(--success-soft)', color: 'var(--success)' },
  deleted: { background: 'var(--warning-soft)', color: 'var(--warning)' },
  up_to_date: { background: 'var(--bg-muted)', color: 'var(--fg-muted)' },
  conflict: { background: 'var(--danger-soft)', color: 'var(--danger)' },
  skipped: { background: 'var(--bg-muted)', color: 'var(--fg-muted)' },
  error: { background: 'var(--danger-soft)', color: 'var(--danger)' },
};

function RunStatusPill({ status }: { status: SyncRun['status'] }) {
  const map: Record<SyncRun['status'], { label: string; bg: string; color: string; border: string }> = {
    running: { label: 'Running', bg: 'var(--accent-soft)', color: 'var(--accent-fg)', border: 'var(--accent-soft)' },
    success: { label: 'Success', bg: 'var(--success-soft)', color: 'var(--success)', border: 'var(--success-border)' },
    partial: { label: 'Partial', bg: 'var(--warning-soft)', color: 'var(--warning)', border: 'var(--warning-border)' },
    conflict: { label: 'Conflict', bg: 'var(--warning-soft)', color: 'var(--warning)', border: 'var(--warning-border)' },
    error: { label: 'Error', bg: 'var(--danger-soft)', color: 'var(--danger)', border: 'var(--danger-border)' },
  };
  const s = map[status];
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11.5px] font-medium"
      style={{ background: s.bg, color: s.color, border: `1px solid ${s.border}` }}
    >
      {status === 'running' && <Loader2 size={11} className="animate-spin" />}
      {s.label}
    </span>
  );
}

/**
 * Live output & last run summary: status pill, summary line, per-ref change
 * rows, and an auto-scrolled monospace log viewer.
 */
export function SyncOutputPanel({ run, liveLogs }: SyncOutputPanelProps) {
  const logsRef = useRef<HTMLDivElement | null>(null);

  // Keep the newest log line visible
  useEffect(() => {
    if (logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  }, [liveLogs.length, run]);

  const logLines = liveLogs.length > 0 ? liveLogs : (run?.logs ?? []);
  if (run === null && logLines.length === 0) return null;

  return (
    <div
      className="mt-5 rounded-lg border overflow-hidden"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <div
        className="flex items-center justify-between gap-2 px-3 py-2"
        style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}
      >
        <h4
          className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--fg-muted)' }}
        >
          <ScrollText size={13} />
          Live Output & Last Run
        </h4>
        {run && <RunStatusPill status={run.status} />}
      </div>
      <div className="px-3 py-2.5 space-y-2.5">
        {run && (
          <>
            <p className="text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
              {run.summary}
              {run.dryRun && (
                <span
                  className="ml-2 px-1.5 py-0.5 rounded text-[11px] font-medium"
                  style={{ background: 'var(--bg-muted)', color: 'var(--fg-muted)' }}
                >
                  Dry run
                </span>
              )}
            </p>
            {run.changes.length > 0 && (
              <ul className="space-y-1">
                {run.changes.map((change, i) => (
                  <li
                    key={`${change.ref}-${i}`}
                    className="flex items-center gap-2 flex-wrap text-[12px]"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    <Square
                      size={9}
                      className="shrink-0"
                      style={{ color: 'var(--fg-muted)' }}
                      aria-hidden="true"
                    />
                    <span className="font-mono">{change.ref}</span>
                    <span
                      className="px-1.5 rounded text-[11px] font-medium font-mono"
                      style={ACTION_STYLES[change.action] ?? ACTION_STYLES.skipped}
                    >
                      {change.action}
                    </span>
                    {change.oldSha && change.newSha && (
                      <span className="font-mono tabular-nums" style={{ color: 'var(--fg-muted)' }}>
                        {change.oldSha.slice(0, 7)} → {change.newSha.slice(0, 7)}
                      </span>
                    )}
                    {change.detail && (
                      <span className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                        {change.detail}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {logLines.length > 0 && (
          <div
            ref={logsRef}
            className="max-h-40 overflow-y-auto rounded-md border px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--fg-secondary)' }}
            aria-label="Sync log output"
          >
            {logLines.join('\n')}
          </div>
        )}
      </div>
    </div>
  );
}
