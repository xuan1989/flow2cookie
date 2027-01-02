import { Fragment, useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Download, Image as ImageIcon, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { apiFetch, downloadWithAuth, fetchAuthorizedBlobUrl } from '../lib/api';
import { formatDateTime, formatDurationMs } from '../lib/format';
import type { LogCategory, LogLevel, LogRecord } from '../types';

interface LogsViewProps {
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}

const LEVEL_META: Record<LogLevel, { label: string; className: string }> = {
  success: { label: '成功', className: 'text-emerald-700 font-medium' },
  info: { label: '信息', className: 'text-slate-600 font-medium' },
  warning: { label: '警告', className: 'text-amber-700 font-medium' },
  error: { label: '错误', className: 'text-red-700 font-medium' },
};

const CATEGORY_LABELS: Record<LogCategory, string> = {
  renewal: '自动续期',
  account: '账户管理',
  settings: '系统设置',
  auth: '安全认证',
  system: '系统事件',
};

const SOURCE_LABELS: Record<LogRecord['source'], string> = {
  scheduler: '定时任务',
  manual: '手动操作',
  single: '单号推送',
  system: '系统',
};

export function LogsView({ onToast }: LogsViewProps) {
  const [logs, setLogs] = useState<LogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [level, setLevel] = useState<'all' | LogLevel>('all');
  const [category, setCategory] = useState<'all' | LogCategory>('all');
  const [query, setQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [previewShot, setPreviewShot] = useState<{ filename: string; url: string } | null>(null);
  const [loadingShot, setLoadingShot] = useState(false);

  async function handleOpenScreenshot(filename: string) {
    setLoadingShot(true);
    try {
      const objectUrl = await fetchAuthorizedBlobUrl(`/api/logs/screenshots/${encodeURIComponent(filename)}`);
      setPreviewShot((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return { filename, url: objectUrl };
      });
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '加载失败截图失败。');
    } finally {
      setLoadingShot(false);
    }
  }

  function handleCloseScreenshot() {
    setPreviewShot((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }

  useEffect(() => {
    return () => {
      if (previewShot) {
        URL.revokeObjectURL(previewShot.url);
      }
    };
  }, [previewShot]);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('level', level);
      params.set('category', category);
      if (query.trim()) params.set('q', query.trim());
      params.set('limit', '200');
      const res = await apiFetch<{ total: number; logs: LogRecord[] }>(`/api/logs?${params.toString()}`);
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '加载日志失败。');
    } finally {
      setLoading(false);
    }
  }, [level, category, query, onToast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => clearTimeout(timer);
  }, [loadLogs]);

  async function handleExport(format: 'csv' | 'json') {
    try {
      await downloadWithAuth(
        `/api/logs/export?format=${format}`,
        `flowpool-logs-${Date.now()}.${format}`
      );
      onToast('success', `已导出 ${format.toUpperCase()} 日志文件。`);
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '导出失败。');
    }
  }

  async function handleClear() {
    try {
      const res = await apiFetch<{ cleared: number }>('/api/logs', { method: 'DELETE' });
      setConfirmClear(false);
      onToast('success', `已清空 ${res.cleared} 条历史日志。`);
      void loadLogs();
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '清空日志失败。');
    }
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索账户、操作或说明..."
              className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
            {(
              [
                ['all', '全部'],
                ['success', '成功'],
                ['warning', '警告'],
                ['error', '错误'],
                ['info', '信息'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setLevel(key)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  level === key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <select
            aria-label="筛选日志分类"
            value={category}
            onChange={(e) => setCategory(e.target.value as 'all' | LogCategory)}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          >
            <option value="all">全部分类</option>
            <option value="renewal">自动续期</option>
            <option value="account">账户管理</option>
            <option value="settings">系统设置</option>
            <option value="auth">安全认证</option>
            <option value="system">系统事件</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <RefreshCw className="w-4 h-4" />
            刷新
          </button>
          <button
            type="button"
            onClick={() => void handleExport('csv')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            <Download className="w-4 h-4" />
            导出 CSV
          </button>
          <button
            type="button"
            onClick={() => void handleExport('json')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            导出 JSON
          </button>
          {confirmClear ? (
            <div className="inline-flex items-center gap-1.5 pl-1">
              <button
                type="button"
                onClick={handleClear}
                className="px-3 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap"
              >
                确认清空
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="px-2 py-2 text-xs text-slate-600 hover:text-slate-900 whitespace-nowrap"
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-red-700 bg-white border border-red-200 hover:bg-red-50 rounded-lg transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4" />
              清空日志
            </button>
          )}
        </div>
      </div>

      <div className="text-xs text-slate-500 tabular-nums">
        共匹配 {total} 条更新日志，点击任意行可展开结构化详情（敏感 Cookie 与 Token 已自动脱敏）。
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && logs.length === 0 ? (
          <div className="p-8 space-y-2.5">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : logs.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <h3 className="text-base font-medium text-slate-900">暂无日志记录</h3>
            <p className="mt-1.5 text-sm text-slate-500">
              当前筛选条件下没有日志，执行续期或变更账户后将在此记录完整更新过程。
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[920px]">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80 text-xs font-medium text-slate-600">
                  <th className="py-3 pl-4 pr-2 w-8" aria-label="展开" />
                  <th className="py-3 px-3 whitespace-nowrap">时间</th>
                  <th className="py-3 px-3 whitespace-nowrap">级别</th>
                  <th className="py-3 px-3 whitespace-nowrap">分类 / 来源</th>
                  <th className="py-3 px-3 whitespace-nowrap">账户</th>
                  <th className="py-3 px-3 whitespace-nowrap">操作与详情</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">HTTP / 耗时</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-sm">
                {logs.map((log) => {
                  const isExpanded = expandedId === log.id;
                  const meta = LEVEL_META[log.level];
                  return (
                    <Fragment key={log.id}>
                      <tr
                        onClick={() => setExpandedId(isExpanded ? null : log.id)}
                        className="hover:bg-slate-50/80 cursor-pointer transition-colors"
                      >
                        <td className="py-3 pl-4 pr-2 text-slate-400">
                          {isExpanded ? (
                            <ChevronDown className="w-4 h-4" />
                          ) : (
                            <ChevronRight className="w-4 h-4" />
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatDateTime(log.timestamp)}
                        </td>
                        <td className={`py-3 px-3 text-xs whitespace-nowrap ${meta.className}`}>
                          {meta.label}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                          {CATEGORY_LABELS[log.category]} · {SOURCE_LABELS[log.source]}
                        </td>
                        <td className="py-3 px-3 font-mono text-xs text-slate-800 whitespace-nowrap">
                          {log.loginAccount || '—'}
                        </td>
                        <td className="py-3 px-3">
                          <span className="font-medium text-slate-900 text-[13px]">{log.action}</span>
                          <span className="text-slate-400 mx-1.5">—</span>
                          <span className="text-slate-600 text-[13px]">{log.message}</span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {log.httpStatus ? `HTTP ${log.httpStatus}` : '—'}
                          {' · '}
                          {formatDurationMs(log.durationMs)}
                        </td>
                      </tr>
                      {isExpanded && (
                        <tr className="bg-slate-50">
                          <td colSpan={7} className="px-6 py-4">
                            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600 tabular-nums">
                                <div>Cookie 数量：{log.cookieCount ?? '—'}</div>
                                <div>过期时间：{formatDateTime(log.expiresAt)}</div>
                                <div>记录编号：<span className="font-mono">{log.id}</span></div>
                              </div>
                              {typeof log.details?.screenshotFile === 'string' && log.details.screenshotFile && (
                                <button
                                  type="button"
                                  disabled={loadingShot}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleOpenScreenshot(String(log.details?.screenshotFile));
                                  }}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-white border border-blue-200 hover:bg-blue-50 rounded-lg transition-colors whitespace-nowrap"
                                >
                                  <ImageIcon className="w-3.5 h-3.5" />
                                  {loadingShot ? '加载中...' : '查看失败截图'}
                                </button>
                              )}
                            </div>
                            {log.details ? (
                              <pre className="p-3.5 text-xs font-mono leading-relaxed bg-white border border-slate-200 rounded-lg text-slate-800 overflow-x-auto">
                                {JSON.stringify(log.details, null, 2)}
                              </pre>
                            ) : (
                              <p className="text-xs text-slate-500">该条记录没有附加详情字段。</p>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {previewShot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-[1px] px-4 py-6"
          role="dialog"
          aria-modal="true"
          aria-label="失败诊断截图"
          onClick={handleCloseScreenshot}
        >
          <div
            className="bg-white border border-slate-200 rounded-xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200">
              <div className="text-sm font-medium text-slate-900 font-mono truncate">
                {previewShot.filename}
              </div>
              <button
                type="button"
                onClick={handleCloseScreenshot}
                aria-label="关闭截图"
                className="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-auto p-4 bg-slate-100 flex items-center justify-center">
              <img
                src={previewShot.url}
                alt="续期失败诊断截图"
                className="max-w-full h-auto rounded-lg border border-slate-200 bg-white"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
