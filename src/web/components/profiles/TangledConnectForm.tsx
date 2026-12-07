import { useEffect, useRef, useState, type FormEvent } from 'react';
import { CheckCircle2, Eye, Loader2, Server, ShieldCheck, Terminal } from 'lucide-react';
import type {
  CreateProfileInput,
  TangledKnotInfo,
  TgCliStatus,
  TransportMode,
} from '../../../shared/types';
import { api, type LocalSshKeyInfo } from '../../lib/api';
import {
  ExternalLink, Field, FormError, GroupLabel, OptionCard, SecretField, SubmitButton, TextField,
  errorMessage, useCreateProfile,
} from './ui';

const DEFAULT_KNOT = 'https://knot1.tangled.sh';

const TRANSPORTS: Array<{ value: TransportMode; title: string; description: string }> = [
  {
    value: 'https',
    title: 'HTTPS (Service-Auth JWT — automatic)',
    description: 'Recommended. GitSync mints a short-lived service JWT from your ATProto session for every push.',
  },
  {
    value: 'ssh',
    title: 'SSH (Registered key)',
    description: 'Push over SSH using a local key registered to your Tangled account.',
  },
];

/** Radio-card transport picker with the Tangled-specific copy and SSH key hint. */
function TransportChoice({ transport, onTransportChange, sshKeyPath, onSshKeyPathChange, localKeys }: {
  transport: TransportMode;
  onTransportChange: (value: TransportMode) => void;
  sshKeyPath: string;
  onSshKeyPathChange: (value: string) => void;
  localKeys: LocalSshKeyInfo[];
}) {
  const usableKeys = localKeys.filter((key) => Boolean(key.privateKeyPath));
  return (
    <div className="space-y-1.5">
      <GroupLabel>Push transport</GroupLabel>
      <div className="space-y-1.5">
        {TRANSPORTS.map((option) => {
          const active = transport === option.value;
          return (
            <label key={option.value}
              className={`flex items-start gap-2.5 rounded-[7px] border px-3 py-2 cursor-pointer transition-colors ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-[var(--border)] bg-[var(--bg)]'
              }`}>
              <input type="radio" name="tangled-transport" value={option.value} checked={active}
                onChange={() => onTransportChange(option.value)} className="mt-0.5 accent-[var(--accent)]" />
              <span className="min-w-0">
                <span className={`block text-[12.5px] font-medium ${active ? 'text-[var(--accent-fg)]' : 'text-[var(--fg)]'}`}>
                  {option.title}
                </span>
                <span className="block text-[11.5px] mt-0.5 leading-snug text-[var(--fg-muted)]">
                  {option.description}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {transport === 'ssh' && (
        <div className="space-y-1.5 pt-1">
          <select className="gs-select w-full font-mono" value={sshKeyPath}
            onChange={(e) => onSshKeyPathChange(e.target.value)} aria-label="Local SSH private key">
            <option value="">Select a local ~/.ssh key…</option>
            {usableKeys.map((key) => (
              <option key={key.privateKeyPath} value={key.privateKeyPath}>{key.name}</option>
            ))}
          </select>
          <p className="text-[11.5px] text-[var(--fg-muted)]">
            After connecting, open <span className="font-medium">SSH Keys</span> on the profile
            to register this key on Tangled in one click.
          </p>
        </div>
      )}
    </div>
  );
}

/** Tangled.org connection panel: tg CLI import, ATProto app password with knot probing, or read-only public. */
export function TangledConnectForm({
  tgStatus,
  tgDetecting,
  tgDetectError,
  localKeys,
  onConnected,
}: {
  tgStatus: TgCliStatus | null;
  tgDetecting: boolean;
  tgDetectError: string | null;
  localKeys: LocalSshKeyInfo[];
  onConnected: (message: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<'tg' | 'app' | 'public'>('app');
  const autoSelectedRef = useRef(false);
  const [selectedTgAccount, setSelectedTgAccount] = useState('');
  const [tgProfileName, setTgProfileName] = useState('');
  const [importingTg, setImportingTg] = useState(false);

  const [transport, setTransport] = useState<TransportMode>('https');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const [appName, setAppName] = useState('Tangled');
  const [handle, setHandle] = useState('');
  const [appPassword, setAppPassword] = useState('');
  const [knotUrl, setKnotUrl] = useState(DEFAULT_KNOT);
  const [pdsUrl, setPdsUrl] = useState('');
  const [publicName, setPublicName] = useState('');
  const [publicHandle, setPublicHandle] = useState('');
  const [probe, setProbe] = useState<{
    status: 'idle' | 'loading' | 'ok' | 'error';
    info?: TangledKnotInfo;
    error?: string;
  }>({ status: 'idle' });
  const { busy, error: formError, setError: setFormError, create } = useCreateProfile(onConnected);

  // Auto-select `tg CLI` mode once detection finds a signed-in tg session on this server.
  useEffect(() => {
    if (tgStatus?.available && tgStatus.authenticated && !autoSelectedRef.current) {
      autoSelectedRef.current = true;
      setMode('tg');
      const active = tgStatus.accounts.find((a) => a.active) ?? tgStatus.accounts[0];
      setSelectedTgAccount(active?.did || tgStatus.did || '');
    }
  }, [tgStatus]);

  const knot = knotUrl.trim() || DEFAULT_KNOT;

  async function probeKnot() {
    setProbe({ status: 'loading' });
    try {
      setProbe({ status: 'ok', info: await api.probeTangledKnot(knot) });
    } catch (err) {
      setProbe({ status: 'error', error: errorMessage(err) });
    }
  }

  async function submitTgImport(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setImportingTg(true);
    try {
      const res = await api.importTgCli({
        account: selectedTgAccount || undefined,
        name: tgProfileName.trim() || undefined,
        knotUrl: knot,
        transport,
        sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined,
      });
      setTgProfileName('');
      await onConnected(
        `Imported ${res.profile.name} (@${res.profile.username}) from local tg CLI. Session refreshes automatically via tg.`
      );
    } catch (err) {
      setFormError(errorMessage(err));
    } finally {
      setImportingTg(false);
    }
  }

  async function submitApp(e: FormEvent) {
    e.preventDefault();
    if (!handle.trim()) return setFormError('Enter your ATProto handle or DID.');
    if (!appPassword.trim()) return setFormError('Enter an ATProto app password.');

    const input: CreateProfileInput = {
      name: appName.trim() || 'Tangled', provider: 'tangled', username: handle.trim(),
      token: appPassword.trim(), baseUrl: pdsUrl.trim() || undefined, knotUrl: knot, transport,
      sshKeyPath: transport === 'ssh' ? sshKeyPath || undefined : undefined, readOnly: false,
    };
    const ok = await create(input, (name) =>
      `Connected ${name} to Tangled. Explore it in Compare to diff public repositories.`
    );
    if (ok) {
      setHandle('');
      setAppPassword('');
      setPdsUrl('');
    }
  }

  async function submitPublic(e: FormEvent) {
    e.preventDefault();
    if (!publicHandle.trim()) return setFormError('Enter a handle or DID to inspect.');

    const input: CreateProfileInput = {
      name: publicName.trim() || `Tangled (${publicHandle.trim()})`, provider: 'tangled',
      username: publicHandle.trim(), knotUrl: knot, readOnly: true,
    };
    const ok = await create(input, (name) => `Connected ${name} as a read-only Tangled profile.`);
    if (ok) {
      setPublicName('');
      setPublicHandle('');
    }
  }

  const knotHint =
    probe.status === 'ok' && probe.info ? (
      <span className="font-mono">
        {probe.info.did} · {probe.info.version}
        {probe.info.capabilities.length > 0 ? ` · ${probe.info.capabilities.join(', ')}` : ''}
      </span>
    ) : probe.status === 'error' ? (
      <span className="text-[var(--danger)]">{probe.error}</span>
    ) : (
      'Tangled Knot that hosts your repositories.'
    );

  const knotInput = (
    <Field label="Default Knot URL" htmlFor="tl-knot" hint={knotHint}>
      <div className="flex items-center gap-2">
        <input id="tl-knot" className="gs-input font-mono" value={knotUrl}
          onChange={(e) => {
            setKnotUrl(e.target.value);
            setProbe({ status: 'idle' });
          }}
          placeholder={DEFAULT_KNOT} autoComplete="off" spellCheck={false} />
        <button type="button" onClick={() => void probeKnot()}
          disabled={probe.status === 'loading'} className="gs-btn gs-btn-sm shrink-0">
          {probe.status === 'loading' ? <Loader2 size={12} className="animate-spin" /> : <Server size={12} />}
          Probe Knot
        </button>
      </div>
    </Field>
  );

  const tgReady = Boolean(tgStatus?.available && tgStatus.authenticated);

  return (
    <div className="space-y-4">
      <p className="text-[12.5px] leading-relaxed text-[var(--fg-secondary)]">
        Connect Tangled by importing an active <code className="font-mono">tg</code> CLI login on
        this server, entering an ATProto App Password, or inspecting a public handle.{' '}
        <ExternalLink href="https://tgcli.wisp.place/">tg CLI</ExternalLink>
        {' · '}
        <ExternalLink href="https://bsky.app/settings/app-passwords">Create an App Password</ExternalLink>
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
        <OptionCard
          active={mode === 'tg'}
          title="tg CLI"
          description={tgReady ? `Signed in as @${tgStatus?.handle}` : 'Import server tg login'}
          onClick={() => {
            setMode('tg');
            setFormError(null);
          }}
        />
        <OptionCard
          active={mode === 'app'}
          title="ATProto App Password"
          description="Full sync via Bluesky / PDS"
          onClick={() => {
            setMode('app');
            setFormError(null);
          }}
        />
        <OptionCard
          active={mode === 'public'}
          title="Read-Only Public"
          description="Inspect repos, no credentials"
          onClick={() => {
            setMode('public');
            setFormError(null);
          }}
        />
      </div>

      {mode === 'tg' && (
        <div className="space-y-3">
          {tgDetecting ? (
            <div className="flex items-center gap-2 text-[12.5px] text-[var(--fg-muted)] py-2">
              <Loader2 size={14} className="animate-spin" />
              Checking for local tg CLI session…
            </div>
          ) : tgDetectError ? (
            <FormError message={tgDetectError} />
          ) : tgReady && tgStatus ? (
            <form onSubmit={(e) => void submitTgImport(e)} className="space-y-3">
              <div className="flex items-start gap-2.5 rounded-[7px] border border-[var(--success-border)] bg-[var(--success-soft)] px-3 py-2.5">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-[var(--success)]" />
                <div className="min-w-0 text-[12.5px]">
                  <div className="font-medium text-[var(--fg)]">
                    Detected local <code className="font-mono">tg</code> CLI signed in as{' '}
                    <span className="font-mono">@{tgStatus.handle}</span>
                  </div>
                  <div className="text-[11.5px] font-mono text-[var(--fg-secondary)] truncate mt-0.5">
                    {tgStatus.did}
                  </div>
                  <div className="text-[11.5px] text-[var(--fg-secondary)] mt-0.5">
                    GitSync refreshes short-lived access tokens on demand via{' '}
                    <code className="font-mono">tg auth token</code> — works with both OAuth and
                    app-password <code className="font-mono">tg</code> logins.
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {tgStatus.accounts.length > 1 && (
                  <Field label="tg account" htmlFor="tg-account">
                    <select
                      id="tg-account"
                      className="gs-select w-full font-mono"
                      value={selectedTgAccount}
                      onChange={(e) => setSelectedTgAccount(e.target.value)}
                    >
                      {tgStatus.accounts.map((acc) => (
                        <option key={acc.did} value={acc.did}>
                          @{acc.handle} {acc.active ? '(active)' : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <TextField
                  id="tg-name"
                  label="Profile label"
                  value={tgProfileName}
                  onChange={setTgProfileName}
                  placeholder={`Tangled (${tgStatus.handle})`}
                  hint="Optional."
                />
                {knotInput}
              </div>

              <TransportChoice
                transport={transport}
                onTransportChange={setTransport}
                sshKeyPath={sshKeyPath}
                onSshKeyPathChange={setSshKeyPath}
                localKeys={localKeys}
              />

              <FormError message={formError} />
              <SubmitButton
                busy={importingTg}
                busyLabel="Importing from tg CLI…"
                label="Import from tg CLI"
                icon={<Terminal size={14} />}
              />
            </form>
          ) : (
            <div className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-4 space-y-2 text-[12.5px]">
              <div className="font-medium text-[var(--fg)]">
                {tgStatus?.available
                  ? 'tg CLI is installed on this server, but not signed in.'
                  : 'tg CLI was not found on this server.'}
              </div>
              <p className="text-[var(--fg-secondary)] m-0">
                {tgStatus?.available ? (
                  <>
                    Run <code className="font-mono px-1 py-0.5 rounded bg-[var(--bg-muted)]">tg auth login</code> on
                    the host where GitSync runs, then refresh this page.
                  </>
                ) : (
                  <>
                    Install <code className="font-mono">tg</code> from{' '}
                    <ExternalLink href="https://tgcli.wisp.place/">tgcli.wisp.place</ExternalLink>{' '}
                    and run <code className="font-mono">tg auth login</code>, or use an ATProto App
                    Password instead.
                  </>
                )}
              </p>
            </div>
          )}
        </div>
      )}

      {mode === 'app' && (
        <form onSubmit={(e) => void submitApp(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id="tl-name" label="Profile label" value={appName} onChange={setAppName} />
            <TextField id="tl-handle" label="ATProto handle or DID" mono value={handle} onChange={setHandle}
              placeholder="alice.bsky.social"
              hint="Your Bluesky handle, a .tngl.sh handle, or a did:plc / did:web identifier." />
            <SecretField id="tl-password" label="ATProto App Password" value={appPassword}
              onChange={setAppPassword} placeholder="xxxx-xxxx-xxxx-xxxx"
              hint="Issued from Bluesky settings. Used to mint a short-lived PDS session." />
            {knotInput}
            <TextField id="tl-pds" label="Custom PDS URL (optional)" mono full value={pdsUrl}
              onChange={setPdsUrl} placeholder="https://bsky.social"
              hint="Leave blank to auto-discover the PDS from your handle." />
          </div>

          <TransportChoice transport={transport} onTransportChange={setTransport}
            sshKeyPath={sshKeyPath} onSshKeyPathChange={setSshKeyPath} localKeys={localKeys} />

          <FormError message={formError} />
          <SubmitButton busy={busy} busyLabel="Verifying ATProto session…" label="Connect Tangled"
            icon={<ShieldCheck size={14} />} />
        </form>
      )}

      {mode === 'public' && (
        <form onSubmit={(e) => void submitPublic(e)} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField id="tl-public-handle" label="Handle or DID" mono value={publicHandle}
              onChange={setPublicHandle} placeholder="tangled.org or alice.bsky.social"
              hint="Verified live against the PDS — lists public repositories and branches with no credentials." />
            <TextField id="tl-public-name" label="Profile label" hint="Optional." value={publicName}
              onChange={setPublicName}
              placeholder={publicHandle ? `Tangled (${publicHandle})` : 'Tangled (public)'} />
          </div>
          <FormError message={formError} />
          <SubmitButton busy={busy} busyLabel="Checking handle…" label="Connect Read-Only"
            icon={<Eye size={14} />} />
        </form>
      )}
    </div>
  );
}
