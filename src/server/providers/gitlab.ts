import type {
  BranchRef,
  Profile,
  ProfileCredentials,
  RemoteRepo,
} from '../../shared/types.js';
import type { CreateRepoOptions, GitProvider, GitTransportAuth, VerifyAuthResult } from './types.js';

const DEFAULT_BASE = 'https://gitlab.com';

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
    response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v4${path}`, {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'gitsync',
        ...(init?.token ? { 'PRIVATE-TOKEN': init.token } : {}),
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

interface GitLabProject {
  id: number;
  name: string;
  path_with_namespace: string;
  description: string | null;
  visibility: 'private' | 'internal' | 'public';
  forked_from_project?: unknown;
  archived: boolean;
  default_branch: string | null;
  http_url_to_repo: string;
  ssh_url_to_repo: string;
  web_url: string;
  last_activity_at?: string;
  owner?: { username?: string };
  namespace?: { path?: string };
}

function toRemoteRepo(project: GitLabProject, profile: Profile): RemoteRepo {
  return {
    remoteId: String(project.id),
    profileId: profile.id,
    provider: 'gitlab',
    name: project.name,
    fullName: project.path_with_namespace,
    description: project.description ?? '',
    isPrivate: project.visibility !== 'public',
    isFork: Boolean(project.forked_from_project),
    isArchived: Boolean(project.archived),
    defaultBranch: project.default_branch ?? 'main',
    cloneUrlHttps: project.http_url_to_repo,
    cloneUrlSsh: project.ssh_url_to_repo,
    webUrl: project.web_url,
    updatedAt: project.last_activity_at || undefined,
    meta: {
      owner: project.namespace?.path ?? project.owner?.username ?? '',
    },
  };
}

interface GitLabBranch {
  name: string;
  commit: { id: string };
}

interface GitLabTag {
  name: string;
  commit: { id?: string } | null;
}

/** Extract the next page number from GitLab's `X-Next-Page` header. */
function extractNextPage(response: Response): number | null {
  const header = response.headers.get('x-next-page');
  if (header && Number(header) > 0) {
    return Number(header);
  }
  return null;
}

async function paginateGitLab<T>(
  baseUrl: string,
  firstPath: string,
  token: string | undefined
): Promise<T[]> {
  const results: T[] = [];
  let path: string | null = firstPath;
  let pages = 0;
  while (path && pages < 100) {
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v4${path}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'gitsync',
        ...(token ? { 'PRIVATE-TOKEN': token } : {}),
      },
    });
    if (!response.ok) {
      if (pages === 0) {
        throw new Error(`GitLab request failed (${response.status})`);
      }
      break;
    }
    const page = (await response.json()) as T[];
    if (Array.isArray(page)) results.push(...page);
    const nextPage = extractNextPage(response);
    if (nextPage === null) break;
    path = `${firstPath}${firstPath.includes('?') ? '&' : '?'}page=${nextPage}`;
    pages += 1;
  }
  return results;
}

export const gitlabProvider: GitProvider = {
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
          error: `GitLab user ${profile.username} not found (${response.status})`,
        };
      }
      const users = Array.isArray(response.body) ? (response.body as Array<{ username?: string; avatar_url?: string; id?: number }>) : [];
      const user = users[0];
      if (!user) {
        return {
          valid: false,
          username: profile.username,
          error: `GitLab user ${profile.username} not found`,
        };
      }
      return {
        valid: true,
        username: user.username ?? profile.username,
        avatarUrl: user.avatar_url,
      };
    }
    const response = await apiRequest(base, '/user', { token: credentials.token });
    if (!response.ok) {
      const body = response.body as { message?: string } | string | null;
      const message =
        typeof body === 'string' ? body : body?.message ?? response.error ?? 'unknown error';
      return {
        valid: false,
        username: profile.username,
        error: `GitLab authentication failed (${response.status}): ${message}`,
      };
    }
    const user = response.body as { username?: string; avatar_url?: string };
    if (!user.username) {
      return {
        valid: false,
        username: profile.username,
        error: 'GitLab /user response missing username',
      };
    }
    return {
      valid: true,
      username: user.username,
      avatarUrl: user.avatar_url,
      updatedCredentials: { token: credentials.token },
    };
  },

  async listRepos(profile, credentials) {
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    let projects: GitLabProject[];

    if (credentials.token) {
      projects = await paginateGitLab<GitLabProject>(
        base,
        '/projects?owned=true&membership=true&per_page=100&order_by=last_activity_at',
        credentials.token
      );
    } else {
      projects = await paginateGitLab<GitLabProject>(
        base,
        `/users/${encodeURIComponent(profile.username)}/projects?owned=true&per_page=100&order_by=last_activity_at`,
        undefined
      );
    }

    return { repos: projects.map((project) => toRemoteRepo(project, profile)) };
  },

  async getRepoRefs(profile, credentials, repo) {
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    const projectId = encodeURIComponent(repo.fullName);
    const token = credentials.token;

    const branchesResponse = await apiRequest(
      base,
      `/projects/${projectId}/repository/branches?per_page=100`,
      { token }
    );
    if (!branchesResponse.ok) {
      throw new Error(`GitLab branches request failed (${branchesResponse.status})`);
    }
    const branches = Array.isArray(branchesResponse.body)
      ? (branchesResponse.body as GitLabBranch[])
      : [];
    const branchRefs: BranchRef[] = branches.map((b) => ({
      name: b.name,
      sha: b.commit?.id ?? '',
    }));

    const tagsResponse = await apiRequest(
      base,
      `/projects/${projectId}/repository/tags?per_page=100`,
      { token }
    );
    const tags =
      tagsResponse.ok && Array.isArray(tagsResponse.body)
        ? (tagsResponse.body as GitLabTag[])
        : [];
    const tagRefs: BranchRef[] = tags.map((t) => ({
      name: t.name,
      sha: t.commit?.id ?? '',
    }));

    return { branches: branchRefs, tags: tagRefs, defaultBranch: repo.defaultBranch };
  },

  async createRepo(profile, credentials, options: CreateRepoOptions) {
    if (!credentials.token) {
      throw new Error('Creating repositories requires an authenticated GitLab profile');
    }
    const base = profile.baseUrl?.trim() || DEFAULT_BASE;
    const response = await apiRequest(base, '/projects', {
      method: 'POST',
      token: credentials.token,
      body: {
        name: options.name,
        path: options.name,
        description: options.description ?? '',
        visibility: options.isPrivate ? 'private' : 'public',
        initialize_with_readme: false,
        default_branch: options.defaultBranch || 'main',
      },
    });
    if (!response.ok) {
      const body = response.body as { message?: string } | string | null;
      const message =
        typeof body === 'string' ? body : body?.message ?? response.error ?? 'unknown error';
      throw new Error(`GitLab project creation failed (${response.status}): ${message}`);
    }
    const project = response.body as GitLabProject;
    return { repo: toRemoteRepo(project, profile) };
  },

  async getGitTransportAuth(profile, credentials, repo) {
    const auth: GitTransportAuth = { remoteUrl: repo.cloneUrlHttps, secretsToRedact: [] };
    if (profile.transport === 'ssh') {
      auth.remoteUrl = repo.cloneUrlSsh;
      if (profile.sshKeyPath) {
        auth.sshKeyPath = profile.sshKeyPath;
      }
    } else if (credentials.token) {
      // GitLab git-over-HTTPS uses `oauth2` (or the username) + token.
      auth.basicAuth = { username: 'oauth2', password: credentials.token };
      auth.secretsToRedact = [credentials.token];
    }
    return { auth };
  },
};
