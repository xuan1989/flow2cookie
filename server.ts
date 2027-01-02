import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  hashPassword,
  maskSecret,
  sanitizeText,
  signSessionToken,
  timingSafeStringEqual,
  verifyPasswordHash,
  verifySessionToken,
} from './server/crypto.ts';
import {
  parseAndNormalizeCookies,
  summarizeCookies,
  validateFlowCookieCompleteness,
} from './server/cookies.ts';
import {
  addLog,
  clearLogs,
  DATA_DIR,
  DEFAULT_TARGET_URL,
  deleteProfileDirectory,
  ensureProfileDirectory,
  generateProfileId,
  getProfileStats,
  loadStore,
  PROFILES_DIR,
  resetProfileDirectory,
  resolveScreenshotPath,
  saveStore,
  updateSettings,
} from './server/store.ts';
import { maskProxyUrl, validateProxyUrl } from './server/proxy.ts';
import {
  buildUpdateTokenPayload,
  buildUpdateTokenUrl,
  pushAccountToken,
} from './server/updater.ts';
import {
  checkPlaywrightAvailability,
  finishInteractiveLogin,
  getRunnerState,
  rescheduleRunner,
  runPoolRenewal,
  startInteractiveLogin,
  stopInteractiveLogin,
  stopScheduler,
} from './server/playwrightRunner.ts';
import type { AccountRecord, LogCategory, LogLevel } from './server/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

// Simple in-memory login rate limiter (per client IP)
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function checkLoginRateLimit(ip: string): { allowed: boolean; retryAfterSec: number } {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    return { allowed: true, retryAfterSec: 0 };
  }
  if (entry.count >= LOGIN_MAX_ATTEMPTS) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

function recordLoginFailure(ip: string) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

function clearLoginFailure(ip: string) {
  loginAttempts.delete(ip);
}

function getEnvAdminPassword(): string | null {
  const raw = process.env.ADMIN_PASSWORD;
  if (typeof raw === 'string' && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

function hasConfiguredPassword(): { configured: boolean; source: 'env' | 'stored' | 'none' } {
  if (getEnvAdminPassword()) {
    return { configured: true, source: 'env' };
  }
  const store = loadStore();
  if (store.auth.passwordHash && store.auth.passwordSalt) {
    return { configured: true, source: 'stored' };
  }
  return { configured: false, source: 'none' };
}

function verifyAdminPassword(candidate: string): boolean {
  const envPwd = getEnvAdminPassword();
  if (envPwd) {
    return timingSafeStringEqual(candidate, envPwd);
  }
  const store = loadStore();
  if (!store.auth.passwordHash || !store.auth.passwordSalt) {
    return false;
  }
  return verifyPasswordHash(candidate, store.auth.passwordHash, store.auth.passwordSalt);
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token || null;
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: '请先验证管理密码后再访问。' });
    return;
  }
  const store = loadStore();
  const payload = verifySessionToken(token, store.auth.sessionEpoch);
  if (!payload) {
    res.status(401).json({ error: '登录会话已过期或无效，请重新验证。' });
    return;
  }
  next();
}

function serializeAccountListItem(acc: AccountRecord) {
  const summary = summarizeCookies(acc.googleCookies);
  const profileStats = getProfileStats(acc.profileId);
  return {
    id: acc.id,
    loginAccount: acc.loginAccount,
    protocolMode: acc.protocolMode,
    profileId: acc.profileId,
    hasProxy: Boolean(acc.proxyUrl && acc.proxyUrl.trim()),
    proxyDisplay: maskProxyUrl(acc.proxyUrl),
    needsCookieSeed: Boolean(acc.needsCookieSeed),
    cookieCount: acc.cookieCount || summary.cookieCount,
    hasCookies: summary.cookieCount > 0,
    hasFlowOsid: summary.hasFlowOsid,
    cookiePreview: summary.previewText,
    cookieDomains: summary.domains,
    keyCookieNames: summary.keyCookieNames,
    enabled: acc.enabled,
    expiresAt: acc.expiresAt,
    lastRenewedAt: acc.lastRenewedAt,
    lastStatus: acc.lastStatus,
    lastMessage: acc.lastMessage,
    createdAt: acc.createdAt,
    updatedAt: acc.updatedAt,
    profileExists: profileStats.exists,
    profileFileCount: profileStats.fileCount,
    profileSizeBytes: profileStats.sizeBytes,
  };
}

function serializeSettings() {
  const store = loadStore();
  const pwdInfo = hasConfiguredPassword();
  return {
    intervalMinutes: store.settings.intervalMinutes,
    apiBaseUrl: store.settings.apiBaseUrl,
    hasApiToken: Boolean(store.settings.apiToken),
    apiTokenMask: store.settings.apiToken ? maskSecret(store.settings.apiToken) : '',
    tokenHeaderMode: store.settings.tokenHeaderMode,
    schedulerEnabled: store.settings.schedulerEnabled,
    targetUrl: store.settings.targetUrl,
    headless: store.settings.headless,
    timeoutSeconds: store.settings.timeoutSeconds,
    updatedAt: store.settings.updatedAt,
    passwordSource: pwdInfo.source,
    allowPrivateApiUrl: process.env.ALLOW_PRIVATE_API_URL === 'true',
    dataDirName: path.basename(DATA_DIR),
    profilesDirName: path.basename(PROFILES_DIR),
  };
}

function validateTargetUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_TARGET_URL;
  const parsed = new URL(trimmed);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('目标页面地址必须为 http:// 或 https://。');
  }
  return parsed.toString();
}

function csvCell(value: unknown): string {
  const text = String(value ?? '');
  const escaped = text.replace(/"/g, '""');
  return `"${escaped}"`;
}

async function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use(express.json({ limit: '2mb' }));

  // Public health check
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, time: new Date().toISOString() });
  });

  // --- Auth routes ---
  app.get('/api/auth/status', (req, res) => {
    const pwdInfo = hasConfiguredPassword();
    const token = extractBearerToken(req);
    const store = loadStore();
    const authenticated = token ? Boolean(verifySessionToken(token, store.auth.sessionEpoch)) : false;
    res.json({
      configured: pwdInfo.configured,
      passwordSource: pwdInfo.source,
      authenticated,
    });
  });

  // One-time atomic first-run admin setup when ADMIN_PASSWORD env var is unset and no password exists yet.
  app.post('/api/auth/setup', (req, res) => {
    const pwdInfo = hasConfiguredPassword();
    if (pwdInfo.configured) {
      res.status(409).json({ error: '管理密码已初始化，请直接输入密码登录。' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8) {
      res.status(400).json({ error: '管理密码长度至少需要 8 位字符。' });
      return;
    }
    if (password.length > 128) {
      res.status(400).json({ error: '管理密码长度不能超过 128 位字符。' });
      return;
    }

    const store = loadStore();
    const { hash, salt } = hashPassword(password);
    store.auth = {
      passwordHash: hash,
      passwordSalt: salt,
      sessionEpoch: store.auth.sessionEpoch + 1,
      updatedAt: new Date().toISOString(),
    };
    saveStore(store);

    const session = signSessionToken(store.auth.sessionEpoch);
    addLog({
      level: 'success',
      category: 'auth',
      source: 'system',
      action: '初始化管理密码',
      message: '已完成首次管理员密码设置并登录管理后台。',
    });

    res.status(201).json({
      token: session.token,
      expiresAt: session.expiresAt,
      passwordSource: 'stored',
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const limit = checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      res.status(429).json({
        error: `密码尝试次数过多，请在 ${limit.retryAfterSec} 秒后重试。`,
      });
      return;
    }

    const pwdInfo = hasConfiguredPassword();
    if (!pwdInfo.configured) {
      res.status(400).json({ error: '尚未初始化管理密码，请先设置密码。' });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password) {
      res.status(400).json({ error: '请输入管理密码。' });
      return;
    }

    if (!verifyAdminPassword(password)) {
      recordLoginFailure(clientIp);
      addLog({
        level: 'warning',
        category: 'auth',
        source: 'system',
        action: '登录验证失败',
        message: '收到一次管理密码验证失败请求。',
      });
      res.status(401).json({ error: '管理密码不正确。' });
      return;
    }

    clearLoginFailure(clientIp);
    const store = loadStore();
    const session = signSessionToken(store.auth.sessionEpoch);
    addLog({
      level: 'info',
      category: 'auth',
      source: 'system',
      action: '管理员登录',
      message: '管理密码验证通过，已签发会话令牌。',
    });

    res.json({
      token: session.token,
      expiresAt: session.expiresAt,
      passwordSource: pwdInfo.source,
    });
  });

  app.post('/api/auth/logout', requireAuth, (_req, res) => {
    const store = loadStore();
    store.auth.sessionEpoch += 1;
    saveStore(store);
    addLog({
      level: 'info',
      category: 'auth',
      source: 'manual',
      action: '退出登录',
      message: '管理员已主动退出登录，原会话令牌已失效。',
    });
    res.json({ ok: true });
  });

  // --- Accounts CRUD & operations ---
  app.get('/api/accounts', requireAuth, (_req, res) => {
    const store = loadStore();
    res.json({
      accounts: store.accounts.map(serializeAccountListItem),
      runner: getRunnerState(),
    });
  });

  app.get('/api/accounts/:id', requireAuth, (req, res) => {
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }
    res.json({
      ...serializeAccountListItem(acc),
      proxyUrl: acc.proxyUrl || '',
      googleCookies: acc.googleCookies,
      updatePayload: buildUpdateTokenPayload(acc),
    });
  });

  app.post('/api/accounts', requireAuth, (req, res) => {
    const loginAccount = typeof req.body?.loginAccount === 'string' ? req.body.loginAccount.trim() : '';
    const protocolMode =
      typeof req.body?.protocolMode === 'string' && req.body.protocolMode.trim()
        ? req.body.protocolMode.trim()
        : 'protocol';
    const rawCookies = typeof req.body?.googleCookies === 'string' ? req.body.googleCookies : '';
    const rawProxy = typeof req.body?.proxyUrl === 'string' ? req.body.proxyUrl : '';
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : true;

    if (!loginAccount) {
      res.status(400).json({ error: '请填写接口账户（login_account）。' });
      return;
    }
    if (loginAccount.length > 160) {
      res.status(400).json({ error: '接口账户名称过长。' });
      return;
    }

    let proxyUrl = '';
    try {
      proxyUrl = validateProxyUrl(rawProxy);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '代理地址格式无效。' });
      return;
    }

    const store = loadStore();
    if (store.accounts.some((a) => a.loginAccount.toLowerCase() === loginAccount.toLowerCase())) {
      res.status(409).json({ error: '该接口账户已存在，请勿重复添加。' });
      return;
    }

    let parsedCookies;
    try {
      parsedCookies = parseAndNormalizeCookies(rawCookies);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cookie 解析失败。' });
      return;
    }

    const profileId = generateProfileId(loginAccount);
    ensureProfileDirectory(profileId);

    const now = new Date().toISOString();
    const newAccount: AccountRecord = {
      id: crypto.randomUUID(),
      loginAccount,
      protocolMode,
      profileId,
      proxyUrl,
      needsCookieSeed: parsedCookies.cookieCount > 0,
      googleCookies: parsedCookies.jsonString,
      cookieCount: parsedCookies.cookieCount,
      enabled,
      expiresAt: parsedCookies.expiresAt,
      lastRenewedAt: null,
      lastStatus: 'idle',
      lastMessage:
        parsedCookies.cookieCount > 0
          ? '已导入初始 Cookie，下次续期时将自动注入独立 Profile。'
          : '已创建独立 Profile，可点击「打开登录」或粘贴 Cookie。',
      createdAt: now,
      updatedAt: now,
    };

    store.accounts.unshift(newAccount);
    saveStore(store);

    addLog({
      level: 'success',
      category: 'account',
      source: 'manual',
      accountId: newAccount.id,
      loginAccount: newAccount.loginAccount,
      action: '新增账户',
      message: `已创建账户 ${newAccount.loginAccount} 并初始化独立 Profile（${profileId}），共 ${newAccount.cookieCount} 项 Cookie。`,
      cookieCount: newAccount.cookieCount,
      expiresAt: newAccount.expiresAt,
      details: {
        profileId,
        protocolMode,
        enabled,
        proxy: maskProxyUrl(proxyUrl) || '直连',
      },
    });

    res.status(201).json({
      account: serializeAccountListItem(newAccount),
    });
  });

  app.put('/api/accounts/:id', requireAuth, (req, res) => {
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }

    const loginAccount =
      typeof req.body?.loginAccount === 'string' ? req.body.loginAccount.trim() : acc.loginAccount;
    const protocolMode =
      typeof req.body?.protocolMode === 'string' && req.body.protocolMode.trim()
        ? req.body.protocolMode.trim()
        : acc.protocolMode;
    const enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : acc.enabled;

    if (!loginAccount) {
      res.status(400).json({ error: '接口账户不能为空。' });
      return;
    }

    const duplicate = store.accounts.find(
      (a) => a.id !== acc.id && a.loginAccount.toLowerCase() === loginAccount.toLowerCase()
    );
    if (duplicate) {
      res.status(409).json({ error: '已存在相同的接口账户。' });
      return;
    }

    let proxyChanged = false;
    if (typeof req.body?.proxyUrl === 'string') {
      try {
        const nextProxy = validateProxyUrl(req.body.proxyUrl);
        proxyChanged = nextProxy !== (acc.proxyUrl || '');
        acc.proxyUrl = nextProxy;
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '代理地址格式无效。' });
        return;
      }
    }

    let cookiesChanged = false;
    if (typeof req.body?.googleCookies === 'string') {
      try {
        const parsed = parseAndNormalizeCookies(req.body.googleCookies);
        cookiesChanged = parsed.jsonString !== acc.googleCookies;
        acc.googleCookies = parsed.jsonString;
        acc.cookieCount = parsed.cookieCount;
        acc.expiresAt = parsed.expiresAt;
        if (cookiesChanged && parsed.cookieCount > 0) {
          // Automatically re-seed newly pasted cookies on next renewal without manual profile reset
          acc.needsCookieSeed = true;
        }
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Cookie 解析失败。' });
        return;
      }
    }

    acc.loginAccount = loginAccount;
    acc.protocolMode = protocolMode;
    acc.enabled = enabled;
    acc.updatedAt = new Date().toISOString();
    saveStore(store);

    addLog({
      level: 'info',
      category: 'account',
      source: 'manual',
      accountId: acc.id,
      loginAccount: acc.loginAccount,
      action: '编辑账户',
      message: `已更新账户 ${acc.loginAccount}${cookiesChanged ? `（Cookie 已更新，下次续期将重新注入，共 ${acc.cookieCount} 项）` : ''}${proxyChanged ? '（代理已更新）' : ''}。`,
      cookieCount: acc.cookieCount,
      expiresAt: acc.expiresAt,
      details: {
        enabled: acc.enabled,
        protocolMode: acc.protocolMode,
        cookiesChanged,
        proxyChanged,
        proxy: maskProxyUrl(acc.proxyUrl) || '直连',
        needsCookieSeed: Boolean(acc.needsCookieSeed),
      },
    });

    res.json({
      account: serializeAccountListItem(acc),
    });
  });

  app.patch('/api/accounts/:id/toggle', requireAuth, (req, res) => {
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }

    acc.enabled = typeof req.body?.enabled === 'boolean' ? req.body.enabled : !acc.enabled;
    acc.updatedAt = new Date().toISOString();
    saveStore(store);

    addLog({
      level: 'info',
      category: 'account',
      source: 'manual',
      accountId: acc.id,
      loginAccount: acc.loginAccount,
      action: acc.enabled ? '启用账户' : '停用账户',
      message: `账户 ${acc.loginAccount} 已${acc.enabled ? '启用' : '停用'}自动续期。`,
    });

    res.json({ account: serializeAccountListItem(acc) });
  });

  app.delete('/api/accounts/:id', requireAuth, (req, res) => {
    const store = loadStore();
    const index = store.accounts.findIndex((a) => a.id === req.params.id);
    if (index === -1) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }

    const [removed] = store.accounts.splice(index, 1);
    const removeProfile = req.query.removeProfile !== 'false';
    const profileRemoved = removeProfile ? deleteProfileDirectory(removed.profileId) : false;
    saveStore(store);

    addLog({
      level: 'warning',
      category: 'account',
      source: 'manual',
      accountId: removed.id,
      loginAccount: removed.loginAccount,
      action: '删除账户',
      message: `已删除账户 ${removed.loginAccount}${profileRemoved ? '，并清理对应 Profile 目录。' : '。'}`,
      details: { profileId: removed.profileId, profileRemoved },
    });

    res.json({ ok: true, profileRemoved });
  });

  app.post('/api/accounts/:id/profile/reset', requireAuth, (req, res) => {
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }

    try {
      resetProfileDirectory(acc.profileId);
      acc.updatedAt = new Date().toISOString();
      acc.lastMessage = '独立 Profile 目录已重置。';
      saveStore(store);

      addLog({
        level: 'warning',
        category: 'account',
        source: 'manual',
        accountId: acc.id,
        loginAccount: acc.loginAccount,
        action: '重置 Profile',
        message: `已清空并重建账户 ${acc.loginAccount} 的独立 Profile 目录（${acc.profileId}）。`,
      });

      res.json({ ok: true, account: serializeAccountListItem(acc) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '重置 Profile 失败。' });
    }
  });

  // Trigger Playwright Chromium renewal for a single account
  app.post('/api/accounts/:id/renew', requireAuth, async (req, res) => {
    const result = await runPoolRenewal('manual', req.params.id);
    if (!result.started) {
      res.status(409).json({ error: result.message });
      return;
    }
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    res.json({
      ok: (result.summary?.succeeded ?? 0) > 0,
      message: result.message,
      account: acc ? serializeAccountListItem(acc) : null,
      runner: getRunnerState(),
    });
  });

  // Push the account's currently stored cookies directly to /api/plugin/update-token
  app.post('/api/accounts/:id/push', requireAuth, async (req, res) => {
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    if (!acc) {
      res.status(404).json({ error: '账户不存在。' });
      return;
    }
    if (!acc.cookieCount || acc.googleCookies === '[]') {
      res.status(400).json({ error: '该账户尚未配置 Cookie，无法推送。' });
      return;
    }

    try {
      const parsed = parseAndNormalizeCookies(acc.googleCookies);
      const completeness = validateFlowCookieCompleteness(parsed.cookies);
      if (!completeness.valid) {
        const msg = `Cookie 不完整，缺少${completeness.missingReasons.join('、')}，已取消推送。`;
        addLog({
          level: 'warning',
          category: 'renewal',
          source: 'single',
          accountId: acc.id,
          loginAccount: acc.loginAccount,
          action: '手动推送校验未通过',
          message: msg,
          cookieCount: parsed.cookieCount,
          details: {
            missingReasons: completeness.missingReasons,
            presentFlowCookies: completeness.presentFlowCookies,
            presentAccountCookies: completeness.presentAccountCookies,
          },
        });
        res.status(400).json({ error: msg });
        return;
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Cookie 解析失败。' });
      return;
    }

    const pushResult = await pushAccountToken(acc, store.settings);
    const now = new Date().toISOString();
    acc.updatedAt = now;
    if (pushResult.ok) {
      acc.lastRenewedAt = now;
      acc.lastStatus = 'success';
      acc.lastMessage = `手动推送成功（HTTP ${pushResult.httpStatus}，${pushResult.durationMs}ms）`;
    } else {
      acc.lastStatus = 'error';
      acc.lastMessage = pushResult.errorMessage || '手动推送失败';
    }
    saveStore(store);

    addLog({
      level: pushResult.ok ? 'success' : 'error',
      category: 'renewal',
      source: 'single',
      accountId: acc.id,
      loginAccount: acc.loginAccount,
      action: pushResult.ok ? '手动推送 Cookie 成功' : '手动推送 Cookie 失败',
      message: acc.lastMessage,
      durationMs: pushResult.durationMs,
      httpStatus: pushResult.httpStatus,
      cookieCount: acc.cookieCount,
      expiresAt: acc.expiresAt,
      details: {
        endpointUrl: pushResult.endpointUrl,
        protocolMode: acc.protocolMode,
        responsePreview: pushResult.responsePreview,
      },
    });

    res.status(pushResult.ok ? 200 : 502).json({
      ok: pushResult.ok,
      httpStatus: pushResult.httpStatus,
      durationMs: pushResult.durationMs,
      endpointUrl: pushResult.endpointUrl,
      responsePreview: pushResult.responsePreview,
      error: pushResult.errorMessage,
      account: serializeAccountListItem(acc),
    });
  });

  // --- Interactive VNC login session endpoints ---
  app.post('/api/accounts/login/stop', requireAuth, async (_req, res) => {
    const result = await stopInteractiveLogin();
    res.json({ ...result, runner: getRunnerState() });
  });

  app.post('/api/accounts/:id/login/start', requireAuth, async (req, res) => {
    const result = await startInteractiveLogin(req.params.id);
    if (!result.ok) {
      res.status(409).json({ error: result.message });
      return;
    }
    res.json({ ...result, runner: getRunnerState() });
  });

  app.post('/api/accounts/:id/login/finish', requireAuth, async (req, res) => {
    const result = await finishInteractiveLogin(req.params.id);
    if (!result.ok) {
      res.status(400).json({ error: result.message, runner: getRunnerState() });
      return;
    }
    const store = loadStore();
    const acc = store.accounts.find((a) => a.id === req.params.id);
    res.json({
      ...result,
      account: acc ? serializeAccountListItem(acc) : null,
      runner: getRunnerState(),
    });
  });

  // --- Runner endpoints ---
  app.get('/api/runner/status', requireAuth, async (_req, res) => {
    await checkPlaywrightAvailability();
    res.json(getRunnerState());
  });

  app.post('/api/runner/run-all', requireAuth, (_req, res) => {
    const state = getRunnerState();
    if (state.isRunning) {
      res.status(409).json({ error: '串行续期任务正在执行中，请勿重复触发。' });
      return;
    }
    if (state.loginSession) {
      res.status(409).json({ error: `账户 ${state.loginSession.loginAccount} 正在交互式登录中，请先完成或关闭。` });
      return;
    }

    // Fire asynchronously so UI can poll progress cleanly
    void runPoolRenewal('manual');
    res.status(202).json({
      ok: true,
      message: '已启动号池串行续期队列。',
      runner: getRunnerState(),
    });
  });

  // Authenticated diagnostic screenshot endpoint (strictly path-confined inside data/screenshots)
  app.get('/api/logs/screenshots/:filename', requireAuth, (req, res) => {
    try {
      const filePath = resolveScreenshotPath(req.params.filename);
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: '截图文件不存在或已被轮转清理。' });
        return;
      }
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.sendFile(filePath);
    } catch {
      res.status(400).json({ error: '非法的截图文件名。' });
    }
  });

  // --- Logs endpoints ---
  app.get('/api/logs', requireAuth, (req, res) => {
    const store = loadStore();
    const level = typeof req.query.level === 'string' ? req.query.level.trim() : 'all';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'all';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 150));

    let filtered = store.logs;
    if (level !== 'all') {
      filtered = filtered.filter((l) => l.level === (level as LogLevel));
    }
    if (category !== 'all') {
      filtered = filtered.filter((l) => l.category === (category as LogCategory));
    }
    if (q) {
      filtered = filtered.filter(
        (l) =>
          (l.loginAccount && l.loginAccount.toLowerCase().includes(q)) ||
          l.action.toLowerCase().includes(q) ||
          l.message.toLowerCase().includes(q)
      );
    }

    res.json({
      total: filtered.length,
      logs: filtered.slice(0, limit),
    });
  });

  app.get('/api/logs/export', requireAuth, (req, res) => {
    const store = loadStore();
    const format = req.query.format === 'csv' ? 'csv' : 'json';

    if (format === 'csv') {
      const header = ['时间', '级别', '分类', '来源', '账户', '操作', '说明', '耗时(ms)', 'HTTP状态', 'Cookie数', '过期时间'];
      const rows = store.logs.map((l) =>
        [
          l.timestamp,
          l.level,
          l.category,
          l.source,
          l.loginAccount || '',
          l.action,
          l.message,
          l.durationMs ?? '',
          l.httpStatus ?? '',
          l.cookieCount ?? '',
          l.expiresAt || '',
        ]
          .map(csvCell)
          .join(',')
      );
      const csv = [header.map(csvCell).join(','), ...rows].join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="flowpool-logs-${Date.now()}.csv"`);
      res.send(`\uFEFF${csv}`);
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="flowpool-logs-${Date.now()}.json"`);
    res.send(JSON.stringify(store.logs, null, 2));
  });

  app.delete('/api/logs', requireAuth, (_req, res) => {
    const count = clearLogs();
    res.json({ ok: true, cleared: count });
  });

  // --- Settings endpoints ---
  app.get('/api/settings', requireAuth, (_req, res) => {
    res.json(serializeSettings());
  });

  app.put('/api/settings', requireAuth, (req, res) => {
    const body = req.body || {};
    const store = loadStore();

    const intervalMinutes = Number(body.intervalMinutes ?? store.settings.intervalMinutes);
    if (!Number.isFinite(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 10080) {
      res.status(400).json({ error: '间隔时间必须在 1 到 10080 分钟之间。' });
      return;
    }

    const timeoutSeconds = Number(body.timeoutSeconds ?? store.settings.timeoutSeconds);
    if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 15 || timeoutSeconds > 300) {
      res.status(400).json({ error: '单次超时时间必须在 15 到 300 秒之间。' });
      return;
    }

    const apiBaseUrl = typeof body.apiBaseUrl === 'string' ? body.apiBaseUrl.trim() : store.settings.apiBaseUrl;
    if (apiBaseUrl) {
      try {
        buildUpdateTokenUrl(apiBaseUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '接口地址无效。' });
        return;
      }
    }

    let targetUrl = store.settings.targetUrl;
    if (typeof body.targetUrl === 'string') {
      try {
        targetUrl = validateTargetUrl(body.targetUrl);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : '目标地址无效。' });
        return;
      }
    }

    const tokenHeaderMode =
      body.tokenHeaderMode === 'bearer' ||
      body.tokenHeaderMode === 'x-api-token' ||
      body.tokenHeaderMode === 'both'
        ? body.tokenHeaderMode
        : store.settings.tokenHeaderMode;

    let apiToken = store.settings.apiToken;
    let tokenUpdated = false;
    if (body.clearApiToken === true) {
      apiToken = '';
      tokenUpdated = true;
    } else if (typeof body.apiToken === 'string' && body.apiToken.trim().length > 0) {
      apiToken = body.apiToken.trim();
      tokenUpdated = true;
    }

    const schedulerEnabled =
      typeof body.schedulerEnabled === 'boolean' ? body.schedulerEnabled : store.settings.schedulerEnabled;
    const headless = typeof body.headless === 'boolean' ? body.headless : store.settings.headless;

    updateSettings({
      intervalMinutes: Math.round(intervalMinutes),
      apiBaseUrl,
      apiToken,
      tokenHeaderMode,
      schedulerEnabled,
      targetUrl,
      headless,
      timeoutSeconds: Math.round(timeoutSeconds),
    });

    rescheduleRunner();

    addLog({
      level: 'info',
      category: 'settings',
      source: 'manual',
      action: '更新系统设置',
      message: `已保存系统设置：间隔 ${Math.round(intervalMinutes)} 分钟，定时任务${schedulerEnabled ? '开启' : '关闭'}${tokenUpdated ? '，接口 Token 已更新' : ''}。`,
      details: {
        intervalMinutes: Math.round(intervalMinutes),
        apiBaseUrl,
        tokenHeaderMode,
        schedulerEnabled,
        targetUrl,
        headless,
        timeoutSeconds: Math.round(timeoutSeconds),
        tokenUpdated,
      },
    });

    res.json({
      settings: serializeSettings(),
      runner: getRunnerState(),
    });
  });

  app.put('/api/settings/password', requireAuth, (req, res) => {
    if (getEnvAdminPassword()) {
      res.status(400).json({
        error: '当前管理密码由环境变量 ADMIN_PASSWORD 控制，请修改部署环境变量后重启服务。',
      });
      return;
    }

    const currentPassword = typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
    const newPassword = typeof req.body?.newPassword === 'string' ? req.body.newPassword : '';

    if (!verifyAdminPassword(currentPassword)) {
      res.status(401).json({ error: '原管理密码不正确。' });
      return;
    }

    if (newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: '新密码长度需在 8 到 128 位字符之间。' });
      return;
    }

    const store = loadStore();
    const { hash, salt } = hashPassword(newPassword);
    store.auth = {
      passwordHash: hash,
      passwordSalt: salt,
      sessionEpoch: store.auth.sessionEpoch + 1,
      updatedAt: new Date().toISOString(),
    };
    saveStore(store);

    const nextSession = signSessionToken(store.auth.sessionEpoch);
    addLog({
      level: 'success',
      category: 'auth',
      source: 'manual',
      action: '修改管理密码',
      message: '已更新管理员登录密码并轮换会话令牌。',
    });

    res.json({
      ok: true,
      token: nextSession.token,
      expiresAt: nextSession.expiresAt,
    });
  });

  app.post('/api/settings/test-api', requireAuth, async (req, res) => {
    const store = loadStore();
    const rawUrl = typeof req.body?.apiBaseUrl === 'string' ? req.body.apiBaseUrl : store.settings.apiBaseUrl;
    let endpointUrl = '';
    try {
      endpointUrl = buildUpdateTokenUrl(rawUrl);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '接口地址无效。' });
      return;
    }

    const start = Date.now();
    try {
      const response = await fetch(endpointUrl, {
        method: 'OPTIONS',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      res.json({
        reachable: true,
        endpointUrl,
        httpStatus: response.status,
        durationMs: Date.now() - start,
        message: `目标接口连通（HTTP ${response.status}，耗时 ${Date.now() - start}ms）。`,
      });
    } catch (err) {
      const msg = sanitizeText(err instanceof Error ? err.message : String(err), 200);
      res.status(502).json({
        reachable: false,
        endpointUrl,
        durationMs: Date.now() - start,
        error: `无法连接目标接口：${msg}`,
      });
    }
  });

  // Unknown API route fallback
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API 路由不存在。' });
  });

  // Mount Vite in dev mode or serve compiled static dist in production
  if (!isProd && fs.existsSync(path.resolve(process.cwd(), 'vite.config.ts'))) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Boot initialization
  loadStore();
  await checkPlaywrightAvailability();
  rescheduleRunner();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[FlowPool] Server running on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    stopScheduler();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

createServer().catch((err) => {
  console.error('[FlowPool] Fatal startup error:', err);
  process.exit(1);
});
