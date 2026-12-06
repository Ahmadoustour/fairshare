import fs from 'fs';
import path from 'path';
import express from 'express';
import request from 'supertest';
import { jest } from '@jest/globals';
import {
  app,
  DATA_DIR,
  securityVerifyAttemptStore,
  isUserRecordSubAccountServer,
  doesLedgerKeyBelongToKeys,
  isSubAccountLedgerEntryServer,
} from '../api/index.ts';
import { hashLockSecret, verifyLockSecret } from '../src/utils/biometrics.ts';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-RemFull'): Promise<{ token: string; svg: string; challengeId: string }> {
  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const prompt = String(ch.body.prompt || '2 + 3');
  const [a, b] = prompt.split('+').map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await request(app)
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return { token: vr.body.token, svg: String(ch.body.challengeSvg || ''), challengeId: String(ch.body.challengeId) };
}

async function createVerifiedUser(prefix: string, seed: number, phone?: string) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const bot = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-RemFull')
    .send({
      name: `Name ${username}`,
      username,
      email,
      password,
      ...(phone ? { phone } : {}),
      botToken: bot.token,
    });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await request(app)
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
  expect(otpReq.body?.code).toBeTruthy();
  const ver = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id, otp: otpReq.body.code });
  expect(ver.status).toBe(200);
  return { user, token, email, password, username };
}

async function makeFriends(
  a: { user: { id: string }; token: string; username: string },
  b: { user: { id: string }; token: string; username: string }
) {
  const fr = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ senderUserId: a.user.id, senderUsername: a.username, targetUsername: b.username });
  expect([200, 201]).toContain(fr.status);
  const frId = fr.body.request?.id || fr.body.id;
  const resp = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({ requestId: frId, action: 'ACCEPT', username: b.username });
  expect(resp.status).toBe(200);
}

describe('Comprehensive 10-Point Security Remediation Verification', () => {
  const baseSeed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset');
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset');
  });

  it('[1] isolates sub-account create-online, edit-pending, and friend ledgers from primary walletCash and primary ledgers', async () => {
    const owner = await createVerifiedUser('rem_own', baseSeed + 1);
    const peer = await createVerifiedUser('rem_peer', baseSeed + 2);

    // Seed primary walletCash = 900 USD
    const seedPrim = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.user.id, walletCash: 900, currency: 'USD' });
    expect(seedPrim.status).toBe(200);

    // Create sub-account via sync/accounts
    const subUname = `rem_sub_${baseSeed}`;
    const subEmail = `rem_sub_${baseSeed}@example.com`;
    const syncSub = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `acc_sub_rem_${baseSeed}`,
            name: 'Sub Account',
            username: subUname,
            email: subEmail,
            password: 'SubStr0ng!Password123',
            mode: 'ONLINE',
          },
        ],
      });
    expect(syncSub.status).toBe(200);
    const createdSub = (syncSub.body.accounts || []).find((a: any) => a.username === subUname);
    expect(createdSub).toBeTruthy();

    // Verify sub-account user record is recognized as a sub-account upon login
    const subLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: subUname, password: 'SubStr0ng!Password123' });
    expect(subLogin.status).toBe(200);
    expect(isUserRecordSubAccountServer(subLogin.body.user)).toBe(true);

    // Verify sub-account email before friend request
    const subToken = subLogin.body.token as string;
    const subOtpReq = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${subToken}`)
      .send({ email: subEmail, userId: createdSub.id });
    expect(subOtpReq.status).toBe(200);
    expect(subOtpReq.body?.code).toBeTruthy();
    const subVer = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${subToken}`)
      .send({ email: subEmail, userId: createdSub.id, otp: subOtpReq.body.code });
    expect(subVer.status).toBe(200);

    // Seed sub-account walletCash = 300 USD
    const seedSubRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: createdSub.id, walletCash: 300, currency: 'USD' });
    expect(seedSubRes.status).toBe(200);

    // Owner sends friend request on sub-account's behalf
    const subFr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ senderUserId: createdSub.id, senderUsername: subUname, targetUsername: peer.username });
    expect([200, 201]).toContain(subFr.status);
    const frId = subFr.body.request?.id || subFr.body.id;
    const accFr = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({ requestId: frId, action: 'ACCEPT', username: peer.username });
    expect(accFr.status).toBe(200);

    // Create undated prepaid online loan from sub-account (80 USD) using owner auth token
    const subTxId = `tx_sub_prepaid_${baseSeed}`;
    const crSubTx = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUserId: createdSub.id,
        senderUsername: subUname,
        accountId: createdSub.id,
        targetUsername: peer.username,
        transaction: {
          id: subTxId,
          contactName: peer.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -80,
          originalAmount: 80,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          isRequestCashflow: true,
        },
      });
    expect(crSubTx.status).toBe(200);

    // Edit pending prepaid loan from 80 -> 120 as sub-account
    const edSubTx = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        transactionId: subTxId,
        senderUsername: subUname,
        newAmount: 120,
        newCurrency: 'USD',
      });
    expect(edSubTx.status).toBe(200);

    // Verify primary owner walletCash stayed strictly 900 USD (NOT contaminated by sub's 300->220->180!)
    const restPrim = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(restPrim.status).toBe(200);
    expect(restPrim.body.walletCash).toBe(900);
  });

  it('[1b] isolates sub-account _ONLINE ledgers when primary accepts or auto-accepts friend requests', async () => {
    const owner = await createVerifiedUser('rem_fr_own', baseSeed + 20);
    const peerA = await createVerifiedUser('rem_fr_pa', baseSeed + 21);
    const peerB = await createVerifiedUser('rem_fr_pb', baseSeed + 22);

    const subUname = `rem_fr_sub_${baseSeed}`;
    const regSub = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `acc_sub_fr_${baseSeed}`,
            name: 'Sub Fr Iso',
            username: subUname,
            mode: 'ONLINE',
          },
        ],
      });
    expect(regSub.status).toBe(200);
    const subId = String((regSub.body.accounts || []).find((a: any) => a.username === subUname)?.id || '');
    expect(subId).toBeTruthy();

    // Initialize sub-account's _ONLINE ledger explicitly
    const initSubBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: subId,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        contacts: [],
        transactions: [],
      });
    expect(initSubBkp.status).toBe(200);

    // 1. Standard friends/respond ACCEPT between primary owner and peerA
    await makeFriends(owner, peerA);

    // 2. Mutual reverse auto-accept via friends/send-request between peerB and primary owner
    const frB = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${peerB.token}`)
      .send({ senderUserId: peerB.user.id, senderUsername: peerB.username, targetUsername: owner.username });
    expect([200, 201]).toContain(frB.status);
    const frRev = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ senderUserId: owner.user.id, senderUsername: owner.username, targetUsername: peerB.username });
    expect(frRev.status).toBe(200);
    expect(frRev.body.autoAccepted).toBe(true);

    // Sub-account ledger must NOT receive primary's friend cards (peerA or peerB)
    const subRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: subId, mode: 'ONLINE' });
    expect(subRestore.status).toBe(200);
    const subContacts = subRestore.body.contacts || [];
    expect(subContacts.some((c: any) => c.username === peerA.username || c.username === peerB.username)).toBe(false);

    // Primary ledger DOES contain peerA and peerB
    const primRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primRestore.status).toBe(200);
    const primContacts = primRestore.body.contacts || [];
    expect(primContacts.some((c: any) => c.username === peerA.username)).toBe(true);
    expect(primContacts.some((c: any) => c.username === peerB.username)).toBe(true);
  });

  it('[2] send-reset-otp preserves parentUserId/isSubAccount when hydrating sub-accounts', async () => {
    const owner = await createVerifiedUser('rem_rst_own', baseSeed + 3);
    const subUname = `rem_rst_sub_${baseSeed}`;
    const subEmail = `rem_rst_sub_${baseSeed}@example.com`;

    const subSyncRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `acc_sub_rst_${baseSeed}`,
            name: 'Sub Reset',
            username: subUname,
            email: subEmail,
            password: 'SubStr0ng!Password123',
            mode: 'ONLINE',
          },
        ],
      });
    expect(subSyncRes.status).toBe(200);

    const rstReq = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email: subEmail, username: subUname });
    expect(rstReq.status).toBe(200);

    // Verify sub-account still cannot escalate onto primary step-up actions after send-reset-otp
    const subLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: subUname, password: 'SubStr0ng!Password123' });
    expect(subLogin.status).toBe(200);
    expect(isUserRecordSubAccountServer(subLogin.body.user)).toBe(true);
  });

  it('[3] rejects non-finite Infinity/NaN amounts and exchangeRates across settlement routes', async () => {
    const cred = await createVerifiedUser('rem_inf_c', baseSeed + 4);
    const debt = await createVerifiedUser('rem_inf_d', baseSeed + 5);
    await makeFriends(cred, debt);

    const seedCred3 = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 500, currency: 'USD' });
    expect(seedCred3.status).toBe(200);
    const seedDeb3 = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ userId: debt.user.id, walletCash: 500, currency: 'USD' });
    expect(seedDeb3.status).toBe(200);

    const txId = `tx_inf_${baseSeed}`;
    const cr = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: debt.username,
        transaction: {
          id: txId,
          contactName: debt.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(cr.status).toBe(200);
    const confInf = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ actionType: 'CONFIRM', transactionId: txId, senderUsername: cred.username, responderUsername: debt.username });
    expect(confInf.status).toBe(200);

    const prInf = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ debtTransactionId: txId, paymentAmount: 'Infinity', actorUsername: cred.username });
    expect(prInf.status).toBe(400);

    const smInf = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ payerUsername: debt.username, recipientUsername: cred.username, paymentAmount: 'Infinity', debtTransactionIds: [txId] });
    expect(smInf.status).toBe(400);

    const triInf = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ debtTransactionId: txId, debtCurrency: 'USD', settlementCurrency: 'USD', accountLedgerCurrency: 'USD', paymentAmountInB: 'Infinity' });
    expect(triInf.status).toBe(400);

    const triBadRate = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'USD',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 10,
        exchangeRates: { rateAtoB: 'Infinity' },
      });
    expect(triBadRate.status).toBe(400);
  });

  it('[4] requires currentPassword and persistent throttling on /api/auth/2fa/setup', async () => {
    const u = await createVerifiedUser('rem_2fa', baseSeed + 6);

    const noPwd = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(noPwd.status).toBe(401);
    expect(noPwd.body.requiresPassword).toBe(true);

    for (let i = 0; i < 4; i++) {
      const badPwd = await request(app)
        .post('/api/auth/2fa/setup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: u.user.id, password: `Wrong!Pass${i}` });
      expect(badPwd.status).toBe(401);
    }

    // Clear in-memory map to verify persistent quota store catches 6th attempt
    securityVerifyAttemptStore.clear();
    const locked = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password });
    expect(locked.status).toBe(429);
    expect(locked.body.rateLimitExceeded).toBe(true);
  });

  it('[5] emits vector <path> SVG without <text>, consumes challenge atomically, and blocks live test bot in prod without ALLOW_PROD_LIVE_TEST_BOT', async () => {
    const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-SvgTest');
    expect(ch.status).toBe(200);
    const svg = String(ch.body.challengeSvg || '');
    expect(svg).toContain('<path');
    expect(svg).toContain('rotate(');
    expect(svg).not.toContain('<text');

    const [a, b] = String(ch.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
    await new Promise((r) => setTimeout(r, 650));

    // Verify once succeeds, second attempt fails (single-use atomic consumption)
    const v1 = await request(app)
      .post('/api/auth/verify-bot-challenge')
      .set('User-Agent', 'Mozilla/5.0 FairShare-SvgTest')
      .send({ challengeId: ch.body.challengeId, answer: String(a + b), telemetry: { isTrusted: true, isHeadless: false } });
    expect(v1.status).toBe(200);

    const v2 = await request(app)
      .post('/api/auth/verify-bot-challenge')
      .set('User-Agent', 'Mozilla/5.0 FairShare-SvgTest')
      .send({ challengeId: ` ${ch.body.challengeId} `, answer: String(a + b), telemetry: { isTrusted: true, isHeadless: false } });
    expect(v2.status).toBe(400);

    // Production guard on /api/test/*
    const prevVercel = process.env.VERCEL_ENV;
    const prevSecret = process.env.LIVE_TEST_BOT_SECRET;
    process.env.VERCEL_ENV = 'production';
    process.env.LIVE_TEST_BOT_SECRET = 'test_secret_prod_check';
    delete process.env.ALLOW_PROD_LIVE_TEST_BOT;
    try {
      const testSeed = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('x-live-test-bot-secret', 'test_secret_prod_check')
        .send({ userId: 'any', walletCash: 100 });
      expect(testSeed.status).toBe(403);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
      if (prevSecret === undefined) delete process.env.LIVE_TEST_BOT_SECRET;
      else process.env.LIVE_TEST_BOT_SECRET = prevSecret;
    }
  });

  it('[6] blocks third-party phone number enumeration in /api/users/resolve-identifier', async () => {
    const caller = await createVerifiedUser('rem_ph1', baseSeed + 7, '+96171000111');
    const targetPhone = `+9617199${String(baseSeed).slice(-4)}`;
    const target = await createVerifiedUser('rem_ph2', baseSeed + 8, targetPhone);

    // Third-party lookup by phone must return 404
    const byPhone = await request(app)
      .post('/api/auth/resolve-identifier')
      .set('Authorization', `Bearer ${caller.token}`)
      .send({ identifier: targetPhone });
    expect(byPhone.status).toBe(404);
    expect(byPhone.body.success).toBe(false);

    // Self phone lookup resolves caller cleanly
    const byOwnPhone = await request(app)
      .post('/api/auth/resolve-identifier')
      .set('Authorization', `Bearer ${caller.token}`)
      .send({ identifier: '+96171000111' });
    expect(byOwnPhone.status).toBe(200);
    expect(byOwnPhone.body.username).toBe(caller.username);

    // Exact username lookup still resolves target (without exposing target's email)
    const byUsername = await request(app)
      .post('/api/auth/resolve-identifier')
      .set('Authorization', `Bearer ${caller.token}`)
      .send({ identifier: target.username });
    expect(byUsername.status).toBe(200);
    expect(byUsername.body.username).toBe(target.username);
    expect(byUsername.body.email).toBeUndefined();
  });

  it('[7] upgrades biometrics lock hashing to PBKDF2-SHA256, allows Google Fonts in SPA CSP, and denies unauthorized delete-account', async () => {
    const hash = await hashLockSecret('1234');
    expect(hash).toMatch(/^pbkdf2\$100000\$/);
    expect(await verifyLockSecret('1234', hash)).toBe(true);
    expect(await verifyLockSecret('9999', hash)).toBe(false);

    const spaHost = express();
    spaHost.use(app);
    spaHost.get('/fonts-csp-probe', (_req, res) => res.status(200).type('html').send('<html><body>ok</body></html>'));
    const cspResp = await request(spaHost).get('/fonts-csp-probe');
    expect(cspResp.status).toBe(200);
    const cspHeader = String(cspResp.headers['content-security-policy'] || '');
    expect(cspHeader).toContain('https://fonts.googleapis.com');
    expect(cspHeader).toContain('https://fonts.gstatic.com');

    // Unauthenticated delete-account fails closed (401)
    const unauthDel = await request(app)
      .post('/api/auth/delete-account')
      .send({ userId: 'usr_target', secureDelete: true });
    expect(unauthDel.status).toBe(401);
  });

  it('[8] isolates explicit sub accountId in create-online & edit-pending even when sharing primary senderUsername, and defaults doesLedgerKeyBelongToKeys to exclude sub-accounts', async () => {
    const subEntry = { userId: 'usr-100', username: 'alice', accountId: 'sub-999', contacts: [], transactions: [] } as any;
    const primaryKeys = new Set(['usr-100', 'alice']);
    expect(doesLedgerKeyBelongToKeys('usr-100_sub-999_ONLINE', subEntry, primaryKeys)).toBe(false);
    expect(doesLedgerKeyBelongToKeys('usr-100_sub_tmp_ONLINE', { userId: 'usr-100', contacts: [], transactions: [] } as any, primaryKeys)).toBe(false);
    expect(doesLedgerKeyBelongToKeys('usr-100_sub-999_ONLINE', subEntry, primaryKeys, { includeSubAccounts: true })).toBe(true);
    expect(isSubAccountLedgerEntryServer('usr-100_sub_tmp_ONLINE', { contacts: [], transactions: [] } as any, { id: 'usr-100', username: 'alice' } as any)).toBe(true);

    const owner = await createVerifiedUser('rem_ex_own', baseSeed + 10);
    const peer = await createVerifiedUser('rem_ex_peer', baseSeed + 11);
    await makeFriends(owner, peer);

    const seedPrim = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.user.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD' });
    expect(seedPrim.status).toBe(200);

    // 8a. Even an unseeded ad-hoc sub accountId sharing primary senderUsername has 0 USD isolated balance (never falls back to primary 500 USD)
    const adHocSubId = `sub_local_${baseSeed}`;
    const adHocOver = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUserId: owner.user.id,
        senderUsername: owner.username,
        accountId: adHocSubId,
        targetUsername: peer.username,
        transaction: {
          id: `tx_sub_adhoc_${baseSeed}`,
          accountId: adHocSubId,
          contactName: peer.username,
          senderUsername: owner.username,
          targetUsername: peer.username,
          originalAmount: 10,
          signedAmount: -10,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(adHocOver.status).toBe(400);
    expect(adHocOver.body.insufficientWalletCash).toBe(true);

    // 8b. Register a sub-account under owner and seed its walletCash = 20 USD (primary stays 500 USD)
    const subSharedUname = `rem_ex_sub_${baseSeed}`;
    const regSub = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accounts: [{ id: `acc_sub_ex_${baseSeed}`, name: 'Shared Sub', username: subSharedUname, mode: 'ONLINE' }],
      });
    expect(regSub.status).toBe(200);
    const subAccId = String((regSub.body.accounts || []).find((a: any) => a.username === subSharedUname)?.id || '');
    expect(subAccId).toBeTruthy();

    const seedSub = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.user.id, accountId: subAccId, walletCash: 20, currency: 'USD', walletCurrency: 'USD' });
    expect(seedSub.status).toBe(200);

    // Primary restore must still be 500 USD after sub-account seeding!
    const primaryAfterSeed = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryAfterSeed.body.walletCash).toBe(500);

    // Attempting 30 USD from subAccId (balance 20 USD) must FAIL even when senderUsername matches primary (balance 500 USD)
    const overSub = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUserId: owner.user.id,
        senderUsername: owner.username,
        accountId: subAccId,
        targetUsername: peer.username,
        transaction: {
          id: `tx_sub_over_${baseSeed}`,
          accountId: subAccId,
          contactName: peer.username,
          senderUsername: owner.username,
          targetUsername: peer.username,
          originalAmount: 30,
          signedAmount: -30,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(overSub.status).toBe(400);
    expect(overSub.body.insufficientWalletCash).toBe(true);

    // Sending 15 USD from subAccId deducts ONLY from subAccId (20 -> 5), leaving primary at 500 USD
    const txSubId = `tx_sub_ok_${baseSeed}`;
    const okSub = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUserId: owner.user.id,
        senderUsername: owner.username,
        accountId: subAccId,
        targetUsername: peer.username,
        transaction: {
          id: txSubId,
          accountId: subAccId,
          contactName: peer.username,
          senderUsername: owner.username,
          targetUsername: peer.username,
          originalAmount: 15,
          signedAmount: -15,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(okSub.status).toBe(200);

    const primaryMid = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryMid.body.walletCash).toBe(500);

    const subMid = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: subAccId, mode: 'ONLINE' });
    expect(subMid.body.walletCash).toBe(5);

    // edit-pending to 18 USD adjusts ONLY subAccId (5 -> 2) and leaves primary untouched at 500 USD
    const editSub = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        transactionId: txSubId,
        senderUsername: owner.username,
        accountId: subAccId,
        newAmount: 18,
        newCurrency: 'USD',
      });
    expect(editSub.status).toBe(200);

    const primaryAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryAfter.body.walletCash).toBe(500);

    const subAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: subAccId, mode: 'ONLINE' });
    expect(subAfter.body.walletCash).toBe(2);
  });

  it('[9] rejects huge finite overflow amounts (1e305 -> Infinity conversion wrap) across financial routes', async () => {
    const creditor = await createVerifiedUser('rem_ovf_c', baseSeed + 12);
    const debtor = await createVerifiedUser('rem_ovf_d', baseSeed + 13);

    const hugeCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: `tx_ovf_${baseSeed}`,
          contactName: debtor.username,
          senderUsername: creditor.username,
          targetUsername: debtor.username,
          originalAmount: 1e305,
          signedAmount: -1e305,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
    expect(hugeCreate.status).toBe(400);

    const hugePartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: `tx_any_${baseSeed}`,
        paymentAmount: 1e305,
        paymentCurrency: 'USD',
        payerUsername: debtor.username,
        actorUsername: creditor.username,
      });
    expect(hugePartial.status).toBe(400);

    const hugeMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 1e305,
        paymentCurrency: 'USD',
        debtTransactionIds: [`tx_any_${baseSeed}`],
      });
    expect(hugeMulti.status).toBe(400);

    const hugeTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: `tx_any_${baseSeed}`,
        debtCurrency: 'USD',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'LBP',
        paymentAmountInB: 1e305,
        payerUsername: debtor.username,
      });
    expect(hugeTri.status).toBe(400);
  });

  it('[10] randomizes SVG glyph paths per bot challenge and blocks /api/test/* unconditionally in production even with ALLOW_PROD_LIVE_TEST_BOT', async () => {
    const c1 = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-SvgJitter');
    const c2 = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-SvgJitter');
    expect(c1.status).toBe(200);
    expect(c2.status).toBe(200);
    expect(c1.body.challengeSvg).not.toBe(c2.body.challengeSvg);

    const prevVercel = process.env.VERCEL_ENV;
    const prevSecret = process.env.LIVE_TEST_BOT_SECRET;
    const prevAllow = process.env.ALLOW_PROD_LIVE_TEST_BOT;
    process.env.VERCEL_ENV = 'production';
    process.env.LIVE_TEST_BOT_SECRET = 'test_secret_prod_check';
    process.env.ALLOW_PROD_LIVE_TEST_BOT = 'true';
    try {
      const testSeed = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('x-live-test-secret', 'test_secret_prod_check')
        .send({ userId: 'any', walletCash: 100 });
      expect(testSeed.status).toBe(403);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
      if (prevSecret === undefined) delete process.env.LIVE_TEST_BOT_SECRET;
      else process.env.LIVE_TEST_BOT_SECRET = prevSecret;
      if (prevAllow === undefined) delete process.env.ALLOW_PROD_LIVE_TEST_BOT;
      else process.env.ALLOW_PROD_LIVE_TEST_BOT = prevAllow;
    }
  });

  it('[5b] verifies Cloudflare Turnstile token enforcement in /api/auth/verify-bot-challenge when TURNSTILE_SECRET_KEY is configured', async () => {
    const prevSecret = process.env.TURNSTILE_SECRET_KEY;
    const origFetch = globalThis.fetch;
    const tsCalls: string[] = [];
    let siteVerifyOk = true;
    process.env.TURNSTILE_SECRET_KEY = 'ts_secret_audit_check';
    (globalThis as any).fetch = jest.fn(async (input: any) => {
      tsCalls.push(String(input));
      return new Response(JSON.stringify({ success: siteVerifyOk }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const solveChallengeWithTurnstile = async (turnstileToken?: string) => {
      const ua = 'Mozilla/5.0 FairShare-TurnstileTest';
      const ip = '203.0.113.55';
      const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua).set('X-Forwarded-For', ip);
      expect(ch.status).toBe(200);
      const [a, b] = String(ch.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));
      await new Promise((r) => setTimeout(r, 650));
      return request(app)
        .post('/api/auth/verify-bot-challenge')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', ip)
        .set('x-simulate-turnstile-test', 'true')
        .send({
          challengeId: ch.body.challengeId,
          answer: String(a + b),
          telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
          ...(turnstileToken !== undefined ? { turnstileToken } : {}),
        });
    };

    try {
      const missingTok = await solveChallengeWithTurnstile(undefined);
      expect(missingTok.status).toBe(403);
      expect(missingTok.body.isBot).toBe(true);

      siteVerifyOk = false;
      const badTok = await solveChallengeWithTurnstile('bad_ts_token');
      expect(badTok.status).toBe(403);
      expect(badTok.body.isBot).toBe(true);

      siteVerifyOk = true;
      const goodTok = await solveChallengeWithTurnstile('valid_ts_token');
      expect(goodTok.status).toBe(200);
      expect(goodTok.body.token).toBeTruthy();
      expect(tsCalls.some((u) => u.includes('challenges.cloudflare.com/turnstile/v0/siteverify'))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      if (prevSecret === undefined) delete process.env.TURNSTILE_SECRET_KEY;
      else process.env.TURNSTILE_SECRET_KEY = prevSecret;
    }
  });

  it('[6b] enforces per-user lookup rate limits on resolve-identifier (15/min) and users/search (20/min)', async () => {
    const caller = await createVerifiedUser('rem_lkp_c', baseSeed + 25);
    const target = await createVerifiedUser('rem_lkp_t', baseSeed + 26);

    for (let i = 0; i < 15; i++) {
      const ok = await request(app)
        .post('/api/auth/resolve-identifier')
        .set('Authorization', `Bearer ${caller.token}`)
        .set('x-simulate-lookup-rate-limit-test', 'true')
        .set('X-Forwarded-For', '203.0.113.71')
        .send({ identifier: target.username });
      expect(ok.status).toBe(200);
    }
    const blockedResolve = await request(app)
      .post('/api/auth/resolve-identifier')
      .set('Authorization', `Bearer ${caller.token}`)
      .set('x-simulate-lookup-rate-limit-test', 'true')
      .set('X-Forwarded-For', '203.0.113.71')
      .send({ identifier: target.username });
    expect(blockedResolve.status).toBe(429);
    expect(blockedResolve.body.rateLimitExceeded).toBe(true);

    for (let i = 0; i < 20; i++) {
      const ok = await request(app)
        .get('/api/users/search')
        .query({ q: target.username })
        .set('Authorization', `Bearer ${caller.token}`)
        .set('x-simulate-lookup-rate-limit-test', 'true')
        .set('X-Forwarded-For', '203.0.113.72');
      expect(ok.status).toBe(200);
    }
    const blockedSearch = await request(app)
      .get('/api/users/search')
      .query({ q: target.username })
      .set('Authorization', `Bearer ${caller.token}`)
      .set('x-simulate-lookup-rate-limit-test', 'true')
      .set('X-Forwarded-For', '203.0.113.72');
    expect(blockedSearch.status).toBe(429);
    expect(blockedSearch.body.rateLimitExceeded).toBe(true);
  });

  it('[8b] persists securityVerifyAttemptStore lockout state into Cloudflare KV and enforces across memory+disk clears', async () => {
    const prevEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_KV_NAMESPACE_ID: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
      CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
    };
    const origFetch = globalThis.fetch;
    const kvMap = new Map<string, string>();
    const quotasDir = path.join(DATA_DIR, 'quotas');

    try {
      process.env.TEST_CLOUDFLARE = '1';
      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-thr';
      process.env.CLOUDFLARE_API_TOKEN = 'cf-tok-thr';
      process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf-kv-thr';
      delete process.env.CLOUDFLARE_D1_DATABASE_ID;

      (globalThis as any).fetch = jest.fn(async (input: any, init?: any) => {
        const urlStr = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        if (urlStr.includes('/keys?')) {
          return new Response(JSON.stringify({ success: true, result: [] }), { status: 200 });
        }
        const marker = '/values/';
        const idx = urlStr.indexOf(marker);
        if (idx !== -1) {
          const key = decodeURIComponent(urlStr.slice(idx + marker.length).split('?')[0]);
          if (method === 'PUT') {
            kvMap.set(key, String(init?.body ?? ''));
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
          if (method === 'GET') {
            if (!kvMap.has(key)) return new Response('', { status: 404 });
            return new Response(kvMap.get(key)!, { status: 200 });
          }
          if (method === 'DELETE') {
            kvMap.delete(key);
            return new Response(JSON.stringify({ success: true }), { status: 200 });
          }
        }
        return new Response(JSON.stringify({ success: false }), { status: 404 });
      });

      const u = await createVerifiedUser('rem_cf_thr', baseSeed + 27);

      for (let i = 0; i < 5; i++) {
        const bad = await request(app)
          .post('/api/auth/2fa/setup')
          .set('Authorization', `Bearer ${u.token}`)
          .set('X-Forwarded-For', '203.0.113.88')
          .send({ userId: u.user.id, password: `Wrong!Cf${i}` });
        expect(bad.status).toBe(401);
        expect(bad.body.requiresPassword).toBe(true);
      }

      // Allow fire-and-forget putCloudflareKV writes to settle
      await new Promise((r) => setTimeout(r, 60));
      const secKvKeys = Array.from(kvMap.keys()).filter((k) => k.startsWith('fairshare_q:sec_throttle'));
      expect(secKvKeys.length).toBeGreaterThanOrEqual(1);

      // Wipe in-memory store AND local disk sec_throttle split files so KV fallback is strictly required
      securityVerifyAttemptStore.clear();
      if (fs.existsSync(quotasDir)) {
        for (const f of fs.readdirSync(quotasDir)) {
          if (f.includes('sec_throttle')) {
            try { fs.unlinkSync(path.join(quotasDir, f)); } catch {}
          }
        }
      }

      const lockedFromKv = await request(app)
        .post('/api/auth/2fa/setup')
        .set('Authorization', `Bearer ${u.token}`)
        .set('X-Forwarded-For', '203.0.113.88')
        .send({ userId: u.user.id, password: u.password });
      expect(lockedFromKv.status).toBe(429);
      expect(lockedFromKv.body.rateLimitExceeded).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

