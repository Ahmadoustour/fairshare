import fs from 'fs';
import path from 'path';
import request from 'supertest';
import {
  app,
  securityVerifyAttemptStore,
  isUserRecordSubAccountServer,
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
  if (otpReq.body?.code) {
    const ver = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ email, userId: user.id, otp: otpReq.body.code });
    expect(ver.status).toBe(200);
  }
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
    if (subOtpReq.body?.code) {
      const subVer = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${subToken}`)
        .send({ email: subEmail, userId: createdSub.id, otp: subOtpReq.body.code });
      expect(subVer.status).toBe(200);
    }

    // Seed sub-account walletCash = 300 USD
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: createdSub.id, walletCash: 300, currency: 'USD' });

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

  it('[2] send-reset-otp preserves parentUserId/isSubAccount when hydrating sub-accounts', async () => {
    const owner = await createVerifiedUser('rem_rst_own', baseSeed + 3);
    const subUname = `rem_rst_sub_${baseSeed}`;
    const subEmail = `rem_rst_sub_${baseSeed}@example.com`;

    await request(app)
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

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 500, currency: 'USD' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ userId: debt.user.id, walletCash: 500, currency: 'USD' });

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
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debt.token}`)
      .send({ actionType: 'CONFIRM', transactionId: txId, senderUsername: cred.username, responderUsername: debt.username });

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

  it('[7] upgrades biometrics lock hashing to PBKDF2-SHA256, allows Google Fonts in CSP, and denies client Firestore user delete', async () => {
    const hash = await hashLockSecret('1234');
    expect(hash).toMatch(/^pbkdf2\$100000\$/);
    expect(await verifyLockSecret('1234', hash)).toBe(true);
    expect(await verifyLockSecret('9999', hash)).toBe(false);

    const vercelCfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
    const cspHeader = vercelCfg.headers[0].headers.find((h: any) => h.key === 'Content-Security-Policy')?.value || '';
    expect(cspHeader).toContain('https://fonts.googleapis.com');
    expect(cspHeader).toContain('https://fonts.gstatic.com');

    const rulesSrc = fs.readFileSync(path.join(process.cwd(), 'security.rules'), 'utf8');
    expect(rulesSrc).toContain('allow delete: if false;');
  });
});
