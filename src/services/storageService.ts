/**
 * Storage Service - Local Persistence Layer
 * Simulates local persistence layer
 * Cleaned of all mock/seed data - starts with a completely fresh, empty ledger
 */

import { Contact, Transaction, CurrencyCode, Language, UserAccount, AppSyncMode } from '../types';
import {
  generateRandomAccountId,
  generateSecureIdSuffix,
  isFriendContact,
  pruneExpiredPendingRequests,
  pruneRolling24hContactTimestamps,
  PrunedPendingRequestsResult,
} from '../utils/debtMatching';

type PrunedIdsSummary = Pick<
  PrunedPendingRequestsResult,
  'expiredPendingTxIds' | 'expiredSettleTxIds' | 'expiredModTxIds' | 'expiredExtTxIds'
>;

const lastPrunedPendingRequestsByAccount = new Map<string, PrunedIdsSummary>();

function mergePrunedSummary(accountKey: string, pruned: PrunedPendingRequestsResult) {
  const existing = lastPrunedPendingRequestsByAccount.get(accountKey);
  if (!existing) {
    lastPrunedPendingRequestsByAccount.set(accountKey, {
      expiredPendingTxIds: [...pruned.expiredPendingTxIds],
      expiredSettleTxIds: [...pruned.expiredSettleTxIds],
      expiredModTxIds: [...pruned.expiredModTxIds],
      expiredExtTxIds: [...pruned.expiredExtTxIds],
    });
    return;
  }
  lastPrunedPendingRequestsByAccount.set(accountKey, {
    expiredPendingTxIds: Array.from(new Set([...existing.expiredPendingTxIds, ...pruned.expiredPendingTxIds])),
    expiredSettleTxIds: Array.from(new Set([...existing.expiredSettleTxIds, ...pruned.expiredSettleTxIds])),
    expiredModTxIds: Array.from(new Set([...existing.expiredModTxIds, ...pruned.expiredModTxIds])),
    expiredExtTxIds: Array.from(new Set([...existing.expiredExtTxIds, ...pruned.expiredExtTxIds])),
  });
}

const STORAGE_KEYS = {
  TRANSACTIONS: 'fairshare_clean_txs_v1',
  CONTACTS: 'fairshare_clean_contacts_v1',
  SETTINGS: 'fairshare_clean_settings_v1',
  ACCOUNTS: 'fairshare_user_accounts_v1',
  ACTIVE_ACCOUNT_ID: 'fairshare_active_account_id_v1',
};

// Purge legacy demo keys once on load
try {
  const legacyKeys = [
    'fairshare_transactions_v3',
    'fairshare_contacts_v3',
    'fairshare_groups_v3',
    'fairshare_settings_v3',
    'fairshare_transactions',
    'fairshare_contacts',
    'fairshare_groups',
    'fairshare_settings',
  ];
  legacyKeys.forEach((key) => localStorage.removeItem(key));
} catch {
  // Ignore in non-browser environments
}

export type LockMethod = 'pin' | 'pattern' | 'none';

export interface SecurityConfig {
  isEnabled: boolean;
  method: LockMethod;
  pinCode?: string; // legacy optional field (cleared once hashed)
  pinHash?: string; // salted WebCrypto SHA-256 hash
  patternPath?: number[]; // legacy optional field (cleared once hashed)
  patternHash?: string; // salted WebCrypto SHA-256 hash
  biometricsEnabled: boolean;
  hideBalances: boolean; // Privacy eye toggle!
}

export interface AppSettings {
  currency: CurrencyCode;
  walletCurrency?: CurrencyCode; // Currency of physical cash in pocket
  secondaryCurrency?: CurrencyCode; // Smart secondary currency to compare in wallet card!
  language: Language;
  currentWalletCash: number; // Exact current physical cash in hand in walletCurrency (defaults to 0)
  /** @deprecated Legacy property retained only for backward-compatible migration */
  currentWalletCashUSD?: number;
  hasManualBaseCash?: boolean; // Set to true when user explicitly sets base cash manually
  hapticsEnabled: boolean;
  theme: 'dark' | 'light';
  security?: SecurityConfig;
}

const DEFAULT_SECURITY: SecurityConfig = {
  isEnabled: false,
  method: 'none',
  pinHash: '',
  patternHash: '',
  biometricsEnabled: false,
  hideBalances: false,
};

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'USD',
  walletCurrency: 'USD',
  secondaryCurrency: 'LBP',
  language: 'ar',
  currentWalletCash: 0,
  hapticsEnabled: true,
  theme: 'dark',
  security: DEFAULT_SECURITY,
};

export const inMemoryStorage = new Map<string, string>();
export let quotaExceededDetected = false;
let quotaWarningDispatched = false;

const vaultPlaintextCache = new Map<string, string>();
const vaultAesCipherCache = new Map<string, string>();
const vaultSyncCipherCache = new Map<string, string>();
const vaultWriteVersion = new Map<string, number>();
const knownProtectedKeys = new Set<string>();
const pendingVaultUpgradePromises = new Set<Promise<void>>();
const pendingAesKeys = new Set<string>();
const hydratingVaultEntries = new Map<string, { raw: string; promise: Promise<void> }>();
const derivedAesKeyCache = new Map<string, Promise<CryptoKey | null>>();
const pendingOutboxAdditions: OfflineDirectQueueItem[] = [];
const pendingOutboxRemovalIds = new Set<string>();
let pendingOutboxClearUserIds = new Set<string>();

export function isVaultKeyHydrating(key: string): boolean {
  return hydratingVaultEntries.has(key);
}

export function clearVaultCacheForTest(): void {
  vaultPlaintextCache.clear();
  vaultAesCipherCache.clear();
  vaultSyncCipherCache.clear();
  vaultWriteVersion.clear();
  hydratingVaultEntries.clear();
  derivedAesKeyCache.clear();
  pendingOutboxAdditions.length = 0;
  pendingOutboxRemovalIds.clear();
  pendingOutboxClearUserIds.clear();
}

export function resetQuotaExceededState(): void {
  quotaExceededDetected = false;
  quotaWarningDispatched = false;
  inMemoryStorage.clear();
  vaultPlaintextCache.clear();
  vaultAesCipherCache.clear();
  vaultSyncCipherCache.clear();
  vaultWriteVersion.clear();
  knownProtectedKeys.clear();
  pendingAesKeys.clear();
  hydratingVaultEntries.clear();
  derivedAesKeyCache.clear();
  pendingOutboxAdditions.length = 0;
  pendingOutboxRemovalIds.clear();
  pendingOutboxClearUserIds.clear();
}

export function safeLocalStorageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    if (quotaExceededDetected) {
      inMemoryStorage.delete(key);
    }
    return true;
  } catch (err: any) {
    const isQuota =
      err?.name === 'QuotaExceededError' ||
      err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err?.code === 22 ||
      err?.code === 1014 ||
      (err?.message && String(err.message).toLowerCase().includes('quota'));

    if (isQuota) {
      quotaExceededDetected = true;
      console.warn('[StorageService] QuotaExceededError intercepted: seamlessly degrading to in-memory store.');
      inMemoryStorage.set(key, value);
      if (!quotaWarningDispatched && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        quotaWarningDispatched = true;
        try {
          window.dispatchEvent(new CustomEvent('fairshare:storage-quota-exceeded', { detail: { key } }));
        } catch {}
      }
      return false;
    }
    inMemoryStorage.set(key, value);
    return false;
  }
}

export function safeLocalStorageRemove(key: string): void {
  pendingAesKeys.delete(key);
  inMemoryStorage.delete(key);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {}
}

const DEVICE_VAULT_SEED_KEY = 'fairshare_device_vault_seed_v1';
const VAULT_IDB_NAME = 'fairshare_vault_keystore';
const VAULT_IDB_STORE = 'keys';
const VAULT_IDB_KEY_ID = 'master_aes_gcm_v1';
let inMemoryVaultSeed = '';
let cachedNonExtractableVaultKey: CryptoKey | null = null;

function hasIndexedDbVaultSupport(): boolean {
  return typeof indexedDB !== 'undefined' && typeof crypto !== 'undefined' && Boolean(crypto.subtle);
}

function getDeviceVaultSeed(): string {
  if (inMemoryVaultSeed) return inMemoryVaultSeed;
  try {
    if (typeof localStorage !== 'undefined') {
      const stored = localStorage.getItem(DEVICE_VAULT_SEED_KEY);
      if (stored && stored.length >= 32) {
        inMemoryVaultSeed = stored;
        return stored;
      }
    }
  } catch {}
  let generated = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(24);
      crypto.getRandomValues(bytes);
      generated = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {}
  if (!generated) {
    generated = `${Date.now().toString(16)}_${generateSecureIdSuffix(24)}`;
  }
  inMemoryVaultSeed = generated;
  // Never write raw seed material into localStorage in browser contexts with IndexedDB keystore support
  if (!hasIndexedDbVaultSupport()) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEVICE_VAULT_SEED_KEY, generated);
      }
    } catch {}
  }
  return generated;
}

function mix32(a: number, b: number): number {
  let h = (a ^ b) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function fnv1a64Step(h1: number, h2: number, c: number, idx: number): [number, number] {
  const nh1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
  const nh2 = mix32(h2 + c + idx, nh1);
  return [nh1, nh2];
}

function fnv1a64Hex(input: string, seedStr: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const prefix = `${seedStr}|`;
  let idx = 0;
  for (let i = 0; i < prefix.length; i++, idx++) {
    [h1, h2] = fnv1a64Step(h1, h2, prefix.charCodeAt(i), idx);
  }
  for (let i = 0; i < input.length; i++, idx++) {
    [h1, h2] = fnv1a64Step(h1, h2, input.charCodeAt(i), idx);
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function keyedIntegrity128Hex(input: string, seedStr: string): string {
  // Part A: fnv1a64Hex(`A|${seedStr}|${input}`, seedStr) without allocating concatenated strings
  let h1A = 0x811c9dc5;
  let h2A = 0x9e3779b9;
  const prefixA = `${seedStr}|A|${seedStr}|`;
  let idxA = 0;
  for (let i = 0; i < prefixA.length; i++, idxA++) {
    const c = prefixA.charCodeAt(i);
    h1A = Math.imul(h1A ^ c, 0x01000193) >>> 0;
    let m = ((h2A + c + idxA) ^ h1A) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2A = (m ^ (m >>> 16)) >>> 0;
  }
  for (let i = 0; i < input.length; i++, idxA++) {
    const c = input.charCodeAt(i);
    h1A = Math.imul(h1A ^ c, 0x01000193) >>> 0;
    let m = ((h2A + c + idxA) ^ h1A) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2A = (m ^ (m >>> 16)) >>> 0;
  }
  const partA = h1A.toString(16).padStart(8, '0') + h2A.toString(16).padStart(8, '0');

  // Part B: fnv1a64Hex(`B|${reversed}`, `${seedStr}:mac2`) without `.split('').reverse().join('')`
  let h1B = 0x811c9dc5;
  let h2B = 0x9e3779b9;
  const prefixB = `${seedStr}:mac2|B|`;
  let idxB = 0;
  for (let i = 0; i < prefixB.length; i++, idxB++) {
    const c = prefixB.charCodeAt(i);
    h1B = Math.imul(h1B ^ c, 0x01000193) >>> 0;
    let m = ((h2B + c + idxB) ^ h1B) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2B = (m ^ (m >>> 16)) >>> 0;
  }
  for (let i = seedStr.length - 1; i >= 0; i--, idxB++) {
    const c = seedStr.charCodeAt(i);
    h1B = Math.imul(h1B ^ c, 0x01000193) >>> 0;
    let m = ((h2B + c + idxB) ^ h1B) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2B = (m ^ (m >>> 16)) >>> 0;
  }
  {
    const c = 124; // '|'
    h1B = Math.imul(h1B ^ c, 0x01000193) >>> 0;
    let m = ((h2B + c + idxB) ^ h1B) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2B = (m ^ (m >>> 16)) >>> 0;
    idxB++;
  }
  for (let i = input.length - 1; i >= 0; i--, idxB++) {
    const c = input.charCodeAt(i);
    h1B = Math.imul(h1B ^ c, 0x01000193) >>> 0;
    let m = ((h2B + c + idxB) ^ h1B) >>> 0;
    m = Math.imul(m ^ (m >>> 16), 0x85ebca6b) >>> 0;
    m = Math.imul(m ^ (m >>> 13), 0xc2b2ae35) >>> 0;
    h2B = (m ^ (m >>> 16)) >>> 0;
  }
  const partB = h1B.toString(16).padStart(8, '0') + h2B.toString(16).padStart(8, '0');

  return `${partA}${partB}`;
}

function toBase64Utf8(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function fromBase64Utf8(b64: string): Uint8Array<ArrayBuffer> {
  if (typeof Buffer !== 'undefined') {
    const raw = Buffer.from(b64, 'base64');
    const out = new Uint8Array(new ArrayBuffer(raw.length));
    out.set(raw);
    return out;
  }
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function xorCipherBytes(data: Uint8Array, seed: string, keyScope: string, nonce: string): Uint8Array {
  const out = new Uint8Array(data.length);
  let s1 = 0x243f6a88;
  let s2 = 0x85a308d3;
  const material = `${seed}|${keyScope}|${nonce}`;
  for (let i = 0; i < material.length; i++) {
    const ch = material.charCodeAt(i);
    let m1 = ((s1 + ch) ^ (s2 ^ i)) >>> 0;
    m1 = Math.imul(m1 ^ (m1 >>> 16), 0x85ebca6b) >>> 0;
    m1 = Math.imul(m1 ^ (m1 >>> 13), 0xc2b2ae35) >>> 0;
    s1 = (m1 ^ (m1 >>> 16)) >>> 0;

    let m2 = ((s2 ^ ch) ^ ((s1 + 0x9e3779b9) >>> 0)) >>> 0;
    m2 = Math.imul(m2 ^ (m2 >>> 16), 0x85ebca6b) >>> 0;
    m2 = Math.imul(m2 ^ (m2 >>> 13), 0xc2b2ae35) >>> 0;
    s2 = (m2 ^ (m2 >>> 16)) >>> 0;
  }
  for (let i = 0; i < data.length; i++) {
    let m1 = ((s1 + 0x9e3779b9) ^ (s2 ^ i)) >>> 0;
    m1 = Math.imul(m1 ^ (m1 >>> 16), 0x85ebca6b) >>> 0;
    m1 = Math.imul(m1 ^ (m1 >>> 13), 0xc2b2ae35) >>> 0;
    s1 = (m1 ^ (m1 >>> 16)) >>> 0;

    let m2 = ((s2 + s1) ^ ((i + 0x7f4a7c15) >>> 0)) >>> 0;
    m2 = Math.imul(m2 ^ (m2 >>> 16), 0x85ebca6b) >>> 0;
    m2 = Math.imul(m2 ^ (m2 >>> 13), 0xc2b2ae35) >>> 0;
    s2 = (m2 ^ (m2 >>> 16)) >>> 0;

    out[i] = data[i] ^ ((s1 ^ (s2 >>> 8)) & 0xff);
  }
  return out;
}

async function getOrCreateIndexedDbVaultKey(): Promise<CryptoKey | null> {
  if (!hasIndexedDbVaultSupport()) return null;
  if (cachedNonExtractableVaultKey) return cachedNonExtractableVaultKey;
  try {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(VAULT_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(VAULT_IDB_STORE)) {
          d.createObjectStore(VAULT_IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
    try {
      const existing = await new Promise<CryptoKey | null>((resolve) => {
        const tx = db.transaction(VAULT_IDB_STORE, 'readonly');
        const req = tx.objectStore(VAULT_IDB_STORE).get(VAULT_IDB_KEY_ID);
        req.onsuccess = () => resolve((req.result?.key as CryptoKey) || null);
        req.onerror = () => resolve(null);
      });
      if (existing) {
        cachedNonExtractableVaultKey = existing;
        return existing;
      }
      const generatedKey = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt']
      );
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(VAULT_IDB_STORE, 'readwrite');
        tx.objectStore(VAULT_IDB_STORE).put({ id: VAULT_IDB_KEY_ID, key: generatedKey });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('IndexedDB write failed'));
      });
      cachedNonExtractableVaultKey = generatedKey;
      return generatedKey;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

async function deriveWebCryptoAesKey(seed: string, storageKey: string): Promise<CryptoKey | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const cacheKey = `${seed}|${storageKey}`;
    const existing = derivedAesKeyCache.get(cacheKey);
    if (existing) return existing;

    const promise = (async (): Promise<CryptoKey | null> => {
      try {
        const enc = new TextEncoder();
        const baseKey = await crypto.subtle.importKey(
          'raw',
          enc.encode(`${seed}|${storageKey}`),
          'PBKDF2',
          false,
          ['deriveKey']
        );
        return await crypto.subtle.deriveKey(
          {
            name: 'PBKDF2',
            salt: enc.encode(`fairshare:aes_gcm_v2:${storageKey}`),
            iterations: 100000,
            hash: 'SHA-256',
          },
          baseKey,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        );
      } catch {
        derivedAesKeyCache.delete(cacheKey);
        return null;
      }
    })();

    if (derivedAesKeyCache.size > 200) {
      derivedAesKeyCache.clear();
    }
    derivedAesKeyCache.set(cacheKey, promise);
    return promise;
  } catch {
    return null;
  }
}

async function deriveLegacyWebCryptoAesKey(seed: string, storageKey: string): Promise<CryptoKey | null> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return null;
    const enc = new TextEncoder();
    const rawMaterial = await crypto.subtle.digest('SHA-256', enc.encode(`${seed}|${storageKey}|aes_gcm_v1`));
    return await crypto.subtle.importKey('raw', rawMaterial, { name: 'AES-GCM' }, false, ['decrypt']);
  } catch {
    return null;
  }
}

export async function protectVaultAesGcmAsync(storageKey: string, plaintext: string): Promise<string> {
  try {
    let aesKey = await getOrCreateIndexedDbVaultKey();
    if (!aesKey) {
      const seed = getDeviceVaultSeed();
      aesKey = await deriveWebCryptoAesKey(seed, storageKey);
    }
    if (!aesKey || typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
      return protectLocalStorageValue(storageKey, plaintext);
    }
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const enc = new TextEncoder();
    const cipherBuf = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(storageKey) },
      aesKey,
      enc.encode(plaintext)
    );
    return `fs_aes_v1:${toBase64Utf8(iv)}:${toBase64Utf8(new Uint8Array(cipherBuf))}`;
  } catch {
    return protectLocalStorageValue(storageKey, plaintext);
  }
}

export async function unprotectVaultAesGcmAsync(storageKey: string, stored: string | null): Promise<string | null> {
  if (stored === null || stored === undefined) return null;
  if (!stored.startsWith('fs_aes_v1:')) {
    return unprotectLocalStorageValue(storageKey, stored);
  }
  const parts = stored.split(':');
  if (parts.length !== 3) return null;
  const [, ivB64, cipherB64] = parts;
  const enc = new TextEncoder();
  const iv = fromBase64Utf8(ivB64);
  const cipherBytes = fromBase64Utf8(cipherB64);

  // 1. Try non-extractable IndexedDB key first in browser contexts
  const idbKey = await getOrCreateIndexedDbVaultKey();
  if (idbKey) {
    try {
      const plainBuf = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(storageKey) },
        idbKey,
        cipherBytes
      );
      return new TextDecoder().decode(plainBuf);
    } catch {
      // Fall through to legacy seed key for pre-migration ciphertexts
    }
  }

  try {
    const seed = getDeviceVaultSeed();
    const aesKey = await deriveWebCryptoAesKey(seed, storageKey);
    if (aesKey) {
      try {
        const plainBuf = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv, additionalData: enc.encode(storageKey) },
          aesKey,
          cipherBytes
        );
        return new TextDecoder().decode(plainBuf);
      } catch {}
    }
    const legacyKey = await deriveLegacyWebCryptoAesKey(seed, storageKey);
    if (!legacyKey) return null;
    const legacyPlainBuf = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(storageKey) },
      legacyKey,
      cipherBytes
    );
    return new TextDecoder().decode(legacyPlainBuf);
  } catch {
    return null;
  }
}

export function protectLocalStorageValue(storageKey: string, plaintext: string): string {
  const seed = getDeviceVaultSeed();
  let nonce = '';
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const nb = new Uint8Array(12);
    crypto.getRandomValues(nb);
    nonce = Array.from(nb, (b) => b.toString(16).padStart(2, '0')).join('');
  } else {
    nonce = generateSecureIdSuffix(24).padEnd(24, '0').slice(0, 24);
  }
  const encoder = new TextEncoder();
  const rawBytes = encoder.encode(plaintext);
  const cipherBytes = xorCipherBytes(rawBytes, seed, `v2:${storageKey}`, nonce);
  const cipherB64 = toBase64Utf8(cipherBytes);
  const mac = keyedIntegrity128Hex(`v2|${storageKey}|${nonce}|${cipherB64}`, seed);
  return `fs_enc_v2:${nonce}:${mac}:${cipherB64}`;
}

export function unprotectLocalStorageValue(storageKey: string, stored: string | null): string | null {
  if (stored === null || stored === undefined) return null;
  if (!stored.startsWith('fs_enc_v1:') && !stored.startsWith('fs_enc_v2:')) {
    return stored;
  }
  try {
    const parts = stored.split(':');
    if (parts.length !== 4) return null;
    const [prefix, nonce, mac, cipherB64] = parts;
    const seed = getDeviceVaultSeed();
    if (prefix === 'fs_enc_v2') {
      const expectedMac = keyedIntegrity128Hex(`v2|${storageKey}|${nonce}|${cipherB64}`, seed);
      if (mac !== expectedMac) {
        return null;
      }
      const cipherBytes = fromBase64Utf8(cipherB64);
      const plainBytes = xorCipherBytes(cipherBytes, seed, `v2:${storageKey}`, nonce);
      return new TextDecoder().decode(plainBytes);
    }
    const expectedMac = fnv1a64Hex(`${storageKey}|${nonce}|${cipherB64}`, seed);
    if (mac !== expectedMac) {
      return null;
    }
    const cipherBytes = fromBase64Utf8(cipherB64);
    const plainBytes = xorCipherBytes(cipherBytes, seed, storageKey, nonce);
    return new TextDecoder().decode(plainBytes);
  } catch {
    return null;
  }
}

export function safeLocalStorageGet(key: string): string | null {
  try {
    const val = localStorage.getItem(key);
    if (val !== null) return val;
    if (!quotaExceededDetected) {
      return null;
    }
  } catch {
    return inMemoryStorage.get(key) ?? null;
  }
  return inMemoryStorage.get(key) ?? null;
}

function evictVaultKeyCache(key: string): void {
  vaultPlaintextCache.delete(key);
  vaultAesCipherCache.delete(key);
  vaultSyncCipherCache.delete(key);
  pendingAesKeys.delete(key);
  vaultWriteVersion.set(key, (vaultWriteVersion.get(key) || 0) + 1);
}

function applyPendingOutboxMutationsToPlain(plain: string): { nextList: OfflineDirectQueueItem[]; changed: boolean } {
  let list: OfflineDirectQueueItem[] = [];
  try {
    const parsed = JSON.parse(plain);
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  if (
    pendingOutboxAdditions.length === 0 &&
    pendingOutboxRemovalIds.size === 0 &&
    pendingOutboxClearUserIds.size === 0
  ) {
    return { nextList: list, changed: false };
  }
  const clearAll = pendingOutboxClearUserIds.has('__all__');
  let next = clearAll
    ? []
    : list.filter((it) => {
        if (!it) return false;
        const uidLow = String(it.userId || '').trim().toLowerCase();
        if (pendingOutboxClearUserIds.has(uidLow)) return false;
        const opMatch = pendingOutboxRemovalIds.has(String(it.opId || '').trim());
        const txMatch = pendingOutboxRemovalIds.has(String(it.transaction?.id || '').trim());
        return !opMatch && !txMatch;
      });
  for (const addItem of pendingOutboxAdditions) {
    const addUid = String(addItem.userId || '').trim().toLowerCase();
    const addTxId = String(addItem.transaction?.id || '').trim();
    if (pendingOutboxRemovalIds.has(addItem.opId) || (addTxId && pendingOutboxRemovalIds.has(addTxId))) {
      continue;
    }
    const exists = next.some(
      (it) =>
        String(it.userId || '').trim().toLowerCase() === addUid &&
        (String(it.opId || '').trim() === addItem.opId || String(it.transaction?.id || '').trim() === addTxId)
    );
    if (!exists) {
      next.push(addItem);
    }
  }
  pendingOutboxAdditions.length = 0;
  pendingOutboxRemovalIds.clear();
  pendingOutboxClearUserIds.clear();
  return { nextList: next, changed: true };
}

async function hydrateSingleVaultKeyAsync(key: string, rawAesCipher: string): Promise<string | null> {
  if (!rawAesCipher || !rawAesCipher.startsWith('fs_aes_v1:')) return null;
  const plain = await unprotectVaultAesGcmAsync(key, rawAesCipher);
  if (plain !== null && safeLocalStorageGet(key) === rawAesCipher) {
    vaultPlaintextCache.set(key, plain);
    vaultAesCipherCache.set(key, rawAesCipher);
    const activeHydration = hydratingVaultEntries.get(key);
    if (activeHydration && activeHydration.raw === rawAesCipher) {
      hydratingVaultEntries.delete(key);
    }
    if (key === 'fairshare_offline_direct_outbox_v1') {
      const merged = applyPendingOutboxMutationsToPlain(plain);
      if (merged.changed) {
        if (merged.nextList.length === 0) {
          safeLocalStorageRemove(key);
          evictVaultKeyCache(key);
        } else {
          safeProtectedSet(key, JSON.stringify(merged.nextList));
        }
      }
    }
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      try {
        window.dispatchEvent(new CustomEvent('fairshare:vault-hydrated', { detail: { key } }));
      } catch {}
    }
  }
  return plain;
}

export async function flushPendingVaultEncryption(): Promise<void> {
  while (pendingVaultUpgradePromises.size > 0) {
    const batch = Array.from(pendingVaultUpgradePromises);
    await Promise.allSettled(batch);
  }
}

export async function hydrateVaultAesGcmCache(): Promise<void> {
  try {
    const idbKey = hasIndexedDbVaultSupport()
      ? await getOrCreateIndexedDbVaultKey().catch(() => null)
      : null;
    const keys = new Set<string>();
    try {
      if (typeof localStorage !== 'undefined' && typeof localStorage.length === 'number') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k) keys.add(k);
        }
      }
    } catch {}
    for (const k of inMemoryStorage.keys()) {
      keys.add(k);
    }
    for (const k of knownProtectedKeys) {
      keys.add(k);
    }

    let hasLegacyRemaining = false;
    for (const key of keys) {
      if (key === DEVICE_VAULT_SEED_KEY) continue;
      const raw = safeLocalStorageGet(key);
      if (!raw) continue;
      if (raw.startsWith('fs_aes_v1:')) {
        if (vaultAesCipherCache.get(key) === raw && vaultPlaintextCache.has(key)) continue;
        const plain = await hydrateSingleVaultKeyAsync(key, raw);
        if (plain !== null && idbKey) {
          // Ensure ciphertexts created with a pre-IDB fallback seed are migrated to the non-extractable IDB key
          const parts = raw.split(':');
          let decryptedWithIdb = false;
          if (parts.length === 3) {
            try {
              const enc = new TextEncoder();
              await crypto.subtle.decrypt(
                { name: 'AES-GCM', iv: fromBase64Utf8(parts[1]), additionalData: enc.encode(key) },
                idbKey,
                fromBase64Utf8(parts[2])
              );
              decryptedWithIdb = true;
            } catch {}
          }
          if (!decryptedWithIdb) {
            const curVer = vaultWriteVersion.get(key) || 0;
            const reCipher = await protectVaultAesGcmAsync(key, plain);
            if (
              reCipher.startsWith('fs_aes_v1:') &&
              (vaultWriteVersion.get(key) || 0) === curVer &&
              safeLocalStorageGet(key) === raw
            ) {
              vaultAesCipherCache.set(key, reCipher);
              safeLocalStorageSet(key, reCipher);
            } else {
              hasLegacyRemaining = true;
            }
          }
        } else if (plain === null) {
          hasLegacyRemaining = true;
        }
      } else if (raw.startsWith('fs_enc_v1:') || raw.startsWith('fs_enc_v2:')) {
        const plain = unprotectLocalStorageValue(key, raw);
        if (plain !== null) {
          vaultPlaintextCache.set(key, plain);
          const curVer = vaultWriteVersion.get(key) || 0;
          const aesCipher = await protectVaultAesGcmAsync(key, plain);
          if (
            aesCipher.startsWith('fs_aes_v1:') &&
            (vaultWriteVersion.get(key) || 0) === curVer &&
            safeLocalStorageGet(key) === raw
          ) {
            vaultAesCipherCache.set(key, aesCipher);
            safeLocalStorageSet(key, aesCipher);
          } else {
            hasLegacyRemaining = true;
          }
        }
      }
    }
    if (idbKey && !hasLegacyRemaining && typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(DEVICE_VAULT_SEED_KEY);
      } catch {}
    }
  } catch {}
}

export function safeProtectedGet(key: string): string | null {
  if (pendingAesKeys.has(key) && vaultPlaintextCache.has(key)) {
    return vaultPlaintextCache.get(key) ?? null;
  }
  const raw = safeLocalStorageGet(key);
  if (raw === null || raw === undefined) {
    vaultPlaintextCache.delete(key);
    vaultAesCipherCache.delete(key);
    vaultSyncCipherCache.delete(key);
    return null;
  }
  if (raw.startsWith('fs_aes_v1:')) {
    if (vaultAesCipherCache.get(key) === raw && vaultPlaintextCache.has(key)) {
      return vaultPlaintextCache.get(key) ?? null;
    }
    const existingHydration = hydratingVaultEntries.get(key);
    if (!existingHydration || existingHydration.raw !== raw) {
      let p!: Promise<void>;
      p = hydrateSingleVaultKeyAsync(key, raw)
        .then(() => undefined)
        .finally(() => {
          pendingVaultUpgradePromises.delete(p);
          const cur = hydratingVaultEntries.get(key);
          if (cur && cur.promise === p) {
            hydratingVaultEntries.delete(key);
          }
        });
      hydratingVaultEntries.set(key, { raw, promise: p });
      pendingVaultUpgradePromises.add(p);
    }
    return null;
  }
  if ((raw.startsWith('fs_enc_v2:') || raw.startsWith('fs_enc_v1:')) && vaultSyncCipherCache.get(key) === raw && vaultPlaintextCache.has(key)) {
    return vaultPlaintextCache.get(key) ?? null;
  }
  const decoded = unprotectLocalStorageValue(key, raw);
  if (decoded !== null && (raw.startsWith('fs_enc_v2:') || raw.startsWith('fs_enc_v1:'))) {
    vaultSyncCipherCache.set(key, raw);
    vaultPlaintextCache.set(key, decoded);
  }
  return decoded;
}

function hasLegacyVaultEntriesInStorage(): boolean {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.length === 'number') {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k === DEVICE_VAULT_SEED_KEY) continue;
        const v = safeLocalStorageGet(k);
        if (v && (v.startsWith('fs_enc_v1:') || v.startsWith('fs_enc_v2:'))) {
          return true;
        }
      }
    }
  } catch {}
  return false;
}

export function safeProtectedSet(key: string, plaintext: string): boolean {
  const nextVer = (vaultWriteVersion.get(key) || 0) + 1;
  vaultWriteVersion.set(key, nextVer);
  knownProtectedKeys.add(key);
  vaultPlaintextCache.set(key, plaintext);
  vaultAesCipherCache.delete(key);

  const syncCipher = protectLocalStorageValue(key, plaintext);
  vaultSyncCipherCache.set(key, syncCipher);
  const shouldUpgradeAes =
    hasIndexedDbVaultSupport() ||
    (typeof crypto !== 'undefined' && Boolean(crypto.subtle));

  // If writing a sync fs_enc_v2 fallback in an IDB browser, temporarily persist the vault seed
  // until async WebCrypto fs_aes_v1 upgrade completes so a fast tab close never loses the MAC/XOR key.
  if (
    hasIndexedDbVaultSupport() &&
    (syncCipher.startsWith('fs_enc_v2:') || syncCipher.startsWith('fs_enc_v1:')) &&
    inMemoryVaultSeed
  ) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEVICE_VAULT_SEED_KEY, inMemoryVaultSeed);
      }
    } catch {}
  }

  const syncOk = safeLocalStorageSet(key, syncCipher);

  if (shouldUpgradeAes) {
    if (hasIndexedDbVaultSupport()) {
      pendingAesKeys.add(key);
    }
    const upgradePromise = protectVaultAesGcmAsync(key, plaintext)
      .then((aesCipher) => {
        if (!aesCipher.startsWith('fs_aes_v1:')) return;
        if (vaultWriteVersion.get(key) !== nextVer) return;
        if (safeLocalStorageGet(key) !== syncCipher) return;
        vaultAesCipherCache.set(key, aesCipher);
        safeLocalStorageSet(key, aesCipher);
      })
      .catch(() => {})
      .finally(() => {
        if (vaultWriteVersion.get(key) === nextVer) {
          pendingAesKeys.delete(key);
        }
        if (
          hasIndexedDbVaultSupport() &&
          pendingAesKeys.size === 0 &&
          !hasLegacyVaultEntriesInStorage() &&
          typeof localStorage !== 'undefined'
        ) {
          try {
            localStorage.removeItem(DEVICE_VAULT_SEED_KEY);
          } catch {}
        }
      });
    pendingVaultUpgradePromises.add(upgradePromise);
    void upgradePromise.finally(() => pendingVaultUpgradePromises.delete(upgradePromise));
  }
  return syncOk;
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  try {
    window.addEventListener('storage', (e: StorageEvent) => {
      if (!e || !e.key || !e.key.startsWith('fairshare_')) return;
      if (e.newValue && e.newValue.startsWith('fs_aes_v1:')) {
        if (vaultAesCipherCache.get(e.key) !== e.newValue) {
          void safeProtectedGet(e.key);
        }
      } else if (e.newValue === null) {
        evictVaultKeyCache(e.key);
      }
    });
  } catch {}
}

export const storageService = {
  getStorageKey(prefix: string, accountId?: string, _mode?: AppSyncMode): string {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    return `${prefix}_${activeId}_ONLINE`;
  },

  isSliceHydrating(prefix: string, accountId?: string): boolean {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    if (isVaultKeyHydrating(`${prefix}_${activeId}_ONLINE`)) return true;
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      if (isVaultKeyHydrating(`${prefix}_acc_current_ONLINE`) || isVaultKeyHydrating(`${prefix}_acc_main_ONLINE`)) {
        return true;
      }
    }
    return false;
  },

  getDeletedContactKeys(accountId?: string, mode?: AppSyncMode): string[] {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const raw = safeLocalStorageGet(key);
    if (!raw) return [];
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  addDeletedContact(contactId: string, _contactName?: string, accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const current = this.getDeletedContactKeys(accountId, mode);
    const idKey = contactId.trim().toLowerCase();
    const set = new Set(current);
    if (idKey) set.add(idKey);
    safeLocalStorageSet(key, JSON.stringify(Array.from(set)));
  },

  isContactDeleted(contactId: string, contactName?: string, accountId?: string, mode?: AppSyncMode): boolean {
    const deleted = this.getDeletedContactKeys(accountId, mode);
    if (deleted.length === 0) return false;
    const set = new Set(deleted);
    const idKey = contactId.trim().toLowerCase();
    if (idKey) return set.has(idKey);
    const nameKey = (contactName || '').trim().toLowerCase().replace(/^@+/, '');
    return Boolean(nameKey) && set.has(nameKey);
  },

  clearDeletedContact(contactId: string, contactName?: string, accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const current = this.getDeletedContactKeys(accountId, mode);
    const idKey = contactId.trim().toLowerCase();
    const nameKey = (contactName || '').trim().toLowerCase().replace(/^@+/, '');
    const filtered = current.filter((k) => k !== idKey && k !== nameKey);
    safeLocalStorageSet(key, JSON.stringify(filtered));
  },

  getDeletedTransactionKeys(accountId?: string, mode?: AppSyncMode): string[] {
    const key = this.getStorageKey('fairshare_deleted_txs', accountId, mode);
    const raw = safeLocalStorageGet(key);
    let list: string[] = [];
    if (raw) {
      try {
        list = JSON.parse(raw);
      } catch {
        list = [];
      }
    }
    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const globalKey = `fairshare_deleted_txs_${cleanAcc}`;
    const rawGlobal = safeLocalStorageGet(globalKey);
    if (rawGlobal) {
      try {
        const globalList: string[] = JSON.parse(rawGlobal);
        for (const id of globalList) {
          if (!list.includes(id)) list.push(id);
        }
      } catch {}
    }
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        for (const id of masterList) {
          if (!list.includes(id)) list.push(id);
        }
      } catch {}
    }
    return list;
  },

  getGlobalDeletedTransactionKeys(): string[] {
    const set = new Set<string>();
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const parsed = JSON.parse(masterRaw);
        if (Array.isArray(parsed)) parsed.forEach((id) => set.add(String(id).trim()));
      } catch {}
    }
    // Also scan any existing account-level deleted tx keys
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('fairshare_deleted_txs')) {
          const raw = localStorage.getItem(k);
          if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) arr.forEach((id) => set.add(String(id).trim()));
          }
        }
      }
    } catch {}
    return Array.from(set);
  },

  trackDeletedTransactionKey(txId: string, accountId?: string, _mode?: AppSyncMode): void {
    if (!txId) return;
    const cleanId = String(txId).trim();

    // 1. Master global deleted transactions registry (survives any account or mode change)
    const masterKey = 'fairshare_master_deleted_txs';
    const rawMaster = safeLocalStorageGet(masterKey);
    let masterList: string[] = [];
    try {
      if (rawMaster) masterList = JSON.parse(rawMaster);
    } catch {}
    if (!masterList.includes(cleanId)) {
      masterList.push(cleanId);
      safeLocalStorageSet(masterKey, JSON.stringify(masterList));
    }

    // 2. ONLINE mode for this account
    const accList = Array.from(new Set([accountId, 'acc_main', 'acc_current'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = this.getStorageKey('fairshare_deleted_txs', acc, 'ONLINE');
      const existing = this.getDeletedTransactionKeys(acc, 'ONLINE');
      if (!existing.includes(cleanId)) {
        existing.push(cleanId);
        safeLocalStorageSet(key, JSON.stringify(existing));
      }
      // Also purge immediately from fairshare_txs so it never resurrects
      const txKey = this.getStorageKey('fairshare_txs', acc, 'ONLINE');
      const rawTxs = safeLocalStorageGet(txKey);
      if (rawTxs) {
        try {
          const txs: Transaction[] = JSON.parse(rawTxs);
          const remaining = txs.filter((t) => t && t.id !== cleanId && t.originalTxId !== cleanId);
          safeLocalStorageSet(txKey, JSON.stringify(remaining));
        } catch {}
      }
      const globalKey = `fairshare_deleted_txs_${acc}`;
      const rawGlobal = safeLocalStorageGet(globalKey);
      let globalList: string[] = [];
      try {
        if (rawGlobal) globalList = JSON.parse(rawGlobal);
      } catch {}
      if (!globalList.includes(cleanId)) {
        globalList.push(cleanId);
        safeLocalStorageSet(globalKey, JSON.stringify(globalList));
      }
    }
  },

  untrackDeletedTransactionKey(txId: string, accountId?: string): void {
    if (!txId) return;
    const cleanId = String(txId).trim();

    const masterKey = 'fairshare_master_deleted_txs';
    const rawMaster = safeLocalStorageGet(masterKey);
    if (rawMaster) {
      try {
        const masterList: string[] = JSON.parse(rawMaster);
        const filtered = masterList.filter((id) => id !== cleanId);
        safeLocalStorageSet(masterKey, JSON.stringify(filtered));
      } catch {}
    }

    const accList = Array.from(new Set([accountId, 'acc_main', 'acc_current'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = this.getStorageKey('fairshare_deleted_txs', acc, 'ONLINE');
      const existing = this.getDeletedTransactionKeys(acc, 'ONLINE').filter((id) => id !== cleanId);
      safeLocalStorageSet(key, JSON.stringify(existing));

      const globalKey = `fairshare_deleted_txs_${acc}`;
      const rawGlobal = safeLocalStorageGet(globalKey);
      if (rawGlobal) {
        try {
          const globalList: string[] = JSON.parse(rawGlobal);
          const filtered = globalList.filter((id) => id !== cleanId);
          safeLocalStorageSet(globalKey, JSON.stringify(filtered));
        } catch {}
      }
    }
  },

  isTransactionDeleted(txId: string, accountId?: string, mode?: AppSyncMode): boolean {
    if (!txId) return false;
    const cleanId = String(txId).trim();

    // Check master global list first
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        if (masterList.includes(cleanId)) return true;
      } catch {}
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const globalKey = `fairshare_deleted_txs_${cleanAcc}`;
    const rawGlobal = safeLocalStorageGet(globalKey);
    if (rawGlobal) {
      try {
        const list: string[] = JSON.parse(rawGlobal);
        if (list.includes(cleanId)) return true;
      } catch {}
    }
    const list = this.getDeletedTransactionKeys(accountId, mode);
    return list.includes(cleanId);
  },

  getArchivedContactKeys(accountId?: string): string[] {
    const listSet = new Set<string>();
    const masterRaw = safeLocalStorageGet('fairshare_master_archived_contacts');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        if (Array.isArray(masterList)) masterList.forEach((k) => listSet.add(k.toLowerCase().replace(/^@+/, '')));
      } catch {}
    }
    const cleanId = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const key = `fairshare_archived_contacts_${cleanId}`;
    const raw = safeLocalStorageGet(key);
    if (raw) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.forEach((k: string) => listSet.add(k.toLowerCase().replace(/^@+/, '')));
      } catch {}
    }
    // Also scan all local storage archived contact keys
    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('fairshare_archived_contacts')) {
            const r = localStorage.getItem(k);
            if (r) {
              const parsed = JSON.parse(r);
              if (Array.isArray(parsed)) {
                parsed.forEach((item) => listSet.add(String(item).toLowerCase().replace(/^@+/, '')));
              }
            }
          }
        }
      }
    } catch {}
    return Array.from(listSet);
  },

  trackArchivedContactKey(contactId: string, accountId?: string): void {
    if (!contactId) return;
    const clean = String(contactId).trim().toLowerCase().replace(/^@+/, '');

    // Master global archived contacts
    const masterKey = 'fairshare_master_archived_contacts';
    const masterRaw = safeLocalStorageGet(masterKey);
    let masterList: string[] = [];
    try {
      if (masterRaw) masterList = JSON.parse(masterRaw);
    } catch {}
    if (!masterList.includes(clean)) {
      masterList.push(clean);
      safeLocalStorageSet(masterKey, JSON.stringify(masterList));
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const accList = Array.from(new Set([cleanAcc, 'acc_current', 'acc_main'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = `fairshare_archived_contacts_${acc}`;
      const list = this.getArchivedContactKeys(acc);
      if (!list.includes(clean)) {
        list.push(clean);
        safeLocalStorageSet(key, JSON.stringify(list));
      }
    }
    const isLocalArchiveKey = clean.startsWith('c-online-local-') || clean.startsWith('c-local-') || clean.startsWith('local:');
    const isFriendUidKey = clean.startsWith('friend-uid:');
    const friendUid = isFriendUidKey ? clean.slice('friend-uid:'.length).trim() : '';
    const isFriendArchiveKey =
      clean.startsWith('friend-user:') ||
      clean.startsWith('friend:') ||
      clean.startsWith('cnt_peer_') ||
      (clean.startsWith('c-online-') && !clean.startsWith('c-online-local-') && !clean.startsWith('c-online-friend-'));
    const friendPeer = isFriendArchiveKey
      ? clean.replace(/^(friend-user:|friend:|c-online-|cnt_peer_)/, '')
      : '';
    const localNameOnly = clean.startsWith('local:') ? clean.replace(/^local:/, '') : '';

    // Mark isArchived in ONLINE contacts and transactions
    for (const acc of accList) {
      const cKey = this.getStorageKey('fairshare_contacts', acc, 'ONLINE');
      const rawC = safeProtectedGet(cKey);
      if (rawC) {
        try {
          const clist: Contact[] = JSON.parse(rawC);
          let changed = false;
          const updated = clist.map((c) => {
            const cIdLow = (c.id || '').toLowerCase();
            const cUidLow = String(c.userId || '').trim().toLowerCase();
            const cNameLow = (c.name || '').toLowerCase().replace(/^@+/, '');
            const cUserLow = (c.username || '').toLowerCase().replace(/^@+/, '');
            const cIsFriend = isFriendContact(c);
            const matches =
              (cIdLow && cIdLow === clean) ||
              (isFriendUidKey && cIsFriend && Boolean(friendUid) && cUidLow === friendUid) ||
              (isFriendArchiveKey && cIsFriend && !cUidLow && Boolean(friendPeer) && (cUserLow === friendPeer || cNameLow === friendPeer)) ||
              (isLocalArchiveKey && !cIsFriend && !cIdLow && Boolean(localNameOnly) && cNameLow === localNameOnly) ||
              (!isLocalArchiveKey && !isFriendArchiveKey && !isFriendUidKey && !cIdLow && cNameLow === clean);
            if (matches && !c.isArchived) {
              changed = true;
              return { ...c, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
            }
            return c;
          });
          if (changed) safeProtectedSet(cKey, JSON.stringify(updated));
        } catch {}
      }
      const tKey = this.getStorageKey('fairshare_txs', acc, 'ONLINE');
      const rawT = safeProtectedGet(tKey);
      if (rawT) {
        try {
          const tlist: Transaction[] = JSON.parse(rawT);
          let changed = false;
          const updated = tlist.map((tx) => {
            const txCIdLow = (tx.contactId || '').toLowerCase();
            const txNameLow = (tx.contactName || '').toLowerCase().replace(/^@+/, '');
            const txSenderLow = (tx.senderUsername || '').toLowerCase().replace(/^@+/, '');
            const txTargetLow = (tx.targetUsername || '').toLowerCase().replace(/^@+/, '');
            const txFUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
            const txSUid = String(tx.senderUserId || '').trim().toLowerCase();
            const txTUid = String(tx.targetUserId || '').trim().toLowerCase();
            const txIsDirectLocal = Boolean(
              tx.isDirectDebt ||
              (tx.isDirectCashflow && !tx.isRequestCashflow) ||
              txCIdLow.startsWith('c-online-local-') ||
              txCIdLow.startsWith('c-local-')
            );
            const txIsPeerRequest = Boolean(
              tx.isRequestCashflow ||
              Boolean(tx.targetUsername) ||
              (txCIdLow.startsWith('c-online-') && !txCIdLow.startsWith('c-online-local-'))
            );
            const matches =
              (txCIdLow && txCIdLow === clean) ||
              (isFriendUidKey && !txIsDirectLocal && !tx.isDeletedPeerSnapshot && Boolean(friendUid) && (txFUid === friendUid || txSUid === friendUid || txTUid === friendUid)) ||
              (isFriendArchiveKey && !txIsDirectLocal && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && Boolean(friendPeer) && (txSenderLow === friendPeer || txTargetLow === friendPeer || (!txCIdLow && txNameLow === friendPeer))) ||
              (isLocalArchiveKey && !txIsPeerRequest && !tx.isDeletedPeerSnapshot && !txCIdLow && Boolean(localNameOnly) && txNameLow === localNameOnly) ||
              (!isLocalArchiveKey && !isFriendArchiveKey && !isFriendUidKey && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && !txCIdLow && txNameLow === clean);
            if (matches && !tx.isArchived) {
              changed = true;
              return { ...tx, isArchived: true, archivedAt: tx.archivedAt || new Date().toISOString() };
            }
            return tx;
          });
          if (changed) safeProtectedSet(tKey, JSON.stringify(updated));
        } catch {}
      }
    }
  },

  untrackArchivedContactKey(contactId: string, accountId?: string): void {
    if (!contactId) return;
    const clean = String(contactId).trim().toLowerCase().replace(/^@+/, '');

    // Master global untrack
    const masterKey = 'fairshare_master_archived_contacts';
    const masterRaw = safeLocalStorageGet(masterKey);
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        const updated = masterList.filter((id) => id.toLowerCase().replace(/^@+/, '') !== clean);
        safeLocalStorageSet(masterKey, JSON.stringify(updated));
      } catch {}
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const accList = Array.from(new Set([cleanAcc, 'acc_current', 'acc_main'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = `fairshare_archived_contacts_${acc}`;
      const list = this.getArchivedContactKeys(acc).filter((id) => id.toLowerCase().replace(/^@+/, '') !== clean);
      safeLocalStorageSet(key, JSON.stringify(list));
    }

    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('fairshare_archived_contacts')) {
            const raw = localStorage.getItem(k);
            if (raw) {
              try {
                const arr = JSON.parse(raw);
                if (Array.isArray(arr)) {
                  const filtered = arr.filter((item) => String(item).toLowerCase().replace(/^@+/, '').trim() !== clean);
                  safeLocalStorageSet(k, JSON.stringify(filtered));
                }
              } catch {}
            }
          }
        }
      }
    } catch {}

    const isLocalArchiveKey = clean.startsWith('c-online-local-') || clean.startsWith('c-local-') || clean.startsWith('local:');
    const isFriendUidKey = clean.startsWith('friend-uid:');
    const friendUid = isFriendUidKey ? clean.slice('friend-uid:'.length).trim() : '';
    const isFriendArchiveKey =
      clean.startsWith('friend-user:') ||
      clean.startsWith('friend:') ||
      clean.startsWith('cnt_peer_') ||
      (clean.startsWith('c-online-') && !clean.startsWith('c-online-local-') && !clean.startsWith('c-online-friend-'));
    const friendPeer = isFriendArchiveKey
      ? clean.replace(/^(friend-user:|friend:|c-online-|cnt_peer_)/, '')
      : '';
    const localNameOnly = clean.startsWith('local:') ? clean.replace(/^local:/, '') : '';

    // Restore isArchived in ONLINE contacts and transactions
    const extraMatchedIds = new Set<string>();
    for (const acc of accList) {
      const cKey = this.getStorageKey('fairshare_contacts', acc, 'ONLINE');
      const rawC = safeProtectedGet(cKey);
      if (rawC) {
        try {
          const clist: Contact[] = JSON.parse(rawC);
          let changed = false;
          const updated = clist.map((c) => {
            const cIdLow = (c.id || '').toLowerCase();
            const cUidLow = String(c.userId || '').trim().toLowerCase();
            const cNameLow = (c.name || '').toLowerCase().replace(/^@+/, '');
            const cUserLow = (c.username || '').toLowerCase().replace(/^@+/, '');
            const cIsFriend = isFriendContact(c);
            const matches =
              (cIdLow && cIdLow === clean) ||
              (isFriendUidKey && cIsFriend && Boolean(friendUid) && cUidLow === friendUid) ||
              (isFriendArchiveKey && cIsFriend && !cUidLow && Boolean(friendPeer) && (cUserLow === friendPeer || cNameLow === friendPeer)) ||
              (isLocalArchiveKey && !cIsFriend && !cIdLow && Boolean(localNameOnly) && cNameLow === localNameOnly) ||
              (!isLocalArchiveKey && !isFriendArchiveKey && !isFriendUidKey && !cIdLow && cNameLow === clean);
            if (matches) {
              if (cIdLow) extraMatchedIds.add(cIdLow);
              if (c.isArchived) {
                changed = true;
                return { ...c, isArchived: false, archivedAt: undefined };
              }
            }
            return c;
          });
          if (changed) safeProtectedSet(cKey, JSON.stringify(updated));
        } catch {}
      }
      const tKey = this.getStorageKey('fairshare_txs', acc, 'ONLINE');
      const rawT = safeProtectedGet(tKey);
      if (rawT) {
        try {
          const tlist: Transaction[] = JSON.parse(rawT);
          let changed = false;
          const updated = tlist.map((tx) => {
            const txCIdLow = (tx.contactId || '').toLowerCase();
            const txNameLow = (tx.contactName || '').toLowerCase().replace(/^@+/, '');
            const txSenderLow = (tx.senderUsername || '').toLowerCase().replace(/^@+/, '');
            const txTargetLow = (tx.targetUsername || '').toLowerCase().replace(/^@+/, '');
            const txFUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
            const txSUid = String(tx.senderUserId || '').trim().toLowerCase();
            const txTUid = String(tx.targetUserId || '').trim().toLowerCase();
            const txIsDirectLocal = Boolean(
              tx.isDirectDebt ||
              (tx.isDirectCashflow && !tx.isRequestCashflow) ||
              txCIdLow.startsWith('c-online-local-') ||
              txCIdLow.startsWith('c-local-')
            );
            const txIsPeerRequest = Boolean(
              tx.isRequestCashflow ||
              Boolean(tx.targetUsername) ||
              (txCIdLow.startsWith('c-online-') && !txCIdLow.startsWith('c-online-local-'))
            );
            const matches =
              (txCIdLow && (txCIdLow === clean || extraMatchedIds.has(txCIdLow))) ||
              (isFriendUidKey && !txIsDirectLocal && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && Boolean(friendUid) && (txFUid === friendUid || txSUid === friendUid || txTUid === friendUid)) ||
              (isFriendArchiveKey && !txIsDirectLocal && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && Boolean(friendPeer) && (txSenderLow === friendPeer || txTargetLow === friendPeer || (!txCIdLow && txNameLow === friendPeer))) ||
              (isLocalArchiveKey && !txIsPeerRequest && !tx.isDeletedPeerSnapshot && !txCIdLow && Boolean(localNameOnly) && txNameLow === localNameOnly) ||
              (!isLocalArchiveKey && !isFriendArchiveKey && !isFriendUidKey && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && !txCIdLow && txNameLow === clean);
            if (matches && tx.isArchived) {
              changed = true;
              return { ...tx, isArchived: false, archivedAt: undefined };
            }
            return tx;
          });
          if (changed) safeProtectedSet(tKey, JSON.stringify(updated));
        } catch {}
      }
    }

    if (extraMatchedIds.size > 0) {
      const mRaw = safeLocalStorageGet('fairshare_master_archived_contacts');
      if (mRaw) {
        try {
          const mArr: string[] = JSON.parse(mRaw);
          if (Array.isArray(mArr)) {
            const filtered = mArr.filter((item) => !extraMatchedIds.has(String(item).toLowerCase().replace(/^@+/, '').trim()));
            safeLocalStorageSet('fairshare_master_archived_contacts', JSON.stringify(filtered));
          }
        } catch {}
      }
      for (const acc of accList) {
        const key = `fairshare_archived_contacts_${acc}`;
        const list = this.getArchivedContactKeys(acc).filter((item) => !extraMatchedIds.has(String(item).toLowerCase().replace(/^@+/, '').trim()));
        safeLocalStorageSet(key, JSON.stringify(list));
      }
      try {
        if (typeof localStorage !== 'undefined') {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('fairshare_archived_contacts')) {
              const raw = localStorage.getItem(k);
              if (raw) {
                try {
                  const arr = JSON.parse(raw);
                  if (Array.isArray(arr)) {
                    const filtered = arr.filter((item) => !extraMatchedIds.has(String(item).toLowerCase().replace(/^@+/, '').trim()));
                    safeLocalStorageSet(k, JSON.stringify(filtered));
                  }
                } catch {}
              }
            }
          }
        }
      } catch {}
    }
  },

  isContactArchivedInOtherMode(_contactId: string, _contactName?: string, _accountId?: string, _currentMode?: AppSyncMode): boolean {
    return false;
  },

  getContacts(accountId?: string, mode?: AppSyncMode): Contact[] {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const primaryKey = `fairshare_contacts_${activeId}_ONLINE`;
    let raw = safeProtectedGet(primaryKey);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (!raw && isAlias) {
      const fallbackIds = ['acc_current', 'acc_main'];
      for (const fbId of fallbackIds) {
        const fbKey = `fairshare_contacts_${fbId}_ONLINE`;
        const cand = safeProtectedGet(fbKey);
        if (cand) {
          raw = cand;
          break;
        }
      }
    }
    let contacts: Contact[] = [];
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = safeProtectedGet(STORAGE_KEYS.CONTACTS);
      if (legacy) {
        safeProtectedSet(primaryKey, legacy);
        try {
          contacts = JSON.parse(legacy);
        } catch {
          contacts = [];
        }
      }
    } else {
      try {
        contacts = JSON.parse(raw);
      } catch {
        contacts = [];
      }
    }
    const deletedKeys = this.getDeletedContactKeys(accountId, mode);
    const deletedSet = new Set(deletedKeys.map((k) => k.toLowerCase().replace(/^@+/, '')));
    contacts = contacts.filter((c) => {
      if (!c) return false;
      const cId = (c.id || '').trim().toLowerCase();
      const cName = (c.name || '').trim().toLowerCase().replace(/^@+/, '');
      if (cId) return !deletedSet.has(cId);
      return !cName || !deletedSet.has(cName);
    });
    const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    if (archivedKeys.size > 0) {
      contacts = contacts.map((c) => {
        const cId = (c.id || '').toLowerCase();
        const cUid = String(c.userId || '').trim().toLowerCase();
        const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
        const cUser = (c.username || '').toLowerCase().replace(/^@+/, '');
        const cIsFriend = isFriendContact(c);
        const isArchivedInOther = this.isContactArchivedInOtherMode(c.id, c.name, accountId, mode);
        const isArchivedByKey = cId
          ? archivedKeys.has(cId) ||
            (cIsFriend && cUid
              ? archivedKeys.has(`friend-uid:${cUid}`)
              : (cIsFriend && Boolean(cUser) && archivedKeys.has(`friend-user:${cUser}`)))
          : (cIsFriend
              ? (cUid
                  ? archivedKeys.has(`friend-uid:${cUid}`)
                  : (Boolean(cUser) && (archivedKeys.has(`friend-user:${cUser}`) || archivedKeys.has(`friend:${cUser}`))) || (Boolean(cName) && archivedKeys.has(`friend:${cName}`)))
              : Boolean(cName) && archivedKeys.has(`local:${cName}`));
        const unarchivedMs = c.unarchivedAt ? new Date(c.unarchivedAt).getTime() : 0;
        const archivedMs = c.archivedAt ? new Date(c.archivedAt).getTime() : 0;
        if (c.isArchived === false && ((unarchivedMs > 0 && unarchivedMs >= archivedMs) || (!isArchivedInOther && !isArchivedByKey))) {
          return c;
        }
        if (isArchivedByKey || isArchivedInOther || c.isArchived) {
          return { ...c, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
        }
        return c;
      });
    }
    // Ensure avatarImage and custom styling are enriched strictly for online friends (never leak friend profile to local contacts)
    contacts = contacts.map((c) => {
      if (!c) return c;
      const isFriend = isFriendContact(c);
      if (!isFriend) return c;
      const prof = c.username || c.name ? this.getUserProfile(c.username || c.name) : null;
      if (prof) {
        return {
          ...c,
          avatarImage: c.avatarImage === '' ? '' : (c.avatarImage || prof.avatarImage),
          avatarColor: (c.customColorSet ? c.avatarColor : undefined) || prof.avatarColor || c.avatarColor,
        };
      }
      return c;
    });

    return contacts;
  },

  saveContacts(contacts: Contact[], accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const primaryKey = `fairshare_contacts_${activeId}_ONLINE`;
    const deletedKeys = this.getDeletedContactKeys(accountId, mode);
    const deletedSet = new Set(deletedKeys.map((k) => k.toLowerCase().replace(/^@+/, '')));
    const filtered = (contacts || []).filter((c) => {
      if (!c) return false;
      const cId = (c.id || '').trim().toLowerCase();
      const cName = (c.name || '').trim().toLowerCase().replace(/^@+/, '');
      if (cId) return !deletedSet.has(cId);
      return !cName || !deletedSet.has(cName);
    });

    // Record friend contacts avatar and styling in user profile cache for instant retrieval without flickering
    for (const c of filtered) {
      if (c && (isFriendContact(c) || Boolean(c.username)) && (c.avatarImage || c.avatarColor)) {
        const u = c.username || c.name;
        if (u) {
          this.saveUserProfile({
            username: u,
            name: c.name,
            avatarColor: c.avatarColor,
            avatarImage: c.avatarImage,
            phone: c.phone,
          });
        }
      }
    }

    for (const c of filtered) {
      const cIsFriend = isFriendContact(c);
      const cKind = cIsFriend ? 'friend' : 'local';
      const cUid = String(c.userId || '').trim().toLowerCase();
      const cUser = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cName = (c.name || '').trim().toLowerCase().replace(/^@+/, '');
      if (c.isArchived) {
        if (c.id) this.trackArchivedContactKey(c.id, accountId);
        else if (c.name) this.trackArchivedContactKey(`${cKind}:${c.name}`, accountId);
      } else if (c.isArchived === false) {
        if (c.id) this.untrackArchivedContactKey(c.id, accountId);
        if (cIsFriend && cUid) this.untrackArchivedContactKey(`friend-uid:${cUid}`, accountId);
        if (cIsFriend && cUser) this.untrackArchivedContactKey(`friend-user:${cUser}`, accountId);
        if (cIsFriend && cUser) this.untrackArchivedContactKey(`friend:${cUser}`, accountId);
        if (cName) this.untrackArchivedContactKey(`${cKind}:${cName}`, accountId);
      }
    }

    // Re-query after tracking or untracking archived contacts
    const activeArchivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    const processed = filtered.map((c) => {
      const cId = (c.id || '').toLowerCase();
      const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
      const cUser = (c.username || '').toLowerCase().replace(/^@+/, '');
      const cUid = String(c.userId || '').trim().toLowerCase();
      const cIsFriend = isFriendContact(c);
      const cKind = cIsFriend ? 'friend' : 'local';
      if (c.isArchived === false) {
        return { ...c, mode: 'ONLINE' as AppSyncMode, isArchived: false, archivedAt: undefined };
      }
      const archivedByKey = cId
        ? activeArchivedKeys.has(cId) ||
          (cIsFriend && cUid
            ? activeArchivedKeys.has(`friend-uid:${cUid}`)
            : (cIsFriend && Boolean(cUser) && activeArchivedKeys.has(`friend-user:${cUser}`)))
        : Boolean(cName) && activeArchivedKeys.has(`${cKind}:${cName}`);
      if (c.isArchived || archivedByKey) {
        return { ...c, mode: 'ONLINE' as AppSyncMode, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
      }
      return { ...c, mode: 'ONLINE' as AppSyncMode, isArchived: false, archivedAt: undefined };
    });

    const jsonStr = JSON.stringify(processed);
    safeProtectedSet(primaryKey, jsonStr);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeProtectedSet(`fairshare_contacts_acc_current_ONLINE`, jsonStr);
      safeProtectedSet(`fairshare_contacts_acc_main_ONLINE`, jsonStr);
    }
  },

  getFriends(accountId: string): string[] {
    const raw = safeProtectedGet(`fairshare_friends_${accountId}`);
    if (!raw) return [];
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  saveFriends(accountId: string, friends: string[]): void {
    safeProtectedSet(`fairshare_friends_${accountId}`, JSON.stringify(friends));
  },

  /**
   * User Profiles Cache: Stores peer usernames, avatar images, avatar colors and display names
   * so avatars are consistently rendered across all friend interactions and accounts
   */
  getUserProfile(username: string): { id?: string; username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string } | null {
    if (!username) return null;
    const clean = username.toLowerCase().replace(/^@+/, '').trim();
    const raw = safeProtectedGet('fairshare_user_profiles_cache');
    if (!raw) return null;
    try {
      const map = JSON.parse(raw);
      return map[clean] || null;
    } catch {
      return null;
    }
  },

  saveUserProfile(profile: { id?: string; username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string }): void {
    if (!profile?.username) return;
    const clean = profile.username.toLowerCase().replace(/^@+/, '').trim();
    const raw = safeProtectedGet('fairshare_user_profiles_cache');
    let map: Record<string, any> = {};
    try {
      if (raw) map = JSON.parse(raw);
    } catch {}
    map[clean] = {
      ...map[clean],
      ...profile,
      username: clean,
    };
    safeProtectedSet('fairshare_user_profiles_cache', JSON.stringify(map));
  },

  saveUserProfiles(profiles: Array<{ id?: string; username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string }>): void {
    if (!Array.isArray(profiles) || profiles.length === 0) return;
    const raw = safeProtectedGet('fairshare_user_profiles_cache');
    let map: Record<string, any> = {};
    try {
      if (raw) map = JSON.parse(raw);
    } catch {}
    for (const p of profiles) {
      if (!p?.username) continue;
      const clean = p.username.toLowerCase().replace(/^@+/, '').trim();
      map[clean] = {
        ...map[clean],
        ...p,
        username: clean,
      };
    }
    safeProtectedSet('fairshare_user_profiles_cache', JSON.stringify(map));
  },

  getTransactions(accountId?: string, mode?: AppSyncMode): Transaction[] {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const primaryKey = `fairshare_txs_${activeId}_ONLINE`;
    let raw = safeProtectedGet(primaryKey);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (!raw && isAlias) {
      const fallbackIds = ['acc_current', 'acc_main'];
      for (const fbId of fallbackIds) {
        const fbKey = `fairshare_txs_${fbId}_ONLINE`;
        const cand = safeProtectedGet(fbKey);
        if (cand) {
          raw = cand;
          break;
        }
      }
    }
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = safeProtectedGet(STORAGE_KEYS.TRANSACTIONS);
      if (legacy) {
        safeProtectedSet(primaryKey, legacy);
        try {
          const parsed = JSON.parse(legacy);
          return parsed.map((tx: any) => ({
            ...tx,
            mode: 'ONLINE',
            originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
            originalCurrency: tx.originalCurrency ?? 'USD',
          }));
        } catch {
          return [];
        }
      }
      return [];
    }
    try {
      const parsed: Transaction[] = JSON.parse(raw);
      const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
      const processed = parsed
        .filter((tx) => !this.isTransactionDeleted(tx.id, accountId, mode) && (!tx.originalTxId || !this.isTransactionDeleted(tx.originalTxId, accountId, mode)))
        .map((tx) => {
          const cId = (tx.contactId || '').toLowerCase();
          const cName = (tx.contactName || '').toLowerCase().replace(/^@+/, '');
          const sUser = (tx.senderUsername || '').toLowerCase().replace(/^@+/, '');
          const tgUser = (tx.targetUsername || '').toLowerCase().replace(/^@+/, '');
          const sUid = String(tx.senderUserId || '').trim().toLowerCase();
          const tgUid = String(tx.targetUserId || '').trim().toLowerCase();
          const isArchivedByKey = archivedKeys.size > 0 && (
            cId
              ? archivedKeys.has(cId)
              : (!tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx && (
                  (Boolean(sUid) && archivedKeys.has(`friend-uid:${sUid}`)) ||
                  (Boolean(tgUid) && archivedKeys.has(`friend-uid:${tgUid}`)) ||
                  (Boolean(cName) && archivedKeys.has(cName)) ||
                  (!sUid && Boolean(sUser) && archivedKeys.has(sUser)) ||
                  (!tgUid && Boolean(tgUser) && archivedKeys.has(tgUser))
                ))
          );
          const shouldBeArchived = Boolean(tx.isArchived) || isArchivedByKey;
          const hasTxDueDate = typeof tx.dueDate === 'string' && tx.dueDate.trim().length > 0;
          const isConfirmedUndatedCashflow =
            !hasTxDueDate &&
            (Boolean(tx.isDirectCashflow) || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') &&
            tx.status !== 'REJECTED' &&
            tx.status !== 'CANCELLED' &&
            !tx.canceledBy &&
            tx.status !== 'PENDING_APPROVAL' &&
            tx.status !== 'PENDING';
          return {
            ...tx,
            mode: 'ONLINE' as AppSyncMode,
            settled: Boolean(tx.settled) || isConfirmedUndatedCashflow,
            isArchived: shouldBeArchived ? true : tx.isArchived,
            originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
            originalCurrency: tx.originalCurrency ?? 'USD',
          };
        });

      const pruned = pruneExpiredPendingRequests(processed);
      if (pruned.changed) {
        safeProtectedSet(primaryKey, JSON.stringify(pruned.transactions));
        mergePrunedSummary(activeId, pruned);
      }
      return pruned.transactions;
    } catch {
      return [];
    }
  },

  saveTransactions(transactions: Transaction[], accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const primaryKey = `fairshare_txs_${activeId}_ONLINE`;
    const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    const filtered = (transactions || [])
      .filter(
        (tx) => !this.isTransactionDeleted(tx.id, accountId, mode) && (!tx.originalTxId || !this.isTransactionDeleted(tx.originalTxId, accountId, mode))
      )
      .map((tx) => {
        const enrichedTx = {
          ...tx,
          mode: 'ONLINE' as AppSyncMode,
        };
        if (enrichedTx.isArchived === false) {
          return { ...enrichedTx, isArchived: false, archivedAt: undefined };
        }
        const cId = (enrichedTx.contactId || '').toLowerCase();
        const cName = (enrichedTx.contactName || '').toLowerCase().replace(/^@+/, '');
        const sUid = String(enrichedTx.senderUserId || '').trim().toLowerCase();
        const tgUid = String(enrichedTx.targetUserId || '').trim().toLowerCase();
        const isDirectLocal = Boolean(enrichedTx.isDirectDebt || (enrichedTx.isDirectCashflow && !enrichedTx.isRequestCashflow));
        const isArchivedByKey = archivedKeys.size > 0 && (
          cId
            ? archivedKeys.has(cId)
            : (!enrichedTx.isDeletedPeerSnapshot && !enrichedTx.isFormerFriendTx && (
                (!isDirectLocal && Boolean(sUid) && archivedKeys.has(`friend-uid:${sUid}`)) ||
                (!isDirectLocal && Boolean(tgUid) && archivedKeys.has(`friend-uid:${tgUid}`)) ||
                (Boolean(cName) && archivedKeys.has(cName))
              ))
        );
        const shouldBeArchived = Boolean(enrichedTx.isArchived) || isArchivedByKey;
        return shouldBeArchived ? { ...enrichedTx, isArchived: true } : enrichedTx;
      });

    const jsonStr = JSON.stringify(filtered);
    safeProtectedSet(primaryKey, jsonStr);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeProtectedSet(`fairshare_txs_acc_current_ONLINE`, jsonStr);
      safeProtectedSet(`fairshare_txs_acc_main_ONLINE`, jsonStr);
    }
  },

  /**
   * Cash Balance in Wallet (Online)
   */
  getWalletCash(accountId?: string, _mode?: AppSyncMode): number {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    
    // 1. Read key for this account (ONLINE)
    const modeKey = `fairshare_wallet_cash_${activeId}_ONLINE`;
    const rawModeVal = safeProtectedGet(modeKey);
    if (rawModeVal !== null) {
      return parseFloat(rawModeVal) || 0;
    }

    // 2. Fallback check for alternate guest alias keys
    const fallbackIds = Array.from(new Set([activeId, 'acc_current', 'acc_main'].filter(Boolean)));
    for (const fbId of fallbackIds) {
      const fbKey = `fairshare_wallet_cash_${fbId}_ONLINE`;
      const fbVal = safeProtectedGet(fbKey);
      if (fbVal !== null) {
        return parseFloat(fbVal) || 0;
      }
    }

    return 0;
  },

  saveWalletCash(cash: number, accountId?: string, _mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const modeKey = `fairshare_wallet_cash_${activeId}_ONLINE`;
    const cashStr = cash.toString();

    safeProtectedSet(modeKey, cashStr);

    // Keep standard alias keys in lockstep only for guest/default alias accounts
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeProtectedSet(`fairshare_wallet_cash_acc_current_ONLINE`, cashStr);
      safeProtectedSet(`fairshare_wallet_cash_acc_main_ONLINE`, cashStr);
    }

    try {
      const rawSettings = safeProtectedGet(STORAGE_KEYS.SETTINGS);
      if (rawSettings) {
        const s = JSON.parse(rawSettings);
        if (s.currentWalletCash !== cash || 'currentWalletCashUSD' in s) {
          s.currentWalletCash = cash;
          delete s.currentWalletCashUSD;
          safeProtectedSet(STORAGE_KEYS.SETTINGS, JSON.stringify(s));
        }
      }
    } catch {}
  },

  getSettings(accountId?: string, _mode?: AppSyncMode): AppSettings {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const effectiveAccId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';

    let raw = safeProtectedGet(`fairshare_settings_${effectiveAccId}_ONLINE`);
    if (!raw && isAlias) {
      raw =
        safeProtectedGet('fairshare_settings_acc_current_ONLINE') ||
        safeProtectedGet('fairshare_settings_acc_main_ONLINE') ||
        safeProtectedGet(STORAGE_KEYS.SETTINGS);
    }

    let parsed: AppSettings;
    let rawParsed: Record<string, any> | null = null;
    if (raw) {
      try {
        rawParsed = JSON.parse(raw);
        parsed = { ...DEFAULT_SETTINGS, ...rawParsed };
      } catch {
        parsed = { ...DEFAULT_SETTINGS };
      }
    } else {
      // Preserve global language/theme preference for brand-new accounts without leaking financial or security settings
      parsed = { ...DEFAULT_SETTINGS };
      const globalRaw = safeProtectedGet(STORAGE_KEYS.SETTINGS);
      if (globalRaw) {
        try {
          const g = JSON.parse(globalRaw);
          if (g?.language) parsed.language = g.language;
          if (g?.theme) parsed.theme = g.theme;
        } catch {}
      }
    }

    const legacyCash = typeof rawParsed?.currentWalletCash === 'number'
      ? rawParsed.currentWalletCash
      : (typeof rawParsed?.currentWalletCashUSD === 'number' ? rawParsed.currentWalletCashUSD : 0);
    const walletKeyVal = safeProtectedGet(`fairshare_wallet_cash_${effectiveAccId}_ONLINE`);
    const resolvedCash = walletKeyVal !== null
      ? (parseFloat(walletKeyVal) || 0)
      : (this.getWalletCash(effectiveAccId, 'ONLINE') || legacyCash);
    parsed.currentWalletCash = resolvedCash;
    delete parsed.currentWalletCashUSD;
    return parsed;
  },

  saveSettings(settings: AppSettings, accountId?: string, _mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const effectiveAccId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const cashToSave = typeof settings.currentWalletCash === 'number'
      ? settings.currentWalletCash
      : settings.currentWalletCashUSD;
    if (typeof cashToSave === 'number') {
      this.saveWalletCash(cashToSave, effectiveAccId, 'ONLINE');
    }
    let sanitizedSettings: AppSettings = {
      ...settings,
      currentWalletCash: typeof cashToSave === 'number' ? cashToSave : 0,
    };
    delete sanitizedSettings.currentWalletCashUSD;
    if (settings.security) {
      const cleanSec: SecurityConfig = { ...settings.security };
      if (!cleanSec.pinCode || cleanSec.pinHash) {
        delete cleanSec.pinCode;
      }
      if (!Array.isArray(cleanSec.patternPath) || cleanSec.patternPath.length === 0 || cleanSec.patternHash) {
        delete cleanSec.patternPath;
      }
      sanitizedSettings = { ...sanitizedSettings, security: cleanSec };
    }
    const serialized = JSON.stringify(sanitizedSettings);
    safeProtectedSet(`fairshare_settings_${effectiveAccId}_ONLINE`, serialized);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeProtectedSet('fairshare_settings_acc_current_ONLINE', serialized);
      safeProtectedSet('fairshare_settings_acc_main_ONLINE', serialized);
    }
    const currentActiveId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const resolvedActiveId = (!currentActiveId || currentActiveId === 'acc_main') ? 'acc_current' : currentActiveId;
    if (effectiveAccId === resolvedActiveId) {
      safeProtectedSet(STORAGE_KEYS.SETTINGS, serialized);
    }
  },

  getAccounts(): UserAccount[] {
    const raw = safeProtectedGet(STORAGE_KEYS.ACCOUNTS);
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Filter out any legacy dummy acc_main or acc_current or unauthenticated 'حسابي' placeholder
        const realAccounts = parsed.filter(
          (a) => a && a.id && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
        );
        // If real accounts exist, ALWAYS discard dummy placeholder accounts completely
        if (realAccounts.length > 0) {
          if (realAccounts.length !== parsed.length) {
            this.saveAccounts(realAccounts);
          }
          return realAccounts;
        }
        return parsed.filter((a) => a && a.id !== 'acc_main');
      }
      return [];
    } catch {
      return [];
    }
  },

  saveAccounts(accounts: UserAccount[]): void {
    if (!Array.isArray(accounts)) return;
    const seenIds = new Set<string>();
    const seenUsers = new Set<string>();
    const seenEmails = new Set<string>();
    const deduplicated: UserAccount[] = [];

    for (const acc of accounts) {
      if (!acc || !acc.id) continue;
      const cleanId = String(acc.id).trim().toLowerCase();
      if (seenIds.has(cleanId)) continue;

      const cleanU = (acc.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cleanE = (acc.email || '').trim().toLowerCase();

      // Never allow two local accounts to share the same non-empty username or email
      if (cleanU && seenUsers.has(cleanU)) continue;
      if (cleanE && seenEmails.has(cleanE)) continue;

      seenIds.add(cleanId);
      if (cleanU) seenUsers.add(cleanU);
      if (cleanE) seenEmails.add(cleanE);
      deduplicated.push(acc);
    }
    safeProtectedSet(STORAGE_KEYS.ACCOUNTS, JSON.stringify(deduplicated));
  },

  createDefaultAccount(): UserAccount {
    return {
      id: 'acc_current',
      name: 'حسابي',
      phone: '',
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
    };
  },

  getActiveAccount(): UserAccount {
    const accounts = this.getAccounts();
    const realAccounts = accounts.filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );
    if (realAccounts.length > 0) {
      const activeId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
      const found = realAccounts.find((a) => a && a.id === activeId);
      if (found) return found;
      const current = realAccounts.find((a) => a && a.isCurrent) || realAccounts[0];
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    if (accounts.length === 0) {
      const defaultAcc = this.createDefaultAccount();
      this.saveAccounts([defaultAcc]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
      return defaultAcc;
    }
    const activeId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const normalizedActiveId = (!activeId || activeId === 'acc_main') ? 'acc_current' : activeId;
    const found = accounts.find((a) => a && (a.id === normalizedActiveId || a.id === activeId));
    if (found) {
      if (found.id === 'acc_main') {
        const normalized = { ...found, id: 'acc_current' };
        safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, 'acc_current');
        return normalized;
      }
      return found;
    }
    const current = accounts.find((a) => a && a.isCurrent) || accounts[0];
    if (current) {
      if (current.id === 'acc_main') {
        const normalized = { ...current, id: 'acc_current' };
        safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, 'acc_current');
        return normalized;
      }
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    const defaultAcc = this.createDefaultAccount();
    this.saveAccounts([defaultAcc]);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
    return defaultAcc;
  },

  setActiveAccount(id: string): UserAccount {
    const accounts = this.getAccounts();
    if (accounts.length === 0) {
      const defaultAcc = { ...this.createDefaultAccount(), id };
      this.saveAccounts([defaultAcc]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      return defaultAcc;
    }
    const updated = accounts.map((a) => ({
      ...a,
      isCurrent: a.id === id,
    }));
    this.saveAccounts(updated);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
    return updated.find((a) => a.id === id) || accounts[0];
  },

  createAccount(accountData: Partial<UserAccount> & { name: string; avatarColor: string; mode: AppSyncMode }): UserAccount {
    const accounts = this.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );

    const cleanUser = (accountData.username || '').trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = (accountData.email || '').trim().toLowerCase();
    const incomingId = (accountData.id || '').trim().toLowerCase();

    // Check if an account already exists with the same ID, username, or email
    const existingIndex = accounts.findIndex(
      (a) =>
        (incomingId && a && a.id && a.id.toLowerCase() === incomingId) ||
        (cleanUser && a && a.username && a.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (cleanEmail && a && a.email && a.email.trim().toLowerCase() === cleanEmail)
    );

    if (existingIndex !== -1) {
      const existing = accounts[existingIndex];
      const merged: UserAccount = {
        ...existing,
        ...accountData,
        id: existing.id,
        isCurrent: true,
      };
      const updated = accounts.map((a, idx) => ({ ...a, isCurrent: idx === existingIndex }));
      updated[existingIndex] = merged;
      this.saveAccounts(updated);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, merged.id);
      return merged;
    }

    const newAccount: UserAccount = {
      id: accountData.id || generateRandomAccountId('usr', accounts.map((a) => a.id)),
      name: accountData.name,
      username: accountData.username,
      email: accountData.email,
      phone: accountData.phone,
      age: accountData.age,
      avatarColor: accountData.avatarColor,
      avatarImage: accountData.avatarImage,
      createdAt: accountData.createdAt || new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
    };
    const updated: UserAccount[] = accounts.map((a) => ({ ...a, isCurrent: false }));
    updated.push(newAccount);
    this.saveAccounts(updated);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, newAccount.id);
    return newAccount;
  },

  updateAccount(id: string, updates: Partial<UserAccount>): UserAccount {
    const accounts = this.getAccounts();
    const existingIndex = accounts.findIndex((a) => a && a.id === id);

    // Prevent collision with another existing account's username or email
    const cleanU = (updates.username || '').trim().toLowerCase().replace(/^@+/, '');
    const cleanE = (updates.email || '').trim().toLowerCase();
    if (cleanU || cleanE) {
      const isDup = accounts.some((a) => {
        if (!a || a.id === id) return false;
        const uMatch = cleanU && a.username && a.username.trim().toLowerCase().replace(/^@+/, '') === cleanU;
        const eMatch = cleanE && a.email && a.email.trim().toLowerCase() === cleanE;
        return uMatch || eMatch;
      });
      if (isDup) {
        console.warn('[StorageService] Refusing updateAccount with duplicate username/email');
        if (cleanU) delete (updates as any).username;
        if (cleanE) delete (updates as any).email;
      }
    }

    if (existingIndex === -1) {
      const newAcc: UserAccount = {
        id,
        name: updates.name || 'حسابي',
        phone: updates.phone || '',
        avatarColor: updates.avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
        mode: updates.mode || 'ONLINE',
        isCurrent: true,
        ...updates,
      };
      const updatedList = accounts.length > 0 ? [...accounts, newAcc] : [newAcc];
      this.saveAccounts(updatedList);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      return newAcc;
    }
    const updatedAcc: UserAccount = {
      ...accounts[existingIndex],
      ...updates,
    };
    const updatedList = accounts.map((a, idx) => (idx === existingIndex ? updatedAcc : a));
    this.saveAccounts(updatedList);
    return updatedAcc;
  },

  deleteAccount(id: string): UserAccount {
    const accounts = this.getAccounts();
    const currentActiveId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID) || accounts.find((a) => a?.isCurrent)?.id || '';
    const deletedIdx = accounts.findIndex((a) => a && a.id === id);

    if (accounts.length === 0) {
      const def = this.createDefaultAccount();
      this.saveAccounts([def]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, def.id);
      return def;
    }
    if (accounts.length === 1) {
      if (accounts[0] && accounts[0].id === id) {
        const def = this.createDefaultAccount();
        this.saveAccounts([def]);
        safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, def.id);
        return def;
      }
      return accounts[0];
    }
    const filtered: UserAccount[] = accounts.filter((a) => a && a.id !== id);
    if (filtered.length === 0) {
      const def = this.createDefaultAccount();
      this.saveAccounts([def]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, def.id);
      return def;
    }
    const wasActiveDeleted = deletedIdx !== -1 && (id === currentActiveId || Boolean(accounts[deletedIdx]?.isCurrent));
    let nextActive: UserAccount;
    if (!wasActiveDeleted) {
      nextActive = filtered.find((a) => a.id === currentActiveId) || filtered.find((a) => a.isCurrent) || filtered[0];
    } else {
      // Transition to the immediately older account by browser addition order (or earliest remaining if first was deleted)
      const olderIdx = deletedIdx > 0 ? Math.min(deletedIdx - 1, filtered.length - 1) : 0;
      nextActive = filtered[olderIdx];
    }
    const nextList = filtered.map((a) => ({ ...a, isCurrent: a.id === nextActive.id }));
    this.saveAccounts(nextList);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, nextActive.id);
    return { ...nextActive, isCurrent: true };
  },

  /**
   * Comprehensive Online Vault Purge:
   * Wipes all online data keys for the given account from browser localStorage,
   * guaranteeing no exposed financial transactions remain on shared devices.
   */
  purgeOnlineVault(accountId: string): void {
    if (!accountId) return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          (k.includes(accountId) && k.includes('ONLINE')) ||
          k.startsWith(`fairshare_notifications_${accountId}`) ||
          k.startsWith(`fairshare_notifications_v1_${accountId}`) ||
          k.startsWith(`fairshare_deleted_notifications_v1_${accountId}`) ||
          k.startsWith(`fairshare_notified_debt_deadlines_v1_${accountId}`) ||
          k.startsWith(`fairshare_txs_${accountId}`) ||
          k.startsWith(`fairshare_contacts_${accountId}`) ||
          k.startsWith(`fairshare_friends_${accountId}`) ||
          k.startsWith(`fairshare_archived_contacts_${accountId}`) ||
          k.startsWith(`fairshare_deleted_txs_${accountId}`) ||
          k.startsWith(`fairshare_deleted_contacts_${accountId}`) ||
          k.startsWith(`fairshare_wallet_cash_${accountId}`) ||
          k.startsWith(`fairshare_settings_${accountId}`) ||
          k.startsWith(`fairshare_lock_attempts_${accountId}`) ||
          k === 'fairshare_draft_ONLINE' ||
          k === `fairshare_draft_${accountId}` ||
          k === 'fairshare_wallet_cash_acc_current_ONLINE' ||
          k === 'fairshare_wallet_cash_acc_main_ONLINE' ||
          k === 'fairshare_contacts_acc_current_ONLINE' ||
          k === 'fairshare_contacts_acc_main_ONLINE' ||
          k === 'fairshare_txs_acc_current_ONLINE' ||
          k === 'fairshare_txs_acc_main_ONLINE' ||
          k === 'fairshare_settings_acc_current_ONLINE' ||
          k === 'fairshare_settings_acc_main_ONLINE'
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => {
        localStorage.removeItem(k);
        inMemoryStorage.delete(k);
        evictVaultKeyCache(k);
      });
      // Prune per-account entries from shared debt deadline cache
      const deadlineCacheRaw = localStorage.getItem('fairshare_notified_debt_deadlines_v1');
      if (deadlineCacheRaw) {
        try {
          const parsed = JSON.parse(deadlineCacheRaw);
          if (parsed && typeof parsed === 'object') {
            const prefix = `deadline_${accountId}_`;
            let changed = false;
            for (const key of Object.keys(parsed)) {
              if (key.startsWith(prefix)) {
                delete parsed[key];
                changed = true;
              }
            }
            if (changed) {
              localStorage.setItem('fairshare_notified_debt_deadlines_v1', JSON.stringify(parsed));
            }
          }
        } catch {}
      }
      const fixedPurgeKeys = [
        'fairshare_draft_ONLINE',
        'fairshare_wallet_cash_acc_current_ONLINE',
        'fairshare_wallet_cash_acc_main_ONLINE',
        'fairshare_contacts_acc_current_ONLINE',
        'fairshare_contacts_acc_main_ONLINE',
        'fairshare_txs_acc_current_ONLINE',
        'fairshare_txs_acc_main_ONLINE',
      ];
      fixedPurgeKeys.forEach((fk) => {
        localStorage.removeItem(fk);
        inMemoryStorage.delete(fk);
        evictVaultKeyCache(fk);
      });
    } catch {}
  },

  consumeLastPrunedPendingRequests(accountId?: string): PrunedIdsSummary | null {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const summary = lastPrunedPendingRequestsByAccount.get(activeId) || null;
    if (summary) {
      lastPrunedPendingRequestsByAccount.delete(activeId);
    }
    return summary;
  },

  getContactQuotaStorageKey(scopeId?: string): string {
    const rawActive = scopeId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    return `fairshare_contact_creation_quota_v1_${String(activeId).trim().toLowerCase()}`;
  },

  getCreatedLocalContactTimestamps(scopeId?: string, nowMs: number = Date.now()): number[] {
    const key = this.getContactQuotaStorageKey(scopeId);
    const raw = safeLocalStorageGet(key);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return pruneRolling24hContactTimestamps(Array.isArray(parsed) ? parsed : [], nowMs);
    } catch {
      return [];
    }
  },

  getDailyCreatedLocalContactCount(scopeId?: string, nowMs: number = Date.now()): number {
    return this.getCreatedLocalContactTimestamps(scopeId, nowMs).length;
  },

  recordCreatedLocalContactTimestamp(scopeId?: string, count: number = 1, nowMs: number = Date.now()): number[] {
    const key = this.getContactQuotaStorageKey(scopeId);
    const current = this.getCreatedLocalContactTimestamps(scopeId, nowMs);
    const safeCount = Math.max(0, Math.floor(count));
    for (let i = 0; i < safeCount; i++) {
      current.push(nowMs);
    }
    safeLocalStorageSet(key, JSON.stringify(current));
    return current;
  },

  isStorageQuotaExceeded(): boolean {
    return quotaExceededDetected;
  },

  isOfflineDirectOutboxHydrating(): boolean {
    const raw = safeLocalStorageGet(OFFLINE_DIRECT_OUTBOX_KEY);
    if (!raw || !raw.startsWith('fs_aes_v1:')) return false;
    return vaultAesCipherCache.get(OFFLINE_DIRECT_OUTBOX_KEY) !== raw || !vaultPlaintextCache.has(OFFLINE_DIRECT_OUTBOX_KEY);
  },

  getOfflineDirectOutbox(userId?: string): OfflineDirectQueueItem[] {
    const raw = safeProtectedGet(OFFLINE_DIRECT_OUTBOX_KEY);
    let list: OfflineDirectQueueItem[] = [];
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    // Merge buffered pending mutations if AES-GCM key is still hydrating asynchronously (e.g. from another tab)
    if (pendingOutboxAdditions.length > 0 || pendingOutboxRemovalIds.size > 0 || pendingOutboxClearUserIds.size > 0) {
      const clearAll = pendingOutboxClearUserIds.has('__all__');
      list = clearAll
        ? []
        : list.filter((it) => {
            if (!it) return false;
            const uidLow = String(it.userId || '').trim().toLowerCase();
            if (pendingOutboxClearUserIds.has(uidLow)) return false;
            return (
              !pendingOutboxRemovalIds.has(String(it.opId || '').trim()) &&
              !pendingOutboxRemovalIds.has(String(it.transaction?.id || '').trim())
            );
          });
      for (const addItem of pendingOutboxAdditions) {
        const addTxId = String(addItem.transaction?.id || '').trim();
        if (pendingOutboxRemovalIds.has(addItem.opId) || (addTxId && pendingOutboxRemovalIds.has(addTxId))) continue;
        if (!list.some((it) => it.opId === addItem.opId || String(it.transaction?.id || '').trim() === addTxId)) {
          list.push(addItem);
        }
      }
    }
    if (!userId) return list;
    const cleanUid = String(userId).trim().toLowerCase();
    return list.filter((it) => it && String(it.userId || '').trim().toLowerCase() === cleanUid);
  },

  getOfflineDirectOutboxForAccount(userId: string, accountId: string): OfflineDirectQueueItem[] {
    const cleanAcc = String(accountId || '').trim().toLowerCase();
    return this.getOfflineDirectOutbox(userId).filter(
      (it) => String(it.accountId || '').trim().toLowerCase() === cleanAcc
    );
  },

  isTxQueuedInOfflineDirectOutbox(userId: string, txId: string): boolean {
    if (!userId || !txId) return false;
    const cleanTxId = String(txId).trim();
    return this.getOfflineDirectOutbox(userId).some(
      (it) => String(it?.transaction?.id || '').trim() === cleanTxId || String(it?.opId || '').trim() === cleanTxId
    );
  },

  enqueueOfflineDirectOp(item: OfflineDirectQueueItem): boolean {
    if (!item || !item.opId || !item.userId || !item.transaction?.id) return false;
    // Trigger hydration if another tab wrote an encrypted fs_aes_v1 blob
    if (this.isOfflineDirectOutboxHydrating()) {
      void safeProtectedGet(OFFLINE_DIRECT_OUTBOX_KEY);
      const cleanTxId = String(item.transaction.id).trim();
      pendingOutboxRemovalIds.delete(item.opId);
      if (cleanTxId) pendingOutboxRemovalIds.delete(cleanTxId);
      if (!pendingOutboxAdditions.some((p) => p.opId === item.opId || String(p.transaction?.id || '').trim() === cleanTxId)) {
        pendingOutboxAdditions.push(item);
      }
      return true;
    }
    const all = this.getOfflineDirectOutbox();
    const cleanUid = String(item.userId).trim().toLowerCase();
    const cleanTxId = String(item.transaction.id).trim();
    const exists = all.some(
      (it) =>
        String(it.userId || '').trim().toLowerCase() === cleanUid &&
        (String(it.opId || '').trim() === item.opId || String(it.transaction?.id || '').trim() === cleanTxId)
    );
    if (exists) return true;
    all.push(item);
    return safeProtectedSet(OFFLINE_DIRECT_OUTBOX_KEY, JSON.stringify(all));
  },

  removeOfflineDirectOps(userId: string, opOrTxIds: string[]): void {
    if (!userId || !Array.isArray(opOrTxIds) || opOrTxIds.length === 0) return;
    const cleanUid = String(userId).trim().toLowerCase();
    const idSet = new Set(opOrTxIds.map((id) => String(id || '').trim()).filter(Boolean));
    if (idSet.size === 0) return;
    if (this.isOfflineDirectOutboxHydrating()) {
      void safeProtectedGet(OFFLINE_DIRECT_OUTBOX_KEY);
      for (const remId of idSet) {
        pendingOutboxRemovalIds.add(remId);
      }
      for (let i = pendingOutboxAdditions.length - 1; i >= 0; i--) {
        const p = pendingOutboxAdditions[i];
        if (
          String(p.userId || '').trim().toLowerCase() === cleanUid &&
          (idSet.has(String(p.opId || '').trim()) || idSet.has(String(p.transaction?.id || '').trim()))
        ) {
          pendingOutboxAdditions.splice(i, 1);
        }
      }
      return;
    }
    const all = this.getOfflineDirectOutbox();
    const filtered = all.filter((it) => {
      if (String(it.userId || '').trim().toLowerCase() !== cleanUid) return true;
      const opMatch = idSet.has(String(it.opId || '').trim());
      const txMatch = idSet.has(String(it.transaction?.id || '').trim());
      return !opMatch && !txMatch;
    });
    if (filtered.length === all.length) return;
    if (filtered.length === 0) {
      safeLocalStorageRemove(OFFLINE_DIRECT_OUTBOX_KEY);
      evictVaultKeyCache(OFFLINE_DIRECT_OUTBOX_KEY);
    } else {
      safeProtectedSet(OFFLINE_DIRECT_OUTBOX_KEY, JSON.stringify(filtered));
    }
  },

  getOfflineDirectQuarantine(userId?: string): OfflineDirectQuarantineItem[] {
    const raw = safeProtectedGet(OFFLINE_DIRECT_QUARANTINE_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      const list: OfflineDirectQuarantineItem[] = Array.isArray(parsed) ? parsed : [];
      if (!userId) return list;
      const cleanUid = String(userId).trim().toLowerCase();
      return list.filter((it) => it && String(it.userId || '').trim().toLowerCase() === cleanUid);
    } catch {
      return [];
    }
  },

  quarantineOfflineDirectOps(userId: string, entries: OfflineDirectQuarantineItem[]): void {
    if (!userId || !Array.isArray(entries) || entries.length === 0) return;
    const cleanUid = String(userId).trim().toLowerCase();
    const removeIds = entries.map((e) => e.opId || e.transaction?.id).filter(Boolean);
    this.removeOfflineDirectOps(userId, removeIds);
    const existing = this.getOfflineDirectQuarantine();
    const merged = [...existing];
    for (const entry of entries) {
      const exists = merged.some(
        (m) =>
          String(m.userId || '').trim().toLowerCase() === cleanUid &&
          (String(m.opId || '').trim() === entry.opId ||
            String(m.transaction?.id || '').trim() === String(entry.transaction?.id || '').trim())
      );
      if (!exists) merged.push(entry);
    }
    safeProtectedSet(OFFLINE_DIRECT_QUARANTINE_KEY, JSON.stringify(merged.slice(-100)));
  },

  clearOfflineDirectQuarantine(userId: string, opIds?: string[]): void {
    if (!userId) return;
    const cleanUid = String(userId).trim().toLowerCase();
    const all = this.getOfflineDirectQuarantine();
    const idSet = opIds && opIds.length > 0 ? new Set(opIds.map((id) => String(id || '').trim())) : null;
    const next = all.filter((it) => {
      if (String(it.userId || '').trim().toLowerCase() !== cleanUid) return true;
      if (!idSet) return false;
      return !idSet.has(String(it.opId || '').trim()) && !idSet.has(String(it.transaction?.id || '').trim());
    });
    if (next.length === 0) {
      safeLocalStorageRemove(OFFLINE_DIRECT_QUARANTINE_KEY);
      evictVaultKeyCache(OFFLINE_DIRECT_QUARANTINE_KEY);
    } else {
      safeProtectedSet(OFFLINE_DIRECT_QUARANTINE_KEY, JSON.stringify(next));
    }
  },

  clearOfflineDirectOutbox(userId?: string): void {
    if (!userId) {
      pendingOutboxAdditions.length = 0;
      pendingOutboxRemovalIds.clear();
      pendingOutboxClearUserIds.clear();
      safeLocalStorageRemove(OFFLINE_DIRECT_OUTBOX_KEY);
      evictVaultKeyCache(OFFLINE_DIRECT_OUTBOX_KEY);
      return;
    }
    const cleanUid = String(userId).trim().toLowerCase();
    if (this.isOfflineDirectOutboxHydrating()) {
      void safeProtectedGet(OFFLINE_DIRECT_OUTBOX_KEY);
      pendingOutboxClearUserIds.add(cleanUid);
      for (let i = pendingOutboxAdditions.length - 1; i >= 0; i--) {
        if (String(pendingOutboxAdditions[i]?.userId || '').trim().toLowerCase() === cleanUid) {
          pendingOutboxAdditions.splice(i, 1);
        }
      }
      return;
    }
    const all = this.getOfflineDirectOutbox();
    const next = all.filter((it) => String(it.userId || '').trim().toLowerCase() !== cleanUid);
    if (next.length === 0) {
      safeLocalStorageRemove(OFFLINE_DIRECT_OUTBOX_KEY);
      evictVaultKeyCache(OFFLINE_DIRECT_OUTBOX_KEY);
    } else {
      safeProtectedSet(OFFLINE_DIRECT_OUTBOX_KEY, JSON.stringify(next));
    }
  },
};

export const OFFLINE_DIRECT_OUTBOX_KEY = 'fairshare_offline_direct_outbox_v1';
export const OFFLINE_DIRECT_QUARANTINE_KEY = 'fairshare_offline_direct_quarantine_v1';

export interface OfflineDirectQueueItem {
  opId: string;
  userId: string;
  accountId: string;
  createdAt: string;
  transaction: Transaction;
  localContact?: Contact;
}

export interface OfflineDirectQuarantineItem extends OfflineDirectQueueItem {
  reasonCode?: string;
  error?: string;
  failedAt: string;
}
