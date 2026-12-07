import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  GhCliStatus,
  GitHubDeviceFlowPoll,
  GitHubDeviceFlowStart,
  Profile,
  ProfileCredentials,
  RemoteRepo,
} from '../../shared/types.js';
import type {
  CreateRepoOptions,
  GitProvider,
  GitTransportAuth,
  VerifyAuthResult,
} from './types.js';
import type { BranchRef } from '../../shared/types.js';

const execFileAsync = promisify(execFile);

const DEFAULT_API_BASE = 'https://api.github.com';
const DEFAULT_GITHUB_BASE = 'https://github.com';
const CONCURRENCY = 6;

interface ApiResponse {
  ok: boolean;
  status: number;
  body: unknown;
  headers: Headers;
  error?: string;
}

async function apiRequest(
  baseUrl: string,
  path: string,
  init?: { method?: string; token?: string; body?: unknown; accept?: string }
): Promise<ApiResponse> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: init?.accept ?? 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gitsync',
        ...(init?.token ? { Authorization: `Bearer ${init.token}` } : {}),
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: null,
      headers: new Headers(),
      error: err instanceof Error ? err.message : String(err),
    };
  }
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { ok: response.ok, status: response.status, body, headers: response.headers };
}

/** Extract the next page URL from a GitHub `Link` header, if any. */
function nextLinkUrl(headers: Headers): string | null {
  const link = headers.get('link');
  if (!link) return null;
  for (const part of link.split(',')) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

interface GhRepo {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  default_branch: string | null;
  clone_url: string;
  ssh_url: string;
  html_url: string;
  updated_at: string | null;
  owner: { login: string };
}

function toRemoteRepo(repo: GhRepo, profile: Profile): RemoteRepo {
  return {
    remoteId: String(repo.id),
    profileId: profile.id,
    provider: 'github',
    name: repo.name,
    fullName: repo.full_name,
    description: repo.description ?? '',
    isPrivate: Boolean(repo.private),
    isFork: Boolean(repo.fork),
    isArchived: Boolean(repo.archived),
    defaultBranch: repo.default_branch ?? 'main',
    cloneUrlHttps: repo.clone_url,
    cloneUrlSsh: repo.ssh_url,
    webUrl: repo.html_url,
    updatedAt: repo.updated_at ?? undefined,
    meta: { owner: repo.owner?.login ?? '' },
  };
}

/** Paginate a GitHub API endpoint, following `Link: rel="next"`. */
async function paginate<T>(firstUrl: string): Promise<T[]> {
  const results: T[] = [];
  let url: string | null = firstUrl;
  let pages = 0;
  while (url && pages < 100) {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gitsync',
      },
    });
    if (!response.ok) break;
    const text = await response.text();
    if (text) {
      try {
        const page = JSON.parse(text);
        if (Array.isArray(page)) results.push(...(page as T[]));
      } catch {
        break;
      }
    }
    url = nextLinkUrl(response.headers);
    pages += 1;
  }
  return results;
}

interface GhRef {
  ref: string;
  object: { sha: string };
}

async function fetchRefs(
  apiBase: string,
  token: string | undefined,
  owner: string,
  repo: string,
  kind: 'heads' | 'tags'
): Promise<BranchRef[]> {
  const response = await apiRequest(
    apiBase,
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/matching-refs/${kind}`,
    { token }
  );
  // 409 = empty repository: no refs exist yet.
  if (!response.ok) {
    if (response.status === 409) return [];
    throw new Error(
      `GitHub refs request failed (${response.status}): ${
        response.error ?? (response.body as { message?: string } | null)?.message ?? 'unknown error'
      }`
    );
  }
  const refs = Array.isArray(response.body) ? (response.body as GhRef[]) : [];
  return refs.map((ref) => ({
    name: ref.ref.replace(`refs/${kind}/`, ''),
    sha: ref.object?.sha ?? '',
  }));
}

async function mapWithConcurrency<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await fn(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  );
  return results;
}

export const githubProvider: GitProvider = {
  supportsPrivateRepos: true,

  async verifyAuth(profile, credentials): Promise<VerifyAuthResult> {
    const apiBase = profile.baseUrl?.trim() || DEFAULT_API_BASE;
    if (!credentials.token) {
      // Read-only public verification: confirm the user exists.
      const response = await apiRequest(
        apiBase,
        `/users/${encodeURIComponent(profile.username)}`
      );
      if (!response.ok) {
        return {
          valid: false,
          username: profile.username,
          error: `GitHub user ${profile.username} not found (${response.status})`,
        };
      }
      const user = response.body as { login?: string; avatar_url?: string };
      return {
        valid: true,
        username: user.login ?? profile.username,
        avatarUrl: user.avatar_url,
      };
    }
    const response = await apiRequest(apiBase, '/user', { token: credentials.token });
    if (!response.ok) {
      const body = response.body as { message?: string } | null;
      return {
        valid: false,
        username: profile.username,
        error: `GitHub authentication failed (${response.status}): ${
          body?.message ?? response.error ?? 'unknown error'
        }`,
      };
    }
    const user = response.body as { login?: string; avatar_url?: string };
    if (!user.login) {
      return { valid: false, username: profile.username, error: 'GitHub /user response missing login' };
    }
    return {
      valid: true,
      username: user.login,
      avatarUrl: user.avatar_url,
      updatedCredentials: { token: credentials.token },
    };
  },

  async listRepos(profile, credentials, options) {
    const apiBase = profile.baseUrl?.trim() || DEFAULT_API_BASE;
    let repos: GhRepo[];

    if (credentials.token) {
      const first = `${apiBase.replace(/\/$/, '')}/user/repos?per_page=100&affiliation=owner&sort=updated`;
      const withAuth = await (async () => {
        const results: GhRepo[] = [];
        let url: string | null = first;
        let pages = 0;
        while (url && pages < 100) {
          const response = await fetch(url, {
            headers: {
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'User-Agent': 'gitsync',
              Authorization: `Bearer ${credentials.token}`,
            },
          });
          if (!response.ok) {
            throw new Error(`GitHub repo listing failed (${response.status})`);
          }
          const page = (await response.json()) as GhRepo[];
          if (Array.isArray(page)) results.push(...page);
          url = nextLinkUrl(response.headers);
          pages += 1;
        }
        return results;
      })();
      repos = withAuth;
    } else {
      const first = `${apiBase.replace(/\/$/, '')}/users/${encodeURIComponent(profile.username)}/repos?per_page=100&type=owner&sort=updated`;
      repos = await paginate<GhRepo>(first);
    }

    let mapped = repos.map((repo) => toRemoteRepo(repo, profile));

    if (options?.includeRefs) {
      mapped = await mapWithConcurrency(mapped, CONCURRENCY, async (repo) => {
        try {
          const owner = repo.meta?.owner || repo.fullName.split('/')[0];
          const [branches, tags] = await Promise.all([
            fetchRefs(apiBase, credentials.token, owner, repo.name, 'heads'),
            fetchRefs(apiBase, credentials.token, owner, repo.name, 'tags'),
          ]);
          return { ...repo, branches, tags };
        } catch {
          return repo;
        }
      });
    }

    return { repos: mapped };
  },

  async getRepoRefs(profile, credentials, repo) {
    const apiBase = profile.baseUrl?.trim() || DEFAULT_API_BASE;
    const owner = repo.meta?.owner || repo.fullName.split('/')[0];
    const [branches, tags] = await Promise.all([
      fetchRefs(apiBase, credentials.token, owner, repo.name, 'heads'),
      fetchRefs(apiBase, credentials.token, owner, repo.name, 'tags'),
    ]);
    return { branches, tags, defaultBranch: repo.defaultBranch };
  },

  async createRepo(profile, credentials, options: CreateRepoOptions) {
    if (!credentials.token) {
      throw new Error('Creating repositories requires an authenticated GitHub profile');
    }
    const apiBase = profile.baseUrl?.trim() || DEFAULT_API_BASE;
    const response = await apiRequest(apiBase, '/user/repos', {
      method: 'POST',
      token: credentials.token,
      body: {
        name: options.name,
        description: options.description ?? '',
        private: Boolean(options.isPrivate),
        auto_init: false,
      },
    });
    if (!response.ok) {
      const body = response.body as { message?: string } | null;
      throw new Error(
        `GitHub repo creation failed (${response.status}): ${
          body?.message ?? response.error ?? 'unknown error'
        }`
      );
    }
    const repo = response.body as GhRepo;
    return { repo: toRemoteRepo(repo, profile) };
  },

  async setDefaultBranch(profile, credentials, repo, branch) {
    if (!credentials.token) {
      throw new Error('GitHub token is required to update default branch');
    }
    const apiBase = (profile.baseUrl || DEFAULT_API_BASE).replace(/\/$/, '');
    const [owner, repoName] = repo.fullName.split('/');
    const response = await apiRequest(
      apiBase,
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName || repo.name)}`,
      {
        method: 'PATCH',
        token: credentials.token,
        body: { default_branch: branch },
      }
    );
    if (!response.ok) {
      const body = response.body as { message?: string } | null;
      throw new Error(
        `GitHub setDefaultBranch failed (${response.status}): ${body?.message ?? response.error ?? 'unknown error'}`
      );
    }
    return {};
  },

  async getGitTransportAuth(profile, credentials, repo) {
    const auth: GitTransportAuth = { remoteUrl: repo.cloneUrlHttps, secretsToRedact: [] };
    if (profile.transport === 'ssh') {
      auth.remoteUrl = repo.cloneUrlSsh;
      auth.basicAuth = undefined;
      if (profile.sshKeyPath) {
        auth.sshKeyPath = profile.sshKeyPath;
      }
    } else if (credentials.token) {
      auth.basicAuth = { username: 'x-access-token', password: credentials.token };
      auth.secretsToRedact = [credentials.token];
    }
    return { auth };
  },
};

// ---------- GitHub CLI (gh) helpers ----------

/** Detect whether the GitHub CLI is installed and authenticated. */
export async function detectGhCli(): Promise<GhCliStatus> {
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'status'], {
      timeout: 10_000,
    });
    // `gh auth status` exits 0 when logged in.
    const hostMatch = stdout.match(/Logged in to ([^\s]+) account/);
    let username: string | undefined;
    try {
      const { stdout: loginOut } = await execFileAsync('gh', ['api', 'user', '--jq', '.login'], {
        timeout: 10_000,
      });
      username = loginOut.trim() || undefined;
    } catch {
      username = undefined;
    }
    return { available: true, authenticated: true, username, host: hostMatch?.[1] };
  } catch (err) {
    const error = err as { code?: string | number; stdout?: string; message?: string };
    if (error.code === 'ENOENT') {
      return { available: false, authenticated: false };
    }
    // gh is installed but errored (not logged in, or status check failed).
    if (typeof error.stdout === 'string' && /not logged in/i.test(error.stdout)) {
      return { available: true, authenticated: false };
    }
    // Non-zero exit may still mean "installed but unauthenticated" for gh.
    return { available: true, authenticated: false };
  }
}

/** Get a token from the GitHub CLI, verified against the GitHub API. */
export async function getGhCliToken(): Promise<{
  token: string;
  username: string;
  avatarUrl?: string;
}> {
  let token: string;
  try {
    const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 10_000 });
    token = stdout.trim();
  } catch (err) {
    const error = err as { code?: string | number };
    if (error.code === 'ENOENT') {
      throw new Error('GitHub CLI (gh) is not installed');
    }
    throw new Error('GitHub CLI is not authenticated (run `gh auth login` first)');
  }
  if (!token) {
    throw new Error('GitHub CLI returned an empty token');
  }
  const response = await apiRequest(DEFAULT_API_BASE, '/user', { token });
  if (!response.ok) {
    throw new Error(`GitHub CLI token failed verification (${response.status})`);
  }
  const user = response.body as { login?: string; avatar_url?: string };
  if (!user.login) {
    throw new Error('GitHub /user response missing login');
  }
  return { token, username: user.login, avatarUrl: user.avatar_url };
}

/** Start a GitHub OAuth device flow. */
export async function startGitHubDeviceFlow(
  clientId: string
): Promise<GitHubDeviceFlowStart> {
  const response = await fetch(`${DEFAULT_GITHUB_BASE}/login/device/code`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ client_id: clientId, scope: 'repo read:user' }).toString(),
  });
  if (!response.ok) {
    throw new Error(`GitHub device flow start failed (${response.status})`);
  }
  const data = (await response.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    expires_in: number;
    interval: number;
  };
  return {
    deviceCode: data.device_code,
    userCode: data.user_code,
    verificationUri: data.verification_uri,
    expiresIn: data.expires_in,
    interval: data.interval ?? 5,
  };
}

/** Poll a GitHub OAuth device flow once for a token. */
export async function pollGitHubDeviceFlow(
  clientId: string,
  deviceCode: string
): Promise<GitHubDeviceFlowPoll> {
  const response = await fetch(`${DEFAULT_GITHUB_BASE}/login/oauth/access_token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      client_id: clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }).toString(),
  });
  if (!response.ok) {
    return { status: 'error', error: `GitHub token request failed (${response.status})` };
  }
  const data = (await response.json()) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  };
  if (data.access_token) {
    // Resolve the username for the caller.
    const userResponse = await apiRequest(DEFAULT_API_BASE, '/user', {
      token: data.access_token,
    });
    let username: string | undefined;
    if (userResponse.ok) {
      username = (userResponse.body as { login?: string }).login;
    }
    return { status: 'complete', token: data.access_token, username };
  }
  switch (data.error) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down' };
    case 'expired_token':
      return { status: 'expired' };
    default:
      return { status: 'error', error: data.error_description ?? data.error ?? 'unknown error' };
  }
}
