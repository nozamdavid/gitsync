import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  ChevronRight,
  ExternalLink,
  GitBranch,
  GitCompareArrows,
  Info,
  Loader2,
  Lock,
  Play,
  Plus,
  RefreshCw,
  Search,
  Server,
  TriangleAlert,
  User,
} from 'lucide-react';
import type {
  BranchScope,
  CompareResponse,
  Profile,
  ProviderType,
  RepoComparisonRow,
  SyncDirection,
  SyncRule,
} from '../../shared/types';
import { api } from '../lib/api';
import { ProviderIcon } from './ProviderIcon';

export interface CompareViewProps {
  profiles: Profile[];
  compare: CompareResponse | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  selectedProfileIds: string[];
  onToggleProfileColumn: (profileId: string) => void;
  onRefresh: (includeRefs?: boolean) => void;
  onReloadCached?: () => void;
  onSelectRepo: (row: RepoComparisonRow) => void;
  onQuickToggleRule: (rule: SyncRule) => Promise<void>;
  onRunRule: (ruleId: string, dryRun?: boolean) => Promise<void>;
  onRunAll: (dryRun?: boolean) => Promise<void>;
  runningRuleIds: Set<string>;
  runningAll: boolean;
  onNavigateProfiles: (presetProvider?: ProviderType) => void;
}

type FilterTab = 'all' | 'missing' | 'diverged' | 'synced' | 'enabled';
type PrivacyFilter = 'any' | 'private' | 'public';

interface BatchState {
  profileAId: string;
  profileBId: string;
  direction: SyncDirection;
  branchScope: BranchScope;
  intervalMinutes: number;
  autoCreateMissing: boolean;
}

function shortProfileLabel(profiles: Profile[], profileId: string): string {
  const profile = profiles.find((p) => p.id === profileId);
  if (!profile) return '?';
  const firstWord = profile.name.trim().split(/\s+/)[0];
  if (firstWord) return firstWord;
  return profile.username || profile.provider;
}

function formatTime(iso: string | undefined): string | null {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return null;
  }
}

function Switch({
  checked,
  onChange,
  disabled,
  title,
}: {
  checked: boolean;
  onChange: () => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      title={title}
      aria-label={title}
      onClick={(e) => {
        e.stopPropagation();
        onChange();
      }}
      className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      style={{
        background: checked ? 'var(--accent)' : 'var(--bg-active)',
        border: `1px solid ${checked ? 'var(--accent)' : 'var(--border-strong)'}`,
      }}
    >
      <span
        className="absolute h-[12px] w-[12px] rounded-full bg-white transition-transform"
        style={{ left: checked ? '16px' : '2px' }}
      />
    </button>
  );
}

function ToneBadge({
  tone,
  children,
  dashed,
  title,
}: {
  tone: 'success' | 'warning' | 'danger' | 'muted' | 'accent';
  children: React.ReactNode;
  dashed?: boolean;
  title?: string;
}) {
  const styles: Record<typeof tone, React.CSSProperties> = {
    success: {
      background: 'var(--success-soft)',
      color: 'var(--success)',
      border: '1px solid var(--success-border)',
    },
    warning: {
      background: 'var(--warning-soft)',
      color: 'var(--warning)',
      border: '1px solid var(--warning-border)',
    },
    danger: {
      background: 'var(--danger-soft)',
      color: 'var(--danger)',
      border: '1px solid var(--danger-border)',
    },
    muted: {
      background: 'var(--bg-muted)',
      color: 'var(--fg-muted)',
      border: '1px solid var(--border)',
    },
    accent: {
      background: 'var(--accent-soft)',
      color: 'var(--accent-fg)',
      border: '1px solid var(--accent-soft)',
    },
  };
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${
        dashed ? 'border-dashed' : ''
      }`}
      style={styles[tone]}
    >
      {children}
    </span>
  );
}

/**
 * Diff column: shows BOTH diverged and missing badges when a repo has both
 * problems, otherwise a single status badge.
 */
function DiffCell({ row, profiles }: { row: RepoComparisonRow; profiles: Profile[] }) {
  if (row.hasDiverged || row.hasMissing) {
    const missingNames = row.missingProfileIds
      .map((id) => shortProfileLabel(profiles, id))
      .join(', ');
    return (
      <div className="flex flex-col items-start gap-1">
        {row.hasDiverged && (
          <ToneBadge tone="danger" title={`${row.divergedBranchCount} diverged branches`}>
            Diverged ({row.divergedBranchCount})
          </ToneBadge>
        )}
        {row.hasMissing && (
          <ToneBadge tone="warning" dashed title={`Missing on ${missingNames}`}>
            Missing ({row.missingProfileIds.length})
          </ToneBadge>
        )}
      </div>
    );
  }
  switch (row.diffStatus) {
    case 'synced':
      return <ToneBadge tone="success">In Sync</ToneBadge>;
    case 'unknown_refs':
      return (
        <ToneBadge
          tone="muted"
          title="Repo exists on all servers, but branch SHAs have not been fetched for every server yet. Click 'Check Branches' or open this repo to compare branches."
        >
          Refs unchecked
        </ToneBadge>
      );
    case 'single_profile':
    default:
      return <ToneBadge tone="muted">Single profile</ToneBadge>;
  }
}

function formatRuleSchedule(minutes: number): string {
  if (minutes <= 0) return 'Manual';
  if (minutes < 60) return `Every ${minutes}m`;
  const hrs = minutes / 60;
  return Number.isInteger(hrs) ? `Every ${hrs}h` : `Every ${minutes}m`;
}

function ScheduleCell({ rules }: { rules: SyncRule[] }) {
  if (rules.length === 0) {
    return (
      <span className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
        —
      </span>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {rules.map((rule) => {
        const scheduled = rule.intervalMinutes > 0;
        const label = formatRuleSchedule(rule.intervalMinutes);
        return (
          <span
            key={rule.id}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap w-fit"
            style={
              scheduled && rule.enabled
                ? {
                    background: 'var(--accent-soft)',
                    color: 'var(--accent-fg)',
                  }
                : {
                    background: 'var(--bg-muted)',
                    color: 'var(--fg-muted)',
                  }
            }
            title={
              scheduled
                ? rule.enabled
                  ? `Runs automatically ${label.toLowerCase()}`
                  : `Rule paused (${label.toLowerCase()} when enabled)`
                : 'Manual sync only'
            }
          >
            {scheduled ? <CalendarClock size={11} /> : <User size={11} />}
            {label}
          </span>
        );
      })}
    </div>
  );
}

function ruleScopeLabel(rule: SyncRule): string {
  switch (rule.branchScope) {
    case 'all':
      return 'All branches';
    case 'main_only':
      return 'main only';
    case 'selected':
      return `${rule.branches.length} ${rule.branches.length === 1 ? 'branch' : 'branches'}`;
  }
}

function RuleDirectionBadge({ rule, profiles }: { rule: SyncRule; profiles: Profile[] }) {
  const a = shortProfileLabel(profiles, rule.profileAId);
  const b = shortProfileLabel(profiles, rule.profileBId);
  const label =
    rule.direction === 'a_to_b' ? `${a} → ${b}` : rule.direction === 'b_to_a' ? `${b} → ${a}` : `${a} ↔ ${b}`;
  return (
    <span
      className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium font-mono whitespace-nowrap"
      style={{
        background: 'var(--bg-muted)',
        color: 'var(--fg-secondary)',
        border: '1px solid var(--border)',
      }}
    >
      {label}
    </span>
  );
}

function getUnsyncedProfiles(
  row: RepoComparisonRow,
  profiles: Profile[]
): Map<string, string> {
  const result = new Map<string, string>();
  if (!row.hasDiverged) return result;

  const presentIds = profiles
    .map((p) => p.id)
    .filter((id) => row.presence[id] !== null && row.presence[id] !== undefined);

  if (presentIds.length < 2) return result;

  // 1. If a one-way rule exists between two present servers whose branches differ, mark the target.
  for (const rule of row.rules) {
    if (rule.direction === 'bidirectional') continue;
    const srcId = rule.direction === 'a_to_b' ? rule.profileAId : rule.profileBId;
    const dstId = rule.direction === 'a_to_b' ? rule.profileBId : rule.profileAId;
    if (!row.presence[srcId] || !row.presence[dstId]) continue;

    const differs = row.branchDiffs.some((b) => {
      if (b.status === 'synced') return false;
      if (rule.branchScope === 'selected' && !rule.branches.includes(b.branch)) return false;
      if (rule.branchScope === 'main_only') {
        const targetBranch = rule.branches[0] || row.presence[srcId]?.defaultBranch || 'main';
        if (b.branch !== targetBranch) return false;
      }
      return b.shas[srcId] !== b.shas[dstId];
    });

    if (differs) {
      const srcName = shortProfileLabel(profiles, srcId);
      result.set(dstId, `Out of sync with ${srcName}`);
    }
  }

  if (result.size > 0) return result;

  // 2. Otherwise inspect branch diffs directly (missing branches, minority SHA, or older updatedAt).
  const missingByProfile = new Map<string, string[]>();
  const divergedBranches: string[] = [];

  for (const b of row.branchDiffs) {
    if (b.status === 'missing_some') {
      for (const pid of presentIds) {
        if (!b.shas[pid]) {
          const list = missingByProfile.get(pid) ?? [];
          list.push(b.branch);
          missingByProfile.set(pid, list);
        }
      }
    } else if (b.status === 'diverged') {
      divergedBranches.push(b.branch);
      const counts = new Map<string, number>();
      for (const pid of presentIds) {
        const sha = b.shas[pid];
        if (sha) counts.set(sha, (counts.get(sha) ?? 0) + 1);
      }
      const sorted = Array.from(counts.entries()).sort((a, bCount) => bCount[1] - a[1]);
      if (sorted.length >= 2 && sorted[0][1] > sorted[1][1]) {
        const majoritySha = sorted[0][0];
        for (const pid of presentIds) {
          if (b.shas[pid] && b.shas[pid] !== majoritySha) {
            result.set(pid, `Diverged on ${b.branch}`);
          }
        }
      }
    }
  }

  for (const [pid, missing] of missingByProfile.entries()) {
    if (!result.has(pid)) {
      result.set(pid, `Missing branch${missing.length === 1 ? '' : 'es'}: ${missing.slice(0, 3).join(', ')}`);
    }
  }

  // 3. If shared branches diverged with no one-way rule and no strict majority
  //    (e.g. 2 servers have different SHAs), mark both sides rather than guessing from timestamps.
  if (divergedBranches.length > 0 && result.size === 0) {
    const branchLabel = divergedBranches.slice(0, 2).join(', ');
    for (const pid of presentIds) {
      result.set(pid, `Diverged on ${branchLabel} (open or Dry Run to check ancestry)`);
    }
  }

  return result;
}

function ProfileCell({
  repo,
  unsyncedReason,
}: {
  repo: RepoComparisonRow['presence'][string];
  unsyncedReason?: string;
}) {
  if (!repo) {
    return (
      <ToneBadge tone="muted" dashed>
        Missing
      </ToneBadge>
    );
  }
  return (
    <div className="flex items-center gap-1 min-w-0">
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono whitespace-nowrap"
        style={
          unsyncedReason
            ? {
                background: 'var(--danger-soft)',
                color: 'var(--danger)',
                border: '1px solid var(--danger-border)',
              }
            : {
                background: 'var(--bg-muted)',
                color: 'var(--fg-secondary)',
                border: '1px solid var(--border)',
              }
        }
        title={unsyncedReason}
      >
        {repo.defaultBranch || '—'}
      </span>
      {repo.branches && repo.branches.length > 0 && (
        <span
          className="text-[11px] tabular-nums whitespace-nowrap"
          style={{ color: 'var(--fg-muted)' }}
          title={`${repo.branches.length} branches`}
        >
          {repo.branches.length} br
        </span>
      )}
      {repo.isPrivate && (
        <Lock
          size={11}
          style={{ color: 'var(--fg-muted)' }}
          className="shrink-0"
          aria-label="Private repository"
        />
      )}
      <a
        href={repo.webUrl}
        target="_blank"
        rel="noreferrer"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center shrink-0 rounded p-0.5 transition-colors hover:bg-[var(--bg-hover)]"
        style={{ color: 'var(--fg-muted)' }}
        title={`Open ${repo.fullName} on the web`}
        aria-label={`Open ${repo.fullName} on the web`}
      >
        <ExternalLink size={11} />
      </a>
    </div>
  );
}

function SkeletonRows({ columns }: { columns: number }) {
  return (
    <>
      {Array.from({ length: 8 }).map((_, i) => (
        <tr key={i} aria-hidden="true">
          {Array.from({ length: columns }).map((__, j) => (
            <td key={j} className="px-3 py-3">
              <div
                className="h-3 rounded animate-pulse"
                style={{
                  background: 'var(--bg-muted)',
                  width: `${40 + ((i * 13 + j * 29) % 50)}%`,
                }}
              />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

export function CompareView({
  profiles,
  compare,
  loading,
  refreshing,
  error,
  selectedProfileIds,
  onToggleProfileColumn,
  onRefresh,
  onReloadCached,
  onSelectRepo,
  onQuickToggleRule,
  onRunRule,
  onRunAll,
  runningRuleIds,
  runningAll,
  onNavigateProfiles,
}: CompareViewProps) {
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');
  const [privacyFilter, setPrivacyFilter] = useState<PrivacyFilter>('any');
  const [selectedSlugs, setSelectedSlugs] = useState<Set<string>>(() => new Set());
  const [batch, setBatch] = useState<BatchState>({
    profileAId: '',
    profileBId: '',
    direction: 'a_to_b',
    branchScope: 'all',
    intervalMinutes: 0,
    autoCreateMissing: true,
  });
  const [applyingBatch, setApplyingBatch] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement | null>(null);

  const activeProfiles = compare?.profiles ?? profiles;
  const rows = compare?.rows ?? [];
  const summary = compare?.summary;

  // Pressing "/" anywhere outside an input focuses the search box
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Keep batch profile ids valid as the profile list changes
  useEffect(() => {
    setBatch((prev) => {
      const a = profiles.some((p) => p.id === prev.profileAId)
        ? prev.profileAId
        : (profiles[0]?.id ?? '');
      const b =
        profiles.some((p) => p.id === prev.profileBId) && prev.profileBId !== a
          ? prev.profileBId
          : (profiles.find((p) => p.id !== a)?.id ?? '');
      return a === prev.profileAId && b === prev.profileBId ? prev : { ...prev, profileAId: a, profileBId: b };
    });
  }, [profiles]);

  // Drop selections for repos that disappeared after a refresh
  useEffect(() => {
    setSelectedSlugs((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set([...prev].filter((slug) => rows.some((r) => r.slug === slug)));
      return valid.size === prev.size ? prev : valid;
    });
  }, [rows]);

  const enabledRuleRowCount = useMemo(
    () => rows.filter((r) => r.rules.some((rule) => rule.enabled)).length,
    [rows]
  );
  const missingRowCount = useMemo(() => rows.filter((r) => r.hasMissing).length, [rows]);
  const divergedRowCount = useMemo(() => rows.filter((r) => r.hasDiverged).length, [rows]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (filterTab === 'missing' && !row.hasMissing) return false;
      if (filterTab === 'diverged' && !row.hasDiverged) return false;
      if (filterTab === 'synced' && row.diffStatus !== 'synced') return false;
      if (filterTab === 'enabled' && !row.rules.some((rule) => rule.enabled)) return false;
      if (privacyFilter !== 'any') {
        const present = Object.values(row.presence).filter((r): r is NonNullable<typeof r> => r !== null);
        const anyPrivate = present.some((r) => r.isPrivate);
        if (privacyFilter === 'private' && !anyPrivate) return false;
        if (privacyFilter === 'public' && anyPrivate) return false;
      }
      if (q) {
        const haystack = `${row.displayName} ${row.slug} ${row.description}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [rows, filterTab, privacyFilter, search]);

  const selectedCount = useMemo(
    () => [...selectedSlugs].filter((slug) => rows.some((r) => r.slug === slug)).length,
    [selectedSlugs, rows]
  );

  const allFilteredSelected =
    filteredRows.length > 0 && filteredRows.every((r) => selectedSlugs.has(r.slug));

  const lastToggledSlugRef = useRef<string | null>(null);
  const shiftClickRef = useRef<boolean>(false);

  const toggleRow = (slug: string, shiftKey = false) => {
    const anchorSlug = lastToggledSlugRef.current;
    setSelectedSlugs((prev) => {
      const next = new Set(prev);
      const shouldSelect = !next.has(slug);

      if (shiftKey && anchorSlug) {
        const anchorIdx = filteredRows.findIndex((r) => r.slug === anchorSlug);
        const targetIdx = filteredRows.findIndex((r) => r.slug === slug);
        if (anchorIdx !== -1 && targetIdx !== -1) {
          const start = Math.min(anchorIdx, targetIdx);
          const end = Math.max(anchorIdx, targetIdx);
          for (let i = start; i <= end; i += 1) {
            if (shouldSelect) next.add(filteredRows[i].slug);
            else next.delete(filteredRows[i].slug);
          }
          return next;
        }
      }

      if (shouldSelect) next.add(slug);
      else next.delete(slug);
      return next;
    });
    lastToggledSlugRef.current = slug;
  };

  const toggleAllFiltered = () => {
    lastToggledSlugRef.current = null;
    setSelectedSlugs((prev) => {
      if (allFilteredSelected) {
        const next = new Set(prev);
        for (const r of filteredRows) next.delete(r.slug);
        return next;
      }
      const next = new Set(prev);
      for (const r of filteredRows) next.add(r.slug);
      return next;
    });
  };

  const clearSelection = () => {
    lastToggledSlugRef.current = null;
    setSelectedSlugs(new Set());
    setBatchError(null);
  };

  const handleApplyBatch = async () => {
    const slugs = [...selectedSlugs].filter((slug) => rows.some((r) => r.slug === slug));
    if (slugs.length === 0 || !batch.profileAId || !batch.profileBId) return;
    if (batch.profileAId === batch.profileBId) {
      setBatchError('Choose two different profiles.');
      return;
    }
    setApplyingBatch(true);
    setBatchError(null);
    try {
      await api.batchRules({
        repoSlugs: slugs,
        profileAId: batch.profileAId,
        profileBId: batch.profileBId,
        enabled: true,
        direction: batch.direction,
        branchScope: batch.branchScope,
        syncTags: true,
        autoCreateMissing: batch.autoCreateMissing,
        intervalMinutes: batch.intervalMinutes,
      });
      setSelectedSlugs(new Set());
      if (onReloadCached) onReloadCached();
      else onRefresh(false);
    } catch (err) {
      setBatchError(err instanceof Error ? err.message : 'Failed to apply sync rules.');
    } finally {
      setApplyingBatch(false);
    }
  };

  // Empty state: no servers connected yet
  if (profiles.length === 0) {
    return (
      <div className="h-full flex items-center justify-center p-8 overflow-y-auto">
        <div
          className="max-w-md w-full rounded-xl border p-8 text-center"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          <div
            className="mx-auto w-11 h-11 rounded-lg flex items-center justify-center mb-4"
            style={{ background: 'var(--accent-soft)', color: 'var(--accent-fg)' }}
          >
            <GitCompareArrows size={22} />
          </div>
          <h2 className="text-lg font-semibold" style={{ color: 'var(--fg)' }}>
            Compare & sync your repositories
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
            Connect two or more git servers to compare and sync repositories. GitSync diffs every
            repo across your accounts and mirrors branches in the direction you choose.
          </p>
          <div className="mt-6 grid grid-cols-2 gap-2">
            <button
              type="button"
              className="gs-btn gs-btn-primary col-span-2"
              onClick={() => onNavigateProfiles('github')}
            >
              <ProviderIcon provider="github" size={14} />
              Connect GitHub
            </button>
            <button type="button" className="gs-btn" onClick={() => onNavigateProfiles('tangled')}>
              <ProviderIcon provider="tangled" size={14} />
              Tangled.org
            </button>
            <button type="button" className="gs-btn" onClick={() => onNavigateProfiles('gitea')}>
              <ProviderIcon provider="gitea" size={14} />
              Forgejo / Gitea
            </button>
            <button
              type="button"
              className="gs-btn col-span-2"
              onClick={() => onNavigateProfiles('gitlab')}
            >
              <ProviderIcon provider="gitlab" size={14} />
              GitLab
            </button>
          </div>
        </div>
      </div>
    );
  }

  const singleProfile = profiles.find((p) => p.id === profiles[0]?.id);
  const updatedAt = formatTime(compare?.fetchedAt);
  const enabledRulesCount = summary?.enabledRules ?? 0;

  const filterTabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: 'all', label: 'All', count: summary?.total ?? rows.length },
    { id: 'missing', label: 'Missing', count: missingRowCount },
    { id: 'diverged', label: 'Diverged', count: divergedRowCount },
    { id: 'synced', label: 'In Sync', count: summary?.synced ?? 0 },
    { id: 'enabled', label: 'Enabled', count: enabledRuleRowCount },
  ];

  const columnCount = 6 + activeProfiles.length;
  const batchLabelA = shortProfileLabel(profiles, batch.profileAId);
  const batchLabelB = shortProfileLabel(profiles, batch.profileBId);
  const batchPairInvalid = !batch.profileAId || !batch.profileBId || batch.profileAId === batch.profileBId;

  return (
    <div className="h-full flex flex-col min-w-0 overflow-hidden">
      {/* Header toolbar */}
      <header
        className="shrink-0 px-6 pt-5 pb-3 border-b"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div className="min-w-0">
            <h1 className="text-[17px] font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
              Repositories
            </h1>
            <p className="mt-0.5 text-[12px] tabular-nums" style={{ color: 'var(--fg-muted)' }}>
              {refreshing ? (
                <span className="inline-flex items-center gap-1.5">
                  <Loader2 size={11} className="animate-spin" />
                  Refreshing…
                </span>
              ) : updatedAt ? (
                `Updated ${updatedAt}`
              ) : (
                `${profiles.length} ${profiles.length === 1 ? 'server' : 'servers'} connected`
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="gs-btn"
              onClick={() => onRefresh(false)}
              disabled={refreshing}
            >
              <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              type="button"
              className="gs-btn"
              onClick={() => onRefresh(true)}
              disabled={refreshing}
              title="Fetch full branch SHAs for every repository across all profiles"
            >
              <GitBranch size={13} />
              Check Branches
            </button>
            <button
              type="button"
              className="gs-btn gs-btn-primary"
              onClick={() => onRunAll(false)}
              disabled={enabledRulesCount === 0 || runningAll}
            >
              {runningAll ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <Play size={13} />
              )}
              {runningAll ? 'Syncing…' : `Sync All (${enabledRulesCount})`}
            </button>
          </div>
        </div>

        {/* Single profile invite banner */}
        {profiles.length === 1 && singleProfile && (
          <div
            className="mt-3 flex items-center gap-2.5 rounded-lg border px-3 py-2 text-[12.5px]"
            style={{
              borderColor: 'var(--warning-border)',
              background: 'var(--warning-soft)',
              color: 'var(--fg-secondary)',
            }}
            role="status"
          >
            <Info size={14} className="shrink-0" style={{ color: 'var(--warning)' }} />
            <span className="flex-1">
              Add a second server — e.g. Tangled.org or GitHub — to unlock diffing & sync across
              accounts.
            </span>
            <button
              type="button"
              className="gs-btn gs-btn-sm"
              onClick={() => onNavigateProfiles('tangled')}
            >
              <Plus size={12} />
              Add server
            </button>
          </div>
        )}

        {/* Profile comparison strip */}
        {profiles.length >= 2 && (
          <div
            className="mt-3 flex items-center gap-1.5 flex-wrap"
            role="group"
            aria-label="Profiles in comparison"
          >
            {profiles.map((profile) => {
              const selected = selectedProfileIds.includes(profile.id);
              return (
                <button
                  key={profile.id}
                  type="button"
                  onClick={() => onToggleProfileColumn(profile.id)}
                  aria-pressed={selected}
                  className={`inline-flex items-center gap-2 h-8 pl-2 pr-2.5 rounded-full text-[12.5px] font-medium transition-colors cursor-pointer ${
                    selected ? '' : 'border-dashed'
                  }`}
                  style={
                    selected
                      ? {
                          background: 'var(--accent-soft)',
                          color: 'var(--accent-fg)',
                          border: '1px solid var(--accent-soft)',
                        }
                      : {
                          background: 'transparent',
                          color: 'var(--fg-muted)',
                          border: '1px solid var(--border-strong)',
                        }
                  }
                  title={
                    selected
                      ? 'Exclude this profile from the comparison'
                      : 'Include this profile in the comparison'
                  }
                >
                  <ProviderIcon provider={profile.provider} size={13} className="shrink-0" />
                  <span>{profile.name}</span>
                  <span className="font-mono text-[11px] opacity-70">@{profile.username || '?'}</span>
                </button>
              );
            })}
          </div>
        )}
      </header>

      {/* Error banner */}
      {(error || (compare?.errors.length ?? 0) > 0) && (
        <div
          className="shrink-0 mx-6 mt-3 rounded-lg border px-3 py-2.5 text-[12.5px]"
          style={{
            borderColor: 'var(--danger-border)',
            background: 'var(--danger-soft)',
          }}
          role="alert"
        >
          <div className="flex items-start gap-2">
            <TriangleAlert size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--danger)' }} />
            <div className="min-w-0 flex-1" style={{ color: 'var(--fg-secondary)' }}>
              {error && <p style={{ color: 'var(--danger)' }}>{error}</p>}
              {compare?.errors.map((err) => (
                <p key={err.profileId} className="truncate">
                  <span className="font-medium" style={{ color: 'var(--fg)' }}>
                    {err.profileName}:
                  </span>{' '}
                  {err.message}
                </p>
              ))}
              <p className="mt-1 text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                Check the profile credentials in the Profiles tab, then press Refresh to retry.
              </p>
            </div>
            <button
              type="button"
              className="gs-btn gs-btn-sm shrink-0"
              onClick={() => onRefresh(false)}
              disabled={refreshing}
            >
              <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} />
              Retry
            </button>
          </div>
        </div>
      )}

      {/* Filter bar */}
      <div
        className="shrink-0 px-6 py-2.5 border-b flex items-center gap-3"
        style={{ borderColor: 'var(--border)' }}
      >
        <div
          className="flex items-center rounded-lg border overflow-hidden"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          role="tablist"
          aria-label="Filter repositories"
        >
          {filterTabs.map((tab) => {
            const active = filterTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilterTab(tab.id)}
                className="inline-flex items-center gap-1.5 h-8 px-2.5 text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--bg)' : 'transparent',
                  color: active ? 'var(--fg)' : 'var(--fg-muted)',
                  boxShadow: active ? 'inset 0 0 0 1px var(--border)' : 'none',
                }}
              >
                {tab.label}
                <span className="tabular-nums text-[11px] opacity-75">{tab.count}</span>
              </button>
            );
          })}
        </div>

        <div className="relative flex-1 min-w-[140px] max-w-xs">
          <Search
            size={13}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--fg-muted)' }}
          />
          <input
            ref={searchRef}
            type="search"
            className="gs-input !h-8 !pl-8 !pr-7"
            placeholder="Filter repositories…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter by repository name or description"
          />
          <kbd
            className="absolute right-2 top-1/2 -translate-y-1/2 px-1 rounded text-[10px] font-mono pointer-events-none"
            style={{
              border: '1px solid var(--border)',
              background: 'var(--bg-subtle)',
              color: 'var(--fg-muted)',
            }}
            aria-hidden="true"
          >
            /
          </kbd>
        </div>

        <select
          className="gs-select !h-8 text-[12px] shrink-0"
          value={privacyFilter}
          onChange={(e) => setPrivacyFilter(e.target.value as PrivacyFilter)}
          aria-label="Filter by visibility"
          title="Filter by visibility"
        >
          <option value="any">All visibility</option>
          <option value="private">Private only</option>
          <option value="public">Public only</option>
        </select>
      </div>

      {/* Batch sync-rule action bar */}
      {selectedCount > 0 && profiles.length >= 2 && (
        <div
          className="shrink-0 mx-6 mt-3 rounded-lg border px-3 py-2 flex items-center gap-2 flex-wrap"
          style={{ background: 'var(--accent-soft)', borderColor: 'var(--border-strong)' }}
          role="toolbar"
          aria-label="Batch sync rules"
        >
          <span
            className="text-[12.5px] font-semibold whitespace-nowrap"
            style={{ color: 'var(--accent-fg)' }}
          >
            {selectedCount} selected
          </span>
          <select
            className="gs-select !h-8 text-[12px]"
            value={batch.profileAId}
            onChange={(e) => setBatch((prev) => ({ ...prev, profileAId: e.target.value }))}
            aria-label="Profile A"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            className="gs-select !h-8 text-[12px]"
            value={batch.profileBId}
            onChange={(e) => setBatch((prev) => ({ ...prev, profileBId: e.target.value }))}
            aria-label="Profile B"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select
            className="gs-select !h-8 text-[12px]"
            value={batch.direction}
            onChange={(e) => setBatch((prev) => ({ ...prev, direction: e.target.value as SyncDirection }))}
            aria-label="Direction"
          >
            <option value="a_to_b">{`${batchLabelA} → ${batchLabelB}`}</option>
            <option value="bidirectional">{`${batchLabelA} ↔ ${batchLabelB}`}</option>
            <option value="b_to_a">{`${batchLabelB} → ${batchLabelA}`}</option>
          </select>
          <select
            className="gs-select !h-8 text-[12px]"
            value={batch.branchScope}
            onChange={(e) => setBatch((prev) => ({ ...prev, branchScope: e.target.value as BranchScope }))}
            aria-label="Branch scope"
          >
            <option value="all">All branches</option>
            <option value="main_only">Main branch only</option>
          </select>
          <select
            className="gs-select !h-8 text-[12px]"
            value={batch.intervalMinutes}
            onChange={(e) =>
              setBatch((prev) => ({ ...prev, intervalMinutes: Number(e.target.value) || 0 }))
            }
            aria-label="Sync schedule"
          >
            <option value={0}>Manual only</option>
            <option value={15}>Every 15m</option>
            <option value={30}>Every 30m</option>
            <option value={60}>Every hour</option>
            <option value={360}>Every 6h</option>
          </select>
          <label
            className="flex items-center gap-1.5 text-[12px] cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--fg-secondary)' }}
          >
            <input
              type="checkbox"
              className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
              checked={batch.autoCreateMissing}
              onChange={(e) => setBatch((prev) => ({ ...prev, autoCreateMissing: e.target.checked }))}
            />
            Auto-create
          </label>
          <div className="flex-1 min-w-0" />
          {batchError && (
            <span className="text-[12px] truncate" style={{ color: 'var(--danger)' }} role="alert">
              {batchError}
            </span>
          )}
          <button type="button" className="gs-btn gs-btn-sm" onClick={clearSelection}>
            Clear
          </button>
          <button
            type="button"
            className="gs-btn gs-btn-sm gs-btn-primary"
            onClick={() => void handleApplyBatch()}
            disabled={applyingBatch || batchPairInvalid}
            title={
              batchPairInvalid ? 'Choose two different profiles to sync between.' : 'Apply a sync rule to every selected repository'
            }
          >
            {applyingBatch ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}
            Apply Sync Rule
          </button>
        </div>
      )}

      {/* Comparison matrix */}
      <div className="flex-1 min-h-0 overflow-x-auto overflow-y-auto">
        <table
          className="w-full border-collapse text-[13px]"
          style={{ minWidth: 700 + activeProfiles.length * 116 }}
        >
          <thead className="sticky top-0 z-10">
            <tr style={{ background: 'var(--bg-subtle)', boxShadow: 'inset 0 -1px 0 var(--border)' }}>
              <th className="w-9 px-2 py-2.5" scope="col">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleAllFiltered}
                  aria-label="Select all filtered repositories"
                  title="Select all filtered repositories"
                  className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                />
              </th>
              <th
                className="text-left px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Repository
              </th>
              {activeProfiles.map((profile) => (
                <th
                  key={profile.id}
                  className="text-left min-w-[120px] px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                  style={{ color: 'var(--fg-muted)' }}
                  scope="col"
                  title={`${profile.name} (@${profile.username || '?'})`}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ProviderIcon provider={profile.provider} size={12} className="shrink-0" />
                    <span
                      className="font-semibold normal-case tracking-normal text-[12px]"
                      style={{ color: 'var(--fg-secondary)' }}
                    >
                      {profile.name}
                    </span>
                  </span>
                </th>
              ))}
              <th
                className="text-left min-w-[140px] px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Diff
              </th>
              <th
                className="text-left min-w-[165px] px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Sync Rule
              </th>
              <th
                className="text-left min-w-[96px] px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Schedule
              </th>
              <th
                className="text-right w-[84px] px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Action
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <SkeletonRows columns={columnCount} />
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={columnCount} className="px-4 py-14 text-center">
                  <div
                    className="mx-auto w-10 h-10 rounded-lg flex items-center justify-center mb-3"
                    style={{ background: 'var(--bg-muted)', color: 'var(--fg-muted)' }}
                  >
                    <Server size={18} />
                  </div>
                  <p className="text-[13px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
                    {rows.length === 0
                      ? 'No repositories found for the selected profiles.'
                      : 'No repositories match the current filters.'}
                  </p>
                  {rows.length > 0 && (
                    <button
                      type="button"
                      className="gs-btn gs-btn-ghost gs-btn-sm mt-2"
                      onClick={() => {
                        setFilterTab('all');
                        setSearch('');
                        setPrivacyFilter('any');
                      }}
                    >
                      Clear filters
                    </button>
                  )}
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => {
                const enabledRule = row.rules.find((rule) => rule.enabled);
                const selected = selectedSlugs.has(row.slug);
                const unsyncedProfiles = getUnsyncedProfiles(row, activeProfiles);
                return (
                  <tr
                    key={row.slug}
                    onClick={() => onSelectRepo(row)}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}
                    aria-selected={selected}
                  >
                    {/* Selection */}
                    <td
                      className="w-9 px-2 py-2.5"
                      onClick={(e) => e.stopPropagation()}
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={selected}
                        onClick={(e) => {
                          e.stopPropagation();
                          shiftClickRef.current = e.shiftKey;
                        }}
                        onChange={(e) => {
                          const shift =
                            shiftClickRef.current ||
                            Boolean((e.nativeEvent as MouseEvent | KeyboardEvent).shiftKey);
                          shiftClickRef.current = false;
                          toggleRow(row.slug, shift);
                        }}
                        aria-label={`Select ${row.displayName}`}
                        className="h-3.5 w-3.5 accent-[var(--accent)] cursor-pointer"
                      />
                    </td>

                    {/* Repository */}
                    <td className="px-3 py-2.5 min-w-[190px] max-w-[260px]">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          className="font-semibold text-[13px] truncate"
                          style={{ color: 'var(--fg)' }}
                        >
                          {row.displayName}
                        </span>
                        {row.hasPrivacyWarning && (
                          <ToneBadge tone="warning" title="Private repo would be mirrored to a public-only host">
                            <TriangleAlert size={10} className="shrink-0" />
                            Private → Public
                          </ToneBadge>
                        )}
                      </div>
                      {row.description && (
                        <div
                          className="text-[11.5px] truncate"
                          style={{ color: 'var(--fg-muted)' }}
                          title={row.description}
                        >
                          {row.description}
                        </div>
                      )}
                    </td>

                    {/* One column per profile */}
                    {activeProfiles.map((profile) => (
                      <td key={profile.id} className="px-3 py-2.5 min-w-[120px] whitespace-nowrap">
                        <ProfileCell
                          repo={row.presence[profile.id] ?? null}
                          unsyncedReason={unsyncedProfiles.get(profile.id)}
                        />
                      </td>
                    ))}

                    {/* Diff */}
                    <td className="px-3 py-2.5 min-w-[140px] whitespace-nowrap">
                      <DiffCell row={row} profiles={activeProfiles} />
                    </td>

                    {/* Sync Rule */}
                    <td className="px-3 py-2.5 min-w-[165px]">
                      {row.rules.length > 0 ? (
                        <div className="flex flex-col gap-1.5">
                          {row.rules.map((rule) => (
                            <div key={rule.id} className="flex items-center gap-2 flex-wrap">
                              <RuleDirectionBadge rule={rule} profiles={activeProfiles} />
                              <span
                                className="text-[11px] whitespace-nowrap"
                                style={{ color: 'var(--fg-muted)' }}
                              >
                                {ruleScopeLabel(rule)}
                              </span>
                              <Switch
                                checked={rule.enabled}
                                onChange={() => void onQuickToggleRule(rule)}
                                title={rule.enabled ? 'Disable this sync rule' : 'Enable this sync rule'}
                              />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span
                          className="text-[11.5px]"
                          style={{ color: 'var(--fg-muted)' }}
                          title="Open this repository to configure a sync rule"
                        >
                          No rule
                        </span>
                      )}
                    </td>

                    {/* Schedule */}
                    <td className="px-3 py-2.5 min-w-[96px] whitespace-nowrap">
                      <ScheduleCell rules={row.rules} />
                    </td>

                    {/* Action */}
                    <td className="px-3 py-2.5 w-[84px] text-right whitespace-nowrap">
                      {enabledRule ? (
                        <button
                          type="button"
                          className="gs-btn gs-btn-sm"
                          disabled={runningRuleIds.has(enabledRule.id)}
                          onClick={(e) => {
                            e.stopPropagation();
                            void onRunRule(enabledRule.id);
                          }}
                          title={`Sync ${row.displayName} (${enabledRule.direction.replace(/_/g, ' ')})`}
                        >
                          {runningRuleIds.has(enabledRule.id) ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Play size={12} />
                          )}
                          Sync
                        </button>
                      ) : (
                        <span
                          className="inline-flex items-center justify-center w-full"
                          style={{ color: 'var(--fg-muted)' }}
                          title="Open details to configure sync"
                          aria-hidden="true"
                        >
                          <ChevronRight size={15} />
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
