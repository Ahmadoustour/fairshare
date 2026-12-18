import React, { useState, useEffect } from 'react';
import { Lock, Fingerprint, AlertCircle } from 'lucide-react';
import { PatternLock } from './PatternLock';
import { PinKeypad } from './PinKeypad';
import { SecurityConfig } from '../services/storageService';
import { apiService } from '../services/apiService';
import { promptBiometricAuth, verifyLockSecret } from '../utils/biometrics';
import { Language } from '../utils/translations';

interface SecurityLockScreenProps {
  security: SecurityConfig;
  lang: Language;
  userId?: string;
  onUnlock: () => void;
  onResetSecurity: () => void;
}

interface LockThrottleState {
  failCount: number;
  lockedUntil: number;
  tampered?: boolean;
}

const MAX_OFFLINE_UNLOCK_ATTEMPTS = 10;
const inMemoryLockThrottle = new Map<string, LockThrottleState>();

const getLockStorageKey = (userId?: string) => `fairshare_lock_attempts_${userId || 'local'}`;

const LOCK_GUARD_SALT_KEY = 'fairshare_lock_guard_salt_v2';
const LOCK_IDB_NAME = 'fairshare_lock_keystore';
const LOCK_IDB_STORE = 'hmac_keys';
const LOCK_IDB_KEY_ID = 'lock_hmac_v1';
let inMemoryLockGuardSalt = '';
let cachedLockHmacKey: CryptoKey | null = null;
const pendingLockHmacKeys = new Set<string>();
const sessionSignedLockKeys = new Set<string>();

export function resetLockModuleStateForTest(): void {
  inMemoryLockThrottle.clear();
  pendingLockHmacKeys.clear();
  sessionSignedLockKeys.clear();
  inMemoryLockGuardSalt = '';
  cachedLockHmacKey = null;
}

function hasIndexedDbHmacSupport(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && Boolean(crypto.subtle);
}

async function getOrCreateLockHmacKey(): Promise<CryptoKey | null> {
  if (!hasIndexedDbHmacSupport()) return null;
  if (cachedLockHmacKey) return cachedLockHmacKey;
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(LOCK_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(LOCK_IDB_STORE)) {
          d.createObjectStore(LOCK_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
    try {
      const existing = await new Promise<CryptoKey | null>((resolve) => {
        const tx = db.transaction(LOCK_IDB_STORE, 'readonly');
        const req = tx.objectStore(LOCK_IDB_STORE).get(LOCK_IDB_KEY_ID);
        req.onsuccess = () => resolve((req.result?.key as CryptoKey) || null);
        req.onerror = () => resolve(null);
      });
      if (existing) {
        cachedLockHmacKey = existing;
        return existing;
      }
      const key = await crypto.subtle.generateKey(
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify']
      );
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(LOCK_IDB_STORE, 'readwrite');
        tx.objectStore(LOCK_IDB_STORE).put({ id: LOCK_IDB_KEY_ID, key });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      });
      cachedLockHmacKey = key;
      return key;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function computeLockHmacAsync(key: string, failCount: number, lockedUntil: number): Promise<string | null> {
  try {
    const hmacKey = await getOrCreateLockHmacKey();
    if (!hmacKey) return null;
    const sig = await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(`${key}|${failCount}|${lockedUntil}`));
    return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return null;
  }
}

const getLockGuardSalt = (): string => {
  if (inMemoryLockGuardSalt) return inMemoryLockGuardSalt;
  try {
    if (typeof localStorage !== 'undefined') {
      const existing = localStorage.getItem(LOCK_GUARD_SALT_KEY);
      if (existing && existing.length >= 24) {
        inMemoryLockGuardSalt = existing;
        return existing;
      }
    }
  } catch {}
  let created = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint8Array(16);
      crypto.getRandomValues(buf);
      created = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  if (!created) created = 'fs_fallback_guard_salt_v2';
  inMemoryLockGuardSalt = created;
  if (!hasIndexedDbHmacSupport()) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(LOCK_GUARD_SALT_KEY, created);
      }
    } catch {}
  }
  return created;
};

export const computeLockStateTag = (key: string, failCount: number, lockedUntil: number): string => {
  const input = `${key}|${failCount}|${lockedUntil}|${getLockGuardSalt()}`;
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul((h2 ^ (ch + i)) ^ (h1 >>> 13), 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
};

export const loadLockState = (userId?: string): LockThrottleState => {
  const key = getLockStorageKey(userId);
  const memState = inMemoryLockThrottle.get(key) || { failCount: 0, lockedUntil: 0 };
  try {
    if (typeof localStorage === 'undefined') return memState;
    const raw = localStorage.getItem(key);
    if (!raw) {
      if (memState.failCount > 0 || memState.lockedUntil > Date.now()) {
        // Storage was cleared manually during an active throttle/lockout -> escalate failure count
        return {
          failCount: memState.failCount + 1,
          lockedUntil: Math.max(memState.lockedUntil, Date.now() + 60000),
          tampered: true,
        };
      }
      return { failCount: 0, lockedUntil: 0 };
    }
    const parsed = JSON.parse(raw);
    const failCount = typeof parsed?.failCount === 'number' && parsed.failCount >= 0 ? parsed.failCount : 0;
    const lockedUntil = typeof parsed?.lockedUntil === 'number' && parsed.lockedUntil > 0 ? parsed.lockedUntil : 0;
    const tagValid = parsed?.tag === computeLockStateTag(key, failCount, lockedUntil);
    const hasValidFormatIdbHmac =
      hasIndexedDbHmacSupport() &&
      typeof parsed?.hmacTag === 'string' &&
      /^[0-9a-f]{64}$/i.test(parsed.hmacTag);
    const deferTagToIdbHmac = !tagValid && hasValidFormatIdbHmac && !sessionSignedLockKeys.has(key);
    if ((!tagValid && !deferTagToIdbHmac) || failCount < memState.failCount || lockedUntil < memState.lockedUntil) {
      const nextFails = Math.max(failCount, memState.failCount) + 1;
      const nextLock = Math.max(lockedUntil, memState.lockedUntil, Date.now() + 60000);
      return { failCount: nextFails, lockedUntil: nextLock, tampered: true };
    }
    inMemoryLockThrottle.set(key, { failCount, lockedUntil });
    return { failCount, lockedUntil };
  } catch {
    return {
      failCount: memState.failCount + 1,
      lockedUntil: Math.max(memState.lockedUntil, Date.now() + 60000),
      tampered: true,
    };
  }
};

export const saveLockState = (userId: string | undefined, state: LockThrottleState) => {
  const key = getLockStorageKey(userId);
  const cleanState: LockThrottleState = {
    failCount: Math.max(0, state.failCount),
    lockedUntil: Math.max(0, state.lockedUntil),
  };
  inMemoryLockThrottle.set(key, cleanState);
  sessionSignedLockKeys.add(key);
  try {
    if (typeof localStorage === 'undefined') return;
    const tag = computeLockStateTag(key, cleanState.failCount, cleanState.lockedUntil);
    localStorage.setItem(key, JSON.stringify({ ...cleanState, tag }));
    if (hasIndexedDbHmacSupport()) {
      pendingLockHmacKeys.add(key);
      void computeLockHmacAsync(key, cleanState.failCount, cleanState.lockedUntil)
        .then((hmacTag) => {
          if (!hmacTag) return;
          const latest = inMemoryLockThrottle.get(key);
          if (!latest || latest.failCount !== cleanState.failCount || latest.lockedUntil !== cleanState.lockedUntil) return;
          try {
            localStorage.setItem(key, JSON.stringify({ ...cleanState, tag, hmacTag }));
          } catch {}
        })
        .finally(() => {
          pendingLockHmacKeys.delete(key);
        });
    }
  } catch {}
};

export const clearLockState = (userId?: string) => {
  const key = getLockStorageKey(userId);
  inMemoryLockThrottle.delete(key);
  sessionSignedLockKeys.delete(key);
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {}
};

export const SecurityLockScreen: React.FC<SecurityLockScreenProps> = ({
  security,
  lang,
  userId,
  onUnlock,
  onResetSecurity,
}) => {
  const isArabic = lang === 'ar';
  const [pin, setPin] = useState('');
  const [isError, setIsError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [patternAttemptKey, setPatternAttemptKey] = useState(0);
  const [isVerifying, setIsVerifying] = useState(false);
  const [lockedUntilMs, setLockedUntilMs] = useState<number>(() => {
    const st = loadLockState(userId);
    return st.lockedUntil > Date.now() ? st.lockedUntil : 0;
  });
  const [lockRemainingSec, setLockRemainingSec] = useState<number>(() => {
    const st = loadLockState(userId);
    return st.lockedUntil > Date.now() ? Math.ceil((st.lockedUntil - Date.now()) / 1000) : 0;
  });

  useEffect(() => {
    if (!hasIndexedDbHmacSupport() || typeof localStorage === 'undefined') return;
    let active = true;
    const verifyHmac = async () => {
      try {
        const key = getLockStorageKey(userId);
        const raw = localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed?.hmacTag) {
          if (pendingLockHmacKeys.has(key)) return;
          const hasIdbKey = Boolean(await getOrCreateLockHmacKey());
          if (active && hasIdbKey) {
            const nextLock = Date.now() + 60000;
            saveLockState(userId, { failCount: Math.max(5, Number(parsed?.failCount || 0) + 1), lockedUntil: nextLock });
            setLockedUntilMs(nextLock);
          }
          return;
        }
        const verifiedFails = Math.max(0, Number(parsed.failCount || 0));
        const verifiedLock = Math.max(0, Number(parsed.lockedUntil || 0));
        const expected = await computeLockHmacAsync(key, verifiedFails, verifiedLock);
        if (!active) return;
        if (expected && parsed.hmacTag !== expected) {
          const nextLock = Date.now() + 60000;
          saveLockState(userId, { failCount: Math.max(5, verifiedFails + 1), lockedUntil: nextLock });
          setLockedUntilMs(nextLock);
        } else if (expected && parsed.hmacTag === expected) {
          const freshTag = computeLockStateTag(key, verifiedFails, verifiedLock);
          sessionSignedLockKeys.add(key);
          try {
            if (localStorage.getItem(key) === raw) {
              localStorage.setItem(
                key,
                JSON.stringify({ failCount: verifiedFails, lockedUntil: verifiedLock, tag: freshTag, hmacTag: parsed.hmacTag })
              );
            }
          } catch {}
        }
      } catch {}
    };
    void verifyHmac();
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!lockedUntilMs || lockedUntilMs <= Date.now()) {
      setLockRemainingSec(0);
      return;
    }
    const updateRem = () => {
      const rem = Math.ceil((lockedUntilMs - Date.now()) / 1000);
      if (rem <= 0) {
        setLockedUntilMs(0);
        setLockRemainingSec(0);
      } else {
        setLockRemainingSec(rem);
      }
    };
    updateRem();
    const timer = setInterval(updateRem, 1000);
    return () => clearInterval(timer);
  }, [lockedUntilMs]);

  const recordFailedAttempt = (serverRetryAfterSec?: number) => {
    const cur = loadLockState(userId);
    const nextFails = cur.failCount + 1;
    let nextLockedUntil = cur.lockedUntil > Date.now() ? cur.lockedUntil : 0;
    if (serverRetryAfterSec && serverRetryAfterSec > 0) {
      nextLockedUntil = Math.max(nextLockedUntil, Date.now() + serverRetryAfterSec * 1000);
    } else if (nextFails >= 5) {
      const penaltySec = Math.min(900, 30 * Math.pow(2, nextFails - 5));
      nextLockedUntil = Math.max(nextLockedUntil, Date.now() + penaltySec * 1000);
    }
    saveLockState(userId, { failCount: nextFails, lockedUntil: nextLockedUntil });
    if (nextFails >= MAX_OFFLINE_UNLOCK_ATTEMPTS || cur.tampered) {
      clearLockState(userId);
      setTimeout(() => {
        onResetSecurity();
      }, 650);
      return { nextFails, lockedUntil: nextLockedUntil, forceResetTriggered: true };
    }
    if (nextLockedUntil > Date.now()) {
      setLockedUntilMs(nextLockedUntil);
      setLockRemainingSec(Math.ceil((nextLockedUntil - Date.now()) / 1000));
    }
    return { nextFails, lockedUntil: nextLockedUntil, forceResetTriggered: false };
  };

  // Trigger Biometrics automatically on open if enabled
  useEffect(() => {
    if (security.biometricsEnabled && lockRemainingSec <= 0) {
      handleBiometricUnlock();
    }
  }, []);

  const handleBiometricUnlock = async () => {
    if (isVerifying || lockRemainingSec > 0) return;
    try {
      const sess = apiService.getCurrentSession();
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const hasOnlineSession = Boolean(sess?.token || sess?.user || userId);
      const serverBioEnabled = Boolean(sess?.user?.biometricsEnabled ?? security.biometricsEnabled);
      if (isOnline && hasOnlineSession && serverBioEnabled) {
        setIsVerifying(true);
        const srvRes = await apiService.verifyAppUnlock({ userId, useBiometric: true });
        setIsVerifying(false);
        if (srvRes.canVerifyOnline && !srvRes.sessionExpired) {
          if (srvRes.verified) {
            clearLockState(userId);
            onUnlock();
            return;
          }
          if (srvRes.rateLimitExceeded) {
            const waitSec = srvRes.retryAfter || 60;
            const failInfo = recordFailedAttempt(waitSec);
            setIsError(true);
            const lockedNowSec = failInfo.lockedUntil > Date.now() ? Math.ceil((failInfo.lockedUntil - Date.now()) / 1000) : waitSec;
            setErrorMessage(
              failInfo.forceResetTriggered
                ? isArabic
                  ? 'تم تجاوز الحد المسموح للمحاولات، سيتم تسجيل الخروج للمتابعة'
                  : 'Attempt limit exceeded. Signing out to continue.'
                : isArabic
                ? `تم قفل المحاولات مؤقتاً، يرجى الانتظار ${lockedNowSec} ثانية`
                : `Attempts temporarily locked. Please wait ${lockedNowSec}s.`
            );
            return;
          }
          if (srvRes.localAssertionSkippedOrCancelled) {
            return;
          }
          if (srvRes.status === 401 || srvRes.status === 403 || sess?.user?.biometricsEnabled) {
            const failInfo = recordFailedAttempt();
            setIsError(true);
            const lockedNowSec = failInfo.lockedUntil > Date.now() ? Math.ceil((failInfo.lockedUntil - Date.now()) / 1000) : 0;
            setErrorMessage(
              failInfo.forceResetTriggered
                ? isArabic
                  ? 'تم تجاوز الحد المسموح للمحاولات، سيتم تسجيل الخروج للمتابعة'
                  : 'Attempt limit exceeded. Signing out to continue.'
                : lockedNowSec > 0
                ? isArabic
                  ? `تم قفل المحاولات مؤقتاً، يرجى الانتظار ${lockedNowSec} ثانية`
                  : `Attempts temporarily locked. Please wait ${lockedNowSec}s.`
                : isArabic
                ? 'تعذر التحقق بالبصمة، يرجى المحاولة مجدداً'
                : 'Biometric verification failed. Please try again.'
            );
            return;
          }
          return;
        }
      }

      const success = await promptBiometricAuth(
        isArabic ? 'تحقق من هويتك بالبصمة لفتح FairShare' : 'Authenticate with biometrics to unlock FairShare',
        userId
      );
      if (success) {
        clearLockState(userId);
        onUnlock();
      }
    } catch {
      setIsVerifying(false);
    }
  };

  const verifyCredentialOnlineOrLocal = async (
    payload: { pinCode?: string; patternPath?: number[] },
    localSecret?: string
  ): Promise<{ ok: boolean; rateLimited?: boolean; retryAfter?: number }> => {
    const sess = apiService.getCurrentSession();
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    const hasOnlineSession = Boolean(sess?.token || sess?.user || userId);
    const serverHasThisLock = Boolean(
      (payload.pinCode !== undefined && sess?.user?.hasPinCode) ||
      (payload.patternPath !== undefined && sess?.user?.hasPatternPath)
    );

    if (isOnline && hasOnlineSession && (serverHasThisLock || sess?.user?.hasPinCode === undefined || !localSecret)) {
      const srvRes = await apiService.verifyAppUnlock({
        userId,
        ...(payload.pinCode !== undefined ? { pinCode: payload.pinCode } : {}),
        ...(payload.patternPath !== undefined ? { patternPath: payload.patternPath } : {}),
      });
      if (srvRes.canVerifyOnline && !srvRes.sessionExpired) {
        if (srvRes.verified) {
          return { ok: true };
        }
        if (srvRes.rateLimitExceeded) {
          return { ok: false, rateLimited: true, retryAfter: srvRes.retryAfter };
        }
        if (srvRes.status === 401 || srvRes.status === 403 || serverHasThisLock) {
          // Strict rejection: server lock is configured and credential failed — never fall back to local hash
          return { ok: false };
        }
      }
    }

    const rawToVerify = payload.pinCode !== undefined ? payload.pinCode : JSON.stringify(payload.patternPath);
    const ok = await verifyLockSecret(rawToVerify, localSecret);
    return { ok };
  };

  const handlePinDigit = async (digit: string) => {
    if (pin.length >= 4 || isVerifying || lockRemainingSec > 0) return;
    setIsError(false);
    setErrorMessage('');
    const nextPin = pin + digit;
    setPin(nextPin);

    if (nextPin.length === 4) {
      setIsVerifying(true);
      const res = await verifyCredentialOnlineOrLocal({ pinCode: nextPin }, security.pinHash || security.pinCode);
      setIsVerifying(false);
      if (res.ok) {
        clearLockState(userId);
        onUnlock();
      } else {
        const failInfo = recordFailedAttempt(res.retryAfter);
        setIsError(true);
        const lockedNowSec = failInfo.lockedUntil > Date.now() ? Math.ceil((failInfo.lockedUntil - Date.now()) / 1000) : 0;
        setErrorMessage(
          failInfo.forceResetTriggered
            ? isArabic
              ? 'تم تجاوز الحد المسموح للمحاولات، سيتم تسجيل الخروج للمتابعة'
              : 'Attempt limit exceeded. Signing out to continue.'
            : lockedNowSec > 0
            ? isArabic
              ? `تم قفل المحاولات مؤقتاً، يرجى الانتظار ${lockedNowSec} ثانية`
              : `Attempts temporarily locked. Please wait ${lockedNowSec}s.`
            : isArabic
            ? 'رمز PIN غير صحيح!'
            : 'Incorrect PIN!'
        );
        if (typeof navigator !== 'undefined' && navigator.vibrate) {
          navigator.vibrate([40, 60, 40]);
        }
        setTimeout(() => {
          setPin('');
          setIsError(false);
        }, 800);
      }
    }
  };

  const handlePinDelete = () => {
    if (isVerifying || lockRemainingSec > 0) return;
    setIsError(false);
    setErrorMessage('');
    setPin((prev) => prev.slice(0, -1));
  };

  const handlePatternComplete = async (pattern: number[]) => {
    if (isVerifying || lockRemainingSec > 0) return;
    setIsError(false);
    setErrorMessage('');

    if (pattern.length < 4) {
      setIsError(true);
      setErrorMessage(isArabic ? 'النمط يجب أن يحتوي على 4 نقاط على الأقل' : 'Pattern must contain at least 4 dots');
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([40, 60, 40]);
      }
      setTimeout(() => {
        setIsError(false);
        setErrorMessage('');
        setPatternAttemptKey((k) => k + 1);
      }, 750);
      return;
    }

    setIsVerifying(true);
    const res = await verifyCredentialOnlineOrLocal(
      { patternPath: pattern },
      security.patternHash || (Array.isArray(security.patternPath) && security.patternPath.length > 0 ? JSON.stringify(security.patternPath) : undefined)
    );
    setIsVerifying(false);

    if (res.ok) {
      clearLockState(userId);
      onUnlock();
    } else {
      const failInfo = recordFailedAttempt(res.retryAfter);
      setIsError(true);
      const lockedNowSec = failInfo.lockedUntil > Date.now() ? Math.ceil((failInfo.lockedUntil - Date.now()) / 1000) : 0;
      setErrorMessage(
        failInfo.forceResetTriggered
          ? isArabic
            ? 'تم تجاوز الحد المسموح للمحاولات، سيتم تسجيل الخروج للمتابعة'
            : 'Attempt limit exceeded. Signing out to continue.'
          : lockedNowSec > 0
          ? isArabic
            ? `تم قفل المحاولات مؤقتاً، يرجى الانتظار ${lockedNowSec} ثانية`
            : `Attempts temporarily locked. Please wait ${lockedNowSec}s.`
          : isArabic
          ? 'النمط غير صحيح!'
          : 'Incorrect pattern!'
      );
      if (typeof navigator !== 'undefined' && navigator.vibrate) {
        navigator.vibrate([40, 60, 40]);
      }
      setTimeout(() => {
        setIsError(false);
        setPatternAttemptKey((k) => k + 1);
      }, 750);
    }
  };

  const activeLockMessage =
    lockRemainingSec > 0
      ? isArabic
        ? `تم قفل المحاولات مؤقتاً، يرجى الانتظار ${lockRemainingSec} ثانية`
        : `Attempts temporarily locked. Please wait ${lockRemainingSec}s.`
      : errorMessage;

  return (
    <div className={`fixed inset-0 z-50 flex flex-col items-center justify-between p-6 sm:p-8 bg-[#090C15] text-white select-none ${
      security.method === 'pattern' ? 'touch-none overflow-hidden' : 'overflow-y-auto'
    }`}>
      {/* Background Ambient Multi-color Glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[340px] sm:w-[460px] h-[340px] sm:h-[460px] bg-gradient-to-tr from-emerald-500/10 via-blue-500/10 to-teal-500/5 rounded-full blur-[110px] pointer-events-none" />

      {/* Top Header */}
      <div className="w-full max-w-sm flex flex-col items-center pt-6 sm:pt-8 z-10 text-center">
        {/* Professional Lock Badge with App Icon Geometry (split blue/green) and Vibrant Red Lock */}
        <div className="relative mb-3.5 group">
          <div className="absolute -inset-1.5 bg-gradient-to-r from-blue-600/30 via-rose-500/20 to-emerald-500/30 rounded-[28px] blur-lg opacity-75 transition-opacity" />
          
          <div className="relative w-20 h-20 rounded-[24px] overflow-hidden shadow-2xl shadow-black/80 border border-white/20 ring-1 ring-white/10 flex items-center justify-center bg-slate-900">
            {/* Diagonally split background identical to app icon without scale */}
            <div className="absolute inset-0 bg-gradient-to-br from-[#10B981] to-[#047857]" />
            <div
              className="absolute inset-0 bg-gradient-to-br from-[#3B82F6] to-[#1D4ED8]"
              style={{ clipPath: 'polygon(0 0, 100% 0, 0 100%)' }}
            />
            {/* Subtle gloss highlight on upper edge */}
            <div className="absolute inset-0 bg-gradient-to-b from-white/25 via-white/5 to-transparent pointer-events-none" />

            {/* Red Lock Icon */}
            <div className="relative z-10 flex items-center justify-center">
              <Lock className="w-9 h-9 text-rose-500 drop-shadow-[0_4px_14px_rgba(239,68,68,0.75)] stroke-[2.4]" />
            </div>
          </div>
        </div>

        <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white mb-1">
          {isArabic ? 'حسابك مقفل بأمان' : 'Account Securely Locked'}
        </h2>
        <p className="text-xs text-slate-400 font-medium max-w-xs leading-relaxed">
          {security.method === 'pattern'
            ? isArabic
              ? 'ارسم النمط لفتح حسابك'
              : 'Draw pattern to unlock your account'
            : isArabic
            ? 'اكتب الكود لفتح حسابك'
            : 'Enter code to unlock your account'}
        </p>

        {/* Error Feedback */}
        {activeLockMessage ? (
          <div className="mt-3.5 px-3.5 py-1.5 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs font-bold flex items-center gap-2 animate-in fade-in zoom-in-95 duration-150 shadow-lg shadow-rose-500/10">
            <AlertCircle className="w-4 h-4 text-rose-400" />
            <span>{activeLockMessage}</span>
          </div>
        ) : (
          <div className="h-9" />
        )}
      </div>

      {/* Middle: Pattern or PIN */}
      <div className="w-full max-w-sm flex flex-col items-center my-auto z-10 py-3">
        {security.method === 'pattern' ? (
          <div className="space-y-4">
            <PatternLock
              key={`lock-pattern-${patternAttemptKey}`}
              onComplete={handlePatternComplete}
              isError={isError}
              disabled={isVerifying || lockRemainingSec > 0}
              size={280}
            />
            {security.biometricsEnabled && (
              <div className="text-center pt-2">
                <button
                  type="button"
                  disabled={isVerifying || lockRemainingSec > 0}
                  onClick={handleBiometricUnlock}
                  className="px-4 py-2.5 rounded-2xl bg-slate-800/80 hover:bg-slate-700 disabled:opacity-50 text-emerald-400 border border-emerald-500/30 text-xs font-semibold inline-flex items-center gap-2 transition-all cursor-pointer shadow-sm active:scale-95"
                >
                  <Fingerprint className="w-4.5 h-4.5" />
                  <span>{isArabic ? 'فتح بالبصمة' : 'Unlock with Fingerprint'}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <PinKeypad
            pin={pin}
            onKeyPress={handlePinDigit}
            onDelete={handlePinDelete}
            onBiometric={handleBiometricUnlock}
            showBiometric={security.biometricsEnabled}
            isError={isError}
            lang={lang}
          />
        )}
      </div>

      {/* Bottom Footer / Emergency fallback */}
      <div className="w-full max-w-sm flex flex-col items-center pb-4 z-10 text-center">
        {!showResetConfirm ? (
          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            className="text-xs font-semibold text-slate-400 hover:text-white transition-colors py-2.5 px-4 rounded-xl hover:bg-slate-800/50 cursor-pointer inline-flex items-center gap-1.5"
          >
            <Lock className="w-3.5 h-3.5 text-slate-500" />
            <span>{isArabic ? 'هل نسيت الرمز أو النمط؟' : 'Forgot PIN or pattern?'}</span>
          </button>
        ) : (
          <div className="w-full bg-slate-900/95 border border-slate-700/80 rounded-3xl p-5 space-y-3.5 animate-in fade-in zoom-in-95 duration-200 text-center shadow-2xl backdrop-blur-xl">
            <div className="w-10 h-10 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 mx-auto flex items-center justify-center">
              <AlertCircle className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-white">
                {isArabic ? 'إلغاء قفل الحساب' : 'Reset Account Lock'}
              </h4>
              <p className="text-xs text-slate-300 leading-relaxed font-normal px-2">
                {isArabic
                  ? 'سيتم تسجيل الخروج من الحساب لتسجيل الدخول مجدداً.'
                  : 'You will be logged out so you can sign in again.'}
              </p>
            </div>
            <div className="flex items-center gap-2.5 justify-center pt-1.5">
              <button
                type="button"
                onClick={onResetSecurity}
                className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-rose-700 hover:from-rose-500 hover:to-rose-600 text-white text-xs font-bold transition-all cursor-pointer shadow-md shadow-rose-600/30 active:scale-95"
              >
                {isArabic ? 'تسجيل الخروج والانتقال للدخول' : 'Log Out & Go to Login'}
              </button>
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white text-xs font-semibold transition-all cursor-pointer border border-slate-700"
              >
                {isArabic ? 'إغلاق' : 'Close'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
