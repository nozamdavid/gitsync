import { useState, type ReactNode } from 'react';
import {
  AlertTriangle, Check, Copy, ExternalLink as ExternalLinkIcon, Eye, EyeOff, Loader2, Terminal,
} from 'lucide-react';
import type { CreateProfileInput, TransportMode } from '../../../shared/types';
import { api, type LocalSshKeyInfo } from '../../lib/api';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : 'Unexpected error.';
}

export function formatCountdown(totalSeconds: number): string {
  const safe = Math.max(0, totalSeconds);
  return `${Math.floor(safe / 60)}:${(safe % 60).toString().padStart(2, '0')}`;
}

/** First two fields of an OpenSSH public key — used to compare keys by material. */
export function shortPublicKey(key: string): string {
  return key.trim().split(/\s+/).slice(0, 2).join(' ');
}

// ---------------------------------------------------------------------------
// Field primitives
// ---------------------------------------------------------------------------

const labelClass = 'block text-[12px] font-medium text-[var(--fg-secondary)]';

export function Field({ label, htmlFor, hint, error, children, full }: {
  label: string;
  htmlFor?: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  /** Span both columns of the surrounding `sm:grid-cols-2` grid. */
  full?: boolean;
}) {
  return (
    <div className={full ? 'sm:col-span-2 space-y-1.5' : 'space-y-1.5'}>
      <label htmlFor={htmlFor} className={labelClass}>{label}</label>
      {children}
      {error ? <p className="text-[11.5px] text-[var(--danger)]">{error}</p>
        : hint ? <p className="text-[11.5px] text-[var(--fg-muted)]">{hint}</p> : null}
    </div>
  );
}

/** Small secondary heading above a control group (transport picker, segmented mode). */
export function GroupLabel({ children }: { children: ReactNode }) {
  return <span className={labelClass}>{children}</span>;
}

/** A labelled text input — the common case of `Field` wrapping an `input`. */
export function TextField({ id, label, hint, value, onChange, placeholder, mono, full }: {
  id: string;
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
  full?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} full={full}>
      <input
        id={id} className={mono ? 'gs-input font-mono' : 'gs-input'} value={value}
        onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        autoComplete="off" spellCheck={mono ? false : undefined}
      />
    </Field>
  );
}

export function PasswordInput({ id, value, onChange, placeholder }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="relative">
      <input
        id={id} type={visible ? 'text' : 'password'} className="gs-input pr-10" value={value}
        onChange={(e) => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" spellCheck={false}
      />
      <button
        type="button" onClick={() => setVisible((v) => !v)}
        className="gs-btn gs-btn-ghost gs-btn-sm absolute right-1 top-1/2 -translate-y-1/2 !h-7 !w-7 !px-0"
        aria-label={visible ? 'Hide value' : 'Show value'} title={visible ? 'Hide value' : 'Show value'}
      >
        {visible ? <EyeOff size={14} /> : <Eye size={14} />}
      </button>
    </div>
  );
}

/** A labelled password input with a reveal toggle. */
export function SecretField({ id, label, hint, value, onChange, placeholder, full }: {
  id: string;
  label: string;
  hint?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  full?: boolean;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} full={full}>
      <PasswordInput id={id} value={value} onChange={onChange} placeholder={placeholder} />
    </Field>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label}
      className="inline-flex p-0.5 rounded-[8px] border border-[var(--border)] bg-[var(--bg-muted)]">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value} type="button" onClick={() => onChange(option.value)} aria-pressed={active}
            className={`px-2.5 h-7 rounded-[6px] text-[12px] font-medium transition-colors cursor-pointer border ${
              active
                ? 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] shadow-[var(--shadow-sm)]'
                : 'text-[var(--fg-secondary)] border-transparent'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Selectable card used to pick a connection mode. */
export function OptionCard({ active, highlighted, title, description, onClick }: {
  active: boolean;
  highlighted?: boolean;
  title: string;
  description: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`rounded-[7px] border px-2.5 py-2 text-left transition-colors cursor-pointer ${
        active ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
          : highlighted ? 'border-[var(--success-border)] bg-[var(--success-soft)]'
            : 'border-[var(--border)] bg-[var(--bg)]'
      }`}>
      <span className={`block text-[12.5px] font-medium ${active ? 'text-[var(--accent-fg)]' : 'text-[var(--fg)]'}`}>
        {title}
      </span>
      <span className="block text-[11px] mt-0.5 leading-snug text-[var(--fg-muted)]">{description}</span>
    </button>
  );
}

export function CopyButton({ value, label }: { value: string; label: string }) {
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
    <button type="button" onClick={() => void copy()} className="gs-btn gs-btn-sm shrink-0"
      aria-label={label} title={label}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}

export function CommandBox({ command, label }: { command: string; label: string }) {
  return (
    <div className="rounded-[7px] border border-[var(--border)] bg-[var(--bg-subtle)] p-2.5 flex items-center gap-2">
      <Terminal size={14} className="shrink-0 text-[var(--fg-muted)]" />
      <code className="flex-1 font-mono text-[12px] min-w-0 truncate text-[var(--fg)]">{command}</code>
      <CopyButton value={command} label={label} />
    </div>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p className="flex items-start gap-1.5 text-[12.5px] leading-snug text-[var(--danger)]" role="alert">
      <AlertTriangle size={14} className="shrink-0 mt-0.5" />
      <span>{message}</span>
    </p>
  );
}

export function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-0.5 font-medium text-[var(--accent-fg)] hover:underline">
      {children}
      <ExternalLinkIcon size={11} />
    </a>
  );
}

export function Chip({ children, tone = 'neutral', mono, title }: {
  children: ReactNode;
  tone?: 'neutral' | 'success' | 'warning';
  mono?: boolean;
  title?: string;
}) {
  const palette =
    tone === 'success' ? 'bg-[var(--success-soft)] text-[var(--success)] border-[var(--success-border)]'
      : tone === 'warning' ? 'bg-[var(--warning-soft)] text-[var(--warning)] border-[var(--warning-border)]'
        : 'bg-[var(--bg-muted)] text-[var(--fg-secondary)] border-[var(--border)]';
  return (
    <span title={title}
      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[5px] border text-[11px] leading-none ${
        mono ? 'font-mono' : 'font-medium'
      } ${palette}`}>
      {children}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Transport + submit controls
// ---------------------------------------------------------------------------

export function TransportPicker({ transport, onTransportChange, sshKeyPath, onSshKeyPathChange, localKeys }: {
  transport: TransportMode;
  onTransportChange: (value: TransportMode) => void;
  sshKeyPath: string;
  onSshKeyPathChange: (value: string) => void;
  localKeys: LocalSshKeyInfo[];
}) {
  const usableKeys = localKeys.filter((key) => Boolean(key.privateKeyPath));
  return (
    <div className="space-y-1.5">
      <GroupLabel>Transport</GroupLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Transport" value={transport} onChange={onTransportChange}
          options={[{ value: 'https', label: 'HTTPS' }, { value: 'ssh', label: 'SSH' }]}
        />
        {transport === 'ssh' && (
          <select className="gs-select flex-1 min-w-[200px]" value={sshKeyPath}
            onChange={(e) => onSshKeyPathChange(e.target.value)} aria-label="Local SSH private key">
            <option value="">Select a local ~/.ssh key…</option>
            {usableKeys.map((key) => (
              <option key={key.privateKeyPath} value={key.privateKeyPath}>{key.name}</option>
            ))}
          </select>
        )}
      </div>
      {transport === 'ssh' && usableKeys.length === 0 && (
        <p className="text-[11.5px] text-[var(--fg-muted)]">
          No private keys found in ~/.ssh. Generate one with <code>ssh-keygen -t ed25519</code>.
        </p>
      )}
    </div>
  );
}

export function SubmitButton({ busy, busyLabel, label, icon, type = 'submit', onClick }: {
  busy: boolean;
  busyLabel: string;
  label: string;
  icon?: ReactNode;
  type?: 'submit' | 'button';
  onClick?: () => void;
}) {
  return (
    <button type={type} onClick={onClick} disabled={busy} className="gs-btn gs-btn-primary">
      {busy ? <Loader2 size={14} className="animate-spin" /> : (icon ?? null)}
      {busy ? busyLabel : label}
    </button>
  );
}

/**
 * Create a profile and report success through `onConnected`, centralising the
 * busy/error/reset flow every connect form shares. `message` receives the
 * server-assigned profile name so forms can confirm the banner text.
 */
export function useCreateProfile(onConnected: (message: string) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(input: CreateProfileInput, message: (name: string) => string) {
    setBusy(true);
    setError(null);
    try {
      const res = await api.createProfile(input);
      await onConnected(message(res.profile.name));
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, setError, create };
}
