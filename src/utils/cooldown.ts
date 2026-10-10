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

  set(key: string, seconds = 60): number {
    try {
      const targetTime = Date.now() + seconds * 1000;
      localStorage.setItem(`fs_cd_${key}`, String(targetTime));
      return seconds;
    } catch {
      return seconds;
    }
  },

  clear(key: string): void {
    try {
      localStorage.removeItem(`fs_cd_${key}`);
    } catch {}
  },
};
