import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  BadgeCheck, CheckCircle2, ExternalLink as ExternalLinkIcon, Eye, Loader2, LogIn, ShieldCheck, Terminal,
} from 'lucide-react';
import type {
  CreateProfileInput, GhCliStatus, GitHubDeviceFlowPoll, GitHubDeviceFlowStart, TransportMode,
} from '../../../shared/types';
import { api, type LocalSshKeyInfo } from '../../lib/api';
import {
  CommandBox, CopyButton, ExternalLink, FormError, OptionCard, SecretField, SubmitButton, TextField,
  TransportPicker, errorMessage, formatCountdown, useCreateProfile,
} from './ui';

type GitHubMode = 'gh' | 'pat' | 'oauth' | 'public';

interface DeviceState extends GitHubDeviceFlowStart {
  status: GitHubDeviceFlowPoll['status'];
  expiresAt: number;
  error?: string;
}

const MODES: Array<{ value: GitHubMode; title: string; description: string }> = [
  { value: 'gh', title: 'gh CLI', description: 'Import an existing login' },
  { value: 'pat', title: 'Access token', description: 'Paste a personal access token' },
  { value: 'oauth', title: 'Device flow', description: 'Authorize in the browser' },
  { value: 'public', title: 'Public only', description: 'Read-only, no token' },
];

/** GitHub connection panel: gh CLI import, PAT, OAuth device flow, or read-only public. */
export function GitHubConnectForm({ ghStatus, ghDetecting, ghDetectError, localKeys, onConnected }: {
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
  const [ghName, setGhName] = useState('');
  const [ghBusy, setGhBusy] = useState(false);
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
  const { busy, error: formError, setError: setFormError, create } = useCreateProfile(onConnected);

  const ghDetected = Boolean(ghStatus?.available && ghStatus?.authenticated);
  const sshPath = transport === 'ssh' ? sshKeyPath || undefined : undefined;
  const pickTransport = {
    transport, onTransportChange: setTransport, sshKeyPath, onSshKeyPathChange: setSshKeyPath, localKeys,
  };

  // Auto-select the gh CLI tab when a logged-in CLI is found, until the user picks.
  useEffect(() => {
    if (!modeTouched && ghDetected) setMode('gh');
  }, [ghDetected, modeTouched]);

  useEffect(() => {
    if (!device || (device.status !== 'pending' && device.status !== 'slow_down')) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [device]);

  // Device-flow polling loop. Re-arms itself per GitHub's `interval`.
  useEffect(() => {
    if (!device || (device.status !== 'pending' && device.status !== 'slow_down')) return;
    let cancelled = false;
    let timer: number | undefined;

    async function tick() {
      if (cancelled || !device) return;
      if (Date.now() >= device.expiresAt) {
        setDevice((d) => (d ? { ...d, status: 'expired', error: 'The device code expired. Start a new login.' } : d));
        return;
      }
      try {
        const res = await api.pollGitHubDeviceFlow(clientId.trim() || undefined, device.deviceCode);
        if (cancelled) return;
        if (res.status === 'complete' && res.token) {
          setDevice((d) => (d ? { ...d, status: 'complete', error: undefined } : d));
          setDeviceToken(res.token);
          setDeviceUsername(res.username ?? '');
        } else if (res.status === 'pending') {
          timer = window.setTimeout(tick, Math.max(device.interval, 5) * 1000);
        } else if (res.status === 'slow_down') {
          setDevice((d) => (d ? { ...d, status: 'slow_down', interval: d.interval + 5 } : d));
          timer = window.setTimeout(tick, Math.max(device.interval + 5, 5) * 1000);
        } else {
          setDevice((d) => (d ? { ...d, status: res.status, error: res.error ?? 'GitHub authorization failed.' } : d));
        }
      } catch (err) {
        if (!cancelled) setDevice((d) => (d ? { ...d, status: 'error', error: errorMessage(err) } : d));
      }
    }

    timer = window.setTimeout(tick, Math.max(device.interval, 5) * 1000);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device?.deviceCode, device?.status, device?.interval, clientId]);

  // Persist the profile exactly once per authorized token (StrictMode-safe).
  useEffect(() => {
    if (!device || device.status !== 'complete' || !deviceToken) return;
    if (savedTokenRef.current === deviceToken) return;
    savedTokenRef.current = deviceToken;

    const name =
      oauthName.trim() || (deviceUsername ? `GitHub (${deviceUsername})` : 'GitHub (Device Flow)');

    setDeviceSaving(true);
    void (async () => {
      try {
        const res = await api.createProfile({
          name, provider: 'github', username: deviceUsername, token: deviceToken,
          transport, sshKeyPath: sshPath, readOnly: false,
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
    setGhBusy(true);
    setFormError(null);
    try {
      const res = await api.importGhCli({ name: ghName.trim() || undefined, transport, sshKeyPath: sshPath });
      await onConnected(`Imported ${res.profile.name} from the gh CLI.`);
      setGhName('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setGhBusy(false);
    }
  }

  async function handlePatSubmit(e: FormEvent) {
    e.preventDefault();
    if (!patToken.trim()) return setFormError('A personal access token is required.');
    const input: CreateProfileInput = {
      name: patName.trim() || 'GitHub (PAT)', provider: 'github', token: patToken.trim(),
      baseUrl: patBaseUrl.trim() || undefined, transport, sshKeyPath: sshPath, readOnly: false,
    };
    if (await create(input, (name) => `Connected ${name} with a personal access token.`)) {
      setPatName('');
      setPatToken('');
      setPatBaseUrl('');
    }
  }

  async function handlePublicSubmit(e: FormEvent) {
    e.preventDefault();
    if (!publicUsername.trim()) return setFormError('A GitHub username is required.');
    const username = publicUsername.trim();
    const input: CreateProfileInput = {
      name: publicName.trim() || `GitHub (${username})`, provider: 'github', username, readOnly: true,
    };
    if (await create(input, (name) => `Connected ${name} as a read-only public profile.`)) {
      setPublicName('');
      setPublicUsername('');
    }
  }

  async function startDeviceFlow() {
    setStartingDevice(true);
    setFormError(null);
    try {
      const res = await api.startGitHubDeviceFlow(clientId.trim() || undefined);
      setClock(Date.now());
      setDevice({ ...res, status: 'pending', expiresAt: Date.now() + res.expiresIn * 1000 });
      setDeviceToken(null);
      setDeviceUsername('');
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setStartingDevice(false);
    }
  }

  const remainingSeconds = device ? Math.ceil((device.expiresAt - clock) / 1000) : 0;
  const deviceActive = device?.status === 'pending' || device?.status === 'slow_down';
  const deviceFailed = device?.status === 'error' || device?.status === 'expired';

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] leading-relaxed text-[var(--fg-secondary)]">
        Connect a GitHub account by importing an existing <code>gh</code> login, pasting a token,
        authorizing with a browser code, or inspecting public repositories with no credentials.
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {MODES.map((option) => {
          const highlighted = option.value === 'gh' && ghDetected;
          return (
            <OptionCard
              key={option.value} active={mode === option.value} highlighted={highlighted} title={option.title}
              description={highlighted && mode !== option.value ? 'Detected on this machine' : option.description}
              onClick={() => chooseMode(option.value)}
            />
          );
        })}
      </div>

      {mode === 'gh' && (
        <div className="space-y-3">
          {ghDetecting ? (
            <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--fg-muted)]">
              <Loader2 size={13} className="animate-spin" />
              Checking for the GitHub CLI…
            </p>
          ) : ghStatus?.available && ghStatus.authenticated ? (
            <>
              <div className="flex flex-wrap items-center gap-2 rounded-[7px] border px-3 py-2
                border-[var(--success-border)] bg-[var(--success-soft)]">
                <BadgeCheck size={15} className="shrink-0 text-[var(--success)]" />
                <span className="text-[12.5px] text-[var(--fg-secondary)]">
                  Detected an authenticated gh CLI session
                </span>
                {ghStatus.username && (
                  <span className="font-mono text-[12.5px] font-medium text-[var(--success)]">
                    @{ghStatus.username}
                  </span>
                )}
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField id="gh-name" label="Profile label" hint="Optional. Defaults to GitHub (username)."
                  value={ghName} onChange={setGhName}
                  placeholder={ghStatus.username ? `GitHub (${ghStatus.username})` : 'GitHub'} />
                <TransportPicker {...pickTransport} />
              </div>
              <SubmitButton type="button" onClick={() => void handleGhImport()} busy={ghBusy}
                busyLabel="Importing…" label="Import from gh CLI" icon={<Terminal size={14} />} />
            </>
          ) : (
            <>
              <div className="space-y-2">
                <p className="text-[12.5px] text-[var(--fg-secondary)]">
                  The GitHub CLI is {ghStatus?.available ? 'installed but not logged in' : 'not installed'}
                  {ghDetectError ? ` (detection failed: ${ghDetectError})` : ''}. Run this exact command,
                  then return here:
                </p>
                <CommandBox command="gh auth login" label="Copy gh auth login command" />
                {!ghStatus?.available && (
                  <p className="text-[12px] text-[var(--fg-muted)]">
                    Install it from <ExternalLink href="https://cli.github.com/">cli.github.com</ExternalLink>{' '}
                    or use an access token instead.
                  </p>
                )}
              </div>
              <button type="button" onClick={() => chooseMode('pat')} className="gs-btn gs-btn-sm">
                Use an access token instead
              </button>
            </>
          )}
        </div>
      )}

      {mode === 'pat' && (
        <form onSubmit={(e) => void handlePatSubmit(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id="pat-name" label="Profile label" hint="Optional. Defaults to GitHub (PAT)."
              value={patName} onChange={setPatName} placeholder="GitHub" />
            <SecretField id="pat-token" label="Personal access token" value={patToken}
              onChange={setPatToken} placeholder="ghp_… or github_pat_…"
              hint={
                <>
                  Needs <code>repo</code> and <code>read:user</code> scopes.{' '}
                  <ExternalLink href="https://github.com/settings/tokens/new?scopes=repo,read:user&description=GitSync">
                    Create a token
                  </ExternalLink>
                </>
              }
            />
            <TextField id="pat-base" label="Custom API URL (optional)" mono
              hint="For GitHub Enterprise, e.g. https://github.example.com/api/v3."
              value={patBaseUrl} onChange={setPatBaseUrl} placeholder="https://api.github.com" />
            <TransportPicker {...pickTransport} />
          </div>
          <FormError message={formError} />
          <SubmitButton busy={busy} busyLabel="Verifying token…" label="Connect GitHub"
            icon={<ShieldCheck size={14} />} />
        </form>
      )}

      {mode === 'oauth' && (
        <div className="space-y-3">
          {!device ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextField id="oauth-client" label="OAuth Client ID (optional)" mono
                  hint="Leave blank to use GITHUB_CLIENT_ID configured on the server."
                  value={clientId} onChange={setClientId} placeholder="Iv1.…" />
                <TextField id="oauth-name" label="Profile label" hint="Optional."
                  value={oauthName} onChange={setOauthName} placeholder="GitHub" />
              </div>
              <FormError message={formError} />
              <SubmitButton type="button" onClick={() => void startDeviceFlow()} busy={startingDevice}
                busyLabel="Requesting code…" label="Start Device Login" icon={<LogIn size={14} />} />
            </>
          ) : (
            <div className={`rounded-[8px] border p-3.5 space-y-3 ${
              deviceFailed
                ? 'border-[var(--danger-border)] bg-[var(--danger-soft)]'
                : 'border-[var(--border)] bg-[var(--bg-subtle)]'
            }`}>
              <p className="text-[12.5px] text-[var(--fg-secondary)]">
                Enter this code on GitHub to authorize GitSync:
              </p>
              <div className="flex items-center gap-2">
                <code className="flex-1 text-center font-mono text-[22px] font-semibold py-2 select-all
                  tracking-[0.2em] rounded-[7px] border border-[var(--border)] bg-[var(--bg)] text-[var(--fg)]">
                  {device.userCode}
                </code>
                <CopyButton value={device.userCode} label="Copy device code" />
              </div>
              <a href={device.verificationUri} target="_blank" rel="noreferrer"
                className="inline-flex items-center gap-1 text-[12.5px] font-medium hover:underline
                  text-[var(--accent-fg)]">
                Open {device.verificationUri.replace(/^https?:\/\//, '')}
                <ExternalLinkIcon size={12} />
              </a>

              {deviceSaving ? (
                <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--fg-secondary)]">
                  <Loader2 size={13} className="animate-spin" />
                  Authorized. Saving the GitHub profile…
                </p>
              ) : device.status === 'complete' ? (
                <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--success)]">
                  <CheckCircle2 size={13} />
                  Authorized. Finishing setup…
                </p>
              ) : deviceActive ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="flex items-center gap-1.5 text-[12.5px] text-[var(--fg-secondary)]">
                    <Loader2 size={13} className="animate-spin" />
                    Waiting for authorization…
                  </p>
                  <span className="font-mono text-[11.5px] tabular-nums text-[var(--fg-muted)]">
                    expires in {formatCountdown(remainingSeconds)}
                  </span>
                </div>
              ) : (
                <FormError message={device.error ?? 'Authorization did not complete.'} />
              )}

              {(deviceFailed || device.status === 'complete') && !deviceSaving && (
                <button type="button" className="gs-btn gs-btn-sm" onClick={() => {
                  setDevice(null);
                  setDeviceToken(null);
                  setDeviceUsername('');
                }}>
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
            <TextField id="public-user" label="GitHub username" mono
              hint="Public repositories only — no token stored."
              value={publicUsername} onChange={setPublicUsername} placeholder="octocat" />
            <TextField id="public-name" label="Profile label" hint="Optional." value={publicName}
              onChange={setPublicName}
              placeholder={publicUsername ? `GitHub (${publicUsername})` : 'GitHub (public)'} />
          </div>
          <FormError message={formError} />
          <SubmitButton busy={busy} busyLabel="Checking account…" label="Connect Read-Only"
            icon={<Eye size={14} />} />
        </form>
      )}
    </div>
  );
}
