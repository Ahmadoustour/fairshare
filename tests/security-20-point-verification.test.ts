import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import {
  app,
  canActForUser,
  deepSanitize,
  buildOtpEmailContent,
  buildLoginSecurityAlertEmailContent,
  doesLedgerKeyBelongToKeys,
  getOtpFromCloudflare,
  saveOtpToCloudflare,
  txWriteRateLimitStore,
} from '../api/index.ts';
import { hashLockSecret, verifyLockSecret } from '../src/utils/biometrics';
import { apiService, saveLocalCredential, removeLocalCredential } from '../src/services/apiService';
import { storageService, unprotectLocalStorageValue } from '../src/services/storageService';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-Test'): Promise<string> {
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

async function createUser(prefix: string, seed: number, verifyEmail = true) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
    .send({
      name: `Name ${prefix} ${seed}`,
      username,
      email,
      password,
      botToken,
    });
  expect(reg.status).toBe(201);
  expect(reg.body.token).toMatch(/^fs_tok_/);

  const token = reg.body.token as string;
  const user = reg.body.user;

  if (verifyEmail) {
    const otpReq = await request(app)
      .post('/api/auth/send-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ userId: user.id, email });
    expect(otpReq.status).toBe(200);
    const otpConf = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ userId: user.id, email, otp: otpReq.body.code });
    expect(otpConf.status).toBe(200);
    expect(otpConf.body.user.emailVerified).toBe(true);
    user.emailVerified = true;
  }

  return { user, token, email, username, password };
}

async function makeFriends(
  a: Awaited<ReturnType<typeof createUser>>,
  b: Awaited<ReturnType<typeof createUser>>
) {
  const fr = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ senderUsername: a.username, targetUsername: b.username });
  expect([200, 201]).toContain(fr.status);
  const frId = fr.body.request?.id || fr.body.id;
  const resp = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({ requestId: frId, action: 'ACCEPT', username: b.username });
  expect(resp.status).toBe(200);
}

describe('FairShare 20-Point Security Verification Suite (Critical, High, Medium, Low)', () => {
  const seed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  // =========================================================================
  // CRITICAL 1: Password Takeover in POST /api/auth/change-password
  // =========================================================================
  it('[Item 1] blocks cross-user OR-lookup & conflicting identifier takeover on /api/auth/change-password', async () => {
    const [attacker, victim] = await Promise.all([
      createUser('c1att', seed + 1),
      createUser('c1vic', seed + 2),
    ]);

    // Attacker passes own userId + own oldPassword, but victim username or email
    const conflictUsername = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        username: victim.username,
        oldPassword: attacker.password,
        newPassword: 'Hacked!Password999',
        confirmPassword: 'Hacked!Password999',
      });
    expect(conflictUsername.status).toBe(403);

    const conflictEmail = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${attacker.token}`)
      .send({
        userId: attacker.user.id,
        email: victim.email,
        oldPassword: attacker.password,
        newPassword: 'Hacked!Password999',
        confirmPassword: 'Hacked!Password999',
      });
    expect(conflictEmail.status).toBe(403);

    // Wrong oldPassword on caller fails cleanly (401)
    const wrongOld = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${attacker.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: attacker.user.id,
        oldPassword: 'Wrong!OldPassword1',
        newPassword: 'Hacked!Password999',
        confirmPassword: 'Hacked!Password999',
      });
    expect(wrongOld.status).toBe(401);

    // Victim's original password must still log in
    const victimLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: victim.username, password: victim.password });
    expect(victimLogin.status).toBe(200);
  });

  // =========================================================================
  // CRITICAL 2: Unauthenticated Takeover in POST /api/auth/reset-password-with-otp
  // =========================================================================
  it('[Item 2] binds reset-password-with-otp strictly to pendingReset owner and rejects conflicting identifiers/username fallback', async () => {
    const [owner, victim] = await Promise.all([
      createUser('c2own', seed + 3),
      createUser('c2vic', seed + 4),
    ]);

    const otpReq = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ userId: owner.user.id, email: owner.email, username: owner.username });
    expect(otpReq.status).toBe(200);
    const otp = otpReq.body.code as string;
    expect(otp).toBeTruthy();

    // Passing owner email/otp while targeting victim userId -> 403
    const mismatchUid = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: victim.user.id,
        email: owner.email,
        otp,
        newPassword: 'Evil!Password888',
        confirmPassword: 'Evil!Password888',
      });
    expect(mismatchUid.status).toBe(403);

    // Passing owner userId/email/otp with victim username OR fallback -> 403
    const mismatchUsername = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: owner.user.id,
        email: owner.email,
        username: victim.username,
        otp,
        newPassword: 'Evil!Password888',
        confirmPassword: 'Evil!Password888',
      });
    expect(mismatchUsername.status).toBe(403);

    // Passing victim email with owner userId -> 403
    const mismatchEmail = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: owner.user.id,
        email: victim.email,
        otp,
        newPassword: 'Evil!Password888',
        confirmPassword: 'Evil!Password888',
      });
    expect(mismatchEmail.status).toBe(403);

    // Victim's password remains unchanged
    const victimLogin = await request(app)
      .post('/api/auth/login')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({ identifier: victim.username, password: victim.password });
    expect(victimLogin.status).toBe(200);
  });

  // =========================================================================
  // CRITICAL 3: Email-Change Takeover in send-email-change-otp & verify-email-change
  // =========================================================================
  it('[Item 3] blocks multi-identifier conflicts, local sub-account fallback, and passwordless OTP dispatch on unverified accounts', async () => {
    const [unverified, victim] = await Promise.all([
      createUser('c3unv', seed + 5, false),
      createUser('c3vic', seed + 6, true),
    ]);

    // 1. Conflicting IDs on send-email-change-otp (own userId + victim currentEmail/username) -> 403
    const conflictSend = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverified.token}`)
      .send({
        userId: unverified.user.id,
        username: victim.username,
        currentEmail: victim.email,
        newEmail: `hijack_${seed}@example.com`,
        password: unverified.password,
      });
    expect(conflictSend.status).toBe(403);

    // 2. Non-existent local sub-account ID must NOT fall through to unrelated account
    const fakeSubRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverified.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: `sub_local_only_${seed}`,
        newEmail: `subhijack_${seed}@example.com`,
        password: unverified.password,
      });
    expect([403, 404]).toContain(fakeSubRes.status);
    expect(fakeSubRes.body.code).toBeUndefined();

    // 3. Unverified account MUST supply valid password before OTP can be dispatched to newEmail
    const noPassRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverified.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: unverified.user.id,
        currentEmail: unverified.email,
        newEmail: `unv_next_${seed}@example.com`,
      });
    expect(noPassRes.status).toBe(401);
    expect(noPassRes.body.requiresPassword).toBe(true);
    expect(noPassRes.body.code).toBeUndefined();

    const wrongPassRes = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverified.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: unverified.user.id,
        currentEmail: unverified.email,
        newEmail: `unv_next_${seed}@example.com`,
        password: 'Wrong!Password123',
      });
    expect(wrongPassRes.status).toBe(401);

    // 4. With valid password, OTP is generated; verify-email-change still rejects conflicting IDs
    const okSend = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverified.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: unverified.user.id,
        currentEmail: unverified.email,
        newEmail: `unv_next_${seed}@example.com`,
        password: unverified.password,
      });
    expect(okSend.status).toBe(200);
    expect(okSend.body.code).toBeTruthy();

    const conflictVerify = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${unverified.token}`)
      .send({
        userId: unverified.user.id,
        username: victim.username,
        otp: okSend.body.code,
        newEmail: `unv_next_${seed}@example.com`,
      });
    expect(conflictVerify.status).toBe(403);
  });

  // =========================================================================
  // CRITICAL 4: Unilateral Settlement / Partial Settle / Accounting IDOR
  // =========================================================================
  it('[Item 4] prevents unilateral debtor settle/reduction, partial-settle zeroing, pending/mod settle, and enforces step-up & participant checks', async () => {
    const [creditor, debtor, outsider] = await Promise.all([
      createUser('c4cr', seed + 7),
      createUser('c4db', seed + 8),
      createUser('c4out', seed + 9),
    ]);
    await makeFriends(creditor, debtor);
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, walletCash: 500, currency: 'USD' });

    // Create confirmed debt: creditor lent 100 EUR to debtor
    const debtId = `tx_c4_main_${seed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: debtId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'EUR',
          amountInUSD: 108.7,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        responderUsername: debtor.username,
        senderUsername: creditor.username,
        actionType: 'CONFIRM',
        transactionId: debtId,
      });

    // Debtor unilateral settle attempts MUST fail with 403 across all settlement endpoints
    const dSettle = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ transactionId: debtId, payerUsername: debtor.username, amount: 40 });
    expect(dSettle.status).toBe(403);
    expect(dSettle.body.debtorDirectSettleForbidden).toBe(true);

    const dPartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ debtTransactionId: debtId, payerUsername: debtor.username, paymentAmount: 20 });
    expect(dPartial.status).toBe(403);

    const dTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: debtId,
        debtCurrency: 'EUR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 20,
        payerUsername: debtor.username,
      });
    expect(dTri.status).toBe(403);
    expect(dTri.body.debtorDirectSettleForbidden).toBe(true);

    const dMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 20,
        debtTransactionIds: [debtId],
      });
    expect(dMulti.status).toBe(403);
    expect(dMulti.body.debtorDirectSettleForbidden).toBe(true);

    // Creditor partial settle via /api/ledger/settle (40 out of 100 EUR) MUST NOT set settled=true or remainingAmount=0
    const cPartSettle = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ transactionId: debtId, amount: 40 });
    expect(cPartSettle.status).toBe(200);
    expect(cPartSettle.body.settled).toBe(false);
    expect(cPartSettle.body.remainingAmount).toBe(60);

    // Creditor tri-currency settle partially pays ~20 EUR and credits creditor walletCash
    const cTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtId,
        debtCurrency: 'EUR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 20,
      });
    expect(cTri.status).toBe(200);
    expect(cTri.body.isSettled).toBe(false);
    expect(cTri.body.remainingAmount).toBeGreaterThan(0);

    const crRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .query({ userId: creditor.user.id, accountId: creditor.user.id, mode: 'ONLINE' });
    expect(crRestore.status).toBe(200);
    expect(Number(crRestore.body.walletCash || 0)).toBeGreaterThan(0);

    // Pending transaction cannot be settled/partially repaid/tri-settled
    const pendingTxId = `tx_c4_pend_${seed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: pendingTxId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          amountInUSD: 50,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

    expect((await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: pendingTxId, paymentAmount: 10 })).status).toBe(400);
    expect((await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: pendingTxId, debtCurrency: 'USD', settlementCurrency: 'USD', accountLedgerCurrency: 'USD', paymentAmountInB: 10 })).status).toBe(400);

    // Debtor unilateral settle-multi-debt WITHOUT debtTransactionIds MUST also fail (403)
    const fullDebtId = `tx_c4_full_${seed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: fullDebtId,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          amountInUSD: 100,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        responderUsername: debtor.username,
        senderUsername: creditor.username,
        actionType: 'CONFIRM',
        transactionId: fullDebtId,
      });

    const dMultiNoIds = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 100,
      });
    expect(dMultiNoIds.status).toBe(403);
    expect(dMultiNoIds.body.debtorDirectSettleForbidden).toBe(true);

    // Creditor full settle (100 of 100) marks settled=true & remainingAmount=0, and second settle is rejected (409)
    const fullSettleRes = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ transactionId: fullDebtId, amount: 100 });
    expect(fullSettleRes.status).toBe(200);
    expect(fullSettleRes.body.settled).toBe(true);
    expect(fullSettleRes.body.remainingAmount).toBe(0);

    const doubleSettleRes = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ transactionId: fullDebtId, amount: 10 });
    expect([400, 409]).toContain(doubleSettleRes.status);

    // Pending amount modification blocks partial-repayment and tri-currency-settle (409 Conflict)
    const modProp = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: debtId,
        actorUsername: debtor.username,
        counterpartyUsername: creditor.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 150,
        currency: 'EUR',
      });
    expect(modProp.status).toBe(200);
    expect((await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: debtId, paymentAmount: 10 })).status).toBe(409);
    expect((await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: debtId, debtCurrency: 'EUR', settlementCurrency: 'USD', accountLedgerCurrency: 'USD', paymentAmountInB: 10 })).status).toBe(409);

    //Outsider multi-debt IDOR: outsider sends their own payer/recipient with victim debtId in debtTransactionIds -> 403
    await makeFriends(creditor, outsider);
    const outMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${outsider.token}`)
      .send({
        payerUsername: outsider.username,
        recipientUsername: creditor.username,
        paymentAmount: 20,
        debtTransactionIds: [debtId],
      });
    expect(outMulti.status).toBe(403);

    // Step-up check on partial-repayment & tri-currency-settle when PIN is configured
    const credPinSet = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, pinCode: '4321', currentPassword: creditor.password });
    expect(credPinSet.status).toBe(200);
    const stepPr = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: debtId, paymentAmount: 10 });
    expect(stepPr.status).toBe(403);
    expect(stepPr.body.stepUpRequired).toBe(true);

    const stepTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ debtTransactionId: debtId, debtCurrency: 'EUR', settlementCurrency: 'USD', accountLedgerCurrency: 'USD', paymentAmountInB: 10 });
    expect(stepTri.status).toBe(403);
    expect(stepTri.body.stepUpRequired).toBe(true);
  });

  // =========================================================================
  // CRITICAL 5: 24-Hour Security Freeze Across All Financial & Account Routes
  // =========================================================================
  it('[Item 5] enforces 24h sensitiveActionLockUntil across all financial, sync, modification, deletion, and export endpoints after password change', async () => {
    const fz = await createUser('c5fz', seed + 10);
    const chRes = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${fz.token}`)
      .send({
        userId: fz.user.id,
        oldPassword: fz.password,
        newPassword: 'Fr3sh!Password999',
        confirmPassword: 'Fr3sh!Password999',
      });
    expect(chRes.status).toBe(200);
    expect(chRes.body.inCoolDown).toBe(true);
    const newTok = chRes.body.token as string;

    const frozenCalls: Array<{ path: string; body: any }> = [
      { path: '/api/ledger/settle', body: { transactionId: 'tx_fz_1' } },
      { path: '/api/transactions/partial-repayment', body: { debtTransactionId: 'tx_fz_1', paymentAmount: 10 } },
      { path: '/api/transactions/settle-multi-debt', body: { payerUsername: fz.username, recipientUsername: 'peer_x', paymentAmount: 10 } },
      { path: '/api/debts/netting', body: { userA: fz.username, userB: 'peer_x' } },
      { path: '/api/transactions/tri-currency-settle', body: { debtTransactionId: 'tx_fz_1', paymentAmountInB: 10 } },
      { path: '/api/transactions/delete-direct', body: { userId: fz.user.id, transactionId: 'tx_fz_1' } },
      { path: '/api/transactions/edit-direct', body: { userId: fz.user.id, transactionId: 'tx_fz_1', updates: { note: 'x' } } },
      { path: '/api/transactions/modify-debt', body: { transactionId: 'tx_fz_1', actorUsername: fz.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 20 } },
      { path: '/api/transactions/extend-debt', body: { transactionId: 'tx_fz_1', requestedBy: fz.username, actionType: 'REQUEST_EXTENSION', newDueDate: '2028-01-01' } },
      { path: '/api/sync/wallet-cash', body: { userId: fz.user.id, walletCash: 100 } },
      { path: '/api/sync/backup', body: { userId: fz.user.id, accountId: fz.user.id, mode: 'ONLINE', contacts: [], transactions: [] } },
      { path: '/api/sync/backup-merge', body: { userId: fz.user.id, accountId: fz.user.id, mode: 'ONLINE', contacts: [], transactions: [] } },
      { path: '/api/transactions/sync-batch', body: { userId: fz.user.id, transactions: [] } },
      { path: '/api/export-backup', body: { userId: fz.user.id } },
      { path: '/api/auth/delete-account/request-otp', body: { userId: fz.user.id, password: 'Fr3sh!Password999' } },
      { path: '/api/auth/delete-account', body: { userId: fz.user.id, password: 'Fr3sh!Password999', secureDelete: true } },
    ];

    for (const c of frozenCalls) {
      const res = await request(app)
        .post(c.path)
        .set('Authorization', `Bearer ${newTok}`)
        .send(c.body);
      expect(res.status).toBe(403);
      expect(res.body.sensitiveActionFrozen).toBe(true);
      expect(res.body.inCoolDown).toBe(true);
    }
  });

  // =========================================================================
  // HIGH 6–9: Profile Security Locks, Delete-Account IDOR, Edit/Delete accountId IDOR, Backup Integrity
  // =========================================================================
  it('[Items 6-9] secures update-profile locks, delete-account OR-IDOR, edit/delete-direct accountId IDOR, and client state merging', async () => {
    const [uA, uB] = await Promise.all([
      createUser('h6a', seed + 11),
      createUser('h6b', seed + 12),
    ]);

    // [Item 6] update-profile: block direct email change & protect existing lock fields & reject conflicting identifiers
    const directEmailUpd = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, email: `direct_hijack_${seed}@example.com` });
    expect([400, 403]).toContain(directEmailUpd.status);
    const meAfterEmailTry = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${uA.token}`);
    expect(meAfterEmailTry.body.user.email).toBe(uA.email);

    const conflictProf = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, username: uB.username, name: 'Hijack' });
    expect(conflictProf.status).toBe(403);

    // Initial PIN setup without currentPassword is blocked (403 requiresPassword)
    const setPinNoPwd = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, pinCode: '2468' });
    expect(setPinNoPwd.status).toBe(403);
    expect(setPinNoPwd.body.requiresPassword).toBe(true);

    // Configure initial PIN with currentPassword -> succeeds
    const setPin = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, pinCode: '2468', currentPassword: uA.password });
    expect(setPin.status).toBe(200);

    // Trying to clear or change existing PIN without password or UPDATE_SECURITY_LOCK stepUpToken fails (403 stepUpRequired)
    const clearPinNoProof = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, pinCode: '' });
    expect(clearPinNoProof.status).toBe(403);
    expect(clearPinNoProof.body.stepUpRequired).toBe(true);

    // With password proof, changing PIN succeeds
    const changePinOk = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, pinCode: '1357', currentPassword: uA.password });
    expect(changePinOk.status).toBe(200);

    // [Item 7] delete-account preflight / request-otp / delete-account reject mixed identifiers & fake sub-account fallback
    for (const delPath of ['/api/auth/delete-account/preflight', '/api/auth/delete-account/request-otp', '/api/auth/delete-account']) {
      const mixed = await request(app)
        .post(delPath)
        .set('Authorization', `Bearer ${uB.token}`)
        .send({ userId: uB.user.id, username: uA.username, password: uB.password, secureDelete: true });
      expect(mixed.status).toBe(403);

      const fakeSub = await request(app)
        .post(delPath)
        .set('Authorization', `Bearer ${uB.token}`)
        .send({ userId: `sub_fake_${seed}`, password: uB.password, secureDelete: true });
      expect([403, 404]).toContain(fakeSub.status);
    }

    // [Item 8] accountId IDOR on delete-direct & edit-direct + step-up on edit-direct
    const foreignDel = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({ userId: uB.user.id, accountId: uA.user.id, transactionId: 'tx_x' });
    expect(foreignDel.status).toBe(403);

    const foreignEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({ userId: uB.user.id, accountId: uA.user.id, transactionId: 'tx_x', updates: { note: 'evil' } });
    expect(foreignEdit.status).toBe(403);

    // uA has PIN configured -> edit-direct enforces stepUpRequired
    const editNoStep = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, accountId: uA.user.id, transactionId: 'tx_x', updates: { note: 'ok' } });
    expect(editNoStep.status).toBe(403);
    expect(editNoStep.body.stepUpRequired).toBe(true);

    // [Item 9] Untrusted client state in backup / backup-merge / sync-batch cannot promote PENDING_APPROVAL -> CONFIRMED or settle peer debt
    await makeFriends(uA, uB);
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, walletCash: 500, currency: 'USD' });
    const peerTxId = `tx_h9_peer_${seed}`;
    const createPeerPayload = {
      senderUserId: uA.user.id,
      senderUsername: uA.username,
      targetUsername: uB.username,
      transaction: {
        id: peerTxId,
        contactName: uB.username,
        flowType: 'YOU_GAVE_THEM',
        signedAmount: -200,
        originalAmount: 200,
        originalCurrency: 'USD',
        amountInUSD: 200,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      },
    };
    const createNoStep = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send(createPeerPayload);
    expect(createNoStep.status).toBe(403);
    expect(createNoStep.body.stepUpRequired).toBe(true);

    const createStepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, action: 'CREATE_TRANSACTION', pinCode: '1357' });
    expect(createStepRes.status).toBe(200);
    const createOk = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ ...createPeerPayload, stepUpToken: createStepRes.body.stepUpToken });
    expect(createOk.status).toBe(200);

    // Attacker (uA) tries /api/sync/backup with client-forged status='CONFIRMED' and settled=true
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: peerTxId,
            senderUsername: uA.username,
            targetUsername: uB.username,
            contactName: uB.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: true,
            remainingAmount: 0,
          },
        ],
      });

    const afterForgedBackup = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const restoredTx = (afterForgedBackup.body.transactions || []).find((t: any) => t.id === peerTxId || t.originalTxId === peerTxId);
    expect(restoredTx).toBeTruthy();
    expect(restoredTx.status).toBe('PENDING_APPROVAL');
    expect(restoredTx.settled).not.toBe(true);

    // backup-merge also cannot unilaterally settle an unconfirmed/unpaid server peer debt
    await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: peerTxId,
            senderUsername: uA.username,
            targetUsername: uB.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: true,
            remainingAmount: 0,
          },
        ],
      });
    const afterMerge = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const mergedTx = (afterMerge.body.transactions || []).find((t: any) => t.id === peerTxId || t.originalTxId === peerTxId);
    expect(mergedTx.status).toBe('PENDING_APPROVAL');
    expect(mergedTx.settled).not.toBe(true);

    // sync-batch ignores forged peer CONFIRMED tx from uB trying to inject a credit against uA
    const forgedBatchId = `tx_forged_batch_${seed}`;
    await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        userId: uB.user.id,
        accountId: uB.user.id,
        mode: 'ONLINE',
        transactions: [
          {
            id: forgedBatchId,
            senderUsername: uB.username,
            targetUsername: uA.username,
            signedAmount: -9999,
            originalAmount: 9999,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
    const aAfterBatch = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    expect((aAfterBatch.body.transactions || []).some((t: any) => t.id === forgedBatchId)).toBe(false);

    // Existing unsettled direct tx CANNOT be forged into a confirmed peer tx or snapshot via backup / backup-merge / sync-batch
    const directTamperId = `tx_dir_tamper_${seed}`;
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c-local-${seed}`, name: 'DirectLocal', mode: 'ONLINE' }],
        transactions: [
          {
            id: directTamperId,
            contactName: 'DirectLocal',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
            remainingAmount: 50,
          },
        ],
      });

    const forgedUpgradePayload = {
      id: directTamperId,
      contactName: uB.username,
      senderUsername: uA.username,
      targetUsername: uB.username,
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      isDirectDebt: false,
      isDirectCashflow: false,
      confirmedBy: uB.username,
      isDeletedPeerSnapshot: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
      remainingAmount: 50,
    };

    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [{ id: `c-local-${seed}`, name: 'DirectLocal', mode: 'ONLINE' }],
        transactions: [forgedUpgradePayload],
      });
    await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [forgedUpgradePayload],
      });
    await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        transactions: [forgedUpgradePayload],
      });

    const afterDirectTamper = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const preservedDirect = (afterDirectTamper.body.transactions || []).find((t: any) => t.id === directTamperId);
    expect(preservedDirect).toBeTruthy();
    expect(preservedDirect.isDirectDebt).toBe(true);
    expect(preservedDirect.confirmedBy).toBeUndefined();
    expect(preservedDirect.isDeletedPeerSnapshot).toBeUndefined();
  });

  // =========================================================================
  // HIGH 10: Production Detection, package.json start, Secret Bot Auth & Test Endpoint Lock
  // =========================================================================
  it('[Item 10] blocks test routes, delete-all-accounts, test cleanup & static live-bot spoofing in production runtime', async () => {
    const u = await createUser('h10', seed + 13);
    const origVercel = process.env.VERCEL_ENV;
    const origNodeEnv = process.env.NODE_ENV;
    const origSecret = process.env.LIVE_TEST_BOT_SECRET;
    try {
      process.env.VERCEL_ENV = 'production';
      process.env.NODE_ENV = 'production';
      process.env.LIVE_TEST_BOT_SECRET = 'Super_Secret_Live_Bot_Key_123456';

      // Static headers/user-agent WITHOUT valid LIVE_TEST_BOT_SECRET are rejected on test routes & bot bypass
      expect([403, 404]).toContain(
        (await request(app).post('/api/test/reset').set('User-Agent', 'FairShare-Live-Bot').send({})).status
      );
      expect([403, 404]).toContain(
        (await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.token}`).send({ userId: u.user.id, walletCash: 999 })).status
      );
      expect((await request(app).post('/api/auth/delete-all-accounts').send({ secret: 'anything' })).status).toBe(403);
      expect((await request(app).post('/api/auth/delete-account').send({ userId: u.user.id })).status).toBe(401);

      // Spoofed User-Agent botToken 'test_bot' without matching secret must fail (403)
      const spoofedReg = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', 'FairShare-Live-Bot')
        .send({
          name: 'Spoof Bot',
          username: `spoof_${seed}`,
          email: `spoof_${seed}@example.com`,
          password: 'Str0ng!Password123',
          botToken: 'test_bypass',
        });
      expect(spoofedReg.status).toBe(403);

      // Wrong x-live-test-secret header must not authorize /api/test/reset
      expect([403, 404]).toContain(
        (await request(app).post('/api/test/reset').set('x-live-test-secret', 'Wrong_Secret_Value_12345').send({})).status
      );
    } finally {
      if (origVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = origVercel;
      if (origNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = origNodeEnv;
      if (origSecret === undefined) delete process.env.LIVE_TEST_BOT_SECRET;
      else process.env.LIVE_TEST_BOT_SECRET = origSecret;
    }
  });

  // =========================================================================
  // HIGH 11: Client Storage Scrubbing, WebAuthn ECDSA Keys & Lock Hashing
  // =========================================================================
  it('[Item 11] keeps auth tokens out of localStorage, scrubs credential stores, and hashes locks with salted SHA-256 & WebCrypto', async () => {
    const lsStore = new Map<string, string>();
    const prevLs = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      getItem: (k: string) => (lsStore.has(k) ? lsStore.get(k)! : null),
      setItem: (k: string, v: string) => { lsStore.set(k, String(v)); },
      removeItem: (k: string) => { lsStore.delete(k); },
      clear: () => { lsStore.clear(); },
    };

    try {
      lsStore.set('fairshare_user_credentials_v1', JSON.stringify({ alice: 'secret' }));
      saveLocalCredential('alice', 'secret');
      expect(lsStore.get('fairshare_user_credentials_v1')).toBeUndefined();

      lsStore.set('fairshare_user_credentials_v1', JSON.stringify({ alice: 'secret' }));
      removeLocalCredential('alice');
      expect(lsStore.get('fairshare_user_credentials_v1')).toBeUndefined();

      apiService.saveSession(
        { id: 'usr_mem_1', name: 'Mem', username: 'memuser', email: 'mem@example.com' } as any,
        'fs_tok_memory_only_123456'
      );
      expect(apiService.getCurrentSession()?.token).toBe('fs_tok_memory_only_123456');
      apiService.updateSessionUser({ name: 'Mem Updated' });
      expect(apiService.getCurrentSession()?.token).toBe('fs_tok_memory_only_123456');
      for (const val of lsStore.values()) {
        expect(val).not.toContain('fs_tok_');
      }
      apiService.clearSession();

      // storageService default settings & saveSettings never persist plaintext pinCode/patternPath when hashed
      const defaultSettings = storageService.getSettings('usr_mem_1', 'ONLINE');
      expect(defaultSettings.security?.pinCode).toBeUndefined();
      expect(defaultSettings.security?.patternPath).toBeUndefined();

      const hPin = await hashLockSecret('8520');
      const hPat = await hashLockSecret(JSON.stringify([0, 1, 2, 5]));
      storageService.saveSettings(
        {
          ...defaultSettings,
          security: {
            isEnabled: true,
            method: 'pin',
            pinHash: hPin,
            patternHash: hPat,
            pinCode: '8520',
            patternPath: [0, 1, 2, 5],
            biometricsEnabled: false,
            hideBalances: false,
          },
        },
        'usr_mem_1',
        'ONLINE'
      );
      const savedSettingsRaw = lsStore.get('fairshare_settings_usr_mem_1_ONLINE') || '';
      expect(savedSettingsRaw.startsWith('fs_enc_v2:') || savedSettingsRaw.startsWith('fs_aes_v1:')).toBe(true);
      const savedSettingsPlain = unprotectLocalStorageValue('fairshare_settings_usr_mem_1_ONLINE', savedSettingsRaw);
      expect(savedSettingsPlain).not.toContain('"pinCode"');
      expect(savedSettingsPlain).not.toContain('"patternPath"');
      expect(savedSettingsPlain).toContain('pbkdf2$100000$');
    } finally {
      if (prevLs === undefined) delete (globalThis as any).localStorage;
      else (globalThis as any).localStorage = prevLs;
    }

    const h = await hashLockSecret('8520');
    expect(h).toMatch(/^pbkdf2\$100000\$/);
    expect(await verifyLockSecret('8520', h)).toBe(true);
    expect(await verifyLockSecret('0000', h)).toBe(false);
    expect(await verifyLockSecret('', h)).toBe(false);
    expect(await verifyLockSecret('8520', `${h.slice(0, -1)}${h.endsWith('a') ? 'b' : 'a'}`)).toBe(false);
    expect(await verifyLockSecret('8520', 'wsh$malformed')).toBe(false);
    expect(await verifyLockSecret('0000', undefined)).toBe(false);
    expect(await verifyLockSecret('1234', 'plaintext_without_prefix')).toBe(false);
  });

  // =========================================================================
  // MEDIUM 12–18: Reserved Usernames, OTP Fallback, DeepSanitize, Path Norm, Escaping, CORS, Leak/Checksums
  // =========================================================================
  it('[Items 12-18] enforces reserved usernames, ledger key isolation, strict sanitization, normalized write limits, HTML escaping, strict CORS, and backup SHA-256', async () => {
    // [Item 12] Reserved usernames (including usr/sub/user prefixes) rejected + strict doesLedgerKeyBelongToKeys
    const botTok = await getBotToken();
    for (const reservedName of ['acc', 'usr', 'sub', 'user']) {
      const resUname = await request(app)
        .post('/api/auth/register-init')
        .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
        .send({
          name: 'Reserved User',
          username: reservedName,
          email: `reserved_${reservedName}_${seed}@example.com`,
          password: 'Str0ng!Password123',
          botToken: botTok,
        });
      expect(resUname.status).toBe(400);
    }

    expect(doesLedgerKeyBelongToKeys('usr_123_acc_current_ONLINE', undefined, new Set(['usr_123']))).toBe(true);
    expect(doesLedgerKeyBelongToKeys('usr_999_acc_current_ONLINE', undefined, new Set(['usr_123']))).toBe(false);
    expect(doesLedgerKeyBelongToKeys('usr_999_acc_current_ONLINE', undefined, new Set(['acc']))).toBe(false);
    expect(doesLedgerKeyBelongToKeys('usr_999_acc_current_ONLINE', undefined, new Set(['usr']))).toBe(false);
    expect(doesLedgerKeyBelongToKeys('sub_999_acc_current_ONLINE', undefined, new Set(['sub']))).toBe(false);
    expect(doesLedgerKeyBelongToKeys('user_999_ONLINE', undefined, new Set(['user']))).toBe(false);

    // [Item 13] Cloudflare OTP storage enforces expiresAt & failedAttempts >= 5 without resetting TTL/attempts
    const cfMockStore = new Map<string, string>();
    const origFetch = globalThis.fetch;
    const prevEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CF_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CF_ACC: process.env.CLOUDFLARE_ACCOUNT_ID,
      CF_KV: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
    };
    const u13 = await createUser('m13', seed + 20);
    try {
      process.env.TEST_CLOUDFLARE = '1';
      process.env.CLOUDFLARE_API_TOKEN = 'cf_test_token';
      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf_test_acc';
      process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf_test_kv';

      (globalThis as any).fetch = async (url: string, init?: any) => {
        const uStr = String(url);
        const keyPart = decodeURIComponent(uStr.split('/values/')[1]?.split('?')[0] || '');
        const method = String(init?.method || 'GET').toUpperCase();
        if (method === 'PUT') {
          cfMockStore.set(keyPart, String(init?.body || ''));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === 'DELETE') {
          cfMockStore.delete(keyPart);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (!cfMockStore.has(keyPart)) {
          return new Response('', { status: 404 });
        }
        return new Response(cfMockStore.get(keyPart)!, { status: 200 });
      };

      await saveOtpToCloudflare('cf_exp_key', {
        otp: '111111',
        type: 'password_reset',
        expiresAt: Date.now() - 5000,
        failedAttempts: 0,
      });
      expect(await getOtpFromCloudflare('cf_exp_key')).toBeNull();

      cfMockStore.set('fairshare_otp_cf_noexp_key', JSON.stringify({ otp: '222222', type: 'password_reset' }));
      expect(await getOtpFromCloudflare('cf_noexp_key')).toBeNull();

      await saveOtpToCloudflare('cf_exh_key', {
        otp: '333333',
        type: 'password_reset',
        expiresAt: Date.now() + 60000,
        failedAttempts: 5,
      });
      expect(await getOtpFromCloudflare('cf_exh_key')).toBeNull();

      const validExp = Date.now() + 120000;
      await saveOtpToCloudflare('cf_valid_key', {
        otp: '444444',
        type: 'password_reset',
        expiresAt: validExp,
        failedAttempts: 2,
      });
      const gotValid = await getOtpFromCloudflare('cf_valid_key');
      expect(gotValid?.otp).toBe('444444');
      expect(gotValid?.expiresAt).toBe(validExp);
      expect(gotValid?.failedAttempts).toBe(2);

      // End-to-end: exhausted/expired cloud reset OTP is rejected (400) by /api/auth/reset-password-with-otp
      await saveOtpToCloudflare(u13.email, {
        otp: '654321',
        type: 'password_reset',
        email: u13.email,
        userId: u13.user.id,
        expiresAt: Date.now() - 2000,
        failedAttempts: 0,
      });
      const expCloudReset = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
        .send({
          userId: u13.user.id,
          email: u13.email,
          otp: '654321',
          newPassword: 'Cloud!Reset999',
          confirmPassword: 'Cloud!Reset999',
        });
      expect(expCloudReset.status).toBe(400);

      await saveOtpToCloudflare(u13.email, {
        otp: '654321',
        type: 'password_reset',
        email: u13.email,
        userId: u13.user.id,
        expiresAt: Date.now() + 120000,
        failedAttempts: 5,
      });
      const exhCloudReset = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
        .send({
          userId: u13.user.id,
          email: u13.email,
          otp: '654321',
          newPassword: 'Cloud!Reset999',
          confirmPassword: 'Cloud!Reset999',
        });
      expect(exhCloudReset.status).toBe(400);
    } finally {
      globalThis.fetch = origFetch;
      if (prevEnv.TEST_CLOUDFLARE === undefined) delete process.env.TEST_CLOUDFLARE;
      else process.env.TEST_CLOUDFLARE = prevEnv.TEST_CLOUDFLARE;
      if (prevEnv.CF_TOKEN === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = prevEnv.CF_TOKEN;
      if (prevEnv.CF_ACC === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = prevEnv.CF_ACC;
      if (prevEnv.CF_KV === undefined) delete process.env.CLOUDFLARE_KV_NAMESPACE_ID;
      else process.env.CLOUDFLARE_KV_NAMESPACE_ID = prevEnv.CF_KV;
    }

    // [Item 14] PRESERVED_AUTH_FIELDS exact set + prototype pollution stripping
    const payload: any = JSON.parse(
      '{"password":"P@ss<script>1","passengerNote":"<script>alert(1)</script>ok","token":"tok<abc>","monkeyKeyInfo":"<img src=x onerror=alert(1)>","__proto__":{"polluted":true}}'
    );
    const cleaned = deepSanitize(payload);
    expect(cleaned.password).toBe('P@ss<script>1');
    expect(cleaned.token).toBe('tok<abc>');
    expect(cleaned.passengerNote).not.toContain('<script');
    expect(cleaned.monkeyKeyInfo).not.toContain('onerror=');
    expect(({} as any).polluted).toBeUndefined();

    // [Item 15] Lowercase & trailing slash path normalization hits TX_WRITE_MUTATION_PATHS rate limit at exact threshold (13 allowed -> 14th gets 429)
    txWriteRateLimitStore.clear();
    for (let i = 0; i < 13; i++) {
      const r = await request(app)
        .post('/API/TRANSACTIONS/CREATE-ONLINE///')
        .set('x-real-ip', '198.51.100.42')
        .set('x-device-id', `norm_dev_${seed}`)
        .send({});
      expect(r.status).toBe(404);
    }
    const normLimited = await request(app)
      .post('/API/TRANSACTIONS/CREATE-ONLINE///')
      .set('x-real-ip', '198.51.100.42')
      .set('x-device-id', `norm_dev_${seed}_14`)
      .send({});
    expect(normLimited.status).toBe(429);
    expect(normLimited.body.rateLimitExceeded).toBe(true);

    // [Item 16] HTML escaping in buildLoginSecurityAlertEmailContent & buildOtpEmailContent
    const emailContent = buildLoginSecurityAlertEmailContent('<script>alert(1)</script>', '"><img onerror=alert(1)>', true);
    expect(emailContent.htmlBody).not.toContain('<script>');
    expect(emailContent.htmlBody).not.toContain('<img onerror');
    expect(emailContent.htmlBody).toContain('&lt;script&gt;');

    const otpEmail = buildOtpEmailContent(
      '<script>alert(1)</script>',
      '"><img src=x onerror=alert(1)>',
      '<b>ar</b>',
      '<svg onload=alert(1)>'
    );
    expect(otpEmail.htmlBody).not.toContain('<script>');
    expect(otpEmail.htmlBody).not.toContain('<img ');
    expect(otpEmail.htmlBody).not.toContain('<svg ');
    expect(otpEmail.htmlBody).not.toContain('<b>');
    expect(otpEmail.htmlBody).toContain('&lt;script&gt;');
    expect(otpEmail.htmlBody).toContain('&lt;svg');

    // [Item 17] Strict CORS denies wildcard subdomains AND X-Forwarded-Host spoofing when TRUST_PROXY is unset
    const prevTrustProxy = process.env.TRUST_PROXY;
    delete process.env.TRUST_PROXY;
    try {
      for (const evilOrigin of [
        'https://attacker-clone.vercel.app',
        'https://phishing-frame.scf.usercontent.goog',
        'https://evil.example.com',
      ]) {
        const corsRes = await request(app).get('/api/health').set('Origin', evilOrigin);
        expect(corsRes.headers['access-control-allow-origin']).toBeUndefined();
        expect(corsRes.headers['access-control-allow-credentials']).toBeUndefined();
      }

      // Spoofing X-Forwarded-Host must NOT whitelist Origin or bypass CSRF
      const spoofHostCors = await request(app)
        .get('/api/health')
        .set('Origin', 'https://evil.example.com')
        .set('X-Forwarded-Host', 'evil.example.com');
      expect(spoofHostCors.headers['access-control-allow-origin']).toBeUndefined();
      expect(spoofHostCors.headers['access-control-allow-credentials']).toBeUndefined();

      const spoofHostCsrf = await request(app)
        .post('/api/sync/wallet-cash')
        .set('Cookie', `fairshare_auth_token=${u13.token}`)
        .set('Origin', 'https://evil.example.com')
        .set('X-Forwarded-Host', 'evil.example.com')
        .send({ userId: u13.user.id, walletCash: 999 });
      expect(spoofHostCsrf.status).toBe(403);
      expect(spoofHostCsrf.body.csrfBlocked).toBe(true);
    } finally {
      if (prevTrustProxy !== undefined) process.env.TRUST_PROXY = prevTrustProxy;
    }

    // [Item 18] No leaked targetEmail/email/passwordHash on search/resolve/create-online; auth + ownership + SHA-256 checksum on validation routes
    const [u18, u18Peer] = await Promise.all([
      createUser('m18a', seed + 14),
      createUser('m18b', seed + 15),
    ]);
    await makeFriends(u18, u18Peer);

    const searchRes = await request(app)
      .get('/api/users/search')
      .set('Authorization', `Bearer ${u18.token}`)
      .query({ q: u18Peer.username });
    expect(searchRes.status).toBe(200);
    const peerHit = (searchRes.body.users || []).find((x: any) => x.id === u18Peer.user.id);
    expect(peerHit).toBeTruthy();
    expect(peerHit.email).toBeUndefined();
    expect(peerHit.passwordHash).toBeUndefined();

    const nonOwnerResolve = await request(app)
      .post('/api/auth/resolve-identifier')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({ identifier: u18Peer.username });
    expect(nonOwnerResolve.status).toBe(200);
    expect(nonOwnerResolve.body.email).toBeUndefined();
    expect(nonOwnerResolve.body.passwordHash).toBeUndefined();

    const seed18 = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({ userId: u18.user.id, walletCash: 200, currency: 'USD' });
    expect(seed18.status).toBe(200);

    const txRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({
        senderUserId: u18.user.id,
        senderUsername: u18.username,
        targetUsername: u18Peer.username,
        transaction: {
          id: `tx_m18_${seed}`,
          contactName: u18Peer.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -15,
          originalAmount: 15,
          originalCurrency: 'USD',
          amountInUSD: 15,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(txRes.status).toBe(200);
    expect(txRes.body.targetEmail).toBeUndefined();

    // validate-delete & validate-backup require auth (401), enforce ownership (403), accept owner even without userId
    expect((await request(app).post('/api/contacts/validate-delete').send({ netBalanceUSD: 0 })).status).toBe(401);
    expect((await request(app).post('/api/sync/validate-backup').send({ data: {} })).status).toBe(401);

    expect(
      (await request(app).post('/api/contacts/validate-delete').set('Authorization', `Bearer ${u18.token}`).send({ userId: u18Peer.user.id, netBalanceUSD: 0 })).status
    ).toBe(403);
    expect(
      (await request(app).post('/api/sync/validate-backup').set('Authorization', `Bearer ${u18.token}`).send({ userId: u18Peer.user.id, data: { transactions: [] } })).status
    ).toBe(403);

    const ownerValDel = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({ netBalanceUSD: 0, isLocal: true });
    expect(ownerValDel.status).toBe(200);
    expect(ownerValDel.body.canDelete).toBe(true);

    const validData = { contacts: [], transactions: [{ id: 't1', amount: 10 }] };
    const goodChecksum = crypto.createHash('sha256').update(JSON.stringify(validData), 'utf8').digest('hex');
    const okBkp = await request(app)
      .post('/api/sync/validate-backup')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({ backupContent: { data: validData, checksum: goodChecksum } });
    expect(okBkp.status).toBe(200);
    expect(okBkp.body.valid).toBe(true);

    const tamperedBkp = await request(app)
      .post('/api/sync/validate-backup')
      .set('Authorization', `Bearer ${u18.token}`)
      .send({ backupContent: { data: { contacts: [], transactions: [{ id: 't1', amount: 99999 }] }, checksum: goodChecksum } });
    expect(tamperedBkp.status).toBe(400);
    expect(tamperedBkp.body.valid).toBe(false);

    for (const badSum of ['not-hex', '', null]) {
      const badSumRes = await request(app)
        .post('/api/sync/validate-backup')
        .set('Authorization', `Bearer ${u18.token}`)
        .send({ backupContent: { data: validData, checksum: badSum } });
      expect(badSumRes.status).toBe(400);
      expect(badSumRes.body.tampered).toBe(true);
    }
  });

  // =========================================================================
  // LOW 19–20: Empty Identifier False in canActForUser & Closed security.rules
  // =========================================================================
  it('[Items 19-20] returns false on empty canActForUser identifiers at runtime and rejects unauthenticated simulation/test routes in prod', async () => {
    const u19 = await createUser('l19', seed + 21);
    const authUserObj = { ...u19.user, passwordHash: '' } as any;

    expect(await canActForUser(authUserObj, '')).toBe(false);
    expect(await canActForUser(authUserObj, '   ')).toBe(false);
    expect(await canActForUser(authUserObj, '@')).toBe(false);
    expect(await canActForUser(authUserObj, null)).toBe(false);
    expect(await canActForUser(authUserObj, undefined)).toBe(false);
    expect(await canActForUser(authUserObj, 'usr_unrelated_other')).toBe(false);
    expect(await canActForUser(authUserObj, u19.user.id)).toBe(true);
    expect(await canActForUser(authUserObj, u19.username)).toBe(true);

    const prevVercel = process.env.VERCEL_ENV;
    try {
      process.env.VERCEL_ENV = 'production';
      expect((await request(app).post('/api/test/reset').send({})).status).toBe(403);
      expect((await request(app).post('/api/test/backdate-user').send({ userId: u19.user.id })).status).toBe(403);
      const simRes = await request(app).get('/api/simulation/status');
      expect([401, 403, 404]).toContain(simRes.status);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
    }
  });
});
