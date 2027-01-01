import { useEffect, useState, type FormEvent } from 'react';
import { Eye, EyeOff, PlugZap, Save } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { RunnerState, SettingsViewModel } from '../types';

interface SettingsViewProps {
  runner: RunnerState | null;
  onSettingsUpdated: (runner: RunnerState) => void;
  onToast: (type: 'success' | 'error' | 'info', text: string) => void;
}

export function SettingsView({ runner, onSettingsUpdated, onToast }: SettingsViewProps) {
  const [settings, setSettings] = useState<SettingsViewModel | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testingApi, setTestingApi] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Settings form state
  const [intervalMinutes, setIntervalMinutes] = useState('60');
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [apiTokenInput, setApiTokenInput] = useState('');
  const [showApiToken, setShowApiToken] = useState(false);
  const [clearApiToken, setClearApiToken] = useState(false);
  const [tokenHeaderMode, setTokenHeaderMode] = useState<'bearer' | 'x-api-token' | 'both'>('bearer');
  const [schedulerEnabled, setSchedulerEnabled] = useState(true);
  const [targetUrl, setTargetUrl] = useState('https://flow.google.com/projects');
  const [headless, setHeadless] = useState(true);
  const [timeoutSeconds, setTimeoutSeconds] = useState('60');

  // Password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [savingPwd, setSavingPwd] = useState(false);
  const [pwdError, setPwdError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    apiFetch<SettingsViewModel>('/api/settings')
      .then((data) => {
        setSettings(data);
        setIntervalMinutes(String(data.intervalMinutes));
        setApiBaseUrl(data.apiBaseUrl);
        setTokenHeaderMode(data.tokenHeaderMode);
        setSchedulerEnabled(data.schedulerEnabled);
        setTargetUrl(data.targetUrl);
        setHeadless(data.headless);
        setTimeoutSeconds(String(data.timeoutSeconds));
        setApiTokenInput('');
        setClearApiToken(false);
      })
      .catch((err) => onToast('error', err instanceof Error ? err.message : '加载系统设置失败。'))
      .finally(() => setLoading(false));
  }, [onToast]);

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{ settings: SettingsViewModel; runner: RunnerState }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          intervalMinutes: Number(intervalMinutes),
          apiBaseUrl: apiBaseUrl.trim(),
          apiToken: apiTokenInput.trim() || undefined,
          clearApiToken,
          tokenHeaderMode,
          schedulerEnabled,
          targetUrl: targetUrl.trim(),
          headless,
          timeoutSeconds: Number(timeoutSeconds),
        }),
      });
      setSettings(res.settings);
      setApiTokenInput('');
      setClearApiToken(false);
      onSettingsUpdated(res.runner);
      onToast('success', '系统设置已保存，定时调度已实时更新。');
    } catch (err) {
      onToast('error', err instanceof Error ? err.message : '保存设置失败。');
    } finally {
      setSaving(false);
    }
  }

  async function handleTestApi() {
    setTestingApi(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{ reachable: boolean; message: string; endpointUrl: string }>(
        '/api/settings/test-api',
        {
          method: 'POST',
          body: JSON.stringify({ apiBaseUrl: apiBaseUrl.trim() }),
        }
      );
      setTestResult({ ok: true, text: `${res.message}（${res.endpointUrl}）` });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : '接口测试失败。' });
    } finally {
      setTestingApi(false);
    }
  }

  async function handleUpdatePassword(e: FormEvent) {
    e.preventDefault();
    setPwdError(null);

    if (!currentPassword) {
      setPwdError('请输入当前管理密码。');
      return;
    }
    if (newPassword.length < 8) {
      setPwdError('新密码长度至少需要 8 位字符。');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setPwdError('两次输入的新密码不一致。');
      return;
    }

    setSavingPwd(true);
    try {
      const res = await apiFetch<{ token: string }>('/api/settings/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setAuthToken(res.token);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      onToast('success', '管理登录密码已更新，当前会话已自动续签。');
    } catch (err) {
      setPwdError(err instanceof Error ? err.message : '修改密码失败。');
    } finally {
      setSavingPwd(false);
    }
  }

  if (loading || !settings) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4">
        <div className="h-6 w-40 bg-slate-100 rounded animate-pulse" />
        <div className="h-10 bg-slate-100 rounded animate-pulse" />
        <div className="h-10 bg-slate-100 rounded animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-8 max-w-4xl">
      {/* Main settings form */}
      <form onSubmit={handleSaveSettings} className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-200">
        {/* Section 1: API update endpoint */}
        <section className="p-6 space-y-5">
          <div>
            <h2 className="text-base font-semibold text-slate-900">更新接口配置</h2>
            <p className="mt-1 text-sm text-slate-500">
              采集完成后将向目标地址发送 POST 请求，路径自动补全为 <span className="font-mono text-slate-700">/api/plugin/update-token</span>。
            </p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="api-base-url" className="block text-sm font-medium text-slate-700">
              接口地址
            </label>
            <div className="flex flex-col sm:flex-row gap-2.5">
              <input
                id="api-base-url"
                type="url"
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="https://your-domain.com"
                className="flex-1 px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
              <button
                type="button"
                disabled={testingApi || !apiBaseUrl.trim()}
                onClick={handleTestApi}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:text-slate-400 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <PlugZap className="w-4 h-4" />
                {testingApi ? '检测中...' : '测试连通性'}
              </button>
            </div>
            {testResult && (
              <p className={`text-xs mt-1.5 ${testResult.ok ? 'text-emerald-700' : 'text-red-600'}`}>
                {testResult.text}
              </p>
            )}
            <p className="text-xs text-slate-500">
              {settings.allowPrivateApiUrl
                ? '已启用内网地址访问（ALLOW_PRIVATE_API_URL=true）。'
                : '默认仅允许公网 http/https 域名；Docker 局域网调用请在环境变量中设置 ALLOW_PRIVATE_API_URL=true。'}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="api-token" className="block text-sm font-medium text-slate-700">
                接口 Token
              </label>
              <div className="relative">
                <input
                  id="api-token"
                  type={showApiToken ? 'text' : 'password'}
                  autoComplete="off"
                  value={apiTokenInput}
                  onChange={(e) => {
                    setApiTokenInput(e.target.value);
                    setClearApiToken(false);
                  }}
                  placeholder={
                    settings.hasApiToken && !clearApiToken
                      ? `已保存（${settings.apiTokenMask}），留空则保持不变`
                      : '输入接口鉴权 Token'
                  }
                  className="w-full pl-3 pr-10 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowApiToken((prev) => !prev)}
                  aria-label={showApiToken ? '隐藏 Token' : '显示 Token'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                >
                  {showApiToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {settings.hasApiToken && (
                <button
                  type="button"
                  onClick={() => {
                    setClearApiToken((prev) => !prev);
                    setApiTokenInput('');
                  }}
                  className="text-xs text-slate-500 hover:text-red-600 transition-colors"
                >
                  {clearApiToken ? '已标记清除 Token（保存后生效），点击撤销' : '清除已保存的 Token'}
                </button>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor="token-header-mode" className="block text-sm font-medium text-slate-700">
                Token 请求头格式
              </label>
              <select
                id="token-header-mode"
                value={tokenHeaderMode}
                onChange={(e) => setTokenHeaderMode(e.target.value as 'bearer' | 'x-api-token' | 'both')}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              >
                <option value="bearer">Authorization: Bearer &lt;token&gt;</option>
                <option value="x-api-token">X-API-Token: &lt;token&gt;</option>
                <option value="both">同时发送两者</option>
              </select>
            </div>
          </div>
        </section>

        {/* Section 2: Scheduler & Playwright settings */}
        <section className="p-6 space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">定时续期与浏览器参数</h2>
              <p className="mt-1 text-sm text-slate-500">
                按间隔时间自动串行启动对应账户的独立 Profile，访问目标地址并提取 flow.google.com 相关 Cookie。
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={schedulerEnabled}
              aria-label="开启或暂停定时任务"
              onClick={() => setSchedulerEnabled((prev) => !prev)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 ${
                schedulerEnabled ? 'bg-blue-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transform transition-transform ${
                  schedulerEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <label htmlFor="interval-minutes" className="block text-sm font-medium text-slate-700">
                间隔时间（分钟）
              </label>
              <input
                id="interval-minutes"
                type="number"
                min={1}
                max={10080}
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(e.target.value)}
                className="w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="timeout-seconds" className="block text-sm font-medium text-slate-700">
                单账户超时（秒）
              </label>
              <input
                id="timeout-seconds"
                type="number"
                min={15}
                max={300}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(e.target.value)}
                className="w-full px-3 py-2 text-sm tabular-nums bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            <div className="flex flex-col justify-end pb-1">
              <label className="inline-flex items-center gap-2.5 cursor-pointer text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={headless}
                  onChange={(e) => setHeadless(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
                />
                无头模式（Headless）
              </label>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="target-url" className="block text-sm font-medium text-slate-700">
              定时访问目标地址
            </label>
            <input
              id="target-url"
              type="url"
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>

          <div className="pt-2 text-xs text-slate-500 space-y-1 tabular-nums">
            <div>
              Playwright 环境：{runner?.playwrightCheckMessage || '尚未检测'}
            </div>
            <div>
              挂载目录：数据 <span className="font-mono">{settings.dataDirName}/</span> · Profile{' '}
              <span className="font-mono">{settings.profilesDirName}/</span> · 上次更新{' '}
              {formatDateTime(settings.updatedAt)}
            </div>
          </div>
        </section>

        <div className="px-6 py-4 bg-slate-50/70 flex items-center justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-lg transition-colors whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            {saving ? '保存中...' : '保存系统设置'}
          </button>
        </div>
      </form>

      {/* Admin password section */}
      <form onSubmit={handleUpdatePassword} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div>
          <h2 className="text-base font-semibold text-slate-900">管理登录密码</h2>
          <p className="mt-1 text-sm text-slate-500">
            {settings.passwordSource === 'env'
              ? '当前管理密码由环境变量 ADMIN_PASSWORD 控制。如需修改，请更新 docker-compose.yml 或部署密钥后重启服务。'
              : '密码以加盐 scrypt 哈希形式保存在服务端；修改密码后其他已登录会话将立即失效。'}
          </p>
        </div>

        {settings.passwordSource !== 'env' && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label htmlFor="pwd-current" className="block text-sm font-medium text-slate-700">
                  当前密码
                </label>
                <input
                  id="pwd-current"
                  type="password"
                  autoComplete="current-password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="pwd-new" className="block text-sm font-medium text-slate-700">
                  新密码（至少 8 位）
                </label>
                <input
                  id="pwd-new"
                  type="password"
                  autoComplete="new-password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="pwd-confirm" className="block text-sm font-medium text-slate-700">
                  确认新密码
                </label>
                <input
                  id="pwd-confirm"
                  type="password"
                  autoComplete="new-password"
                  value={confirmNewPassword}
                  onChange={(e) => setConfirmNewPassword(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
            </div>

            {pwdError && (
              <div className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {pwdError}
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingPwd}
                className="px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:text-slate-400 rounded-lg transition-colors whitespace-nowrap"
              >
                {savingPwd ? '更新中...' : '修改管理密码'}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
