import type { CookieSameSite, ExtensionCookie } from './types.ts';

const VALID_SAME_SITES = new Set<CookieSameSite>([
  'unspecified',
  'no_restriction',
  'lax',
  'strict',
]);

// Key cookies used to evaluate Flow / Google session expiration realistically.
const KEY_COOKIE_NAMES = new Set([
  'OSID',
  '__Secure-OSID',
  'SID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  '__Secure-1PSIDTS',
  '__Secure-3PSIDTS',
  '__Secure-1PSIDRTS',
  '__Secure-3PSIDRTS',
  'SIDCC',
  '__Secure-1PSIDCC',
  '__Secure-3PSIDCC',
]);

function normalizeSameSite(raw: unknown): CookieSameSite {
  if (typeof raw !== 'string') return 'unspecified';
  const lower = raw.trim().toLowerCase();
  if (lower === 'strict') return 'strict';
  if (lower === 'lax') return 'lax';
  if (lower === 'none' || lower === 'no_restriction') return 'no_restriction';
  if (VALID_SAME_SITES.has(lower as CookieSameSite)) return lower as CookieSameSite;
  return 'unspecified';
}

// Push payload MUST stay strictly scoped to flow.google.com and .google.com (no ogs.google.com / accounts.google.com noise)
export function isPushRelevantDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase();
  return (
    clean === 'flow.google.com' ||
    clean === '.flow.google.com' ||
    clean === '.google.com' ||
    clean === 'google.com'
  );
}

// Profile keep-alive check includes accounts.google.com and Google subdomains
export function isProfileRelevantDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase();
  return (
    isPushRelevantDomain(clean) ||
    clean === 'accounts.google.com' ||
    clean === '.accounts.google.com' ||
    clean.endsWith('.google.com')
  );
}

// Backwards-compatible alias for push-scoped domain check
export function isFlowRelevantDomain(domain: string): boolean {
  return isPushRelevantDomain(domain);
}

const ACCOUNTS_SESSION_NAMES = new Set(['LSID', '__Host-1PLSID', '__Host-3PLSID', 'ACCOUNT_CHOOSER']);

export function hasAccountsSessionCookie(cookies: ExtensionCookie[]): boolean {
  return cookies.some((c) => {
    const domain = c.domain.trim().toLowerCase();
    return (
      ACCOUNTS_SESSION_NAMES.has(c.name) &&
      (domain === 'accounts.google.com' || domain === '.accounts.google.com') &&
      Boolean(c.value)
    );
  });
}

export function dedupeCookies(cookies: ExtensionCookie[]): ExtensionCookie[] {
  const map = new Map<string, ExtensionCookie>();
  for (const c of cookies) {
    const key = `${c.domain.trim().toLowerCase()}|${c.path || '/'}|${c.name}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, c);
      continue;
    }
    const existingExp = existing.expirationDate ?? 0;
    const nextExp = c.expirationDate ?? 0;
    if (nextExp >= existingExp) {
      map.set(key, c);
    }
  }
  return Array.from(map.values());
}

export function normalizeCookieObject(raw: unknown): ExtensionCookie | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const value = typeof obj.value === 'string' ? obj.value : '';
  const domain = typeof obj.domain === 'string' ? obj.domain.trim() : '';
  if (!name || !domain) return null;

  const path = typeof obj.path === 'string' && obj.path.trim() ? obj.path.trim() : '/';
  const secure = Boolean(obj.secure);
  const httpOnly = Boolean(obj.httpOnly);
  const hostOnly = typeof obj.hostOnly === 'boolean' ? obj.hostOnly : !domain.startsWith('.');

  let expirationDate: number | undefined;
  if (typeof obj.expirationDate === 'number' && Number.isFinite(obj.expirationDate) && obj.expirationDate > 0) {
    expirationDate = obj.expirationDate;
  } else if (typeof obj.expires === 'number' && Number.isFinite(obj.expires) && obj.expires > 0) {
    expirationDate = obj.expires;
  }

  const session = typeof obj.session === 'boolean' ? obj.session : expirationDate === undefined;

  const cookie: ExtensionCookie = {
    name,
    value,
    domain,
    path,
    secure,
    httpOnly,
    hostOnly,
    session,
    sameSite: normalizeSameSite(obj.sameSite),
  };

  if (!session && expirationDate !== undefined) {
    cookie.expirationDate = expirationDate;
  }

  return cookie;
}

export interface ParsedCookiesResult {
  cookies: ExtensionCookie[];
  jsonString: string;
  cookieCount: number;
  expiresAt: string | null;
  hasFlowOsid: boolean;
  keyNames: string[];
}

export function parseAndNormalizeCookies(input: string | unknown[]): ParsedCookiesResult {
  let rawArray: unknown[];

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) {
      return {
        cookies: [],
        jsonString: '[]',
        cookieCount: 0,
        expiresAt: null,
        hasFlowOsid: false,
        keyNames: [],
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('Cookie 必须是合法的 JSON 数组字符串。');
    }

    if (typeof parsed === 'string') {
      try {
        parsed = JSON.parse(parsed);
      } catch {
        throw new Error('Cookie JSON 字符串无法解析为数组。');
      }
    }

    if (!Array.isArray(parsed)) {
      throw new Error('Cookie JSON 顶层结构必须是数组。');
    }
    rawArray = parsed;
  } else if (Array.isArray(input)) {
    rawArray = input;
  } else {
    throw new Error('Cookie 格式无效，请粘贴 JSON 数组。');
  }

  const cookies: ExtensionCookie[] = [];
  for (const item of rawArray) {
    const normalized = normalizeCookieObject(item);
    if (normalized) {
      cookies.push(normalized);
    }
  }

  if (rawArray.length > 0 && cookies.length === 0) {
    throw new Error('未识别到有效的 Cookie 条目（至少需包含 name 和 domain）。');
  }

  const expiresAt = calculateEarliestExpiry(cookies);
  const keyNames = cookies
    .map((c) => c.name)
    .filter((name) => KEY_COOKIE_NAMES.has(name));
  const hasFlowOsid = cookies.some(
    (c) =>
      (c.name === 'OSID' || c.name === '__Secure-OSID') &&
      c.domain.toLowerCase().includes('flow.google.com')
  );

  return {
    cookies,
    jsonString: JSON.stringify(cookies),
    cookieCount: cookies.length,
    expiresAt,
    hasFlowOsid,
    keyNames: Array.from(new Set(keyNames)),
  };
}

export function calculateEarliestExpiry(cookies: ExtensionCookie[]): string | null {
  if (!cookies.length) return null;

  // Prefer key session rotation cookies with positive expirationDate
  const keyExpiries = cookies
    .filter((c) => KEY_COOKIE_NAMES.has(c.name) && typeof c.expirationDate === 'number' && c.expirationDate > 0)
    .map((c) => c.expirationDate as number);

  const fallbackExpiries = cookies
    .filter((c) => typeof c.expirationDate === 'number' && c.expirationDate > 0)
    .map((c) => c.expirationDate as number);

  const pool = keyExpiries.length > 0 ? keyExpiries : fallbackExpiries;
  if (pool.length === 0) return null;

  const earliestSeconds = Math.min(...pool);
  const ms = earliestSeconds > 1e12 ? earliestSeconds : earliestSeconds * 1000;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

const FLOW_SESSION_COOKIE_NAMES = new Set(['OSID', '__Secure-OSID']);
const GOOGLE_ACCOUNT_COOKIE_NAMES = ['SID', 'HSID', 'SSID', 'APISID', 'SAPISID'];

export interface CookieCompletenessResult {
  valid: boolean;
  hasFlowOsid: boolean;
  hasGoogleAccountCookie: boolean;
  presentFlowCookies: string[];
  presentAccountCookies: string[];
  missingReasons: string[];
}

export function validateFlowCookieCompleteness(cookies: ExtensionCookie[]): CookieCompletenessResult {
  const presentFlowCookies = Array.from(
    new Set(
      cookies
        .filter((c) => {
          const domain = c.domain.trim().toLowerCase();
          return (
            FLOW_SESSION_COOKIE_NAMES.has(c.name) &&
            (domain === 'flow.google.com' || domain === '.flow.google.com') &&
            Boolean(c.value)
          );
        })
        .map((c) => c.name)
    )
  );

  const presentAccountCookies = Array.from(
    new Set(
      cookies
        .filter((c) => {
          const domain = c.domain.trim().toLowerCase();
          return (
            GOOGLE_ACCOUNT_COOKIE_NAMES.includes(c.name) &&
            (domain === '.google.com' || domain === 'google.com') &&
            Boolean(c.value)
          );
        })
        .map((c) => c.name)
    )
  );

  const hasFlowOsid = presentFlowCookies.length > 0;
  const hasGoogleAccountCookie = presentAccountCookies.length > 0;
  const missingReasons: string[] = [];

  if (!hasFlowOsid) {
    missingReasons.push('flow.google.com 会话 Cookie（OSID 或 __Secure-OSID）');
  }
  if (!hasGoogleAccountCookie) {
    missingReasons.push('.google.com 账号 Cookie（SID/HSID/SSID/APISID/SAPISID）');
  }

  return {
    valid: hasFlowOsid && hasGoogleAccountCookie,
    hasFlowOsid,
    hasGoogleAccountCookie,
    presentFlowCookies,
    presentAccountCookies,
    missingReasons,
  };
}

export function playwrightCookieToExtension(raw: {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: number;
  sameSite: string;
}): ExtensionCookie | null {
  return normalizeCookieObject({
    name: raw.name,
    value: raw.value,
    domain: raw.domain,
    path: raw.path,
    secure: raw.secure,
    httpOnly: raw.httpOnly,
    hostOnly: !raw.domain.startsWith('.'),
    session: raw.expires === -1,
    expirationDate: raw.expires > 0 ? raw.expires : undefined,
    sameSite: raw.sameSite,
  });
}

export type PlaywrightCookieInput =
  | {
      name: string;
      value: string;
      url: string;
      expires: number;
      httpOnly: boolean;
      secure: boolean;
      sameSite: 'Strict' | 'Lax' | 'None';
    }
  | {
      name: string;
      value: string;
      domain: string;
      path: string;
      expires: number;
      httpOnly: boolean;
      secure: boolean;
      sameSite: 'Strict' | 'Lax' | 'None';
    };

export function toPlaywrightCookies(cookies: ExtensionCookie[]): PlaywrightCookieInput[] {
  const nowSec = Math.floor(Date.now() / 1000);
  const results: PlaywrightCookieInput[] = [];

  for (const c of cookies) {
    const name = c.name.trim();
    const domain = c.domain.trim();
    if (!name || !domain) continue;

    let sameSite: 'Strict' | 'Lax' | 'None' = 'Lax';
    if (c.sameSite === 'strict') sameSite = 'Strict';
    else if (c.sameSite === 'no_restriction') sameSite = 'None';
    else if (c.sameSite === 'lax') sameSite = 'Lax';

    let expires = -1;
    if (!c.session && typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate) && c.expirationDate > 0) {
      expires = c.expirationDate > 1e12 ? Math.floor(c.expirationDate / 1000) : Math.floor(c.expirationDate);
      // Skip cookies that are already expired so Chromium doesn't silently reject/drop them
      if (expires <= nowSec) continue;
    }

    const isHostPrefix = name.startsWith('__Host-');
    const requiresSecure = isHostPrefix || sameSite === 'None' || name.startsWith('__Secure-');
    const secure = Boolean(c.secure || requiresSecure);
    const cookiePath = isHostPrefix ? '/' : c.path && c.path.startsWith('/') ? c.path : '/';

    // Use Playwright's `url` syntax for __Host- and hostOnly cookies (e.g. OSID on flow.google.com, __Host-1PLSID on accounts.google.com)
    // so Chromium keeps strict host-only semantics and accepts __Host- prefixed cookies reliably.
    if (isHostPrefix || (c.hostOnly && !domain.startsWith('.'))) {
      const cleanHost = domain.replace(/^\.+/, '');
      if (!cleanHost) continue;
      const protocol = secure ? 'https' : 'http';
      results.push({
        name,
        value: c.value,
        url: `${protocol}://${cleanHost}${cookiePath}`,
        expires,
        httpOnly: Boolean(c.httpOnly),
        secure,
        sameSite,
      });
    } else {
      results.push({
        name,
        value: c.value,
        domain,
        path: cookiePath,
        expires,
        httpOnly: Boolean(c.httpOnly),
        secure,
        sameSite,
      });
    }
  }

  return results;
}

export function summarizeCookies(rawJson: string): {
  cookieCount: number;
  hasFlowOsid: boolean;
  domains: string[];
  keyCookieNames: string[];
  previewText: string;
} {
  try {
    const parsed = parseAndNormalizeCookies(rawJson);
    const domains = Array.from(new Set(parsed.cookies.map((c) => c.domain)));
    const previewNames = parsed.cookies.slice(0, 4).map((c) => c.name);
    const previewText =
      parsed.cookieCount === 0
        ? '未配置 Cookie'
        : `${previewNames.join(', ')}${parsed.cookieCount > 4 ? ` 等 ${parsed.cookieCount} 项` : ''}`;
    return {
      cookieCount: parsed.cookieCount,
      hasFlowOsid: parsed.hasFlowOsid,
      domains,
      keyCookieNames: parsed.keyNames,
      previewText,
    };
  } catch {
    return {
      cookieCount: 0,
      hasFlowOsid: false,
      domains: [],
      keyCookieNames: [],
      previewText: 'Cookie JSON 解析异常',
    };
  }
}
