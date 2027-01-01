import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { apiFetch, setAuthToken } from '../lib/api';

interface AuthGateProps {
  configured: boolean;
  passwordSource: 'env' | 'stored' | 'none';
  onAuthenticated: (passwordSource: 'env' | 'stored' | 'none') => void;
}

export function AuthGate({ configured, passwordSource, onAuthenticated }: AuthGateProps) {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSetupMode = !configured;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    if (isSetupMode) {
      if (password.length < 8) {
        setError('管理密码长度至少需要 8 位字符。');
        return;
      }
      if (password !== confirmPassword) {
        setError('两次输入的密码不一致。');
        return;
      }
    } else if (!password) {
      setError('请输入管理密码。');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = isSetupMode ? '/api/auth/setup' : '/api/auth/login';
      const result = await apiFetch<{
        token: string;
        expiresAt: string;
        passwordSource: 'env' | 'stored';
      }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setAuthToken(result.token);
      onAuthenticated(result.passwordSource);
    } catch (err) {
      setError(err instanceof Error ? err.message : '验证失败，请重试。');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-[400px]">
        <div className="mb-8">
          <div className="inline-flex items-center justify-center w-10 h-10 rounded-lg bg-slate-900 text-white mb-5">
            {isSetupMode ? <ShieldCheck className="w-5 h-5" /> : <Lock className="w-5 h-5" />}
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            FlowPool Cookie 续期管理
          </h1>
          <p className="mt-2 text-sm text-slate-600 leading-relaxed">
            {isSetupMode
              ? '首次运行检测到尚未配置管理密码，请先设置管理员登录密码以保护号池与 Cookie 数据。'
              : '请输入管理密码验证身份，验证通过后方可访问账户管理、更新日志与系统设置。'}
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
        >
          <div className="space-y-1.5">
            <label htmlFor="admin-password" className="block text-sm font-medium text-slate-700">
              {isSetupMode ? '设置管理密码' : '管理登录密码'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="admin-password"
                type={showPassword ? 'text' : 'password'}
                autoFocus
                autoComplete={isSetupMode ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={isSetupMode ? '请输入至少 8 位字符' : '请输入管理密码'}
                className="w-full pl-9 pr-10 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 transition-colors"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {isSetupMode && (
            <div className="space-y-1.5">
              <label htmlFor="confirm-password" className="block text-sm font-medium text-slate-700">
                确认管理密码
              </label>
              <input
                id="confirm-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="请再次输入管理密码"
                className="w-full px-3 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 transition-colors"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="px-3 py-2 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg leading-snug"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-blue-400 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600/40 whitespace-nowrap"
          >
            {submitting ? '正在验证...' : isSetupMode ? '初始化并进入后台' : '验证并进入后台'}
          </button>

          <p className="text-xs text-slate-500 leading-relaxed pt-1 border-t border-slate-100">
            {isSetupMode
              ? '提示：部署至 Docker 时也可通过环境变量 ADMIN_PASSWORD 覆盖此密码。'
              : passwordSource === 'env'
                ? '当前密码由部署环境变量 ADMIN_PASSWORD 托管。'
                : '会话令牌仅保存在当前页面内存中，关闭或刷新页面需重新验证。'}
          </p>
        </form>
      </div>
    </div>
  );
}
