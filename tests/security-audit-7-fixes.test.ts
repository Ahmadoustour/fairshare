import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { app } from '../api/index.ts';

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

async function getBotToken(ua = 'Mozilla/5.0 FairShare-Audit7'): Promise<string> {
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

async function createUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Audit7')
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

async function seedWallet(u: Awaited<ReturnType<typeof createUser>>, amount: number) {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${u.token}`)
    .send({ userId: u.user.id, walletCash: amount, currency: 'USD' });
  expect(res.status).toBe(200);
}

async function getWalletCash(u: Awaited<ReturnType<typeof createUser>>): Promise<number> {
  const res = await request(app)
    .get('/api/sync/restore')
    .set('Authorization', `Bearer ${u.token}`)
    .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
  expect(res.status).toBe(200);
  return Number(res.body.walletCash ?? res.body.ledger?.walletCash ?? 0);
}

describe('FairShare 7-Vulnerability Audit Remediation Regression Suite', () => {
  const baseSeed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  // =========================================================================
  // #1 Wallet Inflation via Local/Direct Tx Injection + delete-direct/edit-direct
  // =========================================================================
  it('[#1] blocks minting walletCash from $0 by deleting or upward-editing injected/spoofed direct txs', async () => {
    const u = await createUser('audit1_wal', baseSeed + 1);
    await seedWallet(u, 0);

    // Client attempts to inject fake EXPENSE + spoofed serverWalletApplied provenance
    const fakeExpId = `fake_exp_${baseSeed}`;
    const fakeIncId = `fake_inc_${baseSeed}`;
    const backup = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        walletCash: 0,
        contacts: [],
        transactions: [
          {
            id: fakeExpId,
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            originalAmount: 500,
            originalCurrency: 'USD',
            signedAmount: -500,
            mode: 'ONLINE',
            serverWalletApplied: true,
            serverWalletDelta: -500,
            serverWalletCurrency: 'USD',
            note: 'Injected expense',
          },
          {
            id: fakeIncId,
            flowType: 'INCOME',
            isDirectCashflow: true,
            originalAmount: 10,
            originalCurrency: 'USD',
            signedAmount: 10,
            mode: 'ONLINE',
            serverWalletApplied: true,
            serverWalletDelta: 10,
            serverWalletCurrency: 'USD',
            note: 'Injected income',
          },
        ],
      });
    expect(backup.status).toBe(200);

    // Deleting the injected expense must NOT refund/mint $500 into walletCash
    const delRes = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: fakeExpId,
      });
    expect(delRes.status).toBe(200);
    expect(await getWalletCash(u)).toBe(0);

    // Upward-editing an injected INCOME from $10 to $5000 must NOT mint $4990
    const editInc = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: fakeIncId,
        updates: {
          originalAmount: 5000,
          note: 'Inflated income',
        },
      });
    expect(editInc.status).toBe(200);
    expect(await getWalletCash(u)).toBe(0);

    // Chunked sync-batch also strips serverWalletApplied and must preserve $0 balance
    const fakeBatchId = `fake_batch_${baseSeed}`;
    const batchRes = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        batchId: `batch_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: fakeBatchId,
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            originalAmount: 300,
            originalCurrency: 'USD',
            signedAmount: -300,
            mode: 'ONLINE',
            serverWalletApplied: true,
            serverWalletDelta: -300,
            serverWalletCurrency: 'USD',
          },
        ],
      });
    expect(batchRes.status).toBe(200);

    const delBatch = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: fakeBatchId,
      });
    expect(delBatch.status).toBe(200);
    expect(await getWalletCash(u)).toBe(0);
  });

  // =========================================================================
  // #2 Counterparty Wallet Debit/Credit Inversion via settledDebtIds
  // =========================================================================
  it('[#2] blocks mixed-direction settledDebtIds and ensures creditor-initiated settledDebtIds debit debtor & credit creditor', async () => {
    const creditor = await createUser('audit2_cred', baseSeed + 10);
    const debtor = await createUser('audit2_debt', baseSeed + 11);
    await makeFriends(creditor, debtor);
    await seedWallet(creditor, 200);
    await seedWallet(debtor, 300);

    // Step 1: Creditor lends $100 to debtor (creditor -> debtor DEBT)
    const d1Id = `d1_${baseSeed}`;
    const lend = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: d1Id,
          contactName: debtor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(lend.status);

    const acc1 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: d1Id,
        actionType: 'CONFIRM',
        senderUsername: creditor.username,
        responderUsername: debtor.username,
      });
    expect(acc1.status).toBe(200);

    // Balances now: creditor = 100 (200-100), debtor = 400 (300+100)
    expect(await getWalletCash(creditor)).toBe(100);
    expect(await getWalletCash(debtor)).toBe(400);

    // Step 2: Debtor lends $40 back in reverse direction (debtor -> creditor DEBT)
    const d2Id = `d2_${baseSeed}`;
    const revLend = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUserId: debtor.user.id,
        senderUsername: debtor.username,
        targetUsername: creditor.username,
        transaction: {
          id: d2Id,
          contactName: creditor.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(revLend.status);

    const acc2 = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        transactionId: d2Id,
        actionType: 'CONFIRM',
        senderUsername: debtor.username,
        responderUsername: creditor.username,
      });
    expect(acc2.status).toBe(200);

    // Balances now: creditor = 140 (100+40), debtor = 360 (400-40)
    expect(await getWalletCash(creditor)).toBe(140);
    expect(await getWalletCash(debtor)).toBe(360);

    // Attack: mixed-direction settledDebtIds MUST be rejected with 400
    const mixedCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: `tx-settle-mix-${baseSeed}`,
          contactName: debtor.username,
          flowType: 'YOU_TOOK_FROM_THEM',
          subType: 'REPAYMENT',
          isSettlement: true,
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          settledDebtIds: [d1Id, d2Id],
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(mixedCreate.status).toBe(400);
    expect(mixedCreate.body.mixedDirectionSettlementBlocked).toBe(true);

    // Creditor initiates settlement for d1Id ($100) using settledDebtIds WITHOUT debtTransactionId
    // Before fix: responder (debtor) got CREDITED +100 and sender (creditor) got DEBITED -100!
    // After fix: debtor MUST be debited -100 (360 -> 260) and creditor MUST be credited +100 (140 -> 240)!
    const sId = `tx-settle-good-${baseSeed}`;
    const credSettleReq = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: sId,
          contactName: debtor.username,
          flowType: 'YOU_TOOK_FROM_THEM',
          subType: 'REPAYMENT',
          isSettlement: true,
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          settledDebtIds: [d1Id],
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(credSettleReq.status);

    const debtorConfirms = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: sId,
        actionType: 'CONFIRM',
        senderUsername: creditor.username,
        responderUsername: debtor.username,
      });
    expect(debtorConfirms.status).toBe(200);

    expect(await getWalletCash(debtor)).toBe(260);
    expect(await getWalletCash(creditor)).toBe(240);
  });

  // =========================================================================
  // #3 Sub-Account Step-Up Privilege Isolation
  // =========================================================================
  it('[#3] prevents sub-account stepUpToken from authorizing UNFRIEND, primary EXPORT_BACKUP, or primary direct tx edits/deletes', async () => {
    const primary = await createUser('audit3_pri', baseSeed + 20);
    const friend = await createUser('audit3_fr', baseSeed + 21);
    await makeFriends(primary, friend);

    // Configure Primary PIN = 1122
    const setPrimaryLock = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        currentPassword: primary.password,
        pinCode: '1122',
      });
    expect(setPrimaryLock.status).toBe(200);

    // Verify step-up with primary PIN to create a Sub-Account having Sub PIN = 9988
    const lockStepUp = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({ userId: primary.user.id, action: 'UPDATE_SECURITY_LOCK', pinCode: '1122' });
    expect(lockStepUp.status).toBe(200);

    const subUsername = `subu_${baseSeed}`;
    const subId = `sub_${baseSeed}_1`;
    const syncSub = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        stepUpToken: lockStepUp.body.stepUpToken,
        accounts: [
          {
            id: subId,
            name: 'Sub Ledger',
            username: subUsername,
            pinCode: '9988',
          },
        ],
      });
    expect(syncSub.status).toBe(200);
    const createdSub = (syncSub.body.accounts || []).find((a: any) => a.username === subUsername);
    const actualSubId = createdSub?.id || subId;

    // Seed a direct tx on primary ledger
    const primaryTxId = `pri_tx_${baseSeed}`;
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        accountId: primary.user.id,
        mode: 'ONLINE',
        walletCash: 100,
        contacts: [],
        transactions: [{ id: primaryTxId, flowType: 'EXPENSE', isDirectCashflow: true, originalAmount: 25, originalCurrency: 'USD', mode: 'ONLINE', note: 'Primary note' }],
      });

    // Sub-account MUST be blocked from requesting UNFRIEND step-up token
    const subUnfriendStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({ userId: primary.user.id, accountId: actualSubId, username: subUsername, action: 'UNFRIEND', pinCode: '9988' });
    expect(subUnfriendStep.status).toBe(403);
    expect(subUnfriendStep.body.subAccountPrivilegeEscalationBlocked).toBe(true);

    // Sub-account EXPORT_BACKUP token MUST NOT authorize primary ledger backup-merge
    const subExpStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({ userId: primary.user.id, accountId: actualSubId, username: subUsername, action: 'EXPORT_BACKUP', pinCode: '9988' });
    expect(subExpStep.status).toBe(200);

    const mergePrimaryWithSubToken = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        accountId: primary.user.id,
        mode: 'ONLINE',
        stepUpToken: subExpStep.body.stepUpToken,
        contacts: [],
        transactions: [],
      });
    expect(mergePrimaryWithSubToken.status).toBe(403);

    // Sub-account DELETE_TRANSACTION / EDIT_TRANSACTION tokens MUST NOT touch primary ledger tx even with spoofed accountId
    const subDelStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({ userId: primary.user.id, accountId: actualSubId, username: subUsername, action: 'DELETE_TRANSACTION', pinCode: '9988' });
    expect(subDelStep.status).toBe(200);

    const delPrimaryWithSubTok = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        transactionId: primaryTxId,
        stepUpToken: subDelStep.body.stepUpToken,
      });
    expect(delPrimaryWithSubTok.status).toBe(403);

    const subEditStep = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({ userId: primary.user.id, accountId: actualSubId, username: subUsername, action: 'EDIT_TRANSACTION', pinCode: '9988' });
    expect(subEditStep.status).toBe(200);

    const editPrimaryWithSubTok = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        transactionId: primaryTxId,
        updates: { note: 'Tampered by sub-account' },
        stepUpToken: subEditStep.body.stepUpToken,
      });
    expect(editPrimaryWithSubTok.status).toBe(403);
  });

  // =========================================================================
  // #4 2FA (TOTP) Enforcement on /api/auth/change-password & change-password-direct
  // =========================================================================
  it('[#4] enforces TOTP 2FA on change-password and change-password-direct when 2FA is enabled', async () => {
    const u = await createUser('audit4_2fa', baseSeed + 30);
    const s2 = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(s2.status).toBe(200);
    const secret = s2.body.secret as string;

    const en = await request(app)
      .post('/api/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, totpCode: generateTotp(secret, 0) });
    expect(en.status).toBe(200);

    // Missing TOTP on /api/auth/change-password -> 401 requires2FA: true
    const noTotp1 = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        oldPassword: u.password,
        newPassword: 'NewStr0ng!Password1',
        confirmPassword: 'NewStr0ng!Password1',
      });
    expect(noTotp1.status).toBe(401);
    expect(noTotp1.body.requires2FA).toBe(true);

    // Invalid TOTP on /api/auth/change-password-direct -> 401 requires2FA: true
    const botTok = await getBotToken();
    const badTotp2 = await request(app)
      .post('/api/auth/change-password-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        oldPassword: u.password,
        newPassword: 'NewStr0ng!Password1',
        confirmPassword: 'NewStr0ng!Password1',
        totpCode: '000000',
        botToken: botTok,
      });
    expect(badTotp2.status).toBe(401);
    expect(badTotp2.body.requires2FA).toBe(true);

    // Valid next-window TOTP succeeds on /api/auth/change-password-direct
    const botTok2 = await getBotToken();
    const goodTotp = await request(app)
      .post('/api/auth/change-password-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        oldPassword: u.password,
        newPassword: 'NewStr0ng!Password1',
        confirmPassword: 'NewStr0ng!Password1',
        totpCode: generateTotp(secret, 1),
        botToken: botTok2,
      });
    expect(goodTotp.status).toBe(200);
    expect(goodTotp.body.success).toBe(true);
  });

  // =========================================================================
  // #5 Server-Authoritative Exchange Rate in partial-repayment (No ±10% Skew)
  // =========================================================================
  it('[#5] rejects >10% skewed exchangeRate and strictly computes cross-currency partial-repayment using server rate (ignores +9.9% client skew)', async () => {
    const creditor = await createUser('audit5_c', baseSeed + 40);
    const debtor = await createUser('audit5_d', baseSeed + 41);
    await makeFriends(creditor, debtor);
    await seedWallet(creditor, 500);
    await seedWallet(debtor, 500);

    // Create a $100 USD debt owed by debtor to creditor
    const debtId = `debt_fx_${baseSeed}`;
    const lend = await request(app)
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
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(lend.status);

    const acc = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: debtId,
        actionType: 'CONFIRM',
        senderUsername: creditor.username,
        responderUsername: debtor.username,
      });
    expect(acc.status).toBe(200);

    // >10% rate deviation MUST be rejected with 400 rateDeviationBlocked: true
    const extremeRate = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtId,
        actorUsername: creditor.username,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 10,
        paymentCurrency: 'EUR',
        exchangeRate: 1.5, // way above reference EUR->USD (~1.09)
      });
    expect(extremeRate.status).toBe(400);
    expect(extremeRate.body.rateDeviationBlocked).toBe(true);

    // Try +9% client-skewed rate (previously allowed client to inflate settlement credit by +9%!)
    const skewedRate = 1.087 * 1.09; // ~1.1848 (within 10%)
    const skewedPay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtId,
        actorUsername: creditor.username,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 50,
        paymentCurrency: 'EUR',
        exchangeRate: skewedRate,
      });
    expect(skewedPay.status).toBe(200);
    // Server reference rate (~1.087) must govern debt reduction, NOT 1.1848 (which would credit 59.24)
    const remainingAfter = Number(skewedPay.body.remainingAmount);
    const settledInDebt = Number(skewedPay.body.settledAmount);
    expect(settledInDebt).toBeLessThan(56);
    expect(remainingAfter).toBeGreaterThan(44);
  });

  // =========================================================================
  // #6 Global Per-User Step-Up Throttle Across Rotating IPs & Bot Challenge SVG
  // =========================================================================
  it('[#6] throttles verify-step-up globally per user even across rotating X-Forwarded-For IPs, and renders curved SVG bot challenge noise', async () => {
    const u = await createUser('audit6_thr', baseSeed + 50);
    await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentPassword: u.password,
        pinCode: '4321',
      });

    // Check bot-challenge contains SVG quadratic curve noise path(s)
    const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', 'Mozilla/5.0 FairShare-Audit7');
    expect(ch.status).toBe(200);
    expect(String(ch.body.challengeSvg || '')).toContain('<path');
    expect(String(ch.body.challengeSvg || '')).toContain('rotate(');

    // 5 failed verify-step-up attempts from 5 DIFFERENT X-Forwarded-For IPs -> 6th MUST return 429!
    for (let i = 1; i <= 5; i++) {
      const r = await request(app)
        .post('/api/security/verify-step-up')
        .set('Authorization', `Bearer ${u.token}`)
        .set('X-Forwarded-For', `10.0.0.${i}`)
        .send({ userId: u.user.id, action: 'APP_UNLOCK', pinCode: '0000' });
      expect(r.status).toBe(401);
    }

    const throttled = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .set('X-Forwarded-For', '10.0.0.99')
      .send({ userId: u.user.id, action: 'APP_UNLOCK', pinCode: '4321' });
    expect(throttled.status).toBe(429);
    expect(throttled.body.rateLimitExceeded).toBe(true);
  });

  // =========================================================================
  // #7 Server-Bound APP_UNLOCK Action & Client Lockout / AntiBot Enforcement
  // =========================================================================
  it('[#7] binds APP_UNLOCK stepUpToken strictly to APP_UNLOCK and enforces server check + lockout in UI components', async () => {
    const u = await createUser('audit7_lock', baseSeed + 60);
    await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        currentPassword: u.password,
        pinCode: '2468',
      });

    const unlockRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'APP_UNLOCK', pinCode: '2468' });
    expect(unlockRes.status).toBe(200);
    expect(unlockRes.body.verified).toBe(true);
    const appUnlockTok = unlockRes.body.stepUpToken as string;

    // APP_UNLOCK token CANNOT be used for UPDATE_SECURITY_LOCK or DELETE_ACCOUNT
    const replayOnProfile = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        pinCode: '',
        stepUpToken: appUnlockTok,
      });
    expect(replayOnProfile.status).toBe(403);
    expect(replayOnProfile.body.actionMismatch).toBe(true);

    // Verify client component hardening checks
    const lockScreenSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/SecurityLockScreen.tsx'), 'utf8');
    expect(lockScreenSrc).toContain('verifyAppUnlock');
    expect(lockScreenSrc).toContain('fairshare_lock_attempts_');
    expect(lockScreenSrc).toContain('lockRemainingSec');

    const botSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/AntiBotChallenge.tsx'), 'utf8');
    expect(botSrc).toContain('requireServerToken = true');

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('serverHasAppLock');
    expect(appSrc).toContain('interactiveAuthSessionRef');

    const apiServiceSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/apiService.ts'), 'utf8');
    expect(apiServiceSrc).toContain('sessionExpired');
  });

  // =========================================================================
  // #8 Cross-User Wallet Theft Prevention in partial-repayment & settle-multi-debt
  // =========================================================================
  it('[#8] blocks creditor from hijacking payerUsername to debit an innocent third-party wallet or mixing multiple debtors', async () => {
    const creditor = await createUser('audit8_cred', baseSeed + 70);
    const debtorA = await createUser('audit8_deba', baseSeed + 71);
    const debtorB = await createUser('audit8_debb', baseSeed + 72);
    const bystander = await createUser('audit8_vic', baseSeed + 73);

    await makeFriends(creditor, debtorA);
    await makeFriends(creditor, debtorB);
    await seedWallet(creditor, 500);
    await seedWallet(debtorA, 200);
    await seedWallet(debtorB, 200);
    await seedWallet(bystander, 300);

    // Creditor lends $50 to debtorA and $40 to debtorB
    const debtAId = `debt_a_${baseSeed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtorA.username,
        transaction: {
          id: debtAId,
          contactName: debtorA.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtorA.token}`)
      .send({
        transactionId: debtAId,
        actionType: 'CONFIRM',
        senderUsername: creditor.username,
        responderUsername: debtorA.username,
      });

    const debtBId = `debt_b_${baseSeed}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtorB.username,
        transaction: {
          id: debtBId,
          contactName: debtorB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtorB.token}`)
      .send({
        transactionId: debtBId,
        actionType: 'CONFIRM',
        senderUsername: creditor.username,
        responderUsername: debtorB.username,
      });

    // 1. partial-repayment: Creditor tries to pass bystander as payerUsername on debtorA's debt -> MUST reject (403)
    const hijackPartial = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: debtAId,
        actorUsername: creditor.username,
        payerUsername: bystander.username,
        recipientUsername: creditor.username,
        paymentAmount: 25,
        paymentCurrency: 'USD',
      });
    expect(hijackPartial.status).toBe(403);
    expect(hijackPartial.body.payerMismatchForbidden).toBe(true);

    // 2. settle-multi-debt: Creditor tries to mix debtorA and debtorB debts -> MUST reject (400)
    const mixedMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtorA.username,
        recipientUsername: creditor.username,
        paymentAmount: 60,
        paymentCurrency: 'USD',
        debtTransactionIds: [debtAId, debtBId],
      });
    expect(mixedMulti.status).toBe(400);
    expect(mixedMulti.body.mixedDebtorSettlementBlocked).toBe(true);

    // 3. settle-multi-debt: Creditor passes bystander as payerUsername on debtorA's debt -> MUST reject (403)
    const hijackMulti = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: bystander.username,
        recipientUsername: creditor.username,
        paymentAmount: 25,
        paymentCurrency: 'USD',
        debtTransactionIds: [debtAId],
      });
    expect(hijackMulti.status).toBe(403);
    expect(hijackMulti.body.payerMismatchForbidden).toBe(true);

    // Bystander's wallet MUST remain untouched at $300
    const bystanderRestore = await request(app)
      .get(`/api/sync/restore?userId=${encodeURIComponent(bystander.user.id)}`)
      .set('Authorization', `Bearer ${bystander.token}`);
    expect(bystanderRestore.status).toBe(200);
    expect(bystanderRestore.body.walletCash).toBe(300);
  });

  // =========================================================================
  // #9 Global Brute-Force Throttling on change-password oldPassword & No-PIN Sub-Account Primary Block
  // =========================================================================
  it('[#9] throttles wrong oldPassword attempts on change-password across IPs and blocks no-PIN sub-account JWT from primary-only actions', async () => {
    const primary = await createUser('audit9_pri', baseSeed + 80);

    // 1. Sub-account created WITHOUT PIN, logs in with its own JWT, attempts primary-only action (UNFRIEND) -> 403
    const subNoPinId = `sub_nopin_${baseSeed}`;
    const subNoPinUser = `subnopin_${baseSeed}`;
    const subNoPinEmail = `subnopin_${baseSeed}@fairshare-test.org`;
    const subNoPinPass = `SubNoPin!${baseSeed}A`;
    const syncSubRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${primary.token}`)
      .send({
        userId: primary.user.id,
        accounts: [
          {
            id: subNoPinId,
            name: 'Sub Without Pin',
            username: subNoPinUser,
            email: subNoPinEmail,
            password: subNoPinPass,
          },
        ],
      });
    expect(syncSubRes.status).toBe(200);

    const subLogin = await request(app)
      .post('/api/auth/login')
      .send({ identifier: subNoPinUser, password: subNoPinPass });
    expect(subLogin.status).toBe(200);
    const subJwt = subLogin.body.token as string;
    const subActualId = subLogin.body.user?.id || subNoPinId;

    const subTryUnfriend = await request(app)
      .post('/api/friends/remove')
      .set('Authorization', `Bearer ${subJwt}`)
      .send({ userId: subActualId, targetUsername: 'some_peer' });
    expect(subTryUnfriend.status).toBe(403);
    expect(subTryUnfriend.body.subAccountPrivilegeEscalationBlocked).toBe(true);

    // 2. change-password oldPassword brute-force throttling across rotating IPs
    for (let i = 1; i <= 5; i++) {
      const badOld = await request(app)
        .post('/api/auth/change-password')
        .set('Authorization', `Bearer ${primary.token}`)
        .set('X-Forwarded-For', `10.1.0.${i}`)
        .send({
          userId: primary.user.id,
          oldPassword: `WrongOldPass!${i}`,
          newPassword: 'BrandNew!Strong99',
          confirmPassword: 'BrandNew!Strong99',
        });
      expect(badOld.status).toBe(401);
    }

    const throttledOld = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${primary.token}`)
      .set('X-Forwarded-For', '10.1.0.99')
      .send({
        userId: primary.user.id,
        oldPassword: primary.password,
        newPassword: 'BrandNew!Strong99',
        confirmPassword: 'BrandNew!Strong99',
      });
    expect(throttledOld.status).toBe(429);
    expect(throttledOld.body.rateLimitExceeded).toBe(true);
  });
});

