import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import express from 'express';
import request from 'supertest';
import {
  app,
  verifySecret,
  doesLedgerKeyBelongToKeys,
} from '../api/index.ts';
import {
  promptBiometricAuth,
  hashLockSecret,
  verifyLockSecret,
} from '../src/utils/biometrics.ts';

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
  expect(otpReq.body?.code).toBeTruthy();
  const ver = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id, otp: otpReq.body.code });
  expect(ver.status).toBe(200);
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
      .send({ userId: u.user.id, password: u.password });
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
    expect(dFound).toBeTruthy();
    expect(dFound.settled).toBe(false);
    expect(dFound.originalAmount).toBe(100);
    expect(dFound.remainingAmount).toBeUndefined();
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

    // #10 Rotating x-device-id does NOT bypass global IP rate limit (SIMULATED_STRICT_RATE_LIMIT = 5 allowed -> 6th gets 429)
    const testIp = `198.51.100.${(baseSeed % 200) + 10}`;
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .get('/api/config/cloud-provider')
        .set('x-forwarded-for', testIp)
        .set('x-device-id', `spoof-dev-${i}`)
        .set('x-simulate-rate-limit-test', 'true');
      expect(r.status).toBe(200);
    }
    const ipBlocked6 = await request(app)
      .get('/api/config/cloud-provider')
      .set('x-forwarded-for', testIp)
      .set('x-device-id', 'spoof-dev-6')
      .set('x-simulate-rate-limit-test', 'true');
    expect(ipBlocked6.status).toBe(429);
    expect(ipBlocked6.body.success).toBe(false);
    expect(ipBlocked6.body.retryAfter).toBeGreaterThanOrEqual(1);

    // #11 /api/test/purge-unverified strips passwordHash & sensitive secrets on non-empty remainingUsers
    await createUser('rem11', baseSeed + 19);
    const purgeRes = await request(app).post('/api/test/purge-unverified').send({});
    expect(purgeRes.status).toBe(200);
    expect(Array.isArray(purgeRes.body.remainingUsers)).toBe(true);
    expect(purgeRes.body.remainingUsers.length).toBeGreaterThan(0);
    for (const u of purgeRes.body.remainingUsers) {
      expect(u.passwordHash).toBeUndefined();
      expect(u.pinHash).toBeUndefined();
      expect(u.patternHash).toBeUndefined();
      expect(u.twoFactorSecret).toBeUndefined();
      expect(u.pinCode).toBeUndefined();
      expect(u.patternPath).toBeUndefined();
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
    const seedNH = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ userId: sender.user.id, walletCash: 150, currency: 'USD' });
    expect(seedNH.status).toBe(200);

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

    // 4. checkTxWriteRateLimit ignores rotating x-device-id on unauthenticated POST write route (13 allowed -> 14th gets 429)
    const txIp = `203.0.113.${(baseSeed % 200) + 10}`;
    for (let i = 0; i < 13; i++) {
      const r = await request(app)
        .post('/api/transactions/create-online')
        .set('x-forwarded-for', txIp)
        .set('x-device-id', `rot-dev-${i}`)
        .send({});
      expect(r.status).toBe(401);
    }
    const txBlocked14 = await request(app)
      .post('/api/transactions/create-online')
      .set('x-forwarded-for', txIp)
      .set('x-device-id', 'rot-dev-14')
      .send({});
    expect(txBlocked14.status).toBe(429);
    expect(txBlocked14.body.rateLimitExceeded).toBe(true);
  });

  it('[#3b] tri-currency-settle ignores +8% favorable client exchange rates and computes strictly with server refAtoB / refBtoC', async () => {
    const cred = await createUser('tri_c', baseSeed + 31);
    const deb = await createUser('tri_d', baseSeed + 32);
    await makeFriends(cred, deb);

    const seedTriC = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 500, currency: 'USD' });
    expect(seedTriC.status).toBe(200);
    const seedTriD = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${deb.token}`)
      .send({ userId: deb.user.id, walletCash: 500, currency: 'USD' });
    expect(seedTriD.status).toBe(200);

    // Confirm a 100 EUR debt owed by deb to cred
    const triDebtId = `tx_tri_srv_${baseSeed}`;
    const cr = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: deb.username,
        transaction: {
          id: triDebtId,
          contactName: deb.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'EUR',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(cr.status).toBe(200);

    const conf = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${deb.token}`)
      .send({
        transactionId: triDebtId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
    expect(conf.status).toBe(200);

    // Fetch server reference rates via tri-currency-settle by passing client rates skewed +8% within ±10%
    // Server rates: USD=1, EUR=0.92 => ref EUR->USD = 1/0.92 (~1.0869565). Skewed +8% rateAtoB = refAtoB * 0.925 (so 50 / rateAtoB tries to erase more EUR!)
    const serverRefEurToUsd = 1 / 0.92;
    const skewedAtoB = serverRefEurToUsd * 0.925; // ~ -7.5% (within ±10% sanity check)
    const skewedBtoC = 1.08; // +8% on USD -> USD
    const skewedAtoC = skewedAtoB * skewedBtoC;

    const triRes = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        debtTransactionId: triDebtId,
        payerUsername: cred.username,
        creditorUsername: cred.username,
        debtCurrency: 'EUR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 50,
        exchangeRates: {
          rateAtoB: skewedAtoB,
          rateBtoC: skewedBtoC,
          rateAtoC: skewedAtoC,
        },
      });
    expect(triRes.status).toBe(200);
    // Server MUST use refBtoC = 1.0 (creditedAmountInC = 50, NOT 54) and refAtoB = 1/0.92 (settledAmountInA = 46 EUR, NOT ~49.7)
    expect(triRes.body.creditedAmountInC).toBe(50);
    expect(triRes.body.settledAmountInA).toBe(46);
    expect(triRes.body.repaymentHistory[0].rates.rateAtoB).toBeCloseTo(serverRefEurToUsd, 4);
    expect(triRes.body.repaymentHistory[0].rates.rateBtoC).toBe(1);

    const credWalletAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${cred.token}`)
      .query({ userId: cred.user.id, accountId: cred.user.id, mode: 'ONLINE' });
    const debWalletAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${deb.token}`)
      .query({ userId: deb.user.id, accountId: deb.user.id, mode: 'ONLINE' });
    // 500 - 108.7 (100 EUR loan) + 50 (repayment) = 441.3; 500 + 108.7 - 50 = 558.7
    expect(credWalletAfter.body.walletCash).toBeCloseTo(441.3, 1);
    expect(debWalletAfter.body.walletCash).toBeCloseTo(558.7, 1);
  });

  it('[#5b] closes remaining acc_sub and multi-segment ledger prefix bypasses', async () => {
    const shortU = await createUser('ali', baseSeed + 33, `alix_${baseSeed}`);
    const collidingU = await createUser('ali_acc_sub', baseSeed + 34, `alix_${baseSeed}_acc_sub_1`);
    expect(
      doesLedgerKeyBelongToKeys(
        `alix_${baseSeed}_acc_sub_1_online`,
        undefined,
        new Set([shortU.username])
      )
    ).toBe(false);
    expect(
      doesLedgerKeyBelongToKeys(
        `prefix_spoof_${shortU.username}_extra_${shortU.username}_online`,
        undefined,
        new Set([shortU.username])
      )
    ).toBe(false);
    expect(collidingU.user.username).toBe(`alix_${baseSeed}_acc_sub_1`);
  });

  it('[#7 & #16b] enforces emailVerified, server-authoritative walletCash & sensitive-action lock at runtime and narrow HMR suppression in env-init.js', async () => {
    const botTokUnv = await getBotToken();
    const unvName = `unv_${baseSeed}`;
    const regUnv = await request(app)
      .post('/api/auth/register-init')
      .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
      .send({
        name: 'Unverified Guard',
        username: unvName,
        email: `${unvName}@example.com`,
        password: 'Str0ng!Password123',
        botToken: botTokUnv,
      });
    expect(regUnv.status).toBe(201);
    const unvTok = regUnv.body.token as string;
    const unvUserId = regUnv.body.user.id as string;

    // Unverified user cannot send friend requests (403)
    const unvFriend = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${unvTok}`)
      .send({ senderUserId: unvUserId, senderUsername: unvName, targetUsername: 'anyone_target' });
    expect(unvFriend.status).toBe(403);

    // Client backup cannot arbitrarily mint or overwrite server-authoritative walletCash
    const spoofWallet = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${unvTok}`)
      .send({ userId: unvUserId, accountId: unvUserId, mode: 'ONLINE', walletCash: 999999, contacts: [], transactions: [] });
    expect(spoofWallet.status).toBe(200);
    const checkWallet = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${unvTok}`)
      .query({ userId: unvUserId, accountId: unvUserId, mode: 'ONLINE' });
    expect(checkWallet.status).toBe(200);
    expect(checkWallet.body.walletCash).toBe(0);

    // Unauthenticated requests to ledger endpoints fail closed (401)
    expect((await request(app).get('/api/sync/restore').query({ userId: unvUserId, mode: 'ONLINE' })).status).toBe(401);

    const envInitSrc = fs.readFileSync(path.join(process.cwd(), 'public', 'env-init.js'), 'utf8');
    const listeners: Record<string, Array<(e: any) => any>> = { error: [], unhandledrejection: [] };
    const winObj: any = {
      EventTarget: class {},
      addEventListener: (ev: string, fn: (e: any) => any) => {
        if (listeners[ev]) listeners[ev].push(fn);
      },
      onerror: null,
    };
    vm.runInNewContext(envInitSrc, { window: winObj, EventTarget: winObj.EventTarget, String });

    let wsPrevented = false;
    listeners.error.forEach((fn) =>
      fn({ message: 'WebSocket connection failed', preventDefault: () => { wsPrevented = true; }, stopImmediatePropagation: () => {} })
    );
    expect(wsPrevented).toBe(true);

    let appErrorPrevented = false;
    listeners.error.forEach((fn) =>
      fn({ message: 'Uncaught ReferenceError: criticalPaymentBug', preventDefault: () => { appErrorPrevented = true; }, stopImmediatePropagation: () => {} })
    );
    expect(appErrorPrevented).toBe(false);
    expect(winObj.onerror('Fatal runtime crash', 'app.js', 1, 1, new Error('crash'))).toBe(false);
  });

  it('[#9] biometrics utility fails closed without WebAuthn/keys and rejects plaintext secrets', async () => {
    expect(await promptBiometricAuth('unlock', 'usr_missing')).toBe(false);
    expect(await promptBiometricAuth('unlock', 'default')).toBe(false);
    expect(await promptBiometricAuth('unlock', '')).toBe(false);

    const hashed = await hashLockSecret('1234');
    expect(hashed.startsWith('pbkdf2$100000$')).toBe(true);
    expect(await verifyLockSecret('1234', hashed)).toBe(true);
    expect(await verifyLockSecret('9999', hashed)).toBe(false);
    expect(await verifyLockSecret('1234', '1234')).toBe(false);
  });

  it('[#10b] prevents cross-account IP lockout reset on login and prevents x-device-id rotation sub-account quota bypass', async () => {
    const victim = await createUser('lvic', baseSeed + 35);
    const attacker = await createUser('latt', baseSeed + 36);
    const sharedIp = `198.51.101.${(baseSeed % 200) + 10}`;
    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = 'true';

    try {
      // Attacker fails 5 logins against victim from sharedIp -> IP + victim locked
      for (let i = 0; i < 5; i++) {
        const failRes = await request(app)
          .post('/api/auth/login')
          .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
          .set('x-forwarded-for', sharedIp)
          .set('x-device-id', 'dev_brute_login_1')
          .send({ identifier: victim.username, password: 'WrongPassword!123' });
        expect([401, 429]).toContain(failRes.status);
      }

      // Immediately logging into attacker's own valid account from same sharedIp must NOT wipe the IP lockout on victim
      const attackerLogin = await request(app)
        .post('/api/auth/login')
        .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
        .set('x-forwarded-for', sharedIp)
        .set('x-device-id', 'dev_attacker_clean')
        .send({ identifier: attacker.username, password: attacker.password });
      // Either attacker itself is blocked by shared IP lockout (429) OR if allowed (200), victim IP lockout remains intact (429)!
      if (attackerLogin.status === 200) {
        const victimAfterAttackerLogin = await request(app)
          .post('/api/auth/login')
          .set('User-Agent', 'Mozilla/5.0 FairShare-RemTest')
          .set('x-forwarded-for', sharedIp)
          .set('x-device-id', 'dev_brute_login_2')
          .send({ identifier: victim.username, password: 'WrongPassword!123' });
        expect(victimAfterAttackerLogin.status).toBe(429);
      } else {
        expect(attackerLogin.status).toBe(429);
      }

      // Sub-account quota must NOT be bypassed by rotating x-device-id header
      const subIp = `198.51.102.${(baseSeed % 200) + 10}`;
      for (let i = 1; i <= 5; i++) {
        const r = await request(app)
          .post('/api/sync/accounts')
          .set('Authorization', `Bearer ${attacker.token}`)
          .set('x-forwarded-for', subIp)
          .set('x-device-id', `rot_sub_dev_${i}`)
          .send({
            userId: attacker.user.id,
            accounts: [
              {
                id: `acc_sub_rot_${i}_${baseSeed}`,
                name: `Sub Rot ${i}`,
                username: `sub_rot_${i}_${baseSeed}`,
                email: `sub_rot_${i}_${baseSeed}@example.com`,
              },
            ],
          });
        expect([200, 201]).toContain(r.status);
      }
      const sixthRotated = await request(app)
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${attacker.token}`)
        .set('x-forwarded-for', subIp)
        .set('x-device-id', 'rot_sub_dev_6')
        .send({
          userId: attacker.user.id,
          accounts: [
            {
              id: `acc_sub_rot_6_${baseSeed}`,
              name: 'Sub Rot 6',
              username: `sub_rot_6_${baseSeed}`,
              email: `sub_rot_6_${baseSeed}@example.com`,
            },
          ],
        });
      expect(sixthRotated.status).toBe(429);
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
    }
  });

  it('[#11b] hardens /api/test/set-rate against USD mutation, invalid keys, and prod access', async () => {
    const usdMut = await request(app).post('/api/test/set-rate').send({ currency: 'USD', rate: 0.01 });
    expect(usdMut.status).toBe(400);

    const unknownCurr = await request(app).post('/api/test/set-rate').send({ currency: '__PROTO__', rate: 5 });
    expect(unknownCurr.status).toBe(400);

    const nonFinite = await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 'Infinity' });
    expect(nonFinite.status).toBe(400);

    const prevVercelEnvRate = process.env.VERCEL_ENV;
    process.env.VERCEL_ENV = 'production';
    try {
      const prodRateMut = await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 1.5 });
      expect(prodRateMut.status).toBe(403);
    } finally {
      if (prevVercelEnvRate === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercelEnvRate;
    }
  });

  it('[#12] enforces mandatory SHA-256 checksum on validate-backup and Step-Up + disposable email check on backup-merge', async () => {
    const u = await createUser('bkp12', baseSeed + 37);

    // 1. Missing or invalid checksum rejected on /api/sync/validate-backup
    const payloadData = { contacts: [], transactions: [], accounts: [] };
    const noChecksum = await request(app)
      .post('/api/sync/validate-backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, backupContent: { data: payloadData } });
    expect(noChecksum.status).toBe(400);
    expect(noChecksum.body.valid).toBe(false);

    const validChecksum = crypto.createHash('sha256').update(JSON.stringify(payloadData)).digest('hex');
    const goodCheck = await request(app)
      .post('/api/sync/validate-backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, backupContent: { data: payloadData, checksum: validChecksum } });
    expect(goodCheck.status).toBe(200);
    expect(goodCheck.body.valid).toBe(true);

    // 2. Configure PIN -> backup-merge MUST require Step-Up token
    const setPin = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentPassword: u.password, pinCode: '654321' });
    expect(setPin.status).toBe(200);

    const mergeNoStepUp = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, mode: 'ONLINE', contacts: [], transactions: [] });
    expect(mergeNoStepUp.status).toBe(403);
    expect(mergeNoStepUp.body.stepUpRequired).toBe(true);

    const stepUpRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'EXPORT_BACKUP', pinCode: '654321' });
    expect(stepUpRes.status).toBe(200);

    // 3. With valid Step-Up token, disposable email in contacts/transactions is still rejected
    const mergeDisposable = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-step-up-token', stepUpRes.body.stepUpToken)
      .send({
        userId: u.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c_disp_${baseSeed}`, name: 'Disposable', email: 'evil@mailinator.com' }],
        transactions: [],
      });
    expect(mergeDisposable.status).toBe(400);
  });

  it('[#13 & #14a] blocks toggling dueDate presence on edit-direct and blocks fake/unauthorized debt reminders', async () => {
    const cred = await createUser('rem13c', baseSeed + 38);
    const deb = await createUser('rem13d', baseSeed + 39);
    const stranger = await createUser('rem13s', baseSeed + 40);
    await makeFriends(cred, deb);

    // #13 Direct cashflow without dueDate cannot be edited to add a dueDate
    const dirTxId = `tx_dir_nodate_${baseSeed}`;
    const bkpRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        userId: cred.user.id,
        accountId: cred.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c_loc_dir_${baseSeed}`, name: 'Local Friend', isLocal: true }],
        transactions: [
          {
            id: dirTxId,
            contactId: `c_loc_dir_${baseSeed}`,
            contactName: 'Local Friend',
            isDirectDebt: true,
            isDirectCashflow: true,
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(bkpRes.status).toBe(200);

    const toggleDueRes = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        userId: cred.user.id,
        accountId: cred.user.id,
        transactionId: dirTxId,
        updates: {
          dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        },
      });
    expect(toggleDueRes.status).toBe(400);
    expect(toggleDueRes.body.invalidDueDate).toBe(true);

    // #14a Fake debt reminders
    // Non-friend and non-existent target return uniform 403 notFriends:true
    const nonFriendRem = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ senderUsername: cred.username, targetUsername: stranger.username });
    expect(nonFriendRem.status).toBe(403);
    expect(nonFriendRem.body.notFriends).toBe(true);

    const missingUserRem = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ senderUsername: cred.username, targetUsername: `no_such_user_${baseSeed}` });
    expect(missingUserRem.status).toBe(403);
    expect(missingUserRem.body.notFriends).toBe(true);

    // Friends with NO open debt -> 400
    const noDebtRem = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ senderUsername: cred.username, targetUsername: deb.username });
    expect(noDebtRem.status).toBe(400);

    // Create confirmed debt (cred lent deb $50 -> cred is creditor, deb is debtor)
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ userId: cred.user.id, walletCash: 200, currency: 'USD' });
    const remDebtId = `tx_rem_open_${baseSeed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({
        senderUserId: cred.user.id,
        senderUsername: cred.username,
        targetUsername: deb.username,
        transaction: {
          id: remDebtId,
          contactName: deb.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    const confRem = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${deb.token}`)
      .send({
        transactionId: remDebtId,
        senderUsername: cred.username,
        responderUsername: deb.username,
        actionType: 'CONFIRM',
      });
    expect(confRem.status).toBe(200);

    // Debtor trying to send reminder to creditor MUST be rejected (403)
    const debtorRem = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${deb.token}`)
      .send({ transactionId: remDebtId, senderUsername: deb.username, targetUsername: cred.username });
    expect(debtorRem.status).toBe(403);

    // Settled debt cannot receive reminders (settle then remind -> 400)
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${deb.token}`)
      .send({ userId: deb.user.id, walletCash: 200, currency: 'USD' });
    const setRes = await request(app)
      .post('/api/transactions/settle')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ transactionId: remDebtId, actorUsername: cred.username });
    expect(setRes.status).toBe(200);

    const settledRem = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${cred.token}`)
      .send({ transactionId: remDebtId, senderUsername: cred.username, targetUsername: deb.username });
    expect(settledRem.status).toBe(400);
  });
});
