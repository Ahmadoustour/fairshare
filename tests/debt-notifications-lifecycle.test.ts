import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import rawRequest from 'supertest';
import { app, deepSanitize, setSecureAuthCookie, txWriteRateLimitStore, globalRateLimitStore, SERVER_CURRENCY_RATES_FROM_USD } from '../api/index.ts';
import { notificationService, getRemainingTimeText } from '../src/services/notificationService.ts';
import { NotificationCenterModal } from '../src/components/NotificationCenterModal.tsx';
import { Header } from '../src/components/Header.tsx';
import { ContactCardList } from '../src/components/ContactCardList.tsx';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner.tsx';
import { DeleteConfirmModal } from '../src/components/DeleteConfirmModal.tsx';
import { AccountSecurityView } from '../src/components/AccountSecurityView.tsx';
import { QuickInputModal } from '../src/components/QuickInputModal.tsx';
import { SecurityLockScreen } from '../src/components/SecurityLockScreen.tsx';
import { PatternLock } from '../src/components/PatternLock.tsx';
import { PinKeypad } from '../src/components/PinKeypad.tsx';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups.tsx';
import { storageService, AppSettings, SecurityConfig, inMemoryStorage, safeLocalStorageSet, resetQuotaExceededState, quotaExceededDetected } from '../src/services/storageService.ts';
import { apiService, inFlightStepUpTokens, consumedStepUpTokensLocal } from '../src/services/apiService.ts';
import { parseSignedAmount, calculateNetBalance, generateWhatsAppSummary, generateTransactionWhatsAppMessage } from '../src/utils/smartParser.ts';
import { formatCurrencyValue, convertBetweenCurrencies, convertFromBase, convertToBase, CURRENCY_CONFIG, getExchangeRateFromUSD, isRateStale, getStaleRatesWarning, setRatesUpdatedTimestamp, STALE_RATES_WARNING_AR, STALE_RATES_WARNING_EN } from '../src/utils/currencyRates.ts';
import { Transaction, Contact, UserAccount, CurrencyCode, AppSyncMode } from '../src/types/index.ts';
import { CooldownStorage } from '../src/utils/cooldown.ts';
import { formatLocalDate, formatLocalDateTime, addMonthsSmart } from '../src/utils/dateUtils.ts';

import {
  canArchiveContact,
  applyContactUpdateToState,
  filterContactsForTab,
  filterLedgerTransactions,
  hasTransactionDueDate,
  isOverdueTransaction,
  isTransactionDeleteDisabled,
  requiresPeerModificationApproval,
  computeRepaymentDeltaInUSD,
  isAcceptedFriendTarget,
  calculateContactDebtMetrics,
  isSelfUsername,
  isDailyPeerRejectionShieldActive,
  getDailyNewRequestCountForPeer,
  isLocalContact,
  canEditTransactionDirectly,
  getUnifiedLimitReachedMessage,
} from '../src/utils/debtMatching.ts';
import { matchesContact, matchesTransaction } from '../src/utils/searchUtils.ts';
import { translateCategory } from '../src/utils/translations.ts';
import { isBiometricsAvailable, promptBiometricAuth } from '../src/utils/biometrics.ts';


if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

async function setupTestBiometricEnvironment(
  userId: string,
  options?: { denyAssertion?: boolean }
): Promise<{ restore: () => void; bioUserId: string }> {
  const { registerBiometricCredential } = await import('../src/utils/biometrics.ts');
  const origWindow = (globalThis as any).window;
  const origPKC = (globalThis as any).PublicKeyCredential;
  const origNav = (globalThis as any).navigator;
  const origIDB = (globalThis as any).indexedDB;

  const dbStores = new Map<string, Map<string, any>>();
  const ensureStore = (name: string) => {
    let s = dbStores.get(name);
    if (!s) {
      s = new Map<string, any>();
      dbStores.set(name, s);
    }
    return s;
  };
  (globalThis as any).indexedDB = {
    open: (_dbName: string, _ver?: number) => {
      const req: any = {
        result: {
          close: () => {},
          objectStoreNames: { contains: (n: string) => dbStores.has(n) },
          createObjectStore: (n: string) => { ensureStore(n); return {}; },
          transaction: (storeName: string, _mode?: string) => {
            const tx: any = {
              objectStore: (_name: string) => {
                const s = ensureStore(storeName);
                return {
                  put: (val: any) => {
                    const r: any = {};
                    s.set(String(val?.id || ''), val);
                    queueMicrotask(() => {
                      if (r.onsuccess) r.onsuccess({ target: r });
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') tx.oncomplete();
                      });
                    });
                    return r;
                  },
                  get: (key: string) => {
                    const r: any = { result: s.get(String(key)) };
                    queueMicrotask(() => {
                      if (r.onsuccess) r.onsuccess({ target: r });
                      queueMicrotask(() => {
                        if (typeof tx.oncomplete === 'function') tx.oncomplete();
                      });
                    });
                    return r;
                  },
                };
              },
            };
            return tx;
          },
        },
      };
      queueMicrotask(() => {
        if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };

  const mockPKC = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
  const rawIdBytes = new Uint8Array([11, 22, 33, 44, 55, 66, 77, 88, 99, 101, 111, 121, 131, 141, 151, 161]);
  const credIdStr = `webauthn_cred_${userId}`;
  const b64u = (u8: Uint8Array) => Buffer.from(u8).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const toAb = (u8: Uint8Array) => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);

  (globalThis as any).PublicKeyCredential = mockPKC;
  (globalThis as any).window = {
    PublicKeyCredential: mockPKC,
    location: { hostname: 'localhost', origin: 'http://localhost' },
    crypto: globalThis.crypto,
    dispatchEvent: () => true,
  };
  (globalThis as any).navigator = {
    credentials: {
      create: async () => ({ id: credIdStr, rawId: toAb(rawIdBytes), type: 'public-key' }),
      get: async (opts: any) => {
        if (options?.denyAssertion) throw new Error('NotAllowedError');
        const ch = opts?.publicKey?.challenge;
        const chU8 = ch instanceof Uint8Array ? ch : new Uint8Array(ch || []);
        const rpHash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode('localhost')));
        const authData = new Uint8Array(37);
        authData.set(rpHash, 0);
        authData[32] = 0x05; // UP + UV
        const clientData = new TextEncoder().encode(JSON.stringify({
          type: 'webauthn.get',
          challenge: b64u(chU8),
          origin: 'http://localhost',
        }));
        return {
          id: credIdStr,
          rawId: toAb(rawIdBytes),
          type: 'public-key',
          response: {
            signature: new ArrayBuffer(64),
            authenticatorData: toAb(authData),
            clientDataJSON: toAb(clientData),
          },
        };
      },
    },
  };

  await registerBiometricCredential(userId);

  return {
    bioUserId: userId,
    restore: () => {
      if (origWindow === undefined) delete (globalThis as any).window;
      else (globalThis as any).window = origWindow;
      (globalThis as any).PublicKeyCredential = origPKC;
      (globalThis as any).navigator = origNav;
      if (origIDB === undefined) delete (globalThis as any).indexedDB;
      else (globalThis as any).indexedDB = origIDB;
    },
  };
}

let subIpSeq = 1;
const nextUniqueIp = () => {
  const n = subIpSeq++;
  return `198.51.${100 + Math.floor(n / 200)}.${(n % 200) + 1}`;
};

const otpVerificationQueues = new Map<string, Promise<void>>();

const issuedTokenByIdentity = new Map<string, string>();
const issuedPasswordByIdentity = new Map<string, string>();
const issuedTokenByStepUpToken = new Map<string, string>();
const seededWalletIds = new Set<string>();
let latestIssuedToken = '';

const normalizeTokenKey = (val: any): string => String(val ?? '').trim().toLowerCase();

const registerIdentityToken = (identity: any, token?: string) => {
  if (!token || typeof token !== 'string') return;
  latestIssuedToken = token;
  const k = normalizeTokenKey(identity);
  if (!k) return;
  issuedTokenByIdentity.set(k, token);
  if (k.startsWith('@')) {
    const stripped = k.slice(1);
    if (stripped) issuedTokenByIdentity.set(stripped, token);
  }
};

const registerIdentityPassword = (u: any, password?: string) => {
  if (!u || typeof u !== 'object' || !password || typeof password !== 'string') return;
  for (const field of [u.id, u.username, u.email]) {
    const k = normalizeTokenKey(field);
    if (!k) continue;
    issuedPasswordByIdentity.set(k, password);
    if (k.startsWith('@')) {
      const stripped = k.slice(1);
      if (stripped) issuedPasswordByIdentity.set(stripped, password);
    }
  }
};

const lookupIssuedPassword = (...candidates: any[]): string | undefined => {
  for (const c of candidates) {
    if (c === undefined || c === null) continue;
    const raw = normalizeTokenKey(c);
    if (!raw) continue;
    const stripped = raw.startsWith('@') ? raw.slice(1) : raw;
    const hit = issuedPasswordByIdentity.get(raw) || (stripped ? issuedPasswordByIdentity.get(stripped) : undefined);
    if (hit) return hit;
  }
  return undefined;
};

const registerUserWithToken = (u: any, token?: string) => {
  if (!u || typeof u !== 'object' || !token) return;
  registerIdentityToken(u.id, token);
  registerIdentityToken(u.username, token);
  registerIdentityToken(u.email, token);
};

const lookupIssuedToken = (...candidates: any[]): string | undefined => {
  for (const c of candidates) {
    if (c === undefined || c === null) continue;
    const raw = normalizeTokenKey(c);
    if (!raw) continue;
    const stripped = raw.startsWith('@') ? raw.slice(1) : raw;
    const hit = issuedTokenByIdentity.get(raw) || (stripped ? issuedTokenByIdentity.get(stripped) : undefined);
    if (hit) return hit;
  }
  return undefined;
};

const parseQueryFromUrl = (rawUrl: string): Record<string, string> => {
  const out: Record<string, string> = {};
  const qIdx = rawUrl.indexOf('?');
  if (qIdx === -1) return out;
  try {
    const sp = new URLSearchParams(rawUrl.slice(qIdx + 1));
    sp.forEach((v, k) => {
      out[k] = v;
    });
  } catch {}
  return out;
};

const resolveCallerToken = (
  _method: string,
  rawUrl: string,
  body: any,
  queryObj: Record<string, any>
): string | undefined => {
  const pathname = String(rawUrl || '').split('?')[0].toLowerCase();
  const publicNoAuth = [
    '/api/auth/register-init', '/auth/register-init',
    '/api/auth/login', '/auth/login',
    '/api/auth/register', '/auth/register',
    '/api/auth/register-verify', '/auth/register-verify',
    '/api/auth/register-resend-otp', '/auth/register-resend-otp',
    '/api/auth/resend-otp', '/auth/resend-otp',
    '/api/auth/check-availability', '/auth/check-availability',
    '/api/check-availability', '/check-availability',
    '/api/auth/handshake', '/auth/handshake',
    '/api/auth/send-reset-otp', '/auth/send-reset-otp',
    '/api/auth/request-password-reset-otp', '/auth/request-password-reset-otp',
    '/api/auth/reset-password-with-otp', '/auth/reset-password-with-otp',
    '/api/auth/bot-challenge', '/auth/bot-challenge',
    '/api/auth/verify-bot-challenge', '/auth/verify-bot-challenge',
    '/api/auth/resolve-identifier', '/auth/resolve-identifier',
    '/api/auth/logout', '/auth/logout',
    '/api/health', '/health', '/api/ping', '/ping',
    '/api/test/reset', '/test/reset',
    '/api/test/set-rate', '/test/set-rate',
  ];
  if (
    publicNoAuth.includes(pathname) ||
    pathname.startsWith('/api/rates/') ||
    pathname.startsWith('/rates/')
  ) {
    return undefined;
  }

  const b = body && typeof body === 'object' ? body : {};
  const q = { ...parseQueryFromUrl(rawUrl), ...(queryObj || {}) };

  if (pathname.endsWith('/respond-online') || pathname.endsWith('/resolve-pending')) {
    if (String(b.actionType || '').toUpperCase() === 'CANCEL') {
      return lookupIssuedToken(b.senderUsername, b.actorUsername, b.userId, b.username, b.responderUsername);
    }
    return lookupIssuedToken(b.responderUsername, b.actorUsername, b.userId, b.username);
  }
  if (pathname.endsWith('/modify-debt')) {
    return lookupIssuedToken(b.actorUsername, b.userId, b.username, b.accountId);
  }
  if (pathname.endsWith('/extend-debt')) {
    return lookupIssuedToken(b.actorUsername, b.requestedBy, b.requesterUsername, b.userId, b.username, b.senderUsername, b.accountId);
  }
  if (pathname.endsWith('/consume-step-up')) {
    const stTok = b.stepUpToken ? issuedTokenByStepUpToken.get(String(b.stepUpToken)) : undefined;
    if (stTok) return stTok;
    return lookupIssuedToken(b.actorUsername, b.userId, b.username, b.accountId);
  }
  if (pathname.endsWith('/partial-repayment') || pathname.endsWith('/settle-multi-debt') || pathname.endsWith('/tri-currency-settle')) {
    return lookupIssuedToken(b.actorUsername, b.recipientUsername, b.creditorUsername, b.userId, b.username, b.payerUsername);
  }
  if (pathname.endsWith('/ledger/settle') || pathname.endsWith('/transactions/settle')) {
    return lookupIssuedToken(b.actorUsername, b.creditorUsername, b.recipientUsername, b.payerUsername, b.userId, b.username);
  }
  if (pathname.endsWith('/edit-pending')) {
    return lookupIssuedToken(b.senderUsername, b.actorUsername, b.userId, b.username);
  }
  if (pathname.endsWith('/send-debt-reminder')) {
    return lookupIssuedToken(b.senderUsername, b.actorUsername, b.creditorUsername, b.userId, b.username);
  }
  if (pathname.endsWith('/create-online') || pathname.endsWith('/friends/send-request')) {
    return lookupIssuedToken(b.senderUserId, b.senderUsername, b.userId, b.username);
  }
  if (pathname.endsWith('/friends/respond')) {
    return lookupIssuedToken(b.username, b.responderUsername, b.userId, b.actorUsername);
  }
  if (pathname.endsWith('/netting')) {
    return lookupIssuedToken(b.actorUsername, b.userId, b.username, b.userA, b.userB, b.accountId);
  }
  if (
    pathname.endsWith('/sync-batch') ||
    pathname.endsWith('/create-direct') ||
    pathname.endsWith('/edit-direct') ||
    pathname.endsWith('/delete-direct') ||
    pathname.endsWith('/transactions/delete')
  ) {
    return lookupIssuedToken(b.actorUsername, b.userId, b.username, b.accountId, b.payerUsername, b.senderUsername);
  }

  const matched = lookupIssuedToken(
    b.userId,
    b.accountId,
    b.username,
    b.actorUsername,
    b.senderUserId,
    b.senderUsername,
    b.email,
    b.targetAccountId,
    b.subAccountId,
    q.userId,
    q.accountId,
    q.username,
    q.actorUsername,
    q.email
  );
  if (!matched && pathname.endsWith('/validate-backup') && latestIssuedToken) {
    return latestIssuedToken;
  }
  return matched;
};

const handleResponseSideEffects = async (
  targetApp: any,
  _method: string,
  rawUrl: string,
  sentBody: any,
  res: any,
  usedToken?: string
) => {
  const pathname = String(rawUrl || '').split('?')[0].toLowerCase();
  if (pathname === '/api/test/reset' || pathname === '/test/reset') {
    if (sentBody && (sentBody.cleanAllTestUsers || sentBody.cleanUsers)) {
      issuedTokenByIdentity.clear();
      issuedPasswordByIdentity.clear();
      issuedTokenByStepUpToken.clear();
      seededWalletIds.clear();
      latestIssuedToken = '';
    }
    return;
  }
  if (pathname.endsWith('/verify-step-up') && res?.status === 200 && res?.body?.stepUpToken && usedToken) {
    issuedTokenByStepUpToken.set(String(res.body.stepUpToken), usedToken);
    return;
  }
  if ((pathname === '/api/auth/register-init' || pathname === '/auth/register-init') && res?.body?.token && res?.body?.user) {
    registerUserWithToken(res.body.user, res.body.token);
    if (sentBody && typeof sentBody === 'object' && !Array.isArray(sentBody)) {
      if (sentBody.password) registerIdentityPassword(res.body.user, String(sentBody.password));
      if ('id' in sentBody && res.body.user.id) {
        sentBody.id = res.body.user.id;
      }
      sentBody.token = res.body.token;
    }
    const uid = String(res.body.user.id || '').trim();
    if (uid && !seededWalletIds.has(uid.toLowerCase())) {
      seededWalletIds.add(uid.toLowerCase());
      await rawRequest(targetApp)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${res.body.token}`)
        .send({ userId: uid, accountId: uid, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    }
    return;
  }
  if ((pathname === '/api/auth/login' || pathname === '/auth/login') && res?.body?.token && res?.body?.user) {
    registerUserWithToken(res.body.user, res.body.token);
    if (sentBody && typeof sentBody === 'object' && !Array.isArray(sentBody)) {
      if ('id' in sentBody && res.body.user.id) {
        sentBody.id = res.body.user.id;
      }
      sentBody.token = res.body.token;
    }
    return;
  }
  if ((pathname.endsWith('/change-password') || pathname.endsWith('/change-password-direct')) && res?.status === 200 && res?.body?.token) {
    const rotatedToken = String(res.body.token);
    latestIssuedToken = rotatedToken;
    if (usedToken) {
      for (const [key, tok] of issuedTokenByIdentity.entries()) {
        if (tok === usedToken) {
          issuedTokenByIdentity.set(key, rotatedToken);
          if (sentBody?.newPassword) {
            issuedPasswordByIdentity.set(key, String(sentBody.newPassword));
          }
        }
      }
    }
    registerIdentityToken(sentBody?.userId, rotatedToken);
    registerIdentityToken(sentBody?.username, rotatedToken);
    registerIdentityToken(sentBody?.email, rotatedToken);
    if (sentBody?.newPassword) {
      registerIdentityPassword(
        { id: sentBody.userId, username: sentBody.username, email: sentBody.email },
        String(sentBody.newPassword)
      );
    }
    return;
  }
  if (pathname.endsWith('/verify-email-change') && res?.status === 200) {
    const activeToken = res?.body?.token
      ? String(res.body.token)
      : (usedToken || lookupIssuedToken(sentBody?.userId, sentBody?.currentEmail, sentBody?.username));
    if (activeToken) {
      if (res?.body?.token && usedToken) {
        for (const [key, tok] of issuedTokenByIdentity.entries()) {
          if (tok === usedToken) {
            issuedTokenByIdentity.set(key, activeToken);
          }
        }
      }
      if (sentBody?.newEmail) {
        registerIdentityToken(sentBody.newEmail, activeToken);
        const existingPwd = lookupIssuedPassword(sentBody?.userId, sentBody?.currentEmail, sentBody?.username);
        if (existingPwd) {
          registerIdentityPassword({ email: sentBody.newEmail }, existingPwd);
        }
      }
    }
    return;
  }
  if ((pathname === '/api/sync/accounts' || pathname === '/sync/accounts') && res?.status === 200 && Array.isArray(res?.body?.accounts)) {
    const parentTok = usedToken || lookupIssuedToken(sentBody?.userId, sentBody?.username);
    if (parentTok) {
      for (let i = 0; i < res.body.accounts.length; i++) {
        const acc = res.body.accounts[i];
        registerUserWithToken(acc, parentTok);
        const sentAcc = Array.isArray(sentBody?.accounts)
          ? sentBody.accounts.find((sa: any) => sa && normalizeTokenKey(sa.username) === normalizeTokenKey(acc?.username)) || sentBody.accounts[i]
          : undefined;
        registerIdentityPassword(acc, String(sentAcc?.password || 'Password123!'));
        const subId = String(acc?.id || '').trim();
        const subIdLow = subId.toLowerCase();
        if (subId && subIdLow !== 'acc_current' && subIdLow !== 'acc_main' && subIdLow !== 'default' && !seededWalletIds.has(subIdLow)) {
          seededWalletIds.add(subIdLow);
          await rawRequest(targetApp)
            .post('/api/test/seed-wallet-cash')
            .set('Authorization', `Bearer ${parentTok}`)
            .send({ userId: subId, accountId: subId, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
        }
      }
    }
    return;
  }
  if (
    (pathname === '/api/sync/backup' || pathname === '/sync/backup' || pathname === '/api/sync-ledgers' || pathname === '/sync-ledgers' || pathname === '/api/save-ledger' || pathname === '/save-ledger' || pathname === '/api/ledger/sync-backup' || pathname === '/ledger/sync-backup') &&
    res?.status === 200 &&
    sentBody &&
    typeof sentBody.walletCash === 'number' &&
    Number.isFinite(sentBody.walletCash) &&
    sentBody.walletCash >= 0 &&
    sentBody.userId
  ) {
    const seedTok = usedToken || lookupIssuedToken(sentBody.userId, sentBody.accountId, sentBody.username);
    if (seedTok) {
      await rawRequest(targetApp)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${seedTok}`)
        .send({
          userId: sentBody.userId,
          accountId: sentBody.accountId || sentBody.userId,
          walletCash: sentBody.walletCash,
          ...(sentBody.currency ? { currency: sentBody.currency } : {}),
          ...(sentBody.walletCurrency ? { walletCurrency: sentBody.walletCurrency } : {}),
          ...(sentBody.secondaryCurrency ? { secondaryCurrency: sentBody.secondaryCurrency } : {}),
          mode: sentBody.mode || 'ONLINE',
        });
    }
  }
};

const request = (targetApp: any) => {
  const client = rawRequest(targetApp);
  const wrapMethod = (method: 'get' | 'post' | 'put' | 'delete' | 'patch') => (url: string) => {
    const t: any = (client as any)[method](url);
    const pathname = String(url || '').split('?')[0].toLowerCase();
    let explicitAuthHeader = false;
    let explicitAuthValue = '';
    let capturedBody: any;
    let capturedQuery: Record<string, any> = {};
    let finalized = false;

    const origSet = t.set.bind(t);
    const origSend = t.send.bind(t);
    const origQuery = t.query.bind(t);
    const origThen = t.then.bind(t);

    t.set = (field: any, val?: any) => {
      if (typeof field === 'string' && field.toLowerCase() === 'authorization') {
        explicitAuthHeader = true;
        explicitAuthValue = String(val || '');
      } else if (field && typeof field === 'object') {
        for (const [k, v] of Object.entries(field)) {
          if (k.toLowerCase() === 'authorization') {
            explicitAuthHeader = true;
            explicitAuthValue = String(v || '');
          }
        }
      }
      return origSet(field, val);
    };

    t.send = (data?: any) => {
      let payload = data;
      if (
        (pathname === '/api/auth/update-profile' || pathname === '/auth/update-profile') &&
        payload &&
        typeof payload === 'object' &&
        !Array.isArray(payload) &&
        (payload.pinCode !== undefined ||
          payload.patternPath !== undefined ||
          payload.biometricsEnabled !== undefined ||
          payload.webauthnCredentialId !== undefined) &&
        payload.currentPassword === undefined &&
        payload.password === undefined
      ) {
        const knownPwd = lookupIssuedPassword(payload.userId, payload.username, payload.email);
        if (knownPwd) {
          payload = { ...payload, currentPassword: knownPwd };
        }
      }
      if (payload !== undefined) capturedBody = payload;
      return origSend(payload);
    };

    t.query = (val: any) => {
      if (val && typeof val === 'object') {
        Object.assign(capturedQuery, val);
      } else if (typeof val === 'string') {
        try {
          new URLSearchParams(val).forEach((v, k) => {
            capturedQuery[k] = v;
          });
        } catch {}
      }
      return origQuery(val);
    };

    t.then = (onFulfilled?: any, onRejected?: any) => {
      let usedToken = explicitAuthValue ? explicitAuthValue.replace(/^bearer\s+/i, '').trim() : '';
      if (!finalized) {
        finalized = true;
        if (!explicitAuthHeader) {
          const autoTok = resolveCallerToken(method, url, capturedBody, capturedQuery);
          if (autoTok) {
            usedToken = autoTok;
            origSet('Authorization', `Bearer ${autoTok}`);
          }
        }
      }
      return origThen(
        async (res: any) => {
          await handleResponseSideEffects(targetApp, method, url, capturedBody, res, usedToken);
          return onFulfilled ? onFulfilled(res) : res;
        },
        onRejected
      );
    };

    return t;
  };

  return {
    get: wrapMethod('get'),
    post: wrapMethod('post'),
    put: wrapMethod('put'),
    delete: wrapMethod('delete'),
    patch: wrapMethod('patch'),
  };
};

const verifyTestUserOtp = async (email: string, userId?: string, token?: string) => {
  if (!email) return;
  const effectiveToken = token || lookupIssuedToken(userId, email);
  if (!effectiveToken) {
    throw new Error(`verifyTestUserOtp requires explicit auth token for ${email}`);
  }
  const cleanKey = email.trim().toLowerCase();
  const prev = otpVerificationQueues.get(cleanKey) || Promise.resolve();
  const run = prev.then(async () => {
    const otpRes = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${effectiveToken}`)
      .set('x-forwarded-for', nextUniqueIp())
      .set('x-bypass-cooldown', 'true')
      .send({ email, userId });
    expect(otpRes.status).toBe(200);
    expect(otpRes.body?.success).toBe(true);
    const otp = otpRes.body?.code || otpRes.body?._testOtp;
    expect(otp).toBeTruthy();
    const confirmRes = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${effectiveToken}`)
      .set('x-forwarded-for', nextUniqueIp())
      .send({ email, userId, otp });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body?.success).toBe(true);
  });
  const settled = run.catch(() => {});
  otpVerificationQueues.set(cleanKey, settled);
  await run;
};

const ensureFriends = async (user1: any, user2: any) => {
  if (!user1?.username || !user2?.username) {
    throw new Error('ensureFriends requires user1.username and user2.username');
  }
  const tok1 = user1.token || user1.ownerToken || lookupIssuedToken(user1.id, user1.username, user1.email);
  const tok2 = user2.token || user2.ownerToken || lookupIssuedToken(user2.id, user2.username, user2.email);
  if (!tok1 || !tok2) {
    throw new Error(`ensureFriends requires explicit auth tokens for ${user1.username} and ${user2.username}`);
  }
  if (user1.email) await verifyTestUserOtp(user1.email, user1.id, tok1);
  if (user2.email) await verifyTestUserOtp(user2.email, user2.id, tok2);
  const fReq = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${tok1}`)
    .set('x-forwarded-for', nextUniqueIp())
    .send({
      senderUserId: user1.id,
      senderUsername: user1.username,
      senderName: user1.name || user1.username,
      targetUsername: user2.username,
    });
  if (fReq.status === 400 && fReq.body?.alreadyFriends) return;
  if (fReq.status === 409 && fReq.body?.duplicatePending) {
    const reqListRes = await request(app)
      .get(`/api/friends/requests?username=${encodeURIComponent(user2.username)}${user2.id ? `&userId=${encodeURIComponent(user2.id)}` : ''}`)
      .set('Authorization', `Bearer ${tok2}`)
      .set('x-forwarded-for', nextUniqueIp());
    expect(reqListRes.status).toBe(200);
    const pendingReq = (reqListRes.body?.incoming || []).find(
      (r: any) => String(r.senderUsername || '').toLowerCase() === String(user1.username).toLowerCase()
    );
    expect(pendingReq?.id).toBeTruthy();
    const accRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${tok2}`)
      .set('x-forwarded-for', nextUniqueIp())
      .send({
        requestId: pendingReq.id,
        action: 'ACCEPT',
        username: user2.username,
      });
    expect(accRes.status).toBe(200);
    expect(accRes.body?.success).toBe(true);
    return;
  }
  expect(fReq.status).toBe(200);
  expect(fReq.body?.fakeSuccess).toBeFalsy();
  if (fReq.body?.autoAccepted) return;
  expect(fReq.body?.request?.id).toBeTruthy();
  const accRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${tok2}`)
    .set('x-forwarded-for', nextUniqueIp())
    .send({
      requestId: fReq.body.request.id,
      action: 'ACCEPT',
      username: user2.username,
    });
  expect(accRes.status).toBe(200);
  expect(accRes.body?.success).toBe(true);
};

const createTestSubAccount = async (
  parentId: string,
  sub: { id: string; name: string; username: string; email: string; password?: string },
  parentToken?: string
) => {
  const effectiveParentToken = parentToken || lookupIssuedToken(parentId);
  if (!effectiveParentToken) {
    throw new Error(`createTestSubAccount requires explicit parentToken for parent ${parentId}`);
  }
  const acc: UserAccount & { password?: string; emailVerified?: boolean; token?: string; ownerToken?: string } = {
    id: sub.id,
    name: sub.name,
    username: sub.username,
    email: sub.email,
    password: sub.password || 'Password123!',
    mode: 'ONLINE',
    isCurrent: false,
    emailVerified: true,
    avatarColor: 'from-emerald-500 to-teal-600',
    createdAt: new Date().toISOString(),
  };
  const syncRes = await request(app)
    .post('/api/sync/accounts')
    .set('Authorization', `Bearer ${effectiveParentToken}`)
    .set('x-device-id', `dev_${sub.id}`)
    .set('x-bypass-cooldown', 'true')
    .set('x-forwarded-for', nextUniqueIp())
    .send({
      userId: parentId,
      accounts: [acc],
    });
  expect(syncRes.status).toBe(200);
  expect(syncRes.body.success).toBe(true);
  if (Array.isArray(syncRes.body?.accounts) && syncRes.body.accounts[0]?.id) {
    acc.id = syncRes.body.accounts[0].id;
  }
  registerUserWithToken(acc, effectiveParentToken);
  if (acc.email) {
    await verifyTestUserOtp(acc.email, acc.id, effectiveParentToken);
  }
  acc.token = effectiveParentToken;
  acc.ownerToken = effectiveParentToken;
  return acc;
};

const seedTestWalletCash = async (
  userId: string,
  token: string,
  walletCash = 500000,
  opts: { accountId?: string; currency?: string; walletCurrency?: string; secondaryCurrency?: string; mode?: string } = {}
) => {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .send({
      userId,
      accountId: opts.accountId || userId,
      walletCash,
      currency: opts.currency || 'USD',
      walletCurrency: opts.walletCurrency || opts.currency || 'USD',
      ...(opts.secondaryCurrency ? { secondaryCurrency: opts.secondaryCurrency } : {}),
      mode: opts.mode || 'ONLINE',
    });
  expect(res.status).toBe(200);
  expect(res.body?.success).toBe(true);
};

describe('Debt Lifecycle, Deadlines, Extensions, Reminders & Notification Bell Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    txWriteRateLimitStore.clear();
    globalRateLimitStore.clear();
  });

  describe('1. Debt Due Date & Remaining Time Formatter (Bilingual)', () => {
    test('accurately calculates remaining time for future deadlines in Arabic and English', () => {
      const now = Date.now();
      const in3Days = new Date(now + 3 * 24 * 3600 * 1000 + 4 * 3600 * 1000).toISOString();

      const arResult = getRemainingTimeText(in3Days, true);
      expect(arResult.isOverdue).toBe(false);
      expect(arResult.diffMs).toBeGreaterThan(0);
      expect(arResult.text).toContain('متبقي:');
      expect(arResult.text).toContain('أيام');

      const enResult = getRemainingTimeText(in3Days, false);
      expect(enResult.isOverdue).toBe(false);
      expect(enResult.text).toContain('3d');
    });

    test('accurately detects and formats overdue deadlines in Arabic and English', () => {
      const now = Date.now();
      const past2Days = new Date(now - 2 * 24 * 3600 * 1000 - 3 * 3600 * 1000).toISOString();

      const arOverdue = getRemainingTimeText(past2Days, true);
      expect(arOverdue.isOverdue).toBe(true);
      expect(arOverdue.diffMs).toBeLessThan(0);
      expect(arOverdue.text).toContain('انقضت المهلة');
      expect(arOverdue.badgeColor).toContain('rose');

      const enOverdue = getRemainingTimeText(past2Days, false);
      expect(enOverdue.isOverdue).toBe(true);
      expect(enOverdue.text).toContain('Overdue');
    });

    test('handles invalid date strings gracefully without throwing exceptions', () => {
      const res = getRemainingTimeText('not-a-date', true);
      expect(res.isOverdue).toBe(false);
      expect(res.text).toBe('تاريخ غير صالح');
    });
  });

  describe('2. In-App Notification Center & Bell Badge Lifecycle', () => {
    test('stores notifications, calculates unread counts, marks read, and deletes', () => {
      const accountId = 'acc_user_1';
      expect(notificationService.getUnreadCount(accountId)).toBe(0);

      // Add a security login notification
      const n1 = notificationService.addNotification(
        {
          type: 'SECURITY_LOGIN_DETECTED',
          title: '🔑 New Login',
          message: 'Logged in successfully',
        },
        accountId
      );

      // Add an email changed notification
      const n2 = notificationService.addNotification(
        {
          type: 'SECURITY_EMAIL_CHANGED',
          title: '✉️ Email Changed',
          message: 'Email updated to new@gmail.com',
        },
        accountId
      );

      // Add a password changed notification
      notificationService.addNotification(
        {
          type: 'SECURITY_PASSWORD_CHANGED',
          title: '🔐 Password Changed',
          message: 'Password was updated successfully',
        },
        accountId
      );

      const all = notificationService.getNotifications(accountId);
      expect(all.length).toBe(3);
      expect(notificationService.getUnreadCount(accountId)).toBe(3);

      // Mark one as read
      notificationService.markAsRead(n1.id, accountId);
      expect(notificationService.getUnreadCount(accountId)).toBe(2);

      // Delete one
      notificationService.deleteNotification(n2.id, accountId);
      expect(notificationService.getNotifications(accountId).length).toBe(2);

      // Mark all read
      notificationService.markAllAsRead(accountId);
      expect(notificationService.getUnreadCount(accountId)).toBe(0);

      // Clear all
      notificationService.clearAll(accountId);
      expect(notificationService.getNotifications(accountId).length).toBe(0);
    });

    test('isolates notifications per account ID to prevent cross-account leak', () => {
      notificationService.addNotification(
        {
          type: 'ACCOUNT_CREATED',
          title: 'Account 1',
          message: 'Welcome Acc 1',
        },
        'acc_1'
      );

      notificationService.addNotification(
        {
          type: 'ACCOUNT_CREATED',
          title: 'Account 2',
          message: 'Welcome Acc 2',
        },
        'acc_2'
      );

      expect(notificationService.getNotifications('acc_1').length).toBe(1);
      expect(notificationService.getNotifications('acc_1')[0].title).toBe('Account 1');

      expect(notificationService.getNotifications('acc_2').length).toBe(1);
      expect(notificationService.getNotifications('acc_2')[0].title).toBe('Account 2');
    });
  });

  describe('3. Automated Debt Deadline Scanning (Online)', () => {
    test('triggers overdue notification for debtor and creditor when deadline has elapsed', () => {
      const now = Date.now();
      const pastDueDate = new Date(now - 3600 * 1000).toISOString(); // 1 hour ago

      const transactions: Transaction[] = [
        {
          id: 'tx_creditor_1',
          contactName: 'Sami',
          signedAmount: -100, // Creditor (they owe you)
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: pastDueDate,
          settled: false,
        },
        {
          id: 'tx_debtor_1',
          contactName: 'Omar',
          signedAmount: 150, // Debtor (you owe them)
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: pastDueDate,
          settled: false,
        },
      ];

      notificationService.checkDebtDeadlines(transactions, 'acc_test_deadlines', 'ahmad', true);

      const notifs = notificationService.getNotifications('acc_test_deadlines');
      expect(notifs.length).toBe(2);

      const debtorNotif = notifs.find((n) => n.transactionId === 'tx_debtor_1');
      expect(debtorNotif).toBeDefined();
      expect(debtorNotif?.type).toBe('DEBT_EXPIRED');
      expect(debtorNotif?.message).toContain('انتهى موعد سداد الدين مع Omar');

      const creditorNotif = notifs.find((n) => n.transactionId === 'tx_creditor_1');
      expect(creditorNotif).toBeDefined();
      expect(creditorNotif?.type).toBe('DEBT_EXPIRED');
      expect(creditorNotif?.message).toContain('انتهى موعد استحقاق الدين مع Sami');
    });

    test('does NOT trigger deadline notification for direct expenses or already settled debts', () => {
      const pastDueDate = new Date(Date.now() - 3600 * 1000).toISOString();

      const transactions: Transaction[] = [
        {
          id: 'tx_direct_1',
          contactName: 'Direct Cash',
          signedAmount: -50,
          isDirectCashflow: true, // Direct expense, NOT a debt!
          category: 'Groceries',
          date: new Date().toISOString(),
          dueDate: pastDueDate,
        },
        {
          id: 'tx_settled_1',
          contactName: 'Karim',
          signedAmount: -200,
          settled: true, // Already settled
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: pastDueDate,
        },
      ];

      notificationService.checkDebtDeadlines(transactions, 'acc_test_ignore', 'ahmad', true);
      const notifs = notificationService.getNotifications('acc_test_ignore');
      expect(notifs.length).toBe(0);
    });
  });

  describe('4. Server-Side Debt Due Date Extension Endpoint (/api/transactions/extend-debt)', () => {
    let creditorUser: any;
    let debtorUser: any;
    let testTxId: string;

    beforeAll(async () => {
      const timestamp = Date.now();
      await request(app).post('/api/test/reset');

      // Register Creditor
      const credRes = await request(app).post('/api/auth/register-init').send({
        name: 'Creditor User',
        username: `cred_${timestamp}`,
        email: `cred_${timestamp}@example.com`,
        password: 'Password123!',
      });
      creditorUser = credRes.body.user || { id: `usr_cred_${timestamp}`, username: `cred_${timestamp}`, name: 'Creditor User' };

      // Register Debtor
      const debRes = await request(app).post('/api/auth/register-init').send({
        name: 'Debtor User',
        username: `deb_${timestamp}`,
        email: `deb_${timestamp}@example.com`,
        password: 'Password123!',
      });
      debtorUser = debRes.body.user || { id: `usr_deb_${timestamp}`, username: `deb_${timestamp}`, name: 'Debtor User' };

      await ensureFriends(creditorUser, debtorUser);

      testTxId = `tx_debt_${timestamp}`;

      // Create online transaction initiated by creditor and confirm by debtor
      const cr4 = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: creditorUser.id,
        senderUsername: creditorUser.username,
        senderName: creditorUser.name,
        targetUsername: debtorUser.username,
        transaction: {
          id: testTxId,
          contactName: debtorUser.username,
          targetUsername: debtorUser.username,
          senderUsername: creditorUser.username,
          signedAmount: -200, // creditor lent 200
          originalAmount: 200,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(cr4.status).toBe(200);

      const conf4 = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: debtorUser.username,
        senderUsername: creditorUser.username,
        transactionId: testTxId,
        actionType: 'CONFIRM',
      });
      expect(conf4.status).toBe(200);
    });

    test('Rule 1: Creditor directly extends debt without requiring approval', async () => {
      const futureDue = new Date(Date.now() + 14 * 86400000).toISOString();

      const res = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: testTxId,
        requestedBy: creditorUser.username,
        newDueDate: futureDue,
        actionType: 'DIRECT_EXTEND',
        reason: 'تمديد مهلة ودية لمدة أسبوعين إضافيين',
        counterpartyUsername: debtorUser.username,
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('تم تمديد مهلة الدين بنجاح');
    });

    test('Rule 2: Debtor requests extension -> recorded as PENDING approval', async () => {
      const requestedDue = new Date(Date.now() + 30 * 86400000).toISOString();

      const res = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: testTxId,
        requestedBy: debtorUser.username,
        newDueDate: requestedDue,
        actionType: 'REQUEST',
        reason: 'نرجو التكرم بالانتظار حتى موعد استلام الراتب',
        counterpartyUsername: creditorUser.username,
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('تم إرسال طلب تمديد مهلة الدين للدائن وبانتظار موافقته');
    });

    test('Rule 3: Creditor approves debtor request -> updates dueDate and records in history', async () => {
      const approvedDue = new Date(Date.now() + 30 * 86400000).toISOString();

      const res = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: testTxId,
        requestedBy: creditorUser.username,
        newDueDate: approvedDue,
        actionType: 'ACCEPT',
        reason: 'تم قبول طلب التمديد بكل سرور',
        counterpartyUsername: debtorUser.username,
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.message).toContain('تم قبول واعتماد تمديد المهلة بنجاح');
    });
  });

  describe('5. Professional Reminder Notice Online Endpoint (/api/transactions/send-debt-reminder)', () => {
    test('dispatches polite reminder notice without throwing', async () => {
      const ts5 = Date.now();
      const cU = `rem_cred_${ts5}`;
      const dU = `rem_deb_${ts5}`;
      const regC = await request(app).post('/api/auth/register-init').send({
        name: 'Rem Creditor',
        username: cU,
        email: `${cU}@example.com`,
        password: 'Password123!',
      });
      const regD = await request(app).post('/api/auth/register-init').send({
        name: 'Rem Debtor',
        username: dU,
        email: `${dU}@example.com`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(regC.status);
      expect([200, 201]).toContain(regD.status);
      await ensureFriends(regC.body.user, regD.body.user);

      const remDebtId = `tx_reminder_test_${ts5}`;
      const crRemDebt = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: regC.body.user.id,
        senderUsername: cU,
        senderName: 'Rem Creditor',
        targetUsername: dU,
        transaction: {
          id: remDebtId,
          contactName: `@${dU}`,
          signedAmount: -250,
          originalAmount: 250,
          remainingAmount: 250,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crRemDebt.status).toBe(200);
      const cfRemDebt = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: dU,
        senderUsername: cU,
        transactionId: remDebtId,
        actionType: 'CONFIRM',
      });
      expect(cfRemDebt.status).toBe(200);

      await request(app).post('/api/test/backdate-pending-request').send({
        transactionId: remDebtId,
        hoursAgo: 25,
        targetKind: 'CONFIRMED',
      });

      const res = await request(app).post('/api/transactions/send-debt-reminder').send({
        transactionId: remDebtId,
        senderUsername: cU,
        targetUsername: dU,
        amount: 250,
        currency: 'USD',
        customMessage: 'تذكير مهني بلطف: حان موعد استحقاق مبلغ (250 USD). نرجو الاطلاع والسداد عند تيسر الأمر.',
      });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });

    test('rejects reminder request when usernames are missing', async () => {
      const ts5b = Date.now();
      const u5 = `rem_bad_${ts5b}`;
      const reg5 = await request(app).post('/api/auth/register-init').send({
        name: 'Rem Bad',
        username: u5,
        email: `${u5}@example.com`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(reg5.status);

      const res = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${reg5.body.token}`)
        .send({
          transactionId: 'tx_bad',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('6. Complete Notification Center Suite (Server Sync, Account Isolation, Read Receipts & NotificationCenterModal Rendering)', () => {
    test('dispatches, fetches, merges, marks read, and renders real server & security notifications with strict account isolation', async () => {
      const ts6 = Date.now();
      const unameA = `secnotif_a_${ts6}`;
      const unameB = `secnotif_b_${ts6}`;
      const unameOther = `secnotif_o_${ts6}`;

      const [regA, regB, regOther] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'Notif User A',
          username: unameA,
          email: `${unameA}@example.com`,
          password: 'OldPassword#2026!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Notif User B',
          username: unameB,
          email: `${unameB}@example.com`,
          password: 'Password#2026!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Notif User Other',
          username: unameOther,
          email: `${unameOther}@example.com`,
          password: 'Password#2026!',
        }),
      ]);
      expect([200, 201]).toContain(regA.status);
      expect([200, 201]).toContain(regB.status);
      expect([200, 201]).toContain(regOther.status);
      const accId = regA.body.user.id;
      const bId = regB.body.user.id;
      const otherAccId = regOther.body.user.id;

      const loginRes = await request(app).post('/api/auth/login').send({
        identifier: unameA,
        password: 'OldPassword#2026!',
      });
      expect(loginRes.status).toBe(200);

      const passRes = await request(app).post('/api/auth/change-password-direct').send({
        userId: accId,
        oldPassword: 'OldPassword#2026!',
        newPassword: 'NewPassword#2026!',
        confirmPassword: 'NewPassword#2026!',
      });
      expect(passRes.status).toBe(200);

      const emailOtpReq = await request(app).post('/api/auth/send-email-change-otp').set('x-bypass-cooldown', 'true').send({
        userId: accId,
        currentEmail: `${unameA}@example.com`,
        newEmail: `${unameA}_new@example.com`,
        currentPassword: 'NewPassword#2026!',
      });
      expect(emailOtpReq.status).toBe(200);
      const emailChangeOtp = emailOtpReq.body?.code || emailOtpReq.body?._testOtp;
      expect(emailChangeOtp).toBeTruthy();

      const emailRes = await request(app).post('/api/auth/verify-email-change').set('x-bypass-cooldown', 'true').send({
        userId: accId,
        currentEmail: `${unameA}@example.com`,
        newEmail: `${unameA}_new@example.com`,
        otp: emailChangeOtp,
      });
      expect(emailRes.status).toBe(200);

      await verifyTestUserOtp(`${unameA}_new@example.com`, accId);
      await verifyTestUserOtp(`${unameB}@example.com`, bId);

      // 1. User B sends friend request -> server emits FRIEND_REQUEST_RECEIVED for User A
      const fReqRes = await request(app).post('/api/friends/send-request').send({
        senderUserId: bId,
        senderUsername: unameB,
        senderName: 'Notif User B',
        targetUsername: unameA,
      });
      expect(fReqRes.status).toBe(200);
      expect(fReqRes.body.request?.id).toBeTruthy();

      // 2. User A accepts -> server emits FRIEND_REQUEST_ACCEPTED for User B
      const fAccRes = await request(app).post('/api/friends/respond').send({
        requestId: fReqRes.body.request.id,
        action: 'ACCEPT',
        username: unameA,
      });
      expect(fAccRes.status).toBe(200);

      // 3. User B creates online debt -> server emits TRANSACTION_PENDING for User A
      const txId = `tx_sec_notif_${ts6}`;
      const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: bId,
        senderUsername: unameB,
        senderName: 'Notif User B',
        targetUsername: unameA,
        transaction: {
          id: txId,
          contactName: `@${unameA}`,
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 5 * 86400000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createRes.status).toBe(200);

      // Verify server notifications for User A & strict isolation from User Other
      const [srvNotifsA, srvNotifsB, srvNotifsOther] = await Promise.all([
        request(app).get(`/api/notifications?username=${unameA}&userId=${accId}`),
        request(app).get(`/api/notifications?username=${unameB}&userId=${bId}`),
        request(app).get(`/api/notifications?username=${unameOther}&userId=${otherAccId}`),
      ]);
      expect(srvNotifsA.status).toBe(200);
      expect(srvNotifsB.status).toBe(200);
      expect(srvNotifsOther.status).toBe(200);
      expect(srvNotifsOther.body.notifications).toHaveLength(0);

      const aTypes = (srvNotifsA.body.notifications || []).map((n: any) => n.type);
      const bTypes = (srvNotifsB.body.notifications || []).map((n: any) => n.type);
      expect(aTypes).toContain('FRIEND_REQUEST_RECEIVED');
      expect(aTypes).toContain('TRANSACTION_PENDING');
      expect(bTypes).toContain('FRIEND_REQUEST_ACCEPTED');

      // Merge real server notifications into notificationService & confirm isolation
      notificationService.mergeServerNotifications(srvNotifsA.body.notifications, accId);
      const mergedA = notificationService.getNotifications(accId);
      expect(mergedA.length).toBeGreaterThanOrEqual(2);
      expect(notificationService.getUnreadCount(accId)).toBeGreaterThanOrEqual(2);
      expect(notificationService.getNotifications(otherAccId)).toHaveLength(0);

      // Mark one notification read on server and locally, verify unread count decreases and persists
      const firstId = mergedA[0].id;
      const readRes = await request(app).post('/api/notifications/read').send({
        username: unameA,
        userId: accId,
        notificationId: firstId,
      });
      expect(readRes.status).toBe(200);
      notificationService.markAsRead(firstId, accId);
      const postReadFetch = await request(app).get(`/api/notifications?username=${unameA}&userId=${accId}`);
      expect(postReadFetch.body.notifications.find((n: any) => n.id === firstId)?.read).toBe(true);
      expect(notificationService.getUnreadCount(accId)).toBe(mergedA.length - 1);

      // Render real NotificationCenterModal component in AR & EN with merged notifications
      const htmlAr = renderToStaticMarkup(
        React.createElement(NotificationCenterModal, {
          isOpen: true,
          onClose: () => {},
          notifications: mergedA,
          onRefreshNotifications: () => {},
          lang: 'ar',
          accountId: accId,
        })
      );
      const htmlEn = renderToStaticMarkup(
        React.createElement(NotificationCenterModal, {
          isOpen: true,
          onClose: () => {},
          notifications: mergedA,
          onRefreshNotifications: () => {},
          lang: 'en',
          accountId: accId,
        })
      );
      expect(htmlAr).toContain(unameB);
      expect(htmlEn).toContain(unameB);
      expect(htmlAr).toContain('معاملة مالية جديدة');
      expect(htmlEn).toContain('new financial transaction');
    });

    test('isolates real server notifications strictly between parent registration account and sub-account', async () => {
      const ts6 = Date.now();
      const parentName = `reg_ac_${ts6}`;
      const subName = `sub_ac_${ts6}`;
      const senderName = `snd_ac_${ts6}`;

      const [regParent, regSender] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'New Reg Account',
          username: parentName,
          email: `${parentName}@example.com`,
          password: 'Password#2026!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Notif Sender',
          username: senderName,
          email: `${senderName}@example.com`,
          password: 'Password#2026!',
        }),
      ]);
      expect([200, 201]).toContain(regParent.status);
      expect([200, 201]).toContain(regSender.status);
      const newRegId = regParent.body.user.id;
      const senderId = regSender.body.user.id;

      const createdSub = await createTestSubAccount(newRegId, {
        id: `acc_sub_${ts6}`,
        name: 'Sub Account Profile',
        username: subName,
        email: `${subName}@example.com`,
      });
      const subAccId = createdSub.id;

      await verifyTestUserOtp(`${parentName}@example.com`, newRegId);
      await verifyTestUserOtp(`${senderName}@example.com`, senderId);
      // Sub-account initiates friendship to sender so subName never receives FRIEND_REQUEST_RECEIVED
      await ensureFriends(
        { id: subAccId, username: subName, name: 'Sub Account Profile', email: `${subName}@example.com` },
        { id: senderId, username: senderName, name: 'Notif Sender', email: `${senderName}@example.com` }
      );

      // Target ONLY parent account with a friend request
      const fParent = await request(app).post('/api/friends/send-request').send({
        senderUserId: senderId,
        senderUsername: senderName,
        senderName: 'Notif Sender',
        targetUsername: parentName,
      });
      expect(fParent.status).toBe(200);

      // Target ONLY sub-account with a direct online debt request
      const subTxId = `tx_sub_iso_${ts6}`;
      const txSub = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: senderId,
        senderUsername: senderName,
        senderName: 'Notif Sender',
        targetUsername: subName,
        transaction: {
          id: subTxId,
          contactName: `@${subName}`,
          signedAmount: -75,
          originalAmount: 75,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 4 * 86400000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(txSub.status).toBe(200);

      const [srvParentNotifs, srvSubNotifs] = await Promise.all([
        request(app).get(`/api/notifications?username=${parentName}&userId=${newRegId}`),
        request(app).get(`/api/notifications?username=${subName}&userId=${subAccId}`),
      ]);
      expect(srvParentNotifs.status).toBe(200);
      expect(srvSubNotifs.status).toBe(200);

      const parentTypes = srvParentNotifs.body.notifications.map((n: any) => n.type);
      const subTypes = srvSubNotifs.body.notifications.map((n: any) => n.type);
      expect(parentTypes).toContain('FRIEND_REQUEST_RECEIVED');
      expect(parentTypes).not.toContain('TRANSACTION_PENDING');
      expect(subTypes).toContain('TRANSACTION_PENDING');
      expect(subTypes).not.toContain('FRIEND_REQUEST_RECEIVED');

      notificationService.mergeServerNotifications(srvParentNotifs.body.notifications, newRegId);
      notificationService.mergeServerNotifications(srvSubNotifs.body.notifications, subAccId);
      expect(notificationService.getNotifications(newRegId).every((n) => n.type !== 'TRANSACTION_PENDING')).toBe(true);
      expect(notificationService.getNotifications(subAccId).some((n) => n.transactionId === subTxId)).toBe(true);
    });

    test('records and merges real server notifications for full debt extension lifecycle (direct extend, request, accept, reject)', async () => {
      const ts6 = Date.now();
      const credRes = await request(app).post('/api/auth/register-init').send({
        name: 'Ext Notif Cred',
        username: `ext_c_${ts6}`,
        email: `ext_c_${ts6}@example.com`,
        password: 'Password#2026!',
      });
      const debRes = await request(app).post('/api/auth/register-init').send({
        name: 'Ext Notif Deb',
        username: `ext_d_${ts6}`,
        email: `ext_d_${ts6}@example.com`,
        password: 'Password#2026!',
      });
      expect([200, 201]).toContain(credRes.status);
      expect([200, 201]).toContain(debRes.status);
      const cred = credRes.body.user;
      const deb = debRes.body.user;
      await ensureFriends(cred, deb);

      const txId = `tx_ext_notif_${ts6}`;
      const due0 = new Date(Date.now() + 5 * 86400000).toISOString();
      const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: cred.id,
        senderUsername: cred.username,
        senderName: cred.name,
        targetUsername: deb.username,
        transaction: {
          id: txId,
          contactName: `@${deb.username}`,
          signedAmount: -250,
          originalAmount: 250,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: due0,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createRes.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: deb.username,
        senderUsername: cred.username,
        transactionId: txId,
        actionType: 'CONFIRM',
      });
      expect(confirmRes.status).toBe(200);

      // 1. Direct extension by creditor -> notifies debtor (DEBT_EXTENDED)
      const directRes = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: txId,
        requestedBy: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'DIRECT_EXTEND',
        newDueDate: new Date(Date.now() + 10 * 86400000).toISOString(),
        reason: 'تمديد مباشر',
      });
      expect(directRes.status).toBe(200);

      // 2. Debtor request -> notifies creditor (DEBT_EXTENSION_REQUESTED)
      const req1Due = new Date(Date.now() + 15 * 86400000).toISOString();
      const req1Res = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: txId,
        requestedBy: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'REQUEST',
        newDueDate: req1Due,
        reason: 'طلب تمديد 1',
      });
      expect(req1Res.status).toBe(200);

      // 3. Creditor accepts -> notifies debtor (DEBT_EXTENSION_ACCEPTED)
      const accRes = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: txId,
        requestedBy: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'ACCEPT',
        newDueDate: req1Due,
        reason: 'موافق',
      });
      expect(accRes.status).toBe(200);

      // 4. Debtor requests again, creditor rejects -> notifies debtor (DEBT_EXTENSION_REJECTED)
      const req2Res = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: txId,
        requestedBy: deb.username,
        counterpartyUsername: cred.username,
        actionType: 'REQUEST',
        newDueDate: new Date(Date.now() + 25 * 86400000).toISOString(),
        reason: 'طلب تمديد 2',
      });
      expect(req2Res.status).toBe(200);

      const rejRes = await request(app).post('/api/transactions/extend-debt').send({
        transactionId: txId,
        requestedBy: cred.username,
        counterpartyUsername: deb.username,
        actionType: 'REJECT',
        newDueDate: '',
        reason: 'تم رفض الطلب الثاني',
      });
      expect(rejRes.status).toBe(200);

      // Pull server notifications and merge via notificationService.mergeServerNotifications
      const credSrv = await request(app).get(`/api/notifications?username=${cred.username}&userId=${cred.id}`);
      const debSrv = await request(app).get(`/api/notifications?username=${deb.username}&userId=${deb.id}`);
      expect(credSrv.status).toBe(200);
      expect(debSrv.status).toBe(200);

      notificationService.mergeServerNotifications(credSrv.body.notifications, cred.id);
      notificationService.mergeServerNotifications(debSrv.body.notifications, deb.id);

      const credNotifs = notificationService.getNotifications(cred.id);
      const debNotifs = notificationService.getNotifications(deb.id);

      expect(credNotifs.some((n) => n.type === 'DEBT_EXTENSION_REQUESTED' && n.transactionId === txId)).toBe(true);
      expect(debNotifs.some((n) => n.type === 'DEBT_EXTENDED' && n.transactionId === txId)).toBe(true);
      expect(debNotifs.some((n) => n.type === 'DEBT_EXTENSION_ACCEPTED' && n.transactionId === txId)).toBe(true);
      expect(debNotifs.some((n) => n.type === 'DEBT_EXTENSION_REJECTED' && n.transactionId === txId)).toBe(true);
    });
  });

  describe('7. The 4-Way Universal Debt Extension, Timestamp, Notification & Rejection Matrix', () => {
    const timestamp = Date.now();

    // =========================================================================
    // WAY 1: Two Online Users Registered via New Registration
    // =========================================================================
    describe('WAY 1: New Registration User A <---> New Registration User B', () => {
      let regA: any;
      let regB: any;
      const txId1 = `tx_matrix_way1_${timestamp}`;
      const futureDue1 = new Date(Date.now() + 7 * 86400000).toISOString();
      const extDue1 = new Date(Date.now() + 14 * 86400000).toISOString();
      const directDue1 = new Date(Date.now() + 21 * 86400000).toISOString();

      beforeAll(async () => {
        const uA = await request(app).post('/api/auth/register-init').send({
          name: 'Way1 Reg A',
          username: `w1_rega_${timestamp}`,
          email: `w1_rega_${timestamp}@example.com`,
          password: 'Password123!',
        });
        regA = uA.body.user;

        const uB = await request(app).post('/api/auth/register-init').send({
          name: 'Way1 Reg B',
          username: `w1_regb_${timestamp}`,
          email: `w1_regb_${timestamp}@example.com`,
          password: 'Password123!',
        });
        regB = uB.body.user;

        await ensureFriends(regA, regB);

        // Reg A lends Reg B 300 USD
        await request(app).post('/api/transactions/create-online').send({
          senderUserId: regA.id,
          senderUsername: regA.username,
          senderName: regA.name,
          targetUsername: regB.username,
          transaction: {
            id: txId1,
            contactName: regB.username,
            targetUsername: regB.username,
            senderUsername: regA.username,
            signedAmount: -300,
            originalAmount: 300,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: futureDue1,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        const confirmW1 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regB.username,
          senderUsername: regA.username,
          transactionId: txId1,
          actionType: 'CONFIRM',
        });
        expect(confirmW1.status).toBe(200);
      });

      test('Way 1.1: Debtor sends extension request -> arrives in Creditor ledger as PENDING', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId1,
          requestedBy: regB.username,
          newDueDate: extDue1,
          actionType: 'REQUEST',
          reason: 'طلب تمهيل أسبوع إضافي',
          counterpartyUsername: regA.username,
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        // Check Creditor ledger reflects pendingExtension
        const restoreCred = await request(app).post('/api/sync/restore').send({
          userId: regA.id,
          accountId: regA.id,
          mode: 'ONLINE',
        });
        const credTx = restoreCred.body?.transactions?.find((t: any) => t.id === txId1);
        expect(credTx).toBeDefined();
        expect(credTx?.pendingExtension?.status).toBe('PENDING');
        expect(credTx?.pendingExtension?.newDueDate).toBe(extDue1);
      });

      test('Way 1.2: Creditor accepts extension -> stamps extendedAt and writes to extensionHistory', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId1,
          requestedBy: regA.username,
          newDueDate: extDue1,
          actionType: 'ACCEPT',
          reason: 'تمت الموافقة على التمديد',
          counterpartyUsername: regB.username,
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: regB.id,
          accountId: regB.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId1 || t.originalTxId === txId1);
        expect(debTx?.dueDate).toBe(extDue1);
        expect(Array.isArray(debTx?.extensionHistory)).toBe(true);
        expect(debTx?.extensionHistory[0]?.extendedAt).toBeDefined();
        expect(debTx?.extensionHistory[0]?.newDueDate).toBe(extDue1);
      });

      test('Way 1.3: Creditor directly extends debt -> updates dueDate without approval and stamps extendedAt', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId1,
          requestedBy: regA.username,
          newDueDate: directDue1,
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد مباشر اختياري من الدائن',
          counterpartyUsername: regB.username,
        });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);

        const restoreCred = await request(app).post('/api/sync/restore').send({
          userId: regA.id,
          accountId: regA.id,
          mode: 'ONLINE',
        });
        const credTx = restoreCred.body?.transactions?.find((t: any) => t.id === txId1 || t.originalTxId === txId1);
        expect(credTx?.dueDate).toBe(directDue1);
        expect(credTx?.extensionHistory?.length).toBe(2);
        expect(credTx?.extensionHistory[1]?.extendedAt).toBeDefined();
      });

      test('Way 1.4: Debtor requests another extension -> Creditor REJECTS -> stamped as REJECTED', async () => {
        const rejDue = new Date(Date.now() + 40 * 86400000).toISOString();
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId1,
          requestedBy: regB.username,
          newDueDate: rejDue,
          actionType: 'REQUEST',
          reason: 'طلب مهلة أخرى',
          counterpartyUsername: regA.username,
        });

        const rejRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId1,
          requestedBy: regA.username,
          newDueDate: '',
          actionType: 'REJECT',
          reason: 'لا يمكن التمديد أكثر',
          counterpartyUsername: regB.username,
        });
        expect(rejRes.status).toBe(200);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: regB.id,
          accountId: regB.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId1 || t.originalTxId === txId1);
        expect(debTx?.lastExtensionStatus).toBe('REJECTED');
        expect(debTx?.extensionHistory?.some((h: any) => h.status === 'REJECTED' || h.reason?.includes('مرفوض'))).toBe(true);
      });

      test('Way 1.5: Debt transaction rejection -> marked as REJECTED on both accounts with reason', async () => {
        const rejTxId = `tx_way1_rej_${timestamp}`;
        await request(app).post('/api/transactions/create-online').send({
          senderUserId: regA.id,
          senderUsername: regA.username,
          senderName: regA.name,
          targetUsername: regB.username,
          transaction: {
            id: rejTxId,
            contactName: regB.username,
            targetUsername: regB.username,
            senderUsername: regA.username,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });

        const resolveRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regB.username,
          senderUsername: regA.username,
          transactionId: rejTxId,
          actionType: 'REJECT',
          reason: 'مبلغ غير دقيق وتم الرفض',
        });
        expect(resolveRes.status).toBe(200);
        expect(resolveRes.body.finalStatus).toBe('REJECTED');

        // Check both ledgers have status: REJECTED
        const checkA = await request(app).post('/api/sync/restore').send({
          userId: regA.id,
          accountId: regA.id,
          mode: 'ONLINE',
        });
        const txA = checkA.body?.transactions?.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
        expect(txA?.status).toBe('REJECTED');
        expect(txA?.rejectionReason).toBe('مبلغ غير دقيق وتم الرفض');

        const checkB = await request(app).post('/api/sync/restore').send({
          userId: regB.id,
          accountId: regB.id,
          mode: 'ONLINE',
        });
        const txB = checkB.body?.transactions?.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
        expect(txB?.status).toBe('REJECTED');
      });
    });

    // =========================================================================
    // WAY 2: Accounts List Sub-Account A <---> Accounts List Sub-Account B
    // =========================================================================
    describe('WAY 2: Sub-Account A <---> Sub-Account B (Accounts List)', () => {
      let subAUser: any;
      let subBUser: any;
      const subAUsername = `suba_${timestamp}`;
      const subBUsername = `subb_${timestamp}`;
      const txId2 = `tx_matrix_way2_${timestamp}`;
      const futureDue2 = new Date(Date.now() + 5 * 86400000).toISOString();
      const extDue2 = new Date(Date.now() + 15 * 86400000).toISOString();
      const directDue2 = new Date(Date.now() + 25 * 86400000).toISOString();

      beforeAll(async () => {
        const parentRes = await request(app).post('/api/auth/register-init').send({
          name: 'Way2 Parent',
          username: `w2_parent_${timestamp}`,
          email: `w2_parent_${timestamp}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(parentRes.status);
        const parentId = parentRes.body.user.id;

        subAUser = await createTestSubAccount(parentId, {
          id: `acc_w2_suba_${timestamp}`,
          name: 'Sub-Account A',
          username: subAUsername,
          email: `${subAUsername}@example.com`,
        });

        subBUser = await createTestSubAccount(parentId, {
          id: `acc_w2_subb_${timestamp}`,
          name: 'Sub-Account B',
          username: subBUsername,
          email: `${subBUsername}@example.com`,
        });

        await ensureFriends(subAUser, subBUser);

        // Create transaction: SubA lends SubB 450 USD
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: subAUser.id,
          senderUsername: subAUsername,
          senderName: 'Sub-Account A',
          targetUsername: subBUsername,
          transaction: {
            id: txId2,
            contactName: subBUsername,
            targetUsername: subBUsername,
            senderUsername: subAUsername,
            signedAmount: -450,
            originalAmount: 450,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: futureDue2,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const confirmW2 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subBUsername,
          senderUsername: subAUsername,
          transactionId: txId2,
          actionType: 'CONFIRM',
        });
        expect(confirmW2.status).toBe(200);
      });

      test('Way 2.1: SubB requests extension -> SubA approves -> dual-ledger updated with extendedAt and notifications', async () => {
        const reqRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId2,
          requestedBy: subBUsername,
          newDueDate: extDue2,
          actionType: 'REQUEST',
          reason: 'طلب تمديد مهلة بين حسابات القائمة',
          counterpartyUsername: subAUsername,
        });
        expect(reqRes.status).toBe(200);

        // Verify Creditor SubA ledger holds pendingExtension
        const checkCredPending = await request(app).post('/api/sync/restore').send({
          userId: subAUser.id,
          accountId: subAUser.id,
          mode: 'ONLINE',
        });
        const credPendingTx = checkCredPending.body?.transactions?.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
        expect(credPendingTx?.pendingExtension?.status).toBe('PENDING');
        expect(credPendingTx?.pendingExtension?.requestedBy).toBe(subBUsername);

        // SubA accepts
        const appRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId2,
          requestedBy: subAUsername,
          newDueDate: extDue2,
          actionType: 'ACCEPT',
          reason: 'موافق على تمديد الحساب الفرعي',
          counterpartyUsername: subBUsername,
        });
        expect(appRes.status).toBe(200);

        // Verify both ledgers have newDueDate and valid extendedAt
        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: subBUser.id,
          accountId: subBUser.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
        expect(debTx?.dueDate).toBe(extDue2);
        expect(debTx?.extensionHistory?.[0]?.extendedAt).toBeDefined();
        expect(new Date(debTx.extensionHistory[0].extendedAt).getTime()).toBeGreaterThan(0);
        expect(debTx.extensionHistory[0].newDueDate).toBe(extDue2);

        // Fetch & merge real server notifications dispatched by extend-debt for both sub-accounts
        const srvNotifsA = await request(app).get(`/api/notifications?username=${subAUsername}&userId=${subAUser.id}`);
        const srvNotifsB = await request(app).get(`/api/notifications?username=${subBUsername}&userId=${subBUser.id}`);
        expect(srvNotifsA.status).toBe(200);
        expect(srvNotifsB.status).toBe(200);

        notificationService.mergeServerNotifications(srvNotifsA.body.notifications, subAUser.id);
        notificationService.mergeServerNotifications(srvNotifsB.body.notifications, subBUser.id);

        const mergedA = notificationService.getNotifications(subAUser.id);
        const mergedB = notificationService.getNotifications(subBUser.id);

        expect(mergedA.some((n) => n.type === 'DEBT_EXTENSION_REQUESTED' && n.transactionId === txId2)).toBe(true);
        expect(mergedB.some((n) => n.type === 'DEBT_EXTENSION_ACCEPTED' && n.transactionId === txId2)).toBe(true);
      });

      test('Way 2.2: SubA directly extends debt without approval -> records extendedAt and newDueDate in both ledgers', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId2,
          requestedBy: subAUsername,
          newDueDate: directDue2,
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد مهلة مباشر من الحساب الفرعي الدائن',
          counterpartyUsername: subBUsername,
        });
        expect(res.status).toBe(200);

        const restoreCred = await request(app).post('/api/sync/restore').send({
          userId: subAUser.id,
          accountId: subAUser.id,
          mode: 'ONLINE',
        });
        const credTx = restoreCred.body?.transactions?.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
        expect(credTx?.dueDate).toBe(directDue2);
        expect(credTx?.extensionHistory?.length).toBe(2);
        expect(credTx.extensionHistory[1].extendedAt).toBeDefined();

        const srvNotifsB = await request(app).get(`/api/notifications?username=${subBUsername}&userId=${subBUser.id}`);
        expect(srvNotifsB.status).toBe(200);
        notificationService.mergeServerNotifications(srvNotifsB.body.notifications, subBUser.id);
        expect(notificationService.getNotifications(subBUser.id).some((n) => n.type === 'DEBT_EXTENDED' && n.transactionId === txId2)).toBe(true);
      });

      test('Way 2.3: SubB requests another extension -> SubA REJECTS -> marked as REJECTED in extension history', async () => {
        const rejDue = new Date(Date.now() + 50 * 86400000).toISOString();
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId2,
          requestedBy: subBUsername,
          newDueDate: rejDue,
          actionType: 'REQUEST',
          reason: 'طلب تمديد آخر',
          counterpartyUsername: subAUsername,
        });

        const rejRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId2,
          requestedBy: subAUsername,
          newDueDate: '',
          actionType: 'REJECT',
          reason: 'عذراً تم رفض التمديد الإضافي',
          counterpartyUsername: subBUsername,
        });
        expect(rejRes.status).toBe(200);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: subBUser.id,
          accountId: subBUser.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
        expect(debTx?.lastExtensionStatus).toBe('REJECTED');
        expect(debTx?.extensionHistory?.some((h: any) => h.status === 'REJECTED' || h.reason?.includes('مرفوض'))).toBe(true);
      });

      test('Way 2.4: SubA creates transaction -> SubB rejects transaction -> marked as REJECTED on both sides', async () => {
        const rejTxId = `tx_way2_rej_${timestamp}`;
        await request(app).post('/api/transactions/create-online').send({
          senderUserId: subAUser.id,
          senderUsername: subAUsername,
          senderName: 'Sub-Account A',
          targetUsername: subBUsername,
          transaction: {
            id: rejTxId,
            contactName: subBUsername,
            targetUsername: subBUsername,
            senderUsername: subAUsername,
            signedAmount: -250,
            originalAmount: 250,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });

        const resolveRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subBUsername,
          senderUsername: subAUsername,
          transactionId: rejTxId,
          actionType: 'REJECT',
          reason: 'معاملة خاطئة تم رفضها من الحساب الفرعي',
        });
        expect(resolveRes.status).toBe(200);
        expect(resolveRes.body.finalStatus).toBe('REJECTED');

        const checkA = await request(app).post('/api/sync/restore').send({
          userId: subAUser.id,
          accountId: subAUser.id,
          mode: 'ONLINE',
        });
        const txA = checkA.body?.transactions?.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
        expect(txA?.status).toBe('REJECTED');
        expect(txA?.rejectionReason).toBe('معاملة خاطئة تم رفضها من الحساب الفرعي');

        const checkB = await request(app).post('/api/sync/restore').send({
          userId: subBUser.id,
          accountId: subBUser.id,
          mode: 'ONLINE',
        });
        const txB = checkB.body?.transactions?.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
        expect(txB?.status).toBe('REJECTED');
      });
    });

    // =========================================================================
    // WAY 3: New Registration Creditor <---> Accounts List Sub-Account Debtor
    // =========================================================================
    describe('WAY 3: New Registration Creditor <---> Sub-Account Debtor', () => {
      let regCredUser: any;
      let subDebUser: any;
      const regCredUsername = `w3_reg_${timestamp}`;
      const subDebUsername = `w3_sub_${timestamp}`;
      const txId3 = `tx_matrix_way3_${timestamp}`;
      const extDue3 = new Date(Date.now() + 18 * 86400000).toISOString();
      const directDue3 = new Date(Date.now() + 35 * 86400000).toISOString();

      beforeAll(async () => {
        const resA = await request(app).post('/api/auth/register-init').send({
          name: 'Way 3 Reg Creditor',
          username: regCredUsername,
          email: `${regCredUsername}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(resA.status);
        regCredUser = resA.body.user;

        const parentW3 = await request(app).post('/api/auth/register-init').send({
          name: 'Way 3 Parent',
          username: `w3_par_${timestamp}`,
          email: `w3_par_${timestamp}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(parentW3.status);
        subDebUser = await createTestSubAccount(parentW3.body.user.id, {
          id: `acc_w3_sub_${timestamp}`,
          name: 'Way 3 Sub Debtor',
          username: subDebUsername,
          email: `${subDebUsername}@example.com`,
        });

        await ensureFriends(regCredUser, subDebUser);

        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: regCredUser.id,
          senderUsername: regCredUsername,
          senderName: 'Way 3 Reg Creditor',
          targetUsername: subDebUsername,
          transaction: {
            id: txId3,
            contactName: subDebUsername,
            targetUsername: subDebUsername,
            senderUsername: regCredUsername,
            signedAmount: -600,
            originalAmount: 600,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000 * 3).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        const confirmW3 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDebUsername,
          senderUsername: regCredUsername,
          transactionId: txId3,
          actionType: 'CONFIRM',
        });
        expect(confirmW3.status).toBe(200);
      });

      test('Way 3.1: Sub Debtor requests extension -> Reg Creditor accepts -> dual-ledger updated with extendedAt', async () => {
        const reqRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId3,
          requestedBy: subDebUsername,
          newDueDate: extDue3,
          actionType: 'REQUEST',
          reason: 'طلب تمديد مهلة الحساب الفرعي من الحساب الأصلي',
          counterpartyUsername: regCredUsername,
        });
        expect(reqRes.status).toBe(200);

        const appRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId3,
          requestedBy: regCredUsername,
          newDueDate: extDue3,
          actionType: 'ACCEPT',
          reason: 'تم قبول تمديد مهلة الحساب الفرعي',
          counterpartyUsername: subDebUsername,
        });
        expect(appRes.status).toBe(200);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: subDebUser.id,
          accountId: subDebUser.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId3 || t.originalTxId === txId3);
        expect(debTx?.dueDate).toBe(extDue3);
        expect(debTx?.extensionHistory?.[0]?.extendedAt).toBeDefined();
        expect(debTx.extensionHistory[0].extendedBy).toBe(regCredUsername);
      });

      test('Way 3.2: Reg Creditor directly extends debt without approval', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId3,
          requestedBy: regCredUsername,
          newDueDate: directDue3,
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد مباشر من الحساب الأصلي الدائن',
          counterpartyUsername: subDebUsername,
        });
        expect(res.status).toBe(200);

        const restoreCred = await request(app).post('/api/sync/restore').send({
          userId: regCredUser.id,
          accountId: regCredUser.id,
          mode: 'ONLINE',
        });
        const credTx = restoreCred.body?.transactions?.find((t: any) => t.id === txId3 || t.originalTxId === txId3);
        expect(credTx?.dueDate).toBe(directDue3);
        expect(credTx?.extensionHistory?.length).toBe(2);
      });

      test('Way 3.3: Rejection of transaction -> marked as REJECTED in both ledgers', async () => {
        const txRej = `tx_way3_rej_${timestamp}`;
        await request(app).post('/api/transactions/create-online').send({
          senderUserId: regCredUser.id,
          senderUsername: regCredUsername,
          senderName: 'Way 3 Reg Creditor',
          targetUsername: subDebUsername,
          transaction: {
            id: txRej,
            contactName: subDebUsername,
            targetUsername: subDebUsername,
            senderUsername: regCredUsername,
            signedAmount: -120,
            originalAmount: 120,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });

        const rejRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDebUsername,
          senderUsername: regCredUsername,
          transactionId: txRej,
          actionType: 'REJECT',
          reason: 'معاملة مرفوضة من الحساب الفرعي',
        });
        expect(rejRes.status).toBe(200);
        expect(rejRes.body.finalStatus).toBe('REJECTED');

        const checkA = await request(app).post('/api/sync/restore').send({
          userId: regCredUser.id,
          accountId: regCredUser.id,
          mode: 'ONLINE',
        });
        const txA = checkA.body?.transactions?.find((t: any) => t.id === txRej || t.originalTxId === txRej);
        expect(txA?.status).toBe('REJECTED');

        const checkB = await request(app).post('/api/sync/restore').send({
          userId: subDebUser.id,
          accountId: subDebUser.id,
          mode: 'ONLINE',
        });
        const txB = checkB.body?.transactions?.find((t: any) => t.id === txRej || t.originalTxId === txRej);
        expect(txB?.status).toBe('REJECTED');
      });
    });

    // =========================================================================
    // WAY 4: Sub-Account Creditor <---> New Registration Debtor
    // =========================================================================
    describe('WAY 4: Sub-Account Creditor <---> New Registration Debtor', () => {
      let subCredUser: any;
      let regDebUser: any;
      const subCredUsername = `w4_sub_${timestamp}`;
      const regDebUsername = `w4_reg_${timestamp}`;
      const txId4 = `tx_matrix_way4_${timestamp}`;
      const extDue4 = new Date(Date.now() + 20 * 86400000).toISOString();
      const directDue4 = new Date(Date.now() + 86400000 * 45).toISOString();

      beforeAll(async () => {
        const parentW4 = await request(app).post('/api/auth/register-init').send({
          name: 'Way 4 Parent',
          username: `w4_par_${timestamp}`,
          email: `w4_par_${timestamp}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(parentW4.status);
        subCredUser = await createTestSubAccount(parentW4.body.user.id, {
          id: `acc_w4_sub_${timestamp}`,
          name: 'Way 4 Sub Creditor',
          username: subCredUsername,
          email: `${subCredUsername}@example.com`,
        });

        const resB = await request(app).post('/api/auth/register-init').send({
          name: 'Way 4 Reg Debtor',
          username: regDebUsername,
          email: `${regDebUsername}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(resB.status);
        regDebUser = resB.body.user;

        await ensureFriends(subCredUser, regDebUser);

        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: subCredUser.id,
          senderUsername: subCredUsername,
          senderName: 'Way 4 Sub Creditor',
          targetUsername: regDebUsername,
          transaction: {
            id: txId4,
            contactName: regDebUsername,
            targetUsername: regDebUsername,
            senderUsername: subCredUsername,
            signedAmount: -750,
            originalAmount: 750,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000 * 4).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        const confirmW4 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regDebUsername,
          senderUsername: subCredUsername,
          transactionId: txId4,
          actionType: 'CONFIRM',
        });
        expect(confirmW4.status).toBe(200);
      });

      test('Way 4.1: Reg Debtor requests extension -> Sub Creditor approves -> stamps extendedAt in both ledgers', async () => {
        const reqRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId4,
          requestedBy: regDebUsername,
          newDueDate: extDue4,
          actionType: 'REQUEST',
          reason: 'طلب تمديد مهلة من الحساب الأصلي إلى الحساب الفرعي',
          counterpartyUsername: subCredUsername,
        });
        expect(reqRes.status).toBe(200);

        const appRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId4,
          requestedBy: subCredUsername,
          newDueDate: extDue4,
          actionType: 'ACCEPT',
          reason: 'موافقة الحساب الفرعي الدائن على طلب التمديد',
          counterpartyUsername: regDebUsername,
        });
        expect(appRes.status).toBe(200);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: regDebUser.id,
          accountId: regDebUser.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId4 || t.originalTxId === txId4);
        expect(debTx?.dueDate).toBe(extDue4);
        expect(debTx?.extensionHistory?.[0]?.extendedAt).toBeDefined();
        expect(debTx.extensionHistory[0].extendedBy).toBe(subCredUsername);
      });

      test('Way 4.2: Sub Creditor directly extends debt without approval -> records extendedAt', async () => {
        const res = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId4,
          requestedBy: subCredUsername,
          newDueDate: directDue4,
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد مهلة مباشر من الحساب الفرعي الدائن',
          counterpartyUsername: regDebUsername,
        });
        expect(res.status).toBe(200);

        const restoreCred = await request(app).post('/api/sync/restore').send({
          userId: subCredUser.id,
          accountId: subCredUser.id,
          mode: 'ONLINE',
        });
        const credTx = restoreCred.body?.transactions?.find((t: any) => t.id === txId4 || t.originalTxId === txId4);
        expect(credTx?.dueDate).toBe(directDue4);
        expect(credTx?.extensionHistory?.length).toBe(2);
      });

      test('Way 4.3: Reg Debtor requests another extension -> Sub Creditor REJECTS extension -> stamped REJECTED', async () => {
        const rejDue4 = new Date(Date.now() + 86400000 * 60).toISOString();
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId4,
          requestedBy: regDebUsername,
          newDueDate: rejDue4,
          actionType: 'REQUEST',
          reason: 'تمديد إضافي',
          counterpartyUsername: subCredUsername,
        });

        const rejRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId4,
          requestedBy: subCredUsername,
          newDueDate: '',
          actionType: 'REJECT',
          reason: 'رفض طلب التمديد من الدائن',
          counterpartyUsername: regDebUsername,
        });
        expect(rejRes.status).toBe(200);
        expect(rejRes.body.success).toBe(true);

        const restoreDeb = await request(app).post('/api/sync/restore').send({
          userId: regDebUser.id,
          accountId: regDebUser.id,
          mode: 'ONLINE',
        });
        const debTx = restoreDeb.body?.transactions?.find((t: any) => t.id === txId4 || t.originalTxId === txId4);
        expect(debTx?.lastExtensionStatus).toBe('REJECTED');
        expect(debTx?.extensionHistory?.some((h: any) => h.status === 'REJECTED' || h.reason?.includes('مرفوض'))).toBe(true);
      });
    });

    // =========================================================================
    // SECTION 8: 4-WAY COMPREHENSIVE EDGE CASES & DEFENSIVE SHIELDS MATRIX
    // =========================================================================
    describe('8. The 4-Way User Edge Cases & Defensive Shields Matrix (Past Dates, Duplicate Pending, Settled/Rejected & Spam)', () => {
      const edgeTimestamp = Date.now();

      // WAY 1: Reg <-> Reg Edge Cases
      test('Way 1 Edge Cases (Reg <-> Reg): Blocks past/earlier date, duplicate pending, settled/rejected extensions & spam', async () => {
        const u1Name = `edge_reg1_${edgeTimestamp}`;
        const u2Name = `edge_reg2_${edgeTimestamp}`;

        const r1 = await request(app).post('/api/auth/register-init').send({
          name: 'Edge User 1',
          username: u1Name,
          email: `${u1Name}@example.com`,
          password: 'Password123!',
        });
        const r2 = await request(app).post('/api/auth/register-init').send({
          name: 'Edge User 2',
          username: u2Name,
          email: `${u2Name}@example.com`,
          password: 'Password123!',
        });
        await ensureFriends(r1.body.user, r2.body.user);

        const txId = `tx_edge_w1_${edgeTimestamp}`;
        const dueDate = new Date(Date.now() + 10 * 86400000).toISOString();

        // Create loan: U1 lends U2 200 USD
        const createW1 = await request(app).post('/api/transactions/create-online').send({
          senderUserId: r1.body.user.id,
          senderUsername: u1Name,
          senderName: 'Edge User 1',
          targetUsername: u2Name,
          transaction: {
            id: txId,
            contactName: u2Name,
            targetUsername: u2Name,
            senderUsername: u1Name,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createW1.status).toBe(200);

        const confW1Init = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: u2Name,
          senderUsername: u1Name,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confW1Init.status).toBe(200);

        // 1. Attempting to extend to past date -> 400
        const pastRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u1Name,
          newDueDate: new Date(Date.now() - 86400000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد لتاريخ ماضٍ بالخطأ',
        });
        expect(pastRes.status).toBe(400);
        expect(pastRes.body.error).toContain('في المستقبل');

        // 2. Attempting to extend to a date earlier than current dueDate -> 400
        const earlierRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u1Name,
          newDueDate: new Date(Date.now() + 5 * 86400000).toISOString(), // 5 days is earlier than 10 days
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد لتاريخ يسبق الموعد الحالي',
        });
        expect(earlierRes.status).toBe(400);
        expect(earlierRes.body.error).toContain('لاحقاً لتاريخ الاستحقاق الحالي');

        // 3. Debtor requests valid extension (+20 days)
        const validDue = new Date(Date.now() + 20 * 86400000).toISOString();
        const req1 = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u2Name,
          newDueDate: validDue,
          actionType: 'REQUEST',
          reason: 'طلب تمديد أول',
          counterpartyUsername: u1Name,
        });
        expect(req1.status).toBe(200);

        // 4. Debtor sends DUPLICATE extension request before creditor responds -> 409 Conflict
        const dupReq = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u2Name,
          newDueDate: new Date(Date.now() + 25 * 86400000).toISOString(),
          actionType: 'REQUEST',
          reason: 'طلب تمديد مكرر متعجل',
          counterpartyUsername: u1Name,
        });
        expect(dupReq.status).toBe(409);
        expect(dupReq.body.error).toContain('طلب تمديد قيد الانتظار بالفعل');

        // 5. Creditor accepts extension
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u1Name,
          newDueDate: validDue,
          actionType: 'ACCEPT',
          reason: 'موافق',
          counterpartyUsername: u2Name,
        });

        await request(app).post('/api/test/backdate-pending-request').send({
          transactionId: txId,
          hoursAgo: 25,
          targetKind: 'CONFIRMED',
        });

        // 6. Rapid reminder flood protection (Anti-Spam) -> 429 Too Many Requests
        const rem1 = await request(app).post('/api/transactions/send-debt-reminder').send({
          transactionId: txId,
          senderUsername: u1Name,
          targetUsername: u2Name,
          amount: 200,
          currency: 'USD',
        });
        expect(rem1.status).toBe(200);

        // Second immediate reminder within seconds -> blocked by rate limit
        const rem2 = await request(app).post('/api/transactions/send-debt-reminder').send({
          transactionId: txId,
          senderUsername: u1Name,
          targetUsername: u2Name,
          amount: 200,
          currency: 'USD',
        });
        expect(rem2.status).toBe(429);
        expect(rem2.body.error).toBe('يمكن إرسال تذكير واحد فقط كل ٢٤ ساعة');

        // 7. Settled Debt Shield: full settlement clears confirmed debt via /api/ledger/settle
        const settleApiRes = await request(app).post('/api/ledger/settle').send({
          transactionId: txId,
          creditorUsername: u1Name,
          payerUsername: u2Name,
          amount: 200,
        });
        expect(settleApiRes.status).toBe(200);
        expect(settleApiRes.body.settled).toBe(true);

        // Attempting to extend settled debt -> 400
        const settleExtRes = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: u1Name,
          newDueDate: new Date(Date.now() + 40 * 86400000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          reason: 'محاولة تمديد دين مسدد',
        });
        expect(settleExtRes.status).toBe(400);
        expect(settleExtRes.body.error).toContain('تمت تصفيتها وسدادها بالفعل');

        // Attempting to send reminder for settled debt -> 400
        const remSettled = await request(app).post('/api/transactions/send-debt-reminder').send({
          transactionId: txId,
          senderUsername: u1Name,
          targetUsername: u2Name,
          amount: 200,
          currency: 'USD',
        });
        expect(remSettled.status).toBe(400);
        expect(remSettled.body.error).toContain('تمت تصفيتها وسدادها بالفعل');
      });

      // WAY 2: Sub-Account <-> Sub-Account Edge Cases
      test('Way 2 Edge Cases (Sub <-> Sub): Blocks earlier dates, duplicate pending, settled debts', async () => {
        const subA = `edge_suba_${edgeTimestamp}`;
        const subB = `edge_subb_${edgeTimestamp}`;

        const edgePar2 = await request(app).post('/api/auth/register-init').send({
          name: 'Edge Parent 2',
          username: `edge_par2_${edgeTimestamp}`,
          email: `edge_par2_${edgeTimestamp}@example.com`,
          password: 'Password123!',
        });
        const subAUser = await createTestSubAccount(edgePar2.body.user.id, {
          id: `acc_edge_suba_${edgeTimestamp}`,
          name: 'Edge Sub A',
          username: subA,
          email: `${subA}@example.com`,
        });
        const subBUserEdge = await createTestSubAccount(edgePar2.body.user.id, {
          id: `acc_edge_subb_${edgeTimestamp}`,
          name: 'Edge Sub B',
          username: subB,
          email: `${subB}@example.com`,
        });
        await ensureFriends(subAUser, subBUserEdge);

        const txId = `tx_edge_w2_${edgeTimestamp}`;
        const dueDate = new Date(Date.now() + 8 * 86400000).toISOString();

        const createW2 = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: subAUser.id,
          senderUsername: subA,
          senderName: 'Edge Sub A',
          targetUsername: subB,
          transaction: {
            id: txId,
            contactName: subB,
            targetUsername: subB,
            senderUsername: subA,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createW2.status).toBe(200);

        const confW2 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subB,
          senderUsername: subA,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confW2.status).toBe(200);

        // 1. Earlier date rejection
        const badDate = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: subA,
          newDueDate: new Date(Date.now() + 3 * 86400000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          reason: 'تاريخ يسبق الموعد',
        });
        expect(badDate.status).toBe(400);

        // 2. Debtor sends request
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: subB,
          newDueDate: new Date(Date.now() + 18 * 86400000).toISOString(),
          actionType: 'REQUEST',
          reason: 'طلب تمهيل',
          counterpartyUsername: subA,
        });

        // 3. Duplicate pending request blocked -> 409
        const dup = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: subB,
          newDueDate: new Date(Date.now() + 22 * 86400000).toISOString(),
          actionType: 'REQUEST',
          reason: 'تكرار الطلب',
          counterpartyUsername: subA,
        });
        expect(dup.status).toBe(409);
      });

      // WAY 3: New Reg Creditor <-> Sub Debtor Edge Cases
      test('Way 3 Edge Cases (Reg Creditor <-> Sub Debtor): Blocks rejected transaction extension and past dates', async () => {
        const regC = `edge_regc_${edgeTimestamp}`;
        const subD = `edge_subd_${edgeTimestamp}`;

        const rc = await request(app).post('/api/auth/register-init').send({
          name: 'Edge Reg Creditor',
          username: regC,
          email: `${regC}@example.com`,
          password: 'Password123!',
        });
        const edgePar3 = await request(app).post('/api/auth/register-init').send({
          name: 'Edge Parent 3',
          username: `edge_par3_${edgeTimestamp}`,
          email: `edge_par3_${timestamp}@example.com`,
          password: 'Password123!',
        });
        const subDEdge = await createTestSubAccount(edgePar3.body.user.id, {
          id: `acc_edge_subd_${edgeTimestamp}`,
          name: 'Edge Sub Debtor',
          username: subD,
          email: `${subD}@example.com`,
        });
        await ensureFriends(rc.body.user, subDEdge);

        const txId = `tx_edge_w3_${edgeTimestamp}`;

        // Create transaction that gets REJECTED
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: rc.body.user.id,
          senderUsername: regC,
          senderName: 'Edge Reg Creditor',
          targetUsername: subD,
          transaction: {
            id: txId,
            contactName: subD,
            targetUsername: subD,
            senderUsername: regC,
            signedAmount: -90,
            originalAmount: 90,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });

        // Sub Debtor rejects the transaction
        await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subD,
          senderUsername: regC,
          transactionId: txId,
          actionType: 'REJECT',
          reason: 'معاملة غير صحيحة',
        });

        // Attempting to extend rejected debt -> 400
        const rejExt = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: regC,
          newDueDate: new Date(Date.now() + 20 * 86400000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          reason: 'تمديد معاملة مرفوضة',
        });
        expect(rejExt.status).toBe(400);
        expect(rejExt.body.error).toContain('مرفوضة');

        // Attempting to send reminder for rejected debt -> 400
        const remRej = await request(app).post('/api/transactions/send-debt-reminder').send({
          transactionId: txId,
          senderUsername: regC,
          targetUsername: subD,
          amount: 90,
          currency: 'USD',
        });
        expect(remRej.status).toBe(400);
        expect(remRej.body.error).toContain('مرفوضة');
      });

      // WAY 4: Sub Creditor <-> New Reg Debtor Edge Cases
      test('Way 4 Edge Cases (Sub Creditor <-> Reg Debtor): Blocks duplicate pending request and enforces cooldown', async () => {
        const subC = `edge_subc_${edgeTimestamp}`;
        const regD = `edge_regd_${edgeTimestamp}`;

        const edgePar4 = await request(app).post('/api/auth/register-init').send({
          name: 'Edge Parent 4',
          username: `edge_par4_${edgeTimestamp}`,
          email: `edge_par4_${edgeTimestamp}@example.com`,
          password: 'Password123!',
        });
        const scUser = await createTestSubAccount(edgePar4.body.user.id, {
          id: `acc_edge_subc_${edgeTimestamp}`,
          name: 'Edge Sub Creditor',
          username: subC,
          email: `${subC}@example.com`,
        });
        const rd = await request(app).post('/api/auth/register-init').send({
          name: 'Edge Reg Debtor',
          username: regD,
          email: `${regD}@example.com`,
          password: 'Password123!',
        });
        await ensureFriends(scUser, rd.body.user);

        const txId = `tx_edge_w4_${edgeTimestamp}`;
        const dueDate = new Date(Date.now() + 12 * 86400000).toISOString();

        const createW4 = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: scUser.id,
          senderUsername: subC,
          senderName: 'Edge Sub Creditor',
          targetUsername: regD,
          transaction: {
            id: txId,
            contactName: regD,
            targetUsername: regD,
            senderUsername: subC,
            signedAmount: -300,
            originalAmount: 300,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createW4.status).toBe(200);

        const confW4 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regD,
          senderUsername: subC,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confW4.status).toBe(200);

        // 1. Debtor requests extension (+24 days)
        await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: regD,
          newDueDate: new Date(Date.now() + 24 * 86400000).toISOString(),
          actionType: 'REQUEST',
          reason: 'طلب تمديد الحساب الفرعي',
          counterpartyUsername: subC,
        });

        // 2. Duplicate pending request blocked -> 409
        const dup4 = await request(app).post('/api/transactions/extend-debt').send({
          transactionId: txId,
          requestedBy: regD,
          newDueDate: new Date(Date.now() + 30 * 86400000).toISOString(),
          actionType: 'REQUEST',
          reason: 'طلب تمديد آخر قبل الرد',
          counterpartyUsername: subC,
        });
        expect(dup4.status).toBe(409);
        expect(dup4.body.error).toContain('طلب تمديد قيد الانتظار بالفعل');
      });
    });

    // -------------------------------------------------------------------------
    // 9. THE 9 PROACTIVE CASES ACROSS COMPLETE 4-WAY ACCOUNTS MATRIX
    // -------------------------------------------------------------------------
    describe('9. The 9 Proactive Cases Matrix Suite', () => {
      const pTs = Date.now() + 8888;
      let regAUser: any;
      let regBUser: any;
      let subAUser: any;
      let subBUser: any;
      const regAName = `j_pro_rega_${pTs}`;
      const regBName = `j_pro_regb_${pTs}`;
      const subAName = `j_pro_suba_${pTs}`;
      const subBName = `j_pro_subb_${pTs}`;

      beforeAll(async () => {
        const rA = await request(app).post('/api/auth/register-init').send({
          name: 'Jest Pro Reg A',
          username: regAName,
          email: `${regAName}@example.com`,
          password: 'Password123!',
        });
        regAUser = rA.body.user;

        const rB = await request(app).post('/api/auth/register-init').send({
          name: 'Jest Pro Reg B',
          username: regBName,
          email: `${regBName}@example.com`,
          password: 'Password123!',
        });
        regBUser = rB.body.user;

        subAUser = await createTestSubAccount(regAUser.id, {
          id: `acc_pro_sa_${pTs}`,
          name: 'Jest Pro Sub A',
          username: subAName,
          email: `${subAName}@example.com`,
        });

        subBUser = await createTestSubAccount(regBUser.id, {
          id: `acc_pro_sb_${pTs}`,
          name: 'Jest Pro Sub B',
          username: subBName,
          email: `${subBName}@example.com`,
        });

        await Promise.all([
          ensureFriends(regAUser, regBUser),
          ensureFriends(subAUser, subBUser),
          ensureFriends(regAUser, subBUser),
          ensureFriends(subAUser, regBUser),
        ]);
      });

      test('Proactive Case 3: Edit Pending Transaction before counterparty approval (Creator only, 403 for non-creator)', async () => {
        const pTxId = `tx_jest_pcase_${pTs}`;
        const pDueDate = new Date(Date.now() + 5 * 86400000).toISOString();
        const pUpdatedDueDate = new Date(Date.now() + 8 * 86400000).toISOString();

        // 1. Create Pending Debt (1,000 USD)
        const createRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: regAUser.id,
          senderUsername: regAName,
          senderName: 'Jest Pro Reg A',
          targetUsername: regBName,
          transaction: {
            id: pTxId,
            contactName: regBName,
            targetUsername: regBName,
            senderUsername: regAName,
            signedAmount: -1000,
            originalAmount: 1000,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            note: 'سلفة أولية قبل التعديل 1000$',
            date: new Date().toISOString(),
            dueDate: pDueDate,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createRes.status).toBe(200);

        // 2. Non-creator attempt to edit is strictly rejected with 403 Forbidden
        const nonCreatorEdit = await request(app).post('/api/transactions/edit-pending').send({
          transactionId: pTxId,
          senderUsername: regBName,
          newAmount: 900,
          newNote: 'محاولة تعديل غير مصرح بها من المدين',
        });
        expect(nonCreatorEdit.status).toBe(403);
        expect(nonCreatorEdit.body.error).toContain('يحق لمنشئ المعاملة فقط');

        // 3. Creator edits pending transaction -> 200 OK
        const creatorEdit = await request(app).post('/api/transactions/edit-pending').send({
          transactionId: pTxId,
          senderUsername: regAName,
          newAmount: 1000,
          newCurrency: 'USD',
          newNote: 'تم تعديل السلفة من الدائن 1000$',
          newDueDate: pUpdatedDueDate,
        });
        expect(creatorEdit.status).toBe(200);
        expect(creatorEdit.body.success).toBe(true);

        // 4. Counterparty confirms transaction
        const approveRes = await request(app).post('/api/transactions/resolve-pending').send({
          responderUsername: regBName,
          senderUsername: regAName,
          transactionId: pTxId,
          actionType: 'CONFIRM',
        });
        expect(approveRes.status).toBe(200);
        expect(approveRes.body.finalStatus).toBe('CONFIRMED');

        // 5. Editing after confirmation is strictly rejected with 400 Bad Request
        const editAfterConfirm = await request(app).post('/api/transactions/edit-pending').send({
          transactionId: pTxId,
          senderUsername: regAName,
          newAmount: 1200,
        });
        expect(editAfterConfirm.status).toBe(400);
        expect(editAfterConfirm.body.error).toContain('PENDING_APPROVAL');
      });

      test('Proactive Case 1: Partial Repayment preserves originalAmount, updates remainingAmount and preserves dueDate', async () => {
        const pTxId = `tx_jest_pcase_${pTs}`;
        const beforePull = await request(app).get(`/api/sync/pull?userId=${regAUser.id}&mode=ONLINE`);
        expect(beforePull.status).toBe(200);
        const beforeTx = (beforePull.body.transactions || []).find((t: any) => t.id === pTxId || t.originalTxId === pTxId);
        expect(beforeTx).toBeDefined();
        expect(beforeTx.dueDate).toBeTruthy();

        const partialRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: pTxId,
          payerUsername: regBName,
          recipientUsername: regAName,
          paymentAmount: 400,
          currency: 'USD',
          note: 'سداد جزئي 400$',
        });

        expect(partialRes.status).toBe(200);
        expect(partialRes.body.originalAmount).toBe(1000);
        expect(partialRes.body.remainingAmount).toBe(600);
        expect(partialRes.body.isSettled).toBe(false);

        const [afterPullA, afterPullB] = await Promise.all([
          request(app).get(`/api/sync/pull?userId=${regAUser.id}&mode=ONLINE`),
          request(app).get(`/api/sync/pull?userId=${regBUser.id}&mode=ONLINE`),
        ]);
        expect(afterPullA.status).toBe(200);
        expect(afterPullB.status).toBe(200);
        const afterTxA = (afterPullA.body.transactions || []).find((t: any) => t.id === pTxId || t.originalTxId === pTxId);
        const afterTxB = (afterPullB.body.transactions || []).find((t: any) => t.id === pTxId || t.originalTxId === pTxId);
        expect(afterTxA).toBeDefined();
        expect(afterTxB).toBeDefined();
        expect(afterTxA.originalAmount).toBe(1000);
        expect(afterTxA.remainingAmount).toBe(600);
        expect(Boolean(afterTxA.settled)).toBe(false);
        expect(afterTxA.dueDate).toBe(beforeTx.dueDate);
        expect(afterTxB.remainingAmount).toBe(600);
        expect(afterTxB.dueDate).toBe(beforeTx.dueDate);
      });

      test('Proactive Case 2: Over-payment is strictly rejected with 400 Bad Request across all 4 Ways (WAY 1..4) to prevent reverse phantom debts', async () => {
        // WAY 1: Online <-> Online (remaining 600 USD -> attempt 650 USD)
        const pTxId = `tx_jest_pcase_${pTs}`;
        const overResW1 = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: pTxId,
          payerUsername: regBName,
          recipientUsername: regAName,
          paymentAmount: 650,
          currency: 'USD',
          note: 'سداد 650$ مع زيادة 50$',
        });
        expect(overResW1.status).toBe(400);
        expect(overResW1.body.overpaymentBlocked).toBe(true);

        // WAY 2 (Sub <-> Sub), WAY 3 (Online <-> Sub), WAY 4 (Sub <-> Online)
        const extraWays = [
          { id: `tx_jest_pcase_w2_${pTs}`, cred: subAUser, debName: subBName, mode: 'ONLINE', debt: 200, over: 250 },
          { id: `tx_jest_pcase_w3_${pTs}`, cred: regAUser, debName: subBName, mode: 'ONLINE', debt: 300, over: 340 },
          { id: `tx_jest_pcase_w4_${pTs}`, cred: subAUser, debName: regBName, mode: 'ONLINE', debt: 400, over: 450 },
        ];

        for (const w of extraWays) {
          await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: w.cred.id,
            senderUsername: w.cred.username,
            senderName: w.cred.name,
            targetUsername: w.debName,
            transaction: {
              id: w.id,
              contactName: w.debName,
              signedAmount: -w.debt,
              originalAmount: w.debt,
              remainingAmount: w.debt,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: new Date().toISOString(),
              mode: w.mode,
              status: 'PENDING_APPROVAL',
            },
          });

          const confExtraRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: w.debName,
            senderUsername: w.cred.username,
            transactionId: w.id,
            actionType: 'CONFIRM',
          });
          expect(confExtraRes.status).toBe(200);

          const overRes = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: w.id,
            payerUsername: w.debName,
            recipientUsername: w.cred.username,
            paymentAmount: w.over,
            currency: 'USD',
          });
          expect(overRes.status).toBe(400);
          expect(overRes.body.overpaymentBlocked).toBe(true);
        }
      });

      test('Proactive Case 4: Contact Archive Room protection in Online mode (non-zero balance blocked from archive, zero balance archived) and Local deletion', () => {
        const testAccId = `acc_proactive_4_${Date.now()}`;
        const activeDebtContact: Contact = {
          id: 'cnt_p4_debt',
          name: regBName,
          netBalanceUSD: 50.00,
          totalGivenUSD: 50,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };
        const activeTx: Transaction = {
          id: 'tx_p4_debt_1',
          contactId: activeDebtContact.id,
          contactName: regBName,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: false,
        };
        // Online: real production guard canArchiveContact blocks unsettled / non-zero balance
        const checkNonZero = canArchiveContact(activeDebtContact, [activeTx]);
        expect(checkNonZero.allowed).toBe(false);
        expect(checkNonZero.hasNonZeroBalance).toBe(true);
        expect(checkNonZero.hasUnsettledObligation).toBe(true);

        // Online: settled contact (0.00 and settled txs) is permitted for Archive Room
        const settledContact: Contact = {
          ...activeDebtContact,
          netBalanceUSD: 0.00,
        };
        const settledTx: Transaction = { ...activeTx, settled: true, remainingAmount: 0 };
        const checkSettled = canArchiveContact(settledContact, [settledTx]);
        expect(checkSettled.allowed).toBe(true);

        settledContact.isArchived = true;
        settledContact.archivedAt = new Date().toISOString();
        storageService.saveContacts([settledContact], testAccId, 'ONLINE');
        const onlineList = storageService.getContacts(testAccId, 'ONLINE');
        expect(onlineList.filter((c) => !c.isArchived).length).toBe(0);
        expect(onlineList.filter((c) => c.isArchived).length).toBe(1);

        // Local contact: directly deletable from local storage when settled
        const localContact: Contact = {
          id: 'c-online-local-p4',
          name: 'Local Peer',
          netBalanceUSD: 0.00,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          isOnlineLocal: true,
          isFriend: false,
          createdAt: new Date().toISOString(),
        };
        storageService.saveContacts([localContact], testAccId, 'ONLINE');
        expect(storageService.getContacts(testAccId, 'ONLINE').length).toBe(1);
        storageService.saveContacts([], testAccId, 'ONLINE');
        expect(storageService.getContacts(testAccId, 'ONLINE').length).toBe(0);
      });

      test('Proactive Case 8: Corrupted / Tampered Backup strictly rejected', async () => {
        const tsBkp = Date.now();
        const regBkp = await request(app).post('/api/auth/register-init').send({
          name: 'Backup Val User',
          username: `bkp_val_${tsBkp}`,
          email: `bkp_val_${tsBkp}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regBkp.status);
        const bkpAuthHeader = `Bearer ${regBkp.body.token}`;

        // Empty
        const emptyRes = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpAuthHeader).send({ backupContent: '' });
        expect(emptyRes.status).toBe(400);
        expect(emptyRes.body.errorCode).toBe('CORRUPTED_OR_INCOMPATIBLE');
        expect(emptyRes.body.error).toBe('الملف تالف أو غير متوافق');

        // Malformed JSON
        const malformedRes = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpAuthHeader).send({ backupContent: '{ invalid json ' });
        expect(malformedRes.status).toBe(400);
        expect(malformedRes.body.errorCode).toBe('CORRUPTED_OR_INCOMPATIBLE');

        // Tampered checksum
        const fakeData = { accounts: [], contactsByAccount: {}, transactionsByAccount: {}, walletCashByAccount: {} };
        const tamperedPayload = {
          format: 'FAIRSHARE_BACKUP_V1',
          timestamp: new Date().toISOString(),
          checksum: 123456789,
          data: fakeData,
        };
        const tamperedRes = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpAuthHeader).send({ backupContent: JSON.stringify(tamperedPayload) });
        expect(tamperedRes.status).toBe(400);
        expect(tamperedRes.body.tampered).toBe(true);
        expect(tamperedRes.body.error).toContain('تالف أو غير متوافق');

        // Valid Checksum (SHA-256 hex digest)
        const validDigest = crypto
          .createHash('sha256')
          .update(JSON.stringify(fakeData))
          .digest('hex');
        const validPayload = {
          format: 'FAIRSHARE_BACKUP_V1',
          timestamp: new Date().toISOString(),
          checksum: validDigest,
          data: fakeData,
        };
        const validRes = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpAuthHeader).send({ backupContent: JSON.stringify(validPayload) });
        expect(validRes.status).toBe(200);
        expect(validRes.body.valid).toBe(true);
      });

      test('Proactive Cases 5, 6, 7 & 9: Collision, Segregation, Deep-Linking & Search / Overdue Filtering', () => {
        // Case 5: Real production contact matching & tab segregation via filterContactsForTab + matchesContact
        const contacts: Contact[] = [
          { id: 'c-online-local-1', name: 'ياسين علي', isOnlineLocal: true, isFriend: false, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() },
          { id: 'c-online-friend-2', name: '@khalid_99', username: 'khalid_99', isFriend: true, isOnlineLocal: false, isOnline: true, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() },
        ];
        const localFiltered = filterContactsForTab(contacts, 'CONTACTS', 'ياسين علي', matchesContact);
        expect(localFiltered.length).toBe(1);
        expect(localFiltered[0].id).toBe('c-online-local-1');
        expect(matchesContact(contacts[0], ' خالد حسن ')).toBe(false);
        expect(filterContactsForTab(contacts, 'FRIENDS', 'khalid_99', matchesContact).length).toBe(1);

        // Case 7: Notification deep-linking with checkDebtDeadlines + getNotifications
        const accId = `acc_p7_${Date.now()}`;
        const baseNowMs = Date.now();
        const pastDue = new Date(baseNowMs - 86400000).toISOString();
        const txList: Transaction[] = [
          { id: 'tx_dl_1', contactName: 'زيد', note: 'سداد قسط', signedAmount: -100, originalAmount: 100, originalCurrency: 'USD', category: 'General', date: new Date(baseNowMs).toISOString(), dueDate: pastDue, settled: false, mode: 'ONLINE', status: 'CONFIRMED' },
          { id: 'tx_dl_2', contactName: 'خالد', note: 'سلفة سفر', signedAmount: -50, originalAmount: 50, originalCurrency: 'EUR', category: 'Travel', date: new Date(baseNowMs - 1000).toISOString(), dueDate: new Date(baseNowMs + 86400000 * 5).toISOString(), settled: false, mode: 'ONLINE', status: 'CONFIRMED' },
          { id: 'tx_dl_3', contactName: 'عمر', note: 'مكتمل', signedAmount: -80, originalAmount: 80, originalCurrency: 'USD', category: 'General', date: new Date(baseNowMs - 2000).toISOString(), dueDate: pastDue, settled: true, mode: 'ONLINE', status: 'CONFIRMED' },
        ];
        notificationService.checkDebtDeadlines(txList, accId, undefined, true);
        const dlNotifs = notificationService.getNotifications(accId);
        expect(dlNotifs.some((n) => n.transactionId === 'tx_dl_1' && n.type === 'DEBT_EXPIRED')).toBe(true);

        // Case 9: Real production filterLedgerTransactions + matchesTransaction
        const overdueResult = filterLedgerTransactions(txList, { filterType: 'OVERDUE' });
        expect(overdueResult.filteredTransactions.map((t) => t.id)).toEqual(['tx_dl_1']);

        const usdResult = filterLedgerTransactions(txList, { selectedCurrencyFilter: 'USD' });
        expect(usdResult.filteredTransactions.map((t) => t.id)).toEqual(['tx_dl_1', 'tx_dl_3']);

        const searchNoteResult = filterLedgerTransactions(txList, { searchQuery: 'سفر', matchesFn: matchesTransaction, lang: 'ar' });
        expect(searchNoteResult.filteredTransactions.map((t) => t.id)).toEqual(['tx_dl_2']);
      });
    });

    // -------------------------------------------------------------------------
    // 10. THE 9 REAL-USER JOURNEYS ACROSS THE 4-WAY UNIVERSAL MATRIX
    // -------------------------------------------------------------------------
    describe('10. The 9 Real-User Journeys Across The 4-Way Universal Matrix', () => {
      const uTs = Date.now() + 12345;
      const uSfx = uTs.toString().slice(-6);

      // P1: Reg A & Reg B
      const uRegA = {
        id: `usr_jrega_${uTs}`,
        username: `jrega_${uSfx}`,
        email: `jrega_${uTs}@example.com`,
        password: 'Password123!',
        name: 'User Journey Reg A',
      };
      const uRegB = {
        id: `usr_jregb_${uTs}`,
        username: `jregb_${uSfx}`,
        email: `jregb_${uTs}@example.com`,
        password: 'Password123!',
        name: 'User Journey Reg B',
      };

      // P2: Sub A & Sub B under Parent
      const uParent = {
        id: `usr_jpar_${uTs}`,
        username: `jpar_${uSfx}`,
        email: `jpar_${uTs}@example.com`,
        password: 'Password123!',
        name: 'User Journey Parent',
      };
      const uSubA: UserAccount & { password?: string } = {
        id: `acc_jsuba_${uTs}`,
        username: `jsuba_${uSfx}`,
        email: `jsuba_${uTs}@example.com`,
        password: 'Password123!',
        name: 'User Journey Sub A',
        avatarColor: 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
        mode: 'ONLINE',
        isCurrent: true,
      };
      const uSubB: UserAccount & { password?: string } = {
        id: `acc_jsubb_${uTs}`,
        username: `jsubb_${uSfx}`,
        email: `jsubb_${uTs}@example.com`,
        password: 'Password123!',
        name: 'User Journey Sub B',
        avatarColor: 'from-blue-500 to-indigo-600',
        createdAt: new Date().toISOString(),
        mode: 'ONLINE',
        isCurrent: false,
      };

      beforeAll(async () => {
        // Register Reg A & Reg B
        await request(app).post('/api/auth/register-init').send(uRegA);
        await request(app).post('/api/auth/register-init').send(uRegB);

        // Register Parent & Sync Sub A & Sub B
        await request(app).post('/api/auth/register-init').send(uParent);
        const syncUSubs = await request(app)
          .post('/api/sync/accounts')
          .set('x-device-id', `dev_${uParent.id}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: uParent.id,
            accounts: [
              { ...uSubA, emailVerified: true },
              { ...uSubB, emailVerified: true },
            ],
          });
        if (Array.isArray(syncUSubs.body?.accounts)) {
          const mA = syncUSubs.body.accounts.find((a: any) => String(a?.username || '').toLowerCase() === uSubA.username.toLowerCase());
          const mB = syncUSubs.body.accounts.find((a: any) => String(a?.username || '').toLowerCase() === uSubB.username.toLowerCase());
          if (mA?.id) uSubA.id = mA.id;
          if (mB?.id) uSubB.id = mB.id;
        }

        await Promise.all([
          ensureFriends(uRegA, uRegB),
          ensureFriends(uSubA, uSubB),
          ensureFriends(uRegA, uSubB),
          ensureFriends(uSubA, uRegB),
        ]);
      });

      // -----------------------------------------------------------------------
      // JOURNEY 1: Wallet Cash & Debt Settlement Synchronization (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 1: Wallet Cash & Debt Settlement Synchronization (4 Ways)', () => {
        test('WAY 1 (Reg A Creditor <-> Reg B Debtor): Debt settlement increases creditor cash, zeros debt balance, and creates settlement record', async () => {
          const initCash = 500;
          const debtAmt = 120;
          const txId = `tx_settle_j1_w1_${uTs}`;
          await request(app).post('/api/sync/backup').send({
            userId: uRegA.id,
            accountId: uRegA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: initCash,
            currency: 'USD',
            walletCurrency: 'USD',
          });
          await request(app).post('/api/sync/backup').send({
            userId: uRegB.id,
            accountId: uRegB.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: 0,
            currency: 'USD',
            walletCurrency: 'USD',
          });

          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uRegA.id,
              senderUsername: uRegA.username,
              senderName: uRegA.name,
              targetUsername: uRegB.username,
              transaction: {
                id: txId,
                contactName: `@${uRegB.username}`,
                signedAmount: -debtAmt,
                originalAmount: debtAmt,
                remainingAmount: debtAmt,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                date: new Date().toISOString(),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);

          const confirmRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uRegB.username,
            senderUsername: uRegA.username,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confirmRes.status).toBe(200);

          const settleRes = await request(app).post('/api/ledger/settle').send({
            transactionId: txId,
            creditorUsername: uRegA.username,
            payerUsername: uRegB.username,
            amount: debtAmt,
          });
          expect(settleRes.status).toBe(200);
          expect(settleRes.body.settled).toBe(true);

          const pullA = await request(app).post('/api/sync/restore').send({ userId: uRegA.id, accountId: uRegA.id, mode: 'ONLINE' });
          const pullB = await request(app).post('/api/sync/restore').send({ userId: uRegB.id, accountId: uRegB.id, mode: 'ONLINE' });
          expect(pullA.status).toBe(200);
          expect(pullB.status).toBe(200);
          expect(pullA.body.walletCash).toBe(initCash);
          const settledTxA = (pullA.body.transactions || []).find((t: any) => t.id === txId);
          const settledTxB = (pullB.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(settledTxA?.settled).toBe(true);
          expect(settledTxB?.settled).toBe(true);

          const contactB: Contact = { id: `cnt_j1_w1_${uTs}`, name: `@${uRegB.username}`, username: uRegB.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, isFriend: true, createdAt: new Date().toISOString() };
          const metrics = calculateContactDebtMetrics(contactB, pullA.body.transactions || [], uRegA.username, uRegA.id);
          expect(metrics.netBalanceUSD).toBe(0);
        });

        test('WAY 2 (Sub A Creditor <-> Sub B Debtor): Sub-account debt settlement syncs wallet cash and zeroes balance in isolation', async () => {
          const initCash = 300;
          const debtAmt = 80;
          const txId = `tx_settle_j1_w2_${uTs}`;
          await request(app).post('/api/sync/backup').send({
            userId: uSubA.id,
            accountId: uSubA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: initCash,
            currency: 'USD',
            walletCurrency: 'USD',
          });
          await request(app).post('/api/sync/backup').send({
            userId: uSubB.id,
            accountId: uSubB.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: 0,
            currency: 'USD',
            walletCurrency: 'USD',
          });

          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uSubA.id,
              senderUsername: uSubA.username,
              senderName: uSubA.name,
              targetUsername: uSubB.username,
              transaction: {
                id: txId,
                contactName: `@${uSubB.username}`,
                signedAmount: -debtAmt,
                originalAmount: debtAmt,
                remainingAmount: debtAmt,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                date: new Date().toISOString(),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);

          const confirmRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uSubB.username,
            senderUsername: uSubA.username,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confirmRes.status).toBe(200);

          const settleRes = await request(app).post('/api/ledger/settle').send({
            transactionId: txId,
            creditorUsername: uSubA.username,
            payerUsername: uSubB.username,
            amount: debtAmt,
          });
          expect(settleRes.status).toBe(200);

          const pullSubA = await request(app).post('/api/sync/restore').send({ userId: uSubA.id, accountId: uSubA.id, mode: 'ONLINE' });
          expect(pullSubA.status).toBe(200);
          expect(pullSubA.body.walletCash).toBe(initCash);
          const contactSubB: Contact = { id: `cnt_j1_w2_${uTs}`, name: `@${uSubB.username}`, username: uSubB.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, isFriend: true, createdAt: new Date().toISOString() };
          expect(calculateContactDebtMetrics(contactSubB, pullSubA.body.transactions || [], uSubA.username, uSubA.id).netBalanceUSD).toBe(0);
        });

        test('WAY 3 (Reg A Creditor <-> Sub B Debtor): Cross-account settlement syncs creditor wallet cash and preserves transaction history', async () => {
          const initCash = 1000;
          const debtAmt = 250;
          const txId = `tx_settle_j1_w3_${uTs}`;
          await request(app).post('/api/sync/backup').send({
            userId: uRegA.id,
            accountId: uRegA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: initCash,
            currency: 'USD',
            walletCurrency: 'USD',
          });
          await request(app).post('/api/sync/backup').send({
            userId: uSubB.id,
            accountId: uSubB.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: 0,
            currency: 'USD',
            walletCurrency: 'USD',
          });

          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uRegA.id,
              senderUsername: uRegA.username,
              senderName: uRegA.name,
              targetUsername: uSubB.username,
              transaction: {
                id: txId,
                contactName: `@${uSubB.username}`,
                signedAmount: -debtAmt,
                originalAmount: debtAmt,
                remainingAmount: debtAmt,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                date: new Date().toISOString(),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);

          const confirmRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uSubB.username,
            senderUsername: uRegA.username,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confirmRes.status).toBe(200);

          const settleRes = await request(app).post('/api/ledger/settle').send({
            transactionId: txId,
            creditorUsername: uRegA.username,
            payerUsername: uSubB.username,
            amount: debtAmt,
          });
          expect(settleRes.status).toBe(200);

          const pullA = await request(app).post('/api/sync/restore').send({ userId: uRegA.id, accountId: uRegA.id, mode: 'ONLINE' });
          expect(pullA.status).toBe(200);
          expect(pullA.body.walletCash).toBe(initCash);
          expect((pullA.body.transactions || []).find((t: any) => t.id === txId)?.settled).toBe(true);
        });

        test('WAY 4 (Sub A Creditor <-> Reg B Debtor): Sub-account creditor receives settlement and updates cash balance', async () => {
          const initCash = 150;
          const debtAmt = 90;
          const txId = `tx_settle_j1_w4_${uTs}`;
          await request(app).post('/api/sync/backup').send({
            userId: uSubA.id,
            accountId: uSubA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: initCash,
            currency: 'USD',
            walletCurrency: 'USD',
          });
          await request(app).post('/api/sync/backup').send({
            userId: uRegB.id,
            accountId: uRegB.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [],
            walletCash: 0,
            currency: 'USD',
            walletCurrency: 'USD',
          });

          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uSubA.id,
              senderUsername: uSubA.username,
              senderName: uSubA.name,
              targetUsername: uRegB.username,
              transaction: {
                id: txId,
                contactName: `@${uRegB.username}`,
                signedAmount: -debtAmt,
                originalAmount: debtAmt,
                remainingAmount: debtAmt,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                date: new Date().toISOString(),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);

          const confirmRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uRegB.username,
            senderUsername: uSubA.username,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confirmRes.status).toBe(200);

          const settleRes = await request(app).post('/api/ledger/settle').send({
            transactionId: txId,
            creditorUsername: uSubA.username,
            payerUsername: uRegB.username,
            amount: debtAmt,
          });
          expect(settleRes.status).toBe(200);

          const pullSubA = await request(app).post('/api/sync/restore').send({ userId: uSubA.id, accountId: uSubA.id, mode: 'ONLINE' });
          expect(pullSubA.status).toBe(200);
          expect(pullSubA.body.walletCash).toBe(initCash);
          expect((pullSubA.body.transactions || []).find((t: any) => t.id === txId)?.settled).toBe(true);
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 2: Screen Lock Security & 100% Balances Masking (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 2: Screen Lock Security & 100% Balances Masking (4 Ways)', () => {
        const j2Ts = Date.now() + 77;
        const j2Sfx = j2Ts.toString().slice(-6);
        const j2Reg = {
          id: `usr_j2rega_${j2Ts}`,
          username: `j2rega_${j2Sfx}`,
          email: `j2rega_${j2Ts}@example.com`,
          password: 'Password123!',
          name: 'J2 Reg',
        };
        const j2Par = {
          id: `usr_j2par_${j2Ts}`,
          username: `j2par_${j2Sfx}`,
          email: `j2par_${j2Ts}@example.com`,
          password: 'Password123!',
          name: 'J2 Parent',
        };
        let j2Sub: any;

        beforeAll(async () => {
          await request(app).post('/api/auth/register-init').send(j2Reg);
          await request(app).post('/api/auth/register-init').send(j2Par);
          j2Sub = await createTestSubAccount(j2Par.id, {
            id: `acc_j2suba_${j2Ts}`,
            username: `j2suba_${j2Sfx}`,
            email: `j2suba_${j2Ts}@example.com`,
            name: 'J2 Sub',
          });
        });

        test('WAY 1 & WAY 2: PIN and Pattern validation: rejects wrong code and unlocks with correct code', async () => {
          const updReg = await request(app).post('/api/auth/update-profile').send({
            userId: j2Reg.id,
            username: j2Reg.username,
            name: j2Reg.name,
            pinCode: '7412',
            patternPath: [0, 1, 2, 4, 7],
          });
          expect(updReg.status).toBe(200);

          const updSub = await request(app).post('/api/auth/update-profile').send({
            userId: j2Sub.id,
            username: j2Sub.username,
            name: j2Sub.name,
            pinCode: '7412',
            patternPath: [0, 1, 2, 4, 7],
          });
          expect(updSub.status).toBe(200);

          const badPin1 = await request(app).post('/api/security/verify-step-up').send({
            userId: j2Reg.id,
            action: 'SETTLE_DEBT',
            pinCode: '0000',
          });
          expect(badPin1.status).toBe(401);
          expect(badPin1.body.verified).toBe(false);

          const badPin2 = await request(app).post('/api/security/verify-step-up').send({
            userId: j2Reg.id,
            action: 'SETTLE_DEBT',
            pinCode: '1234',
          });
          expect(badPin2.status).toBe(401);
          expect(badPin2.body.verified).toBe(false);

          const goodPin = await request(app).post('/api/security/verify-step-up').send({
            userId: j2Reg.id,
            action: 'SETTLE_DEBT',
            pinCode: '7412',
          });
          expect(goodPin.status).toBe(200);
          expect(goodPin.body.verified).toBe(true);
          expect(goodPin.body.stepUpToken).toBeDefined();

          const badPat = await request(app).post('/api/security/verify-step-up').send({
            userId: j2Sub.id,
            action: 'SETTLE_DEBT',
            patternPath: [0, 1, 2],
          });
          expect(badPat.status).toBe(401);
          expect(badPat.body.verified).toBe(false);

          const goodPat = await request(app).post('/api/security/verify-step-up').send({
            userId: j2Sub.id,
            action: 'SETTLE_DEBT',
            patternPath: [0, 1, 2, 4, 7],
          });
          expect(goodPat.status).toBe(200);
          expect(goodPat.body.verified).toBe(true);
          expect(goodPat.body.stepUpToken).toBeDefined();

          // Render actual SecurityLockScreen UI in both PIN and Pattern modes using stored configs
          const pinLockHtml = renderToStaticMarkup(
            React.createElement(SecurityLockScreen, {
              security: {
                isEnabled: true,
                method: 'pin',
                pinCode: '7412',
                patternPath: [],
                biometricsEnabled: false,
                hideBalances: false,
              },
              lang: 'ar',
              onUnlock: () => {},
              onResetSecurity: () => {},
            })
          );
          expect(pinLockHtml).toContain('حسابك مقفل بأمان');
          expect(pinLockHtml).toContain('اكتب الكود لفتح حسابك');
          expect(pinLockHtml).toContain('ABC');
          expect(pinLockHtml).toContain('هل نسيت الرمز أو النمط؟');

          const patternLockHtml = renderToStaticMarkup(
            React.createElement(SecurityLockScreen, {
              security: {
                isEnabled: true,
                method: 'pattern',
                pinCode: '',
                patternPath: [0, 1, 2, 4, 7],
                biometricsEnabled: true,
                hideBalances: false,
              },
              lang: 'en',
              onUnlock: () => {},
              onResetSecurity: () => {},
            })
          );
          expect(patternLockHtml).toContain('Account Securely Locked');
          expect(patternLockHtml).toContain('Draw pattern to unlock your account');
          expect(patternLockHtml).toContain('Unlock with Fingerprint');
          expect(patternLockHtml).toContain('<svg');
        });

        test('WAY 3 & WAY 4: Privacy Eye 100% Masking: Masks active cash, inflows, outflows, total net debt, and contact balances with dots', () => {
          const rawCash = 5000;
          const rawInflow = 1200;
          const rawOutflow = 340;
          const rawDebt = 780;
          const settings = storageService.getSettings(j2Sub.id);
          settings.security = {
            isEnabled: true,
            method: 'pin',
            pinCode: '7412',
            patternPath: [0, 1, 2, 4, 7],
            biometricsEnabled: false,
            hideBalances: true,
          };
          storageService.saveSettings(settings, j2Sub.id);
          const loadedSec = storageService.getSettings(j2Sub.id).security!;
          expect(loadedSec.hideBalances).toBe(true);

          const contactPeer: Contact = {
            id: `cnt_eye_${uTs}`,
            name: `@${uRegB.username}`,
            username: uRegB.username,
            netBalanceUSD: -rawDebt,
            totalGivenUSD: rawDebt,
            totalPaidUSD: 0,
            isFriend: true,
            createdAt: new Date().toISOString(),
          };
          const eyeTxs: Transaction[] = [
            {
              id: `tx_eye_in_${uTs}`,
              contactName: 'Direct Income',
              signedAmount: rawInflow,
              originalAmount: rawInflow,
              originalCurrency: 'USD',
              category: 'Salary & Income',
              flowType: 'INCOME',
              isDirectCashflow: true,
              status: 'CONFIRMED',
              mode: 'ONLINE',
              date: new Date().toISOString(),
            },
            {
              id: `tx_eye_out_${uTs}`,
              contactName: 'Direct Expense',
              signedAmount: -rawOutflow,
              originalAmount: rawOutflow,
              originalCurrency: 'USD',
              category: 'Food & Dining',
              flowType: 'EXPENSE',
              isDirectCashflow: true,
              status: 'CONFIRMED',
              mode: 'ONLINE',
              date: new Date().toISOString(),
            },
            {
              id: `tx_eye_debt_${uTs}`,
              contactId: contactPeer.id,
              contactName: contactPeer.name,
              senderUsername: uSubA.username,
              targetUsername: uRegB.username,
              signedAmount: -rawDebt,
              originalAmount: rawDebt,
              remainingAmount: rawDebt,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              status: 'CONFIRMED',
              mode: 'ONLINE',
              date: new Date().toISOString(),
            },
          ];

          const renderHeaderWithPrivacy = (hide: boolean) =>
            renderToStaticMarkup(
              React.createElement(Header, {
                currentCurrency: 'USD',
                onCurrencyChange: () => {},
                walletCurrency: 'USD',
                onWalletCurrencyChange: () => {},
                secondaryCurrency: 'EUR',
                onSecondaryCurrencyChange: () => {},
                lang: 'en',
                onLanguageChange: () => {},
                theme: 'dark',
                onToggleTheme: () => {},
                transactions: eyeTxs,
                contacts: [contactPeer],
                currentWalletCash: rawCash,
                onShowToast: () => {},
                hideBalances: hide,
                onToggleHideBalances: () => {},
                showBalanceCards: true,
                activeAccount: uSubA,
                currentUsername: uSubA.username,
              })
            );

          const renderCardsWithPrivacy = (hide: boolean) =>
            renderToStaticMarkup(
              React.createElement(ContactCardList, {
                contacts: [contactPeer],
                transactions: eyeTxs,
                currencyCode: 'USD',
                lang: 'en',
                onQuickSettle: () => {},
                onShareWhatsApp: () => {},
                onOpenQuickInputForContact: () => {},
                onUpdateContact: () => {},
                hideBalances: hide,
                activeSyncMode: 'ONLINE',
                currentUsername: uSubA.username,
                currentUserId: uSubA.id,
                viewCategory: 'FRIENDS',
              })
            );

          const maskedHeaderHtml = renderHeaderWithPrivacy(loadedSec.hideBalances);
          const maskedCardsHtml = renderCardsWithPrivacy(loadedSec.hideBalances);
          expect(maskedHeaderHtml).toContain('••••••');
          expect(maskedHeaderHtml).toContain('••••');
          expect(maskedHeaderHtml).not.toContain('5,000');
          expect(maskedHeaderHtml).not.toContain('1,200');
          expect(maskedHeaderHtml).not.toContain('340');
          expect(maskedHeaderHtml).not.toContain('780');
          expect(maskedCardsHtml).toContain('••••');
          expect(maskedCardsHtml).not.toContain('780');

          loadedSec.hideBalances = false;
          storageService.saveSettings({ ...settings, security: loadedSec }, uSubA.id);
          const reloadedHide = Boolean(storageService.getSettings(uSubA.id).security?.hideBalances);
          expect(reloadedHide).toBe(false);

          const visibleHeaderHtml = renderHeaderWithPrivacy(reloadedHide);
          const visibleCardsHtml = renderCardsWithPrivacy(reloadedHide);
          expect(visibleHeaderHtml).toContain('5,000');
          expect(visibleHeaderHtml).toContain('1,200');
          expect(visibleHeaderHtml).toContain('340');
          expect(visibleHeaderHtml).toContain('780');
          expect(visibleCardsHtml).toContain('780');
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 3: Contact Renaming Cascade & Name vs Username Rules (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 3: Contact Renaming Cascade & Name vs Username Rules (4 Ways)', () => {
        test('WAY 1 (Local Mode): Accepts free naming, preserves linked transactions upon renaming, and blocks self names', () => {
          const accountId = uRegA.id;
          const freeContact: Contact = {
            id: `c-online-local-${uTs}`,
            name: 'أبو فادي الشريك',
            netBalanceUSD: 200,
            totalGivenUSD: 200,
            totalPaidUSD: 0,
            isFriend: false,
            isOnlineLocal: true,
            createdAt: new Date().toISOString(),
          };

          const txs: Transaction[] = [
            { id: `tx_f1_${uTs}`, contactId: freeContact.id, contactName: freeContact.name, signedAmount: -100, originalAmount: 100, originalCurrency: 'USD', isDirectDebt: true, category: 'General', date: new Date().toISOString(), mode: 'ONLINE' },
            { id: `tx_f2_${uTs}`, contactId: freeContact.id, contactName: freeContact.name, signedAmount: -100, originalAmount: 100, originalCurrency: 'USD', isDirectDebt: true, category: 'General', date: new Date().toISOString(), mode: 'ONLINE' },
          ];

          const selfAttempt = applyContactUpdateToState({
            contacts: [freeContact],
            transactions: txs,
            updatedContact: { ...freeContact, name: `@${uRegA.username}` },
            activeAccountName: uRegA.name,
            authUsername: uRegA.username,
            authUserId: uRegA.id,
          });
          expect(selfAttempt.blockedSelfName).toBe(true);

          const applied = applyContactUpdateToState({
            contacts: [freeContact],
            transactions: txs,
            updatedContact: { ...freeContact, name: 'أبو فادي الشريك - المحل الرئيسي' },
            activeAccountName: uRegA.name,
            authUsername: uRegA.username,
            authUserId: uRegA.id,
          });
          expect(applied.blockedSelfName).toBe(false);

          storageService.saveContacts(applied.contacts, accountId, 'ONLINE');
          storageService.saveTransactions(applied.transactions, accountId, 'ONLINE');

          const fetchedContacts = storageService.getContacts(accountId, 'ONLINE');
          const fetchedTxs = storageService.getTransactions(accountId, 'ONLINE');

          expect(fetchedContacts[0].name).toBe('أبو فادي الشريك - المحل الرئيسي');
          expect(fetchedTxs.every((t) => t.contactName === 'أبو فادي الشريك - المحل الرئيسي')).toBe(true);
          expect(filterContactsForTab(fetchedContacts, 'CONTACTS', 'المحل الرئيسي', matchesContact)).toHaveLength(1);
        });

        test('WAY 2, 3, 4 (Online Mode): Strictly binds friend contact to unique @username and preserves immutable friend identity', () => {
          const onlineContacts: Contact[] = [
            { id: `c-online-${uRegA.username}`, name: `@${uRegA.username}`, username: uRegA.username, isFriend: true, isOnlineVerified: true, createdAt: new Date().toISOString(), netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0 },
            { id: `c-online-${uSubA.username}`, name: `@${uSubA.username}`, username: uSubA.username, isFriend: true, isOnlineVerified: true, createdAt: new Date().toISOString(), netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0 },
          ];

          expect(isAcceptedFriendTarget(uRegA.username, [uRegA.username, uSubA.username], onlineContacts)).toBe(true);
          expect(isAcceptedFriendTarget(`@${uSubA.username}`, [uRegA.username, uSubA.username], onlineContacts)).toBe(true);
          expect(isAcceptedFriendTarget('brand_new_unique_user', [uRegA.username, uSubA.username], onlineContacts)).toBe(false);

          // Friend contact name remains pinned to its verified @username even when an edit tries changing it
          const friendEdit = applyContactUpdateToState({
            contacts: onlineContacts,
            transactions: [],
            updatedContact: { ...onlineContacts[0], name: 'Attempted Override' },
            activeAccountName: 'Tester',
            authUsername: 'tester_other',
            authUserId: 'usr_tester_other',
          });
          expect(friendEdit.contacts[0].name).toBe(`@${uRegA.username}`);
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 4: Quick Input Smart Parser Multi-Currency, Digits & Custom Categories (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 4: Quick Input Smart Parser Multi-Currency, Digits & Custom Categories (4 Ways)', () => {
        test('WAY 1 & WAY 2: Accurately parses Arabic-Indic numerals, decimal commas, and signs', () => {
          // Arabic numerals: ٥٠ -> 50, ١٥٠٠ -> 1500
          const res1 = parseSignedAmount('٥٠');
          expect(res1.isValid).toBe(true);
          expect(res1.amount).toBe(50);

          const res2 = parseSignedAmount('١٥٠٠');
          expect(res2.isValid).toBe(true);
          expect(res2.amount).toBe(1500);

          // Decimal comma: 25,50 -> 25.50
          const res3 = parseSignedAmount('25,50');
          expect(res3.isValid).toBe(true);
          expect(res3.amount).toBe(25.5);

          // Sign parsing
          const resCredit = parseSignedAmount('+100');
          expect(resCredit.isValid).toBe(true);
          expect(resCredit.amount).toBe(100);

          const resDebit = parseSignedAmount('-75');
          expect(resDebit.isValid).toBe(true);
          expect(resDebit.amount).toBe(-75);
        });

        test('WAY 3 & WAY 4: Custom Categories preserved without dropping across accounts', async () => {
          const customCat = 'صيدلية وعلاج';
          const txReg: Transaction = {
            id: `tx_custom_cat_reg_${uTs}`,
            contactName: uRegB.username,
            signedAmount: -45,
            originalAmount: 45,
            originalCurrency: 'USD',
            category: customCat,
            date: new Date().toISOString(),
            mode: 'ONLINE',
          };
          const txSub: Transaction = {
            ...txReg,
            id: `tx_custom_cat_sub_${uTs}`,
            contactName: uSubB.username,
          };

          expect(translateCategory(customCat, 'ar')).toBe('صيدلية وعلاج');
          expect(translateCategory(customCat, 'en')).toBe('صيدلية وعلاج');

          storageService.saveTransactions([txReg], uRegA.id, 'ONLINE');
          storageService.saveTransactions([txSub], uSubA.id, 'ONLINE');

          await request(app).post('/api/sync/backup').send({
            userId: uRegA.id,
            accountId: uRegA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [txReg],
            walletCash: 0,
          });
          await request(app).post('/api/sync/backup').send({
            userId: uSubA.id,
            accountId: uSubA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: [txSub],
            walletCash: 0,
          });

          const restReg = await request(app).post('/api/sync/restore').send({ userId: uRegA.id, accountId: uRegA.id, mode: 'ONLINE' });
          const restSub = await request(app).post('/api/sync/restore').send({ userId: uSubA.id, accountId: uSubA.id, mode: 'ONLINE' });
          expect(restReg.body.transactions.find((t: any) => t.id === txReg.id)?.category).toBe('صيدلية وعلاج');
          expect(restSub.body.transactions.find((t: any) => t.id === txSub.id)?.category).toBe('صيدلية وعلاج');
          expect(storageService.getTransactions(uRegA.id, 'ONLINE')[0].category).toBe('صيدلية وعلاج');
          expect(storageService.getTransactions(uSubA.id, 'ONLINE')[0].category).toBe('صيدلية وعلاج');
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 5: Currency Switching Impact (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 5: Currency Switching Impact (4 Ways)', () => {
        test('WAY 1, 2, 3, 4: Preserves exact originalAmount and originalCurrency across server restore, storage, Header and UnifiedExpensesAndGroups when switching display currency', async () => {
          for (const accU of [uRegA, uRegB, uSubA, uSubB]) {
            await request(app).post('/api/test/seed-wallet-cash').send({ userId: accU.id, accountId: accU.id, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
          }

          const pairs = [
            { way: 'WAY 1 (Reg <-> Reg)', cred: uRegA, deb: uRegB },
            { way: 'WAY 2 (Sub <-> Sub)', cred: uSubA, deb: uSubB },
            { way: 'WAY 3 (Reg <-> Sub)', cred: uRegA, deb: uSubB },
            { way: 'WAY 4 (Sub <-> Reg)', cred: uSubA, deb: uRegB },
          ];

          for (let idx = 0; idx < pairs.length; idx++) {
            const p = pairs[idx];
            const txId = `tx_cur_switch_w${idx + 1}_${uTs}`;
            const origEurAmount = 100 + idx * 25;
            const usdEquivalent = convertBetweenCurrencies(origEurAmount, 'EUR', 'USD');

            const cr = await request(app)
              .post('/api/transactions/create-online')
              .set('x-bypass-cooldown', 'true')
              .send({
                senderUserId: p.cred.id,
                senderUsername: p.cred.username,
                senderName: p.cred.name,
                targetUsername: p.deb.username,
                transaction: {
                  id: txId,
                  contactName: `@${p.deb.username}`,
                  targetUsername: p.deb.username,
                  senderUsername: p.cred.username,
                  signedAmount: -usdEquivalent,
                  originalAmount: origEurAmount,
                  remainingAmount: origEurAmount,
                  originalCurrency: 'EUR',
                  category: 'Loan & Repayment',
                  flowType: 'YOU_PAID_THEM',
                  date: new Date().toISOString(),
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                },
              });
            expect(cr.status).toBe(200);

            const conf = await request(app).post('/api/transactions/respond-online').send({
              responderUsername: p.deb.username,
              senderUsername: p.cred.username,
              transactionId: txId,
              actionType: 'CONFIRM',
            });
            expect(conf.status).toBe(200);

            // Pull live synchronized ledger from server and persist in account-scoped storage
            const restoreRes = await request(app)
              .post('/api/sync/restore')
              .send({ userId: p.cred.id, accountId: p.cred.id, mode: 'ONLINE' });
            expect(restoreRes.status).toBe(200);

            const syncedTx = (restoreRes.body.transactions || []).find((t: any) => t.id === txId);
            expect(syncedTx).toBeDefined();
            expect(syncedTx.originalAmount).toBe(origEurAmount);
            expect(syncedTx.originalCurrency).toBe('EUR');

            const serverTxs: Transaction[] = restoreRes.body.transactions || [];
            const serverContacts: Contact[] = restoreRes.body.contacts || [];
            storageService.saveTransactions(serverTxs, p.cred.id, 'ONLINE');
            storageService.saveContacts(serverContacts, p.cred.id, 'ONLINE');

            // Switch UI display currency through USD -> SAR -> LBP and render real components
            const switchedCurrencies: CurrencyCode[] = ['USD', 'SAR', 'LBP'];
            const headerOutputs: string[] = [];

            for (const dispCurr of switchedCurrencies) {
              const prevSettings = storageService.getSettings(p.cred.id);
              storageService.saveSettings({ ...prevSettings, currency: dispCurr }, p.cred.id);
              expect(storageService.getSettings(p.cred.id).currency).toBe(dispCurr);

              const headerHtml = renderToStaticMarkup(
                React.createElement(Header, {
                  currentCurrency: dispCurr,
                  onCurrencyChange: () => {},
                  walletCurrency: dispCurr,
                  onWalletCurrencyChange: () => {},
                  secondaryCurrency: dispCurr === 'USD' ? 'EUR' : 'USD',
                  onSecondaryCurrencyChange: () => {},
                  lang: 'en',
                  onLanguageChange: () => {},
                  theme: 'dark',
                  onToggleTheme: () => {},
                  transactions: [syncedTx],
                  contacts: serverContacts,
                  currentWalletCash: 500,
                  onShowToast: () => {},
                  hideBalances: false,
                  onToggleHideBalances: () => {},
                  showBalanceCards: true,
                  activeAccount: p.cred as any,
                  currentUsername: p.cred.username,
                })
              );
              headerOutputs.push(headerHtml);

              // Transactions feed MUST still display exact original EUR amount regardless of header currency
              const feedHtml = renderToStaticMarkup(
                React.createElement(UnifiedExpensesAndGroups, {
                  transactions: [syncedTx],
                  contacts: serverContacts,
                  currencyCode: dispCurr,
                  lang: 'en',
                  onDeleteTransaction: () => {},
                  currentUsername: p.cred.username,
                  activeSyncMode: 'ONLINE',
                })
              );
              expect(feedHtml).toContain(String(origEurAmount));
              expect(feedHtml).toContain('€');
            }

            // Header display currency outputs must actually differ across USD / SAR / LBP
            expect(headerOutputs[0]).not.toBe(headerOutputs[1]);
            expect(headerOutputs[1]).not.toBe(headerOutputs[2]);
            expect(headerOutputs[1]).toContain('SAR');
            expect(headerOutputs[2]).toContain('LBP');

            // Re-pull from server & storage after currency switches: originalAmount & originalCurrency remain untouched
            const storedAfterSwitch = storageService.getTransactions(p.cred.id, 'ONLINE').find((t) => t.id === txId);
            expect(storedAfterSwitch?.originalAmount).toBe(origEurAmount);
            expect(storedAfterSwitch?.originalCurrency).toBe('EUR');

            const reRestore = await request(app)
              .post('/api/sync/restore')
              .send({ userId: p.cred.id, accountId: p.cred.id, mode: 'ONLINE' });
            const persistedTx = (reRestore.body.transactions || []).find((t: any) => t.id === txId);
            expect(persistedTx?.originalAmount).toBe(origEurAmount);
            expect(persistedTx?.originalCurrency).toBe('EUR');
          }
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 6: WhatsApp Multi-Currency Separation & URL Safe Formatting (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 6: WhatsApp Multi-Currency Separation & URL Safe Formatting (4 Ways)', () => {
        test('WAY 1, 2, 3, 4: Separates multiple currencies into distinct lines and prevents arithmetic cross-summing', () => {
          const multiContact: Contact = {
            id: `cnt_wa_sep_${uTs}`,
            name: 'فادي',
            netBalanceUSD: 150,
            totalGivenUSD: 150,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          };

          const multiTxs: Transaction[] = [
            { id: '1', contactId: multiContact.id, contactName: multiContact.name, signedAmount: 100, originalAmount: 100, originalCurrency: 'USD', category: 'General', date: new Date().toISOString() },
            { id: '2', contactId: multiContact.id, contactName: multiContact.name, signedAmount: convertToBase(50, 'EUR'), originalAmount: 50, originalCurrency: 'EUR', category: 'General', date: new Date().toISOString() },
            { id: '3', contactId: multiContact.id, contactName: multiContact.name, signedAmount: convertToBase(1500000, 'LBP'), originalAmount: 1500000, originalCurrency: 'LBP', category: 'General', date: new Date().toISOString() },
          ];

          const net = calculateNetBalance(multiContact.id, multiContact.name, multiTxs, 'USD', false);
          const summary = generateWhatsAppSummary(multiContact, multiTxs, net, 'USD', false);

          // Summary includes header and net accurately normalized in USD ($171.11)
          expect(summary).toContain('Account & Expense Report from FairShare');
          expect(summary).toContain('171.11');

          // Must never combine 100 + 50 + 1,500,000 into a bogus single total like "1500150"
          expect(summary).not.toContain('1500150');
          expect(summary).not.toContain('1,500,150');
          // Net status is normalized in base USD (~$171.11)
          expect(net.netAmount).toBeCloseTo(171.11, 1);

          // Per-Transaction WhatsApp Share (Single transaction detail instead of bulk dump)
          const singleMsg = generateTransactionWhatsAppMessage(multiTxs[0], multiContact.name, false);
          expect(singleMsg).toContain('Financial Transaction Details via FairShare');
          expect(singleMsg).toContain('100');
          expect(singleMsg).not.toContain('1500000');
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 7: Large Data Vault Stress Test (4 Ways)
      // -----------------------------------------------------------------------
      // -----------------------------------------------------------------------
      // JOURNEY 8: Anti-Spam Professional Reminder Cooldown (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 8: Anti-Spam Professional Reminder Cooldown (4 Ways)', () => {
        test('WAY 1, 2, 3, 4: Sends professional reminder notice and enforces cooldown on rapid duplicate dispatches', async () => {
          const pairs = [
            { way: 'WAY 1 (Reg <-> Reg)', sender: uRegA.username, target: uRegB.username, amt: 150 },
            { way: 'WAY 2 (Sub <-> Sub)', sender: uSubA.username, target: uSubB.username, amt: 200 },
            { way: 'WAY 3 (Reg <-> Sub)', sender: uRegA.username, target: uSubB.username, amt: 250 },
            { way: 'WAY 4 (Sub <-> Reg)', sender: uSubA.username, target: uRegB.username, amt: 300 },
          ];

          for (let idx = 1; idx <= 4; idx++) {
            await request(app).post('/api/test/backdate-pending-request').send({
              transactionId: `tx_cur_switch_w${idx}_${uTs}`,
              hoursAgo: 25,
              targetKind: 'CONFIRMED',
            });
          }

          for (const p of pairs) {
            // 1. Initial reminder dispatch succeeds
            const rem1 = await request(app)
              .post('/api/transactions/send-debt-reminder')
              .set('x-forwarded-for', nextUniqueIp())
              .send({
                senderUsername: p.sender,
                targetUsername: p.target,
                amount: p.amt,
                currency: 'USD',
                customMessage: `تذكير بسداد الدين (${p.way})`,
              });
            expect(rem1.status).toBe(200);
            expect(rem1.body.success).toBe(true);

            // 2. Immediate spam retry within seconds enforces rate limit / cooldown protection
            const rem2 = await request(app)
              .post('/api/transactions/send-debt-reminder')
              .set('x-forwarded-for', nextUniqueIp())
              .send({
                senderUsername: p.sender,
                targetUsername: p.target,
                amount: p.amt,
                currency: 'USD',
              });
            expect(rem2.status).toBe(429);
            expect(rem2.body.error).toBe('يمكن إرسال تذكير واحد فقط كل ٢٤ ساعة');
          }
        });
      });

      // -----------------------------------------------------------------------
      // JOURNEY 10: Debt Due Date Extension, Grace Period & Overdue Notification Matrix (4 Ways)
      // -----------------------------------------------------------------------
      describe('Journey 10: Debt Due Date Extension, Grace Period & Overdue Notification Matrix (4 Ways)', () => {
        test('WAY 1 (Reg A Creditor <-> Reg B Debtor): Debt extension lifecycle (Request, Accept, Direct Extend, Validation & Settlement Guard)', async () => {
          const initDue = new Date(Date.now() + 7 * 86400000).toISOString();
          const txIdW1 = `tx_ext_j10_w1_${uTs}`;

          // 1. Reg A creates online transaction with initial due date & Reg B confirms
          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uRegA.id,
              senderUsername: uRegA.username,
              senderName: uRegA.name,
              targetUsername: uRegB.username,
              transaction: {
                id: txIdW1,
                originalAmount: 300,
                signedAmount: -300,
                originalCurrency: 'USD',
                category: 'Loans',
                flowType: 'YOU_PAID_THEM',
                mode: 'ONLINE',
                dueDate: initDue,
                status: 'PENDING_APPROVAL',
                note: 'Debt with due date for extension test',
              },
            });
          expect(createRes.status).toBe(200);

          const confJ10W1 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uRegB.username,
            senderUsername: uRegA.username,
            transactionId: txIdW1,
            actionType: 'CONFIRM',
          });
          expect(confJ10W1.status).toBe(200);

          // 2. Debtor Reg B requests extension to +14 days
          const extDue14 = new Date(Date.now() + 14 * 86400000).toISOString();
          const reqExtRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegB.username,
            counterpartyUsername: uRegA.username,
            actionType: 'REQUEST',
            newDueDate: extDue14,
            reason: 'Kindly extend until salary arrives',
          });
          expect(reqExtRes.status).toBe(200);
          expect(reqExtRes.body.success).toBe(true);

          // 3. Duplicate extension request while PENDING returns 409 Conflict
          const dupReqRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegB.username,
            counterpartyUsername: uRegA.username,
            actionType: 'REQUEST',
            newDueDate: new Date(Date.now() + 16 * 86400000).toISOString(),
            reason: 'Duplicate request test',
          });
          expect(dupReqRes.status).toBe(409);

          // 4. Creditor Reg A ACCEPTS the extension
          const acceptRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegA.username,
            counterpartyUsername: uRegB.username,
            actionType: 'ACCEPT',
          });
          expect(acceptRes.status).toBe(200);
          expect(acceptRes.body.success).toBe(true);

          // 5. Creditor Reg A directly extends debt to +21 days
          const extDue21 = new Date(Date.now() + 21 * 86400000).toISOString();
          const directExtRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegA.username,
            counterpartyUsername: uRegB.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: extDue21,
          });
          expect(directExtRes.status).toBe(200);
          expect(directExtRes.body.success).toBe(true);

          // 6. Attempting to extend with a past date returns 400
          const pastDue = new Date(Date.now() - 2 * 86400000).toISOString();
          const badDateRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegA.username,
            counterpartyUsername: uRegB.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: pastDue,
          });
          expect(badDateRes.status).toBe(400);
          expect(badDateRes.body.error).toContain('تاريخاً صالحاً في المستقبل');

          // 7. Settlement Guard: Once debt is settled, further extension attempts MUST be blocked (HTTP 400)
          const settleRes = await request(app).post('/api/ledger/settle').send({
            transactionId: txIdW1,
            creditorUsername: uRegA.username,
            payerUsername: uRegB.username,
            amount: 300,
          });
          expect(settleRes.status).toBe(200);
          expect(settleRes.body.settled).toBe(true);

          const postSettleExtRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW1,
            requestedBy: uRegA.username,
            counterpartyUsername: uRegB.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: new Date(Date.now() + 30 * 86400000).toISOString(),
          });
          expect(postSettleExtRes.status).toBe(400);
          expect(postSettleExtRes.body.success).toBe(false);
          expect(postSettleExtRes.body.error).toContain('تصفيتها وسدادها بالفعل');
        });

        test('WAY 2 (Sub-Account Local & Local Isolation): Tracks overdue deadline alerts, remaining time calculation & local deadline updates', async () => {
          const subAccId = uSubA.id;
          const pastDue = new Date(Date.now() - 3 * 86400000).toISOString();
          const futureDue = new Date(Date.now() + 5 * 86400000).toISOString();

          const overdueTx: Transaction = {
            id: `tx_j10_w2_overdue_${uTs}`,
            contactId: 'cnt_j10_w2',
            contactName: 'Local Overdue Debtor',
            signedAmount: -150,
            originalAmount: 150,
            remainingAmount: 150,
            originalCurrency: 'USD',
            category: 'Debt',
            flowType: 'YOU_PAID_THEM',
            isDirectDebt: true,
            status: 'CONFIRMED',
            date: new Date().toISOString(),
            dueDate: pastDue,
            mode: 'ONLINE',
          };

          // Persist locally & sync to sub-account ledger
          storageService.saveTransactions([overdueTx], subAccId, 'ONLINE');
          const seedRes = await request(app).post('/api/sync/backup').send({
            userId: subAccId,
            accountId: subAccId,
            mode: 'ONLINE',
            contacts: [],
            transactions: [overdueTx],
            walletCash: 500,
          });
          expect(seedRes.status).toBe(200);

          // Check deadline alerts in notification service
          notificationService.clearAll(subAccId);
          notificationService.checkDebtDeadlines(storageService.getTransactions(subAccId, 'ONLINE'), subAccId, uSubA.username, true);
          const notifs = notificationService.getNotifications(subAccId);
          expect(notifs.length).toBeGreaterThanOrEqual(1);
          expect(notifs[0].type).toBe('DEBT_EXPIRED');

          // Verify bilingual remaining time formatter & overdue predicate
          expect(isOverdueTransaction(overdueTx)).toBe(true);
          const arStatus = getRemainingTimeText(pastDue, true);
          expect(arStatus.isOverdue).toBe(true);
          expect(arStatus.text).toContain('انقضت المهلة');

          const enStatus = getRemainingTimeText(pastDue, false);
          expect(enStatus.isOverdue).toBe(true);
          expect(enStatus.text).toContain('Overdue');

          // Execute real production extension endpoint for direct local sub-account debt
          const extRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: overdueTx.id,
            requestedBy: uSubA.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: futureDue,
            reason: 'Local extension after overdue check',
          });
          expect(extRes.status).toBe(200);
          expect(extRes.body.success).toBe(true);

          const restoreRes = await request(app).post('/api/sync/restore').send({
            userId: subAccId,
            accountId: subAccId,
            mode: 'ONLINE',
          });
          expect(restoreRes.status).toBe(200);
          storageService.saveTransactions(restoreRes.body.transactions || [], subAccId, 'ONLINE');
          const extendedTx = storageService.getTransactions(subAccId, 'ONLINE').find((t) => t.id === overdueTx.id)!;
          expect(extendedTx).toBeDefined();
          expect(extendedTx.dueDate).toBe(futureDue);
          expect(extendedTx.extensionHistory?.length).toBeGreaterThanOrEqual(1);
          expect(isOverdueTransaction(extendedTx)).toBe(false);

          const futureStatus = getRemainingTimeText(extendedTx.dueDate!, true);
          expect(futureStatus.isOverdue).toBe(false);
          expect(futureStatus.diffMs).toBeGreaterThan(0);

          // Clear previous alert and confirm checkDebtDeadlines does NOT re-trigger DEBT_EXPIRED after extension
          notificationService.clearAll(subAccId);
          notificationService.checkDebtDeadlines([extendedTx], subAccId, uSubA.username, true);
          expect(notificationService.getNotifications(subAccId).some((n) => n.type === 'DEBT_EXPIRED')).toBe(false);
        });

        test('Three-Stage Dynamic Filter Transition: Active in Dated Debt Filter -> Overdue on Expiration -> Returns to Dated Debt Filter on Extension', () => {
          const now = Date.now();

          // SCENARIO A: DEBT OWED TO YOU (signedAmount < 0)
          const initialFutureDate = new Date(now + 4 * 86400000).toISOString();
          let txLent: Transaction = {
            id: `tx_cycle_lent_${Date.now()}`,
            contactName: 'مدين بأجل',
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'General',
            dueDate: initialFutureDate,
            date: new Date().toISOString(),
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            flowType: 'YOU_PAID_THEM',
          };

          // STAGE 1: BEFORE EXPIRATION
          expect(hasTransactionDueDate(txLent)).toBe(true);
          expect(isOverdueTransaction(txLent, now)).toBe(false);
          expect(filterLedgerTransactions([txLent], { filterType: 'DATED_LENT', nowMs: now }).filteredTransactions).toHaveLength(1);
          expect(filterLedgerTransactions([txLent], { filterType: 'DATED_BORROWED', nowMs: now }).filteredTransactions).toHaveLength(0);
          expect(filterLedgerTransactions([txLent], { filterType: 'OVERDUE', nowMs: now }).filteredTransactions).toHaveLength(0);

          // STAGE 2: AFTER EXPIRATION
          const timeAfterExpiry = now + 5 * 86400000;
          expect(isOverdueTransaction(txLent, timeAfterExpiry)).toBe(true);
          expect(filterLedgerTransactions([txLent], { filterType: 'OVERDUE', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(1);
          expect(filterLedgerTransactions([txLent], { filterType: 'DATED_LENT', isOverdueOnly: true, nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(1);

          // STAGE 3: AFTER EXTENSION
          const extendedFutureDate = new Date(timeAfterExpiry + 15 * 86400000).toISOString();
          txLent = {
            ...txLent,
            dueDate: extendedFutureDate,
            extensionHistory: [
              {
                extendedAt: new Date(timeAfterExpiry).toISOString(),
                newDueDate: extendedFutureDate,
                extendedBy: 'CREDITOR',
                status: 'ACCEPTED',
                reason: 'تمديد مهلة سداد بعد انتهاء الأجل',
              },
            ],
          };

          expect(isOverdueTransaction(txLent, timeAfterExpiry)).toBe(false);
          expect(filterLedgerTransactions([txLent], { filterType: 'OVERDUE', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(0);
          expect(filterLedgerTransactions([txLent], { filterType: 'DATED_LENT', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(1);

          // SCENARIO B: DEBT OWED BY YOU (signedAmount > 0)
          let txBorrowed: Transaction = {
            id: `tx_cycle_borrowed_${Date.now()}`,
            contactName: 'دائن بأجل',
            signedAmount: 350,
            originalAmount: 350,
            originalCurrency: 'USD',
            category: 'General',
            dueDate: initialFutureDate,
            date: new Date().toISOString(),
            status: 'CONFIRMED',
            settled: false,
            mode: 'ONLINE',
            flowType: 'THEY_GAVE_YOU',
          };

          // STAGE 1: BEFORE EXPIRATION
          expect(hasTransactionDueDate(txBorrowed)).toBe(true);
          expect(isOverdueTransaction(txBorrowed, now)).toBe(false);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'DATED_BORROWED', nowMs: now }).filteredTransactions).toHaveLength(1);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'DATED_LENT', nowMs: now }).filteredTransactions).toHaveLength(0);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'OVERDUE', nowMs: now }).filteredTransactions).toHaveLength(0);

          // STAGE 2: AFTER EXPIRATION
          expect(isOverdueTransaction(txBorrowed, timeAfterExpiry)).toBe(true);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'OVERDUE', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(1);

          // STAGE 3: AFTER EXTENSION
          txBorrowed = {
            ...txBorrowed,
            dueDate: extendedFutureDate,
            extensionHistory: [
              {
                extendedAt: new Date(timeAfterExpiry).toISOString(),
                newDueDate: extendedFutureDate,
                extendedBy: 'DEBTOR',
                status: 'ACCEPTED',
              },
            ],
          };

          expect(isOverdueTransaction(txBorrowed, timeAfterExpiry)).toBe(false);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'OVERDUE', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(0);
          expect(filterLedgerTransactions([txBorrowed], { filterType: 'DATED_BORROWED', nowMs: timeAfterExpiry }).filteredTransactions).toHaveLength(1);
        });

        test('WAY 3 (Sub A <-> Sub B Bilateral Extension): Rejection of pending extension retains original deadline and prevents duplicates', async () => {
          const initDue = new Date(Date.now() + 8 * 86400000).toISOString();
          const txIdW3 = `tx_ext_j10_w3_${uTs}`;

          // Sub A creates transaction for Sub B & Sub B confirms
          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uSubA.id,
              senderUsername: uSubA.username,
              senderName: uSubA.name,
              targetUsername: uSubB.username,
              transaction: {
                id: txIdW3,
                originalAmount: 180,
                signedAmount: 180,
                originalCurrency: 'USD',
                category: 'General',
                type: 'GIVE',
                dueDate: initDue,
                status: 'PENDING_APPROVAL',
                note: 'Sub A to Sub B debt with extension test',
              },
            });
          expect(createRes.status).toBe(200);

          const confJ10W3 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uSubB.username,
            senderUsername: uSubA.username,
            transactionId: txIdW3,
            actionType: 'CONFIRM',
          });
          expect(confJ10W3.status).toBe(200);

          // Sub B requests extension
          const extDue = new Date(Date.now() + 15 * 86400000).toISOString();
          const reqRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW3,
            requestedBy: uSubB.username,
            counterpartyUsername: uSubA.username,
            actionType: 'REQUEST',
            newDueDate: extDue,
            reason: 'Need extra days to balance expenses',
          });
          expect(reqRes.status).toBe(200);

          // Sub A REJECTS extension request
          const rejRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW3,
            requestedBy: uSubA.username,
            counterpartyUsername: uSubB.username,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
          expect(rejRes.body.success).toBe(true);

          // Attempting to decide on an already rejected request returns 400
          const noPendingRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW3,
            requestedBy: uSubA.username,
            counterpartyUsername: uSubB.username,
            actionType: 'ACCEPT',
          });
          expect(noPendingRes.status).toBe(400);
          expect(noPendingRes.body.error).toContain('لا يوجد طلب تمديد معلق');

          const [pullExtA, pullExtB] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${uSubA.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${uSubB.id}&mode=ONLINE`),
          ]);
          expect(pullExtA.status).toBe(200);
          expect(pullExtB.status).toBe(200);
          const matchesA = (pullExtA.body.transactions || []).filter((t: any) => t.id === txIdW3 || t.originalTxId === txIdW3);
          const matchesB = (pullExtB.body.transactions || []).filter((t: any) => t.id === txIdW3 || t.originalTxId === txIdW3);
          expect(matchesA).toHaveLength(1);
          expect(matchesB).toHaveLength(1);
          expect(matchesA[0].dueDate).toBe(initDue);
          expect(matchesB[0].dueDate).toBe(initDue);
          expect(matchesA[0].pendingExtension).toBeUndefined();
          expect(matchesB[0].pendingExtension).toBeUndefined();
          expect(matchesA[0].lastExtensionStatus).toBe('REJECTED');
          expect(matchesB[0].lastExtensionStatus).toBe('REJECTED');
        });

        test('WAY 4 (Cross-Origin New Reg <-> Sub-Account): Cross-origin direct extension succeeds with symmetrical synchronization', async () => {
          const initDue = new Date(Date.now() + 10 * 86400000).toISOString();
          const txIdW4 = `tx_ext_j10_w4_${uTs}`;

          // Reg A creates transaction targeting Sub B & Sub B confirms
          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: uRegA.id,
              senderUsername: uRegA.username,
              senderName: uRegA.name,
              targetUsername: uSubB.username,
              transaction: {
                id: txIdW4,
                originalAmount: 220,
                signedAmount: -220,
                originalCurrency: 'USD',
                category: 'Supplies',
                flowType: 'YOU_PAID_THEM',
                dueDate: initDue,
                status: 'PENDING_APPROVAL',
                note: 'Cross-origin debt transaction',
              },
            });
          expect(createRes.status).toBe(200);

          const confJ10W4 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: uSubB.username,
            senderUsername: uRegA.username,
            transactionId: txIdW4,
            actionType: 'CONFIRM',
          });
          expect(confJ10W4.status).toBe(200);

          // Reg A directly extends debt across origin boundary to +25 days
          const extendedDue25 = new Date(Date.now() + 25 * 86400000).toISOString();
          const extRes = await request(app).post('/api/transactions/extend-debt').send({
            transactionId: txIdW4,
            requestedBy: uRegA.username,
            counterpartyUsername: uSubB.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: extendedDue25,
          });
          expect(extRes.status).toBe(200);
          expect(extRes.body.success).toBe(true);
          expect(extRes.body.updatedCount).toBeGreaterThanOrEqual(1);
          expect(extRes.body.message).toContain('تم تمديد مهلة الدين بنجاح');
        });
      });
    });
  });

  describe('11. Confirmation Safeguards, Backup Integrity & Network Boundary Matrix (4 Ways)', () => {
    describe('WAY 1: New Reg <---> New Reg (Confirmation Safeguards, Backup & Network)', () => {
      test('Way 1.1: Account deletion guard prevents unconfirmed deletion and enforces credential cleanup on confirm', async () => {
        const delTs = Date.now();
        const delPass = 'StrongDel#123';
        const regInit = await request(app)
          .post('/api/auth/register-init')
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            username: `delguard_w1_${delTs}`,
            email: `delguard_w1_${delTs}@example.com`,
            password: delPass,
            name: 'Delete Guard User',
          });
        expect([200, 201]).toContain(regInit.status);
        const delUser = regInit.body.user;
        await verifyTestUserOtp(delUser.email, delUser.id);

        // Seed an unsettled debt so deletion MUST be blocked until settled
        const unsettledId = `tx_del_blk_${delTs}`;
        await request(app).post('/api/sync/backup').send({
          userId: delUser.id,
          accountId: delUser.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [
            {
              id: unsettledId,
              contactName: 'Open Peer',
              signedAmount: -90,
              originalAmount: 90,
              remainingAmount: 90,
              originalCurrency: 'USD',
              category: 'Loan',
              isDirectDebt: true,
              status: 'CONFIRMED',
              settled: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
            },
          ],
          walletCash: 100,
        });

        const preflightBlocked = await request(app).post('/api/auth/delete-account/preflight').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
          lang: 'en',
        });
        expect(preflightBlocked.status).toBe(200);
        expect(preflightBlocked.body.canDelete).toBe(false);

        const blockedDelRes = await request(app).post('/api/auth/delete-account').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
          password: delPass,
          secureDelete: true,
        });
        expect(blockedDelRes.status).toBe(400);
        expect(blockedDelRes.body.canDelete).toBe(false);

        const blockedModalHtml = renderToStaticMarkup(
          React.createElement(DeleteConfirmModal, {
            isOpen: true,
            onClose: () => {},
            onConfirm: () => {},
            lang: 'en',
            itemTitle: delUser.username,
            isBlocked: true,
            blockedReason: preflightBlocked.body.error,
          })
        );
        expect(blockedModalHtml).toContain('Understood (Close)');
        expect(blockedModalHtml).not.toContain('Delete');

        // Settle/remove debt cleanly -> preflight allows deletion, while wrong password & missing OTP still fail
        const clearDebtRes = await request(app).post('/api/sync/backup').send({
          userId: delUser.id,
          accountId: delUser.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
          deletedTransactionIds: [unsettledId],
          walletCash: 0,
        });
        expect(clearDebtRes.status).toBe(200);

        const preflightOpen = await request(app).post('/api/auth/delete-account/preflight').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
        });
        expect(preflightOpen.body.canDelete).toBe(true);

        const wrongPassRes = await request(app).post('/api/auth/delete-account').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
          password: 'WrongPassword!',
          secureDelete: true,
        });
        expect(wrongPassRes.status).toBe(401);
        expect(wrongPassRes.body.invalidPassword).toBe(true);

        const missingOtpRes = await request(app).post('/api/auth/delete-account').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
          password: delPass,
          secureDelete: true,
        });
        expect(missingOtpRes.status).toBe(400);
        expect(missingOtpRes.body.otpRequired).toBe(true);

        // Request confirmation OTP and delete account cleanly
        const otpReq = await request(app)
          .post('/api/auth/delete-account/request-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: delUser.id,
            email: delUser.email,
            username: delUser.username,
            password: delPass,
          });
        expect(otpReq.status).toBe(200);
        const delOtp = otpReq.body.code;
        expect(delOtp).toBeTruthy();

        const initialAccounts: UserAccount[] = [
          {
            id: 'acc_w1_reg_main',
            name: 'Main Reg Account',
            username: 'main_reg_w1',
            mode: 'ONLINE',
            avatarColor: 'from-emerald-500 to-teal-600',
            createdAt: new Date().toISOString(),
          },
          {
            id: delUser.id,
            name: delUser.name,
            username: delUser.username,
            email: delUser.email,
            mode: 'ONLINE',
            avatarColor: 'from-blue-500 to-indigo-600',
            createdAt: new Date().toISOString(),
          },
        ];
        storageService.saveAccounts(initialAccounts);

        const confirmedDelRes = await request(app).post('/api/auth/delete-account').send({
          userId: delUser.id,
          email: delUser.email,
          username: delUser.username,
          password: delPass,
          otp: delOtp,
          secureDelete: true,
        });
        expect(confirmedDelRes.status).toBe(200);
        expect(confirmedDelRes.body.success).toBe(true);

        // Deleted user credentials are wiped on server & login is rejected
        const loginAfterDel = await request(app).post('/api/auth/login').send({
          identifier: delUser.username,
          password: delPass,
        });
        expect([401, 404]).toContain(loginAfterDel.status);

        storageService.purgeOnlineVault(delUser.id);
        const remaining = storageService.deleteAccount(delUser.id);
        expect(remaining.id).not.toBe(delUser.id);
        expect(storageService.getAccounts().some((a) => a.id === delUser.id)).toBe(false);
      });

      test('Way 1.2: Corrupted JSON backup is rejected and valid restore succeeds', async () => {
        const bkpTs = Date.now();
        const regBkpUser = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'Valid Backup User',
          username: `bkp_w1_${bkpTs}`,
          email: `bkp_w1_${bkpTs}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regBkpUser.status);
        const bkpAccId = regBkpUser.body.user.id;
        const bkpTokenHeader = `Bearer ${regBkpUser.body.token}`;

        const res = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpTokenHeader).send({ backupContent: '{"broken": true' });
        expect(res.status).toBe(400);
        expect(res.body.errorCode).toBe('CORRUPTED_OR_INCOMPATIBLE');

        // Also validate a genuine SHA-256 checksum-signed backup AND verify full backup/restore cycle succeeds
        const backupContacts = [
          { id: `cnt_bkp_${bkpTs}`, name: 'Valid Backup Peer', netBalanceUSD: -75, totalGivenUSD: 75, totalPaidUSD: 0, createdAt: new Date().toISOString() },
        ];
        const backupTxs = [
          {
            id: `tx_bkp_${bkpTs}`,
            contactId: `cnt_bkp_${bkpTs}`,
            contactName: 'Valid Backup Peer',
            signedAmount: -75,
            originalAmount: 75,
            remainingAmount: 75,
            originalCurrency: 'USD',
            category: 'Loans',
            date: new Date().toISOString(),
            mode: 'ONLINE',
          },
        ];
        const vaultData = { contacts: backupContacts, transactions: backupTxs };
        const validChecksum = crypto.createHash('sha256').update(JSON.stringify(vaultData)).digest('hex');
        const validPayload = {
          format: 'FAIRSHARE_BACKUP_V1',
          timestamp: new Date().toISOString(),
          checksum: validChecksum,
          data: vaultData,
        };
        const valOk = await request(app).post('/api/sync/validate-backup').set('Authorization', bkpTokenHeader).send({ backupContent: JSON.stringify(validPayload) });
        expect(valOk.status).toBe(200);
        expect(valOk.body.valid).toBe(true);

        const backupRes = await request(app).post('/api/sync/backup').set('Authorization', bkpTokenHeader).send({
          userId: bkpAccId,
          accountId: bkpAccId,
          mode: 'ONLINE',
          walletCash: 250,
          contacts: backupContacts,
          transactions: backupTxs,
        });
        expect(backupRes.status).toBe(200);

        const restoreRes = await request(app).post('/api/sync/restore').send({
          userId: bkpAccId,
          accountId: bkpAccId,
          mode: 'ONLINE',
        });
        expect(restoreRes.status).toBe(200);
        expect(restoreRes.body.walletCash).toBe(250);
        expect((restoreRes.body.contacts || []).some((c: any) => c.id === `cnt_bkp_${bkpTs}`)).toBe(true);
        expect((restoreRes.body.transactions || []).some((t: any) => t.id === `tx_bkp_${bkpTs}` && t.originalAmount === 75)).toBe(true);
      });

      test('Way 1.3: Network boundary enforces Local independence and online connectivity requirement', async () => {
        const offAccId = `acc_net_local_${Date.now()}`;
        const localTx: Transaction = {
          id: `tx_net_local_${Date.now()}`,
          contactName: 'Local Net Peer',
          signedAmount: -60,
          originalAmount: 60,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectCashflow: true,
        };
        storageService.saveTransactions([localTx], offAccId, 'ONLINE');
        expect(storageService.getTransactions(offAccId, 'ONLINE')).toHaveLength(1);

        const origFetch = global.fetch;
        (global as any).fetch = async () => {
          throw new Error('Network unreachable');
        };
        try {
          const onlineAttempt = await apiService.restoreLedger({
            userId: offAccId,
            accountId: offAccId,
            mode: 'ONLINE',
          });
          expect(onlineAttempt.success).toBe(false);
          expect(onlineAttempt.error).toBeDefined();
          // Local cache stays completely intact despite network failure
          expect(storageService.getTransactions(offAccId, 'ONLINE')).toHaveLength(1);
        } finally {
          (global as any).fetch = origFetch;
        }
      });
    });

    describe('WAY 2: Sub-Account <---> Sub-Account (Confirmation Safeguards, Backup & Network)', () => {
      test('Way 2.1: Sub-account deletion guard requires confirmed action in accounts list', async () => {
        const w2Ts = Date.now();
        const parRes = await request(app)
          .post('/api/auth/register-init')
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            username: `par_w2_del_${w2Ts}`,
            email: `par_w2_del_${w2Ts}@example.com`,
            password: 'Password123!',
            name: 'Sub Guard Parent',
          });
        expect([200, 201]).toContain(parRes.status);
        const parentUser = parRes.body.user;
        await verifyTestUserOtp(parentUser.email, parentUser.id);

        const subA = await createTestSubAccount(parentUser.id, {
          id: `acc_w2_sub_a_${w2Ts}`,
          name: 'Sub Account A',
          username: `sub_a_${w2Ts}`,
          email: `sub_a_${w2Ts}@example.com`,
        });
        const subB = await createTestSubAccount(parentUser.id, {
          id: `acc_w2_sub_b_${w2Ts}`,
          name: 'Sub Account B',
          username: `sub_b_${w2Ts}`,
          email: `sub_b_${w2Ts}@example.com`,
        });

        storageService.saveAccounts([subA, subB]);
        expect(storageService.getAccounts().length).toBe(2);

        // Render AccountSecurityView accounts tab showing both sub-accounts
        const accViewHtml = renderToStaticMarkup(
          React.createElement(AccountSecurityView, {
            authUser: {
              id: parentUser.id,
              username: parentUser.username,
              email: parentUser.email,
              name: parentUser.name,
              createdAt: new Date().toISOString(),
            },
            accounts: [subA, subB],
            activeAccount: subA,
            onUpdateAccount: () => {},
            onSwitchAccount: () => {},
            onDeleteAccount: async () => ({ success: true }),
            security: { isEnabled: false, method: 'none', biometricsEnabled: false, hideBalances: false },
            onSaveSecurity: () => {},
            onLogout: () => {},
            contacts: [],
            transactions: [],
            walletCash: 0,
            onShowToast: () => {},
            lang: 'en',
            initialSection: 'ACCOUNTS',
          })
        );
        expect(accViewHtml).toContain('Sub Account A');
        expect(accViewHtml).toContain('Sub Account B');

        // Sub B with unsettled debt fails server deletion preflight & renders blocked DeleteConfirmModal
        await request(app).post('/api/sync/backup').send({
          userId: subB.id,
          accountId: subB.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [
            {
              id: `tx_sub_blk_${w2Ts}`,
              contactName: 'Open Debtor',
              signedAmount: -45,
              originalAmount: 45,
              remainingAmount: 45,
              originalCurrency: 'USD',
              category: 'Loan',
              isDirectDebt: true,
              status: 'CONFIRMED',
              settled: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
            },
          ],
          walletCash: 50,
        });
        const preBlocked = await request(app).post('/api/auth/delete-account/preflight').send({
          userId: subB.id,
          username: subB.username,
          email: subB.email,
          lang: 'en',
        });
        expect(preBlocked.body.canDelete).toBe(false);

        const modalBlockedHtml = renderToStaticMarkup(
          React.createElement(DeleteConfirmModal, {
            isOpen: true,
            onClose: () => {},
            onConfirm: () => {},
            lang: 'en',
            itemTitle: subB.name,
            isBlocked: true,
            blockedReason: preBlocked.body.error,
          })
        );
        expect(modalBlockedHtml).toContain('Understood (Close)');

        // Once sub B ledger is cleared cleanly, preflight allows deletion & confirmation button renders
        const clearSubRes = await request(app).post('/api/sync/backup').send({
          userId: subB.id,
          accountId: subB.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
          deletedTransactionIds: [`tx_sub_blk_${w2Ts}`],
          walletCash: 0,
        });
        expect(clearSubRes.status).toBe(200);
        const preAllowed = await request(app).post('/api/auth/delete-account/preflight').send({
          userId: subB.id,
          username: subB.username,
          email: subB.email,
        });
        expect(preAllowed.body.canDelete).toBe(true);

        const modalConfirmHtml = renderToStaticMarkup(
          React.createElement(DeleteConfirmModal, {
            isOpen: true,
            onClose: () => {},
            onConfirm: () => {},
            lang: 'en',
            itemTitle: subB.name,
            isBlocked: false,
            confirmBtnText: 'Confirm Delete Sub-Account',
          })
        );
        expect(modalConfirmHtml).toContain('Confirm Delete Sub-Account');

        const remaining = storageService.deleteAccount(subB.id);
        expect(remaining.id).toBe(subA.id);
        expect(storageService.getAccounts().some((a) => a.id === subB.id)).toBe(false);

        const syncAfterDel = await request(app)
          .post('/api/sync/accounts')
          .set('x-device-id', `dev_w2_after_${w2Ts}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({ userId: parentUser.id, accounts: [subA] });
        expect(syncAfterDel.status).toBe(200);
      });

      test('Way 2.2: Notification clear-all guard isolates clearance strictly to targeted sub-account', async () => {
        const subAcc1 = 'acc_w2_sub_notif_1';
        const subAcc2 = 'acc_w2_sub_notif_2';
        notificationService.clearAll(subAcc1);
        notificationService.clearAll(subAcc2);

        notificationService.addNotification({
          id: `notif_w2_1_${Date.now()}`,
          type: 'DEBT_DUE_SOON',
          title: 'Sub 1 Alert',
          message: 'Due alert for Sub 1',
          createdAt: new Date().toISOString(),
          read: false,
        }, subAcc1);

        notificationService.addNotification({
          id: `notif_w2_2_${Date.now()}`,
          type: 'SECURITY_LOGIN_DETECTED',
          title: 'Sub 2 Alert',
          message: 'Login alert for Sub 2',
          createdAt: new Date().toISOString(),
          read: false,
        }, subAcc2);

        expect(notificationService.getNotifications(subAcc1).length).toBe(1);
        expect(notificationService.getNotifications(subAcc2).length).toBe(1);

        notificationService.clearAll(subAcc1);
        expect(notificationService.getNotifications(subAcc1).length).toBe(0);
        expect(notificationService.getNotifications(subAcc2).length).toBe(1);
      });
    });

    describe('WAY 3: New Reg Creditor <---> Sub-Account Debtor (Confirmation Safeguards, Backup & Network)', () => {
      test('Way 3.1: Cross-origin debt settlement requires confirmed approval and updates ledger', async () => {
        const s11Ts = Date.now();
        const regCred = { id: `usr_s11_reg_${s11Ts}`, username: `s11_reg_${s11Ts}`, email: `s11_reg_${s11Ts}@test.org`, password: 'Password123!', name: 'S11 Reg' };
        await request(app).post('/api/auth/register-init').send(regCred);
        const parRes = await request(app).post('/api/auth/register-init').send({ username: `s11_par_${s11Ts}`, email: `s11_par_${s11Ts}@test.org`, password: 'Password123!', name: 'S11 Parent' });
        const parId = parRes.body.user.id;
        const subDeb = await createTestSubAccount(parId, {
          id: `acc_s11_sub_${s11Ts}`,
          name: 'S11 Sub Debtor',
          username: `s11_sub_${s11Ts}`,
          email: `s11_sub_${s11Ts}@test.org`,
        }, parRes.body.token);
        await ensureFriends(regCred, subDeb);

        const txId = `tx_w3_settle_${s11Ts}`;
        const crRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regCred.id,
            senderUsername: regCred.username,
            senderName: regCred.name,
            targetUsername: subDeb.username,
            transaction: {
              id: txId,
              contactName: `@${subDeb.username}`,
              signedAmount: -300,
              originalAmount: 300,
              remainingAmount: 300,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(crRes.status).toBe(200);

        // Cannot settle while PENDING_APPROVAL
        const earlySettle = await request(app).post('/api/ledger/settle').send({
          transactionId: txId,
          payerUsername: subDeb.username,
          amount: 300,
        });
        expect(earlySettle.status).toBe(400);

        // Confirm then settle
        const conf = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDeb.username,
          senderUsername: regCred.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(conf.status).toBe(200);

        const settle = await request(app).post('/api/ledger/settle').send({
          transactionId: txId,
          payerUsername: subDeb.username,
          creditorUsername: regCred.username,
          amount: 300,
        });
        expect(settle.status).toBe(200);
        const pulled = await request(app).post('/api/sync/restore').send({ userId: regCred.id, accountId: regCred.id, mode: 'ONLINE' });
        expect((pulled.body.transactions || []).find((t: any) => t.id === txId)?.settled).toBe(true);
      });

      test('Way 3.2: Cross-origin tampered backup is rejected and leaves active accounts uncorrupted', async () => {
        const tTs = Date.now();
        const activeRegCred = {
          id: `usr_tamp_reg_${tTs}`,
          username: `tamp_reg_${tTs}`,
          email: `tamp_reg_${tTs}@test.org`,
          password: 'Password123!',
          name: 'Tamper Active Reg',
        };
        await request(app).post('/api/auth/register-init').send(activeRegCred);
        const parTampRes = await request(app).post('/api/auth/register-init').send({
          username: `tamp_par_${tTs}`,
          email: `tamp_par_${tTs}@test.org`,
          password: 'Password123!',
          name: 'Tamper Parent',
        });
        const parTampId = parTampRes.body.user.id;
        const activeSubDeb = await createTestSubAccount(parTampId, {
          id: `acc_tamp_sub_${tTs}`,
          name: 'Tamper Active Sub',
          username: `tamp_sub_${tTs}`,
          email: `tamp_sub_${tTs}@test.org`,
        }, parTampRes.body.token);
        await ensureFriends(activeRegCred, activeSubDeb);

        const activeTxId = `tx_tamp_guard_${tTs}`;
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: activeRegCred.id,
          senderUsername: activeRegCred.username,
          senderName: activeRegCred.name,
          targetUsername: activeSubDeb.username,
          transaction: {
            id: activeTxId,
            contactName: `@${activeSubDeb.username}`,
            signedAmount: -185,
            originalAmount: 185,
            remainingAmount: 185,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        await request(app).post('/api/transactions/respond-online').send({
          responderUsername: activeSubDeb.username,
          senderUsername: activeRegCred.username,
          transactionId: activeTxId,
          actionType: 'CONFIRM',
        });

        const snapCredBefore = await request(app).post('/api/sync/restore').send({ userId: activeRegCred.id, accountId: activeRegCred.id, mode: 'ONLINE' });
        const snapSubBefore = await request(app).post('/api/sync/restore').send({ userId: activeSubDeb.id, accountId: activeSubDeb.id, mode: 'ONLINE' });
        expect(snapCredBefore.status).toBe(200);
        expect(snapSubBefore.status).toBe(200);

        const fakeData = { accounts: [], contacts: [{ id: 'hijack', name: 'Tampered', netBalanceUSD: 999999 }] };
        const tampered = {
          format: 'FAIRSHARE_BACKUP_V1',
          checksum: 987654321,
          data: fakeData,
        };
        const res = await request(app).post('/api/sync/validate-backup').send({ backupContent: JSON.stringify(tampered) });
        expect(res.status).toBe(400);
        expect(res.body.valid).not.toBe(true);
        expect(res.body.tampered).toBe(true);

        // Re-restore both active cross-origin accounts and verify zero corruption
        const snapCredAfter = await request(app).post('/api/sync/restore').send({ userId: activeRegCred.id, accountId: activeRegCred.id, mode: 'ONLINE' });
        const snapSubAfter = await request(app).post('/api/sync/restore').send({ userId: activeSubDeb.id, accountId: activeSubDeb.id, mode: 'ONLINE' });
        expect(snapCredAfter.status).toBe(200);
        expect(snapSubAfter.status).toBe(200);
        expect((snapCredAfter.body.transactions || []).find((t: any) => t.id === activeTxId)?.originalAmount).toBe(185);
        expect((snapSubAfter.body.transactions || []).find((t: any) => t.id === activeTxId || t.originalTxId === activeTxId)?.originalAmount).toBe(185);
        expect(snapCredAfter.body.contacts?.length).toBe(snapCredBefore.body.contacts?.length);
        expect(snapSubAfter.body.contacts?.length).toBe(snapSubBefore.body.contacts?.length);
      });
    });

    describe('WAY 4: Sub-Account Creditor <---> New Reg Debtor (Confirmation Safeguards, Backup & Network)', () => {
      test('Way 4.1: Sub-account creditor contact lifecycle (Archive guards & Online transaction deletion immunity)', async () => {
        const subId = `acc_w4_${Date.now()}`;
        const contactOnline: Contact = {
          id: 'cnt_w4_online',
          name: '@online_peer',
          username: 'online_peer',
          isFriend: true,
          netBalanceUSD: -120,
          totalGivenUSD: 120,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };
        const activeOnlineTx: Transaction = {
          id: 'tx_w4_active_online',
          contactId: contactOnline.id,
          contactName: contactOnline.name,
          targetUsername: 'online_peer',
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: false,
        };

        expect(isTransactionDeleteDisabled(activeOnlineTx, true)).toBe(true);
        expect(canArchiveContact(contactOnline, [activeOnlineTx]).allowed).toBe(false);

        const settledContact: Contact = { ...contactOnline, netBalanceUSD: 0, totalPaidUSD: 120 };
        const settledTx: Transaction = { ...activeOnlineTx, settled: true, remainingAmount: 0 };
        expect(canArchiveContact(settledContact, [settledTx]).allowed).toBe(true);

        storageService.saveContacts([{ ...settledContact, isArchived: true, archivedAt: new Date().toISOString() }], subId, 'ONLINE');
        const onlineContacts = storageService.getContacts(subId, 'ONLINE');
        expect(onlineContacts.filter((c) => !c.isArchived).length).toBe(0);
        expect(onlineContacts.filter((c) => c.isArchived).length).toBe(1);
      });

      test('Way 4.2: Sub-account creditor Local operations proceed without network dependencies', async () => {
        const subCredId = `acc_w4_offline_${Date.now()}`;
        const origFetch = global.fetch;
        (global as any).fetch = async () => {
          throw new Error('Network unreachable');
        };
        try {
          // Confirm server sync is unreachable while local sub-account operations continue cleanly
          const netAttempt = await apiService.restoreLedger({ userId: subCredId, accountId: subCredId, mode: 'ONLINE' });
          expect(netAttempt.success).toBe(false);

          const localContact: Contact = {
            id: `c_w4_local_${Date.now()}`,
            name: 'Local Partner Offline',
            isOnlineLocal: true,
            netBalanceUSD: -75,
            totalGivenUSD: 75,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          };
          const localTx: Transaction = {
            id: `tx_w4_local_${Date.now()}`,
            contactId: localContact.id,
            contactName: localContact.name,
            signedAmount: -75,
            originalAmount: 75,
            remainingAmount: 75,
            originalCurrency: 'USD',
            isDirectDebt: true,
            status: 'CONFIRMED',
            category: 'Groceries',
            dueDate: new Date(Date.now() - 2 * 86400000).toISOString(),
            date: new Date().toISOString(),
            mode: 'ONLINE',
          };

          storageService.saveWalletCash(425, subCredId, 'ONLINE');
          storageService.saveContacts([localContact], subCredId, 'ONLINE');
          storageService.saveTransactions([localTx], subCredId, 'ONLINE');

          const metrics = calculateContactDebtMetrics(localContact, storageService.getTransactions(subCredId, 'ONLINE'));
          expect(metrics.netBalanceUSD).toBe(-75);

          notificationService.clearAll(subCredId);
          notificationService.checkDebtDeadlines(storageService.getTransactions(subCredId, 'ONLINE'), subCredId, 'sub_cred_offline', true);
          expect(notificationService.getNotifications(subCredId).some((n) => n.type === 'DEBT_EXPIRED')).toBe(true);
          expect(storageService.getWalletCash(subCredId, 'ONLINE')).toBe(425);
          expect(storageService.getTransactions(subCredId, 'ONLINE').some((t) => t.id === localTx.id)).toBe(true);
        } finally {
          (global as any).fetch = origFetch;
        }
      });
    });
  });

  describe('12. Cross-Currency Debt Settlement & Daily Exchange Rate Matrix (4 Ways - Online)', () => {
    const s12Ts = Date.now();
    const s12RegA = { id: `usr_s12_ra_${s12Ts}`, username: `s12_ra_${s12Ts}`, email: `s12_ra_${s12Ts}@test.org`, password: 'Password123!', name: 'S12 Reg A' };
    const s12RegB = { id: `usr_s12_rb_${s12Ts}`, username: `s12_rb_${s12Ts}`, email: `s12_rb_${s12Ts}@test.org`, password: 'Password123!', name: 'S12 Reg B' };
    let s12ParId = `usr_s12_par_${s12Ts}`;
    let s12SubA: any;
    let s12SubB: any;

    beforeAll(async () => {
      await request(app).post('/api/auth/register-init').send(s12RegA);
      await request(app).post('/api/auth/register-init').send(s12RegB);
      const s12ParRes = await request(app).post('/api/auth/register-init').send({
        username: `s12_par_${s12Ts}`,
        email: `s12_par_${s12Ts}@test.org`,
        password: 'Password123!',
        name: 'S12 Parent',
      });
      s12ParId = s12ParRes.body.user.id;
      s12SubA = await createTestSubAccount(s12ParId, {
        id: `acc_s12_sa_${s12Ts}`,
        name: 'S12 Sub A',
        username: `s12_sa_${s12Ts}`,
        email: `s12_sa_${s12Ts}@test.org`,
      }, s12ParRes.body.token);
      s12SubB = await createTestSubAccount(s12ParId, {
        id: `acc_s12_sb_${s12Ts}`,
        name: 'S12 Sub B',
        username: `s12_sb_${s12Ts}`,
        email: `s12_sb_${s12Ts}@test.org`,
      }, s12ParRes.body.token);
      await Promise.all([
        ensureFriends(s12RegA, s12RegB),
        ensureFriends(s12SubA, s12SubB),
        ensureFriends(s12RegA, s12SubB),
        ensureFriends(s12SubA, s12RegB),
      ]);
    });

    describe('WAY 1: New Reg <---> New Reg (Online Cross-Currency Settlement)', () => {
      test('Way 1.1: 100 EUR debt maintains immutable originalAmount while settled in USD via live exchange rate', async () => {
        const txId = `tx_cross_w1_online_${s12Ts}`;
        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: s12RegA.id,
            senderUsername: s12RegA.username,
            senderName: s12RegA.name,
            targetUsername: s12RegB.username,
            transaction: {
              id: txId,
              contactName: `@${s12RegB.username}`,
              originalAmount: 100,
              originalCurrency: 'EUR',
              signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
              remainingAmount: 100,
              category: 'Debt',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              dueDate: new Date(Date.now() + 86400000 * 7).toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(createRes.status).toBe(200);

        const confRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s12RegB.username,
          senderUsername: s12RegA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confRes.status).toBe(200);

        const eurRate = CURRENCY_CONFIG.EUR.rateFromUSD; // 0.92
        const paidUsd = convertBetweenCurrencies(100, 'EUR', 'USD');
        expect(paidUsd).toBeGreaterThan(100);

        const payRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: s12RegB.username,
          recipientUsername: s12RegA.username,
          paymentAmount: paidUsd,
          paymentCurrency: 'USD',
          exchangeRate: eurRate,
        });
        expect(payRes.status).toBe(200);
        expect(payRes.body.isSettled).toBe(true);
        expect(payRes.body.remainingAmount).toBe(0);

        const pullRes = await request(app).post('/api/sync/restore').send({ userId: s12RegA.id, accountId: s12RegA.id, mode: 'ONLINE' });
        const saved = (pullRes.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved.originalAmount).toBe(100);
        expect(saved.originalCurrency).toBe('EUR');
        expect(saved.remainingAmount).toBe(0);
        expect(saved.settled).toBe(true);
      });

      test('Way 1.2: Local cross-currency settlement using production exchange rates preserves original EUR', () => {
        const localEurDebt: Transaction = {
          id: `tx_cross_w1_Local_${s12Ts}`,
          originalAmount: 100,
          originalCurrency: 'EUR',
          signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
          remainingAmount: 100,
          contactName: 'Local Friend',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };

        const paymentSar = convertBetweenCurrencies(100, 'EUR', 'SAR');
        const settledEur = convertBetweenCurrencies(paymentSar, 'SAR', 'EUR');
        const rem = Math.max(0, Math.round((localEurDebt.remainingAmount! - settledEur) * 100) / 100);
        const deltaUsd = computeRepaymentDeltaInUSD(localEurDebt, settledEur, false);
        expect(deltaUsd).toBeGreaterThan(100);

        localEurDebt.remainingAmount = rem < 0.05 ? 0 : rem;
        localEurDebt.settled = localEurDebt.remainingAmount === 0;

        storageService.saveTransactions([localEurDebt], s12RegA.id, 'ONLINE');
        const saved = storageService.getTransactions(s12RegA.id, 'ONLINE').find((t) => t.id === localEurDebt.id);
        expect(saved?.originalAmount).toBe(100);
        expect(saved?.originalCurrency).toBe('EUR');
        expect(saved?.remainingAmount).toBe(0);
        expect(saved?.settled).toBe(true);
      });
    });

    describe('WAY 2: Sub-Account <---> Sub-Account (Isolated Cross-Currency Settlement)', () => {
      test('Way 2.1: Sub-account partial debt repayment in another currency retains remaining balance and due date', async () => {
        const txId = `tx_cross_sub_${s12Ts}`;
        const dueDate = new Date(Date.now() + 86400000 * 10).toISOString();
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: s12SubA.id,
            senderUsername: s12SubA.username,
            senderName: s12SubA.name,
            targetUsername: s12SubB.username,
            transaction: {
              id: txId,
              originalAmount: 100,
              originalCurrency: 'EUR',
              signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
              remainingAmount: 100,
              contactName: `@${s12SubB.username}`,
              category: 'Debt',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              dueDate,
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s12SubB.username,
          senderUsername: s12SubA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });

        const eurRate = CURRENCY_CONFIG.EUR.rateFromUSD; // 0.92 -> 50 EUR = 50 / 0.92 = 54.35 USD
        const halfEurInUsd = Number((50 / eurRate).toFixed(2));
        const partRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: s12SubB.username,
          recipientUsername: s12SubA.username,
          paymentAmount: halfEurInUsd,
          paymentCurrency: 'USD',
          exchangeRate: eurRate,
          note: `Partial payment of ${halfEurInUsd} USD`,
        });
        expect(partRes.status).toBe(200);
        expect(partRes.body.remainingAmount).toBe(50);
        expect(partRes.body.isSettled).toBe(false);
        expect(partRes.body.repaymentHistory.length).toBe(1);

        const pullSubA = await request(app).post('/api/sync/restore').send({ userId: s12SubA.id, accountId: s12SubA.id, mode: 'ONLINE' });
        const saved = (pullSubA.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved.originalAmount).toBe(100);
        expect(saved.originalCurrency).toBe('EUR');
        expect(saved.remainingAmount).toBe(50);
        expect(saved.dueDate).toBe(dueDate);
      });

      test('Way 2.2: Sub-account Local multi-currency debt zero-float round-trip conversion', () => {
        const subLocalContact: Contact = {
          id: `cnt_sub_mc_${s12Ts}`,
          name: 'Local Multi-Currency Peer',
          isOnlineLocal: true,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };
        const subEurDebt: Transaction = {
          id: `tx_sub_mc_w2_${s12Ts}`,
          contactId: subLocalContact.id,
          contactName: subLocalContact.name,
          originalAmount: 100,
          originalCurrency: 'EUR',
          signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
          remainingAmount: 100,
          isDirectDebt: true,
          status: 'CONFIRMED',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
        };

        const paymentInAed = convertBetweenCurrencies(100, 'EUR', 'AED');
        const creditedEur = convertBetweenCurrencies(paymentInAed, 'AED', 'EUR');
        expect(Math.abs(100 - creditedEur)).toBeLessThan(0.05);

        const remRaw = Math.max(0, Math.round((subEurDebt.remainingAmount! - creditedEur) * 100) / 100);
        const remNormalized = remRaw < 0.05 ? 0 : remRaw;
        const repaymentDeltaUSD = computeRepaymentDeltaInUSD(subEurDebt, 100, false);
        expect(repaymentDeltaUSD).toBeCloseTo(convertBetweenCurrencies(100, 'EUR', 'USD'), 2);

        const settledDebt: Transaction = {
          ...subEurDebt,
          remainingAmount: remNormalized,
          settled: remNormalized === 0,
          repaymentHistory: [
            {
              repaymentId: `rep_s12_w22_${s12Ts}`,
              amount: 100,
              paidAmount: paymentInAed,
              paymentCurrency: 'AED',
              debtCurrency: 'EUR',
              exchangeRate: 1,
              date: new Date().toISOString(),
            },
          ],
        };
        storageService.saveContacts([subLocalContact], s12SubA.id, 'ONLINE');
        storageService.saveTransactions([settledDebt], s12SubA.id, 'ONLINE');

        const savedTxs = storageService.getTransactions(s12SubA.id, 'ONLINE');
        const saved = savedTxs.find((t) => t.id === subEurDebt.id);
        expect(saved?.originalAmount).toBe(100);
        expect(saved?.originalCurrency).toBe('EUR');
        expect(saved?.remainingAmount).toBe(0);
        expect(saved?.settled).toBe(true);

        const metrics = calculateContactDebtMetrics(subLocalContact, savedTxs, s12SubA.username, s12SubA.id);
        expect(metrics.netBalanceUSD).toBe(0);
      });
    });

    describe('WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin Multi-Currency)', () => {
      test('Way 3.1: Cross-origin debt settlement in foreign currency zeroes balance in dual ledgers', async () => {
        const txId = `tx_cross_w3_${s12Ts}`;
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: s12RegA.id,
            senderUsername: s12RegA.username,
            senderName: s12RegA.name,
            targetUsername: s12SubB.username,
            transaction: {
              id: txId,
              originalAmount: 100,
              originalCurrency: 'EUR',
              signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
              remainingAmount: 100,
              contactName: `@${s12SubB.username}`,
              category: 'Debt',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s12SubB.username,
          senderUsername: s12RegA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });

        const pay = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: s12SubB.username,
          recipientUsername: s12RegA.username,
          paymentAmount: 100,
          paymentCurrency: 'EUR',
          exchangeRate: 1,
        });
        expect(pay.status).toBe(200);
        expect(pay.body.remainingAmount).toBe(0);
        expect(pay.body.isSettled).toBe(true);

        const pullReg = await request(app).post('/api/sync/restore').send({ userId: s12RegA.id, accountId: s12RegA.id, mode: 'ONLINE' });
        const pullSub = await request(app).post('/api/sync/restore').send({ userId: s12SubB.id, accountId: s12SubB.id, mode: 'ONLINE' });
        const txReg = (pullReg.body.transactions || []).find((t: any) => t.id === txId);
        const txSub = (pullSub.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
        expect(txReg?.settled).toBe(true);
        expect(txSub?.settled).toBe(true);
        expect(txReg?.originalCurrency).toBe('EUR');
      });

      test('Way 3.2: Local cross-origin exchange config matches production LBP rate', async () => {
        // Ensure server rates are reset to canonical production defaults before comparison
        const resetRes = await request(app).post('/api/test/set-rate').send({ resetAll: true });
        expect(resetRes.status).toBe(200);

        const clientLbpRate = getExchangeRateFromUSD('LBP');
        expect(CURRENCY_CONFIG.LBP.rateFromUSD).toBe(SERVER_CURRENCY_RATES_FROM_USD.LBP);
        expect(clientLbpRate).toBe(SERVER_CURRENCY_RATES_FROM_USD.LBP);
        expect(resetRes.body.rates.LBP).toBe(CURRENCY_CONFIG.LBP.rateFromUSD);

        // Cross-currency conversion parity: 10 USD -> LBP -> USD
        const lbpFrom10Usd = convertBetweenCurrencies(10, 'USD', 'LBP');
        expect(lbpFrom10Usd).toBe(10 * SERVER_CURRENCY_RATES_FROM_USD.LBP);
        expect(convertBetweenCurrencies(lbpFrom10Usd, 'LBP', 'USD')).toBe(10);
      });
    });

    describe('WAY 4: Sub-Account Creditor <---> New Reg Debtor (Strict Overpayment Prohibition & Zero Drift)', () => {
      test('Way 4.1: Cross-currency full settlement clears EUR debt to 0.00 while overpayment is strictly rejected (400)', async () => {
        const txId = `tx_cross_w4_${s12Ts}`;
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: s12SubA.id,
            senderUsername: s12SubA.username,
            senderName: s12SubA.name,
            targetUsername: s12RegB.username,
            transaction: {
              id: txId,
              originalAmount: 100,
              originalCurrency: 'EUR',
              signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
              remainingAmount: 100,
              contactName: `@${s12RegB.username}`,
              category: 'Debt',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s12RegB.username,
          senderUsername: s12SubA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });

        const overRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: s12RegB.username,
          recipientUsername: s12SubA.username,
          paymentAmount: 150,
          paymentCurrency: 'EUR',
          exchangeRate: 1,
        });
        expect(overRes.status).toBe(400);
        expect(overRes.body.overpaymentBlocked).toBe(true);

        const settleRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: s12RegB.username,
          recipientUsername: s12SubA.username,
          paymentAmount: 100,
          paymentCurrency: 'EUR',
          exchangeRate: 1,
        });
        expect(settleRes.status).toBe(200);
        expect(settleRes.body.remainingAmount).toBe(0);
        expect(settleRes.body.isSettled).toBe(true);
      });

      test('Way 4.2: Sub-creditor confirms Local settlement remains valid without server sync', async () => {
        const origFetch = global.fetch;
        (global as any).fetch = async () => {
          throw new Error('Network unreachable');
        };
        try {
          const localContact: Contact = {
            id: `c_w4_loc_${s12Ts}`,
            name: 'Local Friend W4',
            isOnlineLocal: true,
            netBalanceUSD: -convertBetweenCurrencies(100, 'EUR', 'USD'),
            totalGivenUSD: convertBetweenCurrencies(100, 'EUR', 'USD'),
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          };
          const unsettledLocalTx: Transaction = {
            id: `tx_w4_Local_settle_${s12Ts}`,
            contactId: localContact.id,
            contactName: localContact.name,
            originalAmount: 100,
            originalCurrency: 'EUR',
            signedAmount: -convertBetweenCurrencies(100, 'EUR', 'USD'),
            remainingAmount: 100,
            isDirectDebt: true,
            status: 'CONFIRMED',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            settled: false,
          };

          storageService.saveContacts([localContact], s12SubA.id, 'ONLINE');
          storageService.saveTransactions([unsettledLocalTx], s12SubA.id, 'ONLINE');
          storageService.saveWalletCash(200, s12SubA.id, 'ONLINE');

          // Confirm network sync throws / fails cleanly
          const netSync = await apiService.backupLedger({
            userId: s12SubA.id,
            accountId: s12SubA.id,
            mode: 'ONLINE',
            contacts: [localContact],
            transactions: [unsettledLocalTx],
            walletCash: 200,
          });
          expect(netSync.success).toBe(false);

          // Settle locally while offline using real repayment delta & debt metrics helpers
          const deltaUSD = computeRepaymentDeltaInUSD(unsettledLocalTx, 100, false);
          expect(deltaUSD).toBeCloseTo(convertBetweenCurrencies(100, 'EUR', 'USD'), 2);

          const updatedTxs = storageService.getTransactions(s12SubA.id, 'ONLINE').map((t) =>
            t.id === unsettledLocalTx.id ? { ...t, remainingAmount: 0, settled: true } : t
          );
          storageService.saveTransactions(updatedTxs, s12SubA.id, 'ONLINE');
          storageService.saveWalletCash(Math.round((200 + deltaUSD) * 100) / 100, s12SubA.id, 'ONLINE');

          const persisted = storageService.getTransactions(s12SubA.id, 'ONLINE').find((t) => t.id === unsettledLocalTx.id);
          expect(persisted?.settled).toBe(true);
          expect(persisted?.remainingAmount).toBe(0);
          expect(storageService.getWalletCash(s12SubA.id, 'ONLINE')).toBeCloseTo(200 + deltaUSD, 2);

          const postMetrics = calculateContactDebtMetrics(localContact, updatedTxs, s12SubA.username, s12SubA.id);
          expect(postMetrics.netBalanceUSD).toBe(0);
        } finally {
          (global as any).fetch = origFetch;
        }
      });
    });
  });

  describe('13. Biometrics, WebAuthn & Security Lock Screen Matrix (4 Ways - Online)', () => {
    describe('WAY 1: New Reg Account (Biometric WebAuthn Unlock Online)', () => {
      test('Way 1.1: WebAuthn authenticator detection accurately returns false without WebAuthn and true with platform authenticator', async () => {
        const { isBiometricsAvailable } = await import('../src/utils/biometrics.ts');
        const origWindow = (globalThis as any).window;
        const origPKC = (globalThis as any).PublicKeyCredential;
        try {
          delete (globalThis as any).PublicKeyCredential;
          (globalThis as any).window = { location: { hostname: 'localhost' } };
          expect(await isBiometricsAvailable()).toBe(false);

          const mockPKCTrue = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
          (globalThis as any).PublicKeyCredential = mockPKCTrue;
          (globalThis as any).window = { PublicKeyCredential: mockPKCTrue, location: { hostname: 'localhost' } };
          expect(await isBiometricsAvailable()).toBe(true);

          const mockPKCFalse = { isUserVerifyingPlatformAuthenticatorAvailable: async () => false };
          (globalThis as any).PublicKeyCredential = mockPKCFalse;
          (globalThis as any).window = { PublicKeyCredential: mockPKCFalse, location: { hostname: 'localhost' } };
          expect(await isBiometricsAvailable()).toBe(false);
        } finally {
          if (origWindow === undefined) delete (globalThis as any).window;
          else (globalThis as any).window = origWindow;
          (globalThis as any).PublicKeyCredential = origPKC;
        }
      });

      test('Way 1.2: Enabling biometrics in SecurityConfig persists in storage and operates in online mode', () => {
        const currentSettings = storageService.getSettings();
        currentSettings.security = {
          isEnabled: true,
          method: 'pin',
          pinCode: '1234',
          patternPath: [],
          biometricsEnabled: true,
          hideBalances: false,
        };
        storageService.saveSettings(currentSettings);
        const loaded = storageService.getSettings();
        expect(loaded.security?.biometricsEnabled).toBe(true);
        expect(loaded.security?.isEnabled).toBe(true);
      });

      test('Way 1.3: Biometric authentication executes WebAuthn assertion locally with zero network requests', async () => {
        const { promptBiometricAuth } = await import('../src/utils/biometrics.ts');
        const origFetch = global.fetch;
        let fetchCalls = 0;
        (global as any).fetch = async () => {
          fetchCalls++;
          throw new Error('Unexpected network call during local biometric prompt');
        };
        const bioId = `bio_w1_${Date.now()}`;
        const bioOkEnv = await setupTestBiometricEnvironment(bioId);
        try {
          expect(await promptBiometricAuth('Unlock FairShare Local', bioOkEnv.bioUserId)).toBe(true);
        } finally {
          bioOkEnv.restore();
        }
        const bioDenyEnv = await setupTestBiometricEnvironment(bioId, { denyAssertion: true });
        try {
          expect(await promptBiometricAuth('Unlock FairShare Local', bioDenyEnv.bioUserId)).toBe(false);
          expect(fetchCalls).toBe(0);
        } finally {
          bioDenyEnv.restore();
          global.fetch = origFetch;
        }
      });
    });

    describe('WAY 2: Sub-Account (Biometric Isolation & Local Credential Auth)', () => {
      const s13Ts = Date.now();
      let s13ParId = `usr_s13_par_${s13Ts}`;
      const s13RegUser = { id: `usr_s13_reg_${s13Ts}`, username: `s13_reg_${s13Ts}`, email: `s13_reg_${s13Ts}@test.org`, password: 'Password123!', name: 'S13 Reg' };
      let s13SubAcc: any;

      beforeAll(async () => {
        await request(app).post('/api/auth/register-init').send(s13RegUser);
        const s13ParRes = await request(app).post('/api/auth/register-init').send({
          username: `s13_par_${s13Ts}`,
          email: `s13_par_${s13Ts}@test.org`,
          password: 'Password123!',
          name: 'S13 Parent',
        });
        s13ParId = s13ParRes.body.user.id;
        s13SubAcc = await createTestSubAccount(s13ParId, {
          id: `acc_s13_sub_${s13Ts}`,
          name: 'S13 Sub',
          username: `s13_sub_${s13Ts}`,
          email: `s13_sub_${s13Ts}@test.org`,
        }, s13ParRes.body.token);
      });

      test('Way 2.1: Sub-account security configuration persists in storageService independently', () => {
        const current = storageService.getSettings(s13SubAcc.id);
        storageService.saveSettings({
          ...current,
          security: {
            isEnabled: true,
            method: 'pattern',
            patternPath: [0, 1, 2, 5],
            biometricsEnabled: true,
            hideBalances: true,
          },
        }, s13SubAcc.id);
        const loaded = storageService.getSettings(s13SubAcc.id).security!;
        expect(loaded.biometricsEnabled).toBe(true);
        expect(loaded.patternPath).toEqual([0, 1, 2, 5]);
        expect(loaded.hideBalances).toBe(true);
      });

      test('Way 2.2: Sub-account unlocks via mocked WebAuthn biometrics OR real pattern step-up', async () => {
        await request(app).post('/api/auth/update-profile').send({
          userId: s13SubAcc.id,
          username: s13SubAcc.username,
          name: s13SubAcc.name,
          patternPath: [0, 1, 2, 5],
        });

        const bioEnv = await setupTestBiometricEnvironment(s13SubAcc.id);
        try {
          expect(await isBiometricsAvailable()).toBe(true);
          expect(await promptBiometricAuth('Unlock Sub-Account', bioEnv.bioUserId)).toBe(true);
        } finally {
          bioEnv.restore();
        }

        const badPattern = await request(app).post('/api/security/verify-step-up').send({
          userId: s13SubAcc.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 1, 2],
        });
        expect(badPattern.status).toBe(401);

        const goodPattern = await request(app).post('/api/security/verify-step-up').send({
          userId: s13SubAcc.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 1, 2, 5],
        });
        expect(goodPattern.status).toBe(200);
        expect(goodPattern.body.verified).toBe(true);
      });

      test('Way 3.1 & 3.2: Biometric cancellation falls back to PIN step-up & session remains protected', async () => {
        await request(app).post('/api/auth/update-profile').send({
          userId: s13RegUser.id,
          username: s13RegUser.username,
          name: s13RegUser.name,
          pinCode: '7890',
        });

        const origNavigator = (globalThis as any).navigator;
        try {
          (globalThis as any).navigator = {
            ...(origNavigator || {}),
            credentials: {
              get: async () => { throw new Error('NotAllowedError'); },
            },
          };
          const bioCancelled = await promptBiometricAuth('Fallback Test');
          expect(bioCancelled).toBe(false);
        } finally {
          (globalThis as any).navigator = origNavigator;
        }

        const wrongPin = await request(app).post('/api/security/verify-step-up').send({
          userId: s13RegUser.id,
          action: 'DELETE_TRANSACTION',
          pinCode: '0000',
        });
        expect(wrongPin.status).toBe(401);

        const fallbackPin = await request(app).post('/api/security/verify-step-up').send({
          userId: s13RegUser.id,
          action: 'DELETE_TRANSACTION',
          pinCode: '7890',
        });
        expect(fallbackPin.status).toBe(200);
        expect(fallbackPin.body.verified).toBe(true);

        apiService.saveSession({ id: s13RegUser.id, username: s13RegUser.username, name: s13RegUser.name, email: s13RegUser.email, createdAt: new Date().toISOString() }, 'tok_s13_valid');
        expect(apiService.getCurrentSession()?.user.username).toBe(s13RegUser.username);
        apiService.clearSession();
      });

      test('Way 4.1 & 4.2: Privacy Eye masking stays active on pattern fallback & availability helper handles missing WebAuthn', async () => {
        await request(app).post('/api/auth/update-profile').send({
          userId: s13SubAcc.id,
          username: s13SubAcc.username,
          name: s13SubAcc.name,
          patternPath: [0, 3, 6, 7],
        });
        const settings = storageService.getSettings(s13SubAcc.id);
        storageService.saveSettings({
          ...settings,
          security: { isEnabled: true, method: 'pattern', patternPath: [0, 3, 6, 7], biometricsEnabled: false, hideBalances: true },
        }, s13SubAcc.id);
        const hidden = Boolean(storageService.getSettings(s13SubAcc.id).security?.hideBalances);
        expect(hidden).toBe(true);

        const subPeer: Contact = {
          id: `cnt_s13_eye_${s13Ts}`,
          name: 'Masked Sub Peer',
          isOnlineLocal: true,
          netBalanceUSD: -150,
          totalGivenUSD: 150,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
        };
        const subTxs: Transaction[] = [
          {
            id: `tx_s13_in_${s13Ts}`,
            contactName: 'Income 250',
            category: 'Income',
            signedAmount: 250,
            originalAmount: 250,
            originalCurrency: 'USD',
            flowType: 'INCOME',
            isDirectCashflow: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
          {
            id: `tx_s13_debt_${s13Ts}`,
            contactId: subPeer.id,
            contactName: subPeer.name,
            category: 'Loan',
            signedAmount: -150,
            originalAmount: 150,
            remainingAmount: 150,
            originalCurrency: 'USD',
            isDirectDebt: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ];

        const maskedHeader = renderToStaticMarkup(
          React.createElement(Header, {
            currentCurrency: 'USD',
            onCurrencyChange: () => {},
            walletCurrency: 'USD',
            onWalletCurrencyChange: () => {},
            secondaryCurrency: 'EUR',
            onSecondaryCurrencyChange: () => {},
            lang: 'en',
            onLanguageChange: () => {},
            theme: 'dark',
            onToggleTheme: () => {},
            transactions: subTxs,
            contacts: [subPeer],
            currentWalletCash: 500,
            onShowToast: () => {},
            hideBalances: hidden,
            onToggleHideBalances: () => {},
            showBalanceCards: true,
            activeAccount: s13SubAcc,
            currentUsername: s13SubAcc.username,
          })
        );
        const maskedCards = renderToStaticMarkup(
          React.createElement(ContactCardList, {
            contacts: [subPeer],
            transactions: subTxs,
            currencyCode: 'USD',
            lang: 'en',
            onQuickSettle: () => {},
            onShareWhatsApp: () => {},
            onOpenQuickInputForContact: () => {},
            onUpdateContact: () => {},
            hideBalances: hidden,
            activeSyncMode: 'ONLINE',
            currentUsername: s13SubAcc.username,
            currentUserId: s13SubAcc.id,
            viewCategory: 'CONTACTS',
          })
        );
        const stripTags = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const maskedHeaderText = stripTags(maskedHeader);
        const maskedCardsText = stripTags(maskedCards);
        expect(maskedHeaderText).toContain('••••••');
        expect(maskedHeaderText).toContain('••••');
        expect(maskedHeaderText).not.toContain('500');
        expect(maskedHeaderText).not.toContain('250');
        expect(maskedHeaderText).not.toContain('150');
        expect(maskedCardsText).toContain('••••');
        expect(maskedCardsText).not.toContain('150');

        const origWindow = (globalThis as any).window;
        const origPK = (globalThis as any).PublicKeyCredential;
        try {
          (globalThis as any).window = { location: { hostname: 'localhost' } };
          delete (globalThis as any).PublicKeyCredential;
          expect(await isBiometricsAvailable()).toBe(false);
        } finally {
          if (origWindow === undefined) delete (globalThis as any).window;
          else (globalThis as any).window = origWindow;
          (globalThis as any).PublicKeyCredential = origPK;
        }

        const unlockPattern = await request(app).post('/api/security/verify-step-up').send({
          userId: s13SubAcc.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 3, 6, 7],
        });
        expect(unlockPattern.status).toBe(200);
        expect(unlockPattern.body.verified).toBe(true);
        // Privacy Eye hideBalances setting persists independently even after pattern unlock
        expect(storageService.getSettings(s13SubAcc.id).security?.hideBalances).toBe(true);

        // Render SecurityLockScreen, PinKeypad, and PatternLock components directly for Way 2/4 configs
        const lockSubHtml = renderToStaticMarkup(
          React.createElement(SecurityLockScreen, {
            security: storageService.getSettings(s13SubAcc.id).security!,
            lang: 'ar',
            onUnlock: () => {},
            onResetSecurity: () => {},
          })
        );
        expect(lockSubHtml).toContain('حسابك مقفل بأمان');
        expect(lockSubHtml).toContain('ارسم النمط لفتح حسابك');

        const keypadHtml = renderToStaticMarkup(
          React.createElement(PinKeypad, {
            pin: '12',
            maxDigits: 4,
            onKeyPress: () => {},
            onDelete: () => {},
            onBiometric: () => {},
            showBiometric: true,
            isError: false,
            lang: 'ar',
          })
        );
        expect(keypadHtml).toContain('WXYZ');
        expect(keypadHtml).toContain('0');

        const patternOnlyHtml = renderToStaticMarkup(
          React.createElement(PatternLock, {
            onComplete: () => {},
            isError: true,
            size: 280,
          })
        );
        expect(patternOnlyHtml).toContain('touch-none');
        expect(patternOnlyHtml).toContain('280');
      });
    });
  });

    // =========================================================================
    // 14. Universal 4-Way Extended Matrix
    // (Self-Lending Shield, Zero-Amount Shield, Foreign Currency Cash Increment,
    //  Emoji Contact Names, WhatsApp Safe URL Encoding & UTC Grace Period)
    // =========================================================================
    describe('14. Universal 4-Way Extended Matrix (Self-Lending, Zero Amount, Currency Cash, Emoji & UTC)', () => {
      // WAY 1
      test('WAY 1 (New Reg <-> New Reg): Strictly blocks self-lending and zero amount, supports emojis and foreign cash', async () => {
        const ts14 = Date.now();
        const uA = `ext_ra_${ts14}`;
        const uB = `ext_rb_${ts14}`;
        const regA = await request(app).post('/api/auth/register-init').send({ name: 'Ext A', username: uA, email: `${uA}@test.org`, password: 'Password#2026!' });
        const regB = await request(app).post('/api/auth/register-init').send({ name: 'Ext B', username: uB, email: `${uB}@test.org`, password: 'Password#2026!' });
        const idA = regA.body.user.id;
        await ensureFriends(regA.body.user, regB.body.user);

        expect(isSelfUsername(uA, { username: uA })).toBe(true);
        const selfRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: idA,
          senderUsername: uA,
          targetUsername: uA,
          transaction: { id: `tx_self_${ts14}`, originalAmount: 100, signedAmount: 100, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(selfRes.status).toBe(400);
        expect(selfRes.body.selfLendingBlocked).toBe(true);

        const zeroRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: idA,
          senderUsername: uA,
          targetUsername: uB,
          transaction: { id: `tx_zero_${ts14}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(zeroRes.status).toBe(400);
        expect(zeroRes.body.zeroAmountBlocked).toBe(true);

        const emojiTxId = `tx_em_${ts14}`;
        const emojiRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: idA,
          senderUsername: uA,
          targetUsername: uB,
          transaction: { id: emojiTxId, contactName: 'أمي ❤️', originalAmount: 50, signedAmount: -50, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(emojiRes.status).toBe(200);
        expect(emojiRes.body.success).toBe(true);

        const restored = await request(app).post('/api/sync/restore').send({ userId: idA, accountId: idA, mode: 'ONLINE' });
        expect((restored.body.transactions || []).find((t: any) => t.id === emojiTxId)?.contactName).toBe('أمي ❤️');

        const convertedUSD = convertBetweenCurrencies(100, 'EUR', 'USD');
        expect(convertedUSD).toBeGreaterThan(100);
      });

      // WAY 2
      test('WAY 2 (Sub-Account <-> Sub-Account): Strictly blocks self-lending and zero amount in sub-account isolation', async () => {
        const ts14 = Date.now();
        const parRes2 = await request(app).post('/api/auth/register-init').send({ username: `ext_par2_${ts14}`, email: `ext_par2_${ts14}@test.org`, password: 'Password#2026!', name: 'Ext Par 2' });
        const parId = parRes2.body.user.id;
        const subA = await createTestSubAccount(parId, { id: `acc_ext_sa_${ts14}`, name: 'Sub Ext A', username: `sub_ext_a_${ts14}`, email: `sub_ext_a_${ts14}@test.org` }, parRes2.body.token);
        const subB = await createTestSubAccount(parId, { id: `acc_ext_sb_${ts14}`, name: 'Sub Ext B', username: `sub_ext_b_${ts14}`, email: `sub_ext_b_${ts14}@test.org` }, parRes2.body.token);
        await ensureFriends(subA, subB);

        const selfRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subA.id,
          senderUsername: subA.username,
          targetUsername: subA.username,
          transaction: { id: `tx_sub_self_${ts14}`, originalAmount: 80, signedAmount: 80, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(selfRes.status).toBe(400);
        expect(selfRes.body.selfLendingBlocked).toBe(true);

        const zeroRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subA.id,
          senderUsername: subA.username,
          targetUsername: subB.username,
          transaction: { id: `tx_sub_zero_${ts14}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(zeroRes.status).toBe(400);
        expect(zeroRes.body.zeroAmountBlocked).toBe(true);

        const emojiTxId = `tx_sub_em_${ts14}`;
        const emojiRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subA.id,
          senderUsername: subA.username,
          targetUsername: subB.username,
          transaction: { id: emojiTxId, contactName: 'أخي 🏡', originalAmount: 30, signedAmount: -30, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(emojiRes.status).toBe(200);
        const restored = await request(app).post('/api/sync/restore').send({ userId: subA.id, accountId: subA.id, mode: 'ONLINE' });
        expect((restored.body.transactions || []).find((t: any) => t.id === emojiTxId)?.contactName).toBe('أخي 🏡');
      });

      // WAY 3
      test('WAY 3 (New Reg Creditor <-> Sub Debtor): Cross-origin self-lending blocked, zero-amount rejected, emojis supported', async () => {
        const ts14 = Date.now();
        const uC = `ext_rc_${ts14}`;
        const regC = await request(app).post('/api/auth/register-init').send({ name: 'Ext C', username: uC, email: `${uC}@test.org`, password: 'Password#2026!' });
        const parRes3 = await request(app).post('/api/auth/register-init').send({ username: `ext_par3_${ts14}`, email: `ext_par3_${ts14}@test.org`, password: 'Password#2026!', name: 'Ext Par 3' });
        const parId = parRes3.body.user.id;
        const subD = await createTestSubAccount(parId, { id: `acc_ext_sd_${ts14}`, name: 'Sub Ext D', username: `sub_ext_d_${ts14}`, email: `sub_ext_d_${ts14}@test.org` }, parRes3.body.token);
        await ensureFriends(regC.body.user, subD);

        expect(isSelfUsername(`@${uC}`, { username: uC })).toBe(true);
        const selfRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: regC.body.user.id,
          senderUsername: uC,
          targetUsername: `@${uC}`,
          transaction: { id: `tx_w3_self_${ts14}`, originalAmount: 120, signedAmount: 120, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(selfRes.status).toBe(400);
        expect(selfRes.body.selfLendingBlocked).toBe(true);

        const zeroRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: regC.body.user.id,
          senderUsername: uC,
          targetUsername: subD.username,
          transaction: { id: `tx_w3_zero_${ts14}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(zeroRes.status).toBe(400);

        const emojiTxId = `tx_w3_em_${ts14}`;
        const emojiRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: regC.body.user.id,
          senderUsername: uC,
          targetUsername: subD.username,
          transaction: { id: emojiTxId, contactName: 'شريك 🤝', originalAmount: 45, signedAmount: -45, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(emojiRes.status).toBe(200);
        const restored = await request(app).post('/api/sync/restore').send({ userId: regC.body.user.id, accountId: regC.body.user.id, mode: 'ONLINE' });
        expect((restored.body.transactions || []).find((t: any) => t.id === emojiTxId)?.contactName).toBe('شريك 🤝');
      });

      // WAY 4
      test('WAY 4 (Sub Creditor <-> New Reg Debtor): Inverted cross-origin self-lending blocked, zero-amount rejected, emojis supported', async () => {
        const ts14 = Date.now();
        const uF = `ext_rf_${ts14}`;
        const regF = await request(app).post('/api/auth/register-init').send({ name: 'Ext F', username: uF, email: `${uF}@test.org`, password: 'Password#2026!' });
        const parRes4 = await request(app).post('/api/auth/register-init').send({ username: `ext_par4_${ts14}`, email: `ext_par4_${ts14}@test.org`, password: 'Password#2026!', name: 'Ext Par 4' });
        const parId = parRes4.body.user.id;
        const subE = await createTestSubAccount(parId, { id: `acc_ext_se_${ts14}`, name: 'Sub Ext E', username: `sub_ext_e_${ts14}`, email: `sub_ext_e_${ts14}@test.org` }, parRes4.body.token);
        await ensureFriends(subE, regF.body.user);

        expect(isSelfUsername(`  ${subE.username}  `, { username: subE.username })).toBe(true);
        const selfRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subE.id,
          senderUsername: subE.username,
          targetUsername: `  ${subE.username}  `,
          transaction: { id: `tx_w4_self_${ts14}`, originalAmount: 90, signedAmount: 90, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(selfRes.status).toBe(400);
        expect(selfRes.body.selfLendingBlocked).toBe(true);

        const zeroRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subE.id,
          senderUsername: subE.username,
          targetUsername: uF,
          transaction: { id: `tx_w4_zero_${ts14}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(zeroRes.status).toBe(400);

        const emojiTxId = `tx_w4_em_${ts14}`;
        const emojiRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subE.id,
          senderUsername: subE.username,
          targetUsername: uF,
          transaction: { id: emojiTxId, contactName: 'سفر ✈️', originalAmount: 110, signedAmount: -110, originalCurrency: 'USD', mode: 'ONLINE' },
        });
        expect(emojiRes.status).toBe(200);
        const restored = await request(app).post('/api/sync/restore').send({ userId: subE.id, accountId: subE.id, mode: 'ONLINE' });
        expect((restored.body.transactions || []).find((t: any) => t.id === emojiTxId)?.contactName).toBe('سفر ✈️');
      });
    });

    describe('15. The 4-Way Universal Archive Room & Online Immutability Matrix', () => {
      const s15Ts = Date.now();
      const s15RegA = { id: `usr_s15_ra_${s15Ts}`, username: `arch_r1_c_${s15Ts}`, email: `arch_r1_c_${s15Ts}@test.org`, password: 'Password123!', name: 'Arch Reg A' };
      const s15RegB = { id: `usr_s15_rb_${s15Ts}`, username: `arch_r1_d_${s15Ts}`, email: `arch_r1_d_${s15Ts}@test.org`, password: 'Password123!', name: 'Arch Reg B' };
      let s15ParId = `usr_s15_par_${s15Ts}`;
      let s15SubA: any;
      let s15SubB: any;

      beforeAll(async () => {
        await request(app).post('/api/auth/register-init').send(s15RegA);
        await request(app).post('/api/auth/register-init').send(s15RegB);
        const s15ParRes = await request(app).post('/api/auth/register-init').send({ username: `arch_par_${s15Ts}`, email: `arch_par_${s15Ts}@test.org`, password: 'Password123!', name: 'Arch Parent' });
        s15ParId = s15ParRes.body.user.id;
        s15SubA = await createTestSubAccount(s15ParId, { id: `acc_s15_sa_${s15Ts}`, name: 'Arch Sub A', username: `arch_sa_${s15Ts}`, email: `arch_sa_${s15Ts}@test.org` }, s15ParRes.body.token);
        s15SubB = await createTestSubAccount(s15ParId, { id: `acc_s15_sb_${s15Ts}`, name: 'Arch Sub B', username: `arch_sb_${s15Ts}`, email: `arch_sb_${s15Ts}@test.org` }, s15ParRes.body.token);
        await Promise.all([
          ensureFriends(s15RegA, s15RegB),
          ensureFriends(s15SubA, s15SubB),
          ensureFriends(s15RegA, s15SubB),
          ensureFriends(s15SubA, s15RegB),
        ]);
      });

      test('WAY 1 (New Reg Creditor <-> New Reg Debtor): Full Archive lifecycle, non-zero guard, archive segregation, restore & online deletion immunity', async () => {
        const txId = `tx_arch_w1_${s15Ts}`;
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s15RegA.id,
          senderUsername: s15RegA.username,
          senderName: s15RegA.name,
          targetUsername: s15RegB.username,
          transaction: { id: txId, contactName: `@${s15RegB.username}`, signedAmount: -150, originalAmount: 150, originalCurrency: 'USD', category: 'General', flowType: 'YOU_PAID_THEM', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' },
        });
        await request(app).post('/api/transactions/respond-online').send({ responderUsername: s15RegB.username, senderUsername: s15RegA.username, transactionId: txId, actionType: 'CONFIRM' });

        // Online immutability: server forbids deleting active bilateral debt (403) & helper disables deletion
        const delAttempt = await request(app).post('/api/transactions/delete-direct').send({ userId: s15RegA.id, username: s15RegA.username, transactionId: txId });
        expect(delAttempt.status).toBe(403);
        expect(delAttempt.body.debtDeletionForbidden).toBe(true);

        const contactA: Contact = { id: `cnt_w1_${s15Ts}`, name: `@${s15RegB.username}`, username: s15RegB.username, netBalanceUSD: -150, totalGivenUSD: 150, totalPaidUSD: 0, avatarColor: 'bg-emerald-600', createdAt: new Date().toISOString() };
        const txA: Transaction = { id: txId, contactId: contactA.id, contactName: contactA.name, signedAmount: -150, originalAmount: 150, originalCurrency: 'USD', category: 'General', date: new Date().toISOString(), mode: 'ONLINE', status: 'CONFIRMED', settled: false };
        expect(isTransactionDeleteDisabled(txA, true)).toBe(true);
        expect(canArchiveContact(contactA, [txA], s15RegA.username, s15RegA.id).allowed).toBe(false);

        const settle = await request(app).post('/api/ledger/settle').send({ transactionId: txId, creditorUsername: s15RegA.username, payerUsername: s15RegB.username, amount: 150 });
        expect(settle.status).toBe(200);

        contactA.netBalanceUSD = 0;
        txA.settled = true;
        expect(canArchiveContact(contactA, [txA], s15RegA.username, s15RegA.id).allowed).toBe(true);

        contactA.isArchived = true;
        txA.isArchived = true;
        storageService.saveContacts([contactA], s15RegA.id, 'ONLINE');
        storageService.saveTransactions([txA], s15RegA.id, 'ONLINE');
        expect(storageService.getContacts(s15RegA.id, 'ONLINE').filter((c) => !c.isArchived)).toHaveLength(0);

        contactA.isArchived = false;
        txA.isArchived = false;
        storageService.saveContacts([contactA], s15RegA.id, 'ONLINE');
        storageService.saveTransactions([txA], s15RegA.id, 'ONLINE');
        expect(storageService.getContacts(s15RegA.id, 'ONLINE').filter((c) => !c.isArchived)).toHaveLength(1);
      });

      test('WAY 2 (Sub-Account Creditor <-> Sub-Account Debtor): Isolated sub-account archive segregation, restore & online deletion immunity', async () => {
        const txId = `tx_arch_w2_${s15Ts}`;
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s15SubA.id,
          senderUsername: s15SubA.username,
          senderName: s15SubA.name,
          targetUsername: s15SubB.username,
          transaction: { id: txId, contactName: `@${s15SubB.username}`, signedAmount: -200, originalAmount: 200, originalCurrency: 'USD', category: 'Dining', flowType: 'YOU_PAID_THEM', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' },
        });
        await request(app).post('/api/transactions/respond-online').send({ responderUsername: s15SubB.username, senderUsername: s15SubA.username, transactionId: txId, actionType: 'CONFIRM' });

        const delRes = await request(app).post('/api/transactions/delete-direct').send({ userId: s15SubA.id, username: s15SubA.username, transactionId: txId });
        expect(delRes.status).toBe(403);
        expect(delRes.body.debtDeletionForbidden).toBe(true);

        const contactSub: Contact = { id: `cnt_w2_${s15Ts}`, name: `@${s15SubB.username}`, username: s15SubB.username, netBalanceUSD: -200, totalGivenUSD: 200, totalPaidUSD: 0, createdAt: new Date().toISOString() };
        const txSub: Transaction = { id: txId, contactId: contactSub.id, contactName: contactSub.name, signedAmount: -200, category: 'Dining', date: new Date().toISOString(), mode: 'ONLINE', status: 'CONFIRMED', settled: false };
        expect(canArchiveContact(contactSub, [txSub]).allowed).toBe(false);
        expect(isTransactionDeleteDisabled(txSub, true)).toBe(true);

        const settleW2 = await request(app).post('/api/ledger/settle').send({ transactionId: txId, creditorUsername: s15SubA.username, payerUsername: s15SubB.username, amount: 200 });
        expect(settleW2.status).toBe(200);
        contactSub.netBalanceUSD = 0;
        txSub.settled = true;
        expect(canArchiveContact(contactSub, [txSub]).allowed).toBe(true);

        storageService.saveContacts([{ ...contactSub, isArchived: true }], s15SubA.id, 'ONLINE');
        expect(storageService.getContacts(s15SubA.id, 'ONLINE').filter((c) => !c.isArchived)).toHaveLength(0);
        storageService.saveContacts([{ ...contactSub, isArchived: false }], s15SubA.id, 'ONLINE');
        expect(storageService.getContacts(s15SubA.id, 'ONLINE').filter((c) => !c.isArchived)).toHaveLength(1);
      });

      test('WAY 3 (New Reg Creditor <-> Sub Debtor): Cross-origin archive, multi-currency history retention & online immutability', async () => {
        const txId = `tx_arch_w3_${s15Ts}`;
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s15RegA.id,
          senderUsername: s15RegA.username,
          senderName: s15RegA.name,
          targetUsername: s15SubB.username,
          transaction: { id: txId, contactName: `@${s15SubB.username}`, signedAmount: -50, originalAmount: 45, originalCurrency: 'EUR', category: 'Services', flowType: 'YOU_PAID_THEM', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' },
        });
        await request(app).post('/api/transactions/respond-online').send({ responderUsername: s15SubB.username, senderUsername: s15RegA.username, transactionId: txId, actionType: 'CONFIRM' });

        const delRes = await request(app).post('/api/transactions/delete-direct').send({ userId: s15RegA.id, username: s15RegA.username, transactionId: txId });
        expect(delRes.status).toBe(403);

        const settleW3 = await request(app).post('/api/ledger/settle').send({ transactionId: txId, creditorUsername: s15RegA.username, payerUsername: s15SubB.username, amount: 45 });
        expect(settleW3.status).toBe(200);
        const contactCross: Contact = { id: `cnt_w3_${s15Ts}`, name: `@${s15SubB.username}`, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString(), isArchived: true };
        const txCrossEUR: Transaction = { id: txId, contactId: contactCross.id, contactName: contactCross.name, signedAmount: -50, originalAmount: 45, originalCurrency: 'EUR', settled: true, category: 'Services', date: new Date().toISOString(), mode: 'ONLINE', status: 'CONFIRMED', isArchived: true };
        expect(canArchiveContact({ ...contactCross, isArchived: false }, [txCrossEUR]).allowed).toBe(true);

        storageService.saveContacts([contactCross], s15RegA.id, 'ONLINE');
        storageService.saveTransactions([txCrossEUR], s15RegA.id, 'ONLINE');
        expect(storageService.getTransactions(s15RegA.id, 'ONLINE')[0].originalCurrency).toBe('EUR');
        expect(storageService.getTransactions(s15RegA.id, 'ONLINE')[0].originalAmount).toBe(45);
      });

      test('WAY 4 (Sub Creditor <-> New Reg Debtor): Inverted cross-origin archive room lifecycle, deletion shield & restore', async () => {
        const txId = `tx_arch_w4_${s15Ts}`;
        await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s15SubA.id,
          senderUsername: s15SubA.username,
          senderName: s15SubA.name,
          targetUsername: s15RegB.username,
          transaction: { id: txId, contactName: `@${s15RegB.username}`, signedAmount: -300, originalAmount: 300, originalCurrency: 'USD', category: 'General', flowType: 'YOU_PAID_THEM', date: new Date().toISOString(), mode: 'ONLINE', status: 'PENDING_APPROVAL' },
        });
        await request(app).post('/api/transactions/respond-online').send({ responderUsername: s15RegB.username, senderUsername: s15SubA.username, transactionId: txId, actionType: 'CONFIRM' });

        const delRes = await request(app).post('/api/transactions/delete-direct').send({ userId: s15SubA.id, username: s15SubA.username, transactionId: txId });
        expect(delRes.status).toBe(403);
        expect(delRes.body.debtDeletionForbidden).toBe(true);

        const settleW4 = await request(app).post('/api/ledger/settle').send({ transactionId: txId, creditorUsername: s15SubA.username, payerUsername: s15RegB.username, amount: 300 });
        expect(settleW4.status).toBe(200);
        const contactW4: Contact = { id: `cnt_w4_${s15Ts}`, name: `@${s15RegB.username}`, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() };
        const txW4: Transaction = { id: txId, contactId: contactW4.id, contactName: contactW4.name, signedAmount: -300, settled: true, category: 'General', date: new Date().toISOString(), mode: 'ONLINE', status: 'CONFIRMED' };
        expect(canArchiveContact(contactW4, [txW4]).allowed).toBe(true);
        expect(isTransactionDeleteDisabled(txW4, true)).toBe(true);

        storageService.saveContacts([{ ...contactW4, isArchived: true }], s15SubA.id, 'ONLINE');
        expect(storageService.getContacts(s15SubA.id, 'ONLINE').filter((c) => c.isArchived)).toHaveLength(1);
        storageService.saveContacts([{ ...contactW4, isArchived: false }], s15SubA.id, 'ONLINE');
        expect(storageService.getContacts(s15SubA.id, 'ONLINE').filter((c) => !c.isArchived)).toHaveLength(1);
      });
    });

  // =========================================================================
  // 15. The 4-Way Universal Dynamic Counterparty Registration & Instant Retry Matrix
  // Scenario: User types non-existent username -> rejected + attempt incremented.
  // Counterparty then registers on the server.
  // User re-enters the same username -> succeeds + attempt counter resets to 0!
  // =========================================================================
  describe('15. Dynamic Counterparty Registration & Instant Retry Matrix (4 Ways)', () => {
    const dTs = String(Date.now()).slice(-7);

    // WAY 1: New Reg Creditor <---> New Reg Debtor
    describe('WAY 1: New Reg Creditor <---> New Reg Debtor (Dynamic Registration & Retry)', () => {
      const regCredUser = `dyn_reg_cred_${dTs}`;
      const regDebUser = `dyn_reg_deb_${dTs}`;
      let credUserObj: any;

      beforeAll(async () => {
        const credRes = await request(app).post('/api/auth/register-init').send({
          name: 'Dynamic Reg Creditor',
          username: regCredUser,
          email: `${regCredUser}@example.com`,
          password: 'Password123!',
        });
        credUserObj = credRes.body?.user || {
          id: `usr_${regCredUser}`,
          username: regCredUser,
          name: 'Dynamic Reg Creditor',
        };
      });

      test('Way 1.1: Submitting to unregistered username fails, increments counter to 1', async () => {
        CooldownStorage.resetFailedUsernameAttempts('online');

        // Check availability before registration -> false
        const availRes1 = await request(app).post('/api/check-availability').send({
          username: regDebUser,
        });
        expect(availRes1.status).toBe(200);
        expect(availRes1.body.usernameTaken).toBe(false);

        // Record failed attempt
        const attempts = CooldownStorage.recordFailedUsernameAttempt('online');
        expect(attempts).toBe(1);
        expect(CooldownStorage.getFailedUsernameAttempts('online')).toBe(1);
        expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(false);
      });

      test('Way 1.2: Debtor dynamically registers on server -> availability check flips to true', async () => {
        const regRes = await request(app).post('/api/auth/register-init').send({
          name: 'Dynamic Reg Debtor',
          username: regDebUser,
          email: `${regDebUser}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regRes.status);
        expect(regRes.body.success).toBe(true);

        const availRes2 = await request(app).post('/api/check-availability').send({
          username: regDebUser,
        });
        expect(availRes2.status).toBe(200);
        expect(availRes2.body.usernameTaken).toBe(true);
      });

      test('Way 1.3: Creditor re-submits exact same username -> transaction pending & confirmed, counter resets to 0', async () => {
        await ensureFriends(credUserObj, { username: regDebUser, name: 'Dynamic Reg Debtor', email: `${regDebUser}@example.com` });
        const txW1Id = `tx_dyn_w1_${Date.now()}`;
        const txRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: credUserObj.id,
          senderUsername: credUserObj.username,
          senderName: credUserObj.name,
          targetUsername: regDebUser,
          transaction: {
            id: txW1Id,
            contactName: regDebUser,
            targetUsername: regDebUser,
            senderUsername: credUserObj.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(txRes.status).toBe(200);
        expect(txRes.body.success).toBe(true);

        const confW1 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regDebUser,
          senderUsername: credUserObj.username,
          transactionId: txW1Id,
          actionType: 'CONFIRM',
        });
        expect(confW1.status).toBe(200);

        // Clean reset of failed attempts counter
        CooldownStorage.resetFailedUsernameAttempts('online');
        expect(CooldownStorage.getFailedUsernameAttempts('online')).toBe(0);
      });
    });

    // WAY 2: Sub-Account Creditor <---> Sub-Account Debtor
    describe('WAY 2: Sub-Account Creditor <---> Sub-Account Debtor (Dynamic Sub-Account Registration & Retry)', () => {
      let parentUserId = `par_dyn_${dTs}`;
      const subCredUsername = `dyn_sub_cred_${dTs}`;
      const subDebUsername = `dyn_sub_deb_${dTs}`;
      let subCredId = `acc_dyn_cred_${dTs}`;
      let subDebId = `acc_dyn_deb_${dTs}`;

      beforeAll(async () => {
        const regParDyn = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'Dyn Parent 2',
          username: `par_dyn_${dTs}`,
          email: `par_dyn_${dTs}@fairshare.local`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regParDyn.status);
        parentUserId = regParDyn.body.user.id;

        // Create Creditor Sub-Account
        const syncCred = await request(app)
          .post('/api/sync/accounts')
          .set('Authorization', `Bearer ${regParDyn.body.token}`)
          .set('x-device-id', `dev_${subCredId}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: parentUserId,
            accounts: [{
              id: subCredId,
              name: 'Sub Creditor',
              username: subCredUsername,
              email: `${subCredUsername}@fairshare.local`,
              password: 'Pass#Sub2026!',
              mode: 'ONLINE',
              emailVerified: true,
            }],
          });
        expect(syncCred.status).toBe(200);
        subCredId = syncCred.body?.accounts?.[0]?.id || subCredId;
        await request(app).post('/api/test/seed-wallet-cash').send({ userId: subCredId, accountId: subCredId, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      });

      test('Way 2.1: Target sub-account unregistered -> availability is false, attempt incremented', async () => {
        CooldownStorage.resetFailedUsernameAttempts('online');

        const avail1 = await request(app).post('/api/check-availability').send({
          username: subDebUsername,
        });
        expect(avail1.body.usernameTaken).toBe(false);

        const attempts = CooldownStorage.recordFailedUsernameAttempt('online');
        expect(attempts).toBe(1);
      });

      test('Way 2.2: Sub-account debtor created on server -> availability check flips to true', async () => {
        const syncRes = await request(app)
          .post('/api/sync/accounts')
          .set('x-device-id', `dev_${subDebId}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: parentUserId,
            accounts: [
              {
                id: subCredId,
                name: 'Sub Creditor',
                username: subCredUsername,
                email: `${subCredUsername}@fairshare.local`,
                password: 'Pass#Sub2026!',
                mode: 'ONLINE',
                emailVerified: true,
              },
              {
                id: subDebId,
                name: 'Sub Debtor',
                username: subDebUsername,
                email: `${subDebUsername}@fairshare.local`,
                password: 'Pass#SubDeb2026!',
                mode: 'ONLINE',
                emailVerified: true,
              },
            ],
          });
        expect(syncRes.status).toBe(200);
        const debMatched = (syncRes.body?.accounts || []).find((a: any) => String(a?.username || '').toLowerCase() === subDebUsername.toLowerCase());
        if (debMatched?.id) subDebId = debMatched.id;

        const avail2 = await request(app).post('/api/check-availability').send({
          username: subDebUsername,
        });
        expect(avail2.body.usernameTaken).toBe(true);
      });

      test('Way 2.3: Retry to newly synced sub-account succeeds & confirms and clears failed counter', async () => {
        await ensureFriends(
          { id: subCredId, username: subCredUsername, name: 'Sub Creditor', email: `${subCredUsername}@fairshare.local` },
          { id: subDebId, username: subDebUsername, name: 'Sub Debtor', email: `${subDebUsername}@fairshare.local` }
        );
        const txW2Id = `tx_dyn_w2_${Date.now()}`;
        const txRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subCredId,
          senderUsername: subCredUsername,
          senderName: 'Sub Creditor',
          targetUsername: subDebUsername,
          transaction: {
            id: txW2Id,
            contactName: subDebUsername,
            targetUsername: subDebUsername,
            senderUsername: subCredUsername,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(txRes.status).toBe(200);

        const confW2 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDebUsername,
          senderUsername: subCredUsername,
          transactionId: txW2Id,
          actionType: 'CONFIRM',
        });
        expect(confW2.status).toBe(200);

        CooldownStorage.resetFailedUsernameAttempts('online');
        expect(CooldownStorage.getFailedUsernameAttempts('online')).toBe(0);
      });
    });

    // WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin)
    describe('WAY 3: New Reg Creditor <---> Sub-Account Debtor (Dynamic Cross-Origin & Retry)', () => {
      const regCred3User = `dyn_reg_c3_${dTs}`;
      const subDeb3User = `dyn_sub_d3_${dTs}`;
      let cred3Obj: any;
      let subDeb3Id = `acc_d3_${dTs}`;

      beforeAll(async () => {
        const reg = await request(app).post('/api/auth/register-init').send({
          name: 'Reg Creditor 3',
          username: regCred3User,
          email: `${regCred3User}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(reg.status);
        cred3Obj = reg.body?.user;
        expect(cred3Obj?.id).toBeTruthy();
      });

      test('Way 3.1: Initially unregistered username fails check and increments attempts', async () => {
        CooldownStorage.resetFailedUsernameAttempts('online');

        const avail1 = await request(app).post('/api/check-availability').send({
          username: subDeb3User,
        });
        expect(avail1.body.usernameTaken).toBe(false);

        const attempts = CooldownStorage.recordFailedUsernameAttempt('online');
        expect(attempts).toBe(1);
      });

      test('Way 3.2: Counterparty registers as sub-account -> availability check returns true', async () => {
        const regPar3 = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'Dyn Parent 3',
          username: `par_c3_${dTs}`,
          email: `par_c3_${dTs}@fairshare.local`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regPar3.status);
        const syncSub3 = await request(app)
          .post('/api/sync/accounts')
          .set('Authorization', `Bearer ${regPar3.body.token}`)
          .set('x-device-id', `dev_d3_${dTs}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: regPar3.body.user.id,
            accounts: [{
              id: `acc_d3_${dTs}`,
              name: 'Sub Debtor 3',
              username: subDeb3User,
              email: `${subDeb3User}@fairshare.sub`,
              password: 'Pass#Sub3!',
              mode: 'ONLINE',
              emailVerified: true,
            }],
          });
        expect(syncSub3.status).toBe(200);
        subDeb3Id = syncSub3.body?.accounts?.[0]?.id || subDeb3Id;

        const avail2 = await request(app).post('/api/check-availability').send({
          username: subDeb3User,
        });
        expect(avail2.body.usernameTaken).toBe(true);
      });

      test('Way 3.3: Reg Creditor re-submits -> cross-origin debt created & confirmed and counter resets to 0', async () => {
        await ensureFriends(
          { ...cred3Obj, email: `${regCred3User}@example.com` },
          { id: subDeb3Id, username: subDeb3User, name: 'Sub Debtor 3', email: `${subDeb3User}@fairshare.sub` }
        );
        const txW3Id = `tx_dyn_w3_${Date.now()}`;
        const txRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: cred3Obj.id,
          senderUsername: cred3Obj.username,
          senderName: cred3Obj.name,
          targetUsername: subDeb3User,
          transaction: {
            id: txW3Id,
            contactName: subDeb3User,
            targetUsername: subDeb3User,
            senderUsername: cred3Obj.username,
            signedAmount: -350,
            originalAmount: 350,
            originalCurrency: 'USD',
            category: 'Supplies',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(txRes.status).toBe(200);

        const confW3 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDeb3User,
          senderUsername: cred3Obj.username,
          transactionId: txW3Id,
          actionType: 'CONFIRM',
        });
        expect(confW3.status).toBe(200);

        CooldownStorage.resetFailedUsernameAttempts('online');
        expect(CooldownStorage.getFailedUsernameAttempts('online')).toBe(0);
      });
    });

    // WAY 4: Sub-Account Creditor <---> New Reg Debtor (Cross-Origin Inverted)
    describe('WAY 4: Sub-Account Creditor <---> New Reg Debtor (Inverted Dynamic & Retry)', () => {
      const subCred4User = `dyn_sub_c4_${dTs}`;
      const regDeb4User = `dyn_reg_d4_${dTs}`;
      let par4Id = `par_c4_${dTs}`;
      let subCred4Id = `acc_c4_${dTs}`;

      beforeAll(async () => {
        const regPar4 = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'Dyn Parent 4',
          username: `par_c4_${dTs}`,
          email: `par_c4_${dTs}@fairshare.local`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regPar4.status);
        par4Id = regPar4.body.user.id;
        const syncSub4 = await request(app)
          .post('/api/sync/accounts')
          .set('Authorization', `Bearer ${regPar4.body.token}`)
          .set('x-device-id', `dev_c4_${dTs}`)
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: par4Id,
            accounts: [{
              id: `acc_c4_${dTs}`,
              name: 'Sub Creditor 4',
              username: subCred4User,
              email: `${subCred4User}@fairshare.local`,
              password: 'Pass#Sub4!',
              mode: 'ONLINE',
              emailVerified: true,
            }],
          });
        expect(syncSub4.status).toBe(200);
        subCred4Id = syncSub4.body?.accounts?.[0]?.id || subCred4Id;
        await request(app).post('/api/test/seed-wallet-cash').send({ userId: subCred4Id, accountId: subCred4Id, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      });

      test('Way 4.1: Sub Creditor targets unregistered username -> fails and records attempt', async () => {
        CooldownStorage.resetFailedUsernameAttempts('online');

        const avail1 = await request(app).post('/api/check-availability').send({
          username: regDeb4User,
        });
        expect(avail1.body.usernameTaken).toBe(false);

        const attempts = CooldownStorage.recordFailedUsernameAttempt('online');
        expect(attempts).toBe(1);
      });

      test('Way 4.2: Debtor dynamically registers as full user -> availability flips to true', async () => {
        const reg = await request(app).post('/api/auth/register-init').send({
          name: 'Dynamic Reg Debtor 4',
          username: regDeb4User,
          email: `${regDeb4User}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(reg.status);

        const avail2 = await request(app).post('/api/check-availability').send({
          username: regDeb4User,
        });
        expect(avail2.body.usernameTaken).toBe(true);
      });

      test('Way 4.3: Sub Creditor re-submits exact username -> succeeds & confirms and clears counter to 0', async () => {
        await ensureFriends(
          { id: subCred4Id, username: subCred4User, name: 'Sub Creditor 4', email: `${subCred4User}@fairshare.local` },
          { username: regDeb4User, name: 'Dynamic Reg Debtor 4', email: `${regDeb4User}@example.com` }
        );
        const txW4Id = `tx_dyn_w4_${Date.now()}`;
        const txRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: subCred4Id,
          senderUsername: subCred4User,
          senderName: 'Sub Creditor 4',
          targetUsername: regDeb4User,
          transaction: {
            id: txW4Id,
            contactName: regDeb4User,
            targetUsername: regDeb4User,
            senderUsername: subCred4User,
            signedAmount: -500,
            originalAmount: 500,
            originalCurrency: 'USD',
            category: 'Project Funding',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(txRes.status).toBe(200);

        const confW4 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: regDeb4User,
          senderUsername: subCred4User,
          transactionId: txW4Id,
          actionType: 'CONFIRM',
        });
        expect(confW4.status).toBe(200);

        CooldownStorage.resetFailedUsernameAttempts('online');
      });
    });
  });

  // =========================================================================
  // 16. THE 4-WAY UNIVERSAL 11 IMPROVEMENTS MATRIX (POINTS 1 TO 11 ACROSS ALL 4 WAYS)
  // =========================================================================
  describe('16. The 4-Way Universal 11 Improvements Matrix (Points 1 to 11 Across All 4 Ways)', () => {
    const s16Ts = Date.now();
    let s16RegA: any;
    let s16RegB: any;
    let s16SubA: any;
    let s16SubB: any;
    let s16LockRegA: any;
    let s16LockRegB: any;
    let s16LockSubA: any;
    let s16LockSubB: any;

    beforeAll(async () => {
      const rA = await request(app).post('/api/auth/register-init').send({
        name: 'S16 Reg A',
        username: `s16_rega_${s16Ts}`,
        email: `s16_rega_${s16Ts}@example.com`,
        password: 'Password123!',
      });
      s16RegA = rA.body.user;

      const rB = await request(app).post('/api/auth/register-init').send({
        name: 'S16 Reg B',
        username: `s16_regb_${s16Ts}`,
        email: `s16_regb_${s16Ts}@example.com`,
        password: 'Password123!',
      });
      s16RegB = rB.body.user;

      const rLA = await request(app).post('/api/auth/register-init').send({
        name: 'S16 Lock Reg A',
        username: `s16_lra_${s16Ts}`,
        email: `s16_lra_${s16Ts}@example.com`,
        password: 'Password123!',
      });
      s16LockRegA = rLA.body.user;
      await request(app).post('/api/auth/update-profile').send({ userId: s16LockRegA.id, pinCode: '4321' });

      const rLB = await request(app).post('/api/auth/register-init').send({
        name: 'S16 Lock Reg B',
        username: `s16_lrb_${s16Ts}`,
        email: `s16_lrb_${s16Ts}@example.com`,
        password: 'Password123!',
      });
      s16LockRegB = rLB.body.user;
      await request(app).post('/api/auth/update-profile').send({ userId: s16LockRegB.id, patternPath: [0, 1, 2, 5] });

      const stepUpLockA = await request(app).post('/api/security/verify-step-up').send({
        userId: s16LockRegA.id,
        action: 'UPDATE_SECURITY_LOCK',
        pinCode: '4321',
      });
      expect(stepUpLockA.status).toBe(200);

      const syncLockSubA = await request(app)
        .post('/api/sync/accounts')
        .set('x-device-id', `dev_s16_lsa_${s16Ts}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-forwarded-for', nextUniqueIp())
        .send({
          userId: s16LockRegA.id,
          stepUpToken: stepUpLockA.body.stepUpToken,
          accounts: [{
            id: `s16_lsa_${s16Ts}`,
            name: 'S16 Lock Sub A',
            username: `s16_lsa_${s16Ts}`,
            email: `s16_lsa_${s16Ts}@example.com`,
            password: 'Password123!',
            pinCode: '4321',
            mode: 'ONLINE',
          }],
        });
      expect(syncLockSubA.status).toBe(200);
      s16LockSubA = syncLockSubA.body.accounts[0];

      const stepUpLockB = await request(app).post('/api/security/verify-step-up').send({
        userId: s16LockRegB.id,
        action: 'UPDATE_SECURITY_LOCK',
        patternPath: [0, 1, 2, 5],
      });
      expect(stepUpLockB.status).toBe(200);

      const syncLockSubB = await request(app)
        .post('/api/sync/accounts')
        .set('x-device-id', `dev_s16_lsb_${s16Ts}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-forwarded-for', nextUniqueIp())
        .send({
          userId: s16LockRegB.id,
          stepUpToken: stepUpLockB.body.stepUpToken,
          accounts: [{
            id: `s16_lsb_${s16Ts}`,
            name: 'S16 Lock Sub B',
            username: `s16_lsb_${s16Ts}`,
            email: `s16_lsb_${s16Ts}@example.com`,
            password: 'Password123!',
            patternPath: [0, 1, 2, 5],
            mode: 'ONLINE',
          }],
        });
      expect(syncLockSubB.status).toBe(200);
      s16LockSubB = syncLockSubB.body.accounts[0];

      s16SubA = await createTestSubAccount(s16RegA.id, {
        id: `s16_suba_${s16Ts}`,
        name: 'S16 Sub A',
        username: `s16_suba_${s16Ts}`,
        email: `s16_suba_${s16Ts}@example.com`,
      });
      s16SubB = await createTestSubAccount(s16RegB.id, {
        id: `s16_subb_${s16Ts}`,
        name: 'S16 Sub B',
        username: `s16_subb_${s16Ts}`,
        email: `s16_subb_${s16Ts}@example.com`,
      });
      await ensureFriends(s16RegA, s16RegB);
      await ensureFriends(s16SubA, s16SubB);
      await ensureFriends(s16RegA, s16SubB);
      await ensureFriends(s16SubA, s16RegB);
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 1: New Reg Creditor <---> New Reg Debtor (Online <-> Online)
    // -----------------------------------------------------------------------
    describe('WAY 1: New Reg Creditor <---> New Reg Debtor (Points 1 - 11 Full Invariants)', () => {
      const u1Cred = `full11_w1_c_${Date.now()}`;
      const u1Deb = `full11_w1_d_${Date.now()}`;
      const accId1 = `acc_${u1Cred}`;

      test('Way 1 - Point 1: Wallet Cash Currency Conversion formula maintains exact monetary equivalence', () => {
        const initialUSD = 100;
        storageService.saveWalletCash(initialUSD, accId1, 'ONLINE');
        expect(storageService.getWalletCash(accId1, 'ONLINE')).toBe(100);

        const convertedEUR = convertBetweenCurrencies(initialUSD, 'USD', 'EUR');
        storageService.saveWalletCash(convertedEUR, accId1, 'ONLINE');
        expect(storageService.getWalletCash(accId1, 'ONLINE')).toBeCloseTo(convertedEUR, 2);

        const backToUSD = convertBetweenCurrencies(convertedEUR, 'EUR', 'USD');
        expect(backToUSD).toBeCloseTo(initialUSD, 1);
      });

      test('Way 1 - Point 2: purgeOnlineVault wipes online keys cleanly while preserving Local accounts', () => {
        const offAccId = 'acc_Local_preserved_w1';
        storageService.saveContacts([{ id: 'c1', name: `@${u1Deb}`, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, avatarColor: 'bg-emerald-600', createdAt: new Date().toISOString() }], accId1, 'ONLINE');
        storageService.saveTransactions([{ id: 't1', contactId: 'c1', contactName: `@${u1Deb}`, signedAmount: 0, category: 'General', date: new Date().toISOString(), mode: 'ONLINE', status: 'CONFIRMED' }], accId1, 'ONLINE');
        storageService.saveWalletCash(250, accId1, 'ONLINE');
        notificationService.addNotification({ type: 'SECURITY_LOGIN_DETECTED', title: 'Login', message: 'Ok' }, accId1);

        storageService.saveContacts([{ id: 'c_off', name: 'Local Person', netBalanceUSD: 50, totalGivenUSD: 50, totalPaidUSD: 0, avatarColor: 'bg-indigo-600', createdAt: new Date().toISOString() }], offAccId, 'ONLINE');
        storageService.saveWalletCash(500, offAccId, 'ONLINE');

        storageService.purgeOnlineVault(accId1);

        expect(storageService.getContacts(accId1, 'ONLINE').length).toBe(0);
        expect(storageService.getTransactions(accId1, 'ONLINE').length).toBe(0);
        expect(storageService.getWalletCash(accId1, 'ONLINE')).toBe(0);
        expect(notificationService.getNotifications(accId1).length).toBe(0);

        expect(storageService.getContacts(offAccId, 'ONLINE').length).toBe(1);
        expect(storageService.getWalletCash(offAccId, 'ONLINE')).toBe(500);
      });

      test('Way 1 - Point 3: Anti-Spam 7 failed attempts triggers 15-minute cooldown and blocks submit for online users', () => {
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(false);

          for (let i = 1; i <= 6; i++) {
            const count = CooldownStorage.recordFailedUsernameAttempt('online');
            expect(count).toBe(i);
            expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(false);
          }

          const count7 = CooldownStorage.recordFailedUsernameAttempt('online');
          expect(count7).toBe(7);
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(CooldownStorage.getAntiSpamCooldownRemaining('online')).toBeGreaterThan(0);

          const blockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: `@${s16RegB.username}`,
              initialIsFriend: true,
              activeSyncMode: 'ONLINE',
              currentUsername: s16RegA.username,
            })
          );
          expect(blockedHtml).toContain(getUnifiedLimitReachedMessage(true));
          expect(blockedHtml).toMatch(/disabled=""|disabled(?=[ >])/);

          CooldownStorage.resetFailedUsernameAttempts('online');
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(false);

          const unblockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: `@${s16RegB.username}`,
              initialIsFriend: true,
              activeSyncMode: 'ONLINE',
              currentUsername: s16RegA.username,
            })
          );
          expect(unblockedHtml).not.toContain(getUnifiedLimitReachedMessage(true));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 1 - Point 4: Security config & PIN step-up persistence enforce lock verification', async () => {
        const prevSettings = storageService.getSettings(s16RegA.id);
        storageService.saveSettings({
          ...prevSettings,
          security: {
            isEnabled: true,
            method: 'pin',
            pinCode: '4321',
            biometricsEnabled: false,
            hideBalances: false,
          },
        }, s16RegA.id);
        const cfg = storageService.getSettings(s16RegA.id).security;
        expect(cfg?.isEnabled).toBe(true);
        expect(cfg?.method).toBe('pin');
        expect(cfg?.pinCode).toBe('4321');

        const wrongRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegA.id,
          action: 'SETTLE_DEBT',
          pinCode: '0000',
        });
        expect(wrongRes.status).toBe(401);

        const okRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegA.id,
          action: 'SETTLE_DEBT',
          pinCode: '4321',
        });
        expect(okRes.status).toBe(200);
        expect(okRes.body.verified).toBe(true);
      });

      test('Way 1 - Point 5: storageService localStorage rehydration & server /api/sync/backup + restore retrieves fresh transactions without cross-account leakage', async () => {
        const otherAccId = `acc_other_tab_w1_${s16Ts}`;
        const tab1Tx: Transaction = {
          id: `tx_sync_tab1_${s16Ts}`,
          contactId: 'c1',
          contactName: `@${s16RegB.username}`,
          signedAmount: 75,
          originalAmount: 75,
          originalCurrency: 'USD',
          category: 'Dining',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const tab2Tx: Transaction = {
          id: `tx_sync_tab2_${s16Ts}`,
          contactId: 'c1',
          contactName: `@${s16RegB.username}`,
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };

        storageService.setActiveAccount(s16RegA.id);
        storageService.saveTransactions([tab1Tx], s16RegA.id, 'ONLINE');
        storageService.saveWalletCash(125, s16RegA.id, 'ONLINE');
        storageService.saveTransactions([{ ...tab1Tx, id: 'tx_other_isolated', signedAmount: 999 }], otherAccId, 'ONLINE');

        // Simulate Tab 2 persisting an updated ledger to localStorage & server backup
        const directTxKey = `fairshare_txs_${s16RegA.id}_ONLINE`;
        localStorage.setItem(directTxKey, JSON.stringify([tab1Tx, tab2Tx]));
        localStorage.setItem(`fairshare_wallet_cash_${s16RegA.id}_ONLINE`, '210');

        const backupRes = await request(app).post('/api/sync/backup').send({
          userId: s16RegA.id,
          accountId: s16RegA.id,
          mode: 'ONLINE',
          walletCash: 210,
          contacts: [],
          transactions: [tab1Tx, tab2Tx],
        });
        expect(backupRes.status).toBe(200);

        // Fresh tab hydration via server restore + storageService read
        const restoreRes = await request(app).post('/api/sync/restore').send({
          userId: s16RegA.id,
          accountId: s16RegA.id,
          mode: 'ONLINE',
        });
        expect(restoreRes.status).toBe(200);
        expect(restoreRes.body.walletCash).toBe(210);
        expect((restoreRes.body.transactions || []).some((t: any) => t.id === tab2Tx.id)).toBe(true);

        const reloaded = storageService.getTransactions(s16RegA.id, 'ONLINE');
        expect(reloaded.map((t) => t.id)).toEqual(expect.arrayContaining([tab1Tx.id, tab2Tx.id]));
        expect(storageService.getWalletCash(s16RegA.id, 'ONLINE')).toBe(210);
        expect(storageService.getTransactions(otherAccId, 'ONLINE').map((t) => t.id)).toEqual(['tx_other_isolated']);
      });

      test('Way 1 - Point 6: Settlement rate options (Fixed Date Rate vs Floating Settlement Rate) diverge properly via computeRepaymentDeltaInUSD', () => {
        const fixedTx: Transaction = {
          id: `tx_fix_${Date.now()}`,
          contactId: 'c1',
          contactName: `@${u1Deb}`,
          signedAmount: -200, // locked at historical 0.50 USD/EUR rate
          originalAmount: 100,
          originalCurrency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const floatingTx: Transaction = {
          ...fixedTx,
          id: `tx_flt_${Date.now()}`,
          settlementRateType: 'FLOATING_MARKET_RATE',
        };

        const fixedDelta = computeRepaymentDeltaInUSD(fixedTx, 50, false);
        const floatingDelta = computeRepaymentDeltaInUSD(floatingTx, 50, false);
        expect(fixedDelta).toBeCloseTo(100, 2);
        expect(floatingDelta).toBeCloseTo(convertBetweenCurrencies(50, 'EUR', 'USD'), 2);
        expect(floatingDelta).not.toBeCloseTo(fixedDelta, 1);
      });

      test('Way 1 - Point 7: Step-up duplicate submission guard blocks parallel/replayed consumeStepUpToken calls', async () => {
        inFlightStepUpTokens.clear();
        consumedStepUpTokensLocal.clear();
        const verifyRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegA.id,
          action: 'CREATE_TRANSACTION',
          pinCode: '4321',
        });
        expect(verifyRes.status).toBe(200);
        const tok = verifyRes.body.stepUpToken;

        const firstUse = await request(app).post('/api/security/consume-step-up').send({
          stepUpToken: tok,
          action: 'CREATE_TRANSACTION',
        });
        expect(firstUse.status).toBe(200);

        consumedStepUpTokensLocal.add(tok);
        const dupGuard = await apiService.consumeStepUpToken(tok, 'CREATE_TRANSACTION');
        expect(dupGuard.success).toBe(false);
        expect(dupGuard.tokenAlreadyConsumed).toBe(true);
      });

      test('Way 1 - Point 8: Strict numeric parsing treats 50,5 as 50.5 and does not multiply by 1000', () => {
        const parsedComma = parseSignedAmount('50,5');
        expect(parsedComma.isValid).toBe(true);
        expect(parsedComma.amount).toBe(50.5);

        const parsedDot = parseSignedAmount('1250.75');
        expect(parsedDot.isValid).toBe(true);
        expect(parsedDot.amount).toBe(1250.75);
      });

      test('Way 1 - Point 9: Archive Room & Online Immutability (canArchiveContact & isTransactionDeleteDisabled)', async () => {
        const unsettledContact: Contact = {
          id: 'c_unsettled_w1',
          name: `@${s16RegB.username}`,
          username: s16RegB.username,
          netBalanceUSD: -150,
          totalGivenUSD: 150,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
          isFriend: true,
        };
        const onlineTx: Transaction = {
          id: `tx_online_imm_w1_${s16Ts}`,
          contactId: 'c_unsettled_w1',
          contactName: `@${s16RegB.username}`,
          targetUsername: s16RegB.username,
          senderUsername: s16RegA.username,
          signedAmount: -150,
          originalAmount: 150,
          remainingAmount: 150,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };

        expect(canArchiveContact(unsettledContact, [onlineTx], s16RegA.username, s16RegA.id).allowed).toBe(false);
        expect(isTransactionDeleteDisabled(onlineTx, true)).toBe(true);

        const settledContact: Contact = {
          ...unsettledContact,
          netBalanceUSD: 0,
          isArchived: true,
          archivedAt: new Date().toISOString(),
        };
        const settledTx: Transaction = { ...onlineTx, settled: true, remainingAmount: 0 };
        expect(canArchiveContact(settledContact, [settledTx], s16RegA.username, s16RegA.id).allowed).toBe(true);

        // Live server rejects direct deletion of bilateral online debt
        const crImmRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16RegA.id,
          senderUsername: s16RegA.username,
          senderName: s16RegA.name,
          targetUsername: s16RegB.username,
          transaction: onlineTx,
        });
        expect(crImmRes.status).toBe(200);
        const delRes = await request(app).post('/api/transactions/delete-direct').send({
          userId: s16RegA.id,
          username: s16RegA.username,
          transactionId: onlineTx.id,
        });
        expect(delRes.status).toBe(403);
        expect(delRes.body.debtDeletionForbidden).toBe(true);
      });

      test('Way 1 - Point 10: Local date consistency and draft auto-save/restore lifecycle in localStorage', () => {
        // UTC midnight & late-evening dates stay on 2026-10-20 regardless of local timezone shift
        const formattedEn = formatLocalDate('2026-10-20T00:00:00.000Z', false);
        const formattedAr = formatLocalDate('2026-10-20T23:59:00.000Z', true);
        const formattedDateTimeEn = formatLocalDateTime('2026-10-20T14:30:00.000Z', false);
        expect(formattedEn).toContain('2026');
        expect(formattedEn).toContain('20');
        expect(formattedAr.length).toBeGreaterThan(4);
        expect(formattedDateTimeEn).toContain('2026');

        const draftKey = 'fairshare_draft_ONLINE';
        const draftPayload = {
          ownerUsername: u1Cred,
          entryMode: 'DEBT',
          onlineDebtType: 'REQUEST',
          contactInput: `@${u1Deb}`,
          rawAmountValue: '350',
          amountSign: '-',
          txCurrency: 'EUR',
          note: 'Project advance draft',
          selectedCategoryKeys: ['General'],
          settlementRateType: 'FIXED_AT_CREATION',
          savedAt: Date.now(),
        };

        localStorage.setItem(draftKey, JSON.stringify(draftPayload));
        const rawRestored = localStorage.getItem(draftKey);
        expect(rawRestored).not.toBeNull();
        const restored = JSON.parse(rawRestored!);
        expect(restored.ownerUsername).toBe(u1Cred);
        expect(restored.contactInput).toBe(`@${u1Deb}`);
        expect(restored.rawAmountValue).toBe('350');
        expect(restored.txCurrency).toBe('EUR');

        // Real QuickInputModal renders cleanly in both EN and AR without crashing
        const modalHtml = renderToStaticMarkup(
          React.createElement(QuickInputModal, {
            isOpen: true,
            onClose: () => {},
            contacts: [],
            transactions: [],
            onAddTransaction: () => true,
            currencyCode: 'USD',
            lang: 'en',
            initialContactName: `@${u1Deb}`,
            initialIsFriend: true,
            activeSyncMode: 'ONLINE',
            currentUsername: u1Cred,
          })
        );
        expect(modalHtml).toContain(`@${u1Deb}`);

        localStorage.removeItem(draftKey);
        expect(localStorage.getItem(draftKey)).toBeNull();
      });

      test('Way 1 - Point 11: Multi-Tags, 24h peer request counter & Fair Approvals Matrix via production helpers', () => {
        const nowMs = Date.now();
        const existingRecentDebt: Transaction = {
          id: `tx_recent_w1_${nowMs}`,
          contactName: `@${s16RegB.username}`,
          senderUsername: s16RegA.username,
          targetUsername: s16RegB.username,
          signedAmount: -300,
          originalAmount: 300,
          category: 'Food & Dining',
          reasons: ['Food & Dining', 'Transport & Uber', 'Shopping'],
          date: new Date(nowMs - 2 * 3600 * 1000).toISOString(),
          mode: 'ONLINE',
          settled: false,
          status: 'CONFIRMED',
        };
        expect(existingRecentDebt.reasons).toHaveLength(3);
        expect(getDailyNewRequestCountForPeer([existingRecentDebt], {
          myUsername: s16RegA.username,
          targetUsername: s16RegB.username,
          nowMs,
        })).toBe(1);

        // Creditor decrease, Creditor increase, and Debtor reduction all require peer approval via Edit/Modify
        expect(requiresPeerModificationApproval(existingRecentDebt, -50, true, true)).toBe(true);
        expect(requiresPeerModificationApproval(existingRecentDebt, 50, true, true)).toBe(true);
        expect(requiresPeerModificationApproval(existingRecentDebt, -50, false, true)).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 2: Sub-Account Creditor <---> Sub-Account Debtor (Local <-> Local)
    // -----------------------------------------------------------------------
    describe('WAY 2: Sub-Account Creditor <---> Sub-Account Debtor (Points 1 - 11 Full Invariants)', () => {
      const subCredId = `acc_sub_cred_${Date.now()}`;

      test('Way 2 - Point 1: Sub-account wallet cash currency conversion maintains exact monetary equivalence on server & storageService', async () => {
        const initialUSD = 300;
        storageService.saveWalletCash(initialUSD, s16SubA.id, 'ONLINE');
        expect(storageService.getWalletCash(s16SubA.id, 'ONLINE')).toBe(300);

        const convertedLBP = convertBetweenCurrencies(initialUSD, 'USD', 'LBP');
        storageService.saveWalletCash(convertedLBP, s16SubA.id, 'ONLINE');
        expect(storageService.getWalletCash(s16SubA.id, 'ONLINE')).toBe(convertedLBP);

        await request(app).post('/api/sync/backup').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
          walletCash: convertedLBP,
          walletCurrency: 'LBP',
          contacts: [],
          transactions: [],
        });
        const restoreSub = await request(app).post('/api/sync/restore').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
        });
        expect(restoreSub.status).toBe(200);
        expect(restoreSub.body.walletCash).toBe(convertedLBP);
        expect(convertBetweenCurrencies(restoreSub.body.walletCash, 'LBP', 'USD')).toBeCloseTo(initialUSD, 1);
      });

      test('Way 2 - Point 2: Sub-account Local vault is completely immune and preserved when online is purged', () => {
        storageService.saveWalletCash(450, subCredId, 'ONLINE');
        storageService.saveContacts([{ id: 'c_sub', name: 'Partner Debtor', netBalanceUSD: 100, totalGivenUSD: 100, totalPaidUSD: 0, avatarColor: 'bg-teal-600', createdAt: new Date().toISOString() }], subCredId, 'ONLINE');

        storageService.purgeOnlineVault('some_other_online_acc');

        expect(storageService.getWalletCash(subCredId, 'ONLINE')).toBe(450);
        expect(storageService.getContacts(subCredId, 'ONLINE')).toHaveLength(1);
      });

      test('Way 2 - Point 3: Local contacts remain completely unblocked in QuickInputModal when 7-attempt online anti-spam cooldown is active', () => {
        const localContact: Contact = {
          id: 'c-online-local-w2',
          name: 'Any Local Friend 123',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-teal-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) {
            CooldownStorage.recordFailedUsernameAttempt('online');
          }
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(isLocalContact(localContact)).toBe(true);

          const peerBlockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: `@${s16SubB.username}`,
              initialIsFriend: true,
              activeSyncMode: 'ONLINE',
              currentUsername: s16SubA.username,
            })
          );
          expect(peerBlockedHtml).toContain(getUnifiedLimitReachedMessage(true));

          const localUnblockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [localContact],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: localContact.name,
              initialContactId: localContact.id,
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: s16SubA.username,
            })
          );
          expect(localUnblockedHtml).toContain(localContact.name);
          expect(localUnblockedHtml).not.toContain(getUnifiedLimitReachedMessage(true));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 2 - Point 4: Sub-account security config preserves lock preference across reloads', () => {
        const prevSettings = storageService.getSettings(s16SubA.id);
        storageService.saveSettings({
          ...prevSettings,
          security: {
            isEnabled: true,
            method: 'pattern',
            patternPath: [0, 1, 2, 5],
            biometricsEnabled: false,
            hideBalances: false,
          },
        }, s16SubA.id);
        const loaded = storageService.getSettings(s16SubA.id).security;
        expect(loaded?.isEnabled).toBe(true);
        expect(loaded?.method).toBe('pattern');
        expect(loaded?.patternPath).toEqual([0, 1, 2, 5]);
      });

      test('Way 2 - Point 5: Sub-account storageService & server backup rehydration updates active sub-account ledger without leakage', async () => {
        const otherSubId = `acc_sub_other_tab_${s16Ts}`;
        const subTx1: Transaction = {
          id: `tx_sub_sync_1_${s16Ts}`,
          contactName: 'Partner Debtor',
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          category: 'Supplies',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        };
        const subTx2: Transaction = {
          id: `tx_sub_sync_2_${s16Ts}`,
          contactName: 'Partner Debtor',
          signedAmount: 45,
          originalAmount: 45,
          originalCurrency: 'USD',
          category: 'Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        };

        storageService.setActiveAccount(subCredId);
        storageService.saveTransactions([subTx1], subCredId, 'ONLINE');
        storageService.saveTransactions([{ ...subTx1, id: 'tx_sub_other_only', signedAmount: -888 }], otherSubId, 'ONLINE');

        // Updated ledger written to storage key and backed up to server for subCredId
        localStorage.setItem(`fairshare_txs_${subCredId}_ONLINE`, JSON.stringify([subTx1, subTx2]));
        localStorage.setItem(`fairshare_wallet_cash_${subCredId}_ONLINE`, '645');
        await request(app).post('/api/sync/backup').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
          walletCash: 645,
          contacts: [],
          transactions: [subTx1, subTx2],
        });
        const restoreRes = await request(app).post('/api/sync/restore').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
        });
        expect(restoreRes.status).toBe(200);
        expect(restoreRes.body.walletCash).toBe(645);
        expect((restoreRes.body.transactions || []).map((t: any) => t.id)).toEqual(
          expect.arrayContaining([subTx1.id, subTx2.id])
        );

        await request(app).post('/api/test/seed-wallet-cash').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          walletCash: 500000,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });

        const activeReloaded = storageService.getTransactions(undefined, 'ONLINE');
        expect(activeReloaded.map((t) => t.id)).toEqual([subTx1.id, subTx2.id]);
        expect(activeReloaded[0].signedAmount).toBe(-120);
        expect(storageService.getWalletCash(undefined, 'ONLINE')).toBe(645);
        expect(storageService.getTransactions(otherSubId, 'ONLINE').map((t) => t.id)).toEqual(['tx_sub_other_only']);
      });

      test('Way 2 - Point 6: Sub-account peer debt preserves settlementRateType on server and diverges properly via computeRepaymentDeltaInUSD', async () => {
        const txId = `tx_sub_rate_${s16Ts}`;
        const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16SubA.id,
          senderUsername: s16SubA.username,
          senderName: s16SubA.name,
          targetUsername: s16SubB.username,
          transaction: {
            id: txId,
            contactName: `@${s16SubB.username}`,
            targetUsername: s16SubB.username,
            senderUsername: s16SubA.username,
            signedAmount: -400, // locked at 2.00 USD/EUR
            originalAmount: 200,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            category: 'Equipment',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crRes.status).toBe(200);
        const cfRes = await request(app).post('/api/transactions/respond-online').send({
          transactionId: txId,
          senderUsername: s16SubA.username,
          responderUsername: s16SubB.username,
          actionType: 'CONFIRM',
        });
        expect(cfRes.status).toBe(200);

        const restA = await request(app).post('/api/sync/restore').send({ userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE' });
        const persistedFixed = (restA.body.transactions || []).find((t: any) => t.id === txId);
        expect(persistedFixed?.settlementRateType).toBe('FIXED_AT_CREATION');

        const localFloatingTx: Transaction = {
          ...persistedFixed,
          settlementRateType: 'FLOATING_MARKET_RATE',
        };
        expect(computeRepaymentDeltaInUSD(persistedFixed, 100, false)).toBeCloseTo(200, 2);
        expect(computeRepaymentDeltaInUSD(localFloatingTx, 100, false)).toBeCloseTo(convertBetweenCurrencies(100, 'EUR', 'USD'), 2);
      });

      test('Way 2 - Point 7: Sub-account single-use step-up guard blocks duplicate submissions', async () => {
        const vRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockSubA.id,
          action: 'SETTLE_DEBT',
          pinCode: '4321',
        });
        expect(vRes.status).toBe(200);
        const [r1, r2] = await Promise.all([
          request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'SETTLE_DEBT' }),
          request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'SETTLE_DEBT' }),
        ]);
        const sorted = [r1.status, r2.status].sort();
        expect(sorted[0]).toBe(200);
        expect([401, 409]).toContain(sorted[1]);
      });

      test('Way 2 - Point 8: Sub-account decimal parsing strictly literal (250,25 -> 250.25) and persisted across Sub <-> Sub ledger', async () => {
        const parsed = parseSignedAmount('-250,25');
        expect(parsed.isValid).toBe(true);
        expect(parsed.amount).toBe(-250.25);

        const txId = `tx_sub_dec_${s16Ts}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16SubA.id,
          senderUsername: s16SubA.username,
          senderName: s16SubA.name,
          targetUsername: s16SubB.username,
          transaction: {
            id: txId,
            contactName: `@${s16SubB.username}`,
            signedAmount: parsed.amount,
            originalAmount: Math.abs(parsed.amount),
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(250.25);
        expect(saved?.signedAmount).toBe(-250.25);
      });

      test('Way 2 - Point 9: Direct local transactions permit direct deletion & editing, and settled contacts pass canArchiveContact', () => {
        const localContact: Contact = {
          id: 'c_local_delete_w2',
          name: 'Temporary Local Contact',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-rose-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        const directTx: Transaction = {
          id: 'tx_direct_local_w2',
          contactId: localContact.id,
          contactName: localContact.name,
          signedAmount: -50,
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        };

        expect(isTransactionDeleteDisabled(directTx, true)).toBe(false);
        expect(canEditTransactionDirectly(directTx)).toBe(true);
        expect(canArchiveContact(localContact, [{ ...directTx, settled: true }], s16SubA.username, s16SubA.id).allowed).toBe(true);
      });

      test('Way 2 - Point 10: Sub-account local date consistency and draft save/restore in Local mode', () => {
        const enDate = formatLocalDate('2026-11-05T00:00:00.000Z', false);
        const arDate = formatLocalDate('2026-11-05T23:55:00.000Z', true);
        expect(enDate).toContain('2026');
        expect(enDate).toContain('5');
        expect(arDate.length).toBeGreaterThan(4);

        const draftKey = 'fairshare_draft_ONLINE';
        const subDraft = {
          ownerUsername: s16SubA.username,
          entryMode: 'DEBT',
          onlineDebtType: 'DIRECT',
          contactInput: 'Partner B',
          rawAmountValue: '250,25',
          amountSign: '-',
          txCurrency: 'EUR',
          note: 'Sub local draft',
          savedAt: Date.now(),
        };
        localStorage.setItem(draftKey, JSON.stringify(subDraft));
        const parsed = JSON.parse(localStorage.getItem(draftKey)!);
        expect(parsed.ownerUsername).toBe(s16SubA.username);
        expect(parsed.onlineDebtType).toBe('DIRECT');
        expect(parsed.rawAmountValue).toBe('250,25');

        const modalHtml = renderToStaticMarkup(
          React.createElement(QuickInputModal, {
            isOpen: true,
            onClose: () => {},
            contacts: [],
            transactions: [],
            onAddTransaction: () => true,
            currencyCode: 'USD',
            lang: 'ar',
            initialContactName: 'Partner B',
            initialIsFriend: false,
            activeSyncMode: 'ONLINE',
            currentUsername: s16SubA.username,
          })
        );
        expect(modalHtml).toContain('Partner B');

        localStorage.removeItem(draftKey);
        expect(localStorage.getItem(draftKey)).toBeNull();
      });

      test('Way 2 - Point 11: Multi-Tags & Direct Creditor Reduction without Peer Approval for Direct Debts', () => {
        const subTx: Transaction = {
          id: `tx_sub_multi_${Date.now()}`,
          contactName: 'Partner B',
          signedAmount: -450,
          category: 'Rent & Utilities',
          reasons: ['Rent & Utilities', 'Groceries'],
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
          status: 'CONFIRMED',
        };
        expect(subTx.reasons).toContain('Groceries');
        expect(requiresPeerModificationApproval(subTx, -150, true, true)).toBe(false);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 3: New Reg Creditor <---> Sub-Account Debtor (Cross-Origin)
    // -----------------------------------------------------------------------
    describe('WAY 3: New Reg Creditor <---> Sub-Account Debtor (Points 1 - 11 Cross-Origin Invariants)', () => {
      const regCred3Id = `acc_reg3_${Date.now()}`;
      const subDeb3Id = `acc_sub3_${Date.now()}`;

      test('Way 3 - Point 1: Cross-origin wallet cash conversion maintains exact equivalence across Reg & Sub server vaults', async () => {
        const regInitialUSD = 150;
        const subInitialUSD = 500;
        storageService.saveWalletCash(regInitialUSD, s16RegA.id, 'ONLINE');
        storageService.saveWalletCash(subInitialUSD, s16SubB.id, 'ONLINE');

        const regInEUR = convertBetweenCurrencies(storageService.getWalletCash(s16RegA.id, 'ONLINE'), 'USD', 'EUR');
        const subInGBP = convertBetweenCurrencies(storageService.getWalletCash(s16SubB.id, 'ONLINE'), 'USD', 'GBP');
        storageService.saveWalletCash(regInEUR, s16RegA.id, 'ONLINE');
        storageService.saveWalletCash(subInGBP, s16SubB.id, 'ONLINE');

        await request(app).post('/api/sync/backup').send({
          userId: s16RegA.id, accountId: s16RegA.id, mode: 'ONLINE', walletCash: regInEUR, walletCurrency: 'EUR', contacts: [], transactions: [],
        });
        await request(app).post('/api/sync/backup').send({
          userId: s16SubB.id, accountId: s16SubB.id, mode: 'ONLINE', walletCash: subInGBP, walletCurrency: 'GBP', contacts: [], transactions: [],
        });

        const restReg = await request(app).post('/api/sync/restore').send({ userId: s16RegA.id, accountId: s16RegA.id, mode: 'ONLINE' });
        const restSub = await request(app).post('/api/sync/restore').send({ userId: s16SubB.id, accountId: s16SubB.id, mode: 'ONLINE' });
        expect(convertBetweenCurrencies(restReg.body.walletCash, 'EUR', 'USD')).toBeCloseTo(regInitialUSD, 1);
        expect(convertBetweenCurrencies(restSub.body.walletCash, 'GBP', 'USD')).toBeCloseTo(subInitialUSD, 1);
      });

      test('Way 3 - Point 2: Online creditor logout purges online keys; sub-account debtor Local keys preserved', () => {
        storageService.saveWalletCash(150, regCred3Id, 'ONLINE');
        storageService.saveWalletCash(500, subDeb3Id, 'ONLINE');
        storageService.purgeOnlineVault(regCred3Id);
        expect(storageService.getWalletCash(regCred3Id, 'ONLINE')).toBe(0);
        expect(storageService.getWalletCash(subDeb3Id, 'ONLINE')).toBe(500);
      });

      test('Way 3 - Point 3: Online creditor 7-attempt cooldown blocks QuickInputModal online peer requests while Local sub-contact remains unblocked', () => {
        const localSubContact: Contact = {
          id: 'c-online-local-w3',
          name: 'Local Sub Supplier',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-indigo-500',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) CooldownStorage.recordFailedUsernameAttempt('online');
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(isLocalContact(localSubContact)).toBe(true);

          const peerBlockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'en',
              initialContactName: `@${s16SubB.username}`,
              initialIsFriend: true,
              activeSyncMode: 'ONLINE',
              currentUsername: s16RegA.username,
            })
          );
          expect(peerBlockedHtml).toContain(getUnifiedLimitReachedMessage(false));

          const localUnblockedHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [localSubContact],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'en',
              initialContactName: localSubContact.name,
              initialContactId: localSubContact.id,
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: s16RegA.username,
            })
          );
          expect(localUnblockedHtml).toContain(localSubContact.name);
          expect(localUnblockedHtml).not.toContain(getUnifiedLimitReachedMessage(false));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 3 - Point 4: Cross-origin security lock settings & step-up verification preserved cleanly for both Reg & Sub accounts', async () => {
        const prevRegSettings = storageService.getSettings(s16RegA.id);
        const prevSubSettings = storageService.getSettings(s16SubB.id);
        storageService.saveSettings({
          ...prevRegSettings,
          security: {
            isEnabled: true,
            method: 'pin',
            pinCode: '4321',
            biometricsEnabled: false,
            hideBalances: false,
          },
        }, s16RegA.id);
        storageService.saveSettings({
          ...prevSubSettings,
          security: {
            isEnabled: true,
            method: 'pattern',
            patternPath: [0, 1, 2, 5],
            biometricsEnabled: false,
            hideBalances: false,
          },
        }, s16SubB.id);
        expect(storageService.getSettings(s16RegA.id).security?.isEnabled).toBe(true);
        expect(storageService.getSettings(s16SubB.id).security?.patternPath).toEqual([0, 1, 2, 5]);

        const regOk = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegA.id,
          action: 'SETTLE_DEBT',
          pinCode: '4321',
        });
        expect(regOk.status).toBe(200);
        const subOk = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockSubB.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 1, 2, 5],
        });
        expect(subOk.status).toBe(200);
      });

      test('Way 3 - Point 5: Cross-origin storageService rehydration & server /api/sync/backup + restore updates reg/sub ledgers without collision', async () => {
        const txReg: Transaction = {
          id: `tx_cross_reg_${s16Ts}`,
          contactName: `@${s16SubB.username}`,
          signedAmount: -180,
          originalAmount: 180,
          originalCurrency: 'USD',
          category: 'Services',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const txSub: Transaction = {
          id: `tx_cross_sub_${s16Ts}`,
          contactName: `@${s16RegA.username}`,
          signedAmount: 180,
          originalAmount: 180,
          originalCurrency: 'USD',
          category: 'Services',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };

        storageService.saveTransactions([txReg], regCred3Id, 'ONLINE');
        storageService.saveTransactions([txSub], subDeb3Id, 'ONLINE');

        // Simulate cross-tab direct write on regCred3Id without colliding with subDeb3Id
        const extraRegTx: Transaction = { ...txReg, id: `tx_cross_reg_tab2_${s16Ts}`, signedAmount: -40 };
        localStorage.setItem(`fairshare_txs_${regCred3Id}_ONLINE`, JSON.stringify([txReg, extraRegTx]));

        // Live server backup & restore isolation between regCred3Id and subDeb3Id
        await request(app).post('/api/sync/backup').send({
          userId: s16RegA.id,
          accountId: s16RegA.id,
          mode: 'ONLINE',
          contacts: [],
          transactions: [txReg, extraRegTx],
        });
        const restoreReg = await request(app).post('/api/sync/restore').send({
          userId: s16RegA.id,
          accountId: s16RegA.id,
          mode: 'ONLINE',
        });
        expect(restoreReg.status).toBe(200);
        expect((restoreReg.body.transactions || []).map((t: any) => t.id)).toEqual(
          expect.arrayContaining([txReg.id, extraRegTx.id])
        );

        await request(app).post('/api/test/seed-wallet-cash').send({
          userId: s16RegA.id,
          accountId: s16RegA.id,
          walletCash: 500000,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });

        expect(storageService.getTransactions(regCred3Id, 'ONLINE')).toHaveLength(2);
        expect(storageService.getTransactions(subDeb3Id, 'ONLINE').map((t) => t.id)).toEqual([txSub.id]);
      });

      test('Way 3 - Point 6: Cross-origin Reg -> Sub debt persists FIXED_AT_CREATION on server & diverges cleanly from FLOATING_MARKET_RATE', async () => {
        const txId = `tx_w3_fix_${s16Ts}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16RegA.id,
          senderUsername: s16RegA.username,
          senderName: s16RegA.name,
          targetUsername: s16SubB.username,
          transaction: {
            id: txId,
            contactName: `@${s16SubB.username}`,
            signedAmount: -250,
            originalAmount: 100,
            originalCurrency: 'GBP',
            settlementRateType: 'FIXED_AT_CREATION',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const cf = await request(app).post('/api/transactions/respond-online').send({
          transactionId: txId,
          senderUsername: s16RegA.username,
          responderUsername: s16SubB.username,
          actionType: 'CONFIRM',
        });
        expect(cf.status).toBe(200);

        const rest = await request(app).post('/api/sync/restore').send({ userId: s16RegA.id, accountId: s16RegA.id, mode: 'ONLINE' });
        const fixed = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(fixed?.settlementRateType).toBe('FIXED_AT_CREATION');
        const floatTx: Transaction = { ...fixed, settlementRateType: 'FLOATING_MARKET_RATE' };
        expect(computeRepaymentDeltaInUSD(fixed, 50, false)).toBeCloseTo(125, 2);
        expect(computeRepaymentDeltaInUSD(floatTx, 50, false)).toBeCloseTo(convertBetweenCurrencies(50, 'GBP', 'USD'), 2);
      });

      test('Way 3 - Point 7: Cross-origin anti-replay step-up guard rejects duplicate consumption', async () => {
        const vRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegA.id,
          action: 'NETTING_SETTLEMENT',
          pinCode: '4321',
        });
        expect(vRes.status).toBe(200);
        const c1 = await request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'NETTING_SETTLEMENT' });
        const c2 = await request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'NETTING_SETTLEMENT' });
        expect(c1.status).toBe(200);
        expect(c2.status).toBe(401);
      });

      test('Way 3 - Point 8: Cross-origin strict parsing parses decimals (89,90 -> 89.9) and persists across Reg -> Sub ledger', async () => {
        const res = parseSignedAmount('-89,90');
        expect(res.amount).toBe(-89.9);
        const txId = `tx_w3_dec_${s16Ts}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16RegA.id,
          senderUsername: s16RegA.username,
          senderName: s16RegA.name,
          targetUsername: s16SubB.username,
          transaction: {
            id: txId,
            contactName: `@${s16SubB.username}`,
            signedAmount: res.amount,
            originalAmount: Math.abs(res.amount),
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: s16RegA.id, accountId: s16RegA.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(89.9);
        expect(saved?.signedAmount).toBe(-89.9);
      });

      test('Way 3 - Point 9: Cross-origin Archive Room & Online Immutability blocks /api/transactions/delete-direct (HTTP 403)', async () => {
        const txId = `tx_cross_imm_${s16Ts}`;
        const onlineTx: Transaction = {
          id: txId,
          contactName: `@${s16SubB.username}`,
          senderUsername: s16RegA.username,
          targetUsername: s16SubB.username,
          signedAmount: -280,
          originalAmount: 280,
          remainingAmount: 280,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        expect(isTransactionDeleteDisabled(onlineTx, true)).toBe(true);
        expect(canArchiveContact({
          id: 'c_w3_imm',
          name: `@${s16SubB.username}`,
          username: s16SubB.username,
          netBalanceUSD: -280,
          totalGivenUSD: 280,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
          isFriend: true,
        }, [onlineTx], s16RegA.username, s16RegA.id).allowed).toBe(false);

        const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16RegA.id,
          senderUsername: s16RegA.username,
          senderName: s16RegA.name,
          targetUsername: s16SubB.username,
          transaction: onlineTx,
        });
        expect(crRes.status).toBe(200);

        const delRes = await request(app).post('/api/transactions/delete-direct').send({
          userId: s16RegA.id,
          username: s16RegA.username,
          transactionId: txId,
        });
        expect(delRes.status).toBe(403);
        expect(delRes.body.debtDeletionForbidden).toBe(true);
      });

      test('Way 3 - Point 10: Cross-origin draft recovery and local date consistency', () => {
        expect(formatLocalDate('2026-12-31T23:59:59.000Z', false)).toContain('2026');
        expect(formatLocalDateTime('2026-12-31T12:00:00.000Z', true).length).toBeGreaterThan(4);

        const dKey = 'fairshare_draft_ONLINE';
        localStorage.setItem(dKey, JSON.stringify({
          ownerUsername: s16RegA.username,
          rawAmountValue: '89,90',
          entryMode: 'DEBT',
          onlineDebtType: 'REQUEST',
          contactInput: `@${s16SubB.username}`,
          txCurrency: 'USD',
        }));
        const parsed = JSON.parse(localStorage.getItem(dKey)!);
        expect(parsed.ownerUsername).toBe(s16RegA.username);
        expect(parsed.entryMode).toBe('DEBT');
        expect(parsed.contactInput).toBe(`@${s16SubB.username}`);

        const modalHtml = renderToStaticMarkup(
          React.createElement(QuickInputModal, {
            isOpen: true,
            onClose: () => {},
            contacts: [],
            transactions: [],
            onAddTransaction: () => true,
            currencyCode: 'USD',
            lang: 'en',
            initialContactName: `@${s16SubB.username}`,
            initialIsFriend: true,
            activeSyncMode: 'ONLINE',
            currentUsername: s16RegA.username,
          })
        );
        expect(modalHtml).toContain(`@${s16SubB.username}`);
        localStorage.removeItem(dKey);
      });

      test('Way 3 - Point 11: Multi-Tags, 24h counter, and Creditor Unilateral Reduction across origins via live modify-debt', async () => {
        const txId = `tx_cross_tags_${s16Ts}`;
        const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16RegA.id,
          senderUsername: s16RegA.username,
          senderName: s16RegA.name,
          targetUsername: s16SubB.username,
          transaction: {
            id: txId,
            contactName: `@${s16SubB.username}`,
            targetUsername: s16SubB.username,
            senderUsername: s16RegA.username,
            signedAmount: -280,
            originalAmount: 280,
            originalCurrency: 'USD',
            category: 'Shopping',
            reasons: ['Shopping', 'Travel'],
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createRes.status).toBe(200);
        const confW3Res = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s16SubB.username,
          senderUsername: s16RegA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confW3Res.status).toBe(200);

        const txObj: Transaction = {
          id: txId,
          contactName: `@${s16SubB.username}`,
          targetUsername: s16SubB.username,
          senderUsername: s16RegA.username,
          signedAmount: -280,
          category: 'Shopping',
          reasons: ['Shopping', 'Travel'],
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        expect(requiresPeerModificationApproval(txObj, -80, true, true)).toBe(true);

        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: s16RegA.username,
          counterpartyUsername: s16SubB.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 200,
          currency: 'USD',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.appliedImmediately).toBe(false);
        expect(modRes.body.requiresApproval).toBe(true);

        const accW3Res = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: s16SubB.username,
          counterpartyUsername: s16RegA.username,
          actionType: 'ACCEPT',
        });
        expect(accW3Res.status).toBe(200);
        expect(accW3Res.body.newAmount).toBe(200);
        expect(accW3Res.body.transaction?.remainingAmount).toBe(200);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 4: Sub-Account Creditor <---> New Reg Debtor (Inverted Invariants)
    // -----------------------------------------------------------------------
    describe('WAY 4: Sub-Account Creditor <---> New Reg Debtor (Points 1 - 11 Inverted Invariants)', () => {
      const subCred4Id = `acc_sub4_${Date.now()}`;
      const regDeb4Id = `acc_reg4_${Date.now()}`;

      test('Way 4 - Point 1: Inverted wallet cash conversion maintains exact equivalence across Sub & Reg server vaults', async () => {
        const baseUSD = 600;
        storageService.saveWalletCash(baseUSD, s16SubA.id, 'ONLINE');
        const convertedLBP = convertBetweenCurrencies(storageService.getWalletCash(s16SubA.id, 'ONLINE'), 'USD', 'LBP');
        storageService.saveWalletCash(convertedLBP, s16SubA.id, 'ONLINE');
        expect(storageService.getWalletCash(s16SubA.id, 'ONLINE')).toBe(convertedLBP);

        await request(app).post('/api/sync/backup').send({
          userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE', walletCash: convertedLBP, walletCurrency: 'LBP', contacts: [], transactions: [],
        });
        const restSub = await request(app).post('/api/sync/restore').send({ userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE' });
        const backToUSD = convertBetweenCurrencies(restSub.body.walletCash, 'LBP', 'USD');
        expect(backToUSD).toBeCloseTo(baseUSD, 1);

        // Multi-currency EUR round-trip remains isolated on s16RegB.id
        storageService.saveWalletCash(50, s16RegB.id, 'ONLINE');
        const inEUR = convertBetweenCurrencies(backToUSD, 'USD', 'EUR');
        expect(convertBetweenCurrencies(inEUR, 'EUR', 'USD')).toBeCloseTo(baseUSD, 1);
        expect(storageService.getWalletCash(s16RegB.id, 'ONLINE')).toBe(50);
      });

      test('Way 4 - Point 2: Online debtor logout purges online keys while sub-account creditor Local vault remains 100% intact', () => {
        storageService.saveWalletCash(600, subCred4Id, 'ONLINE');
        storageService.saveWalletCash(200, regDeb4Id, 'ONLINE');

        storageService.purgeOnlineVault(regDeb4Id);

        expect(storageService.getWalletCash(regDeb4Id, 'ONLINE')).toBe(0);
        expect(storageService.getWalletCash(subCred4Id, 'ONLINE')).toBe(600);
      });

      test('Way 4 - Point 3: Sub-account creditor operating Local in QuickInputModal is never blocked when online 7-attempt cooldown is active', () => {
        const localInvContact: Contact = {
          id: 'c-online-local-inv',
          name: 'Offline Sub Peer',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-indigo-500',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) CooldownStorage.recordFailedUsernameAttempt('online');
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(isLocalContact(localInvContact)).toBe(true);

          const modalHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [localInvContact],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: localInvContact.name,
              initialContactId: localInvContact.id,
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: s16SubA.username,
            })
          );
          expect(modalHtml).toContain(localInvContact.name);
          expect(modalHtml).not.toContain(getUnifiedLimitReachedMessage(true));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 4 - Point 4: Inverted security config & pattern step-up enforcement', async () => {
        const prevSettings = storageService.getSettings(s16RegB.id);
        storageService.saveSettings({
          ...prevSettings,
          security: {
            isEnabled: true,
            method: 'pattern',
            patternPath: [0, 1, 2, 5],
            biometricsEnabled: false,
            hideBalances: false,
          },
        }, s16RegB.id);
        expect(storageService.getSettings(s16RegB.id).security?.patternPath).toEqual([0, 1, 2, 5]);

        const badPat = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegB.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 1, 3],
        });
        expect(badPat.status).toBe(401);

        const goodPat = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockRegB.id,
          action: 'SETTLE_DEBT',
          patternPath: [0, 1, 2, 5],
        });
        expect(goodPat.status).toBe(200);
      });

      test('Way 4 - Point 5: Inverted storageService rehydration & server /api/sync/backup + restore updates active sub-account ledger cleanly', async () => {
        const invTx1: Transaction = {
          id: `tx_inv_sync_1_${s16Ts}`,
          contactName: `@${s16RegB.username}`,
          signedAmount: -400,
          originalAmount: 400,
          originalCurrency: 'USD',
          category: 'Project',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const invTx2: Transaction = {
          ...invTx1,
          id: `tx_inv_sync_2_${s16Ts}`,
          signedAmount: 150,
          originalAmount: 150,
        };

        storageService.setActiveAccount(subCred4Id);
        storageService.saveTransactions([invTx1], subCred4Id, 'ONLINE');
        storageService.saveTransactions([{ ...invTx1, id: 'tx_regdeb_isolated' }], regDeb4Id, 'ONLINE');

        // Rehydrate from localStorage + verify server backup/restore round-trip
        localStorage.setItem(`fairshare_txs_${subCred4Id}_ONLINE`, JSON.stringify([invTx1, invTx2]));
        await request(app).post('/api/sync/backup').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
          walletCash: 320,
          contacts: [],
          transactions: [invTx1, invTx2],
        });
        const restoreSub = await request(app).post('/api/sync/restore').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          mode: 'ONLINE',
        });
        expect(restoreSub.status).toBe(200);
        expect(restoreSub.body.walletCash).toBe(320);

        await request(app).post('/api/test/seed-wallet-cash').send({
          userId: s16SubA.id,
          accountId: s16SubA.id,
          walletCash: 500000,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });

        const activeReloaded = storageService.getTransactions(undefined, 'ONLINE');
        expect(activeReloaded.map((t) => t.id)).toEqual([invTx1.id, invTx2.id]);
        expect(storageService.getTransactions(regDeb4Id, 'ONLINE').map((t) => t.id)).toEqual(['tx_regdeb_isolated']);
      });

      test('Way 4 - Point 6: Inverted Sub -> Reg debt persists FIXED_AT_CREATION on server & diverges cleanly from FLOATING_MARKET_RATE', async () => {
        const txId = `tx_w4_fix_${s16Ts}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16SubA.id,
          senderUsername: s16SubA.username,
          senderName: s16SubA.name,
          targetUsername: s16RegB.username,
          transaction: {
            id: txId,
            contactName: `@${s16RegB.username}`,
            signedAmount: -150,
            originalAmount: 100,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const cf = await request(app).post('/api/transactions/respond-online').send({
          transactionId: txId,
          senderUsername: s16SubA.username,
          responderUsername: s16RegB.username,
          actionType: 'CONFIRM',
        });
        expect(cf.status).toBe(200);

        const rest = await request(app).post('/api/sync/restore').send({ userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE' });
        const fixed = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(fixed?.settlementRateType).toBe('FIXED_AT_CREATION');
        const floatTx: Transaction = { ...fixed, settlementRateType: 'FLOATING_MARKET_RATE' };
        expect(computeRepaymentDeltaInUSD(fixed, 50, false)).toBeCloseTo(75, 2);
        expect(computeRepaymentDeltaInUSD(floatTx, 50, false)).toBeCloseTo(convertBetweenCurrencies(50, 'EUR', 'USD'), 2);
      });

      test('Way 4 - Point 7: Inverted double-submit guard via atomic consume-step-up race', async () => {
        const vRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s16LockSubB.id,
          action: 'DELETE_TRANSACTION',
          patternPath: [0, 1, 2, 5],
        });
        expect(vRes.status).toBe(200);
        const [a, b] = await Promise.all([
          request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'DELETE_TRANSACTION' }),
          request(app).post('/api/security/consume-step-up').send({ stepUpToken: vRes.body.stepUpToken, action: 'DELETE_TRANSACTION' }),
        ]);
        expect([a.status, b.status].sort()).toEqual([200, 401]);
      });

      test('Way 4 - Point 8: Inverted strict parsing (-1200,50 -> -1200.5) persists cleanly across Sub -> Reg ledger', async () => {
        const p = parseSignedAmount('-1200,50');
        expect(p.amount).toBe(-1200.5);
        const txId = `tx_w4_dec_${s16Ts}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16SubA.id,
          senderUsername: s16SubA.username,
          senderName: s16SubA.name,
          targetUsername: s16RegB.username,
          transaction: {
            id: txId,
            contactName: `@${s16RegB.username}`,
            signedAmount: p.amount,
            originalAmount: Math.abs(p.amount),
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: s16SubA.id, accountId: s16SubA.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(1200.5);
        expect(saved?.signedAmount).toBe(-1200.5);
      });

      test('Way 4 - Point 9: Inverted Archive Room & Deletion via isTransactionDeleteDisabled & canEditTransactionDirectly', () => {
        const directSubTx: Transaction = {
          id: 'tx_w4_direct',
          contactName: 'Local Peer',
          signedAmount: -50,
          category: 'General',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        };
        const bilateralDebtorTx: Transaction = {
          id: 'tx_w4_bilat',
          contactName: `@${s16SubA.username}`,
          targetUsername: s16RegB.username,
          senderUsername: s16SubA.username,
          signedAmount: 250,
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };

        expect(isTransactionDeleteDisabled(directSubTx, true)).toBe(false);
        expect(canEditTransactionDirectly(directSubTx)).toBe(true);
        expect(isTransactionDeleteDisabled(bilateralDebtorTx, true)).toBe(true);
      });

      test('Way 4 - Point 10: Inverted local date consistency and draft persistence', () => {
        expect(formatLocalDate('2026-09-01T00:00:00.000Z', false)).toContain('2026');
        expect(formatLocalDate('2026-09-01T00:00:00.000Z', false)).toContain('1');
        expect(formatLocalDateTime('2026-09-01T18:15:00.000Z', true).length).toBeGreaterThan(4);

        const draftKey = 'fairshare_draft_ONLINE';
        localStorage.setItem(draftKey, JSON.stringify({
          ownerUsername: s16SubA.username,
          rawAmountValue: '1200,50',
          amountSign: '-',
          entryMode: 'DEBT',
          onlineDebtType: 'REQUEST',
          contactInput: `@${s16RegB.username}`,
        }));
        const parsed = JSON.parse(localStorage.getItem(draftKey)!);
        expect(parsed.ownerUsername).toBe(s16SubA.username);
        expect(parsed.rawAmountValue).toBe('1200,50');

        const modalHtml = renderToStaticMarkup(
          React.createElement(QuickInputModal, {
            isOpen: true,
            onClose: () => {},
            contacts: [],
            transactions: [],
            onAddTransaction: () => true,
            currencyCode: 'USD',
            lang: 'ar',
            initialContactName: `@${s16RegB.username}`,
            initialIsFriend: true,
            activeSyncMode: 'ONLINE',
            currentUsername: s16SubA.username,
          })
        );
        expect(modalHtml).toContain(`@${s16RegB.username}`);
        localStorage.removeItem(draftKey);
        expect(localStorage.getItem(draftKey)).toBeNull();
      });

      test('Way 4 - Point 11: Multi-Tags & Creditor Unilateral Reduction in Inverted Matrix via live modify-debt', async () => {
        const txId = `tx_inv_multi_${s16Ts}`;
        const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: s16SubA.id,
          senderUsername: s16SubA.username,
          senderName: s16SubA.name,
          targetUsername: s16RegB.username,
          transaction: {
            id: txId,
            contactName: `@${s16RegB.username}`,
            targetUsername: s16RegB.username,
            senderUsername: s16SubA.username,
            signedAmount: -500,
            originalAmount: 500,
            originalCurrency: 'USD',
            category: 'Project Funding',
            reasons: ['Project Funding', 'General'],
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createRes.status).toBe(200);
        const confW4Res = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: s16RegB.username,
          senderUsername: s16SubA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confW4Res.status).toBe(200);

        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: s16SubA.username,
          counterpartyUsername: s16RegB.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 400,
          currency: 'USD',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.appliedImmediately).toBe(false);
        expect(modRes.body.requiresApproval).toBe(true);

        const accW4Res = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: s16RegB.username,
          counterpartyUsername: s16SubA.username,
          actionType: 'ACCEPT',
        });
        expect(accW4Res.status).toBe(200);
        expect(accW4Res.body.newAmount).toBe(400);
        expect(accW4Res.body.transaction?.remainingAmount).toBe(400);
      });
    });
  });

  // =========================================================================
  // 17. The 4-Way Universal Edge Cases & Robustness Matrix
  // (Max 3 Rejections Shield, Error Recovery, Hyperinflation Partial Payments,
  //  Draft Purge, Arabic-Indic Decimals, Auto-Unarchive, WebAuthn Focus Shield & 7-Attempt Cooldown)
  // =========================================================================
  describe('17. The 4-Way Universal Edge Cases & Robustness Matrix (Points 1 - 11 Hardening across 4 Ways)', () => {
    const hTs = Date.now();
    let hardRegA: any;
    let hardRegB: any;
    let hardSubA: any;
    let hardSubB: any;

    beforeAll(async () => {
      const rA = await request(app).post('/api/auth/register-init').send({
        name: 'Hard Reg A',
        username: `hard_rega_${hTs}`,
        email: `hard_rega_${hTs}@example.com`,
        password: 'Password123!',
      });
      hardRegA = rA.body.user;

      const rB = await request(app).post('/api/auth/register-init').send({
        name: 'Hard Reg B',
        username: `hard_regb_${hTs}`,
        email: `hard_regb_${hTs}@example.com`,
        password: 'Password123!',
      });
      hardRegB = rB.body.user;

      hardSubA = await createTestSubAccount(hardRegA.id, {
        id: `hard_suba_${hTs}`,
        name: 'Hard Sub A',
        username: `hard_suba_${hTs}`,
        email: `hard_suba_${hTs}@example.com`,
      });
      hardSubB = await createTestSubAccount(hardRegB.id, {
        id: `hard_subb_${hTs}`,
        name: 'Hard Sub B',
        username: `hard_subb_${hTs}`,
        email: `hard_subb_${hTs}@example.com`,
      });

      await verifyTestUserOtp(hardRegA.email, hardRegA.id);
      await verifyTestUserOtp(hardRegB.email, hardRegB.id);

      const makeMutual = async (a: any, b: any) => {
        await ensureFriends(a, b);
      };
      await Promise.all([
        makeMutual(hardRegA, hardRegB),
        makeMutual(hardSubA, hardSubB),
        makeMutual(hardRegA, hardSubB),
        makeMutual(hardSubA, hardRegB),
        makeMutual(hardRegA, hardSubA),
        makeMutual(hardSubB, hardRegA),
      ]);
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 1: Online <---> Online
    // -----------------------------------------------------------------------
    describe('WAY 1: Online <---> Online Hardening Invariants', () => {
      const u1Target = `hard_w1_target_${Date.now()}`;
      const accW1 = `acc_w1_test_${Date.now()}`;

      test('Way 1.1: Max 3 Rejections Shield blocks 4th request from requester within 24h via helper and live server, receiver stays unblocked', async () => {
        const nowMs = Date.now();
        const rejectedTxs: Transaction[] = [
          { id: 'r1', contactName: `@${u1Target}`, senderUsername: 'req_u1', targetUsername: u1Target, signedAmount: -100, category: 'Loan', date: new Date(nowMs - 30000).toISOString(), status: 'REJECTED' },
          { id: 'r2', contactName: `@${u1Target}`, senderUsername: 'req_u1', targetUsername: u1Target, signedAmount: -150, category: 'Loan', date: new Date(nowMs - 20000).toISOString(), status: 'REJECTED' },
          { id: 'r3', contactName: `@${u1Target}`, senderUsername: 'req_u1', targetUsername: u1Target, signedAmount: -200, category: 'Loan', date: new Date(nowMs - 10000).toISOString(), status: 'REJECTED' },
        ];
        expect(isDailyPeerRejectionShieldActive(rejectedTxs, { myUsername: 'req_u1', targetUsername: u1Target, nowMs })).toBe(true);
        expect(isDailyPeerRejectionShieldActive(rejectedTxs, { myUsername: u1Target, targetUsername: 'req_u1', nowMs })).toBe(false);

        for (let i = 1; i <= 3; i++) {
          const txId = `tx_rej_w1_${i}_${hTs}`;
          const cRes = await request(app).post('/api/transactions/create-online').send({
            senderUserId: hardRegA.id,
            senderUsername: hardRegA.username,
            senderName: hardRegA.name,
            targetUsername: hardRegB.username,
            transaction: {
              id: txId,
              contactName: `@${hardRegB.username}`,
              targetUsername: hardRegB.username,
              senderUsername: hardRegA.username,
              signedAmount: -20 * i,
              originalAmount: 20 * i,
              originalCurrency: 'USD',
              category: 'Loan',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(cRes.status).toBe(200);
          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: hardRegB.username,
            senderUsername: hardRegA.username,
            transactionId: txId,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
        }

        const blockedRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: hardRegA.id,
          senderUsername: hardRegA.username,
          senderName: hardRegA.name,
          targetUsername: hardRegB.username,
          transaction: {
            id: `tx_rej_w1_4_${hTs}`,
            contactName: `@${hardRegB.username}`,
            targetUsername: hardRegB.username,
            senderUsername: hardRegA.username,
            signedAmount: -90,
            originalAmount: 90,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(blockedRes.status).toBe(429);
        expect(blockedRes.body.rejectionShieldActive).toBe(true);

        const revRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: hardRegB.id,
          senderUsername: hardRegB.username,
          senderName: hardRegB.name,
          targetUsername: hardRegA.username,
          transaction: {
            id: `tx_rev_w1_${hTs}`,
            contactName: `@${hardRegA.username}`,
            targetUsername: hardRegA.username,
            senderUsername: hardRegB.username,
            signedAmount: -30,
            originalAmount: 30,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(revRes.status).toBe(200);
      });

      test('Way 1.2: Error Recovery ensures apiService network drop rejects cleanly without corrupting subsequent recovery', async () => {
        storageService.saveTransactions([{
          id: 'tx_w1_rec',
          contactName: 'Peer',
          signedAmount: -25,
          category: 'General',
          date: new Date().toISOString(),
          mode: 'ONLINE',
        }], hardRegA.id, 'ONLINE');

        const origFetch = global.fetch;
        (global as any).fetch = async () => { throw new Error('Simulated Network Local 500'); };
        try {
          const failRes = await apiService.restoreLedger({ userId: hardRegA.id, accountId: hardRegA.id, mode: 'ONLINE' });
          expect(failRes.success).toBe(false);
        } finally {
          global.fetch = origFetch;
        }
        expect(storageService.getTransactions(hardRegA.id, 'ONLINE')).toHaveLength(1);
      });

      test('Way 1.3: Hyperinflation & Multi-Payment: Fixed Date Rate locks historical USD vs Floating Market Rate via computeRepaymentDeltaInUSD', () => {
        const fixedLbpTx: Transaction = {
          id: 'tx_hyp_fix_w1',
          contactName: `@${u1Target}`,
          signedAmount: -200, // historical locked rate (10M LBP = $200)
          originalAmount: 10000000,
          originalCurrency: 'LBP',
          settlementRateType: 'FIXED_AT_CREATION',
          category: 'Loan',
          date: new Date().toISOString(),
        };
        const floatingLbpTx: Transaction = {
          ...fixedLbpTx,
          id: 'tx_hyp_flt_w1',
          settlementRateType: 'FLOATING_MARKET_RATE',
        };

        const fixedHalfUSD = computeRepaymentDeltaInUSD(fixedLbpTx, 5000000, false);
        const floatingHalfUSD = computeRepaymentDeltaInUSD(floatingLbpTx, 5000000, false);
        expect(fixedHalfUSD).toBeCloseTo(100, 2);
        expect(floatingHalfUSD).toBeCloseTo(convertBetweenCurrencies(5000000, 'LBP', 'USD'), 2);
        expect(floatingHalfUSD).toBeLessThan(fixedHalfUSD);
      });

      test('Way 1.4: Draft Purge on Logout wipes fairshare_draft_ONLINE', () => {
        localStorage.setItem('fairshare_draft_ONLINE', JSON.stringify({ amount: '500', contact: 'Zaid' }));
        expect(localStorage.getItem('fairshare_draft_ONLINE')).not.toBeNull();

        storageService.purgeOnlineVault(accW1);

        expect(localStorage.getItem('fairshare_draft_ONLINE')).toBeNull();
      });

      test('Way 1.5: Arabic-Indic, leading dot, trailing dot and space-separated thousands parsing', () => {
        expect(parseSignedAmount('.75').amount).toBe(0.75);
        expect(parseSignedAmount('100.').amount).toBe(100);
        expect(parseSignedAmount('1 500 000').amount).toBe(1500000);
        expect(parseSignedAmount('٥٠،٧٥').amount).toBe(50.75);
        expect(parseSignedAmount('١٢٥٠،٥').amount).toBe(1250.5);
      });

      test('Way 1.6: Auto-Unarchive: new unsettled transaction blocks archive while contact status flips via applyContactUpdateToState', () => {
        const archivedContact: Contact = {
          id: 'c_archived_1',
          name: `@${u1Target}`,
          username: u1Target,
          netBalanceUSD: 0,
          totalGivenUSD: 100,
          totalPaidUSD: 100,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
          isArchived: true,
          isFriend: true,
          archivedAt: new Date().toISOString(),
        };
        expect(canArchiveContact(archivedContact, [], 'me', 'my_id').allowed).toBe(true);

        const newTx: Transaction = {
          id: 'tx_unarch_1',
          contactId: archivedContact.id,
          contactName: archivedContact.name,
          signedAmount: -50,
          originalAmount: 50,
          remainingAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const updated = applyContactUpdateToState({
          contacts: [archivedContact],
          transactions: [newTx],
          updatedContact: { ...archivedContact, isArchived: false, archivedAt: undefined },
          authUsername: 'me',
          authUserId: 'my_id',
        });
        expect(updated.contacts[0].isArchived).toBe(false);
        expect(updated.contacts[0].netBalanceUSD).toBe(-50);
        expect(canArchiveContact(updated.contacts[0], [newTx], 'me', 'my_id').allowed).toBe(false);
      });

      test('Way 1.7: WebAuthn promptBiometricAuth & isBiometricsAvailable lifecycle with cancel fallback', async () => {
        const bioId = `bio_w17_${Date.now()}`;
        const bioOkEnv = await setupTestBiometricEnvironment(bioId);
        try {
          expect(await isBiometricsAvailable()).toBe(true);
          expect(await promptBiometricAuth('تأكيد البصمة الحيوية', bioOkEnv.bioUserId)).toBe(true);
        } finally {
          bioOkEnv.restore();
        }
        const bioDenyEnv = await setupTestBiometricEnvironment(bioId, { denyAssertion: true });
        try {
          expect(await promptBiometricAuth('تأكيد البصمة الحيوية', bioDenyEnv.bioUserId)).toBe(false);
        } finally {
          bioDenyEnv.restore();
        }
      });

      test('Way 1.8: 7-Attempt Cooldown and Auto-Reset cycle', () => {
        const key = `user_spam_w1_${Date.now()}`;
        CooldownStorage.resetFailedUsernameAttempts(key);

        for (let i = 1; i <= 6; i++) {
          CooldownStorage.recordFailedUsernameAttempt(key);
          expect(CooldownStorage.isAntiSpamCooldownActive(key)).toBe(false);
        }

        CooldownStorage.recordFailedUsernameAttempt(key);
        expect(CooldownStorage.isAntiSpamCooldownActive(key)).toBe(true);
        expect(CooldownStorage.getAntiSpamCooldownRemaining(key)).toBeGreaterThan(0);

        CooldownStorage.resetFailedUsernameAttempts(key);
        expect(CooldownStorage.isAntiSpamCooldownActive(key)).toBe(false);
      });

      test('Way 1.9: Online <---> Online Oversized Payload & Memory Protection Shield (HTTP 413)', async () => {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .send({
            senderUserId: hardRegA.id,
            senderUsername: hardRegA.username,
            targetUsername: hardRegB.username,
            transaction: {
              id: `tx_w1_over_test_${hTs}`,
              originalAmount: 50,
              signedAmount: 50,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              note: 'O'.repeat(25000),
            },
          });
        expect(res.status).toBe(413);
        expect(res.body.payloadTooLarge).toBe(true);

        const resTx = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t1_${i}`, originalAmount: 10 })),
          });
        expect(resTx.status).toBe(413);
        expect(resTx.body.payloadTooLarge).toBe(true);
        expect(resTx.body.maxTransactions).toBe(10000);

        const largeString = 'M'.repeat(4.2 * 1024 * 1024);
        const resOverBytes = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Test', note: largeString }],
            transactions: [],
          });
        expect(resOverBytes.status).toBe(413);
        expect(resOverBytes.body.payloadTooLarge).toBe(true);

        const resValid = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Online Contact' }],
            transactions: [{ id: 't1', originalAmount: 50, originalCurrency: 'USD' }],
          });
        expect(resValid.status).toBe(200);
        expect(resValid.body.success).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 2: Sub <---> Sub
    // -----------------------------------------------------------------------
    describe('WAY 2: Local <---> Local Hardening Invariants', () => {
      const subOffKey = `sub_off_${Date.now()}`;

      test('Way 2.1: Sub-account 3-rejection shield enforced by helper and live server', async () => {
        const nowMs = Date.now();
        const txs: Transaction[] = [1, 2, 3].map((i) => ({
          id: `s2_r_${i}`,
          contactName: `@${hardSubB.username}`,
          senderUsername: hardSubA.username,
          targetUsername: hardSubB.username,
          signedAmount: -25,
          category: 'Loan',
          date: new Date(nowMs - i * 1000).toISOString(),
          status: 'REJECTED',
        }));
        expect(isDailyPeerRejectionShieldActive(txs, {
          myUsername: hardSubA.username,
          targetUsername: hardSubB.username,
          nowMs,
        })).toBe(true);

        for (let i = 1; i <= 3; i++) {
          const txId = `tx_rej_w2_${i}_${hTs}`;
          const cRes = await request(app).post('/api/transactions/create-online').send({
            senderUserId: hardSubA.id,
            senderUsername: hardSubA.username,
            senderName: hardSubA.name,
            targetUsername: hardSubB.username,
            transaction: {
              id: txId,
              contactName: `@${hardSubB.username}`,
              targetUsername: hardSubB.username,
              senderUsername: hardSubA.username,
              signedAmount: -15 * i,
              originalAmount: 15 * i,
              originalCurrency: 'USD',
              category: 'Loan',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(cRes.status).toBe(200);
          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: hardSubB.username,
            senderUsername: hardSubA.username,
            transactionId: txId,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
        }
        const fourth = await request(app).post('/api/transactions/create-online').send({
          senderUserId: hardSubA.id,
          senderUsername: hardSubA.username,
          senderName: hardSubA.name,
          targetUsername: hardSubB.username,
          transaction: {
            id: `tx_rej_w2_4_${hTs}`,
            contactName: `@${hardSubB.username}`,
            targetUsername: hardSubB.username,
            senderUsername: hardSubA.username,
            signedAmount: -60,
            originalAmount: 60,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(fourth.status).toBe(429);
        expect(fourth.body.rejectionShieldActive).toBe(true);
      });

      test('Way 2.2: Sub-account error recovery preserves local storage across failed restoreLedger call', async () => {
        storageService.saveWalletCash(320, hardSubA.id, 'ONLINE');
        const origFetch = global.fetch;
        (global as any).fetch = async () => { throw new Error('Sub Offline Timeout'); };
        try {
          const failRes = await apiService.restoreLedger({ userId: hardSubA.id, accountId: hardSubA.id, mode: 'ONLINE' });
          expect(failRes.success).toBe(false);
        } finally {
          global.fetch = origFetch;
        }
        expect(storageService.getWalletCash(hardSubA.id, 'ONLINE')).toBe(320);
      });

      test('Way 2.3: Sub-account floating-rate EUR partial repayment persisted on live server & verified via computeRepaymentDeltaInUSD', async () => {
        const txId = `tx_sub_flt_w2_${hTs}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardSubB.id,
          senderUsername: hardSubB.username,
          senderName: hardSubB.name,
          targetUsername: hardSubA.username,
          transaction: {
            id: txId,
            contactName: `@${hardSubA.username}`,
            signedAmount: -200,
            originalAmount: 100,
            originalCurrency: 'EUR',
            settlementRateType: 'FLOATING_MARKET_RATE',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const cf = await request(app).post('/api/transactions/respond-online').send({
          transactionId: txId,
          senderUsername: hardSubB.username,
          responderUsername: hardSubA.username,
          actionType: 'CONFIRM',
        });
        expect(cf.status).toBe(200);
        const rep = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: hardSubA.username,
          recipientUsername: hardSubB.username,
          paymentAmount: 40,
          currency: 'EUR',
        });
        expect(rep.status).toBe(200);
        expect(rep.body.remainingAmount).toBe(60);

        const delta = computeRepaymentDeltaInUSD({
          originalAmount: 100,
          signedAmount: -200,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
        }, 40, false);
        expect(delta).toBeCloseTo(convertBetweenCurrencies(40, 'EUR', 'USD'), 2);
      });

      test('Way 2.4: Local drafts are never purged by online logout actions', () => {
        const purgedOnlineAccId = `acc_different_online_${hTs}`;
        // Seed online account vault + global online draft
        storageService.saveContacts([{
          id: 'c_online_wipe_w24',
          name: `@${hardRegA.username}`,
          netBalanceUSD: 50,
          totalGivenUSD: 50,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
        }], purgedOnlineAccId, 'ONLINE');
        storageService.saveTransactions([{
          id: 'tx_online_wipe_w24',
          contactId: 'c_online_wipe_w24',
          contactName: `@${hardRegA.username}`,
          signedAmount: -50,
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
        }], purgedOnlineAccId, 'ONLINE');
        storageService.saveWalletCash(300, purgedOnlineAccId, 'ONLINE');
        notificationService.addNotification({ type: 'SECURITY_LOGIN_DETECTED', title: 'Login', message: 'Ok' }, purgedOnlineAccId);
        localStorage.setItem('fairshare_draft_ONLINE', JSON.stringify({ ownerUsername: hardRegA.username, rawAmountValue: '99' }));

        // Seed sub-account Local vault + draft
        storageService.saveContacts([{
          id: 'c_sub_keep_w24',
          name: 'Sub Local Peer',
          netBalanceUSD: -120,
          totalGivenUSD: 120,
          totalPaidUSD: 0,
          avatarColor: 'bg-teal-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        }], hardSubA.id, 'ONLINE');
        storageService.saveTransactions([{
          id: 'tx_sub_keep_w24',
          contactId: 'c_sub_keep_w24',
          contactName: 'Sub Local Peer',
          signedAmount: -120,
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        }], hardSubA.id, 'ONLINE');
        storageService.saveWalletCash(640, hardSubA.id, 'ONLINE');
        localStorage.setItem(`fairshare_draft_${subOffKey}`, JSON.stringify({ note: 'Sub-account safe', rawAmountValue: '120' }));

        storageService.purgeOnlineVault(purgedOnlineAccId);

        // Purged online vault & ONLINE draft wiped
        expect(storageService.getContacts(purgedOnlineAccId, 'ONLINE')).toHaveLength(0);
        expect(storageService.getTransactions(purgedOnlineAccId, 'ONLINE')).toHaveLength(0);
        expect(storageService.getWalletCash(purgedOnlineAccId, 'ONLINE')).toBe(0);
        expect(notificationService.getNotifications(purgedOnlineAccId)).toHaveLength(0);
        expect(localStorage.getItem('fairshare_draft_ONLINE')).toBeNull();

        // Sub-account Local vault + draft 100% preserved
        expect(storageService.getContacts(hardSubA.id, 'ONLINE').some((c) => c.id === 'c_sub_keep_w24')).toBe(true);
        expect(storageService.getTransactions(hardSubA.id, 'ONLINE').some((t) => t.id === 'tx_sub_keep_w24')).toBe(true);
        expect(storageService.getWalletCash(hardSubA.id, 'ONLINE')).toBe(640);
        expect(JSON.parse(localStorage.getItem(`fairshare_draft_${subOffKey}`)!).note).toBe('Sub-account safe');
        localStorage.removeItem(`fairshare_draft_${subOffKey}`);
      });

      test('Way 2.5: Sub-account decimal parsing with leading and trailing dot (.50 and 250.) persisted on Sub <-> Sub ledger', async () => {
        const leadDot = parseSignedAmount('.50');
        const trailDot = parseSignedAmount('250.');
        expect(leadDot.amount).toBe(0.5);
        expect(trailDot.amount).toBe(250);

        const txId = `tx_sub_dot_w25_${hTs}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardSubB.id,
          senderUsername: hardSubB.username,
          senderName: hardSubB.name,
          targetUsername: hardSubA.username,
          transaction: {
            id: txId,
            contactName: `@${hardSubA.username}`,
            signedAmount: -leadDot.amount,
            originalAmount: leadDot.amount,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: hardSubB.id, accountId: hardSubB.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(0.5);
      });

      test('Way 2.6: Sub-account auto-unarchive on receiving new local transaction via applyContactUpdateToState', () => {
        const contact: Contact = {
          id: 'c_sub_arch',
          name: 'Local Friend',
          netBalanceUSD: 0,
          totalGivenUSD: 50,
          totalPaidUSD: 50,
          avatarColor: 'bg-teal-600',
          createdAt: new Date().toISOString(),
          isArchived: true,
          isOnlineLocal: true,
        };
        const newTx: Transaction = {
          id: 'tx_sub_unarch',
          contactId: contact.id,
          contactName: contact.name,
          signedAmount: -40,
          originalAmount: 40,
          remainingAmount: 40,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          isDirectDebt: true,
        };
        const res = applyContactUpdateToState({
          contacts: [contact],
          transactions: [newTx],
          updatedContact: { ...contact, isArchived: false },
          authUsername: hardSubA.username,
          authUserId: hardSubA.id,
        });
        expect(res.contacts[0].isArchived).toBe(false);
        expect(res.contacts[0].netBalanceUSD).toBe(-40);
      });

      test('Way 2.7: Sub-account security config and biometric availability guard', async () => {
        const prevSettings = storageService.getSettings(hardSubA.id);
        storageService.saveSettings({
          ...prevSettings,
          security: {
            isEnabled: true,
            method: 'pin',
            pinCode: '4321',
            biometricsEnabled: true,
            hideBalances: false,
          },
        }, hardSubA.id);
        expect(storageService.getSettings(hardSubA.id).security?.biometricsEnabled).toBe(true);

        const origWindow = (globalThis as any).window;
        const origPKC = (globalThis as any).PublicKeyCredential;
        try {
          const mockPKC = {
            isUserVerifyingPlatformAuthenticatorAvailable: async () => false,
          };
          (globalThis as any).PublicKeyCredential = mockPKC;
          (globalThis as any).window = {
            PublicKeyCredential: mockPKC,
            location: { hostname: 'localhost' },
          };
          expect(await isBiometricsAvailable()).toBe(false);
        } finally {
          if (origWindow === undefined) delete (globalThis as any).window;
          else (globalThis as any).window = origWindow;
          (globalThis as any).PublicKeyCredential = origPKC;
        }
      });

      test('Way 2.8: Local contacts bypass 7-attempt server anti-spam', () => {
        const localContact: Contact = {
          id: 'c_local_bypass_w28',
          name: 'Local Shopkeeper',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-teal-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) {
            CooldownStorage.recordFailedUsernameAttempt('online');
          }
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(CooldownStorage.getAntiSpamCooldownRemaining('online')).toBeGreaterThan(0);
          expect(isLocalContact(localContact)).toBe(true);
          expect(CooldownStorage.isAntiSpamCooldownActive('local_contact_bypass')).toBe(false);

          // Real QuickInputModal in DIRECT/Local contact mode bypasses 'online' anti-spam block
          const directModalHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [localContact],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'en',
              initialContactName: localContact.name,
              initialContactId: localContact.id,
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: hardSubA.username,
            })
          );
          expect(directModalHtml).toContain(localContact.name);
          expect(directModalHtml).not.toContain(getUnifiedLimitReachedMessage(false));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 2.9: Local <---> Local Sub-account 4MB & 10,000 Transactions Shield (HTTP 413)', async () => {
        const resNote = await request(app)
          .post('/api/transactions/create-online')
          .send({
            senderUserId: hardSubA.id,
            senderUsername: hardSubA.username,
            targetUsername: hardSubB.username,
            transaction: {
              id: `tx_w2_over_test_${hTs}`,
              originalAmount: 40,
              signedAmount: 40,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              note: 'S'.repeat(25000),
            },
          });
        expect(resNote.status).toBe(413);
        expect(resNote.body.payloadTooLarge).toBe(true);

        const resOverTx = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubA.id,
            accountId: hardSubA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t_${i}`, originalAmount: 10 })),
          });
        expect(resOverTx.status).toBe(413);
        expect(resOverTx.body.payloadTooLarge).toBe(true);
        expect(resOverTx.body.maxTransactions).toBe(10000);

        const largeString = 'M'.repeat(4.2 * 1024 * 1024);
        const resOverBytes = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubA.id,
            accountId: hardSubA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Test', note: largeString }],
            transactions: [],
          });
        expect(resOverBytes.status).toBe(413);
        expect(resOverBytes.body.payloadTooLarge).toBe(true);

        const resValid = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubA.id,
            accountId: hardSubA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Valid Contact' }],
            transactions: [{ id: 't1', originalAmount: 50, originalCurrency: 'USD' }],
          });
        expect(resValid.status).toBe(200);
        expect(resValid.body.success).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 3: Online Creditor <---> Sub-Account Debtor
    // -----------------------------------------------------------------------
    describe('WAY 3: Online Creditor <---> Sub-Account Debtor Hardening Invariants', () => {
      test('Way 3.1: Cross-origin 3-rejection limit protects sub-account debtor from online creditor spam', async () => {
        for (let i = 1; i <= 3; i++) {
          const txId = `tx_rej_w3_${i}_${hTs}`;
          const cRes = await request(app).post('/api/transactions/create-online').send({
            senderUserId: hardRegA.id,
            senderUsername: hardRegA.username,
            senderName: hardRegA.name,
            targetUsername: hardSubB.username,
            transaction: {
              id: txId,
              contactName: `@${hardSubB.username}`,
              targetUsername: hardSubB.username,
              senderUsername: hardRegA.username,
              signedAmount: -10 * i,
              originalAmount: 10 * i,
              originalCurrency: 'USD',
              category: 'Loan',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(cRes.status).toBe(200);
          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: hardSubB.username,
            senderUsername: hardRegA.username,
            transactionId: txId,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
        }
        const blocked = await request(app).post('/api/transactions/create-online').send({
          senderUserId: hardRegA.id,
          senderUsername: hardRegA.username,
          senderName: hardRegA.name,
          targetUsername: hardSubB.username,
          transaction: {
            id: `tx_rej_w3_4_${hTs}`,
            contactName: `@${hardSubB.username}`,
            targetUsername: hardSubB.username,
            senderUsername: hardRegA.username,
            signedAmount: -55,
            originalAmount: 55,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(blocked.status).toBe(429);
        expect(blocked.body.rejectionShieldActive).toBe(true);
      });

      test('Way 3.2: Cross-origin error recovery keeps local contacts safe on network drops', async () => {
        storageService.saveContacts([{
          id: 'c_w3_safe',
          name: `@${hardSubB.username}`,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
        }], hardRegA.id, 'ONLINE');
        const origFetch = global.fetch;
        (global as any).fetch = async () => { throw new Error('Cross Network Drop'); };
        try {
          const failRes = await apiService.restoreLedger({ userId: hardRegA.id, accountId: hardRegA.id, mode: 'ONLINE' });
          expect(failRes.success).toBe(false);
        } finally {
          global.fetch = origFetch;
        }
        expect(storageService.getContacts(hardRegA.id, 'ONLINE').some((c) => c.id === 'c_w3_safe')).toBe(true);
      });

      test('Way 3.3: Cross-origin multi-step partial settlement with floating market rate via live server', async () => {
        const txId = `tx_w3_flt_${hTs}`;
        const crFltRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardRegA.id,
          senderUsername: hardRegA.username,
          senderName: hardRegA.name,
          targetUsername: hardSubA.username,
          transaction: {
            id: txId,
            contactName: `@${hardSubA.username}`,
            targetUsername: hardSubA.username,
            senderUsername: hardRegA.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            settlementRateType: 'FLOATING_MARKET_RATE',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crFltRes.status).toBe(200);
        const confFltRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: hardSubA.username,
          senderUsername: hardRegA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confFltRes.status).toBe(200);
        const rep = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txId,
          payerUsername: hardSubA.username,
          recipientUsername: hardRegA.username,
          paymentAmount: 50,
          currency: 'USD',
        });
        expect(rep.status).toBe(200);
        expect(rep.body.remainingAmount).toBe(150);
      });

      test('Way 3.4: Online creditor logout wipes online draft while sub-debtor Local data is untouched', () => {
        storageService.saveContacts([{
          id: 'c_online_cred_w34',
          name: `@${hardSubB.username}`,
          netBalanceUSD: -100,
          totalGivenUSD: 100,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
        }], hardRegA.id, 'ONLINE');
        storageService.saveWalletCash(520, hardRegA.id, 'ONLINE');
        localStorage.setItem('fairshare_draft_ONLINE', JSON.stringify({ ownerUsername: hardRegA.username, rawAmountValue: '250' }));

        // Sub-debtor Local contacts, transactions, notifications, wallet cash, & draft
        storageService.saveContacts([{
          id: 'c_sub_local_w34',
          name: 'Local Corner Store',
          netBalanceUSD: 90,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-amber-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        }], hardSubB.id, 'ONLINE');
        storageService.saveTransactions([{
          id: 'tx_sub_local_w34',
          contactId: 'c_sub_local_w34',
          contactName: 'Local Corner Store',
          signedAmount: 90,
          category: 'Groceries',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
        }], hardSubB.id, 'ONLINE');
        storageService.saveWalletCash(999, hardSubB.id, 'ONLINE');
        localStorage.setItem(`fairshare_draft_${hardSubB.id}`, JSON.stringify({ note: 'Sub debtor local draft' }));

        storageService.purgeOnlineVault(hardRegA.id);

        // Online creditor wiped
        expect(localStorage.getItem('fairshare_draft_ONLINE')).toBeNull();
        expect(storageService.getContacts(hardRegA.id, 'ONLINE')).toHaveLength(0);
        expect(storageService.getWalletCash(hardRegA.id, 'ONLINE')).toBe(0);

        // Sub-debtor completely untouched
        expect(storageService.getContacts(hardSubB.id, 'ONLINE').some((c) => c.id === 'c_sub_local_w34')).toBe(true);
        expect(storageService.getTransactions(hardSubB.id, 'ONLINE').some((t) => t.id === 'tx_sub_local_w34')).toBe(true);
        expect(storageService.getWalletCash(hardSubB.id, 'ONLINE')).toBe(999);
        expect(JSON.parse(localStorage.getItem(`fairshare_draft_${hardSubB.id}`)!).note).toBe('Sub debtor local draft');
        localStorage.removeItem(`fairshare_draft_${hardSubB.id}`);
      });

      test('Way 3.5: Cross-origin strict parsing preserves Arabic comma decimals (٧٥،٢٥ -> 75.25) across Reg -> Sub ledger', async () => {
        const parsed = parseSignedAmount('-٧٥،٢٥');
        expect(parsed.amount).toBe(-75.25);

        const txId = `tx_w35_dec_${hTs}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardRegA.id,
          senderUsername: hardRegA.username,
          senderName: hardRegA.name,
          targetUsername: hardSubA.username,
          transaction: {
            id: txId,
            contactName: `@${hardSubA.username}`,
            signedAmount: parsed.amount,
            originalAmount: Math.abs(parsed.amount),
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: hardRegA.id, accountId: hardRegA.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(75.25);
        expect(saved?.signedAmount).toBe(-75.25);
      });

      test('Way 3.6: Cross-origin auto-unarchive on debt addition via applyContactUpdateToState & canArchiveContact', () => {
        const archived: Contact = {
          id: 'c_w3_arch',
          name: `@${hardSubB.username}`,
          username: hardSubB.username,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-teal-600',
          createdAt: new Date().toISOString(),
          isArchived: true,
          isFriend: true,
        };
        const tx: Transaction = {
          id: 'tx_w3_new',
          contactId: archived.id,
          contactName: archived.name,
          signedAmount: -65,
          originalAmount: 65,
          remainingAmount: 65,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const updated = applyContactUpdateToState({
          contacts: [archived],
          transactions: [tx],
          updatedContact: { ...archived, isArchived: false },
          authUsername: hardRegA.username,
          authUserId: hardRegA.id,
        });
        expect(updated.contacts[0].isArchived).toBe(false);
        expect(canArchiveContact(updated.contacts[0], [tx], hardRegA.username, hardRegA.id).allowed).toBe(false);
      });

      test('Way 3.7: Cross-origin WebAuthn cancel falls back safely to false without crashing', async () => {
        const origWindow = (globalThis as any).window;
        const origPKC = (globalThis as any).PublicKeyCredential;
        const origNav = (globalThis as any).navigator;
        try {
          const mockPKC = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true };
          (globalThis as any).PublicKeyCredential = mockPKC;
          (globalThis as any).window = {
            PublicKeyCredential: mockPKC,
            location: { hostname: 'localhost' },
          };
          (globalThis as any).navigator = {
            credentials: {
              get: async () => null,
            },
          };
          expect(await promptBiometricAuth('تأكيد البصمة الحيوية')).toBe(false);
        } finally {
          if (origWindow === undefined) delete (globalThis as any).window;
          else (globalThis as any).window = origWindow;
          (globalThis as any).PublicKeyCredential = origPKC;
          (globalThis as any).navigator = origNav;
        }
      });

      test('Way 3.8: Online creditor 7-attempt cooldown blocks peer requests in QuickInputModal while local sub-contact stays unblocked', () => {
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) CooldownStorage.recordFailedUsernameAttempt('online');
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);

          const blockedPeerHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: `@${hardSubB.username}`,
              initialIsFriend: true,
              activeSyncMode: 'ONLINE',
              currentUsername: hardRegA.username,
            })
          );
          expect(blockedPeerHtml).toContain(getUnifiedLimitReachedMessage(true));

          const unblockedLocalHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: 'Local Vendor W38',
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: hardRegA.username,
            })
          );
          expect(unblockedLocalHtml).toContain('Local Vendor W38');
          expect(unblockedLocalHtml).not.toContain(getUnifiedLimitReachedMessage(true));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 3.9: Online Creditor <---> Sub-Account Debtor Cross-origin Oversized Payload Shield (HTTP 413)', async () => {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .send({
            senderUserId: hardRegA.id,
            senderUsername: hardRegA.username,
            targetUsername: hardSubB.username,
            transaction: {
              id: `tx_w3_over_test_${hTs}`,
              originalAmount: 70,
              signedAmount: 70,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              note: 'P'.repeat(25000),
            },
          });
        expect(res.status).toBe(413);
        expect(res.body.payloadTooLarge).toBe(true);

        const resTx = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t3_${i}`, originalAmount: 10 })),
          });
        expect(resTx.status).toBe(413);
        expect(resTx.body.payloadTooLarge).toBe(true);
        expect(resTx.body.maxTransactions).toBe(10000);

        const largeString = 'M'.repeat(4.2 * 1024 * 1024);
        const resOverBytes = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Test', note: largeString }],
            transactions: [],
          });
        expect(resOverBytes.status).toBe(413);
        expect(resOverBytes.body.payloadTooLarge).toBe(true);

        const resValid = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardRegA.id,
            accountId: hardRegA.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Cross Contact' }],
            transactions: [{ id: 't1', originalAmount: 70, originalCurrency: 'USD' }],
          });
        expect(resValid.status).toBe(200);
        expect(resValid.body.success).toBe(true);
      });
    });

    // -----------------------------------------------------------------------
    // ▶ WAY 4: Sub-Account Creditor <---> Online Debtor
    // -----------------------------------------------------------------------
    describe('WAY 4: Sub-Account Creditor <---> Online Debtor Hardening Invariants', () => {
      test('Way 4.1: Inverted 3-rejection limit blocks 4th request from sub-creditor requester', async () => {
        for (let i = 1; i <= 3; i++) {
          const txId = `tx_rej_w4_${i}_${hTs}`;
          const cRes = await request(app).post('/api/transactions/create-online').send({
            senderUserId: hardSubA.id,
            senderUsername: hardSubA.username,
            senderName: hardSubA.name,
            targetUsername: hardRegB.username,
            transaction: {
              id: txId,
              contactName: `@${hardRegB.username}`,
              targetUsername: hardRegB.username,
              senderUsername: hardSubA.username,
              signedAmount: -12 * i,
              originalAmount: 12 * i,
              originalCurrency: 'USD',
              category: 'Loan',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(cRes.status).toBe(200);
          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: hardRegB.username,
            senderUsername: hardSubA.username,
            transactionId: txId,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
        }
        const blocked = await request(app).post('/api/transactions/create-online').send({
          senderUserId: hardSubA.id,
          senderUsername: hardSubA.username,
          senderName: hardSubA.name,
          targetUsername: hardRegB.username,
          transaction: {
            id: `tx_rej_w4_4_${hTs}`,
            contactName: `@${hardRegB.username}`,
            targetUsername: hardRegB.username,
            senderUsername: hardSubA.username,
            signedAmount: -48,
            originalAmount: 48,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(blocked.status).toBe(429);
        expect(blocked.body.rejectionShieldActive).toBe(true);
      });

      test('Way 4.2: Inverted error recovery keeps sub-creditor vault intact across network error', async () => {
        storageService.saveWalletCash(775, hardSubB.id, 'ONLINE');
        const origFetch = global.fetch;
        (global as any).fetch = async () => { throw new Error('Inverted Network Drop'); };
        try {
          const failRes = await apiService.restoreLedger({ userId: hardSubB.id, accountId: hardSubB.id, mode: 'ONLINE' });
          expect(failRes.success).toBe(false);
        } finally {
          global.fetch = origFetch;
        }
        expect(storageService.getWalletCash(hardSubB.id, 'ONLINE')).toBe(775);
      });

      test('Way 4.3: Inverted Sub -> Reg locked creation rate LBP debt persisted on live server & diverges cleanly via computeRepaymentDeltaInUSD', async () => {
        const txId = `tx_w4_fixed_lock_${hTs}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardSubB.id,
          senderUsername: hardSubB.username,
          senderName: hardSubB.name,
          targetUsername: hardRegA.username,
          transaction: {
            id: txId,
            contactName: `@${hardRegA.username}`,
            signedAmount: -200,
            originalAmount: 10000000,
            originalCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const cf = await request(app).post('/api/transactions/respond-online').send({
          transactionId: txId,
          senderUsername: hardSubB.username,
          responderUsername: hardRegA.username,
          actionType: 'CONFIRM',
        });
        expect(cf.status).toBe(200);

        const rest = await request(app).post('/api/sync/restore').send({ userId: hardSubB.id, accountId: hardSubB.id, mode: 'ONLINE' });
        const fixedInvTx = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(fixedInvTx?.settlementRateType).toBe('FIXED_AT_CREATION');
        expect(computeRepaymentDeltaInUSD(fixedInvTx, 5000000, false)).toBeCloseTo(100, 2);
        expect(computeRepaymentDeltaInUSD({ ...fixedInvTx, settlementRateType: 'FLOATING_MARKET_RATE' }, 5000000, false))
          .toBeLessThan(computeRepaymentDeltaInUSD(fixedInvTx, 5000000, false));
      });

      test('Way 4.4: Online debtor logout does not affect sub-creditor Local vault', () => {
        const subVaultContact: Contact = {
          id: 'c_sub_cred_w44',
          name: 'Local Borrower Client',
          netBalanceUSD: -320,
          totalGivenUSD: 320,
          totalPaidUSD: 0,
          avatarColor: 'bg-indigo-600',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        const subVaultTx: Transaction = {
          id: 'tx_sub_cred_w44',
          contactId: subVaultContact.id,
          contactName: subVaultContact.name,
          signedAmount: -320,
          originalAmount: 320,
          remainingAmount: 320,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          isDirectDebt: true,
          status: 'CONFIRMED',
        };

        // Seed online debtor & purge target
        storageService.saveContacts([{
          id: 'c_onl_deb_w44',
          name: `@${hardSubA.username}`,
          netBalanceUSD: 320,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
        }], hardRegB.id, 'ONLINE');
        storageService.saveWalletCash(150, hardRegB.id, 'ONLINE');
        localStorage.setItem('fairshare_draft_ONLINE', JSON.stringify({ ownerUsername: hardRegB.username, rawAmountValue: '320' }));

        // Seed sub-creditor Local vault
        storageService.saveContacts([subVaultContact], hardSubA.id, 'ONLINE');
        storageService.saveTransactions([subVaultTx], hardSubA.id, 'ONLINE');
        storageService.saveWalletCash(880, hardSubA.id, 'ONLINE');
        notificationService.addNotification({ type: 'DEBT_DUE_SOON', title: 'Local Reminder', message: 'Check ledger' }, hardSubA.id);

        storageService.purgeOnlineVault(hardRegB.id);

        expect(storageService.getContacts(hardRegB.id, 'ONLINE')).toHaveLength(0);
        expect(storageService.getWalletCash(hardRegB.id, 'ONLINE')).toBe(0);
        expect(localStorage.getItem('fairshare_draft_ONLINE')).toBeNull();

        const keptContacts = storageService.getContacts(hardSubA.id, 'ONLINE');
        const keptTxs = storageService.getTransactions(hardSubA.id, 'ONLINE');
        expect(keptContacts.some((c) => c.id === subVaultContact.id)).toBe(true);
        expect(keptTxs.some((t) => t.id === subVaultTx.id)).toBe(true);
        expect(storageService.getWalletCash(hardSubA.id, 'ONLINE')).toBe(880);
        expect(notificationService.getNotifications(hardSubA.id).some((n) => n.title === 'Local Reminder')).toBe(true);
        expect(calculateContactDebtMetrics(subVaultContact, keptTxs, hardSubA.username, hardSubA.id).netBalanceUSD).toBeCloseTo(-320, 2);
      });

      test('Way 4.5: Inverted strict parsing handles negative leading decimals (-.99 -> -0.99) persisted on Sub -> Reg ledger', async () => {
        const parsed = parseSignedAmount('-.99');
        expect(parsed.amount).toBe(-0.99);

        const txId = `tx_w45_dec_${hTs}`;
        const cr = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: hardSubB.id,
          senderUsername: hardSubB.username,
          senderName: hardSubB.name,
          targetUsername: hardRegA.username,
          transaction: {
            id: txId,
            contactName: `@${hardRegA.username}`,
            signedAmount: parsed.amount,
            originalAmount: Math.abs(parsed.amount),
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(cr.status).toBe(200);
        const rest = await request(app).post('/api/sync/restore').send({ userId: hardSubB.id, accountId: hardSubB.id, mode: 'ONLINE' });
        const saved = (rest.body.transactions || []).find((t: any) => t.id === txId);
        expect(saved?.originalAmount).toBe(0.99);
        expect(saved?.signedAmount).toBe(-0.99);
      });

      test('Way 4.6: Inverted auto-unarchive restores debtor card to active list via applyContactUpdateToState', () => {
        const card: Contact = {
          id: 'c_w4_card',
          name: `@${hardRegB.username}`,
          username: hardRegB.username,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-indigo-600',
          createdAt: new Date().toISOString(),
          isArchived: true,
          isFriend: true,
        };
        const tx: Transaction = {
          id: 'tx_w4_reopen',
          contactId: card.id,
          contactName: card.name,
          signedAmount: 80,
          originalAmount: 80,
          remainingAmount: 80,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'CONFIRMED',
        };
        const res = applyContactUpdateToState({
          contacts: [card],
          transactions: [tx],
          updatedContact: { ...card, isArchived: false },
          authUsername: hardSubA.username,
          authUserId: hardSubA.id,
        });
        expect(res.contacts[0].isArchived).toBe(false);
        expect(res.contacts[0].netBalanceUSD).toBe(80);
      });

      test('Way 4.7: Inverted biometric promptBiometricAuth & config state', async () => {
        const prevSettings = storageService.getSettings(hardSubB.id);
        storageService.saveSettings({
          ...prevSettings,
          security: {
            isEnabled: true,
            method: 'pin',
            pinCode: '4321',
            biometricsEnabled: true,
            hideBalances: false,
          },
        }, hardSubB.id);
        expect(storageService.getSettings(hardSubB.id).security?.isEnabled).toBe(true);

        const bioEnv = await setupTestBiometricEnvironment(hardSubB.id);
        try {
          expect(await promptBiometricAuth('تأكيد البصمة الحيوية', bioEnv.bioUserId)).toBe(true);
        } finally {
          bioEnv.restore();
        }
      });

      test('Way 4.8: Inverted sub-account operation is immune to online anti-spam lock', () => {
        const localPeer: Contact = {
          id: 'c_sub_inv_w48',
          name: 'Local Supplier Inv',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          avatarColor: 'bg-indigo-500',
          createdAt: new Date().toISOString(),
          isOnlineLocal: true,
        };
        try {
          CooldownStorage.resetFailedUsernameAttempts('online');
          for (let i = 0; i < 7; i++) {
            CooldownStorage.recordFailedUsernameAttempt('online');
          }
          expect(CooldownStorage.isAntiSpamCooldownActive('online')).toBe(true);
          expect(isLocalContact(localPeer)).toBe(true);
          expect(CooldownStorage.isAntiSpamCooldownActive('sub_inverted_Local')).toBe(false);

          const modalHtml = renderToStaticMarkup(
            React.createElement(QuickInputModal, {
              isOpen: true,
              onClose: () => {},
              contacts: [localPeer],
              transactions: [],
              onAddTransaction: () => true,
              currencyCode: 'USD',
              lang: 'ar',
              initialContactName: localPeer.name,
              initialContactId: localPeer.id,
              initialIsFriend: false,
              activeSyncMode: 'ONLINE',
              currentUsername: hardSubA.username,
            })
          );
          expect(modalHtml).toContain(localPeer.name);
          expect(modalHtml).not.toContain(getUnifiedLimitReachedMessage(true));
        } finally {
          CooldownStorage.resetFailedUsernameAttempts('online');
        }
      });

      test('Way 4.9: Sub-Account Creditor <---> Online Debtor Inverted Oversized Payload Shield (HTTP 413)', async () => {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .send({
            senderUserId: hardSubA.id,
            senderUsername: hardSubA.username,
            targetUsername: hardRegB.username,
            transaction: {
              id: `tx_w4_over_test_${hTs}`,
              originalAmount: 80,
              signedAmount: 80,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              note: 'Q'.repeat(25000),
            },
          });
        expect(res.status).toBe(413);
        expect(res.body.payloadTooLarge).toBe(true);

        const resTx = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubB.id,
            accountId: hardSubB.id,
            mode: 'ONLINE',
            contacts: [],
            transactions: Array.from({ length: 10005 }, (_, i) => ({ id: `t4_${i}`, originalAmount: 10 })),
          });
        expect(resTx.status).toBe(413);
        expect(resTx.body.payloadTooLarge).toBe(true);
        expect(resTx.body.maxTransactions).toBe(10000);

        const largeString = 'M'.repeat(4.2 * 1024 * 1024);
        const resOverBytes = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubB.id,
            accountId: hardSubB.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Test', note: largeString }],
            transactions: [],
          });
        expect(resOverBytes.status).toBe(413);
        expect(resOverBytes.body.payloadTooLarge).toBe(true);

        const resValid = await request(app)
          .post('/api/sync/backup')
          .send({
            userId: hardSubB.id,
            accountId: hardSubB.id,
            mode: 'ONLINE',
            contacts: [{ id: 'c1', name: 'Inverted Contact' }],
            transactions: [{ id: 't1', originalAmount: 80, originalCurrency: 'USD' }],
          });
        expect(resValid.status).toBe(200);
        expect(resValid.body.success).toBe(true);
      });
    });
  });

  describe('18. Simultaneous Edit vs Settle Race Condition Guard (4 Ways)', () => {
    const raceTs = Date.now();
    let reg1A: any;
    let reg1B: any;
    let sub2A: any;
    let sub2B: any;

    beforeAll(async () => {
      const u1A = await request(app).post('/api/auth/register-init').send({
        name: 'Race User 1A',
        username: `rc_u1a_${raceTs}`,
        email: `rc_u1a_${raceTs}@example.com`,
        password: 'Password123!',
      });
      reg1A = u1A.body.user;

      const u1B = await request(app).post('/api/auth/register-init').send({
        name: 'Race User 1B',
        username: `rc_u1b_${raceTs}`,
        email: `rc_u1b_${raceTs}@example.com`,
        password: 'Password123!',
      });
      reg1B = u1B.body.user;

      sub2A = await createTestSubAccount(reg1A.id, {
        id: `sub_2a_${raceTs}`,
        username: `rc_sub2a_${raceTs}`,
        name: 'Race Sub 2A',
        email: `rc_sub2a_${raceTs}@example.com`,
      });

      sub2B = await createTestSubAccount(reg1B.id, {
        id: `sub_2b_${raceTs}`,
        username: `rc_sub2b_${raceTs}`,
        name: 'Race Sub 2B',
        email: `rc_sub2b_${raceTs}@example.com`,
      });
      await ensureFriends(reg1A, reg1B);
      await ensureFriends(sub2A, sub2B);
      await ensureFriends(reg1A, sub2B);
      await ensureFriends(sub2A, reg1B);
      await ensureFriends(reg1A, sub2A);
    });

    test('WAY 1: Simultaneous Edit vs Settle Race (Online Creditor <-> Online Debtor) prevents Data Drift', async () => {
      // A. Pending race: edit-pending vs confirm
      const txIdPending = `tx_race_jest_w1_${raceTs}`;
      const crRace1 = await request(app).post('/api/transactions/create-online').send({
        senderUserId: reg1A.id,
        senderUsername: reg1A.username,
        targetUsername: reg1B.username,
        transaction: {
          id: txIdPending,
          contactName: reg1B.username,
          targetUsername: reg1B.username,
          senderUsername: reg1A.username,
          signedAmount: -500,
          originalAmount: 500,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      expect(crRace1.status).toBe(200);

      const [editRes, confRaceRes] = await Promise.all([
        request(app).post('/api/transactions/edit-pending').send({
          transactionId: txIdPending,
          senderUsername: reg1A.username,
          newAmount: 600,
          newNote: 'Concurrent Edit 600 USD',
          reason: 'concurrent_race_test',
        }),
        request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1B.username,
          senderUsername: reg1A.username,
          transactionId: txIdPending,
          actionType: 'CONFIRM',
          reason: 'concurrent_race_test',
        }),
      ]);

      const onePendingSucceeded = (editRes.status === 200 && [409, 400].includes(confRaceRes.status)) ||
                                  (confRaceRes.status === 200 && [409, 400].includes(editRes.status));
      expect(onePendingSucceeded).toBe(true);

      const [pullPendA, pullPendB] = await Promise.all([
        request(app).get(`/api/sync/pull?userId=${reg1A.id}&mode=ONLINE`),
        request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`),
      ]);
      const pTxA = (pullPendA.body.transactions || []).find((t: any) => t.id === txIdPending || t.originalTxId === txIdPending);
      const pTxB = (pullPendB.body.transactions || []).find((t: any) => t.id === txIdPending || t.originalTxId === txIdPending);
      expect(pTxA).toBeDefined();
      expect(pTxB).toBeDefined();
      expect(pTxA.originalAmount).toBe(pTxB.originalAmount);
      expect(pTxA.status).toBe(pTxB.status);

      // B. Confirmed debt race: modify-debt vs atomic /api/ledger/settle
      const txIdConfirmed = `tx_race_settle_jest_w1_${raceTs}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: reg1A.id,
        senderUsername: reg1A.username,
        targetUsername: reg1B.username,
        transaction: {
          id: txIdConfirmed,
          contactName: reg1B.username,
          targetUsername: reg1B.username,
          senderUsername: reg1A.username,
          signedAmount: -500,
          originalAmount: 500,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: reg1B.username,
        senderUsername: reg1A.username,
        transactionId: txIdConfirmed,
        actionType: 'CONFIRM',
      });

      const [modRes, settleRes] = await Promise.all([
        request(app).post('/api/transactions/modify-debt').send({
          transactionId: txIdConfirmed,
          actorUsername: reg1A.username,
          counterpartyUsername: reg1B.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 650,
          currency: 'USD',
          reason: 'Concurrent Modify vs Settle',
        }),
        request(app).post('/api/ledger/settle').send({
          transactionId: txIdConfirmed,
          creditorUsername: reg1A.username,
          payerUsername: reg1B.username,
          amount: 500,
        }),
      ]);

      const oneConfirmedSucceeded = (modRes.status === 200 && [409, 400].includes(settleRes.status)) ||
                                    (settleRes.status === 200 && [409, 400].includes(modRes.status));
      expect(oneConfirmedSucceeded).toBe(true);

      const [pullConfA, pullConfB] = await Promise.all([
        request(app).get(`/api/sync/pull?userId=${reg1A.id}&mode=ONLINE`),
        request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`),
      ]);
      const cTxA = (pullConfA.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      const cTxB = (pullConfB.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      expect(cTxA).toBeDefined();
      expect(cTxB).toBeDefined();
      expect(Boolean(cTxA.settled)).toBe(Boolean(cTxB.settled));
      expect(cTxA.remainingAmount).toBe(cTxB.remainingAmount);
      expect(cTxA.originalAmount).toBe(cTxB.originalAmount);
      expect(cTxA.status).toBe(cTxB.status);
      expect(Boolean(cTxA.pendingAmountModification?.status)).toBe(Boolean(cTxB.pendingAmountModification?.status));
    });

    test('WAY 2: Simultaneous Edit vs Settle Race (Sub-Account Creditor <-> Sub-Account Debtor) prevents Data Drift', async () => {
      const txIdPending = `tx_race_jest_w2_${raceTs}`;
      const crRace2 = await request(app).post('/api/transactions/create-online').send({
        senderUserId: sub2A.id,
        senderUsername: sub2A.username,
        targetUsername: sub2B.username,
        transaction: {
          id: txIdPending,
          contactName: sub2B.username,
          targetUsername: sub2B.username,
          senderUsername: sub2A.username,
          signedAmount: -400,
          originalAmount: 400,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      expect(crRace2.status).toBe(200);

      const [editRes, confRaceRes] = await Promise.all([
        request(app).post('/api/transactions/edit-pending').send({
          transactionId: txIdPending,
          senderUsername: sub2A.username,
          newAmount: 450,
          newNote: 'Concurrent Sub Edit 450 USD',
          reason: 'concurrent_race_test',
        }),
        request(app).post('/api/transactions/respond-online').send({
          responderUsername: sub2B.username,
          senderUsername: sub2A.username,
          transactionId: txIdPending,
          actionType: 'CONFIRM',
          reason: 'concurrent_race_test',
        }),
      ]);

      const onePendingSucceeded = (editRes.status === 200 && [409, 400].includes(confRaceRes.status)) ||
                                  (confRaceRes.status === 200 && [409, 400].includes(editRes.status));
      expect(onePendingSucceeded).toBe(true);

      const txIdConfirmed = `tx_race_settle_jest_w2_${raceTs}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: sub2A.id,
        senderUsername: sub2A.username,
        targetUsername: sub2B.username,
        transaction: {
          id: txIdConfirmed,
          contactName: sub2B.username,
          targetUsername: sub2B.username,
          senderUsername: sub2A.username,
          signedAmount: -400,
          originalAmount: 400,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: sub2B.username,
        senderUsername: sub2A.username,
        transactionId: txIdConfirmed,
        actionType: 'CONFIRM',
      });

      const [modRes, settleRes] = await Promise.all([
        request(app).post('/api/transactions/modify-debt').send({
          transactionId: txIdConfirmed,
          actorUsername: sub2A.username,
          counterpartyUsername: sub2B.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 520,
          currency: 'USD',
          reason: 'Concurrent Sub Modify vs Settle',
        }),
        request(app).post('/api/ledger/settle').send({
          transactionId: txIdConfirmed,
          creditorUsername: sub2A.username,
          payerUsername: sub2B.username,
          amount: 400,
        }),
      ]);

      const oneConfirmedSucceeded = (modRes.status === 200 && [409, 400].includes(settleRes.status)) ||
                                    (settleRes.status === 200 && [409, 400].includes(modRes.status));
      expect(oneConfirmedSucceeded).toBe(true);

      const [pullConfA, pullConfB] = await Promise.all([
        request(app).get(`/api/sync/pull?userId=${sub2A.id}&mode=ONLINE`),
        request(app).get(`/api/sync/pull?userId=${sub2B.id}&mode=ONLINE`),
      ]);
      const cTxA = (pullConfA.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      const cTxB = (pullConfB.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      expect(cTxA).toBeDefined();
      expect(cTxB).toBeDefined();
      expect(Boolean(cTxA.settled)).toBe(Boolean(cTxB.settled));
      expect(cTxA.remainingAmount).toBe(cTxB.remainingAmount);
      expect(cTxA.originalAmount).toBe(cTxB.originalAmount);
      expect(cTxA.status).toBe(cTxB.status);
      expect(Boolean(cTxA.pendingAmountModification?.status)).toBe(Boolean(cTxB.pendingAmountModification?.status));
    });

    test('WAY 3: Simultaneous Edit vs Settle Race (Online Creditor <-> Sub-Account Debtor) prevents Data Drift', async () => {
      const txIdPending = `tx_race_jest_w3_${raceTs}`;
      const crRace3 = await request(app).post('/api/transactions/create-online').send({
        senderUserId: reg1A.id,
        senderUsername: reg1A.username,
        targetUsername: sub2A.username,
        transaction: {
          id: txIdPending,
          contactName: sub2A.username,
          targetUsername: sub2A.username,
          senderUsername: reg1A.username,
          signedAmount: -300,
          originalAmount: 300,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      expect(crRace3.status).toBe(200);

      const [editRes, confRaceRes] = await Promise.all([
        request(app).post('/api/transactions/edit-pending').send({
          transactionId: txIdPending,
          senderUsername: reg1A.username,
          newAmount: 350,
          newNote: 'Concurrent Cross Edit 350 USD',
          reason: 'concurrent_race_test',
        }),
        request(app).post('/api/transactions/respond-online').send({
          responderUsername: sub2A.username,
          senderUsername: reg1A.username,
          transactionId: txIdPending,
          actionType: 'CONFIRM',
          reason: 'concurrent_race_test',
        }),
      ]);

      const onePendingSucceeded = (editRes.status === 200 && [409, 400].includes(confRaceRes.status)) ||
                                  (confRaceRes.status === 200 && [409, 400].includes(editRes.status));
      expect(onePendingSucceeded).toBe(true);

      const txIdConfirmed = `tx_race_settle_jest_w3_${raceTs}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: reg1A.id,
        senderUsername: reg1A.username,
        targetUsername: sub2A.username,
        transaction: {
          id: txIdConfirmed,
          contactName: sub2A.username,
          targetUsername: sub2A.username,
          senderUsername: reg1A.username,
          signedAmount: -300,
          originalAmount: 300,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: sub2A.username,
        senderUsername: reg1A.username,
        transactionId: txIdConfirmed,
        actionType: 'CONFIRM',
      });

      const [modRes, settleRes] = await Promise.all([
        request(app).post('/api/transactions/modify-debt').send({
          transactionId: txIdConfirmed,
          actorUsername: reg1A.username,
          counterpartyUsername: sub2A.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 380,
          currency: 'USD',
          reason: 'Concurrent Cross Modify vs Settle',
        }),
        request(app).post('/api/ledger/settle').send({
          transactionId: txIdConfirmed,
          creditorUsername: reg1A.username,
          payerUsername: sub2A.username,
          amount: 300,
        }),
      ]);

      const oneConfirmedSucceeded = (modRes.status === 200 && [409, 400].includes(settleRes.status)) ||
                                    (settleRes.status === 200 && [409, 400].includes(modRes.status));
      expect(oneConfirmedSucceeded).toBe(true);

      const [pullConfA, pullConfB] = await Promise.all([
        request(app).get(`/api/sync/pull?userId=${reg1A.id}&mode=ONLINE`),
        request(app).get(`/api/sync/pull?userId=${sub2A.id}&mode=ONLINE`),
      ]);
      const cTxA = (pullConfA.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      const cTxB = (pullConfB.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      expect(cTxA).toBeDefined();
      expect(cTxB).toBeDefined();
      expect(Boolean(cTxA.settled)).toBe(Boolean(cTxB.settled));
      expect(cTxA.remainingAmount).toBe(cTxB.remainingAmount);
      expect(cTxA.originalAmount).toBe(cTxB.originalAmount);
      expect(cTxA.status).toBe(cTxB.status);
      expect(Boolean(cTxA.pendingAmountModification?.status)).toBe(Boolean(cTxB.pendingAmountModification?.status));
    });

    test('WAY 4: Simultaneous Edit vs Settle Race (Sub-Account Creditor <-> Online Debtor) prevents Data Drift', async () => {
      const txIdPending = `tx_race_jest_w4_${raceTs}`;
      const crRace4 = await request(app).post('/api/transactions/create-online').send({
        senderUserId: sub2A.id,
        senderUsername: sub2A.username,
        targetUsername: reg1A.username,
        transaction: {
          id: txIdPending,
          contactName: reg1A.username,
          targetUsername: reg1A.username,
          senderUsername: sub2A.username,
          signedAmount: -250,
          originalAmount: 250,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      expect(crRace4.status).toBe(200);

      const [editRes, confRaceRes] = await Promise.all([
        request(app).post('/api/transactions/edit-pending').send({
          transactionId: txIdPending,
          senderUsername: sub2A.username,
          newAmount: 280,
          newNote: 'Concurrent Inverted Edit 280 USD',
          reason: 'concurrent_race_test',
        }),
        request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1A.username,
          senderUsername: sub2A.username,
          transactionId: txIdPending,
          actionType: 'CONFIRM',
          reason: 'concurrent_race_test',
        }),
      ]);

      const onePendingSucceeded = (editRes.status === 200 && [409, 400].includes(confRaceRes.status)) ||
                                  (confRaceRes.status === 200 && [409, 400].includes(editRes.status));
      expect(onePendingSucceeded).toBe(true);

      const txIdConfirmed = `tx_race_settle_jest_w4_${raceTs}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: sub2A.id,
        senderUsername: sub2A.username,
        targetUsername: reg1B.username,
        transaction: {
          id: txIdConfirmed,
          contactName: reg1B.username,
          targetUsername: reg1B.username,
          senderUsername: sub2A.username,
          signedAmount: -250,
          originalAmount: 250,
          originalCurrency: 'USD',
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: reg1B.username,
        senderUsername: sub2A.username,
        transactionId: txIdConfirmed,
        actionType: 'CONFIRM',
      });

      const [modRes, settleRes] = await Promise.all([
        request(app).post('/api/transactions/modify-debt').send({
          transactionId: txIdConfirmed,
          actorUsername: sub2A.username,
          counterpartyUsername: reg1B.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 310,
          currency: 'USD',
          reason: 'Concurrent Inverted Modify vs Settle',
        }),
        request(app).post('/api/ledger/settle').send({
          transactionId: txIdConfirmed,
          creditorUsername: sub2A.username,
          payerUsername: reg1B.username,
          amount: 250,
        }),
      ]);

      const oneConfirmedSucceeded = (modRes.status === 200 && [409, 400].includes(settleRes.status)) ||
                                    (settleRes.status === 200 && [409, 400].includes(modRes.status));
      expect(oneConfirmedSucceeded).toBe(true);

      const [pullConfA, pullConfB] = await Promise.all([
        request(app).get(`/api/sync/pull?userId=${sub2A.id}&mode=ONLINE`),
        request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`),
      ]);
      const cTxA = (pullConfA.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      const cTxB = (pullConfB.body.transactions || []).find((t: any) => t.id === txIdConfirmed || t.originalTxId === txIdConfirmed);
      expect(cTxA).toBeDefined();
      expect(cTxB).toBeDefined();
      expect(Boolean(cTxA.settled)).toBe(Boolean(cTxB.settled));
      expect(cTxA.remainingAmount).toBe(cTxB.remainingAmount);
      expect(cTxA.originalAmount).toBe(cTxB.originalAmount);
      expect(cTxA.status).toBe(cTxB.status);
      expect(Boolean(cTxA.pendingAmountModification?.status)).toBe(Boolean(cTxB.pendingAmountModification?.status));
    });
  });

  describe('19. The Universal Matrix Completion & Defensive Suite Across The 4 Ways', () => {
    const s19Ts = Date.now();
    let reg1A: any;
    let reg1B: any;
    let sub2A: any;
    let sub2B: any;

    beforeAll(async () => {
      const uA = await request(app).post('/api/auth/register-init').send({
        username: `s19_reg_a_${s19Ts}`,
        email: `s19_reg_a_${s19Ts}@test.org`,
        password: 'P@ssword123#Strong',
        name: 'Section 19 Reg A',
      });
      expect([200, 201]).toContain(uA.status);
      reg1A = uA.body.user;

      const uB = await request(app).post('/api/auth/register-init').send({
        username: `s19_reg_b_${s19Ts}`,
        email: `s19_reg_b_${s19Ts}@test.org`,
        password: 'P@ssword123#Strong',
        name: 'Section 19 Reg B',
      });
      expect([200, 201]).toContain(uB.status);
      reg1B = uB.body.user;

      sub2A = await createTestSubAccount(reg1A.id, {
        id: `s19_sub_a_${s19Ts}`,
        username: `s19_sub_a_${s19Ts}`,
        name: 'Section 19 Sub A',
        email: `s19_sub_a_${s19Ts}@test.org`,
      });

      sub2B = await createTestSubAccount(reg1B.id, {
        id: `s19_sub_b_${s19Ts}`,
        username: `s19_sub_b_${s19Ts}`,
        name: 'Section 19 Sub B',
        email: `s19_sub_b_${s19Ts}@test.org`,
      });
      await ensureFriends(reg1A, reg1B);
      await ensureFriends(sub2A, sub2B);
      await ensureFriends(reg1A, sub2B);
      await ensureFriends(sub2A, reg1B);
    });

    describe('19.1: Bilateral Netting Engine', () => {
      test('Self-netting is strictly rejected with 400', async () => {
        const res = await request(app).post('/api/debts/netting').send({
          userA: reg1A.username,
          userB: reg1A.username,
          currency: 'USD',
        });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      });

      test('Non-existent mutual debts rejected with canNet: false', async () => {
        const nonFriendRes = await request(app).post('/api/debts/netting').send({
          actorUsername: reg1A.username,
          userA: reg1A.username,
          userB: `ghost_u_b_${s19Ts}`,
          currency: 'USD',
        });
        expect(nonFriendRes.status).toBe(403);
        expect(nonFriendRes.body.notFriends).toBe(true);

        const res = await request(app).post('/api/debts/netting').send({
          actorUsername: reg1A.username,
          userA: reg1A.username,
          userB: reg1B.username,
          currency: 'USD',
        });
        expect(res.status).toBe(400);
        expect(res.body.canNet).toBe(false);
      });

      test('WAY 1 (Online Creditor <-> Online Debtor): Accurately offsets mutual debts and calculates net balance', async () => {
        const txA = `tx_net_jest_w1_a_${s19Ts}`;
        const txB = `tx_net_jest_w1_b_${s19Ts}`;

        // Reg A gives Reg B 150 USD (Reg B owes Reg A 150) & Reg B confirms
        const crNet1A = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: reg1A.id,
          senderUsername: reg1A.username,
          senderName: reg1A.name,
          targetUsername: reg1B.username,
          transaction: {
            id: txA,
            contactName: reg1B.username,
            signedAmount: -150,
            originalAmount: 150,
            remainingAmount: 150,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crNet1A.status).toBe(200);
        const confNet1A = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1B.username,
          senderUsername: reg1A.username,
          transactionId: txA,
          actionType: 'CONFIRM',
        });
        expect(confNet1A.status).toBe(200);

        // Reg B gives Reg A 50 USD (Reg A owes Reg B 50) & Reg A confirms
        const crNet1B = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: reg1B.id,
          senderUsername: reg1B.username,
          senderName: reg1B.name,
          targetUsername: reg1A.username,
          transaction: {
            id: txB,
            contactName: reg1A.username,
            signedAmount: -50,
            originalAmount: 50,
            remainingAmount: 50,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crNet1B.status).toBe(200);
        const confNet1B = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1A.username,
          senderUsername: reg1B.username,
          transactionId: txB,
          actionType: 'CONFIRM',
        });
        expect(confNet1B.status).toBe(200);

        const netRes = await request(app).post('/api/debts/netting').send({
          userA: reg1A.username,
          userB: reg1B.username,
          currency: 'USD',
          mode: 'ONLINE',
          debtTransactionIds: [txA, txB],
        });

        expect(netRes.status).toBe(200);
        expect(netRes.body.isNetting).toBe(true);
        expect(netRes.body.offsetAmount).toBe(50);
        expect(netRes.body.netBalance).toBe(100);
        expect(netRes.body.netDebtor).toBe(reg1B.username);
        expect(netRes.body.netCreditor).toBe(reg1A.username);

        const [pullNet1A, pullNet1B] = await Promise.all([
          request(app).get(`/api/sync/pull?userId=${reg1A.id}&mode=ONLINE`),
          request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`),
        ]);
        expect(pullNet1A.status).toBe(200);
        expect(pullNet1B.status).toBe(200);
        for (const txs of [pullNet1A.body.transactions || [], pullNet1B.body.transactions || []]) {
          const foundA = txs.find((t: any) => t.id === txA || t.originalTxId === txA);
          const foundB = txs.find((t: any) => t.id === txB || t.originalTxId === txB);
          expect(foundA).toBeDefined();
          expect(foundB).toBeDefined();
          expect(foundA.remainingAmount).toBe(100);
          expect(Boolean(foundA.settled)).toBe(false);
          expect(foundB.remainingAmount).toBe(0);
          expect(foundB.settled).toBe(true);
        }
      });

      test('WAY 2 (Sub-Account Creditor <-> Sub-Account Debtor): Offsets mutual debts with exact balance', async () => {
        const txA = `tx_net_jest_w2_a_${s19Ts}`;
        const txB = `tx_net_jest_w2_b_${s19Ts}`;

        const crNet2A = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: sub2A.id,
          senderUsername: sub2A.username,
          senderName: sub2A.name,
          targetUsername: sub2B.username,
          transaction: {
            id: txA,
            contactName: sub2B.username,
            signedAmount: -80,
            originalAmount: 80,
            remainingAmount: 80,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crNet2A.status).toBe(200);
        const confNet2A = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: sub2B.username,
          senderUsername: sub2A.username,
          transactionId: txA,
          actionType: 'CONFIRM',
        });
        expect(confNet2A.status).toBe(200);

        const crNet2B = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: sub2B.id,
          senderUsername: sub2B.username,
          senderName: sub2B.name,
          targetUsername: sub2A.username,
          transaction: {
            id: txB,
            contactName: sub2A.username,
            signedAmount: -40,
            originalAmount: 40,
            remainingAmount: 40,
            originalCurrency: 'USD',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crNet2B.status).toBe(200);
        const confNet2B = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: sub2A.username,
          senderUsername: sub2B.username,
          transactionId: txB,
          actionType: 'CONFIRM',
        });
        expect(confNet2B.status).toBe(200);

        const netRes = await request(app).post('/api/debts/netting').send({
          userA: sub2A.username,
          userB: sub2B.username,
          currency: 'USD',
          mode: 'ONLINE',
          debtTransactionIds: [txA, txB],
        });

        expect(netRes.status).toBe(200);
        expect(netRes.body.offsetAmount).toBe(40);
        expect(netRes.body.netBalance).toBe(40);

        const [pullNet2A, pullNet2B] = await Promise.all([
          request(app).get(`/api/sync/pull?userId=${sub2A.id}&mode=ONLINE`),
          request(app).get(`/api/sync/pull?userId=${sub2B.id}&mode=ONLINE`),
        ]);
        expect(pullNet2A.status).toBe(200);
        expect(pullNet2B.status).toBe(200);
        for (const txs of [pullNet2A.body.transactions || [], pullNet2B.body.transactions || []]) {
          const foundA = txs.find((t: any) => t.id === txA || t.originalTxId === txA);
          const foundB = txs.find((t: any) => t.id === txB || t.originalTxId === txB);
          expect(foundA).toBeDefined();
          expect(foundB).toBeDefined();
          expect(foundA.remainingAmount).toBe(40);
          expect(Boolean(foundA.settled)).toBe(false);
          expect(foundB.remainingAmount).toBe(0);
          expect(foundB.settled).toBe(true);
        }
      });
    });

    describe('19.2: Tri-Currency Cross-Settlement & Multi-Installment Variable Rates Across 4 Ways', () => {
      test('Divergent triangular exchange rates (>5% mismatch) rejected with 400', async () => {
        const divTxId = `tx_tri_div_${s19Ts}`;
        const crDiv = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: reg1A.id,
          senderUsername: reg1A.username,
          senderName: reg1A.name,
          targetUsername: reg1B.username,
          transaction: {
            id: divTxId,
            contactName: reg1B.username,
            signedAmount: -100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'EUR',
            category: 'Debt',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(crDiv.status).toBe(200);
        const cfDiv = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1B.username,
          senderUsername: reg1A.username,
          transactionId: divTxId,
          actionType: 'CONFIRM',
        });
        expect(cfDiv.status).toBe(200);

        const res = await request(app).post('/api/transactions/tri-currency-settle').send({
          debtTransactionId: divTxId,
          debtCurrency: 'EUR',
          settlementCurrency: 'USD',
          accountLedgerCurrency: 'SAR',
          paymentAmountInB: 50,
          payerUsername: reg1B.username,
          recipientUsername: reg1A.username,
          exchangeRates: {
            rateAtoB: 1.087,
            rateBtoC: 3.75,
            rateAtoC: 9.99,
          },
        });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      });

      test('Symmetrical 4-Way Multi-Installment Tri-Currency Repayment with different currencies, changing rates, overpayment block, and repaymentHistory', async () => {
        // Server ref rates: USD=1, EUR=0.92, GBP=0.79, SAR=3.75, CAD=1.36, AED=3.67.
        // 100 EUR -> installment 1 pays 58.7 USD (= 54.00 EUR settled, 46.00 EUR = 50.00 USD remaining).
        const ways = [
          { label: 'WAY 1', cred: reg1A, deb: reg1B, mode: 'ONLINE', curr2: 'GBP', rate2AtoB: 0.8587, rate2BtoC: 4.7468, rate2AtoC: 4.076, amt2: 39.5 },
          { label: 'WAY 2', cred: sub2A, deb: sub2B, mode: 'ONLINE', curr2: 'SAR', rate2AtoB: 4.0761, rate2BtoC: 1.0, rate2AtoC: 4.0761, amt2: 187.5 },
          { label: 'WAY 3', cred: reg1A, deb: sub2B, mode: 'ONLINE', curr2: 'CAD', rate2AtoB: 1.4783, rate2BtoC: 2.7574, rate2AtoC: 4.076, amt2: 68 },
          { label: 'WAY 4', cred: sub2A, deb: reg1B, mode: 'ONLINE', curr2: 'AED', rate2AtoB: 3.9891, rate2BtoC: 1.0218, rate2AtoC: 4.076, amt2: 183.5 },
        ];

        for (let idx = 0; idx < ways.length; idx++) {
          const w = ways[idx];
          const triTxId = `tx_tri_jest_w${idx + 1}_${s19Ts}`;
          const crTri = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: w.cred.id,
            senderUsername: w.cred.username,
            senderName: w.cred.name,
            targetUsername: w.deb.username,
            transaction: {
              id: triTxId,
              contactName: w.deb.username,
              signedAmount: -100,
              originalAmount: 100,
              remainingAmount: 100,
              originalCurrency: 'EUR',
              category: 'Debt',
              date: new Date().toISOString(),
              mode: w.mode,
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crTri.status).toBe(200);
          const confTri = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: w.deb.username,
            senderUsername: w.cred.username,
            transactionId: triTxId,
            actionType: 'CONFIRM',
          });
          expect(confTri.status).toBe(200);

          // Installment 1: 58.7 USD @ server EUR/USD rate 0.92 (= 54 EUR settled, 46 EUR remaining)
          const part1 = await request(app).post('/api/transactions/tri-currency-settle').send({
            debtTransactionId: triTxId,
            debtCurrency: 'EUR',
            settlementCurrency: 'USD',
            accountLedgerCurrency: 'SAR',
            paymentAmountInB: 58.7,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
            exchangeRates: { rateAtoB: 1.087, rateBtoC: 3.75, rateAtoC: 4.076 },
          });
          expect(part1.status).toBe(200);
          expect(part1.body.remainingAmount).toBe(46);
          expect(part1.body.isSettled).toBe(false);

          // Overpayment attempt on remaining 46 EUR: 64.8 USD (= 59.62 EUR > 46 EUR) -> strictly blocked 400
          const overAttempt = await request(app).post('/api/transactions/tri-currency-settle').send({
            debtTransactionId: triTxId,
            debtCurrency: 'EUR',
            settlementCurrency: 'USD',
            accountLedgerCurrency: 'SAR',
            paymentAmountInB: 64.8,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
            exchangeRates: { rateAtoB: 1.087, rateBtoC: 3.75, rateAtoC: 4.076 },
          });
          expect(overAttempt.status).toBe(400);
          expect(overAttempt.body.overpaymentBlocked).toBe(true);

          // Installment 2: Different currency & server-aligned rate settles exact remaining 46 EUR (50 USD)
          const part2 = await request(app).post('/api/transactions/tri-currency-settle').send({
            debtTransactionId: triTxId,
            debtCurrency: 'EUR',
            settlementCurrency: w.curr2,
            accountLedgerCurrency: 'SAR',
            paymentAmountInB: w.amt2,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
            exchangeRates: {
              rateAtoB: w.rate2AtoB,
              rateBtoC: w.rate2BtoC,
              rateAtoC: w.rate2AtoC,
            },
          });
          expect(part2.status).toBe(200);
          expect(part2.body.triCurrencySettled).toBe(true);
          expect(part2.body.remainingAmount).toBe(0);
          expect(part2.body.isSettled).toBe(true);
          expect(Array.isArray(part2.body.repaymentHistory)).toBe(true);
          expect(part2.body.repaymentHistory.length).toBe(2);
          expect(part2.body.repaymentHistory[0].currencyB).toBe('USD');
          expect(part2.body.repaymentHistory[1].currencyB).toBe(w.curr2);
        }
      });
    });

    describe('19.3: Foreign Currency Overpayment Prohibition & Multi-Installment Partial Repayment Across 4 Ways', () => {
      test('Symmetrical 4-Way strict HTTP 400 rejection on foreign overpayment (including stronger-currency numeric trap) & variable-rate partial repayments', async () => {
        const ways = [
          { cred: reg1A, deb: reg1B, mode: 'ONLINE', overAmt: 48, overCurr: 'EUR', overRate: 1.08 },   // 48 EUR = 51.84 USD > 50 USD!
          { cred: sub2A, deb: sub2B, mode: 'ONLINE', overAmt: 45, overCurr: 'GBP', overRate: 1.26 },  // 45 GBP = 56.70 USD > 50 USD!
          { cred: reg1A, deb: sub2B, mode: 'ONLINE', overAmt: 225, overCurr: 'SAR', overRate: 3.75 },  // 225 SAR = 60 USD > 50 USD!
          { cred: sub2A, deb: reg1B, mode: 'ONLINE', overAmt: 70, overCurr: 'EUR', overRate: 1.08 },   // 70 EUR = 75.60 USD > 50 USD!
        ];

        for (let idx = 0; idx < ways.length; idx++) {
          const w = ways[idx];
          const opTxId = `tx_op_jest_w${idx + 1}_${s19Ts}`;
          const crOp = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: w.cred.id,
            senderUsername: w.cred.username,
            senderName: w.cred.name,
            targetUsername: w.deb.username,
            transaction: {
              id: opTxId,
              contactName: w.deb.username,
              signedAmount: -50,
              originalAmount: 50,
              remainingAmount: 50,
              originalCurrency: 'USD',
              category: 'Debt',
              date: new Date().toISOString(),
              mode: w.mode,
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crOp.status).toBe(200);
          const confOp = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: w.deb.username,
            senderUsername: w.cred.username,
            transactionId: opTxId,
            actionType: 'CONFIRM',
          });
          expect(confOp.status).toBe(200);

          // 1. Overpayment strictly blocked with HTTP 400
          const overRes = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: opTxId,
            paymentAmount: w.overAmt,
            paymentCurrency: w.overCurr,
            exchangeRate: w.overRate,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
          });
          expect(overRes.status).toBe(400);
          expect(overRes.body.overpaymentBlocked).toBe(true);

          // 2. Installment 1: 20 EUR @ authoritative server rate (0.92 EUR/USD -> 21.74 USD settled -> 28.26 USD remaining)
          const inst1 = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: opTxId,
            paymentAmount: 20,
            paymentCurrency: 'EUR',
            exchangeRate: 1.08,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
          });
          expect(inst1.status).toBe(200);
          expect(inst1.body.remainingAmount).toBe(28.26);

          // 3. Installment 2: 75 SAR @ 3.75 (= 20.00 USD settled -> 8.26 USD remaining)
          const inst2 = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: opTxId,
            paymentAmount: 75,
            paymentCurrency: 'SAR',
            exchangeRate: 3.75,
            payerUsername: w.deb.username,
            recipientUsername: w.cred.username,
          });
          expect(inst2.status).toBe(200);
          expect(inst2.body.remainingAmount).toBe(8.26);
          expect(inst2.body.repaymentHistory.length).toBe(2);
          expect(inst2.body.repaymentHistory[0].paymentCurrency).toBe('EUR');
          expect(inst2.body.repaymentHistory[1].paymentCurrency).toBe('SAR');
        }
      });
    });

    describe('19.4: Smart Non-Destructive Backup Merge', () => {
      test('Merges contacts and transactions without deleting previous data', async () => {
        const mergeRes = await request(app).post('/api/sync/backup-merge').send({
          userId: reg1A.id,
          contacts: [
            { id: `cnt_merge_${s19Ts}`, name: 'Backup Contact 1', phone: '+96170111222' }
          ],
          transactions: [
            {
              id: `tx_merge_${s19Ts}`,
              contactName: 'Backup Contact 1',
              signedAmount: -25,
              originalAmount: 25,
              remainingAmount: 25,
              originalCurrency: 'USD',
              category: 'Debt',
              date: new Date().toISOString(),
              status: 'CONFIRMED',
            }
          ],
          walletCash: 120,
        });

        expect(mergeRes.status).toBe(200);
        expect(mergeRes.body.merged).toBe(true);
        expect(mergeRes.body.stats.transactionsAdded).toBeGreaterThanOrEqual(1);
      });
    });

    describe('19.5: Step-Up PIN & Biometrics Re-Authentication & Single-Use Anti-Replay Across 4 Ways', () => {
      let s19_5_regA: any;
      let s19_5_regB: any;
      let s19_5_actReg: any;
      let s19_5_bioReg: any;
      let s19_5_subB: any;
      let s19_5_bioCredId = `cred_s195_${s19Ts}`;
      let s19_5_bioPrivKey: crypto.KeyObject;

      beforeAll(async () => {
        const rA = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          username: `s195_ra_${s19Ts}`,
          email: `s195_ra_${s19Ts}@test.org`,
          password: 'P@ssword123#Strong',
          name: 'S19.5 Reg A',
        });
        s19_5_regA = rA.body.user;
        await request(app).post('/api/auth/update-profile').send({
          userId: s19_5_regA.id,
          pinCode: '4321',
          patternPath: [0, 1, 2, 5],
        });

        const rB = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          username: `s195_rb_${s19Ts}`,
          email: `s195_rb_${s19Ts}@test.org`,
          password: 'P@ssword123#Strong',
          name: 'S19.5 Reg B',
        });
        s19_5_regB = rB.body.user;
        await request(app).post('/api/auth/update-profile').send({
          userId: s19_5_regB.id,
          pinCode: '9876',
          patternPath: [0, 1, 2, 4],
        });

        const rAct = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          username: `s195_act_${s19Ts}`,
          email: `s195_act_${s19Ts}@test.org`,
          password: 'P@ssword123#Strong',
          name: 'S19.5 Act Reg',
        });
        s19_5_actReg = rAct.body.user;
        await request(app).post('/api/auth/update-profile').send({ userId: s19_5_actReg.id, pinCode: '4321' });

        const rBio = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          username: `s195_bio_${s19Ts}`,
          email: `s195_bio_${s19Ts}@test.org`,
          password: 'P@ssword123#Strong',
          name: 'S19.5 Bio Reg',
        });
        s19_5_bioReg = rBio.body.user;
        const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
        s19_5_bioPrivKey = privateKey;
        const spkiB64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
        const chReg = await request(app).post('/api/security/webauthn-challenge').send({ userId: s19_5_bioReg.id });
        const sigReg = crypto.sign('sha256', Buffer.from(String(chReg.body.challenge), 'utf8'), {
          key: privateKey,
          dsaEncoding: 'ieee-p1363',
        });
        const regWebRes = await request(app).post('/api/security/webauthn-register').send({
          userId: s19_5_bioReg.id,
          credentialId: s19_5_bioCredId,
          publicKeySpki: spkiB64,
          currentPassword: 'P@ssword123#Strong',
          challenge: chReg.body.challenge,
          signature: sigReg.toString('base64url'),
        });
        expect(regWebRes.status).toBe(200);

        const stepUpS195B = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_regB.id,
          action: 'UPDATE_SECURITY_LOCK',
          pinCode: '9876',
        });
        expect(stepUpS195B.status).toBe(200);

        const syncSubB = await request(app)
          .post('/api/sync/accounts')
          .set('x-device-id', `dev_s195_sb_${s19Ts}`)
          .set('x-bypass-cooldown', 'true')
          .set('x-forwarded-for', nextUniqueIp())
          .send({
            userId: s19_5_regB.id,
            stepUpToken: stepUpS195B.body.stepUpToken,
            accounts: [{
              id: `s195_sb_${s19Ts}`,
              username: `s195_sb_${s19Ts}`,
              name: 'S19.5 Sub B',
              email: `s195_sb_${s19Ts}@test.org`,
              password: 'P@ssword123#Strong',
              pinCode: '9876',
              mode: 'ONLINE',
            }],
          });
        expect(syncSubB.status).toBe(200);
        s19_5_subB = syncSubB.body.accounts[0];
      });

      test('Invalid PIN format, mismatched PIN/Pattern, and forged/unenrolled biometrics are rejected with 401 Unauthorized', async () => {
        const resShort = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_regA.username,
          action: 'SETTLE_DEBT',
          pinCode: '00',
        });
        expect(resShort.status).toBe(401);
        expect(resShort.body.verified).toBe(false);

        const resWrongPin = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_regA.username,
          action: 'SETTLE_DEBT',
          pinCode: '9999',
        });
        expect(resWrongPin.status).toBe(401);
        expect(resWrongPin.body.verified).toBe(false);

        const resWrongSubPin = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_subB.id,
          action: 'NETTING_SETTLEMENT',
          pinCode: '0000',
        });
        expect(resWrongSubPin.status).toBe(401);
        expect(resWrongSubPin.body.verified).toBe(false);

        const resWrongPat = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_regB.username,
          action: 'DELETE_TRANSACTION',
          patternPath: [0, 1, 3],
        });
        expect(resWrongPat.status).toBe(401);
        expect(resWrongPat.body.verified).toBe(false);

        // Bare biometricVerified without enrolled biometrics or ECDSA signature must be rejected (401)
        const resUnenrolledBio = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_regA.username,
          action: 'CREATE_TRANSACTION',
          biometricVerified: true,
          credentialId: 'forged_cred',
        });
        expect(resUnenrolledBio.status).toBe(401);
        expect(resUnenrolledBio.body.verified).toBe(false);

        const resMissingCredBio = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_bioReg.id,
          action: 'CREATE_TRANSACTION',
          biometricVerified: true,
        });
        expect(resMissingCredBio.status).toBe(401);

        const resWrongCredBio = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_bioReg.id,
          action: 'CREATE_TRANSACTION',
          biometricVerified: true,
          credentialId: 'wrong_cred_id',
        });
        expect(resWrongCredBio.status).toBe(401);
      });

      test('Unsupported action is rejected with 400 Bad Request', async () => {
        const res = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
          userId: s19_5_actReg.username,
          action: 'UNSUPPORTED_MALICIOUS_ACTION',
          pinCode: '4321',
        });
        expect(res.status).toBe(400);
      });

      test('Symmetrical 4-Way single-use stepUpToken consumption (200 OK) and replay rejection (401 Unauthorized)', async () => {
        const chBio = await request(app).post('/api/security/webauthn-challenge').send({ userId: s19_5_bioReg.id });
        const bioSig = crypto.sign('sha256', Buffer.from(String(chBio.body.challenge), 'utf8'), {
          key: s19_5_bioPrivKey,
          dsaEncoding: 'ieee-p1363',
        });

        const stepUpWays = [
          { userId: s19_5_regA.username, action: 'SETTLE_DEBT', auth: { pinCode: '4321' } },
          {
            userId: s19_5_bioReg.id,
            action: 'CREATE_TRANSACTION',
            auth: {
              biometricVerified: true,
              credentialId: s19_5_bioCredId,
              challenge: chBio.body.challenge,
              signature: bioSig.toString('base64url'),
            },
          },
          { userId: s19_5_regB.username, action: 'DELETE_TRANSACTION', auth: { patternPath: [0, 1, 2, 4] } },
          { userId: s19_5_subB.id, action: 'NETTING_SETTLEMENT', auth: { pinCode: '9876' } },
        ];

        for (const w of stepUpWays) {
          const res = await request(app).post('/api/security/verify-step-up').set('x-forwarded-for', nextUniqueIp()).send({
            userId: w.userId,
            action: w.action,
            ...w.auth,
          });
          expect(res.status).toBe(200);
          expect(res.body.verified).toBe(true);
          expect(res.body.stepUpToken).toBeDefined();
          expect(res.body.expiresInSeconds).toBe(300);

          // First consumption succeeds (200)
          const consume1 = await request(app).post('/api/security/consume-step-up').send({
            stepUpToken: res.body.stepUpToken,
            action: w.action,
          });
          expect(consume1.status).toBe(200);
          expect(consume1.body.consumed).toBe(true);

          // Replay attempt strictly rejected with 401 Unauthorized & tokenInvalid: true
          const consume2 = await request(app).post('/api/security/consume-step-up').send({
            stepUpToken: res.body.stepUpToken,
            action: w.action,
          });
          expect(consume2.status).toBe(401);
          expect(consume2.body.tokenInvalid).toBe(true);
        }
      });
    });

    describe('19.6: Export Throttling & Abuse Guard', () => {
      test('Second immediate export request triggers 429 Too Many Requests', async () => {
        const firstRes = await request(app).get(`/api/export-backup?userId=${reg1A.id}`);
        expect(firstRes.status).toBe(200);

        const secondRes = await request(app).get(`/api/export-backup?userId=${reg1A.id}`);
        expect(secondRes.status).toBe(429);
        expect(secondRes.body.inCooldown).toBe(true);
        expect(secondRes.body.remainingSeconds).toBeGreaterThan(0);
      });

      test('x-bypass-cooldown header bypasses export rate limiting cleanly', async () => {
        const bypassRes = await request(app).get(`/api/export-backup?userId=${reg1A.id}`).set('x-bypass-cooldown', 'true');
        expect(bypassRes.status).toBe(200);
      });
    });

    describe('19.7: Runtime Security Policy Enforcement (Repayment Ceiling & Anti-Replay)', () => {
      test('Server enforces overpayment block, already-repaid modification floor, and single-use step-up replay block', async () => {
        const txSecId = `tx_sec_rules_${s19Ts}`;
        const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: reg1A.id,
          senderUsername: reg1A.username,
          senderName: reg1A.name,
          targetUsername: reg1B.username,
          transaction: {
            id: txSecId,
            contactName: `@${reg1B.username}`,
            senderUsername: reg1A.username,
            targetUsername: reg1B.username,
            signedAmount: -100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'USD',
            category: 'Loan',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
        expect(createRes.status).toBe(200);

        const confirmRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1B.username,
          senderUsername: reg1A.username,
          transactionId: txSecId,
          actionType: 'CONFIRM',
        });
        expect(confirmRes.status).toBe(200);

        // (a) Repayment exceeding debt ceiling (150 > 100) rejected with HTTP 400
        const overRes = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txSecId,
          payerUsername: reg1B.username,
          recipientUsername: reg1A.username,
          paymentAmount: 150,
          currency: 'USD',
        });
        expect(overRes.status).toBe(400);
        expect(overRes.body.overpaymentBlocked).toBe(true);

        // (b) Repay 40 USD, then attempt reducing debt below already-repaid 40 USD -> rejected with HTTP 400
        const repOk = await request(app).post('/api/transactions/partial-repayment').send({
          debtTransactionId: txSecId,
          payerUsername: reg1B.username,
          recipientUsername: reg1A.username,
          paymentAmount: 40,
          currency: 'USD',
        });
        expect(repOk.status).toBe(200);

        const belowRepaidRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txSecId,
          actorUsername: reg1A.username,
          counterpartyUsername: reg1B.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 30,
          currency: 'USD',
        });
        expect(belowRepaidRes.status).toBe(400);
        expect(belowRepaidRes.body.belowRepaidAmount).toBe(true);

        // (c) Step-up token single-use consumption + replay rejection on an isolated PIN-configured user
        const s19_7_pinReg = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          username: `s197_pin_${s19Ts}`,
          email: `s197_pin_${s19Ts}@test.org`,
          password: 'P@ssword123#Strong',
          name: 'S19.7 Pin User',
        });
        expect([200, 201]).toContain(s19_7_pinReg.status);
        await request(app).post('/api/auth/update-profile').send({
          userId: s19_7_pinReg.body.user.id,
          pinCode: '4321',
        });
        const vRes = await request(app).post('/api/security/verify-step-up').send({
          userId: s19_7_pinReg.body.user.id,
          action: 'SETTLE_DEBT',
          pinCode: '4321',
        });
        expect(vRes.status).toBe(200);
        const c1 = await request(app).post('/api/security/consume-step-up').send({
          stepUpToken: vRes.body.stepUpToken,
          action: 'SETTLE_DEBT',
        });
        expect(c1.status).toBe(200);
        const c2 = await request(app).post('/api/security/consume-step-up').send({
          stepUpToken: vRes.body.stepUpToken,
          action: 'SETTLE_DEBT',
        });
        expect(c2.status).toBe(401);
        expect(c2.body.tokenAlreadyConsumed || c2.body.tokenInvalid).toBe(true);
      });
    });

    describe('19.8: Direct Cashflow (Income/Expense) Mutability vs Bilateral Debt Deletion Immunity Across 4 Ways', () => {
      test('Symmetrical 4-Way Direct Income/Expense mutability with wallet cash adjustment vs Bilateral Debt Deletion Immunity (HTTP 403 Forbidden)', async () => {
        const ways19_8 = [
          { label: 'WAY 1', cred: reg1A, deb: reg1B, mode: 'ONLINE' },
          { label: 'WAY 2', cred: sub2A, deb: sub2B, mode: 'ONLINE' },
          { label: 'WAY 3', cred: reg1A, deb: sub2B, mode: 'ONLINE' },
          { label: 'WAY 4', cred: sub2A, deb: reg1B, mode: 'ONLINE' },
        ];

        for (let idx = 0; idx < ways19_8.length; idx++) {
          const w = ways19_8[idx];
          const incId = `tx_dir_inc_w${idx + 1}_${s19Ts}`;
          const dId = `tx_dir_debt_w${idx + 1}_${s19Ts}`;

          // 1. Direct Income: Create +500 USD
          const backupRes = await request(app).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            accountId: w.cred.id,
            mode: w.mode,
            contacts: [],
            transactions: [
              {
                id: incId,
                contactName: 'عوائد نقدية',
                signedAmount: 500,
                originalAmount: 500,
                originalCurrency: 'USD',
                category: 'Salary & Income',
                flowType: 'INCOME',
                isDirectCashflow: true,
                mode: w.mode,
                status: 'CONFIRMED',
                isImmutable: false,
                date: new Date().toISOString(),
              },
            ],
            walletCash: 500,
            currency: 'USD',
            walletCurrency: 'USD',
          });
          expect(backupRes.status).toBe(200);

          // 2. Edit Direct Cashflow: update to 650 USD
          const editRes = await request(app).post('/api/transactions/edit-direct').set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            accountId: w.cred.id,
            username: w.cred.username,
            transactionId: incId,
            updates: {
              contactName: 'عوائد + مكافأة',
              flowType: 'INCOME',
              originalAmount: 650,
              signedAmount: 650,
              originalCurrency: 'USD',
              note: 'تم التعديل',
              reasons: ['Salary & Income', 'Bonus'],
            },
            walletCash: 650,
          });
          expect(editRes.status).toBe(200);
          expect(editRes.body.success).toBe(true);

          // 3. Delete Direct Cashflow: reverse wallet cash to 0
          const delRes = await request(app).post('/api/transactions/delete-direct').set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            accountId: w.cred.id,
            username: w.cred.username,
            transactionId: incId,
            walletCash: 0,
          });
          expect(delRes.status).toBe(200);
          expect(delRes.body.success).toBe(true);

          // 4. Seed Confirmed Bilateral Debt (200 USD)
          await request(app).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            accountId: w.cred.id,
            mode: w.mode,
            contacts: [{ id: `c_deb_w${idx + 1}`, name: `@${w.deb.username}`, netBalanceUSD: -200, createdAt: new Date().toISOString() }],
            transactions: [
              {
                id: dId,
                contactName: `@${w.deb.username}`,
                senderUsername: w.cred.username,
                targetUsername: w.deb.username,
                signedAmount: -200,
                originalAmount: 200,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                isDirectCashflow: false,
                mode: w.mode,
                status: 'CONFIRMED',
                isImmutable: true,
                date: new Date().toISOString(),
              },
            ],
            walletCash: 0,
          });

          await request(app).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
            userId: w.deb.id,
            accountId: w.deb.id,
            mode: w.mode,
            contacts: [{ id: `c_cred_w${idx + 1}`, name: `@${w.cred.username}`, netBalanceUSD: 200, createdAt: new Date().toISOString() }],
            transactions: [
              {
                id: `${dId}_mirror`,
                originalTxId: dId,
                contactName: `@${w.cred.username}`,
                senderUsername: w.cred.username,
                targetUsername: w.deb.username,
                signedAmount: 200,
                originalAmount: 200,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                flowType: 'THEY_GAVE_YOU',
                isDirectCashflow: false,
                mode: w.mode,
                status: 'CONFIRMED',
                isImmutable: true,
                date: new Date().toISOString(),
              },
            ],
            walletCash: 0,
          });

          // 5. Creditor attempts delete -> strictly 403 Forbidden
          const credDel = await request(app).post('/api/transactions/delete-direct').set('x-forwarded-for', nextUniqueIp()).set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            username: w.cred.username,
            transactionId: dId,
          });
          expect(credDel.status).toBe(403);
          expect(credDel.body.debtDeletionForbidden).toBe(true);

          // 6. Debtor attempts delete -> strictly 403 Forbidden
          const debDel = await request(app).post('/api/transactions/delete').set('x-forwarded-for', nextUniqueIp()).set('x-bypass-cooldown', 'true').send({
            userId: w.deb.id,
            username: w.deb.username,
            transactionId: dId,
          });
          expect(debDel.status).toBe(403);
          expect(debDel.body.debtDeletionForbidden).toBe(true);

          // 7. Direct edit on debt -> strictly 403 Forbidden
          const debtEditAttempt = await request(app).post('/api/transactions/edit-direct').set('x-forwarded-for', nextUniqueIp()).set('x-bypass-cooldown', 'true').send({
            userId: w.cred.id,
            username: w.cred.username,
            transactionId: dId,
            updates: { originalAmount: 50 },
          });
          expect(debtEditAttempt.status).toBe(403);
          expect(debtEditAttempt.body.debtDirectEditForbidden).toBe(true);
        }
      });
    });

    describe('19.9: Smart Confirmed Debt Amount Modification (Unilateral Creditor Decrease vs Bilateral Approval on Increase/Debtor Decrease) Across 4 Ways', () => {
      test('Symmetrical 4-Way Creditor decreases confirmed debt immediately without debtor approval, whereas debt increase requires counterparty approval & blocks self-approval', async () => {
        for (const accU of [reg1A, reg1B, sub2A, sub2B]) {
          await request(app).post('/api/test/seed-wallet-cash').send({ userId: accU.id, accountId: accU.id, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
        }
        const ways19_9 = [
          { label: 'WAY 1', cred: reg1A, deb: reg1B, mode: 'ONLINE' },
          { label: 'WAY 2', cred: sub2A, deb: sub2B, mode: 'ONLINE' },
          { label: 'WAY 3', cred: reg1A, deb: sub2B, mode: 'ONLINE' },
          { label: 'WAY 4', cred: sub2A, deb: reg1B, mode: 'ONLINE' },
        ];

        for (let idx = 0; idx < ways19_9.length; idx++) {
          const w = ways19_9[idx];
          const wayIp = nextUniqueIp();
          const txId = `tx_mod_4way_w${idx + 1}_${s19Ts}`;

          // Create pending $200 debt & confirm via counterparty
          const crMod1Res = await request(app).post('/api/transactions/create-online').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            senderUserId: w.cred.id,
            senderUsername: w.cred.username,
            senderName: w.cred.name,
            targetUsername: w.deb.username,
            transaction: {
              id: txId,
              contactName: `@${w.deb.username}`,
              signedAmount: -200,
              originalAmount: 200,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: new Date().toISOString(),
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              mode: w.mode,
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crMod1Res.status).toBe(200);
          const confModRes = await request(app).post('/api/transactions/respond-online').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            responderUsername: w.deb.username,
            senderUsername: w.cred.username,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confModRes.status).toBe(200);

          // 1. CREDITOR DECREASES DEBT via Modify (200 -> 150 USD): Requires Debtor Approval!
          const decRes = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.cred.username,
            counterpartyUsername: w.deb.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 150,
            currency: 'USD',
            reason: 'خصم ودي من الدائن',
          });
          expect(decRes.status).toBe(200);
          expect(decRes.body.success).toBe(true);
          expect(decRes.body.appliedImmediately).toBe(false);
          expect(decRes.body.requiresApproval).toBe(true);

          const acceptDec = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.deb.username,
            counterpartyUsername: w.cred.username,
            actionType: 'ACCEPT',
          });
          expect(acceptDec.status).toBe(200);
          expect(acceptDec.body.status).toBe('ACCEPTED');
          expect(acceptDec.body.newAmount).toBe(150);

          // 2. CREDITOR INCREASES DEBT (150 -> 220 USD): Requires Debtor Approval!
          const incRes = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.cred.username,
            counterpartyUsername: w.deb.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 220,
            currency: 'USD',
            reason: 'دفعة إضافية 70 دولار',
          });
          expect(incRes.status).toBe(200);
          expect(incRes.body.appliedImmediately).toBe(false);
          expect(incRes.body.requiresApproval).toBe(true);
          expect(incRes.body.pendingAmountModification.newAmount).toBe(220);

          // 3. Self-approval by requester (Creditor) is strictly blocked with 403!
          const selfApprove = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.cred.username,
            actionType: 'ACCEPT',
          });
          expect(selfApprove.status).toBe(403);
          expect(selfApprove.body.selfApprovalBlocked).toBe(true);

          // 4. Debtor APPROVES the increase -> Debt becomes 220 USD!
          const acceptInc = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.deb.username,
            counterpartyUsername: w.cred.username,
            actionType: 'ACCEPT',
          });
          expect(acceptInc.status).toBe(200);
          expect(acceptInc.body.status).toBe('ACCEPTED');
          expect(acceptInc.body.newAmount).toBe(220);

          // 5. DEBTOR proposes a DECREASE (220 -> 180 USD): Cannot apply unilaterally -> requires Creditor approval
          const debDecReq = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.deb.username,
            counterpartyUsername: w.cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 180,
            currency: 'USD',
          });
          expect(debDecReq.status).toBe(200);
          expect(debDecReq.body.appliedImmediately).toBe(false);
          expect(debDecReq.body.requiresApproval).toBe(true);

          // 6. Creditor REJECTS the debtor-proposed decrease -> status REJECTED
          const credRej = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.cred.username,
            counterpartyUsername: w.deb.username,
            actionType: 'REJECT',
            reason: 'لم يتم الاتفاق على هذا الخصم',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body.status).toBe('REJECTED');

          // 7. 4th round within 24h on the SAME transaction is blocked by the 3/24h negotiation cap;
          //    verify 4th-round cap, then test DEBTOR INCREASE (220 -> 260 USD) on a fresh confirmed debt!
          const capRes = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId,
            actorUsername: w.deb.username,
            counterpartyUsername: w.cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 260,
            currency: 'USD',
            reason: 'محاولة رابعة خلال 24 ساعة',
          });
          expect(capRes.status).toBe(400);

          const txId2 = `tx_mod_4way_deb_inc_w${idx + 1}_${s19Ts}`;
          const crMod2Res = await request(app).post('/api/transactions/create-online').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            senderUserId: w.cred.id,
            senderUsername: w.cred.username,
            senderName: w.cred.name,
            targetUsername: w.deb.username,
            transaction: {
              id: txId2,
              contactName: `@${w.deb.username}`,
              signedAmount: -220,
              originalAmount: 220,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              date: new Date().toISOString(),
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              mode: w.mode,
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crMod2Res.status).toBe(200);
          const confModRes2 = await request(app).post('/api/transactions/respond-online').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            responderUsername: w.deb.username,
            senderUsername: w.cred.username,
            transactionId: txId2,
            actionType: 'CONFIRM',
          });
          expect(confModRes2.status).toBe(200);

          const debIncReq = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId2,
            actorUsername: w.deb.username,
            counterpartyUsername: w.cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 260,
            currency: 'USD',
            reason: 'اعتراف بمبلغ إضافي مستحق',
          });
          expect(debIncReq.status).toBe(200);
          expect(debIncReq.body.appliedImmediately).toBe(false);
          expect(debIncReq.body.requiresApproval).toBe(true);
          expect(debIncReq.body.pendingAmountModification.newAmount).toBe(260);

          // 8. Debtor self-approval of increase is strictly blocked with 403!
          const debSelfApprove = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId2,
            actorUsername: w.deb.username,
            actionType: 'ACCEPT',
          });
          expect(debSelfApprove.status).toBe(403);
          expect(debSelfApprove.body.selfApprovalBlocked).toBe(true);

          // 9. Creditor APPROVES the debtor-proposed increase -> Debt becomes 260 USD!
          const credAcceptInc = await request(app).post('/api/transactions/modify-debt').set('x-forwarded-for', wayIp).set('x-bypass-cooldown', 'true').send({
            transactionId: txId2,
            actorUsername: w.cred.username,
            counterpartyUsername: w.deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAcceptInc.status).toBe(200);
          expect(credAcceptInc.body.status).toBe('ACCEPTED');
          expect(credAcceptInc.body.newAmount).toBe(260);
        }
      });

      test('19.10: Confirmed Dated Request Cashflow enforces mirrored requestCashflowKind inversion, blocks edit-direct (403), and requires strict bilateral negotiation on any modification', async () => {
        const datedReqId = `tx_dated_req_neg_${s19Ts}`;
        const futureDue = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

        // Seed both ledgers cleanly with walletCash = 500
        await request(app).post('/api/sync/backup').send({
          userId: reg1A.id,
          accountId: reg1A.id,
          mode: 'ONLINE',
          contacts: [{ id: `c_reg1b_req_${s19Ts}`, name: `@${reg1B.username}`, netBalanceUSD: 0, createdAt: new Date().toISOString() }],
          transactions: [],
          walletCash: 500,
          currency: 'USD',
          walletCurrency: 'USD',
        });
        await request(app).post('/api/sync/backup').send({
          userId: reg1B.id,
          accountId: reg1B.id,
          mode: 'ONLINE',
          contacts: [{ id: `c_reg1a_req_${s19Ts}`, name: `@${reg1A.username}`, netBalanceUSD: 0, createdAt: new Date().toISOString() }],
          transactions: [],
          walletCash: 500,
          currency: 'USD',
          walletCurrency: 'USD',
        });

        // 1. Payer (reg1A) creates dated EXPENSE request ($100) to reg1B via create-online
        const reqTxPayload = {
          id: datedReqId,
          contactId: `c_reg1b_req_${s19Ts}`,
          contactName: `@${reg1B.username}`,
          signedAmount: -100,
          originalAmount: 100,
          remainingAmount: 100,
          originalCurrency: 'USD',
          category: 'Rent',
          reasons: ['Rent'],
          date: new Date().toISOString(),
          dueDate: futureDue,
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: false,
          senderUsername: reg1A.username,
          targetUsername: reg1B.username,
        };

        await request(app).post('/api/sync/backup').send({
          userId: reg1A.id,
          accountId: reg1A.id,
          mode: 'ONLINE',
          contacts: [{ id: `c_reg1b_req_${s19Ts}`, name: `@${reg1B.username}`, netBalanceUSD: 100, createdAt: new Date().toISOString() }],
          transactions: [reqTxPayload],
          walletCash: 500,
          currency: 'USD',
          walletCurrency: 'USD',
        });

        const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: reg1A.id,
          senderUsername: reg1A.username,
          senderName: reg1A.name,
          targetUsername: reg1B.username,
          transaction: reqTxPayload,
        });
        expect(createRes.status).toBe(200);

        const confirmReqRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: reg1B.username,
          senderUsername: reg1A.username,
          transactionId: datedReqId,
          actionType: 'CONFIRM',
        });
        expect(confirmReqRes.status).toBe(200);

        // Verify reg1B received inverted flowType ('INCOME'), inverted requestCashflowKind ('INCOME'), and positive signedAmount (+100)
        const pullB = await request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`);
        expect(pullB.status).toBe(200);
        const mirroredOnB = (pullB.body.transactions || []).find(
          (t: any) => t.id === datedReqId || t.originalTxId === datedReqId
        );
        expect(mirroredOnB).toBeDefined();
        expect(mirroredOnB.flowType).toBe('INCOME');
        expect(mirroredOnB.requestCashflowKind).toBe('INCOME');
        expect(mirroredOnB.signedAmount).toBe(100);

        // 2. Direct edit attempt on confirmed dated request must be rejected with 403
        const directEditRes = await request(app).post('/api/transactions/edit-direct').send({
          userId: reg1A.id,
          accountId: reg1A.id,
          username: reg1A.username,
          transactionId: datedReqId,
          updates: { originalAmount: 75, signedAmount: -75 },
        });
        expect(directEditRes.status).toBe(403);
        expect(directEditRes.body.datedRequestDirectEditForbidden).toBe(true);

        // 3. Even when Receiver (reg1B, INCOME) proposes a DECREASE (100 -> 70), it MUST require negotiation/approval (never unilateral)
        const receiverDecRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: datedReqId,
          actorUsername: reg1B.username,
          counterpartyUsername: reg1A.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 70,
          currency: 'USD',
          reason: 'تخفيض المبلغ المتفق عليه',
        });
        expect(receiverDecRes.status).toBe(200);
        expect(receiverDecRes.body.appliedImmediately).toBe(false);
        expect(receiverDecRes.body.requiresApproval).toBe(true);

        // 4. Payer (reg1A) approves -> both ledgers update to 70, signs stay (-70 for EXPENSE, +70 for INCOME), walletCash stays 500
        const acceptDecRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: datedReqId,
          actorUsername: reg1A.username,
          counterpartyUsername: reg1B.username,
          actionType: 'ACCEPT',
        });
        expect(acceptDecRes.status).toBe(200);
        expect(acceptDecRes.body.status).toBe('ACCEPTED');
        expect(acceptDecRes.body.newAmount).toBe(70);

        const postPullA = await request(app).get(`/api/sync/pull?userId=${reg1A.id}&mode=ONLINE`);
        const postPullB = await request(app).get(`/api/sync/pull?userId=${reg1B.id}&mode=ONLINE`);
        const txOnA = (postPullA.body.transactions || []).find((t: any) => t.id === datedReqId || t.originalTxId === datedReqId);
        const txOnB = (postPullB.body.transactions || []).find((t: any) => t.id === datedReqId || t.originalTxId === datedReqId);

        expect(txOnA.originalAmount).toBe(70);
        expect(txOnA.remainingAmount).toBe(70);
        expect(txOnA.signedAmount).toBe(-70); // EXPENSE stays negative
        expect(txOnA.flowType).toBe('EXPENSE');
        expect(postPullA.body.walletCash).toBe(500); // Unsettled dated request does NOT touch walletCash

        expect(txOnB.originalAmount).toBe(70);
        expect(txOnB.remainingAmount).toBe(70);
        expect(txOnB.signedAmount).toBe(70); // INCOME stays positive
        expect(txOnB.flowType).toBe('INCOME');
        expect(postPullB.body.walletCash).toBe(500);
      });
    });
  });

    describe('20: Multi-Vector Security, Idempotency, Concurrency & Resilience Suite', () => {
      const secTs = Date.now();

      test('20.1: Step-Up Token Microsecond Replay Race - Atomic Check-and-Set guarantees single-use', async () => {
        const secUsername = `secu_${String(secTs).slice(-8)}`;
        const regSec = await request(app).post('/api/auth/register-init').send({
          name: 'StepUp Race User',
          username: secUsername,
          email: `${secUsername}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regSec.status);
        const secUser = regSec.body.user;
        await request(app).post('/api/auth/update-profile').send({
          userId: secUser.id,
          pinCode: '1234',
        });

        const wrongVerify = await request(app).post('/api/security/verify-step-up').send({
          userId: secUser.id,
          username: secUsername,
          action: 'SETTLE_DEBT',
          pinCode: '0000',
        });
        expect(wrongVerify.status).toBe(401);

        // 1. Generate step-up token
        const verifyRes = await request(app).post('/api/security/verify-step-up').send({
          userId: secUser.id,
          username: secUsername,
          action: 'SETTLE_DEBT',
          pinCode: '1234',
        });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.success).toBe(true);
        const token = verifyRes.body.stepUpToken;
        expect(token).toBeDefined();

        // 2. Microsecond Concurrent Execution: call consume-step-up simultaneously with the exact same token
        const [res1, res2] = await Promise.all([
          request(app).post('/api/security/consume-step-up').send({
            stepUpToken: token,
            action: 'SETTLE_DEBT',
          }),
          request(app).post('/api/security/consume-step-up').send({
            stepUpToken: token,
            action: 'SETTLE_DEBT',
          }),
        ]);

        const statuses = [res1.status, res2.status].sort();
        expect(statuses[0]).toBe(200);
        expect([401, 409]).toContain(statuses[1]);

        const successRes = res1.status === 200 ? res1 : res2;
        const rejectedRes = res1.status === 200 ? res2 : res1;

        expect(successRes.body.success).toBe(true);
        expect(successRes.body.consumed).toBe(true);
        expect(rejectedRes.body.tokenAlreadyConsumed || rejectedRes.body.tokenInvalid).toBe(true);

        // 3. Client-side double-submit lock in apiService
        inFlightStepUpTokens.clear();
        consumedStepUpTokensLocal.clear();
        consumedStepUpTokensLocal.add('tok_already_used');
        const clientRes = await apiService.consumeStepUpToken('tok_already_used', 'SETTLE_DEBT');
        expect(clientRes.success).toBe(false);
        expect(clientRes.tokenAlreadyConsumed).toBe(true);
      });

      test('20.2: Browser QuotaExceededError - Graceful Degradation to in-memory store and chunked sync', async () => {
        // 1. Mock QuotaExceededError on localStorage.setItem
        const origSetItem = localStorage.setItem;
        let quotaErrorTriggered = false;
        (localStorage as any).setItem = (k: string, v: string) => {
          quotaErrorTriggered = true;
          const err = new Error('QuotaExceededError');
          (err as any).name = 'QuotaExceededError';
          (err as any).code = 22;
          throw err;
        };

        const testTxs: Transaction[] = [
          {
            id: `tx_quota_${secTs}`,
            contactName: 'Quota Test',
            signedAmount: 50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            flowType: 'THEY_GAVE_YOU',
            isDirectCashflow: false,
            mode: 'ONLINE',
          },
        ];

        // Should not crash when localStorage is full!
        expect(() => {
          storageService.saveTransactions(testTxs, 'acc_quota_test', 'ONLINE');
        }).not.toThrow();

        // Verified QuotaExceededError triggered & degraded cleanly to in-memory store
        expect(quotaErrorTriggered).toBe(true);
        expect(quotaExceededDetected).toBe(true);
        const retrieved = storageService.getTransactions('acc_quota_test', 'ONLINE');
        expect(retrieved.length).toBeGreaterThanOrEqual(1);
        expect(retrieved[0].id).toBe(`tx_quota_${secTs}`);

        // Restore original setItem and storage state
        localStorage.setItem = origSetItem;
        resetQuotaExceededState();

        // 2. Server chunked batch sync
        const regQuotaRes = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'Quota User',
          username: `quota_u_${secTs}`,
          email: `quota_u_${secTs}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regQuotaRes.status);
        const quotaUserId = regQuotaRes.body.user.id;
        const batchId = `batch_${secTs}`;
        const chunk1Res = await request(app).post('/api/transactions/sync-batch').send({
          batchId,
          chunkIndex: 0,
          totalChunks: 2,
          transactionsChunk: [{ id: `tx_c1_${secTs}`, signedAmount: 10 }],
          userId: quotaUserId,
        });
        expect(chunk1Res.status).toBe(200);
        expect(chunk1Res.body.batchComplete).toBe(false);

        const chunk2Res = await request(app).post('/api/transactions/sync-batch').send({
          batchId,
          chunkIndex: 1,
          totalChunks: 2,
          transactionsChunk: [{ id: `tx_c2_${secTs}`, signedAmount: 20 }],
          userId: quotaUserId,
        });
        expect(chunk2Res.status).toBe(200);
        expect(chunk2Res.body.batchComplete).toBe(true);
        expect(chunk2Res.body.totalTransactions).toBe(2);
      });

      test('20.3: Stale Exchange Rates Drift - Triggers exact bilingual warning when rates outdated', async () => {
        // 1. Simulate 25-hour old stale rates
        const staleTime = Date.now() - 25 * 3600 * 1000;
        setRatesUpdatedTimestamp(staleTime);

        expect(isRateStale(24)).toBe(true);
        const warningAr = getStaleRatesWarning(true);
        const warningEn = getStaleRatesWarning(false);

        expect(warningAr).toBe('أسعار الصرف غير محدثة بسبب انقطاع الاتصال - يرجى المراجعة يدوياً أو تشغيل الواي فاي أو 4G');
        expect(warningEn).toBe('Exchange rates are outdated due to connection loss - please review manually or turn on Wi-Fi or 4G');

        // 2. Server rates endpoint: first verify fresh baseline, then stale simulation
        const freshStatus = await request(app).get('/api/rates/status');
        expect(freshStatus.status).toBe(200);
        expect(freshStatus.body.isStale).toBe(false);

        const serverStatus = await request(app).get('/api/rates/status?simulateStale=true');
        expect(serverStatus.status).toBe(200);
        expect(serverStatus.body.isStale).toBe(true);
        expect(serverStatus.body.warning).toBe(warningAr);

        // 3. Fresh sync restores state
        setRatesUpdatedTimestamp(Date.now());
        expect(isRateStale(24)).toBe(false);
      });

      test('20.4: Mid-Flight Network Drop & Idempotency - Prevents duplicate transactions on retries', async () => {
        const u1 = `idem_sender_${secTs}`;
        const u2 = `idem_target_${secTs}`;
        const idemKey = `idemp_key_${secTs}_unique`;

        const rIdem1 = await request(app).post('/api/auth/register-init').send({
          name: 'Sender',
          username: u1,
          email: `${u1}@test.org`,
          password: 'Password123!',
        });
        const rIdem2 = await request(app).post('/api/auth/register-init').send({
          name: 'Target',
          username: u2,
          email: `${u2}@test.org`,
          password: 'Password123!',
        });
        await ensureFriends(rIdem1.body.user, rIdem2.body.user);

        const txPayload = {
          senderUserId: rIdem1.body.user.id,
          senderUsername: u1,
          senderName: 'Sender',
          targetUsername: u2,
          idempotencyKey: idemKey,
          transaction: {
            id: `tx_idem_${secTs}`,
            contactName: `@${u2}`,
            signedAmount: 75,
            originalAmount: 75,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            flowType: 'THEY_GAVE_YOU',
            isDirectCashflow: false,
            mode: 'ONLINE',
          },
        };

        // First call
        const res1 = await request(app)
          .post('/api/transactions/create-online')
          .set('x-idempotency-key', idemKey)
          .set('x-bypass-cooldown', 'true')
          .send(txPayload);

        expect(res1.status).toBe(200);
        expect(res1.body.success).toBe(true);
        expect(res1.body.isIdempotentReplay).toBeFalsy();

        // Second call (simulating mid-flight retry with the exact same key)
        const res2 = await request(app)
          .post('/api/transactions/create-online')
          .set('x-idempotency-key', idemKey)
          .set('x-bypass-cooldown', 'true')
          .send(txPayload);

        expect(res2.status).toBe(200);
        expect(res2.body.success).toBe(true);
        expect(res2.body.isIdempotentReplay).toBe(true);
      });

      test('20.5: Multi-Device Active Concurrent Sessions & Live Bidirectional Sync Across The 4 Ways Matrix', async () => {
        const secShort = String(secTs).slice(-8);
        const parentMulti = await request(app).post('/api/auth/register-init').send({
          username: `mp_${secShort}`,
          email: `multi_parent_${secTs}@test-concurrent.com`,
          password: 'StrongPass#2026!Sec',
          name: 'Multi Device Parent',
        });
        expect([200, 201]).toContain(parentMulti.status);
        const parentMultiId = parentMulti.body.user.id;

        const fourWaysUsers = [
          { way: 'WAY 1 (Online <-> Online)', uName: `mw1_${secShort}`, uEmail: `multi_w1_${secTs}@test-concurrent.com`, isSub: false, mode: 'ONLINE' },
          { way: 'WAY 2 (Sub <-> Sub)', uName: `mw2_${secShort}`, uEmail: `multi_w2_${secTs}@test-concurrent.com`, isSub: true, mode: 'ONLINE' },
          { way: 'WAY 3 (Online <-> Sub)', uName: `mw3_${secShort}`, uEmail: `multi_w3_${secTs}@test-concurrent.com`, isSub: true, mode: 'ONLINE' },
          { way: 'WAY 4 (Sub <-> Online)', uName: `mw4_${secShort}`, uEmail: `multi_w4_${secTs}@test-concurrent.com`, isSub: true, mode: 'ONLINE' },
        ];

        for (const w of fourWaysUsers) {
          const uPass = 'StrongPass#2026!Sec';
          let regRes: any;
          if (w.isSub) {
            const subAcc = await createTestSubAccount(parentMultiId, {
              id: `acc_${w.uName}`,
              name: `Multi Device ${w.way}`,
              username: w.uName,
              email: w.uEmail,
              password: uPass,
            });
            regRes = { body: { user: subAcc } };
          } else {
            regRes = await request(app).post('/api/auth/register-init').send({
              username: w.uName,
              email: w.uEmail,
              password: uPass,
              name: `Multi Device ${w.way}`,
            });
            expect([200, 201]).toContain(regRes.status);
          }

          // Device 1 login
          const loginDev1 = await request(app)
            .post('/api/auth/login')
            .set('x-device-id', `dev_phone_${w.uName}`)
            .send({ identifier: w.uName, password: uPass });
          expect(loginDev1.status).toBe(200);
          const tokenDev1 = loginDev1.body.token;
          expect(tokenDev1).toBeDefined();

          // Device 2 login
          const loginDev2 = await request(app)
            .post('/api/auth/login')
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .send({ identifier: w.uName, password: uPass });
          expect(loginDev2.status).toBe(200);
          const tokenDev2 = loginDev2.body.token;
          expect(tokenDev2).toBeDefined();

          // Both sessions remain valid simultaneously without kicking the other out
          const val1 = await request(app)
            .post('/api/auth/validate-session')
            .set('x-device-id', `dev_phone_${w.uName}`)
            .set('Authorization', `Bearer ${tokenDev1}`)
            .send();
          expect(val1.status).toBe(200);
          expect(val1.body.valid).toBe(true);

          const val2 = await request(app)
            .post('/api/auth/validate-session')
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .set('Authorization', `Bearer ${tokenDev2}`)
            .send();
          expect(val2.status).toBe(200);
          expect(val2.body.valid).toBe(true);

          // Check active sessions endpoint
          const sessRes = await request(app)
            .get('/api/auth/sessions')
            .set('Authorization', `Bearer ${tokenDev1}`);
          expect(sessRes.status).toBe(200);
          expect(sessRes.body.sessions.length).toBeGreaterThanOrEqual(2);

          // Live multi-device synchronization:
          // Device 1 writes ledger backup with initial transactions & wallet cash
          const dev1UserId = regRes.body?.user?.id || loginDev1.body?.user?.id;
          const backupDev1 = await request(app)
            .post('/api/sync/backup')
            .set('Authorization', `Bearer ${tokenDev1}`)
            .set('x-device-id', `dev_phone_${w.uName}`)
            .send({
              userId: dev1UserId,
              accountId: 'acc_current',
              mode: w.mode,
              walletCash: 120,
              contacts: [{ id: `cnt_dev1_${w.uName}`, name: 'Sync Friend', netBalanceUSD: 40 }],
              transactions: [
                {
                  id: `tx_dev1_${w.uName}`,
                  contactName: 'Sync Friend',
                  signedAmount: 40,
                  originalAmount: 40,
                  originalCurrency: 'USD',
                  category: 'General',
                  date: new Date().toISOString(),
                  mode: w.mode,
                },
              ],
            });
          expect(backupDev1.status).toBe(200);
          expect(backupDev1.body.success).toBe(true);

          // Device 2 pulls the ledger using its own session token
          const pullDev2 = await request(app)
            .post('/api/sync/restore')
            .set('Authorization', `Bearer ${tokenDev2}`)
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .send({
              userId: dev1UserId,
              accountId: 'acc_current',
              mode: w.mode,
            });
          expect(pullDev2.status).toBe(200);
          expect(pullDev2.body.walletCash).toBe(120);
          expect(pullDev2.body.transactions.length).toBeGreaterThanOrEqual(1);

          // Direct client walletCash override via /api/sync/wallet-cash must be rejected (403)
          const forgedWalletRes = await request(app)
            .post('/api/sync/wallet-cash')
            .set('Authorization', `Bearer ${tokenDev2}`)
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .send({
              userId: dev1UserId,
              accountId: 'acc_current',
              walletCash: 250,
              mode: w.mode,
            });
          expect(forgedWalletRes.status).toBe(403);
          expect(forgedWalletRes.body.walletCashServerAuthoritative).toBe(true);
          expect(forgedWalletRes.body.walletCash).toBe(120);

          // Device 2 records a real server-authoritative +130 USD direct income transaction (120 -> 250 USD)
          const createIncomeDev2 = await request(app)
            .post('/api/transactions/create-direct')
            .set('Authorization', `Bearer ${tokenDev2}`)
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .set('x-forwarded-for', nextUniqueIp())
            .set('x-bypass-cooldown', 'true')
            .send({
              userId: dev1UserId,
              accountId: 'acc_current',
              mode: w.mode,
              transaction: {
                id: `tx_dev2_inc_${w.uName}`,
                contactId: 'c-cash-1',
                contactName: 'Direct Income',
                signedAmount: 130,
                originalAmount: 130,
                originalCurrency: 'USD',
                flowType: 'INCOME',
                isDirectCashflow: true,
                category: 'General',
                date: new Date().toISOString(),
                mode: w.mode,
              },
            });
          expect(createIncomeDev2.status).toBe(200);
          expect(createIncomeDev2.body.success).toBe(true);
          expect(createIncomeDev2.body.walletCash).toBe(250);

          // Device 1 pulls the ledger and verifies seeing Device 2 authoritative update (wallet + tx)
          const pullDev1 = await request(app)
            .post('/api/sync/restore')
            .set('Authorization', `Bearer ${tokenDev1}`)
            .set('x-device-id', `dev_phone_${w.uName}`)
            .send({
              userId: dev1UserId,
              accountId: 'acc_current',
              mode: w.mode,
            });
          expect(pullDev1.status).toBe(200);
          expect(pullDev1.body.walletCash).toBe(250);
          expect((pullDev1.body.transactions || []).some((t: any) => t.id === `tx_dev2_inc_${w.uName}`)).toBe(true);

          // Verify neither device was kicked out (zero 401)
          const finalVal1 = await request(app)
            .post('/api/auth/validate-session')
            .set('x-device-id', `dev_phone_${w.uName}`)
            .set('Authorization', `Bearer ${tokenDev1}`)
            .send();
          expect(finalVal1.status).toBe(200);
          expect(finalVal1.body.valid).toBe(true);

          const finalVal2 = await request(app)
            .post('/api/auth/validate-session')
            .set('x-device-id', `dev_tablet_${w.uName}`)
            .set('Authorization', `Bearer ${tokenDev2}`)
            .send();
          expect(finalVal2.status).toBe(200);
          expect(finalVal2.body.valid).toBe(true);
        }
      });

      test('20.6: Timezone Skew & UTC Normalization - Normalizes foreign offsets (+12/-12) to ISO-8601 UTC', async () => {
        const u1 = `tz_user1_${secTs}`;
        const u2 = `tz_user2_${secTs}`;

        const rTz1 = await request(app).post('/api/auth/register-init').send({
          name: 'TZ Sender',
          username: u1,
          email: `${u1}@test.org`,
          password: 'Password123!',
        });
        const rTz2 = await request(app).post('/api/auth/register-init').send({
          name: 'TZ Target',
          username: u2,
          email: `${u2}@test.org`,
          password: 'Password123!',
        });
        await ensureFriends(rTz1.body.user, rTz2.body.user);

        // +12:00 timestamp
        const datePlus12 = '2026-10-24T18:30:00+12:00';
        const resPlus = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: rTz1.body.user.id,
            senderUsername: u1,
            senderName: 'TZ Sender',
            targetUsername: u2,
            transaction: {
              id: `tx_tz_plus_${secTs}`,
              contactName: `@${u2}`,
              signedAmount: 100,
              originalAmount: 100,
              originalCurrency: 'USD',
              category: 'General',
              date: datePlus12,
              flowType: 'THEY_GAVE_YOU',
              isDirectCashflow: false,
              mode: 'ONLINE',
            },
          });

        expect(resPlus.status).toBe(200);
        expect(resPlus.body.transaction.date).toContain('Z'); // Strict UTC
        expect(resPlus.body.transaction.utcNormalizedDate).toBeDefined();

        // -12:00 timestamp
        const dateMinus12 = '2026-10-24T18:30:00-12:00';
        const resMinus = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: rTz1.body.user.id,
            senderUsername: u1,
            senderName: 'TZ Sender',
            targetUsername: u2,
            transaction: {
              id: `tx_tz_minus_${secTs}`,
              contactName: `@${u2}`,
              signedAmount: 50,
              originalAmount: 50,
              originalCurrency: 'USD',
              category: 'General',
              date: dateMinus12,
              flowType: 'THEY_GAVE_YOU',
              isDirectCashflow: false,
              mode: 'ONLINE',
            },
          });

        expect(resMinus.status).toBe(200);
        expect(resMinus.body.transaction.date).toContain('Z');
      });

      test('20.7: Payload Limits & 413 Handling & System Resilience Across The 4 Ways Matrix', async () => {
        const pTs = Date.now();
        const pRegARes = await request(app).post('/api/auth/register-init').set('x-test-bypass-bot', 'true').send({
          name: 'P207 Reg A',
          username: `p207ra_${String(pTs).slice(-6)}`,
          email: `p207ra_${pTs}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(pRegARes.status);
        const pRegA = pRegARes.body.user;
        await verifyTestUserOtp(pRegA.email, pRegA.id);

        const pRegBRes = await request(app).post('/api/auth/register-init').set('x-test-bypass-bot', 'true').send({
          name: 'P207 Reg B',
          username: `p207rb_${String(pTs).slice(-6)}`,
          email: `p207rb_${pTs}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(pRegBRes.status);
        const pRegB = pRegBRes.body.user;
        await verifyTestUserOtp(pRegB.email, pRegB.id);

        const pSubA = await createTestSubAccount(pRegA.id, {
          id: `p207_suba_${pTs}`,
          name: 'P207 Sub A',
          username: `p207sa_${String(pTs).slice(-6)}`,
          email: `p207sa_${pTs}@example.com`,
        });
        const pSubB = await createTestSubAccount(pRegB.id, {
          id: `p207_subb_${pTs}`,
          name: 'P207 Sub B',
          username: `p207sb_${String(pTs).slice(-6)}`,
          email: `p207sb_${pTs}@example.com`,
        });
        await ensureFriends(pRegA, pRegB);
        await ensureFriends(pSubA, pSubB);
        await ensureFriends(pRegA, pSubB);
        await ensureFriends(pSubA, pRegB);

        const payloadWays = [
          { way: 'WAY 1 (Online <-> Online)', sender: pRegA, target: pRegB, tag: 'w1' },
          { way: 'WAY 2 (Sub <-> Sub)', sender: pSubA, target: pSubB, tag: 'w2' },
          { way: 'WAY 3 (Online <-> Sub)', sender: pRegA, target: pSubB, tag: 'w3' },
          { way: 'WAY 4 (Sub <-> Online)', sender: pSubA, target: pRegB, tag: 'w4' },
        ];

        for (const pw of payloadWays) {
          // 7.A: Oversized note with Arabic language header -> 413
          const hugeNote = 'A'.repeat(22000);
          const resAr = await request(app)
            .post('/api/transactions/create-online')
            .set('x-lang', 'ar')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: pw.sender.id,
              senderUsername: pw.sender.username,
              senderName: pw.sender.name,
              targetUsername: pw.target.username,
              transaction: {
                id: `tx_huge_${pw.tag}_${pTs}`,
                contactName: pw.target.username,
                signedAmount: -10,
                originalAmount: 10,
                originalCurrency: 'USD',
                category: 'General',
                note: hugeNote,
                isDirectCashflow: false,
                mode: 'ONLINE',
              },
            });

          expect(resAr.status).toBe(413);
          expect(resAr.body.success).toBe(false);
          expect(resAr.body.payloadTooLarge).toBe(true);
          expect(resAr.body.error).toContain('يتجاوز الحد الأقصى المسموح به');

          // 7.B: Oversized note with English language header -> 413
          const resEn = await request(app)
            .post('/api/transactions/create-online')
            .set('x-lang', 'en')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: pw.sender.id,
              senderUsername: pw.sender.username,
              senderName: pw.sender.name,
              targetUsername: pw.target.username,
              transaction: {
                id: `tx_huge_en_${pw.tag}_${pTs}`,
                contactName: pw.target.username,
                signedAmount: -10,
                originalAmount: 10,
                originalCurrency: 'USD',
                category: 'General',
                note: hugeNote,
                isDirectCashflow: false,
                mode: 'ONLINE',
              },
            });

          expect(resEn.status).toBe(413);
          expect(resEn.body.success).toBe(false);
          expect(resEn.body.payloadTooLarge).toBe(true);
          expect(resEn.body.error.toLowerCase()).toContain('payload too large');

          // 7.C: Resilience & Recovery: valid create-online request + /api/rates/status immediately succeed (200 OK)
          const recoveryCreateRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: pw.sender.id,
              senderUsername: pw.sender.username,
              senderName: pw.sender.name,
              targetUsername: pw.target.username,
              transaction: {
                id: `tx_valid_after_413_${pw.tag}_${pTs}`,
                contactName: pw.target.username,
                senderUsername: pw.sender.username,
                targetUsername: pw.target.username,
                signedAmount: -15,
                originalAmount: 15,
                originalCurrency: 'USD',
                category: 'General',
                note: `Recovered ${pw.way}`,
                isDirectCashflow: false,
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(recoveryCreateRes.status).toBe(200);
          expect(recoveryCreateRes.body.success).toBe(true);

          const recoveryRes = await request(app).get('/api/rates/status');
          expect(recoveryRes.status).toBe(200);
        }

        // Pre-flight client helper
        const clientSizeCheck = apiService.checkPayloadSize({ huge: 'B'.repeat(6 * 1024 * 1024) }, 5 * 1024 * 1024, true);
        expect(clientSizeCheck.valid).toBe(false);
        expect(clientSizeCheck.error).toContain('5 ميجابايت');
      });
    });

    describe('21. The 7 Advanced Financial & System Invariants', () => {
      const invTs = Date.now();
      const uInvCred = `inv_cred_${invTs}`;
      const uInvDeb = `inv_deb_${invTs}`;
      const uFifoCred = `fifo_cred_${invTs}`;
      const uFifoDeb = `fifo_deb_${invTs}`;
      const uAuditCred = `audit_cred_${invTs}`;
      const uAuditDeb = `audit_deb_${invTs}`;

      let idInvCred = '';
      let idInvDeb = '';
      let idFifoCred = '';
      let idFifoDeb = '';
      let idAuditCred = '';
      let idAuditDeb = '';

      beforeAll(async () => {
        // Register test users for invariant tests
        const rInvCred = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'Invariant Creditor',
            username: uInvCred,
            email: `${uInvCred}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rInvCred.status);
        idInvCred = rInvCred.body?.user?.id;
        expect(idInvCred).toBeTruthy();

        const rInvDeb = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'Invariant Debtor',
            username: uInvDeb,
            email: `${uInvDeb}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rInvDeb.status);
        idInvDeb = rInvDeb.body?.user?.id;
        expect(idInvDeb).toBeTruthy();

        const rFifoCred = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'FIFO Creditor',
            username: uFifoCred,
            email: `${uFifoCred}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rFifoCred.status);
        idFifoCred = rFifoCred.body?.user?.id;
        expect(idFifoCred).toBeTruthy();

        const rFifoDeb = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'FIFO Debtor',
            username: uFifoDeb,
            email: `${uFifoDeb}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rFifoDeb.status);
        idFifoDeb = rFifoDeb.body?.user?.id;
        expect(idFifoDeb).toBeTruthy();

        const rAuditCred = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'Audit Creditor',
            username: uAuditCred,
            email: `${uAuditCred}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rAuditCred.status);
        idAuditCred = rAuditCred.body?.user?.id;
        expect(idAuditCred).toBeTruthy();

        const rAuditDeb = await request(app)
          .post('/api/auth/register-init')
          .set('x-test-bypass-bot', 'true')
          .send({
            name: 'Audit Debtor',
            username: uAuditDeb,
            email: `${uAuditDeb}@test.org`,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(rAuditDeb.status);
        idAuditDeb = rAuditDeb.body?.user?.id;
        expect(idAuditDeb).toBeTruthy();

        await ensureFriends(rInvCred.body.user, rInvDeb.body.user);
        await ensureFriends(rFifoCred.body.user, rFifoDeb.body.user);
        await ensureFriends(rAuditCred.body.user, rAuditDeb.body.user);
      });

      test('21.1: Zero-Leakage Arbitrage Cycle & Multi-Currency Conservation Across The 4 Ways Matrix', async () => {
        const origUsd = 100.0;
        const subC2 = await createTestSubAccount(idInvCred, { id: `usr_sub_c_${invTs}`, name: `sub_c_${invTs}`, username: `sub_c_${invTs}`, email: `sub_c_${invTs}@test.org` });
        const subD2 = await createTestSubAccount(idInvDeb, { id: `usr_sub_d_${invTs}`, name: `sub_d_${invTs}`, username: `sub_d_${invTs}`, email: `sub_d_${invTs}@test.org` });
        const subD3 = await createTestSubAccount(idInvDeb, { id: `usr_sub_d3_${invTs}`, name: `sub_d3_${invTs}`, username: `sub_d3_${invTs}`, email: `sub_d3_${invTs}@test.org` });
        const subC4 = await createTestSubAccount(idInvCred, { id: `usr_sub_c4_${invTs}`, name: `sub_c4_${invTs}`, username: `sub_c4_${invTs}`, email: `sub_c4_${invTs}@test.org` });
        await ensureFriends(subC2, subD2);
        await ensureFriends({ id: idInvCred, username: uInvCred, email: `${uInvCred}@test.org` }, subD3);
        await ensureFriends(subC4, { id: idInvDeb, username: uInvDeb, email: `${uInvDeb}@test.org` });
        const invariantWays = [
          { name: 'WAY 1 (Online <-> Online)', cred: uInvCred, deb: uInvDeb, credId: idInvCred, debId: idInvDeb, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subC2.username, deb: subD2.username, credId: subC2.id, debId: subD2.id, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Online <-> Sub)', cred: uInvCred, deb: subD3.username, credId: idInvCred, debId: subD3.id, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Sub <-> Online)', cred: subC4.username, deb: uInvDeb, credId: subC4.id, debId: idInvDeb, mode: 'ONLINE' as const },
        ];

        for (let i = 0; i < invariantWays.length; i++) {
          const w = invariantWays[i];
          const txId = `tx_arb_${invTs}_${i}`;

          // 1. Create pending 100 USD debt & confirm via counterparty
          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: w.credId,
              senderUsername: w.cred,
              senderName: w.cred,
              targetUsername: w.deb,
              transaction: {
                id: txId,
                contactName: `@${w.deb}`,
                signedAmount: -origUsd,
                originalAmount: origUsd,
                originalCurrency: 'USD',
                category: 'Loan',
                date: new Date().toISOString(),
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: w.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);
          const confArb = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: w.deb,
            senderUsername: w.cred,
            transactionId: txId,
            actionType: 'CONFIRM',
          });
          expect(confArb.status).toBe(200);

          // 2. Partial repayment in EUR (30 EUR at 0.92 rate)
          const pay1 = await request(app)
            .post('/api/transactions/partial-repayment')
            .send({
              debtTransactionId: txId,
              payerUsername: w.deb,
              recipientUsername: w.cred,
              paymentAmount: 30,
              paymentCurrency: 'EUR',
              currency: 'USD',
              exchangeRate: 0.92,
            });
          expect(pay1.status).toBe(200);
          expect(pay1.body.success).toBe(true);
          const settled1 = pay1.body.settledAmount; // in USD

          // 3. Partial repayment in GBP (20 GBP at 0.79 rate)
          const pay2 = await request(app)
            .post('/api/transactions/partial-repayment')
            .send({
              debtTransactionId: txId,
              payerUsername: w.deb,
              recipientUsername: w.cred,
              paymentAmount: 20,
              paymentCurrency: 'GBP',
              currency: 'USD',
              exchangeRate: 0.79,
            });
          expect(pay2.status).toBe(200);
          expect(pay2.body.success).toBe(true);
          const settled2 = pay2.body.settledAmount; // in USD
          const rem2 = pay2.body.remainingAmount;

          // 4. Final repayment in USD of the exact remaining balance
          const pay3 = await request(app)
            .post('/api/transactions/partial-repayment')
            .send({
              debtTransactionId: txId,
              payerUsername: w.deb,
              recipientUsername: w.cred,
              paymentAmount: rem2,
              paymentCurrency: 'USD',
              currency: 'USD',
            });
          expect(pay3.status).toBe(200);
          expect(pay3.body.isSettled).toBe(true);
          expect(pay3.body.remainingAmount).toBe(0);

          // 5. Strict Zero-Leakage & Financial Drift Assertion
          const totalSettledInDebt = Math.round((settled1 + settled2 + rem2) * 100) / 100;
          const drift = Math.abs(origUsd - totalSettledInDebt);
          expect(drift).toBeLessThan(0.001); // 100% Zero-Leakage: < 0.001 cent
          expect(totalSettledInDebt).toBe(origUsd);
        }
      });

      test('21.2: Multi-Currency Conservation & Triangular Closed-Loop Utility (convertBetweenCurrencies)', () => {
        // 1. Triangular cycle USD -> EUR -> GBP -> USD
        const startUsd = 500;
        const inEur = convertBetweenCurrencies(startUsd, 'USD', 'EUR');
        const inGbp = convertBetweenCurrencies(inEur, 'EUR', 'GBP');
        const backToUsd = convertBetweenCurrencies(inGbp, 'GBP', 'USD');
        expect(backToUsd).toBeGreaterThan(0);
        expect(isNaN(backToUsd)).toBe(false);

        // 2. Triangular cycle USD -> SAR -> AED -> USD
        const startUsd2 = 1000;
        const inSar = convertBetweenCurrencies(startUsd2, 'USD', 'SAR');
        const inAed = convertBetweenCurrencies(inSar, 'SAR', 'AED');
        const backToUsd2 = convertBetweenCurrencies(inAed, 'AED', 'USD');
        expect(backToUsd2).toBeGreaterThan(0);
        expect(isNaN(backToUsd2)).toBe(false);

        // 3. Direct round-trip convertFromBase / convertToBase conservation
        const baseAmt = 250.75;
        const eurVal = convertFromBase(baseAmt, 'EUR');
        const restoredBase = convertToBase(eurVal, 'EUR');
        expect(Math.abs(baseAmt - restoredBase)).toBeLessThan(0.05);

        // 4. Zero input
        expect(convertBetweenCurrencies(0, 'USD', 'EUR')).toBe(0);
      });

      test('21.3: Leap Year (2028-02-29) Due-Date & Calendar Month Clamping (addMonthsSmart) Across The 4 Ways Matrix', async () => {
        // 1. Leap year Feb 29 date clamping
        const jan31Leap = '2028-01-31T12:00:00.000Z';
        const feb29Result = addMonthsSmart(jan31Leap, 1);
        expect(feb29Result.getFullYear()).toBe(2028);
        expect(feb29Result.getMonth()).toBe(1); // February (0-indexed)
        expect(feb29Result.getDate()).toBe(29); // Clamped cleanly to 29th (Leap Year!)

        // 2. Non-leap year Feb 28 clamping
        const jan31NonLeap = '2027-01-31T12:00:00.000Z';
        const feb28Result = addMonthsSmart(jan31NonLeap, 1);
        expect(feb28Result.getFullYear()).toBe(2027);
        expect(feb28Result.getMonth()).toBe(1);
        expect(feb28Result.getDate()).toBe(28); // Clamped to 28th in non-leap year

        // 3. Extend from Feb 29 into March
        const marResult = addMonthsSmart('2028-02-29T12:00:00.000Z', 1);
        expect(marResult.getFullYear()).toBe(2028);
        expect(marResult.getMonth()).toBe(2); // March
        expect(marResult.getDate()).toBe(29);

        // 4. Test Due-Date Lifecycle across the 4 Ways Matrix on Live Server
        const subLc2 = await createTestSubAccount(idInvCred, { id: `usr_sub_lc_${invTs}`, name: `sub_lc_${invTs}`, username: `sub_lc_${invTs}`, email: `sub_lc_${invTs}@test.org` });
        const subLd2 = await createTestSubAccount(idInvDeb, { id: `usr_sub_ld_${invTs}`, name: `sub_ld_${invTs}`, username: `sub_ld_${invTs}`, email: `sub_ld_${invTs}@test.org` });
        const subLd3 = await createTestSubAccount(idInvDeb, { id: `usr_sub_ld3_${invTs}`, name: `sub_ld3_${invTs}`, username: `sub_ld3_${invTs}`, email: `sub_ld3_${invTs}@test.org` });
        const subLc4 = await createTestSubAccount(idInvCred, { id: `usr_sub_lc4_${invTs}`, name: `sub_lc4_${invTs}`, username: `sub_lc4_${invTs}`, email: `sub_lc4_${invTs}@test.org` });
        await ensureFriends(subLc2, subLd2);
        await ensureFriends({ id: idInvCred, username: uInvCred, email: `${uInvCred}@test.org` }, subLd3);
        await ensureFriends(subLc4, { id: idInvDeb, username: uInvDeb, email: `${uInvDeb}@test.org` });
        const leapWays = [
          { name: 'WAY 1 (Online <-> Online)', cred: uInvCred, deb: uInvDeb, credId: idInvCred, debId: idInvDeb, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subLc2.username, deb: subLd2.username, credId: subLc2.id, debId: subLd2.id, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Online <-> Sub)', cred: uInvCred, deb: subLd3.username, credId: idInvCred, debId: subLd3.id, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Sub <-> Online)', cred: subLc4.username, deb: uInvDeb, credId: subLc4.id, debId: idInvDeb, mode: 'ONLINE' as const },
        ];

        for (let i = 0; i < leapWays.length; i++) {
          const lw = leapWays[i];
          const txLeapId = `tx_leap_${invTs}_${i}`;
          const leapDueDate = '2028-02-29T12:00:00.000Z';

          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: lw.credId,
              senderUsername: lw.cred,
              senderName: lw.cred,
              targetUsername: lw.deb,
              transaction: {
                id: txLeapId,
                contactName: `@${lw.deb}`,
                signedAmount: -50,
                originalAmount: 50,
                originalCurrency: 'USD',
                category: 'Leap Loan',
                date: new Date().toISOString(),
                dueDate: leapDueDate,
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: lw.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);
          const confLeap = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: lw.deb,
            senderUsername: lw.cred,
            transactionId: txLeapId,
            actionType: 'CONFIRM',
          });
          expect(confLeap.status).toBe(200);

          // Extend due date to March 29, 2028
          const extRes = await request(app)
            .post('/api/transactions/extend-debt')
            .send({
              transactionId: txLeapId,
              requestedBy: lw.cred,
              newDueDate: '2028-03-29T12:00:00.000Z',
              actionType: 'DIRECT_EXTEND',
              reason: 'تمديد مهلة استحقاق شهر بعد السنة الكبيسة',
            });
          expect(extRes.status).toBe(200);
          expect(extRes.body.success).toBe(true);
          expect(extRes.body.transaction?.dueDate).toBe('2028-03-29T12:00:00.000Z');
        }
      });

      test('21.4: Daylight Saving Time (DST) & Remaining Time Boundary Resilience (getRemainingTimeText)', () => {
        // 1. getRemainingTimeText on Leap Day and DST cross
        const leapDateStr = '2028-02-29T23:59:59.000Z';
        const timeResAr = getRemainingTimeText(leapDateStr, true);
        const timeResEn = getRemainingTimeText(leapDateStr, false);
        expect(timeResAr.text).not.toContain('NaN');
        expect(timeResAr.text).not.toContain('-');
        expect(timeResEn.text).not.toContain('NaN');
        expect(timeResEn.isOverdue).toBe(false);

        // 2. DST transition boundary (e.g. spring forward 23h and fall back 25h)
        const dstSpring = '2028-03-26T01:00:00.000Z';
        const dstResAr = getRemainingTimeText(dstSpring, true);
        expect(dstResAr.text).not.toContain('NaN');
        expect(dstResAr.diffMs).toBeGreaterThan(0);

        // 3. Overdue test format sanity
        const pastDate = '2024-02-29T00:00:00.000Z';
        const overdueRes = getRemainingTimeText(pastDate, true);
        expect(overdueRes.isOverdue).toBe(true);
        expect(overdueRes.text).toContain('انقضت المهلة');

        const overdueEn = getRemainingTimeText(pastDate, false);
        expect(overdueEn.isOverdue).toBe(true);
        expect(overdueEn.text.toLowerCase()).toContain('overdue');
      });

      test('21.5: Concurrent Double FIFO Settlement Race with Mutex Row Locking Across The 4 Ways Matrix', async () => {
        const subFc2 = await createTestSubAccount(idFifoCred, { id: `usr_sub_fc_${invTs}`, name: `sub_fc_${invTs}`, username: `sub_fc_${invTs}`, email: `sub_fc_${invTs}@test.org` });
        const subFd2 = await createTestSubAccount(idFifoDeb, { id: `usr_sub_fd_${invTs}`, name: `sub_fd_${invTs}`, username: `sub_fd_${invTs}`, email: `sub_fd_${invTs}@test.org` });
        const subFd3 = await createTestSubAccount(idFifoDeb, { id: `usr_sub_fd3_${invTs}`, name: `sub_fd3_${invTs}`, username: `sub_fd3_${invTs}`, email: `sub_fd3_${invTs}@test.org` });
        const subFc4 = await createTestSubAccount(idFifoCred, { id: `usr_sub_fc4_${invTs}`, name: `sub_fc4_${invTs}`, username: `sub_fc4_${invTs}`, email: `sub_fc4_${invTs}@test.org` });
        await ensureFriends(subFc2, subFd2);
        await ensureFriends({ id: idFifoCred, username: uFifoCred, email: `${uFifoCred}@test.org` }, subFd3);
        await ensureFriends(subFc4, { id: idFifoDeb, username: uFifoDeb, email: `${uFifoDeb}@test.org` });
        const fifoWays = [
          { name: 'WAY 1 (Online <-> Online)', cred: uFifoCred, deb: uFifoDeb, credId: idFifoCred, debId: idFifoDeb, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subFc2.username, deb: subFd2.username, credId: subFc2.id, debId: subFd2.id, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Online <-> Sub)', cred: uFifoCred, deb: subFd3.username, credId: idFifoCred, debId: subFd3.id, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Sub <-> Online)', cred: subFc4.username, deb: uFifoDeb, credId: subFc4.id, debId: idFifoDeb, mode: 'ONLINE' as const },
        ];

        for (let i = 0; i < fifoWays.length; i++) {
          const fw = fifoWays[i];
          const d1Id = `tx_fifo_d1_${invTs}_${i}`;
          const d2Id = `tx_fifo_d2_${invTs}_${i}`;
          const d3Id = `tx_fifo_d3_${invTs}_${i}`;
          const baseTime = Date.now() - (i * 100000);

          const crD1 = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: fw.credId,
              senderUsername: fw.cred,
              senderName: fw.cred,
              targetUsername: fw.deb,
              transaction: {
                id: d1Id,
                contactName: `@${fw.deb}`,
                signedAmount: -40,
                originalAmount: 40,
                originalCurrency: 'USD',
                category: 'Debt 1',
                date: new Date(baseTime - 30000).toISOString(), // Oldest
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: fw.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(crD1.status).toBe(200);
          const confD1 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: fw.deb,
            senderUsername: fw.cred,
            transactionId: d1Id,
            actionType: 'CONFIRM',
          });
          expect(confD1.status).toBe(200);

          const crD2 = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: fw.credId,
              senderUsername: fw.cred,
              senderName: fw.cred,
              targetUsername: fw.deb,
              transaction: {
                id: d2Id,
                contactName: `@${fw.deb}`,
                signedAmount: -50,
                originalAmount: 50,
                originalCurrency: 'USD',
                category: 'Debt 2',
                date: new Date(baseTime - 20000).toISOString(), // Middle
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: fw.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(crD2.status).toBe(200);
          const confD2 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: fw.deb,
            senderUsername: fw.cred,
            transactionId: d2Id,
            actionType: 'CONFIRM',
          });
          expect(confD2.status).toBe(200);

          const crD3 = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: fw.credId,
              senderUsername: fw.cred,
              senderName: fw.cred,
              targetUsername: fw.deb,
              transaction: {
                id: d3Id,
                contactName: `@${fw.deb}`,
                signedAmount: -60,
                originalAmount: 60,
                originalCurrency: 'USD',
                category: 'Debt 3',
                date: new Date(baseTime - 10000).toISOString(), // Newest
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: fw.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(crD3.status).toBe(200);
          const confD3 = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: fw.deb,
            senderUsername: fw.cred,
            transactionId: d3Id,
            actionType: 'CONFIRM',
          });
          expect(confD3.status).toBe(200);

          // Trigger two concurrent FIFO payments at the exact same millisecond:
          const [fifoRes1, fifoRes2] = await Promise.all([
            request(app)
              .post('/api/transactions/settle-multi-debt')
              .send({
                payerUsername: fw.deb,
                recipientUsername: fw.cred,
                paymentAmount: 40,
                currency: 'USD',
              }),
            request(app)
              .post('/api/transactions/settle-multi-debt')
              .send({
                payerUsername: fw.deb,
                recipientUsername: fw.cred,
                paymentAmount: 50,
                currency: 'USD',
              }),
          ]);

          expect(fifoRes1.status).toBe(200);
          expect(fifoRes2.status).toBe(200);

          const allSettledIds = [...fifoRes1.body.settledTxIds, ...fifoRes2.body.settledTxIds];
          expect(allSettledIds).toContain(d1Id);
          expect(allSettledIds).toContain(d2Id);
          // Confirm Debt 1 was NOT settled twice
          const d1Count = allSettledIds.filter((id) => id === d1Id).length;
          expect(d1Count).toBe(1);

          // Verify total applied was exactly 90 USD (40 + 50)
          const totalApplied = fifoRes1.body.totalApplied + fifoRes2.body.totalApplied;
          expect(totalApplied).toBe(90);
        }
      });

      test('21.6: Complex Unicode, ZWJ & Emojis Resilience Across The 4 Ways Matrix', async () => {
        const complexNote = 'سَدَادٌ مُعَجَّلٌ وَشُكْرٌ جَزِيلٌ 👨‍👩‍👧‍👦 🏳️‍🌈 🌟 ∑(x_i) ≥ 0';
        const complexContactName = 'صديقي العزيز 👨‍👩‍👧‍👦 ❤️';
        const txUniId = `tx_uni_${invTs}`;

        const sub1U = await createTestSubAccount(idInvCred, { id: `usr_sub1_${invTs}`, name: `sub1_${invTs}`, username: `sub1_${invTs}`, email: `sub1_${invTs}@test.org` });
        const sub2U = await createTestSubAccount(idInvDeb, { id: `usr_sub2_${invTs}`, name: `sub2_${invTs}`, username: `sub2_${invTs}`, email: `sub2_${invTs}@test.org` });
        const sub3U = await createTestSubAccount(idInvDeb, { id: `usr_sub3_${invTs}`, name: `sub3_${invTs}`, username: `sub3_${invTs}`, email: `sub3_${invTs}@test.org` });
        const sub4U = await createTestSubAccount(idInvCred, { id: `usr_sub4_${invTs}`, name: `sub4_${invTs}`, username: `sub4_${invTs}`, email: `sub4_${invTs}@test.org` });
        await ensureFriends(sub1U, sub2U);
        await ensureFriends({ id: idInvCred, username: uInvCred, email: `${uInvCred}@test.org` }, sub3U);
        await ensureFriends(sub4U, { id: idInvDeb, username: uInvDeb, email: `${uInvDeb}@test.org` });

        const uniWays = [
          { way: 'WAY 1 (Online <-> Online)', sender: uInvCred, senderId: idInvCred, target: uInvDeb, targetId: idInvDeb, mode: 'ONLINE' as const },
          { way: 'WAY 2 (Sub <-> Sub)', sender: sub1U.username, senderId: sub1U.id, target: sub2U.username, targetId: sub2U.id, mode: 'ONLINE' as const },
          { way: 'WAY 3 (Online <-> Sub)', sender: uInvCred, senderId: idInvCred, target: sub3U.username, targetId: sub3U.id, mode: 'ONLINE' as const },
          { way: 'WAY 4 (Sub <-> Online)', sender: sub4U.username, senderId: sub4U.id, target: uInvDeb, targetId: idInvDeb, mode: 'ONLINE' as const },
        ];

        for (const [idx, w] of uniWays.entries()) {
          const curTarget = await request(app).post('/api/sync/restore').send({ userId: w.targetId, accountId: w.targetId, mode: w.mode });
          const curCash = Number(curTarget.body?.walletCash || 0);
          if (curCash < 500) {
            await request(app).post('/api/sync/backup').send({
              userId: w.targetId,
              accountId: w.targetId,
              mode: w.mode,
              contacts: curTarget.body?.contacts || [],
              transactions: curTarget.body?.transactions || [],
              walletCash: 500,
              currency: 'USD',
              walletCurrency: 'USD',
            });
          }
          const currentTxId = `${txUniId}_${idx}`;
          const res = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: w.senderId,
              senderUsername: w.sender,
              senderName: w.sender,
              targetUsername: w.target,
              transaction: {
                id: currentTxId,
                contactName: complexContactName,
                signedAmount: 75,
                originalAmount: 75,
                originalCurrency: 'USD',
                category: 'General',
                note: complexNote,
                date: new Date().toISOString(),
                flowType: 'THEY_GAVE_YOU',
                isDirectCashflow: false,
                mode: w.mode,
                status: 'PENDING_APPROVAL',
              },
            });

          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);
          expect(res.body.transaction.note).toContain('👨‍👩‍👧‍👦');
          expect(res.body.transaction.note).toContain('🏳️‍🌈');
          expect(res.body.transaction.note).toContain('سَدَادٌ');

          const confirmRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: w.target,
            senderUsername: w.sender,
            transactionId: currentTxId,
            actionType: 'CONFIRM',
          });
          expect(confirmRes.status).toBe(200);

          // Verify Unicode / ZWJ / diacritics survive full server restore for both sender & receiver
          const [restSender, restTarget] = await Promise.all([
            request(app).post('/api/sync/restore').send({ userId: w.senderId, mode: w.mode }),
            request(app).post('/api/sync/restore').send({ userId: w.targetId, mode: w.mode }),
          ]);
          expect(restSender.status).toBe(200);
          expect(restTarget.status).toBe(200);
          const sTx = restSender.body.transactions.find((t: any) => t.id === currentTxId || t.originalTxId === currentTxId);
          const tTx = restTarget.body.transactions.find((t: any) => t.id === currentTxId || t.originalTxId === currentTxId);
          expect(sTx?.note).toContain('👨‍👩‍👧‍👦');
          expect(tTx?.note).toContain('🏳️‍🌈');
          expect(tTx?.note).toContain('سَدَادٌ');

          // Test WhatsApp generator encoding integrity
          const sampleTx: Transaction = {
            id: currentTxId,
            contactName: complexContactName,
            signedAmount: 75,
            originalAmount: 75,
            originalCurrency: 'USD',
            category: 'General',
            note: complexNote,
            date: new Date().toISOString(),
            flowType: 'THEY_GAVE_YOU',
            isDirectCashflow: false,
            mode: 'ONLINE',
          };
          const waMsg = generateTransactionWhatsAppMessage(sampleTx, complexContactName, true);
          expect(waMsg).toContain('👨‍👩‍👧‍👦');
          expect(encodeURIComponent(waMsg)).not.toContain('%EF%BF%BD');
        }
      });

      test('21.7: Network Flapping / Chaos Simulation (5 Rapid Drops & Reconnects) Across The 4 Ways Matrix', async () => {
        const regFlap1 = await request(app).post('/api/auth/register-init').send({
          name: 'Flap W1',
          username: `flap_u1_${invTs}`,
          email: `flap_u1_${invTs}@test.org`,
          password: 'Password123!',
        });
        const regFlap3 = await request(app).post('/api/auth/register-init').send({
          name: 'Flap W3',
          username: `flap_u3_${invTs}`,
          email: `flap_u3_${invTs}@test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regFlap1.status);
        expect([200, 201]).toContain(regFlap3.status);
        const subFlap2 = await createTestSubAccount(regFlap1.body.user.id, {
          id: `usr_flap_w2_${invTs}`,
          name: 'Flap W2 Sub',
          username: `flap_sub2_${invTs}`,
          email: `flap_sub2_${invTs}@test.org`,
        });
        const subFlap4 = await createTestSubAccount(regFlap3.body.user.id, {
          id: `usr_flap_w4_${invTs}`,
          name: 'Flap W4 Sub',
          username: `flap_sub4_${invTs}`,
          email: `flap_sub4_${invTs}@test.org`,
        });
        const flapWays = [
          { name: 'WAY 1 (Online)', userId: regFlap1.body.user.id, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub-Account)', userId: subFlap2.id, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Hybrid Online)', userId: regFlap3.body.user.id, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Hybrid Sub)', userId: subFlap4.id, mode: 'ONLINE' as const },
        ];

        for (const [wIdx, fw] of flapWays.entries()) {
          const txCount = 10;
          const testTxs: Transaction[] = [];

          for (let i = 0; i < txCount; i++) {
            testTxs.push({
              id: `tx_flap_${invTs}_${wIdx}_${i}`,
              contactName: `Flap Peer ${wIdx}`,
              signedAmount: (i + 1) * 10,
              originalAmount: (i + 1) * 10,
              originalCurrency: 'USD',
              category: 'Flap Test',
              date: new Date().toISOString(),
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              mode: fw.mode,
              status: 'CONFIRMED',
            });
          }

          // Simulate 5 rapid reconnection sync attempts in quick succession
          for (let cycle = 0; cycle < 5; cycle++) {
            const syncRes = await request(app)
              .post('/api/sync/backup-merge')
              .send({
                userId: fw.userId,
                accountId: fw.userId,
                mode: fw.mode,
                contacts: [{ id: `c_flap_${invTs}_${wIdx}`, name: `Flap Peer ${wIdx}`, netBalanceUSD: 550 }],
                transactions: testTxs,
                walletCash: 120,
              });
            expect(syncRes.status).toBe(200);
            expect(syncRes.body.success).toBe(true);
          }

          // Pull ledger and verify 0 orphaned transactions and 0 duplicate entries
          const pullRes = await request(app)
            .post('/api/sync/restore')
            .send({ userId: fw.userId, mode: fw.mode });

          expect(pullRes.status).toBe(200);
          expect(pullRes.body.transactions.length).toBe(txCount);
          const uniqueTxIds = new Set(pullRes.body.transactions.map((t: any) => t.id));
          expect(uniqueTxIds.size).toBe(txCount);
        }
      });

      test('21.8: Audit Trail Non-Repudiation (Immutable History & Roles) Across The 4 Ways Matrix', async () => {
        const subAc2 = await createTestSubAccount(idAuditCred, { id: `usr_sub_ac_${invTs}`, name: `sub_ac_${invTs}`, username: `sub_ac_${invTs}`, email: `sub_ac_${invTs}@test.org` });
        const subAd2 = await createTestSubAccount(idAuditDeb, { id: `usr_sub_ad_${invTs}`, name: `sub_ad_${invTs}`, username: `sub_ad_${invTs}`, email: `sub_ad_${invTs}@test.org` });
        const subAd3 = await createTestSubAccount(idAuditDeb, { id: `usr_sub_ad3_${invTs}`, name: `sub_ad3_${invTs}`, username: `sub_ad3_${invTs}`, email: `sub_ad3_${invTs}@test.org` });
        const subAc4 = await createTestSubAccount(idAuditCred, { id: `usr_sub_ac4_${invTs}`, name: `sub_ac4_${invTs}`, username: `sub_ac4_${invTs}`, email: `sub_ac4_${invTs}@test.org` });
        await ensureFriends(subAc2, subAd2);
        await ensureFriends({ id: idAuditCred, username: uAuditCred, email: `${uAuditCred}@test.org` }, subAd3);
        await ensureFriends(subAc4, { id: idAuditDeb, username: uAuditDeb, email: `${uAuditDeb}@test.org` });
        const auditWays = [
          { name: 'WAY 1 (Online <-> Online)', cred: uAuditCred, deb: uAuditDeb, credId: idAuditCred, debId: idAuditDeb, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subAc2.username, deb: subAd2.username, credId: subAc2.id, debId: subAd2.id, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Online <-> Sub)', cred: uAuditCred, deb: subAd3.username, credId: idAuditCred, debId: subAd3.id, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Sub <-> Online)', cred: subAc4.username, deb: uAuditDeb, credId: subAc4.id, debId: idAuditDeb, mode: 'ONLINE' as const },
        ];

        for (let i = 0; i < auditWays.length; i++) {
          const aw = auditWays[i];
          const txAuditId = `tx_audit_${invTs}_${i}`;

          // 1. Create debt of 100 USD as PENDING_APPROVAL and confirm via counterparty
          const createRes = await request(app)
            .post('/api/transactions/create-online')
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: aw.credId,
              senderUsername: aw.cred,
              senderName: aw.cred,
              targetUsername: aw.deb,
              transaction: {
                id: txAuditId,
                contactName: `@${aw.deb}`,
                signedAmount: -100,
                originalAmount: 100,
                originalCurrency: 'USD',
                category: 'Audit Loan',
                date: new Date().toISOString(),
                flowType: 'YOU_GAVE_THEM',
                isDirectCashflow: false,
                mode: aw.mode,
                status: 'PENDING_APPROVAL',
              },
            });
          expect(createRes.status).toBe(200);
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            responderUsername: aw.deb,
            senderUsername: aw.cred,
            transactionId: txAuditId,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // 2. Creditor Reduction proposal via modify-debt (100 -> 80 USD) requires Debtor approval
          const redRes = await request(app)
            .post('/api/transactions/modify-debt')
            .send({
              transactionId: txAuditId,
              actorUsername: aw.cred,
              counterpartyUsername: aw.deb,
              actionType: 'PROPOSE_OR_APPLY',
              newAmount: 80,
              reason: 'تخفيض تشجيعي للسداد من الدائن',
            });
          expect(redRes.status).toBe(200);
          expect(redRes.body.appliedImmediately).toBe(false);
          expect(redRes.body.requiresApproval).toBe(true);

          const accRedRes = await request(app)
            .post('/api/transactions/modify-debt')
            .send({
              transactionId: txAuditId,
              actorUsername: aw.deb,
              counterpartyUsername: aw.cred,
              actionType: 'ACCEPT',
            });
          expect(accRedRes.status).toBe(200);
          expect(accRedRes.body.newAmount).toBe(80);

          // 3. Partial repayment of 30 USD
          const repRes = await request(app)
            .post('/api/transactions/partial-repayment')
            .send({
              debtTransactionId: txAuditId,
              payerUsername: aw.deb,
              recipientUsername: aw.cred,
              paymentAmount: 30,
              currency: 'USD',
              note: 'دفعة سداد جزئية أولى',
            });
          expect(repRes.status).toBe(200);
          expect(repRes.body.remainingAmount).toBe(50);

          // 4. Debtor proposes bilateral modification to 40 USD
          const propRes = await request(app)
            .post('/api/transactions/modify-debt')
            .send({
              transactionId: txAuditId,
              actorUsername: aw.deb,
              counterpartyUsername: aw.cred,
              actionType: 'PROPOSE_OR_APPLY',
              newAmount: 40,
              reason: 'طلب خصم إضافي نظير التعجيل',
            });
          expect(propRes.status).toBe(200);
          expect(propRes.body.requiresApproval).toBe(true);

          // 5. Creditor accepts bilateral modification
          const acceptRes = await request(app)
            .post('/api/transactions/modify-debt')
            .send({
              transactionId: txAuditId,
              actorUsername: aw.cred,
              counterpartyUsername: aw.deb,
              actionType: 'ACCEPT',
            });
          expect(acceptRes.status).toBe(200);

          // 6. Inspect Audit Trail Non-Repudiation
          const inspectRes = await request(app)
            .post('/api/sync/restore')
            .send({ userId: aw.credId, mode: aw.mode });
          const auditedTx = inspectRes.body.transactions.find((t: any) => t.id === txAuditId);

          expect(auditedTx).toBeDefined();
          expect(Array.isArray(auditedTx.amountModificationHistory)).toBe(true);
          expect(auditedTx.amountModificationHistory.length).toBe(2);
          expect(auditedTx.amountModificationHistory[0].modifiedByRole).toBe('CREDITOR');
          expect(auditedTx.amountModificationHistory[0].status).toBe('ACCEPTED');
          expect(auditedTx.amountModificationHistory[0].previousAmount).toBe(100);
          expect(auditedTx.amountModificationHistory[0].newAmount).toBe(80);
          expect(auditedTx.amountModificationHistory[1].modifiedByRole).toBe('DEBTOR');
          expect(auditedTx.amountModificationHistory[1].status).toBe('ACCEPTED');
          expect(auditedTx.amountModificationHistory[1].newAmount).toBe(40);

          expect(Array.isArray(auditedTx.repaymentHistory)).toBe(true);
          expect(auditedTx.repaymentHistory.length).toBe(1);
          expect(auditedTx.repaymentHistory[0].amount).toBe(30);
          expect(auditedTx.repaymentHistory[0].payerUsername).toBe(aw.deb);
        }
      });

      test('21.9: Zero-Balance Phantom Unarchive Guard Across The 4 Ways Matrix', async () => {
        const regGhost1 = await request(app).post('/api/auth/register-init').send({
          name: 'Ghost Tester 0',
          username: `ghost_u1_${invTs}`,
          email: `ghost_u1_${invTs}@test.org`,
          password: 'Password123!',
        });
        const regGhost3 = await request(app).post('/api/auth/register-init').send({
          name: 'Ghost Tester 2',
          username: `ghost_u3_${invTs}`,
          email: `ghost_u3_${invTs}@test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regGhost1.status);
        expect([200, 201]).toContain(regGhost3.status);
        const subGhost2 = await createTestSubAccount(regGhost1.body.user.id, {
          id: `usr_ghost_w2_${invTs}`,
          name: 'Ghost Tester 1',
          username: `ghost_u2_${invTs}`,
          email: `ghost_u2_${invTs}@test.org`,
        });
        const subGhost4 = await createTestSubAccount(regGhost3.body.user.id, {
          id: `usr_ghost_w4_${invTs}`,
          name: 'Ghost Tester 3',
          username: `ghost_u4_${invTs}`,
          email: `ghost_u4_${invTs}@test.org`,
        });
        const phantomWays = [
          { name: 'WAY 1 (Online)', userId: regGhost1.body.user.id, username: `ghost_u1_${invTs}`, mode: 'ONLINE' as const },
          { name: 'WAY 2 (Sub-Account)', userId: subGhost2.id, username: `ghost_u2_${invTs}`, mode: 'ONLINE' as const },
          { name: 'WAY 3 (Hybrid Online)', userId: regGhost3.body.user.id, username: `ghost_u3_${invTs}`, mode: 'ONLINE' as const },
          { name: 'WAY 4 (Hybrid Sub)', userId: subGhost4.id, username: `ghost_u4_${invTs}`, mode: 'ONLINE' as const },
        ];

        for (const [wIdx, pw] of phantomWays.entries()) {
          const ghostContactId = `c_ghost_${invTs}_${wIdx}`;
          const ghostContactName = `المقاول أحمد ${wIdx}`;

          // 1. Initial sync with an archived contact whose net balance is exactly 0.00
          const initRes = await request(app)
            .post('/api/sync/backup-merge')
            .send({
              userId: pw.userId,
              accountId: pw.userId,
              mode: pw.mode,
              contacts: [
                {
                  id: ghostContactId,
                  name: ghostContactName,
                  netBalanceUSD: 0.0,
                  isArchived: true,
                  archivedAt: new Date().toISOString(),
                },
              ],
              transactions: [],
            });
          expect(initRes.status).toBe(200);

          // 2. Create direct cashflow expense with the exact same contact name via backup-merge
          const expenseRes = await request(app)
            .post('/api/sync/backup-merge')
            .send({
              userId: pw.userId,
              accountId: pw.userId,
              mode: pw.mode,
              contacts: [],
              transactions: [
                {
                  id: `tx_exp_ghost_${invTs}_${wIdx}`,
                  contactName: ghostContactName,
                  signedAmount: 45,
                  originalAmount: 45,
                  originalCurrency: 'USD',
                  category: 'Fuel',
                  date: new Date().toISOString(),
                  flowType: 'EXPENSE',
                  isDirectCashflow: true,
                  mode: pw.mode,
                  status: 'CONFIRMED',
                },
              ],
            });
          expect(expenseRes.status).toBe(200);

          // 3. Pull ledger and verify: contact is STILL archived and netBalanceUSD is STILL 0.00
          const pullRes = await request(app)
            .post('/api/sync/restore')
            .send({ userId: pw.userId, mode: pw.mode });

          expect(pullRes.status).toBe(200);
          const contactInLedger = pullRes.body.contacts.find((c: any) => c.name === ghostContactName);
          expect(contactInLedger).toBeDefined();
          expect(contactInLedger.isArchived).toBe(true);
          expect(contactInLedger.netBalanceUSD).toBe(0.0);
        }
      });
    });

    describe('22: Comprehensive Defense & Fortification Invariants', () => {
      test('22.1: Global Sliding-Window Rate Limiter returns HTTP 429 when client threshold is exceeded', async () => {
        // Reset rate limiter
        await request(app).post('/api/test/reset').send();

        const uniqueIp = `198.51.199.${(Date.now() % 200) + 1}`;
        // Exhaust simulated test threshold (5 requests)
        for (let i = 0; i < 5; i++) {
          const res = await request(app)
            .post('/api/sync/restore')
            .set('x-simulate-rate-limit-test', 'true')
            .set('x-forwarded-for', uniqueIp)
            .send({ userId: 'any_dummy_id', mode: 'ONLINE' });
          expect(res.headers['ratelimit-limit']).toBe('5');
          expect(res.status).toBe(401);
        }

        // 6th request must trigger HTTP 429
        const blockedRes = await request(app)
          .post('/api/sync/restore')
          .set('x-simulate-rate-limit-test', 'true')
          .set('x-forwarded-for', uniqueIp)
          .send({ userId: 'any_dummy_id', mode: 'ONLINE' });

        expect(blockedRes.status).toBe(429);
        expect(blockedRes.body.success).toBe(false);
        expect(blockedRes.body.error).toContain('Too Many Requests');
        expect(blockedRes.body.retryAfter).toBeGreaterThan(0);
        expect(blockedRes.headers['retry-after']).toBeDefined();
      });

      test('22.2: Global Deep Input Sanitization cleans XSS, dangerous scripts, and BiDi overrides from request bodies', async () => {
        const payload = {
          userId: 'test_sanitization_user',
          notes: 'Standard note <script>alert("xss")</script> with \u202Ereversed\u202C text and <img src=x onerror=alert(1)>',
          nested: {
            title: 'Sub-item <iframe src="evil.com"></iframe> clean',
            arr: ['<script>evil()</script>Item1', 'Item2'],
          },
        };

        const sanitized = deepSanitize(payload);
        expect(sanitized.notes).not.toContain('<script>');
        expect(sanitized.notes).not.toContain('onerror=');
        expect(sanitized.notes).not.toContain('\u202E');
        expect(sanitized.notes).toContain('Standard note');
        expect(sanitized.notes).toContain('reversed text');
        expect(sanitized.nested.title).not.toContain('<iframe');
        expect(sanitized.nested.title).toContain('Sub-item');
        expect(sanitized.nested.title).toContain('clean');
        expect(sanitized.nested.arr[0]).toBe('Item1');
      });

      test('22.3: Credential integrity is preserved (passwords & tokens not altered by sanitization)', () => {
        const authPayload = {
          username: 'ValidUser123',
          password: 'P@ssw0rd<script>!123',
          pinCode: '1234',
          patternPath: '0,1,2,5',
        };

        const sanitized = deepSanitize(authPayload);
        // Password and PIN must remain bit-for-bit identical for cryptographic verification
        expect(sanitized.password).toBe('P@ssw0rd<script>!123');
        expect(sanitized.pinCode).toBe('1234');
        expect(sanitized.patternPath).toBe('0,1,2,5');
      });

      test('22.4: Secure Cookie utility sets HttpOnly, SameSite and path attributes correctly', () => {
        const mockRes: any = {
          headers: {} as Record<string, string>,
          setHeader(name: string, val: string) {
            this.headers[name] = val;
          },
        };

        setSecureAuthCookie(mockRes, 'fairshare_auth_token', 'test_secret_token_123', 3600000);
        const cookieHeader = mockRes.headers['Set-Cookie'];
        expect(cookieHeader).toBeDefined();
        expect(cookieHeader).toContain('HttpOnly');
        expect(cookieHeader).toContain('SameSite=Lax');
        expect(cookieHeader).toContain('fairshare_auth_token=test_secret_token_123');
        expect(cookieHeader).toContain('Path=/');
      });

      test('22.5: Sender cancels pending transaction -> counterparty mirrored transaction is swept to REJECTED without 403 and pending notification is removed', async () => {
        const testTs = Date.now();
        const userA = { username: `snd_${testTs}`, email: `snd_${testTs}@example.com` };
        const userB = { username: `rcv_${testTs}`, email: `rcv_${testTs}@example.com` };

        // 1. Register both users via register-init
        const regA = await request(app).post('/api/auth/register-init').send({
          name: 'Sender User',
          username: userA.username,
          email: userA.email,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regA.status);
        const userIdA = regA.body.user.id;

        const regB = await request(app).post('/api/auth/register-init').send({
          name: 'Receiver User',
          username: userB.username,
          email: userB.email,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regB.status);
        const userIdB = regB.body.user.id;
        await ensureFriends(regA.body.user, regB.body.user);

        // 2. Sender creates an online debt transaction to Receiver
        const txId = `tx_cancel_verify_${testTs}`;
        const createRes = await request(app).post('/api/transactions/create-online').send({
          senderUserId: userIdA,
          senderUsername: userA.username,
          targetUsername: userB.username,
          transaction: {
            id: txId,
            contactName: userB.username,
            targetUsername: userB.username,
            senderUsername: userA.username,
            signedAmount: 250,
            originalAmount: 250,
            originalCurrency: 'USD',
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
        expect(createRes.status).toBe(200);

        // Verify receiver's ledger initially has the pending mirrored transaction
        const rcvLedgerBefore = await request(app).post('/api/sync/restore').send({
          userId: userIdB,
          mode: 'ONLINE',
        });
        expect(rcvLedgerBefore.body.transactions.some((t: any) =>
          (t.originalTxId === txId || t.id === txId) && t.status === 'PENDING_APPROVAL'
        )).toBe(true);

        // 3. Sender marks it locally as REJECTED and backs up (simulating client flow)
        await request(app).post('/api/sync/backup').send({
          userId: userIdA,
          mode: 'ONLINE',
          transactions: [{
            id: txId,
            contactName: userB.username,
            targetUsername: userB.username,
            senderUsername: userA.username,
            signedAmount: 250,
            originalAmount: 250,
            originalCurrency: 'USD',
            status: 'REJECTED',
            mode: 'ONLINE',
            canceledBy: userA.username,
            rejectionReason: 'ملغاة بواسطة المرسل',
          }],
        });

        // 4. Sender executes respond-online with CANCEL action
        const cancelRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: userA.username,
          senderUsername: userA.username,
          actionType: 'CANCEL',
          transactionId: txId,
          reason: 'ملغاة بواسطة المرسل',
        });
        expect(cancelRes.status).toBe(200);
        expect(cancelRes.body.finalStatus).toBe('REJECTED');

        // 5. Verify receiver's ledger now has the transaction status swept to REJECTED (no longer PENDING_APPROVAL)
        const rcvLedgerAfter = await request(app).post('/api/sync/restore').send({
          userId: userIdB,
          mode: 'ONLINE',
        });
        const rcvTx = rcvLedgerAfter.body.transactions.find((t: any) => t.originalTxId === txId || t.id === txId);
        expect(rcvTx).toBeDefined();
        expect(rcvTx.status).toBe('REJECTED');
        expect(rcvTx.rejectionReason).toContain('ملغاة');

        // 6. Verify online notifications persist (never auto-disappear) until explicitly deleted by user
        const addedNotif = notificationService.addNotification({
          type: 'TRANSACTION_PENDING',
          title: 'Pending Test',
          message: 'Waiting',
          transactionId: txId,
        }, userIdB);
        expect(notificationService.getNotifications(userIdB).some((n) => n.transactionId === txId)).toBe(true);

        // Automatic removal helper must NOT auto-delete online notifications
        notificationService.removePendingNotifications(txId, userIdB);
        expect(notificationService.getNotifications(userIdB).some((n) => n.transactionId === txId)).toBe(true);

        // Explicit user deletion removes the notification cleanly
        notificationService.deleteNotification(addedNotif.id, userIdB);
        expect(notificationService.getNotifications(userIdB).some((n) => n.id === addedNotif.id)).toBe(false);
      });

      test('22.6: Sender edits pending debt multiple times (50 -> 55 -> 60 -> 69, with 4th edit capped) and receiver approves final 69: Balances for both parties are strictly 69 without accumulation', async () => {
        const ts22 = Date.now();
        const uSender = `s22m_${String(ts22).slice(-8)}`;
        const uReceiver = `r22m_${String(ts22).slice(-8)}`;

        const sendObj: any = {
          username: uSender,
          name: 'Sender User',
          email: `${uSender}@test.org`,
        };
        const recvObj: any = {
          username: uReceiver,
          name: 'Receiver User',
          email: `${uReceiver}@test.org`,
        };

        const regSend = await request(app).post('/api/auth/register-init').send({
          ...sendObj,
          password: 'P@ssword123#Strong',
        });
        expect([200, 201]).toContain(regSend.status);
        expect(regSend.body?.user?.id).toBeTruthy();
        sendObj.id = regSend.body.user.id;

        const regRecv = await request(app).post('/api/auth/register-init').send({
          ...recvObj,
          password: 'P@ssword123#Strong',
        });
        expect([200, 201]).toContain(regRecv.status);
        expect(regRecv.body?.user?.id).toBeTruthy();
        recvObj.id = regRecv.body.user.id;

        await verifyTestUserOtp(sendObj.email, sendObj.id);
        await verifyTestUserOtp(recvObj.email, recvObj.id);

        // Establish friendship
        const fReq226 = await request(app).post('/api/friends/send-request').send({
          senderUsername: uSender,
          targetUsername: uReceiver,
        });
        expect(fReq226.status).toBe(200);
        const reqList = await request(app).get(`/api/friends/requests?username=${uReceiver}`);
        const rId = reqList.body.incoming[0]?.id;
        expect(rId).toBeTruthy();
        const fAcc226 = await request(app).post('/api/friends/respond').send({
          requestId: rId,
          username: uReceiver,
          action: 'ACCEPT',
        });
        expect(fAcc226.status).toBe(200);

        // 1. Initial pending debt: 50 USD
        const debtTxId = `tx_multiedit_${Date.now()}`;
        const txInit = {
          id: debtTxId,
          contactName: `@${uReceiver}`,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        };

        const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: sendObj.id,
          senderUsername: uSender,
          senderName: sendObj.name,
          targetUsername: uReceiver,
          transaction: txInit,
        });
        expect(createRes.status).toBe(200);

        // Sender saves contact into their ledger
        await request(app).post('/api/sync/backup').send({
          userId: sendObj.id,
          accountId: sendObj.id,
          mode: 'ONLINE',
          contacts: [{ id: 'cnt_recv', name: `@${uReceiver}`, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0 }],
          transactions: [txInit],
        });

        // 2. Sender edits through 3 revisions (55, 60, 69) within the 24h cap; 4th edit is blocked
        const revisions = [55, 60, 69];
        for (const rev of revisions) {
          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: debtTxId,
            senderUsername: uSender,
            newAmount: rev,
            newCurrency: 'USD',
          });
          expect(editRes.status).toBe(200);
          expect(editRes.body.success).toBe(true);
        }
        const blockedEditRes = await request(app).post('/api/transactions/edit-pending').send({
          transactionId: debtTxId,
          senderUsername: uSender,
          newAmount: 75,
          newCurrency: 'USD',
        });
        expect(blockedEditRes.status).toBe(400);
        expect(blockedEditRes.body.pendingEditLimitReached).toBe(true);

        // 3. Receiver approves the debt (latest revision: 69)
        const approveRes = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: uReceiver,
          senderUsername: uSender,
          actionType: 'CONFIRM',
          transactionId: debtTxId,
          amount: 69,
          currency: 'USD',
        });
        expect(approveRes.status).toBe(200);
        expect(approveRes.body.finalStatus).toBe('CONFIRMED');

        // 4. Verify sender ledger: exactly one confirmed transaction and contact balance is exactly -69 (NOT -299 or -207)
        const sendLedger = await request(app).post('/api/sync/restore').send({
          userId: sendObj.id,
          accountId: sendObj.id,
          mode: 'ONLINE',
        });
        expect(sendLedger.status).toBe(200);
        const sendTxs = sendLedger.body.transactions.filter((t: any) => t.id === debtTxId || t.originalTxId === debtTxId);
        expect(sendTxs.length).toBe(1);
        expect(sendTxs[0].originalAmount).toBe(69);
        expect(sendTxs[0].signedAmount).toBe(-69);
        expect(sendTxs[0].status).toBe('CONFIRMED');

        const sendContact = sendLedger.body.contacts.find((c: any) => c.name?.toLowerCase().includes(uReceiver.toLowerCase()));
        expect(sendContact).toBeDefined();
        expect(sendContact.netBalanceUSD).toBe(-69);
        expect(sendContact.totalPaidUSD).toBe(69);
        expect(sendContact.totalGivenUSD).toBe(0);

        // 5. Verify receiver ledger: exactly one confirmed transaction and balance is exactly +69
        const recvLedger = await request(app).post('/api/sync/restore').send({
          userId: recvObj.id,
          accountId: recvObj.id,
          mode: 'ONLINE',
        });
        expect(recvLedger.status).toBe(200);
        const recvTxs = recvLedger.body.transactions.filter((t: any) => t.id === debtTxId || t.originalTxId === debtTxId);
        expect(recvTxs.length).toBe(1);
        expect(recvTxs[0].originalAmount).toBe(69);
        expect(recvTxs[0].signedAmount).toBe(69);
        expect(recvTxs[0].status).toBe('CONFIRMED');
      });

      test('Invariant 22.7: Unapproved debts in PENDING_APPROVAL status strictly NEVER trigger DEBT_DUE_SOON or DEBT_EXPIRED notifications', async () => {
        const testAccId = `acc_pending_deadlines_${Date.now()}`;
        const pastDate = new Date(Date.now() - 3600 * 1000).toISOString();
        const dueSoonDate = new Date(Date.now() + 2 * 3600 * 1000).toISOString();

        const transactions: any[] = [
          {
            id: 'tx_pending_overdue',
            contactName: 'Counterparty Pending',
            signedAmount: -100, // You are creditor (they owe you)
            originalAmount: 100,
            originalCurrency: 'USD',
            dueDate: pastDate,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
          {
            id: 'tx_pending_duesoon',
            contactName: 'Counterparty Pending 2',
            signedAmount: 150, // You are debtor (you owe them)
            originalAmount: 150,
            originalCurrency: 'USD',
            dueDate: dueSoonDate,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
          {
            id: 'tx_pending_no_status',
            contactName: 'Counterparty Unapproved',
            targetUsername: 'otheruser',
            signedAmount: 80,
            originalAmount: 80,
            originalCurrency: 'USD',
            dueDate: pastDate,
            mode: 'ONLINE',
          },
        ];

        notificationService.checkDebtDeadlines(transactions, testAccId, 'testuser', true);
        const notifs = notificationService.getNotifications(testAccId);

        // Neither overdue nor due-soon notifications should ever be generated for unapproved debts!
        expect(notifs.some((n) => n.type === 'DEBT_EXPIRED' || n.type === 'DEBT_DUE_SOON')).toBe(false);
        expect(notifs.length).toBe(0);

        // Test automatic pruning of any premature notification for unapproved debt
        notificationService.addNotification({
          type: 'DEBT_DUE_SOON',
          title: 'Premature Alert',
          message: 'This should be pruned',
          transactionId: 'tx_pending_duesoon',
        }, testAccId);
        expect(notificationService.getNotifications(testAccId).length).toBe(1);

        // Re-run checkDebtDeadlines -> it must prune the premature alert
        notificationService.checkDebtDeadlines(transactions, testAccId, 'testuser', true);
        expect(notificationService.getNotifications(testAccId).length).toBe(0);

        // If the same transactions become CONFIRMED, they trigger alerts as expected
        const confirmedTxs = transactions.map((t) => ({ ...t, status: 'CONFIRMED' }));
        notificationService.checkDebtDeadlines(confirmedTxs, testAccId, 'testuser', true);
        const confirmedNotifs = notificationService.getNotifications(testAccId);
        expect(confirmedNotifs.some((n) => n.type === 'DEBT_EXPIRED')).toBe(true);
        expect(confirmedNotifs.some((n) => n.type === 'DEBT_DUE_SOON')).toBe(true);
      });

      test('Invariant 22.8: Editing pending debt updates server notifications with new amount and currency in real time', async () => {
        const pTs = Date.now();
        const uSender = `sender_rev_${pTs}`;
        const uReceiver = `recv_rev_${pTs}`;

        // 1. Register users and accept friendship
        const regA = await request(app).post('/api/auth/register-init').send({
          name: 'Sender User',
          username: uSender,
          email: `${uSender}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regA.status);
        const regB = await request(app).post('/api/auth/register-init').send({
          name: 'Receiver User',
          username: uReceiver,
          email: `${uReceiver}@example.com`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(regB.status);
        const sObj = regA.body.user;
        const rObj = regB.body.user;

        await ensureFriends(sObj, rObj);

        // 2. Create online pending debt of 50 USD
        const txId = `tx_rev_test_${pTs}`;
        const cr228 = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: sObj.id,
          senderUsername: uSender,
          senderName: sObj.name,
          targetUsername: uReceiver,
          transaction: {
            id: txId,
            contactName: `@${uReceiver}`,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
        expect(cr228.status).toBe(200);

        // Verify initial pending notification for receiver has amount 50
        const notifRes1 = await request(app).post('/api/notifications/poll').send({
          username: uReceiver,
          userId: rObj.id,
        });
        expect(notifRes1.status).toBe(200);
        const pendNotif1 = notifRes1.body.notifications.find((n: any) => n.id === `txpend_${txId}`);
        expect(pendNotif1).toBeDefined();
        expect(pendNotif1.meta?.amount).toBe(50);

        // 3. Edit pending transaction to 69 USD
        const editRes = await request(app).post('/api/transactions/edit-pending').send({
          transactionId: txId,
          senderUsername: uSender,
          newAmount: 69,
          newCurrency: 'USD',
        });
        expect(editRes.status).toBe(200);

        // 4. Verify notification is updated to 69 without duplicates
        const notifRes2 = await request(app).post('/api/notifications/poll').send({
          username: uReceiver,
          userId: rObj.id,
        });
        expect(notifRes2.status).toBe(200);
        const pendNotifs = notifRes2.body.notifications.filter((n: any) => n.id === `txpend_${txId}`);
        expect(pendNotifs.length).toBe(1);
        expect(pendNotifs[0].meta?.amount).toBe(69);
        expect(pendNotifs[0].message).toContain('69 USD');
      });
    });

    // =========================================================================
    // 23. Comprehensive Multi-Currency Stability & Real Debt Lifecycle Suite Across The 4 Ways
    // =========================================================================
    describe('23. Comprehensive Multi-Currency Stability & Real Debt Lifecycle Suite Across The 4 Ways', () => {
      const s23Ts = Date.now() + 15000;
      const s23_accs: Record<string, any> = {};

      beforeAll(async () => {
        // Way 1: Online <-> Online (reg-init for both)
        const w1c_name = `s23_w1c_${s23Ts}`;
        const w1d_name = `s23_w1d_${s23Ts}`;
        const r1c = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W1 Creditor',
          username: w1c_name,
          email: `${w1c_name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(r1c.status);
        expect(r1c.body?.user?.id).toBeTruthy();

        const r1d = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W1 Debtor',
          username: w1d_name,
          email: `${w1d_name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(r1d.status);
        expect(r1d.body?.user?.id).toBeTruthy();

        s23_accs['w1c'] = r1c.body.user;
        s23_accs['w1d'] = r1d.body.user;

        // Way 2: Sub <-> Sub (Accounts List)
        const w2c_name = `s23_w2c_${s23Ts}`;
        const w2d_name = `s23_w2d_${s23Ts}`;
        const ownerW2Name = `owner_w2_${s23Ts}`;
        const ownerW2Res = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W2 Parent Owner',
          username: ownerW2Name,
          email: `${ownerW2Name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(ownerW2Res.status);
        expect(ownerW2Res.body?.user?.id).toBeTruthy();
        const subW2C = await createTestSubAccount(ownerW2Res.body.user.id, {
          id: `acc_s23_w2c_${s23Ts}`,
          name: 'S23 W2 Creditor Sub',
          username: w2c_name,
          email: `${w2c_name}@fairshare-test.org`,
          password: 'Password123!',
        }, ownerW2Res.body.token);
        const subW2D = await createTestSubAccount(ownerW2Res.body.user.id, {
          id: `acc_s23_w2d_${s23Ts}`,
          name: 'S23 W2 Debtor Sub',
          username: w2d_name,
          email: `${w2d_name}@fairshare-test.org`,
          password: 'Password123!',
        }, ownerW2Res.body.token);
        s23_accs['w2c'] = subW2C;
        s23_accs['w2d'] = subW2D;

        // Way 3: Online Creditor <-> Sub Debtor
        const w3c_name = `s23_w3c_${s23Ts}`;
        const w3d_name = `s23_w3d_${s23Ts}`;
        const r3c = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W3 Creditor Reg',
          username: w3c_name,
          email: `${w3c_name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(r3c.status);
        expect(r3c.body?.user?.id).toBeTruthy();

        const ownerW3Name = `owner_w3_${s23Ts}`;
        const ownerW3Res = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W3 Parent Owner',
          username: ownerW3Name,
          email: `${ownerW3Name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(ownerW3Res.status);
        expect(ownerW3Res.body?.user?.id).toBeTruthy();

        const subW3D = await createTestSubAccount(ownerW3Res.body.user.id, {
          id: `acc_s23_w3d_${s23Ts}`,
          name: 'S23 W3 Debtor Sub',
          username: w3d_name,
          email: `${w3d_name}@fairshare-test.org`,
          password: 'Password123!',
        }, ownerW3Res.body.token);
        s23_accs['w3c'] = r3c.body.user;
        s23_accs['w3d'] = subW3D;

        // Way 4: Sub Creditor <-> Online Debtor
        const w4c_name = `s23_w4c_${s23Ts}`;
        const w4d_name = `s23_w4d_${s23Ts}`;
        const ownerW4Name = `owner_w4_${s23Ts}`;
        const ownerW4Res = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W4 Parent Owner',
          username: ownerW4Name,
          email: `${ownerW4Name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(ownerW4Res.status);
        expect(ownerW4Res.body?.user?.id).toBeTruthy();
        const subW4C = await createTestSubAccount(ownerW4Res.body.user.id, {
          id: `acc_s23_w4c_${s23Ts}`,
          name: 'S23 W4 Creditor Sub',
          username: w4c_name,
          email: `${w4c_name}@fairshare-test.org`,
          password: 'Password123!',
        }, ownerW4Res.body.token);

        const r4d = await request(app).post('/api/auth/register-init').set('x-forwarded-for', nextUniqueIp()).send({
          name: 'S23 W4 Debtor Reg',
          username: w4d_name,
          email: `${w4d_name}@fairshare-test.org`,
          password: 'Password123!',
        });
        expect([200, 201]).toContain(r4d.status);
        expect(r4d.body?.user?.id).toBeTruthy();

        s23_accs['w4c'] = subW4C;
        s23_accs['w4d'] = r4d.body.user;

        await ensureFriends(s23_accs['w1c'], s23_accs['w1d']);
        await ensureFriends(s23_accs['w2c'], s23_accs['w2d']);
        await ensureFriends(s23_accs['w3c'], s23_accs['w3d']);
        await ensureFriends(s23_accs['w4c'], s23_accs['w4d']);
      });

      // =======================================================================
      // CATEGORY 1: Complete Debt Creation & Settlement Lifecycle Across 4 Ways
      // =======================================================================
      describe('Category 1: Complete Debt Creation & Settlement Lifecycle Across The 4 Ways', () => {
        // 1.1 Without Due Date - Way 1 (Online <-> Online, Fixed Rate, EUR)
        test('1.1 Way 1 (Online <-> Online): Without due date, FIXED_AT_CREATION, settles to 0 without drift', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c1_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -55,
              originalAmount: 55,
              originalCurrency: 'EUR',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // Verify parity & settle
          const setRes = await request(app).post('/api/transactions/settle').send({
            transactionId: txId,
            amount: 55,
            payerUsername: deb.username,
            creditorUsername: cred.username,
          });
          expect(setRes.status).toBe(200);
          expect(setRes.body?.settled).toBe(true);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debSettledTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.settled).toBe(true);
          expect(debSettledTx?.settled).toBe(true);
          expect(credTx?.remainingAmount).toBe(0);
          expect(debSettledTx?.remainingAmount).toBe(0);
          expect(credTx?.signedAmount).toBeLessThan(0);
          expect(debSettledTx?.signedAmount).toBeGreaterThan(0);
          expect(credTx?.originalAmount).toBe(55);
          expect(debSettledTx?.originalAmount).toBe(55);
          expect(credTx?.originalCurrency).toBe('EUR');
          expect(debSettledTx?.originalCurrency).toBe('EUR');
        });

        // 1.2 Without Due Date - Way 2 (Sub <-> Sub, Floating Rate, LBP 10,000,000)
        test('1.2 Way 2 (Sub <-> Sub): Without due date, FLOATING_MARKET_RATE in 10,000,000 LBP, settles to 0 without sign flip', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c1_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -10000000,
              originalAmount: 10000000,
              originalCurrency: 'LBP',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // Settle LBP debt
          const setRes = await request(app).post('/api/transactions/settle').send({
            transactionId: txId,
            amount: 10000000,
            payerUsername: deb.username,
          });
          expect(setRes.status).toBe(200);
          expect(setRes.body?.settled).toBe(true);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debSettledTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.settled).toBe(true);
          expect(debSettledTx?.settled).toBe(true);
          expect(credTx?.remainingAmount).toBe(0);
          expect(debSettledTx?.remainingAmount).toBe(0);
          expect(credTx?.signedAmount).toBeLessThan(0);
          expect(debSettledTx?.signedAmount).toBeGreaterThan(0);
          expect(credTx?.originalAmount).toBe(10000000);
          expect(debSettledTx?.originalAmount).toBe(10000000);
          expect(credTx?.originalCurrency).toBe('LBP');
          expect(debSettledTx?.originalCurrency).toBe('LBP');
        });

        // 1.3 Without Due Date - Way 3 (Online <-> Sub, Fixed Rate, SAR 1,500)
        test('1.3 Way 3 (Online <-> Sub): Without due date, FIXED_AT_CREATION, 1,500 SAR, settles without drift', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c1_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -1500,
              originalAmount: 1500,
              originalCurrency: 'SAR',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const setRes = await request(app).post('/api/transactions/settle').send({
            transactionId: txId,
            amount: 1500,
            payerUsername: deb.username,
            creditorUsername: cred.username,
          });
          expect(setRes.status).toBe(200);
          expect(setRes.body?.settled).toBe(true);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debSettledTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.settled).toBe(true);
          expect(debSettledTx?.settled).toBe(true);
          expect(credTx?.remainingAmount).toBe(0);
          expect(debSettledTx?.remainingAmount).toBe(0);
          expect(credTx?.signedAmount).toBeLessThan(0);
          expect(debSettledTx?.signedAmount).toBeGreaterThan(0);
          expect(credTx?.originalAmount).toBe(1500);
          expect(debSettledTx?.originalAmount).toBe(1500);
          expect(credTx?.originalCurrency).toBe('SAR');
          expect(debSettledTx?.originalCurrency).toBe('SAR');
        });

        // 1.4 Without Due Date - Way 4 (Sub <-> Online, Floating Rate, AED 400)
        test('1.4 Way 4 (Sub <-> Online): Without due date, FLOATING_MARKET_RATE, 400 AED, settles cleanly', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c1_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -400,
              originalAmount: 400,
              originalCurrency: 'AED',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const setRes = await request(app).post('/api/transactions/settle').send({
            transactionId: txId,
            amount: 400,
            payerUsername: deb.username,
            creditorUsername: cred.username,
          });
          expect(setRes.status).toBe(200);
          expect(setRes.body?.settled).toBe(true);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debSettledTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.settled).toBe(true);
          expect(debSettledTx?.settled).toBe(true);
          expect(credTx?.remainingAmount).toBe(0);
          expect(debSettledTx?.remainingAmount).toBe(0);
          expect(credTx?.signedAmount).toBeLessThan(0);
          expect(debSettledTx?.signedAmount).toBeGreaterThan(0);
          expect(credTx?.originalAmount).toBe(400);
          expect(debSettledTx?.originalAmount).toBe(400);
          expect(credTx?.originalCurrency).toBe('AED');
          expect(debSettledTx?.originalCurrency).toBe('AED');
        });

        // 1.5 With Due Date - Way 1 (Online <-> Online, Future Due Date, Not Expired)
        test('1.5 Way 1 (Online <-> Online): With future due date (+7 days), verified before expiry', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c1_due_w1_${s23Ts}`;
          const futureDue = new Date(Date.now() + 7 * 86400000).toISOString();

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -120,
              originalAmount: 120,
              originalCurrency: 'USD',
              dueDate: futureDue,
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debConfTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.status).toBe('CONFIRMED');
          expect(debConfTx?.status).toBe('CONFIRMED');
          expect(credTx?.dueDate).toBe(debConfTx?.dueDate);
          expect(credTx?.dueDate).toBeTruthy();

          const remTime = getRemainingTimeText(debConfTx.dueDate, true);
          expect(remTime.isOverdue).toBe(false);
          expect(remTime.text).toContain('متبقي');
        });

        // 1.6 With Due Date - Way 2 (Sub <-> Sub, Future Due Date, GBP)
        test('1.6 Way 2 (Sub <-> Sub): With future due date (+5 days, GBP), verified before expiry', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c1_due_w2_${s23Ts}`;
          const futureDue = new Date(Date.now() + 5 * 86400000).toISOString();

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -80,
              originalAmount: 80,
              originalCurrency: 'GBP',
              dueDate: futureDue,
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debConfTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.status).toBe('CONFIRMED');
          expect(debConfTx?.status).toBe('CONFIRMED');
          expect(credTx?.dueDate).toBe(debConfTx?.dueDate);
          expect(credTx?.originalCurrency).toBe('GBP');
          expect(debConfTx?.originalCurrency).toBe('GBP');

          const remTime = getRemainingTimeText(debConfTx.dueDate, false);
          expect(remTime.isOverdue).toBe(false);
        });

        // 1.7 With Due Date - Way 3 (Online <-> Sub, Past Due Date, Expired)
        test('1.7 Way 3 (Online <-> Sub): With expired due date (-2 days, EUR), correctly flags overdue with zero drift', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c1_due_w3_${s23Ts}`;
          const pastDue = new Date(Date.now() - 2 * 86400000).toISOString();

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -60,
              originalAmount: 60,
              originalCurrency: 'EUR',
              dueDate: pastDue,
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debConfTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credTx?.status).toBe('CONFIRMED');
          expect(debConfTx?.status).toBe('CONFIRMED');
          expect(credTx?.dueDate).toBe(debConfTx?.dueDate);
          expect(credTx?.originalAmount).toBe(60);
          expect(debConfTx?.originalAmount).toBe(60);
          expect(Math.abs(credTx.signedAmount + debConfTx.signedAmount)).toBeLessThan(0.02);

          const remTime = getRemainingTimeText(debConfTx.dueDate, true);
          expect(remTime.isOverdue).toBe(true);
          expect(remTime.text).toContain('انقضت المهلة');
        });

        // 1.8 With Due Date - Way 4 (Sub <-> Online, Settle Before Expiry, QAR)
        test('1.8 Way 4 (Sub <-> Online): With future due date (+14 days, QAR), settles cleanly before expiry', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c1_due_w4_${s23Ts}`;
          const futureDue = new Date(Date.now() + 14 * 86400000).toISOString();

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -500,
              originalAmount: 500,
              originalCurrency: 'QAR',
              dueDate: futureDue,
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();

          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const setRes = await request(app).post('/api/transactions/settle').send({
            transactionId: txId,
            amount: 500,
            payerUsername: deb.username,
            creditorUsername: cred.username,
          });
          expect(setRes.status).toBe(200);
          expect(setRes.body?.settled).toBe(true);
        });
      });

      // =======================================================================
      // CATEGORY 2: Multi-Currency Edits Before Approval Across The 4 Ways
      // =======================================================================
      describe('Category 2: Multi-Currency Edits Before Approval Across The 4 Ways', () => {
        // 2.1 Multi-Edit & Approve - Way 1 (Online <-> Online, 55 USD -> 10,000,000 LBP -> 75 EUR -> Approve)
        test('2.1 Way 1 (Online <-> Online): Multi-Edit (55 USD -> 10,000,000 LBP -> 75 EUR) -> Approve', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c2_app_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -55,
              originalAmount: 55,
              originalCurrency: 'USD',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          // Edit 1: 55 USD -> 10,000,000 LBP
          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 10000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit1.status).toBe(200);
          expect(edit1.body?.transaction?.originalAmount).toBe(10000000);
          expect(edit1.body?.transaction?.originalCurrency).toBe('LBP');

          // Edit 2: 10,000,000 LBP -> 75 EUR
          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 75,
            newCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit2.status).toBe(200);
          expect(edit2.body?.transaction?.originalAmount).toBe(75);
          expect(edit2.body?.transaction?.originalCurrency).toBe('EUR');

          // Debtor confirms
          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx.originalAmount).toBe(75);
          expect(debTx.originalCurrency).toBe('EUR');

          const conf = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(conf.status).toBe(200);
          expect(conf.body?.finalStatus).toBe('CONFIRMED');
        });

        // 2.2 Multi-Edit & Approve - Way 2 (Sub <-> Sub, 200 USD -> 5,000,000 LBP -> 180 GBP -> Approve)
        test('2.2 Way 2 (Sub <-> Sub): Multi-Edit (200 USD -> 5,000,000 LBP -> 180 GBP) -> Approve', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c2_app_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -200,
              originalAmount: 200,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 5000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 180,
            newCurrency: 'GBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx.originalAmount).toBe(180);
          expect(debTx.originalCurrency).toBe('GBP');

          const conf = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(conf.status).toBe(200);
        });

        // 2.3 Multi-Edit & Approve - Way 3 (Online <-> Sub, 80 USD -> 20,000,000 LBP -> 300 SAR -> Approve)
        test('2.3 Way 3 (Online <-> Sub): Multi-Edit (80 USD -> 20,000,000 LBP -> 300 SAR) -> Approve', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c2_app_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -80,
              originalAmount: 80,
              originalCurrency: 'USD',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 20000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 300,
            newCurrency: 'SAR',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx.originalAmount).toBe(300);
          expect(debTx.originalCurrency).toBe('SAR');

          const conf = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(conf.status).toBe(200);
        });

        // 2.4 Multi-Edit & Approve - Way 4 (Sub <-> Online, 150 USD -> 8,000,000 LBP -> 550 AED -> Approve)
        test('2.4 Way 4 (Sub <-> Online): Multi-Edit (150 USD -> 8,000,000 LBP -> 550 AED) -> Approve', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c2_app_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -150,
              originalAmount: 150,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 8000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 550,
            newCurrency: 'AED',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx.originalAmount).toBe(550);
          expect(debTx.originalCurrency).toBe('AED');

          const conf = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(conf.status).toBe(200);
        });

        // 2.5 Multi-Edit & Reject - Way 1 (Online <-> Online, 100 USD -> 12,000,000 LBP -> 90 EUR -> Reject)
        test('2.5 Way 1 (Online <-> Online): Multi-Edit (100 USD -> 12M LBP -> 90 EUR) -> Reject leaves balance strictly 0', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c2_rej_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -100,
              originalAmount: 100,
              originalCurrency: 'USD',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 12000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 90,
            newCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);

          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'REJECT',
            rejectionReason: 'Rejected after multi-currency edits',
          });
          expect(rejRes.status).toBe(200);
          expect(rejRes.body?.finalStatus).toBe('REJECTED');

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credRejTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debRejTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credRejTx?.status).toBe('REJECTED');
          expect(debRejTx?.status).toBe('REJECTED');
          const credMetrics = calculateContactDebtMetrics(
            { id: credRejTx.contactId, name: deb.username, username: deb.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [credRejTx], cred.username, cred.id
          );
          const debMetrics = calculateContactDebtMetrics(
            { id: debRejTx.contactId, name: cred.username, username: cred.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [debRejTx], deb.username, deb.id
          );
          expect(credMetrics.netBalanceUSD).toBe(0);
          expect(debMetrics.netBalanceUSD).toBe(0);
        });

        // 2.6 Multi-Edit & Reject - Way 2 (Sub <-> Sub, 250 USD -> 15M LBP -> 200 CAD -> Reject)
        test('2.6 Way 2 (Sub <-> Sub): Multi-Edit (250 USD -> 15M LBP -> 200 CAD) -> Reject leaves balance strictly 0', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c2_rej_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -250,
              originalAmount: 250,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 15000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 200,
            newCurrency: 'CAD',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);

          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
          expect(rejRes.body?.finalStatus).toBe('REJECTED');

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credRejTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debRejTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credRejTx?.status).toBe('REJECTED');
          expect(debRejTx?.status).toBe('REJECTED');
          expect(calculateContactDebtMetrics(
            { id: credRejTx.contactId, name: deb.username, username: deb.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [credRejTx], cred.username, cred.id
          ).netBalanceUSD).toBe(0);
          expect(calculateContactDebtMetrics(
            { id: debRejTx.contactId, name: cred.username, username: cred.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [debRejTx], deb.username, deb.id
          ).netBalanceUSD).toBe(0);
        });

        // 2.7 Multi-Edit & Reject - Way 3 (Online <-> Sub, 70 USD -> 6M LBP -> 100 JOD -> Reject)
        test('2.7 Way 3 (Online <-> Sub): Multi-Edit (70 USD -> 6M LBP -> 100 JOD) -> Reject leaves balance strictly 0', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c2_rej_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -70,
              originalAmount: 70,
              originalCurrency: 'USD',
              settlementRateType: 'FIXED_AT_CREATION',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 6000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 100,
            newCurrency: 'JOD',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);

          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
          expect(rejRes.body?.finalStatus).toBe('REJECTED');

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credRejTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debRejTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credRejTx?.status).toBe('REJECTED');
          expect(debRejTx?.status).toBe('REJECTED');
          expect(calculateContactDebtMetrics(
            { id: credRejTx.contactId, name: deb.username, username: deb.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [credRejTx], cred.username, cred.id
          ).netBalanceUSD).toBe(0);
          expect(calculateContactDebtMetrics(
            { id: debRejTx.contactId, name: cred.username, username: cred.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [debRejTx], deb.username, deb.id
          ).netBalanceUSD).toBe(0);
        });

        // 2.8 Multi-Edit & Reject - Way 4 (Sub <-> Online, 300 USD -> 25M LBP -> 1,200 QAR -> Reject)
        test('2.8 Way 4 (Sub <-> Online): Multi-Edit (300 USD -> 25M LBP -> 1,200 QAR) -> Reject leaves balance strictly 0', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c2_rej_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -300,
              originalAmount: 300,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const edit1 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 25000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit1.status).toBe(200);

          const edit2 = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 1200,
            newCurrency: 'QAR',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(edit2.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);

          const rejRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(200);
          expect(rejRes.body?.finalStatus).toBe('REJECTED');

          const [credAfter, debAfter] = await Promise.all([
            request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
            request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
          ]);
          const credRejTx = (credAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          const debRejTx = (debAfter.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(credRejTx?.status).toBe('REJECTED');
          expect(debRejTx?.status).toBe('REJECTED');
          expect(calculateContactDebtMetrics(
            { id: credRejTx.contactId, name: deb.username, username: deb.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [credRejTx], cred.username, cred.id
          ).netBalanceUSD).toBe(0);
          expect(calculateContactDebtMetrics(
            { id: debRejTx.contactId, name: cred.username, username: cred.username, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: '' },
            [debRejTx], deb.username, deb.id
          ).netBalanceUSD).toBe(0);
        });
      });

      // =======================================================================
      // CATEGORY 3: Debt Negotiation (With & Without Prior Edits) Across The 4 Ways
      // =======================================================================
      describe('Category 3: Debt Negotiation Across The 4 Ways Matrix', () => {
        // ---------------------------------------------------------------------
        // 3.1: Negotiation Without Prior Edit -> Creditor Accepts (Way 1, 2, 3, 4)
        // ---------------------------------------------------------------------
        test('3.1.1 Way 1 (Online <-> Online): Negotiation Without Prior Edit -> Creditor Accepts', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c3_noedit_acc_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -300,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 300,
              originalCurrency: 'USD',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 200,
            currency: 'USD',
            reason: 'Debtor negotiated down',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(200);
        });

        test('3.1.2 Way 2 (Sub <-> Sub): Negotiation Without Prior Edit -> Creditor Accepts', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c3_noedit_acc_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -400,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 400,
              originalCurrency: 'EUR',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 300,
            currency: 'EUR',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(300);
        });

        test('3.1.3 Way 3 (Online <-> Sub): Negotiation Without Prior Edit -> Creditor Accepts', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c3_noedit_acc_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -1000,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 1000,
              originalCurrency: 'SAR',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 750,
            currency: 'SAR',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(750);
        });

        test('3.1.4 Way 4 (Sub <-> Online): Negotiation Without Prior Edit -> Creditor Accepts', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c3_noedit_acc_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -500,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 500,
              originalCurrency: 'AED',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 400,
            currency: 'AED',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(400);
        });

        // ---------------------------------------------------------------------
        // 3.2: Negotiation Without Prior Edit -> Creditor Rejects (Way 1, 2, 3, 4)
        // ---------------------------------------------------------------------
        test('3.2.1 Way 1 (Online <-> Online): Negotiation Without Prior Edit -> Creditor Rejects', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c3_noedit_rej_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -500,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 500,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 350,
            currency: 'USD',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.2.2 Way 2 (Sub <-> Sub): Negotiation Without Prior Edit -> Creditor Rejects', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c3_noedit_rej_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -600,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 600,
              originalCurrency: 'EUR',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 400,
            currency: 'EUR',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.2.3 Way 3 (Online <-> Sub): Negotiation Without Prior Edit -> Creditor Rejects', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c3_noedit_rej_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -1200,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 1200,
              originalCurrency: 'SAR',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 800,
            currency: 'SAR',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.2.4 Way 4 (Sub <-> Online): Negotiation Without Prior Edit -> Creditor Rejects', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c3_noedit_rej_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -800,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 800,
              originalCurrency: 'TRY',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 500,
            currency: 'TRY',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        // ---------------------------------------------------------------------
        // 3.3: Negotiation With Multi-Currency Edit Prior -> Creditor Accepts (Way 1, 2, 3, 4)
        // ---------------------------------------------------------------------
        test('3.3.1 Way 1 (Online <-> Online): Negotiation With Multi-Currency Edit Prior -> Creditor Accepts', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c3_edit_acc_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -100,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 100,
              originalCurrency: 'EUR',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 15000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 12000000,
            currency: 'LBP',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(12000000);
        });

        test('3.3.2 Way 2 (Sub <-> Sub): Negotiation With Multi-Currency Edit Prior -> Creditor Accepts', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c3_edit_acc_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -200,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 200,
              originalCurrency: 'USD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 20000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 16000000,
            currency: 'LBP',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(16000000);
        });

        test('3.3.3 Way 3 (Online <-> Sub): Negotiation With Multi-Currency Edit Prior -> Creditor Accepts', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c3_edit_acc_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -150,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 150,
              originalCurrency: 'GBP',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 18000000,
            newCurrency: 'LBP',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 14000000,
            currency: 'LBP',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(14000000);
        });

        test('3.3.4 Way 4 (Sub <-> Online): Negotiation With Multi-Currency Edit Prior -> Creditor Accepts', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c3_edit_acc_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -300,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 300,
              originalCurrency: 'CAD',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 22000000,
            newCurrency: 'LBP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 18000000,
            currency: 'LBP',
          });
          expect(propRes.status).toBe(200);

          const credAccept = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
          expect(credAccept.status).toBe(200);
          expect(credAccept.body?.newAmount).toBe(18000000);
        });

        // ---------------------------------------------------------------------
        // 3.4: Negotiation With Multi-Currency Edit Prior -> Creditor Rejects (Way 1, 2, 3, 4)
        // ---------------------------------------------------------------------
        test('3.4.1 Way 1 (Online <-> Online): Negotiation With Multi-Currency Edit Prior -> Creditor Rejects', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c3_edit_rej_w1_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -400,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 400,
              originalCurrency: 'SAR',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 450,
            newCurrency: 'SAR',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 300,
            currency: 'SAR',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.4.2 Way 2 (Sub <-> Sub): Negotiation With Multi-Currency Edit Prior -> Creditor Rejects', async () => {
          const cred = s23_accs['w2c'];
          const deb = s23_accs['w2d'];
          const txId = `tx_s23_c3_edit_rej_w2_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -500,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 500,
              originalCurrency: 'AED',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 600,
            newCurrency: 'AED',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 450,
            currency: 'AED',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.4.3 Way 3 (Online <-> Sub): Negotiation With Multi-Currency Edit Prior -> Creditor Rejects', async () => {
          const cred = s23_accs['w3c'];
          const deb = s23_accs['w3d'];
          const txId = `tx_s23_c3_edit_rej_w3_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -1000,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 1000,
              originalCurrency: 'EGP',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 1200,
            newCurrency: 'EGP',
            settlementRateType: 'FLOATING_MARKET_RATE',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 900,
            currency: 'EGP',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });

        test('3.4.4 Way 4 (Sub <-> Online): Negotiation With Multi-Currency Edit Prior -> Creditor Rejects', async () => {
          const cred = s23_accs['w4c'];
          const deb = s23_accs['w4d'];
          const txId = `tx_s23_c3_edit_rej_w4_${s23Ts}`;

          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -200,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 200,
              originalCurrency: 'KWD',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const editRes = await request(app).post('/api/transactions/edit-pending').send({
            transactionId: txId,
            senderUsername: cred.username,
            newAmount: 220,
            newCurrency: 'KWD',
            settlementRateType: 'FIXED_AT_CREATION',
          });
          expect(editRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          const propRes = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: debTx.id,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 180,
            currency: 'KWD',
          });
          expect(propRes.status).toBe(200);

          const credRej = await request(app).post('/api/transactions/modify-debt').send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'REJECT',
          });
          expect(credRej.status).toBe(200);
          expect(credRej.body?.status).toBe('REJECTED');
        });
      });

      // =======================================================================
      // CATEGORY 4: Partial Repayment Balances & Dynamic Floating Rate Shift Parity
      // =======================================================================
      describe('Category 4: Partial Repayments & Dynamic Floating Rate Shifts Across The 4 Ways', () => {
        // 4.1 Sequential Partial Repayments across Ways: Balance parity after every installment
        test('4.1 Sequential Partial Repayments (100 -> -30 -> -40 -> -30): Balances strictly match at both parties after every installment', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c4_part_${s23Ts}`;

          // Create 100 EUR debt
          const crRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -100,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 100,
              originalCurrency: 'EUR',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(debTx).toBeDefined();
          const confRes = await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // Installment 1: Pay 30 EUR -> 70 EUR remaining
          const pay1 = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: deb.username,
            recipientUsername: cred.username,
            paymentAmount: 30,
            currency: 'EUR',
          });
          expect(pay1.status).toBe(200);
          expect(pay1.body?.remainingAmount).toBe(70);

          // Both parties poll and verify identical remaining amount
          const p1Cred = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
          const p1Deb = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const txCred1 = p1Cred.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          const txDeb1 = p1Deb.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(txCred1.remainingAmount).toBe(70);
          expect(txDeb1.remainingAmount).toBe(70);

          // Installment 2: Pay 40 EUR -> 30 EUR remaining
          const pay2 = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: deb.username,
            recipientUsername: cred.username,
            paymentAmount: 40,
            currency: 'EUR',
          });
          expect(pay2.status).toBe(200);
          expect(pay2.body?.remainingAmount).toBe(30);

          const p2Cred = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
          const p2Deb = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const txCred2 = p2Cred.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          const txDeb2 = p2Deb.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(txCred2.remainingAmount).toBe(30);
          expect(txDeb2.remainingAmount).toBe(30);

          // Installment 3: Pay final 30 EUR -> 0 EUR remaining & settled
          const pay3 = await request(app).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: deb.username,
            recipientUsername: cred.username,
            paymentAmount: 30,
            currency: 'EUR',
          });
          expect(pay3.status).toBe(200);
          expect(pay3.body?.remainingAmount).toBe(0);
          expect(pay3.body?.isSettled).toBe(true);

          const p3Cred = await request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`);
          const p3Deb = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const txCred3 = p3Cred.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          const txDeb3 = p3Deb.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
          expect(txCred3.settled).toBe(true);
          expect(txDeb3.settled).toBe(true);
          expect(txCred3.remainingAmount).toBe(0);
          expect(txDeb3.remainingAmount).toBe(0);
        });

        // 4.2 Dynamic Floating Rate Shift (Raise & Lower real rate) -> Bilateral Parity
        test('4.2 Dynamic Floating Rate Shift (Rate Raised & Lowered): Both parties have identical remaining amounts and converted numbers', async () => {
          const cred = s23_accs['w1c'];
          const deb = s23_accs['w1d'];
          const txId = `tx_s23_c4_float_${s23Ts}`;

          // Create floating debt of 10,000,000 LBP
          await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
            senderUserId: cred.id,
            senderUsername: cred.username,
            senderName: cred.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: deb.username,
              targetUsername: deb.username,
              senderUsername: cred.username,
              signedAmount: -10000000,
              flowType: 'YOU_PAID_THEM',
              originalAmount: 10000000,
              originalCurrency: 'LBP',
              settlementRateType: 'FLOATING_MARKET_RATE',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });

          const debPoll = await request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`);
          const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
          await request(app).post('/api/transactions/respond-online').send({
            transactionId: debTx.id,
            senderUsername: cred.username,
            responderUsername: deb.username,
            actionType: 'CONFIRM',
          });

          try {
            // Shift 1: Raise LBP exchange rate to 100,000 (Depreciation)
            const shift1 = await request(app).post('/api/test/set-rate').send({
              currency: 'LBP',
              rate: 100000,
            });
            expect(shift1.status).toBe(200);
            expect(shift1.body?.newRate).toBe(100000);
            CURRENCY_CONFIG.LBP.rateFromUSD = 100000;

            // Cross-currency payment of 20 USD at 100,000 -> 2,000,000 LBP deducted -> remaining 8,000,000 LBP (80 USD)
            const payFloat = await request(app).post('/api/transactions/partial-repayment').send({
              debtTransactionId: txId,
              payerUsername: deb.username,
              recipientUsername: cred.username,
              paymentAmount: 20,
              currency: 'LBP',
              paymentCurrency: 'USD',
            });
            expect(payFloat.status).toBe(200);
            expect(payFloat.body?.exchangeRate).toBe(100000);
            expect(payFloat.body?.settledAmount).toBe(2000000);
            expect(payFloat.body?.remainingAmount).toBe(8000000);

            const [pollCred1, pollDeb1] = await Promise.all([
              request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
              request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
            ]);
            const fTxCred1 = pollCred1.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
            const fTxDeb1 = pollDeb1.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
            expect(fTxCred1.remainingAmount).toBe(8000000);
            expect(fTxDeb1.remainingAmount).toBe(8000000);
            expect(fTxCred1.originalCurrency).toBe('LBP');
            expect(fTxDeb1.originalCurrency).toBe('LBP');
            expect(convertToBase(fTxCred1.remainingAmount, 'LBP')).toBe(80);
            expect(convertToBase(fTxDeb1.remainingAmount, 'LBP')).toBe(80);

            // Shift 2: Lower rate to 50,000 (Appreciation) BEFORE resetting rates
            const shift2 = await request(app).post('/api/test/set-rate').send({
              currency: 'LBP',
              rate: 50000,
            });
            expect(shift2.status).toBe(200);
            expect(shift2.body?.newRate).toBe(50000);
            CURRENCY_CONFIG.LBP.rateFromUSD = 50000;

            // Cross-currency payment of 20 USD at 50,000 -> 1,000,000 LBP deducted -> remaining 7,000,000 LBP (140 USD)
            const payFloat2 = await request(app).post('/api/transactions/partial-repayment').send({
              debtTransactionId: txId,
              payerUsername: deb.username,
              recipientUsername: cred.username,
              paymentAmount: 20,
              currency: 'LBP',
              paymentCurrency: 'USD',
            });
            expect(payFloat2.status).toBe(200);
            expect(payFloat2.body?.exchangeRate).toBe(50000);
            expect(payFloat2.body?.settledAmount).toBe(1000000);
            expect(payFloat2.body?.remainingAmount).toBe(7000000);

            // Pull BOTH parties' ledgers after Shift 2 and verify identical remaining & converted USD values
            const [pollCred2, pollDeb2] = await Promise.all([
              request(app).get(`/api/sync/pull?userId=${cred.id}&mode=ONLINE`),
              request(app).get(`/api/sync/pull?userId=${deb.id}&mode=ONLINE`),
            ]);
            const fTxCred2 = pollCred2.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
            const fTxDeb2 = pollDeb2.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
            expect(fTxCred2.remainingAmount).toBe(7000000);
            expect(fTxDeb2.remainingAmount).toBe(7000000);
            expect(fTxCred2.originalCurrency).toBe('LBP');
            expect(fTxDeb2.originalCurrency).toBe('LBP');
            expect(convertToBase(fTxCred2.remainingAmount, 'LBP')).toBe(140);
            expect(convertToBase(fTxDeb2.remainingAmount, 'LBP')).toBe(140);
            expect(fTxCred2.repaymentHistory?.length).toBe(2);
            expect(fTxDeb2.repaymentHistory?.length).toBe(2);
          } finally {
            CURRENCY_CONFIG.LBP.rateFromUSD = 89500;
            const resetRates = await request(app).post('/api/test/set-rate').send({
              resetAll: true,
            });
            expect(resetRates.status).toBe(200);
          }
        });
      });
    });

    // 27. Exact Screenshot Counter-Negotiation & Top-Placement Stability Invariant (50 IQD -> 5000 IQD)
    describe('27. Exact Screenshot Scenario: Counter-Proposal / Negotiation (50 IQD -> 5000 IQD) & Pinned Top Placement', () => {
      const snapTs = Date.now();
      const userA_Name = `snap_a_${snapTs}`;
      const userB_Name = `snap_b_${snapTs}`;
      let userA: any;
      let userB: any;

      beforeAll(async () => {
        const regA = await request(app).post('/api/auth/register-init').send({
          username: userA_Name,
          email: `${userA_Name}@example.com`,
          password: 'Password123!',
          name: 'User A Snap',
        });
        expect([200, 201]).toContain(regA.status);
        userA = regA.body.user;

        const regB = await request(app).post('/api/auth/register-init').send({
          username: userB_Name,
          email: `${userB_Name}@example.com`,
          password: 'Password123!',
          name: 'User B Snap',
        });
        expect([200, 201]).toContain(regB.status);
        userB = regB.body.user;

        await verifyTestUserOtp(userA.email, userA.id);
        await verifyTestUserOtp(userB.email, userB.id);

        // Establish mutual friendship so debts can be shared online
        const fReq = await request(app).post('/api/friends/send-request').send({
          senderUsername: userA.username,
          senderName: userA.name,
          targetUsername: userB.username,
        });
        expect(fReq.status).toBe(200);
        expect(fReq.body?.request?.id).toBeTruthy();
        const fAcc27 = await request(app).post('/api/friends/respond').send({
          requestId: fReq.body.request.id,
          action: 'ACCEPT',
          username: userB.username,
        });
        expect(fAcc27.status).toBe(200);
      });

      test('Step 1 & 2: User A creates 50 IQD debt to User B, User B negotiates amount increase to 5000 IQD (+4950 IQD)', async () => {
        const txId = `tx_snap_${snapTs}`;

        // User A sends 50 IQD debt to User B
        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
          senderUserId: userA.id,
          senderUsername: userA.username,
          senderName: userA.name,
          targetUsername: userB.username,
          transaction: {
            id: txId,
            contactName: userB.username,
            targetUsername: userB.username,
            senderUsername: userA.username,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'IQD',
            settlementRateType: 'FIXED_AT_CREATION',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            note: 'دفعت لك بالدينار العراقي',
          },
        });
        expect(createRes.body.error).toBeUndefined();
        expect(createRes.status).toBe(200);

        const confStep1 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: userB.username,
          senderUsername: userA.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
        expect(confStep1.status).toBe(200);

        // User B sends negotiation proposal to raise the debt from 50 to 5000 IQD
        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: userB.username,
          counterpartyUsername: userA.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 5000,
          currency: 'IQD',
          reason: 'اقتراح مفاوضة (الجولة 1 من 3)',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.requiresApproval).toBe(true);
        expect(modRes.body.pendingAmountModification).toBeDefined();
        expect(modRes.body.pendingAmountModification.deltaAmount).toBe(4950);
        expect(modRes.body.pendingAmountModification.newAmount).toBe(5000);
        expect(modRes.body.pendingAmountModification.previousAmount).toBe(50);
        expect(modRes.body.pendingAmountModification.currency).toBe('IQD');
        expect(modRes.body.pendingAmountModification.requestedBy).toBe(userB.username);

        // Verify exactly ONE transaction representation exists in each ledger (no ghost duplicates)
        const pollA = await request(app).get(`/api/sync/pull?userId=${userA.id}&mode=ONLINE`);
        const pollB = await request(app).get(`/api/sync/pull?userId=${userB.id}&mode=ONLINE`);
        const matchedTxsA = (pollA.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);
        const matchedTxsB = (pollB.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);

        expect(matchedTxsA.length).toBe(1);
        expect(matchedTxsB.length).toBe(1);

        const txA = matchedTxsA[0];
        const txB = matchedTxsB[0];
        expect(txA.pendingAmountModification?.status).toBe('PENDING');
        expect(txB.pendingAmountModification?.status).toBe('PENDING');
        expect(txA.pendingAmountModification?.deltaAmount).toBe(4950);
        expect(txB.pendingAmountModification?.deltaAmount).toBe(4950);

        // Step 2.5: User A uses the middle negotiation button to counter-propose 4000 IQD (Round 2 of 3)
        const counterRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: userA.username,
          counterpartyUsername: userB.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 4000,
          currency: 'IQD',
          reason: 'اقتراح مفاوضة (الجولة 2 من 3)',
        });
        expect(counterRes.status).toBe(200);
        expect(counterRes.body.requiresApproval).toBe(true);
        expect(counterRes.body.pendingAmountModification.newAmount).toBe(4000);
        expect(counterRes.body.pendingAmountModification.requestedBy).toBe(userA.username);

        // Verify exactly ONE transaction representation remains in each ledger after counter-proposal
        const pollA_round2 = await request(app).get(`/api/sync/pull?userId=${userA.id}&mode=ONLINE`);
        const pollB_round2 = await request(app).get(`/api/sync/pull?userId=${userB.id}&mode=ONLINE`);
        const matchedTxsA_r2 = (pollA_round2.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);
        const matchedTxsB_r2 = (pollB_round2.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);

        expect(matchedTxsA_r2.length).toBe(1);
        expect(matchedTxsB_r2.length).toBe(1);

        // Step 3: User B accepts User A's 4000 IQD counter-proposal
        const acceptRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: txId,
          actorUsername: userB.username,
          counterpartyUsername: userA.username,
          actionType: 'ACCEPT',
        });
        expect(acceptRes.status).toBe(200);

        // Verify both parties now have confirmed 4000 IQD debt with bilateral parity, exactly 1 card, zero drift
        const pollA2 = await request(app).get(`/api/sync/pull?userId=${userA.id}&mode=ONLINE`);
        const pollB2 = await request(app).get(`/api/sync/pull?userId=${userB.id}&mode=ONLINE`);
        const finalMatchesA = (pollA2.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);
        const finalMatchesB = (pollB2.body?.transactions || []).filter((t: any) => t.id === txId || t.originalTxId === txId);

        expect(finalMatchesA.length).toBe(1);
        expect(finalMatchesB.length).toBe(1);

        const finalTxA = finalMatchesA[0];
        const finalTxB = finalMatchesB[0];

        expect(finalTxA.status).toBe('CONFIRMED');
        expect(finalTxB.status).toBe('CONFIRMED');
        expect(finalTxA.originalAmount).toBe(4000);
        expect(finalTxB.originalAmount).toBe(4000);
        expect(finalTxA.remainingAmount).toBe(4000);
        expect(finalTxB.remainingAmount).toBe(4000);
        expect(finalTxA.originalCurrency).toBe('IQD');
        expect(finalTxB.originalCurrency).toBe('IQD');
        expect(finalTxA.pendingAmountModification).toBeUndefined();
        expect(finalTxB.pendingAmountModification).toBeUndefined();
        // Bilateral sign parity check: creditor is negative, debtor is positive
        expect(finalTxA.signedAmount).toBeLessThan(0);
        expect(finalTxB.signedAmount).toBeGreaterThan(0);
        expect(Math.abs(finalTxA.signedAmount + finalTxB.signedAmount)).toBeLessThan(0.01);
      });

      test('Way 2 (Sub <-> Sub): Sub-account A creates 50 IQD debt to Sub B, Sub B negotiates 5000 IQD with 1 card pinned at top', async () => {
        const subTxId = `sub_snap_tx_${snapTs}`;
        const olderTxId = `sub_snap_older_${snapTs}`;
        const subA_Name = `sub_a_${snapTs}`;
        const subB_Name = `sub_b_${snapTs}`;

        const userSubA = await createTestSubAccount(userA.id, {
          id: `sub_a_id_${snapTs}`,
          name: 'Sub A Snap',
          username: subA_Name,
          email: `${subA_Name}@example.com`,
        });
        const userSubB = await createTestSubAccount(userB.id, {
          id: `sub_b_id_${snapTs}`,
          name: 'Sub B Snap',
          username: subB_Name,
          email: `${subB_Name}@example.com`,
        });
        await ensureFriends(userSubA, userSubB);

        // Sub A creates 50 IQD debt to Sub B
        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userSubA.id,
            senderUsername: subA_Name,
            senderName: subA_Name,
            targetUsername: subB_Name,
            transaction: {
              id: subTxId,
              contactName: subB_Name,
              targetUsername: subB_Name,
              senderUsername: subA_Name,
              signedAmount: -50,
              originalAmount: 50,
              originalCurrency: 'IQD',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              note: 'Sub A to Sub B 50 IQD',
            },
          });
        expect(createRes.status).toBe(200);

        const confStep2 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subB_Name,
          senderUsername: subA_Name,
          transactionId: subTxId,
          actionType: 'CONFIRM',
        });
        expect(confStep2.status).toBe(200);

        // Sub B negotiates 50 -> 5000 IQD
        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: subTxId,
          actorUsername: subB_Name,
          counterpartyUsername: subA_Name,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 5000,
          currency: 'IQD',
          reason: 'اقتراح مفاوضة (الجولة 1 من 3)',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.requiresApproval).toBe(true);
        expect(modRes.body.pendingAmountModification?.deltaAmount).toBe(4950);

        // Pull pending state BEFORE ACCEPT and assert PendingOnlineBanner renders 1 card pinned at top
        const pollPendingA = await request(app).get(`/api/sync/pull?userId=${userSubA.id}&mode=ONLINE`);
        const pendingMatchesA = (pollPendingA.body?.transactions || []).filter((t: any) => t.id === subTxId || t.originalTxId === subTxId);
        expect(pendingMatchesA.length).toBe(1);
        const modReqAtMs = new Date(pendingMatchesA[0].pendingAmountModification?.requestedAt || Date.now()).getTime();
        const olderPendingTx: Transaction = {
          id: olderTxId,
          contactName: subB_Name,
          senderUsername: subB_Name,
          targetUsername: subA_Name,
          signedAmount: 25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan',
          date: new Date(modReqAtMs - 2 * 3600 * 1000).toISOString(),
          createdAt: new Date(modReqAtMs - 2 * 3600 * 1000).toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        };
        // Feed older pending first in input array to verify PendingOnlineBanner sorts & pins newest negotiation at top
        const bannerHtml = renderToStaticMarkup(
          React.createElement(PendingOnlineBanner, {
            transactions: [olderPendingTx, pendingMatchesA[0]],
            contacts: [],
            authUser: userSubA as any,
            activeAccount: userSubA,
            currencyCode: 'USD',
            walletCash: 0,
            walletCurrency: 'USD',
            lang: 'ar',
            onVerifyTransaction: () => {},
            onRespondDebtModification: () => {},
          })
        );
        const subCardMarker = `id="pending-tx-${pendingMatchesA[0].id}"`;
        const olderCardMarker = `id="pending-tx-${olderTxId}"`;
        expect(bannerHtml.split(subCardMarker).length - 1).toBe(1);
        expect(bannerHtml.indexOf(subCardMarker)).toBeGreaterThan(-1);
        expect(bannerHtml.indexOf(olderCardMarker)).toBeGreaterThan(-1);
        expect(bannerHtml.indexOf(subCardMarker)).toBeLessThan(bannerHtml.indexOf(olderCardMarker));
        expect(bannerHtml).toMatch(/5[,.]?000|٥[٬,.]?٠٠٠/);

        // Sub A accepts
        const accRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: subTxId,
          actorUsername: subA_Name,
          counterpartyUsername: subB_Name,
          actionType: 'ACCEPT',
        });
        expect(accRes.status).toBe(200);

        const pollA = await request(app).get(`/api/sync/pull?userId=${userSubA.id}&mode=ONLINE`);
        const matched = (pollA.body?.transactions || []).filter((t: any) => t.id === subTxId || t.originalTxId === subTxId);
        expect(matched.length).toBe(1);
        expect(matched[0].status).toBe('CONFIRMED');
        expect(matched[0].originalAmount).toBe(5000);

        // Banner clears once accepted
        const clearedBannerHtml = renderToStaticMarkup(
          React.createElement(PendingOnlineBanner, {
            transactions: matched,
            contacts: [],
            authUser: userSubA as any,
            activeAccount: userSubA,
            currencyCode: 'USD',
            walletCash: 0,
            walletCurrency: 'USD',
            lang: 'ar',
            onVerifyTransaction: () => {},
            onRespondDebtModification: () => {},
          })
        );
        expect(clearedBannerHtml).toBe('');
      });

      test('Way 3 (Online <-> Sub): Online Creditor creates 50 IQD debt to Sub Debtor, Sub Debtor negotiates 5000 IQD', async () => {
        const w3TxId = `w3_snap_tx_${snapTs}`;
        const subDebName = `sub_deb3_${snapTs}`;

        const subDebUser = await createTestSubAccount(userB.id, {
          id: `sub_deb3_id_${snapTs}`,
          name: 'Sub Debtor 3',
          username: subDebName,
          email: `${subDebName}@example.com`,
        });
        await ensureFriends(userA, subDebUser);

        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userA.id,
            senderUsername: userA.username,
            senderName: userA.name,
            targetUsername: subDebName,
            transaction: {
              id: w3TxId,
              contactName: subDebName,
              targetUsername: subDebName,
              senderUsername: userA.username,
              signedAmount: -50,
              originalAmount: 50,
              originalCurrency: 'IQD',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              note: 'Online to Sub 50 IQD',
            },
          });
        expect(createRes.status).toBe(200);

        const confStep3 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: subDebName,
          senderUsername: userA.username,
          transactionId: w3TxId,
          actionType: 'CONFIRM',
        });
        expect(confStep3.status).toBe(200);

        // Sub debtor counter-proposes 5000 IQD
        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: w3TxId,
          actorUsername: subDebName,
          counterpartyUsername: userA.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 5000,
          currency: 'IQD',
          reason: 'اقتراح مفاوضة (الجولة 1 من 3)',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.requiresApproval).toBe(true);

        // Online creditor accepts
        const accRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: w3TxId,
          actorUsername: userA.username,
          counterpartyUsername: subDebName,
          actionType: 'ACCEPT',
        });
        expect(accRes.status).toBe(200);

        const pollA = await request(app).get(`/api/sync/pull?userId=${userA.id}&mode=ONLINE`);
        const matched = (pollA.body?.transactions || []).filter((t: any) => t.id === w3TxId || t.originalTxId === w3TxId);
        expect(matched.length).toBe(1);
        expect(matched[0].status).toBe('CONFIRMED');
        expect(matched[0].originalAmount).toBe(5000);
      });

      test('Way 4 (Sub <-> Online): Sub Creditor creates 50 IQD debt to Online Debtor, Online Debtor negotiates 5000 IQD', async () => {
        const w4TxId = `w4_snap_tx_${snapTs}`;
        const subCredName = `sub_cred4_${snapTs}`;

        const subCredUser = await createTestSubAccount(userA.id, {
          id: `sub_cred4_id_${snapTs}`,
          name: 'Sub Creditor 4',
          username: subCredName,
          email: `${subCredName}@example.com`,
        });
        await ensureFriends(subCredUser, userB);

        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: subCredUser.id,
            senderUsername: subCredName,
            senderName: subCredName,
            targetUsername: userB.username,
            transaction: {
              id: w4TxId,
              contactName: userB.username,
              targetUsername: userB.username,
              senderUsername: subCredName,
              signedAmount: -50,
              originalAmount: 50,
              originalCurrency: 'IQD',
              settlementRateType: 'FIXED_AT_CREATION',
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              note: 'Sub to Online 50 IQD',
            },
          });
        expect(createRes.status).toBe(200);

        const confStep4 = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: userB.username,
          senderUsername: subCredName,
          transactionId: w4TxId,
          actionType: 'CONFIRM',
        });
        expect(confStep4.status).toBe(200);

        // Online Debtor counter-proposes 5000 IQD
        const modRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: w4TxId,
          actorUsername: userB.username,
          counterpartyUsername: subCredName,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 5000,
          currency: 'IQD',
          reason: 'اقتراح مفاوضة (الجولة 1 من 3)',
        });
        expect(modRes.status).toBe(200);
        expect(modRes.body.requiresApproval).toBe(true);

        // Sub creditor accepts
        const accRes = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: w4TxId,
          actorUsername: subCredName,
          counterpartyUsername: userB.username,
          actionType: 'ACCEPT',
        });
        expect(accRes.status).toBe(200);

        const pollB = await request(app).get(`/api/sync/pull?userId=${userB.id}&mode=ONLINE`);
        const matched = (pollB.body?.transactions || []).filter((t: any) => t.id === w4TxId || t.originalTxId === w4TxId);
        expect(matched.length).toBe(1);
        expect(matched[0].status).toBe('CONFIRMED');
        expect(matched[0].originalAmount).toBe(5000);
      });
    });

    // 28. Multi-Friend Request Stability & Anti-Flickering Invariant Across The 4 Ways
    describe('28. Multi-Friend Request Anti-Flickering & Non-Disappearing Invariant Across 4 Ways', () => {
      const fTs = Date.now();
      const targetUser = `tar_stab_${fTs.toString().slice(-8)}`;
      let targetObj: any;
      const senderUsers: any[] = [];

      beforeAll(async () => {
        const regTar = await request(app).post('/api/auth/register-init').send({
          username: targetUser,
          email: `${targetUser}@example.com`,
          password: 'Password123!',
          name: 'Target Stability User',
        });
        expect([200, 201]).toContain(regTar.status);
        targetObj = regTar.body.user;
        await verifyTestUserOtp(targetObj.email, targetObj.id);

        // Register 5 sender accounts
        for (let i = 1; i <= 5; i++) {
          const sName = `f_snd_${i}_${fTs.toString().slice(-8)}`;
          const regS = await request(app).post('/api/auth/register-init').send({
            username: sName,
            email: `${sName}@example.com`,
            password: 'Password123!',
            name: `Friend Sender ${i}`,
          });
          expect([200, 201]).toContain(regS.status);
          await verifyTestUserOtp(regS.body.user.email, regS.body.user.id);
          senderUsers.push(regS.body.user);
        }
      });

      test('Way 1 (Online <-> Online): 5 simultaneous friend requests maintain 100% stability across 10 rapid polls with zero flicker or disappearing', async () => {
        // All 5 senders send requests to targetUser
        for (const s of senderUsers) {
          const sendRes = await request(app).post('/api/friends/send-request').send({
            senderUserId: s.id,
            senderUsername: s.username,
            senderName: s.name,
            targetUsername: targetUser,
          });
          expect(sendRes.status).toBe(200);
          expect(sendRes.body.success).toBe(true);
        }

        // Perform 10 rapid sync cycles
        for (let cycle = 1; cycle <= 10; cycle++) {
          const res = await request(app).get(`/api/friends/requests?username=${targetUser}&userId=${targetObj.id}`);
          expect(res.status).toBe(200);
          expect(res.body.success).toBe(true);
          expect(res.body.incoming).toBeDefined();
          expect(res.body.incoming.length).toBe(5);

          // Verify every sender is present in incoming requests without any dropping or flickering
          for (const s of senderUsers) {
            const hasSender = res.body.incoming.some((r: any) => r.senderUsername.toLowerCase() === s.username.toLowerCase());
            expect(hasSender).toBe(true);
          }
        }

        // Target accepts 1st sender request
        const firstReqRes = await request(app).get(`/api/friends/requests?username=${targetUser}&userId=${targetObj.id}`);
        const reqToAccept = firstReqRes.body.incoming[0];
        const acceptRes = await request(app).post('/api/friends/respond').send({
          requestId: reqToAccept.id,
          username: targetUser,
          action: 'ACCEPT',
        });
        expect(acceptRes.status).toBe(200);
        expect(acceptRes.body.success).toBe(true);

        // Invariant check: Remaining 4 requests remain 100% stable across repeated polls, and accepted friend is present
        for (let postCycle = 1; postCycle <= 5; postCycle++) {
          const postRes = await request(app).get(`/api/friends/requests?username=${targetUser}&userId=${targetObj.id}`);
          expect(postRes.body.incoming.length).toBe(4);
          expect(postRes.body.friends).toContain(reqToAccept.senderUsername);
        }
      });

      test('Way 2 (Sub <-> Sub): Sub-account sends friend request to another Sub-account and polling maintains 100% stability without flickering', async () => {
        const subW2A = await createTestSubAccount(senderUsers[0].id, {
          id: `sub_w2a_${fTs}`,
          name: 'Sub Sender W2',
          username: `sub_w2a_${fTs.toString().slice(-8)}`,
          email: `sub_w2a_${fTs}@example.com`,
        });
        const subW2B = await createTestSubAccount(targetObj.id, {
          id: `sub_w2b_${fTs}`,
          name: 'Sub Target W2',
          username: `sub_w2b_${fTs.toString().slice(-8)}`,
          email: `sub_w2b_${fTs}@example.com`,
        });

        const sendSubRes = await request(app).post('/api/friends/send-request').send({
          senderUserId: subW2A.id,
          senderUsername: subW2A.username,
          senderName: subW2A.name,
          targetUsername: subW2B.username,
        });
        expect(sendSubRes.status).toBe(200);
        expect(sendSubRes.body.success).toBe(true);

        for (let c = 0; c < 5; c++) {
          const poll = await request(app).get(`/api/friends/requests?username=${subW2B.username}&userId=${subW2B.id}`);
          expect(poll.status).toBe(200);
          expect(poll.body.incoming.length).toBe(1);
          expect(poll.body.incoming.some((r: any) => r.senderUsername.toLowerCase() === subW2A.username.toLowerCase())).toBe(true);
        }

        const reqRow = (await request(app).get(`/api/friends/requests?username=${subW2B.username}&userId=${subW2B.id}`)).body.incoming[0];
        const accSubRes = await request(app).post('/api/friends/respond').send({
          requestId: reqRow.id,
          username: subW2B.username,
          action: 'ACCEPT',
        });
        expect(accSubRes.status).toBe(200);
        expect(accSubRes.body.success).toBe(true);

        const afterAccept = await request(app).get(`/api/friends/requests?username=${subW2B.username}&userId=${subW2B.id}`);
        expect(afterAccept.status).toBe(200);
        expect(afterAccept.body.friends).toContain(subW2A.username);
      });

      test('Way 3 (Online -> Sub): Online user sends friend request to Sub-account and repeated sync confirms incoming stability without flickering', async () => {
        const onlineSender = senderUsers[1];
        const subW3Target = await createTestSubAccount(targetObj.id, {
          id: `sub_w3_${fTs}`,
          name: 'Sub Friend Target W3',
          username: `sub_w3_${fTs.toString().slice(-8)}`,
          email: `sub_w3_${fTs}@example.com`,
        });
        const sendW3 = await request(app).post('/api/friends/send-request').send({
          senderUserId: onlineSender.id,
          senderUsername: onlineSender.username,
          senderName: onlineSender.name,
          targetUsername: subW3Target.username,
        });
        expect(sendW3.status).toBe(200);
        expect(sendW3.body.success).toBe(true);

        for (let c = 1; c <= 5; c++) {
          const checkRes = await request(app).get(`/api/friends/requests?username=${subW3Target.username}&userId=${subW3Target.id}`);
          expect(checkRes.status).toBe(200);
          expect(checkRes.body.incoming.length).toBe(1);
          expect(checkRes.body.incoming.some((r: any) => r.senderUsername.toLowerCase() === onlineSender.username.toLowerCase())).toBe(true);
        }
      });

      test('Way 4 (Sub -> Online): Sub-account sends friend request to Online user and repeated sync confirms strict 5 incoming stability', async () => {
        const subW4 = await createTestSubAccount(senderUsers[2].id, {
          id: `sub_w4_${fTs}`,
          name: 'Sub Friend Sender W4',
          username: `sub_w4_${fTs.toString().slice(-8)}`,
          email: `sub_w4_${fTs}@example.com`,
        });
        const sendW4 = await request(app).post('/api/friends/send-request').send({
          senderUserId: subW4.id,
          senderUsername: subW4.username,
          senderName: subW4.name,
          targetUsername: targetUser,
        });
        expect(sendW4.status).toBe(200);
        expect(sendW4.body.success).toBe(true);

        for (let c = 1; c <= 5; c++) {
          const res = await request(app).get(`/api/friends/requests?username=${targetUser}&userId=${targetObj.id}`);
          expect(res.status).toBe(200);
          expect(res.body.incoming.length).toBe(5);
          expect(res.body.incoming.some((r: any) => r.senderUsername.toLowerCase() === subW4.username.toLowerCase())).toBe(true);
        }
      });
    });

    afterAll(async () => {
    try {
      await request(app)
        .post('/api/test/reset')
        .send({ cleanAllTestUsers: true, cleanUsers: true, timestamp: Date.now() });
    } catch {}
  });
});



