import fs from 'node:fs';
import type { BrowserContext } from 'playwright';
import {
  addLog,
  ensureProfileDirectory,
  loadStore,
  saveStore,
} from './store.ts';
import {
  calculateEarliestExpiry,
  isFlowRelevantDomain,
  parseAndNormalizeCookies,
  playwrightCookieToExtension,
  toPlaywrightCookies,
  validateFlowCookieCompleteness,
} from './cookies.ts';
import { pushAccountToken } from './updater.ts';
import type { ExtensionCookie, RunnerState } from './types.ts';

function isRedirectedToLoginUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    if (host === 'accounts.google.com') {
      return (
        pathname.includes('/servicelogin') ||
        pathname.includes('/v3/signin') ||
        pathname.includes('/signin') ||
        pathname.includes('/interactivelogin') ||
        pathname.includes('/accountchooser') ||
        pathname.includes('/checkcookie')
      );
    }
    if (host === 'consent.google.com') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

interface PlaywrightAvailability {
  installed: boolean;
  executablePath: string | null;
  message: string;
}

let schedulerTimer: ReturnType<typeof setTimeout> | null = null;
let runnerState: RunnerState = {
  isRunning: false,
  currentAccountId: null,
  currentLoginAccount: null,
  queueTotal: 0,
  queueCompleted: 0,
  lastRunStartedAt: null,
  lastRunFinishedAt: null,
  nextScheduledAt: null,
  playwrightInstalled: false,
  playwrightExecutablePath: null,
  playwrightCheckMessage: '尚未检测',
};

export async function checkPlaywrightAvailability(): Promise<PlaywrightAvailability> {
  try {
    const pw = await import('playwright');
    const execPath = pw.chromium.executablePath();
    if (execPath && fs.existsSync(execPath)) {
      runnerState.playwrightInstalled = true;
      runnerState.playwrightExecutablePath = execPath;
      runnerState.playwrightCheckMessage = 'Playwright Chromium 已就绪';
      return {
        installed: true,
        executablePath: execPath,
        message: 'Playwright Chromium 已就绪',
      };
    }

    runnerState.playwrightInstalled = false;
    runnerState.playwrightExecutablePath = execPath || null;
    runnerState.playwrightCheckMessage =
      '未检测到 Chromium 内核文件，请在 Docker Compose 中部署或运行 npx playwright install chromium';
    return {
      installed: false,
      executablePath: execPath || null,
      message: runnerState.playwrightCheckMessage,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    runnerState.playwrightInstalled = false;
    runnerState.playwrightExecutablePath = null;
    runnerState.playwrightCheckMessage = `Playwright 加载失败：${msg}`;
    return {
      installed: false,
      executablePath: null,
      message: runnerState.playwrightCheckMessage,
    };
  }
}

export function getRunnerState(): RunnerState {
  return { ...runnerState };
}

export function rescheduleRunner() {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }

  const store = loadStore();
  if (!store.settings.schedulerEnabled) {
    runnerState.nextScheduledAt = null;
    return;
  }

  const intervalMin = Math.max(1, Number(store.settings.intervalMinutes) || 60);
  const delayMs = intervalMin * 60 * 1000;
  runnerState.nextScheduledAt = new Date(Date.now() + delayMs).toISOString();

  schedulerTimer = setTimeout(() => {
    void runPoolRenewal('scheduler').finally(() => {
      rescheduleRunner();
    });
  }, delayMs);

  // Do not keep Node process alive solely because of scheduler timer on shutdown
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

async function renewSingleAccountInternal(
  accountId: string,
  source: 'scheduler' | 'manual' | 'single'
): Promise<{ ok: boolean; message: string; httpStatus: number | null }> {
  const start = Date.now();
  const store = loadStore();
  const account = store.accounts.find((a) => a.id === accountId);

  if (!account) {
    return { ok: false, message: '账户不存在。', httpStatus: null };
  }

  runnerState.currentAccountId = account.id;
  runnerState.currentLoginAccount = account.loginAccount;
  account.lastStatus = 'running';
  account.lastMessage = '正在启动独立 Chromium Profile...';
  saveStore(store);

  const availability = await checkPlaywrightAvailability();
  if (!availability.installed) {
    const durationMs = Date.now() - start;
    const msg = availability.message;
    account.lastStatus = 'warning';
    account.lastMessage = msg;
    account.updatedAt = new Date().toISOString();
    saveStore(store);

    addLog({
      level: 'warning',
      category: 'renewal',
      source,
      accountId: account.id,
      loginAccount: account.loginAccount,
      action: '启动浏览器失败',
      message: msg,
      durationMs,
      details: {
        profileId: account.profileId,
        targetUrl: store.settings.targetUrl,
      },
    });
    return { ok: false, message: msg, httpStatus: null };
  }

  let context: BrowserContext | null = null;
  try {
    const { path: profileDir, existed } = ensureProfileDirectory(account.profileId);
    const pw = await import('playwright');

    const launchHeadless = process.env.HEADLESS === 'false' ? false : store.settings.headless;
    const timeoutMs = Math.max(15, store.settings.timeoutSeconds || 60) * 1000;

    context = await pw.chromium.launchPersistentContext(profileDir, {
      headless: launchHeadless,
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
      ],
    });

    context.setDefaultTimeout(timeoutMs);

    // Check existing cookies in persistent profile before deciding whether to seed stored cookies.
    const existingRaw = await context.cookies();
    const existingNormalized: ExtensionCookie[] = [];
    for (const c of existingRaw) {
      if (!isFlowRelevantDomain(c.domain)) continue;
      const item = playwrightCookieToExtension(c);
      if (item) existingNormalized.push(item);
    }
    const existingCompleteness = validateFlowCookieCompleteness(existingNormalized);

    let seededCount = 0;
    let seedFailedNames: string[] = [];
    let seedErrorMessage: string | null = null;

    if (
      (!existingCompleteness.valid || !existed) &&
      account.googleCookies &&
      account.googleCookies.trim() &&
      account.googleCookies.trim() !== '[]'
    ) {
      try {
        const parsed = parseAndNormalizeCookies(account.googleCookies);
        const pwCookies = toPlaywrightCookies(parsed.cookies);
        if (pwCookies.length > 0) {
          try {
            await context.addCookies(pwCookies);
            seededCount = pwCookies.length;
          } catch (batchErr) {
            seedErrorMessage = batchErr instanceof Error ? batchErr.message : String(batchErr);
            // Fall back to per-cookie injection so a single incompatible cookie doesn't block the entire batch
            for (const singleCookie of pwCookies) {
              try {
                await context.addCookies([singleCookie]);
                seededCount += 1;
              } catch {
                seedFailedNames.push(singleCookie.name);
              }
            }
          }
        }
      } catch (parseErr) {
        seedErrorMessage = parseErr instanceof Error ? parseErr.message : String(parseErr);
        addLog({
          level: 'warning',
          category: 'renewal',
          source,
          accountId: account.id,
          loginAccount: account.loginAccount,
          action: '注入 Cookie 失败',
          message: `解析或注入本地保存的 Cookie 失败：${seedErrorMessage}`,
          details: { profileId: account.profileId },
        });
      }
    }

    if (seedFailedNames.length > 0) {
      addLog({
        level: 'warning',
        category: 'renewal',
        source,
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: '部分 Cookie 注入失败',
        message: `已注入 ${seededCount} 项 Cookie，${seedFailedNames.length} 项被 Playwright 拒绝。`,
        details: {
          profileId: account.profileId,
          failedNames: seedFailedNames,
          batchError: seedErrorMessage,
        },
      });
    }

    const page = context.pages()[0] || (await context.newPage());
    const targetUrl = store.settings.targetUrl || 'https://flow.google.com/projects';
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    // Allow brief window for Google session cookies (OSID / PSIDTS / SIDCC) to rotate
    await page.waitForTimeout(3000);

    const finalUrl = page.url();
    const isRedirectedToLogin = isRedirectedToLoginUrl(finalUrl);

    // Read all cookies from context (do NOT pass 'https://.google.com' with a leading dot!)
    // and filter explicitly by flow.google.com / .google.com domains.
    const rawCookies = await context.cookies();
    const normalized: ExtensionCookie[] = [];
    for (const c of rawCookies) {
      if (!isFlowRelevantDomain(c.domain)) continue;
      const item = playwrightCookieToExtension(c);
      if (item) normalized.push(item);
    }

    if (normalized.length === 0) {
      throw new Error('未在 https://flow.google.com 或 .google.com 域名下获取到任何 Cookie，请检查 Profile 登录状态。');
    }

    const completeness = validateFlowCookieCompleteness(normalized);
    const collectedNames = Array.from(new Set(normalized.map((c) => c.name)));

    // Never overwrite locally saved cookies or push when redirected to login or critical cookies are missing.
    if (isRedirectedToLogin || !completeness.valid) {
      const durationMs = Date.now() - start;
      const reasonText = isRedirectedToLogin
        ? '访问时被重定向至 Google 登录/验证页，Profile 登录态可能已失效'
        : `采集到的 Cookie 不完整，缺少${completeness.missingReasons.join('、')}`;
      const msg = `${reasonText}；已保留原有本地 Cookie 并跳过接口推送。`;
      account.lastStatus = 'warning';
      account.lastMessage = msg;
      account.updatedAt = new Date().toISOString();
      saveStore(store);

      addLog({
        level: 'warning',
        category: 'renewal',
        source,
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: isRedirectedToLogin ? '登录态失效' : 'Cookie 不完整',
        message: msg,
        durationMs,
        cookieCount: normalized.length,
        details: {
          profileId: account.profileId,
          finalUrl,
          preservedLocalCookies: true,
          seededCount,
          seedFailedNames,
          missingReasons: completeness.missingReasons,
          presentFlowCookies: completeness.presentFlowCookies,
          presentAccountCookies: completeness.presentAccountCookies,
          collectedNames,
        },
      });
      return { ok: false, message: msg, httpStatus: null };
    }

    const jsonString = JSON.stringify(normalized);
    const expiresAt = calculateEarliestExpiry(normalized);
    const now = new Date().toISOString();

    account.googleCookies = jsonString;
    account.cookieCount = normalized.length;
    account.expiresAt = expiresAt;
    account.updatedAt = now;
    saveStore(store);

    // Push updated cookies to /api/plugin/update-token
    const pushResult = await pushAccountToken(account, store.settings, jsonString);
    const durationMs = Date.now() - start;

    if (pushResult.ok) {
      account.lastRenewedAt = new Date().toISOString();
      account.lastStatus = 'success';
      account.lastMessage = `续期并推送成功（${normalized.length} 项 Cookie，HTTP ${pushResult.httpStatus}）`;
      account.updatedAt = account.lastRenewedAt;
      saveStore(store);

      addLog({
        level: 'success',
        category: 'renewal',
        source,
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: '自动续期成功',
        message: account.lastMessage,
        durationMs,
        httpStatus: pushResult.httpStatus,
        cookieCount: normalized.length,
        expiresAt,
        details: {
          profileId: account.profileId,
          targetUrl,
          finalUrl,
          endpointUrl: pushResult.endpointUrl,
          protocolMode: account.protocolMode,
          responsePreview: pushResult.responsePreview,
        },
      });
      return { ok: true, message: account.lastMessage, httpStatus: pushResult.httpStatus };
    } else {
      const errMsg = pushResult.errorMessage || '推送 update-token 接口失败。';
      account.lastStatus = 'error';
      account.lastMessage = `Cookie 已采集（${normalized.length} 项），但推送失败：${errMsg}`;
      account.updatedAt = new Date().toISOString();
      saveStore(store);

      addLog({
        level: 'error',
        category: 'renewal',
        source,
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: '接口推送失败',
        message: account.lastMessage,
        durationMs,
        httpStatus: pushResult.httpStatus,
        cookieCount: normalized.length,
        expiresAt,
        details: {
          profileId: account.profileId,
          targetUrl,
          endpointUrl: pushResult.endpointUrl,
          responsePreview: pushResult.responsePreview,
        },
      });
      return { ok: false, message: account.lastMessage, httpStatus: pushResult.httpStatus };
    }
  } catch (err) {
    const durationMs = Date.now() - start;
    const msg = err instanceof Error ? err.message : String(err);
    account.lastStatus = 'error';
    account.lastMessage = msg;
    account.updatedAt = new Date().toISOString();
    saveStore(store);

    addLog({
      level: 'error',
      category: 'renewal',
      source,
      accountId: account.id,
      loginAccount: account.loginAccount,
      action: '续期异常',
      message: msg,
      durationMs,
      details: { profileId: account.profileId },
    });
    return { ok: false, message: msg, httpStatus: null };
  } finally {
    if (context) {
      await context.close().catch(() => {});
    }
  }
}

export async function runPoolRenewal(
  source: 'scheduler' | 'manual',
  onlyAccountId?: string
): Promise<{ started: boolean; message: string; summary?: { total: number; succeeded: number; failed: number } }> {
  if (runnerState.isRunning) {
    return { started: false, message: '当前已有串行续期任务正在执行，请稍后再试。' };
  }

  const store = loadStore();
  const targets = onlyAccountId
    ? store.accounts.filter((a) => a.id === onlyAccountId)
    : store.accounts.filter((a) => a.enabled);

  if (targets.length === 0) {
    const msg = onlyAccountId ? '未找到指定账户。' : '没有已启用的账户，跳过本轮续期。';
    addLog({
      level: 'info',
      category: 'renewal',
      source,
      action: '跳过续期队列',
      message: msg,
    });
    return { started: false, message: msg };
  }

  runnerState.isRunning = true;
  runnerState.queueTotal = targets.length;
  runnerState.queueCompleted = 0;
  runnerState.lastRunStartedAt = new Date().toISOString();

  const runStart = Date.now();
  let succeeded = 0;
  let failed = 0;

  addLog({
    level: 'info',
    category: 'renewal',
    source,
    action: onlyAccountId ? '触发单账户续期' : '开始串行续期队列',
    message: `准备串行处理 ${targets.length} 个账户（访问 ${store.settings.targetUrl}）。`,
    details: { accounts: targets.map((t) => t.loginAccount) },
  });

  try {
    // Strictly serial execution to avoid CPU/RAM spikes and session cross-contamination
    for (const target of targets) {
      const result = await renewSingleAccountInternal(
        target.id,
        onlyAccountId ? 'single' : source
      );
      if (result.ok) succeeded += 1;
      else failed += 1;
      runnerState.queueCompleted += 1;
    }

    const totalMs = Date.now() - runStart;
    addLog({
      level: failed === 0 ? 'success' : succeeded > 0 ? 'warning' : 'error',
      category: 'renewal',
      source,
      action: '续期队列结束',
      message: `串行续期完成：共 ${targets.length} 个账户，成功 ${succeeded} 个，未成功 ${failed} 个。`,
      durationMs: totalMs,
    });

    return {
      started: true,
      message: `已完成：成功 ${succeeded} / ${targets.length}`,
      summary: { total: targets.length, succeeded, failed },
    };
  } finally {
    runnerState.isRunning = false;
    runnerState.currentAccountId = null;
    runnerState.currentLoginAccount = null;
    runnerState.lastRunFinishedAt = new Date().toISOString();
  }
}

export function stopScheduler() {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}
