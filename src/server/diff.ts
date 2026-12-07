import type {
  BranchDiffEntry,
  CompareResponse,
  Profile,
  RemoteRepo,
  RepoComparisonRow,
  RepoDiffStatus,
  SyncRule,
} from '../shared/types.js';

export interface BuildComparisonInput {
  profiles: Profile[];
  reposByProfile: Map<string, RemoteRepo[]>;
  rules: SyncRule[];
  errors?: Array<{ profileId: string; profileName: string; message: string }>;
  fetchedAt?: string;
}

const PUBLIC_ONLY_PROVIDERS = new Set(['tangled']);

function normalizeSlug(name: string): string {
  return name.trim().toLowerCase();
}

function compareBranchNames(a: string, b: string, defaultBranches: Set<string>): number {
  const aIsDef = defaultBranches.has(a) ? 0 : 1;
  const bIsDef = defaultBranches.has(b) ? 0 : 1;
  if (aIsDef !== bIsDef) return aIsDef - bIsDef;
  if (a === 'main' && b !== 'main') return -1;
  if (b === 'main' && a !== 'main') return 1;
  if (a === 'master' && b !== 'master') return -1;
  if (b === 'master' && a !== 'master') return 1;
  return a.localeCompare(b);
}

export function computeBranchDiffs(
  presentProfiles: Profile[],
  presence: Record<string, RemoteRepo | null>
): { branchDiffs: BranchDiffEntry[]; allRefsKnown: boolean } {
  const presentRepos = presentProfiles
    .map((p) => ({ profileId: p.id, repo: presence[p.id] }))
    .filter((entry): entry is { profileId: string; repo: RemoteRepo } => entry.repo !== null);

  if (presentRepos.length === 0) {
    return { branchDiffs: [], allRefsKnown: true };
  }

  const allRefsKnown = presentRepos.every((e) => Array.isArray(e.repo.branches));
  const branchNames = new Set<string>();
  const defaultBranches = new Set<string>();

  for (const { repo } of presentRepos) {
    if (repo.defaultBranch) defaultBranches.add(repo.defaultBranch);
    for (const b of repo.branches ?? []) {
      branchNames.add(b.name);
    }
  }

  const sortedBranches = Array.from(branchNames).sort((a, b) =>
    compareBranchNames(a, b, defaultBranches)
  );

  const branchDiffs: BranchDiffEntry[] = sortedBranches.map((branchName) => {
    const shas: Record<string, string | null> = {};
    const seenShas = new Set<string>();
    let missingCount = 0;

    for (const { profileId, repo } of presentRepos) {
      const found = repo.branches?.find((b) => b.name === branchName);
      if (found) {
        shas[profileId] = found.sha;
        seenShas.add(found.sha);
      } else {
        shas[profileId] = null;
        missingCount += 1;
      }
    }

    let status: BranchDiffEntry['status'];
    if (presentRepos.length <= 1) {
      status = 'synced';
    } else if (missingCount > 0) {
      status = 'missing_some';
    } else if (seenShas.size > 1) {
      status = 'diverged';
    } else {
      status = 'synced';
    }

    return { branch: branchName, shas, status };
  });

  return { branchDiffs, allRefsKnown };
}

export function buildComparison(input: BuildComparisonInput): CompareResponse {
  const {
    profiles,
    reposByProfile,
    rules,
    errors = [],
    fetchedAt = new Date().toISOString(),
  } = input;

  // Map profileId -> Map<lowercaseName, RemoteRepo>
  const lookupByProfile = new Map<string, Map<string, RemoteRepo>>();
  const allSlugs = new Set<string>();

  for (const profile of profiles) {
    const map = new Map<string, RemoteRepo>();
    const repos = reposByProfile.get(profile.id) ?? [];
    for (const repo of repos) {
      const slug = normalizeSlug(repo.name);
      map.set(slug, repo);
      allSlugs.add(slug);
    }
    lookupByProfile.set(profile.id, map);
  }

  // Also include slugs from existing rules (in case a rule targets a repo not yet cached)
  for (const rule of rules) {
    allSlugs.add(normalizeSlug(rule.repoSlug));
  }

  const hasPublicOnlyProfile = profiles.some((p) => PUBLIC_ONLY_PROVIDERS.has(p.provider));

  const rows: RepoComparisonRow[] = [];

  for (const slug of allSlugs) {
    const matchingRules = rules.filter((r) => normalizeSlug(r.repoSlug) === slug);
    const presence: Record<string, RemoteRepo | null> = {};
    const missingProfileIds: string[] = [];
    let presentCount = 0;
    let displayName = slug;
    let description = '';
    let anyPrivate = false;

    // Collect explicit name overrides per profile from rules
    const nameOverrides = new Map<string, string>();
    for (const rule of matchingRules) {
      if (rule.repoNameA) nameOverrides.set(rule.profileAId, normalizeSlug(rule.repoNameA));
      if (rule.repoNameB) nameOverrides.set(rule.profileBId, normalizeSlug(rule.repoNameB));
    }

    for (const profile of profiles) {
      const lookup = lookupByProfile.get(profile.id);
      const overrideSlug = nameOverrides.get(profile.id);
      const repo =
        (overrideSlug ? lookup?.get(overrideSlug) : undefined) ?? lookup?.get(slug) ?? null;

      presence[profile.id] = repo;
      if (repo) {
        presentCount += 1;
        if (displayName === slug) displayName = repo.name;
        if (!description && repo.description) description = repo.description;
        if (repo.isPrivate) anyPrivate = true;
      } else {
        missingProfileIds.push(profile.id);
      }
    }

    const { branchDiffs, allRefsKnown } = computeBranchDiffs(profiles, presence);
    const hasMissing = profiles.length >= 2 && presentCount < profiles.length;
    const divergedBranchCount = branchDiffs.filter((b) => b.status !== 'synced').length;
    const hasDiverged = presentCount >= 2 && allRefsKnown && divergedBranchCount > 0;

    let diffStatus: RepoDiffStatus;
    if (profiles.length < 2) {
      diffStatus = 'single_profile';
    } else if (hasDiverged) {
      diffStatus = 'diverged';
    } else if (hasMissing) {
      diffStatus = 'missing_some';
    } else if (!allRefsKnown) {
      diffStatus = 'unknown_refs';
    } else {
      diffStatus = 'synced';
    }

    rows.push({
      slug,
      displayName,
      description,
      presence,
      presentCount,
      missingProfileIds,
      hasMissing,
      hasDiverged,
      divergedBranchCount,
      diffStatus,
      branchDiffs,
      hasPrivacyWarning: anyPrivate && hasPublicOnlyProfile,
      rules: matchingRules,
    });
  }

  const statusOrder: Record<RepoDiffStatus, number> = {
    diverged: 0,
    missing_some: 1,
    unknown_refs: 2,
    synced: 3,
    single_profile: 4,
  };

  rows.sort((a, b) => {
    const diff = statusOrder[a.diffStatus] - statusOrder[b.diffStatus];
    if (diff !== 0) return diff;
    return a.displayName.localeCompare(b.displayName);
  });

  const summary = {
    total: rows.length,
    missingSome: rows.filter((r) => r.hasMissing).length,
    diverged: rows.filter((r) => r.hasDiverged).length,
    synced: rows.filter((r) => r.diffStatus === 'synced').length,
    enabledRules: rules.filter((r) => r.enabled).length,
  };

  return {
    profiles,
    rows,
    summary,
    fetchedAt,
    errors,
  };
}
