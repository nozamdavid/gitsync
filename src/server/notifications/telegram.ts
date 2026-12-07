import { randomUUID } from 'node:crypto';
import type {
  DriftCheckResult,
  DriftItem,
  NotificationKind,
  NotificationRecord,
  Profile,
  RemoteRepo,
  SyncRule,
  SyncRun,
  TelegramConfig,
  TelegramConfigInput,
  TelegramDetectedChat,
} from '../../shared/types.js';
import { DEFAULT_USER_ID, type Db } from '../db.js';
import { buildComparison, computeBranchDiffs } from '../diff.js';
import { getProvider, type GitProvider } from '../providers/index.js';

const TELEGRAM_SETTINGS_KEY = 'telegram_config';

interface StoredTelegramConfig {
  enabled: boolean;
  botToken?: string;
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

const DEFAULT_STORED: StoredTelegramConfig = {
  enabled: false,
  chatId: '',
  notifyOnDrift: true,
  notifyOnConflict: true,
  notifyOnError: true,
  notifyOnSuccess: false,
  notifyOnResolved: true,
  driftCheckIntervalMinutes: 30,
  cooldownMinutes: 60,
};

function readStoredConfig(db: Db, userId = DEFAULT_USER_ID): StoredTelegramConfig {
  const raw = db.getSetting<Partial<StoredTelegramConfig>>(TELEGRAM_SETTINGS_KEY, userId);
  return { ...DEFAULT_STORED, ...(raw ?? {}) };
}

function toPublicConfig(stored: StoredTelegramConfig): TelegramConfig {
  return {
    enabled: stored.enabled,
    hasBotToken: Boolean(stored.botToken && stored.botToken.trim().length > 0),
    chatId: stored.chatId,
    messageThreadId: stored.messageThreadId,
    notifyOnDrift: stored.notifyOnDrift,
    notifyOnConflict: stored.notifyOnConflict,
    notifyOnError: stored.notifyOnError,
    notifyOnSuccess: stored.notifyOnSuccess,
    notifyOnResolved: stored.notifyOnResolved,
    driftCheckIntervalMinutes: stored.driftCheckIntervalMinutes,
    cooldownMinutes: stored.cooldownMinutes,
    lastDriftCheckAt: stored.lastDriftCheckAt,
    lastNotificationAt: stored.lastNotificationAt,
    lastError: stored.lastError,
  };
}

export function getTelegramConfig(db: Db, userId = DEFAULT_USER_ID): TelegramConfig {
  return toPublicConfig(readStoredConfig(db, userId));
}

export function getStoredTelegramToken(db: Db, userId = DEFAULT_USER_ID): string | undefined {
  return readStoredConfig(db, userId).botToken;
}

export function updateTelegramConfig(
  db: Db,
  input: TelegramConfigInput,
  userId = DEFAULT_USER_ID
): TelegramConfig {
  const current = readStoredConfig(db, userId);
  const next: StoredTelegramConfig = {
    ...current,
    ...(input.enabled !== undefined ? { enabled: Boolean(input.enabled) } : {}),
    ...(input.botToken !== undefined
      ? { botToken: input.botToken.trim() || undefined }
      : {}),
    ...(input.chatId !== undefined ? { chatId: input.chatId.trim() } : {}),
    ...(input.messageThreadId !== undefined
      ? { messageThreadId: input.messageThreadId.trim() || undefined }
      : {}),
    ...(input.notifyOnDrift !== undefined ? { notifyOnDrift: Boolean(input.notifyOnDrift) } : {}),
    ...(input.notifyOnConflict !== undefined
      ? { notifyOnConflict: Boolean(input.notifyOnConflict) }
      : {}),
    ...(input.notifyOnError !== undefined ? { notifyOnError: Boolean(input.notifyOnError) } : {}),
    ...(input.notifyOnSuccess !== undefined
      ? { notifyOnSuccess: Boolean(input.notifyOnSuccess) }
      : {}),
    ...(input.notifyOnResolved !== undefined
      ? { notifyOnResolved: Boolean(input.notifyOnResolved) }
      : {}),
    ...(input.driftCheckIntervalMinutes !== undefined
      ? { driftCheckIntervalMinutes: Math.max(0, Number(input.driftCheckIntervalMinutes) || 0) }
      : {}),
    ...(input.cooldownMinutes !== undefined
      ? { cooldownMinutes: Math.max(0, Number(input.cooldownMinutes) || 0) }
      : {}),
    lastError: undefined,
  };
  db.setSetting(TELEGRAM_SETTINGS_KEY, next, true, userId);
  return toPublicConfig(next);
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  htmlText: string,
  options?: { messageThreadId?: string; fetchFn?: typeof fetch }
): Promise<void> {
  const fetchImpl = options?.fetchFn ?? fetch;
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: htmlText,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (options?.messageThreadId) {
    const threadNum = Number(options.messageThreadId);
    if (Number.isInteger(threadNum) && threadNum > 0) {
      payload.message_thread_id = threadNum;
    }
  }

  const res = await fetchImpl(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string };
  if (!res.ok || data.ok === false) {
    throw new Error(data.description || `Telegram API error (HTTP ${res.status})`);
  }
}

export async function detectTelegramChats(
  botToken: string,
  fetchFn: typeof fetch = fetch
): Promise<TelegramDetectedChat[]> {
  const res = await fetchFn(
    `https://api.telegram.org/bot${botToken}/getUpdates?limit=25&allowed_updates=${encodeURIComponent(
      JSON.stringify(['message', 'channel_post'])
    )}`,
    { signal: AbortSignal.timeout(15_000) }
  );
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    description?: string;
    result?: Array<{
      message?: {
        message_thread_id?: number;
        chat?: {
          id: number;
          type: string;
          title?: string;
          username?: string;
          first_name?: string;
          last_name?: string;
        };
      };
      channel_post?: {
        chat?: { id: number; type: string; title?: string; username?: string };
      };
    }>;
  };

  if (!res.ok || data.ok === false) {
    throw new Error(data.description || `Telegram getUpdates failed (HTTP ${res.status})`);
  }

  const seen = new Map<string, TelegramDetectedChat>();
  for (const update of data.result ?? []) {
    const msg = update.message ?? update.channel_post;
    const chat = msg?.chat;
    if (!chat) continue;
    const threadId = update.message?.message_thread_id
      ? String(update.message.message_thread_id)
      : undefined;
    const key = `${chat.id}:${threadId ?? ''}`;
    if (seen.has(key)) continue;

    const fullName = [
      'first_name' in chat ? chat.first_name : undefined,
      'last_name' in chat ? chat.last_name : undefined,
    ]
      .filter(Boolean)
      .join(' ');
    const title = chat.title || fullName || chat.username || String(chat.id);

    seen.set(key, {
      chatId: String(chat.id),
      type: chat.type,
      title,
      username: chat.username,
      messageThreadId: threadId,
    });
  }

  return Array.from(seen.values());
}

async function deliverNotification(
  db: Db,
  stored: StoredTelegramConfig,
  params: {
    kind: NotificationKind;
    repoSlug?: string;
    fingerprint?: string;
    htmlText: string;
    plainSummary: string;
    fetchFn?: typeof fetch;
  },
  userId = DEFAULT_USER_ID
): Promise<NotificationRecord> {
  const createdAt = new Date().toISOString();
  if (!stored.botToken || !stored.chatId) {
    const rec: NotificationRecord = {
      id: randomUUID(),
      channel: 'telegram',
      kind: params.kind,
      repoSlug: params.repoSlug,
      fingerprint: params.fingerprint,
      message: params.plainSummary,
      status: 'failed',
      error: 'Telegram bot token or chat ID is not configured.',
      createdAt,
    };
    return db.insertNotification(rec, userId);
  }

  try {
    await sendTelegramMessage(stored.botToken, stored.chatId, params.htmlText, {
      messageThreadId: stored.messageThreadId,
      fetchFn: params.fetchFn,
    });
    db.setSetting(
      TELEGRAM_SETTINGS_KEY,
      { ...stored, lastNotificationAt: createdAt, lastError: undefined },
      true,
      userId
    );
    return db.insertNotification(
      {
        id: randomUUID(),
        channel: 'telegram',
        kind: params.kind,
        repoSlug: params.repoSlug,
        fingerprint: params.fingerprint,
        message: params.plainSummary,
        status: 'sent',
        createdAt,
      },
      userId
    );
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    db.setSetting(TELEGRAM_SETTINGS_KEY, { ...stored, lastError: error }, true, userId);
    return db.insertNotification(
      {
        id: randomUUID(),
        channel: 'telegram',
        kind: params.kind,
        repoSlug: params.repoSlug,
        fingerprint: params.fingerprint,
        message: params.plainSummary,
        status: 'failed',
        error,
        createdAt,
      },
      userId
    );
  }
}

export async function sendTestTelegramAlert(
  db: Db,
  overrides?: { botToken?: string; chatId?: string; messageThreadId?: string },
  fetchFn?: typeof fetch,
  userId = DEFAULT_USER_ID
): Promise<NotificationRecord> {
  const stored = readStoredConfig(db, userId);
  const effective: StoredTelegramConfig = {
    ...stored,
    botToken: overrides?.botToken?.trim() || stored.botToken,
    chatId: overrides?.chatId?.trim() || stored.chatId,
    messageThreadId: overrides?.messageThreadId?.trim() || stored.messageThreadId,
  };

  const htmlText = [
    '<b>GitSync · Connection Verified</b>',
    'Telegram alerts are configured and working.',
    `<i>${escapeTelegramHtml(new Date().toUTCString())}</i>`,
  ].join('\n');

  return deliverNotification(
    db,
    effective,
    {
      kind: 'test',
      htmlText,
      plainSummary: 'Test Telegram notification',
      fetchFn,
    },
    userId
  );
}

export async function notifySyncRun(
  db: Db,
  run: SyncRun,
  fetchFn?: typeof fetch,
  userId = DEFAULT_USER_ID
): Promise<NotificationRecord | null> {
  const stored = readStoredConfig(db, userId);
  if (!stored.enabled || !stored.botToken || !stored.chatId) return null;

  const isConflict = run.status === 'conflict';
  const isError = run.status === 'error' || run.status === 'partial';
  const pushedChanges = run.changes.filter(
    (c) =>
      c.action === 'created' ||
      c.action === 'fast_forwarded' ||
      c.action === 'pushed' ||
      c.action === 'deleted'
  );
  const isSuccessWithWork = run.status === 'success' && pushedChanges.length > 0;

  if (isConflict && !stored.notifyOnConflict) return null;
  if (isError && !stored.notifyOnError) return null;
  if (isSuccessWithWork && !stored.notifyOnSuccess) return null;
  if (!isConflict && !isError && !isSuccessWithWork) return null;

  const kind: NotificationKind = isConflict ? 'conflict' : isError ? 'error' : 'success';
  const profileA = db.getProfile(run.profileAId, userId);
  const profileB = db.getProfile(run.profileBId, userId);
  const arrow =
    run.direction === 'a_to_b' ? '→' : run.direction === 'b_to_a' ? '←' : '↔';
  const pairLabel = `${profileA?.name ?? 'A'} ${arrow} ${profileB?.name ?? 'B'}`;

  const heading =
    kind === 'conflict'
      ? `GitSync · Conflict in <code>${escapeTelegramHtml(run.repoSlug)}</code>`
      : kind === 'error'
        ? `GitSync · Sync Failed for <code>${escapeTelegramHtml(run.repoSlug)}</code>`
        : `GitSync · Synced <code>${escapeTelegramHtml(run.repoSlug)}</code>`;

  const lines = [
    `<b>${heading}</b>`,
    `Pair: ${escapeTelegramHtml(pairLabel)} (${escapeTelegramHtml(run.branchScope)})`,
    `Result: ${escapeTelegramHtml(run.summary)}`,
  ];

  const notable = run.changes
    .filter((c) => c.action === 'conflict' || c.action === 'error' || pushedChanges.includes(c))
    .slice(0, 6);
  for (const ch of notable) {
    const shaPart = ch.oldSha && ch.newSha ? ` (${ch.oldSha.slice(0, 7)}→${ch.newSha.slice(0, 7)})` : '';
    lines.push(`• <code>${escapeTelegramHtml(ch.ref)}</code>: ${escapeTelegramHtml(ch.action)}${escapeTelegramHtml(shaPart)}`);
  }

  return deliverNotification(
    db,
    stored,
    {
      kind,
      repoSlug: run.repoSlug,
      htmlText: lines.join('\n'),
      plainSummary: `${kind.toUpperCase()}: ${run.repoSlug} — ${run.summary}`,
      fetchFn,
    },
    userId
  );
}

function evaluateRuleDrift(
  rule: SyncRule,
  profilesById: Map<string, Profile>,
  reposByProfile: Map<string, RemoteRepo[]>
): DriftItem | null {
  const profA = profilesById.get(rule.profileAId);
  const profB = profilesById.get(rule.profileBId);
  if (!profA || !profB) return null;

  const findRepo = (pid: string, override?: string) => {
    const target = (override || rule.repoSlug).toLowerCase();
    return (reposByProfile.get(pid) ?? []).find((r) => r.name.toLowerCase() === target) ?? null;
  };

  const repoA = findRepo(profA.id, rule.repoNameA);
  const repoB = findRepo(profB.id, rule.repoNameB);

  if (!repoA && !repoB) return null;

  if (!repoA || !repoB) {
    const missingName = !repoA ? profA.name : profB.name;
    const presentName = repoA ? profA.name : profB.name;
    // Only flag missing if the sync direction actually cares about writing to the missing side
    const relevant =
      rule.direction === 'bidirectional' ||
      (rule.direction === 'a_to_b' && !repoB) ||
      (rule.direction === 'b_to_a' && !repoA);
    if (!relevant) return null;
    return {
      repoSlug: rule.repoSlug,
      ruleId: rule.id,
      kind: 'missing',
      detail: `Exists on ${presentName}, missing on ${missingName}`,
      fingerprint: `missing:${rule.id}:${!repoA ? 'A' : 'B'}`,
    };
  }

  const { branchDiffs, allRefsKnown } = computeBranchDiffs([profA, profB], {
    [profA.id]: repoA,
    [profB.id]: repoB,
  });
  if (!allRefsKnown) return null;

  const relevantBranches = branchDiffs.filter((b) => {
    if (b.status === 'synced') return false;
    if (rule.branchScope === 'all') return true;
    if (rule.branchScope === 'selected') {
      return rule.branches.includes(b.branch);
    }
    // main_only
    const targetBranch =
      rule.branches[0] ||
      (rule.direction === 'b_to_a' ? repoB.defaultBranch : repoA.defaultBranch) ||
      'main';
    return b.branch === targetBranch;
  });

  if (relevantBranches.length === 0) return null;

  const summaryParts = relevantBranches.slice(0, 4).map((b) => {
    const a = b.shas[profA.id]?.slice(0, 7) ?? 'missing';
    const bv = b.shas[profB.id]?.slice(0, 7) ?? 'missing';
    return `${b.branch} (${profA.name}:${a} vs ${profB.name}:${bv})`;
  });
  const fingerprint =
    'diverged:' +
    relevantBranches
      .map((b) => `${b.branch}=${b.shas[profA.id] ?? '-'}|${b.shas[profB.id] ?? '-'}`)
      .join(',');

  return {
    repoSlug: rule.repoSlug,
    ruleId: rule.id,
    kind: 'diverged',
    detail: summaryParts.join(', ') + (relevantBranches.length > 4 ? ` (+${relevantBranches.length - 4} more)` : ''),
    fingerprint,
  };
}

export async function runDriftCheck(
  db: Db,
  options?: {
    userId?: string;
    refresh?: boolean;
    fetchFn?: typeof fetch;
    resolveProvider?: (type: Profile['provider']) => GitProvider;
  }
): Promise<DriftCheckResult> {
  const userId = options?.userId ?? DEFAULT_USER_ID;
  const checkedAt = new Date().toISOString();
  const stored = readStoredConfig(db, userId);
  const profiles = db.listProfiles(userId);
  const resolveProvider = options?.resolveProvider ?? getProvider;
  const errors: string[] = [];
  const reposByProfile = new Map<string, RemoteRepo[]>();

  await Promise.all(
    profiles.map(async (profile) => {
      const cached = db.getRepoCache(profile.id);
      if (!options?.refresh && cached) {
        reposByProfile.set(profile.id, cached.repos);
        return;
      }
      const entry = db.getProfileWithCredentials(profile.id, userId);
      if (!entry) return;
      const provider = resolveProvider(profile.provider);
      try {
        const res = await provider.listRepos(entry.profile, entry.credentials, { includeRefs: true });
        if (res.updatedCredentials && Object.keys(res.updatedCredentials).length > 0) {
          db.updateProfile(profile.id, { lastError: null }, res.updatedCredentials, userId);
        }
        db.saveRepoCache(profile.id, res.repos);
        reposByProfile.set(profile.id, res.repos);
      } catch (err) {
        const msg = `${profile.name}: ${err instanceof Error ? err.message : String(err)}`;
        errors.push(msg);
        reposByProfile.set(profile.id, cached?.repos ?? []);
      }
    })
  );

  const rules = db.listSyncRules(userId).filter((r) => r.enabled);
  const profilesById = new Map(profiles.map((p) => [p.id, p]));
  const drifted: DriftItem[] = [];

  if (rules.length > 0) {
    for (const rule of rules) {
      const item = evaluateRuleDrift(rule, profilesById, reposByProfile);
      if (item) drifted.push(item);
    }
  } else if (profiles.length >= 2) {
    // Fallback when no rules are configured yet: check overall comparison drift
    const cmp = buildComparison({ profiles, reposByProfile, rules: [] });
    for (const row of cmp.rows) {
      if (row.hasDiverged) {
        const changed = row.branchDiffs.filter((b) => b.status !== 'synced');
        drifted.push({
          repoSlug: row.slug,
          kind: 'diverged',
          detail: `${changed.length} branch(es) differ (${changed.slice(0, 3).map((b) => b.branch).join(', ')})`,
          fingerprint:
            'cmp-div:' +
            changed
              .map((b) => `${b.branch}=${Object.values(b.shas).map((s) => s ?? '-').join('|')}`)
              .join(','),
        });
      }
    }
  }

  let notificationsSent = 0;
  let notificationsSuppressed = 0;
  const nowMs = Date.parse(checkedAt);
  const cooldownMs = stored.cooldownMinutes * 60_000;

  const currentDriftedSlugs = new Set(drifted.map((d) => d.repoSlug.toLowerCase()));
  const itemsToNotify: DriftItem[] = [];

  for (const item of drifted) {
    const prev = db.getDriftState(item.repoSlug, userId);
    const sameFingerprint = prev && !prev.resolvedAt && prev.fingerprint === item.fingerprint;
    const withinCooldown =
      sameFingerprint && cooldownMs > 0 && nowMs - Date.parse(prev.lastAlertedAt) < cooldownMs;

    if (withinCooldown) {
      notificationsSuppressed += 1;
    } else {
      itemsToNotify.push(item);
    }
  }

  // Send a single batched Telegram digest if 1+ items need alerting
  if (itemsToNotify.length > 0 && stored.enabled && stored.notifyOnDrift && stored.botToken && stored.chatId) {
    const header =
      itemsToNotify.length === 1
        ? `<b>GitSync · Out of Sync: <code>${escapeTelegramHtml(itemsToNotify[0].repoSlug)}</code></b>`
        : `<b>GitSync · ${itemsToNotify.length} Repositories Out of Sync</b>`;
    const bodyLines = itemsToNotify.slice(0, 12).map((item) => {
      const tag = item.kind === 'missing' ? 'Missing' : 'Diverged';
      return `• <code>${escapeTelegramHtml(item.repoSlug)}</code> [${tag}]: ${escapeTelegramHtml(item.detail)}`;
    });
    if (itemsToNotify.length > 12) {
      bodyLines.push(`…and ${itemsToNotify.length - 12} more.`);
    }

    const rec = await deliverNotification(
      db,
      stored,
      {
        kind: 'drift',
        repoSlug: itemsToNotify.length === 1 ? itemsToNotify[0].repoSlug : undefined,
        fingerprint: itemsToNotify.map((i) => i.fingerprint).join(';'),
        htmlText: [header, ...bodyLines].join('\n'),
        plainSummary: `${itemsToNotify.length} repo(s) out of sync: ${itemsToNotify.map((i) => i.repoSlug).join(', ')}`,
        fetchFn: options?.fetchFn,
      },
      userId
    );

    if (rec.status === 'sent') {
      notificationsSent += 1;
      for (const item of itemsToNotify) {
        db.upsertDriftState(item.repoSlug, item.fingerprint, checkedAt, userId);
      }
    }
  }

  // Detect previously drifted repos that are now back in sync
  const resolvedSlugs: string[] = [];
  for (const active of db.listActiveDriftStates(userId)) {
    if (!currentDriftedSlugs.has(active.repoSlug.toLowerCase())) {
      db.markDriftResolved(active.repoSlug, checkedAt, userId);
      resolvedSlugs.push(active.repoSlug);
    }
  }

  if (
    resolvedSlugs.length > 0 &&
    stored.enabled &&
    stored.notifyOnResolved &&
    stored.botToken &&
    stored.chatId
  ) {
    const htmlText = [
      `<b>GitSync · Back in Sync</b>`,
      ...resolvedSlugs.slice(0, 10).map((s) => `• <code>${escapeTelegramHtml(s)}</code> is now aligned.`),
    ].join('\n');
    const rec = await deliverNotification(
      db,
      readStoredConfig(db, userId),
      {
        kind: 'resolved',
        repoSlug: resolvedSlugs.length === 1 ? resolvedSlugs[0] : undefined,
        htmlText,
        plainSummary: `Resolved drift: ${resolvedSlugs.join(', ')}`,
        fetchFn: options?.fetchFn,
      },
      userId
    );
    if (rec.status === 'sent') notificationsSent += 1;
  }

  const refreshedStored = readStoredConfig(db, userId);
  db.setSetting(
    TELEGRAM_SETTINGS_KEY,
    { ...refreshedStored, lastDriftCheckAt: checkedAt },
    true,
    userId
  );

  return {
    checkedAt,
    drifted,
    resolvedSlugs,
    notificationsSent,
    notificationsSuppressed,
    errors,
  };
}
