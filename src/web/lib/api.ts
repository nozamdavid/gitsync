import type {
  AuthStatusResponse,
  BatchSyncRuleInput,
  BranchDiffEntry,
  CompareResponse,
  CreateProfileInput,
  DriftCheckResult,
  GhCliStatus,
  GitHubDeviceFlowPoll,
  GitHubDeviceFlowStart,
  NotificationRecord,
  Profile,
  RemoteRepo,
  SyncEvent,
  SyncRule,
  SyncRun,
  SyncRunStatus,
  SyncTrigger,
  TangledKnotInfo,
  TelegramConfig,
  TelegramConfigInput,
  TelegramDetectedChat,
  TgCliStatus,
  UpcomingRun,
  UpdateProfileInput,
  UpsertSyncRuleInput,
  WebhookConfig,
  WebhookConfigInput,
} from '../../shared/types';

export class AuthRequiredError extends Error {
  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    credentials: 'same-origin',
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
    if (res.status === 401) {
      throw new AuthRequiredError(errMsg);
    }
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
  // Authentication (ATProto)
  authMe: () => request<AuthStatusResponse>('/api/auth/me'),
  startAtprotoOAuth: (handle: string) =>
    request<{ url: string; oauthMode: 'native' | 'web'; callbackUrl: string }>(
      '/api/auth/atproto/start',
      {
        method: 'POST',
        body: JSON.stringify({ handle }),
      }
    ),
  loginAtprotoPassword: (handle: string, password: string, pdsUrl?: string) =>
    request<AuthStatusResponse>('/api/auth/atproto/password', {
      method: 'POST',
      body: JSON.stringify({ handle, password, ...(pdsUrl ? { pdsUrl } : {}) }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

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
  detectTgCli: () => request<TgCliStatus>('/api/auth/tangled/tg-cli'),
  importTgCli: (input?: {
    account?: string;
    name?: string;
    knotUrl?: string;
    transport?: 'https' | 'ssh';
    sshKeyPath?: string;
  }) =>
    request<{ profile: Profile }>('/api/auth/tangled/tg-cli/import', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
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
  batchRules: (input: BatchSyncRuleInput) =>
    request<{ rules: SyncRule[]; count: number }>('/api/rules/batch', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  exportRules: () =>
    request<{ version: number; exportedAt: string; rules: unknown[] }>('/api/rules/export'),
  importRules: (payload: { rules: unknown[] }) =>
    request<{ imported: number; skipped: string[] }>('/api/rules/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteRule: (id: string) =>
    request<{ deleted: boolean }>(`/api/rules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // Notifications (Telegram & Drift Monitor)
  getTelegramConfig: () => request<{ config: TelegramConfig }>('/api/notifications/telegram'),
  updateTelegramConfig: (input: TelegramConfigInput) =>
    request<{ config: TelegramConfig }>('/api/notifications/telegram', {
      method: 'PUT',
      body: JSON.stringify(input),
    }),
  detectTelegramChats: (botToken?: string) =>
    request<{ chats: TelegramDetectedChat[] }>('/api/notifications/telegram/detect-chat', {
      method: 'POST',
      body: JSON.stringify({ botToken }),
    }),
  sendTestTelegram: (input?: { botToken?: string; chatId?: string; messageThreadId?: string }) =>
    request<{ ok: boolean; record: NotificationRecord; config: TelegramConfig }>(
      '/api/notifications/telegram/test',
      {
        method: 'POST',
        body: JSON.stringify(input ?? {}),
      }
    ),
  runDriftCheck: (refresh = true) =>
    request<DriftCheckResult>('/api/notifications/drift-check', {
      method: 'POST',
      body: JSON.stringify({ refresh }),
    }),
  listNotificationLog: (limit = 40) =>
    request<{ notifications: NotificationRecord[] }>(`/api/notifications/log?limit=${limit}`),

  // Incoming Webhooks
  getWebhookConfig: () => request<{ config: WebhookConfig }>('/api/webhooks/config'),
  updateWebhookConfig: (input: WebhookConfigInput) =>
    request<{ config: WebhookConfig; generatedSecret?: string }>('/api/webhooks/config', {
      method: 'PUT',
      body: JSON.stringify(input),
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
  listUpcomingRuns: () => request<{ upcoming: UpcomingRun[]; now: string }>('/api/sync/upcoming'),
  listRuns: (
    limitOrOptions:
      | number
      | {
          limit?: number;
          offset?: number;
          repoSlug?: string;
          status?: SyncRunStatus;
          trigger?: SyncTrigger;
          perRepo?: number;
        } = 50,
    repoSlug?: string
  ) => {
    const opts =
      typeof limitOrOptions === 'number'
        ? { limit: limitOrOptions, repoSlug }
        : limitOrOptions;
    const params = new URLSearchParams();
    if (opts.limit !== undefined) params.set('limit', String(opts.limit));
    if (opts.offset !== undefined && opts.offset > 0) params.set('offset', String(opts.offset));
    if (opts.perRepo !== undefined && opts.perRepo > 0) params.set('perRepo', String(opts.perRepo));
    if (opts.repoSlug) params.set('repoSlug', opts.repoSlug);
    if (opts.status) params.set('status', opts.status);
    if (opts.trigger) params.set('trigger', opts.trigger);
    return request<{ runs: SyncRun[]; total: number; totalAll: number; hasMore: boolean }>(
      `/api/sync/runs?${params.toString()}`
    );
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
