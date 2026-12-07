import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FlaskConical,
  GitBranch,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Save,
  ScrollText,
  Square,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import type {
  BranchDiffEntry,
  Profile,
  RemoteRepo,
  SyncRule,
  SyncRun,
  RepoComparisonRow,
  SyncDirection,
  BranchScope,
  TargetVisibility,
} from '../../shared/types';
import { api } from '../lib/api';
import { ProviderIcon } from './ProviderIcon';

export interface RepoDetailDrawerProps {
  row: RepoComparisonRow;
  profiles: Profile[];
  onClose: () => void;
  onRuleSaved: () => Promise<void>;
  onRunRule: (ruleId: string, dryRun?: boolean) => Promise<SyncRun | null>;
  runningRuleIds: Set<string>;
  liveLogs: string[];
  latestRun: SyncRun | null;
}

interface RuleDraft {
  id: string | null;
  profileAId: string;
  profileBId: string;
  repoNameA: string;
  repoNameB: string;
  enabled: boolean;
  direction: SyncDirection;
  branchScope: BranchScope;
  mainBranch: string;
  branches: string[];
  syncTags: boolean;
  autoCreateMissing: boolean;
  targetVisibility: TargetVisibility;
  allowPublicMirror: boolean;
  forcePush: boolean;
  intervalMinutes: number;
}

const INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Manual only (0)' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 360, label: 'Every 6 hours' },
];

function profileById(profiles: Profile[], id: string): Profile | undefined {
  return profiles.find((p) => p.id === id);
}

function shortLabel(profiles: Profile[], id: string): string {
  const p = profileById(profiles, id);
  if (!p) return '?';
  return p.name.trim().split(/\s+/)[0] || p.username || p.provider;
}

function ruleToDraft(rule: SyncRule): RuleDraft {
  return {
    id: rule.id,
    profileAId: rule.profileAId,
    profileBId: rule.profileBId,
    repoNameA: rule.repoNameA ?? '',
    repoNameB: rule.repoNameB ?? '',
    enabled: rule.enabled,
    direction: rule.direction,
    branchScope: rule.branchScope,
    mainBranch: rule.branchScope === 'main_only' ? (rule.branches[0] ?? '') : '',
    branches: rule.branchScope === 'selected' ? [...rule.branches] : [],
    syncTags: rule.syncTags,
    autoCreateMissing: rule.autoCreateMissing,
    targetVisibility: rule.targetVisibility,
    allowPublicMirror: rule.allowPublicMirror,
    forcePush: rule.forcePush,
    intervalMinutes: rule.intervalMinutes,
  };
}

function draftIsDirty(draft: RuleDraft, rule: SyncRule | undefined): boolean {
  if (!rule) return true;
  const normalized: RuleDraft = ruleToDraft(rule);
  const keys: Array<keyof RuleDraft> = [
    'profileAId',
    'profileBId',
    'repoNameA',
    'repoNameB',
    'enabled',
    'direction',
    'branchScope',
    'mainBranch',
    'syncTags',
    'autoCreateMissing',
    'targetVisibility',
    'allowPublicMirror',
    'forcePush',
    'intervalMinutes',
  ];
  if (keys.some((k) => draft[k] !== normalized[k])) return true;
  return (
    draft.branches.length !== normalized.branches.length ||
    draft.branches.some((b, i) => b !== normalized.branches[i])
  );
}

function draftToUpsert(draft: RuleDraft, row: RepoComparisonRow) {
  const branches =
    draft.branchScope === 'selected'
      ? draft.branches
      : draft.branchScope === 'main_only'
        ? draft.mainBranch.trim()
          ? [draft.mainBranch.trim()]
          : []
        : [];
  return {
    id: draft.id ?? undefined,
    repoSlug: row.slug,
    profileAId: draft.profileAId,
    profileBId: draft.profileBId,
    repoNameA: draft.repoNameA.trim() || undefined,
    repoNameB: draft.repoNameB.trim() || undefined,
    enabled: draft.enabled,
    direction: draft.direction,
    branchScope: draft.branchScope,
    branches,
    syncTags: draft.syncTags,
    autoCreateMissing: draft.autoCreateMissing,
    targetVisibility: draft.targetVisibility,
    allowPublicMirror: draft.allowPublicMirror,
    forcePush: draft.direction === 'bidirectional' ? false : draft.forcePush,
    intervalMinutes: draft.intervalMinutes,
  };
}

function defaultDraft(row: RepoComparisonRow, profiles: Profile[]): RuleDraft {
  const presentIds = profiles.filter((p) => row.presence[p.id] != null).map((p) => p.id);
  const pool = presentIds.length >= 2 ? presentIds : profiles.map((p) => p.id);
  const profileAId = pool[0] ?? '';
  const profileBId = pool[1] ?? pool[0] ?? '';
  const mainBranch =
    Object.values(row.presence).find((r): r is RemoteRepo => r !== null)?.defaultBranch ?? 'main';
  return {
    id: null,
    profileAId,
    profileBId,
    repoNameA: '',
    repoNameB: '',
    enabled: true,
    direction: 'bidirectional',
    branchScope: 'all',
    mainBranch,
    branches: [],
    syncTags: true,
    autoCreateMissing: true,
    targetVisibility: 'match_source',
    allowPublicMirror: false,
    forcePush: false,
    intervalMinutes: 0,
  };
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[18px] w-[32px] shrink-0 items-center rounded-full transition-colors cursor-pointer"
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

function Checkbox({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex items-start gap-2 cursor-pointer text-[13px]" style={{ color: 'var(--fg-secondary)' }}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)] cursor-pointer"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: Array<{ value: T; label: React.ReactNode }>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <div
      className="flex flex-wrap items-stretch rounded-lg border overflow-hidden"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
      role="group"
      aria-label={ariaLabel}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className="flex-1 min-w-fit px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer whitespace-nowrap"
            style={{
              background: active ? 'var(--bg)' : 'transparent',
              color: active ? 'var(--fg)' : 'var(--fg-muted)',
              boxShadow: active ? 'inset 0 0 0 1px var(--border)' : 'none',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function SectionHeading({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 mb-2.5">
      <h3 className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider" style={{ color: 'var(--fg-muted)' }}>
        {icon}
        {title}
      </h3>
      {children}
    </div>
  );
}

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

function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : 'Missing';
}

export function RepoDetailDrawer({
  row,
  profiles,
  onClose,
  onRuleSaved,
  onRunRule,
  runningRuleIds,
  liveLogs,
  latestRun,
}: RepoDetailDrawerProps) {
  // ---------- Branch & commit comparison state ----------
  const [branchDiffs, setBranchDiffs] = useState<BranchDiffEntry[]>([]);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchesError, setBranchesError] = useState<string | null>(null);

  const fetchBranchDiffs = useCallback(async (slug: string) => {
    setBranchesLoading(true);
    setBranchesError(null);
    try {
      const res = await api.getRepoBranchDiffs(slug);
      setBranchDiffs(res.branchDiffs);
    } catch (err) {
      setBranchesError(err instanceof Error ? err.message : 'Failed to load branch diffs.');
    } finally {
      setBranchesLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBranchDiffs(row.slug);
  }, [fetchBranchDiffs, row.slug]);

  // ---------- Escape to close ----------
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // ---------- Sync preferences state ----------
  const multiPair = profiles.length > 2;
  const [activeRuleId, setActiveRuleId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(() => defaultDraft(row, profiles));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customBranch, setCustomBranch] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const logsRef = useRef<HTMLDivElement | null>(null);

  // Reset editor when a different repo is opened
  useEffect(() => {
    const existing = row.rules[0];
    setActiveRuleId(existing ? existing.id : null);
    setDraft(existing ? ruleToDraft(existing) : defaultDraft(row, profiles));
    setSaveError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row.slug]);

  const activeRule = useMemo(
    () => row.rules.find((r) => r.id === activeRuleId),
    [row.rules, activeRuleId]
  );
  const dirty = draftIsDirty(draft, activeRule);
  const update = useCallback((patch: Partial<RuleDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const selectRule = useCallback(
    (rule: SyncRule | null) => {
      if (rule) {
        setActiveRuleId(rule.id);
        setDraft(ruleToDraft(rule));
      } else {
        setActiveRuleId(null);
        setDraft(defaultDraft(row, profiles));
      }
      setSaveError(null);
    },
    [profiles, row]
  );

  const profileA = profileById(profiles, draft.profileAId);
  const profileB = profileById(profiles, draft.profileBId);

  // Source/target profiles for the current direction
  const sourceProfiles =
    draft.direction === 'a_to_b'
      ? [profileA]
      : draft.direction === 'b_to_a'
        ? [profileB]
        : [profileA, profileB];
  const targetProfiles =
    draft.direction === 'a_to_b'
      ? [profileB]
      : draft.direction === 'b_to_a'
        ? [profileA]
        : [profileA, profileB];

  const sourceIsPrivate = sourceProfiles.some(
    (p) => p && row.presence[p.id]?.isPrivate === true
  );
  const hasTangledTarget = targetProfiles.some((p) => p?.provider === 'tangled');
  const showPrivacyWarning = sourceIsPrivate && hasTangledTarget;
  const targetSupportsPrivate = targetProfiles.some((p) => p && p.provider !== 'tangled');

  const discoveredBranches = useMemo(() => {
    const names = new Set<string>();
    for (const entry of branchDiffs) names.add(entry.branch);
    for (const repo of Object.values(row.presence)) {
      if (repo?.branches) for (const b of repo.branches) names.add(b.name);
    }
    if (draft.branchScope === 'main_only' && draft.mainBranch) names.add(draft.mainBranch);
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [branchDiffs, row.presence, draft.branchScope, draft.mainBranch]);

  const runningRule = activeRule ? runningRuleIds.has(activeRule.id) : false;
  const pairInvalid = !profileA || !profileB || draft.profileAId === draft.profileBId;
  const syncBlocked = pairInvalid || (showPrivacyWarning && !draft.allowPublicMirror);

  const buildUpsert = () => draftToUpsert(draft, row);

  const handleSave = useCallback(async (): Promise<string | null> => {
    if (pairInvalid) {
      setSaveError('Choose two different profiles to sync between.');
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.upsertRule(buildUpsert());
      setActiveRuleId(res.rule.id);
      setDraft(ruleToDraft(res.rule));
      await onRuleSaved();
      return res.rule.id;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save sync rule.');
      return null;
    } finally {
      setSaving(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, pairInvalid, onRuleSaved]);

  const handleDryRun = useCallback(async () => {
    const ruleId = dirty || !draft.id ? await handleSave() : draft.id;
    if (!ruleId) return;
    await onRunRule(ruleId, true);
  }, [dirty, draft.id, handleSave, onRunRule]);

  const handleSyncNow = useCallback(async () => {
    if (syncBlocked) return;
    const ruleId = dirty || !draft.id ? await handleSave() : draft.id;
    if (!ruleId) return;
    await onRunRule(ruleId, false);
  }, [dirty, draft.id, handleSave, onRunRule, syncBlocked]);

  const handleDelete = useCallback(async () => {
    if (!draft.id) return;
    setDeleting(true);
    setSaveError(null);
    try {
      await api.deleteRule(draft.id);
      await onRuleSaved();
      selectRule(null);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Failed to delete sync rule.');
    } finally {
      setDeleting(false);
    }
  }, [draft.id, onRuleSaved, selectRule]);

  // Autoscroll live log output
  useEffect(() => {
    if (logsRef.current) {
      logsRef.current.scrollTop = logsRef.current.scrollHeight;
    }
  }, [liveLogs.length, latestRun]);

  // ---------- Derived: profiles present for this repo ----------
  const presentProfiles = useMemo(
    () => profiles.filter((p) => row.presence[p.id] != null),
    [profiles, row.presence]
  );

  const directionLabels = {
    a_to_b: `${profileA?.name ?? 'A'} → ${profileB?.name ?? 'B'}`,
    bidirectional: `Both ways (${profileA?.name ?? 'A'} ↔ ${profileB?.name ?? 'B'})`,
    b_to_a: `${profileB?.name ?? 'B'} → ${profileA?.name ?? 'A'}`,
  };

  const runForPanel: SyncRun | null = latestRun;
  const showRunPanel = runForPanel !== null || liveLogs.length > 0;

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={`${row.displayName} details`}>
      {/* Backdrop */}
      <div
        className="absolute inset-0"
        style={{ background: 'rgba(15, 23, 42, 0.32)' }}
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        className="absolute top-0 right-0 bottom-0 gs-drawer-enter flex flex-col h-full border-l"
        style={{
          width: 'min(640px, 100vw)',
          background: 'var(--bg)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-panel)',
        }}
      >
        {/* Header */}
        <header
          className="shrink-0 px-5 pt-4 pb-3 border-b"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold tracking-tight truncate" style={{ color: 'var(--fg)' }}>
                {row.displayName}
              </h2>
              {row.description && (
                <p className="mt-0.5 text-[12.5px] leading-snug" style={{ color: 'var(--fg-secondary)' }}>
                  {row.description}
                </p>
              )}
            </div>
            <button
              type="button"
              className="gs-btn gs-btn-ghost gs-btn-sm shrink-0 !px-1.5"
              onClick={onClose}
              aria-label="Close drawer"
            >
              <X size={16} />
            </button>
          </div>
          <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
            {presentProfiles.map((p) => {
              const repo = row.presence[p.id];
              return (
                <a
                  key={p.id}
                  href={repo?.webUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="gs-btn gs-btn-sm"
                  title={`Open ${repo?.fullName ?? row.displayName} on ${p.name}`}
                >
                  <ProviderIcon provider={p.provider} size={12} />
                  {p.name}
                  <ExternalLink size={11} style={{ color: 'var(--fg-muted)' }} />
                </a>
              );
            })}
          </div>
        </header>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {/* Branch & Commit Comparison */}
          <section className="px-5 pt-4 pb-5 border-b" style={{ borderColor: 'var(--border)' }}>
            <SectionHeading icon={<GitBranch size={13} />} title="Branch & Commit Comparison">
              <button
                type="button"
                className="gs-btn gs-btn-ghost gs-btn-sm"
                onClick={() => void fetchBranchDiffs(row.slug)}
                disabled={branchesLoading}
              >
                <RefreshCw size={12} className={branchesLoading ? 'animate-spin' : ''} />
                Refresh branches
              </button>
            </SectionHeading>

            {branchesError && (
              <div
                className="mb-2.5 rounded-lg border px-3 py-2 text-[12px] flex items-center gap-2"
                style={{ borderColor: 'var(--danger-border)', background: 'var(--danger-soft)', color: 'var(--fg-secondary)' }}
                role="alert"
              >
                <TriangleAlert size={13} style={{ color: 'var(--danger)' }} />
                {branchesError}
              </div>
            )}

            {branchesLoading ? (
              <div className="rounded-lg border overflow-hidden" style={{ borderColor: 'var(--border)' }} aria-hidden="true">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div
                    key={i}
                    className="flex items-center gap-4 px-3 py-2.5"
                    style={{ boxShadow: 'inset 0 -1px 0 var(--border)' }}
                  >
                    <div className="h-3 rounded animate-pulse w-28" style={{ background: 'var(--bg-muted)' }} />
                    {presentProfiles.map((p) => (
                      <div key={p.id} className="h-3 rounded animate-pulse w-14" style={{ background: 'var(--bg-muted)' }} />
                    ))}
                    <div className="h-3 rounded animate-pulse w-16 ml-auto" style={{ background: 'var(--bg-muted)' }} />
                  </div>
                ))}
              </div>
            ) : branchDiffs.length === 0 ? (
              <p className="text-[12.5px]" style={{ color: 'var(--fg-muted)' }}>
                No branches discovered yet. Press “Refresh branches” to fetch commit SHAs across every
                profile.
              </p>
            ) : (
              <div
                className="rounded-lg border overflow-x-auto"
                style={{ borderColor: 'var(--border)' }}
              >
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
                        <td className="px-3 py-1.5 font-medium whitespace-nowrap" style={{ color: 'var(--fg)' }}>
                          {entry.branch}
                        </td>
                        {presentProfiles.map((p) => {
                          const sha = entry.shas[p.id];
                          return (
                            <td
                              key={p.id}
                              className="px-3 py-1.5 tabular-nums whitespace-nowrap"
                              style={{ color: sha ? 'var(--fg-secondary)' : 'var(--fg-muted)' }}
                            >
                              {shortSha(sha)}
                            </td>
                          );
                        })}
                        <td className="px-3 py-1.5 whitespace-nowrap">
                          {entry.status === 'synced' ? (
                            <span className="font-medium" style={{ color: 'var(--success)' }}>Synced</span>
                          ) : entry.status === 'diverged' ? (
                            <span className="font-medium" style={{ color: 'var(--danger)' }}>Diverged</span>
                          ) : (
                            <span className="font-medium" style={{ color: 'var(--warning)' }}>Missing</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Sync Preferences Editor */}
          <section className="px-5 pt-4 pb-5">
            <SectionHeading icon={<Play size={13} />} title="Sync Preferences" />

            {/* Rule selector for multi-profile setups */}
            {multiPair && (
              <div className="mb-4 flex items-center gap-1.5 flex-wrap">
                {row.rules.map((rule) => {
                  const active = rule.id === activeRuleId;
                  return (
                    <button
                      key={rule.id}
                      type="button"
                      onClick={() => selectRule(rule)}
                      aria-pressed={active}
                      className="gs-btn gs-btn-sm"
                      style={
                        active
                          ? {
                              background: 'var(--accent-soft)',
                              color: 'var(--accent-fg)',
                              borderColor: 'var(--accent-soft)',
                            }
                          : undefined
                      }
                    >
                      {shortLabel(profiles, rule.profileAId)} ↔ {shortLabel(profiles, rule.profileBId)}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => selectRule(null)}
                  className="gs-btn gs-btn-sm"
                  style={
                    activeRuleId === null
                      ? {
                          background: 'var(--accent-soft)',
                          color: 'var(--accent-fg)',
                          borderColor: 'var(--accent-soft)',
                        }
                      : { borderStyle: 'dashed' }
                  }
                >
                  <Plus size={12} />
                  Add pair
                </button>
              </div>
            )}

            <div className="space-y-4">
              {/* Keep synced */}
              <div
                className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                <div className="min-w-0">
                  <div className="text-[13px] font-medium" style={{ color: 'var(--fg)' }}>
                    Keep synced
                  </div>
                  <div className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                    {draft.enabled
                      ? 'This pair is included in scheduled and “Sync All” runs.'
                      : 'This pair only syncs when you press Sync Now.'}
                  </div>
                </div>
                <Switch
                  checked={draft.enabled}
                  onChange={(next) => update({ enabled: next })}
                  label="Keep synced"
                />
              </div>

              {/* Profiles A & B */}
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block mb-1 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                    Profile A
                  </span>
                  <select
                    className="gs-select w-full"
                    value={draft.profileAId}
                    disabled={!multiPair && draft.id !== null}
                    onChange={(e) => update({ profileAId: e.target.value })}
                    aria-label="Profile A"
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (@{p.username || '?'})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="block mb-1 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                    Profile B
                  </span>
                  <select
                    className="gs-select w-full"
                    value={draft.profileBId}
                    disabled={!multiPair && draft.id !== null}
                    onChange={(e) => update({ profileBId: e.target.value })}
                    aria-label="Profile B"
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} (@{p.username || '?'})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Direction */}
              <div>
                <span className="block mb-1.5 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                  Direction
                </span>
                <Segmented<SyncDirection>
                  ariaLabel="Sync direction"
                  value={draft.direction}
                  onChange={(direction) => update({ direction })}
                  options={[
                    { value: 'a_to_b', label: `${directionLabels.a_to_b} (one-way)` },
                    { value: 'bidirectional', label: directionLabels.bidirectional },
                    { value: 'b_to_a', label: `${directionLabels.b_to_a} (one-way)` },
                  ]}
                />
                {draft.direction === 'bidirectional' && (
                  <p className="mt-1.5 text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                    Bidirectional sync only fast-forwards — it never rewrites history and skips
                    branches whose histories have diverged.
                  </p>
                )}
              </div>

              {/* Branch scope */}
              <div>
                <span className="block mb-1.5 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                  Branches to sync
                </span>
                <Segmented<BranchScope>
                  ariaLabel="Branch scope"
                  value={draft.branchScope}
                  onChange={(branchScope) => update({ branchScope })}
                  options={[
                    { value: 'all', label: 'All branches' },
                    { value: 'main_only', label: 'Main branch only' },
                    { value: 'selected', label: 'Selected branches' },
                  ]}
                />
                {draft.branchScope === 'main_only' && (
                  <label className="block mt-2">
                    <span className="sr-only">Main branch name</span>
                    <input
                      type="text"
                      className="gs-input font-mono"
                      placeholder="main"
                      value={draft.mainBranch}
                      onChange={(e) => update({ mainBranch: e.target.value })}
                    />
                  </label>
                )}
                {draft.branchScope === 'selected' && (
                  <div className="mt-2.5 space-y-2">
                    {discoveredBranches.length > 0 && (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {discoveredBranches.map((name) => {
                          const on = draft.branches.includes(name);
                          return (
                            <button
                              key={name}
                              type="button"
                              aria-pressed={on}
                              onClick={() =>
                                update({
                                  branches: on
                                    ? draft.branches.filter((b) => b !== name)
                                    : [...draft.branches, name],
                                })
                              }
                              className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full font-mono text-[11.5px] cursor-pointer transition-colors"
                              style={
                                on
                                  ? {
                                      background: 'var(--accent-soft)',
                                      color: 'var(--accent-fg)',
                                      border: '1px solid var(--accent-soft)',
                                    }
                                  : {
                                      background: 'var(--bg-subtle)',
                                      color: 'var(--fg-muted)',
                                      border: '1px dashed var(--border-strong)',
                                    }
                              }
                            >
                              <span
                                className="w-2 h-2 rounded-full"
                                style={{ background: on ? 'var(--accent)' : 'var(--border-strong)' }}
                                aria-hidden="true"
                              />
                              {name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        className="gs-input font-mono"
                        placeholder="Add custom branch name…"
                        value={customBranch}
                        onChange={(e) => setCustomBranch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && customBranch.trim()) {
                            e.preventDefault();
                            const name = customBranch.trim();
                            if (!draft.branches.includes(name)) {
                              update({ branches: [...draft.branches, name] });
                            }
                            setCustomBranch('');
                          }
                        }}
                        aria-label="Add custom branch name"
                      />
                      <button
                        type="button"
                        className="gs-btn shrink-0"
                        disabled={!customBranch.trim()}
                        onClick={() => {
                          const name = customBranch.trim();
                          if (name && !draft.branches.includes(name)) {
                            update({ branches: [...draft.branches, name] });
                          }
                          setCustomBranch('');
                        }}
                      >
                        <Plus size={13} />
                        Add
                      </button>
                    </div>
                    {draft.branches.length > 0 && (
                      <p className="text-[11.5px] tabular-nums" style={{ color: 'var(--fg-muted)' }}>
                        {draft.branches.length} {draft.branches.length === 1 ? 'branch' : 'branches'} selected
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Additional preferences */}
              <div className="space-y-2.5 pt-1">
                <span className="block text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                  Additional preferences
                </span>
                <Checkbox checked={draft.syncTags} onChange={(syncTags) => update({ syncTags })}>
                  Sync tags
                </Checkbox>
                <Checkbox
                  checked={draft.autoCreateMissing}
                  onChange={(autoCreateMissing) => update({ autoCreateMissing })}
                >
                  Auto-create repository if missing on target
                </Checkbox>
                {targetSupportsPrivate && (
                  <label className="flex items-center gap-2.5 flex-wrap">
                    <span className="text-[13px] shrink-0" style={{ color: 'var(--fg-secondary)' }}>
                      Target visibility
                    </span>
                    <select
                      className="gs-select"
                      value={draft.targetVisibility}
                      onChange={(e) => update({ targetVisibility: e.target.value as TargetVisibility })}
                      aria-label="Target visibility"
                    >
                      <option value="match_source">Match source</option>
                      <option value="private">Private</option>
                      <option value="public">Public</option>
                    </select>
                  </label>
                )}
                {draft.direction !== 'bidirectional' && (
                  <Checkbox
                    checked={draft.forcePush}
                    onChange={(forcePush) => update({ forcePush })}
                  >
                    <span>
                      Force-push on diverged branch
                      <span className="block text-[11.5px]" style={{ color: 'var(--warning)' }}>
                        Caution: rewrites target branch history to match the source. Commits only
                        present on the target will be lost.
                      </span>
                    </span>
                  </Checkbox>
                )}
                <label className="flex items-center gap-2.5 flex-wrap">
                  <span className="text-[13px] shrink-0" style={{ color: 'var(--fg-secondary)' }}>
                    Auto-sync schedule
                  </span>
                  <select
                    className="gs-select"
                    value={draft.intervalMinutes}
                    onChange={(e) => update({ intervalMinutes: Number(e.target.value) })}
                    aria-label="Auto-sync schedule"
                  >
                    {INTERVAL_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Privacy safety warning */}
              {showPrivacyWarning && (
                <div
                  className="rounded-lg border px-3 py-3"
                  style={{
                    borderColor: 'var(--warning-border)',
                    background: 'var(--warning-soft)',
                  }}
                  role="alert"
                >
                  <div className="flex items-start gap-2.5">
                    <TriangleAlert size={15} className="shrink-0 mt-0.5" style={{ color: 'var(--warning)' }} />
                    <div className="min-w-0">
                      <p className="text-[12.5px] font-medium" style={{ color: 'var(--fg)' }}>
                        This repository is private, but Tangled repositories are public
                      </p>
                      <p className="mt-1 text-[12px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
                        Tangled.org stores repositories publicly on ATProto — everything pushed there
                        is visible to anyone. Syncing this private repository to{' '}
                        {targetProfiles
                          .filter((p) => p?.provider === 'tangled')
                          .map((p) => p?.name)
                          .join(', ')}{' '}
                        will mirror its contents publicly.
                      </p>
                      <div className="mt-2">
                        <Checkbox
                          checked={draft.allowPublicMirror}
                          onChange={(allowPublicMirror) => update({ allowPublicMirror })}
                        >
                          <span style={{ color: 'var(--fg)' }}>
                            Allow public mirror of this private repository
                          </span>
                        </Checkbox>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Advanced: custom repo names */}
              <div className="rounded-lg border" style={{ borderColor: 'var(--border)' }}>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  aria-expanded={showAdvanced}
                  className="w-full flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] font-medium cursor-pointer transition-colors hover:bg-[var(--bg-hover)] rounded-lg"
                  style={{ color: 'var(--fg-secondary)' }}
                >
                  Advanced: Custom repo names
                  {showAdvanced ? (
                    <ChevronDown size={14} style={{ color: 'var(--fg-muted)' }} />
                  ) : (
                    <ChevronRight size={14} style={{ color: 'var(--fg-muted)' }} />
                  )}
                </button>
                {showAdvanced && (
                  <div className="px-3 pb-3 grid grid-cols-2 gap-3" style={{ boxShadow: 'inset 0 1px 0 var(--border)' }}>
                    <label className="block pt-3">
                      <span className="block mb-1 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                        Repo name on {profileA?.name ?? 'A'}
                      </span>
                      <input
                        type="text"
                        className="gs-input font-mono"
                        placeholder={row.presence[draft.profileAId]?.name ?? row.displayName}
                        value={draft.repoNameA}
                        onChange={(e) => update({ repoNameA: e.target.value })}
                      />
                    </label>
                    <label className="block pt-3">
                      <span className="block mb-1 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
                        Repo name on {profileB?.name ?? 'B'}
                      </span>
                      <input
                        type="text"
                        className="gs-input font-mono"
                        placeholder={row.presence[draft.profileBId]?.name ?? row.displayName}
                        value={draft.repoNameB}
                        onChange={(e) => update({ repoNameB: e.target.value })}
                      />
                    </label>
                    <p className="col-span-2 text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                      Only needed when this repository lives under a different slug on each server.
                    </p>
                  </div>
                )}
              </div>

              {saveError && (
                <div
                  className="rounded-lg border px-3 py-2 text-[12px] flex items-center gap-2"
                  style={{ borderColor: 'var(--danger-border)', background: 'var(--danger-soft)', color: 'var(--fg-secondary)' }}
                  role="alert"
                >
                  <TriangleAlert size={13} style={{ color: 'var(--danger)' }} />
                  {saveError}
                </div>
              )}
            </div>

            {/* Live output & last run */}
            {showRunPanel && (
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
                  {runForPanel && <RunStatusPill status={runForPanel.status} />}
                </div>
                <div className="px-3 py-2.5 space-y-2.5">
                  {runForPanel && (
                    <>
                      <p className="text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                        {runForPanel.summary}
                        {runForPanel.dryRun && (
                          <span
                            className="ml-2 px-1.5 py-0.5 rounded text-[11px] font-medium"
                            style={{ background: 'var(--bg-muted)', color: 'var(--fg-muted)' }}
                          >
                            Dry run
                          </span>
                        )}
                      </p>
                      {runForPanel.changes.length > 0 && (
                        <ul className="space-y-1">
                          {runForPanel.changes.map((change, i) => (
                            <li
                              key={`${change.ref}-${i}`}
                              className="flex items-center gap-2 flex-wrap text-[12px]"
                              style={{ color: 'var(--fg-secondary)' }}
                            >
                              <Square size={9} className="shrink-0" style={{ color: 'var(--fg-muted)' }} aria-hidden="true" />
                              <span className="font-mono">{change.ref}</span>
                              <span className="font-mono" style={{ color: 'var(--fg-muted)' }}>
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
                  {(liveLogs.length > 0 || (runForPanel?.logs.length ?? 0) > 0) && (
                    <div
                      ref={logsRef}
                      className="max-h-40 overflow-y-auto rounded-md border px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap"
                      style={{ borderColor: 'var(--border)', background: 'var(--bg)', color: 'var(--fg-secondary)' }}
                      aria-label="Sync log output"
                    >
                      {(liveLogs.length > 0 ? liveLogs : runForPanel?.logs ?? []).join('\n')}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Action footer */}
        <footer
          className="shrink-0 px-5 py-3 border-t flex items-center gap-2 flex-wrap"
          style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
        >
          {draft.id && (
            <button
              type="button"
              className="gs-btn gs-btn-danger"
              onClick={() => void handleDelete()}
              disabled={deleting}
              title="Delete this sync rule"
            >
              {deleting ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              Delete Rule
            </button>
          )}
          <div className="flex-1 min-w-0" />
          <button
            type="button"
            className="gs-btn"
            onClick={() => void handleSave()}
            disabled={saving || pairInvalid}
          >
            {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            Save Preferences
          </button>
          <button
            type="button"
            className="gs-btn"
            onClick={() => void handleDryRun()}
            disabled={saving || syncBlocked || runningRule}
            title="Preview what would change without pushing anything"
          >
            {runningRule ? <Loader2 size={13} className="animate-spin" /> : <FlaskConical size={13} />}
            Dry Run
          </button>
          <button
            type="button"
            className="gs-btn gs-btn-primary"
            onClick={() => void handleSyncNow()}
            disabled={saving || syncBlocked || runningRule}
            title={
              showPrivacyWarning && !draft.allowPublicMirror
                ? 'Acknowledge the public-mirror warning to sync this private repository to Tangled'
                : undefined
            }
          >
            {runningRule ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            Sync Now
          </button>
        </footer>
      </div>
    </div>
  );
}
