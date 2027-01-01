import net from 'node:net';
import type { AccountRecord, StoredSettings, UpdateTokenPayload } from './types.ts';
import { sanitizeText } from './crypto.ts';

const UPDATE_TOKEN_PATH = '/api/plugin/update-token';

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower === '0.0.0.0' || lower === '::1') {
    return true;
  }

  // Always block cloud metadata endpoints
  if (lower === '169.254.169.254' || lower === 'metadata.google.internal') {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const octets = lower.split('.').map(Number);
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  } else if (ipVersion === 6) {
    if (lower === '::1' || lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
  }
  return false;
}

function isMetadataHost(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === '169.254.169.254' ||
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog' ||
    lower.startsWith('169.254.')
  );
}

export function buildUpdateTokenUrl(apiBaseUrl: string): string {
  const raw = apiBaseUrl.trim();
  if (!raw) {
    throw new Error('请先在“系统设置”中配置接口地址。');
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('接口地址格式无效，请填写完整 URL（例如 https://domain.example.com）。');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('接口地址仅支持 http:// 或 https:// 协议。');
  }

  if (parsed.username || parsed.password) {
    throw new Error('接口地址中不允许包含用户名或密码。');
  }

  if (isMetadataHost(parsed.hostname)) {
    throw new Error('出于安全限制，禁止访问云元数据或链路本地地址。');
  }

  const allowPrivate = process.env.ALLOW_PRIVATE_API_URL === 'true';
  if (!allowPrivate && isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(
      '当前环境禁止请求本机或内网地址；如需在 Docker 内网调用，请设置环境变量 ALLOW_PRIVATE_API_URL=true。'
    );
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (normalizedPath.endsWith(UPDATE_TOKEN_PATH)) {
    parsed.pathname = normalizedPath;
  } else {
    parsed.pathname = `${normalizedPath}${UPDATE_TOKEN_PATH}`;
  }
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function buildUpdateTokenPayload(account: AccountRecord): UpdateTokenPayload {
  return {
    google_cookies: account.googleCookies || '[]',
    protocol_mode: account.protocolMode || 'protocol',
    login_account: account.loginAccount,
  };
}

export interface PushTokenResult {
  ok: boolean;
  endpointUrl: string;
  httpStatus: number | null;
  durationMs: number;
  responsePreview: string;
  errorMessage?: string;
}

export async function pushAccountToken(
  account: AccountRecord,
  settings: StoredSettings,
  cookiesJsonOverride?: string
): Promise<PushTokenResult> {
  const start = Date.now();
  let endpointUrl = '';

  try {
    endpointUrl = buildUpdateTokenUrl(settings.apiBaseUrl);
  } catch (err) {
    return {
      ok: false,
      endpointUrl: settings.apiBaseUrl || '',
      httpStatus: null,
      durationMs: Date.now() - start,
      responsePreview: '',
      errorMessage: err instanceof Error ? err.message : '接口地址校验失败。',
    };
  }

  const payload: UpdateTokenPayload = {
    google_cookies: cookiesJsonOverride ?? account.googleCookies ?? '[]',
    protocol_mode: account.protocolMode || 'protocol',
    login_account: account.loginAccount,
  };

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'FlowPool-Cookie-Renewer/1.0',
  };

  const token = settings.apiToken?.trim();
  if (token) {
    if (settings.tokenHeaderMode === 'bearer' || settings.tokenHeaderMode === 'both') {
      headers['Authorization'] = `Bearer ${token}`;
    }
    if (settings.tokenHeaderMode === 'x-api-token' || settings.tokenHeaderMode === 'both') {
      headers['X-API-Token'] = token;
    }
  }

  try {
    const response = await fetch(endpointUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    });

    const rawText = await response.text().catch(() => '');
    const preview = sanitizeText(rawText, 400);

    if (!response.ok) {
      return {
        ok: false,
        endpointUrl,
        httpStatus: response.status,
        durationMs: Date.now() - start,
        responsePreview: preview,
        errorMessage: `接口返回 HTTP ${response.status}${preview ? `：${preview}` : ''}`,
      };
    }

    return {
      ok: true,
      endpointUrl,
      httpStatus: response.status,
      durationMs: Date.now() - start,
      responsePreview: preview || 'OK',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      endpointUrl,
      httpStatus: null,
      durationMs: Date.now() - start,
      responsePreview: '',
      errorMessage: `请求接口失败：${sanitizeText(msg, 300)}`,
    };
  }
}
