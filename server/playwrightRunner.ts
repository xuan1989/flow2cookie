import fs from 'node:fs';
import type { BrowserContext, Page } from 'playwright';
import {
  addLog,
  cleanupProfileCache,
  ensureProfileDirectory,
  loadStore,
  saveDiagnosticScreenshot,
  saveStore,
} from './store.ts';
import {
  calculateEarliestExpiry,
  dedupeCookies,
  hasAccountsSessionCookie,
  isProfileRelevantDomain,
  isPushRelevantDomain,
  parseAndNormalizeCookies,
  playwrightCookieToExtension,
  toPlaywrightCookies,
  validateFlowCookieCompleteness,
} from './cookies.ts';
import { maskProxyUrl, toPlaywrightProxy } from './proxy.ts';
import { pushAccountToken } from './updater.ts';
import type { ActiveLoginSession, ExtensionCookie, RunnerState } from './types.ts';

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

interface LiveLoginHandle {
  session: ActiveLoginSession;
  context: BrowserContext;
}

let schedulerTimer: ReturnType<typeof setTimeout> | null = null;
let activeLogin: LiveLoginHandle | null = null;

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
  loginSession: null,
};

function syncLoginSessionState() {
  runnerState.loginSession = activeLogin ? { ...activeLogin.session } : null;
}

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
  syncLoginSessionState();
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

  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

async function capturePageDiagnostics(page: Page | null): Promise<{
  finalUrl: string;
  pageTitle: string;
  screenshotFile: string | null;
}> {
  if (!page) {
    return { finalUrl: '', pageTitle: '', screenshotFile: null };
  }
  const finalUrl = page.url() || '';
  const pageTitle = await page.title().catch(() => '');
  let screenshotFile: string | null = null;
  try {
    const buf = await page.screenshot({ fullPage: false, timeout: 10000 });
    screenshotFile = saveDiagnosticScreenshot(buf);
  } catch {
    screenshotFile = null;
  }
  return { finalUrl, pageTitle, screenshotFile };
}

function collectScopedCookies(rawCookies: Array<{
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: number;
  sameSite: string;
}>) {
  const profileCookies: ExtensionCookie[] = [];
  const pushCookiesRaw: ExtensionCookie[] = [];

  for (const c of rawCookies) {
    if (isProfileRelevantDomain(c.domain)) {
      const item = playwrightCookieToExtension(c);
      if (item) {
        profileCookies.push(item);
        if (isPushRelevantDomain(c.domain)) {
          pushCookiesRaw.push(item);
        }
      }
    }
  }

  const pushCookies = dedupeCookies(pushCookiesRaw);
  const collectedNames = Array.from(new Set(pushCookies.map((c) => c.name)));
  const collectedDomains = Array.from(new Set(pushCookies.map((c) => c.domain)));
  const profileDomains = Array.from(new Set(profileCookies.map((c) => c.domain)));
  const hasAccountsSession = hasAccountsSessionCookie(profileCookies);

  return {
    profileCookies,
    pushCookies,
    collectedNames,
    collectedDomains,
    profileDomains,
    hasAccountsSession,
  };
}

function disableAccountOnFailure(account: { enabled: boolean; updatedAt: string }) {
  const wasEnabled = account.enabled;
  account.enabled = false;
  account.updatedAt = new Date().toISOString();
  return wasEnabled;
}

async function seedStoredCookies(
  context: BrowserContext,
  account: { id: string; loginAccount: string; profileId: string; googleCookies: string; needsCookieSeed?: boolean },
  profileExisted: boolean,
  source: 'scheduler' | 'manual' | 'single'
): Promise<{
  seeded: boolean;
  seededCount: number;
  failedDetails: Array<{ name: string; target: string; reason: string }>;
  batchError: string | null;
}> {
  const existingRaw = await context.cookies();
  const { pushCookies: existingPush } = collectScopedCookies(existingRaw);
  const existingCompleteness = validateFlowCookieCompleteness(existingPush);

  const shouldForceSeed = Boolean(account.needsCookieSeed);
  const shouldSeed = shouldForceSeed || !existingCompleteness.valid || !profileExisted;

  if (!shouldSeed) {
    return { seeded: false, seededCount: 0, failedDetails: [], batchError: null };
  }

  if (!account.googleCookies || !account.googleCookies.trim() || account.googleCookies.trim() === '[]') {
    return { seeded: false, seededCount: 0, failedDetails: [], batchError: null };
  }

  let parsed;
  try {
    parsed = parseAndNormalizeCookies(account.googleCookies);
  } catch (parseErr) {
    const msg = parseErr instanceof Error ? parseErr.message : String(parseErr);
    addLog({
      level: 'warning',
      category: 'renewal',
      source,
      accountId: account.id,
      loginAccount: account.loginAccount,
      action: '注入 Cookie 失败',
      message: `解析本地保存的 Cookie 失败：${msg}`,
      details: { profileId: account.profileId },
    });
    return { seeded: false, seededCount: 0, failedDetails: [], batchError: msg };
  }

  const pwCookies = toPlaywrightCookies(parsed.cookies);
  if (pwCookies.length === 0) {
    return { seeded: false, seededCount: 0, failedDetails: [], batchError: '没有未过期的有效 Cookie 可供注入' };
  }

  // When user explicitly re-imported fresh cookies, clear stale cookies first to prevent old/new session mismatch.
  if (shouldForceSeed) {
    await context.clearCookies().catch(() => {});
  }

  let seededCount = 0;
  const failedDetails: Array<{ name: string; target: string; reason: string }> = [];
  let batchError: string | null = null;

  try {
    await context.addCookies(pwCookies);
    seededCount = pwCookies.length;
  } catch (err) {
    batchError = err instanceof Error ? err.message : String(err);
    for (const singleCookie of pwCookies) {
      try {
        await context.addCookies([singleCookie]);
        seededCount += 1;
      } catch (singleErr) {
        const target = 'url' in singleCookie ? singleCookie.url : `${singleCookie.domain}${singleCookie.path}`;
        failedDetails.push({
          name: singleCookie.name,
          target,
          reason: singleErr instanceof Error ? singleErr.message : String(singleErr),
        });
      }
    }
  }

  if (failedDetails.length > 0) {
    addLog({
      level: 'warning',
      category: 'renewal',
      source,
      accountId: account.id,
      loginAccount: account.loginAccount,
      action: '部分 Cookie 注入失败',
      message: `已注入 ${seededCount} 项 Cookie，${failedDetails.length} 项被 Playwright 拒绝。`,
      details: {
        profileId: account.profileId,
        failedDetails,
        batchError,
      },
    });
  }

  return { seeded: true, seededCount, failedDetails, batchError };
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
    // Environment issue (not an account failure): keep account enabled toggle unchanged.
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
  let activePage: Page | null = null;
  const proxyDisplay = maskProxyUrl(account.proxyUrl);

  try {
    const { path: profileDir, existed } = ensureProfileDirectory(account.profileId);
    const pw = await import('playwright');

    const launchHeadless = process.env.HEADLESS === 'false' ? false : store.settings.headless;
    const timeoutMs = Math.max(15, store.settings.timeoutSeconds || 60) * 1000;
    const proxy = toPlaywrightProxy(account.proxyUrl);

    context = await pw.chromium.launchPersistentContext(profileDir, {
      headless: launchHeadless,
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      proxy,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--disk-cache-size=20971520',
        '--media-cache-size=10485760',
        '--disable-component-update',
        '--disable-crash-reporter',
        '--disable-breakpad',
      ],
    });

    context.setDefaultTimeout(timeoutMs);

    const seedResult = await seedStoredCookies(context, account, existed, source);
    if (seedResult.seeded && seedResult.seededCount > 0) {
      account.needsCookieSeed = false;
      saveStore(store);
    }

    const page = context.pages()[0] || (await context.newPage());
    activePage = page;
    const targetUrl = store.settings.targetUrl || 'https://flow.google.com/projects';
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
    await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    // Allow brief window for Google session cookies (OSID / PSIDTS / SIDCC) to rotate
    await page.waitForTimeout(3000);

    const finalUrl = page.url();
    const isRedirectedToLogin = isRedirectedToLoginUrl(finalUrl);

    const rawCookies = await context.cookies();
    const scoped = collectScopedCookies(rawCookies);

    if (scoped.pushCookies.length === 0) {
      const diag = await capturePageDiagnostics(page);
      const wasEnabled = disableAccountOnFailure(account);
      const msg = `未在 flow.google.com 或 .google.com 域名下获取到任何 Cookie${wasEnabled ? '，已自动关闭该账户续期开关' : ''}。`;
      account.lastStatus = 'error';
      account.lastMessage = msg;
      saveStore(store);

      addLog({
        level: 'error',
        category: 'renewal',
        source,
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: '采集 Cookie 为空',
        message: msg,
        durationMs: Date.now() - start,
        cookieCount: 0,
        details: {
          profileId: account.profileId,
          proxy: proxyDisplay || '直连',
          finalUrl: diag.finalUrl,
          pageTitle: diag.pageTitle,
          screenshotFile: diag.screenshotFile,
          autoDisabled: wasEnabled,
          hasAccountsSession: scoped.hasAccountsSession,
          seededCount: seedResult.seededCount,
          seedFailedDetails: seedResult.failedDetails,
        },
      });
      return { ok: false, message: msg, httpStatus: null };
    }

    const completeness = validateFlowCookieCompleteness(scoped.pushCookies);

    // Never overwrite locally saved cookies or push when redirected to login or critical cookies are missing.
    if (isRedirectedToLogin || !completeness.valid) {
      const diag = await capturePageDiagnostics(page);
      const durationMs = Date.now() - start;
      const wasEnabled = disableAccountOnFailure(account);
      const reasonText = isRedirectedToLogin
        ? '访问时被重定向至 Google 登录/验证页，Profile 登录态可能已失效'
        : `采集到的 Cookie 不完整，缺少${completeness.missingReasons.join('、')}`;
      const msg = `${reasonText}；已保留原有本地 Cookie、跳过推送${wasEnabled ? '并自动关闭该账户续期开关' : ''}。`;
      account.lastStatus = 'warning';
      account.lastMessage = msg;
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
        cookieCount: scoped.pushCookies.length,
        details: {
          profileId: account.profileId,
          proxy: proxyDisplay || '直连',
          finalUrl: diag.finalUrl,
          pageTitle: diag.pageTitle,
          screenshotFile: diag.screenshotFile,
          preservedLocalCookies: true,
          autoDisabled: wasEnabled,
          hasAccountsSession: scoped.hasAccountsSession,
          profileDomains: scoped.profileDomains,
          collectedDomains: scoped.collectedDomains,
          collectedNames: scoped.collectedNames,
          missingReasons: completeness.missingReasons,
          presentFlowCookies: completeness.presentFlowCookies,
          presentAccountCookies: completeness.presentAccountCookies,
          seededCount: seedResult.seededCount,
          seedFailedDetails: seedResult.failedDetails,
        },
      });
      return { ok: false, message: msg, httpStatus: null };
    }

    // Strictly push flow.google.com + .google.com cookies only (keeping accounts.google.com inside Profile).
    const jsonString = JSON.stringify(scoped.pushCookies);
    const expiresAt = calculateEarliestExpiry(scoped.pushCookies);

    // Push first before replacing local stored cookies so failed remote validation (e.g. 401 rpc=nzlxg) never ruins local backup.
    const pushResult = await pushAccountToken(account, store.settings, jsonString);
    const durationMs = Date.now() - start;

    if (pushResult.ok) {
      account.googleCookies = jsonString;
      account.cookieCount = scoped.pushCookies.length;
      account.expiresAt = expiresAt;
      account.needsCookieSeed = false;
      account.lastRenewedAt = new Date().toISOString();
      account.lastStatus = 'success';
      account.lastMessage = `续期并推送成功（${scoped.pushCookies.length} 项 Cookie，HTTP ${pushResult.httpStatus}）`;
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
        cookieCount: scoped.pushCookies.length,
        expiresAt,
        details: {
          profileId: account.profileId,
          proxy: proxyDisplay || '直连',
          targetUrl,
          finalUrl,
          endpointUrl: pushResult.endpointUrl,
          protocolMode: account.protocolMode,
          hasAccountsSession: scoped.hasAccountsSession,
          collectedDomains: scoped.collectedDomains,
          collectedNames: scoped.collectedNames,
          seededCount: seedResult.seededCount,
          responsePreview: pushResult.responsePreview,
        },
      });
      return { ok: true, message: account.lastMessage, httpStatus: pushResult.httpStatus };
    } else {
      const diag = await capturePageDiagnostics(page);
      const wasEnabled = disableAccountOnFailure(account);
      const errMsg = pushResult.errorMessage || '推送 update-token 接口失败。';
      account.lastStatus = 'error';
      account.lastMessage = `Cookie 已采集（${scoped.pushCookies.length} 项），推送失败：${errMsg}${wasEnabled ? '；已自动关闭该账户续期开关' : ''}`;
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
        cookieCount: scoped.pushCookies.length,
        expiresAt,
        details: {
          profileId: account.profileId,
          proxy: proxyDisplay || '直连',
          targetUrl,
          finalUrl: diag.finalUrl,
          pageTitle: diag.pageTitle,
          screenshotFile: diag.screenshotFile,
          endpointUrl: pushResult.endpointUrl,
          autoDisabled: wasEnabled,
          preservedLocalCookies: true,
          hasAccountsSession: scoped.hasAccountsSession,
          profileDomains: scoped.profileDomains,
          collectedDomains: scoped.collectedDomains,
          collectedNames: scoped.collectedNames,
          seededCount: seedResult.seededCount,
          seedFailedDetails: seedResult.failedDetails,
          responsePreview: pushResult.responsePreview,
        },
      });
      return { ok: false, message: account.lastMessage, httpStatus: pushResult.httpStatus };
    }
  } catch (err) {
    const diag = await capturePageDiagnostics(activePage);
    const durationMs = Date.now() - start;
    const wasEnabled = disableAccountOnFailure(account);
    const rawMsg = err instanceof Error ? err.message : String(err);
    const msg = `${rawMsg}${wasEnabled ? '（已自动关闭该账户续期开关）' : ''}`;
    account.lastStatus = 'error';
    account.lastMessage = msg;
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
      details: {
        profileId: account.profileId,
        proxy: proxyDisplay || '直连',
        finalUrl: diag.finalUrl,
        pageTitle: diag.pageTitle,
        screenshotFile: diag.screenshotFile,
        autoDisabled: wasEnabled,
      },
    });
    return { ok: false, message: msg, httpStatus: null };
  } finally {
    if (context) {
      await context.close().catch(() => {});
      cleanupProfileCache(account.profileId);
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

  if (activeLogin) {
    return {
      started: false,
      message: `账户 ${activeLogin.session.loginAccount} 正在进行交互式登录，请先完成或关闭登录浏览器。`,
    };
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
      message: `串行续期完成：共 ${targets.length} 个账户，成功 ${succeeded} 个，失败 ${failed} 个。`,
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

// --- Interactive VNC / Headed Browser Login Session ---

export async function startInteractiveLogin(accountId: string): Promise<{
  ok: boolean;
  message: string;
  session?: ActiveLoginSession;
}> {
  if (runnerState.isRunning) {
    return { ok: false, message: '串行续期队列正在执行，请等待结束后再打开登录浏览器。' };
  }
  if (activeLogin) {
    return {
      ok: false,
      message: `账户 ${activeLogin.session.loginAccount} 的登录窗口已在运行，请先完成或关闭。`,
    };
  }

  const store = loadStore();
  const account = store.accounts.find((a) => a.id === accountId);
  if (!account) {
    return { ok: false, message: '账户不存在。' };
  }

  const availability = await checkPlaywrightAvailability();
  if (!availability.installed) {
    return { ok: false, message: availability.message };
  }

  try {
    const { path: profileDir } = ensureProfileDirectory(account.profileId);
    const pw = await import('playwright');
    const proxy = toPlaywrightProxy(account.proxyUrl);

    const context = await pw.chromium.launchPersistentContext(profileDir, {
      headless: false,
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
      proxy,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-blink-features=AutomationControlled',
        '--disk-cache-size=20971520',
        '--media-cache-size=10485760',
        '--disable-component-update',
        '--disable-crash-reporter',
        '--disable-breakpad',
        '--start-maximized',
      ],
    });

    const page = context.pages()[0] || (await context.newPage());
    const targetUrl = store.settings.targetUrl || 'https://flow.google.com/projects';
    void page.goto(targetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});

    const session: ActiveLoginSession = {
      accountId: account.id,
      loginAccount: account.loginAccount,
      profileId: account.profileId,
      startedAt: new Date().toISOString(),
      novncEnabled: process.env.ENABLE_NOVNC === 'true',
    };

    activeLogin = { session, context };
    syncLoginSessionState();

    context.on('close', () => {
      if (activeLogin && activeLogin.context === context) {
        activeLogin = null;
        syncLoginSessionState();
      }
    });

    addLog({
      level: 'info',
      category: 'account',
      source: 'manual',
      accountId: account.id,
      loginAccount: account.loginAccount,
      action: '打开交互式登录浏览器',
      message: `已为账户 ${account.loginAccount} 启动独立 Profile 浏览器，请通过 noVNC 或桌面完成 Google 与 Flow 登录。`,
      details: {
        profileId: account.profileId,
        proxy: maskProxyUrl(account.proxyUrl) || '直连',
        novncEnabled: session.novncEnabled,
      },
    });

    return { ok: true, message: '已打开登录浏览器，请完成登录后点击“完成登录并提取 Cookie”。', session };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `启动交互式浏览器失败：${msg}` };
  }
}

export async function finishInteractiveLogin(accountId: string): Promise<{
  ok: boolean;
  message: string;
  cookieCount?: number;
}> {
  if (!activeLogin || activeLogin.session.accountId !== accountId) {
    return { ok: false, message: '当前没有该账户正在运行的登录会话。' };
  }

  const handle = activeLogin;
  const store = loadStore();
  const account = store.accounts.find((a) => a.id === accountId);

  try {
    const rawCookies = await handle.context.cookies();
    const scoped = collectScopedCookies(rawCookies);
    const completeness = validateFlowCookieCompleteness(scoped.pushCookies);

    if (!completeness.valid) {
      return {
        ok: false,
        message: `尚未检测到完整 Flow 登录 Cookie（缺少${completeness.missingReasons.join('、')}），请确认已在浏览器登录并打开 Flow 项目页（浏览器窗口保持开启）。`,
      };
    }

    if (account) {
      const jsonString = JSON.stringify(scoped.pushCookies);
      const expiresAt = calculateEarliestExpiry(scoped.pushCookies);
      const now = new Date().toISOString();
      account.googleCookies = jsonString;
      account.cookieCount = scoped.pushCookies.length;
      account.expiresAt = expiresAt;
      account.needsCookieSeed = false;
      account.lastStatus = 'success';
      account.lastMessage = `交互式登录完成，已提取 ${scoped.pushCookies.length} 项 Cookie${scoped.hasAccountsSession ? '（含 accounts.google.com 会话）' : ''}`;
      account.updatedAt = now;
      saveStore(store);

      addLog({
        level: 'success',
        category: 'account',
        source: 'manual',
        accountId: account.id,
        loginAccount: account.loginAccount,
        action: '完成交互式登录',
        message: account.lastMessage,
        cookieCount: scoped.pushCookies.length,
        expiresAt,
        details: {
          profileId: account.profileId,
          hasAccountsSession: scoped.hasAccountsSession,
          collectedDomains: scoped.collectedDomains,
          collectedNames: scoped.collectedNames,
        },
      });
    }

    activeLogin = null;
    syncLoginSessionState();
    await handle.context.close().catch(() => {});
    cleanupProfileCache(handle.session.profileId);

    return {
      ok: true,
      message: `已保存 ${scoped.pushCookies.length} 项有效 Cookie 并关闭浏览器。`,
      cookieCount: scoped.pushCookies.length,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `提取 Cookie 失败：${msg}` };
  }
}

export async function stopInteractiveLogin(): Promise<{ ok: boolean; message: string }> {
  if (!activeLogin) {
    return { ok: true, message: '当前没有运行中的登录浏览器。' };
  }
  const handle = activeLogin;
  activeLogin = null;
  syncLoginSessionState();
  await handle.context.close().catch(() => {});
  cleanupProfileCache(handle.session.profileId);
  addLog({
    level: 'info',
    category: 'account',
    source: 'manual',
    accountId: handle.session.accountId,
    loginAccount: handle.session.loginAccount,
    action: '关闭登录浏览器',
    message: `已手动关闭账户 ${handle.session.loginAccount} 的交互式登录浏览器。`,
  });
  return { ok: true, message: '已关闭登录浏览器。' };
}

export function stopScheduler() {
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}
