import type {
  BranchRef,
  Profile,
  ProfileCredentials,
  RemoteRepo,
} from '../../shared/types.js';

export interface VerifyAuthResult {
  valid: boolean;
  username: string;
  did?: string;
  avatarUrl?: string;
  pdsUrl?: string;
  updatedCredentials?: Partial<ProfileCredentials>;
  error?: string;
}

export interface CreateRepoOptions {
  name: string;
  description?: string;
  isPrivate?: boolean;
  defaultBranch?: string;
}

export interface GitTransportAuth {
  /** Remote URL to pass to git fetch/push */
  remoteUrl: string;
  /** Extra HTTP headers to pass via `git -c http.extraHeader=...` (e.g. Tangled service-auth Bearer token) */
  httpHeaders?: Record<string, string>;
  /** Basic auth credentials (passed via GIT_ASKPASS, never embedded in URLs or logs) */
  basicAuth?: {
    username: string;
    password: string;
  };
  /** Optional SSH private key path for GIT_SSH_COMMAND */
  sshKeyPath?: string;
  /** Strings to redact from any captured git stdout/stderr logs */
  secretsToRedact: string[];
}

export interface GitProvider {
  readonly supportsPrivateRepos: boolean;

  /** Verify credentials (or public handle if readOnly) and normalize identity metadata */
  verifyAuth(
    profile: Pick<Profile, 'username' | 'baseUrl' | 'knotUrl' | 'readOnly' | 'did'>,
    credentials: ProfileCredentials
  ): Promise<VerifyAuthResult>;

  /** List repositories belonging to this profile */
  listRepos(
    profile: Profile,
    credentials: ProfileCredentials,
    options?: { includeRefs?: boolean }
  ): Promise<{ repos: RemoteRepo[]; updatedCredentials?: Partial<ProfileCredentials> }>;

  /** Fetch branch & tag refs for a single repository */
  getRepoRefs(
    profile: Profile,
    credentials: ProfileCredentials,
    repo: RemoteRepo
  ): Promise<{ branches: BranchRef[]; tags: BranchRef[]; defaultBranch?: string }>;

  /** Create a new repository on this server */
  createRepo(
    profile: Profile,
    credentials: ProfileCredentials,
    options: CreateRepoOptions
  ): Promise<{ repo: RemoteRepo; updatedCredentials?: Partial<ProfileCredentials> }>;

  /** Optional: update a repository's default branch on the remote server */
  setDefaultBranch?(
    profile: Profile,
    credentials: ProfileCredentials,
    repo: RemoteRepo,
    branch: string
  ): Promise<{ updatedCredentials?: Partial<ProfileCredentials> }>;

  /** Build git CLI transport authentication for fetching or pushing to a repo */
  getGitTransportAuth(
    profile: Profile,
    credentials: ProfileCredentials,
    repo: RemoteRepo,
    operation: 'fetch' | 'push'
  ): Promise<{ auth: GitTransportAuth; updatedCredentials?: Partial<ProfileCredentials> }>;
}
