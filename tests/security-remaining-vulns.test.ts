import crypto from 'crypto';
import express from 'express';
import request from 'supertest';
import {
  app,
  verifySecret,
  doesLedgerKeyBelongToKeys,
} from '../api/index.ts';

function generateTotp(secretBase32: string, stepOffset = 0): string {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.replace(/=+$/, '').toUpperCase()) {
    const idx = alpha.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const step = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step), 0);
  const dig = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const off = dig[dig.length - 1] & 0x0f;
  const bin =
    ((dig[off] & 0x7f) << 24) |
    ((dig[off + 1] & 0xff) << 16) |
    ((dig[off + 2] & 0xff) << 8) |
    (dig[off + 3] & 0xff);
  return String(bin % 1000000).padStart(6, '0');
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-RemTest'): Promise<string> {
  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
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
  return vr.body.token;
}

async function createUser(prefix: string, seed: number, explicitUsername?: string) {
  const username = explicitUsername || `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
    .send({
      name: `Name ${username}`,
      username,
      email,
      password,
      botToken,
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
  a: Awaited<ReturnType<typeof createUser>>,
  b: Awaited<ReturnType<typeof createUser>>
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

describe('Remaining Security Vulnerabilities Closure Regression Suite', () => {
  const baseSeed = Date.now() % 1000000;

  it('[#1] reset-password-with-otp blocks 2FA bypass before changing passwordHash or revoking sessions', async () => {
    const u = await createUser('rem1', baseSeed + 1);
    const s2 = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(s2.status).toBe(200);
    const secret = s2.body.secret as string;

    const en = await request(app)
      .post('/api/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, totpCode: generateTotp(secret) });
    expect(en.status).toBe(200);

    const otpReq = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email: u.email, userId: u.user.id, username: u.username });
    expect(otpReq.status).toBe(200);
    const resetOtp = otpReq.body.code as string;

    // Missing TOTP must fail immediately with 401 and leave password + session intact
    const bypassTry = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: u.user.id,
        email: u.email,
        otp: resetOtp,
        newPassword: 'Hijacked!Password99',
        confirmPassword: 'Hijacked!Password99',
      });
    expect(bypassTry.status).toBe(401);
    expect(bypassTry.body.requires2FA).toBe(true);
    expect(bypassTry.body.token).toBeUndefined();

    // Session token still active and original password still logs in (requires TOTP, not invalid password)
    const meRes = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${u.token}`);
    expect(meRes.status).toBe(200);

    const oldPwdLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
      .send({ identifier: u.username, password: u.password });
    expect(oldPwdLogin.status).toBe(200);
    expect(oldPwdLogin.body.requires2FA).toBe(true);

    const hijackedPwdLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
      .send({ identifier: u.username, password: 'Hijacked!Password99' });
    expect(hijackedPwdLogin.status).toBe(401);

    // Valid OTP + valid TOTP (distinct step to satisfy anti-replay) completes reset
    const validReset = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: u.user.id,
        email: u.email,
        otp: resetOtp,
        newPassword: 'ValidNew!Password99',
        confirmPassword: 'ValidNew!Password99',
        totpCode: generateTotp(secret, 1),
      });
    expect(validReset.status).toBe(200);
    expect(validReset.body.token).toBeTruthy();
  });

  it('[#2] blocks sub-account step-up tokens on primary-only sensitive actions (DELETE_ACCOUNT, CHANGE_EMAIL, UPDATE_SECURITY_LOCK)', async () => {
    const u = await createUser('rem2', baseSeed + 2);
    const subId = `sub_rem2_${baseSeed}`;
    const subUsername = `sub_rem2_${baseSeed}`;

    // 1. Create sub-account first
    const subAccRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accounts: [
          {
            id: subId,
            username: subUsername,
            name: 'Child Sub Account',
            pinCode: '9999',
            securityLockType: 'PIN',
          },
        ],
      });
    expect(subAccRes.status).toBe(200);
    const createdSub = (subAccRes.body.accounts || []).find((a: any) => a.username === subUsername);
    const actualSubId = createdSub?.id || subId;

    // 2. Configure primary PIN lock (requires currentPassword when setting lock)
    const setPrimaryPin = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '1357', currentPassword: u.password });
    expect(setPrimaryPin.status).toBe(200);

    // 3. Direct verify-step-up using sub-account identity for primary-only sensitive actions MUST be rejected (403)
    for (const privAction of ['UPDATE_SECURITY_LOCK', 'CHANGE_EMAIL', 'DELETE_ACCOUNT']) {
      const blockedStep = await request(app)
        .post('/api/security/verify-step-up')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: u.user.id,
          accountId: actualSubId,
          username: subUsername,
          action: privAction,
          pinCode: '9999',
        });
      expect(blockedStep.status).toBe(403);
      expect(blockedStep.body.subAccountPrivilegeEscalationBlocked).toBe(true);
    }

    // 4. Obtain sub-account stepUpToken for an ordinary sub-account action and attempt replay on primary-only endpoints -> 403
    const subStepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: actualSubId,
        username: subUsername,
        action: 'EXPORT_BACKUP',
        pinCode: '9999',
      });
    expect(subStepRes.status).toBe(200);
    const subToken = subStepRes.body.stepUpToken as string;
    expect(subToken).toBeTruthy();

    const tryChangeLock = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '', stepUpToken: subToken });
    expect(tryChangeLock.status).toBe(403);
    expect(tryChangeLock.body.subAccountForbidden).toBe(true);

    // 5. Primary PIN step-up succeeds for primary-only actions
    const primaryPinStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'CHANGE_EMAIL', pinCode: '1357' });
    expect(primaryPinStep.status).toBe(200);
  });

  it('[#3 & #4] prevents wallet inflation from $0, ignores skipSenderRefund/double-refund, and blocks trivial FULL_SETTLEMENT wiping', async () => {
    const creditor = await createUser('rem3c', baseSeed + 3);
    const debtor = await createUser('rem3d', baseSeed + 4);
    await makeFriends(creditor, debtor);

    // 1. Lending from $0 balance MUST fail with 400 insufficientWalletCash
    const zeroLend = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: `tx_zero_${baseSeed}`,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(zeroLend.status).toBe(400);
    expect(zeroLend.body.insufficientWalletCash).toBe(true);

    // 2. Seed creditor $200, send YOU_GAVE_THEM $80 -> creditor debited immediately to $120
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, walletCash: 200, currency: 'USD' });

    const cancelTxId = `tx_cancel_${baseSeed}`;
    const lendCancel = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: cancelTxId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -80,
          originalAmount: 80,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(lendCancel.status).toBe(200);
    expect(lendCancel.body.transaction.serverPrepaidDeducted).toBe(true);

    const restAfterSend = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, accountId: creditor.user.id, mode: 'ONLINE' });
    expect(restAfterSend.body.walletCash).toBe(120);

    // Cancel WITH spoofed skipSenderRefund: true -> server MUST STILL refund the $80 prepaid once (120 -> 200)
    const cancelRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUsername: creditor.username,
        responderUsername: creditor.username,
        actionType: 'CANCEL',
        transactionId: cancelTxId,
        skipSenderRefund: true,
      });
    expect(cancelRes.status).toBe(200);

    // Replay reject after cancel MUST NOT double-refund (stays 200)
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUsername: creditor.username,
        responderUsername: debtor.username,
        actionType: 'REJECT',
        transactionId: cancelTxId,
      });

    const restAfterCancel = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, accountId: creditor.user.id, mode: 'ONLINE' });
    expect(restAfterCancel.body.walletCash).toBe(200);

    // Non-prepaid THEY_GAVE_YOU request rejected MUST NOT inflate sender wallet!
    const borrowReqId = `tx_borrowreq_${baseSeed}`;
    const createBorrowReq = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUserId: debtor.user.id,
        senderUsername: debtor.username,
        targetUsername: creditor.username,
        transaction: {
          id: borrowReqId,
          contactName: creditor.username,
          flowType: 'THEY_GAVE_YOU',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createBorrowReq.status).toBe(200);
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUsername: debtor.username,
        responderUsername: creditor.username,
        actionType: 'REJECT',
        transactionId: borrowReqId,
      });
    const debAfterRej = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${debtor.token}`)
      .query({ userId: debtor.user.id, accountId: debtor.user.id, mode: 'ONLINE' });
    expect(debAfterRej.body.walletCash).toBe(0);

    // 3. Confirmed 100 USD loan: trivial FULL_SETTLEMENT (0.05 without/with debtTransactionId) MUST fail (400)
    const realDebtId = `tx_realdebt_${baseSeed}`;
    const mkDebt = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: realDebtId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(mkDebt.status).toBe(200);
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUsername: creditor.username,
        responderUsername: debtor.username,
        actionType: 'CONFIRM',
        transactionId: realDebtId,
      });

    // Debtor tries FULL_SETTLEMENT with NO debtTransactionId
    const fullNoId = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUserId: debtor.user.id,
        senderUsername: debtor.username,
        targetUsername: creditor.username,
        transaction: {
          id: `tx-settle-noid-${baseSeed}`,
          subType: 'FULL_SETTLEMENT',
          fullSettlement: true,
          contactName: creditor.username,
          flowType: 'YOU_PAID_THEM',
          signedAmount: -0.05,
          originalAmount: 0.05,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(fullNoId.status).toBe(400);
    expect(fullNoId.body.debtTransactionIdRequired).toBe(true);

    // Debtor tries FULL_SETTLEMENT with explicit debtTransactionId but trivial 0.05 amount
    const fullTiny = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUserId: debtor.user.id,
        senderUsername: debtor.username,
        targetUsername: creditor.username,
        transaction: {
          id: `tx-settle-tiny-${baseSeed}`,
          debtTransactionId: realDebtId,
          subType: 'FULL_SETTLEMENT',
          fullSettlement: true,
          contactName: creditor.username,
          flowType: 'YOU_PAID_THEM',
          signedAmount: -0.05,
          originalAmount: 0.05,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(fullTiny.status).toBe(400);
    expect(fullTiny.body.insufficientSettlementAmount).toBe(true);

    // Confirm real debt still open & unharmed
    const credCheck = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, accountId: creditor.user.id, mode: 'ONLINE' });
    const dFound = (credCheck.body.transactions || []).find((t: any) => t.id === realDebtId);
    expect(dFound.settled).toBe(false);
    expect(dFound.remainingAmount ?? dFound.originalAmount).toBe(100);
  });

  it('[#5 & #15] prevents username prefix collision (ali vs ali_work) and blocks unauthenticated username change in update-profile', async () => {
    const shortU = await createUser('rem5', baseSeed + 5, `ali_${baseSeed}`);
    const prefixU = await createUser('rem5b', baseSeed + 6, `ali_${baseSeed}_work`);

    // Unit guard on doesLedgerKeyBelongToKeys
    expect(doesLedgerKeyBelongToKeys(`ali_${baseSeed}_work_ONLINE`, undefined, new Set([`ali_${baseSeed}`]))).toBe(false);
    expect(doesLedgerKeyBelongToKeys(`ali_${baseSeed}_ONLINE`, undefined, new Set([`ali_${baseSeed}`]))).toBe(true);
    expect(
      doesLedgerKeyBelongToKeys(
        `${prefixU.user.id}_ONLINE`,
        { userId: prefixU.user.id, username: prefixU.username } as any,
        new Set([`ali_${baseSeed}`])
      )
    ).toBe(false);

    // Prefix collision user data isolation across restore
    const bkpPrefix = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${prefixU.token}`)
      .send({
        userId: prefixU.user.id,
        accountId: prefixU.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c_local_work_${baseSeed}`, name: 'Work Peer', isLocal: true, isOnlineLocal: true }],
        transactions: [],
      });
    expect(bkpPrefix.status).toBe(200);

    const shortRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${shortU.token}`)
      .query({ userId: shortU.user.id, accountId: shortU.user.id, mode: 'ONLINE' });
    expect(shortRestore.status).toBe(200);
    expect((shortRestore.body.contacts || []).some((c: any) => c.id === `c_local_work_${baseSeed}`)).toBe(false);

    // update-profile username change without currentPassword -> 403
    const renameNoPwd = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${shortU.token}`)
      .send({ userId: shortU.user.id, username: `ali_${baseSeed}_renamed` });
    expect(renameNoPwd.status).toBe(403);
    expect(renameNoPwd.body.requiresPassword).toBe(true);

    // With valid currentPassword -> 200
    const renameOk = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${shortU.token}`)
      .send({ userId: shortU.user.id, username: `ali_${baseSeed}_renamed`, currentPassword: shortU.password });
    expect(renameOk.status).toBe(200);
    expect(renameOk.body.user.username).toBe(`ali_${baseSeed}_renamed`);
  });

  it('[#6, #8, #10, #11, #14b, #16a] covers unprefixed route hardening, strict scrypt verification, IP rate limiting, sanitized purge, bot timing & CSP nonce', async () => {
    // #6 Unprefixed API paths must enforce API CSP, no-store, and Auth
    const unprefixedRestore = await request(app).get('/sync/restore').query({ mode: 'ONLINE' });
    expect(unprefixedRestore.status).toBe(401);
    expect(String(unprefixedRestore.headers['cache-control'] || '')).toContain('no-store');
    expect(String(unprefixedRestore.headers['content-security-policy'] || '')).toContain("default-src 'none'");

    const unprefixedCsrf = await request(app)
      .post('/transactions/create-online')
      .set('Cookie', 'fairshare_auth_token=fs_tok_csrf_probe')
      .set('Origin', 'https://evil-attacker.example')
      .send({});
    expect(unprefixedCsrf.status).toBe(403);

    // #16a Non-API HTML response CSP emits nonce and NO 'unsafe-inline' in script-src
    const spaHost = express();
    spaHost.use(app);
    spaHost.get('/some-spa-route', (_req, res) => {
      const nonce = String((res.locals as any)?.cspNonce || '');
      return res.status(200).type('html').send(`<html><body><script nonce="${nonce}"></script></body></html>`);
    });
    const htmlResp = await request(spaHost).get('/some-spa-route');
    expect(htmlResp.status).toBe(200);
    const htmlCsp = String(htmlResp.headers['content-security-policy'] || '');
    const scriptDirective = htmlCsp.split(';').find((d) => d.trim().startsWith('script-src')) || '';
    expect(scriptDirective).toContain("'nonce-");
    expect(scriptDirective).not.toContain("'unsafe-inline'");
    expect(htmlResp.text).toMatch(/nonce="[A-Za-z0-9+/=]+"/);

    // #8 verifySecret rejects plaintext fallback (only scrypt$ accepted)
    expect(verifySecret('PlainSecret123!', 'PlainSecret123!')).toBe(false);
    expect(verifySecret('', '')).toBe(false);

    // #10 Rotating x-device-id does NOT bypass global IP rate limit
    const testIp = `198.51.100.${(baseSeed % 200) + 10}`;
    let hit429 = false;
    for (let i = 0; i < 10; i++) {
      const r = await request(app)
        .get('/api/config/cloud-provider')
        .set('x-forwarded-for', testIp)
        .set('x-device-id', `spoof-dev-${i}`)
        .set('x-simulate-rate-limit-test', 'true');
      if (r.status === 429) {
        hit429 = true;
        break;
      }
    }
    expect(hit429).toBe(true);

    // #11 /api/test/purge-unverified strips passwordHash & sensitive secrets
    const purgeRes = await request(app).post('/api/test/purge-unverified').send({});
    expect(purgeRes.status).toBe(200);
    for (const u of purgeRes.body.users || []) {
      expect(u.passwordHash).toBeUndefined();
      expect(u.pinHash).toBeUndefined();
      expect(u.patternHash).toBeUndefined();
      expect(u.twoFactorSecret).toBeUndefined();
    }

    // #14b Bot challenge ignores forged telemetry.elapsedMs when server elapsed time < 600ms
    const chFast = await request(app)
      .get('/api/auth/bot-challenge')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest');
    expect(chFast.status).toBe(200);
    const [a, b] = String(chFast.body.prompt || '1 + 1')
      .split('+')
      .map((s) => Number(s.trim()));
    const prevVercelEnvBot = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = 'production';
    try {
      const fastVerify = await request(app)
        .post('/api/auth/verify-bot-challenge')
        .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
        .send({
          challengeId: chFast.body.challengeId,
          answer: String(a + b),
          telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 5000 },
        });
      expect(fastVerify.status).toBe(403);
      expect(fastVerify.body.isBot).toBe(true);
    } finally {
      if (prevVercelEnvBot === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnvBot;
    }
  });

  it('[New Hardening] enforces tx write IP rate limit without deviceId bypass, sanitizes backdate-user, refunds expired prepaid pending requests once, and prevents edit-pending prepaid inflation', async () => {
    const sender = await createUser('nh_s', baseSeed + 21);
    const peer = await createUser('nh_p', baseSeed + 22);
    await makeFriends(sender, peer);

    // 1. /api/test/backdate-user must sanitize user object
    const bdUserRes = await request(app)
      .post('/api/test/backdate-user')
      .send({ userId: peer.user.id, daysAgo: 0 });
    expect(bdUserRes.status).toBe(200);
    expect(bdUserRes.body.user.passwordHash).toBeUndefined();
    expect(bdUserRes.body.user.twoFactorSecret).toBeUndefined();
    expect(bdUserRes.body.user.pinCode).toBeUndefined();

    // 2. Seed $150, send $60 YOU_GAVE_THEM (wallet drops to $90), try edit-pending to $999 -> blocked (400 insufficientWalletCash)
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ userId: sender.user.id, walletCash: 150, currency: 'USD' });

    const expTxId = `tx_exp_prepaid_${baseSeed}`;
    const cr = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        senderUserId: sender.user.id,
        senderUsername: sender.username,
        targetUsername: peer.username,
        transaction: {
          id: expTxId,
          contactName: peer.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -60,
          originalAmount: 60,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(cr.status).toBe(200);

    const inflateEdit = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ transactionId: expTxId, senderUsername: sender.username, newAmount: 999 });
    expect(inflateEdit.status).toBe(400);
    expect(inflateEdit.body.insufficientWalletCash).toBe(true);

    // 3. Backdate pending request > 7 days and trigger peer restore -> sender gets $60 refund once ($90 -> $150), no double refund on sender restore
    const bdPend = await request(app)
      .post('/api/test/backdate-pending-request')
      .send({ transactionId: expTxId, daysAgo: 8 });
    expect(bdPend.status).toBe(200);

    const peerRest = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${peer.token}`)
      .query({ userId: peer.user.id, accountId: peer.user.id, mode: 'ONLINE' });
    expect(peerRest.status).toBe(200);
    expect((peerRest.body.transactions || []).some((t: any) => t.id === expTxId || t.originalTxId === expTxId)).toBe(false);

    const senderRest1 = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${sender.token}`)
      .query({ userId: sender.user.id, accountId: sender.user.id, mode: 'ONLINE' });
    expect(senderRest1.status).toBe(200);
    expect(senderRest1.body.walletCash).toBe(150);

    const senderRest2 = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${sender.token}`)
      .query({ userId: sender.user.id, accountId: sender.user.id, mode: 'ONLINE' });
    expect(senderRest2.body.walletCash).toBe(150);

    // 4. checkTxWriteRateLimit ignores rotating x-device-id on unauthenticated POST write route
    const txIp = `203.0.113.${(baseSeed % 200) + 10}`;
    let txHit429 = false;
    for (let i = 0; i < 20; i++) {
      const r = await request(app)
        .post('/api/transactions/create-online')
        .set('x-forwarded-for', txIp)
        .set('x-device-id', `rot-dev-${i}`)
        .send({});
      if (r.status === 429) {
        txHit429 = true;
        break;
      }
    }
    expect(txHit429).toBe(true);
  });
});
