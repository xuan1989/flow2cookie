export type CookieSameSite = 'unspecified' | 'no_restriction' | 'lax' | 'strict';

export interface ExtensionCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  hostOnly: boolean;
  session: boolean;
  expirationDate?: number;
  sameSite: CookieSameSite;
}

export type RenewalStatus = 'idle' | 'running' | 'success' | 'warning' | 'error';

export interface AccountRecord {
  id: string;
  loginAccount: string;
  protocolMode: string;
  profileId: string;
  proxyUrl?: string;
  needsCookieSeed?: boolean;
  googleCookies: string; // JSON stringified array of ExtensionCookie (push-scoped: flow.google.com + .google.com)
  cookieCount: number;
  enabled: boolean;
  expiresAt: string | null; // ISO string of earliest key cookie or nearest expiration
  lastRenewedAt: string | null;
  lastStatus: RenewalStatus;
  lastMessage: string;
  createdAt: string;
  updatedAt: string;
}

export type LogLevel = 'info' | 'success' | 'warning' | 'error';
export type LogCategory = 'renewal' | 'account' | 'settings' | 'auth' | 'system';

export interface LogRecord {
  id: string;
  timestamp: string;
  level: LogLevel;
  category: LogCategory;
  source: 'scheduler' | 'manual' | 'single' | 'system';
  accountId: string | null;
  loginAccount: string | null;
  action: string;
  message: string;
  durationMs: number | null;
  httpStatus: number | null;
  cookieCount: number | null;
  expiresAt: string | null;
  details: Record<string, unknown> | null;
}

export interface StoredSettings {
  intervalMinutes: number;
  apiBaseUrl: string;
  apiToken: string;
  tokenHeaderMode: 'bearer' | 'x-api-token' | 'both';
  schedulerEnabled: boolean;
  targetUrl: string;
  headless: boolean;
  timeoutSeconds: number;
  updatedAt: string;
}

export interface StoredAuth {
  passwordHash: string | null;
  passwordSalt: string | null;
  sessionEpoch: number;
  updatedAt: string | null;
}

export interface AppStoreData {
  version: number;
  auth: StoredAuth;
  settings: StoredSettings;
  accounts: AccountRecord[];
  logs: LogRecord[];
}

export interface ActiveLoginSession {
  accountId: string;
  loginAccount: string;
  profileId: string;
  startedAt: string;
  novncEnabled: boolean;
}

export interface RunnerState {
  isRunning: boolean;
  currentAccountId: string | null;
  currentLoginAccount: string | null;
  queueTotal: number;
  queueCompleted: number;
  lastRunStartedAt: string | null;
  lastRunFinishedAt: string | null;
  nextScheduledAt: string | null;
  playwrightInstalled: boolean;
  playwrightExecutablePath: string | null;
  playwrightCheckMessage: string;
  loginSession: ActiveLoginSession | null;
}

export interface UpdateTokenPayload {
  google_cookies: string;
  protocol_mode: string;
  login_account: string;
}
