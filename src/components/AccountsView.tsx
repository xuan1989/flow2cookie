import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Code2,
  MonitorPlay,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import { formatShortDateTime, getExpiryInfo } from '../lib/format';
import type { AccountListItem, RenewalStatus, RunnerState } from '../types';

interface AccountsViewProps {
  accounts: AccountListItem[];
  runner: RunnerState | null;
  loading: boolean;
  onAdd: () => void;
  onEdit: (acc: AccountListItem) => void;
  onToggle: (acc: AccountListItem) => void;
  onDelete: (acc: AccountListItem) => void;
  onRenewOne: (acc: AccountListItem) => void;
  onPushOne: (acc: AccountListItem) => void;
  onInspectPayload: (acc: AccountListItem) => void;
  onStartLogin: (acc: AccountListItem) => void;
  onFinishLogin: (accountId: string) => void;
  onStopLogin: () => void;
  onRunAll: () => void;
  onRefresh: () => void;
  busyAccountId: string | null;
}

type AccountFilter = 'all' | 'enabled' | 'disabled' | 'issue';

function getStatusMeta(status: RenewalStatus): { label: string; className: string } {
  switch (status) {
    case 'running':
      return { label: '续期中', className: 'text-blue-700 font-medium' };
    case 'success':
      return { label: '正常', className: 'text-emerald-700 font-medium' };
    case 'warning':
      return { label: '待处理', className: 'text-amber-700 font-medium' };
    case 'error':
      return { label: '异常', className: 'text-red-700 font-medium' };
    default:
      return { label: '待运行', className: 'text-slate-500' };
  }
}

export function AccountsView({
  accounts,
  runner,
  loading,
  onAdd,
  onEdit,
  onToggle,
  onDelete,
  onRenewOne,
  onPushOne,
  onInspectPayload,
  onStartLogin,
  onFinishLogin,
  onStopLogin,
  onRunAll,
  onRefresh,
  busyAccountId,
}: AccountsViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<AccountFilter>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const stats = useMemo(() => {
    const enabledCount = accounts.filter((a) => a.enabled).length;
    const issueCount = accounts.filter((a) => {
      if (a.lastStatus === 'error' || a.lastStatus === 'warning') return true;
      const exp = getExpiryInfo(a.expiresAt);
      return exp.tone === 'danger' || exp.tone === 'warning';
    }).length;
    const hasCookiesCount = accounts.filter((a) => a.hasCookies).length;
    return {
      total: accounts.length,
      enabledCount,
      issueCount,
      hasCookiesCount,
    };
  }, [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return accounts.filter((acc) => {
      if (filter === 'enabled' && !acc.enabled) return false;
      if (filter === 'disabled' && acc.enabled) return false;
      if (filter === 'issue') {
        const exp = getExpiryInfo(acc.expiresAt);
        const hasIssue =
          acc.lastStatus === 'error' ||
          acc.lastStatus === 'warning' ||
          exp.tone === 'danger' ||
          exp.tone === 'warning';
        if (!hasIssue) return false;
      }
      if (q) {
        return (
          acc.loginAccount.toLowerCase().includes(q) ||
          acc.profileId.toLowerCase().includes(q) ||
          acc.lastMessage.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [accounts, filter, query]);

  return (
    <div className="space-y-6">
      {/* Compact single-level KPI summary strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
        <div className="px-5 py-4">
          <div className="text-xs text-slate-500">号池账户总数</div>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {stats.total}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            已配置 Cookie {stats.hasCookiesCount} 个
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs text-slate-500">启用自动续期</div>
          <div className="mt-1.5 text-2xl font-semibold tracking-tight text-slate-900 tabular-nums">
            {stats.enabledCount}
          </div>
          <div className="mt-1 text-xs text-slate-500 tabular-nums">
            已停用 {Math.max(0, stats.total - stats.enabledCount)} 个
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs text-slate-500">临期或异常</div>
          <div
            className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-nums ${
              stats.issueCount > 0 ? 'text-amber-700' : 'text-slate-900'
            }`}
          >
            {stats.issueCount}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            含即将过期与推送失败
          </div>
        </div>
        <div className="px-5 py-4">
          <div className="text-xs text-slate-500">下次定时执行</div>
          <div className="mt-1.5 text-base font-semibold text-slate-900 tabular-nums leading-8 truncate">
            {runner?.isRunning
              ? `执行中 ${runner.queueCompleted}/${runner.queueTotal}`
              : runner?.nextScheduledAt
                ? formatShortDateTime(runner.nextScheduledAt)
                : '已暂停'}
          </div>
          <div className="mt-1 text-xs text-slate-500 truncate">
            {runner?.isRunning && runner.currentLoginAccount
              ? `当前：${runner.currentLoginAccount}`
              : runner?.lastRunFinishedAt
                ? `上次：${formatShortDateTime(runner.lastRunFinishedAt)}`
                : '串行访问 flow.google.com'}
          </div>
        </div>
      </div>

      {/* Active interactive login session banner */}
      {runner?.loginSession && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 px-4 py-3.5 bg-blue-50 border border-blue-200 rounded-xl text-sm text-blue-950">
          <div className="space-y-0.5 min-w-0">
            <div className="font-medium flex items-center gap-2">
              <MonitorPlay className="w-4 h-4 text-blue-600 shrink-0" />
              <span className="truncate">
                正在为 <span className="font-mono">{runner.loginSession.loginAccount}</span> 运行交互式登录浏览器
              </span>
            </div>
            <p className="text-xs text-blue-800/90 leading-relaxed">
              {runner.loginSession.novncEnabled
                ? '请在 noVNC 页面（http://<服务器IP>:6080/vnc.html）完成 Google 登录并进入 Flow 项目页，完成后点击右侧按钮保存 Cookie。'
                : '请在已打开的浏览器窗口完成 Google 登录并进入 Flow 项目页，完成后点击右侧按钮提取 Cookie 并关闭窗口。'}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onFinishLogin(runner.loginSession!.accountId)}
              className="px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
            >
              完成登录并提取 Cookie
            </button>
            <button
              type="button"
              onClick={onStopLogin}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              关闭浏览器
            </button>
          </div>
        </div>
      )}

      {/* Honest runtime notice when Playwright Chromium binary isn't installed in current host */}
      {runner && !runner.playwrightInstalled && (
        <div className="flex items-start gap-3 px-4 py-3 bg-amber-50/70 border border-amber-200 rounded-xl text-sm text-amber-900">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <span className="font-medium">当前环境尚未安装 Chromium 内核：</span>
            <span>{runner.playwrightCheckMessage}。你仍可完整管理账户、编辑 Cookie 与测试推送接口。</span>
          </div>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索账户或 Profile..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                ['all', '全部'],
                ['enabled', '已启用'],
                ['disabled', '已停用'],
                ['issue', '异常/临期'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  filter === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-4 h-4" />
            刷新
          </button>
          <button
            type="button"
            onClick={onRunAll}
            disabled={Boolean(runner?.isRunning) || Boolean(runner?.loginSession) || stats.enabledCount === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:text-slate-400 disabled:bg-slate-100 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Play className="w-4 h-4" />
            {runner?.isRunning ? '队列执行中...' : '串行续期全部'}
          </button>
          <button
            type="button"
            onClick={onAdd}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            新增账户
          </button>
        </div>
      </div>

      {/* Main data table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && accounts.length === 0 ? (
          <div className="p-10 space-y-3">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredAccounts.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <h3 className="text-base font-medium text-slate-900">
              {accounts.length === 0 ? '尚未添加任何账户' : '未找到匹配的账户'}
            </h3>
            <p className="mt-1.5 text-sm text-slate-500 max-w-md mx-auto leading-relaxed">
              {accounts.length === 0
                ? '新增账户后会自动创建独立的 Playwright Chromium Profile 目录，并按系统间隔串行访问 flow.google.com 更新 Cookie。'
                : '请尝试清空搜索关键词或切换筛选条件。'}
            </p>
            {accounts.length === 0 && (
              <button
                type="button"
                onClick={onAdd}
                className="mt-5 inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                新增第一个账户
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[980px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                  <th className="py-3 px-4 whitespace-nowrap">接口账户</th>
                  <th className="py-3 px-4 whitespace-nowrap">账户 Cookie</th>
                  <th className="py-3 px-4 whitespace-nowrap">是否启用</th>
                  <th className="py-3 px-4 whitespace-nowrap">过期时间</th>
                  <th className="py-3 px-4 whitespace-nowrap">创建 / 更新时间</th>
                  <th className="py-3 px-4 whitespace-nowrap">最近状态</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {filteredAccounts.map((acc) => {
                  const expiry = getExpiryInfo(acc.expiresAt);
                  const statusMeta = getStatusMeta(acc.lastStatus);
                  const isBusy = busyAccountId === acc.id || runner?.currentAccountId === acc.id;
                  const isDeleting = confirmDeleteId === acc.id;

                  return (
                    <tr
                      key={acc.id}
                      className="hover:bg-slate-50/70 transition-colors align-middle"
                    >
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-slate-900 font-mono text-[13px] truncate max-w-[240px]">
                          {acc.loginAccount}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 font-mono truncate max-w-[240px]">
                          {acc.protocolMode} · {acc.profileId}
                        </div>
                        {acc.hasProxy && (
                          <div className="mt-0.5 text-xs text-slate-500 font-mono truncate max-w-[240px]">
                            代理：{acc.proxyDisplay}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="text-[13px] text-slate-800 tabular-nums">
                          {acc.hasCookies ? `${acc.cookieCount} 项` : '未导入'}
                          {acc.hasCookies && (
                            <span className="text-slate-500 ml-1.5 text-xs">
                              {acc.hasFlowOsid ? '· 含 OSID' : '· 缺 OSID'}
                            </span>
                          )}
                          {acc.needsCookieSeed && (
                            <span className="text-blue-700 ml-1.5 text-xs">· 待注入</span>
                          )}
                        </div>
                        <div className="mt-0.5 text-xs text-slate-500 truncate max-w-[200px] font-mono">
                          {acc.cookiePreview}
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={acc.enabled}
                          aria-label={`${acc.enabled ? '停用' : '启用'} ${acc.loginAccount}`}
                          onClick={() => onToggle(acc)}
                          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ${
                            acc.enabled ? 'bg-blue-600' : 'bg-slate-300'
                          }`}
                        >
                          <span
                            className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
                              acc.enabled ? 'translate-x-4' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </td>

                      <td className="py-3.5 px-4 tabular-nums">
                        <div className="text-[13px] text-slate-800 whitespace-nowrap">
                          {expiry.label}
                        </div>
                        {expiry.subLabel && (
                          <div
                            className={`mt-0.5 text-xs whitespace-nowrap ${
                              expiry.tone === 'danger'
                                ? 'text-red-600 font-medium'
                                : expiry.tone === 'warning'
                                  ? 'text-amber-700'
                                  : 'text-slate-500'
                            }`}
                          >
                            {expiry.subLabel}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 tabular-nums text-xs text-slate-600">
                        <div className="whitespace-nowrap">创：{formatShortDateTime(acc.createdAt)}</div>
                        <div className="mt-0.5 whitespace-nowrap text-slate-500">
                          更：{formatShortDateTime(acc.updatedAt)}
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className={`text-xs ${statusMeta.className}`}>
                          {statusMeta.label}
                        </div>
                        <div
                          title={acc.lastMessage}
                          className="mt-0.5 text-xs text-slate-500 truncate max-w-[180px]"
                        >
                          {acc.lastMessage || '—'}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        {isDeleting ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmDeleteId(null);
                                onDelete(acc);
                              }}
                              className="px-2.5 py-1 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-md transition-colors"
                            >
                              确认删除
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 text-xs text-slate-600 hover:text-slate-900 rounded-md transition-colors"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy || Boolean(runner?.isRunning) || Boolean(runner?.loginSession)}
                              onClick={() => onStartLogin(acc)}
                              title="打开独立 Profile 登录（noVNC / 桌面）"
                              className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 disabled:opacity-40 rounded-md transition-colors"
                            >
                              <MonitorPlay className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || Boolean(runner?.isRunning) || Boolean(runner?.loginSession)}
                              onClick={() => onRenewOne(acc)}
                              title="启动 Chromium 立即续期"
                              className="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 disabled:opacity-40 rounded-md transition-colors"
                            >
                              <Play className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              disabled={isBusy || !acc.hasCookies}
                              onClick={() => onPushOne(acc)}
                              title="推送当前 Cookie 至接口"
                              className="p-1.5 text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 disabled:opacity-40 rounded-md transition-colors"
                            >
                              <Send className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onInspectPayload(acc)}
                              title="查看请求载荷"
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                            >
                              <Code2 className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onEdit(acc)}
                              title="编辑账户与 Cookie"
                              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(acc.id)}
                              title="删除账户及 Profile"
                              className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
