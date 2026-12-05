import fs from 'fs';
import path from 'path';
import React from 'react';
import { jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import {
  app,
  USERS_SPLIT_DIR,
  LEDGERS_SPLIT_DIR,
  FRIEND_REQUESTS_SPLIT_DIR,
} from '../api/index';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ArchiveView } from '../src/components/ArchiveView';
import { NotificationCenterModal } from '../src/components/NotificationCenterModal';
import { FriendRequestsModal } from '../src/components/FriendRequestsModal';
import { AuthScreen } from '../src/components/AuthScreen';
import { AccountSecurityView } from '../src/components/AccountSecurityView';
import { translateServerMessage } from '../src/utils/translations';
import { CooldownStorage } from '../src/utils/cooldown';
import { AppNotification, Contact, Transaction } from '../src/types';

if (typeof (global as any).localStorage === 'undefined') {
  const memLS: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (k: string) => (k in memLS ? memLS[k] : null),
    setItem: (k: string, v: string) => { memLS[k] = String(v); },
    removeItem: (k: string) => { delete memLS[k]; },
    clear: () => { Object.keys(memLS).forEach((k) => delete memLS[k]); },
  };
}
if (typeof (global as any).sessionStorage === 'undefined') {
  const memSS: Record<string, string> = {};
  (global as any).sessionStorage = {
    getItem: (k: string) => (k in memSS ? memSS[k] : null),
    setItem: (k: string, v: string) => { memSS[k] = String(v); },
    removeItem: (k: string) => { delete memSS[k]; },
    clear: () => { Object.keys(memSS).forEach((k) => delete memSS[k]); },
  };
}

async function registerVerifiedUser(username: string, email: string, password: string, name: string) {
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('x-fairshare-test', 'true')
    .send({ username, email, password, name });
  expect(regRes.status).toBe(201);
  const user = regRes.body.user;
  const regToken = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('x-bypass-cooldown', 'true')
    .send({ identifier: username, password });
  expect(loginRes.status).toBe(200);
  return { user: loginRes.body.user, token: loginRes.body.token as string };
}

describe('Regression Suite for All 6 Reported Bugs & UI Cleanups', () => {
  it('Bug 1: Re-sending friend request after unfriend succeeds without alreadyFriends and translates Arabic error properly', async () => {
    // 1. Client-side translation safety check for legacy English message
    expect(translateServerMessage('@ahmad2 is already in your friends list.', 'ar')).toBe(
      '@ahmad2 موجود بالفعل في قائمة أصدقائك.'
    );
    expect(translateServerMessage('ahmad2 is already in your friends list', 'ar')).toBe(
      '@ahmad2 موجود بالفعل في قائمة أصدقائك.'
    );

    const ts = Date.now();
    const u1 = await registerVerifiedUser(`unfr_a_${ts}`, `unfr.a.${ts}@example.com`, 'Pass123!@#', 'Unfriend A');
    const u2 = await registerVerifiedUser(`unfr_b_${ts}`, `unfr.b.${ts}@example.com`, 'Pass123!@#', 'Unfriend B');

    // Befriend u1 -> u2
    const send1 = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ senderUsername: u1.user.username, targetUsername: u2.user.username, lang: 'ar' });
    expect(send1.status).toBe(200);
    const reqId = send1.body.request?.id;
    expect(reqId).toBeTruthy();

    const accRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({ requestId: reqId, username: u2.user.username, action: 'ACCEPT', lang: 'ar' });
    expect(accRes.status).toBe(200);

    // Sending friend request while still friends with lang='ar' must return Arabic error (NEVER English!)
    const dupFriendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ senderUsername: u1.user.username, targetUsername: u2.user.username, lang: 'ar' });
    expect(dupFriendRes.status).toBe(400);
    expect(dupFriendRes.body.alreadyFriends).toBe(true);
    expect(dupFriendRes.body.error).toContain('موجود بالفعل في قائمة أصدقائك');
    expect(dupFriendRes.body.error).not.toContain('already in your friends list');

    // Unfriend u2
    const rmRes = await request(app)
      .post('/api/friends/remove')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        userId: u1.user.id,
        username: u1.user.username,
        friendUsername: u2.user.username,
        friendUserId: u2.user.id,
        lang: 'ar',
      });
    expect(rmRes.status).toBe(200);

    // Simulate stale leftover ACCEPTED friend request file on disk from another worker before re-requesting
    const staleFreqId = `freq_stale_${ts}`;
    fs.writeFileSync(
      path.join(FRIEND_REQUESTS_SPLIT_DIR, `${encodeURIComponent(staleFreqId)}.json`),
      JSON.stringify({
        id: staleFreqId,
        senderId: u1.user.id,
        senderUsername: u1.user.username,
        targetUsername: u2.user.username,
        targetUserId: u2.user.id,
        status: 'ACCEPTED',
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
      }),
      'utf-8'
    );

    // /api/friends/respond error with lang='ar' in body (even with English Accept-Language header) must respond in Arabic
    const respondMissingAr = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${u1.token}`)
      .set('Accept-Language', 'en-US')
      .send({ requestId: 'nonexistent_req_id', username: u1.user.username, action: 'ACCEPT', lang: 'ar' });
    expect(respondMissingAr.status).toBe(404);
    expect(respondMissingAr.body.error).toContain('طلب الصداقة غير موجود');

    // Re-send friend request after unfriend -> MUST succeed cleanly (no alreadyFriends error!)
    const resendRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ senderUsername: u1.user.username, targetUsername: u2.user.username, lang: 'ar' });
    expect(resendRes.status).toBe(200);
    expect(resendRes.body.success).toBe(true);
  });

  it('Bug 2: FriendRequestsModal permanently removes "الطلبات المرسلة المعلقة" section', () => {
    const arHtml = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'ar',
        currentUsername: 'ahmad',
        currentUserId: 'usr_1',
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(arHtml).not.toContain('الطلبات المرسلة المعلقة');

    const enHtml = renderToStaticMarkup(
      React.createElement(FriendRequestsModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'en',
        currentUsername: 'ahmad',
        currentUserId: 'usr_1',
        existingFriends: [],
        isVerified: true,
      })
    );
    expect(enHtml).not.toContain('Sent Pending Requests');
  });

  it('Bug 3: Resend OTP UI never renders duplicate countdown timers and keeps Resend Code disabled with adjacent timer', () => {
    (global as any).localStorage.clear();
    const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthScreen.tsx'), 'utf-8');
    const secSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AccountSecurityView.tsx'), 'utf-8');

    // Old / duplicate labels removed from both source files
    expect(authSrc).not.toContain('إعادة الإرسال متاحة بعد');
    expect(authSrc).not.toContain('Resend available in');
    expect(authSrc).not.toContain('إعادة الإرسال بعد');
    expect(authSrc).not.toContain('Resend in');
    expect(secSrc).not.toContain('إعادة الإرسال متاحة بعد');
    expect(secSrc).not.toContain('Resend available in');
    expect(secSrc).not.toContain('إعادة الإرسال بعد');
    expect(secSrc).not.toContain('Resend in');
    expect(secSrc).not.toContain('إعادة إرسال الرمز الآن');
    expect(secSrc).not.toContain('Resend Code Now');

    // Rendered check in VERIFY_OTP mode keeps prompt text and Resend Code label with at most 1 countdown
    CooldownStorage.set('auth_resend_otp', 'otp@example.com', 45);
    const verifyOtpHtml = renderToStaticMarkup(
      React.createElement(AuthScreen, {
        onSuccess: () => {},
        lang: 'ar',
        initialMode: 'VERIFY_OTP',
      })
    );
    expect(verifyOtpHtml).toContain('لم يصلك رمز التحقق؟');
    expect(verifyOtpHtml).toContain('إعادة إرسال الرمز');
    expect(verifyOtpHtml).not.toContain('إعادة الإرسال متاحة بعد');
    expect(verifyOtpHtml).not.toContain('إعادة الإرسال بعد');
    const countdownMatches = verifyOtpHtml.match(/\(\d{2}:\d{2}\)/g) || [];
    expect(countdownMatches.length).toBeLessThanOrEqual(1);

    // AccountSecurityView rendered check with active email_verify cooldown shows disabled Resend Code (00:45) beside prompt
    CooldownStorage.set('email_verify_usr_sec', 45);
    const secHtmlAr = renderToStaticMarkup(
      React.createElement(AccountSecurityView, {
        authUser: { id: 'usr_sec', username: 'secuser', email: 'sec@example.com', name: 'Sec User', emailVerified: false } as any,
        accounts: [{ id: 'usr_sec', name: 'Sec User', username: 'secuser', currency: 'USD', mode: 'ONLINE', avatarColor: 'bg-blue-600' }],
        activeAccount: { id: 'usr_sec', name: 'Sec User', username: 'secuser', currency: 'USD', mode: 'ONLINE', avatarColor: 'bg-blue-600' },
        onUpdateAccount: () => {},
        onSwitchAccount: () => {},
        onDeleteAccount: async () => ({ success: true }),
        security: { isEnabled: false, method: 'pin', pinCode: '', patternPath: [], biometricsEnabled: false, hideBalances: false },
        onSaveSecurity: () => {},
        onLogout: () => {},
        contacts: [],
        transactions: [],
        walletCash: 0,
        onShowToast: () => {},
        lang: 'ar',
        autoOpenVerifyEmail: true,
        initialSection: 'PROFILE',
      })
    );
    expect(secHtmlAr).toContain('لم يصلك رمز التحقق؟');
    expect(secHtmlAr).toContain('إعادة إرسال الرمز (00:45)');
    expect(secHtmlAr).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*إعادة إرسال الرمز \(00:45\)/);
    expect((secHtmlAr.match(/\(\d{2}:\d{2}\)/g) || []).length).toBe(1);

    const secHtmlEn = renderToStaticMarkup(
      React.createElement(AccountSecurityView, {
        authUser: { id: 'usr_sec', username: 'secuser', email: 'sec@example.com', name: 'Sec User', emailVerified: false } as any,
        accounts: [{ id: 'usr_sec', name: 'Sec User', username: 'secuser', currency: 'USD', mode: 'ONLINE', avatarColor: 'bg-blue-600' }],
        activeAccount: { id: 'usr_sec', name: 'Sec User', username: 'secuser', currency: 'USD', mode: 'ONLINE', avatarColor: 'bg-blue-600' },
        onUpdateAccount: () => {},
        onSwitchAccount: () => {},
        onDeleteAccount: async () => ({ success: true }),
        security: { isEnabled: false, method: 'pin', pinCode: '', patternPath: [], biometricsEnabled: false, hideBalances: false },
        onSaveSecurity: () => {},
        onLogout: () => {},
        contacts: [],
        transactions: [],
        walletCash: 0,
        onShowToast: () => {},
        lang: 'en',
        autoOpenVerifyEmail: true,
        initialSection: 'PROFILE',
      })
    );
    expect(secHtmlEn).toContain('receive the code?');
    expect(secHtmlEn).toContain('Resend Code (00:45)');
    expect((secHtmlEn.match(/\(\d{2}:\d{2}\)/g) || []).length).toBe(1);
  });

  it('Bug 4: Account deletion prevents zombie login/restored transactions across Cloudflare/worker cache & keeps availability/registration synced', async () => {
    const ts = Date.now();
    const sameUsername = `zb_${ts}`;
    const sameEmail = `zomb.user.${ts}@example.com`;
    const otherUsername = `kp_${ts}`;
    const otherEmail = `keep.user.${ts}@example.com`;
    const pass = 'Pass123!@#';

    // Keep a second active user to guarantee deleting 1 user does NOT clear availability of other users
    const kept = await registerVerifiedUser(otherUsername, otherEmail, pass, 'Kept User');
    const oldAcc = await registerVerifiedUser(sameUsername, sameEmail, pass, 'Zombie Test User');

    // Seed wallet cash + transaction in old account's ledger
    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${oldAcc.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: oldAcc.user.id,
        accountId: oldAcc.user.id,
        username: oldAcc.user.username,
        mode: 'ONLINE',
        walletCash: 750,
        contacts: [
          {
            id: `c-local-${ts}`,
            name: 'Local Peer',
            isOnlineLocal: true,
            createdAt: new Date().toISOString(),
            netBalanceUSD: 250,
            totalGivenUSD: 250,
            totalPaidUSD: 0,
          },
        ],
        transactions: [
          {
            id: `tx_old_zombie_${ts}`,
            contactId: `c-local-${ts}`,
            contactName: 'Local Peer',
            signedAmount: -250,
            originalAmount: 250,
            remainingAmount: 0,
            settled: true,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            status: 'CONFIRMED',
            isDirectDebt: true,
            mode: 'ONLINE',
          },
        ],
      });
    expect(backupRes.status).toBe(200);

    // Send & verify account deletion OTP, then delete account
    const delOtpRes = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${oldAcc.token}`)
      .set('x-fairshare-test', 'true')
      .set('x-bypass-cooldown', 'true')
      .send({ userId: oldAcc.user.id, email: oldAcc.user.email, username: oldAcc.user.username, password: pass });
    expect(delOtpRes.status).toBe(200);
    expect(delOtpRes.body.code).toBeTruthy();

    const delRes = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${oldAcc.token}`)
      .send({
        userId: oldAcc.user.id,
        email: oldAcc.user.email,
        username: oldAcc.user.username,
        password: pass,
        otp: delOtpRes.body.code,
        secureDelete: true,
        confirmedByUser: true,
      });
    expect(delRes.status).toBe(200);
    expect(delRes.body.accountDeleted).toBe(true);

    // 1. Deleted account's availability is immediately free, while OTHER existing account remains taken!
    const availDeleted = await request(app)
      .post('/api/auth/check-availability')
      .send({ username: sameUsername, email: sameEmail });
    expect(availDeleted.status).toBe(200);
    expect(availDeleted.body.usernameTaken).toBe(false);
    expect(availDeleted.body.emailTaken).toBe(false);

    const availOther = await request(app)
      .post('/api/auth/check-availability')
      .send({ username: otherUsername, email: otherEmail });
    expect(availOther.status).toBe(200);
    expect(availOther.body.usernameTaken).toBe(true);
    expect(availOther.body.emailTaken).toBe(true);

    // 2. Old session & old credentials are rejected (401)
    const oldSessionRes = await request(app)
      .get('/api/auth/session')
      .set('Authorization', `Bearer ${oldAcc.token}`);
    expect(oldSessionRes.status).toBe(401);

    const oldLoginRes = await request(app)
      .post('/api/auth/login')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: sameUsername, password: pass });
    expect(oldLoginRes.status).toBe(401);

    // 3. Simulate multi-worker Cloudflare KV scenario where Worker B still had stale local files on disk
    const prevEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CF_API_TOKEN: process.env.CF_API_TOKEN,
      CF_ACCOUNT_ID: process.env.CF_ACCOUNT_ID,
      CF_KV_NAMESPACE_ID: process.env.CF_KV_NAMESPACE_ID,
    };
    const origFetch = global.fetch;
    const kvStore = new Map<string, string>();
    const seedZombieKvAndDisk = () => {
      kvStore.set(`fairshare_revoked_user:${encodeURIComponent(String(oldAcc.user.id).toLowerCase())}`, JSON.stringify({ revokedAt: Date.now() }));
      kvStore.set(`fairshare_user:${encodeURIComponent(String(kept.user.id).toLowerCase())}`, JSON.stringify(kept.user));
      kvStore.set(`fairshare_user_idx_name:${encodeURIComponent(otherUsername)}`, String(kept.user.id).toLowerCase());
      kvStore.set(`fairshare_user:${encodeURIComponent(String(oldAcc.user.id).toLowerCase())}`, JSON.stringify({ ...oldAcc.user, walletCash: 750 }));
      kvStore.set(`fairshare_user_idx_name:${encodeURIComponent(sameUsername)}`, String(oldAcc.user.id).toLowerCase());
      kvStore.set(`fairshare_user_idx_email:${encodeURIComponent(sameEmail)}`, String(oldAcc.user.id).toLowerCase());
      kvStore.set('fairshare_users', JSON.stringify([{ ...oldAcc.user, walletCash: 750 }, kept.user]));
      kvStore.set('fairshare_ledgers', JSON.stringify({
        [`${oldAcc.user.id}_${oldAcc.user.id}_ONLINE`]: {
          userId: oldAcc.user.id,
          username: sameUsername,
          walletCash: 750,
          contacts: [],
          transactions: [{ id: `tx_old_zombie_${ts}`, signedAmount: -250 }],
        },
      }));
    };
    seedZombieKvAndDisk();

    // Plant stale zombie user & ledger on disk as if an un-synced Vercel instance had cached them
    const staleUserFile = path.join(USERS_SPLIT_DIR, `${encodeURIComponent(String(oldAcc.user.id).toLowerCase())}.json`);
    const staleLedgerKey = `${oldAcc.user.id}_${oldAcc.user.id}_ONLINE`;
    const staleLedgerFile = path.join(LEDGERS_SPLIT_DIR, `${encodeURIComponent(staleLedgerKey)}.json`);
    fs.writeFileSync(staleUserFile, JSON.stringify({ ...oldAcc.user, walletCash: 750 }), 'utf-8');
    fs.writeFileSync(staleLedgerFile, JSON.stringify({ userId: oldAcc.user.id, username: sameUsername, walletCash: 750, contacts: [], transactions: [{ id: `tx_old_zombie_${ts}`, signedAmount: -250 }] }), 'utf-8');

    try {
      process.env.TEST_CLOUDFLARE = 'true';
      process.env.CF_API_TOKEN = 'cf_tok';
      process.env.CF_ACCOUNT_ID = 'cf_acc';
      process.env.CF_KV_NAMESPACE_ID = 'cf_kv';

      global.fetch = jest.fn(async (input: any, init?: any) => {
        const url = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        const keyPart = decodeURIComponent(url.split('/values/')[1]?.split('?')[0] || '');
        if (method === 'PUT') {
          kvStore.set(keyPart, String(init?.body || ''));
          return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
        }
        if (method === 'GET') {
          if (!kvStore.has(keyPart)) return { ok: false, status: 404, text: async () => '' } as any;
          return { ok: true, status: 200, text: async () => kvStore.get(keyPart)! } as any;
        }
        if (method === 'DELETE') {
          kvStore.delete(keyPart);
          return { ok: true, status: 200 } as any;
        }
        return { ok: false, status: 400 } as any;
      }) as any;

      const cfAvail = await request(app)
        .post('/api/auth/check-availability')
        .send({ username: sameUsername, email: sameEmail });
      expect(cfAvail.status).toBe(200);
      expect(cfAvail.body.usernameTaken).toBe(false);
      expect(cfAvail.body.emailTaken).toBe(false);

      const cfZombieLogin = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: sameUsername, password: pass });
      expect(cfZombieLogin.status).toBe(401);

      // Re-seed zombie KV & disk right before register-init to simulate a fresh stale worker handling signup directly
      seedZombieKvAndDisk();
      fs.writeFileSync(staleUserFile, JSON.stringify({ ...oldAcc.user, walletCash: 750 }), 'utf-8');

      // Re-register-init with the SAME username & email in presence of stale revoked disk/KV zombie MUST succeed (never 409!)
      const cfReReg = await request(app)
        .post('/api/auth/register-init')
        .set('x-fairshare-test', 'true')
        .send({ username: sameUsername, email: sameEmail, password: 'NewPass123!@#', name: 'Fresh User' });
      expect(cfReReg.status).toBe(201);
      expect(cfReReg.body.user?.id).toBeTruthy();
      expect(cfReReg.body.user.id).not.toBe(oldAcc.user.id);

      const cfOtpRes = await request(app)
        .post('/api/auth/send-verify-email-otp')
        .set('Authorization', `Bearer ${cfReReg.body.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: cfReReg.body.user.id, email: sameEmail, username: sameUsername });
      expect(cfOtpRes.status).toBe(200);

      const cfConfirmRes = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${cfReReg.body.token}`)
        .send({ userId: cfReReg.body.user.id, email: sameEmail, otp: cfOtpRes.body.code });
      expect(cfConfirmRes.status).toBe(200);

      const cfNewLogin = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: sameUsername, password: 'NewPass123!@#' });
      expect(cfNewLogin.status).toBe(200);
      expect(cfNewLogin.body.user.id).toBe(cfReReg.body.user.id);

      const cfFreshRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${cfNewLogin.body.token}`)
        .send({ userId: cfNewLogin.body.user.id, accountId: cfNewLogin.body.user.id, mode: 'ONLINE' });
      expect(cfFreshRestore.status).toBe(200);
      expect(cfFreshRestore.body.transactions || []).toHaveLength(0);
      expect(Number(cfFreshRestore.body.walletCash || 0)).toBe(0);
    } finally {
      global.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      try { if (fs.existsSync(staleUserFile)) fs.unlinkSync(staleUserFile); } catch {}
      try { if (fs.existsSync(staleLedgerFile)) fs.unlinkSync(staleLedgerFile); } catch {}
    }

    // 4. Local-worker re-registration & login with old password still rejected (new account has NewPass123!@#)
    const staleOldPassAttempt = await request(app)
      .post('/api/auth/login')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: sameUsername, password: pass });
    expect(staleOldPassAttempt.status).toBe(401);
  });

  it('Bug 5 & Bug 6: Outgoing pending uses Hourglass + Edit/Cancel only, cancellation uses "إلغاء", "مرفوضة من الطرف الآخر" removed, and Notification header shows only "الإشعارات"', async () => {
    const nowIso = new Date().toISOString();
    const futureDue = new Date(Date.now() + 86400000 * 3).toISOString().split('T')[0];

    const outgoingPendingTx: Transaction = {
      id: 'tx_out_pend_1',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      senderUserId: 'usr_alice',
      targetUsername: 'bob',
      targetUserId: 'usr_bob',
      signedAmount: -150,
      originalAmount: 150,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: nowIso,
      dueDate: futureDue,
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
    };

    // Edge case: even if activeAccount.name happens to match targetUsername ('bob'), sender MUST still be OUTGOING_PENDING!
    const outBannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [outgoingPendingTx],
        contacts: [],
        authUser: { id: 'usr_alice', username: 'alice', name: 'bob' } as any,
        activeAccount: { id: 'usr_alice', username: 'alice', name: 'bob' },
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onStartEditPending: () => {},
        onCancelPendingTransaction: () => {},
      })
    );
    expect(outBannerHtml).toContain('animate-hourglass-flip');
    expect(outBannerHtml).not.toContain('animate-bell-shake');
    expect(outBannerHtml).toContain('تعديل');
    expect(outBannerHtml).toContain('إلغاء الطلب');
    expect(outBannerHtml).not.toContain('إلغاء وسحب الطلب');
    expect(outBannerHtml).not.toContain('قبول');
    expect(outBannerHtml).not.toContain('رفض');
    expect(outBannerHtml).not.toContain('مفاوضة');

    // Incoming pending on Bob's side STILL renders Bell + Accept / Negotiate / Reject
    const inBannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [outgoingPendingTx],
        contacts: [],
        authUser: { id: 'usr_bob', username: 'bob', name: 'Bob' } as any,
        activeAccount: { id: 'usr_bob', username: 'bob', name: 'Bob' },
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onOpenNegotiateModal: () => {},
      })
    );
    expect(inBannerHtml).toContain('animate-bell-shake');
    expect(inBannerHtml).toContain('قبول');
    expect(inBannerHtml).toContain('رفض');
    expect(inBannerHtml).toContain('مفاوضة');

    // UnifiedExpensesAndGroups: Hourglass badge on pending, zero 'مرفوضة من الطرف الآخر', and cancelled logs use 'ملغاة'
    const rejByPeerTx: Transaction = {
      ...outgoingPendingTx,
      id: 'tx_rej_peer_1',
      status: 'REJECTED',
      rejectedBy: 'bob',
      confirmedBy: 'bob',
      rejectionReason: 'مرفوضة من الطرف الآخر',
      extensionHistory: [
        {
          extendedBy: 'alice',
          previousDueDate: futureDue,
          newDueDate: futureDue,
          extendedAt: nowIso,
          reason: '[ملغى] تم سحب وإلغاء طلب التمديد بواسطة مقدمه',
          status: 'CANCELLED',
        },
      ],
      amountModificationHistory: [
        {
          previousAmount: 150,
          newAmount: 200,
          previousCurrency: 'USD',
          newCurrency: 'USD',
          modifiedBy: 'alice',
          requestedBy: 'alice',
          modifiedAt: nowIso,
          reason: 'تم سحب وإلغاء طلب التعديل من المرسل',
          status: 'REJECTED',
        },
      ],
    };

    const pendingFeedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [
          outgoingPendingTx,
          {
            ...outgoingPendingTx,
            id: 'tx_out_ext_1',
            status: 'CONFIRMED',
            pendingExtension: {
              requestedBy: 'alice',
              requestedByRole: 'DEBTOR',
              newDueDate: futureDue,
              status: 'PENDING',
              requestedAt: nowIso,
            },
          },
        ],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        onEditPendingTransaction: () => {},
        onCancelExtension: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: outgoingPendingTx.id,
      })
    );
    expect(pendingFeedHtml).toContain('animate-hourglass-flip');
    expect(pendingFeedHtml).toContain('تعديل');
    expect(pendingFeedHtml).toContain('إلغاء الطلب');
    expect(pendingFeedHtml).not.toContain('إلغاء وسحب الطلب');
    expect(pendingFeedHtml).not.toContain('قبول');
    expect(pendingFeedHtml).not.toContain('مفاوضة');

    const feedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejByPeerTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejByPeerTx.id,
      })
    );
    expect(feedHtml).not.toContain('مرفوضة من الطرف الآخر');
    expect(feedHtml).toContain('ملغاة');
    expect(feedHtml).not.toContain('التمديد مرفوضة');

    // ArchiveView: zero 'مرفوضة من الطرف الآخر' and cancelled history shows 'ملغاة'
    const archContact: Contact = {
      id: 'c-online-friend-bob',
      userId: 'usr_bob',
      name: '@bob',
      username: 'bob',
      isOnline: true,
      isFriend: true,
      isArchived: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const archiveHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archContact],
        transactions: [{ ...rejByPeerTx, isArchived: true }],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'alice',
        onRestoreContact: () => {},
        initialExpandedGroupKey: archContact.id,
        initialExpandedTxId: rejByPeerTx.id,
      })
    );
    expect(archiveHtml).not.toContain('مرفوضة من الطرف الآخر');
    expect(archiveHtml).toContain('ملغاة');

    // NotificationCenterModal: Bug 6 simplified header + Bug 5 cancellation wording
    const notifs: AppNotification[] = [
      {
        id: 'n_canc_1',
        type: 'TRANSACTION_REJECTED',
        title: 'تم إلغاء المعاملة المعلقة',
        message: 'قام @alice بإلغاء المعاملة (150 USD).',
        createdAt: nowIso,
        read: false,
        transactionId: 'tx_out_pend_1',
        meta: {
          amount: 150,
          currency: 'USD',
          counterUsername: 'alice',
          requestKind: 'DEBT',
          isCancellation: true,
        },
      },
      {
        id: 'n_mod_canc_1',
        type: 'DEBT_MODIFICATION_REJECTED',
        title: 'إلغاء طلب التعديل',
        message: 'قام @alice بسحب وإلغاء طلب التعديل.',
        createdAt: nowIso,
        read: false,
        transactionId: 'tx_out_pend_1',
        meta: {
          amount: 200,
          currency: 'USD',
          counterUsername: 'alice',
          requestKind: 'MODIFICATION',
          isCancellation: true,
        },
      },
      {
        id: 'n_ext_canc_1',
        type: 'DEBT_EXTENSION_REJECTED',
        title: 'تم إلغاء طلب التمديد',
        message: 'قام @alice بسحب وإلغاء طلب تمديد المهلة.',
        createdAt: nowIso,
        read: false,
        transactionId: 'tx_out_pend_1',
        meta: {
          amount: 150,
          currency: 'USD',
          counterUsername: 'alice',
          requestKind: 'EXTENSION',
          isCancellation: true,
        },
      },
    ];

    const notifArHtml = renderToStaticMarkup(
      React.createElement(NotificationCenterModal, {
        isOpen: true,
        onClose: () => {},
        notifications: notifs,
        onRefreshNotifications: () => {},
        lang: 'ar',
      })
    );
    expect(notifArHtml).toContain('الإشعارات');
    expect(notifArHtml).not.toContain('مركز الإشعارات والتنبيهات');
    expect(notifArHtml).not.toContain('جديد');
    expect(notifArHtml).not.toContain('متابعة مواعيد الديون، التمديد، وأمان الحساب وتسجيل الدخول');
    expect(notifArHtml).toContain('تم إلغاء المعاملة');
    expect(notifArHtml).toContain('تم إلغاء طلب التمديد');
    expect(notifArHtml).toContain('تم إلغاء طلب التعديل');
    expect(notifArHtml).not.toContain('تم رفض المعاملة');
    expect(notifArHtml).not.toContain('تم رفض طلب تمديد');
    expect(notifArHtml).not.toContain('رفض طلب تعديل');

    const notifEnHtml = renderToStaticMarkup(
      React.createElement(NotificationCenterModal, {
        isOpen: true,
        onClose: () => {},
        notifications: notifs,
        onRefreshNotifications: () => {},
        lang: 'en',
      })
    );
    expect(notifEnHtml).toContain('Notifications');
    expect(notifEnHtml).not.toContain('Notifications & Alerts Center');
    expect(notifEnHtml).not.toContain('new');
    expect(notifEnHtml).not.toContain('Track debt deadlines');

    // End-to-end backend respond-online CANCEL -> sets meta.isCancellation: true on notification
    const ts = Date.now();
    const sUser = await registerVerifiedUser(`canc_s_${ts}`, `canc.s.${ts}@example.com`, 'Pass123!@#', 'Sender Canc');
    const rUser = await registerVerifiedUser(`canc_r_${ts}`, `canc.r.${ts}@example.com`, 'Pass123!@#', 'Recip Canc');
    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${sUser.token}`)
      .send({ senderUsername: sUser.user.username, targetUsername: rUser.user.username });
    await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${rUser.token}`)
      .send({ requestId: fr.body.request.id, username: rUser.user.username, action: 'ACCEPT' });

    const createdTxId = `tx_canc_notif_${ts}`;
    const createTx = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sUser.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: sUser.user.id,
        senderUsername: sUser.user.username,
        senderName: sUser.user.name,
        targetUsername: rUser.user.username,
        transaction: {
          id: createdTxId,
          contactName: `@${rUser.user.username}`,
          senderUsername: sUser.user.username,
          targetUsername: rUser.user.username,
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: nowIso,
          dueDate: futureDue,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          note: 'Cancel Notif Test',
        },
      });
    expect(createTx.status).toBe(200);

    const cancelResp = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${sUser.token}`)
      .send({
        responderUsername: sUser.user.username,
        senderUsername: sUser.user.username,
        actionType: 'CANCEL',
        transactionId: createdTxId,
      });
    expect(cancelResp.status).toBe(200);

    // Sender MUST retain cancelled request as REJECTED (canceledBy = sender) until explicitly deleted via delete-direct
    const senderAfterCancel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${sUser.token}`)
      .send({ userId: sUser.user.id, accountId: sUser.user.id, mode: 'ONLINE' });
    expect(senderAfterCancel.status).toBe(200);
    const senderCancCopy = (senderAfterCancel.body.transactions || []).find((t: any) => t.id === createdTxId);
    expect(senderCancCopy).toBeTruthy();
    expect(senderCancCopy.status).toBe('REJECTED');
    expect(senderCancCopy.canceledBy).toBe(sUser.user.username);

    // Explicit delete by sender removes ONLY sender copy; recipient STILL retains their mirror until recipient deletes it
    const senderDelResp = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${sUser.token}`)
      .send({ userId: sUser.user.id, accountId: sUser.user.id, username: sUser.user.username, transactionId: createdTxId, mode: 'ONLINE' });
    expect(senderDelResp.status).toBe(200);
    const senderAfterDel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${sUser.token}`)
      .send({ userId: sUser.user.id, accountId: sUser.user.id, mode: 'ONLINE' });
    expect((senderAfterDel.body.transactions || []).some((t: any) => t.id === createdTxId)).toBe(false);

    const recAfterSenderDel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${rUser.token}`)
      .send({ userId: rUser.user.id, accountId: rUser.user.id, mode: 'ONLINE' });
    const recCancCopy = (recAfterSenderDel.body.transactions || []).find((t: any) => t.originalTxId === createdTxId || t.id === createdTxId);
    expect(recCancCopy).toBeTruthy();
    expect(recCancCopy.status).toBe('REJECTED');
    expect(recCancCopy.canceledBy).toBe(sUser.user.username);

    const notifFetch = await request(app)
      .get(`/api/notifications?username=${encodeURIComponent(rUser.user.username)}`)
      .set('Authorization', `Bearer ${rUser.token}`);
    expect(notifFetch.status).toBe(200);
    const cancelNotif = (notifFetch.body.notifications || []).find(
      (n: any) => n.transactionId === createdTxId && n.type === 'TRANSACTION_REJECTED'
    );
    expect(cancelNotif).toBeTruthy();
    expect(cancelNotif.meta?.isCancellation).toBe(true);
    expect(cancelNotif.title).toContain('إلغاء');

    // End-to-end backend respond-online REJECT without reason NEVER emits 'مرفوضة من الطرف الآخر'
    const rejTxId = `tx_rej_noreason_${ts}`;
    const createRejTx = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sUser.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: sUser.user.id,
        senderUsername: sUser.user.username,
        senderName: sUser.user.name,
        targetUsername: rUser.user.username,
        transaction: {
          id: rejTxId,
          contactName: `@${rUser.user.username}`,
          senderUsername: sUser.user.username,
          targetUsername: rUser.user.username,
          signedAmount: 25,
          originalAmount: 25,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: nowIso,
          dueDate: futureDue,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          note: 'Reject No Reason Test',
        },
      });
    expect(createRejTx.status).toBe(200);

    const rejectResp = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${rUser.token}`)
      .send({
        responderUsername: rUser.user.username,
        senderUsername: sUser.user.username,
        actionType: 'REJECT',
        transactionId: rejTxId,
      });
    expect(rejectResp.status).toBe(200);
    expect(rejectResp.body.transaction?.rejectionReason).not.toBe('مرفوضة من الطرف الآخر');

    // Source invariant: App.tsx polling explicitly handles extensionHistory latest.status === 'CANCELLED' before falling back to DEBT_EXTENDED
    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf-8');
    expect(appSrc).toContain("latest.status === 'CANCELLED'");
  });

  it('Session rotation on password change invalidates old device token without purging active user or current device session', async () => {
    const ts = Date.now();
    const devUser = {
      username: `rot_${ts}`,
      email: `rot.${ts}@example.com`,
      password: 'S3cur3!V@lid88#Pass',
      name: 'Multi Device User',
    };
    const regDevRes = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .set('x-device-id', 'device_other')
      .send(devUser);
    expect(regDevRes.status).toBe(201);
    const otherDevToken = regDevRes.body?.token;
    expect(otherDevToken).toBeTruthy();

    const changeDevPass = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${otherDevToken}`)
      .set('x-fairshare-test', 'true')
      .set('x-device-id', 'device_current')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: regDevRes.body?.user?.id,
        oldPassword: devUser.password,
        newPassword: 'Upd@ted#P@ssw0rd!2026',
        confirmPassword: 'Upd@ted#P@ssw0rd!2026',
        username: devUser.username,
      });
    expect(changeDevPass.status).toBe(200);
    const currentDevToken = changeDevPass.body?.token;
    expect(currentDevToken).toBeTruthy();

    // Old device token is revoked (401, sessionRevoked: true) WITHOUT falsely purging the account
    const valOtherRes = await request(app)
      .post('/api/auth/validate-session')
      .set('x-fairshare-test', 'true')
      .set('x-device-id', 'device_other')
      .send({ token: otherDevToken });
    expect(valOtherRes.status).toBe(401);
    expect(valOtherRes.body?.sessionRevoked).toBe(true);
    expect(valOtherRes.body?.accountDeleted).toBeUndefined();

    // Current device session MUST remain valid and active (200)
    const valCurrentRes = await request(app)
      .post('/api/auth/validate-session')
      .set('x-fairshare-test', 'true')
      .set('x-device-id', 'device_current')
      .send({ token: currentDevToken });
    expect(valCurrentRes.status).toBe(200);
    expect(valCurrentRes.body?.valid).toBe(true);
  });
});
