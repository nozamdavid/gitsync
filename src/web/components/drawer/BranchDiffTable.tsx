import { useState } from 'react';
import { Copy, RefreshCw, TriangleAlert } from 'lucide-react';
import type { BranchDiffEntry, Profile } from '../../../shared/types';
import { ProviderIcon } from '../ProviderIcon';

export interface BranchDiffTableProps {
  branchDiffs: BranchDiffEntry[];
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  presentProfiles: Profile[];
}

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : 'Missing';
}

/**
 * Side-by-side branch SHA comparison across every profile that has this repo.
 * The drawer shell owns the fetch; each SHA cell offers a copy button.
 */
export function BranchDiffTable({
  branchDiffs,
  loading,
  error,
  onRefresh,
  presentProfiles,
}: BranchDiffTableProps) {
  const [copied, setCopied] = useState<string | null>(null);

  const copySha = async (key: string, sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopied(key);
      window.setTimeout(() => {
        setCopied((prev) => (prev === key ? null : prev));
      }, 1500);
    } catch {
      // Clipboard unavailable (e.g. insecure context) — ignore.
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <h3
          className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--fg-muted)' }}
        >
          Branch & Commit Comparison
        </h3>
        <button
          type="button"
          className="gs-btn gs-btn-ghost gs-btn-sm"
          onClick={onRefresh}
          disabled={loading}
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          Refresh branches
        </button>
      </div>

      {error && (
        <div
          className="mb-2.5 rounded-lg border px-3 py-2 text-[12px] flex items-center gap-2"
          style={{
            borderColor: 'var(--danger-border)',
            background: 'var(--danger-soft)',
            color: 'var(--fg-secondary)',
          }}
          role="alert"
        >
          <TriangleAlert size={13} style={{ color: 'var(--danger)' }} />
          {error}
        </div>
      )}

      {loading ? (
        <div
          className="rounded-lg border overflow-hidden"
          style={{ borderColor: 'var(--border)' }}
          aria-hidden="true"
        >
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="flex items-center gap-4 px-3 py-2.5"
              style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}
            >
              <div className="h-3 rounded animate-pulse w-28" style={{ background: 'var(--bg-muted)' }} />
              {presentProfiles.map((p) => (
                <div
                  key={p.id}
                  className="h-3 rounded animate-pulse w-14"
                  style={{ background: 'var(--bg-muted)' }}
                />
              ))}
              <div
                className="h-3 rounded animate-pulse w-16 ml-auto"
                style={{ background: 'var(--bg-muted)' }}
              />
            </div>
          ))}
        </div>
      ) : branchDiffs.length === 0 ? (
        <p className="text-[12.5px]" style={{ color: 'var(--fg-muted)' }}>
          No branches discovered yet. Press “Refresh branches” to fetch commit SHAs across every
          profile.
        </p>
      ) : (
        <div className="rounded-lg border overflow-x-auto" style={{ borderColor: 'var(--border)' }}>
          <table className="w-full border-collapse font-mono text-[12px]">
            <thead>
              <tr style={{ background: 'var(--bg-subtle)' }}>
                <th
                  className="text-left px-3 py-2 font-semibold text-[11px] uppercase tracking-wide whitespace-nowrap"
                  style={{ color: 'var(--fg-muted)' }}
                  scope="col"
                >
                  Branch
                </th>
                {presentProfiles.map((p) => (
                  <th
                    key={p.id}
                    className="text-left px-3 py-2 font-semibold text-[11px] uppercase tracking-wide whitespace-nowrap"
                    style={{ color: 'var(--fg-muted)' }}
                    scope="col"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <ProviderIcon provider={p.provider} size={11} />
                      {p.name}
                    </span>
                  </th>
                ))}
                <th
                  className="text-left px-3 py-2 font-semibold text-[11px] uppercase tracking-wide whitespace-nowrap"
                  style={{ color: 'var(--fg-muted)' }}
                  scope="col"
                >
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {branchDiffs.map((entry) => (
                <tr key={entry.branch} style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}>
                  <td
                    className="px-3 py-1.5 font-medium whitespace-nowrap"
                    style={{ color: 'var(--fg)' }}
                  >
                    {entry.branch}
                  </td>
                  {presentProfiles.map((p) => {
                    const sha = entry.shas[p.id];
                    const key = `${entry.branch}:${p.id}`;
                    return (
                      <td
                        key={p.id}
                        className="px-3 py-1.5 tabular-nums whitespace-nowrap"
                        style={{ color: sha ? 'var(--fg-secondary)' : 'var(--fg-muted)' }}
                      >
                        {sha ? (
                          <span className="inline-flex items-center gap-1">
                            {shortSha(sha)}
                            <button
                              type="button"
                              onClick={() => void copySha(key, sha)}
                              className="inline-flex items-center rounded p-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                              style={{ color: copied === key ? 'var(--success)' : 'var(--fg-muted)' }}
                              title="Copy full commit SHA"
                              aria-label={`Copy commit SHA for ${entry.branch} on ${p.name}`}
                            >
                              <Copy size={10} />
                            </button>
                          </span>
                        ) : (
                          shortSha(sha)
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-1.5 whitespace-nowrap">
                    {entry.status === 'synced' ? (
                      <span className="font-medium" style={{ color: 'var(--success)' }}>
                        Synced
                      </span>
                    ) : entry.status === 'diverged' ? (
                      <span className="font-medium" style={{ color: 'var(--danger)' }}>
                        Diverged
                      </span>
                    ) : (
                      <span className="font-medium" style={{ color: 'var(--warning)' }}>
                        Missing
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
