import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AccountRecord,
  AppStoreData,
  LogCategory,
  LogLevel,
  LogRecord,
  StoredSettings,
} from './types.ts';

const ROOT_DIR = process.cwd();
export const DATA_DIR = path.resolve(ROOT_DIR, process.env.DATA_DIR || './data');
export const PROFILES_DIR = path.resolve(ROOT_DIR, process.env.PROFILES_DIR || './profiles');
export const SCREENSHOTS_DIR = path.join(DATA_DIR, 'screenshots');
const STORE_FILE = path.join(DATA_DIR, 'store.json');
const MAX_LOGS = 2000;
const MAX_SCREENSHOTS = 30;
const PROFILE_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;
const SCREENSHOT_NAME_REGEX = /^shot_[a-zA-Z0-9_-]{8,64}\.png$/;

export const DEFAULT_TARGET_URL = 'https://flow.google.com/projects';

function createDefaultStore(): AppStoreData {
  const now = new Date().toISOString();
  return {
    version: 1,
    auth: {
      passwordHash: null,
      passwordSalt: null,
      sessionEpoch: 1,
      updatedAt: null,
    },
    settings: {
      intervalMinutes: 60,
      apiBaseUrl: '',
      apiToken: '',
      tokenHeaderMode: 'bearer',
      schedulerEnabled: true,
      targetUrl: DEFAULT_TARGET_URL,
      headless: process.env.HEADLESS !== 'false',
      timeoutSeconds: 60,
      updatedAt: now,
    },
    accounts: [],
    logs: [
      {
        id: crypto.randomUUID(),
        timestamp: now,
        level: 'info',
        category: 'system',
        source: 'system',
        accountId: null,
        loginAccount: null,
        action: '系统启动',
        message: 'FlowPool Cookie 自动续期服务已初始化，等待配置管理密码与目标接口。',
        durationMs: null,
        httpStatus: null,
        cookieCount: null,
        expiresAt: null,
        details: {
          dataDir: path.basename(DATA_DIR),
          profilesDir: path.basename(PROFILES_DIR),
        },
      },
    ],
  };
}

let cachedStore: AppStoreData | null = null;

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(PROFILES_DIR, { recursive: true });
  fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

export function loadStore(): AppStoreData {
  if (cachedStore) return cachedStore;
  ensureDirs();

  if (!fs.existsSync(STORE_FILE)) {
    const initial = createDefaultStore();
    saveStore(initial);
    cachedStore = initial;
    return initial;
  }

  try {
    const raw = fs.readFileSync(STORE_FILE, 'utf8');
    const parsed = JSON.parse(raw) as Partial<AppStoreData>;
    const defaults = createDefaultStore();
    cachedStore = {
      version: 1,
      auth: { ...defaults.auth, ...(parsed.auth || {}) },
      settings: { ...defaults.settings, ...(parsed.settings || {}) },
      accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
    };
    return cachedStore;
  } catch (err) {
    console.error('[store] Failed to read store.json, initializing fallback backup:', err);
    const backupFile = `${STORE_FILE}.corrupt.${Date.now()}`;
    try {
      fs.copyFileSync(STORE_FILE, backupFile);
    } catch {
      // Ignore backup errors
    }
    const fresh = createDefaultStore();
    saveStore(fresh);
    cachedStore = fresh;
    return fresh;
  }
}

export function saveStore(data: AppStoreData) {
  ensureDirs();
  cachedStore = data;
  const tmpFile = `${STORE_FILE}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpFile, STORE_FILE);
}

export function addLog(entry: {
  level: LogLevel;
  category: LogCategory;
  source: 'scheduler' | 'manual' | 'single' | 'system';
  accountId?: string | null;
  loginAccount?: string | null;
  action: string;
  message: string;
  durationMs?: number | null;
  httpStatus?: number | null;
  cookieCount?: number | null;
  expiresAt?: string | null;
  details?: Record<string, unknown> | null;
}): LogRecord {
  const store = loadStore();
  const record: LogRecord = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    level: entry.level,
    category: entry.category,
    source: entry.source,
    accountId: entry.accountId ?? null,
    loginAccount: entry.loginAccount ?? null,
    action: entry.action,
    message: entry.message,
    durationMs: entry.durationMs ?? null,
    httpStatus: entry.httpStatus ?? null,
    cookieCount: entry.cookieCount ?? null,
    expiresAt: entry.expiresAt ?? null,
    details: entry.details ?? null,
  };
  store.logs.unshift(record);
  if (store.logs.length > MAX_LOGS) {
    store.logs.length = MAX_LOGS;
  }
  saveStore(store);
  return record;
}

export function clearLogs(): number {
  const store = loadStore();
  const count = store.logs.length;
  store.logs = [];
  saveStore(store);
  addLog({
    level: 'info',
    category: 'system',
    source: 'manual',
    action: '清空日志',
    message: `已清空历史日志 ${count} 条。`,
  });
  return count;
}

export function updateSettings(patch: Partial<StoredSettings>): StoredSettings {
  const store = loadStore();
  store.settings = {
    ...store.settings,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  saveStore(store);
  return store.settings;
}

export function generateProfileId(loginAccount: string): string {
  const slug = loginAccount
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20) || 'acc';
  const suffix = crypto.randomBytes(6).toString('hex');
  return `profile_${slug}_${suffix}`;
}

export function resolveProfilePath(profileId: string): string {
  if (!PROFILE_ID_REGEX.test(profileId)) {
    throw new Error('非法的 Profile 目录标识。');
  }
  ensureDirs();
  const resolved = path.resolve(PROFILES_DIR, profileId);
  const baseWithSep = PROFILES_DIR.endsWith(path.sep) ? PROFILES_DIR : `${PROFILES_DIR}${path.sep}`;
  if (!resolved.startsWith(baseWithSep)) {
    throw new Error('Profile 目录路径越界。');
  }
  return resolved;
}

export function ensureProfileDirectory(profileId: string): { path: string; existed: boolean } {
  const dirPath = resolveProfilePath(profileId);
  const existed = fs.existsSync(dirPath);
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  return { path: dirPath, existed };
}

export function resetProfileDirectory(profileId: string): string {
  const dirPath = resolveProfilePath(profileId);
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  return dirPath;
}

const SAFE_PROFILE_CACHE_DIRS = [
  'ShaderCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'Crashpad',
  'BrowserMetrics',
  'component_crx_cache',
  'extensions_crx_cache',
  'optimization_guide_model_store',
  path.join('Default', 'Cache'),
  path.join('Default', 'Code Cache'),
  path.join('Default', 'GPUCache'),
  path.join('Default', 'DawnCache'),
  path.join('Default', 'DawnGraphiteCache'),
  path.join('Default', 'DawnWebGPUCache'),
  path.join('Default', 'Service Worker', 'CacheStorage'),
  path.join('Default', 'Service Worker', 'ScriptCache'),
  path.join('Default', 'blob_storage'),
];

/**
 * Remove only disposable Chromium cache directories while preserving all login/session state
 * (Cookies, Local Storage, IndexedDB, Preferences, Login Data, Local State).
 */
export function cleanupProfileCache(profileId: string): { removedCount: number } {
  try {
    const dirPath = resolveProfilePath(profileId);
    if (!fs.existsSync(dirPath)) {
      return { removedCount: 0 };
    }
    const profileBase = dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`;
    let removedCount = 0;

    for (const rel of SAFE_PROFILE_CACHE_DIRS) {
      const target = path.resolve(dirPath, rel);
      if (!target.startsWith(profileBase)) continue;
      if (!fs.existsSync(target)) continue;
      try {
        fs.rmSync(target, { recursive: true, force: true });
        removedCount += 1;
      } catch {
        // Skip locked or transient cache paths silently
      }
    }

    return { removedCount };
  } catch {
    return { removedCount: 0 };
  }
}

export function deleteProfileDirectory(profileId: string): boolean {
  try {
    const dirPath = resolveProfilePath(profileId);
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function getProfileStats(profileId: string): { exists: boolean; fileCount: number; sizeBytes: number } {
  try {
    const dirPath = resolveProfilePath(profileId);
    if (!fs.existsSync(dirPath)) {
      return { exists: false, fileCount: 0, sizeBytes: 0 };
    }
    let fileCount = 0;
    let sizeBytes = 0;
    const stack = [dirPath];
    while (stack.length > 0 && fileCount < 2000) {
      const current = stack.pop()!;
      const entries = fs.readdirSync(current, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          stack.push(full);
        } else if (entry.isFile()) {
          fileCount += 1;
          try {
            sizeBytes += fs.statSync(full).size;
          } catch {
            // Skip transient files
          }
        }
      }
    }
    return { exists: true, fileCount, sizeBytes };
  } catch {
    return { exists: false, fileCount: 0, sizeBytes: 0 };
  }
}

export function saveDiagnosticScreenshot(buffer: Buffer): string | null {
  try {
    ensureDirs();
    const id = crypto.randomBytes(6).toString('hex');
    const filename = `shot_${Date.now()}_${id}.png`;
    const filePath = resolveScreenshotPath(filename);
    fs.writeFileSync(filePath, buffer, { mode: 0o600 });

    // Rolling cleanup to prevent disk growth
    const entries = fs
      .readdirSync(SCREENSHOTS_DIR)
      .filter((name) => SCREENSHOT_NAME_REGEX.test(name))
      .map((name) => ({
        name,
        mtimeMs: fs.statSync(path.join(SCREENSHOTS_DIR, name)).mtimeMs,
      }))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);

    for (const stale of entries.slice(MAX_SCREENSHOTS)) {
      try {
        fs.unlinkSync(path.join(SCREENSHOTS_DIR, stale.name));
      } catch {
        // Ignore cleanup errors
      }
    }

    return filename;
  } catch {
    return null;
  }
}

export function resolveScreenshotPath(filename: string): string {
  if (!SCREENSHOT_NAME_REGEX.test(filename)) {
    throw new Error('非法的截图文件名。');
  }
  ensureDirs();
  const resolved = path.resolve(SCREENSHOTS_DIR, filename);
  const baseWithSep = SCREENSHOTS_DIR.endsWith(path.sep)
    ? SCREENSHOTS_DIR
    : `${SCREENSHOTS_DIR}${path.sep}`;
  if (!resolved.startsWith(baseWithSep)) {
    throw new Error('截图路径越界。');
  }
  return resolved;
}

export function findAccountById(id: string): AccountRecord | undefined {
  return loadStore().accounts.find((a) => a.id === id);
}
