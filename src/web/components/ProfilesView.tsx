import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  GitCompareArrows,
  KeyRound,
  Loader2,
  LogIn,
  Pencil,
  Plus,
  Server,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  CreateProfileInput,
  GhCliStatus,
  GitHubDeviceFlowPoll,
  GitHubDeviceFlowStart,
  Profile,
  ProviderType,
  TangledKnotInfo,
  TransportMode,
  UpdateProfileInput,
} from '../../shared/types';
import { api, type LocalSshKeyInfo, type TangledSshKeyRecord } from '../lib/api';
import { ProviderIcon, providerLabel } from './ProviderIcon';

export interface ProfilesViewProps {
  profiles: Profile[];
  initialProvider?: ProviderType;
  onProfilesChanged: () => Promise<void>;
  onNavigateCompare: () => void;
}

type GitHubMode = 'gh' | 'pat' | 'oauth' | 'public';
type TangledMode = 'app' | 'public';
type TokenMode = 'token' | 'public';
type Banner = { tone: 'success' | 'danger'; message: string };

interface DeviceState extends GitHubDeviceFlowStart {
  status: GitHubDeviceFlowPoll['status'];
  expiresAt: number;
  error?: string;
}

interface KnotProbeState {
  status: 'idle' | 'loading' | 'ok' | 'error';
  info?: TangledKnotInfo;
  error?: string;
}

// ---------------------------------------------------------------------------
// Shared primitives
// ---------------------------------------------------------------------------

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Unexpected error.';
}

function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function normalizePublicKey(key: string): string {
  return key.trim().split(/\s+/).slice(0, 2).join(' ');
}

const GITHUB_MODES: Array<{ value: GitHubMode; title: string; description: string }> = [
  { value: 'gh', title: 'gh CLI', description: 'Import an existing login' },
  { value: 'pat', title: 'Access token', description: 'Paste a personal access token' },
  { value: 'oauth', title: 'Device flow', description: 'Authorize in the browser' },
  { value: 'public', title: 'Public only', description: 'Read-only, no token' },
];

const TANGLED_TRANSPORTS: Array<{
  value: TransportMode;
  title: string;
  description: string;
}> = [
  {
    value: 'https',
    title: 'HTTPS (Service-Auth JWT — automatic)',
    description:
      'Recommended. GitSync mints a short-lived service JWT from your ATProto session for every push.',
  },
  {
    value: 'ssh',
    title: 'SSH (Registered key)',
    description: 'Push over SSH using a local key registered to your Tangled account.',
  },
];

const PROVIDER_TABS: Array<{ value: ProviderType; label: string }> = [
  { value: 'github', label: 'GitHub' },
  { value: 'tangled', label: 'Tangled.org' },
  { value: 'gitea', label: 'Forgejo / Gitea' },
  { value: 'gitlab', label: 'GitLab' },
];

function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  full,
}: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  full?: boolean;
}) {
  return (
    <div className={full ? 'sm:col-span-2 space-y-1.5' : 'space-y-1.5'}>
      <label
        htmlFor={htmlFor}
        className="block text-[12px] font-medium"
        style={{ color: 'var(--fg-secondary)' }}
      >
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-[11.5px]" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      ) : hint ? (
        <p className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
          {hint}
        </p>
      ) : null}
    </div>
  );
}

function PasswordInput({
  id,
  value,
  onChange,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        className="gs-input pr-10"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
      />
      <button
        type="button"
        onClick={() => setVisible((v) => !v)}
        className="gs-btn gs-btn-ghost gs-btn-sm absolute right-1 top-1/2 -translate-y-1/2 !h-7 !w-7 !px-0"
        aria-label={visible ? 'Hide value' : 'Show value'}
        title={visible ? 'Hide value' : 'Show value'}
      >
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex p-0.5 rounded-[8px] border"
      style={{ background: 'var(--bg-muted)', borderColor: 'var(--border)' }}
    >
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            className="px-2.5 h-7 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer"
            style={{
              background: active ? 'var(--bg)' : 'transparent',
              color: active ? 'var(--fg)' : 'var(--fg-secondary)',
              border: `1px solid ${active ? 'var(--border)' : 'transparent'}`,
              boxShadow: active ? 'var(--shadow-sm)' : 'none',
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="gs-btn gs-btn-sm shrink-0"
      aria-label={label}
      title={label}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

function CommandBox({ command, label }: { command: string; label: string }) {
  return (
    <div
      className="rounded-[7px] border p-2.5 flex items-center gap-2"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <Terminal size={14} className="shrink-0" style={{ color: 'var(--fg-muted)' }} />
      <code className="flex-1 font-mono text-[12px] min-w-0 truncate" style={{ color: 'var(--fg)' }}>
        {command}
      </code>
      <CopyButton value={command} label={label} />
    </div>
  );
}

function FormError({ message }: { message: string }) {
  return (
    <p
      className="flex items-start gap-1.5 text-[12.5px] leading-snug"
      style={{ color: 'var(--danger)' }}
      role="alert"
    >
      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
      <span>{message}</span>
    </p>
  );
}

function TransportPicker({
  transport,
  onTransportChange,
  sshKeyPath,
  onSshKeyPathChange,
  localKeys,
}: {
  transport: TransportMode;
  onTransportChange: (value: TransportMode) => void;
  sshKeyPath: string;
  onSshKeyPathChange: (value: string) => void;
  localKeys: LocalSshKeyInfo[];
}) {
  const usableKeys = localKeys.filter((key) => Boolean(key.privateKeyPath));
  return (
    <div className="space-y-1.5">
      <span className="block text-[12px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
        Transport
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Transport"
          value={transport}
          onChange={onTransportChange}
          options={[
            { value: 'https', label: 'HTTPS' },
            { value: 'ssh', label: 'SSH' },
          ]}
        />
        {transport === 'ssh' && (
          <select
            className="gs-select flex-1 min-w-[200px]"
            value={sshKeyPath}
            onChange={(e) => onSshKeyPathChange(e.target.value)}
            aria-label="Local SSH private key"
          >
            <option value="">Select a local ~/.ssh key…</option>
            {usableKeys.map((key) => (
              <option key={key.privateKeyPath} value={key.privateKeyPath}>
                {key.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {transport === 'ssh' && usableKeys.length === 0 && (
        <p className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
          No private keys found in ~/.ssh. Generate one with <code>ssh-keygen -t ed25519</code>.
        </p>
      )}
    </div>
  );
}

function SubmitButton({
  busy,
  busyLabel,
  label,
  icon,
  type = 'submit',
  onClick,
}: {
  busy: boolean;
  busyLabel: string;
  label: string;
  icon?: ReactNode;
  type?: 'submit' | 'button';
  onClick?: () => void;
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={busy}
      className="gs-btn gs-btn-primary"
    >
      {busy ? <Loader2 size={14} className="animate-spin" /> : (icon ?? null)}
      {busy ? busyLabel : label}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Inline profile editor
// ---------------------------------------------------------------------------

function EditProfileForm({
  profile,
  localKeys,
  onSaved,
  onCancel,
}: {
  profile: Profile;
  localKeys: LocalSshKeyInfo[];
  onSaved: (updated: Profile) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(profile.name);
  const [transport, setTransport] = useState<TransportMode>(profile.transport);
  const [sshKeyPath, setSshKeyPath] = useState(profile.sshKeyPath ?? '');
  const [knotUrl, setKnotUrl] = useState(profile.knotUrl ?? '');
  const [baseUrl, setBaseUrl] = useState(profile.baseUrl ?? '');
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Profile name is required.');
      return;
    }

    const patch: UpdateProfileInput = {
      name: trimmedName,
      transport,
      sshKeyPath: transport === 'ssh' ? sshKeyPath.trim() : '',
      baseUrl: baseUrl.trim(),
    };
    if (profile.provider === 'tangled') {
      patch.knotUrl = knotUrl.trim() || 'https://knot1.tangled.sh';
    }
    if (token.trim()) {
      patch.token = token.trim();
      if (profile.readOnly) patch.readOnly = false;
    }

    setSaving(true);
    setError(null);
    try {
      const res = await api.updateProfile(profile.id, patch);
      await onSaved(res.profile);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  const baseUrlLabel =
    profile.provider === 'github'
      ? 'Custom API URL (GitHub Enterprise)'
      : profile.provider === 'tangled'
        ? 'Custom PDS URL'
        : 'Instance URL';
  const baseUrlPlaceholder =
    profile.provider === 'github'
      ? 'https://github.example.com/api/v3'
      : profile.provider === 'tangled'
        ? 'https://bsky.social'
        : 'https://codeberg.org';

  return (
    <form
      onSubmit={(e) => void submit(e)}
      className="px-4 pb-4 pt-3 border-t space-y-3"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Profile name" htmlFor={`edit-name-${profile.id}`}>
          <input
            id={`edit-name-${profile.id}`}
            className="gs-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
          />
        </Field>

        {profile.provider === 'tangled' && (
          <Field
            label="Default Knot URL"
            htmlFor={`edit-knot-${profile.id}`}
            hint="Tangled Knot that hosts your repositories."
          >
            <input
              id={`edit-knot-${profile.id}`}
              className="gs-input font-mono"
              value={knotUrl}
              onChange={(e) => setKnotUrl(e.target.value)}
              placeholder="https://knot1.tangled.sh"
              autoComplete="off"
              spellCheck={false}
            />
          </Field>
        )}

        <Field
          label={baseUrlLabel}
          htmlFor={`edit-base-${profile.id}`}
          hint={
            profile.provider === 'tangled'
              ? 'Leave blank to auto-discover the PDS from your handle.'
              : 'Leave blank to use the provider default.'
          }
        >
          <input
            id={`edit-base-${profile.id}`}
            className="gs-input font-mono"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={baseUrlPlaceholder}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>

        <div className="space-y-1.5">
          <TransportPicker
            transport={transport}
            onTransportChange={setTransport}
            sshKeyPath={sshKeyPath}
            onSshKeyPathChange={setSshKeyPath}
            localKeys={localKeys}
          />
        </div>

        <Field
          label={profile.readOnly ? 'Token (upgrade to read-write)' : 'Replace stored token'}
          htmlFor={`edit-token-${profile.id}`}
          hint="Leave blank to keep the token already stored."
          full
        >
          <PasswordInput
            id={`edit-token-${profile.id}`}
            value={token}
            onChange={setToken}
            placeholder={profile.hasCredentials ? '•••••••• (stored)' : 'Paste a new token'}
          />
        </Field>
      </div>

      {error && <FormError message={error} />}

      <div className="flex items-center gap-2">
        <button type="submit" disabled={saving} className="gs-btn gs-btn-primary gs-btn-sm">
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={saving}
          className="gs-btn gs-btn-ghost gs-btn-sm"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Tangled SSH key manager
// ---------------------------------------------------------------------------

function TangledKeyManager({
  profile,
  localKeys,
}: {
  profile: Profile;
  localKeys: LocalSshKeyInfo[];
}) {
  const [keys, setKeys] = useState<TangledSshKeyRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [registering, setRegistering] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await api.listTangledSshKeys(profile.id);
      setKeys(res.keys);
    } catch (err) {
      setError(errorMessage(err));
      setKeys([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.id]);

  async function register(key: LocalSshKeyInfo) {
    setRegistering(key.name);
    setError(null);
    setNotice(null);
    try {
      await api.registerTangledSshKey(profile.id, key.name, key.publicKey);
      setNotice(`Registered ${key.name} on Tangled.`);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRegistering(null);
    }
  }

  const registeredFingerprints = new Set(
    (keys ?? []).map((key) => normalizePublicKey(key.publicKey))
  );

  return (
    <div
      className="px-4 pb-4 pt-3 border-t space-y-3"
      style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] font-medium" style={{ color: 'var(--fg)' }}>
          <KeyRound size={13} style={{ color: 'var(--fg-muted)' }} />
          Tangled SSH Keys
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="gs-btn gs-btn-ghost gs-btn-sm"
        >
          {loading ? <Loader2 size={13} className="animate-spin" /> : null}
          Refresh
        </button>
      </div>

      {error && <FormError message={error} />}
      {notice && (
        <p className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--success)' }}>
          <CheckCircle2 size={13} />
          {notice}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
            Registered on Tangled
          </div>
          {loading && !keys ? (
            <div className="flex items-center gap-1.5 text-[12px]" style={{ color: 'var(--fg-muted)' }}>
              <Loader2 size={12} className="animate-spin" />
              Loading keys…
            </div>
          ) : (keys ?? []).length === 0 ? (
            <p className="text-[12px]" style={{ color: 'var(--fg-muted)' }}>
              No SSH keys registered on this account yet.
            </p>
          ) : (
            <ul className="space-y-1">
              {(keys ?? []).map((key) => (
                <li
                  key={key.rkey}
                  className="flex items-center justify-between gap-2 rounded-[6px] border px-2 py-1.5"
                  style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                >
                  <span className="min-w-0">
                    <span className="block text-[12px] font-medium truncate" style={{ color: 'var(--fg)' }}>
                      {key.name}
                    </span>
                    <span className="block font-mono text-[10.5px] truncate" style={{ color: 'var(--fg-muted)' }}>
                      {key.rkey}
                    </span>
                  </span>
                  <span className="font-mono text-[10.5px] shrink-0" style={{ color: 'var(--fg-muted)' }}>
                    {key.createdAt ? new Date(key.createdAt).toLocaleDateString() : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
            Local ~/.ssh keys
          </div>
          {localKeys.length === 0 ? (
            <p className="text-[12px]" style={{ color: 'var(--fg-muted)' }}>
              No public keys found in ~/.ssh.
            </p>
          ) : (
            <ul className="space-y-1">
              {localKeys.map((key) => {
                const alreadyRegistered = registeredFingerprints.has(normalizePublicKey(key.publicKey));
                const busy = registering === key.name;
                return (
                  <li
                    key={key.name}
                    className="flex items-center justify-between gap-2 rounded-[6px] border px-2 py-1.5"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
                  >
                    <span className="min-w-0">
                      <span className="block text-[12px] font-medium truncate" style={{ color: 'var(--fg)' }}>
                        {key.name}
                      </span>
                      <span className="block font-mono text-[10.5px] truncate" style={{ color: 'var(--fg-muted)' }}>
                        {key.publicKey.split(/\s+/).slice(0, 2).join(' ')}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void register(key)}
                      disabled={alreadyRegistered || busy}
                      className={alreadyRegistered ? 'gs-btn gs-btn-sm shrink-0' : 'gs-btn gs-btn-primary gs-btn-sm shrink-0'}
                      title={
                        alreadyRegistered
                          ? 'This public key is already registered'
                          : `Register ${key.name} on Tangled`
                      }
                    >
                      {busy ? (
                        <Loader2 size={12} className="animate-spin" />
                      ) : alreadyRegistered ? (
                        <Check size={12} />
                      ) : (
                        <Upload size={12} />
                      )}
                      {busy ? 'Registering…' : alreadyRegistered ? 'Registered' : 'Register'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <p className="text-[11.5px] leading-snug" style={{ color: 'var(--fg-muted)' }}>
        Registering a key publishes its public half to your Tangled account. SSH transport pushes
        will then use the matching private key on this machine.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GitHub connection panel
// ---------------------------------------------------------------------------

function GitHubPanel({
  ghStatus,
  ghDetecting,
  ghDetectError,
  localKeys,
  onConnected,
}: {
  ghStatus: GhCliStatus | null;
  ghDetecting: boolean;
  ghDetectError: string | null;
  localKeys: LocalSshKeyInfo[];
  onConnected: (message: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<GitHubMode>('pat');
  const [modeTouched, setModeTouched] = useState(false);
  const [transport, setTransport] = useState<TransportMode>('https');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [ghName, setGhName] = useState('');
  const [patName, setPatName] = useState('');
  const [patToken, setPatToken] = useState('');
  const [patBaseUrl, setPatBaseUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [oauthName, setOauthName] = useState('');
  const [device, setDevice] = useState<DeviceState | null>(null);
  const [deviceToken, setDeviceToken] = useState<string | null>(null);
  const [deviceUsername, setDeviceUsername] = useState('');
  const [deviceSaving, setDeviceSaving] = useState(false);
  const [startingDevice, setStartingDevice] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const [publicName, setPublicName] = useState('');
  const [publicUsername, setPublicUsername] = useState('');
  const savedTokenRef = useRef<string | null>(null);

  const ghDetected = Boolean(ghStatus?.available && ghStatus.authenticated);

  useEffect(() => {
    if (!modeTouched && ghDetected) setMode('gh');
  }, [ghDetected, modeTouched]);

  useEffect(() => {
    if (!device) return;
    if (device.status !== 'pending' && device.status !== 'slow_down') return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [device]);

  useEffect(() => {
    if (!device) return;
    if (device.status !== 'pending' && device.status !== 'slow_down') return;
    let cancelled = false;
    let timer: number | undefined;

    async function tick() {
      if (cancelled || !device) return;
      if (Date.now() >= device.expiresAt) {
        setDevice((d) =>
          d ? { ...d, status: 'expired', error: 'The device code expired. Start a new login.' } : d
        );
        return;
      }
      try {
        const res = await api.pollGitHubDeviceFlow(
          clientId.trim() || undefined,
          device.deviceCode
        );
        if (cancelled) return;
        if (res.status === 'complete' && res.token) {
          setDevice((d) => (d ? { ...d, status: 'complete', error: undefined } : d));
          setDeviceToken(res.token);
          setDeviceUsername(res.username ?? '');
          return;
        }
        if (res.status === 'pending') {
          timer = window.setTimeout(tick, Math.max(device.interval, 5) * 1000);
          return;
        }
        if (res.status === 'slow_down') {
          setDevice((d) => (d ? { ...d, status: 'slow_down', interval: d.interval + 5 } : d));
          timer = window.setTimeout(tick, Math.max(device.interval + 5, 5) * 1000);
          return;
        }
        setDevice((d) =>
          d ? { ...d, status: res.status, error: res.error ?? 'GitHub authorization failed.' } : d
        );
      } catch (err) {
        if (cancelled) return;
        setDevice((d) => (d ? { ...d, status: 'error', error: errorMessage(err) } : d));
      }
    }

    timer = window.setTimeout(tick, Math.max(device.interval, 5) * 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.deviceCode, device?.status, device?.interval, clientId]);

  useEffect(() => {
    if (!device || device.status !== 'complete' || !deviceToken) return;
    // StrictMode-safe: save exactly once per authorized token.
    if (savedTokenRef.current === deviceToken) return;
    savedTokenRef.current = deviceToken;

    const name =
      oauthName.trim() ||
      (deviceUsername ? `GitHub (${deviceUsername})` : 'GitHub (Device Flow)');

    setDeviceSaving(true);
    void (async () => {
      try {
        const res = await api.createProfile({
          name,
          provider: 'github',
          username: deviceUsername,
          token: deviceToken,
          transport,
          sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined,
          readOnly: false,
        });
        await onConnected(`Connected ${res.profile.name} via GitHub Device Flow.`);
        setDevice(null);
        setDeviceToken(null);
        setDeviceUsername('');
      } catch (err) {
        setDevice((d) => (d ? { ...d, status: 'error', error: errorMessage(err) } : d));
      } finally {
        setDeviceSaving(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.status, deviceToken]);

  function chooseMode(next: GitHubMode) {
    setMode(next);
    setModeTouched(true);
    setFormError(null);
  }

  async function handleGhImport() {
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.importGhCli({
        name: ghName.trim() || undefined,
        transport,
        sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined,
      });
      await onConnected(`Imported ${res.profile.name} from the gh CLI.`);
      setGhName('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handlePatSubmit(e: FormEvent) {
    e.preventDefault();
    if (!patToken.trim()) {
      setFormError('A personal access token is required.');
      return;
    }
    const input: CreateProfileInput = {
      name: patName.trim() || 'GitHub (PAT)',
      provider: 'github',
      token: patToken.trim(),
      baseUrl: patBaseUrl.trim() || undefined,
      transport,
      sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined,
      readOnly: false,
    };
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(`Connected ${res.profile.name} with a personal access token.`);
      setPatName('');
      setPatToken('');
      setPatBaseUrl('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function startDeviceFlow() {
    setStartingDevice(true);
    setFormError(null);
    try {
      const res = await api.startGitHubDeviceFlow(clientId.trim() || undefined);
      setClock(Date.now());
      setDevice({
        ...res,
        status: 'pending',
        expiresAt: Date.now() + res.expiresIn * 1000,
      });
      setDeviceToken(null);
      setDeviceUsername('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setStartingDevice(false);
    }
  }

  async function handlePublicSubmit(e: FormEvent) {
    e.preventDefault();
    if (!publicUsername.trim()) {
      setFormError('A GitHub username is required.');
      return;
    }
    const input: CreateProfileInput = {
      name: publicName.trim() || `GitHub (${publicUsername.trim()})`,
      provider: 'github',
      username: publicUsername.trim(),
      readOnly: true,
    };
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(`Connected ${res.profile.name} as a read-only public profile.`);
      setPublicName('');
      setPublicUsername('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const remainingSeconds = device ? Math.ceil((device.expiresAt - clock) / 1000) : 0;
  const deviceActive = device?.status === 'pending' || device?.status === 'slow_down';
  const deviceFailed = device?.status === 'error' || device?.status === 'expired';

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
        Connect a GitHub account by importing an existing <code>gh</code> login, pasting a token,
        authorizing with a browser code, or inspecting public repositories with no credentials.
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {GITHUB_MODES.map((option) => {
          const active = mode === option.value;
          const highlighted = option.value === 'gh' && ghDetected;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => chooseMode(option.value)}
              aria-pressed={active}
              className="rounded-[7px] border px-2.5 py-2 text-left transition-colors cursor-pointer"
              style={{
                borderColor: active
                  ? 'var(--accent)'
                  : highlighted
                    ? 'var(--success-border)'
                    : 'var(--border)',
                background: active
                  ? 'var(--accent-soft)'
                  : highlighted
                    ? 'var(--success-soft)'
                    : 'var(--bg)',
              }}
            >
              <span
                className="block text-[12.5px] font-medium"
                style={{ color: active ? 'var(--accent-fg)' : 'var(--fg)' }}
              >
                {option.title}
              </span>
              <span className="block text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--fg-muted)' }}>
                {highlighted && !active ? 'Detected on this machine' : option.description}
              </span>
            </button>
          );
        })}
      </div>

      {mode === 'gh' && (
        <div className="space-y-3">
          {ghDetecting ? (
            <p className="flex items-center gap-1.5 text-[12.5px]" style={{ color: 'var(--fg-muted)' }}>
              <Loader2 size={13} className="animate-spin" />
              Checking for the GitHub CLI…
            </p>
          ) : ghStatus?.available && ghStatus.authenticated ? (
            <>
              <div
                className="flex flex-wrap items-center gap-2 rounded-[7px] border px-3 py-2"
                style={{ borderColor: 'var(--success-border)', background: 'var(--success-soft)' }}
              >
                <BadgeCheck size={15} style={{ color: 'var(--success)' }} className="shrink-0" />
                <span className="text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                  Detected an authenticated gh CLI session
                </span>
                {ghStatus.username && (
                  <span className="font-mono text-[12.5px] font-medium" style={{ color: 'var(--success)' }}>
                    @{ghStatus.username}
                  </span>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Profile label" htmlFor="gh-name" hint="Optional. Defaults to GitHub (username).">
                  <input
                    id="gh-name"
                    className="gs-input"
                    value={ghName}
                    onChange={(e) => setGhName(e.target.value)}
                    placeholder={ghStatus.username ? `GitHub (${ghStatus.username})` : 'GitHub'}
                    autoComplete="off"
                  />
                </Field>
                <div className="space-y-1.5">
                  <TransportPicker
                    transport={transport}
                    onTransportChange={setTransport}
                    sshKeyPath={sshKeyPath}
                    onSshKeyPathChange={setSshKeyPath}
                    localKeys={localKeys}
                  />
                </div>
              </div>
              <SubmitButton
                type="button"
                onClick={() => void handleGhImport()}
                busy={busy}
                busyLabel="Importing…"
                label="Import from gh CLI"
                icon={<Terminal size={14} />}
              />
            </>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                  The GitHub CLI is {ghStatus?.available ? 'installed but not logged in' : 'not installed'}
                  {ghDetectError ? ` (detection failed: ${ghDetectError})` : ''}. Run this exact command,
                  then return here:
                </p>
                <CommandBox command="gh auth login" label="Copy gh auth login command" />
                {!ghStatus?.available && (
                  <p className="text-[12px]" style={{ color: 'var(--fg-muted)' }}>
                    Install it from{' '}
                    <a
                      href="https://cli.github.com/"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-0.5 font-medium"
                      style={{ color: 'var(--accent-fg)' }}
                    >
                      cli.github.com
                      <ExternalLink size={11} />
                    </a>{' '}
                    or use an access token instead.
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={() => chooseMode('pat')}
                className="gs-btn gs-btn-sm"
              >
                Use an access token instead
              </button>
            </>
          )}
        </div>
      )}

      {mode === 'pat' && (
        <form onSubmit={(e) => void handlePatSubmit(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Profile label" htmlFor="pat-name" hint="Optional. Defaults to GitHub (PAT).">
              <input
                id="pat-name"
                className="gs-input"
                value={patName}
                onChange={(e) => setPatName(e.target.value)}
                placeholder="GitHub"
                autoComplete="off"
              />
            </Field>
            <Field
              label="Personal access token"
              htmlFor="pat-token"
              hint={
                <>
                  Needs <code>repo</code> and <code>read:user</code> scopes.{' '}
                  <a
                    href="https://github.com/settings/tokens/new?scopes=repo,read:user&description=GitSync"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-0.5 font-medium"
                    style={{ color: 'var(--accent-fg)' }}
                  >
                    Create a token
                    <ExternalLink size={11} />
                  </a>
                </>
              }
            >
              <PasswordInput
                id="pat-token"
                value={patToken}
                onChange={setPatToken}
                placeholder="ghp_… or github_pat_…"
              />
            </Field>
            <Field
              label="Custom API URL (optional)"
              htmlFor="pat-base"
              hint="For GitHub Enterprise, e.g. https://github.example.com/api/v3."
            >
              <input
                id="pat-base"
                className="gs-input font-mono"
                value={patBaseUrl}
                onChange={(e) => setPatBaseUrl(e.target.value)}
                placeholder="https://api.github.com"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <div className="space-y-1.5">
              <TransportPicker
                transport={transport}
                onTransportChange={setTransport}
                sshKeyPath={sshKeyPath}
                onSshKeyPathChange={setSshKeyPath}
                localKeys={localKeys}
              />
            </div>
          </div>
          {formError && <FormError message={formError} />}
          <SubmitButton
            busy={busy}
            busyLabel="Verifying token…"
            label="Connect GitHub"
            icon={<ShieldCheck size={14} />}
          />
        </form>
      )}

      {mode === 'oauth' && (
        <div className="space-y-3">
          {!device ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field
                  label="OAuth Client ID (optional)"
                  htmlFor="oauth-client"
                  hint="Leave blank to use GITHUB_CLIENT_ID configured on the server."
                >
                  <input
                    id="oauth-client"
                    className="gs-input font-mono"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder="Iv1.…"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </Field>
                <Field label="Profile label" htmlFor="oauth-name" hint="Optional.">
                  <input
                    id="oauth-name"
                    className="gs-input"
                    value={oauthName}
                    onChange={(e) => setOauthName(e.target.value)}
                    placeholder="GitHub"
                    autoComplete="off"
                  />
                </Field>
              </div>
              {formError && <FormError message={formError} />}
              <SubmitButton
                type="button"
                onClick={() => void startDeviceFlow()}
                busy={startingDevice}
                busyLabel="Requesting code…"
                label="Start Device Login"
                icon={<LogIn size={14} />}
              />
            </>
          ) : (
            <div
              className="rounded-[8px] border p-3.5 space-y-3"
              style={{
                borderColor: deviceFailed ? 'var(--danger-border)' : 'var(--border)',
                background: deviceFailed ? 'var(--danger-soft)' : 'var(--bg-subtle)',
              }}
            >
              <p className="text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                Enter this code on GitHub to authorize GitSync:
              </p>
              <div className="flex items-center gap-2">
                <code
                  className="flex-1 text-center font-mono text-[22px] font-semibold tracking-[0.2em] py-2 rounded-[7px] border select-all"
                  style={{ background: 'var(--bg)', borderColor: 'var(--border)', color: 'var(--fg)' }}
                >
                  {device.userCode}
                </code>
                <CopyButton value={device.userCode} label="Copy device code" />
              </div>
              <a
                href={device.verificationUri}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium"
                style={{ color: 'var(--accent-fg)' }}
              >
                Open {device.verificationUri.replace(/^https?:\/\//, '')}
                <ExternalLink size={12} />
              </a>

              {deviceSaving ? (
                <p className="flex items-center gap-1.5 text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                  <Loader2 size={13} className="animate-spin" />
                  Authorized. Saving the GitHub profile…
                </p>
              ) : device.status === 'complete' ? (
                <p className="flex items-center gap-1.5 text-[12.5px]" style={{ color: 'var(--success)' }}>
                  <CheckCircle2 size={13} />
                  Authorized. Finishing setup…
                </p>
              ) : deviceActive ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                    <Loader2 size={13} className="animate-spin" />
                    Waiting for authorization…
                  </p>
                  <span className="font-mono text-[11.5px] tabular-nums" style={{ color: 'var(--fg-muted)' }}>
                    expires in {formatCountdown(remainingSeconds)}
                  </span>
                </div>
              ) : (
                <FormError message={device.error ?? 'Authorization did not complete.'} />
              )}

              {(deviceFailed || device.status === 'complete') && !deviceSaving && (
                <button
                  type="button"
                  onClick={() => {
                    setDevice(null);
                    setDeviceToken(null);
                    setDeviceUsername('');
                  }}
                  className="gs-btn gs-btn-sm"
                >
                  Start over
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {mode === 'public' && (
        <form onSubmit={(e) => void handlePublicSubmit(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="GitHub username" htmlFor="public-user" hint="Public repositories only — no token stored.">
              <input
                id="public-user"
                className="gs-input font-mono"
                value={publicUsername}
                onChange={(e) => setPublicUsername(e.target.value)}
                placeholder="octocat"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Profile label" htmlFor="public-name" hint="Optional.">
              <input
                id="public-name"
                className="gs-input"
                value={publicName}
                onChange={(e) => setPublicName(e.target.value)}
                placeholder={publicUsername ? `GitHub (${publicUsername})` : 'GitHub (public)'}
                autoComplete="off"
              />
            </Field>
          </div>
          {formError && <FormError message={formError} />}
          <SubmitButton
            busy={busy}
            busyLabel="Checking account…"
            label="Connect Read-Only"
            icon={<Eye size={14} />}
          />
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tangled connection panel
// ---------------------------------------------------------------------------

function TangledPanel({
  localKeys,
  onConnected,
}: {
  localKeys: LocalSshKeyInfo[];
  onConnected: (message: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<TangledMode>('app');
  const [transport, setTransport] = useState<TransportMode>('https');
  const [sshKeyPath, setSshKeyPath] = useState('');

  const [appName, setAppName] = useState('Tangled');
  const [handle, setHandle] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [knotUrl, setKnotUrl] = useState('https://knot1.tangled.sh');
  const [pdsUrl, setPdsUrl] = useState('');

  const [probe, setProbe] = useState<KnotProbeState>({ status: 'idle' });

  const [publicName, setPublicName] = useState('');
  const [publicHandle, setPublicHandle] = useState('');

  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function probeKnot() {
    setProbe({ status: 'loading' });
    try {
      const info = await api.probeTangledKnot(knotUrl.trim() || 'https://knot1.tangled.sh');
      setProbe({ status: 'ok', info });
    } catch (err) {
      setProbe({ status: 'error', error: errorMessage(err) });
    }
  }

  async function submitApp(e: FormEvent) {
    e.preventDefault();
    if (!handle.trim()) {
      setFormError('Enter your ATProto handle or DID.');
      return;
    }
    if (!appPassword.trim()) {
      setFormError('Enter an ATProto app password.');
      return;
    }
    const input: CreateProfileInput = {
      name: appName.trim() || 'Tangled',
      provider: 'tangled',
      username: handle.trim(),
      token: appPassword.trim(),
      baseUrl: pdsUrl.trim() || undefined,
      knotUrl: knotUrl.trim() || 'https://knot1.tangled.sh',
      transport,
      sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined,
      readOnly: false,
    };
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(
        `Connected ${res.profile.name} to Tangled. Explore it in Compare to diff public repositories.`
      );
      setHandle('');
      setAppPassword('');
      setPdsUrl('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function submitPublic(e: FormEvent) {
    e.preventDefault();
    if (!publicHandle.trim()) {
      setFormError('Enter a handle or DID to inspect.');
      return;
    }
    const input: CreateProfileInput = {
      name: publicName.trim() || `Tangled (${publicHandle.trim()})`,
      provider: 'tangled',
      username: publicHandle.trim(),
      knotUrl: knotUrl.trim() || 'https://knot1.tangled.sh',
      readOnly: true,
    };
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(`Connected ${res.profile.name} as a read-only Tangled profile.`);
      setPublicName('');
      setPublicHandle('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
        Tangled uses your ATProto identity — the same handle as your Bluesky account and an App
        Password. No GitHub account or PDS migration is needed.{' '}
        <a
          href="https://bsky.app/settings/app-passwords"
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5 font-medium"
          style={{ color: 'var(--accent-fg)' }}
        >
          Create an App Password
          <ExternalLink size={11} />
        </a>
      </p>

      <div className="grid grid-cols-2 gap-1.5">
        {[
          {
            value: 'app' as const,
            title: 'ATProto App Password',
            description: 'Full sync with private repos',
          },
          {
            value: 'public' as const,
            title: 'Read-Only Public',
            description: 'Inspect repos, no credentials',
          },
        ].map((option) => {
          const active = mode === option.value;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => {
                setMode(option.value);
                setFormError(null);
              }}
              aria-pressed={active}
              className="rounded-[7px] border px-2.5 py-2 text-left transition-colors cursor-pointer"
              style={{
                borderColor: active ? 'var(--accent)' : 'var(--border)',
                background: active ? 'var(--accent-soft)' : 'var(--bg)',
              }}
            >
              <span
                className="block text-[12.5px] font-medium"
                style={{ color: active ? 'var(--accent-fg)' : 'var(--fg)' }}
              >
                {option.title}
              </span>
              <span className="block text-[11px] mt-0.5 leading-snug" style={{ color: 'var(--fg-muted)' }}>
                {option.description}
              </span>
            </button>
          );
        })}
      </div>

      {mode === 'app' && (
        <form onSubmit={(e) => void submitApp(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Profile label" htmlFor="tl-name">
              <input
                id="tl-name"
                className="gs-input"
                value={appName}
                onChange={(e) => setAppName(e.target.value)}
                autoComplete="off"
              />
            </Field>
            <Field
              label="ATProto handle or DID"
              htmlFor="tl-handle"
              hint="Your Bluesky handle, a .tngl.sh handle, or a did:plc / did:web identifier."
            >
              <input
                id="tl-handle"
                className="gs-input font-mono"
                value={handle}
                onChange={(e) => setHandle(e.target.value)}
                placeholder="alice.bsky.social"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field
              label="ATProto App Password"
              htmlFor="tl-password"
              hint="Issued from Bluesky settings. Used to mint a short-lived PDS session."
            >
              <PasswordInput
                id="tl-password"
                value={appPassword}
                onChange={setAppPassword}
                placeholder="xxxx-xxxx-xxxx-xxxx"
              />
            </Field>
            <Field
              label="Default Knot URL"
              htmlFor="tl-knot"
              hint={
                probe.status === 'ok' && probe.info ? (
                  <span className="font-mono">
                    {probe.info.did} · {probe.info.version}
                    {probe.info.capabilities.length > 0
                      ? ` · ${probe.info.capabilities.join(', ')}`
                      : ''}
                  </span>
                ) : probe.status === 'error' ? (
                  <span style={{ color: 'var(--danger)' }}>{probe.error}</span>
                ) : (
                  'Tangled Knot that hosts your repositories.'
                )
              }
            >
              <div className="flex items-center gap-2">
                <input
                  id="tl-knot"
                  className="gs-input font-mono"
                  value={knotUrl}
                  onChange={(e) => {
                    setKnotUrl(e.target.value);
                    setProbe({ status: 'idle' });
                  }}
                  placeholder="https://knot1.tangled.sh"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  onClick={() => void probeKnot()}
                  disabled={probe.status === 'loading'}
                  className="gs-btn gs-btn-sm shrink-0"
                >
                  {probe.status === 'loading' ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Server size={12} />
                  )}
                  Probe Knot
                </button>
              </div>
            </Field>
            <Field
              label="Custom PDS URL (optional)"
              htmlFor="tl-pds"
              hint="Leave blank to auto-discover the PDS from your handle."
              full
            >
              <input
                id="tl-pds"
                className="gs-input font-mono"
                value={pdsUrl}
                onChange={(e) => setPdsUrl(e.target.value)}
                placeholder="https://bsky.social"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
              Push transport
            </span>
            <div className="space-y-1.5">
              {TANGLED_TRANSPORTS.map((option) => {
                const active = transport === option.value;
                return (
                  <label
                    key={option.value}
                    className="flex items-start gap-2.5 rounded-[7px] border px-3 py-2 cursor-pointer transition-colors"
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      background: active ? 'var(--accent-soft)' : 'var(--bg)',
                    }}
                  >
                    <input
                      type="radio"
                      name="tangled-transport"
                      value={option.value}
                      checked={active}
                      onChange={() => setTransport(option.value)}
                      className="mt-0.5"
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    <span className="min-w-0">
                      <span
                        className="block text-[12.5px] font-medium"
                        style={{ color: active ? 'var(--accent-fg)' : 'var(--fg)' }}
                      >
                        {option.title}
                      </span>
                      <span className="block text-[11.5px] mt-0.5 leading-snug" style={{ color: 'var(--fg-muted)' }}>
                        {option.description}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {transport === 'ssh' && (
              <div className="space-y-1.5 pt-1">
                <select
                  className="gs-select w-full font-mono"
                  value={sshKeyPath}
                  onChange={(e) => setSshKeyPath(e.target.value)}
                  aria-label="Local SSH private key"
                >
                  <option value="">Select a local ~/.ssh key…</option>
                  {localKeys
                    .filter((key) => Boolean(key.privateKeyPath))
                    .map((key) => (
                      <option key={key.privateKeyPath} value={key.privateKeyPath}>
                        {key.name}
                      </option>
                    ))}
                </select>
                <p className="text-[11.5px]" style={{ color: 'var(--fg-muted)' }}>
                  After connecting, open <span className="font-medium">SSH Keys</span> on the profile
                  to register this key on Tangled in one click.
                </p>
              </div>
            )}
          </div>

          {formError && <FormError message={formError} />}
          <SubmitButton
            busy={busy}
            busyLabel="Verifying ATProto session…"
            label="Connect Tangled"
            icon={<ShieldCheck size={14} />}
          />
        </form>
      )}

      {mode === 'public' && (
        <form onSubmit={(e) => void submitPublic(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Handle or DID"
              htmlFor="tl-public-handle"
              hint="Verified live against the PDS — lists public repositories and branches with no credentials."
            >
              <input
                id="tl-public-handle"
                className="gs-input font-mono"
                value={publicHandle}
                onChange={(e) => setPublicHandle(e.target.value)}
                placeholder="tangled.org or alice.bsky.social"
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Field label="Profile label" htmlFor="tl-public-name" hint="Optional.">
              <input
                id="tl-public-name"
                className="gs-input"
                value={publicName}
                onChange={(e) => setPublicName(e.target.value)}
                placeholder={publicHandle ? `Tangled (${publicHandle})` : 'Tangled (public)'}
                autoComplete="off"
              />
            </Field>
          </div>
          {formError && <FormError message={formError} />}
          <SubmitButton
            busy={busy}
            busyLabel="Checking handle…"
            label="Connect Read-Only"
            icon={<Eye size={14} />}
          />
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Forgejo / Gitea / GitLab connection panel
// ---------------------------------------------------------------------------

function TokenInstancePanel({
  provider,
  localKeys,
  onConnected,
}: {
  provider: 'gitea' | 'gitlab';
  localKeys: LocalSshKeyInfo[];
  onConnected: (message: string) => Promise<void>;
}) {
  const isGitlab = provider === 'gitlab';
  const [instanceUrl, setInstanceUrl] = useState(
    isGitlab ? 'https://gitlab.com' : 'https://codeberg.org'
  );
  const [name, setName] = useState('');
  const [tokenMode, setTokenMode] = useState<TokenMode>('token');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [transport, setTransport] = useState<TransportMode>('https');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (tokenMode === 'public' && !username.trim()) {
      setFormError('Enter a username to create a read-only profile.');
      return;
    }
    if (tokenMode === 'token' && !token.trim()) {
      setFormError('Enter a personal access token.');
      return;
    }
    const input: CreateProfileInput = {
      name:
        name.trim() ||
        (isGitlab ? 'GitLab' : 'Forgejo') +
          (tokenMode === 'public' && username.trim() ? ` (${username.trim()})` : ''),
      provider,
      username: username.trim() || undefined,
      token: tokenMode === 'token' ? token.trim() : undefined,
      baseUrl: instanceUrl.trim() || undefined,
      transport: tokenMode === 'token' ? transport : 'https',
      sshKeyPath: tokenMode === 'token' && transport === 'ssh' ? sshKeyPath || undefined : undefined,
      readOnly: tokenMode === 'public',
    };
    setBusy(true);
    setFormError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(`Connected ${res.profile.name}.`);
      setName('');
      setUsername('');
      setToken('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
        {isGitlab
          ? 'Works with gitlab.com and any self-managed GitLab instance. Create a token with the api and write_repository scopes.'
          : 'Works with Codeberg, Forgejo, and Gitea instances. Create a token in Settings → Applications with repository write access.'}
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Instance URL"
          htmlFor={`${provider}-instance`}
          hint={isGitlab ? 'Default https://gitlab.com' : 'Default https://codeberg.org'}
        >
          <input
            id={`${provider}-instance`}
            className="gs-input font-mono"
            value={instanceUrl}
            onChange={(e) => setInstanceUrl(e.target.value)}
            placeholder={isGitlab ? 'https://gitlab.com' : 'https://codeberg.org'}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        <Field label="Profile label" htmlFor={`${provider}-name`} hint="Optional.">
          <input
            id={`${provider}-name`}
            className="gs-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isGitlab ? 'GitLab' : 'Forgejo'}
            autoComplete="off"
          />
        </Field>
      </div>

      <div className="space-y-1.5">
        <span className="block text-[12px] font-medium" style={{ color: 'var(--fg-secondary)' }}>
          Authentication
        </span>
        <Segmented
          label="Authentication mode"
          value={tokenMode}
          onChange={(next) => {
            setTokenMode(next);
            setFormError(null);
          }}
          options={[
            { value: 'token', label: 'Access token' },
            { value: 'public', label: 'Read-only username' },
          ]}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Username" htmlFor={`${provider}-user`} hint="Optional with a token; required for read-only.">
          <input
            id={`${provider}-user`}
            className="gs-input font-mono"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder={isGitlab ? 'gitlab-user' : 'codeberg-user'}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
        {tokenMode === 'token' ? (
          <Field
            label="Personal access token"
            htmlFor={`${provider}-token`}
            hint={isGitlab ? 'Scopes: api, write_repository' : 'Scope: write:repository'}
          >
            <PasswordInput
              id={`${provider}-token`}
              value={token}
              onChange={setToken}
              placeholder={isGitlab ? 'glpat-…' : 'Token'}
            />
          </Field>
        ) : null}
      </div>

      {tokenMode === 'token' && (
        <TransportPicker
          transport={transport}
          onTransportChange={setTransport}
          sshKeyPath={sshKeyPath}
          onSshKeyPathChange={setSshKeyPath}
          localKeys={localKeys}
        />
      )}

      {formError && <FormError message={formError} />}
      <SubmitButton
        busy={busy}
        busyLabel="Verifying credentials…"
        label={isGitlab ? 'Connect GitLab' : 'Connect Forgejo / Gitea'}
        icon={<ShieldCheck size={14} />}
      />
    </form>
  );
}

// ---------------------------------------------------------------------------
// Connected profile row
// ---------------------------------------------------------------------------

function Chip({
  children,
  tone = 'neutral',
  mono,
  title,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'warning';
  mono?: boolean;
  title?: string;
}) {
  const palette =
    tone === 'success'
      ? { bg: 'var(--success-soft)', fg: 'var(--success)', border: 'var(--success-border)' }
      : tone === 'warning'
        ? { bg: 'var(--warning-soft)', fg: 'var(--warning)', border: 'var(--warning-border)' }
        : { bg: 'var(--bg-muted)', fg: 'var(--fg-secondary)', border: 'var(--border)' };
  return (
    <span
      title={title}
      className={
        mono
          ? 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] font-mono leading-none'
          : 'inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] text-[11px] font-medium leading-none'
      }
      style={{ background: palette.bg, color: palette.fg, border: `1px solid ${palette.border}` }}
    >
      {children}
    </span>
  );
}

function ProfileRow({
  profile,
  localKeys,
  onChanged,
}: {
  profile: Profile;
  localKeys: LocalSshKeyInfo[];
  onChanged: () => Promise<void>;
}) {
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [removeArmed, setRemoveArmed] = useState(false);
  const [removing, setRemoving] = useState(false);

  const canManageKeys = profile.provider === 'tangled' && profile.hasCredentials;

  async function verify() {
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await api.verifyProfile(profile.id);
      if (!res.valid) {
        setVerifyError(res.error ?? 'Verification failed.');
      }
      await onChanged();
    } catch (err) {
      setVerifyError(errorMessage(err));
      await onChanged().catch(() => undefined);
    } finally {
      setVerifying(false);
    }
  }

  async function remove() {
    setRemoving(true);
    try {
      await api.deleteProfile(profile.id);
      await onChanged();
    } catch (err) {
      setVerifyError(errorMessage(err));
      setRemoving(false);
      setRemoveArmed(false);
    }
  }

  const locationLabel =
    profile.provider === 'tangled' ? profile.knotUrl : profile.baseUrl;
  const locationTitle =
    profile.provider === 'tangled'
      ? 'Default Knot URL'
      : profile.provider === 'github'
        ? 'Custom API URL'
        : 'Instance URL';

  return (
    <div style={{ borderColor: 'var(--border)' }}>
      <div className="flex flex-wrap items-start gap-3 px-4 py-3">
        {profile.avatarUrl ? (
          <img
            src={profile.avatarUrl}
            alt=""
            className="w-7 h-7 rounded-full shrink-0 object-cover"
            style={{ border: '1px solid var(--border)' }}
          />
        ) : (
          <span
            className="w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center"
            style={{ background: 'var(--bg-muted)', color: 'var(--fg-muted)' }}
          >
            <ProviderIcon provider={profile.provider} size={14} />
          </span>
        )}

        <div className="flex-1 min-w-[240px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold" style={{ color: 'var(--fg)' }}>
              {profile.name}
            </span>
            <Chip>
              <ProviderIcon provider={profile.provider} size={11} />
              {providerLabel(profile.provider)}
            </Chip>
            <Chip mono>@{profile.username || 'unverified'}</Chip>
            <Chip mono>{profile.transport === 'ssh' ? 'SSH' : 'HTTPS'}</Chip>
            {profile.readOnly && <Chip tone="warning">Read-only</Chip>}
            {!profile.lastError && profile.lastVerifiedAt && (
              <Chip tone="success">
                <BadgeCheck size={11} />
                Verified
              </Chip>
            )}
          </div>

          <div
            className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px]"
            style={{ color: 'var(--fg-muted)' }}
          >
            {profile.did && (
              <span className="truncate max-w-[260px]" title={profile.did}>
                {profile.did}
              </span>
            )}
            {locationLabel && (
              <span className="truncate max-w-[260px]" title={`${locationTitle}: ${locationLabel}`}>
                {locationLabel}
              </span>
            )}
            {profile.sshKeyPath && profile.transport === 'ssh' && (
              <span className="truncate max-w-[260px]" title={profile.sshKeyPath}>
                {profile.sshKeyPath}
              </span>
            )}
            {profile.lastVerifiedAt && (
              <span className="tabular-nums">
                verified {new Date(profile.lastVerifiedAt).toLocaleString()}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => void verify()}
            disabled={verifying}
            className="gs-btn gs-btn-sm"
          >
            {verifying ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <ShieldCheck size={12} />
            )}
            {verifying ? 'Verifying…' : 'Verify'}
          </button>

          {canManageKeys && (
            <button
              type="button"
              onClick={() => setShowKeys((v) => !v)}
              aria-expanded={showKeys}
              className="gs-btn gs-btn-sm"
              style={showKeys ? { borderColor: 'var(--accent)' } : undefined}
            >
              <KeyRound size={12} />
              SSH Keys
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setEditing((v) => !v);
              setRemoveArmed(false);
            }}
            aria-expanded={editing}
            className="gs-btn gs-btn-sm"
            style={editing ? { borderColor: 'var(--accent)' } : undefined}
          >
            <Pencil size={12} />
            Edit
          </button>

          {removeArmed ? (
            <span className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void remove()}
                disabled={removing}
                className="gs-btn gs-btn-danger gs-btn-sm"
              >
                {removing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                {removing ? 'Removing…' : 'Confirm remove?'}
              </button>
              <button
                type="button"
                onClick={() => setRemoveArmed(false)}
                disabled={removing}
                className="gs-btn gs-btn-ghost gs-btn-sm !px-1.5"
                aria-label="Cancel removal"
                title="Cancel removal"
              >
                <X size={13} />
              </button>
            </span>
          ) : (
            <button
              type="button"
              onClick={() => {
                setRemoveArmed(true);
                setEditing(false);
              }}
              className="gs-btn gs-btn-ghost gs-btn-sm"
              style={{ color: 'var(--danger)' }}
            >
              <Trash2 size={12} />
              Remove
            </button>
          )}
        </div>
      </div>

      {(profile.lastError || verifyError) && (
        <div
          className="mx-4 mb-3 flex items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[12px]"
          style={{
            borderColor: 'var(--danger-border)',
            background: 'var(--danger-soft)',
            color: 'var(--danger)',
          }}
        >
          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">{verifyError ?? profile.lastError}</span>
        </div>
      )}

      {editing && (
        <EditProfileForm
          profile={profile}
          localKeys={localKeys}
          onCancel={() => setEditing(false)}
          onSaved={async () => {
            await onChanged();
            setEditing(false);
          }}
        />
      )}

      {showKeys && canManageKeys && (
        <TangledKeyManager profile={profile} localKeys={localKeys} />
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

export function ProfilesView({
  profiles,
  initialProvider,
  onProfilesChanged,
  onNavigateCompare,
}: ProfilesViewProps) {
  const [provider, setProvider] = useState<ProviderType>(initialProvider ?? 'github');
  const [localKeys, setLocalKeys] = useState<LocalSshKeyInfo[]>([]);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [ghStatus, setGhStatus] = useState<GhCliStatus | null>(null);
  const [ghDetecting, setGhDetecting] = useState(true);
  const [ghDetectError, setGhDetectError] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    if (initialProvider) setProvider(initialProvider);
  }, [initialProvider]);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const res = await api.listLocalSshKeys();
        if (!cancelled) setLocalKeys(res.keys);
      } catch (err) {
        if (!cancelled) setKeysError(errorMessage(err));
      }
    })();

    void (async () => {
      setGhDetecting(true);
      try {
        const status = await api.detectGhCli();
        if (!cancelled) setGhStatus(status);
      } catch (err) {
        if (!cancelled) setGhDetectError(errorMessage(err));
      } finally {
        if (!cancelled) setGhDetecting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleConnected(message: string) {
    setBanner({ tone: 'success', message });
    await onProfilesChanged();
  }

  const needsMore = profiles.length < 2;

  return (
    <div className="flex flex-col h-full min-h-0">
      <header
        className="flex flex-wrap items-start justify-between gap-3 px-6 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
            Git Server Profiles
          </h1>
          <p className="text-[13px] mt-0.5 max-w-[640px]" style={{ color: 'var(--fg-secondary)' }}>
            Connect two or more git accounts to compare repositories and keep branches in sync.
            Credentials are encrypted locally with AES-256-GCM.
          </p>
        </div>

        {profiles.length >= 2 && (
          <button
            type="button"
            onClick={onNavigateCompare}
            className="gs-btn gs-btn-primary"
          >
            <GitCompareArrows size={14} />
            Compare Repositories
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="max-w-[900px] mx-auto space-y-7">
          {banner && (
            <div
              className="flex items-start gap-2 rounded-[7px] border px-3 py-2.5"
              style={
                banner.tone === 'success'
                  ? {
                      borderColor: 'var(--success-border)',
                      background: 'var(--success-soft)',
                      color: 'var(--success)',
                    }
                  : {
                      borderColor: 'var(--danger-border)',
                      background: 'var(--danger-soft)',
                      color: 'var(--danger)',
                    }
              }
              role="status"
            >
              {banner.tone === 'success' ? (
                <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
              )}
              <span className="flex-1 text-[12.5px] font-medium break-words">{banner.message}</span>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="gs-btn gs-btn-ghost gs-btn-sm !h-6 !px-1"
                aria-label="Dismiss message"
                style={{ color: 'inherit' }}
              >
                <X size={13} />
              </button>
            </div>
          )}

          {/* Connected profiles */}
          <section className="space-y-3" aria-labelledby="connected-profiles-heading">
            <div className="flex items-baseline justify-between gap-2">
              <h2
                id="connected-profiles-heading"
                className="text-[14px] font-semibold"
                style={{ color: 'var(--fg)' }}
              >
                Connected Profiles
              </h2>
              <span className="text-[12px] tabular-nums" style={{ color: 'var(--fg-muted)' }}>
                {profiles.length} connected
              </span>
            </div>

            {profiles.length === 0 ? (
              <div
                className="rounded-lg border border-dashed px-5 py-8 text-center"
                style={{ borderColor: 'var(--border-strong)', background: 'var(--bg-subtle)' }}
              >
                <span
                  className="w-9 h-9 rounded-full inline-flex items-center justify-center mb-2.5"
                  style={{ background: 'var(--bg-muted)', color: 'var(--fg-muted)' }}
                >
                  <Server size={17} />
                </span>
                <div className="text-[13.5px] font-medium" style={{ color: 'var(--fg)' }}>
                  No profiles connected yet
                </div>
                <p className="text-[12.5px] mt-1 max-w-[420px] mx-auto" style={{ color: 'var(--fg-secondary)' }}>
                  Add your first account below. Two profiles unlock side-by-side repository
                  comparison and branch sync rules.
                </p>
              </div>
            ) : (
              <div
                className="rounded-lg border overflow-hidden divide-y"
                style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
              >
                {profiles.map((profile) => (
                  <ProfileRow
                    key={profile.id}
                    profile={profile}
                    localKeys={localKeys}
                    onChanged={onProfilesChanged}
                  />
                ))}
              </div>
            )}
          </section>

          {/* Add profile */}
          <section
            className="rounded-lg border"
            style={{
              borderColor: needsMore ? 'var(--border-strong)' : 'var(--border)',
              background: 'var(--bg)',
            }}
            aria-labelledby="add-profile-heading"
          >
            <div
              className="px-5 py-3.5 border-b flex flex-wrap items-start justify-between gap-2"
              style={{ borderColor: 'var(--border)' }}
            >
              <div>
                <h2
                  id="add-profile-heading"
                  className="text-[14px] font-semibold flex items-center gap-1.5"
                  style={{ color: 'var(--fg)' }}
                >
                  <Plus size={15} style={{ color: 'var(--fg-muted)' }} />
                  Add a Profile
                </h2>
                <p className="text-[12.5px] mt-0.5" style={{ color: 'var(--fg-secondary)' }}>
                  {needsMore
                    ? 'Connect at least two profiles to compare repositories.'
                    : 'Connect another account to expand comparison.'}
                </p>
              </div>
              {needsMore && (
                <Chip tone="warning">
                  <AlertTriangle size={11} />
                  {profiles.length} of 2
                </Chip>
              )}
            </div>

            <div className="p-5 space-y-5">
              <div
                className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-[8px] border"
                role="tablist"
                aria-label="Provider"
                style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
              >
                {PROVIDER_TABS.map((tab) => {
                  const active = provider === tab.value;
                  return (
                    <button
                      key={tab.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => {
                        setProvider(tab.value);
                        setBanner(null);
                      }}
                      className="flex items-center justify-center gap-1.5 h-8 rounded-[6px] text-[12.5px] font-medium transition-colors cursor-pointer"
                      style={{
                        background: active ? 'var(--bg)' : 'transparent',
                        color: active ? 'var(--fg)' : 'var(--fg-secondary)',
                        border: `1px solid ${active ? 'var(--border)' : 'transparent'}`,
                        boxShadow: active ? 'var(--shadow-sm)' : 'none',
                      }}
                    >
                      <ProviderIcon
                        provider={tab.value}
                        size={13}
                        className={active ? 'opacity-100' : 'opacity-70'}
                      />
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {keysError && (
                <p className="text-[12px]" style={{ color: 'var(--fg-muted)' }}>
                  Could not read local SSH keys ({keysError}). SSH transport key selection will be
                  unavailable.
                </p>
              )}

              {provider === 'github' && (
                <GitHubPanel
                  ghStatus={ghStatus}
                  ghDetecting={ghDetecting}
                  ghDetectError={ghDetectError}
                  localKeys={localKeys}
                  onConnected={handleConnected}
                />
              )}

              {provider === 'tangled' && (
                <TangledPanel localKeys={localKeys} onConnected={handleConnected} />
              )}

              {provider === 'gitea' && (
                <TokenInstancePanel
                  provider="gitea"
                  localKeys={localKeys}
                  onConnected={handleConnected}
                />
              )}

              {provider === 'gitlab' && (
                <TokenInstancePanel
                  provider="gitlab"
                  localKeys={localKeys}
                  onConnected={handleConnected}
                />
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

export default ProfilesView;
