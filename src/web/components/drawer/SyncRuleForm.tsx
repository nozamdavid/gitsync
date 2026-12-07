import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, GitBranch, Play, Plus, TriangleAlert } from 'lucide-react';
import type {
  BranchDiffEntry,
  BranchScope,
  Profile,
  RemoteRepo,
  RepoComparisonRow,
  SyncDirection,
  SyncRule,
  TargetVisibility,
} from '../../../shared/types';

export interface RuleDraft {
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
  pruneDeletedBranches: boolean;
  syncDefaultBranch: boolean;
  intervalMinutes: number;
}

const INTERVAL_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Manual only (0)' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 360, label: 'Every 6 hours' },
];

export function profileById(profiles: Profile[], id: string): Profile | undefined {
  return profiles.find((p) => p.id === id);
}

export function shortLabel(profiles: Profile[], id: string): string {
  const p = profileById(profiles, id);
  if (!p) return '?';
  return p.name.trim().split(/\s+/)[0] || p.username || p.provider;
}

export function ruleToDraft(rule: SyncRule): RuleDraft {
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
    pruneDeletedBranches: rule.pruneDeletedBranches,
    syncDefaultBranch: rule.syncDefaultBranch,
    intervalMinutes: rule.intervalMinutes,
  };
}

export function draftIsDirty(draft: RuleDraft, rule: SyncRule | undefined): boolean {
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
    'pruneDeletedBranches',
    'syncDefaultBranch',
    'intervalMinutes',
  ];
  if (keys.some((k) => draft[k] !== normalized[k])) return true;
  return (
    draft.branches.length !== normalized.branches.length ||
    draft.branches.some((b, i) => b !== normalized.branches[i])
  );
}

export function draftToUpsert(draft: RuleDraft, row: RepoComparisonRow) {
  const oneWay = draft.direction !== 'bidirectional';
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
    forcePush: oneWay ? draft.forcePush : false,
    pruneDeletedBranches: oneWay && draft.branchScope === 'all' ? draft.pruneDeletedBranches : false,
    syncDefaultBranch: oneWay ? draft.syncDefaultBranch : false,
    intervalMinutes: draft.intervalMinutes,
  };
}

export function defaultDraft(row: RepoComparisonRow, profiles: Profile[]): RuleDraft {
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
    pruneDeletedBranches: false,
    syncDefaultBranch: false,
    intervalMinutes: 0,
  };
}

// ---------- Small shared controls ----------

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
  disabled,
  children,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label
      className={`flex items-start gap-2 text-[13px] ${disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
      style={{ color: 'var(--fg-secondary)' }}
    >
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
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

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <span className="block mb-1.5 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
      {children}
    </span>
  );
}

export interface SyncRuleFormProps {
  draft: RuleDraft;
  update: (patch: Partial<RuleDraft>) => void;
  row: RepoComparisonRow;
  profiles: Profile[];
  branchDiffs: BranchDiffEntry[];
  pairLocked: boolean;
  saveError: string | null;
}

/**
 * The sync preferences editor: direction, branch scope, one-way-only toggles,
 * visibility & privacy safeguards, schedule, and custom repo names.
 */
export function SyncRuleForm({
  draft,
  update,
  row,
  profiles,
  branchDiffs,
  pairLocked,
  saveError,
}: SyncRuleFormProps) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customBranch, setCustomBranch] = useState('');

  const profileA = profileById(profiles, draft.profileAId);
  const profileB = profileById(profiles, draft.profileBId);

  const oneWay = draft.direction !== 'bidirectional';

  // Source/target profiles for the current direction
  const sourceProfiles =
    draft.direction === 'a_to_b' ? [profileA] : draft.direction === 'b_to_a' ? [profileB] : [profileA, profileB];
  const targetProfiles =
    draft.direction === 'a_to_b' ? [profileB] : draft.direction === 'b_to_a' ? [profileA] : [profileA, profileB];

  const sourceIsPrivate = sourceProfiles.some((p) => p && row.presence[p.id]?.isPrivate === true);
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

  const directionLabels = {
    a_to_b: `${profileA?.name ?? 'A'} → ${profileB?.name ?? 'B'}`,
    bidirectional: `Both ways (${profileA?.name ?? 'A'} ↔ ${profileB?.name ?? 'B'})`,
    b_to_a: `${profileB?.name ?? 'B'} → ${profileA?.name ?? 'A'}`,
  };

  return (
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
        <Switch checked={draft.enabled} onChange={(enabled) => update({ enabled })} label="Keep synced" />
      </div>

      {/* Profiles A & B */}
      <div className="grid grid-cols-2 gap-3">
        <label className="block">
          <FieldLabel>Profile A</FieldLabel>
          <select
            className="gs-select w-full"
            value={draft.profileAId}
            disabled={pairLocked}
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
          <FieldLabel>Profile B</FieldLabel>
          <select
            className="gs-select w-full"
            value={draft.profileBId}
            disabled={pairLocked}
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
        <FieldLabel>Direction</FieldLabel>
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
            Bidirectional sync only fast-forwards — it never rewrites history and skips branches
            whose histories have diverged.
          </p>
        )}
      </div>

      {/* Branch scope */}
      <div>
        <FieldLabel>Branches to sync</FieldLabel>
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

        {/* One-way-only options */}
        {oneWay && (
          <div
            className="space-y-2.5 rounded-lg border px-3 py-2.5"
            style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
          >
            <span className="flex items-center gap-1.5 text-[11.5px] font-medium" style={{ color: 'var(--fg-muted)' }}>
              <Play size={11} />
              One-way sync options
            </span>
            <Checkbox checked={draft.forcePush} onChange={(forcePush) => update({ forcePush })}>
              <span>
                Force-push on diverged branch
                <span className="block text-[11.5px]" style={{ color: 'var(--warning)' }}>
                  Caution: rewrites target branch history to match the source. Commits only present
                  on the target will be lost.
                </span>
              </span>
            </Checkbox>
            <Checkbox
              checked={draft.pruneDeletedBranches}
              disabled={draft.branchScope !== 'all'}
              onChange={(pruneDeletedBranches) => update({ pruneDeletedBranches })}
            >
              <span>
                Prune deleted branches on target (default branch is always protected)
                {draft.branchScope !== 'all' && (
                  <span className="block text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                    Only available when syncing all branches.
                  </span>
                )}
              </span>
            </Checkbox>
            <Checkbox
              checked={draft.syncDefaultBranch}
              onChange={(syncDefaultBranch) => update({ syncDefaultBranch })}
            >
              Sync default branch setting to target
            </Checkbox>
          </div>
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
                Tangled.org stores repositories publicly on ATProto — everything pushed there is
                visible to anyone. Syncing this private repository to{' '}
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
                  <span style={{ color: 'var(--fg)' }}>Allow public mirror of this private repository</span>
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
          <span className="flex items-center gap-2">
            <GitBranch size={13} style={{ color: 'var(--fg-muted)' }} />
            Advanced: Custom repo names
          </span>
          {showAdvanced ? (
            <ChevronDown size={14} style={{ color: 'var(--fg-muted)' }} />
          ) : (
            <ChevronRight size={14} style={{ color: 'var(--fg-muted)' }} />
          )}
        </button>
        {showAdvanced && (
          <div
            className="px-3 pb-3 grid grid-cols-2 gap-3"
            style={{ boxShadow: 'inset 0 1px 0 var(--border)' }}
          >
            <label className="block pt-3">
              <FieldLabel>Repo name on {profileA?.name ?? 'A'}</FieldLabel>
              <input
                type="text"
                className="gs-input font-mono"
                placeholder={row.presence[draft.profileAId]?.name ?? row.displayName}
                value={draft.repoNameA}
                onChange={(e) => update({ repoNameA: e.target.value })}
              />
            </label>
            <label className="block pt-3">
              <FieldLabel>Repo name on {profileB?.name ?? 'B'}</FieldLabel>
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
          style={{
            borderColor: 'var(--danger-border)',
            background: 'var(--danger-soft)',
            color: 'var(--fg-secondary)',
          }}
          role="alert"
        >
          <TriangleAlert size={13} style={{ color: 'var(--danger)' }} />
          {saveError}
        </div>
      )}
    </div>
  );
}
