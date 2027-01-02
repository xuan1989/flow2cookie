import { useEffect, useState, type FormEvent } from 'react';
import { FolderSync, X } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatBytes, tryFormatCookiesJson } from '../lib/format';
import type { AccountDetail, AccountListItem } from '../types';

interface AccountModalProps {
  open: boolean;
  editingAccount: AccountListItem | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

export function AccountModal({ open, editingAccount, onClose, onSaved }: AccountModalProps) {
  const [loginAccount, setLoginAccount] = useState('');
  const [protocolMode, setProtocolMode] = useState('protocol');
  const [proxyUrl, setProxyUrl] = useState('');
  const [googleCookies, setGoogleCookies] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [saving, setSaving] = useState(false);
  const [resettingProfile, setResettingProfile] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formatHint, setFormatHint] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setFormatHint(null);
    setConfirmReset(false);

    if (!editingAccount) {
      setLoginAccount('');
      setProtocolMode('protocol');
      setProxyUrl('');
      setGoogleCookies('');
      setEnabled(true);
      setLoadingDetail(false);
      return;
    }

    setLoginAccount(editingAccount.loginAccount);
    setProtocolMode(editingAccount.protocolMode || 'protocol');
    setProxyUrl('');
    setEnabled(editingAccount.enabled);
    setLoadingDetail(true);

    apiFetch<AccountDetail>(`/api/accounts/${editingAccount.id}`)
      .then((detail) => {
        setProxyUrl(detail.proxyUrl || '');
        const { formatted } = tryFormatCookiesJson(detail.googleCookies || '');
        setGoogleCookies(formatted || detail.googleCookies || '');
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '读取账户 Cookie 详情失败。');
      })
      .finally(() => setLoadingDetail(false));
  }, [open, editingAccount]);

  if (!open) return null;

  const cookiePreviewCheck = tryFormatCookiesJson(googleCookies);

  function handleFormatJson() {
    setFormatHint(null);
    const res = tryFormatCookiesJson(googleCookies);
    if (res.error) {
      setError(res.error);
      return;
    }
    setError(null);
    setGoogleCookies(res.formatted);
    setFormatHint(`已格式化，共识别 ${res.count} 项 Cookie。`);
  }

  async function handleResetProfile() {
    if (!editingAccount) return;
    setResettingProfile(true);
    setError(null);
    try {
      await apiFetch(`/api/accounts/${editingAccount.id}/profile/reset`, { method: 'POST' });
      setConfirmReset(false);
      onSaved(`已重置 ${editingAccount.loginAccount} 的独立 Profile 目录。`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '重置 Profile 失败。');
    } finally {
      setResettingProfile(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (!loginAccount.trim()) {
      setError('请填写接口账户（login_account）。');
      return;
    }

    if (googleCookies.trim() && cookiePreviewCheck.error) {
      setError(cookiePreviewCheck.error);
      return;
    }

    setSaving(true);
    try {
      if (editingAccount) {
        await apiFetch(`/api/accounts/${editingAccount.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            loginAccount: loginAccount.trim(),
            protocolMode: protocolMode.trim() || 'protocol',
            proxyUrl: proxyUrl.trim(),
            googleCookies: googleCookies.trim(),
            enabled,
          }),
        });
        onSaved(`已保存账户 ${loginAccount.trim()} 的修改（如更新了 Cookie，下次续期将自动重新注入）。`);
      } else {
        await apiFetch('/api/accounts', {
          method: 'POST',
          body: JSON.stringify({
            loginAccount: loginAccount.trim(),
            protocolMode: protocolMode.trim() || 'protocol',
            proxyUrl: proxyUrl.trim(),
            googleCookies: googleCookies.trim(),
            enabled,
          }),
        });
        onSaved(`已创建账户 ${loginAccount.trim()} 及独立 Playwright Profile。`);
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请检查输入。');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] px-4 py-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="account-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-lg">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="account-modal-title" className="text-base font-semibold text-slate-900">
              {editingAccount ? '编辑账户' : '新增账户'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {editingAccount
                ? `Profile 目录：${editingAccount.profileId}`
                : '创建账户时将自动分配独立的 Playwright Chromium Profile 目录。'}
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

        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-5 flex-1">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-2 space-y-1.5">
              <label htmlFor="acc-login" className="block text-sm font-medium text-slate-700">
                接口账户 <span className="text-red-500">*</span>
              </label>
              <input
                id="acc-login"
                type="text"
                required
                value={loginAccount}
                onChange={(e) => setLoginAccount(e.target.value)}
                placeholder="例如 acc_002@example.com"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 font-mono"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="acc-protocol" className="block text-sm font-medium text-slate-700">
                协议模式
              </label>
              <input
                id="acc-protocol"
                type="text"
                value={protocolMode}
                onChange={(e) => setProtocolMode(e.target.value)}
                placeholder="protocol"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 font-mono"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="acc-proxy" className="block text-sm font-medium text-slate-700">
              专属代理地址（可选）
            </label>
            <input
              id="acc-proxy"
              type="text"
              autoComplete="off"
              value={proxyUrl}
              onChange={(e) => setProxyUrl(e.target.value)}
              placeholder="例如 http://user:pass@proxy-host:8080 或 socks5://127.0.0.1:1080（留空则直连）"
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 font-mono"
            />
            <p className="text-xs text-slate-500">
              建议与首次登录 Google 时使用相同的固定代理 IP，可大幅降低风控吊销概率；日志和列表中会自动隐藏账密。
            </p>
          </div>

          <div className="flex items-center justify-between py-3 px-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div>
              <span className="text-sm font-medium text-slate-800">是否启用自动续期</span>
              <p className="text-xs text-slate-500 mt-0.5">
                启用后将按系统设置的间隔时间进入串行续期队列。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              onClick={() => setEnabled((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ${
                enabled ? 'bg-blue-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transform transition-transform ${
                  enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <label htmlFor="acc-cookies" className="text-sm font-medium text-slate-700">
                账户 Cookie（JSON 数组）
              </label>
              <button
                type="button"
                onClick={handleFormatJson}
                className="text-xs font-medium text-blue-600 hover:text-blue-700 transition-colors whitespace-nowrap"
              >
                格式化 JSON
              </button>
            </div>
            <textarea
              id="acc-cookies"
              rows={9}
              disabled={loadingDetail}
              value={loadingDetail ? '正在读取 Cookie...' : googleCookies}
              onChange={(e) => {
                setGoogleCookies(e.target.value);
                setFormatHint(null);
              }}
              placeholder='粘贴 Chrome 导出的 Cookie JSON 数组，例如 [{"name":"OSID","value":"...","domain":"flow.google.com",...}]；也可留空，由独立 Profile 登录后自动采集。'
              className="w-full px-3 py-2.5 text-xs leading-relaxed font-mono bg-slate-50 border border-slate-300 rounded-lg text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 focus:bg-white transition-colors"
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 tabular-nums">
              <span>
                {formatHint
                  ? formatHint
                  : googleCookies.trim()
                    ? cookiePreviewCheck.error
                      ? `格式错误：${cookiePreviewCheck.error}`
                      : `已识别 ${cookiePreviewCheck.count} 项 Cookie；保存后下次续期会自动清理旧态并重新注入`
                    : '未填写 Cookie，保存后可点击列表中的「打开登录」在 noVNC 浏览器直接登录'}
              </span>
              <span>可含 accounts.google.com</span>
            </div>
          </div>

          {editingAccount && (
            <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-slate-600 tabular-nums space-y-0.5">
                <div className="font-medium text-slate-800">独立 Chromium Profile</div>
                <div>
                  {editingAccount.profileId} · {editingAccount.profileExists ? '目录已创建' : '待生成'} ·{' '}
                  {editingAccount.profileFileCount} 个文件 · {formatBytes(editingAccount.profileSizeBytes)}
                </div>
              </div>
              {confirmReset ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-red-600">确认清空登录态？</span>
                  <button
                    type="button"
                    disabled={resettingProfile}
                    onClick={handleResetProfile}
                    className="px-3 py-1.5 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap"
                  >
                    {resettingProfile ? '重置中...' : '确认重置'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmReset(false)}
                    className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900 rounded-lg transition-colors whitespace-nowrap"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmReset(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
                >
                  <FolderSync className="w-3.5 h-3.5" />
                  重置 Profile
                </button>
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving || loadingDetail}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-lg transition-colors whitespace-nowrap"
            >
              {saving ? '保存中...' : editingAccount ? '保存修改' : '创建账户'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
