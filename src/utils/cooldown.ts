/**
 * Persistent Cooldown Manager
 * Tracks countdown timers in localStorage based on real wall-clock timestamps
 * so that navigating back, unmounting modals, or page switches cannot bypass rate limits.
 */

export const CooldownStorage = {
  get(key: string): number {
    try {
      const stored = localStorage.getItem(`fs_cd_${key}`);
      if (!stored) return 0;
      const targetTime = Number(stored);
      if (isNaN(targetTime)) return 0;
      const remaining = Math.ceil((targetTime - Date.now()) / 1000);
      return remaining > 0 ? remaining : 0;
    } catch {
      return 0;
    }
  },

  getMax(keys: (string | undefined | null)[]): number {
    let max = 0;
    for (const k of keys) {
      if (!k) continue;
      const val = this.get(k);
      if (val > max) max = val;
    }
    return max;
  },

  set(key: string, seconds = 60): number {
    try {
      const targetTime = Date.now() + seconds * 1000;
      localStorage.setItem(`fs_cd_${key}`, String(targetTime));
      return seconds;
    } catch {
      return seconds;
    }
  },

  setMultiple(keys: (string | undefined | null)[], seconds = 60): number {
    for (const k of keys) {
      if (k) this.set(k, seconds);
    }
    return seconds;
  },

  clear(key: string): void {
    try {
      localStorage.removeItem(`fs_cd_${key}`);
    } catch {}
  },

  clearMultiple(keys: (string | undefined | null)[]): void {
    for (const k of keys) {
      if (k) this.clear(k);
    }
  },

  // Anti-Spam: 7 failed attempts threshold & 15-minute cooldown (900 seconds)
  getFailedUsernameAttempts(identifier = 'global'): number {
    try {
      const val = localStorage.getItem(`fs_fail_user_${identifier}`);
      return val ? parseInt(val, 10) || 0 : 0;
    } catch {
      return 0;
    }
  },

  recordFailedUsernameAttempt(identifier = 'global'): number {
    try {
      const current = this.getFailedUsernameAttempts(identifier);
      const next = current + 1;
      localStorage.setItem(`fs_fail_user_${identifier}`, String(next));
      if (next >= 7) {
        // Enforce 15-minute cooldown (15 * 60 = 900 seconds)
        this.set(`anti_spam_${identifier}`, 15 * 60);
      }
      return next;
    } catch {
      return 1;
    }
  },

  resetFailedUsernameAttempts(identifier = 'global'): void {
    try {
      localStorage.removeItem(`fs_fail_user_${identifier}`);
      this.clear(`anti_spam_${identifier}`);
    } catch {}
  },

  isAntiSpamCooldownActive(identifier = 'global'): boolean {
    return this.get(`anti_spam_${identifier}`) > 0;
  },

  getAntiSpamCooldownRemaining(identifier = 'global'): number {
    return this.get(`anti_spam_${identifier}`);
  },
};

