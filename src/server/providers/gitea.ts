import type {
  BranchRef,
  Profile,
  ProfileCredentials,
  RemoteRepo,
} from '../../shared/types.js';
import type { CreateRepoOptions, GitProvider, GitTransportAuth, VerifyAuthResult } from './types.js';

const DEFAULT_BASE = 'https://codeberg.org';

interface ApiResponse {
  ok: boolean;
  status: number;
  body: unknown;
  error?: string;
}

async function apiRequest(
  baseUrl: string,
  path: string,
  init?: { method?: string; token?: string; body?: unknown }
): Promise<ApiResponse> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v1${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'gitsync',
        ...(init?.token ? { Authorization: `token ${init.token}` } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch (err) {
    return {
      ok: false,
      status: 0,
      body: null,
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
  return { ok: response.ok, status: response.status, body };
}

interface GiteaRepo {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string };
  description: string;
  private: boolean;
  fork: boolean;
  archived: boolean;
  default_branch: string;
  clone_url: string;
  ssh_url: string;
  html_url: string;
  updated_at: string;
}

function toRemoteRepo(repo: GiteaRepo, profile: Profile): RemoteRepo {
  return {
    remoteId: String(repo.id),
    profileId: profile.id,
    provider: 'gitea',
    name: repo.name,
    fullName: repo.full_name,
    description: repo.description ?? '',
    isPrivate: Boolean(repo.private),
    isFork: Boolean(repo.fork),
    isArchived: Boolean(repo.archived),
    defaultBranch: repo.default_branch || 'main',
    cloneUrlHttps: repo.clone_url,
    cloneUrlSsh: repo.ssh_url,
    webUrl: repo.html_url,
    updatedAt: repo.updated_at || undefined,
    meta: { owner: repo.owner?.login ?? '' },
  };
}

interface GiteaBranch {
  name: string;
  commit: { id: string };
}

interface GiteaTag {
  name: string;
  commit: { sha?: string; id?: string };
}

export const giteaProvider: GitProvider = {
  supportsPrivateRepos: true,

  async verifyAuth(profile, credentials): Promise<VerifyAuthResult> {
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    if (!credentials.token) {
      const response = await apiRequest(
        base,
        `/users/${encodeURIComponent(profile.username)}`
      );
      if (!response.ok) {
        return {
          valid: false,
          username: profile.username,
          error: `Gitea user ${profile.username} not found (${response.status})`,
        };
      }
      const user = response.body as { login?: string; avatar_url?: string };
      return {
        valid: true,
        username: user.login ?? profile.username,
        avatarUrl: user.avatar_url,
      };
    }
    const response = await apiRequest(base, '/user', { token: credentials.token });
    if (!response.ok) {
      const body = response.body as { message?: string } | null;
      return {
        valid: false,
        username: profile.username,
        error: `Gitea authentication failed (${response.status}): ${
          body?.message ?? response.error ?? 'unknown error'
        }`,
      };
    }
    const user = response.body as { login?: string; avatar_url?: string };
    if (!user.login) {
      return { valid: false, username: profile.username, error: 'Gitea /user response missing login' };
    }
    return {
      valid: true,
      username: user.login,
      avatarUrl: user.avatar_url,
      updatedCredentials: { token: credentials.token },
    };
  },

  async listRepos(profile, credentials) {
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    const repos: GiteaRepo[] = [];

    if (credentials.token) {
      // Paginate through the authenticated user's own repos.
      let page = 1;
      let fetched = 0;
      const limit = 50;
      do {
        const response = await apiRequest(
          base,
          `/user/repos?limit=${limit}&page=${page}`,
          { token: credentials.token }
        );
        if (!response.ok) {
          throw new Error(`Gitea repo listing failed (${response.status})`);
        }
        const batch = Array.isArray(response.body) ? (response.body as GiteaRepo[]) : [];
        repos.push(...batch);
        fetched = batch.length;
        page += 1;
      } while (fetched === limit && page < 50);
    } else {
      // Read-only: public repos owned by the username.
      let page = 1;
      let fetched = 0;
      const limit = 50;
      do {
        const response = await apiRequest(
          base,
          `/users/${encodeURIComponent(profile.username)}/repos?limit=${limit}&page=${page}`
        );
        if (!response.ok) {
          throw new Error(
            `Gitea repo listing for ${profile.username} failed (${response.status})`
          );
        }
        const batch = Array.isArray(response.body) ? (response.body as GiteaRepo[]) : [];
        repos.push(...batch);
        fetched = batch.length;
        page += 1;
      } while (fetched === limit && page < 50);
    }

    return { repos: repos.map((repo) => toRemoteRepo(repo, profile)) };
  },

  async getRepoRefs(profile, credentials, repo) {
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    const owner = repo.meta?.owner || repo.fullName.split('/')[0];
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}`;

    const branchesResponse = await apiRequest(base, `${repoPath}/branches`, {
      token: credentials.token,
    });
    if (!branchesResponse.ok) {
      throw new Error(`Gitea branches request failed (${branchesResponse.status})`);
    }
    const branches = Array.isArray(branchesResponse.body)
      ? (branchesResponse.body as GiteaBranch[])
      : [];
    const branchRefs: BranchRef[] = branches.map((b) => ({
      name: b.name,
      sha: b.commit?.id ?? '',
    }));

    const tagsResponse = await apiRequest(base, `${repoPath}/tags`, {
      token: credentials.token,
    });
    // Tags endpoint can be unavailable on some instances; degrade gracefully.
    const tags = tagsResponse.ok && Array.isArray(tagsResponse.body)
      ? (tagsResponse.body as GiteaTag[])
      : [];
    const tagRefs: BranchRef[] = tags.map((t) => ({
      name: t.name,
      sha: t.commit?.sha ?? t.commit?.id ?? '',
    }));

    return { branches: branchRefs, tags: tagRefs, defaultBranch: repo.defaultBranch };
  },

  async createRepo(profile, credentials, options: CreateRepoOptions) {
    if (!credentials.token) {
      throw new Error('Creating repositories requires an authenticated Gitea profile');
    }
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    const response = await apiRequest(base, '/user/repos', {
      method: 'POST',
      token: credentials.token,
      body: {
        name: options.name,
        description: options.description ?? '',
        private: Boolean(options.isPrivate),
        auto_init: false,
        default_branch: options.defaultBranch || 'main',
      },
    });
    if (!response.ok) {
      const body = response.body as { message?: string } | null;
      throw new Error(
        `Gitea repo creation failed (${response.status}): ${
          body?.message ?? response.error ?? 'unknown error'
        }`
      );
    }
    const repo = response.body as GiteaRepo;
    return { repo: toRemoteRepo(repo, profile) };
  },

  async getGitTransportAuth(profile, credentials, repo) {
    const auth: GitTransportAuth = { remoteUrl: repo.cloneUrlHttps, secretsToRedact: [] };
    if (profile.transport === 'ssh') {
      auth.remoteUrl = repo.cloneUrlSsh;
      if (profile.sshKeyPath) {
        auth.sshKeyPath = profile.sshKeyPath;
      }
    } else if (credentials.token) {
      // Gitea/Forgejo accept the token as the HTTP basic-auth password.
      auth.basicAuth = { username: profile.username || 'git', password: credentials.token };
      auth.secretsToRedact = [credentials.token];
    }
    return { auth };
  },
};
