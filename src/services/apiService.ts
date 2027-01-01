/**
 * API Service for FairShare Server
 * Handles User Registration with OTP Verification, Login, Profile Updates (Email/Password),
 * and Server Backup/Sync.
 * 
 * SECURITY RULE:
 * Raw plaintext PINs, Patterns, and biometric private keys never leave the device in plaintext;
 * private ECDSA P-256 biometric keys stay non-extractable in IndexedDB, while only salted hashes
 * and verified SPKI public keys are synced to the server for multi-device / step-up verification.
 */

import { Contact, Transaction, AppSyncMode, UserAccount, CurrencyCode } from '../types';

import { safeString } from '../utils/safeString';
import { canonicalizeEmail, areEmailsEqual, asciiToLowerCase } from '../utils/canonicalEmail';
import { signBiometricChallenge } from '../utils/biometrics';
import { createUuidV4 } from '../utils/debtMatching';
import { evictVaultKeyCache, safeProtectedGet, safeProtectedSet } from './storageService';

let cachedRegistrationHandshake: { token: string; expiresAt: number } | null = null;
let handshakeFetchPromise: Promise<string | null> | null = null;

export const PENDING_UNLOAD_BACKUP_KEY = 'fairshare_pending_unload_backup_v1';

interface BackupLedgerParams {
  userId: string;
  accountId: string;
  mode: AppSyncMode;
  contacts: Contact[];
  transactions: Transaction[];
  walletCash: number;
  hasManualBaseCash?: boolean;
  preserveExistingAvatars?: boolean;
  deletedTransactionIds?: string[];
  deletedContactIds?: string[];
  currency?: CurrencyCode;
  walletCurrency?: CurrencyCode;
  secondaryCurrency?: CurrencyCode;
}

interface PendingBackupSlot {
  params: BackupLedgerParams;
  resolvers: Array<(res: SyncResponse) => void>;
  queuedAt: number;
  preferKeepAlive?: boolean;
}

const activeBackupLoops = new Set<string>();
const pendingBackups = new Map<string, PendingBackupSlot>();
const cancelledBackupTimestamps = new Map<string, number>();

const inFlightReadPromises = new Map<string, Promise<any>>();
function dedupeRead<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlightReadPromises.get(key);
  if (existing) return existing as Promise<T>;
  const promise = Promise.resolve()
    .then(fn)
    .finally(() => {
      if (inFlightReadPromises.get(key) === promise) {
        inFlightReadPromises.delete(key);
      }
    });
  inFlightReadPromises.set(key, promise);
  return promise;
}

const syncVersionCache = new Map<string, string>();
const avatarHashCache = new Map<string, { hash: string; image: string }>();

function clearDeltaSyncCaches(userId?: string): void {
  if (!userId) {
    syncVersionCache.clear();
    avatarHashCache.clear();
    return;
  }
  const uPrefix = `${String(userId).trim().toLowerCase()}::`;
  for (const key of Array.from(syncVersionCache.keys())) {
    if (key.includes(`:${String(userId).trim()}:`) || key.includes(`:${String(userId).trim().toLowerCase()}:`)) {
      syncVersionCache.delete(key);
    }
  }
  for (const key of Array.from(avatarHashCache.keys())) {
    if (key.startsWith(uPrefix)) avatarHashCache.delete(key);
  }
}

function getKnownAvatarHashesForUser(userId: string, maxKeys: number = 100): Record<string, string> {
  const out: Record<string, string> = {};
  const uPrefix = `${String(userId || '').trim().toLowerCase()}::`;
  if (!uPrefix || uPrefix === '::') return out;
  let count = 0;
  for (const [k, v] of avatarHashCache.entries()) {
    if (count >= maxKeys) break;
    if (!k.startsWith(uPrefix) || !v?.hash || !v?.image) continue;
    const peer = k.slice(uPrefix.length);
    if (peer) {
      out[peer] = v.hash;
      count++;
    }
  }
  return out;
}

function recordCachedAvatar(userId: string, peerUsername: string, hash: string, image?: string): void {
  const uKey = String(userId || '').trim().toLowerCase();
  const pKey = String(peerUsername || '').trim().toLowerCase().replace(/^@+/, '');
  if (!uKey || !pKey || !hash || !image) return;
  avatarHashCache.set(`${uKey}::${pKey}`, { hash, image });
}

function getCachedAvatar(userId: string, peerUsername: string): string | undefined {
  const uKey = String(userId || '').trim().toLowerCase();
  const pKey = String(peerUsername || '').trim().toLowerCase().replace(/^@+/, '');
  if (!uKey || !pKey) return undefined;
  return avatarHashCache.get(`${uKey}::${pKey}`)?.image;
}

export function invalidateLedgerSyncVersion(userId: string, accountId: string, mode: AppSyncMode = 'ONLINE'): void {
  syncVersionCache.delete(`ledger:${userId}:${accountId}:${mode}`);
}

function isBackupScopeCancelled(userId?: string, accountId?: string, startedAt: number = 0): boolean {
  const globalTs = cancelledBackupTimestamps.get('__all__') || 0;
  if (globalTs >= startedAt && globalTs > 0) return true;
  if (userId) {
    const uTs = cancelledBackupTimestamps.get(`u:${String(userId).trim()}`) || 0;
    if (uTs >= startedAt && uTs > 0) return true;
  }
  if (accountId) {
    const aTs = cancelledBackupTimestamps.get(`a:${String(accountId).trim()}`) || 0;
    if (aTs >= startedAt && aTs > 0) return true;
  }
  return false;
}

export function clearBackupCancellationForAccount(userId?: string, accountId?: string): void {
  cancelledBackupTimestamps.delete('__all__');
  if (userId) cancelledBackupTimestamps.delete(`u:${String(userId).trim()}`);
  if (accountId) cancelledBackupTimestamps.delete(`a:${String(accountId).trim()}`);
}

export function cancelPendingBackupsForAccount(userId?: string, accountId?: string): void {
  const now = Date.now();
  const targets = new Set(
    [userId, accountId].map((v) => String(v || '').trim()).filter(Boolean)
  );
  if (targets.size === 0) {
    cancelledBackupTimestamps.set('__all__', now);
  } else {
    if (userId) cancelledBackupTimestamps.set(`u:${String(userId).trim()}`, now);
    if (accountId) cancelledBackupTimestamps.set(`a:${String(accountId).trim()}`, now);
  }
  for (const [queueKey, slot] of Array.from(pendingBackups.entries())) {
    const p = slot.params;
    const matches =
      targets.size === 0 ||
      (p.userId && targets.has(String(p.userId).trim())) ||
      (p.accountId && targets.has(String(p.accountId).trim())) ||
      Array.from(targets).some((t) => queueKey.startsWith(`${t}_`) || queueKey.endsWith(`_${t}`));
    if (matches) {
      pendingBackups.delete(queueKey);
      for (const resolveFn of slot.resolvers) {
        try {
          resolveFn({ success: false, error: 'Backup cancelled' });
        } catch {}
      }
    }
  }
  clearPendingUnloadBackup(userId, accountId);
  if (userId && (!accountId || accountId !== 'acc_current')) {
    clearPendingUnloadBackup(userId, 'acc_current');
  }
}

function utf8ByteLength(str: string): number {
  try {
    if (typeof Blob !== 'undefined') return new Blob([str]).size;
  } catch {}
  return str.length;
}

let inMemoryFallbackDeviceId = '';

let inMemoryAuthToken = '';
let authSessionTransitionInFlight = 0;
const inMemoryTokensByUserId = new Map<string, string>();

function setInMemoryTokenForUser(userId?: string | null, token?: string | null): void {
  const cleanTok = typeof token === 'string' ? token.trim() : '';
  if (!cleanTok) return;
  inMemoryAuthToken = cleanTok;
  const cleanUid = String(userId || '').trim().toLowerCase();
  if (cleanUid) {
    inMemoryTokensByUserId.set(cleanUid, cleanTok);
  }
}

function getActiveAppLanguage(): 'ar' | 'en' {
  try {
    if (typeof document !== 'undefined') {
      const docLang = String(document.documentElement?.lang || '').trim().toLowerCase();
      if (docLang.startsWith('en')) return 'en';
      if (docLang.startsWith('ar')) return 'ar';
    }
    if (typeof localStorage !== 'undefined') {
      const rawSettings = localStorage.getItem('fairshare_clean_settings_v1');
      if (rawSettings) {
        const parsed = JSON.parse(rawSettings);
        if (parsed?.language === 'en') return 'en';
        if (parsed?.language === 'ar') return 'ar';
      }
    }
  } catch {}
  return 'ar';
}

function getAuthHeadersSnapshot(extra?: Record<string, string>, targetUserId?: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'x-device-id': getOrCreateDeviceId(),
    'x-lang': getActiveAppLanguage(),
    ...(extra || {}),
  };
  try {
    const cleanTargetUid = String(targetUserId || '').trim().toLowerCase();
    if (cleanTargetUid) {
      const targetTok = inMemoryTokensByUserId.get(cleanTargetUid);
      if (targetTok) {
        headers.Authorization = `Bearer ${targetTok}`;
        return headers;
      }
      // If active session matches cleanTargetUid, fall through to inMemoryAuthToken; otherwise omit Authorization so HttpOnly keyring cookie authorizes the target account
      let currentActiveUid = '';
      try {
        const rawCur = typeof localStorage !== 'undefined' ? localStorage.getItem('fairshare_auth_session_v1') : null;
        if (rawCur) currentActiveUid = String(JSON.parse(rawCur)?.user?.id || '').trim().toLowerCase();
      } catch {}
      if (currentActiveUid && currentActiveUid !== cleanTargetUid) {
        return headers;
      }
    }
    if (inMemoryAuthToken) {
      headers.Authorization = `Bearer ${inMemoryAuthToken}`;
    } else if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem('fairshare_auth_session_v1');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.token === 'string' && parsed.token) {
          setInMemoryTokenForUser(parsed.user?.id, parsed.token);
          headers.Authorization = `Bearer ${inMemoryAuthToken}`;
          if (parsed.user) {
            localStorage.setItem('fairshare_auth_session_v1', JSON.stringify({ user: parsed.user }));
          }
        }
      }
    }
  } catch {}
  return headers;
}

async function safeParseJsonResponse(res: Response | null | undefined): Promise<{ data: any; isNonJson: boolean }> {
  if (!res) return { data: {}, isNonJson: true };
  try {
    if (typeof (res as any).text === 'function') {
      const rawText = await res.text();
      const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
      if (!trimmed) return { data: {}, isNonJson: false };
      try {
        const parsed = JSON.parse(trimmed);
        return {
          data: parsed && typeof parsed === 'object' ? parsed : {},
          isNonJson: false,
        };
      } catch {
        return { data: {}, isNonJson: true };
      }
    }
    if (typeof (res as any).json === 'function') {
      const parsed = await res.json();
      return {
        data: parsed && typeof parsed === 'object' ? parsed : {},
        isNonJson: false,
      };
    }
    return { data: {}, isNonJson: true };
  } catch {
    return { data: {}, isNonJson: true };
  }
}

const INTERACTIVE_MUTATION_TIMEOUT_MS = 20000;

async function fetchWithInteractiveTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = INTERACTIVE_MUTATION_TIMEOUT_MS
): Promise<Response> {
  if (typeof AbortController === 'undefined' || init.signal) {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timerId);
  }
}

function isOfflineNetworkFastFail(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function getOfflineFastFailMessage(): string {
  return getActiveAppLanguage() !== 'en'
    ? 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً'
    : 'No internet connection, please check your network and try again.';
}

function isAbortTimeoutError(err: unknown): boolean {
  return Boolean(err && typeof err === 'object' && ((err as any).name === 'AbortError' || String((err as any).message || '').toLowerCase().includes('abort')));
}

function getTimeoutErrorMessage(): string {
  return getActiveAppLanguage() !== 'en'
    ? 'انتهت مهلة انتظار رد السيرفر، يرجى المحاولة مرة أخرى.'
    : 'Request timed out waiting for server response, please try again.';
}

function buildInteractiveCatchFailure(
  err: unknown,
  fallbackAr: string,
  fallbackEn: string
): {
  success: false;
  offline?: boolean;
  timeout?: boolean;
  retryable: boolean;
  error: string;
  message: string;
} {
  if (isAbortTimeoutError(err)) {
    const msg = getTimeoutErrorMessage();
    return { success: false, timeout: true, retryable: true, error: msg, message: msg };
  }
  if (isOfflineNetworkFastFail()) {
    const msg = getOfflineFastFailMessage();
    return { success: false, offline: true, retryable: false, error: msg, message: msg };
  }
  const msg = getPoliteApiErrorMessage(503, '', fallbackAr, fallbackEn);
  return { success: false, retryable: true, error: msg, message: msg };
}

function isTransientHttpOrPayloadError(status: number, data: any, isNonJson: boolean): boolean {
  if (status === 429 || (status >= 400 && status < 500)) {
    return false;
  }
  return (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    Boolean(data?.retryable) ||
    Boolean(isNonJson && (status === 0 || status >= 500 || status === 200))
  );
}

function getPoliteApiErrorMessage(
  status: number,
  rawErr: unknown,
  fallbackAr: string,
  fallbackEn: string
): string {
  const isAr = getActiveAppLanguage() !== 'en';
  if (status === 429) {
    return isAr
      ? 'تم تجاوز حد الطلبات مؤقتاً، يرجى الانتظار لحظات ثم المحاولة مجدداً.'
      : 'Too many requests right now, please wait a moment and try again.';
  }
  const msg = typeof rawErr === 'string' ? rawErr.trim() : '';
  const lower = msg.toLowerCase();
  const looksInternalOrRaw =
    !msg ||
    lower.includes('distributed lock') ||
    lower.includes('development') ||
    lower.includes('syntaxerror') ||
    lower.includes('unexpected token') ||
    lower.includes('<!doctype') ||
    lower.includes('<html') ||
    lower.startsWith('<') ||
    lower.includes('econn') ||
    lower.includes('vercel') ||
    status >= 500;
  if (looksInternalOrRaw) {
    if (status === 502 || status === 503 || status === 504 || status >= 500) {
      return isAr
        ? 'الخادم مشغول حالياً أو الاتصال غير مستقر، يرجى المحاولة مرة أخرى بعد لحظات.'
        : 'Server is temporarily busy or unreachable, please try again shortly.';
    }
    if (status === 409) {
      return isAr
        ? 'العملية قيد المعالجة بالفعل أو هناك تعارض لحظي، يرجى التحديث والمحاولة مجدداً.'
        : 'Operation is already being processed or conflicted, please refresh and try again.';
    }
    return isAr ? fallbackAr : fallbackEn;
  }
  return safeString(msg);
}

let unloadBackupSeq = 0;
const UNLOAD_BACKUP_TAB_ID = `tab_${createUuidV4()}`;

export function savePendingUnloadBackup(queueKey: string, params: BackupLedgerParams): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = safeProtectedGet(PENDING_UNLOAD_BACKUP_KEY);
    let map: Record<string, { params: BackupLedgerParams; savedAt: number; savedSeq?: number; tabId?: string }> = {};
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        map = parsed;
      }
    }
    map[queueKey] = { params, savedAt: Date.now(), savedSeq: ++unloadBackupSeq, tabId: UNLOAD_BACKUP_TAB_ID };
    safeProtectedSet(PENDING_UNLOAD_BACKUP_KEY, JSON.stringify(map));
  } catch {}
}

export function getPendingUnloadBackup(userId?: string, accountId?: string): BackupLedgerParams | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = safeProtectedGet(PENDING_UNLOAD_BACKUP_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (userId && accountId) {
      const directKey = `${userId}_${accountId}`;
      if (parsed[directKey]?.params) return parsed[directKey].params as BackupLedgerParams;
    }
    const entries = Object.values(parsed) as Array<{ params?: BackupLedgerParams; savedAt?: number }>;
    const matched = entries
      .filter((e) => e?.params && (!userId || e.params.userId === userId) && (!accountId || e.params.accountId === accountId))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
    if (matched.length > 0 && matched[0].params) return matched[0].params;
    if (parsed.userId && Array.isArray(parsed.contacts)) {
      if ((!userId || parsed.userId === userId) && (!accountId || parsed.accountId === accountId)) {
        return parsed as BackupLedgerParams;
      }
    }
    return null;
  } catch {
    return null;
  }
}

function removePendingUnloadBackupStorageKey(): void {
  evictVaultKeyCache(PENDING_UNLOAD_BACKUP_KEY);
  localStorage.removeItem(PENDING_UNLOAD_BACKUP_KEY);
}

export function clearPendingUnloadBackup(
  userId?: string,
  accountId?: string,
  onlyIfSavedAtOrBefore?: number,
  onlyIfSeqOrBefore?: number
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!userId && !accountId && onlyIfSavedAtOrBefore === undefined) {
      removePendingUnloadBackupStorageKey();
      return;
    }
    const raw = safeProtectedGet(PENDING_UNLOAD_BACKUP_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      removePendingUnloadBackupStorageKey();
      return;
    }
    if (parsed.userId && Array.isArray(parsed.contacts)) {
      if ((!userId || parsed.userId === userId) && (!accountId || parsed.accountId === accountId)) {
        removePendingUnloadBackupStorageKey();
      }
      return;
    }
    const shouldClearEntry = (entry: any) => {
      if (!entry) return true;
      if (
        onlyIfSeqOrBefore !== undefined &&
        entry.tabId === UNLOAD_BACKUP_TAB_ID &&
        typeof entry.savedSeq === 'number'
      ) {
        return entry.savedSeq <= onlyIfSeqOrBefore;
      }
      if (onlyIfSavedAtOrBefore !== undefined && typeof entry.savedAt === 'number') {
        return entry.savedAt <= onlyIfSavedAtOrBefore;
      }
      return true;
    };
    const directKey = `${userId || 'anon'}_${accountId || 'acc'}`;
    if (parsed[directKey] && shouldClearEntry(parsed[directKey])) {
      delete parsed[directKey];
    }
    for (const k of Object.keys(parsed)) {
      const entry = parsed[k];
      const entryParams = entry?.params;
      if (
        entryParams &&
        (!userId || entryParams.userId === userId) &&
        (!accountId || entryParams.accountId === accountId) &&
        shouldClearEntry(entry)
      ) {
        delete parsed[k];
      }
    }
    if (Object.keys(parsed).length === 0) {
      removePendingUnloadBackupStorageKey();
    } else {
      safeProtectedSet(PENDING_UNLOAD_BACKUP_KEY, JSON.stringify(parsed));
    }
  } catch {}
}

function buildCompactUnloadFallback(params: BackupLedgerParams): BackupLedgerParams {
  const compactContacts = (params.contacts || []).map((c) => {
    if (!c || !c.avatarImage) return c;
    const clone = { ...c };
    delete clone.avatarImage;
    return clone;
  });
  return {
    ...params,
    contacts: compactContacts,
    preserveExistingAvatars: true,
  };
}

export function flushPendingBackupsOnUnload(): void {
  if (pendingBackups.size === 0) return;
  const headers = getAuthHeadersSnapshot();
  const hadAuthAtFlush = Boolean(headers.Authorization);
  for (const [queueKey, slot] of Array.from(pendingBackups.entries())) {
    pendingBackups.delete(queueKey);
    const resolvers = [...slot.resolvers];
    slot.resolvers.length = 0;
    const settleAll = (res: SyncResponse) => {
      for (const resolveFn of resolvers) {
        try {
          resolveFn(res);
        } catch {}
      }
    };
    const startedAt = Date.now();
    if (isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
      settleAll({ success: false, error: 'Backup cancelled' });
      continue;
    }
    try {
      const fullBodyStr = JSON.stringify(slot.params);
      const isUnderLimit = utf8ByteLength(fullBodyStr) <= 60 * 1024;
      let bodyToSend = fullBodyStr;
      let canKeepAlive = isUnderLimit;
      let flushedSeq = unloadBackupSeq;

      if (!isUnderLimit) {
        savePendingUnloadBackup(queueKey, slot.params);
        flushedSeq = unloadBackupSeq;
        const compactParams = buildCompactUnloadFallback(slot.params);
        const compactBodyStr = JSON.stringify(compactParams);
        bodyToSend = compactBodyStr;
        canKeepAlive = utf8ByteLength(compactBodyStr) <= 60 * 1024;
      }

      const reqPromise = fetch('/api/sync/backup', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: bodyToSend,
        ...(canKeepAlive ? { keepalive: true } : {}),
      });

      // Settle resolvers immediately with optimistic queued result if page stays alive (e.g. bfcache),
      // while also updating clearPendingUnloadBackup once network completes.
      settleAll({ success: true });

      Promise.resolve(reqPromise)
        .then(async (res: any) => {
          const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
          if (loggedOutSinceFlush || isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
            return;
          }
          if (res) {
            const { data } = await safeParseJsonResponse(res);
            if (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout) {
              clearPendingUnloadBackup(slot.params.userId, slot.params.accountId);
              return;
            }
            if (data?.success && isUnderLimit) {
              clearPendingUnloadBackup(slot.params.userId, slot.params.accountId, startedAt, flushedSeq);
            } else if (!data?.success && isUnderLimit) {
              savePendingUnloadBackup(queueKey, slot.params);
            }
          }
        })
        .catch(() => {
          const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
          if (isUnderLimit && !loggedOutSinceFlush && !isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
            savePendingUnloadBackup(queueKey, slot.params);
          }
        });
    } catch {
      const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
      if (!loggedOutSinceFlush && !isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
        savePendingUnloadBackup(queueKey, slot.params);
      }
      settleAll({ success: false, error: 'Unload flush failed' });
    }
  }
}

export function flushPendingBackupsNow(): void {
  if (pendingBackups.size === 0) return;
  const headers = getAuthHeadersSnapshot();
  const hadAuthAtFlush = Boolean(headers.Authorization);
  for (const [queueKey, slot] of Array.from(pendingBackups.entries())) {
    if (activeBackupLoops.has(queueKey)) {
      // Persist immediately for unload durability and mark slot so the active loop drains it sequentially with keepalive: true (no duplicate concurrent POST)
      slot.preferKeepAlive = true;
      try {
        savePendingUnloadBackup(queueKey, slot.params);
      } catch {}
      continue;
    }
    pendingBackups.delete(queueKey);
    const resolvers = [...slot.resolvers];
    slot.resolvers.length = 0;
    const settleAll = (res: SyncResponse) => {
      for (const resolveFn of resolvers) {
        try {
          resolveFn(res);
        } catch {}
      }
    };
    const startedAt = Date.now();
    if (isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
      settleAll({ success: false, error: 'Backup cancelled' });
      continue;
    }
    try {
      const fullBodyStr = JSON.stringify(slot.params);
      const isUnderLimit = utf8ByteLength(fullBodyStr) <= 60 * 1024;
      let bodyToSend = fullBodyStr;
      let canKeepAlive = isUnderLimit;

      // Persist snapshot immediately and only clear after confirmed non-compact server success
      savePendingUnloadBackup(queueKey, slot.params);
      const flushedSeq = unloadBackupSeq;

      if (!isUnderLimit) {
        const compactParams = buildCompactUnloadFallback(slot.params);
        const compactBodyStr = JSON.stringify(compactParams);
        bodyToSend = compactBodyStr;
        canKeepAlive = utf8ByteLength(compactBodyStr) <= 60 * 1024;
      }

      fetch('/api/sync/backup', {
        method: 'POST',
        headers,
        credentials: 'include',
        body: bodyToSend,
        ...(canKeepAlive ? { keepalive: true } : {}),
      })
        .then(async (res) => {
          const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
          if (loggedOutSinceFlush || isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
            clearPendingUnloadBackup(slot.params.userId, slot.params.accountId);
            settleAll({ success: false, error: 'Backup cancelled' });
            return;
          }
          const { data } = await safeParseJsonResponse(res);
          if (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout) {
            clearPendingUnloadBackup(slot.params.userId, slot.params.accountId);
            settleAll({ ...data, success: false });
            return;
          }
          if ((res?.ok !== false) && data?.success) {
            if (isUnderLimit) {
              clearPendingUnloadBackup(slot.params.userId, slot.params.accountId, startedAt, flushedSeq);
            }
          } else {
            savePendingUnloadBackup(queueKey, slot.params);
          }
          settleAll(data);
        })
        .catch(() => {
          const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
          if (!loggedOutSinceFlush && !isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
            savePendingUnloadBackup(queueKey, slot.params);
          } else if (loggedOutSinceFlush) {
            clearPendingUnloadBackup(slot.params.userId, slot.params.accountId);
          }
          settleAll({ success: false, error: 'Flush failed' });
        });
    } catch {
      const loggedOutSinceFlush = hadAuthAtFlush && !getAuthHeadersSnapshot().Authorization;
      if (!loggedOutSinceFlush && !isBackupScopeCancelled(slot.params.userId, slot.params.accountId, startedAt)) {
        savePendingUnloadBackup(queueKey, slot.params);
      }
      settleAll({ success: false, error: 'Flush failed' });
    }
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  try {
    window.addEventListener('pagehide', flushPendingBackupsOnUnload);
    window.addEventListener('beforeunload', flushPendingBackupsOnUnload);
  } catch {}
}

export function getOrCreateDeviceId(): string {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      let devId = window.localStorage.getItem('fs_device_id');
      if (!devId) {
        devId = `dev_${createUuidV4()}`;
        window.localStorage.setItem('fs_device_id', devId);
      }
      return devId;
    }
  } catch {}
  if (!inMemoryFallbackDeviceId) {
    inMemoryFallbackDeviceId = `dev_${createUuidV4()}`;
  }
  return inMemoryFallbackDeviceId;
}

export interface AuthUser {
  id: string;
  username: string;
  email: string;
  name: string;
  phone?: string;
  age?: number;
  avatarColor?: string;
  avatarImage?: string;
  createdAt: string;
  emailVerified?: boolean;
  walletCash?: number;
  walletCashUpdatedAt?: number;
  walletCashVersion?: number;
  preferredCurrency?: CurrencyCode;
  walletCurrency?: CurrencyCode;
  secondaryCurrency?: CurrencyCode;
  twoFactorEnabled?: boolean;
  biometricsEnabled?: boolean;
  hasPinCode?: boolean;
  hasPatternPath?: boolean;
  webauthnCredentialId?: string;
}

export interface AuthResponse {
  success: boolean;
  user?: AuthUser;
  token?: string;
  requires2FA?: boolean;
  message?: string;
  error?: string;
  email?: string;
  emailSent?: boolean;
  smtpError?: string;
  otp?: string;
}

export function normalizeAuthResponse(data: any): AuthResponse {
  if (!data || typeof data !== 'object') {
    return { success: false, error: 'استجابة غير صالحة من السيرفر' };
  }
  const isSuccess = Boolean(data.success);
  let errorMsg: string | undefined = undefined;
  if (!isSuccess) {
    if (data.error) {
      errorMsg = safeString(data.error);
    } else if (data.message) {
      errorMsg = safeString(data.message);
    } else if (data.code) {
      errorMsg = safeString(data);
    } else {
      errorMsg = safeString(data, 'حدث خطأ في معالجة الطلب');
    }
  }
  return {
    ...data,
    success: isSuccess,
    error: errorMsg,
    message: data.message ? safeString(data.message) : undefined,
    otp: data.otp ? String(data.otp) : undefined,
  };
}

const CREDENTIALS_KEY = 'fairshare_user_credentials_v1';
const USERS_REGISTRY_KEY = 'fairshare_registered_users_registry_v2';

// Scrub any legacy plaintext credentials on startup
try {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem(CREDENTIALS_KEY);
    const rawReg = localStorage.getItem(USERS_REGISTRY_KEY);
    if (rawReg) {
      const parsed = JSON.parse(rawReg);
      let scrubbed = false;
      if (parsed && typeof parsed === 'object') {
        for (const rec of Object.values(parsed) as any[]) {
          if (rec && 'password' in rec) {
            delete rec.password;
            scrubbed = true;
          }
        }
        if (scrubbed) {
          localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(parsed));
        }
      }
    }
  }
} catch {}

export interface StoredUserRecord {
  user: AuthUser;
  savedAt: string;
}

export function saveRegisteredUser(user: AuthUser, _password?: string) {
  try {
    localStorage.removeItem(CREDENTIALS_KEY);
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    const registry: Record<string, StoredUserRecord> = raw ? JSON.parse(raw) : {};
    const cleanUid = String(user.id || '').trim().toLowerCase();
    const cleanUname = String(user.username || '').trim().toLowerCase().replace(/^@+/, '');

    // Purge any stale keys belonging to this exact user before saving updated metadata (no passwords ever cached)
    for (const [key, val] of Object.entries(registry)) {
      if (!val?.user) continue;
      const rUid = String(val.user.id || '').trim().toLowerCase();
      const rUname = String(val.user.username || '').trim().toLowerCase().replace(/^@+/, '');
      if ((cleanUid && (key.toLowerCase() === cleanUid || rUid === cleanUid)) || (cleanUname && rUname && rUname === cleanUname)) {
        if (key !== user.id) {
          delete registry[key];
        }
      }
    }

    registry[user.id] = {
      user: { ...user },
      savedAt: new Date().toISOString(),
    };

    localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
    if (user.email) {
      unretireEmailLocally(user.email);
    }
  } catch {}
}

export function reconcileLocalUserRegistries(
  authoritativeProfiles?: Array<Partial<AuthUser | UserAccount> | null | undefined>
) {
  try {
    const authById = new Map<string, string>();
    const authByUser = new Map<string, string>();

    const registerAuth = (p?: Partial<AuthUser | UserAccount> | null) => {
      if (!p) return;
      const pid = String(p.id || '').trim().toLowerCase();
      const puname = String(p.username || '').trim().toLowerCase().replace(/^@+/, '');
      const pemail = String(p.email || '').trim().toLowerCase();
      if (pemail && pemail.includes('@')) {
        if (pid) authById.set(pid, pemail);
        if (puname) authByUser.set(puname, pemail);
      }
    };

    try {
      const rawSess = localStorage.getItem('fairshare_auth_session_v1');
      if (rawSess) {
        const parsedSess = JSON.parse(rawSess);
        registerAuth(parsedSess?.user);
      }
    } catch {}

    if (Array.isArray(authoritativeProfiles)) {
      for (const p of authoritativeProfiles) registerAuth(p);
    }

    // 1. Deduplicate & heal USERS_REGISTRY_KEY so one user never retains older intermediate emails
    const rawReg = localStorage.getItem(USERS_REGISTRY_KEY);
    if (rawReg) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(rawReg);
      const bestById = new Map<string, { key: string; rec: StoredUserRecord }>();
      let regChanged = false;

      for (const [key, rec] of Object.entries(registry)) {
        if (!rec?.user) continue;
        const rId = String(rec.user.id || '').trim().toLowerCase();
        const rUser = String(rec.user.username || '').trim().toLowerCase().replace(/^@+/, '');
        const authEmail = (rId ? authById.get(rId) : undefined) || (rUser ? authByUser.get(rUser) : undefined);

        if (authEmail && rec.user.email && !areEmailsEqual(rec.user.email, authEmail)) {
          removeLocalCredential(rec.user.email);
          rec.user.email = authEmail;
          regChanged = true;
        }

        const identityKey = rId || (rUser ? `u:${rUser}` : key);
        const prev = bestById.get(identityKey);
        if (!prev) {
          bestById.set(identityKey, { key: rec.user.id || key, rec });
          if (rec.user.id && key !== rec.user.id) {
            regChanged = true;
          }
        } else {
          const prevTime = prev.rec.savedAt || '';
          const curTime = rec.savedAt || '';
          const pickCurrent = curTime >= prevTime;
          const loser = pickCurrent ? prev.rec : rec;
          const winner = pickCurrent ? rec : prev.rec;
          if (loser.user?.email && winner.user?.email && !areEmailsEqual(loser.user.email, winner.user.email)) {
            removeLocalCredential(loser.user.email);
          }
          bestById.set(identityKey, { key: winner.user.id || prev.key, rec: winner });
          regChanged = true;
        }
      }

      if (regChanged) {
        const cleaned: Record<string, StoredUserRecord> = {};
        for (const { key, rec } of bestById.values()) {
          cleaned[key] = rec;
        }
        localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(cleaned));
      }
    }

    // 2. Reconcile fairshare_user_accounts_v1 against authoritative session/profiles
    if (authById.size > 0 || authByUser.size > 0) {
      const rawAccs = safeProtectedGet('fairshare_user_accounts_v1');
      if (rawAccs) {
        const accs = JSON.parse(rawAccs);
        if (Array.isArray(accs)) {
          let accsChanged = false;
          for (const a of accs) {
            if (!a) continue;
            const aId = String(a.id || '').trim().toLowerCase();
            const aUser = String(a.username || '').trim().toLowerCase().replace(/^@+/, '');
            const authEmail = (aId ? authById.get(aId) : undefined) || (aUser ? authByUser.get(aUser) : undefined);
            if (authEmail && a.email && !areEmailsEqual(a.email, authEmail)) {
              removeLocalCredential(a.email);
              a.email = authEmail;
              accsChanged = true;
            }
          }
          if (accsChanged) {
            safeProtectedSet('fairshare_user_accounts_v1', JSON.stringify(accs));
          }
        }
      }
    }
  } catch {}
}

export function getRegisteredUsersList(): StoredUserRecord[] {
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Object.values(parsed);
  } catch {
    return [];
  }
}

export function findLocalRegisteredUser(identifier: string): StoredUserRecord | null {
  if (!identifier) return null;
  const rawId = identifier.trim();
  const cleanId = asciiToLowerCase(rawId);
  const cleanIdNoAt = cleanId.replace(/^@+/, '');
  const isEmailInput = cleanId.includes('@');

  const all = getRegisteredUsersList();
  
  for (const record of all) {
    const u = record.user;
    if (!u) continue;
    if (isEmailInput) {
      if (u.email && areEmailsEqual(u.email, rawId)) {
        return record;
      }
      continue;
    }
    if (u.id && u.id.toLowerCase() === cleanId) return record;
    if (u.username && (u.username.toLowerCase() === cleanId || u.username.toLowerCase().replace(/^@+/, '') === cleanIdNoAt)) return record;
    if (u.phone && (u.phone.trim() === rawId || u.phone.trim().toLowerCase() === cleanId)) return record;
  }

  // Also search local user accounts list
  try {
    const localAccounts = JSON.parse(safeProtectedGet('fairshare_user_accounts_v1') || '[]');
    if (Array.isArray(localAccounts)) {
      for (const a of localAccounts) {
        if (!a) continue;
        const aUser = (a.username || '').trim().toLowerCase().replace(/^@+/, '');
        const aEmail = (a.email || '').trim().toLowerCase();
        const aId = String(a.id || '').trim().toLowerCase();
        if (isEmailInput) {
          if (aEmail && areEmailsEqual(aEmail, rawId)) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
        } else {
          if (aId === cleanId) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
          if (aUser && (aUser === cleanId || aUser === cleanIdNoAt)) {
            return {
              user: {
                id: a.id,
                username: a.username || a.name,
                email: a.email,
                name: a.name,
                avatarColor: a.avatarColor,
                createdAt: a.createdAt || new Date().toISOString(),
                emailVerified: Boolean(a.emailVerified),
              },
              savedAt: new Date().toISOString(),
            };
          }
        }
      }
    }
  } catch {}

  return null;
}

export function removeLocalCredential(_identifier: string) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CREDENTIALS_KEY);
    }
  } catch {}
}

export function unretireEmailLocally(email: string) {
  if (!email || !email.includes('@')) return;
  try {
    const clean = email.trim().toLowerCase();
    const raw = localStorage.getItem('fairshare_retired_emails_v1');
    if (raw) {
      const retired = JSON.parse(raw);
      delete retired[clean];
      for (const [k, v] of Object.entries(retired)) {
        if (areEmailsEqual(k, clean) || ((v as any)?.oldEmail && areEmailsEqual((v as any).oldEmail, clean))) {
          delete retired[k];
        }
      }
      localStorage.setItem('fairshare_retired_emails_v1', JSON.stringify(retired));
    }
  } catch {}
}

export function freeEmailFromLocalRegistries(oldEmail: string, newEmail?: string, userId?: string, username?: string) {
  const cleanOld = (oldEmail || '').trim().toLowerCase();
  const cleanNew = newEmail ? newEmail.trim().toLowerCase() : '';
  const cleanUid = userId ? userId.trim().toLowerCase() : '';
  const cleanUname = username ? username.trim().toLowerCase().replace(/^@+/, '') : '';

  if (!cleanOld && !cleanUid && !cleanUname) return;

  // 1. Fully release oldEmail and newEmail from any local retired registers and stale OTP cooldown keys
  const clearEmailCooldownKeys = (em: string) => {
    try {
      const canon = canonicalizeEmail(em);
      for (const variant of Array.from(new Set([em, canon].filter(Boolean)))) {
        localStorage.removeItem(`fs_cd_email_verify_${variant}`);
        localStorage.removeItem(`fs_cd_email_change_${variant}`);
      }
    } catch {}
  };
  if (cleanOld) {
    unretireEmailLocally(cleanOld);
    removeLocalCredential(cleanOld);
    clearEmailCooldownKeys(cleanOld);
  }
  if (cleanNew) {
    unretireEmailLocally(cleanNew);
  }

  // 2. Clean up inside USERS_REGISTRY_KEY (both target user's previous emails and any orphan holding cleanOld)
  try {
    const raw = localStorage.getItem(USERS_REGISTRY_KEY);
    if (raw) {
      const registry: Record<string, StoredUserRecord> = JSON.parse(raw);
      let changed = false;
      for (const [key, val] of Object.entries(registry)) {
        if (!val?.user) continue;
        const rUid = String(val.user.id || '').trim().toLowerCase();
        const rUname = String(val.user.username || '').trim().toLowerCase().replace(/^@+/, '');
        const rEmail = String(val.user.email || '').trim().toLowerCase();
        const isTargetUser = Boolean(
          (cleanUid && (key.toLowerCase() === cleanUid || rUid === cleanUid)) ||
          (cleanUname && rUname && rUname === cleanUname)
        );

        if (isTargetUser) {
          if (rEmail && (!cleanNew || !areEmailsEqual(rEmail, cleanNew))) {
            removeLocalCredential(rEmail);
            unretireEmailLocally(rEmail);
          }
          if (cleanNew) {
            val.user.email = cleanNew;
            changed = true;
          }
          if (key.includes('@') && (!cleanNew || !areEmailsEqual(key, cleanNew))) {
            const targetKey = val.user.id || cleanNew;
            if (targetKey && targetKey !== key) {
              registry[targetKey] = val;
            }
            delete registry[key];
            changed = true;
          }
        } else if (
          cleanOld &&
          ((rEmail && areEmailsEqual(rEmail, cleanOld)) || (key.includes('@') && areEmailsEqual(key, cleanOld)))
        ) {
          delete registry[key];
          changed = true;
        }
      }
      if (changed) {
        localStorage.setItem(USERS_REGISTRY_KEY, JSON.stringify(registry));
      }
    }
  } catch {}

  // 3. Clean up in accounts list in localStorage
  try {
    const rawAccs = safeProtectedGet('fairshare_user_accounts_v1');
    if (rawAccs) {
      const accs = JSON.parse(rawAccs);
      if (Array.isArray(accs)) {
        let accsChanged = false;
        for (const a of accs) {
          if (!a) continue;
          const aId = String(a.id || '').trim().toLowerCase();
          const aUser = String(a.username || '').trim().toLowerCase().replace(/^@+/, '');
          const aEmail = String(a.email || '').trim().toLowerCase();
          const isTargetAcc = Boolean(
            (cleanUid && aId === cleanUid) ||
            (cleanUname && aUser && aUser === cleanUname)
          );

          if (isTargetAcc) {
            if (aEmail && (!cleanNew || !areEmailsEqual(aEmail, cleanNew))) {
              removeLocalCredential(aEmail);
              unretireEmailLocally(aEmail);
              clearEmailCooldownKeys(aEmail);
            }
            if (cleanNew && a.email !== cleanNew) {
              a.email = cleanNew;
              accsChanged = true;
            } else if (!cleanNew && cleanOld && aEmail && areEmailsEqual(aEmail, cleanOld)) {
              a.email = '';
              accsChanged = true;
            }
          } else if (cleanOld && aEmail && areEmailsEqual(aEmail, cleanOld)) {
            a.email = '';
            accsChanged = true;
          }
        }
        if (accsChanged) {
          safeProtectedSet('fairshare_user_accounts_v1', JSON.stringify(accs));
        }
      }
    }
  } catch {}

  // 4. Keep active session user email in sync when freeing/updating target user's email
  try {
    const rawSess = localStorage.getItem(AUTH_STORAGE_KEY);
    if (rawSess) {
      const sess = JSON.parse(rawSess);
      if (sess?.user) {
        const sUid = String(sess.user.id || '').trim().toLowerCase();
        const sUname = String(sess.user.username || '').trim().toLowerCase().replace(/^@+/, '');
        const sEmail = String(sess.user.email || '').trim().toLowerCase();
        const isTargetSess = Boolean(
          (cleanUid && sUid === cleanUid) ||
          (cleanUname && sUname && sUname === cleanUname)
        );
        if (isTargetSess && cleanNew && sEmail !== cleanNew) {
          sess.user.email = cleanNew;
          localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ user: sess.user }));
        }
      }
    }
  } catch {}
}

export function saveLocalCredential(_identifier: string, _password: string, _user?: Partial<AuthUser>) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(CREDENTIALS_KEY);
    }
  } catch {}
}

export interface SyncResponse {
  success: boolean;
  statusCode?: number;
  message?: string;
  hasData?: boolean;
  contacts?: Contact[];
  transactions?: Transaction[];
  walletCash?: number;
  walletCashUpdatedAt?: number;
  walletCashVersion?: number;
  hasManualBaseCash?: boolean;
  currency?: CurrencyCode;
  walletCurrency?: CurrencyCode;
  secondaryCurrency?: CurrencyCode;
  updatedAt?: string;
  error?: string;
  rateLimitExceeded?: boolean;
  quotaExceeded?: boolean;
  pendingLimitReached?: boolean;
  contactQuotaExceeded?: boolean;
  activeLimitReached?: boolean;
  duplicateBlocked?: boolean;
  payloadTooLarge?: boolean;
  frozen?: boolean;
  forbidden?: boolean;
  invalidCurrency?: boolean;
  invalidAmount?: boolean;
  belowMinimumAmount?: boolean;
  subAccountForbidden?: boolean;
  validationError?: boolean;
  retryable?: boolean;
  retryAfter?: number;
  accountDeleted?: boolean;
  sessionRevoked?: boolean;
  forceLogout?: boolean;
  unfriendedPeers?: string[];
  deletedContactIds?: string[];
  deletedTransactionIds?: string[];
  unchanged?: boolean;
  syncVersion?: string;
  avatarHashes?: Record<string, string>;
}

const AUTH_STORAGE_KEY = 'fairshare_auth_session_v1';

export const inFlightStepUpTokens = new Set<string>();
export const consumedStepUpTokensLocal = new Set<string>();

export const apiService = {
  isAuthTransitionInFlight(): boolean {
    return authSessionTransitionInFlight > 0;
  },

  getCurrentSession(): { user: AuthUser; token: string } | null {
    try {
      const raw = localStorage.getItem(AUTH_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.user) return null;
      if (typeof parsed.token === 'string' && parsed.token) {
        setInMemoryTokenForUser(parsed.user?.id, parsed.token);
        try {
          localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ user: parsed.user }));
        } catch {}
      }
      return { user: parsed.user, token: inMemoryAuthToken };
    } catch {
      return null;
    }
  },

  saveSession(user: AuthUser, token?: string) {
    if (user?.id) {
      clearBackupCancellationForAccount(user.id, user.id);
    }
    const cleanUid = String(user?.id || '').trim().toLowerCase();
    if (typeof token === 'string' && token) {
      setInMemoryTokenForUser(user?.id, token);
    } else if (cleanUid) {
      inMemoryAuthToken = inMemoryTokensByUserId.get(cleanUid) || '';
    }
    localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({ user }));
  },

  async switchActiveSession(targetUserId: string, lang?: string): Promise<boolean> {
    const cleanTargetUid = String(targetUserId || '').trim().toLowerCase();
    if (!cleanTargetUid) return false;
    authSessionTransitionInFlight += 1;
    inMemoryAuthToken = inMemoryTokensByUserId.get(cleanTargetUid) || '';
    try {
      const res = await fetch('/api/auth/switch-session', {
        method: 'POST',
        headers: getAuthHeadersSnapshot(undefined, targetUserId),
        credentials: 'include',
        body: JSON.stringify({ targetUserId, ...(lang ? { lang } : {}) }),
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      authSessionTransitionInFlight = Math.max(0, authSessionTransitionInFlight - 1);
    }
  },

  forgetInMemorySession(userId?: string | null) {
    const cleanUid = String(userId || '').trim().toLowerCase();
    if (cleanUid) {
      const tok = inMemoryTokensByUserId.get(cleanUid);
      inMemoryTokensByUserId.delete(cleanUid);
      if (tok && inMemoryAuthToken === tok) {
        inMemoryAuthToken = '';
      }
    } else {
      inMemoryAuthToken = '';
      inMemoryTokensByUserId.clear();
    }
  },

  updateSessionUser(updates: Partial<AuthUser>) {
    const current = this.getCurrentSession();
    if (current) {
      const updatedUser = { ...current.user, ...updates };
      this.saveSession(updatedUser, current.token);
      return updatedUser;
    }
    return null;
  },

  async refreshSessionUser(): Promise<AuthUser | null> {
    const current = this.getCurrentSession();
    const q = current?.user?.id ? `?userId=${encodeURIComponent(current.user.id)}` : '';
    const dedupeKey = `refreshSessionUser:${current?.user?.id || 'anon'}`;
    return dedupeRead(dedupeKey, async () => {
      const maxAttempts = 2;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          // 1. Query Server API (Authoritative Cloudflare Edge store via HttpOnly cookie or in-memory Bearer token)
          const res = await fetch(`/api/auth/me${q}`, {
            headers: getAuthHeadersSnapshot(current?.user?.id ? { 'x-user-id': current.user.id } : undefined),
            credentials: 'include',
          });
          if (res.status === 401) {
            const { data: errData } = await safeParseJsonResponse(res);
            this.clearSession();
            if (
              (errData?.accountDeleted || errData?.sessionRevoked || errData?.forceLogout) &&
              typeof window !== 'undefined' &&
              typeof window.dispatchEvent === 'function' &&
              typeof CustomEvent === 'function'
            ) {
              try {
                window.dispatchEvent(
                  new CustomEvent('fairshare:session-revoked', {
                    detail: {
                      userId: current?.user?.id,
                      error: errData?.error ? safeString(errData.error) : undefined,
                      accountDeleted: Boolean(errData?.accountDeleted),
                    },
                  })
                );
              } catch {}
            }
            return null;
          }
          const { data, isNonJson } = await safeParseJsonResponse(res);
          if (res.ok && !isNonJson && data && data.success && data.user) {
            const merged: AuthUser = {
              ...(current?.user || {}),
              ...data.user,
              emailVerified: Boolean(data.user.emailVerified || current?.user?.emailVerified),
            };
            this.saveSession(merged, inMemoryAuthToken);
            return merged;
          }
          if (attempt + 1 < maxAttempts && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          break;
        } catch (e) {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          console.warn('[refreshSessionUser warning]', e);
        }
      }
      return current?.user || null;
    });
  },

  clearSession() {
    inMemoryAuthToken = '';
    inMemoryTokensByUserId.clear();
    clearDeltaSyncCaches();
    localStorage.removeItem(AUTH_STORAGE_KEY);
  },

  async logout(): Promise<void> {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: getAuthHeadersSnapshot(),
        credentials: 'include',
      });
    } catch {}
    this.clearSession();
  },

  /**
   * Fetches authoritative user state directly from the server (/api/auth/me) without relying on localStorage
   */
  async fetchServerUser(userId?: string, username?: string): Promise<AuthUser | null> {
    const cleanUid = String(userId || '').trim();
    const cleanUname = String(username || '').trim().replace(/^@+/, '');
    if (!cleanUid && !cleanUname) return null;
    return dedupeRead(`fetchServerUser:${cleanUid}:${cleanUname.toLowerCase()}`, async () => {
      try {
        const q = new URLSearchParams();
        if (cleanUid) q.set('userId', cleanUid);
        if (cleanUname) q.set('username', cleanUname);
        const headers = getAuthHeadersSnapshot(cleanUid ? { 'x-user-id': cleanUid } : undefined);
        const res = await fetch(`/api/auth/me?${q.toString()}`, { headers, credentials: 'include' });
        if (res.ok) {
          const { data } = await safeParseJsonResponse(res);
          if (data && data.success && data.user) {
            return data.user as AuthUser;
          }
        }
      } catch {}
      return null;
    });
  },

  /**
   * Resolves an identifier (Username or Email) strictly from the authenticated server
   */
  async resolveIdentifier(identifier: string): Promise<{ success: boolean; email?: string; username?: string; user?: AuthUser } | null> {
    if (!identifier) return null;
    const rawId = identifier.trim();
    return dedupeRead(`resolveIdentifier:${rawId.toLowerCase()}`, async () => {
      try {
        const res = await fetch(`/api/auth/resolve-identifier?identifier=${encodeURIComponent(rawId)}`, {
          headers: getAuthHeadersSnapshot({ 'Cache-Control': 'no-cache' }),
          credentials: 'include',
        });
        if (res.ok) {
          const { data } = await safeParseJsonResponse(res);
          if (data && data.success) {
            return { success: true, email: data.email, username: data.username, user: data };
          }
        }
      } catch {}

      return null;
    });
  },

  /**
   * Ephemeral registration handshake token for browser sessions (bot & VPN protection)
   */
  async getHandshakeToken(force: boolean = false): Promise<string | null> {
    const now = Date.now();
    if (!force && cachedRegistrationHandshake && cachedRegistrationHandshake.expiresAt > now + 30000) {
      return cachedRegistrationHandshake.token;
    }
    if (handshakeFetchPromise) {
      return handshakeFetchPromise;
    }
    handshakeFetchPromise = (async () => {
      try {
        const res = await fetch('/api/auth/handshake', {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'Cache-Control': 'no-cache',
          },
          credentials: 'include',
        });
        if (res.ok) {
          const { data } = await safeParseJsonResponse(res);
          if (data && data.success && data.token) {
            cachedRegistrationHandshake = {
              token: data.token,
              expiresAt: data.expiresAt || (Date.now() + 10 * 60 * 1000),
            };
            return data.token;
          }
        }
      } catch (e) {
        console.warn('[Handshake Token Fetch Error]', e);
      } finally {
        handshakeFetchPromise = null;
      }
      return null;
    })();
    return handshakeFetchPromise;
  },

  clearHandshakeToken(): void {
    cachedRegistrationHandshake = null;
  },

  /**
   * Real-time availability check for username and email — 100% Server-Authoritative (never gated by localStorage)
   */
  async checkAvailability(
    params: {
      username?: string;
      email?: string;
      userId?: string;
      excludeUserId?: string;
      currentEmail?: string;
      excludeEmail?: string;
      currentUsername?: string;
      excludeUsername?: string;
      handshakeToken?: string;
      botToken?: string;
    },
    signal?: AbortSignal
  ): Promise<{
    usernameTaken: boolean;
    emailTaken: boolean;
    serverVerified: boolean;
    botBlocked?: boolean;
    tokenExpired?: boolean;
    errorMessage?: string;
  }> {
    const cleanUser = params.username ? params.username.trim().toLowerCase().replace(/^@+/, '') : '';
    const cleanEmail = params.email ? params.email.trim().toLowerCase() : '';
    const cleanUserId = (params.userId || params.excludeUserId || '').trim().toLowerCase();
    const cleanExEmail = (params.excludeEmail || params.currentEmail || '').trim().toLowerCase();
    const cleanExUser = (params.excludeUsername || params.currentUsername || '').trim().toLowerCase().replace(/^@+/, '');

    if (!cleanUser && !cleanEmail) {
      return { usernameTaken: false, emailTaken: false, serverVerified: false };
    }

    const runCheck = async () => {
      if (signal?.aborted) {
        return { usernameTaken: false, emailTaken: false, serverVerified: false };
      }
      let internalTimeout: ReturnType<typeof setTimeout> | undefined;
      let onExternalAbort: (() => void) | undefined;
      let controller: AbortController | undefined;
      try {
        let hsToken = params.handshakeToken;
        if (!hsToken && typeof window !== 'undefined') {
          hsToken = (await this.getHandshakeToken().catch(() => null)) || undefined;
        }
        if (signal?.aborted) {
          return { usernameTaken: false, emailTaken: false, serverVerified: false };
        }

        const q = new URLSearchParams();
        if (cleanUser) q.set('username', cleanUser);
        if (cleanEmail) q.set('email', cleanEmail);
        if (cleanUserId) q.set('userId', cleanUserId);
        if (cleanExEmail) q.set('excludeEmail', cleanExEmail);
        if (cleanExUser) q.set('excludeUsername', cleanExUser);

        controller = new AbortController();
        internalTimeout = setTimeout(() => controller?.abort(), 5000);

        if (signal) {
          onExternalAbort = () => controller?.abort();
          signal.addEventListener('abort', onExternalAbort, { once: true });
        }

        const reqHeaders: Record<string, string> = {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Cache-Control': 'no-cache',
        };
        if (hsToken) {
          reqHeaders['x-registration-session-token'] = hsToken;
        }
        if (params.botToken) {
          reqHeaders['x-bot-token'] = params.botToken;
        }

        const res = await fetch(`/api/auth/check-availability?${q.toString()}`, {
          method: 'POST',
          headers: reqHeaders,
          credentials: 'include',
          body: JSON.stringify({
            username: cleanUser,
            email: cleanEmail,
            userId: cleanUserId,
            excludeUserId: cleanUserId,
            excludeEmail: cleanExEmail,
            currentEmail: cleanExEmail,
            excludeUsername: cleanExUser || undefined,
            currentUsername: cleanExUser || undefined,
            handshakeToken: hsToken,
            botToken: params.botToken,
          }),
          signal: controller.signal,
        });

        if (res.ok) {
          const { data } = await safeParseJsonResponse(res);
          if (data && data.success && data.serverVerified) {
            const usernameTaken = Boolean(cleanUser && data.usernameChecked && data.usernameTaken);
            const emailTaken = Boolean(cleanEmail && data.emailChecked && data.emailTaken);

            // Silently sync local cache if server confirms the email is free, without ever letting localStorage influence availability
            if (cleanEmail && data.emailChecked && data.emailTaken === false) {
              try {
                freeEmailFromLocalRegistries(cleanEmail);
              } catch {}
            }

            return {
              usernameTaken,
              emailTaken,
              serverVerified: true,
            };
          }
        } else {
          const { data: errData } = await safeParseJsonResponse(res);
          if (res.status === 403 && (errData?.botBlocked || errData?.isBot || errData?.tokenExpired)) {
            this.clearHandshakeToken();
            return {
              usernameTaken: false,
              emailTaken: false,
              serverVerified: false,
              botBlocked: Boolean(errData?.botBlocked || errData?.isBot),
              tokenExpired: Boolean(errData?.tokenExpired),
              errorMessage: errData?.error,
            };
          }
        }
      } catch {} finally {
        if (internalTimeout !== undefined) clearTimeout(internalTimeout);
        if (signal && onExternalAbort) {
          signal.removeEventListener('abort', onExternalAbort);
        }
      }

      return { usernameTaken: false, emailTaken: false, serverVerified: false };
    };
    if (signal) {
      return runCheck();
    }
    const availKey = `checkAvail:${cleanUser}:${cleanEmail}:${cleanUserId}:${cleanExEmail}:${cleanExUser}`;
    return dedupeRead(availKey, runCheck);
  },


  /**
   * Helper to fetch with automatic background retry (resolves cold starts & temporary 502/503 hiccups)
   */
  async _fetchWithRetry(
    url: string,
    options: RequestInit,
    retries = 2,
    delayMs = 600
  ): Promise<{ ok: boolean; status: number; text: string; data: any }> {
    let lastError: any = null;
    let lastStatus = 0;
    let lastText = '';

    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, options);
        lastStatus = res.status;
        const text = await res.text();
        lastText = text;

        let data: any = null;
        try {
          data = JSON.parse(text);
        } catch {}

        // If response is valid JSON or standard client error (4xx), return immediately
        if (data && typeof data === 'object') {
          return { ok: res.ok, status: res.status, text, data };
        }

        if (res.ok) {
          return { ok: true, status: res.status, text, data };
        }

        // If status >= 500 (e.g. cold start, proxy gateway timeout), wait and retry
        if (res.status >= 500 && attempt < retries) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }

        return { ok: false, status: res.status, text, data };
      } catch (err: any) {
        lastError = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
      }
    }

    return {
      ok: false,
      status: lastStatus,
      text: lastText || lastError?.message || '',
      data: null,
    };
  },

  /**
   * 1. Register: Registers account in Cloudflare KV storage (or server) and enables immediate login access
   */
  async registerInit(params: {
    username: string;
    email: string;
    password: string;
    name: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
    fax_number?: string;
    botToken?: string;
    lang?: string;
  }): Promise<AuthResponse> {
    const cleanUser = params.username.trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = params.email.trim().toLowerCase();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    const cleanParams = {
      ...params,
      username: cleanUser,
      email: cleanEmail,
      name: params.name.trim(),
    };

    // Direct registration on Server (100% server-authoritative uniqueness & storage; never gated by localStorage)
    authSessionTransitionInFlight += 1;
    try {
      const controller = new AbortController();
      const timerId = setTimeout(() => controller.abort(), 8000);

      const res = await fetch('/api/auth/register-init', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'x-device-id': getOrCreateDeviceId(),
          ...(params.lang ? { 'x-lang': params.lang } : {}),
        },
        credentials: 'include',
        body: JSON.stringify(cleanParams),
        signal: controller.signal,
      });

      clearTimeout(timerId);

      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      if (!res.ok) {
        return {
          success: false,
          error: data?.error
            ? safeString(data.error)
            : data?.message
            ? safeString(data.message)
            : res.status === 409
            ? 'الحساب موجود بالفعل. يرجى تسجيل الدخول بدلاً من ذلك.'
            : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
        };
      }

      if (data && typeof data === 'object') {
        const normalized = normalizeAuthResponse(data);
        if (normalized.success && normalized.user && normalized.token) {
          this.saveSession(normalized.user, normalized.token);
          saveRegisteredUser(normalized.user, cleanParams.password);
          saveLocalCredential(cleanParams.username, cleanParams.password, normalized.user);
          saveLocalCredential(cleanParams.email, cleanParams.password, normalized.user);
          if (cleanParams.phone) saveLocalCredential(cleanParams.phone, cleanParams.password, normalized.user);

          return normalized;
        }

        return normalized;
      }
    } catch (err: any) {
      console.warn('[AuthService] registerInit direct attempt failed:', err);
    } finally {
      authSessionTransitionInFlight = Math.max(0, authSessionTransitionInFlight - 1);
    }

    return {
      success: false,
      error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
    };
  },

  /**
   * Send Email Verification OTP (6-digit code via Gmail SMTP)
   */
  async sendVerifyEmailOtp(userId: string, email?: string, username?: string): Promise<{ success: boolean; message?: string; error?: string }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    const cleanUserId = String(userId || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanUsername = String(username || '').trim().toLowerCase().replace(/^@+/, '');

    const endpoints = ['/api/auth/send-verify-email-otp'];
    for (const endpoint of endpoints) {
      try {
        const result = await this._fetchWithRetry(
          endpoint,
          {
            method: 'POST',
            headers: getAuthHeadersSnapshot(),
            credentials: 'include',
            body: JSON.stringify({ userId: cleanUserId, email: cleanEmail, username: cleanUsername }),
          },
          1,
          800
        );

        if (result.status === 404) {
          continue;
        }

        if (result.data && typeof result.data === 'object') {
          return {
            success: Boolean(result.data.success),
            message: result.data.message ? safeString(result.data.message) : undefined,
            error: result.data.error ? safeString(result.data.error) : (result.data.success ? undefined : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'),
          };
        }

        if (!result.ok) {
          const errMsg = result.data?.error || 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً';
          return { success: false, error: safeString(errMsg) };
        }
      } catch (err: any) {
        console.warn(`[Auth] sendVerifyEmailOtp attempt on ${endpoint} failed:`, err);
      }
    }

    return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
  },

  /**
   * Confirm Email Verification OTP (6-digit code) and mark verified in session & cloud storage
   */
  async confirmVerifyEmailOtp(userId: string, otp: string, email?: string, username?: string): Promise<AuthResponse> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    const endpoints = ['/api/auth/confirm-verify-email-otp'];
    const cleanUsername = String(username || '').trim().toLowerCase().replace(/^@+/, '');
    for (const endpoint of endpoints) {
      try {
        const result = await this._fetchWithRetry(
          endpoint,
          {
            method: 'POST',
            headers: getAuthHeadersSnapshot(),
            credentials: 'include',
            body: JSON.stringify({ userId, otp, email, username: cleanUsername }),
          },
          1,
          800
        );

        if (result.status === 404) continue;

        if (result.data && typeof result.data === 'object') {
          const data = result.data;
          if (data && data.success && data.user) {
            const currentSession = this.getCurrentSession();
            const updatedUser: AuthUser = {
              ...(currentSession?.user || {}),
              ...data.user,
              emailVerified: true,
            };
            this.saveSession(updatedUser, data.token || currentSession?.token || '');

            return {
              success: true,
              message: safeString(data.message) || 'تم تأكيد البريد الإلكتروني بنجاح ✓',
              user: updatedUser,
            };
          }
          return normalizeAuthResponse(data);
        }
      } catch (err: any) {
        console.warn(`[Auth] confirmVerifyEmailOtp error on ${endpoint}:`, err);
      }
    }
    return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
  },

  /**
   * 2. Register Step 2: Verify OTP received in user's email and activate account
   */
  async registerVerify(params: {
    email: string;
    otp: string;
  }): Promise<AuthResponse> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    const cleanEmail = params.email.trim().toLowerCase();
    const cleanOtp = params.otp.trim();

    const endpoints = ['/api/auth/register-verify', '/api/auth/verify-otp'];

    authSessionTransitionInFlight += 1;
    try {
      for (const endpoint of endpoints) {
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'x-device-id': getOrCreateDeviceId(),
            },
            credentials: 'include',
            body: JSON.stringify({ email: cleanEmail, otp: cleanOtp }),
          });

          if (res.status === 404) continue;

          const text = await res.text();
          let data: any = null;
          try {
            data = JSON.parse(text);
          } catch {}

          if (data && typeof data === 'object') {
            const normalized = normalizeAuthResponse(data);
            if (normalized.success && normalized.user && normalized.token) {
              this.saveSession(normalized.user, normalized.token);
            }
            return normalized;
          }
        } catch (err: any) {
          console.warn('[AuthService] registerVerify attempt failed:', err);
        }
      }
    } finally {
      authSessionTransitionInFlight = Math.max(0, authSessionTransitionInFlight - 1);
    }

    return {
      success: false,
      error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
    };
  },

  /**
   * 3. Register: Resend OTP to user's email
   */
  async registerResendOtp(email: string, idempotencyKey?: string): Promise<AuthResponse> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    const cleanEmail = email.trim().toLowerCase();
    const effResendKey = idempotencyKey || `resend_${createUuidV4()}`;
    const endpoints = ['/api/auth/register-resend-otp', '/api/auth/resend-otp'];

    for (const endpoint of endpoints) {
      let sawNon404Response = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'x-device-id': getOrCreateDeviceId(),
              'x-idempotency-key': effResendKey,
            },
            credentials: 'include',
            body: JSON.stringify({ email: cleanEmail, idempotencyKey: effResendKey }),
          });

          if (res.status === 404) break;
          sawNon404Response = true;

          const text = await res.text();
          let data: any = null;
          try {
            data = JSON.parse(text);
          } catch {}

          if (data && typeof data === 'object') {
            return normalizeAuthResponse(data);
          }

          if (attempt === 0 && res.status >= 500) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          break;
        } catch (err: any) {
          console.warn(`[AuthService] registerResendOtp attempt ${attempt + 1} failed:`, err);
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
        }
      }
      if (sawNon404Response) break;
    }

    return {
      success: false,
      error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
    };
  },


  /**
   * Login: Signs in via Server endpoint (fast and authoritative) with safe cloud fallbacks
   */
  async login(params: {
    identifier: string;
    password: string;
    totpCode?: string;
    fax_number?: string;
    botToken?: string;
  }): Promise<AuthResponse> {
    const cleanId = params.identifier.trim().toLowerCase();

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }

    authSessionTransitionInFlight += 1;
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'x-device-id': getOrCreateDeviceId(),
        },
        credentials: 'include',
        body: JSON.stringify(params),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      let data: any = null;
      try {
        data = JSON.parse(text);
      } catch {}

      if (data && data.retiredEmail) {
        if (cleanId.includes('@')) {
          freeEmailFromLocalRegistries(cleanId, data.newEmail);
        }
        return normalizeAuthResponse(data);
      }

      if (res.status === 403 || data?.isBot) {
        return normalizeAuthResponse(data || { success: false, error: 'تم حظر الطلب مؤقتاً، يرجى إكمال التحقق البشري والمحاولة مجدداً' });
      }

      if (res.ok && data && data.success && data.user && data.token) {
        const normalized = normalizeAuthResponse(data);
        if (normalized.user && normalized.token) {
          saveRegisteredUser(normalized.user);
          this.saveSession(normalized.user, normalized.token);
          if (cleanId.includes('@')) {
            unretireEmailLocally(cleanId);
          }
        }
        return normalized;
      }

      if (data && typeof data === 'object') {
        return normalizeAuthResponse(data);
      }
    } catch (err: any) {
      console.warn('[Auth] Server login fetch error or timeout:', err);
    } finally {
      authSessionTransitionInFlight = Math.max(0, authSessionTransitionInFlight - 1);
    }

    return {
      success: false,
      error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
    };
  },


  /**
   * Change Password Method 1: With Old Password
   */
  async changePasswordDirect(params: {
    userId: string;
    oldPassword: string;
    newPassword: string;
    confirmPassword: string;
    email?: string;
    username?: string;
    totpCode?: string;
    botToken?: string;
    stepUpToken?: string;
    lang?: string;
  }): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    requires2FA?: boolean;
    stepUpRequired?: boolean;
    subAccountForbidden?: boolean;
  }> {
    const isEn = params.lang === 'en';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: isEn
          ? 'No internet connection. Please check your network and try again.'
          : 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    try {
      const executeChangePassword = async (tok?: string) => {
        const extraHeaders: Record<string, string> = {};
        if (params.botToken) extraHeaders['x-bot-token'] = params.botToken;
        if (tok) extraHeaders['x-step-up-token'] = tok;
        if (params.lang) extraHeaders['x-lang'] = params.lang;
        const reqHeaders = getAuthHeadersSnapshot(Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined);
        const res = await fetch('/api/auth/change-password-direct', {
          method: 'POST',
          headers: reqHeaders,
          credentials: 'include',
          body: JSON.stringify(tok ? { ...params, stepUpToken: tok } : params),
        });
        const { data: parsedServerRes, isNonJson } = await safeParseJsonResponse(res);
        const serverRes = isNonJson ? null : parsedServerRes;
        return { res, serverRes };
      };
      let { res, serverRes } = await executeChangePassword(params.stepUpToken);
      if (res.status === 403 && serverRes?.stepUpRequired && !params.stepUpToken) {
        const autoTok = await this.resolveBiometricStepUp(serverRes?.action || 'CHANGE_PASSWORD', params.userId);
        if (autoTok) {
          ({ res, serverRes } = await executeChangePassword(autoTok));
        }
      }
      if (serverRes && serverRes.success) {
        if (typeof serverRes.token === 'string' && serverRes.token.trim()) {
          const cleanTok = serverRes.token.trim();
          const curUid = String(this.getCurrentSession()?.user?.id || '').trim().toLowerCase();
          const paramUid = String(params.userId || '').trim().toLowerCase();
          if (curUid && (!paramUid || paramUid === curUid)) {
            setInMemoryTokenForUser(curUid, cleanTok);
          } else if (paramUid) {
            inMemoryTokensByUserId.set(paramUid, cleanTok);
          } else {
            setInMemoryTokenForUser(undefined, cleanTok);
          }
        }
        return {
          ...serverRes,
          success: true,
          message: serverRes.message ? safeString(serverRes.message) : (isEn ? 'Password changed successfully ✓' : 'تم تغيير كلمة المرور بنجاح ✓'),
        };
      }

      return {
        success: false,
        requires2FA: Boolean(serverRes?.requires2FA),
        stepUpRequired: Boolean(serverRes?.stepUpRequired),
        subAccountForbidden: Boolean(serverRes?.subAccountForbidden || serverRes?.subAccountPrivilegeEscalationBlocked),
        error: serverRes?.error
          ? safeString(serverRes.error)
          : (isEn ? 'Weak internet connection or unable to reach the server. Please try again.' : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'),
      };
    } catch (err: any) {
      return {
        success: false,
        error: isEn
          ? 'Weak internet connection or unable to reach the server. Please try again.'
          : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
      };
    }
  },

  /**
   * Change Password Method 2 Step 1: Send Reset OTP to registered email
   */
  async sendPasswordResetOtp(params: {
    userId?: string;
    email?: string;
    username?: string;
    lang?: string;
  }): Promise<{ success: boolean; message?: string; error?: string; email?: string; code?: string }> {
    const isEn = params.lang === 'en';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: isEn
          ? 'No internet connection. Please check your network and try again.'
          : 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    try {
      const reqHeaders = getAuthHeadersSnapshot(params.lang ? { 'x-lang': params.lang } : undefined);
      const res = await fetch('/api/auth/send-reset-otp', {
        method: 'POST',
        headers: reqHeaders,
        credentials: 'include',
        body: JSON.stringify(params),
      });
      const { data: parsedData, isNonJson } = await safeParseJsonResponse(res);
      const data = isNonJson ? null : parsedData;
      if (!data || typeof data !== 'object') {
        return {
          success: false,
          error: isEn
            ? 'Weak internet connection or unable to reach the server. Please try again.'
            : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
        };
      }
      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error
          ? safeString(data.error)
          : (!data?.success ? (isEn ? 'Weak internet connection or unable to reach the server. Please try again.' : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً') : undefined),
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return {
        success: false,
        error: isEn
          ? 'Weak internet connection or unable to reach the server. Please try again.'
          : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
      };
    }
  },

  /**
   * Change Password Method 2 Step 2: Confirm OTP and set new password
   */
  async resetPasswordWithOtp(params: {
    userId?: string;
    email?: string;
    username?: string;
    otp: string;
    newPassword: string;
    confirmPassword: string;
    botToken?: string;
    lang?: string;
  }): Promise<{ success: boolean; message?: string; error?: string }> {
    const isEn = params.lang === 'en';
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: isEn
          ? 'No internet connection. Please check your network and try again.'
          : 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    try {
      const extraHeaders: Record<string, string> = {};
      if (params.botToken) extraHeaders['x-bot-token'] = params.botToken;
      if (params.lang) extraHeaders['x-lang'] = params.lang;
      const reqHeaders = getAuthHeadersSnapshot(Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined);
      const res = await fetch('/api/auth/reset-password-with-otp', {
        method: 'POST',
        headers: reqHeaders,
        credentials: 'include',
        body: JSON.stringify(params),
      });
      const { data: parsedData, isNonJson } = await safeParseJsonResponse(res);
      const data = isNonJson ? null : parsedData;

      if (data && data.success) {
        if (typeof data.token === 'string' && data.token.trim()) {
          const cleanTok = data.token.trim();
          const curUid = String(this.getCurrentSession()?.user?.id || '').trim().toLowerCase();
          const paramUid = String(params.userId || '').trim().toLowerCase();
          if (curUid && (!paramUid || paramUid === curUid)) {
            setInMemoryTokenForUser(curUid, cleanTok);
          } else if (paramUid) {
            inMemoryTokensByUserId.set(paramUid, cleanTok);
          }
        }
        return {
          ...data,
          success: true,
          message: data.message ? safeString(data.message) : (isEn ? 'Password changed successfully ✓' : 'تم تغيير كلمة المرور بنجاح ✓'),
        };
      }

      return {
        ...(data || {}),
        success: false,
        error: data?.error
          ? safeString(data.error)
          : (isEn ? 'Weak internet connection or unable to reach the server. Please try again.' : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً'),
      };
    } catch (err: any) {
      return {
        success: false,
        error: isEn
          ? 'Weak internet connection or unable to reach the server. Please try again.'
          : 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
      };
    }
  },

  /**
   * Change Email Step 1: Send OTP strictly via Server (0% localStorage dependency)
   */
  async sendEmailChangeOtp(params: {
    userId: string;
    newEmail: string;
    currentEmail?: string;
    username?: string;
    name?: string;
    currentPassword?: string;
    isUnverified?: boolean;
    lang?: string;
    stepUpToken?: string;
    botToken?: string;
  }): Promise<{ success: boolean; message?: string; error?: string; currentEmail?: string; recipientEmail?: string; code?: string; isUnverified?: boolean; requiresPassword?: boolean; invalidPassword?: boolean; stepUpRequired?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    try {
      const executeReq = async (tok?: string) => {
        const res = await fetch('/api/auth/send-email-change-otp', {
          method: 'POST',
          headers: getAuthHeadersSnapshot({
            'x-lang': params.lang || 'ar',
            ...(params.botToken ? { 'x-bot-token': params.botToken } : {}),
            ...(tok ? { 'x-step-up-token': tok } : {}),
          }),
          credentials: 'include',
          body: JSON.stringify(tok ? { ...params, stepUpToken: tok } : params),
        });
        const { data } = await safeParseJsonResponse(res);
        return { res, data };
      };
      let { res, data } = await executeReq(params.stepUpToken);
      if (res.status === 403 && data?.stepUpRequired && !params.stepUpToken) {
        const autoTok = await this.resolveBiometricStepUp(data?.action || 'CHANGE_EMAIL', params.userId);
        if (autoTok) {
          ({ res, data } = await executeReq(autoTok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      return {
        ...data,
        success: Boolean(data?.success),
        stepUpRequired: Boolean(data?.stepUpRequired),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  /**
   * Change Email Step 2: Verify OTP strictly on Server and sync local session ONLY from Server response
   */
  async verifyEmailChange(params: {
    userId: string;
    otp: string;
    currentEmail?: string;
    username?: string;
    newEmail?: string;
    lang?: string;
    stepUpToken?: string;
  }): Promise<{ success: boolean; user?: AuthUser; retiredOldEmail?: string; message?: string; error?: string; stepUpRequired?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }
    try {
      const executeVerify = async (tok?: string) => {
        const res = await fetch('/api/auth/verify-email-change', {
          method: 'POST',
          headers: getAuthHeadersSnapshot({
            'x-lang': params.lang || 'ar',
            ...(tok ? { 'x-step-up-token': tok } : {}),
          }),
          credentials: 'include',
          body: JSON.stringify(tok ? { ...params, stepUpToken: tok } : params),
        });
        const { data } = await safeParseJsonResponse(res);
        return { res, data };
      };
      let { res, data } = await executeVerify(params.stepUpToken);
      if (res.status === 403 && data?.stepUpRequired && !params.stepUpToken) {
        const autoTok = await this.resolveBiometricStepUp(data?.action || 'CHANGE_EMAIL', params.userId);
        if (autoTok) {
          ({ res, data } = await executeVerify(autoTok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }

      if (res.ok && data && data.success && data.user) {
        const cleanReqUid = (params.userId || '').trim().toLowerCase();
        const serverUser: AuthUser = data.user;
        const retiredOld = data.retiredOldEmail ? String(data.retiredOldEmail).trim().toLowerCase() : '';
        const callerOld = (params.currentEmail || '').trim().toLowerCase();

        this.updateSessionUser({
          email: serverUser.email,
          emailVerified: Boolean(serverUser.emailVerified),
        });

        const oldCandidates = new Set<string>();
        if (retiredOld && !areEmailsEqual(retiredOld, serverUser.email)) oldCandidates.add(retiredOld);
        if (callerOld && !areEmailsEqual(callerOld, serverUser.email)) oldCandidates.add(callerOld);
        if (Array.isArray((serverUser as any).previousEmails)) {
          for (const pe of (serverUser as any).previousEmails) {
            if (pe && !areEmailsEqual(pe, serverUser.email)) {
              oldCandidates.add(String(pe).trim().toLowerCase());
            }
          }
        }

        if (oldCandidates.size > 0) {
          for (const oldE of oldCandidates) {
            freeEmailFromLocalRegistries(oldE, serverUser.email, serverUser.id, serverUser.username);
          }
        } else {
          freeEmailFromLocalRegistries('', serverUser.email, serverUser.id, serverUser.username);
        }

        try {
          const rawAccs = safeProtectedGet('fairshare_user_accounts_v1');
          if (rawAccs) {
            const parsedAccs = JSON.parse(rawAccs);
            if (Array.isArray(parsedAccs)) {
              let changedAccs = false;
              for (const a of parsedAccs) {
                if (
                  a &&
                  ((serverUser.id && String(a.id || '').toLowerCase() === String(serverUser.id).toLowerCase()) ||
                   (cleanReqUid && String(a.id || '').toLowerCase() === cleanReqUid))
                ) {
                  a.email = serverUser.email;
                  a.emailVerified = Boolean(serverUser.emailVerified);
                  a.mode = 'ONLINE';
                  changedAccs = true;
                }
              }
              if (changedAccs) {
                safeProtectedSet('fairshare_user_accounts_v1', JSON.stringify(parsedAccs));
              }
            }
          }
        } catch {}

        saveRegisteredUser(serverUser);
      }

      return {
        ...data,
        success: Boolean(data?.success),
        error: data?.error ? safeString(data.error) : undefined,
        message: data?.message ? safeString(data.message) : undefined,
      };
    } catch (err: any) {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  /**
   * Updates user profile (Name, Phone, Age, AvatarColor) and syncs across Server and Session
   */
  async updateProfile(params: {
    userId: string;
    name?: string;
    phone?: string;
    age?: number;
    avatarColor?: string;
    avatarImage?: string | null;
    email?: string;
    username?: string;
    pinCode?: string | null;
    patternPath?: number[] | null;
    biometricsEnabled?: boolean;
    currentPassword?: string;
    stepUpToken?: string;
  }): Promise<{ success: boolean; user?: AuthUser; message?: string; error?: string; stepUpRequired?: boolean; requiresPassword?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        success: false,
        error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً',
      };
    }

    try {
      const executeUpdate = async (tok?: string) => {
        const bodyStr = JSON.stringify({ ...params, ...(tok ? { stepUpToken: tok } : {}) });
        const r = await fetchWithInteractiveTimeout('/api/auth/update-profile', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(tok ? { 'x-step-up-token': tok } : undefined),
          credentials: 'include',
          body: bodyStr,
        });
        const { data: d } = await safeParseJsonResponse(r);
        return { res: r, data: d };
      };

      let { res, data } = await executeUpdate(params.stepUpToken);
      if (res.status === 403 && data?.stepUpRequired && !params.stepUpToken) {
        const autoTok = await this.resolveBiometricStepUp('UPDATE_SECURITY_LOCK', params.userId);
        if (autoTok) {
          ({ res, data } = await executeUpdate(autoTok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (res.ok && data && data.success && data.user) {
        this.updateSessionUser(data.user);
        return {
          success: true,
          user: data.user,
          message: data.message ? safeString(data.message) : 'تم حفظ البيانات بنجاح ✓',
        };
      }

      if (!res.ok || data?.success === false) {
        return {
          success: false,
          stepUpRequired: Boolean(data?.stepUpRequired),
          requiresPassword: Boolean(data?.requiresPassword),
          error: data?.error || 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
        };
      }

      if (params.avatarImage !== undefined) {
        return {
          success: false,
          error: data?.error || 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
        };
      }

      // Fallback only when server responded OK without full user object
      const updatedFields: Partial<AuthUser> = {
        ...(params.name !== undefined ? { name: params.name.trim() } : {}),
        ...(params.phone !== undefined ? { phone: params.phone.trim() || undefined } : {}),
        ...(params.age !== undefined ? { age: params.age } : {}),
        ...(params.avatarColor !== undefined ? { avatarColor: params.avatarColor } : {}),
      };
      this.updateSessionUser(updatedFields);

      return {
        success: true,
        user: this.getCurrentSession()?.user,
        message: 'تم حفظ البيانات بنجاح ✓',
      };
    } catch {
      return {
        success: false,
        error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً',
      };
    }
  },

  /**
   * Syncs contacts and transactions to the server and Cloudflare Edge KV cloud database.
   * STRICT: PIN code and pattern are excluded!
   */
  async backupLedger(params: BackupLedgerParams): Promise<SyncResponse> {
    const queueKey = `${params.userId || 'anon'}_${params.accountId || 'acc'}`;

    const sendBackupRequest = async (payloadParams: BackupLedgerParams, queuedAt: number = Date.now(), preferKeepAlive: boolean = false): Promise<SyncResponse> => {
      const requestStartedAt = Math.max(Date.now(), queuedAt);
      const requestStartedSeq = unloadBackupSeq;
      if (isBackupScopeCancelled(payloadParams.userId, payloadParams.accountId, queuedAt)) {
        return { success: false, error: 'Backup cancelled' };
      }
      const fullBodyStr = JSON.stringify(payloadParams);
      const isUnderLimit = utf8ByteLength(fullBodyStr) <= 60 * 1024;
      let bodyStr = fullBodyStr;
      let usedCompactFallback = Boolean(payloadParams.preserveExistingAvatars);
      let canKeepAlive = Boolean(preferKeepAlive && isUnderLimit);
      if (preferKeepAlive && !isUnderLimit) {
        const compactParams = buildCompactUnloadFallback(payloadParams);
        const compactBodyStr = JSON.stringify(compactParams);
        bodyStr = compactBodyStr;
        usedCompactFallback = true;
        canKeepAlive = utf8ByteLength(compactBodyStr) <= 60 * 1024;
      }
      const attemptFetch = async (): Promise<{ result: SyncResponse; transient: boolean }> => {
        const res = await fetchWithInteractiveTimeout('/api/sync/backup', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(),
          credentials: 'include',
          body: bodyStr,
          ...(canKeepAlive ? { keepalive: true } : {}),
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
          return {
            ...(data || {}),
            success: false,
            statusCode: res.status,
            accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
            sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
            forceLogout: Boolean(data?.forceLogout || data?.accountDeleted),
          };
        }
        if (res.ok && data?.success && !isNonJson && !usedCompactFallback) {
          clearPendingUnloadBackup(payloadParams.userId, payloadParams.accountId, requestStartedAt, requestStartedSeq);
        }
        const transient = (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson);
        return {
          transient,
          result: {
            ...(data || {}),
            success: Boolean(res.ok && data?.success && !isNonJson),
            statusCode: res.status,
            ...(transient ? { retryable: true } : {}),
            ...(!res.ok || isNonJson
              ? {
                  error: getPoliteApiErrorMessage(
                    res.status,
                    data?.error,
                    'تعذر حفظ النسخة الاحتياطية على السيرفر، سيتم إعادة المحاولة تلقائياً.',
                    'Unable to save backup on server; will retry automatically.'
                  ),
                }
              : {}),
            ...(res.status === 413 ? { payloadTooLarge: true } : {}),
            ...(res.status === 429 ? { rateLimitExceeded: true } : {}),
            ...(res.status === 403 ? { forbidden: true } : {}),
          },
        };
      };

      const maxAttempts = 2;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (isBackupScopeCancelled(payloadParams.userId, payloadParams.accountId, queuedAt)) {
          return { success: false, error: 'Backup cancelled' };
        }
        try {
          const { result, transient } = await attemptFetch();
          if (transient && attempt + 1 < maxAttempts && !pendingBackups.has(queueKey)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          return result;
        } catch {
          if (isBackupScopeCancelled(payloadParams.userId, payloadParams.accountId, queuedAt)) {
            return { success: false, error: 'Backup cancelled' };
          }
          if (attempt + 1 < maxAttempts && !pendingBackups.has(queueKey)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          return {
            success: false,
            retryable: true,
            error: getPoliteApiErrorMessage(
              503,
              '',
              'تعذر حفظ النسخة الاحتياطية على السيرفر، سيتم إعادة المحاولة تلقائياً.',
              'Unable to save backup on server; will retry automatically.'
            ),
          };
        }
      }
      return {
        success: false,
        retryable: true,
        error: getPoliteApiErrorMessage(
          503,
          '',
          'تعذر حفظ النسخة الاحتياطية على السيرفر، سيتم إعادة المحاولة تلقائياً.',
          'Unable to save backup on server; will retry automatically.'
        ),
      };
    };

    const mergePendingSlot = (prev: PendingBackupSlot | undefined, nextParams: BackupLedgerParams, resolve: (r: SyncResponse) => void): PendingBackupSlot => {
      const nowMs = Date.now();
      if (!prev) {
        return { params: nextParams, resolvers: [resolve], queuedAt: nowMs };
      }
      const activeIds = new Set(
        (nextParams.contacts || []).map((c) => String(c?.id || '').trim().toLowerCase()).filter(Boolean)
      );
      const activeNames = new Set(
        (nextParams.contacts || []).map((c) => String(c?.name || '').trim().toLowerCase().replace(/^@+/, '')).filter(Boolean)
      );
      const mergedDelTxs = Array.from(new Set([
        ...(prev.params.deletedTransactionIds || []),
        ...(nextParams.deletedTransactionIds || []),
      ]));
      const mergedDelContacts = Array.from(new Set([
        ...(prev.params.deletedContactIds || []).filter((k) => {
          const cleanK = String(k || '').trim().toLowerCase().replace(/^@+/, '');
          return cleanK && !activeIds.has(cleanK) && !activeNames.has(cleanK);
        }),
        ...(nextParams.deletedContactIds || []),
      ]));
      return {
        params: {
          ...nextParams,
          deletedTransactionIds: mergedDelTxs,
          deletedContactIds: mergedDelContacts,
        },
        resolvers: [...prev.resolvers, resolve],
        queuedAt: nowMs,
        ...(prev.preferKeepAlive ? { preferKeepAlive: true } : {}),
      };
    };

    return new Promise<SyncResponse>((resolve) => {
      pendingBackups.set(queueKey, mergePendingSlot(pendingBackups.get(queueKey), params, resolve));
      if (activeBackupLoops.has(queueKey)) {
        return;
      }
      activeBackupLoops.add(queueKey);
      (async () => {
        try {
          while (pendingBackups.has(queueKey)) {
            const slot = pendingBackups.get(queueKey)!;
            pendingBackups.delete(queueKey);
            const result = isBackupScopeCancelled(slot.params.userId, slot.params.accountId, slot.queuedAt)
              ? { success: false, error: 'Backup cancelled' }
              : await sendBackupRequest(slot.params, slot.queuedAt, Boolean(slot.preferKeepAlive));
            for (const resFn of slot.resolvers) {
              try {
                resFn(result);
              } catch {}
            }
          }
        } finally {
          while (pendingBackups.has(queueKey)) {
            const remaining = pendingBackups.get(queueKey)!;
            pendingBackups.delete(queueKey);
            const res = isBackupScopeCancelled(remaining.params.userId, remaining.params.accountId, remaining.queuedAt)
              ? { success: false, error: 'Backup cancelled' }
              : await sendBackupRequest(remaining.params, remaining.queuedAt, Boolean(remaining.preferKeepAlive));
            for (const resFn of remaining.resolvers) {
              try {
                resFn(res);
              } catch {}
            }
          }
          activeBackupLoops.delete(queueKey);
        }
      })();
    });
  },

  /**
   * Directly syncs wallet cash balance and currencies to server in real time
   */
  async syncWalletCash(params: {
    userId: string;
    accountId?: string;
    walletCash?: number;
    expectedWalletCashVersion?: number;
    currency?: CurrencyCode;
    walletCurrency?: CurrencyCode;
    secondaryCurrency?: CurrencyCode;
    mode?: AppSyncMode;
    idempotencyKey?: string;
  }): Promise<{ success: boolean; walletCash?: number; walletCashUpdatedAt?: number; walletCashVersion?: number; walletCurrency?: CurrencyCode; conflict?: boolean; staleWalletVersion?: boolean; error?: string }> {
    const effWalletKey = params.idempotencyKey || `wc_${createUuidV4()}`;
    const bodyStr = JSON.stringify({ ...params, idempotencyKey: effWalletKey });
    const execSync = async () => {
      const res = await fetchWithInteractiveTimeout('/api/sync/wallet-cash', {
        method: 'POST',
        headers: getAuthHeadersSnapshot({ 'x-idempotency-key': effWalletKey }),
        credentials: 'include',
        body: bodyStr,
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { res, data, isNonJson } = await execSync();
        if (!res.ok && attempt === 0 && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok) {
          return {
            success: false,
            ...(res.status === 409 || data?.conflict ? { conflict: true } : {}),
            ...(data?.staleWalletVersion ? { staleWalletVersion: true } : {}),
            error: getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر مزامنة رصيد المحفظة مع الخادم', 'Unable to sync wallet balance with server'),
          };
        }
        return {
          success: Boolean(data?.success),
          ...(typeof data?.walletCash === 'number' ? { walletCash: data.walletCash } : {}),
          ...(typeof data?.walletCashUpdatedAt === 'number' ? { walletCashUpdatedAt: data.walletCashUpdatedAt } : {}),
          ...(typeof data?.walletCashVersion === 'number' ? { walletCashVersion: data.walletCashVersion } : {}),
          ...(data?.walletCurrency ? { walletCurrency: data.walletCurrency } : {}),
        };
      } catch {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return { success: false };
      }
    }
    return { success: false };
  },

  async restoreLedger(params: {
    userId: string;
    accountId: string;
    mode: AppSyncMode;
    useDelta?: boolean;
    sinceVersion?: string;
    omitAvatars?: boolean;
  }): Promise<SyncResponse> {
    const callerManagesVersion = params.sinceVersion !== undefined;
    const versionKey = `ledger:${params.userId}:${params.accountId}:${params.mode}`;
    const effSinceVersion = callerManagesVersion
      ? (params.sinceVersion || '')
      : (params.useDelta ? (syncVersionCache.get(versionKey) || '') : '');
    const dedupeKey = `restoreLedger:${params.userId}:${params.accountId}:${params.mode}:${params.useDelta ? 'd' : 'f'}:${effSinceVersion}`;
    return dedupeRead(dedupeKey, async () => {
      const requestPayload: Record<string, any> = {
        userId: params.userId,
        accountId: params.accountId,
        mode: params.mode,
      };
      if (effSinceVersion) {
        requestPayload.sinceVersion = effSinceVersion;
      }
      if (params.useDelta) {
        const knownHashes = getKnownAvatarHashesForUser(params.userId, 120);
        if (Object.keys(knownHashes).length > 0) {
          requestPayload.knownAvatarHashes = knownHashes;
        }
      }
      if (params.omitAvatars) requestPayload.omitAvatars = true;

      const execRestore = async () => {
        const res = await fetch('/api/sync/restore', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(undefined, params.userId),
          credentials: 'include',
          body: JSON.stringify(requestPayload),
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const { res, data, isNonJson } = await execRestore();
          if (!res.ok && attempt === 0 && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
            return {
              ...data,
              success: false,
              accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
              sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
              forceLogout: Boolean(data?.forceLogout || data?.accountDeleted),
            };
          }
          if (!res.ok) {
            return {
              ...data,
              success: false,
              error: getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر استرجاع السجلات من السيرفر', 'Unable to restore records from server'),
            };
          }
          if (!callerManagesVersion && data?.success && typeof data.syncVersion === 'string' && data.syncVersion) {
            syncVersionCache.set(versionKey, data.syncVersion);
          }
          if (data?.success && !data.unchanged && Array.isArray(data.contacts)) {
            const hashes = (data.avatarHashes && typeof data.avatarHashes === 'object') ? data.avatarHashes : {};
            data.contacts = data.contacts.map((c: any) => {
              if (!c) return c;
              const isLocalC =
                c.isFriend === false ||
                c.isOnlineLocal === true ||
                String(c.id || '').startsWith('c-online-local-') ||
                String(c.id || '').startsWith('c-local-');
              if (isLocalC) return c;
              const uClean = String(c.username || c.name || '').trim().toLowerCase().replace(/^@+/, '').replace(/@+$/, '');
              const digest = uClean ? hashes[uClean] : '';
              if (c.avatarImage && uClean && digest) {
                recordCachedAvatar(params.userId, uClean, digest, c.avatarImage);
                return c;
              }
              if (c.avatarUnchanged && !c.avatarImage && uClean) {
                const cached = getCachedAvatar(params.userId, uClean);
                if (cached) {
                  const { avatarUnchanged: _u, ...rest } = c;
                  return { ...rest, avatarImage: cached };
                }
              }
              return c;
            });
          }
          return data;
        } catch {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          return {
            success: false,
            error: getPoliteApiErrorMessage(503, '', 'تعذر استرجاع السجلات من السيرفر', 'Unable to restore records from server'),
          };
        }
      }
      return {
        success: false,
        error: getPoliteApiErrorMessage(503, '', 'تعذر استرجاع السجلات من السيرفر', 'Unable to restore records from server'),
      };
    });
  },


  /**
   * Create an online transaction and dispatch email notification to counterparty
   */
  /**
   * Pre-flight size check for payloads to avoid network waste and 413 crashes
   */
  checkPayloadSize(data: any, limitBytes: number = 5 * 1024 * 1024, isArabic: boolean = true): { valid: boolean; size: number; error?: string } {
    try {
      const json = JSON.stringify(data);
      const size = new Blob([json]).size;
      if (size > limitBytes) {
        return {
          valid: false,
          size,
          error: isArabic
            ? 'حجم البيانات يتجاوز الحد الأقصى المسموح به للإرسال (الحد الأقصى 5 ميجابايت)'
            : 'Data size exceeds the maximum allowed limit for sending (maximum 5MB)',
        };
      }
      return { valid: true, size };
    } catch {
      return { valid: true, size: 0 };
    }
  },

  /**
   * Create an online transaction with idempotency key and exponential retry on network drops
   */
  async createOnlineTransaction(params: {
    senderUserId: string;
    senderUsername: string;
    senderName: string;
    targetUsername: string;
    transaction: any;
    idempotencyKey?: string;
    stepUpToken?: string;
  }): Promise<{
    success: boolean;
    targetUserFound?: boolean;
    emailSent?: boolean;
    message?: string;
    transaction?: any;
    walletCash?: number;
    walletCashUpdatedAt?: number;
    walletCashVersion?: number;
    isIdempotentReplay?: boolean;
    payloadTooLarge?: boolean;
    error?: string;
    pendingLimitReached?: boolean;
    quotaExceeded?: boolean;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    offline?: boolean;
    timeout?: boolean;
    rateLimitExceeded?: boolean;
    statusCode?: number;
    retryable?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return {
        success: false,
        offline: true,
        retryable: false,
        error: offlineMsg,
        message: offlineMsg,
      };
    }
    // 1. Pre-flight payload limit check
    const sizeCheck = this.checkPayloadSize(params);
    if (!sizeCheck.valid) {
      return {
        success: false,
        payloadTooLarge: true,
        error: sizeCheck.error,
        message: sizeCheck.error,
      };
    }

    const idempotencyKey =
      params.idempotencyKey ||
      params.transaction?.idempotencyKey ||
      `idemp_${params.transaction?.id || 'tx'}_${createUuidV4()}`;
    params.idempotencyKey = idempotencyKey;
    if (params.transaction && typeof params.transaction === 'object') {
      params.transaction.idempotencyKey = idempotencyKey;
    }

    let attempt = 0;
    const maxAttempts = 3;
    let delayMs = 300;
    let activeStepUpToken = params.stepUpToken;

    while (attempt < maxAttempts) {
      try {
        const headers = getAuthHeadersSnapshot({
          'x-idempotency-key': idempotencyKey,
          ...(activeStepUpToken ? { 'x-step-up-token': activeStepUpToken } : {}),
        });
        const bodyStr = JSON.stringify(activeStepUpToken ? { ...params, stepUpToken: activeStepUpToken } : params);
        const res = await fetchWithInteractiveTimeout('/api/transactions/create-online', {
          method: 'POST',
          headers,
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        if (res.status === 403 && data?.stepUpRequired && !activeStepUpToken) {
          const autoTok = await this.resolveBiometricStepUp(data?.action || 'CREATE_TRANSACTION', params.senderUserId);
          if (autoTok) {
            activeStepUpToken = autoTok;
            attempt++;
            continue;
          }
        }
        if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
          return {
            success: false,
            accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
            sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
            error: data?.error ? safeString(data.error) : undefined,
          };
        }
        if (!res.ok || isNonJson) {
          const isTransient = isTransientHttpOrPayloadError(res.status, data, isNonJson);
          if (isTransient && attempt + 1 < maxAttempts) {
            attempt++;
            await new Promise((r) => setTimeout(r, delayMs));
            delayMs *= 2;
            continue;
          }
          const politeErr = getPoliteApiErrorMessage(
            res.status,
            data?.error || data?.message,
            'تعذر إرسال المعاملة أونلاين',
            'Unable to create online transaction'
          );
          return {
            ...data,
            success: false,
            statusCode: res.status,
            retryable: isTransient,
            rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
            error: politeErr,
            message: politeErr,
          };
        }
        return data;
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) {
          return buildInteractiveCatchFailure(
            err,
            'تعذر إرسال إشعار المعاملة أونلاين',
            'Unable to send online transaction'
          );
        }
        attempt++;
        if (attempt >= maxAttempts) {
          const msg = getActiveAppLanguage() !== 'en'
            ? 'تعذر إرسال إشعار المعاملة أونلاين بعد عدة محاولات بسبب انقطاع الاتصال'
            : 'Unable to send online transaction after several attempts due to connection drop';
          return { success: false, retryable: true, error: msg, message: msg };
        }
        await new Promise((r) => setTimeout(r, delayMs));
        delayMs *= 2;
      }
    }

    const fallbackMsg = getActiveAppLanguage() !== 'en'
      ? 'تعذر إرسال إشعار المعاملة أونلاين'
      : 'Unable to send online transaction';
    return { success: false, error: fallbackMsg, message: fallbackMsg };
  },

  /**
   * Confirm or reject an online transaction with mutual verification
   */
  async respondOnlineTransaction(params: {
    responderUsername: string;
    senderUsername: string;
    targetUsername?: string;
    actionType: 'CONFIRM' | 'REJECT' | 'CANCEL';
    transactionId: string;
    amount?: number;
    currency?: string;
    reason?: string;
    skipSenderRefund?: boolean;
    stepUpToken?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{
    success: boolean;
    message?: string;
    finalStatus?: string;
    conflict?: boolean;
    authoritativeTransaction?: Transaction;
    authoritativeStatus?: string;
    txVersion?: number;
    statusCode?: number;
    error?: string;
    walletCash?: number;
    walletCashUpdatedAt?: number;
    walletCashVersion?: number;
    transaction?: Transaction;
    updatedDebts?: Transaction[];
    deletedNotificationIds?: string[];
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
  }> {
    const lang = getActiveAppLanguage();
    const isAr = lang !== 'en';
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return {
        success: false,
        offline: true,
        retryable: false,
        error: offlineMsg,
        message: offlineMsg,
      };
    }

    const effIdempKey =
      params.idempotencyKey ||
      `resp_${params.actionType}_${params.transactionId}_${createUuidV4()}`;

    const sanitizeRespondErr = (rawErr: unknown, statusCode: number): string => {
      if (statusCode === 429) {
        return isAr
          ? 'تم تجاوز حد الطلبات مؤقتاً، يرجى الانتظار لحظات ثم المحاولة مجدداً.'
          : 'Too many requests right now, please wait a moment and try again.';
      }
      const msg = typeof rawErr === 'string' ? rawErr.trim() : '';
      const lower = msg.toLowerCase();
      const looksInternalOrRaw =
        !msg ||
        lower.includes('distributed lock') ||
        lower.includes('development') ||
        lower.includes('syntaxerror') ||
        lower.includes('unexpected token') ||
        lower.includes('econn') ||
        lower.includes('vercel') ||
        lower.includes('<!doctype') ||
        lower.includes('<html') ||
        msg.startsWith('<') ||
        statusCode >= 500;
      if (looksInternalOrRaw) {
        if (lower.includes('distributed lock') || statusCode === 503 || statusCode === 502 || statusCode === 504) {
          return isAr
            ? 'الخادم مشغول حالياً بمعالجة عمليات متزامنة، يرجى المحاولة بعد لحظات'
            : 'Server is busy processing concurrent transactions, please try again shortly.';
        }
        return isAr
          ? 'تعذر تأكيد الرد في السيرفر حالياً، يرجى المحاولة مجدداً'
          : 'Could not verify response with server right now, please try again.';
      }
      return msg;
    };

    try {
      const executeRespond = async (tok?: string) => {
        const bodyPayload = {
          ...params,
          idempotencyKey: effIdempKey,
          ...(typeof params.expectedTxVersion === 'number' ? { expectedTxVersion: params.expectedTxVersion } : {}),
          ...(tok ? { stepUpToken: tok } : {}),
          lang,
        };
        const bodyStr = JSON.stringify(bodyPayload);
        const res = await fetchWithInteractiveTimeout('/api/transactions/respond-online', {
          method: 'POST',
          headers: getAuthHeadersSnapshot({
            'x-idempotency-key': effIdempKey,
            ...(tok ? { 'x-step-up-token': tok } : {}),
          }),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let effectiveStepUpTok = params.stepUpToken;
      const runRespondWithOneTransientRetry = async (tok?: string): Promise<{ res: Response; data: any; isNonJson: boolean }> => {
        try {
          const first = await executeRespond(tok);
          if (first.res.status === 429) {
            return first;
          }
          if ((!first.res.ok || first.isNonJson) && isTransientHttpOrPayloadError(first.res.status, first.data, first.isNonJson)) {
            await new Promise((r) => setTimeout(r, 320));
            return await executeRespond(tok);
          }
          return first;
        } catch (err) {
          if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, 320));
          return await executeRespond(tok);
        }
      };

      let { res, data, isNonJson } = await runRespondWithOneTransientRetry(effectiveStepUpTok);
      if (res.status === 403 && data?.stepUpRequired && !effectiveStepUpTok) {
        const uid = this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'RESPOND_TRANSACTION', uid) : undefined;
        if (autoTok) {
          effectiveStepUpTok = autoTok;
          ({ res, data, isNonJson } = await runRespondWithOneTransientRetry(effectiveStepUpTok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (res.status === 409 || data?.conflict) {
        const authTx = (data?.authoritativeTransaction || data?.transaction) as Transaction | undefined;
        const authStatus = (data?.authoritativeStatus || data?.finalStatus || authTx?.status) as string | undefined;
        const resolvedVer =
          typeof data?.txVersion === 'number'
            ? data.txVersion
            : typeof authTx?.txVersion === 'number'
            ? authTx.txVersion
            : undefined;
        return {
          ...data,
          success: false,
          conflict: true,
          statusCode: 409,
          ...(authTx ? { authoritativeTransaction: authTx, transaction: authTx } : {}),
          ...(authStatus ? { authoritativeStatus: authStatus, finalStatus: authStatus } : {}),
          ...(typeof resolvedVer === 'number' ? { txVersion: resolvedVer } : {}),
          ...(typeof data?.walletCash === 'number' ? { walletCash: data.walletCash } : {}),
          ...(typeof data?.walletCashUpdatedAt === 'number' ? { walletCashUpdatedAt: data.walletCashUpdatedAt } : {}),
          ...(typeof data?.walletCashVersion === 'number' ? { walletCashVersion: data.walletCashVersion } : {}),
          error: sanitizeRespondErr(data?.error || (isAr ? 'تم البت في هذه المعاملة مسبقاً' : 'Conflict'), res.status),
          message: sanitizeRespondErr(data?.error || data?.message, res.status),
        };
      }
      if (!res.ok || isNonJson) {
        const is429 = res.status === 429;
        const safeErr = sanitizeRespondErr(data?.error || data?.message, res.status);
        return {
          ...data,
          success: false,
          statusCode: res.status,
          retryable: is429 ? false : isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || is429),
          error: safeErr,
          message: safeErr,
        };
      }
      return data;
    } catch (err) {
      if (isAbortTimeoutError(err)) {
        const timeoutMsg = isAr
          ? 'انتهت مهلة انتظار رد السيرفر، يرجى المحاولة مرة أخرى.'
          : 'Request timed out waiting for server response, please try again.';
        return {
          success: false,
          timeout: true,
          retryable: true,
          message: timeoutMsg,
          error: timeoutMsg,
        };
      }
      if (isOfflineNetworkFastFail()) {
        const offMsg = getOfflineFastFailMessage();
        return {
          success: false,
          offline: true,
          retryable: false,
          message: offMsg,
          error: offMsg,
        };
      }
      const msg = isAr
        ? 'الخادم مشغول حالياً أو الاتصال غير مستقر، يرجى المحاولة مرة أخرى بعد لحظات.'
        : 'Server is temporarily busy or unreachable, please try again shortly.';
      return {
        success: false,
        retryable: true,
        message: msg,
        error: msg,
      };
    }
  },

  /**
   * Edit a pending transaction before counterparty approval
   */
  async editPendingTransaction(params: {
    transactionId: string;
    accountId?: string;
    senderUsername: string;
    targetUsername?: string;
    newAmount?: number;
    newCurrency?: string;
    newNote?: string;
    newDueDate?: string;
    newReasons?: string[];
    modId?: string;
    modifiedAt?: string;
    stepUpToken?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    walletCash?: number;
    transaction?: Transaction;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effEditPendKey = params.idempotencyKey || params.modId || `ep_${params.transactionId}_${createUuidV4()}`;
    try {
      const executeEditPend = async (tok?: string) => {
        const bodyStr = JSON.stringify({ ...params, idempotencyKey: effEditPendKey, ...(tok ? { stepUpToken: tok } : {}) });
        const res = await fetchWithInteractiveTimeout('/api/transactions/edit-pending', {
          method: 'POST',
          headers: getAuthHeadersSnapshot({
            'x-idempotency-key': effEditPendKey,
            ...(tok ? { 'x-step-up-token': tok } : {}),
          }),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeStepUpTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      try {
        ({ res, data, isNonJson } = await executeEditPend(activeStepUpTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await executeEditPend(activeStepUpTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeStepUpTok) {
        const uid = this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'EDIT_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeStepUpTok = autoTok;
          ({ res, data, isNonJson } = await executeEditPend(activeStepUpTok));
        }
      }
      if ((!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await executeEditPend(activeStepUpTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر تعديل المعاملة المعلقة', 'Unable to edit pending transaction');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر تعديل المعاملة المعلقة', 'Unable to edit pending transaction');
    }
  },

  /**
   * Delete a Direct Cashflow (Income / Expense) transaction across server ledgers.
   * Note: Attempting to delete any Debt transaction is strictly rejected by server with HTTP 403.
   */
  async deleteDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transactionId: string;
    mode?: string;
    stepUpToken?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{
    success: boolean;
    deletedCount?: number;
    debtDeletionForbidden?: boolean;
    walletCash?: number;
    message?: string;
    error?: string;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const idempKey = params.idempotencyKey || `del_${params.transactionId}_${createUuidV4()}`;
    try {
      const sendReq = async (stepUpToken?: string) => {
        const extraHeaders: Record<string, string> = { 'x-idempotency-key': idempKey };
        if (stepUpToken) extraHeaders['x-step-up-token'] = stepUpToken;
        const bodyStr = JSON.stringify({
          ...params,
          idempotencyKey: idempKey,
          ...(stepUpToken ? { stepUpToken } : {}),
        });
        const res = await fetchWithInteractiveTimeout('/api/transactions/delete-direct', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, status: res.status, data, isNonJson };
      };
      let activeStepUpTok = params.stepUpToken;
      let current: { res: Response; status: number; data: any; isNonJson: boolean };
      try {
        current = await sendReq(activeStepUpTok);
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeStepUpTok);
      }
      if (current.status === 403 && current.data?.stepUpRequired && !activeStepUpTok) {
        const token = await apiService.resolveBiometricStepUp(current.data?.action || 'DELETE_TRANSACTION', params.userId);
        if (token) {
          activeStepUpTok = token;
          current = await sendReq(activeStepUpTok);
        }
      }
      if ((!current.res.ok || current.isNonJson) && isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeStepUpTok);
      }
      if (current.status === 401 && (current.data?.accountDeleted || current.data?.sessionRevoked || current.data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(current.data?.accountDeleted || current.data?.forceLogout),
          sessionRevoked: Boolean(current.data?.sessionRevoked || current.data?.forceLogout),
          error: current.data?.error ? safeString(current.data.error) : undefined,
        };
      }
      if (!current.res.ok || current.isNonJson) {
        const politeErr = getPoliteApiErrorMessage(current.status, current.data?.error || current.data?.message, 'تعذر حذف المعاملة من السيرفر', 'Unable to delete transaction from server');
        return {
          ...current.data,
          success: false,
          statusCode: current.status,
          conflict: Boolean(current.status === 409 || current.data?.conflict),
          retryable: isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson),
          rateLimitExceeded: Boolean(current.data?.rateLimitExceeded || current.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return current.data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر حذف المعاملة من السيرفر', 'Unable to delete transaction from server');
    }
  },

  /**
   * Edit a Direct Cashflow (Income / Expense) transaction across server ledgers.
   */
  async editDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transactionId: string;
    updates: {
      contactName?: string;
      flowType?: 'INCOME' | 'EXPENSE';
      originalAmount?: number;
      signedAmount?: number;
      originalCurrency?: string;
      note?: string;
      dueDate?: string;
      reasons?: string[];
      category?: string;
    };
    walletCash?: number;
    mode?: AppSyncMode;
    modId?: string;
    modifiedAt?: string;
    stepUpToken?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{
    success: boolean;
    updatedCount?: number;
    walletCash?: number;
    transaction?: Transaction;
    message?: string;
    error?: string;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effEditDirKey = params.idempotencyKey || params.modId || `ed_${params.transactionId}_${createUuidV4()}`;
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({
          ...params,
          idempotencyKey: effEditDirKey,
          ...(tok ? { stepUpToken: tok } : {}),
        });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effEditDirKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/edit-direct', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeStepUpTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      try {
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeStepUpTok) {
        const uid = params.userId || this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'EDIT_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeStepUpTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
        }
      }
      if ((!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر تعديل المعاملة على السيرفر', 'Unable to edit transaction on server');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر تعديل المعاملة على السيرفر', 'Unable to edit transaction on server');
    }
  },

  /**
   * Modify a Confirmed Debt transaction amount with smart asymmetric bilateral rules
   */
  async modifyConfirmedDebt(params: {
    transactionId: string;
    accountId?: string;
    actorUsername: string;
    counterpartyUsername?: string;
    actionType: 'PROPOSE_OR_APPLY' | 'ACCEPT' | 'REJECT' | 'CANCEL';
    newAmount?: number;
    currency?: string;
    newNote?: string;
    newReasons?: string[];
    newDueDate?: string;
    reason?: string;
    modId?: string;
    modifiedAt?: string;
    requestedAt?: string;
    requireApproval?: boolean;
    fromNegotiation?: boolean;
    stepUpToken?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{
    success: boolean;
    appliedImmediately?: boolean;
    requiresApproval?: boolean;
    status?: string;
    previousAmount?: number;
    newAmount?: number;
    deltaAmount?: number;
    currency?: string;
    walletCash?: number;
    serverWalletApplied?: boolean;
    pendingAmountModification?: any;
    transaction?: Transaction;
    deletedNotificationIds?: string[];
    message?: string;
    error?: string;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effModDebtKey = params.idempotencyKey || params.modId || `md_${params.actionType}_${params.transactionId}_${createUuidV4()}`;
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({
          ...params,
          idempotencyKey: effModDebtKey,
          ...(tok ? { stepUpToken: tok } : {}),
        });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effModDebtKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/modify-debt', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeStepUpTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      try {
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeStepUpTok) {
        const uid = this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'EDIT_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeStepUpTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
        }
      }
      if ((!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeStepUpTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر إرسال تعديل مبلغ الدين للسيرفر', 'Unable to submit debt modification');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر إرسال تعديل مبلغ الدين للسيرفر', 'Unable to submit debt modification');
    }
  },

  /**
   * Partial Repayment with Strict Overpayment Prohibition & Cross-Currency Support
   */
  async partialRepayDebt(params: {
    debtTransactionId: string;
    payerUsername: string;
    recipientUsername: string;
    paymentAmount: number;
    currency?: string;
    paymentCurrency?: string;
    exchangeRate?: number;
    note?: string;
    isCreditorWaiver?: boolean;
    actorUsername?: string;
    counterpartyUsername?: string;
    clientRepaymentId?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
    waiverTransaction?: Transaction;
    stepUpToken?: string;
  }): Promise<{
    success: boolean;
    originalAmount?: number;
    remainingAmount?: number;
    settledAmount?: number;
    dueDate?: string;
    isSettled?: boolean;
    alreadySettled?: boolean;
    overpaymentBlocked?: boolean;
    exceedsDebt?: boolean;
    excessAmount?: number;
    repaymentHistory?: any[];
    message?: string;
    error?: string;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effClientRepaymentId = params.clientRepaymentId || params.idempotencyKey || `rep_${createUuidV4()}`;
    const payloadBase = { ...params, clientRepaymentId: effClientRepaymentId, idempotencyKey: effClientRepaymentId };
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify(tok ? { ...payloadBase, stepUpToken: tok } : payloadBase);
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effClientRepaymentId,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/partial-repayment', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      try {
        ({ res, data, isNonJson } = await sendReq(activeTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeTok) {
        const uid = this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'SETTLE_DEBT', uid) : undefined;
        if (autoTok) {
          activeTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(activeTok));
        }
      }
      if ((!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر معالجة سداد الدين', 'Unable to process debt repayment');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر معالجة سداد الدين', 'Unable to process debt repayment');
    }
  },

  /**
   * Authoritatively create a direct cashflow or direct debt on the server and apply wallet delta
   */
  async createDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transaction: Transaction;
    localContact?: Contact;
    mode?: AppSyncMode;
    stepUpToken?: string;
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    idempotent?: boolean;
    transaction?: Transaction;
    walletCash?: number;
    serverWalletApplied?: boolean;
    serverWalletDelta?: number;
    serverWalletCurrency?: string;
    insufficientWalletCash?: boolean;
    duplicateBlocked?: boolean;
    quotaExceeded?: boolean;
    activeLimitReached?: boolean;
    contactQuotaExceeded?: boolean;
    networkError?: boolean;
    statusCode?: number;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    error?: string;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, networkError: true, offline: true, retryable: false, error: offlineMsg };
    }
    const effCreateDirKey = params.idempotencyKey || (params.transaction as any)?.idempotencyKey || `cd_${params.transaction?.id || 'tx'}_${createUuidV4()}`;
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({
          ...params,
          idempotencyKey: effCreateDirKey,
          ...(tok ? { stepUpToken: tok } : {}),
        });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effCreateDirKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/create-direct', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await sendReq(activeTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeTok) {
        const uid = params.userId || this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'CREATE_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(activeTok));
        }
      } else if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر حفظ المعاملة المباشرة على السيرفر', 'Unable to save direct transaction');
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
        };
      }
      return {
        ...(data || {}),
        success: Boolean(res.ok && data?.success),
      };
    } catch (err) {
      return {
        ...buildInteractiveCatchFailure(err, 'تعذر حفظ المعاملة المباشرة على السيرفر', 'Unable to save direct transaction'),
        networkError: !isAbortTimeoutError(err),
      };
    }
  },

  /**
   * Synchronize a batch of offline-queued direct cashflow / direct debt transactions atomically
   */
  async syncDirectTransactionsBatch(params: {
    userId: string;
    accountId?: string;
    username?: string;
    mode?: AppSyncMode;
    lang?: string;
    stepUpToken?: string;
    idempotencyKey?: string;
    items: Array<{
      opId: string;
      accountId?: string;
      transaction: Transaction;
      localContact?: Contact;
    }>;
  }): Promise<{
    success: boolean;
    results?: Array<{
      opId?: string;
      txId: string;
      accountId?: string;
      status: 'APPLIED' | 'IDEMPOTENT' | 'REJECTED';
      transaction?: Transaction;
      walletCash?: number;
      reasonCode?: string;
      error?: string;
    }>;
    walletCashByAccount?: Record<string, number>;
    primaryWalletCash?: number;
    appliedCount?: number;
    idempotentCount?: number;
    rejectedCount?: number;
    stepUpRequired?: boolean;
    action?: string;
    frozen?: boolean;
    statusCode?: number;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    retryAfter?: number;
    networkError?: boolean;
    offline?: boolean;
    timeout?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    error?: string;
  }> {
    if (!params.items || params.items.length === 0) {
      return {
        success: true,
        results: [],
        walletCashByAccount: {},
        appliedCount: 0,
        idempotentCount: 0,
        rejectedCount: 0,
      };
    }
    if (isOfflineNetworkFastFail()) {
      return {
        success: false,
        networkError: true,
        offline: true,
        retryable: false,
        error: getOfflineFastFailMessage(),
      };
    }
    try {
      const effBatchKey = params.idempotencyKey || `batch_${params.items.map((i) => i.opId).filter(Boolean).slice(0, 3).join('_') || createUuidV4()}`;
      const sendBatchReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({ ...params, idempotencyKey: effBatchKey, ...(tok ? { stepUpToken: tok } : {}) });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effBatchKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/sync-direct-batch', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };

      let activeTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await sendBatchReq(activeTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendBatchReq(activeTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeTok) {
        const uid = params.userId || this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'CREATE_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeTok = autoTok;
          ({ res, data, isNonJson } = await sendBatchReq(activeTok));
        }
      } else if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendBatchReq(activeTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          statusCode: res.status,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر الوصول للسيرفر لمزامنة المعاملات المباشرة', 'Unable to sync direct transactions batch');
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          ...(res.status === 429 ? { rateLimitExceeded: true } : {}),
          error: politeErr,
        };
      }
      return {
        ...(data || {}),
        success: Boolean(res.ok && data?.success),
        statusCode: res.status,
        ...(res.status === 429 ? { rateLimitExceeded: true } : {}),
      };
    } catch (err) {
      return {
        ...buildInteractiveCatchFailure(err, 'تعذر الوصول للسيرفر لمزامنة المعاملات المباشرة', 'Unable to sync direct transactions batch'),
        networkError: !isAbortTimeoutError(err),
      };
    }
  },

  /**
   * Authoritatively settle direct debts or dated direct cashflows on the server
   */
  async settleDirectTransaction(params: {
    userId: string;
    accountId?: string;
    username?: string;
    transactionId?: string;
    debtAmount?: number;
    paymentAmount?: number;
    paymentCurrency?: string;
    exchangeRate?: number;
    clientRepaymentId?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
    note?: string;
    settlements?: Array<{
      transactionId: string;
      debtAmount?: number;
      paymentAmount?: number;
      paymentCurrency?: string;
      exchangeRate?: number;
      clientRepaymentId?: string;
      note?: string;
    }>;
    mode?: AppSyncMode;
    stepUpToken?: string;
  }): Promise<{
    success: boolean;
    settledCount?: number;
    walletCash?: number;
    insufficientWalletCash?: boolean;
    peerSettleRequired?: boolean;
    immutableError?: boolean;
    networkError?: boolean;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    error?: string;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, networkError: true, offline: true, retryable: false, error: offlineMsg };
    }
    const batchFallbackId = `rep_dir_${createUuidV4()}`;
    const normalizedSettlements = Array.isArray(params.settlements)
      ? params.settlements.map((it, idx) => ({
          ...it,
          clientRepaymentId: it.clientRepaymentId || `${batchFallbackId}_${idx}`,
        }))
      : undefined;
    const effTopRepId = params.clientRepaymentId || params.idempotencyKey || (!normalizedSettlements ? batchFallbackId : undefined);
    const idempHeader = params.idempotencyKey || effTopRepId || normalizedSettlements?.[0]?.clientRepaymentId || batchFallbackId;
    const payloadBase = {
      ...params,
      idempotencyKey: idempHeader,
      ...(effTopRepId ? { clientRepaymentId: effTopRepId } : {}),
      ...(normalizedSettlements ? { settlements: normalizedSettlements } : {}),
    };
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify(tok ? { ...payloadBase, stepUpToken: tok } : payloadBase);
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': idempHeader,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/settle-direct', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      try {
        ({ res, data, isNonJson } = await sendReq(activeTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeTok) {
        const uid = params.userId || this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'SETTLE_DEBT', uid) : undefined;
        if (autoTok) {
          activeTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(activeTok));
        }
      }
      if ((!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(activeTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر تسوية المعاملة المباشرة على السيرفر', 'Unable to settle direct transaction');
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
        };
      }
      return {
        ...(data || {}),
        success: Boolean(res.ok && data?.success),
      };
    } catch (err) {
      return {
        ...buildInteractiveCatchFailure(err, 'تعذر تسوية المعاملة المباشرة على السيرفر', 'Unable to settle direct transaction'),
        networkError: !isAbortTimeoutError(err),
      };
    }
  },




  /**
   * Saves and syncs user accounts (profiles) list to Server & Cloudflare KV
   */
  async saveUserAccounts(userId: string, accounts: UserAccount[], stepUpToken?: string, idempotencyKey?: string): Promise<boolean> {
    if (!userId || !Array.isArray(accounts)) return false;
    const effAccKey = idempotencyKey || `acc_${createUuidV4()}`;

    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({ userId, accounts, idempotencyKey: effAccKey, ...(tok ? { stepUpToken: tok } : {}) });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effAccKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/sync/accounts', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let effectiveTok = stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !effectiveTok) {
        const autoTok = await this.resolveBiometricStepUp(data?.action || 'UPDATE_SECURITY_LOCK', userId);
        if (autoTok) {
          effectiveTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(effectiveTok));
        }
      } else if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      }
      return Boolean(res.ok && !isNonJson && data?.success);
    } catch {
      return false;
    }
  },

  /**
   * Retrieves user accounts (profiles) list from Server & Cloudflare KV
   */
  async getUserAccounts(userId: string): Promise<UserAccount[] | null> {
    if (!userId) return null;
    return dedupeRead(`getUserAccounts:${userId}`, async () => {
      const maxAttempts = 2;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const res = await fetch('/api/sync/get-accounts', {
            method: 'POST',
            headers: getAuthHeadersSnapshot(),
            credentials: 'include',
            body: JSON.stringify({ userId }),
          });
          const { data, isNonJson } = await safeParseJsonResponse(res);
          if (res.ok && !isNonJson && data && data.success && data.hasData && Array.isArray(data.accounts) && data.accounts.length > 0) {
            return data.accounts;
          }
          if (attempt + 1 < maxAttempts && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          break;
        } catch {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
        }
      }

      return null;
    });
  },

  /**
   * Validates user session token against server password revocation timestamps
   */
  async validateSession(token?: string): Promise<{ valid: boolean; sessionRevoked?: boolean; accountDeleted?: boolean; error?: string }> {
    const activeToken = token || this.getCurrentSession()?.token || '';
    if (!activeToken && !this.getCurrentSession()?.user) return { valid: false, error: 'No active session token' };
    const tokKey = activeToken ? activeToken.slice(-16) : (this.getCurrentSession()?.user?.id || 'cookie');
    return dedupeRead(`validateSession:${tokKey}`, async () => {
      const maxAttempts = 2;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const res = await fetch('/api/auth/validate-session', {
            method: 'POST',
            headers: getAuthHeadersSnapshot(activeToken ? { Authorization: `Bearer ${activeToken}` } : undefined),
            credentials: 'include',
            body: JSON.stringify(activeToken ? { token: activeToken } : {}),
          });
          const { data, isNonJson } = await safeParseJsonResponse(res);
          if (res.status === 401 && (data?.sessionRevoked || data?.accountDeleted || data?.forceLogout)) {
            this.clearSession();
            return {
              valid: false,
              sessionRevoked: true,
              accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
              error: data?.error ? safeString(data.error) : undefined,
            };
          }
          if (attempt + 1 < maxAttempts && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          if (isNonJson || res.status >= 500) {
            return { valid: true };
          }
          return { valid: Boolean(data?.valid !== false), error: data?.error ? safeString(data.error) : undefined };
        } catch {
          if (attempt + 1 < maxAttempts) {
            await new Promise((r) => setTimeout(r, 320));
            continue;
          }
          return { valid: true }; // Network tolerance fallback
        }
      }
      return { valid: true };
    });
  },

  /**
   * Fetches an in-app randomized anti-bot challenge ("أنا لست روبوتًا")
   */
  async getBotChallenge(): Promise<{
    challengeId?: string;
    question?: string;
    questionEn?: string;
    prompt?: string;
    challengeSvg?: string;
    turnstileSiteKey?: string;
    turnstileRequired?: boolean;
    error?: string;
    rateLimitExceeded?: boolean;
  } | null> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return null;
    }
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch('/api/auth/bot-challenge', {
          credentials: 'include',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        });
        const { data: parsedData, isNonJson } = await safeParseJsonResponse(res);
        const data = isNonJson ? null : parsedData;
        if (data && data.success && data.challengeId) {
          return data;
        }
        if (data && typeof data === 'object' && data.error) {
          return {
            error: safeString(data.error),
            rateLimitExceeded: Boolean(data.rateLimitExceeded),
          };
        }
        if (attempt + 1 < maxAttempts && res.status >= 500) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return null;
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return null;
      }
    }
    return null;
  },

  /**
   * Verifies an in-app anti-bot challenge
   */
  async verifyBotChallenge(
    challengeId: string,
    answer: number,
    telemetry?: any,
    turnstileToken?: string
  ): Promise<{ success: boolean; token?: string; error?: string; isBot?: boolean }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      const headers = getAuthHeadersSnapshot({ 'Content-Type': 'application/json' });
      const res = await fetch('/api/auth/verify-bot-challenge', {
        method: 'POST',
        headers,
        cache: 'no-store',
        credentials: 'include',
        body: JSON.stringify({
          challengeId,
          answer,
          telemetry,
          ...(turnstileToken ? { turnstileToken } : {}),
        }),
      });
      const { data: parsedData, isNonJson } = await safeParseJsonResponse(res);
      const data = isNonJson ? null : parsedData;
      if (!data || typeof data !== 'object') {
        return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
      }
      return {
        success: Boolean(data?.success && data?.verified),
        token: data?.token,
        error: data?.error ? safeString(data.error) : undefined,
        isBot: Boolean(data?.isBot),
      };
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  /**
   * Extends or requests extension of debt deadline online
   */
  async extendDebtOnline(params: {
    transactionId: string;
    accountId?: string;
    requestedBy: string;
    newDueDate: string;
    actionType: 'DIRECT_EXTEND' | 'REQUEST' | 'ACCEPT' | 'REJECT' | 'CANCEL';
    reason?: string;
    counterpartyUsername?: string;
    extId?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
    extendedAt?: string;
    requestedAt?: string;
    stepUpToken?: string;
  }): Promise<{ success: boolean; message?: string; error?: string; statusCode?: number; conflict?: boolean; retryable?: boolean; rateLimitExceeded?: boolean; offline?: boolean; timeout?: boolean; transaction?: Transaction; deletedNotificationIds?: string[]; stepUpRequired?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effExtId = params.extId || params.idempotencyKey || `ext_${createUuidV4()}`;
    const payloadBase = { ...params, extId: effExtId, idempotencyKey: effExtId };
    try {
      const executeExtend = async (tok?: string) => {
        const bodyStr = JSON.stringify(tok ? { ...payloadBase, stepUpToken: tok } : payloadBase);
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effExtId,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/extend-debt', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await executeExtend(activeTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await executeExtend(activeTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !activeTok) {
        const uid = this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'EDIT_TRANSACTION', uid) : undefined;
        if (autoTok) {
          activeTok = autoTok;
          ({ res, data, isNonJson } = await executeExtend(activeTok));
        }
      } else if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await executeExtend(activeTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر تمديد الأجل', 'Unable to extend due date');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر تمديد الأجل', 'Unable to extend due date');
    }
  },

  /**
   * Dispatches professional debt payment reminder online
   */
  async sendDebtReminderOnline(params: {
    transactionId: string;
    originalTxId?: string;
    senderUsername: string;
    targetUsername: string;
    amount: number;
    currency: string;
    customMessage?: string;
    idempotencyKey?: string;
    expectedTxVersion?: number;
  }): Promise<{ success: boolean; message?: string; error?: string; emailSent?: boolean; statusCode?: number; conflict?: boolean; retryable?: boolean; rateLimitExceeded?: boolean; offline?: boolean; timeout?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effRemKey = params.idempotencyKey || `rem_${params.transactionId}_${createUuidV4()}`;
    const bodyStr = JSON.stringify({ ...params, idempotencyKey: effRemKey });
    const execReminder = async () => {
      const res = await fetchWithInteractiveTimeout('/api/transactions/send-debt-reminder', {
        method: 'POST',
        headers: getAuthHeadersSnapshot({ 'x-idempotency-key': effRemKey }),
        credentials: 'include',
        body: bodyStr,
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    try {
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await execReminder());
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await execReminder());
      }
      if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await execReminder());
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          statusCode: res.status,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(res.status, data?.error || data?.message, 'تعذر إرسال التنبيه عبر السيرفر', 'Unable to send reminder via server');
        return {
          ...data,
          success: false,
          statusCode: res.status,
          conflict: Boolean(res.status === 409 || data?.conflict),
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر إرسال التنبيه عبر السيرفر', 'Unable to send reminder via server');
    }
  },

  /**
   * Settle multiple debts cascading by FIFO order
   */
  async settleMultiDebtOnline(params: {
    payerUsername: string;
    recipientUsername: string;
    paymentAmount: number;
    currency?: string;
    debtTransactionIds?: string[];
    clientMultiSettleId?: string;
    idempotencyKey?: string;
    stepUpToken?: string;
  }): Promise<{
    success: boolean;
    settledTxIds?: string[];
    partiallySettledTxIds?: string[];
    totalApplied?: number;
    message?: string;
    error?: string;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effMultiId = params.clientMultiSettleId || params.idempotencyKey || `multi_${createUuidV4()}`;
    const payloadBase = { ...params, clientMultiSettleId: effMultiId, idempotencyKey: effMultiId };
    try {
      const sendReq = async (stepUpToken?: string) => {
        const bodyStr = JSON.stringify(stepUpToken ? { ...payloadBase, stepUpToken } : payloadBase);
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effMultiId,
          ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/transactions/settle-multi-debt', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, status: res.status, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let current: { res: Response; status: number; data: any; isNonJson: boolean };
      let retryUsed = false;
      try {
        current = await sendReq(activeTok);
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeTok);
      }
      if (current.status === 403 && current.data?.stepUpRequired && !activeTok) {
        const uid = apiService.getCurrentSession()?.user?.id;
        const token = uid ? await apiService.resolveBiometricStepUp(current.data?.action || 'SETTLE_DEBT', uid) : undefined;
        if (token) {
          activeTok = token;
          current = await sendReq(activeTok);
        }
      } else if (!retryUsed && (!current.res.ok || current.isNonJson) && isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeTok);
      }
      if (current.status === 401 && (current.data?.accountDeleted || current.data?.sessionRevoked || current.data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(current.data?.accountDeleted || current.data?.forceLogout),
          sessionRevoked: Boolean(current.data?.sessionRevoked || current.data?.forceLogout),
          error: current.data?.error ? safeString(current.data.error) : undefined,
        };
      }
      if (!current.res.ok || current.isNonJson) {
        const politeErr = getPoliteApiErrorMessage(current.status, current.data?.error || current.data?.message, 'تعذر معالجة السداد المتعدد', 'Unable to process multi-debt settlement');
        return {
          ...current.data,
          success: false,
          statusCode: current.status,
          conflict: Boolean(current.status === 409 || current.data?.conflict),
          retryable: isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson),
          rateLimitExceeded: Boolean(current.data?.rateLimitExceeded || current.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return current.data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر معالجة السداد المتعدد', 'Unable to process multi-debt settlement');
    }
  },

  /**
   * Bilateral Netting Engine: Automatic offset of mutual debts
   */
  async performBilateralNetting(params: {
    userA: string;
    userB: string;
    currency?: string;
    mode?: string;
    debtTransactionIds?: string[];
    clientNettingId?: string;
    idempotencyKey?: string;
    stepUpToken?: string;
  }): Promise<{
    success: boolean;
    isNetting?: boolean;
    canNet?: boolean;
    offsetAmount?: number;
    netBalance?: number;
    netDebtor?: string;
    netCreditor?: string;
    currency?: string;
    settledDebtsCount?: number;
    nettingRecord?: Transaction;
    updatedTransactions?: Transaction[];
    message?: string;
    error?: string;
    statusCode?: number;
    conflict?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    stepUpRequired?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effNetId = params.clientNettingId || params.idempotencyKey || `net_${createUuidV4()}`;
    const payloadBase = { ...params, clientNettingId: effNetId, idempotencyKey: effNetId };
    try {
      const sendReq = async (stepUpToken?: string) => {
        const bodyStr = JSON.stringify(stepUpToken ? { ...payloadBase, stepUpToken } : payloadBase);
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effNetId,
          ...(stepUpToken ? { 'x-step-up-token': stepUpToken } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/debts/netting', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, status: res.status, data, isNonJson };
      };
      let activeTok = params.stepUpToken;
      let current: { res: Response; status: number; data: any; isNonJson: boolean };
      let retryUsed = false;
      try {
        current = await sendReq(activeTok);
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeTok);
      }
      if (current.status === 403 && current.data?.stepUpRequired && !activeTok) {
        const uid = apiService.getCurrentSession()?.user?.id;
        const token = uid ? await apiService.resolveBiometricStepUp(current.data?.action || 'NETTING_SETTLEMENT', uid) : undefined;
        if (token) {
          activeTok = token;
          current = await sendReq(activeTok);
        }
      } else if (!retryUsed && (!current.res.ok || current.isNonJson) && isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        current = await sendReq(activeTok);
      }
      if (current.status === 401 && (current.data?.accountDeleted || current.data?.sessionRevoked || current.data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(current.data?.accountDeleted || current.data?.forceLogout),
          sessionRevoked: Boolean(current.data?.sessionRevoked || current.data?.forceLogout),
          error: current.data?.error ? safeString(current.data.error) : undefined,
        };
      }
      if (!current.res.ok || current.isNonJson) {
        const politeErr = getPoliteApiErrorMessage(current.status, current.data?.error || current.data?.message, 'تعذر إجراء المقاصة التلقائية', 'Unable to perform bilateral netting');
        return {
          ...current.data,
          success: false,
          statusCode: current.status,
          conflict: Boolean(current.status === 409 || current.data?.conflict),
          retryable: isTransientHttpOrPayloadError(current.status, current.data, current.isNonJson),
          rateLimitExceeded: Boolean(current.data?.rateLimitExceeded || current.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return current.data;
    } catch (err) {
      return buildInteractiveCatchFailure(err, 'تعذر إجراء المقاصة التلقائية', 'Unable to perform bilateral netting');
    }
  },

  async getWebAuthnChallenge(): Promise<{ success: boolean; challenge?: string; error?: string }> {
    try {
      const res = await fetch('/api/security/webauthn-challenge', {
        method: 'POST',
        headers: getAuthHeadersSnapshot(),
        credentials: 'include',
        body: JSON.stringify({}),
      });
      const { data } = await safeParseJsonResponse(res);
      return data?.challenge || data?.success ? data : { success: false };
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  async registerWebAuthnKey(
    credentialId: string,
    publicKeySpki: string,
    options?: { userId?: string; currentPassword?: string; stepUpToken?: string; challenge?: string; signature?: string }
  ): Promise<{ success: boolean; error?: string; stepUpRequired?: boolean; requiresPassword?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      let challenge = options?.challenge;
      let signature = options?.signature;
      const uid = options?.userId || apiService.getCurrentSession()?.user?.id;
      if (!challenge || !signature) {
        const chRes = await this.getWebAuthnChallenge();
        if (!chRes.success || !chRes.challenge) {
          return { success: false, error: chRes.error || 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
        }
        challenge = chRes.challenge;
        const sigRes = await signBiometricChallenge(challenge, uid, { skipPlatformAssertion: true });
        if (!sigRes) {
          return { success: false, error: 'تعذر التحقق من البصمة على هذا الجهاز' };
        }
        signature = sigRes.signature;
      }

      const sendReg = async (tok?: string) => {
        const res = await fetch('/api/security/webauthn-register', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(tok ? { 'x-step-up-token': tok } : undefined),
          credentials: 'include',
          body: JSON.stringify({
            credentialId,
            publicKeySpki,
            challenge,
            signature,
            ...(options?.currentPassword ? { currentPassword: options.currentPassword } : {}),
            ...(tok ? { stepUpToken: tok } : {}),
          }),
        });
        const { data } = await safeParseJsonResponse(res);
        return { res, data };
      };

      let { res, data } = await sendReg(options?.stepUpToken);
      if (res.status === 403 && data?.stepUpRequired && !options?.stepUpToken && uid) {
        const autoTok = await this.resolveBiometricStepUp('UPDATE_SECURITY_LOCK', uid);
        if (autoTok) {
          ({ res, data } = await sendReg(autoTok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      return data;
    } catch (err: any) {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  async verifyStepUp(params: {
    userId: string;
    username?: string;
    action: string;
    pinCode?: string;
    patternPath?: number[];
    biometricVerified?: boolean;
    credentialId?: string;
    signature?: string;
    challenge?: string;
  }): Promise<{
    success: boolean;
    verified?: boolean;
    stepUpToken?: string;
    status?: number;
    rateLimitExceeded?: boolean;
    retryAfter?: number;
    error?: string;
  }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      const res = await fetch('/api/security/verify-step-up', {
        method: 'POST',
        headers: getAuthHeadersSnapshot(),
        credentials: 'include',
        body: JSON.stringify(params),
      });
      const { data } = await safeParseJsonResponse(res);
      return {
        ...data,
        status: res.status,
      };
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  async resolveBiometricStepUp(action: string, userIdHint?: string): Promise<string | undefined> {
    try {
      const sess = apiService.getCurrentSession();
      if (!sess?.user && !sess?.token) return undefined;
      const uid = userIdHint || sess.user?.id;
      if (!uid) return undefined;
      const chRes = await apiService.getWebAuthnChallenge();
      if (!chRes.success || !chRes.challenge) return undefined;
      const sigRes = await signBiometricChallenge(chRes.challenge, uid);
      if (!sigRes) return undefined;
      const verifyRes = await apiService.verifyStepUp({
        userId: uid,
        action,
        biometricVerified: true,
        credentialId: sigRes.credentialId,
        signature: sigRes.signature,
        challenge: chRes.challenge,
      });
      return verifyRes.success ? verifyRes.stepUpToken : undefined;
    } catch {
      return undefined;
    }
  },

  async verifyAppUnlock(params: {
    userId?: string;
    pinCode?: string;
    patternPath?: number[];
    useBiometric?: boolean;
  }): Promise<{
    canVerifyOnline: boolean;
    verified: boolean;
    sessionExpired?: boolean;
    status?: number;
    rateLimitExceeded?: boolean;
    retryAfter?: number;
    localAssertionSkippedOrCancelled?: boolean;
    error?: string;
  }> {
    const sess = apiService.getCurrentSession();
    const uid = params.userId || sess?.user?.id;
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!isOnline || !uid) {
      return { canVerifyOnline: false, verified: false };
    }

    if (params.useBiometric) {
      const chRes = await this.getWebAuthnChallenge();
      if (!chRes.success || !chRes.challenge) {
        return { canVerifyOnline: true, verified: false, error: chRes.error };
      }
      const sigRes = await signBiometricChallenge(chRes.challenge, uid);
      if (!sigRes) {
        return { canVerifyOnline: true, verified: false, localAssertionSkippedOrCancelled: true };
      }
      const r = await this.verifyStepUp({
        userId: uid,
        action: 'APP_UNLOCK',
        biometricVerified: true,
        credentialId: sigRes.credentialId,
        signature: sigRes.signature,
        challenge: chRes.challenge,
      });
      const bioSessExpired = r.status === 401 && r.verified === undefined;
      return {
        canVerifyOnline: !bioSessExpired,
        verified: Boolean(r.success && r.verified),
        sessionExpired: bioSessExpired,
        status: r.status,
        rateLimitExceeded: Boolean(r.rateLimitExceeded || r.status === 429),
        retryAfter: r.retryAfter,
        error: r.error,
      };
    }

    const r = await this.verifyStepUp({
      userId: uid,
      action: 'APP_UNLOCK',
      ...(params.pinCode !== undefined ? { pinCode: params.pinCode } : {}),
      ...(params.patternPath !== undefined ? { patternPath: params.patternPath } : {}),
    });
    const isSessionExpired = r.status === 401 && r.verified === undefined;
    return {
      canVerifyOnline: !isSessionExpired,
      verified: Boolean(r.success && r.verified),
      sessionExpired: isSessionExpired,
      status: r.status,
      rateLimitExceeded: Boolean(r.rateLimitExceeded || r.status === 429),
      retryAfter: r.retryAfter,
      error: r.error,
    };
  },

  async enable2FA(params: { userId: string; password: string; totpCode: string; stepUpToken?: string }): Promise<{ success: boolean; twoFactorEnabled?: boolean; stepUpRequired?: boolean; requiresPassword?: boolean; accountDeleted?: boolean; sessionRevoked?: boolean; error?: string }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      const sendReq = async (tok?: string) => {
        const res = await fetch('/api/auth/2fa/enable', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(tok ? { 'x-step-up-token': tok } : undefined),
          credentials: 'include',
          body: JSON.stringify(tok ? { ...params, stepUpToken: tok } : params),
        });
        const { data } = await safeParseJsonResponse(res);
        return { res, data };
      };
      let { res, data } = await sendReq(params.stepUpToken);
      if (res.status === 403 && data?.stepUpRequired && !params.stepUpToken) {
        const tok = await apiService.resolveBiometricStepUp(data?.action || 'UPDATE_SECURITY_LOCK', params.userId);
        if (tok) {
          ({ res, data } = await sendReq(tok));
        }
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      return data;
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  /**
   * Consume Step-Up Token (Strict Single-Use Anti-Replay Guard)
   */
  async consumeStepUpToken(stepUpToken: string, action?: string): Promise<{
    success: boolean;
    consumed?: boolean;
    tokenAlreadyConsumed?: boolean;
    tokenInvalid?: boolean;
    error?: string;
  }> {
    if (!stepUpToken) {
      return { success: false, error: 'رمز التحقق مطلوب' };
    }
    if (inFlightStepUpTokens.has(stepUpToken) || consumedStepUpTokensLocal.has(stepUpToken)) {
      return {
        success: false,
        tokenAlreadyConsumed: true,
        error: 'تم استخدام رمز التحقق مسبقاً',
      };
    }
    inFlightStepUpTokens.add(stepUpToken);

    try {
      const res = await fetch('/api/security/consume-step-up', {
        method: 'POST',
        headers: getAuthHeadersSnapshot(),
        credentials: 'include',
        body: JSON.stringify({ stepUpToken, action }),
      });
      const { data } = await safeParseJsonResponse(res);
      if (res.ok && data?.success) {
        consumedStepUpTokensLocal.add(stepUpToken);
      } else if (res.status === 409 || res.status === 401 || data?.tokenAlreadyConsumed) {
        consumedStepUpTokensLocal.add(stepUpToken);
      }
      return data;
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    } finally {
      inFlightStepUpTokens.delete(stepUpToken);
    }
  },

  /**
   * Send Friend Request with 48-Hour TTL and Anti-Enumeration Protection
   */
  async sendFriendRequest(params: {
    senderUserId?: string;
    senderUsername: string;
    senderName?: string;
    senderAvatar?: string;
    targetUsername: string;
    lang?: 'ar' | 'en';
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    message?: string;
    error?: string;
    fakeSuccess?: boolean;
    alreadyFriends?: boolean;
    duplicatePending?: boolean;
    autoAccepted?: boolean;
    dailyQuotaExceeded?: boolean;
    peerDailyQuotaExceeded?: boolean;
    isBanned?: boolean;
    bannedRemainingMinutes?: number;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    statusCode?: number;
    request?: any;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const resolvedLang = params.lang || getActiveAppLanguage();
    const effFreqKey = params.idempotencyKey || `freq_${createUuidV4()}`;
    const doSend = async () => {
      const bodyStr = JSON.stringify({ ...params, lang: resolvedLang, idempotencyKey: effFreqKey });
      const res = await fetchWithInteractiveTimeout('/api/friends/send-request', {
        method: 'POST',
        headers: getAuthHeadersSnapshot({ 'x-lang': resolvedLang, 'x-idempotency-key': effFreqKey }),
        credentials: 'include',
        body: bodyStr,
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    try {
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await doSend());
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await doSend());
      }
      if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await doSend());
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(
          res.status,
          data?.error || data?.message,
          'تعذر إرسال طلب الصداقة حالياً، يرجى المحاولة بعد لحظات.',
          'Unable to send friend request right now, please try again shortly.'
        );
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(
        err,
        'تعذر إرسال طلب الصداقة حالياً، يرجى المحاولة بعد لحظات.',
        'Unable to send friend request right now, please try again shortly.'
      );
    }
  },

  /**
   * Get Pending Friend Requests (Incoming & Outgoing with 48h TTL)
   */
  async getFriendRequests(
    username: string,
    userId?: string,
    options?: { useDelta?: boolean; sinceVersion?: string; limit?: number; cursor?: string }
  ): Promise<{
    success: boolean;
    unchanged?: boolean;
    syncVersion?: string;
    incoming: any[];
    outgoing: any[];
    friends: string[];
    friendsProfiles?: any[];
    friendsTotal?: number;
    hasMoreFriends?: boolean;
    nextFriendsCursor?: string | null;
    unfriendedPeers?: string[];
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    retryable?: boolean;
    error?: string;
  }> {
    const callerManagesVersion = options?.sinceVersion !== undefined;
    const versionKey = `friends:${userId || ''}:${username.toLowerCase()}`;
    const isPaged = options?.limit !== undefined || Boolean(options?.cursor);
    const effSinceVersion = isPaged
      ? ''
      : callerManagesVersion
        ? (options?.sinceVersion || '')
        : (options?.useDelta ? (syncVersionCache.get(versionKey) || '') : '');
    const dedupeKey = isPaged
      ? `getFriendRequests:${userId || ''}:${username.toLowerCase()}:p:${options?.limit ?? ''}:${options?.cursor ?? ''}`
      : `getFriendRequests:${userId || ''}:${username.toLowerCase()}:${options?.useDelta ? 'd' : 'f'}:${effSinceVersion}`;
    return dedupeRead(dedupeKey, async () => {
    const doGet = async () => {
      const headers = getAuthHeadersSnapshot(undefined, userId);
      const query = new URLSearchParams({ username, ...(userId ? { userId } : {}) });
      if (effSinceVersion) {
        query.set('sinceVersion', effSinceVersion);
      }
      if (options?.limit !== undefined) query.set('limit', String(options.limit));
      if (options?.cursor) query.set('cursor', options.cursor);
      const requestHeaders: Record<string, string> = { ...headers };
      if (options?.useDelta && userId) {
        const knownHashes = getKnownAvatarHashesForUser(userId, 50);
        if (Object.keys(knownHashes).length > 0) {
          requestHeaders['x-avatar-hashes'] = JSON.stringify(knownHashes);
        }
      }
      const res = await fetch(`/api/friends/requests?${query.toString()}`, {
        method: 'GET',
        headers: requestHeaders,
        credentials: 'include',
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const { res, data, isNonJson } = await doGet();
        if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
          return {
            success: false,
            incoming: [],
            outgoing: [],
            friends: [],
            friendsProfiles: [],
            accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
            sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
            error: data?.error ? safeString(data.error) : undefined,
          };
        }
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson) {
          return {
            success: false,
            incoming: [],
            outgoing: [],
            friends: [],
            friendsProfiles: [],
            retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
            error: getPoliteApiErrorMessage(
              res.status,
              data?.error || data?.message,
              'تعذر جلب طلبات الصداقة حالياً.',
              'Unable to load friend requests right now.'
            ),
          };
        }
        if (!callerManagesVersion && data?.success && typeof data.syncVersion === 'string' && data.syncVersion && !isPaged) {
          syncVersionCache.set(versionKey, data.syncVersion);
        }
        if (data?.unchanged) {
          return {
            success: true,
            unchanged: true,
            syncVersion: data.syncVersion,
            incoming: [],
            outgoing: [],
            friends: [],
            friendsProfiles: [],
            friendsTotal: typeof data.friendsTotal === 'number' ? data.friendsTotal : undefined,
          };
        }
        const hashes = (data?.avatarHashes && typeof data.avatarHashes === 'object') ? data.avatarHashes : {};
        const cacheOwnerId = userId || '';
        const hydratedIncoming = Array.isArray(data?.incoming)
          ? data.incoming.map((r: any) => {
              if (!r) return r;
              const sClean = String(r.senderUsername || '').trim().toLowerCase().replace(/^@+/, '');
              const digest = sClean ? hashes[sClean] : '';
              if (r.senderAvatarImage && sClean && digest && cacheOwnerId) {
                recordCachedAvatar(cacheOwnerId, sClean, digest, r.senderAvatarImage);
                return r;
              }
              if (r.senderAvatarUnchanged && !r.senderAvatarImage && sClean && cacheOwnerId) {
                const cached = getCachedAvatar(cacheOwnerId, sClean);
                if (cached) {
                  const { senderAvatarUnchanged: _u, ...rest } = r;
                  return { ...rest, senderAvatarImage: cached };
                }
              }
              return r;
            })
          : [];
        const hydratedProfiles = Array.isArray(data?.friendsProfiles)
          ? data.friendsProfiles.map((p: any) => {
              if (!p) return p;
              const pClean = String(p.username || '').trim().toLowerCase().replace(/^@+/, '');
              const digest = pClean ? hashes[pClean] : '';
              if (p.avatarImage && pClean && digest && cacheOwnerId) {
                recordCachedAvatar(cacheOwnerId, pClean, digest, p.avatarImage);
                return p;
              }
              if (p.avatarUnchanged && !p.avatarImage && pClean && cacheOwnerId) {
                const cached = getCachedAvatar(cacheOwnerId, pClean);
                if (cached) {
                  const { avatarUnchanged: _u, ...rest } = p;
                  return { ...rest, avatarImage: cached };
                }
              }
              return p;
            })
          : [];
        return {
          success: Boolean(data?.success),
          syncVersion: data?.syncVersion,
          incoming: hydratedIncoming,
          outgoing: data?.outgoing || [],
          friends: data?.friends || [],
          friendsProfiles: hydratedProfiles,
          friendsTotal: typeof data?.friendsTotal === 'number' ? data.friendsTotal : undefined,
          hasMoreFriends: Boolean(data?.hasMoreFriends),
          nextFriendsCursor: data?.nextFriendsCursor ?? null,
          unfriendedPeers: Array.isArray(data?.unfriendedPeers) ? data.unfriendedPeers : undefined,
        };
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return {
          success: false,
          incoming: [],
          outgoing: [],
          friends: [],
          friendsProfiles: [],
          retryable: true,
          error: getPoliteApiErrorMessage(
            503,
            '',
            'تعذر جلب طلبات الصداقة حالياً.',
            'Unable to load friend requests right now.'
          ),
        };
      }
    }
    return { success: false, incoming: [], outgoing: [], friends: [], friendsProfiles: [] };
    });
  },

  /**
   * Respond to Friend Request (Accept or Reject)
   */
  async respondFriendRequest(params: {
    requestId: string;
    action: 'ACCEPT' | 'REJECT';
    username: string;
    userId?: string;
    lang?: 'ar' | 'en';
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    action?: 'ACCEPT' | 'REJECT' | 'ACCEPTED' | 'REJECTED';
    message?: string;
    friendContact?: any;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    statusCode?: number;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const resolvedLang = params.lang || getActiveAppLanguage();
    const effFrespKey = params.idempotencyKey || `fresp_${params.requestId}_${params.action}_${createUuidV4()}`;
    const doRespond = async () => {
      const bodyStr = JSON.stringify({ ...params, lang: resolvedLang, idempotencyKey: effFrespKey });
      const res = await fetchWithInteractiveTimeout('/api/friends/respond', {
        method: 'POST',
        headers: getAuthHeadersSnapshot({ 'x-lang': resolvedLang, 'x-idempotency-key': effFrespKey }),
        credentials: 'include',
        body: bodyStr,
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    try {
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await doRespond());
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await doRespond());
      }
      if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await doRespond());
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(
          res.status,
          data?.error || data?.message,
          'تعذر الرد على طلب الصداقة حالياً، يرجى المحاولة بعد لحظات.',
          'Unable to respond to friend request right now, please try again shortly.'
        );
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(
        err,
        'تعذر الرد على طلب الصداقة حالياً، يرجى المحاولة بعد لحظات.',
        'Unable to respond to friend request right now, please try again shortly.'
      );
    }
  },

  /**
   * Get Friend System Quota & Ban Status
   */
  async getFriendStatus(username: string, userId?: string): Promise<{
    success: boolean;
    remainingDailyQuota: number;
    dailyQuotaTotal: number;
    isBanned: boolean;
    bannedRemainingMinutes?: number;
    phantomAttemptsCount?: number;
    emailVerified?: boolean;
    retryable?: boolean;
    error?: string;
  }> {
    return dedupeRead(`getFriendStatus:${userId || ''}:${username.toLowerCase()}`, async () => {
    const doStatus = async () => {
      const query = new URLSearchParams({ username, ...(userId ? { userId } : {}) });
      const res = await fetch(`/api/friends/status?${query.toString()}`, {
        method: 'GET',
        headers: getAuthHeadersSnapshot(),
        credentials: 'include',
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const { res, data, isNonJson } = await doStatus();
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson) {
          return {
            success: false,
            remainingDailyQuota: 30,
            dailyQuotaTotal: 30,
            isBanned: false,
            retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
            error: getPoliteApiErrorMessage(
              res.status,
              data?.error || data?.message,
              'تعذر التحقق من حالة الأصدقاء حالياً.',
              'Unable to check friend status right now.'
            ),
          };
        }
        return data;
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return {
          success: false,
          remainingDailyQuota: 30,
          dailyQuotaTotal: 30,
          isBanned: false,
          retryable: true,
          error: getPoliteApiErrorMessage(
            503,
            '',
            'تعذر التحقق من حالة الأصدقاء حالياً.',
            'Unable to check friend status right now.'
          ),
        };
      }
    }
    return { success: false, remainingDailyQuota: 30, dailyQuotaTotal: 30, isBanned: false };
    });
  },

  /**
   * Fetch persistent online notifications from server (7-day retention unless deleted by user)
   */
  async getServerNotifications(
    username: string,
    userId?: string,
    options?: { useDelta?: boolean; sinceVersion?: string; limit?: number; cursor?: string; since?: string }
  ): Promise<{
    success: boolean;
    unchanged?: boolean;
    syncVersion?: string;
    totalCount?: number;
    unreadCount?: number;
    hasMore?: boolean;
    nextCursor?: string | null;
    notifications: any[];
    deletedIds?: string[];
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    retryable?: boolean;
    error?: string;
  }> {
    const callerManagesVersion = options?.sinceVersion !== undefined;
    const versionKey = `notifs:${userId || ''}:${username.toLowerCase()}`;
    const isPaged = options?.limit !== undefined || Boolean(options?.cursor) || Boolean(options?.since);
    const effSinceVersion = callerManagesVersion
      ? (options?.sinceVersion || '')
      : isPaged
        ? ''
        : (options?.useDelta ? (syncVersionCache.get(versionKey) || '') : '');
    const dedupeKey = isPaged
      ? `getServerNotifications:${userId || ''}:${username.toLowerCase()}:p:${options?.limit ?? ''}:${options?.cursor ?? ''}:${options?.since ?? ''}:${effSinceVersion}`
      : `getServerNotifications:${userId || ''}:${username.toLowerCase()}:${options?.useDelta ? 'd' : 'f'}:${effSinceVersion}`;
    return dedupeRead(dedupeKey, async () => {
    const doFetch = async () => {
      const headers = getAuthHeadersSnapshot(undefined, userId);
      const query = new URLSearchParams({ username, ...(userId ? { userId } : {}) });
      if (effSinceVersion) {
        query.set('sinceVersion', effSinceVersion);
      }
      if (options?.limit !== undefined) query.set('limit', String(options.limit));
      if (options?.cursor) query.set('cursor', options.cursor);
      if (options?.since) query.set('since', options.since);
      const res = await fetch(`/api/notifications?${query.toString()}`, {
        method: 'GET',
        headers,
        credentials: 'include',
      });
      const { data, isNonJson } = await safeParseJsonResponse(res);
      return { res, data, isNonJson };
    };
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const { res, data, isNonJson } = await doFetch();
        if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
          return {
            success: false,
            notifications: [],
            deletedIds: [],
            accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
            sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
            error: data?.error ? safeString(data.error) : undefined,
          };
        }
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson) {
          return {
            success: false,
            notifications: [],
            deletedIds: [],
            retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
            error: getPoliteApiErrorMessage(
              res.status,
              data?.error || data?.message,
              'تعذر جلب التنبيهات من السيرفر حالياً.',
              'Unable to load notifications from server right now.'
            ),
          };
        }
        if (!callerManagesVersion && data?.success && typeof data.syncVersion === 'string' && data.syncVersion && !isPaged) {
          syncVersionCache.set(versionKey, data.syncVersion);
        }
        if (data?.unchanged) {
          return {
            success: true,
            unchanged: true,
            syncVersion: data.syncVersion,
            totalCount: typeof data.totalCount === 'number' ? data.totalCount : undefined,
            unreadCount: typeof data.unreadCount === 'number' ? data.unreadCount : undefined,
            notifications: [],
            deletedIds: [],
          };
        }
        return {
          success: Boolean(data?.success),
          syncVersion: data?.syncVersion,
          totalCount: typeof data?.totalCount === 'number' ? data.totalCount : undefined,
          unreadCount: typeof data?.unreadCount === 'number' ? data.unreadCount : undefined,
          hasMore: Boolean(data?.hasMore),
          nextCursor: data?.nextCursor ?? null,
          notifications: Array.isArray(data?.notifications) ? data.notifications : [],
          deletedIds: Array.isArray(data?.deletedIds) ? data.deletedIds : [],
        };
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return {
          success: false,
          notifications: [],
          deletedIds: [],
          retryable: true,
          error: getPoliteApiErrorMessage(
            503,
            '',
            'تعذر جلب التنبيهات من السيرفر حالياً.',
            'Unable to load notifications from server right now.'
          ),
        };
      }
    }
    return { success: false, notifications: [], deletedIds: [] };
    });
  },

  /**
   * Fetch a paginated slice of transactions from the server (D1 SQL LIMIT/OFFSET + summary)
   */
  async getTransactionsPage(params: {
    userId?: string;
    accountId?: string;
    limit?: number;
    cursor?: string | null;
    contactId?: string;
    status?: string;
    flowType?: string;
    isArchived?: boolean;
    settled?: boolean;
    q?: string;
    signal?: AbortSignal;
  }): Promise<{
    success: boolean;
    items: any[];
    totalCount: number;
    hasMore: boolean;
    nextCursor: string | null;
    summary?: { totalCount: number; settledCount: number; pendingCount: number; netBalanceUSD: number };
    source?: string;
    retryable?: boolean;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, retryable: true, error: 'Offline' };
    }
    const query = new URLSearchParams();
    if (params.userId) query.set('userId', params.userId);
    if (params.accountId) query.set('accountId', params.accountId);
    query.set('limit', String(Math.max(1, Math.min(200, Math.floor(params.limit ?? 40)))));
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.contactId) query.set('contactId', params.contactId);
    if (params.status) query.set('status', params.status);
    if (params.flowType) query.set('flowType', params.flowType);
    if (params.isArchived !== undefined) query.set('isArchived', String(params.isArchived));
    if (params.settled !== undefined) query.set('settled', String(params.settled));
    if (params.q) query.set('q', params.q);
    try {
      const endpoint = params.q ? '/api/transactions/search' : '/api/transactions/page';
      const res = await fetch(`${endpoint}?${query.toString()}`, {
        method: 'GET',
        headers: getAuthHeadersSnapshot(undefined, params.userId),
        credentials: 'include',
        signal: params.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return {
          success: false,
          items: [],
          totalCount: 0,
          hasMore: false,
          nextCursor: null,
          retryable: Boolean(data?.retryable || res.status >= 500),
          error: data?.error || 'Unable to load transactions',
        };
      }
      return {
        success: true,
        items: Array.isArray(data.items) ? data.items : [],
        totalCount: Number(data.totalCount ?? 0) || 0,
        hasMore: Boolean(data.hasMore),
        nextCursor: data.nextCursor ?? null,
        summary: data.summary,
        source: data.source,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, error: 'aborted' };
      }
      return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, retryable: true, error: 'Network error' };
    }
  },

  async searchTransactions(params: {
    userId?: string;
    accountId?: string;
    q: string;
    limit?: number;
    cursor?: string | null;
    isArchived?: boolean;
    signal?: AbortSignal;
  }) {
    return this.getTransactionsPage({ ...params, q: params.q });
  },

  /**
   * Fetch a paginated slice (or server-side search) of contacts from the server
   */
  async getContactsPage(params: {
    userId?: string;
    accountId?: string;
    limit?: number;
    cursor?: string | null;
    isArchived?: boolean;
    isFriend?: boolean;
    q?: string;
    signal?: AbortSignal;
  }): Promise<{
    success: boolean;
    items: any[];
    totalCount: number;
    hasMore: boolean;
    nextCursor: string | null;
    source?: string;
    retryable?: boolean;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, retryable: true, error: 'Offline' };
    }
    const query = new URLSearchParams();
    if (params.userId) query.set('userId', params.userId);
    if (params.accountId) query.set('accountId', params.accountId);
    query.set('limit', String(Math.max(1, Math.min(200, Math.floor(params.limit ?? 40)))));
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.isArchived !== undefined) query.set('isArchived', String(params.isArchived));
    if (params.isFriend !== undefined) query.set('isFriend', String(params.isFriend));
    if (params.q) query.set('q', params.q);
    try {
      const endpoint = params.q ? '/api/contacts/search' : '/api/contacts/page';
      const res = await fetch(`${endpoint}?${query.toString()}`, {
        method: 'GET',
        headers: getAuthHeadersSnapshot(undefined, params.userId),
        credentials: 'include',
        signal: params.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return {
          success: false,
          items: [],
          totalCount: 0,
          hasMore: false,
          nextCursor: null,
          retryable: Boolean(data?.retryable || res.status >= 500),
          error: data?.error || 'Unable to load contacts',
        };
      }
      return {
        success: true,
        items: Array.isArray(data.items) ? data.items : [],
        totalCount: Number(data.totalCount ?? 0) || 0,
        hasMore: Boolean(data.hasMore),
        nextCursor: data.nextCursor ?? null,
        source: data.source,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, error: 'aborted' };
      }
      return { success: false, items: [], totalCount: 0, hasMore: false, nextCursor: null, retryable: true, error: 'Network error' };
    }
  },

  async searchContacts(params: {
    userId?: string;
    accountId?: string;
    q: string;
    limit?: number;
    cursor?: string | null;
    isArchived?: boolean;
    isFriend?: boolean;
    signal?: AbortSignal;
  }) {
    return this.getContactsPage({ ...params, q: params.q });
  },

  async searchUsers(params: {
    q: string;
    userId?: string;
    signal?: AbortSignal;
  }): Promise<{
    success: boolean;
    users: Array<{ id?: string; username: string; name?: string; avatarColor?: string; avatarImage?: string }>;
    error?: string;
  }> {
    const cleanQ = String(params.q || '').trim().replace(/^@+/, '');
    if (cleanQ.length < 2 || isOfflineNetworkFastFail()) {
      return { success: true, users: [] };
    }
    try {
      const query = new URLSearchParams({ q: cleanQ });
      const res = await fetch(`/api/users/search?${query.toString()}`, {
        method: 'GET',
        headers: getAuthHeadersSnapshot(undefined, params.userId),
        credentials: 'include',
        signal: params.signal,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return { success: false, users: [], error: data?.error || 'Search failed' };
      }
      return {
        success: true,
        users: Array.isArray(data.users) ? data.users : [],
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        return { success: false, users: [], error: 'aborted' };
      }
      return { success: false, users: [], error: 'Network error' };
    }
  },

  /**
   * Mark online notification(s) as read on the server
   */
  async markServerNotificationRead(params: {
    username: string;
    userId?: string;
    notificationId?: string;
    markAll?: boolean;
  }): Promise<{
    success: boolean;
    offline?: boolean;
    timeout?: boolean;
    rateLimitExceeded?: boolean;
    retryable?: boolean;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      const msg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: msg };
    }
    const bodyStr = JSON.stringify(params);
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetchWithInteractiveTimeout('/api/notifications/read', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(undefined, params.userId),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson || !data?.success) {
          const politeErr = getPoliteApiErrorMessage(
            res.status,
            data?.error || data?.message,
            'تعذر تحديث حالة الإشعار على السيرفر، يرجى المحاولة مجدداً.',
            'Unable to update notification status on the server, please try again.'
          );
          return {
            success: false,
            rateLimitExceeded: res.status === 429,
            retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
            error: politeErr,
          };
        }
        return { success: true };
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) {
          return buildInteractiveCatchFailure(
            err,
            'تعذر تحديث حالة الإشعار على السيرفر.',
            'Unable to update notification status on the server.'
          );
        }
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return buildInteractiveCatchFailure(
          err,
          'تعذر تحديث حالة الإشعار على السيرفر، يرجى المحاولة مجدداً.',
          'Unable to update notification status on the server, please try again.'
        );
      }
    }
    return {
      success: false,
      error: getActiveAppLanguage() !== 'en'
        ? 'تعذر تحديث حالة الإشعار على السيرفر.'
        : 'Unable to update notification status on the server.',
    };
  },

  /**
   * Permanently delete online notification(s) on the server when user deletes them
   */
  async deleteServerNotification(params: {
    username: string;
    userId?: string;
    notificationId?: string;
    clearAll?: boolean;
  }): Promise<{
    success: boolean;
    offline?: boolean;
    timeout?: boolean;
    rateLimitExceeded?: boolean;
    retryable?: boolean;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      const msg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: msg };
    }
    const bodyStr = JSON.stringify(params);
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetchWithInteractiveTimeout('/api/notifications/delete', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(undefined, params.userId),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson || !data?.success) {
          const politeErr = getPoliteApiErrorMessage(
            res.status,
            data?.error || data?.message,
            'تعذر حذف الإشعار من السيرفر، يرجى المحاولة مجدداً.',
            'Unable to delete notification from the server, please try again.'
          );
          return {
            success: false,
            rateLimitExceeded: res.status === 429,
            retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
            error: politeErr,
          };
        }
        return { success: true };
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) {
          return buildInteractiveCatchFailure(
            err,
            'تعذر حذف الإشعار من السيرفر.',
            'Unable to delete notification from the server.'
          );
        }
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return buildInteractiveCatchFailure(
          err,
          'تعذر حذف الإشعار من السيرفر، يرجى المحاولة مجدداً.',
          'Unable to delete notification from the server, please try again.'
        );
      }
    }
    return {
      success: false,
      error: getActiveAppLanguage() !== 'en'
        ? 'تعذر حذف الإشعار من السيرفر.'
        : 'Unable to delete notification from the server.',
    };
  },

  /**
   * Mutual Unfriend: Atomically enforces 0.00 balance & zero pending items across all sub-accounts,
   * removes friend card mutually, and locks verified historical transactions as former-friend snapshots.
   */
  async unfriendPeer(params: {
    userId?: string;
    username: string;
    friendUsername: string;
    friendUserId?: string;
    lang?: string;
    stepUpToken?: string;
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    removed?: boolean;
    canRemove?: boolean;
    unfriendedUsername?: string;
    blockers?: any;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    stepUpRequired?: boolean;
    retryable?: boolean;
    rateLimitExceeded?: boolean;
    offline?: boolean;
    timeout?: boolean;
    statusCode?: number;
    message?: string;
    error?: string;
  }> {
    if (isOfflineNetworkFastFail()) {
      const offlineMsg = getOfflineFastFailMessage();
      return { success: false, offline: true, retryable: false, error: offlineMsg, message: offlineMsg };
    }
    const effUnfriendKey = params.idempotencyKey || `unfriend_${params.friendUsername}_${createUuidV4()}`;
    try {
      const sendReq = async (tok?: string) => {
        const bodyStr = JSON.stringify({ ...params, idempotencyKey: effUnfriendKey, ...(tok ? { stepUpToken: tok } : {}) });
        const extraHeaders: Record<string, string> = {
          'x-idempotency-key': effUnfriendKey,
          ...(tok ? { 'x-step-up-token': tok } : {}),
        };
        const res = await fetchWithInteractiveTimeout('/api/friends/remove', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(extraHeaders),
          credentials: 'include',
          body: bodyStr,
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        return { res, data, isNonJson };
      };
      let effectiveTok = params.stepUpToken;
      let res: Response;
      let data: any;
      let isNonJson = false;
      let retryUsed = false;
      try {
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      } catch (err) {
        if (isAbortTimeoutError(err) || isOfflineNetworkFastFail()) throw err;
        retryUsed = true;
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      }
      if (res.status === 403 && data?.stepUpRequired && !effectiveTok) {
        const uid = params.userId || this.getCurrentSession()?.user?.id;
        const autoTok = uid ? await this.resolveBiometricStepUp(data?.action || 'UNFRIEND', uid) : undefined;
        if (autoTok) {
          effectiveTok = autoTok;
          ({ res, data, isNonJson } = await sendReq(effectiveTok));
        }
      } else if (!retryUsed && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
        await new Promise((r) => setTimeout(r, 320));
        ({ res, data, isNonJson } = await sendReq(effectiveTok));
      }
      if (res.status === 401 && (data?.accountDeleted || data?.sessionRevoked || data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(data?.accountDeleted || data?.forceLogout),
          sessionRevoked: Boolean(data?.sessionRevoked || data?.forceLogout),
          error: data?.error ? safeString(data.error) : undefined,
        };
      }
      if (!res.ok || isNonJson) {
        const politeErr = getPoliteApiErrorMessage(
          res.status,
          data?.error || data?.message,
          'تعذر إلغاء الصداقة حالياً، يرجى المحاولة بعد لحظات.',
          'Unable to remove friend right now, please try again shortly.'
        );
        return {
          ...(data || {}),
          success: false,
          statusCode: res.status,
          retryable: isTransientHttpOrPayloadError(res.status, data, isNonJson),
          rateLimitExceeded: Boolean(data?.rateLimitExceeded || res.status === 429),
          error: politeErr,
          message: politeErr,
        };
      }
      return data;
    } catch (err) {
      return buildInteractiveCatchFailure(
        err,
        'تعذر إلغاء الصداقة حالياً، يرجى المحاولة بعد لحظات.',
        'Unable to remove friend right now, please try again shortly.'
      );
    }
  },

  /**
   * Account Deletion Preflight: Inspects all online sub-accounts & currencies for active debts or pending items.
   */
  async checkAccountDeletionPreflight(params: {
    userId?: string;
    email?: string;
    username?: string;
    lang?: string;
  }): Promise<{
    success: boolean;
    canDelete: boolean;
    hasPassword?: boolean;
    hasVerifiedEmail?: boolean;
    twoFactorEnabled?: boolean;
    blockers?: {
      unsettledDebts?: number;
      unsettledCurrencies?: { currency: string; netAmount: number }[];
      unsettledCashflows?: number;
      pendingTransactions?: number;
      pendingFriendRequests?: number;
    };
    blockerSummary?: {
      unsettledDebts?: number;
      unsettledCurrencies?: { currency: string; netAmount: number }[];
      unsettledCashflows?: number;
      pendingTransactions?: number;
      pendingFriendRequests?: number;
    };
    error?: string;
  }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, canDelete: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    const dedupeKey = `delPreflight:${params.userId || ''}:${(params.username || '').toLowerCase()}:${(params.email || '').toLowerCase()}`;
    return dedupeRead(dedupeKey, async () => {
    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const res = await fetch('/api/auth/delete-account/preflight', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(undefined, params.userId),
          credentials: 'include',
          body: JSON.stringify(params),
        });
        const { data, isNonJson } = await safeParseJsonResponse(res);
        if (attempt + 1 < maxAttempts && (!res.ok || isNonJson) && isTransientHttpOrPayloadError(res.status, data, isNonJson)) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        if (!res.ok || isNonJson) {
          return {
            success: false,
            canDelete: false,
            error: getPoliteApiErrorMessage(
              res.status,
              data?.error || data?.message,
              'تعذر فحص حالة الحساب قبل الحذف حالياً، يرجى المحاولة بعد لحظات.',
              'Unable to run account deletion preflight right now, please try again shortly.'
            ),
          };
        }
        let summary = data?.blockerSummary;
        if (!summary && data?.blockers && !Array.isArray(data.blockers)) {
          summary = data.blockers;
        } else if (!summary && Array.isArray(data?.blockers)) {
          const currMap = new Map<string, number>();
          let unsettledDebts = 0;
          let unsettledCashflows = 0;
          let pendingTransactions = 0;
          let pendingFriendRequests = 0;
          for (const b of data.blockers) {
            if (!b) continue;
            if (b.type === 'UNSETTLED_DEBT') {
              unsettledDebts++;
              const c = String(b.currency || 'USD').toUpperCase();
              currMap.set(c, (currMap.get(c) || 0) + Number(b.remainingAmount || 0));
            } else if (b.type === 'UNSETTLED_CASHFLOW') {
              unsettledCashflows++;
              const c = String(b.currency || 'USD').toUpperCase();
              currMap.set(c, (currMap.get(c) || 0) + Number(b.remainingAmount || 0));
            } else if (
              b.type === 'PENDING_APPROVAL' ||
              b.type === 'PENDING_SETTLEMENT' ||
              b.type === 'PENDING_MODIFICATION' ||
              b.type === 'PENDING_EXTENSION'
            ) {
              pendingTransactions++;
            } else if (b.type === 'PENDING_FRIEND_REQUEST') {
              pendingFriendRequests++;
            }
          }
          summary = {
            unsettledDebts,
            unsettledCurrencies: Array.from(currMap.entries()).map(([currency, netAmount]) => ({ currency, netAmount })),
            unsettledCashflows,
            pendingTransactions,
            pendingFriendRequests,
          };
        }
        return {
          ...data,
          blockers: summary,
          blockerSummary: summary,
        };
      } catch {
        if (attempt + 1 < maxAttempts) {
          await new Promise((r) => setTimeout(r, 320));
          continue;
        }
        return { success: false, canDelete: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
      }
    }
    return { success: false, canDelete: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    });
  },

  /**
   * Requests 2FA Email OTP for Secure Account Deletion (verifies password first on server).
   */
  async requestAccountDeletionOtp(params: {
    userId?: string;
    email?: string;
    username?: string;
    password?: string;
    stepUpToken?: string;
    lang?: string;
  }): Promise<{
    success: boolean;
    otpSent?: boolean;
    email?: string;
    otp?: string;
    requiresPassword?: boolean;
    stepUpRequired?: boolean;
    rateLimitExceeded?: boolean;
    invalidPassword?: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    blockers?: any;
    message?: string;
    error?: string;
  }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      const sendReq = async (stepUpToken?: string) => {
        const res = await fetch('/api/auth/delete-account/request-otp', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(stepUpToken ? { 'x-step-up-token': stepUpToken } : undefined, params.userId),
          credentials: 'include',
          body: JSON.stringify(stepUpToken ? { ...params, stepUpToken } : params),
        });
        const { data } = await safeParseJsonResponse(res);
        return { status: res.status, data };
      };
      let current = await sendReq(params.stepUpToken);
      if (current.status === 403 && current.data?.stepUpRequired && !params.stepUpToken) {
        const token = await apiService.resolveBiometricStepUp(current.data?.action || 'DELETE_ACCOUNT', params.userId);
        if (token) {
          current = await sendReq(token);
        }
      }
      if (current.status === 401 && (current.data?.accountDeleted || current.data?.sessionRevoked || current.data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(current.data?.accountDeleted || current.data?.forceLogout),
          sessionRevoked: Boolean(current.data?.sessionRevoked || current.data?.forceLogout),
          error: current.data?.error ? safeString(current.data.error) : undefined,
        };
      }
      return current.data;
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },

  /**
   * Executes Permanent Account Deletion with Password + Email OTP + Multi-Device Forced Logout.
   */
  async deleteAccountSecurely(params: {
    userId?: string;
    email?: string;
    username?: string;
    password?: string;
    otp?: string;
    totpCode?: string;
    stepUpToken?: string;
    secureDelete?: boolean;
    lang?: string;
  }): Promise<{
    success: boolean;
    accountDeleted?: boolean;
    sessionRevoked?: boolean;
    blockers?: any;
    requires2FA?: boolean;
    stepUpRequired?: boolean;
    otpLocked?: boolean;
    otpExpired?: boolean;
    otpRequired?: boolean;
    invalidOtp?: boolean;
    invalidPassword?: boolean;
    message?: string;
    error?: string;
  }> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return { success: false, error: 'لا يوجد اتصال بالإنترنت، يرجى التحقق من الشبكة والمحاولة مجدداً' };
    }
    try {
      const sendReq = async (stepUpToken?: string) => {
        const res = await fetch('/api/auth/delete-account', {
          method: 'POST',
          headers: getAuthHeadersSnapshot(stepUpToken ? { 'x-step-up-token': stepUpToken } : undefined, params.userId),
          credentials: 'include',
          body: JSON.stringify({ ...params, ...(stepUpToken ? { stepUpToken } : {}), secureDelete: true }),
        });
        const { data } = await safeParseJsonResponse(res);
        return { status: res.status, data };
      };
      let current = await sendReq(params.stepUpToken);
      if (current.status === 403 && current.data?.stepUpRequired && !params.stepUpToken) {
        const token = await apiService.resolveBiometricStepUp(current.data?.action || 'DELETE_ACCOUNT', params.userId);
        if (token) {
          current = await sendReq(token);
        }
      }
      if (current.status === 401 && (current.data?.accountDeleted || current.data?.sessionRevoked || current.data?.forceLogout)) {
        return {
          success: false,
          accountDeleted: Boolean(current.data?.accountDeleted || current.data?.forceLogout),
          sessionRevoked: Boolean(current.data?.sessionRevoked || current.data?.forceLogout),
          error: current.data?.error ? safeString(current.data.error) : undefined,
        };
      }
      return current.data;
    } catch {
      return { success: false, error: 'الاتصال بالإنترنت ضعيف أو تعذر الوصول للسيرفر، يرجى المحاولة مجدداً' };
    }
  },
};
