import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import type { CreateProfileInput, TransportMode } from '../../../shared/types';
import type { LocalSshKeyInfo } from '../../lib/api';
import {
  FormError, GroupLabel, SecretField, Segmented, SubmitButton, TextField, TransportPicker, useCreateProfile,
} from './ui';

type TokenMode = 'token' | 'public';

const PROVIDERS = {
  gitea: {
    label: 'Forgejo',
    heading: 'Forgejo / Gitea',
    defaultUrl: 'https://codeberg.org',
    placeholderUser: 'codeberg-user',
    tokenPlaceholder: 'Token',
    tokenScope: 'Scope: write:repository',
    blurb:
      'Works with Codeberg, Forgejo, and Gitea instances. Create a token in Settings → Applications with repository write access.',
  },
  gitlab: {
    label: 'GitLab',
    heading: 'GitLab',
    defaultUrl: 'https://gitlab.com',
    placeholderUser: 'gitlab-user',
    tokenPlaceholder: 'glpat-…',
    tokenScope: 'Scopes: api, write_repository',
    blurb:
      'Works with gitlab.com and any self-managed GitLab instance. Create a token with the api and write_repository scopes.',
  },
} as const;

/** Shared connect form for token/username-based hosts (Forgejo/Gitea and GitLab). */
export function GenericGitConnectForm({ provider, localKeys, onConnected }: {
  provider: 'gitea' | 'gitlab';
  localKeys: LocalSshKeyInfo[];
  onConnected: (message: string) => Promise<void>;
}) {
  const info = PROVIDERS[provider];

  const [instanceUrl, setInstanceUrl] = useState<string>(info.defaultUrl);
  const [name, setName] = useState('');
  const [tokenMode, setTokenMode] = useState<TokenMode>('token');
  const [username, setUsername] = useState('');
  const [token, setToken] = useState('');
  const [transport, setTransport] = useState<TransportMode>('https');
  const [sshKeyPath, setSshKeyPath] = useState('');
  const { busy, error: formError, setError: setFormError, create } = useCreateProfile(onConnected);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const readOnly = tokenMode === 'public';
    if (readOnly && !username.trim()) return setFormError('Enter a username to create a read-only profile.');
    if (!readOnly && !token.trim()) return setFormError('Enter a personal access token.');

    const input: CreateProfileInput = {
      name: name.trim() || info.label + (readOnly && username.trim() ? ` (${username.trim()})` : ''),
      provider,
      username: username.trim() || undefined,
      token: readOnly ? undefined : token.trim(),
      baseUrl: instanceUrl.trim() || undefined,
      transport: readOnly ? 'https' : transport,
      sshKeyPath: !readOnly && transport === 'ssh' ? sshKeyPath || undefined : undefined,
      readOnly,
    };
    if (await create(input, (created) => `Connected ${created}.`)) {
      setName('');
      setUsername('');
      setToken('');
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-3">
      <p className="text-[12.5px] leading-relaxed text-[var(--fg-secondary)]">{info.blurb}</p>

      <div className="grid gap-3 sm:grid-cols-2">
        <TextField id={`${provider}-instance`} label="Instance URL" mono value={instanceUrl}
          onChange={setInstanceUrl} placeholder={info.defaultUrl} hint={`Default ${info.defaultUrl}`} />
        <TextField id={`${provider}-name`} label="Profile label" hint="Optional." value={name}
          onChange={setName} placeholder={info.label} />
      </div>

      <div className="space-y-1.5">
        <GroupLabel>Authentication</GroupLabel>
        <Segmented
          label="Authentication mode" value={tokenMode}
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
        <TextField id={`${provider}-user`} label="Username" mono value={username} onChange={setUsername}
          placeholder={info.placeholderUser} hint="Optional with a token; required for read-only." />
        {tokenMode === 'token' && (
          <SecretField id={`${provider}-token`} label="Personal access token" hint={info.tokenScope}
            value={token} onChange={setToken} placeholder={info.tokenPlaceholder} />
        )}
      </div>

      {tokenMode === 'token' && (
        <TransportPicker transport={transport} onTransportChange={setTransport}
          sshKeyPath={sshKeyPath} onSshKeyPathChange={setSshKeyPath} localKeys={localKeys} />
      )}

      <FormError message={formError} />
      <SubmitButton busy={busy} busyLabel="Verifying credentials…" label={`Connect ${info.heading}`}
        icon={<ShieldCheck size={14} />} />
    </form>
  );
}
