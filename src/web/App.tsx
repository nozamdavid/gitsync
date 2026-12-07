import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  CompareResponse,
  Profile,
  ProviderType,
  RepoComparisonRow,
  SyncEvent,
  SyncRule,
  SyncRun,
} from '../shared/types';
import { api, subscribeSyncEvents } from './lib/api';
import { ActivityView } from './components/ActivityView';
import { CompareView } from './components/CompareView';
import { ProfilesView } from './components/ProfilesView';
import { RepoDetailDrawer } from './components/RepoDetailDrawer';
import { Sidebar, type NavTab } from './components/Sidebar';

function readInitialDark(): boolean {
  if (typeof window === 'undefined') return false;
  const saved = window.localStorage.getItem('gitsync-theme');
  if (saved === 'dark') return true;
  if (saved === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

export function App() {
  const [dark, setDark] = useState<boolean>(readInitialDark);
  const [activeTab, setActiveTab] = useState<NavTab>('compare');
  const [presetProvider, setPresetProvider] = useState<ProviderType | undefined>(undefined);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>([]);
  const [compare, setCompare] = useState<CompareResponse | null>(null);
  const [loadingCompare, setLoadingCompare] = useState<boolean>(true);
  const [refreshingCompare, setRefreshingCompare] = useState<boolean>(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState<boolean>(false);
  const [runningRuleIds, setRunningRuleIds] = useState<Set<string>>(() => new Set());
  const [runningAll, setRunningAll] = useState<boolean>(false);
  const [liveLogsByRun, setLiveLogsByRun] = useState<Record<string, string[]>>({});
  const [liveLogsBySlug, setLiveLogsBySlug] = useState<Record<string, string[]>>({});

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    window.localStorage.setItem('gitsync-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const res = await api.listRuns(60);
      setRuns(res.runs);
    } catch {
      // keep existing runs on transient failure
    } finally {
      setLoadingRuns(false);
    }
  }, []);

  const loadCompare = useCallback(
    async (opts?: { profileIds?: string[]; refresh?: boolean; includeRefs?: boolean }) => {
      const isRefresh = Boolean(opts?.refresh || opts?.includeRefs);
      if (isRefresh) setRefreshingCompare(true);
      else setLoadingCompare(true);
      setCompareError(null);
      try {
        const res = await api.compare(opts);
        setCompare(res);
      } catch (err) {
        setCompareError(err instanceof Error ? err.message : 'Failed to load repository comparison.');
      } finally {
        setLoadingCompare(false);
        setRefreshingCompare(false);
      }
    },
    []
  );

  const loadProfilesAndCompare = useCallback(
    async (refresh = false) => {
      try {
        const res = await api.listProfiles();
        setProfiles(res.profiles);
        setSelectedProfileIds((prev) => {
          const valid = prev.filter((id) => res.profiles.some((p) => p.id === id));
          if (valid.length > 0) return valid;
          return res.profiles.map((p) => p.id);
        });
        await loadCompare({ refresh });
      } catch (err) {
        setCompareError(err instanceof Error ? err.message : 'Failed to load profiles.');
        setLoadingCompare(false);
      }
    },
    [loadCompare]
  );

  useEffect(() => {
    void loadProfilesAndCompare(false);
    void loadRuns();
  }, [loadProfilesAndCompare, loadRuns]);

  // Subscribe to real-time SSE sync events
  useEffect(() => {
    return subscribeSyncEvents((event: SyncEvent) => {
      if (event.type === 'run_started' && event.run) {
        setRunningRuleIds((prev) => new Set(prev).add(event.ruleId));
        setLiveLogsByRun((prev) => ({ ...prev, [event.runId]: [] }));
        setLiveLogsBySlug((prev) => ({ ...prev, [event.repoSlug]: [] }));
        setRuns((prev) => [event.run!, ...prev.filter((r) => r.id !== event.run!.id)]);
      } else if (event.type === 'log' && event.message) {
        setLiveLogsByRun((prev) => ({
          ...prev,
          [event.runId]: [...(prev[event.runId] ?? []), event.message!],
        }));
        setLiveLogsBySlug((prev) => ({
          ...prev,
          [event.repoSlug]: [...(prev[event.repoSlug] ?? []), event.message!],
        }));
      } else if (event.type === 'run_finished' && event.run) {
        setRunningRuleIds((prev) => {
          const next = new Set(prev);
          next.delete(event.ruleId);
          return next;
        });
        setRuns((prev) => [event.run!, ...prev.filter((r) => r.id !== event.run!.id)]);
      }
    });
  }, []);

  const handleToggleProfileColumn = useCallback(
    (profileId: string) => {
      setSelectedProfileIds((prev) => {
        const exists = prev.includes(profileId);
        const next = exists
          ? prev.length > 1
            ? prev.filter((id) => id !== profileId)
            : prev
          : [...prev, profileId];
        void loadCompare({ profileIds: next });
        return next;
      });
    },
    [loadCompare]
  );

  const handleRefresh = useCallback(
    (includeRefs = false) => {
      void loadCompare({
        profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
        refresh: true,
        includeRefs,
      });
    },
    [loadCompare, selectedProfileIds]
  );

  const handleQuickToggleRule = useCallback(
    async (rule: SyncRule) => {
      await api.upsertRule({
        id: rule.id,
        repoSlug: rule.repoSlug,
        profileAId: rule.profileAId,
        profileBId: rule.profileBId,
        repoNameA: rule.repoNameA,
        repoNameB: rule.repoNameB,
        enabled: !rule.enabled,
        direction: rule.direction,
        branchScope: rule.branchScope,
        branches: rule.branches,
        syncTags: rule.syncTags,
        autoCreateMissing: rule.autoCreateMissing,
        targetVisibility: rule.targetVisibility,
        allowPublicMirror: rule.allowPublicMirror,
        forcePush: rule.forcePush,
        intervalMinutes: rule.intervalMinutes,
      });
      await loadCompare({
        profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
      });
    },
    [loadCompare, selectedProfileIds]
  );

  const handleRunRule = useCallback(
    async (ruleId: string, dryRun = false): Promise<SyncRun | null> => {
      setRunningRuleIds((prev) => new Set(prev).add(ruleId));
      try {
        const res = await api.runRule(ruleId, dryRun);
        await loadCompare({
          profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
        });
        await loadRuns();
        return res.run;
      } finally {
        setRunningRuleIds((prev) => {
          const next = new Set(prev);
          next.delete(ruleId);
          return next;
        });
      }
    },
    [loadCompare, loadRuns, selectedProfileIds]
  );

  const handleRunAll = useCallback(
    async (dryRun = false) => {
      setRunningAll(true);
      try {
        await api.runAll(dryRun);
        await loadCompare({
          profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
          refresh: true,
        });
        await loadRuns();
      } finally {
        setRunningAll(false);
      }
    },
    [loadCompare, loadRuns, selectedProfileIds]
  );

  const selectedRow: RepoComparisonRow | null = useMemo(() => {
    if (!selectedSlug || !compare) return null;
    return compare.rows.find((r) => r.slug === selectedSlug) ?? null;
  }, [compare, selectedSlug]);

  const latestRunForSelected = useMemo(() => {
    if (!selectedSlug) return null;
    return runs.find((r) => r.repoSlug === selectedSlug) ?? null;
  }, [runs, selectedSlug]);

  const issueCount = (compare?.summary.missingSome ?? 0) + (compare?.summary.diverged ?? 0);
  const enabledRulesCount = compare?.summary.enabledRules ?? 0;

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: 'var(--bg)' }}>
      <Sidebar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab === 'activity') void loadRuns();
        }}
        profiles={profiles}
        issueCount={issueCount}
        enabledRulesCount={enabledRulesCount}
        runningCount={runningRuleIds.size}
        runningAll={runningAll}
        onRunAll={() => void handleRunAll(false)}
        onAddProfile={() => {
          setPresetProvider(undefined);
          setActiveTab('profiles');
        }}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
      />

      <main className="flex-1 min-w-0 h-full overflow-hidden relative">
        {activeTab === 'compare' && (
          <CompareView
            profiles={profiles}
            compare={compare}
            loading={loadingCompare}
            refreshing={refreshingCompare}
            error={compareError}
            selectedProfileIds={selectedProfileIds}
            onToggleProfileColumn={handleToggleProfileColumn}
            onRefresh={handleRefresh}
            onSelectRepo={(row) => setSelectedSlug(row.slug)}
            onQuickToggleRule={handleQuickToggleRule}
            onRunRule={async (ruleId, dryRun) => {
              await handleRunRule(ruleId, dryRun);
            }}
            onRunAll={handleRunAll}
            runningRuleIds={runningRuleIds}
            runningAll={runningAll}
            onNavigateProfiles={(provider) => {
              setPresetProvider(provider);
              setActiveTab('profiles');
            }}
          />
        )}

        {activeTab === 'profiles' && (
          <ProfilesView
            profiles={profiles}
            initialProvider={presetProvider}
            onProfilesChanged={async () => {
              await loadProfilesAndCompare(true);
            }}
            onNavigateCompare={() => setActiveTab('compare')}
          />
        )}

        {activeTab === 'activity' && (
          <ActivityView
            runs={runs}
            profiles={profiles}
            loading={loadingRuns}
            onRefresh={() => void loadRuns()}
            liveLogsByRun={liveLogsByRun}
          />
        )}

        {selectedRow && (
          <RepoDetailDrawer
            row={selectedRow}
            profiles={profiles}
            onClose={() => setSelectedSlug(null)}
            onRuleSaved={async () => {
              await loadCompare({
                profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
              });
            }}
            onRunRule={handleRunRule}
            runningRuleIds={runningRuleIds}
            liveLogs={liveLogsBySlug[selectedRow.slug] ?? []}
            latestRun={latestRunForSelected}
          />
        )}
      </main>
    </div>
  );
}

export default App;
