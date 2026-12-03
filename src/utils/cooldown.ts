const MEMORY_STORE = new Map<string, string>();

const CD_PREFIX = 'fs_cd_';
const FAIL_USER_PREFIX = 'fs_fail_user_';
const ANTI_SPAM_CD_PREFIX = 'fs_cd_anti_spam_';
const ANTI_SPAM_THRESHOLD = 7;
const ANTI_SPAM_DURATION_SECONDS = 15 * 60; // 15 minutes (900s)

function safeGetItem(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      return localStorage.getItem(key);
    }
  } catch {
    // Fallback to in-memory store when localStorage is unavailable
  }
  return MEMORY_STORE.get(key) ?? null;
}

function safeSetItem(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.setItem(key, value);
      return;
    }
  } catch {
    // Fallback to in-memory store
  }
  MEMORY_STORE.set(key, value);
}

function safeRemoveItem(key: string): void {
  try {
    if (typeof localStorage !== 'undefined' && localStorage) {
      localStorage.removeItem(key);
      return;
    }
  } catch {
    // Fallback to in-memory store
  }
  MEMORY_STORE.delete(key);
}

function normalizeScope(scope?: string): string {
  const clean = String(scope || 'global').trim();
  return clean || 'global';
}

export const CooldownStorage = {
  get(key: string): number {
    if (!key) return 0;
    const storageKey = `${CD_PREFIX}${key}`;
    const raw = safeGetItem(storageKey);
    if (!raw) return 0;
    const expiresAt = Number(raw);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      safeRemoveItem(storageKey);
      return 0;
    }
    return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  },

  set(key: string, seconds: number): void {
    if (!key) return;
    const storageKey = `${CD_PREFIX}${key}`;
    const sec = Number(seconds);
    if (!Number.isFinite(sec) || sec <= 0) {
      safeRemoveItem(storageKey);
      return;
    }
    const expiresAt = Date.now() + sec * 1000;
    safeSetItem(storageKey, String(expiresAt));
  },

  clear(key: string): void {
    if (!key) return;
    safeRemoveItem(`${CD_PREFIX}${key}`);
  },

  getFailedUsernameAttempts(scope: string = 'global'): number {
    const s = normalizeScope(scope);
    const raw = safeGetItem(`${FAIL_USER_PREFIX}${s}`);
    const parsed = Number(raw || '0');
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
  },

  recordFailedUsernameAttempt(scope: string = 'global'): number {
    const s = normalizeScope(scope);
    const nextCount = this.getFailedUsernameAttempts(s) + 1;
    safeSetItem(`${FAIL_USER_PREFIX}${s}`, String(nextCount));
    if (nextCount >= ANTI_SPAM_THRESHOLD) {
      const expiresAt = Date.now() + ANTI_SPAM_DURATION_SECONDS * 1000;
      safeSetItem(`${ANTI_SPAM_CD_PREFIX}${s}`, String(expiresAt));
    }
    return nextCount;
  },

  getAntiSpamCooldownRemaining(scope: string = 'global'): number {
    const s = normalizeScope(scope);
    const storageKey = `${ANTI_SPAM_CD_PREFIX}${s}`;
    const raw = safeGetItem(storageKey);
    if (!raw) return 0;
    const expiresAt = Number(raw);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
      safeRemoveItem(storageKey);
      return 0;
    }
    return Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  },

  isAntiSpamCooldownActive(scope: string = 'global'): boolean {
    return this.getAntiSpamCooldownRemaining(scope) > 0;
  },

  resetFailedUsernameAttempts(scope: string = 'global'): void {
    const s = normalizeScope(scope);
    safeRemoveItem(`${FAIL_USER_PREFIX}${s}`);
    safeRemoveItem(`${ANTI_SPAM_CD_PREFIX}${s}`);
  },
};
