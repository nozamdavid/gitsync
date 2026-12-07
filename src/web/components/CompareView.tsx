import { useMemo, useState } from 'react';
import {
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
} from 'lucide-react';
import type {
  CompareResponse,
  Profile,
  ProviderType,
  RepoComparisonRow,
  SyncRule,
} from '../../shared/types';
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
}: {
  tone: 'success' | 'warning' | 'danger' | 'muted' | 'accent';
  children: React.ReactNode;
  dashed?: boolean;
}) {
  const styles: Record<typeof tone, React.CSSProperties> = {
    success: {
      background: 'var(--success-soft)',
      color: 'var(--success)',
      border: `1px solid var(--success-border)`,
    },
    warning: {
      background: 'var(--warning-soft)',
      color: 'var(--warning)',
      border: `1px solid var(--warning-border)`,
    },
    danger: {
      background: 'var(--danger-soft)',
      color: 'var(--danger)',
      border: `1px solid var(--danger-border)`,
    },
    muted: {
      background: 'var(--bg-muted)',
      color: 'var(--fg-muted)',
      border: `1px solid var(--border)`,
    },
    accent: {
      background: 'var(--accent-soft)',
      color: 'var(--accent-fg)',
      border: `1px solid var(--accent-soft)`,
    },
  };
  return (
    <span
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap ${
        dashed ? 'border-dashed' : ''
      }`}
      style={styles[tone]}
    >
      {children}
    </span>
  );
}

function DiffBadge({
  row,
  profiles,
}: {
  row: RepoComparisonRow;
  profiles: Profile[];
}) {
  switch (row.diffStatus) {
    case 'synced':
      return <ToneBadge tone="success">In Sync</ToneBadge>;
    case 'missing_some': {
      const names = row.missingProfileIds
        .map((id) => shortProfileLabel(profiles, id))
        .join(', ');
      return <ToneBadge tone="warning">Missing on {names}</ToneBadge>;
    }
    case 'diverged': {
      const divergedCount = row.branchDiffs.filter((d) => d.status === 'diverged').length;
      return (
        <ToneBadge tone="danger">
          Diverged ({divergedCount} {divergedCount === 1 ? 'branch' : 'branches'})
        </ToneBadge>
      );
    }
    case 'unknown_refs':
      return <ToneBadge tone="muted">Refs unchecked</ToneBadge>;
    case 'single_profile':
    default:
      return <ToneBadge tone="muted">Single profile</ToneBadge>;
  }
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

function RuleDirectionBadge({
  rule,
  profiles,
}: {
  rule: SyncRule;
  profiles: Profile[];
}) {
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

function ProfileCell({ repo }: { repo: RepoComparisonRow['presence'][string] }) {
  if (!repo) {
    return (
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-medium border border-dashed whitespace-nowrap"
        style={{ borderColor: 'var(--border-strong)', color: 'var(--fg-muted)' }}
      >
        Missing
      </span>
    );
  }
  return (
    <div className="flex items-center gap-1.5 min-w-0">
      <span
        className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-mono whitespace-nowrap"
        style={{
          background: 'var(--bg-muted)',
          color: 'var(--fg-secondary)',
          border: '1px solid var(--border)',
        }}
      >
        {repo.defaultBranch || '—'}
      </span>
      {repo.branches && repo.branches.length > 0 && (
        <span className="text-[11px] tabular-nums whitespace-nowrap" style={{ color: 'var(--fg-muted)' }}>
          {repo.branches.length} {repo.branches.length === 1 ? 'branch' : 'branches'}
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

  const activeProfiles = compare?.profiles ?? profiles;
  const rows = compare?.rows ?? [];
  const summary = compare?.summary;

  const enabledRuleRowCount = useMemo(
    () => rows.filter((r) => r.rules.some((rule) => rule.enabled)).length,
    [rows]
  );

  const enabledRulesCount = summary?.enabledRules ?? 0;

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((row) => {
      if (filterTab === 'missing' && row.diffStatus !== 'missing_some') return false;
      if (filterTab === 'diverged' && row.diffStatus !== 'diverged') return false;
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

  const filterTabs: Array<{ id: FilterTab; label: string; count: number }> = [
    { id: 'all', label: 'All', count: summary?.total ?? rows.length },
    { id: 'missing', label: 'Missing', count: summary?.missingSome ?? 0 },
    { id: 'diverged', label: 'Diverged', count: summary?.diverged ?? 0 },
    { id: 'synced', label: 'In Sync', count: summary?.synced ?? 0 },
    { id: 'enabled', label: 'Sync Enabled', count: enabledRuleRowCount },
  ];

  const columnCount = 3 + activeProfiles.length;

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
          <div className="mt-3 flex items-center gap-1.5 flex-wrap" role="group" aria-label="Profiles in comparison">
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
                  title={selected ? 'Exclude this profile from the comparison' : 'Include this profile in the comparison'}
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
        className="shrink-0 px-6 py-2.5 border-b flex items-center gap-3 flex-wrap"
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
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--bg)' : 'transparent',
                  color: active ? 'var(--fg)' : 'var(--fg-muted)',
                  borderBottom: active ? 'none' : 'none',
                  boxShadow: active ? 'inset 0 0 0 1px var(--border)' : 'none',
                }}
              >
                {tab.label}
                <span className="tabular-nums text-[11px] opacity-75">{tab.count}</span>
              </button>
            );
          })}
        </div>

        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search
            size={13}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            style={{ color: 'var(--fg-muted)' }}
          />
          <input
            type="search"
            className="gs-input !h-8 !pl-8"
            placeholder="Filter by repository name or description…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter by repository name or description"
          />
        </div>

        <div
          className="flex items-center rounded-lg border overflow-hidden"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          role="group"
          aria-label="Filter by visibility"
        >
          {(
            [
              { id: 'any', label: 'All' },
              { id: 'private', label: 'Private' },
              { id: 'public', label: 'Public' },
            ] as Array<{ id: PrivacyFilter; label: string }>
          ).map((opt) => {
            const active = privacyFilter === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPrivacyFilter(opt.id)}
                aria-pressed={active}
                className="inline-flex items-center gap-1 h-8 px-2.5 text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--bg)' : 'transparent',
                  color: active ? 'var(--fg)' : 'var(--fg-muted)',
                  boxShadow: active ? 'inset 0 0 0 1px var(--border)' : 'none',
                }}
              >
                {opt.id === 'private' && <Lock size={11} />}
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Comparison matrix */}
      <div className="flex-1 min-h-0 overflow-x-auto overflow-y-auto">
        <table className="w-full border-collapse text-[13px]" style={{ minWidth: columnCount * 150 }}>
          <thead className="sticky top-0 z-10">
            <tr style={{ background: 'var(--bg-subtle)', boxShadow: 'inset 0 -1px 0 var(--border)' }}>
              <th
                className="text-left px-4 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Repository
              </th>
              {activeProfiles.map((profile) => (
                <th
                  key={profile.id}
                  className="text-left px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                  style={{ color: 'var(--fg-muted)' }}
                  scope="col"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <ProviderIcon provider={profile.provider} size={12} className="shrink-0" />
                    <span className="font-semibold normal-case tracking-normal text-[12px]" style={{ color: 'var(--fg-secondary)' }}>
                      {profile.name}
                    </span>
                    <span className="font-mono text-[11px] normal-case tracking-normal opacity-70">
                      @{profile.username || '?'}
                    </span>
                  </span>
                </th>
              ))}
              <th
                className="text-left px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Diff
              </th>
              <th
                className="text-left px-3 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
                style={{ color: 'var(--fg-muted)' }}
                scope="col"
              >
                Sync Rule
              </th>
              <th
                className="text-right px-4 py-2.5 text-[11.5px] font-semibold uppercase tracking-wide whitespace-nowrap"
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
                return (
                  <tr
                    key={row.slug}
                    onClick={() => onSelectRepo(row)}
                    className="cursor-pointer transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}
                  >
                    {/* Repository */}
                    <td className="px-4 py-2.5 max-w-[340px]">
                      <div className="font-medium text-[13px] truncate" style={{ color: 'var(--fg)' }}>
                        {row.displayName}
                      </div>
                      <div className="flex items-center gap-1.5 min-w-0">
                        {row.description && (
                          <span
                            className="text-[11.5px] truncate max-w-[260px]"
                            style={{ color: 'var(--fg-muted)' }}
                            title={row.description}
                          >
                            {row.description}
                          </span>
                        )}
                        {row.hasPrivacyWarning && (
                          <ToneBadge tone="warning">
                            <TriangleAlert size={10} />
                            Private → Public
                          </ToneBadge>
                        )}
                      </div>
                    </td>

                    {/* One column per profile */}
                    {activeProfiles.map((profile) => (
                      <td key={profile.id} className="px-3 py-2.5 whitespace-nowrap">
                        <ProfileCell repo={row.presence[profile.id] ?? null} />
                      </td>
                    ))}

                    {/* Diff */}
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <DiffBadge row={row} profiles={activeProfiles} />
                    </td>

                    {/* Sync Rule */}
                    <td className="px-3 py-2.5">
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
                        <button
                          type="button"
                          className="gs-btn gs-btn-ghost gs-btn-sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectRepo(row);
                          }}
                        >
                          Configure…
                        </button>
                      )}
                    </td>

                    {/* Action */}
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {enabledRule && (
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
