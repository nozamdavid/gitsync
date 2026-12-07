import { useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, BadgeCheck, Check, KeyRound, Loader2, Pencil, ShieldCheck, Trash2, X } from 'lucide-react';
import type { Profile, TransportMode, UpdateProfileInput } from '../../../shared/types';
import { api, type LocalSshKeyInfo } from '../../lib/api';
import { ProviderIcon, providerLabel } from '../ProviderIcon';
import { Chip, FormError, SecretField, TextField, TransportPicker, errorMessage } from './ui';

const META = 'truncate max-w-[260px]';

// ---------------------------------------------------------------------------
// Inline editor
// ---------------------------------------------------------------------------

function EditProfileForm({ profile, localKeys, onSaved, onCancel }: {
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
    if (!trimmedName) return setError('Profile name is required.');

    const patch: UpdateProfileInput = {
      name: trimmedName,
      transport,
      sshKeyPath: transport === 'ssh' ? sshKeyPath.trim() : '',
      baseUrl: baseUrl.trim(),
    };
    // Tangled needs an explicit Knot; the rest fall back to provider defaults.
    if (profile.provider === 'tangled') patch.knotUrl = knotUrl.trim() || 'https://knot1.tangled.sh';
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

  const isGitHub = profile.provider === 'github';
  const isTangled = profile.provider === 'tangled';
  const baseUrlLabel = isGitHub ? 'Custom API URL (GitHub Enterprise)' : isTangled ? 'Custom PDS URL' : 'Instance URL';
  const baseUrlHint = isTangled
    ? 'Leave blank to auto-discover the PDS from your handle.'
    : 'Leave blank to use the provider default.';
  const baseUrlPlaceholder = isGitHub ? 'https://github.example.com/api/v3'
    : isTangled ? 'https://bsky.social' : 'https://codeberg.org';

  return (
    <form onSubmit={(e) => void submit(e)}
      className="px-4 pb-4 pt-3 border-t border-[var(--border)] bg-[var(--bg-subtle)] space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`edit-name-${profile.id}`} label="Profile name" value={name} onChange={setName} />
        {isTangled && (
          <TextField id={`edit-knot-${profile.id}`} label="Default Knot URL" mono value={knotUrl}
            onChange={setKnotUrl} placeholder="https://knot1.tangled.sh"
            hint="Tangled Knot that hosts your repositories." />
        )}
        <TextField id={`edit-base-${profile.id}`} label={baseUrlLabel} mono value={baseUrl}
          onChange={setBaseUrl} placeholder={baseUrlPlaceholder} hint={baseUrlHint} />
        <TransportPicker transport={transport} onTransportChange={setTransport}
          sshKeyPath={sshKeyPath} onSshKeyPathChange={setSshKeyPath} localKeys={localKeys} />
        <SecretField id={`edit-token-${profile.id}`} full
          label={profile.readOnly ? 'Token (upgrade to read-write)' : 'Replace stored token'}
          hint="Leave blank to keep the token already stored." value={token} onChange={setToken}
          placeholder={profile.hasCredentials ? '•••••••• (stored)' : 'Paste a new token'} />
      </div>

      {error && <FormError message={error} />}

      <div className="flex items-center gap-2">
        <button type="submit" disabled={saving} className="gs-btn gs-btn-primary gs-btn-sm">
          {saving ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
          {saving ? 'Saving…' : 'Save changes'}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} className="gs-btn gs-btn-ghost gs-btn-sm">
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Connected profile card
// ---------------------------------------------------------------------------

export function ProfileCard({ profile, localKeys, onChanged, renderKeyManager }: {
  profile: Profile;
  localKeys: LocalSshKeyInfo[];
  onChanged: () => Promise<void>;
  /** Rendered when the SSH key panel is open (Tangled profiles with credentials). */
  renderKeyManager: () => ReactNode;
}) {
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [showKeys, setShowKeys] = useState(false);
  const [removeArmed, setRemoveArmed] = useState(false);
  const [removing, setRemoving] = useState(false);

  const canManageKeys = profile.provider === 'tangled' && profile.hasCredentials;
  const error = verifyError ?? profile.lastError;
  const locationLabel = profile.provider === 'tangled' ? profile.knotUrl : profile.baseUrl;
  const locationTitle = profile.provider === 'tangled' ? 'Default Knot URL'
    : profile.provider === 'github' ? 'Custom API URL' : 'Instance URL';

  async function verify() {
    setVerifying(true);
    setVerifyError(null);
    try {
      const res = await api.verifyProfile(profile.id);
      if (!res.valid) setVerifyError(res.error ?? 'Verification failed.');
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

  const toggleClass = (active: boolean) => `gs-btn gs-btn-sm ${active ? '!border-[var(--accent)]' : ''}`;

  return (
    <div>
      <div className="flex flex-wrap items-start gap-3 px-4 py-3">
        {profile.avatarUrl ? (
          <img src={profile.avatarUrl} alt=""
            className="w-7 h-7 rounded-full shrink-0 object-cover border border-[var(--border)]" />
        ) : (
          <span className="w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center
            bg-[var(--bg-muted)] text-[var(--fg-muted)]">
            <ProviderIcon provider={profile.provider} size={14} />
          </span>
        )}

        <div className="flex-1 min-w-[240px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-semibold text-[var(--fg)]">{profile.name}</span>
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

          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11.5px]
            text-[var(--fg-muted)]">
            {profile.did && <span className={META} title={profile.did}>{profile.did}</span>}
            {locationLabel && (
              <span className={META} title={`${locationTitle}: ${locationLabel}`}>{locationLabel}</span>
            )}
            {profile.sshKeyPath && profile.transport === 'ssh' && (
              <span className={META} title={profile.sshKeyPath}>{profile.sshKeyPath}</span>
            )}
            {profile.lastVerifiedAt && (
              <span className="tabular-nums">verified {new Date(profile.lastVerifiedAt).toLocaleString()}</span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <button type="button" onClick={() => void verify()} disabled={verifying} className="gs-btn gs-btn-sm">
            {verifying ? <Loader2 size={12} className="animate-spin" /> : <ShieldCheck size={12} />}
            {verifying ? 'Verifying…' : 'Verify'}
          </button>

          {canManageKeys && (
            <button type="button" onClick={() => setShowKeys((v) => !v)} aria-expanded={showKeys}
              className={toggleClass(showKeys)}>
              <KeyRound size={12} />
              SSH Keys
            </button>
          )}

          <button type="button" aria-expanded={editing}
            onClick={() => {
              setEditing((v) => !v);
              setRemoveArmed(false);
            }}
            className={toggleClass(editing)}>
            <Pencil size={12} />
            Edit
          </button>

          {removeArmed ? (
            <span className="inline-flex items-center gap-1">
              <button type="button" onClick={() => void remove()} disabled={removing}
                className="gs-btn gs-btn-danger gs-btn-sm">
                {removing ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                {removing ? 'Removing…' : 'Confirm remove?'}
              </button>
              <button type="button" onClick={() => setRemoveArmed(false)} disabled={removing}
                className="gs-btn gs-btn-ghost gs-btn-sm !px-1.5" aria-label="Cancel removal" title="Cancel removal">
                <X size={13} />
              </button>
            </span>
          ) : (
            <button type="button" className="gs-btn gs-btn-ghost gs-btn-sm !text-[var(--danger)]"
              onClick={() => {
                setRemoveArmed(true);
                setEditing(false);
              }}>
              <Trash2 size={12} />
              Remove
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mx-4 mb-3 flex items-start gap-2 rounded-[6px] border px-2.5 py-2 text-[12px]
          border-[var(--danger-border)] bg-[var(--danger-soft)] text-[var(--danger)]">
          <AlertTriangle size={13} className="shrink-0 mt-0.5" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      {editing && (
        <EditProfileForm
          profile={profile} localKeys={localKeys} onCancel={() => setEditing(false)}
          onSaved={async () => {
            await onChanged();
            setEditing(false);
          }}
        />
      )}

      {showKeys && canManageKeys && renderKeyManager()}
    </div>
  );
}
