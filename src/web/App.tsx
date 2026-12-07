import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthStatusResponse,
  CompareResponse,
  Profile,
  ProviderType,
  RepoComparisonRow,
  SyncEvent,
  SyncRule,
  SyncRun,
  UpcomingRun,
} from '../shared/types';
import { api, AuthRequiredError, subscribeSyncEvents } from './lib/api';
import { ActivityView } from './components/ActivityView';
import { CompareView } from './components/CompareView';
import { LoginView } from './components/LoginView';
import { ProfilesView } from './components/ProfilesView';
import { RepoDetailDrawer } from './components/RepoDetailDrawer';
import { SettingsView } from './components/SettingsView';
import { Sidebar, type NavTab } from './components/Sidebar';

function readInitialDark(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('theme') === 'dark') return true;
  if (params.get('theme') === 'light') return false;
  const saved = window.localStorage.getItem('gitsync-theme');
  if (saved === 'dark') return true;
  if (saved === 'light') return false;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
}

const VALID_TABS: NavTab[] = ['compare', 'profiles', 'activity', 'settings'];

function readHashTab(): NavTab {
  if (typeof window === 'undefined') return 'compare';
  const hash = window.location.hash.replace(/^#\/?/, '') as NavTab;
  return VALID_TABS.includes(hash) ? hash : 'compare';
}

function readAuthErrorParam(): string | null {
  if (typeof window === 'undefined') return null;
  const params = new URLSearchParams(window.location.search);
  const err = params.get('auth_error');
  if (err) {
    params.delete('auth_error');
    const qs = params.toString();
    const nextUrl = `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', nextUrl);
  }
  return err;
}

export function App() {
  const [dark, setDark] = useState<boolean>(readInitialDark);
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [checkingAuth, setCheckingAuth] = useState<boolean>(true);
  const [authError, setAuthError] = useState<string | null>(() => readAuthErrorParam());

  const [activeTab, setActiveTabState] = useState<NavTab>(readHashTab);
  const setActiveTab = useCallback((tab: NavTab) => {
    setActiveTabState(tab);
    if (typeof window !== 'undefined' && window.location.hash !== `#${tab}`) {
      window.history.replaceState(null, '', `#${tab}`);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => setActiveTabState(readHashTab());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  const [presetProvider, setPresetProvider] = useState<ProviderType | undefined>(undefined);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedProfileIds, setSelectedProfileIds] = useState<string[]>([]);
  const knownProfileIdsRef = useRef<Set<string>>(new Set());
  const selectedProfileIdsRef = useRef<string[]>([]);
  selectedProfileIdsRef.current = selectedProfileIds;
  const [compare, setCompare] = useState<CompareResponse | null>(null);
  const [loadingCompare, setLoadingCompare] = useState<boolean>(true);
  const [refreshingCompare, setRefreshingCompare] = useState<boolean>(false);
  const [compareError, setCompareError] = useState<string | null>(null);

  const [selectedSlug, setSelectedSlug] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('repo')?.trim().toLowerCase() || null;
  });
  const [runs, setRuns] = useState<SyncRun[]>([]);
  const [upcomingRuns, setUpcomingRuns] = useState<UpcomingRun[]>([]);
  const [loadingRuns, setLoadingRuns] = useState<boolean>(false);
  const [runningRuleIds, setRunningRuleIds] = useState<Set<string>>(() => new Set());
  const [runningAll, setRunningAll] = useState<boolean>(false);
  const [liveLogsByRun, setLiveLogsByRun] = useState<Record<string, string[]>>({});
  const [liveLogsBySlug, setLiveLogsBySlug] = useState<Record<string, string[]>>({});
  const [telegramEnabled, setTelegramEnabled] = useState<boolean>(false);

  const currentUser = authStatus?.authenticated ? authStatus.user : null;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    window.localStorage.setItem('gitsync-theme', dark ? 'dark' : 'light');
  }, [dark]);

  const handleAuthExpired = useCallback(() => {
    setAuthStatus((prev) => ({
      authenticated: false,
      user: null,
      oauthMode: prev?.oauthMode ?? 'native',
      oauthCallbackUrl: prev?.oauthCallbackUrl ?? 'http://127.0.0.1:4170/api/auth/atproto/callback',
    }));
  }, []);

  // Check current session on startup
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api.authMe();
        if (!cancelled) setAuthStatus(res);
      } catch {
        if (!cancelled) {
          setAuthStatus({
            authenticated: false,
            user: null,
            oauthMode: 'native',
            oauthCallbackUrl: 'http://127.0.0.1:4170/api/auth/atproto/callback',
          });
        }
      } finally {
        if (!cancelled) setCheckingAuth(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    knownProfileIdsRef.current = new Set();
    selectedProfileIdsRef.current = [];
    setProfiles([]);
    setSelectedProfileIds([]);
    setCompare(null);
    setRuns([]);
    setUpcomingRuns([]);
    setSelectedSlug(null);
    setTelegramEnabled(false);
    handleAuthExpired();
  }, [handleAuthExpired]);

  const loadTelegramStatus = useCallback(async () => {
    try {
      const res = await api.getTelegramConfig();
      setTelegramEnabled(res.config.enabled && res.config.hasBotToken && Boolean(res.config.chatId));
    } catch (err) {
      if (err instanceof AuthRequiredError) handleAuthExpired();
    }
  }, [handleAuthExpired]);

  const loadRuns = useCallback(async () => {
    setLoadingRuns(true);
    try {
      const [runsRes, upcomingRes] = await Promise.all([
        api.listRuns(60),
        api.listUpcomingRuns(),
      ]);
      setRuns(runsRes.runs);
      setUpcomingRuns(upcomingRes.upcoming);
    } catch (err) {
      if (err instanceof AuthRequiredError) handleAuthExpired();
    } finally {
      setLoadingRuns(false);
    }
  }, [handleAuthExpired]);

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
        if (err instanceof AuthRequiredError) {
          handleAuthExpired();
          return;
        }
        setCompareError(err instanceof Error ? err.message : 'Failed to load repository comparison.');
      } finally {
        setLoadingCompare(false);
        setRefreshingCompare(false);
      }
    },
    [handleAuthExpired]
  );

  const loadProfilesAndCompare = useCallback(
    async (refresh = false) => {
      try {
        const res = await api.listProfiles();
        setProfiles(res.profiles);

        const prevKnown = knownProfileIdsRef.current;
        const currentSelected = selectedProfileIdsRef.current;
        const allIds = res.profiles.map((p) => p.id);
        const retained = currentSelected.filter((id) => allIds.includes(id));
        const newlyAdded = allIds.filter((id) => !prevKnown.has(id));
        const nextSelected =
          retained.length > 0
            ? Array.from(new Set([...retained, ...newlyAdded]))
            : allIds;

        knownProfileIdsRef.current = new Set(allIds);
        selectedProfileIdsRef.current = nextSelected;
        setSelectedProfileIds(nextSelected);

        await loadCompare({
          profileIds: nextSelected.length > 0 ? nextSelected : undefined,
          refresh,
        });
      } catch (err) {
        if (err instanceof AuthRequiredError) {
          handleAuthExpired();
          return;
        }
        setCompareError(err instanceof Error ? err.message : 'Failed to load profiles.');
        setLoadingCompare(false);
      }
    },
    [handleAuthExpired, loadCompare]
  );

  useEffect(() => {
    if (!currentUser) return;
    void loadProfilesAndCompare(false);
    void loadRuns();
    void loadTelegramStatus();
  }, [currentUser, loadProfilesAndCompare, loadRuns, loadTelegramStatus]);

  // Subscribe to real-time SSE sync events once authenticated
  useEffect(() => {
    if (!currentUser) return;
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
  }, [currentUser]);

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
      void loadRuns();
    },
    [loadCompare, loadRuns, selectedProfileIds]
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
        pruneDeletedBranches: rule.pruneDeletedBranches,
        syncDefaultBranch: rule.syncDefaultBranch,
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

  const issueCount = useMemo(() => {
    if (!compare) return 0;
    return compare.rows.filter((r) => r.hasMissing || r.hasDiverged).length;
  }, [compare]);

  const enabledRulesCount = compare?.summary.enabledRules ?? 0;

  if (checkingAuth) {
    return (
      <div
        className="flex h-full w-full items-center justify-center text-[13px]"
        style={{ background: 'var(--bg)', color: 'var(--fg-muted)' }}
      >
        Checking session…
      </div>
    );
  }

  if (!currentUser) {
    return (
      <LoginView
        oauthMode={authStatus?.oauthMode ?? 'native'}
        oauthCallbackUrl={
          authStatus?.oauthCallbackUrl ?? 'http://127.0.0.1:4170/api/auth/atproto/callback'
        }
        initialError={authError}
        dark={dark}
        onToggleTheme={() => setDark((d) => !d)}
        onAuthenticated={(status) => {
          setAuthError(null);
          setAuthStatus(status);
        }}
      />
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden" style={{ background: 'var(--bg)' }}>
      <Sidebar
        user={currentUser}
        onLogout={() => void handleLogout()}
        activeTab={activeTab}
        onSelectTab={(tab) => {
          setActiveTab(tab);
          if (tab === 'activity') void loadRuns();
          if (tab === 'settings') void loadTelegramStatus();
        }}
        profiles={profiles}
        issueCount={issueCount}
        enabledRulesCount={enabledRulesCount}
        runningCount={runningRuleIds.size}
        telegramEnabled={telegramEnabled}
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
            onReloadCached={() => {
              void loadCompare({
                profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
              });
              void loadRuns();
            }}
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
            user={currentUser}
            profiles={profiles}
            initialProvider={presetProvider}
            onProfilesChanged={async () => {
              await loadProfilesAndCompare(false);
            }}
            onNavigateCompare={() => setActiveTab('compare')}
          />
        )}

        {activeTab === 'activity' && (
          <ActivityView
            runs={runs}
            upcoming={upcomingRuns}
            profiles={profiles}
            loading={loadingRuns}
            runningRuleIds={runningRuleIds}
            onRefresh={() => void loadRuns()}
            onRunRule={async (ruleId) => {
              await handleRunRule(ruleId, false);
            }}
            onRunDriftCheck={async () => {
              await api.runDriftCheck(true);
              await loadRuns();
            }}
            liveLogsByRun={liveLogsByRun}
          />
        )}

        {activeTab === 'settings' && (
          <SettingsView
            user={currentUser}
            onConfigChanged={() => {
              void loadTelegramStatus();
              void loadRuns();
            }}
            onRulesImported={async () => {
              await loadCompare({
                profileIds: selectedProfileIds.length > 0 ? selectedProfileIds : undefined,
              });
              await loadRuns();
            }}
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
              await loadRuns();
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
