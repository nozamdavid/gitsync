export type ProviderType = 'github' | 'tangled' | 'gitea' | 'gitlab';

export type TransportMode = 'https' | 'ssh';

export interface AuthUser {
  id: string;
  did: string;
  handle: string;
  displayName?: string;
  avatarUrl?: string;
  pdsUrl?: string;
  isAdmin: boolean;
  authMethod: 'atproto_oauth' | 'atproto_password';
  createdAt: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  user: AuthUser | null;
  oauthMode: 'native' | 'web';
  oauthCallbackUrl: string;
}

export interface Profile {
  id: string;
  name: string;
  provider: ProviderType;
  /** Username or ATProto handle (e.g. "octocat" or "alice.bsky.social") */
  username: string;
  /** Optional DID for ATProto / Tangled profiles */
  did?: string;
  /** Optional custom API/instance base URL (e.g. GitHub Enterprise, self-hosted Forgejo/GitLab, or ATProto PDS) */
  baseUrl?: string;
  /** Default Knot URL for Tangled profiles (e.g. "https://knot1.tangled.sh") */
  knotUrl?: string;
  /** Preferred git push/fetch transport */
  transport: TransportMode;
  /** Optional path to SSH private key on this machine (used when transport === 'ssh') */
  sshKeyPath?: string;
  /** Whether credentials (token / app password) are stored encrypted on disk */
  hasCredentials: boolean;
  /** Whether profile is read-only (public handle inspection without credentials) */
  readOnly: boolean;
  avatarUrl?: string;
  lastVerifiedAt?: string;
  lastSyncedAt?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileCredentials {
  /** GitHub / Gitea / GitLab PAT or OAuth token, OR Tangled ATProto App Password */
  token?: string;
  /** Cached ATProto session tokens (for Tangled) */
  accessJwt?: string;
  refreshJwt?: string;
  pdsUrl?: string;
  did?: string;
  /** Dynamic session source ('tg-cli' via local `tg`, or 'atproto-oauth' via server OAuth store) */
  authSource?: 'tg-cli' | 'atproto-oauth';
  /** Account handle or DID passed to `tg --account` when authSource === 'tg-cli' */
  tgAccount?: string;
}

export interface CreateProfileInput {
  name: string;
  provider: ProviderType;
  username?: string;
  baseUrl?: string;
  knotUrl?: string;
  transport?: TransportMode;
  sshKeyPath?: string;
  token?: string;
  readOnly?: boolean;
}

export interface UpdateProfileInput {
  name?: string;
  username?: string;
  baseUrl?: string;
  knotUrl?: string;
  transport?: TransportMode;
  sshKeyPath?: string;
  token?: string;
  readOnly?: boolean;
}

export interface BranchRef {
  name: string;
  sha: string;
}

export interface RemoteRepo {
  /** Provider-specific stable identifier (e.g. GitHub numeric id or Tangled repoDid) */
  remoteId: string;
  profileId: string;
  provider: ProviderType;
  /** Normalized repository name / slug */
  name: string;
  /** Full owner/name path */
  fullName: string;
  description: string;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  defaultBranch: string;
  cloneUrlHttps: string;
  cloneUrlSsh: string;
  webUrl: string;
  updatedAt?: string;
  /** Branch refs if loaded */
  branches?: BranchRef[];
  /** Tag refs if loaded */
  tags?: BranchRef[];
  /** Extra provider metadata (e.g. Tangled knotUrl, knotDid, repoDid) */
  meta?: Record<string, string>;
}

export type SyncDirection = 'a_to_b' | 'b_to_a' | 'bidirectional';

export type BranchScope = 'all' | 'main_only' | 'selected';

export type TargetVisibility = 'match_source' | 'public' | 'private';

export interface SyncRule {
  id: string;
  /** Canonical repo slug (lowercase) */
  repoSlug: string;
  profileAId: string;
  profileBId: string;
  /** Optional per-side repository name overrides if names differ between servers */
  repoNameA?: string;
  repoNameB?: string;
  enabled: boolean;
  direction: SyncDirection;
  branchScope: BranchScope;
  /** Used when branchScope === 'selected', or as explicit branch override for 'main_only' */
  branches: string[];
  syncTags: boolean;
  autoCreateMissing: boolean;
  targetVisibility: TargetVisibility;
  /** Explicit acknowledgement when syncing a private repo to a public-only host like Tangled */
  allowPublicMirror: boolean;
  /** Only valid for one-way directions ('a_to_b' or 'b_to_a') */
  forcePush: boolean;
  /** One-way only: delete branches on target that no longer exist on source (never deletes default branch) */
  pruneDeletedBranches: boolean;
  /** One-way only: align target's default branch with source when supported */
  syncDefaultBranch: boolean;
  /** Auto-sync interval in minutes (0 = manual only) */
  intervalMinutes: number;
  lastRunAt?: string;
  lastStatus?: SyncRunStatus;
  lastMessage?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertSyncRuleInput {
  id?: string;
  repoSlug: string;
  profileAId: string;
  profileBId: string;
  repoNameA?: string;
  repoNameB?: string;
  enabled: boolean;
  direction: SyncDirection;
  branchScope: BranchScope;
  branches?: string[];
  syncTags?: boolean;
  autoCreateMissing?: boolean;
  targetVisibility?: TargetVisibility;
  allowPublicMirror?: boolean;
  forcePush?: boolean;
  pruneDeletedBranches?: boolean;
  syncDefaultBranch?: boolean;
  intervalMinutes?: number;
}

export interface BatchSyncRuleInput {
  repoSlugs: string[];
  profileAId: string;
  profileBId: string;
  enabled: boolean;
  direction: SyncDirection;
  branchScope: BranchScope;
  branches?: string[];
  syncTags?: boolean;
  autoCreateMissing?: boolean;
  targetVisibility?: TargetVisibility;
  allowPublicMirror?: boolean;
  forcePush?: boolean;
  pruneDeletedBranches?: boolean;
  syncDefaultBranch?: boolean;
  intervalMinutes?: number;
}

export type RepoDiffStatus =
  | 'synced'
  | 'missing_some'
  | 'diverged'
  | 'unknown_refs'
  | 'single_profile';

export interface BranchDiffEntry {
  branch: string;
  /** Map of profileId -> commit SHA (or null if missing on that profile) */
  shas: Record<string, string | null>;
  status: 'synced' | 'missing_some' | 'diverged';
}

export interface RepoComparisonRow {
  slug: string;
  displayName: string;
  description: string;
  /** Map of profileId -> RemoteRepo | null */
  presence: Record<string, RemoteRepo | null>;
  presentCount: number;
  missingProfileIds: string[];
  hasMissing: boolean;
  hasDiverged: boolean;
  divergedBranchCount: number;
  diffStatus: RepoDiffStatus;
  /** Summary of branch differences if refs were fetched */
  branchDiffs: BranchDiffEntry[];
  /** True if any side is private and another side is a public-only provider (e.g. Tangled) */
  hasPrivacyWarning: boolean;
  /** Configured sync rules covering this repo */
  rules: SyncRule[];
}

export interface CompareResponse {
  profiles: Profile[];
  rows: RepoComparisonRow[];
  summary: {
    total: number;
    missingSome: number;
    diverged: number;
    synced: number;
    enabledRules: number;
  };
  fetchedAt: string;
  errors: Array<{ profileId: string; profileName: string; message: string }>;
}

export type SyncRunStatus = 'running' | 'success' | 'partial' | 'conflict' | 'error';

export type SyncTrigger = 'manual' | 'scheduler' | 'webhook';

export interface SyncRefChange {
  ref: string;
  action:
    | 'pushed'
    | 'created'
    | 'fast_forwarded'
    | 'deleted'
    | 'up_to_date'
    | 'conflict'
    | 'skipped'
    | 'error';
  fromProfileId: string;
  toProfileId: string;
  oldSha?: string;
  newSha?: string;
  detail?: string;
}

export interface SyncRun {
  id: string;
  ruleId: string;
  repoSlug: string;
  profileAId: string;
  profileBId: string;
  direction: SyncDirection;
  branchScope: BranchScope;
  dryRun: boolean;
  trigger?: SyncTrigger;
  status: SyncRunStatus;
  summary: string;
  changes: SyncRefChange[];
  logs: string[];
  startedAt: string;
  finishedAt?: string;
}

export interface UpcomingRun {
  kind: 'rule_sync' | 'drift_check';
  id: string;
  label: string;
  repoSlug?: string;
  profileAId?: string;
  profileBId?: string;
  direction?: SyncDirection;
  branchScope?: BranchScope;
  intervalMinutes: number;
  lastRunAt?: string;
  nextRunAt: string;
  dueNow: boolean;
}

export interface SyncEvent {
  type: 'run_started' | 'log' | 'run_finished';
  userId?: string;
  runId: string;
  ruleId: string;
  repoSlug: string;
  timestamp: string;
  message?: string;
  run?: SyncRun;
}

export interface GhCliStatus {
  available: boolean;
  authenticated: boolean;
  username?: string;
  host?: string;
}

export interface TgCliAccount {
  did: string;
  handle: string;
  active: boolean;
  method?: string;
}

export interface TgCliStatus {
  available: boolean;
  authenticated: boolean;
  handle?: string;
  did?: string;
  accounts: TgCliAccount[];
}

export interface GitHubDeviceFlowStart {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface GitHubDeviceFlowPoll {
  status: 'pending' | 'slow_down' | 'complete' | 'expired' | 'error';
  token?: string;
  username?: string;
  error?: string;
}

export interface TangledKnotInfo {
  knotUrl: string;
  did: string;
  version: string;
  capabilities: string[];
}

export interface TelegramConfig {
  enabled: boolean;
  hasBotToken: boolean;
  chatId: string;
  messageThreadId?: string;
  notifyOnDrift: boolean;
  notifyOnConflict: boolean;
  notifyOnError: boolean;
  notifyOnSuccess: boolean;
  notifyOnResolved: boolean;
  driftCheckIntervalMinutes: number;
  cooldownMinutes: number;
  lastDriftCheckAt?: string;
  lastNotificationAt?: string;
  lastError?: string;
}

export interface TelegramConfigInput {
  enabled?: boolean;
  botToken?: string;
  chatId?: string;
  messageThreadId?: string;
  notifyOnDrift?: boolean;
  notifyOnConflict?: boolean;
  notifyOnError?: boolean;
  notifyOnSuccess?: boolean;
  notifyOnResolved?: boolean;
  driftCheckIntervalMinutes?: number;
  cooldownMinutes?: number;
}

export interface TelegramDetectedChat {
  chatId: string;
  type: string;
  title: string;
  username?: string;
  messageThreadId?: string;
}

export type NotificationKind = 'drift' | 'conflict' | 'error' | 'success' | 'resolved' | 'test';

export interface NotificationRecord {
  id: string;
  channel: 'telegram';
  kind: NotificationKind;
  repoSlug?: string;
  fingerprint?: string;
  message: string;
  status: 'sent' | 'failed' | 'suppressed';
  error?: string;
  createdAt: string;
}

export interface DriftItem {
  repoSlug: string;
  ruleId?: string;
  kind: 'diverged' | 'missing';
  detail: string;
  fingerprint: string;
}

export interface DriftCheckResult {
  checkedAt: string;
  drifted: DriftItem[];
  resolvedSlugs: string[];
  notificationsSent: number;
  notificationsSuppressed: number;
  errors: string[];
}

export interface WebhookConfig {
  enabled: boolean;
  hasSecret: boolean;
  lastTriggeredAt?: string;
  lastRepoSlug?: string;
}

export interface WebhookConfigInput {
  enabled?: boolean;
  secret?: string;
  rotateSecret?: boolean;
}

