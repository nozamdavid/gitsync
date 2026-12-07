import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  Webhook,
  XCircle,
} from 'lucide-react';
import type {
  AuthUser,
  DriftCheckResult,
  NotificationRecord,
  TelegramConfig,
  TelegramDetectedChat,
  WebhookConfig,
} from '../../shared/types';
import { api } from '../lib/api';

export interface SettingsViewProps {
  user: AuthUser;
  onConfigChanged?: () => void;
  onRulesImported?: () => Promise<void>;
}

export function SettingsView({ user, onConfigChanged, onRulesImported }: SettingsViewProps) {
  // Telegram state
  const [tg, setTg] = useState<TelegramConfig | null>(null);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState('');
  const [threadId, setThreadId] = useState('');
  const [savingTg, setSavingTg] = useState(false);
  const [detectingChats, setDetectingChats] = useState(false);
  const [detectedChats, setDetectedChats] = useState<TelegramDetectedChat[]>([]);
  const [testingTg, setTestingTg] = useState(false);
  const [runningDrift, setRunningDrift] = useState(false);
  const [driftResult, setDriftResult] = useState<DriftCheckResult | null>(null);
  const [tgMessage, setTgMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [notifLog, setNotifLog] = useState<NotificationRecord[]>([]);

  // Webhook state
  const [webhook, setWebhook] = useState<WebhookConfig | null>(null);
  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null);
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  // Import/Export state
  const [ioMessage, setIoMessage] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [importing, setImporting] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [tgRes, logRes, whRes] = await Promise.all([
        api.getTelegramConfig(),
        api.listNotificationLog(25),
        api.getWebhookConfig(),
      ]);
      setTg(tgRes.config);
      setChatId(tgRes.config.chatId);
      setThreadId(tgRes.config.messageThreadId ?? '');
      setNotifLog(logRes.notifications);
      setWebhook(whRes.config);
    } catch {
      // keep defaults
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const copyText = (key: string, value: string) => {
    void navigator.clipboard.writeText(value);
    setCopiedField(key);
    setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1800);
  };

  const handleSaveTelegram = async () => {
    if (!tg) return;
    setSavingTg(true);
    setTgMessage(null);
    try {
      const res = await api.updateTelegramConfig({
        enabled: tg.enabled,
        ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
        chatId: chatId.trim(),
        messageThreadId: threadId.trim(),
        notifyOnDrift: tg.notifyOnDrift,
        notifyOnConflict: tg.notifyOnConflict,
        notifyOnError: tg.notifyOnError,
        notifyOnSuccess: tg.notifyOnSuccess,
        notifyOnResolved: tg.notifyOnResolved,
        driftCheckIntervalMinutes: tg.driftCheckIntervalMinutes,
        cooldownMinutes: tg.cooldownMinutes,
      });
      setTg(res.config);
      setBotToken('');
      setTgMessage({ tone: 'success', text: 'Telegram notification settings saved.' });
      onConfigChanged?.();
    } catch (err) {
      setTgMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save Telegram settings.',
      });
    } finally {
      setSavingTg(false);
    }
  };

  const handleDetectChats = async () => {
    setDetectingChats(true);
    setTgMessage(null);
    try {
      const res = await api.detectTelegramChats(botToken.trim() || undefined);
      setDetectedChats(res.chats);
      if (res.chats.length === 0) {
        setTgMessage({
          tone: 'error',
          text: 'No recent messages found. Send /start to your bot in Telegram first, then click Auto-detect again.',
        });
      } else if (res.chats.length === 1) {
        setChatId(res.chats[0].chatId);
        if (res.chats[0].messageThreadId) setThreadId(res.chats[0].messageThreadId);
        setTgMessage({
          tone: 'success',
          text: `Detected chat "${res.chats[0].title}" (${res.chats[0].chatId}).`,
        });
      }
    } catch (err) {
      setTgMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to detect Telegram chats.',
      });
    } finally {
      setDetectingChats(false);
    }
  };

  const handleSendTest = async () => {
    setTestingTg(true);
    setTgMessage(null);
    try {
      const res = await api.sendTestTelegram({
        ...(botToken.trim() ? { botToken: botToken.trim() } : {}),
        chatId: chatId.trim() || undefined,
        messageThreadId: threadId.trim() || undefined,
      });
      setTg(res.config);
      setTgMessage({ tone: 'success', text: 'Test alert delivered to Telegram.' });
      const logRes = await api.listNotificationLog(25);
      setNotifLog(logRes.notifications);
    } catch (err) {
      setTgMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to send test alert.',
      });
    } finally {
      setTestingTg(false);
    }
  };

  const handleRunDriftCheck = async () => {
    setRunningDrift(true);
    setTgMessage(null);
    try {
      const res = await api.runDriftCheck(true);
      setDriftResult(res);
      const [tgRes, logRes] = await Promise.all([
        api.getTelegramConfig(),
        api.listNotificationLog(25),
      ]);
      setTg(tgRes.config);
      setNotifLog(logRes.notifications);
    } catch (err) {
      setTgMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Drift check failed.',
      });
    } finally {
      setRunningDrift(false);
    }
  };

  const handleUpdateWebhook = async (patch: { enabled?: boolean; rotateSecret?: boolean }) => {
    setSavingWebhook(true);
    try {
      const res = await api.updateWebhookConfig(patch);
      setWebhook(res.config);
      if (res.generatedSecret) {
        setGeneratedSecret(res.generatedSecret);
      }
    } finally {
      setSavingWebhook(false);
    }
  };

  const handleExportRules = async () => {
    setIoMessage(null);
    try {
      const data = await api.exportRules();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gitsync-rules-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setIoMessage({
        tone: 'success',
        text: `Exported ${data.rules.length} sync rule(s).`,
      });
    } catch (err) {
      setIoMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to export rules.',
      });
    }
  };

  const handleImportFile = async (file: File) => {
    setImporting(true);
    setIoMessage(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { rules?: unknown[] };
      if (!Array.isArray(parsed.rules)) {
        throw new Error('File must contain a JSON object with a "rules" array.');
      }
      const res = await api.importRules({ rules: parsed.rules });
      await onRulesImported?.();
      setIoMessage({
        tone: 'success',
        text: `Imported ${res.imported} rule(s)${res.skipped.length > 0 ? ` (${res.skipped.length} skipped — matching profiles not found)` : ''}.`,
      });
    } catch (err) {
      setIoMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to import rules.',
      });
    } finally {
      setImporting(false);
    }
  };

  const webhookUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/trigger/${encodeURIComponent(user.id)}`
      : `http://127.0.0.1:4170/api/webhooks/trigger/${encodeURIComponent(user.id)}`;

  return (
    <div className="flex flex-col h-full min-h-0">
      <header
        className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b shrink-0"
        style={{ borderColor: 'var(--border)' }}
      >
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight" style={{ color: 'var(--fg)' }}>
            Notifications & Automation
          </h1>
          <p className="text-[13px] mt-0.5" style={{ color: 'var(--fg-secondary)' }}>
            Telegram drift alerts, incoming push webhooks, and sync rule backup/restore.
          </p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-6 py-6">
        <div className="max-w-3xl space-y-8">
          {/* Section 1: Telegram Notifications */}
          <section
            className="rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <div className="flex items-center gap-2.5">
                <Bell size={16} style={{ color: 'var(--accent)' }} />
                <div>
                  <h2 className="text-[14.5px] font-semibold" style={{ color: 'var(--fg)' }}>
                    Telegram Alerts & Drift Monitor
                  </h2>
                  <p className="text-[12px]" style={{ color: 'var(--fg-secondary)' }}>
                    Get notified in Telegram when repositories drift out of sync or hit conflicts.
                  </p>
                </div>
              </div>

              {tg && (
                <label className="inline-flex items-center gap-2 text-[13px] font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={tg.enabled}
                    onChange={(e) => setTg({ ...tg, enabled: e.target.checked })}
                    className="accent-[var(--accent)] w-4 h-4"
                  />
                  <span>{tg.enabled ? 'Enabled' : 'Disabled'}</span>
                </label>
              )}
            </div>

            {tg && (
              <div className="p-5 space-y-5">
                {tgMessage && (
                  <div
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border text-[13px]"
                    style={
                      tgMessage.tone === 'success'
                        ? {
                            background: 'var(--success-soft)',
                            borderColor: 'var(--success-border)',
                            color: 'var(--success)',
                          }
                        : {
                            background: 'var(--danger-soft)',
                            borderColor: 'var(--danger-border)',
                            color: 'var(--danger)',
                          }
                    }
                  >
                    {tgMessage.tone === 'success' ? (
                      <CheckCircle2 size={15} className="shrink-0" />
                    ) : (
                      <AlertTriangle size={15} className="shrink-0" />
                    )}
                    <span>{tgMessage.text}</span>
                  </div>
                )}

                {tg.lastError && (
                  <div
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border text-[12.5px]"
                    style={{
                      background: 'var(--danger-soft)',
                      borderColor: 'var(--danger-border)',
                      color: 'var(--danger)',
                    }}
                  >
                    <XCircle size={14} className="shrink-0" />
                    <span>Last Telegram error: {tg.lastError}</span>
                  </div>
                )}

                {/* Bot Credentials */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--fg)' }}>
                      Bot Token{' '}
                      {tg.hasBotToken && (
                        <span
                          className="ml-1.5 text-[11px] font-normal px-1.5 py-0.5 rounded"
                          style={{
                            background: 'var(--success-soft)',
                            color: 'var(--success)',
                          }}
                        >
                          Saved (encrypted)
                        </span>
                      )}
                    </label>
                    <input
                      type="password"
                      value={botToken}
                      onChange={(e) => setBotToken(e.target.value)}
                      placeholder={tg.hasBotToken ? '•••••••• (leave blank to keep)' : '123456:ABC-DEF…'}
                      className="gs-input font-mono text-[12.5px]"
                    />
                    <p className="text-[11.5px] mt-1" style={{ color: 'var(--fg-muted)' }}>
                      Create a bot via <span className="font-mono">@BotFather</span> with{' '}
                      <span className="font-mono">/newbot</span>, then send{' '}
                      <span className="font-mono">/start</span> to it.
                    </p>
                  </div>

                  <div>
                    <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--fg)' }}>
                      Chat ID
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={chatId}
                        onChange={(e) => setChatId(e.target.value)}
                        placeholder="e.g. 123456789 or -100..."
                        className="gs-input font-mono text-[12.5px]"
                      />
                      <button
                        type="button"
                        onClick={() => void handleDetectChats()}
                        disabled={detectingChats || (!botToken.trim() && !tg.hasBotToken)}
                        className="gs-btn shrink-0"
                        title="Reads recent messages sent to your bot via getUpdates"
                      >
                        <RefreshCw size={13} className={detectingChats ? 'animate-spin' : ''} />
                        Auto-detect
                      </button>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="text"
                        value={threadId}
                        onChange={(e) => setThreadId(e.target.value)}
                        placeholder="Forum Topic ID (optional)"
                        className="gs-input font-mono text-[12px] !h-8"
                      />
                    </div>
                  </div>
                </div>

                {detectedChats.length > 0 && (
                  <div
                    className="rounded-lg border p-3"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                  >
                    <div className="text-[12px] font-medium mb-2" style={{ color: 'var(--fg-secondary)' }}>
                      Detected Telegram Chats — click to select:
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {detectedChats.map((ch) => (
                        <button
                          key={`${ch.chatId}:${ch.messageThreadId ?? ''}`}
                          type="button"
                          onClick={() => {
                            setChatId(ch.chatId);
                            setThreadId(ch.messageThreadId ?? '');
                          }}
                          className="gs-btn gs-btn-sm"
                          style={
                            chatId === ch.chatId
                              ? {
                                  borderColor: 'var(--accent)',
                                  background: 'var(--accent-soft)',
                                  color: 'var(--accent-fg)',
                                }
                              : undefined
                          }
                        >
                          <span>{ch.title}</span>
                          <span className="font-mono opacity-75">{ch.chatId}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* Alert Triggers & Cadence */}
                <div
                  className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="space-y-2">
                    <div className="text-[12.5px] font-medium" style={{ color: 'var(--fg)' }}>
                      Alert Triggers
                    </div>
                    {(
                      [
                        ['notifyOnDrift', 'Repository drifts out of sync (diverged or missing)'],
                        ['notifyOnConflict', 'Sync hits a branch conflict requiring manual merge'],
                        ['notifyOnError', 'Sync fails with an auth, push, or API error'],
                        ['notifyOnResolved', 'Previously drifted repository is back in sync'],
                        ['notifyOnSuccess', 'Successful sync pushes new commits (verbose)'],
                      ] as const
                    ).map(([key, label]) => (
                      <label
                        key={key}
                        className="flex items-start gap-2 text-[12.5px] cursor-pointer"
                        style={{ color: 'var(--fg-secondary)' }}
                      >
                        <input
                          type="checkbox"
                          checked={tg[key]}
                          onChange={(e) => setTg({ ...tg, [key]: e.target.checked })}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--fg)' }}>
                        Automatic Drift Check Interval
                      </label>
                      <select
                        value={tg.driftCheckIntervalMinutes}
                        onChange={(e) =>
                          setTg({ ...tg, driftCheckIntervalMinutes: Number(e.target.value) })
                        }
                        className="gs-select w-full"
                      >
                        <option value={0}>Manual only</option>
                        <option value={15}>Every 15 minutes</option>
                        <option value={30}>Every 30 minutes</option>
                        <option value={60}>Every hour</option>
                        <option value={180}>Every 3 hours</option>
                        <option value={360}>Every 6 hours</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-[12.5px] font-medium mb-1" style={{ color: 'var(--fg)' }}>
                        Repeat Alert Cooldown (Anti-spam)
                      </label>
                      <select
                        value={tg.cooldownMinutes}
                        onChange={(e) => setTg({ ...tg, cooldownMinutes: Number(e.target.value) })}
                        className="gs-select w-full"
                      >
                        <option value={15}>15 minutes</option>
                        <option value={60}>1 hour (recommended)</option>
                        <option value={240}>4 hours</option>
                        <option value={720}>12 hours</option>
                        <option value={1440}>24 hours</option>
                      </select>
                      <p className="text-[11.5px] mt-1" style={{ color: 'var(--fg-muted)' }}>
                        Identical drift is muted during cooldown; new commits alert immediately.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Actions */}
                <div
                  className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t"
                  style={{ borderColor: 'var(--border)' }}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSaveTelegram()}
                      disabled={savingTg}
                      className="gs-btn gs-btn-primary"
                    >
                      {savingTg ? 'Saving…' : 'Save Telegram Settings'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSendTest()}
                      disabled={testingTg || (!botToken.trim() && !tg.hasBotToken) || !chatId.trim()}
                      className="gs-btn"
                    >
                      <Send size={13} />
                      {testingTg ? 'Sending…' : 'Send Test Message'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleRunDriftCheck()}
                    disabled={runningDrift}
                    className="gs-btn"
                  >
                    <RefreshCw size={13} className={runningDrift ? 'animate-spin' : ''} />
                    {runningDrift ? 'Checking…' : 'Run Drift Check Now'}
                  </button>
                </div>

                {/* Live Drift Check Output */}
                {driftResult && (
                  <div
                    className="rounded-lg border p-3.5 text-[12.5px] space-y-2"
                    style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-medium" style={{ color: 'var(--fg)' }}>
                        Drift Check Result ({driftResult.drifted.length} out of sync ·{' '}
                        {driftResult.notificationsSent} alert(s) sent
                        {driftResult.notificationsSuppressed > 0
                          ? ` · ${driftResult.notificationsSuppressed} suppressed by cooldown`
                          : ''}
                        )
                      </span>
                      <span className="font-mono text-[11px]" style={{ color: 'var(--fg-muted)' }}>
                        {new Date(driftResult.checkedAt).toLocaleTimeString()}
                      </span>
                    </div>
                    {driftResult.drifted.length === 0 ? (
                      <p className="m-0" style={{ color: 'var(--success)' }}>
                        All monitored repositories are in sync.
                      </p>
                    ) : (
                      <ul className="m-0 pl-4 space-y-1" style={{ color: 'var(--fg-secondary)' }}>
                        {driftResult.drifted.map((d) => (
                          <li key={d.fingerprint}>
                            <span className="font-mono font-medium" style={{ color: 'var(--fg)' }}>
                              {d.repoSlug}
                            </span>{' '}
                            — {d.detail}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Recent Notification Log */}
                {notifLog.length > 0 && (
                  <div className="pt-2">
                    <div
                      className="text-[11.5px] font-semibold uppercase tracking-wider mb-2"
                      style={{ color: 'var(--fg-muted)' }}
                    >
                      Recent Alerts ({notifLog.length})
                    </div>
                    <div
                      className="rounded-lg border divide-y max-h-48 overflow-y-auto text-[12px]"
                      style={{ borderColor: 'var(--border)' }}
                    >
                      {notifLog.map((n) => (
                        <div
                          key={n.id}
                          className="flex items-center justify-between gap-3 px-3 py-2"
                          style={{ borderColor: 'var(--border)' }}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="px-1.5 py-0.5 rounded text-[10.5px] font-mono uppercase shrink-0"
                              style={
                                n.status === 'sent'
                                  ? { background: 'var(--success-soft)', color: 'var(--success)' }
                                  : { background: 'var(--danger-soft)', color: 'var(--danger)' }
                              }
                            >
                              {n.kind}
                            </span>
                            <span className="truncate" style={{ color: 'var(--fg)' }}>
                              {n.message}
                            </span>
                            {n.error && (
                              <span className="truncate" style={{ color: 'var(--danger)' }}>
                                ({n.error})
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[11px] shrink-0" style={{ color: 'var(--fg-muted)' }}>
                            {new Date(n.createdAt).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* Section 2: Incoming Push Webhooks */}
          <section
            className="rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            <div
              className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <div className="flex items-center gap-2.5">
                <Webhook size={16} style={{ color: 'var(--accent)' }} />
                <div>
                  <h2 className="text-[14.5px] font-semibold" style={{ color: 'var(--fg)' }}>
                    Incoming Push Webhooks
                  </h2>
                  <p className="text-[12px]" style={{ color: 'var(--fg-secondary)' }}>
                    Trigger immediate syncs on GitHub, Forgejo/Gitea, GitLab, or Tangled push events.
                  </p>
                </div>
              </div>

              {webhook && (
                <label className="inline-flex items-center gap-2 text-[13px] font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={webhook.enabled}
                    disabled={savingWebhook}
                    onChange={(e) => void handleUpdateWebhook({ enabled: e.target.checked })}
                    className="accent-[var(--accent)] w-4 h-4"
                  />
                  <span>{webhook.enabled ? 'Enabled' : 'Disabled'}</span>
                </label>
              )}
            </div>

            <div className="p-5 space-y-4">
              <div>
                <label className="block text-[12px] font-medium mb-1" style={{ color: 'var(--fg-secondary)' }}>
                  Payload URL (POST)
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    readOnly
                    value={webhookUrl}
                    className="gs-input font-mono text-[12.5px]"
                  />
                  <button
                    type="button"
                    onClick={() => copyText('webhookUrl', webhookUrl)}
                    className="gs-btn shrink-0"
                  >
                    {copiedField === 'webhookUrl' ? <Check size={13} /> : <Copy size={13} />}
                    {copiedField === 'webhookUrl' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-[12.5px]" style={{ color: 'var(--fg-secondary)' }}>
                  <ShieldCheck size={15} style={{ color: webhook?.hasSecret ? 'var(--success)' : 'var(--fg-muted)' }} />
                  <span>
                    {webhook?.hasSecret
                      ? 'HMAC-SHA256 / token verification secret is active.'
                      : 'No signing secret set yet. Generate one before exposing this endpoint.'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => void handleUpdateWebhook({ rotateSecret: true })}
                  disabled={savingWebhook}
                  className="gs-btn gs-btn-sm"
                >
                  <KeyRound size={13} />
                  {webhook?.hasSecret ? 'Rotate Secret' : 'Generate Secret'}
                </button>
              </div>

              {generatedSecret && (
                <div
                  className="rounded-lg border p-3 space-y-1.5"
                  style={{
                    background: 'var(--warning-soft)',
                    borderColor: 'var(--warning-border)',
                  }}
                >
                  <div className="text-[12px] font-medium" style={{ color: 'var(--warning)' }}>
                    Copy your webhook secret now — it will not be shown again:
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="text-[12px] font-mono break-all flex-1" style={{ color: 'var(--fg)' }}>
                      {generatedSecret}
                    </code>
                    <button
                      type="button"
                      onClick={() => copyText('webhookSecret', generatedSecret)}
                      className="gs-btn gs-btn-sm shrink-0"
                    >
                      {copiedField === 'webhookSecret' ? <Check size={12} /> : <Copy size={12} />}
                      Copy
                    </button>
                  </div>
                </div>
              )}

              <p className="text-[12px] m-0" style={{ color: 'var(--fg-muted)' }}>
                Supports GitHub &amp; Gitea/Forgejo <code className="font-mono">X-Hub-Signature-256</code>, GitLab{' '}
                <code className="font-mono">X-Gitlab-Token</code>, or custom{' '}
                <code className="font-mono">X-GitSync-Token</code> headers with{' '}
                <code className="font-mono">{'{"repoSlug":"..."}'}</code>.
                {webhook?.lastTriggeredAt && (
                  <>
                    {' '}
                    Last triggered for <code className="font-mono">{webhook.lastRepoSlug}</code> at{' '}
                    {new Date(webhook.lastTriggeredAt).toLocaleString()}.
                  </>
                )}
              </p>
            </div>
          </section>

          {/* Section 3: Backup & Restore Rules */}
          <section
            className="rounded-xl border overflow-hidden"
            style={{ borderColor: 'var(--border)', background: 'var(--bg)' }}
          >
            <div
              className="px-5 py-3.5 border-b"
              style={{ borderColor: 'var(--border)', background: 'var(--bg-subtle)' }}
            >
              <h2 className="text-[14.5px] font-semibold" style={{ color: 'var(--fg)' }}>
                Backup & Restore Sync Rules
              </h2>
              <p className="text-[12px]" style={{ color: 'var(--fg-secondary)' }}>
                Export your per-repository sync rules (without credentials) as portable JSON.
              </p>
            </div>

            <div className="p-5 space-y-3">
              {ioMessage && (
                <div
                  className="px-3 py-2 rounded-lg border text-[12.5px]"
                  style={
                    ioMessage.tone === 'success'
                      ? {
                          background: 'var(--success-soft)',
                          borderColor: 'var(--success-border)',
                          color: 'var(--success)',
                        }
                      : {
                          background: 'var(--danger-soft)',
                          borderColor: 'var(--danger-border)',
                          color: 'var(--danger)',
                        }
                  }
                >
                  {ioMessage.text}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2.5">
                <button type="button" onClick={() => void handleExportRules()} className="gs-btn">
                  <Download size={14} />
                  Export Rules JSON
                </button>
                <label className="gs-btn cursor-pointer">
                  <Upload size={14} />
                  <span>{importing ? 'Importing…' : 'Import Rules JSON'}</span>
                  <input
                    type="file"
                    accept="application/json,.json"
                    className="hidden"
                    disabled={importing}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleImportFile(file);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
