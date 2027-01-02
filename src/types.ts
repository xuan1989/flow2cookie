export type NavSection = 'accounts' | 'logs' | 'settings';

export type RenewalStatus = 'idle' | 'running' | 'success' | 'warning' | 'error';
export type LogLevel = 'info' | 'success' | 'warning' | 'error';
export type LogCategory = 'renewal' | 'account' | 'settings' | 'auth' | 'system';

export interface AuthStatus {
  configured: boolean;
  passwordSource: 'env' | 'stored' | 'none';
  authenticated: boolean;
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

export interface AccountListItem {
  id: string;
  loginAccount: string;
  protocolMode: string;
  profileId: string;
  hasProxy: boolean;
  proxyDisplay: string;
  needsCookieSeed: boolean;
  cookieCount: number;
  hasCookies: boolean;
  hasFlowOsid: boolean;
  cookiePreview: string;
  cookieDomains: string[];
  keyCookieNames: string[];
  enabled: boolean;
  expiresAt: string | null;
  lastRenewedAt: string | null;
  lastStatus: RenewalStatus;
  lastMessage: string;
  createdAt: string;
  updatedAt: string;
  profileExists: boolean;
  profileFileCount: number;
  profileSizeBytes: number;
}

export interface AccountDetail extends AccountListItem {
  proxyUrl: string;
  googleCookies: string;
  updatePayload: {
    google_cookies: string;
    protocol_mode: string;
    login_account: string;
  };
}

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

export interface SettingsViewModel {
  intervalMinutes: number;
  apiBaseUrl: string;
  hasApiToken: boolean;
  apiTokenMask: string;
  tokenHeaderMode: 'bearer' | 'x-api-token' | 'both';
  schedulerEnabled: boolean;
  targetUrl: string;
  headless: boolean;
  timeoutSeconds: number;
  updatedAt: string;
  passwordSource: 'env' | 'stored' | 'none';
  allowPrivateApiUrl: boolean;
  dataDirName: string;
  profilesDirName: string;
}

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info';
  text: string;
}
