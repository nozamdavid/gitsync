import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, GitCompareArrows, Plus, Server, X } from 'lucide-react';
import type { AuthUser, GhCliStatus, Profile, ProviderType, TgCliStatus } from '../../shared/types';
import { api, type LocalSshKeyInfo } from '../lib/api';
import { ProviderIcon } from './ProviderIcon';
import { Chip, errorMessage } from './profiles/ui';
import { ProfileCard } from './profiles/ProfileCard';
import { TangledSshKeysPanel } from './profiles/TangledSshKeysPanel';
import { GitHubConnectForm } from './profiles/GitHubConnectForm';
import { TangledConnectForm } from './profiles/TangledConnectForm';
import { GenericGitConnectForm } from './profiles/GenericGitConnectForm';

export interface ProfilesViewProps {
  user: AuthUser;
  profiles: Profile[];
  initialProvider?: ProviderType;
  onProfilesChanged: () => Promise<void>;
  onNavigateCompare: () => void;
}

type Banner = { tone: 'success' | 'danger'; message: string };

const PROVIDER_TABS: Array<{ value: ProviderType; label: string }> = [
  { value: 'github', label: 'GitHub' },
  { value: 'tangled', label: 'Tangled.org' },
  { value: 'gitea', label: 'Forgejo / Gitea' },
  { value: 'gitlab', label: 'GitLab' },
];

const ACTIVE_TAB = 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] shadow-[var(--shadow-sm)]';
const tabClass = (active: boolean) =>
  `flex items-center justify-center gap-1.5 h-8 rounded-[6px] text-[12.5px] font-medium transition-colors
   cursor-pointer border ${active ? ACTIVE_TAB : 'text-[var(--fg-secondary)] border-transparent'}`;

export function ProfilesView({
  user, profiles, initialProvider, onProfilesChanged, onNavigateCompare,
}: ProfilesViewProps) {
  const [provider, setProvider] = useState<ProviderType>(initialProvider ?? 'github');
  const [localKeys, setLocalKeys] = useState<LocalSshKeyInfo[]>([]);
  const [keysError, setKeysError] = useState<string | null>(null);
  const [ghStatus, setGhStatus] = useState<GhCliStatus | null>(null);
  const [ghDetecting, setGhDetecting] = useState(true);
  const [ghDetectError, setGhDetectError] = useState<string | null>(null);
  const [tgStatus, setTgStatus] = useState<TgCliStatus | null>(null);
  const [tgDetecting, setTgDetecting] = useState(true);
  const [tgDetectError, setTgDetectError] = useState<string | null>(null);
  const [banner, setBanner] = useState<Banner | null>(null);

  useEffect(() => {
    if (initialProvider) setProvider(initialProvider);
  }, [initialProvider]);

  // Detect host-local SSH keys and gh/tg CLIs only for the server admin.
  useEffect(() => {
    if (!user.isAdmin) {
      setLocalKeys([]);
      setKeysError(null);
      setGhStatus(null);
      setGhDetecting(false);
      setTgStatus(null);
      setTgDetecting(false);
      return;
    }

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

    void (async () => {
      setTgDetecting(true);
      try {
        const status = await api.detectTgCli();
        if (!cancelled) setTgStatus(status);
      } catch (err) {
        if (!cancelled) setTgDetectError(errorMessage(err));
      } finally {
        if (!cancelled) setTgDetecting(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user.isAdmin]);

  async function handleConnected(message: string) {
    setBanner({ tone: 'success', message });
    await onProfilesChanged();
  }

  const needsMore = profiles.length < 2;

  return (
    <div className="flex flex-col h-full min-h-0">
      <header className="flex flex-wrap items-start justify-between gap-3 px-6 py-4 border-b shrink-0
        border-[var(--border)]">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight text-[var(--fg)]">Git Server Profiles</h1>
          <p className="text-[13px] mt-0.5 max-w-[640px] text-[var(--fg-secondary)]">
            Connect two or more git accounts to compare repositories and keep branches in sync.
            Credentials are encrypted locally with AES-256-GCM.
          </p>
        </div>
        {profiles.length >= 2 && (
          <button type="button" onClick={onNavigateCompare} className="gs-btn gs-btn-primary">
            <GitCompareArrows size={14} />
            Compare Repositories
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-5">
        <div className="max-w-[900px] mx-auto space-y-7">
          {banner && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-[7px] border px-3 py-2.5 ${
                banner.tone === 'success'
                  ? 'border-[var(--success-border)] bg-[var(--success-soft)] text-[var(--success)]'
                  : 'border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]'
              }`}
            >
              {banner.tone === 'success'
                ? <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                : <AlertTriangle size={15} className="shrink-0 mt-0.5" />}
              <span className="flex-1 text-[12.5px] font-medium break-words">{banner.message}</span>
              <button type="button" onClick={() => setBanner(null)}
                className="gs-btn gs-btn-ghost gs-btn-sm !h-6 !px-1 !text-inherit" aria-label="Dismiss message">
                <X size={13} />
              </button>
            </div>
          )}

          <section className="space-y-3" aria-labelledby="connected-profiles-heading">
            <div className="flex items-baseline justify-between gap-2">
              <h2 id="connected-profiles-heading" className="text-[14px] font-semibold text-[var(--fg)]">
                Connected Profiles
              </h2>
              <span className="text-[12px] tabular-nums text-[var(--fg-muted)]">{profiles.length} connected</span>
            </div>

            {profiles.length === 0 ? (
              <div className="rounded-lg border border-dashed px-5 py-8 text-center
                border-[var(--border-strong)] bg-[var(--bg-subtle)]">
                <span className="w-9 h-9 rounded-full inline-flex items-center justify-center mb-2.5
                  bg-[var(--bg-muted)] text-[var(--fg-muted)]">
                  <Server size={17} />
                </span>
                <div className="text-[13.5px] font-medium text-[var(--fg)]">No profiles connected yet</div>
                <p className="text-[12.5px] mt-1 max-w-[420px] mx-auto text-[var(--fg-secondary)]">
                  Add your first account below. Two profiles unlock side-by-side repository
                  comparison and branch sync rules.
                </p>
              </div>
            ) : (
              <div className="rounded-lg border overflow-hidden divide-y divide-[var(--border)]
                border-[var(--border)] bg-[var(--bg)]">
                {profiles.map((profile) => (
                  <ProfileCard
                    key={profile.id} profile={profile} localKeys={localKeys} onChanged={onProfilesChanged}
                    renderKeyManager={() => <TangledSshKeysPanel profile={profile} localKeys={localKeys} />}
                  />
                ))}
              </div>
            )}
          </section>

          <section
            className={`rounded-lg border bg-[var(--bg)] ${
              needsMore ? 'border-[var(--border-strong)]' : 'border-[var(--border)]'
            }`}
            aria-labelledby="add-profile-heading"
          >
            <div className="px-5 py-3.5 border-b border-[var(--border)] flex flex-wrap items-start
              justify-between gap-2">
              <div>
                <h2 id="add-profile-heading"
                  className="text-[14px] font-semibold flex items-center gap-1.5 text-[var(--fg)]">
                  <Plus size={15} className="text-[var(--fg-muted)]" />
                  Add a Profile
                </h2>
                <p className="text-[12.5px] mt-0.5 text-[var(--fg-secondary)]">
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
              <div role="tablist" aria-label="Provider"
                className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 p-1 rounded-[8px] border
                  border-[var(--border)] bg-[var(--bg-subtle)]">
                {PROVIDER_TABS.map((tab) => {
                  const active = provider === tab.value;
                  return (
                    <button
                      key={tab.value} type="button" role="tab" aria-selected={active}
                      onClick={() => {
                        setProvider(tab.value);
                        setBanner(null);
                      }}
                      className={tabClass(active)}
                    >
                      <ProviderIcon provider={tab.value} size={13} className={active ? 'opacity-100' : 'opacity-70'} />
                      {tab.label}
                    </button>
                  );
                })}
              </div>

              {keysError && (
                <p className="text-[12px] text-[var(--fg-muted)]">
                  Could not read local SSH keys ({keysError}). SSH transport key selection will be unavailable.
                </p>
              )}

              {provider === 'github' && (
                <GitHubConnectForm
                  ghStatus={ghStatus} ghDetecting={ghDetecting} ghDetectError={ghDetectError}
                  localKeys={localKeys} onConnected={handleConnected}
                />
              )}
              {provider === 'tangled' && (
                <TangledConnectForm
                  tgStatus={tgStatus}
                  tgDetecting={tgDetecting}
                  tgDetectError={tgDetectError}
                  localKeys={localKeys}
                  onConnected={handleConnected}
                />
              )}
              {(provider === 'gitea' || provider === 'gitlab') && (
                <GenericGitConnectForm
                  key={provider} provider={provider} localKeys={localKeys} onConnected={handleConnected}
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
