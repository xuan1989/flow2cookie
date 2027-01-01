export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export function formatShortDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${m}-${d} ${hh}:${mm}`;
}

export function getExpiryInfo(iso: string | null | undefined): {
  label: string;
  subLabel: string;
  tone: 'normal' | 'warning' | 'danger' | 'muted';
} {
  if (!iso) {
    return { label: '未获取', subLabel: '导入 Cookie 后解析', tone: 'muted' };
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return { label: '无效时间', subLabel: '', tone: 'muted' };
  }
  const diffMs = date.getTime() - Date.now();
  const formatted = formatDateTime(iso);

  if (diffMs <= 0) {
    return { label: formatted, subLabel: '已过期', tone: 'danger' };
  }

  const diffHours = diffMs / (1000 * 60 * 60);
  const diffDays = diffHours / 24;

  if (diffHours < 24) {
    return { label: formatted, subLabel: `约 ${Math.max(1, Math.round(diffHours))} 小时后过期`, tone: 'warning' };
  }
  if (diffDays < 7) {
    return { label: formatted, subLabel: `约 ${Math.round(diffDays)} 天后过期`, tone: 'warning' };
  }
  return { label: formatted, subLabel: `剩余 ${Math.floor(diffDays)} 天`, tone: 'normal' };
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function tryFormatCookiesJson(raw: string): { formatted: string; error: string | null; count: number } {
  const trimmed = raw.trim();
  if (!trimmed) return { formatted: '', error: null, count: 0 };
  try {
    let parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed === 'string') {
      parsed = JSON.parse(parsed);
    }
    if (!Array.isArray(parsed)) {
      return { formatted: raw, error: '顶层结构必须是 JSON 数组 []', count: 0 };
    }
    return {
      formatted: JSON.stringify(parsed, null, 2),
      error: null,
      count: parsed.length,
    };
  } catch {
    return { formatted: raw, error: 'JSON 语法错误，请检查引号与逗号', count: 0 };
  }
}
