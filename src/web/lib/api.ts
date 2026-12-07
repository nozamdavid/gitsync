import type {
  BranchDiffEntry,
  CompareResponse,
  CreateProfileInput,
  GhCliStatus,
  GitHubDeviceFlowPoll,
  GitHubDeviceFlowStart,
  Profile,
  RemoteRepo,
  SyncEvent,
  SyncRule,
  SyncRun,
  TangledKnotInfo,
  UpdateProfileInput,
  UpsertSyncRuleInput,
} from '../../shared/types';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let data: unknown = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text };
    }
  }

  if (!res.ok) {
    const errMsg =
      typeof data === 'object' && data && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (HTTP ${res.status})`;
    throw new Error(errMsg);
  }

  return data as T;
}

export interface LocalSshKeyInfo {
  name: string;
  publicKeyPath: string;
  privateKeyPath?: string;
  publicKey: string;
}

export interface TangledSshKeyRecord {
  rkey: string;
  name: string;
  publicKey: string;
  createdAt: string;
}

export const api = {
  // Profiles
  listProfiles: () => request<{ profiles: Profile[] }>('/api/profiles'),
  createProfile: (input: CreateProfileInput & { skipVerify?: boolean }) =>
    request<{ profile: Profile }>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProfile: (id: string, input: UpdateProfileInput) =>
    request<{ profile: Profile }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteProfile: (id: string) =>
    request<{ deleted: boolean }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  verifyProfile: (id: string) =>
    request<{ valid: boolean; profile: Profile; error?: string }>(
      `/api/profiles/${encodeURIComponent(id)}/verify`,
      { method: 'POST' }
    ),

  // GitHub auth helpers
  detectGhCli: () => request<GhCliStatus>('/api/auth/github/gh-cli'),
  importGhCli: (input?: { name?: string; transport?: 'https' | 'ssh'; sshKeyPath?: string }) =>
    request<{ profile: Profile }>('/api/auth/github/gh-cli/import', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
  startGitHubDeviceFlow: (clientId?: string) =>
    request<GitHubDeviceFlowStart>('/api/auth/github/device/start', {
      method: 'POST',
      body: JSON.stringify({ clientId }),
    }),
  pollGitHubDeviceFlow: (clientId: string | undefined, deviceCode: string) =>
    request<GitHubDeviceFlowPoll>('/api/auth/github/device/poll', {
      method: 'POST',
      body: JSON.stringify({ clientId, deviceCode }),
    }),

  // Tangled helpers
  probeTangledKnot: (knotUrl: string) =>
    request<TangledKnotInfo>('/api/auth/tangled/probe-knot', {
      method: 'POST',
      body: JSON.stringify({ knotUrl }),
    }),
  listTangledSshKeys: (profileId: string) =>
    request<{ keys: TangledSshKeyRecord[] }>(
      `/api/profiles/${encodeURIComponent(profileId)}/tangled/ssh-keys`
    ),
  registerTangledSshKey: (profileId: string, name: string, publicKey: string) =>
    request<{ uri: string }>(`/api/profiles/${encodeURIComponent(profileId)}/tangled/ssh-keys`, {
      method: 'POST',
      body: JSON.stringify({ name, publicKey }),
    }),
  listLocalSshKeys: () => request<{ keys: LocalSshKeyInfo[] }>('/api/system/ssh-keys'),

  // Compare
  compare: (options?: { profileIds?: string[]; refresh?: boolean; includeRefs?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.profileIds && options.profileIds.length > 0) {
      params.set('profileIds', options.profileIds.join(','));
    }
    if (options?.refresh) params.set('refresh', '1');
    if (options?.includeRefs) params.set('includeRefs', '1');
    const qs = params.toString();
    return request<CompareResponse>(`/api/compare${qs ? `?${qs}` : ''}`);
  },
  getRepoBranchDiffs: (slug: string) =>
    request<{
      slug: string;
      presence: Record<string, RemoteRepo | null>;
      branchDiffs: BranchDiffEntry[];
      errors: Array<{ profileId: string; message: string }>;
    }>(`/api/compare/${encodeURIComponent(slug)}/branches`),

  // Rules
  listRules: () => request<{ rules: SyncRule[] }>('/api/rules'),
  upsertRule: (input: UpsertSyncRuleInput) =>
    request<{ rule: SyncRule }>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deleteRule: (id: string) =>
    request<{ deleted: boolean }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Sync execution & runs
  runRule: (ruleId: string, dryRun = false) =>
    request<{ run: SyncRun }>(`/api/sync/rules/${encodeURIComponent(ruleId)}`, {
      method: 'POST',
      body: JSON.stringify({ dryRun }),
    }),
  runAll: (dryRun = false) =>
    request<{ runs: SyncRun[]; count: number }>('/api/sync/all', {
      method: 'POST',
      body: JSON.stringify({ dryRun }),
    }),
  listRuns: (limit = 50, repoSlug?: string) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (repoSlug) params.set('repoSlug', repoSlug);
    return request<{ runs: SyncRun[] }>(`/api/sync/runs?${params.toString()}`);
  },
};

export function subscribeSyncEvents(onEvent: (event: SyncEvent) => void): () => void {
  const source = new EventSource('/api/sync/events');

  const handle = (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data) as SyncEvent;
      onEvent(parsed);
    } catch {
      // ignore malformed keepalive
    }
  };

  source.addEventListener('run_started', handle);
  source.addEventListener('log', handle);
  source.addEventListener('run_finished', handle);

  return () => {
    source.close();
  };
}
