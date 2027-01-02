const ALLOWED_PROXY_PROTOCOLS = new Set(['http:', 'https:', 'socks5:']);

export function validateProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('代理地址格式无效，请使用 http://、https:// 或 socks5://host:port。');
  }

  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('代理协议仅支持 http://、https:// 或 socks5://。');
  }

  if (!parsed.hostname) {
    throw new Error('代理地址缺少主机名。');
  }

  const hostLower = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (hostLower === '169.254.169.254' || hostLower === 'metadata.google.internal') {
    throw new Error('禁止使用云元数据地址作为代理。');
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('代理端口号无效（应为 1～65535）。');
    }
  }

  return trimmed;
}

export function maskProxyUrl(raw: string | undefined): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const hasAuth = Boolean(parsed.username || parsed.password);
    const authPart = hasAuth ? '***@' : '';
    const portPart = parsed.port ? `:${parsed.port}` : '';
    return `${parsed.protocol}//${authPart}${parsed.hostname}${portPart}`;
  } catch {
    return '已配置（格式异常）';
  }
}

export function toPlaywrightProxy(
  raw: string | undefined
): { server: string; username?: string; password?: string } | undefined {
  const trimmed = (raw || '').trim();
  if (!trimmed) return undefined;

  const parsed = new URL(trimmed);
  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    throw new Error('代理协议仅支持 http://、https:// 或 socks5://。');
  }

  const portPart = parsed.port ? `:${parsed.port}` : '';
  const server = `${parsed.protocol}//${parsed.hostname}${portPart}`;
  const result: { server: string; username?: string; password?: string } = { server };

  if (parsed.username) {
    result.username = decodeURIComponent(parsed.username);
  }
  if (parsed.password) {
    result.password = decodeURIComponent(parsed.password);
  }

  return result;
}
