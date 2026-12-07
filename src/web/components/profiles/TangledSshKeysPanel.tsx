import { useEffect, useState } from 'react';
import { Check, CheckCircle2, KeyRound, Loader2, Upload } from 'lucide-react';
import type { Profile } from '../../../shared/types';
import { api, type LocalSshKeyInfo, type TangledSshKeyRecord } from '../../lib/api';
import { FormError, errorMessage, shortPublicKey } from './ui';

const keyRow =
  'flex items-center justify-between gap-2 rounded-[6px] border border-[var(--border)] bg-[var(--bg)] px-2 py-1.5';
const keyName = 'block text-[12px] font-medium truncate text-[var(--fg)]';
const keyMeta = 'block font-mono text-[10.5px] truncate text-[var(--fg-muted)]';

/**
 * Lists the SSH keys registered on a Tangled account and lets the user publish
 * the public half of a local `~/.ssh` key in one click. Keys are deduplicated by
 * their public key material, so an already-registered key cannot be added twice.
 */
export function TangledSshKeysPanel({ profile, localKeys }: {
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

  const registered = new Set((keys ?? []).map((key) => shortPublicKey(key.publicKey)));

  return (
    <div className="px-4 pb-4 pt-3 border-t border-[var(--border)] bg-[var(--bg-subtle)] space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--fg)]">
          <KeyRound size={13} className="text-[var(--fg-muted)]" />
          Tangled SSH Keys
        </div>
        <button type="button" onClick={() => void load()} disabled={loading} className="gs-btn gs-btn-ghost gs-btn-sm">
          {loading && <Loader2 size={13} className="animate-spin" />}
          Refresh
        </button>
      </div>

      {error && <FormError message={error} />}
      {notice && (
        <p className="flex items-center gap-1.5 text-[12px] text-[var(--success)]">
          <CheckCircle2 size={13} />
          {notice}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-[var(--fg-secondary)]">Registered on Tangled</div>
          {loading && !keys ? (
            <div className="flex items-center gap-1.5 text-[12px] text-[var(--fg-muted)]">
              <Loader2 size={12} className="animate-spin" />
              Loading keys…
            </div>
          ) : (keys ?? []).length === 0 ? (
            <p className="text-[12px] text-[var(--fg-muted)]">No SSH keys registered on this account yet.</p>
          ) : (
            <ul className="space-y-1">
              {(keys ?? []).map((key) => (
                <li key={key.rkey} className={keyRow}>
                  <span className="min-w-0">
                    <span className={keyName}>{key.name}</span>
                    <span className={keyMeta}>{key.rkey}</span>
                  </span>
                  <span className="font-mono text-[10.5px] shrink-0 text-[var(--fg-muted)]">
                    {key.createdAt ? new Date(key.createdAt).toLocaleDateString() : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="text-[12px] font-medium text-[var(--fg-secondary)]">Local ~/.ssh keys</div>
          {localKeys.length === 0 ? (
            <p className="text-[12px] text-[var(--fg-muted)]">No public keys found in ~/.ssh.</p>
          ) : (
            <ul className="space-y-1">
              {localKeys.map((key) => {
                const alreadyRegistered = registered.has(shortPublicKey(key.publicKey));
                const busy = registering === key.name;
                return (
                  <li key={key.name} className={keyRow}>
                    <span className="min-w-0">
                      <span className={keyName}>{key.name}</span>
                      <span className={keyMeta}>{shortPublicKey(key.publicKey)}</span>
                    </span>
                    <button
                      type="button" onClick={() => void register(key)} disabled={alreadyRegistered || busy}
                      className={`gs-btn gs-btn-sm shrink-0 ${alreadyRegistered ? '' : 'gs-btn-primary'}`}
                      title={alreadyRegistered
                        ? 'This public key is already registered'
                        : `Register ${key.name} on Tangled`}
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

      <p className="text-[11.5px] leading-snug text-[var(--fg-muted)]">
        Registering a key publishes its public half to your Tangled account. SSH transport pushes
        will then use the matching private key on this machine.
      </p>
    </div>
  );
}
