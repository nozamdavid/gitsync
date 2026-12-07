import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  Plus,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BranchDiffEntry,
  Profile,
  RepoComparisonRow,
  SyncRule,
  SyncRun,
} from '../../shared/types';
import { api } from '../lib/api';
import { ProviderIcon } from './ProviderIcon';
import { BranchDiffTable } from './drawer/BranchDiffTable';
import { SyncRuleForm, draftIsDirty, draftToUpsert, defaultDraft, profileById, ruleToDraft, shortLabel, type RuleDraft } from './drawer/SyncRuleForm';
import { SyncOutputPanel } from './drawer/SyncOutputPanel';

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

/**
 * Slide-over drawer for a single repository: branch comparison, the sync rule
 * editor, and live run output. Owns rule state and coordinates save / dry run /
 * sync-now / delete across the three subcomponents.
 */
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

  // ---------- Rule editor state ----------
  const multiPair = profiles.length > 2;
  const [activeRuleId, setActiveRuleId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RuleDraft>(() => defaultDraft(row, profiles));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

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
  const oneWay = draft.direction !== 'bidirectional';

  // Source/target profiles for the current direction (for the privacy warning)
  const sourceProfiles =
    draft.direction === 'a_to_b' ? [profileA] : draft.direction === 'b_to_a' ? [profileB] : [profileA, profileB];
  const targetProfiles =
    draft.direction === 'a_to_b' ? [profileB] : draft.direction === 'b_to_a' ? [profileA] : [profileA, profileB];
  const sourceIsPrivate = sourceProfiles.some((p) => p && row.presence[p.id]?.isPrivate === true);
  const hasTangledTarget = targetProfiles.some((p) => p?.provider === 'tangled');
  const showPrivacyWarning = sourceIsPrivate && hasTangledTarget;

  const runningRule = activeRule ? runningRuleIds.has(activeRule.id) : false;
  const pairInvalid = !profileA || !profileB || draft.profileAId === draft.profileBId;
  const syncBlocked = pairInvalid || (showPrivacyWarning && !draft.allowPublicMirror);

  const handleSave = useCallback(async (): Promise<string | null> => {
    if (pairInvalid) {
      setSaveError('Choose two different profiles to sync between.');
      return null;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.upsertRule(draftToUpsert(draft, row));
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

  // ---------- Derived: profiles present for this repo ----------
  const presentProfiles = useMemo(
    () => profiles.filter((p) => row.presence[p.id] != null),
    [profiles, row.presence]
  );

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
              <h2
                className="text-[16px] font-semibold tracking-tight truncate"
                style={{ color: 'var(--fg)' }}
              >
                {row.displayName}
              </h2>
              {row.description && (
                <p
                  className="mt-0.5 text-[12.5px] leading-snug"
                  style={{ color: 'var(--fg-secondary)' }}
                >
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
          <section className="px-5 pt-4 pb-5 border-b" style={{ borderColor: 'var(--border)' }}>
            <BranchDiffTable
              branchDiffs={branchDiffs}
              loading={branchesLoading}
              error={branchesError}
              onRefresh={() => void fetchBranchDiffs(row.slug)}
              presentProfiles={presentProfiles}
            />
          </section>

          <section className="px-5 pt-4 pb-5">
            <h3
              className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wider mb-2.5"
              style={{ color: 'var(--fg-muted)' }}
            >
              <Play size={13} />
              Sync Preferences
            </h3>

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

            <SyncRuleForm
              draft={draft}
              update={update}
              row={row}
              profiles={profiles}
              branchDiffs={branchDiffs}
              pairLocked={!multiPair && draft.id !== null}
              saveError={saveError}
            />

            <SyncOutputPanel run={latestRun} liveLogs={liveLogs} />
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
                : oneWay
                  ? 'Sync now with the current one-way settings'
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
