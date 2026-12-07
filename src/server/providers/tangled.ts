/**
 * Tangled.org git provider (ATProto + Knot v1.0).
 *
 * Tangled stores repository metadata as ATProto records in the owner's PDS:
 *
 *   - `org.tangled.repo.declaration` (record key = repo slug)
 *       -> { repo: <repo DID>, createdAt }
 *   - `sh.tangled.repo` (legacy, record key = repo slug)
 *       -> { repoDid, name, knot, description, createdAt }
 *
 * The repository itself (manifest + git refs) lives on a Knot, addressed by the
 * repo DID's DID document:
 *
 *   - `org.tangled.repo.manifest` (rkey `self`)
 *       -> { declaration: { name, owner }, description, createdAt }
 *   - `org.tangled.git.refs` (rkey `self`)
 *       -> { defaultBranch, refs: { $bytes: base64("git show-ref") } }
 *
 * Mutating calls are authorised with a short-lived service-auth JWT minted by
 * the user's PDS via `com.atproto.server.getServiceAuth`.
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BranchRef,
  Profile,
  ProfileCredentials,
  RemoteRepo,
  TangledKnotInfo,
  TgCliAccount,
  TgCliStatus,
} from '../../shared/types.js';

const execFileAsync = promisify(execFile);

export interface AtprotoOAuthBridge {
  fetchPds(did: string, path: string, init?: RequestInit): Promise<Response>;
  hasSession(did: string): Promise<boolean>;
}

let oauthBridge: AtprotoOAuthBridge | null = null;

/** Register the server's ATProto OAuth manager so Tangled profiles can use DPoP OAuth sessions. */
export function setAtprotoOAuthBridge(bridge: AtprotoOAuthBridge | null): void {
  oauthBridge = bridge;
}

function resolveTgBinary(): string {
  const home = os.homedir();
  const candidates = [
    path.join(home, '.local', 'bin', 'tg'),
    '/home/linuxbrew/.linuxbrew/bin/tg',
    '/opt/homebrew/bin/tg',
    '/usr/local/bin/tg',
    path.join(home, 'go', 'bin', 'tg'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return 'tg';
}

async function execTg(args: string[]): Promise<string> {
  const bin = resolveTgBinary();
  const { stdout } = await execFileAsync(bin, args, {
    timeout: 15_000,
    env: {
      ...process.env,
      PATH: [
        path.join(os.homedir(), '.local', 'bin'),
        '/home/linuxbrew/.linuxbrew/bin',
        '/opt/homebrew/bin',
        '/usr/local/bin',
        process.env.PATH ?? '',
      ]
        .filter(Boolean)
        .join(':'),
    },
  });
  return stdout.trim();
}

async function fetchTgCliAccessToken(account?: string, forceRefresh = false): Promise<string> {
  const prefix = account ? ['--account', account] : [];
  const refreshViaStatus = async () => {
    await execTg([...prefix, 'auth', 'status', '--json']);
  };

  if (forceRefresh) {
    await refreshViaStatus();
  }

  let token = await execTg([...prefix, 'auth', 'token']);
  if (!token || (!forceRefresh && isJwtExpired(token))) {
    // `tg auth token` prints the cached JWT without refreshing; `tg auth status` triggers refresh.
    await refreshViaStatus();
    token = await execTg([...prefix, 'auth', 'token']);
  }

  if (!token) {
    throw new Error('tg CLI returned an empty access token. Run `tg auth login` on the server.');
  }
  return token;
}

/** Detect whether the Tangled CLI (`tg`) is installed and signed in on this host. */
export async function detectTgCli(): Promise<TgCliStatus> {
  let accounts: TgCliAccount[] = [];
  try {
    const listOut = await execTg(['auth', 'list', '--json']);
    if (listOut) {
      const parsed = JSON.parse(listOut) as unknown;
      if (Array.isArray(parsed)) {
        accounts = parsed
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map((a) => ({
            did: String(a.did ?? ''),
            handle: String(a.handle ?? ''),
            active: Boolean(a.active),
            method: typeof a.method === 'string' ? a.method : undefined,
          }))
          .filter((a) => a.did.length > 0 || a.handle.length > 0);
      }
    }
  } catch (err) {
    const e = err as { code?: string | number };
    if (e.code === 'ENOENT') {
      return { available: false, authenticated: false, accounts: [] };
    }
  }

  try {
    const statusOut = await execTg(['auth', 'status', '--json']);
    const parsed = JSON.parse(statusOut) as {
      authenticated?: boolean;
      did?: string;
      handle?: string;
    };
    const active = accounts.find((a) => a.active) ?? accounts[0];
    const authenticated = Boolean(parsed.authenticated || active);
    return {
      available: true,
      authenticated,
      handle: parsed.handle || active?.handle,
      did: parsed.did || active?.did,
      accounts,
    };
  } catch (err) {
    const e = err as { code?: string | number };
    if (e.code === 'ENOENT') {
      return { available: false, authenticated: false, accounts: [] };
    }
    const active = accounts.find((a) => a.active) ?? accounts[0];
    return {
      available: true,
      authenticated: Boolean(active),
      handle: active?.handle,
      did: active?.did,
      accounts,
    };
  }
}

/** Import an active or selected account session from the local `tg` CLI. */
export async function getTgCliSession(account?: string): Promise<{
  accessJwt: string;
  did: string;
  handle: string;
  pdsUrl: string;
  avatarUrl?: string;
}> {
  const status = await detectTgCli();
  if (!status.available) {
    throw new Error('tg CLI is not installed on this server. Install it from https://tgcli.wisp.place/.');
  }
  const chosen = account
    ? status.accounts.find((a) => a.did === account || a.handle === account)
    : status.accounts.find((a) => a.active) ?? status.accounts[0];

  const targetAccount = account || chosen?.did || status.did || status.handle;
  if (!targetAccount) {
    throw new Error('tg CLI is not logged in. Run `tg auth login` on the server first.');
  }

  const accessJwt = await fetchTgCliAccessToken(targetAccount);
  const identity = await resolveIdentity(
    {
      username: chosen?.handle || status.handle || targetAccount,
      did: chosen?.did || status.did,
      readOnly: false,
    },
    {}
  );
  const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, identity.did);
  return {
    accessJwt,
    did: identity.did,
    handle: chosen?.handle || identity.handle || status.handle || identity.did,
    pdsUrl: identity.pdsUrl,
    avatarUrl,
  };
}
import type {
  CreateRepoOptions,
  GitProvider,
  GitTransportAuth,
  VerifyAuthResult,
} from './types.js';

// ---------------------------------------------------------------------------
// Constants & local types
// ---------------------------------------------------------------------------

const PUBLIC_BLUESKY_API = 'https://public.api.bsky.app';
const PLC_DIRECTORY = 'https://plc.directory';
const DEFAULT_KNOT_URL = 'https://knot1.tangled.sh';
const TANGLED_WEB_BASE = 'https://tangled.org';
const TANGLED_SSH_HOST = 'tangled.org';

const DECLARATION_COLLECTION = 'org.tangled.repo.declaration';
const LEGACY_REPO_COLLECTION = 'sh.tangled.repo';
const MANIFEST_COLLECTION = 'org.tangled.repo.manifest';
const REFS_COLLECTION = 'org.tangled.git.refs';
const SSH_KEY_COLLECTION = 'org.tangled.key.sshKey';

const REQUEST_TIMEOUT_MS = 20_000;
const JWT_EXPIRY_SKEW_SECONDS = 60;
const DID_DOC_CACHE_TTL_MS = 5 * 60_000;
const DID_DOC_CACHE_MAX_ENTRIES = 500;
const LIST_PAGE_LIMIT = 100;
const LIST_MAX_PAGES = 100;
const REF_FETCH_CONCURRENCY = 6;

/** Subset of a profile needed to resolve an ATProto identity. */
type IdentityProfile = Pick<
  Profile,
  'username' | 'baseUrl' | 'knotUrl' | 'did' | 'readOnly'
>;

interface DidService {
  id?: unknown;
  type?: unknown;
  serviceEndpoint?: unknown;
}

interface DidDocument {
  id?: unknown;
  alsoKnownAs?: unknown;
  service?: unknown;
}

interface TangledIdentity {
  did: string;
  handle: string;
  pdsUrl: string;
  knotUrl?: string;
  didDoc?: DidDocument;
}

interface TangledSession {
  accessJwt: string;
  refreshJwt?: string;
  pdsUrl: string;
  did: string;
  handle?: string;
  useOAuth?: boolean;
  updatedCredentials: Partial<ProfileCredentials>;
}

interface CreateSessionResponse {
  accessJwt?: string;
  refreshJwt?: string;
  handle?: string;
  did?: string;
}

interface RepoManifestRecord {
  description?: unknown;
  createdAt?: unknown;
  declaration?: { name?: unknown; owner?: unknown };
}

interface RepoRefsRecord {
  defaultBranch?: unknown;
  refs?: unknown;
}

interface DeclarationRecord {
  repo?: unknown;
  createdAt?: unknown;
}

interface LegacyRepoRecord {
  repoDid?: unknown;
  name?: unknown;
  knot?: unknown;
  description?: unknown;
  createdAt?: unknown;
}

interface AtRecord<T> {
  uri: string;
  rkey: string;
  value: T;
}

interface DeclarationEntry {
  repoDid: string;
  slug: string;
  createdAt?: string;
  legacyKnotUrl?: string;
  legacyDescription?: string;
}

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function normalizeBaseUrl(url: string | undefined): string {
  return (url ?? '').trim().replace(/\/+$/, '');
}

/** Strip a leading `@`, trim, and lowercase (ATProto handles are case-insensitive). */
function normalizeHandleInput(value: string): string {
  return value.trim().replace(/^@+/, '').toLowerCase();
}

function isDid(value: string): boolean {
  return /^did:[a-z0-9]+:.+$/i.test(value);
}

/**
 * Accept a bare hostname ("knot1.tangled.sh") or a full URL (including Knot v1.20
 * `#tangled_knot` endpoints with a `/repo/<id>` path suffix) and normalise to origin.
 */
export function normalizeKnotOrigin(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme).origin;
  } catch {
    const normalized = normalizeBaseUrl(withScheme);
    return normalized || undefined;
  }
}

function normalizeKnotHint(value: string | undefined): string | undefined {
  return normalizeKnotOrigin(value);
}

function xrpcUrl(
  baseUrl: string,
  method: string,
  params?: Record<string, string | undefined>
): string {
  const url = new URL(`${normalizeBaseUrl(baseUrl)}/xrpc/${method}`);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const normalized = normalizeBaseUrl(value);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

class TangledHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'TangledHttpError';
    this.status = status;
    this.body = body;
  }
}

function isMissingRecordError(err: unknown): boolean {
  return (
    err instanceof TangledHttpError && (err.status === 400 || err.status === 404)
  );
}

function extractErrorMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return 'empty response body';
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      const message = asString(record.message);
      const error = asString(record.error);
      if (message && error) return `${error}: ${message}`;
      if (message) return message;
      if (error) return error;
    }
  } catch {
    // Not JSON: fall through to the raw body snippet.
  }
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit,
  context?: string
): Promise<T> {
  const label = context ?? `${init?.method ?? 'GET'} ${url}`;
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    throw new Error(`Tangled: ${label} failed: ${errorMessage(err)}`);
  }
  const text = await response.text();
  if (!response.ok) {
    throw new TangledHttpError(
      `Tangled: ${label} failed (HTTP ${response.status}): ${extractErrorMessage(text)}`,
      response.status,
      text
    );
  }
  if (!text.trim()) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Tangled: ${label} returned invalid JSON`);
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const laneCount = Math.min(Math.max(1, limit), items.length);
  const lanes = Array.from({ length: laneCount }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(lanes);
  return results;
}

// ---------------------------------------------------------------------------
// JWT helpers
// ---------------------------------------------------------------------------

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const json = Buffer.from(base64, 'base64').toString('utf8');
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Returns true when the JWT's `exp` is within the skew buffer (or already past).
 * Tokens without a numeric `exp` are treated as not expired; the server will
 * reject them if they are actually stale.
 */
function isJwtExpired(token: string, skewSeconds = JWT_EXPIRY_SKEW_SECONDS): boolean {
  const payload = decodeJwtPayload(token);
  const exp = payload?.exp;
  if (typeof exp !== 'number') return false;
  return Date.now() / 1000 + skewSeconds >= exp;
}

// ---------------------------------------------------------------------------
// Identity resolution (handle -> DID -> DID document -> PDS / Knot)
// ---------------------------------------------------------------------------

const didDocumentCache = new Map<
  string,
  { doc: DidDocument | null; expiresAt: number }
>();

function didDocumentUrl(did: string): string | null {
  if (did.startsWith('did:plc:')) {
    return `${PLC_DIRECTORY}/${did}`;
  }
  if (did.startsWith('did:web:')) {
    const rest = did.slice('did:web:'.length);
    const segments = rest.split(':').map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
    const host = segments[0];
    if (!host) return null;
    if (segments.length === 1) {
      return `https://${host}/.well-known/did.json`;
    }
    return `https://${host}/${segments.slice(1).join('/')}/did.json`;
  }
  return null;
}

async function getDidDocument(did: string): Promise<DidDocument | null> {
  const cached = didDocumentCache.get(did);
  const now = Date.now();
  if (cached && cached.expiresAt > now) return cached.doc;

  const url = didDocumentUrl(did);
  if (!url) {
    didDocumentCache.set(did, { doc: null, expiresAt: now + DID_DOC_CACHE_TTL_MS });
    return null;
  }

  const doc = await requestJson<DidDocument>(
    url,
    { headers: { accept: 'application/json' } },
    `resolve DID document ${did}`
  );
  if (!doc || typeof doc !== 'object') {
    throw new Error(`Tangled: DID document for ${did} is malformed`);
  }

  if (didDocumentCache.size >= DID_DOC_CACHE_MAX_ENTRIES) {
    const oldest = didDocumentCache.keys().next().value;
    if (oldest !== undefined) didDocumentCache.delete(oldest);
  }
  didDocumentCache.set(did, { doc, expiresAt: now + DID_DOC_CACHE_TTL_MS });
  return doc;
}

function didServices(doc: DidDocument | null | undefined): DidService[] {
  if (!doc || !Array.isArray(doc.service)) return [];
  return doc.service.filter(
    (entry): entry is DidService => Boolean(entry) && typeof entry === 'object'
  );
}

function serviceEndpoint(service: DidService): string | undefined {
  const endpoint = service.serviceEndpoint;
  if (typeof endpoint === 'string' && endpoint.trim()) {
    return normalizeBaseUrl(endpoint);
  }
  return undefined;
}

function serviceMatches(
  service: DidService,
  types: string[],
  idFragments: string[]
): boolean {
  const type = typeof service.type === 'string' ? service.type : '';
  if (type && types.includes(type)) return true;
  const id = typeof service.id === 'string' ? service.id : '';
  if (id && idFragments.some((fragment) => id.endsWith(fragment))) return true;
  return false;
}

/** The user's PDS: only `#atproto_pds` / `AtprotoPersonalDataServer` count. */
function extractPdsUrl(doc: DidDocument | null | undefined): string | undefined {
  for (const service of didServices(doc)) {
    if (
      serviceMatches(service, ['AtprotoPersonalDataServer'], ['#atproto_pds'])
    ) {
      const endpoint = serviceEndpoint(service);
      if (endpoint) return endpoint;
    }
  }
  return undefined;
}

/**
 * The Knot serving a repo DID, normalised to its origin (stripping any `/repo/<id>`
 * subpath introduced by Knot v1.20+), falling back to `#atproto_pds`.
 */
function extractKnotUrl(doc: DidDocument | null | undefined): string | undefined {
  for (const service of didServices(doc)) {
    if (serviceMatches(service, ['TangledKnot'], ['#tangled_knot'])) {
      const endpoint = normalizeKnotOrigin(serviceEndpoint(service));
      if (endpoint) return endpoint;
    }
  }
  return normalizeKnotOrigin(extractPdsUrl(doc));
}

function handleFromDidDoc(doc: DidDocument | null | undefined): string | undefined {
  if (!doc || !Array.isArray(doc.alsoKnownAs)) return undefined;
  for (const entry of doc.alsoKnownAs) {
    if (typeof entry === 'string' && entry.startsWith('at://')) {
      const handle = entry.slice('at://'.length).trim();
      if (handle) return handle;
    }
  }
  return undefined;
}

async function resolveHandleToDid(
  handle: string,
  customBaseUrl?: string
): Promise<string | undefined> {
  const bases = uniqueStrings([customBaseUrl, PUBLIC_BLUESKY_API]);
  for (const base of bases) {
    try {
      const data = await requestJson<{ did?: unknown }>(
        xrpcUrl(base, 'com.atproto.identity.resolveHandle', { handle }),
        { headers: { accept: 'application/json' } },
        `resolve handle ${handle}`
      );
      const did = asString(data?.did);
      if (did) return did;
    } catch {
      // Try the next resolver.
    }
  }
  return undefined;
}

async function resolveIdentity(
  profile: IdentityProfile,
  credentials?: ProfileCredentials
): Promise<TangledIdentity> {
  const rawInput = normalizeHandleInput(profile.username || '');
  const profileDid = profile.did?.trim();
  const credentialDid = credentials?.did?.trim();

  let did = profileDid || credentialDid || '';
  if (!did && isDid(rawInput)) did = rawInput;

  let didDoc: DidDocument | null = null;
  if (did) {
    didDoc = await getDidDocument(did).catch(() => null);
  }

  if (!did) {
    if (!rawInput) {
      throw new Error('Tangled: profile has neither a handle nor a DID');
    }
    did = (await resolveHandleToDid(rawInput, profile.baseUrl)) ?? '';
    if (!did) {
      throw new Error(`Tangled: could not resolve handle "${rawInput}" to a DID`);
    }
    didDoc = await getDidDocument(did).catch(() => null);
  }

  const pdsUrl =
    normalizeBaseUrl(profile.baseUrl) ||
    normalizeBaseUrl(credentials?.pdsUrl) ||
    extractPdsUrl(didDoc) ||
    '';
  if (!pdsUrl) {
    throw new Error(`Tangled: could not determine the PDS URL for ${did}`);
  }

  const handle =
    (isDid(rawInput) || !rawInput
      ? handleFromDidDoc(didDoc) ?? (isDid(rawInput) ? '' : rawInput)
      : rawInput) || handleFromDidDoc(didDoc);

  return {
    did,
    handle: handle ?? '',
    pdsUrl,
    knotUrl: extractKnotUrl(didDoc),
    didDoc: didDoc ?? undefined,
  };
}

function identityCredentialPatch(
  credentials: ProfileCredentials,
  identity: TangledIdentity
): Partial<ProfileCredentials> {
  const patch: Partial<ProfileCredentials> = {};
  if (credentials.pdsUrl !== identity.pdsUrl) patch.pdsUrl = identity.pdsUrl;
  if (credentials.did !== identity.did) patch.did = identity.did;
  return patch;
}

async function resolveRepoKnotUrl(
  repoDid: string,
  preferred?: string
): Promise<string> {
  if (isDid(repoDid)) {
    const doc = await getDidDocument(repoDid).catch(() => null);
    const knot = extractKnotUrl(doc);
    if (knot) return knot;
  }
  return (
    normalizeKnotHint(preferred) ??
    DEFAULT_KNOT_URL
  );
}

// ---------------------------------------------------------------------------
// ATProto record helpers
// ---------------------------------------------------------------------------

async function getAtRecord<T>(
  baseUrl: string,
  repo: string,
  collection: string,
  rkey: string
): Promise<{ uri: string; value: T }> {
  return requestJson<{ uri: string; value: T }>(
    xrpcUrl(baseUrl, 'com.atproto.repo.getRecord', { repo, collection, rkey }),
    { headers: { accept: 'application/json' } },
    `get ${collection}/${rkey} for ${repo}`
  );
}

async function listAtRecords<T>(
  pdsUrl: string,
  repo: string,
  collection: string
): Promise<Array<AtRecord<T>>> {
  const out: Array<AtRecord<T>> = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const data = await requestJson<{
      records?: Array<{ uri?: unknown; value?: unknown }>;
      cursor?: unknown;
    }>(
      xrpcUrl(pdsUrl, 'com.atproto.repo.listRecords', {
        repo,
        collection,
        limit: String(LIST_PAGE_LIMIT),
        cursor,
      }),
      { headers: { accept: 'application/json' } },
      `list ${collection} records for ${repo}`
    );

    const records = Array.isArray(data?.records) ? data.records : [];
    for (const record of records) {
      const uri = asString(record?.uri);
      if (!uri || record?.value === undefined || record.value === null) continue;
      out.push({
        uri,
        rkey: uri.split('/').pop() ?? '',
        value: record.value as T,
      });
    }

    const nextCursor = asString(data?.cursor);
    if (!nextCursor || records.length === 0 || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return out;
}

async function listAtRecordsOptional<T>(
  pdsUrl: string,
  repo: string,
  collection: string
): Promise<Array<AtRecord<T>>> {
  try {
    return await listAtRecords<T>(pdsUrl, repo, collection);
  } catch (err) {
    if (isMissingRecordError(err)) return [];
    throw err;
  }
}

/**
 * Read a record from the first base URL that has it (Knot first, PDS fallback).
 * Missing records and transport failures resolve to `null` so a single broken
 * repo never fails an entire listing.
 */
async function readRepoRecord<T>(
  bases: string[],
  repoDid: string,
  collection: string
): Promise<{ baseUrl: string; value: T } | null> {
  for (const base of bases) {
    try {
      const record = await getAtRecord<T>(base, repoDid, collection, 'self');
      return { baseUrl: base, value: record.value };
    } catch (err) {
      if (isMissingRecordError(err)) continue;
      console.warn(
        `[tangled] failed to read ${collection} for ${repoDid} from ${base}: ${errorMessage(err)}`
      );
      continue;
    }
  }
  return null;
}

async function putAtRecord(
  pdsUrl: string,
  accessJwt: string,
  repoDid: string,
  collection: string,
  rkey: string | undefined,
  record: Record<string, unknown>,
  useOAuth = false
): Promise<{ uri: string; cid?: string }> {
  const body: Record<string, unknown> = {
    repo: repoDid,
    collection,
    record,
  };
  if (rkey) body.rkey = rkey;

  if (useOAuth) {
    if (!oauthBridge) {
      throw new Error('Tangled: ATProto OAuth bridge is not initialized on this server');
    }
    const res = await oauthBridge.fetchPds(repoDid, '/xrpc/com.atproto.repo.putRecord', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as { uri?: string; cid?: string; message?: string; error?: string }) : {};
    if (!res.ok) {
      throw new Error(
        `Tangled: write ${collection}/${rkey ?? '<auto>'} failed (${res.status}): ${parsed.message || parsed.error || text}`
      );
    }
    return { uri: parsed.uri ?? '', cid: parsed.cid };
  }

  return requestJson<{ uri: string; cid?: string }>(
    xrpcUrl(pdsUrl, 'com.atproto.repo.putRecord'),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${accessJwt}`,
      },
      body: JSON.stringify(body),
    },
    `write ${collection}/${rkey ?? '<auto>'} to ${repoDid}`
  );
}

async function describeRepo(
  pdsUrl: string,
  repo: string
): Promise<{ handle?: string; did?: string }> {
  return requestJson<{ handle?: string; did?: string }>(
    xrpcUrl(pdsUrl, 'com.atproto.repo.describeRepo', { repo }),
    { headers: { accept: 'application/json' } },
    `describe repository ${repo}`
  );
}

async function lookupAvatarUrl(
  pdsUrl: string,
  did: string
): Promise<string | undefined> {
  for (const collection of ['app.bsky.actor.profile', 'org.tangled.actor.profile']) {
    try {
      const record = await getAtRecord<{
        avatar?: { ref?: { $link?: unknown } };
      }>(pdsUrl, did, collection, 'self');
      const cid = asString(record.value?.avatar?.ref?.$link);
      if (cid) {
        return `https://cdn.bsky.app/img/avatar/plain/${did}/${cid}`;
      }
    } catch {
      // Best effort only; a missing profile must never fail verification.
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Session management
// ---------------------------------------------------------------------------

async function createAtSession(
  pdsUrl: string,
  identifier: string,
  password: string
): Promise<CreateSessionResponse & { accessJwt: string; did: string }> {
  const data = await requestJson<CreateSessionResponse>(
    xrpcUrl(pdsUrl, 'com.atproto.server.createSession'),
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ identifier, password }),
    },
    `create session for ${identifier}`
  );
  const accessJwt = asString(data?.accessJwt);
  const did = asString(data?.did);
  if (!accessJwt || !did) {
    throw new Error(`Tangled: createSession for ${identifier} returned no session tokens`);
  }
  return { ...data, accessJwt, did };
}

async function refreshAtSession(
  pdsUrl: string,
  refreshJwt: string
): Promise<CreateSessionResponse & { accessJwt: string }> {
  const data = await requestJson<CreateSessionResponse>(
    xrpcUrl(pdsUrl, 'com.atproto.server.refreshSession'),
    {
      method: 'POST',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${refreshJwt}`,
      },
    },
    'refresh session'
  );
  const accessJwt = asString(data?.accessJwt);
  if (!accessJwt) {
    throw new Error('Tangled: refreshSession returned no access token');
  }
  return { ...data, accessJwt };
}

async function getServiceAuthToken(
  pdsUrl: string,
  accessJwt: string,
  aud: string,
  lxm: string,
  oauthDid?: string
): Promise<string> {
  if (oauthDid) {
    if (!oauthBridge) {
      throw new Error('Tangled: ATProto OAuth bridge is not initialized on this server');
    }
    const qs = new URLSearchParams({ aud, lxm }).toString();
    const res = await oauthBridge.fetchPds(oauthDid, `/xrpc/com.atproto.server.getServiceAuth?${qs}`, {
      headers: { accept: 'application/json' },
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as { token?: unknown; message?: string; error?: string }) : {};
    if (!res.ok) {
      throw new Error(
        `Tangled: getServiceAuth for ${lxm} failed (${res.status}): ${data.message || data.error || text}`
      );
    }
    const token = asString(data?.token);
    if (!token) {
      throw new Error(`Tangled: getServiceAuth for ${lxm} returned no token`);
    }
    return token;
  }

  const data = await requestJson<{ token?: unknown }>(
    xrpcUrl(pdsUrl, 'com.atproto.server.getServiceAuth', { aud, lxm }),
    {
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${accessJwt}`,
      },
    },
    `mint service auth for ${lxm}`
  );
  const token = asString(data?.token);
  if (!token) {
    throw new Error(`Tangled: getServiceAuth for ${lxm} returned no token`);
  }
  return token;
}

/**
 * Return a usable PDS session, refreshing or re-creating it as needed.
 *
 * Order of preference:
 *   1. A non-expired cached `accessJwt`.
 *   2. `refreshSession` using the cached `refreshJwt`.
 *   3. `createSession` using the stored app password (`credentials.token`).
 */
function isExpiredTokenError(err: unknown): boolean {
  const msg = errorMessage(err).toLowerCase();
  return msg.includes('expiredtoken') || msg.includes('token has expired');
}

async function ensureSession(
  profile: IdentityProfile,
  credentials: ProfileCredentials,
  options?: { forceRefresh?: boolean }
): Promise<TangledSession> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cachedAccessJwt = forceRefresh ? undefined : credentials.accessJwt;
  const cachedRefreshJwt = credentials.refreshJwt;

  if (cachedAccessJwt && !isJwtExpired(cachedAccessJwt)) {
    const pdsUrl = normalizeBaseUrl(profile.baseUrl || credentials.pdsUrl);
    const did = (profile.did || credentials.did || '').trim();
    if (pdsUrl && did) {
      return {
        accessJwt: cachedAccessJwt,
        refreshJwt: cachedRefreshJwt,
        pdsUrl,
        did,
        handle: isDid(profile.username) ? undefined : normalizeHandleInput(profile.username),
        updatedCredentials: {},
      };
    }
  }

  const identity = await resolveIdentity(profile, credentials);
  const identityPatch = identityCredentialPatch(credentials, identity);

  if (cachedAccessJwt && !isJwtExpired(cachedAccessJwt)) {
    return {
      accessJwt: cachedAccessJwt,
      refreshJwt: cachedRefreshJwt,
      pdsUrl: identity.pdsUrl,
      did: identity.did,
      handle: identity.handle || undefined,
      updatedCredentials: identityPatch,
    };
  }

  if (credentials.authSource === 'atproto-oauth') {
    if (!oauthBridge) {
      throw new Error('Tangled: ATProto OAuth session store is unavailable. Sign in again.');
    }
    return {
      accessJwt: '',
      pdsUrl: identity.pdsUrl,
      did: identity.did,
      handle: identity.handle || undefined,
      useOAuth: true,
      updatedCredentials: identityPatch,
    };
  }

  if (credentials.authSource === 'tg-cli') {
    const freshJwt = await fetchTgCliAccessToken(
      credentials.tgAccount || identity.did,
      forceRefresh
    );
    return {
      accessJwt: freshJwt,
      refreshJwt: undefined,
      pdsUrl: identity.pdsUrl,
      did: identity.did,
      handle: identity.handle || undefined,
      updatedCredentials: {
        ...identityPatch,
        accessJwt: freshJwt,
        pdsUrl: identity.pdsUrl,
        did: identity.did,
      },
    };
  }

  if (cachedRefreshJwt) {
    try {
      const refreshed = await refreshAtSession(identity.pdsUrl, cachedRefreshJwt);
      const did = asString(refreshed.did) ?? identity.did;
      const refreshJwt = asString(refreshed.refreshJwt) ?? cachedRefreshJwt;
      return {
        accessJwt: refreshed.accessJwt,
        refreshJwt,
        pdsUrl: identity.pdsUrl,
        did,
        handle: asString(refreshed.handle) ?? (identity.handle || undefined),
        updatedCredentials: {
          ...identityPatch,
          accessJwt: refreshed.accessJwt,
          refreshJwt,
          pdsUrl: identity.pdsUrl,
          did,
        },
      };
    } catch (err) {
      if (!credentials.token) {
        throw new Error(
          `Tangled: session refresh failed and no app password is stored: ${errorMessage(err)}`
        );
      }
      // Fall through to createSession with the stored app password.
    }
  }

  if (!credentials.token) {
    throw new Error(
      'Tangled: no ATProto session available. Store an app password or sign in again.'
    );
  }

  const identifier =
    (isDid(profile.username) ? identity.did : identity.handle || identity.did) ||
    identity.did;
  const session = await createAtSession(
    identity.pdsUrl,
    identifier,
    credentials.token
  );
  const did = session.did || identity.did;
  const refreshJwt = asString(session.refreshJwt);
  return {
    accessJwt: session.accessJwt,
    refreshJwt,
    pdsUrl: identity.pdsUrl,
    did,
    handle: asString(session.handle) ?? (identity.handle || undefined),
    updatedCredentials: {
      ...identityPatch,
      accessJwt: session.accessJwt,
      ...(refreshJwt ? { refreshJwt } : {}),
      pdsUrl: identity.pdsUrl,
      did,
    },
  };
}

// ---------------------------------------------------------------------------
// Git refs parsing
// ---------------------------------------------------------------------------

function normalizeBase64(value: string): string {
  const compact = value.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const remainder = compact.length % 4;
  if (remainder === 0) return compact;
  return compact + '='.repeat(4 - remainder);
}

/**
 * Decode the raw `org.tangled.git.refs` bytes (a base64-encoded
 * `git show-ref` listing) into branch and tag refs.
 *
 * Peeled tag entries (`refs/tags/v1^{}`) are skipped; the tag object SHA is the
 * value that `git ls-remote` reports and is what sync comparisons need.
 */
export function parseTangledGitRefsBytes(base64: string): {
  branches: BranchRef[];
  tags: BranchRef[];
} {
  const branches: BranchRef[] = [];
  const tags: BranchRef[] = [];
  if (!base64 || !base64.trim()) return { branches, tags };

  let raw: string;
  try {
    raw = Buffer.from(normalizeBase64(base64), 'base64').toString('utf8');
  } catch {
    return { branches, tags };
  }

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^([0-9a-f]{7,64})[ \t]+(\S+)$/i.exec(trimmed);
    if (!match) continue;
    const sha = match[1].toLowerCase();
    const ref = match[2];
    if (ref.endsWith('^{}')) continue;

    if (ref.startsWith('refs/heads/')) {
      const name = ref.slice('refs/heads/'.length);
      if (name) branches.push({ name, sha });
    } else if (ref.startsWith('refs/tags/')) {
      const name = ref.slice('refs/tags/'.length);
      if (name) tags.push({ name, sha });
    }
  }

  branches.sort((a, b) => a.name.localeCompare(b.name));
  tags.sort((a, b) => a.name.localeCompare(b.name));
  return { branches, tags };
}

function parseRefsRecord(value: RepoRefsRecord | undefined | null): {
  branches: BranchRef[];
  tags: BranchRef[];
  defaultBranch?: string;
} {
  const empty = { branches: [] as BranchRef[], tags: [] as BranchRef[] };
  if (!value) return empty;

  let base64: string | undefined;
  const refs = value.refs;
  if (typeof refs === 'string') {
    base64 = refs;
  } else if (refs && typeof refs === 'object') {
    base64 = asString((refs as { $bytes?: unknown }).$bytes);
  }

  const parsed = base64 ? parseTangledGitRefsBytes(base64) : empty;
  const defaultBranch = asString(value.defaultBranch)?.trim();
  return { ...parsed, ...(defaultBranch ? { defaultBranch } : {}) };
}

// ---------------------------------------------------------------------------
// Repo listing
// ---------------------------------------------------------------------------

function ownerHandleFor(identity: TangledIdentity, profile: Profile): string {
  return identity.handle || normalizeHandleInput(profile.username) || identity.did;
}

function cloneUrlHttpsFor(knotUrl: string, repoDid: string): string {
  const origin = normalizeKnotOrigin(knotUrl) ?? normalizeBaseUrl(knotUrl);
  return `${origin}/${repoDid}`;
}

function cloneUrlSshFor(owner: string, name: string): string {
  return `git@${TANGLED_SSH_HOST}:${owner}/${name}`;
}

function webUrlFor(owner: string, name: string): string {
  return `${TANGLED_WEB_BASE}/${owner}/${name}`;
}

interface BuildRepoInput {
  entry: DeclarationEntry;
  identity: TangledIdentity;
  owner: string;
  profileId: string;
  includeRefs: boolean;
}

async function buildListedRepo(input: BuildRepoInput): Promise<RemoteRepo> {
  const { entry, identity, owner, profileId, includeRefs } = input;

  const preferredKnot =
    identity.knotUrl || entry.legacyKnotUrl || undefined;
  const knotUrl = await resolveRepoKnotUrl(entry.repoDid, preferredKnot);
  const recordBases = uniqueStrings([knotUrl, identity.pdsUrl]);

  const manifest = await readRepoRecord<RepoManifestRecord>(
    recordBases,
    entry.repoDid,
    MANIFEST_COLLECTION
  );
  const refsRecord = await readRepoRecord<RepoRefsRecord>(
    recordBases,
    entry.repoDid,
    REFS_COLLECTION
  );
  const refs = parseRefsRecord(refsRecord?.value);

  const manifestName = asString(manifest?.value?.declaration?.name)?.trim();
  const name = manifestName || entry.slug;
  const description =
    asString(manifest?.value?.description) ?? entry.legacyDescription ?? '';
  const createdAt =
    asString(manifest?.value?.createdAt) ?? entry.createdAt ?? undefined;

  const repo: RemoteRepo = {
    remoteId: entry.repoDid,
    profileId,
    provider: 'tangled',
    name,
    fullName: `${owner}/${name}`,
    description,
    isPrivate: false,
    isFork: false,
    isArchived: false,
    defaultBranch: refs.defaultBranch || 'main',
    cloneUrlHttps: cloneUrlHttpsFor(knotUrl, entry.repoDid),
    cloneUrlSsh: cloneUrlSshFor(owner, name),
    webUrl: webUrlFor(owner, name),
    meta: {
      repoDid: entry.repoDid,
      knotUrl,
      slug: entry.slug,
    },
  };

  // Note: manifest.createdAt is repo creation time, not last push time; leave updatedAt unset.
  if (includeRefs) {
    repo.branches = refs.branches;
    repo.tags = refs.tags;
  }
  return repo;
}

async function listRepos(
  profile: Profile,
  credentials: ProfileCredentials,
  options?: { includeRefs?: boolean }
): Promise<{
  repos: RemoteRepo[];
  updatedCredentials?: Partial<ProfileCredentials>;
}> {
  const identity = await resolveIdentity(profile, credentials);
  const includeRefs = options?.includeRefs !== false;
  const owner = ownerHandleFor(identity, profile);

  const entries: DeclarationEntry[] = [];
  const byDid = new Map<string, DeclarationEntry>();
  const bySlug = new Map<string, DeclarationEntry>();

  const remember = (entry: DeclarationEntry): void => {
    if (!entries.includes(entry)) entries.push(entry);
    byDid.set(entry.repoDid, entry);
    bySlug.set(entry.slug.toLowerCase(), entry);
  };

  const declarations = await listAtRecordsOptional<DeclarationRecord>(
    identity.pdsUrl,
    identity.did,
    DECLARATION_COLLECTION
  );
  for (const record of declarations) {
    const repoDid = asString(record.value?.repo)?.trim();
    if (!repoDid || !isDid(repoDid)) continue;
    const slug = record.rkey || repoDid;
    const existing = byDid.get(repoDid) ?? bySlug.get(slug.toLowerCase());
    if (existing) {
      if (!existing.slug) existing.slug = slug;
      if (!existing.createdAt) {
        existing.createdAt = asString(record.value?.createdAt);
      }
      remember(existing);
      continue;
    }
    remember({
      repoDid,
      slug,
      createdAt: asString(record.value?.createdAt),
    });
  }

  // Legacy records predate the `org.tangled.repo.declaration` collection. They
  // are still listed by Tangled, so include them (deduping against the newer
  // records by repo DID or slug) to keep older repos visible.
  const legacyRecords = await listAtRecordsOptional<LegacyRepoRecord>(
    identity.pdsUrl,
    identity.did,
    LEGACY_REPO_COLLECTION
  );
  for (const record of legacyRecords) {
    const repoDid = asString(record.value?.repoDid)?.trim();
    if (!repoDid || !isDid(repoDid)) continue;
    const legacyName = asString(record.value?.name)?.trim();
    const slug = legacyName || record.rkey || repoDid;
    const legacyKnotUrl = normalizeKnotHint(asString(record.value?.knot));
    const legacyDescription = asString(record.value?.description);
    const legacyCreatedAt = asString(record.value?.createdAt);

    const existing = byDid.get(repoDid) ?? bySlug.get(slug.toLowerCase());
    if (existing) {
      if (!existing.slug) existing.slug = slug;
      if (!existing.legacyKnotUrl && legacyKnotUrl) {
        existing.legacyKnotUrl = legacyKnotUrl;
      }
      if (!existing.legacyDescription && legacyDescription) {
        existing.legacyDescription = legacyDescription;
      }
      if (!existing.createdAt && legacyCreatedAt) {
        existing.createdAt = legacyCreatedAt;
      }
      remember(existing);
      continue;
    }
    remember({
      repoDid,
      slug,
      createdAt: legacyCreatedAt,
      legacyKnotUrl,
      legacyDescription,
    });
  }

  const repos = await mapWithConcurrency(
    entries,
    REF_FETCH_CONCURRENCY,
    (entry) =>
      buildListedRepo({
        entry,
        identity,
        owner,
        profileId: profile.id,
        includeRefs,
      })
  );

  const credentialPatch = identityCredentialPatch(credentials, identity);
  return {
    repos,
    updatedCredentials:
      Object.keys(credentialPatch).length > 0 ? credentialPatch : undefined,
  };
}

// ---------------------------------------------------------------------------
// Single-repo refs
// ---------------------------------------------------------------------------

async function getRepoRefs(
  profile: Profile,
  credentials: ProfileCredentials,
  repo: RemoteRepo
): Promise<{ branches: BranchRef[]; tags: BranchRef[]; defaultBranch?: string }> {
  const knotUrl =
    normalizeKnotHint(repo.meta?.knotUrl) ||
    (await resolveRepoKnotUrl(repo.remoteId, profile.knotUrl));
  const bases = uniqueStrings([
    knotUrl,
    profile.baseUrl,
    credentials.pdsUrl,
  ]);

  const record = await readRepoRecord<RepoRefsRecord>(
    bases,
    repo.remoteId,
    REFS_COLLECTION
  );
  if (!record) {
    // Empty repos (or knots that have not published refs yet) are not errors.
    return { branches: [], tags: [] };
  }

  const parsed = parseRefsRecord(record.value);
  return {
    branches: parsed.branches,
    tags: parsed.tags,
    ...(parsed.defaultBranch ? { defaultBranch: parsed.defaultBranch } : {}),
  };
}

// ---------------------------------------------------------------------------
// Repository creation
// ---------------------------------------------------------------------------

async function mintServiceAuthWithRetry(
  profile: IdentityProfile,
  credentials: ProfileCredentials,
  session: TangledSession,
  aud: string,
  lxm: string
): Promise<{ serviceJwt: string; session: TangledSession }> {
  if (session.useOAuth) {
    const serviceJwt = await getServiceAuthToken(session.pdsUrl, '', aud, lxm, session.did);
    return { serviceJwt, session };
  }
  try {
    const serviceJwt = await getServiceAuthToken(session.pdsUrl, session.accessJwt, aud, lxm);
    return { serviceJwt, session };
  } catch (err) {
    if (!isExpiredTokenError(err)) throw err;
    const refreshed = await ensureSession(profile, credentials, { forceRefresh: true });
    const serviceJwt = await getServiceAuthToken(refreshed.pdsUrl, refreshed.accessJwt, aud, lxm);
    return { serviceJwt, session: refreshed };
  }
}

async function createRepo(
  profile: Profile,
  credentials: ProfileCredentials,
  options: CreateRepoOptions
): Promise<{ repo: RemoteRepo; updatedCredentials?: Partial<ProfileCredentials> }> {
  if (profile.readOnly) {
    throw new Error('Tangled: this profile is read-only and cannot create repositories');
  }

  const name = options.name?.trim();
  if (!name) {
    throw new Error('Tangled: a repository name is required');
  }
  const slug = name.toLowerCase();
  const description = options.description?.trim();
  const defaultBranch = options.defaultBranch?.trim() || 'main';

  // Step A: identify the knot we are creating the repo on.
  const knotUrl = normalizeBaseUrl(profile.knotUrl) || DEFAULT_KNOT_URL;
  const knot = await probeTangledKnot(knotUrl);

  // Step B & C: obtain a fresh PDS session and mint a service-auth JWT (auto-retrying on expiry).
  const initialSession = await ensureSession(profile, credentials);
  const { serviceJwt, session } = await mintServiceAuthWithRetry(
    profile,
    credentials,
    initialSession,
    knot.did,
    'org.tangled.repo.createRepo'
  );

  // Step D: create the repository on the knot.
  const createdAt = new Date().toISOString();
  const createBody: Record<string, unknown> = {
    name,
    defaultBranch,
    createdAt,
  };
  if (description) {
    createBody.description = description.slice(0, 140);
  }

  const created = await requestJson<{ did?: unknown }>(
    xrpcUrl(knotUrl, 'org.tangled.repo.createRepo'),
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${serviceJwt}`,
      },
      body: JSON.stringify(createBody),
    },
    `create repository ${name} on ${knotUrl}`
  );
  const repoDid = asString(created?.did)?.trim();
  if (!repoDid) {
    throw new Error(`Tangled: knot ${knotUrl} created "${name}" without returning a DID`);
  }

  // Step E: publish the declaration on the user's PDS so the repo is listed.
  try {
    await putAtRecord(
      session.pdsUrl,
      session.accessJwt,
      session.did,
      DECLARATION_COLLECTION,
      slug,
      {
        $type: DECLARATION_COLLECTION,
        repo: repoDid,
        createdAt: new Date().toISOString(),
      },
      Boolean(session.useOAuth)
    );
  } catch (err) {
    throw new Error(
      `Tangled: repository "${name}" was created on ${knotUrl} (${repoDid}) but publishing its declaration failed: ${errorMessage(err)}`
    );
  }

  // The owner handle is only cosmetic (SSH/web URLs); never fail creation here.
  const handleInput = normalizeHandleInput(profile.username);
  const owner =
    session.handle ||
    (handleInput && !isDid(handleInput) ? handleInput : '') ||
    (await resolveIdentity(profile, credentials)
      .then((identity) => identity.handle)
      .catch(() => '')) ||
    session.did;
  const repo: RemoteRepo = {
    remoteId: repoDid,
    profileId: profile.id,
    provider: 'tangled',
    name,
    fullName: `${owner}/${name}`,
    description: description ?? '',
    isPrivate: false,
    isFork: false,
    isArchived: false,
    defaultBranch,
    cloneUrlHttps: cloneUrlHttpsFor(knotUrl, repoDid),
    cloneUrlSsh: cloneUrlSshFor(owner, slug),
    webUrl: webUrlFor(owner, slug),
    branches: [],
    tags: [],
    meta: {
      repoDid,
      knotUrl,
      knotDid: knot.did,
      slug,
    },
  };

  return {
    repo,
    updatedCredentials:
      Object.keys(session.updatedCredentials).length > 0
        ? session.updatedCredentials
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// Git transport auth
// ---------------------------------------------------------------------------

async function getGitTransportAuth(
  profile: Profile,
  credentials: ProfileCredentials,
  repo: RemoteRepo,
  operation: 'fetch' | 'push'
): Promise<{
  auth: GitTransportAuth;
  updatedCredentials?: Partial<ProfileCredentials>;
}> {
  const owner = normalizeHandleInput(profile.username) || repo.fullName.split('/')[0];
  const sshUrl =
    repo.cloneUrlSsh ||
    cloneUrlSshFor(owner, repo.name);

  if (profile.transport === 'ssh') {
    return {
      auth: {
        remoteUrl: sshUrl,
        ...(profile.sshKeyPath ? { sshKeyPath: profile.sshKeyPath } : {}),
        secretsToRedact: [],
      },
    };
  }

  const knotHint =
    normalizeKnotHint(repo.meta?.knotUrl) ||
    normalizeKnotHint(repo.cloneUrlHttps) ||
    normalizeKnotHint(profile.knotUrl) ||
    DEFAULT_KNOT_URL;
  const repoDid = repo.meta?.repoDid || repo.remoteId;
  // Always construct `<knotOrigin>/<repoDid>` so cached pre-fix URLs with `/repo/<id>/` self-heal.
  const httpsUrl = isDid(repoDid)
    ? cloneUrlHttpsFor(knotHint, repoDid)
    : repo.cloneUrlHttps || cloneUrlHttpsFor(knotHint, repoDid);

  // Public Tangled repos are readable over HTTPS without any credentials.
  if (operation === 'fetch') {
    return {
      auth: {
        remoteUrl: httpsUrl,
        secretsToRedact: [],
      },
    };
  }

  if (profile.readOnly) {
    throw new Error('Tangled: this profile is read-only and cannot push');
  }
  if (
    !credentials.token &&
    !credentials.accessJwt &&
    !credentials.refreshJwt &&
    credentials.authSource !== 'tg-cli' &&
    credentials.authSource !== 'atproto-oauth'
  ) {
    throw new Error(
      'Tangled: pushing requires an ATProto OAuth session, app password, or tg CLI session'
    );
  }

  // Resolve the knot DID authoritatively (meta.knotUrl may be stale or absent).
  const knotUrl =
    normalizeKnotHint(repo.meta?.knotUrl) ||
    (await resolveRepoKnotUrl(repo.remoteId, profile.knotUrl));
  const knot = await probeTangledKnot(knotUrl);

  const initialSession = await ensureSession(profile, credentials);
  const { serviceJwt, session } = await mintServiceAuthWithRetry(
    profile,
    credentials,
    initialSession,
    knot.did,
    'org.tangled.git.receivePack'
  );

  return {
    auth: {
      remoteUrl: httpsUrl,
      httpHeaders: { Authorization: `Bearer ${serviceJwt}` },
      secretsToRedact: [serviceJwt],
    },
    updatedCredentials:
      Object.keys(session.updatedCredentials).length > 0
        ? session.updatedCredentials
        : undefined,
  };
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

async function verifyAuth(
  profile: IdentityProfile,
  credentials: ProfileCredentials
): Promise<VerifyAuthResult> {
  const rawInput = normalizeHandleInput(profile.username || '');
  const identifier = rawInput || profile.did?.trim() || '';
  if (!identifier) {
    return {
      valid: false,
      username: '',
      error: 'Tangled: a handle or DID is required',
    };
  }

  let identity: TangledIdentity;
  try {
    identity = await resolveIdentity(profile, credentials);
  } catch (err) {
    return { valid: false, username: rawInput, error: errorMessage(err) };
  }

  const identityPatch = identityCredentialPatch(credentials, identity);

  // ATProto OAuth session verification: confirm saved OAuth session can be restored.
  if (credentials.authSource === 'atproto-oauth' && !profile.readOnly) {
    try {
      const ok = oauthBridge ? await oauthBridge.hasSession(identity.did) : false;
      if (!ok) {
        return {
          valid: false,
          username: identity.handle || rawInput,
          did: identity.did,
          pdsUrl: identity.pdsUrl,
          error: 'ATProto OAuth session expired or revoked. Sign out and sign in again with ATProto.',
        };
      }
      const describe = await describeRepo(identity.pdsUrl, identity.did);
      const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, identity.did);
      return {
        valid: true,
        username: asString(describe.handle) || identity.handle || rawInput,
        did: identity.did,
        avatarUrl,
        pdsUrl: identity.pdsUrl,
        updatedCredentials:
          Object.keys(identityPatch).length > 0 ? identityPatch : undefined,
      };
    } catch (err) {
      return {
        valid: false,
        username: identity.handle || rawInput,
        did: identity.did,
        pdsUrl: identity.pdsUrl,
        error: errorMessage(err),
      };
    }
  }

  // Dynamic tg CLI session verification: pull a fresh access token from local `tg`.
  if (credentials.authSource === 'tg-cli' && !profile.readOnly) {
    try {
      const freshJwt = await fetchTgCliAccessToken(credentials.tgAccount || identity.did);
      const describe = await describeRepo(identity.pdsUrl, identity.did);
      const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, identity.did);
      return {
        valid: true,
        username: asString(describe.handle) || identity.handle || rawInput,
        did: identity.did,
        avatarUrl,
        pdsUrl: identity.pdsUrl,
        updatedCredentials: {
          ...identityPatch,
          accessJwt: freshJwt,
          pdsUrl: identity.pdsUrl,
          did: identity.did,
        },
      };
    } catch (err) {
      return {
        valid: false,
        username: identity.handle || rawInput,
        did: identity.did,
        pdsUrl: identity.pdsUrl,
        error: errorMessage(err),
      };
    }
  }

  // Public / read-only verification: the account just has to exist on its PDS.
  if (profile.readOnly || !credentials.token) {
    try {
      const describe = await describeRepo(identity.pdsUrl, identity.did);
      const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, identity.did);
      return {
        valid: true,
        username: asString(describe.handle) || identity.handle || rawInput,
        did: identity.did,
        avatarUrl,
        pdsUrl: identity.pdsUrl,
        updatedCredentials:
          Object.keys(identityPatch).length > 0 ? identityPatch : undefined,
      };
    } catch (err) {
      return {
        valid: false,
        username: identity.handle || rawInput,
        did: identity.did,
        pdsUrl: identity.pdsUrl,
        error: errorMessage(err),
      };
    }
  }

  // App-password verification: exchange it for a real PDS session.
  try {
    const session = await createAtSession(
      identity.pdsUrl,
      isDid(identifier) ? identity.did : identifier,
      credentials.token
    );
    const did = session.did || identity.did;
    const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, did);
    return {
      valid: true,
      username: asString(session.handle) || identity.handle || rawInput,
      did,
      avatarUrl,
      pdsUrl: identity.pdsUrl,
      updatedCredentials: {
        ...identityPatch,
        accessJwt: session.accessJwt,
        ...(asString(session.refreshJwt)
          ? { refreshJwt: asString(session.refreshJwt) }
          : {}),
        pdsUrl: identity.pdsUrl,
        did,
      },
    };
  } catch (err) {
    return {
      valid: false,
      username: identity.handle || rawInput,
      did: identity.did,
      pdsUrl: identity.pdsUrl,
      error: errorMessage(err),
    };
  }
}

// ---------------------------------------------------------------------------
// Knot probing & SSH keys
// ---------------------------------------------------------------------------

/** Probe an Tangled knot's `org.tangled.knot.describeKnot` endpoint. */
export async function probeTangledKnot(knotUrl: string): Promise<TangledKnotInfo> {
  const base = normalizeBaseUrl(knotUrl) || DEFAULT_KNOT_URL;
  const data = await requestJson<{
    did?: unknown;
    version?: unknown;
    capabilities?: unknown;
  }>(
    xrpcUrl(base, 'org.tangled.knot.describeKnot'),
    { headers: { accept: 'application/json' } },
    `describe knot ${base}`
  );

  const did = asString(data?.did)?.trim();
  if (!did) {
    throw new Error(`Tangled: knot ${base} did not report a DID`);
  }

  const capabilities = Array.isArray(data?.capabilities)
    ? data.capabilities.filter((value): value is string => typeof value === 'string')
    : [];

  return {
    knotUrl: base,
    did,
    version: asString(data?.version) ?? '',
    capabilities,
  };
}

export interface TangledSshKey {
  rkey: string;
  name: string;
  publicKey: string;
  createdAt: string;
}

/** List the SSH public keys registered on the profile's Tangled account. */
export async function listTangledSshKeys(
  profile: IdentityProfile,
  credentials: ProfileCredentials
): Promise<TangledSshKey[]> {
  const identity = await resolveIdentity(profile, credentials);
  const records = await listAtRecordsOptional<{
    name?: unknown;
    publicKey?: unknown;
    createdAt?: unknown;
  }>(identity.pdsUrl, identity.did, SSH_KEY_COLLECTION);

  return records
    .map((record) => ({
      rkey: record.rkey,
      name: asString(record.value?.name) ?? record.rkey,
      publicKey: asString(record.value?.publicKey) ?? '',
      createdAt: asString(record.value?.createdAt) ?? '',
    }))
    .filter((key) => key.publicKey.length > 0);
}

/**
 * Register a new SSH public key on the profile's Tangled account.
 * The PDS assigns the record key (a TID).
 */
export async function registerTangledSshKey(
  profile: IdentityProfile,
  credentials: ProfileCredentials,
  name: string,
  publicKey: string
): Promise<{ uri: string }> {
  if (profile.readOnly) {
    throw new Error('Tangled: this profile is read-only and cannot register SSH keys');
  }

  const trimmedName = name.trim();
  const trimmedKey = publicKey.trim();
  if (!trimmedName) {
    throw new Error('Tangled: an SSH key name is required');
  }
  if (!trimmedKey) {
    throw new Error('Tangled: an SSH public key is required');
  }

  const session = await ensureSession(profile, credentials);
  const result = await putAtRecord(
    session.pdsUrl,
    session.accessJwt,
    session.did,
    SSH_KEY_COLLECTION,
    undefined,
    {
      $type: SSH_KEY_COLLECTION,
      name: trimmedName.slice(0, 255),
      publicKey: trimmedKey,
      usages: ['auth', 'sign'],
      createdAt: new Date().toISOString(),
    },
    Boolean(session.useOAuth)
  );

  return { uri: result.uri };
}

// ---------------------------------------------------------------------------
// Set default branch
// ---------------------------------------------------------------------------

async function setDefaultBranch(
  profile: Profile,
  credentials: ProfileCredentials,
  repo: RemoteRepo,
  branch: string
): Promise<{ updatedCredentials?: Partial<ProfileCredentials> }> {
  if (profile.readOnly) {
    throw new Error('Tangled: read-only profile cannot update default branch');
  }
  const repoDid = repo.meta?.repoDid || repo.remoteId;
  const knotUrl = normalizeBaseUrl(repo.meta?.knotUrl || profile.knotUrl) || DEFAULT_KNOT_URL;
  const knot = await probeTangledKnot(knotUrl);
  const initialSession = await ensureSession(profile, credentials);
  const { serviceJwt, session } = await mintServiceAuthWithRetry(
    profile,
    credentials,
    initialSession,
    knot.did,
    'org.tangled.git.setDefaultBranch'
  );
  await requestJson(
    xrpcUrl(knotUrl, 'org.tangled.git.setDefaultBranch'),
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${serviceJwt}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ repo: repoDid, branch }),
    },
    `setDefaultBranch ${repoDid} -> ${branch}`
  );
  return {
    updatedCredentials:
      Object.keys(session.updatedCredentials).length > 0
        ? session.updatedCredentials
        : undefined,
  };
}

/** Resolve handle, PDS URL, and avatar for an ATProto DID or handle (used by auth flows). */
export async function resolveAtprotoAccount(
  identifier: string,
  pdsHint?: string
): Promise<{
  did: string;
  handle: string;
  pdsUrl: string;
  avatarUrl?: string;
}> {
  const identity = await resolveIdentity(
    {
      username: identifier,
      did: isDid(identifier) ? identifier : undefined,
      baseUrl: pdsHint,
      readOnly: true,
    },
    {}
  );
  const describe = await describeRepo(identity.pdsUrl, identity.did).catch(() => ({
    handle: undefined,
  }));
  const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, identity.did);
  return {
    did: identity.did,
    handle: asString(describe.handle) || identity.handle || identity.did,
    pdsUrl: identity.pdsUrl,
    avatarUrl,
  };
}

/** Verify an ATProto handle/DID + App Password directly against the user's PDS. */
export async function loginAtprotoWithPassword(
  identifier: string,
  password: string,
  pdsHint?: string
): Promise<{
  did: string;
  handle: string;
  pdsUrl: string;
  avatarUrl?: string;
  accessJwt: string;
  refreshJwt?: string;
}> {
  const cleanedId = normalizeHandleInput(identifier);
  if (!cleanedId || !password.trim()) {
    throw new Error('ATProto handle (or DID) and App Password are required.');
  }
  const identity = await resolveIdentity(
    {
      username: cleanedId,
      did: isDid(cleanedId) ? cleanedId : undefined,
      baseUrl: pdsHint,
      readOnly: false,
    },
    {}
  );
  const session = await createAtSession(
    identity.pdsUrl,
    isDid(cleanedId) ? identity.did : cleanedId,
    password.trim()
  );
  const did = session.did || identity.did;
  const avatarUrl = await lookupAvatarUrl(identity.pdsUrl, did);
  return {
    did,
    handle: asString(session.handle) || identity.handle || cleanedId,
    pdsUrl: identity.pdsUrl,
    avatarUrl,
    accessJwt: session.accessJwt,
    refreshJwt: asString(session.refreshJwt),
  };
}

// ---------------------------------------------------------------------------
// Provider export
// ---------------------------------------------------------------------------

export const tangledProvider: GitProvider = {
  supportsPrivateRepos: false,
  verifyAuth,
  listRepos,
  getRepoRefs,
  createRepo,
  setDefaultBranch,
  getGitTransportAuth,
};
