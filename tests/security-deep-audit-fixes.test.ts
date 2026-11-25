import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import {
  app,
  isSubAccountLedgerEntryServer,
} from '../api/index.ts';
import {
  protectLocalStorageValue,
  unprotectLocalStorageValue,
  protectVaultAesGcmAsync,
  unprotectVaultAesGcmAsync,
} from '../src/services/storageService.ts';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-DeepAuditTest'): Promise<string> {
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

async function createUser(prefix: string, seed: number, options?: { skipVerify?: boolean; ip?: string }) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reqInit = request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest');
  if (options?.ip) reqInit.set('X-Forwarded-For', options.ip);

  const reg = await reqInit.send({
    name: `Name ${username}`,
    username,
    email,
    password,
    botToken,
  });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  if (!options?.skipVerify) {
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

describe('Deep Security Audit Fixes Verification Suite', () => {
  const baseSeed = Date.now() % 1000000;

  it('[#1] strictly isolates primary vs sub-account walletCash, currencies, contacts, and transactions across sync/restore/delete/edit/settlements', async () => {
    const owner = await createUser('deep1_own', baseSeed + 1);
    const peer = await createUser('deep1_peer', baseSeed + 2);
    await makeFriends(owner, peer);

    const subId = `acc_sub_iso_${baseSeed}`;
    const subUsername = `sub_iso_${baseSeed}`;
    const syncAcc = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: subId,
            username: subUsername,
            name: 'Sub Isolated',
            mode: 'ONLINE',
          },
        ],
      });
    expect(syncAcc.status).toBe(200);
    const createdSub = (syncAcc.body.accounts || []).find((a: any) => a.username === subUsername);
    const actualSubId = createdSub?.id || subId;

    // Seed primary wallet with 500 USD
    const seedOwn = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-test-bot-secret', process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026')
      .send({ userId: owner.user.id, walletCash: 500, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(seedOwn.status).toBe(200);

    // Unit check: primary vs sub-account ledger detection
    expect(
      isSubAccountLedgerEntryServer(
        `${owner.user.id}_${actualSubId}_ONLINE`,
        { userId: owner.user.id, username: owner.username, accountId: actualSubId } as any,
        owner.user
      )
    ).toBe(true);
    expect(
      isSubAccountLedgerEntryServer(
        `${owner.user.id}_${owner.user.id}_ONLINE`,
        { userId: owner.user.id, username: owner.username, accountId: owner.user.id } as any,
        owner.user
      )
    ).toBe(false);
    expect(
      isSubAccountLedgerEntryServer(
        `alix_${baseSeed}_acc_sub_1_online`,
        { userId: 'u_other', username: `alix_${baseSeed}_acc_sub_1` } as any,
        { id: 'u_other', username: `alix_${baseSeed}_acc_sub_1` } as any
      )
    ).toBe(false);

    // Sub-account sync/backup must NOT inherit primary's 500 USD walletCash or overwrite primary's wallet/currency
    const subContactId = `c-online-local-sub-${baseSeed}`;
    const subBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        contacts: [{ id: subContactId, name: 'Sub Only Contact', isLocal: true, isOnlineLocal: true }],
        transactions: [],
      });
    expect(subBkp.status).toBe(200);
    expect(subBkp.body.walletCash).toBe(0);

    // Sub-account sync/wallet-cash currency switch too
    const subWalletSync = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        walletCurrency: 'EUR',
        currency: 'EUR',
        mode: 'ONLINE',
      });
    expect(subWalletSync.status).toBe(200);
    expect(subWalletSync.body.walletCash).toBe(0);

    // Primary restore must still have 500 USD, currency USD (NOT EUR!), and must NOT include sub-account contacts
    const primaryRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestore.status).toBe(200);
    expect(primaryRestore.body.walletCash).toBe(500);
    expect(primaryRestore.body.walletCurrency).toBe('USD');
    expect((primaryRestore.body.contacts || []).some((c: any) => c.id === subContactId)).toBe(false);

    // Primary lends 100 USD via create-online (prepaid debit 500 -> 400 USD)
    const primaryLoanId = `tx_prim_loan_${baseSeed}`;
    const loanCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUserId: owner.user.id,
        senderUsername: owner.username,
        targetUsername: peer.username,
        transaction: {
          id: primaryLoanId,
          contactName: peer.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(loanCreate.status);

    // Sub-account restore must remain 0 EUR (not overwritten by primary's 500 or 400!)
    const subRestoreAfter = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: actualSubId, mode: 'ONLINE' });
    expect(subRestoreAfter.status).toBe(200);
    expect(subRestoreAfter.body.walletCash).toBe(0);
    expect(subRestoreAfter.body.walletCurrency).toBe('EUR');
    expect((subRestoreAfter.body.contacts || []).some((c: any) => c.id === subContactId)).toBe(true);

    // Sub-account creates a direct local debt in its own ledger, then edits & deletes it -> primary walletCash (400) & currency (USD) must NEVER be touched!
    const subTxId = `tx_sub_dir_${baseSeed}`;
    const subTxBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        contacts: [{ id: subContactId, name: 'Sub Only Contact', isLocal: true, isOnlineLocal: true }],
        transactions: [
          {
            id: subTxId,
            contactId: subContactId,
            contactName: 'Sub Only Contact',
            isDirectDebt: true,
            isDirectCashflow: true,
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'EUR',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(subTxBkp.status).toBe(200);

    const subEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: subTxId,
        updates: { note: 'Sub edited note' },
      });
    expect(subEdit.status).toBe(200);

    const primaryRestoreAfterSubEdit = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestoreAfterSubEdit.status).toBe(200);
    expect(primaryRestoreAfterSubEdit.body.walletCash).toBe(400);
    expect(primaryRestoreAfterSubEdit.body.walletCurrency).toBe('USD');

    const subDelete = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: subTxId,
      });
    expect(subDelete.status).toBe(200);

    const primaryRestoreAfterSubDel = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestoreAfterSubDel.status).toBe(200);
    expect(primaryRestoreAfterSubDel.body.walletCash).toBe(400);
    expect(primaryRestoreAfterSubDel.body.walletCurrency).toBe('USD');

    // Primary cancels its own loan (400 -> 500) -> sub-account ledger stays isolated at 0 EUR
    const cancelPrimary = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUsername: owner.username,
        responderUsername: owner.username,
        actionType: 'CANCEL',
        transactionId: primaryLoanId,
      });
    expect(cancelPrimary.status).toBe(200);

    const primaryRestoreFinal = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestoreFinal.status).toBe(200);
    expect(primaryRestoreFinal.body.walletCash).toBe(500);

    const subRestoreEnd = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: actualSubId, mode: 'ONLINE' });
    expect(subRestoreEnd.status).toBe(200);
    expect(subRestoreEnd.body.walletCash).toBe(0);
    expect(subRestoreEnd.body.walletCurrency).toBe('EUR');
  });

  it('[#2] enforces checkSecurityVerifyThrottle (429 after 5 failed password guesses) across all 5 sensitive auth/security routes', async () => {
    const unverifiedUser = await createUser('deep2_unv', baseSeed + 10, { skipVerify: true, ip: '198.51.100.11' });
    const mainUser = await createUser('deep2_main', baseSeed + 11, { ip: '198.51.100.12' });
    const wrongPass = 'Wrong!Password999';

    // 1. send-email-change-otp (unverified account)
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${unverifiedUser.token}`)
        .set('X-Forwarded-For', '198.51.100.11')
        .send({
          userId: unverifiedUser.user.id,
          newEmail: `new_${baseSeed}@example.com`,
          currentPassword: wrongPass,
        });
      expect(r.status).toBe(401);
    }
    const emailChangeBlocked = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${unverifiedUser.token}`)
      .set('X-Forwarded-For', '198.51.100.11')
      .send({
        userId: unverifiedUser.user.id,
        newEmail: `new_${baseSeed}@example.com`,
        currentPassword: unverifiedUser.password,
      });
    expect(emailChangeBlocked.status).toBe(429);
    expect(emailChangeBlocked.body.rateLimitExceeded).toBe(true);

    // 2. update-profile
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', '198.51.100.12')
        .send({
          userId: mainUser.user.id,
          pinCode: '2468',
          currentPassword: wrongPass,
        });
      expect(r.status).toBe(403);
    }
    const profBlocked = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '198.51.100.12')
      .send({
        userId: mainUser.user.id,
        pinCode: '2468',
        currentPassword: mainUser.password,
      });
    expect(profBlocked.status).toBe(429);
    expect(profBlocked.body.rateLimitExceeded).toBe(true);

    // 3. delete-account/request-otp
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', '198.51.100.12')
        .send({ userId: mainUser.user.id, password: wrongPass });
      expect(r.status).toBe(401);
    }
    const delOtpBlocked = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '198.51.100.12')
      .send({ userId: mainUser.user.id, password: mainUser.password });
    expect(delOtpBlocked.status).toBe(429);
    expect(delOtpBlocked.body.rateLimitExceeded).toBe(true);

    // 4. delete-account
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', '198.51.100.12')
        .send({ userId: mainUser.user.id, password: wrongPass, secureDelete: true });
      expect(r.status).toBe(401);
    }
    const delAccBlocked = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '198.51.100.12')
      .send({ userId: mainUser.user.id, password: mainUser.password, secureDelete: true });
    expect(delAccBlocked.status).toBe(429);
    expect(delAccBlocked.body.rateLimitExceeded).toBe(true);

    // 5. webauthn-register
    const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubSpkiB64 = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/security/webauthn-register')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', '198.51.100.12')
        .send({
          userId: mainUser.user.id,
          credentialId: `cred_${baseSeed}`,
          publicKeySpki: pubSpkiB64,
          currentPassword: wrongPass,
        });
      expect(r.status).toBe(403);
    }
    const webAuthnBlocked = await request(app)
      .post('/api/security/webauthn-register')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '198.51.100.12')
      .send({
        userId: mainUser.user.id,
        credentialId: `cred_${baseSeed}`,
        publicKeySpki: pubSpkiB64,
        currentPassword: mainUser.password,
      });
    expect(webAuthnBlocked.status).toBe(429);
    expect(webAuthnBlocked.body.rateLimitExceeded).toBe(true);
  });

  it('[#3] records accurate debtor payerUsername and creditor receipt in repaymentHistory when creditor initiates settledDebtIds settlement', async () => {
    const creditor = await createUser('deep3_cred', baseSeed + 20);
    const debtor = await createUser('deep3_deb', baseSeed + 21);
    await makeFriends(creditor, debtor);

    const botHdr = { 'x-test-bot-secret': process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026' };
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${creditor.token}`).set(botHdr).send({ userId: creditor.user.id, walletCash: 300, walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtor.token}`).set(botHdr).send({ userId: debtor.user.id, walletCash: 300, walletCurrency: 'USD', mode: 'ONLINE' });

    const debtId = `tx_debt_rep_${baseSeed}`;
    const debtTx = await request(app)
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
          dueDate: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
          note: 'RepHist test loan',
        },
      });
    expect([200, 201]).toContain(debtTx.status);

    const confDebt = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUsername: creditor.username,
        responderUsername: debtor.username,
        actionType: 'CONFIRM',
        transactionId: debtId,
      });
    expect(confDebt.status).toBe(200);

    // Creditor initiates settlement via settledDebtIds (NO debtTransactionId)
    const settleId = `tx-settle-rep-${baseSeed}`;
    const settleReq = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: settleId,
          contactName: debtor.username,
          subType: 'FULL_SETTLEMENT',
          fullSettlement: true,
          settledDebtIds: [debtId],
          flowType: 'THEY_PAID_YOU',
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(settleReq.status);

    // Debtor confirms settlement
    const confSettle = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        senderUsername: creditor.username,
        responderUsername: debtor.username,
        actionType: 'CONFIRM',
        transactionId: settleId,
      });
    expect(confSettle.status).toBe(200);

    // Verify wallets: creditor 300 - 100 + 100 = 300; debtor 300 + 100 - 100 = 300
    // And verify repaymentHistory on BOTH copies lists debtor as payerUsername and @creditor as receiver!
    for (const actor of [creditor, debtor]) {
      const rest = await request(app)
        .get('/api/sync/restore')
        .set('Authorization', `Bearer ${actor.token}`)
        .query({ userId: actor.user.id, accountId: actor.user.id, mode: 'ONLINE' });
      expect(rest.status).toBe(200);
      expect(rest.body.walletCash).toBe(300);
      const settledDebt = (rest.body.transactions || []).find((t: any) => t.id === debtId || t.originalTxId === debtId);
      expect(settledDebt).toBeTruthy();
      expect(settledDebt.settled).toBe(true);
      expect(Array.isArray(settledDebt.repaymentHistory)).toBe(true);
      expect(settledDebt.repaymentHistory.length).toBeGreaterThanOrEqual(1);
      const entry = settledDebt.repaymentHistory[0];
      expect(entry.payerUsername).toBe(debtor.username);
      expect(entry.note).toContain(`@${creditor.username}`);
    }
  });

  it('[#4] hardens register-resend-otp against honeypot traps, bots, and excessive resends per pending registration', async () => {
    const pendEmail = `deep_resend_${baseSeed}@gmail.com`;
    const pendingFile = path.join(os.tmpdir(), `fairshare-test-data-${process.pid}`, 'pending_registrations.json');
    let curPending: Record<string, any> = {};
    try {
      curPending = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
    } catch {}
    let nowCursor = Date.now();
    curPending[pendEmail] = {
      otp: '123456',
      expiresAt: nowCursor + 60 * 60 * 1000,
      lastSentAt: 0,
      resendCount: 0,
      userData: {
        username: `deep_res_${baseSeed}`,
        email: pendEmail,
        password: 'ResendPass#2026!',
        name: 'Deep Resend',
      },
    };
    fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
    fs.writeFileSync(pendingFile, JSON.stringify(curPending, null, 2), 'utf-8');

    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowCursor);
    try {
      // Honeypot check
      const hp = await request(app)
        .post('/api/auth/register-resend-otp')
        .send({ email: pendEmail, hp_website: 'http://spam-bot.invalid' });
      expect(hp.status).toBe(403);
      expect(hp.body.isBot).toBe(true);

      // Bot UA check (without test-bot header)
      const botUa = await request(app)
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', 'python-requests/2.31')
        .send({ email: pendEmail });
      expect(botUa.status).toBe(403);
      expect(botUa.body.isBot).toBe(true);

      // 5 allowed resends spaced by 310s (clears escalating 60/180/300s cooldowns), 6th must be blocked with 429
      for (let i = 0; i < 5; i++) {
        nowCursor += 310 * 1000;
        const ok = await request(app)
          .post('/api/auth/register-resend-otp')
          .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
          .set('X-Forwarded-For', '198.51.100.77')
          .send({ email: pendEmail });
        expect(ok.status).toBe(200);
        expect(ok.body.success).toBe(true);
      }

      nowCursor += 310 * 1000;
      const blocked6 = await request(app)
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
        .set('X-Forwarded-For', '198.51.100.77')
        .send({ email: pendEmail });
      expect(blocked6.status).toBe(429);
      expect(blocked6.body.rateLimitExceeded).toBe(true);
    } finally {
      dateSpy.mockRestore();
      try {
        const cleanup = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
        delete cleanup[pendEmail];
        fs.writeFileSync(pendingFile, JSON.stringify(cleanup, null, 2), 'utf-8');
      } catch {}
    }
  });

  it('[#5] upgrades client storage vault to fs_enc_v2 + Web Crypto AES-GCM and removes static lock salt', async () => {
    const storeMap = new Map<string, string>();
    const origLs = (globalThis as any).localStorage;
    (globalThis as any).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, String(v)); },
      removeItem: (k: string) => { storeMap.delete(k); },
    };
    try {
      const secretPayload = JSON.stringify({ amount: 999.5, note: 'Audit secret memo' });
      const sealedV2 = protectLocalStorageValue('test_vault_key', secretPayload);
      expect(sealedV2.startsWith('fs_enc_v2:')).toBe(true);
      expect(unprotectLocalStorageValue('test_vault_key', sealedV2)).toBe(secretPayload);

      // Tampering MAC must fail closed
      const parts = sealedV2.split(':');
      parts[2] = '0'.repeat(parts[2].length);
      expect(unprotectLocalStorageValue('test_vault_key', parts.join(':'))).toBeNull();

      // Web Crypto AES-GCM round-trip & tamper rejection
      const aesSealed = await protectVaultAesGcmAsync('test_aes_key', secretPayload);
      expect(aesSealed.startsWith('fs_aes_v1:')).toBe(true);
      expect(await unprotectVaultAesGcmAsync('test_aes_key', aesSealed)).toBe(secretPayload);
      expect(await unprotectVaultAesGcmAsync('wrong_aes_key', aesSealed)).toBeNull();

      // Verify SecurityLockScreen uses dynamic CSPRNG salt rather than hardcoded fs_lock_guard_v1
      const lockSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/SecurityLockScreen.tsx'), 'utf8');
      expect(lockSrc).not.toContain('fs_lock_guard_v1');
      expect(lockSrc).toContain('getLockGuardSalt');
      expect(lockSrc).toContain('crypto.getRandomValues');
    } finally {
      (globalThis as any).localStorage = origLs;
    }
  });
});
