import { useCallback, useEffect, useState } from 'react';
import {
  FileText,
  LogOut,
  Menu,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api';
import { formatShortDateTime } from './lib/format';
import { AuthGate } from './components/AuthGate';
import { AccountsView } from './components/AccountsView';
import { AccountModal } from './components/AccountModal';
import { PayloadModal } from './components/PayloadModal';
import { LogsView } from './components/LogsView';
import { SettingsView } from './components/SettingsView';
import { ToastBar } from './components/ToastBar';
import type {
  AccountListItem,
  AuthStatus,
  NavSection,
  RunnerState,
  ToastMessage,
} from './types';

const NAV_ITEMS: Array<{ key: NavSection; label: string; icon: typeof Users }> = [
  { key: 'accounts', label: '账户管理', icon: Users },
  { key: 'logs', label: '日志管理', icon: FileText },
  { key: 'settings', label: '系统设置', icon: Settings },
];

const SECTION_TITLES: Record<NavSection, string> = {
  accounts: '账户管理',
  logs: '日志管理',
  settings: '系统设置',
};

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    configured: true,
    passwordSource: 'none',
    authenticated: false,
  });

  const [activeNav, setActiveNav] = useState<NavSection>('accounts');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [accounts, setAccounts] = useState<AccountListItem[]>([]);
  const [runner, setRunner] = useState<RunnerState | null>(null);
  const [accountsLoading, setAccountsLoading] = useState(false);
  const [busyAccountId, setBusyAccountId] = useState<string | null>(null);

  const [accountModalOpen, setAccountModalOpen] = useState(false);
  const [editingAccount, setEditingAccount] = useState<AccountListItem | null>(null);
  const [payloadAccount, setPayloadAccount] = useState<AccountListItem | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback((type: ToastMessage['type'], text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const checkAuth = useCallback(async () => {
    setAuthChecking(true);
    try {
      const status = await apiFetch<AuthStatus>('/api/auth/status');
      setAuthStatus(status);
    } catch {
      setAuthStatus({ configured: true, passwordSource: 'none', authenticated: false });
    } finally {
      setAuthChecking(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthStatus((prev) => ({ ...prev, authenticated: false }));
      pushToast('info', '登录会话已失效，请重新验证管理密码。');
    });
    void checkAuth();
    return () => setUnauthorizedHandler(null);
  }, [checkAuth, pushToast]);

  const loadAccounts = useCallback(async () => {
    setAccountsLoading(true);
    try {
      const res = await apiFetch<{ accounts: AccountListItem[]; runner: RunnerState }>('/api/accounts');
      setAccounts(res.accounts);
      setRunner(res.runner);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '加载账户列表失败。');
    } finally {
      setAccountsLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    if (!authStatus.authenticated) return;
    void loadAccounts();
  }, [authStatus.authenticated, loadAccounts]);

  // Poll runner state while a serial renewal queue is running
  useEffect(() => {
    if (!authStatus.authenticated || !runner?.isRunning) return;
    const timer = setInterval(() => {
      void loadAccounts();
    }, 2500);
    return () => clearInterval(timer);
  }, [authStatus.authenticated, runner?.isRunning, loadAccounts]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Ignore logout request errors
    } finally {
      setAuthToken(null);
      setAuthStatus((prev) => ({ ...prev, authenticated: false }));
      setAccounts([]);
      setRunner(null);
    }
  }

  async function handleToggleAccount(acc: AccountListItem) {
    try {
      await apiFetch(`/api/accounts/${acc.id}/toggle`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !acc.enabled }),
      });
      await loadAccounts();
      pushToast('success', `${acc.loginAccount} 已${acc.enabled ? '停用' : '启用'}自动续期。`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '切换状态失败。');
    }
  }

  async function handleDeleteAccount(acc: AccountListItem) {
    try {
      await apiFetch(`/api/accounts/${acc.id}?removeProfile=true`, { method: 'DELETE' });
      await loadAccounts();
      pushToast('success', `已删除账户 ${acc.loginAccount} 及对应独立 Profile。`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '删除账户失败。');
    }
  }

  async function handleRenewOne(acc: AccountListItem) {
    setBusyAccountId(acc.id);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; runner: RunnerState }>(
        `/api/accounts/${acc.id}/renew`,
        { method: 'POST' }
      );
      setRunner(res.runner);
      await loadAccounts();
      pushToast(res.ok ? 'success' : 'error', `${acc.loginAccount}：${res.message}`);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '执行续期失败。');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handlePushOne(acc: AccountListItem) {
    setBusyAccountId(acc.id);
    try {
      const res = await apiFetch<{ ok: boolean; httpStatus: number | null }>(
        `/api/accounts/${acc.id}/push`,
        { method: 'POST' }
      );
      await loadAccounts();
      pushToast(
        res.ok ? 'success' : 'error',
        `${acc.loginAccount} 推送${res.ok ? '成功' : '失败'}${res.httpStatus ? `（HTTP ${res.httpStatus}）` : ''}`
      );
    } catch (err) {
      await loadAccounts();
      pushToast('error', err instanceof Error ? err.message : '推送失败。');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleStartLogin(acc: AccountListItem) {
    setBusyAccountId(acc.id);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; runner: RunnerState }>(
        `/api/accounts/${acc.id}/login/start`,
        { method: 'POST' }
      );
      setRunner(res.runner);
      pushToast('info', res.message);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '打开登录浏览器失败。');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleFinishLogin(accountId: string) {
    setBusyAccountId(accountId);
    try {
      const res = await apiFetch<{ ok: boolean; message: string; runner: RunnerState }>(
        `/api/accounts/${accountId}/login/finish`,
        { method: 'POST' }
      );
      setRunner(res.runner);
      await loadAccounts();
      pushToast('success', res.message);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '提取 Cookie 失败。');
    } finally {
      setBusyAccountId(null);
    }
  }

  async function handleStopLogin() {
    try {
      const res = await apiFetch<{ ok: boolean; message: string; runner: RunnerState }>(
        '/api/accounts/login/stop',
        { method: 'POST' }
      );
      setRunner(res.runner);
      pushToast('info', res.message);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '关闭登录浏览器失败。');
    }
  }

  async function handleRunAll() {
    try {
      const res = await apiFetch<{ ok: boolean; message: string; runner: RunnerState }>(
        '/api/runner/run-all',
        { method: 'POST' }
      );
      setRunner(res.runner);
      pushToast('info', res.message);
      setTimeout(() => void loadAccounts(), 1200);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : '启动串行续期失败。');
    }
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        正在检查访问权限...
      </div>
    );
  }

  if (!authStatus.authenticated) {
    return (
      <>
        <AuthGate
          configured={authStatus.configured}
          passwordSource={authStatus.passwordSource}
          onAuthenticated={(source) =>
            setAuthStatus({
              configured: true,
              passwordSource: source,
              authenticated: true,
            })
          }
        />
        <ToastBar toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  const sidebarContent = (
    <div className="flex flex-col h-full">
      <div className="h-16 px-6 flex items-center border-b border-slate-200 shrink-0">
        <span className="text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap">
          FlowPool
        </span>
      </div>

      <nav aria-label="主导航" className="flex-1 px-3 py-4 space-y-1">
        {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
          const active = activeNav === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setActiveNav(key);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                active
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {label}
            </button>
          );
        })}
      </nav>

      <div className="p-4 border-t border-slate-200 space-y-3 shrink-0">
        <div className="text-xs text-slate-500 leading-relaxed tabular-nums px-2">
          <div>
            定时计划：{runner?.nextScheduledAt ? formatShortDateTime(runner.nextScheduledAt) : '已暂停'}
          </div>
          <div className="mt-0.5 truncate">
            {runner?.playwrightInstalled ? 'Chromium 已就绪' : '待部署 Chromium'}
          </div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="w-full flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
        >
          <LogOut className="w-4 h-4 shrink-0" />
          退出登录
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:block w-60 bg-white border-r border-slate-200 shrink-0 sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-64 max-w-[80vw] bg-white h-full border-r border-slate-200 z-10">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(false)}
              aria-label="关闭菜单"
              className="absolute right-3 top-4 p-1.5 text-slate-500 hover:text-slate-900 rounded-lg"
            >
              <X className="w-4 h-4" />
            </button>
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main content area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="打开导航菜单"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-lg"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 whitespace-nowrap hidden sm:inline">控制台</span>
              <span className="text-slate-300 hidden sm:inline" aria-hidden="true">
                /
              </span>
              <h1 className="font-semibold text-slate-900 truncate whitespace-nowrap">
                {SECTION_TITLES[activeNav]}
              </h1>
            </div>
          </div>

          <div className="text-xs text-slate-500 tabular-nums whitespace-nowrap shrink-0">
            {runner?.isRunning
              ? `串行续期中 ${runner.queueCompleted}/${runner.queueTotal}`
              : '目标站点 flow.google.com/projects'}
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 lg:py-8 max-w-[1440px] w-full">
          {activeNav === 'accounts' && (
            <AccountsView
              accounts={accounts}
              runner={runner}
              loading={accountsLoading}
              busyAccountId={busyAccountId}
              onAdd={() => {
                setEditingAccount(null);
                setAccountModalOpen(true);
              }}
              onEdit={(acc) => {
                setEditingAccount(acc);
                setAccountModalOpen(true);
              }}
              onToggle={(acc) => void handleToggleAccount(acc)}
              onDelete={(acc) => void handleDeleteAccount(acc)}
              onRenewOne={(acc) => void handleRenewOne(acc)}
              onPushOne={(acc) => void handlePushOne(acc)}
              onInspectPayload={(acc) => setPayloadAccount(acc)}
              onStartLogin={(acc) => void handleStartLogin(acc)}
              onFinishLogin={(accountId) => void handleFinishLogin(accountId)}
              onStopLogin={() => void handleStopLogin()}
              onRunAll={() => void handleRunAll()}
              onRefresh={() => void loadAccounts()}
            />
          )}

          {activeNav === 'logs' && <LogsView onToast={pushToast} />}

          {activeNav === 'settings' && (
            <SettingsView
              runner={runner}
              onSettingsUpdated={(updatedRunner) => setRunner(updatedRunner)}
              onToast={pushToast}
            />
          )}
        </main>
      </div>

      <AccountModal
        open={accountModalOpen}
        editingAccount={editingAccount}
        onClose={() => setAccountModalOpen(false)}
        onSaved={(message) => {
          pushToast('success', message);
          void loadAccounts();
        }}
      />

      <PayloadModal
        account={payloadAccount}
        onClose={() => setPayloadAccount(null)}
        onPushed={(message, ok) => {
          pushToast(ok ? 'success' : 'error', message);
          void loadAccounts();
        }}
      />

      <ToastBar toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
