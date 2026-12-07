import {
  Activity,
  Bell,
  GitCompareArrows,
  LogOut,
  Moon,
  Plus,
  Server,
  Sun,
} from 'lucide-react';
import type { AuthUser, Profile } from '../../shared/types';
import { ProviderIcon } from './ProviderIcon';

export type NavTab = 'compare' | 'profiles' | 'activity' | 'settings';

export interface SidebarProps {
  user: AuthUser;
  onLogout: () => void;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  profiles: Profile[];
  issueCount: number;
  enabledRulesCount: number;
  runningCount: number;
  telegramEnabled: boolean;
  onAddProfile: () => void;
  dark: boolean;
  onToggleTheme: () => void;
}

export function Sidebar({
  user,
  onLogout,
  activeTab,
  onSelectTab,
  profiles,
  issueCount,
  enabledRulesCount,
  runningCount,
  telegramEnabled,
  onAddProfile,
  dark,
  onToggleTheme,
}: SidebarProps) {
  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof GitCompareArrows;
    badge?: number | string;
    badgeTone?: 'warning' | 'active' | 'success' | 'neutral';
  }> = [
    {
      id: 'compare',
      label: 'Compare & Sync',
      icon: GitCompareArrows,
      badge: issueCount > 0 ? issueCount : undefined,
      badgeTone: 'warning',
    },
    {
      id: 'profiles',
      label: 'Profiles',
      icon: Server,
      badge: profiles.length,
      badgeTone: 'neutral',
    },
    {
      id: 'activity',
      label: 'Activity',
      icon: Activity,
      badge: runningCount > 0 ? `${runningCount} live` : undefined,
      badgeTone: 'active',
    },
    {
      id: 'settings',
      label: 'Alerts & Settings',
      icon: Bell,
      badge: telegramEnabled ? 'On' : undefined,
      badgeTone: 'success',
    },
  ];

  return (
    <aside
      className="flex flex-col shrink-0 w-[224px] border-r select-none"
      style={{
        background: 'var(--bg-subtle)',
        borderColor: 'var(--border)',
      }}
    >
      {/* Brand */}
      <div
        className="flex items-center justify-between h-13 px-4 border-b"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="flex items-center gap-2.5">
          <div
            className="w-6 h-6 rounded-md flex items-center justify-center text-white font-semibold text-xs"
            style={{ background: 'var(--accent)' }}
            aria-hidden="true"
          >
            <GitCompareArrows size={14} strokeWidth={2.2} />
          </div>
          <span className="font-semibold text-[14px] tracking-tight" style={{ color: 'var(--fg)' }}>
            GitSync
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleTheme}
          className="gs-btn gs-btn-ghost gs-btn-sm !px-1.5"
          title={dark ? 'Switch to light theme' : 'Switch to dark theme'}
          aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
        >
          {dark ? <Sun size={15} /> : <Moon size={15} />}
        </button>
      </div>

      {/* Primary Navigation */}
      <nav className="p-2.5 space-y-0.5" aria-label="Primary">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[7px] text-[13px] font-medium transition-colors cursor-pointer text-left"
              style={{
                background: active ? 'var(--bg-active)' : 'transparent',
                color: active ? 'var(--fg)' : 'var(--fg-secondary)',
              }}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  size={15}
                  strokeWidth={active ? 2.1 : 1.8}
                  style={{ color: active ? 'var(--accent)' : 'var(--fg-muted)' }}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {item.badge !== undefined && (
                <span
                  className="px-1.5 py-0.5 text-[11px] font-medium rounded-full tabular-nums"
                  style={
                    item.badgeTone === 'warning'
                      ? {
                          background: 'var(--warning-soft)',
                          color: 'var(--warning)',
                          border: '1px solid var(--warning-border)',
                        }
                      : item.badgeTone === 'success'
                        ? {
                            background: 'var(--success-soft)',
                            color: 'var(--success)',
                            border: '1px solid var(--success-border)',
                          }
                        : item.badgeTone === 'active'
                          ? {
                              background: 'var(--accent-soft)',
                              color: 'var(--accent-fg)',
                            }
                          : {
                              background: 'var(--bg-muted)',
                              color: 'var(--fg-secondary)',
                            }
                  }
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Connected Profiles Quick List */}
      <div className="flex-1 overflow-y-auto px-3 pt-4 pb-2">
        <div className="flex items-center justify-between px-1.5 mb-2">
          <span
            className="text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--fg-muted)' }}
          >
            Connected Servers
          </span>
          <button
            type="button"
            onClick={onAddProfile}
            className="gs-btn gs-btn-ghost gs-btn-sm !h-6 !px-1.5"
            title="Connect another git server"
            aria-label="Connect another git server"
          >
            <Plus size={13} />
          </button>
        </div>

        {profiles.length === 0 ? (
          <button
            type="button"
            onClick={onAddProfile}
            className="w-full px-2.5 py-2.5 rounded-lg border border-dashed text-left text-[12px] transition-colors cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--fg-secondary)',
            }}
          >
            + Connect GitHub or Tangled
          </button>
        ) : (
          <ul className="space-y-1">
            {profiles.map((p) => {
              const dotColor = p.lastError
                ? 'var(--danger)'
                : p.readOnly
                  ? 'var(--warning)'
                  : 'var(--success)';
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => onSelectTab('profiles')}
                    className="w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-left transition-colors cursor-pointer hover:bg-[var(--bg-hover)]"
                  >
                    <ProviderIcon
                      provider={p.provider}
                      size={14}
                      className="shrink-0 opacity-80"
                    />
                    <div className="min-w-0 flex-1">
                      <div
                        className="text-[12.5px] font-medium truncate leading-tight"
                        style={{ color: 'var(--fg)' }}
                      >
                        {p.name}
                      </div>
                      <div
                        className="text-[11px] font-mono truncate leading-tight"
                        style={{ color: 'var(--fg-muted)' }}
                      >
                        @{p.username || 'unverified'}
                      </div>
                    </div>
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ background: dotColor }}
                      title={
                        p.lastError
                          ? `Error: ${p.lastError}`
                          : p.readOnly
                            ? 'Read-only profile'
                            : 'Verified'
                      }
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Compact Status & User Account Footer */}
      <div
        className="px-3.5 py-3 border-t text-[11.5px] space-y-2.5"
        style={{ borderColor: 'var(--border)', color: 'var(--fg-muted)' }}
      >
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <span>Active sync rules</span>
            <span className="font-mono font-medium tabular-nums" style={{ color: 'var(--fg)' }}>
              {enabledRulesCount}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onSelectTab('settings')}
            className="w-full flex items-center justify-between text-left cursor-pointer hover:underline"
            style={{ color: 'var(--fg-muted)' }}
          >
            <span>Telegram alerts</span>
            <span
              className="font-medium"
              style={{ color: telegramEnabled ? 'var(--success)' : 'var(--fg-muted)' }}
            >
              {telegramEnabled ? 'Active' : 'Off'}
            </span>
          </button>
        </div>

        <div
          className="pt-2.5 border-t flex items-center justify-between gap-2"
          style={{ borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            {user.avatarUrl ? (
              <img
                src={user.avatarUrl}
                alt=""
                className="w-6 h-6 rounded-full object-cover shrink-0 border"
                style={{ borderColor: 'var(--border)' }}
              />
            ) : (
              <span
                className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-semibold uppercase shrink-0"
                style={{ background: 'var(--bg-muted)', color: 'var(--fg-secondary)' }}
              >
                {user.handle.slice(0, 1)}
              </span>
            )}
            <div className="min-w-0">
              <div
                className="text-[12px] font-medium truncate leading-tight"
                style={{ color: 'var(--fg)' }}
                title={`${user.handle} (${user.did})`}
              >
                @{user.handle}
              </div>
              <div className="text-[10.5px] leading-tight" style={{ color: 'var(--fg-muted)' }}>
                {user.isAdmin ? 'Admin' : 'ATProto'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onLogout}
            className="gs-btn gs-btn-ghost gs-btn-sm !h-7 !px-1.5 shrink-0"
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={13} />
          </button>
        </div>
      </div>
    </aside>
  );
}
