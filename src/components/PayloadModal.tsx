import { useEffect, useState } from 'react';
import { Check, Copy, Send, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatDurationMs } from '../lib/format';
import type { AccountDetail, AccountListItem } from '../types';

interface PayloadModalProps {
  account: AccountListItem | null;
  onClose: () => void;
  onPushed: (message: string, ok: boolean) => void;
}

export function PayloadModal({ account, onClose, onPushed }: PayloadModalProps) {
  const [detail, setDetail] = useState<AccountDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<{
    ok: boolean;
    httpStatus: number | null;
    durationMs: number;
    endpointUrl: string;
    message: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!account) return;
    setLoading(true);
    setError(null);
    setPushFeedback(null);
    setCopied(false);

    apiFetch<AccountDetail>(`/api/accounts/${account.id}`)
      .then(setDetail)
      .catch((err) => setError(err instanceof Error ? err.message : '加载载荷失败。'))
      .finally(() => setLoading(false));
  }, [account]);

  if (!account) return null;

  const payloadText = detail ? JSON.stringify(detail.updatePayload, null, 2) : '';

  async function handleCopy() {
    if (!payloadText) return;
    try {
      await navigator.clipboard.writeText(payloadText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setError('浏览器拒绝访问剪贴板，请手动选中复制。');
    }
  }

  async function handlePush() {
    if (!account) return;
    setPushing(true);
    setError(null);
    setPushFeedback(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        httpStatus: number | null;
        durationMs: number;
        endpointUrl: string;
        responsePreview: string;
      }>(`/api/accounts/${account.id}/push`, { method: 'POST' });

      setPushFeedback({
        ok: true,
        httpStatus: res.httpStatus,
        durationMs: res.durationMs,
        endpointUrl: res.endpointUrl,
        message: res.responsePreview || '推送成功',
      });
      onPushed(`${account.loginAccount} 推送成功（HTTP ${res.httpStatus}）`, true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '推送失败';
      setPushFeedback({
        ok: false,
        httpStatus: null,
        durationMs: 0,
        endpointUrl: '',
        message: msg,
      });
      onPushed(`${account.loginAccount} 推送失败：${msg}`, false);
    } finally {
      setPushing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] px-4 py-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="payload-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col shadow-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="payload-modal-title" className="text-base font-semibold text-slate-900">
              接口更新载荷预览
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono">
              POST /api/plugin/update-token · {account.loginAccount}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭窗口"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 py-5 space-y-4 flex-1">
          {error && (
            <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-slate-600 tabular-nums">
            <span>
              Cookie 数量：{account.cookieCount} · 协议模式：{account.protocolMode}
            </span>
            <button
              type="button"
              onClick={handleCopy}
              disabled={!payloadText}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-md transition-colors"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? '已复制' : '复制载荷'}
            </button>
          </div>

          <pre className="w-full max-h-[340px] overflow-auto p-4 text-xs leading-relaxed font-mono bg-slate-950 text-slate-100 rounded-lg">
            {loading ? '正在加载完整载荷...' : payloadText || '暂无数据'}
          </pre>

          {pushFeedback && (
            <div
              className={`px-3.5 py-2.5 text-xs rounded-lg border leading-relaxed ${
                pushFeedback.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border-red-200 text-red-800'
              }`}
            >
              <div className="font-medium">
                {pushFeedback.ok ? '接口推送成功' : '接口推送未成功'}
                {pushFeedback.httpStatus ? ` · HTTP ${pushFeedback.httpStatus}` : ''}
                {pushFeedback.durationMs > 0 ? ` · ${formatDurationMs(pushFeedback.durationMs)}` : ''}
              </div>
              {pushFeedback.endpointUrl && (
                <div className="font-mono mt-0.5 opacity-80 break-all">{pushFeedback.endpointUrl}</div>
              )}
              <div className="mt-1 break-words">{pushFeedback.message}</div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-end gap-2.5 px-6 py-4 border-t border-slate-200">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
          >
            关闭
          </button>
          <button
            type="button"
            disabled={pushing || !account.hasCookies}
            onClick={handlePush}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-lg transition-colors whitespace-nowrap"
          >
            <Send className="w-3.5 h-3.5" />
            {pushing ? '推送中...' : '立即测试推送'}
          </button>
        </div>
      </div>
    </div>
  );
}
