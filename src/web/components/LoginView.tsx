import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  ExternalLink,
  GitCompareArrows,
  KeyRound,
  Moon,
  ShieldCheck,
  Sun,
} from 'lucide-react';
import type { AuthStatusResponse } from '../../shared/types';
import { api } from '../lib/api';

export interface LoginViewProps {
  oauthMode: 'native' | 'web';
  oauthCallbackUrl: string;
  initialError?: string | null;
  dark: boolean;
  onToggleTheme: () => void;
  onAuthenticated: (status: AuthStatusResponse) => void;
}

type AuthTab = 'oauth' | 'password';

export function LoginView({
  oauthMode,
  oauthCallbackUrl,
  initialError,
  dark,
  onToggleTheme,
  onAuthenticated,
}: LoginViewProps) {
  const isRemoteHost =
    typeof window !== 'undefined' &&
    window.location.hostname !== '127.0.0.1' &&
    window.location.hostname !== 'localhost';

  const [tab, setTab] = useState<AuthTab>('oauth');
  const [handle, setHandle] = useState('');
  const [password, setPassword] = useState('');
  const [pdsUrl, setPdsUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);

  async function handleOAuthSubmit(e: FormEvent) {
    e.preventDefault();
    const cleaned = handle.trim();
    if (!cleaned) {
      setError('Enter your ATProto handle (e.g. noz.am or alice.bsky.social).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.startAtprotoOAuth(cleaned);
      window.location.assign(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start ATProto OAuth.');
      setSubmitting(false);
    }
  }

  async function handlePasswordSubmit(e: FormEvent) {
    e.preventDefault();
    const cleanedHandle = handle.trim();
    const cleanedPass = password.trim();
    if (!cleanedHandle || !cleanedPass) {
      setError('Enter both your ATProto handle (or DID) and an App Password.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const status = await api.loginAtprotoPassword(
        cleanedHandle,
        cleanedPass,
        pdsUrl.trim() || undefined
      );
      onAuthenticated(status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed. Check your credentials.');
      setSubmitting(false);
    }
  }

  return (
    <div
      className="min-h-full w-full flex flex-col justify-between px-4 py-8"
      style={{ background: 'var(--bg-subtle)' }}
    >
      {/* Top bar with theme toggle */}
      <div className="w-full max-w-[440px] mx-auto flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div
            className="w-7 h-7 rounded-md flex items-center justify-center text-white"
            style={{ background: 'var(--accent)' }}
            aria-hidden="true"
          >
            <GitCompareArrows size={15} strokeWidth={2.2} />
          </div>
          <span className="font-semibold text-[15px] tracking-tight" style={{ color: 'var(--fg)' }}>
            GitSync
          </span>
        </div>

        <button
          type="button"
          onClick={onToggleTheme}
          className="gs-btn gs-btn-ghost gs-btn-sm !px-2"
          title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {dark ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>

      {/* Main auth card */}
      <main className="w-full max-w-[440px] mx-auto my-8">
        <div
          className="rounded-xl border overflow-hidden"
          style={{
            background: 'var(--bg)',
            borderColor: 'var(--border)',
            boxShadow: 'var(--shadow-sm)',
          }}
        >
          <div className="px-6 pt-6 pb-5 border-b" style={{ borderColor: 'var(--border)' }}>
            <h1 className="text-[19px] font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
              Sign in with ATProto
            </h1>
            <p className="text-[13px] mt-1 leading-relaxed" style={{ color: 'var(--fg-secondary)' }}>
              Your ATProto identity signs you into GitSync and connects your Tangled repositories
              automatically.
            </p>
          </div>

          <div className="p-6 space-y-5">
            {/* Method tabs */}
            <div
              role="tablist"
              aria-label="Sign-in method"
              className="grid grid-cols-2 gap-1 p-1 rounded-lg border"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'oauth'}
                onClick={() => {
                  setTab('oauth');
                  setError(null);
                }}
                className="flex items-center justify-center gap-1.5 h-8 rounded-[6px] text-[12.5px] font-medium transition-colors cursor-pointer border"
                style={
                  tab === 'oauth'
                    ? {
                        background: 'var(--bg)',
                        color: 'var(--fg)',
                        borderColor: 'var(--border)',
                        boxShadow: 'var(--shadow-sm)',
                      }
                    : {
                        background: 'transparent',
                        color: 'var(--fg-secondary)',
                        borderColor: 'transparent',
                      }
                }
              >
                <ShieldCheck size={13} />
                ATProto OAuth
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'password'}
                onClick={() => {
                  setTab('password');
                  setError(null);
                }}
                className="flex items-center justify-center gap-1.5 h-8 rounded-[6px] text-[12.5px] font-medium transition-colors cursor-pointer border"
                style={
                  tab === 'password'
                    ? {
                        background: 'var(--bg)',
                        color: 'var(--fg)',
                        borderColor: 'var(--border)',
                        boxShadow: 'var(--shadow-sm)',
                      }
                    : {
                        background: 'transparent',
                        color: 'var(--fg-secondary)',
                        borderColor: 'transparent',
                      }
                }
              >
                <KeyRound size={13} />
                App Password
              </button>
            </div>

            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-lg border px-3 py-2.5 text-[12.5px]"
                style={{
                  borderColor: 'var(--danger-border)',
                  background: 'var(--danger-soft)',
                  color: 'var(--danger)',
                }}
              >
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span className="break-words">{error}</span>
              </div>
            )}

            {tab === 'oauth' ? (
              <form onSubmit={(e) => void handleOAuthSubmit(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="atproto-oauth-handle"
                    className="block text-[12px] font-medium mb-1.5"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    ATProto Handle or DID
                  </label>
                  <input
                    id="atproto-oauth-handle"
                    type="text"
                    autoComplete="username"
                    autoFocus
                    placeholder="noz.am or alice.bsky.social"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    disabled={submitting}
                    className="gs-input font-mono text-[13px]"
                  />
                  <p className="text-[11.5px] mt-1.5" style={{ color: 'var(--fg-muted)' }}>
                    Redirects to your PDS authorization screen. No password is shared with GitSync.
                  </p>
                </div>

                {oauthMode === 'native' && isRemoteHost && (
                  <div
                    className="rounded-lg border px-3 py-2.5 text-[12px] leading-relaxed"
                    style={{
                      borderColor: 'var(--warning-border)',
                      background: 'var(--warning-soft)',
                      color: 'var(--warning)',
                    }}
                  >
                    Native loopback OAuth redirects to{' '}
                    <code className="font-mono">{oauthCallbackUrl}</code>. Since you are visiting
                    from a remote hostname, use the{' '}
                    <button
                      type="button"
                      onClick={() => setTab('password')}
                      className="underline font-medium cursor-pointer"
                    >
                      App Password
                    </button>{' '}
                    tab or access locally on <code className="font-mono">127.0.0.1</code>.
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || !handle.trim()}
                  className="gs-btn gs-btn-primary w-full justify-center !h-9"
                >
                  {submitting ? 'Redirecting to PDS…' : 'Continue with ATProto'}
                  {!submitting && <ArrowRight size={14} />}
                </button>
              </form>
            ) : (
              <form onSubmit={(e) => void handlePasswordSubmit(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="atproto-pw-handle"
                    className="block text-[12px] font-medium mb-1.5"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    ATProto Handle or DID
                  </label>
                  <input
                    id="atproto-pw-handle"
                    type="text"
                    autoComplete="username"
                    autoFocus
                    placeholder="noz.am or alice.bsky.social"
                    value={handle}
                    onChange={(e) => setHandle(e.target.value)}
                    disabled={submitting}
                    className="gs-input font-mono text-[13px]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="atproto-pw-secret"
                    className="block text-[12px] font-medium mb-1.5"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    App Password
                  </label>
                  <input
                    id="atproto-pw-secret"
                    type="password"
                    autoComplete="current-password"
                    placeholder="xxxx-xxxx-xxxx-xxxx"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={submitting}
                    className="gs-input font-mono text-[13px]"
                  />
                  <p className="text-[11.5px] mt-1.5" style={{ color: 'var(--fg-muted)' }}>
                    Verified directly against your PDS. Signs into the same account as ATProto
                    OAuth.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="atproto-pw-pds"
                    className="block text-[12px] font-medium mb-1.5"
                    style={{ color: 'var(--fg-secondary)' }}
                  >
                    PDS URL <span style={{ color: 'var(--fg-muted)' }}>(optional, auto-resolved)</span>
                  </label>
                  <input
                    id="atproto-pw-pds"
                    type="url"
                    placeholder="https://bsky.social"
                    value={pdsUrl}
                    onChange={(e) => setPdsUrl(e.target.value)}
                    disabled={submitting}
                    className="gs-input font-mono text-[12.5px]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={submitting || !handle.trim() || !password.trim()}
                  className="gs-btn gs-btn-primary w-full justify-center !h-9"
                >
                  {submitting ? 'Signing in…' : 'Sign in with App Password'}
                  {!submitting && <ArrowRight size={14} />}
                </button>
              </form>
            )}
          </div>

          {/* Client metadata mode strip */}
          <div
            className="px-6 py-3 border-t flex items-center justify-between gap-2 text-[11.5px]"
            style={{
              borderColor: 'var(--border)',
              background: 'var(--bg-subtle)',
              color: 'var(--fg-muted)',
            }}
          >
            <span>
              OAuth metadata:{' '}
              <span className="font-mono" style={{ color: 'var(--fg-secondary)' }}>
                {oauthMode === 'native' ? 'native (loopback)' : 'web (confidential)'}
              </span>
            </span>
            <a
              href="/oauth/client-metadata.json"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:underline"
              style={{ color: 'var(--fg-secondary)' }}
            >
              client-metadata.json
              <ExternalLink size={11} />
            </a>
          </div>
        </div>
      </main>

      <footer
        className="w-full max-w-[440px] mx-auto text-center text-[11.5px]"
        style={{ color: 'var(--fg-muted)' }}
      >
        Each user&apos;s profiles, credentials, sync rules, and alerts are isolated per ATProto DID.
      </footer>
    </div>
  );
}
