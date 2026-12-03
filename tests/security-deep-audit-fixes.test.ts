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
  storageService,
  protectLocalStorageValue,
  unprotectLocalStorageValue,
  protectVaultAesGcmAsync,
  unprotectVaultAesGcmAsync,
  flushPendingVaultEncryption,
  hydrateVaultAesGcmCache,
  clearVaultCacheForTest,
} from '../src/services/storageService.ts';
import {
  savePendingUnloadBackup,
  getPendingUnloadBackup,
  clearPendingUnloadBackup,
  PENDING_UNLOAD_BACKUP_KEY,
} from '../src/services/apiService.ts';
import {
  saveLockState,
  loadLockState,
  clearLockState,
  computeLockStateTag,
} from '../src/components/SecurityLockScreen.tsx';
import {
  performWebAuthnAssertion,
  registerBiometricCredential,
} from '../src/utils/biometrics.ts';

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
    expect(otpReq.body?.code).toBeTruthy();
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
      .set('x-device-id', `deep1-dev-${baseSeed}`)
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

    // Sub-account has 0 EUR isolated cash -> increasing outflow 25 -> 60 MUST fail 400 rather than borrowing primary's 400 USD!
    const subEditOverdraft = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: subTxId,
        updates: { note: 'Sub overdraft attempt', originalAmount: 60, signedAmount: -60 },
      });
    expect(subEditOverdraft.status).toBe(400);

    // Non-overdraft edit (25 -> 15 EUR) succeeds within sub-account scope without touching primary's 400 USD wallet
    const subEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: subTxId,
        updates: { note: 'Sub edited note', originalAmount: 15, signedAmount: -15 },
      });
    expect(subEdit.status).toBe(200);

    const primaryRestoreAfterSubEdit = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestoreAfterSubEdit.status).toBe(200);
    expect(primaryRestoreAfterSubEdit.body.walletCash).toBe(400);
    expect(primaryRestoreAfterSubEdit.body.walletCurrency).toBe('USD');
    expect((primaryRestoreAfterSubEdit.body.transactions || []).some((t: any) => t.id === subTxId)).toBe(false);
    expect((primaryRestoreAfterSubEdit.body.contacts || []).some((c: any) => c.id === subContactId)).toBe(false);

    // Cross-scope guard: primary (without sub-account accountId) cannot edit sub-account tx -> 403 subAccountForbidden
    const primEditSubBlocked = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        transactionId: subTxId,
        updates: { note: 'Cross scope attack' },
      });
    expect(primEditSubBlocked.status).toBe(403);
    expect(primEditSubBlocked.body.subAccountForbidden).toBe(true);

    // Primary creates & edits a direct expense while sub-account exists -> sub-account walletCash must stay 0 EUR
    const primDirTxId = `tx_prim_dir_${baseSeed}`;
    const primDirBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: primaryRestoreAfterSubEdit.body.contacts || [],
        transactions: [
          ...(primaryRestoreAfterSubEdit.body.transactions || []),
          {
            id: primDirTxId,
            contactName: 'Primary Local Shop',
            isDirectDebt: true,
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(primDirBkp.status).toBe(200);
    // Sub-account cannot edit or delete primary's tx -> 403 subAccountForbidden
    const subEditPrimBlocked = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: primDirTxId,
        updates: { note: 'Sub attack' },
      });
    expect(subEditPrimBlocked.status).toBe(403);
    expect(subEditPrimBlocked.body.subAccountForbidden).toBe(true);

    const subDelPrimBlocked = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        transactionId: primDirTxId,
      });
    expect(subDelPrimBlocked.status).toBe(403);
    expect(subDelPrimBlocked.body.subAccountForbidden).toBe(true);

    // Primary edits its own direct expense (-50 -> -30) -> sub-account must stay 0 EUR
    const primEditOwn = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        transactionId: primDirTxId,
        updates: { originalAmount: 30, signedAmount: -30 },
      });
    expect(primEditOwn.status).toBe(200);

    // Primary deletes its own direct expense (settled/cashflow cleanup) -> sub-account must stay 0 EUR
    const primDelOwn = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        transactionId: primDirTxId,
      });
    expect(primDelOwn.status).toBe(200);

    // Primary cannot delete sub-account tx without specifying sub-account -> 403 subAccountForbidden
    const primDelSubBlocked = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        transactionId: subTxId,
      });
    expect(primDelSubBlocked.status).toBe(403);
    expect(primDelSubBlocked.body.subAccountForbidden).toBe(true);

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

    // Also verify ALL settlement/netting paths (respond-online CONFIRM settle, ledger/settle, settle-multi-debt, tri-currency-settle, debts/netting)
    // do NOT contaminate sub-accounts on either side!
    const peerSubIdReq = `acc_sub_peer_${baseSeed}`;
    const peerSubSync = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${peer.token}`)
      .set('x-device-id', `deep1-peer-dev-${baseSeed}`)
      .send({
        userId: peer.user.id,
        accounts: [{ id: peerSubIdReq, username: `sub_peer_${baseSeed}`, name: 'Peer Sub', mode: 'ONLINE' }],
      });
    expect(peerSubSync.status).toBe(200);
    const peerSubId = (peerSubSync.body.accounts || []).find((a: any) => a.username === `sub_peer_${baseSeed}`)?.id || peerSubIdReq;
    const peerSubBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({ userId: peer.user.id, accountId: peerSubId, mode: 'ONLINE', currency: 'GBP', walletCurrency: 'GBP', contacts: [], transactions: [] });
    expect(peerSubBkp.status).toBe(200);

    const botHdr1 = { 'x-test-bot-secret': process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026' };
    const peerSeedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${peer.token}`).set(botHdr1).send({ userId: peer.user.id, walletCash: 600, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(peerSeedRes.status).toBe(200);

    const mkConfirmedDebt = async (id: string, lender: typeof owner, borrower: typeof peer, amt: number) => {
      const cRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lender.user.id,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          transaction: {
            id,
            contactName: borrower.username,
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -amt,
            originalAmount: amt,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            dueDate: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
          },
        });
      expect([200, 201]).toContain(cRes.status);
      const aRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrower.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ senderUsername: lender.username, responderUsername: borrower.username, actionType: 'CONFIRM', transactionId: id });
      expect(aRes.status).toBe(200);
    };

    // 1) respond-online settlement confirmation
    const dSettleResp = `tx_d_resp_${baseSeed}`;
    await mkConfirmedDebt(dSettleResp, owner, peer, 50);
    const sReq = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.user.id,
        senderUsername: owner.username,
        targetUsername: peer.username,
        transaction: {
          id: `tx-settle-${dSettleResp}`,
          debtTransactionId: dSettleResp,
          subType: 'FULL_SETTLEMENT',
          fullSettlement: true,
          flowType: 'THEY_PAID_YOU',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect([200, 201]).toContain(sReq.status);
    const sConf = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${peer.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ senderUsername: owner.username, responderUsername: peer.username, actionType: 'CONFIRM', transactionId: `tx-settle-${dSettleResp}` });
    expect(sConf.status).toBe(200);

    // 2) ledger/settle
    const dLedgerSettle = `tx_d_lsettle_${baseSeed}`;
    await mkConfirmedDebt(dLedgerSettle, owner, peer, 40);
    const lsRes = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: dLedgerSettle, payerUsername: peer.username });
    expect(lsRes.status).toBe(200);

    // 3) settle-multi-debt
    const dMulti1 = `tx_d_m1_${baseSeed}`;
    const dMulti2 = `tx_d_m2_${baseSeed}`;
    await mkConfirmedDebt(dMulti1, owner, peer, 20);
    await mkConfirmedDebt(dMulti2, owner, peer, 30);
    const smRes = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ payerUsername: peer.username, recipientUsername: owner.username, paymentAmount: 50, paymentCurrency: 'USD', debtTransactionIds: [dMulti1, dMulti2] });
    expect(smRes.status).toBe(200);

    // 4) tri-currency-settle
    const dTri = `tx_d_tri_${baseSeed}`;
    await mkConfirmedDebt(dTri, owner, peer, 25);
    const triRes = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ debtTransactionId: dTri, debtCurrency: 'USD', settlementCurrency: 'USD', accountLedgerCurrency: 'USD', paymentAmountInB: 25, payerUsername: peer.username });
    expect(triRes.status).toBe(200);

    // 5) debts/netting
    const dNetA = `tx_d_netA_${baseSeed}`;
    const dNetB = `tx_d_netB_${baseSeed}`;
    await mkConfirmedDebt(dNetA, owner, peer, 60);
    await mkConfirmedDebt(dNetB, peer, owner, 40);
    const netRes = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userA: owner.username, userB: peer.username, currency: 'USD' });
    expect(netRes.status).toBe(200);

    const primaryRestoreFinal = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primaryRestoreFinal.status).toBe(200);
    expect(primaryRestoreFinal.body.walletCash).toBe(480);

    const subRestoreEnd = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: actualSubId, mode: 'ONLINE' });
    expect(subRestoreEnd.status).toBe(200);
    expect(subRestoreEnd.body.walletCash).toBe(0);
    expect(subRestoreEnd.body.walletCurrency).toBe('EUR');

    const peerSubRestoreEnd = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${peer.token}`)
      .query({ userId: peer.user.id, accountId: peerSubId, mode: 'ONLINE' });
    expect(peerSubRestoreEnd.status).toBe(200);
    expect(peerSubRestoreEnd.body.walletCash).toBe(0);
    expect(peerSubRestoreEnd.body.walletCurrency).toBe('GBP');
  });

  it('[#2] enforces checkSecurityVerifyThrottle (429 after 5 failed password guesses across rotating IPs) on all 5 sensitive auth/security routes', async () => {
    const unverifiedUser = await createUser('deep2_unv', baseSeed + 10, { skipVerify: true, ip: '198.51.100.11' });
    const mainUser = await createUser('deep2_main', baseSeed + 11, { ip: '198.51.100.12' });
    const wrongPass = 'Wrong!Password999';

    // 1. send-email-change-otp (unverified account) across rotating IPs
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${unverifiedUser.token}`)
        .set('X-Forwarded-For', `198.51.100.${110 + i}`)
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
      .set('X-Forwarded-For', '203.0.113.119')
      .send({
        userId: unverifiedUser.user.id,
        newEmail: `new_${baseSeed}@example.com`,
        currentPassword: unverifiedUser.password,
      });
    expect(emailChangeBlocked.status).toBe(429);
    expect(emailChangeBlocked.body.rateLimitExceeded).toBe(true);

    // 2. update-profile across rotating IPs
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/update-profile')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', `198.51.100.${120 + i}`)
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
      .set('X-Forwarded-For', '203.0.113.129')
      .send({
        userId: mainUser.user.id,
        pinCode: '2468',
        currentPassword: mainUser.password,
      });
    expect(profBlocked.status).toBe(429);
    expect(profBlocked.body.rateLimitExceeded).toBe(true);

    // 3. delete-account/request-otp across rotating IPs
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', `198.51.100.${130 + i}`)
        .send({ userId: mainUser.user.id, password: wrongPass });
      expect(r.status).toBe(401);
    }
    const delOtpBlocked = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '203.0.113.139')
      .send({ userId: mainUser.user.id, password: mainUser.password });
    expect(delOtpBlocked.status).toBe(429);
    expect(delOtpBlocked.body.rateLimitExceeded).toBe(true);

    // 4. delete-account across rotating IPs
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', `198.51.100.${140 + i}`)
        .send({ userId: mainUser.user.id, password: wrongPass, secureDelete: true });
      expect(r.status).toBe(401);
    }
    const delAccBlocked = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${mainUser.token}`)
      .set('X-Forwarded-For', '203.0.113.149')
      .send({ userId: mainUser.user.id, password: mainUser.password, secureDelete: true });
    expect(delAccBlocked.status).toBe(429);
    expect(delAccBlocked.body.rateLimitExceeded).toBe(true);

    // 5. webauthn-register across rotating IPs
    const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const pubSpkiB64 = (publicKey.export({ format: 'der', type: 'spki' }) as Buffer).toString('base64');
    for (let i = 0; i < 5; i++) {
      const r = await request(app)
        .post('/api/security/webauthn-register')
        .set('Authorization', `Bearer ${mainUser.token}`)
        .set('X-Forwarded-For', `198.51.100.${150 + i}`)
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
      .set('X-Forwarded-For', '203.0.113.159')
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
    const credSeedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${creditor.token}`).set(botHdr).send({ userId: creditor.user.id, walletCash: 300, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(credSeedRes.status).toBe(200);
    const debSeedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${debtor.token}`).set(botHdr).send({ userId: debtor.user.id, walletCash: 300, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(debSeedRes.status).toBe(200);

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

  it('[#4b] enforces 20-request per-15-min IP cap across distinct pending registrations in register-resend-otp', async () => {
    const pendingFile = path.join(os.tmpdir(), `fairshare-test-data-${process.pid}`, 'pending_registrations.json');
    let curPending: Record<string, any> = {};
    try {
      curPending = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
    } catch {}
    let nowCursor = Date.now();
    const ipEmails = Array.from({ length: 21 }, (_, idx) => `deep_ip_res_${baseSeed}_${idx}@gmail.com`);
    for (let idx = 0; idx < ipEmails.length; idx++) {
      const em = ipEmails[idx];
      curPending[em] = {
        otp: '123456',
        expiresAt: nowCursor + 60 * 60 * 1000,
        lastSentAt: 0,
        resendCount: 0,
        userData: {
          username: `deep_ip_${baseSeed}_${idx}`,
          email: em,
          password: 'ResendPass#2026!',
          name: `Deep IP ${idx}`,
        },
      };
    }
    fs.mkdirSync(path.dirname(pendingFile), { recursive: true });
    fs.writeFileSync(pendingFile, JSON.stringify(curPending, null, 2), 'utf-8');

    const prevTrustProxy = process.env.TRUST_PROXY;
    process.env.TRUST_PROXY = 'true';
    const dateSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowCursor);
    try {
      for (let idx = 0; idx < 20; idx++) {
        nowCursor += 100;
        const ok = await request(app)
          .post('/api/auth/register-resend-otp')
          .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
          .set('X-Forwarded-For', '198.51.100.88')
          .send({ email: ipEmails[idx] });
        expect(ok.status).toBe(200);
        expect(ok.body.success).toBe(true);
      }

      nowCursor += 100;
      const blocked21 = await request(app)
        .post('/api/auth/register-resend-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
        .set('X-Forwarded-For', '198.51.100.88')
        .send({ email: ipEmails[20] });
      expect(blocked21.status).toBe(429);
      expect(blocked21.body.rateLimitExceeded).toBe(true);
    } finally {
      dateSpy.mockRestore();
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      try {
        const cleanup = JSON.parse(fs.readFileSync(pendingFile, 'utf-8') || '{}');
        for (const em of ipEmails) delete cleanup[em];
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

      // Verify SecurityLockScreen generates a dynamic CSPRNG salt at runtime and rejects forged static tags
      clearLockState('usr_salt_test');
      saveLockState('usr_salt_test', { failCount: 1, lockedUntil: 0 });
      const generatedSalt = storeMap.get('fairshare_lock_guard_salt_v2') || '';
      expect(generatedSalt.length).toBeGreaterThanOrEqual(24);
      expect(generatedSalt).not.toBe('fs_lock_guard_v1');
      expect(loadLockState('usr_salt_test').failCount).toBe(1);
      expect(loadLockState('usr_salt_test').tampered).toBeUndefined();
      // Forging a zeroed failCount with a tampered tag triggers tamper escalation at runtime
      const lockRaw = JSON.parse(storeMap.get('fairshare_lock_attempts_usr_salt_test') || '{}');
      expect(lockRaw.tag).toBe(computeLockStateTag('fairshare_lock_attempts_usr_salt_test', 1, 0));
      storeMap.set('fairshare_lock_attempts_usr_salt_test', JSON.stringify({ failCount: 0, lockedUntil: 0, tag: '0000000000000000' }));
      const tamperedLock = loadLockState('usr_salt_test');
      expect(tamperedLock.tampered).toBe(true);
      expect(tamperedLock.lockedUntil).toBeGreaterThan(Date.now());
      clearLockState('usr_salt_test');

      // Verify storageService.saveTransactions upgrades stored blob to fs_aes_v1: and hydrates across reload
      storageService.saveTransactions(
        [{
          id: 'tx_aes_live_1',
          contactId: 'c_aes_1',
          contactName: 'AES Peer',
          signedAmount: -42,
          originalAmount: 42,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
          note: 'AES encrypted secret note',
        } as any],
        'usr_aes_live',
        'ONLINE'
      );
      await flushPendingVaultEncryption();
      const storedAes = storeMap.get('fairshare_txs_usr_aes_live_ONLINE');
      expect(storedAes).toMatch(/^fs_aes_v1:/);

      // Clear in-memory cache (simulating fresh page load) and hydrate back from AES-GCM ciphertext
      clearVaultCacheForTest();
      await hydrateVaultAesGcmCache();
      const reloadedTxs = storageService.getTransactions('usr_aes_live', 'ONLINE');
      expect(reloadedTxs).toHaveLength(1);
      expect(reloadedTxs[0].note).toBe('AES encrypted secret note');
    } finally {
      clearVaultCacheForTest();
      (globalThis as any).localStorage = origLs;
    }
  });

  it('[#6] isolates sync/backup purge loops and partial-repay debtor wallet lookups between primary and sub-accounts', async () => {
    const owner = await createUser('deep6_own', baseSeed + 30);
    const peer = await createUser('deep6_peer', baseSeed + 31);
    await makeFriends(owner, peer);

    const subId = `acc_sub_purge_${baseSeed}`;
    const subUsername = `sub_purge_${baseSeed}`;
    const syncAcc = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-device-id', `deep6-dev-${baseSeed}`)
      .send({
        userId: owner.user.id,
        accounts: [{ id: subId, username: subUsername, name: 'Sub Purge Iso', mode: 'ONLINE' }],
      });
    expect(syncAcc.status).toBe(200);
    const actualSubId = (syncAcc.body.accounts || []).find((a: any) => a.username === subUsername)?.id || subId;

    const botHdr = { 'x-test-bot-secret': process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026' };
    const ownSeed = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${owner.token}`).set(botHdr).send({ userId: owner.user.id, walletCash: 200, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(ownSeed.status).toBe(200);
    const peerSeed = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${peer.token}`).set(botHdr).send({ userId: peer.user.id, walletCash: 200, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(peerSeed.status).toBe(200);

    const sharedTxId = `tx_cross_purge_${baseSeed}`;
    const sharedContactId = `c-online-local-shared-${baseSeed}`;

    // Populate sub-account with a direct tx + contact
    const subInit = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        contacts: [{ id: sharedContactId, name: 'Sub Contact Keep', isLocal: true, isOnlineLocal: true }],
        transactions: [{
          id: sharedTxId,
          contactId: sharedContactId,
          contactName: 'Sub Contact Keep',
          isDirectCashflow: true,
          flowType: 'EXPENSE',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'EUR',
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        }],
      });
    expect(subInit.status).toBe(200);

    // Populate primary with a tx & contact and then purge them + an unfriended peer on primary
    const primBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [],
        transactions: [],
        deletedTransactionIds: [sharedTxId],
        deletedContactIds: [sharedContactId],
        unfriendedPeers: ['some_former_peer'],
      });
    expect(primBkp.status).toBe(200);

    // Sub-account's tx & contact & wallet MUST survive primary's purge loops untouched!
    const subRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: actualSubId, mode: 'ONLINE' });
    expect(subRestore.status).toBe(200);
    expect(subRestore.body.walletCash).toBe(0);
    expect((subRestore.body.transactions || []).some((t: any) => t.id === sharedTxId)).toBe(true);
    expect((subRestore.body.contacts || []).some((c: any) => c.id === sharedContactId)).toBe(true);

    // Sub-account purge of a primary tx ID must NOT purge primary's tx or contact
    const primTxId = `tx_prim_keep_${baseSeed}`;
    const primContactId = `c-online-local-prim-${baseSeed}`;
    const primKeepBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [{ id: primContactId, name: 'Primary Contact Keep', isLocal: true, isOnlineLocal: true }],
        transactions: [{
          id: primTxId,
          contactId: primContactId,
          contactName: 'Primary Contact Keep',
          isDirectCashflow: true,
          flowType: 'EXPENSE',
          signedAmount: -15,
          originalAmount: 15,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        }],
      });
    expect(primKeepBkp.status).toBe(200);
    const subPurgeBkp = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: actualSubId,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        contacts: [],
        transactions: [],
        deletedTransactionIds: [primTxId],
        deletedContactIds: [primContactId],
      });
    expect(subPurgeBkp.status).toBe(200);
    const primRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primRestore.status).toBe(200);
    expect((primRestore.body.transactions || []).some((t: any) => t.id === primTxId)).toBe(true);
    expect((primRestore.body.contacts || []).some((c: any) => c.id === primContactId)).toBe(true);

    // Bilateral debt partial-repayment by primary debtor must NOT overwrite sub-account ledger walletCash
    const loanId = `tx_pr_iso_${baseSeed}`;
    const createLoan = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({
        senderUserId: peer.user.id,
        senderUsername: peer.username,
        targetUsername: owner.username,
        transaction: {
          id: loanId,
          contactName: owner.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          dueDate: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
        },
      });
    expect([200, 201]).toContain(createLoan.status);

    const accLoan = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        senderUsername: peer.username,
        responderUsername: owner.username,
        actionType: 'CONFIRM',
        transactionId: loanId,
      });
    expect(accLoan.status).toBe(200);

    // Peer (creditor) records partial repayment of 40 USD paid by owner (debtor: 300 -> 260)
    const partRepay = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({
        debtTransactionId: loanId,
        paymentAmount: 40,
        paymentCurrency: 'USD',
        actorUsername: peer.username,
        payerUsername: owner.username,
        recipientUsername: peer.username,
      });
    expect(partRepay.status).toBe(200);

    const subAfterRepay = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: actualSubId, mode: 'ONLINE' });
    expect(subAfterRepay.status).toBe(200);
    expect(subAfterRepay.body.walletCash).toBe(0);
    expect(subAfterRepay.body.walletCurrency).toBe('EUR');
  });

  it('[#7] enforces DELETE_ACCOUNT step-up verification on /api/auth/delete-account/request-otp when lock is configured', async () => {
    const u = await createUser('deep7_del', baseSeed + 40);
    const setPin = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, pinCode: '2468', currentPassword: u.password });
    expect(setPin.status).toBe(200);

    const noStepUp = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password });
    expect(noStepUp.status).toBe(403);
    expect(noStepUp.body.stepUpRequired).toBe(true);

    const stepRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, action: 'DELETE_ACCOUNT', pinCode: '2468' });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.stepUpToken).toBeTruthy();

    const withStepUp = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, password: u.password, stepUpToken: stepRes.body.stepUpToken });
    expect(withStepUp.status).toBe(200);
    expect(withStepUp.body.success).toBe(true);
  });

  it('[#8] isolates usr-* sub-accounts, sync-batch and backup-merge wallets (0 vs primary), blocks deletion resurrection, and protects settled/confirmed txs', async () => {
    const owner = await createUser('deep8_own', baseSeed + 50);

    // Seed primary walletCash = 750
    const botHdr = { 'x-test-bot-secret': process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026' };
    const wRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .set(botHdr)
      .send({ userId: owner.user.id, walletCash: 750, walletCurrency: 'USD', mode: 'ONLINE' });
    expect(wRes.status).toBe(200);

    // 1. Unit check: isSubAccountLedgerEntryServer detects usr-* sub-account key suffixes
    expect(
      isSubAccountLedgerEntryServer(`${owner.user.id}_usr-sub999_ONLINE`, { userId: owner.user.id } as any, owner.user)
    ).toBe(true);
    expect(
      isSubAccountLedgerEntryServer(`${owner.user.id}_${owner.user.id}_ONLINE`, { userId: owner.user.id, accountId: owner.user.id } as any, owner.user)
    ).toBe(false);

    // 2. Create server sub-account (gets usr-... id)
    const subCreate = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-device-id', `deep8a-dev-${baseSeed}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `sub_tmp_${baseSeed}`,
            username: `deep8_sub_${baseSeed}`,
            email: `deep8_sub_${baseSeed}@example.com`,
            password: 'Sub!Password123',
            name: 'Sub Vault',
            isSubAccount: true,
          },
        ],
      });
    expect(subCreate.status).toBe(200);
    const subAcc = (subCreate.body.accounts || []).find((a: any) => a.username === `deep8_sub_${baseSeed}`);
    expect(subAcc?.id).toBeTruthy();

    // 3. sync-batch on sub-account MUST initialize walletCash = 0 (never inherit primary's 750)
    const batchRes = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: subAcc.id,
        batchId: `b_sub_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: `tx_sub_batch_${baseSeed}`,
            contactName: 'SubClient',
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            isDirectDebt: true,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(batchRes.status).toBe(200);

    const subAfterBatch = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: subAcc.id, mode: 'ONLINE' });
    expect(subAfterBatch.status).toBe(200);
    expect(subAfterBatch.body.walletCash).toBe(0);

    // 4. Delete a tx & contact on primary, create a settled debt on primary, then attempt resurrection & overwrite via backup-merge
    const delContactId = `c-online-local-del-${baseSeed}`;
    const delTxId = `tx_del_merge_${baseSeed}`;
    const settledTxId = `tx_settled_lock_${baseSeed}`;
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        walletCash: 750,
        contacts: [
          {
            id: delContactId,
            name: 'ToDelete',
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          },
        ],
        transactions: [
          {
            id: delTxId,
            contactId: delContactId,
            contactName: 'ToDelete',
            originalAmount: 10,
            signedAmount: -10,
            remainingAmount: 0,
            settled: true,
            isDirectDebt: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
          {
            id: settledTxId,
            contactName: 'SettledPeer',
            originalAmount: 120,
            signedAmount: -120,
            remainingAmount: 0,
            settled: true,
            isDirectDebt: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

    // Record deletedContactIds + deletedTransactionIds via primary backup omitting deleted items
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        walletCash: 750,
        deletedContactIds: [delContactId],
        deletedTransactionIds: [delTxId],
        contacts: [],
        transactions: [
          {
            id: settledTxId,
            contactName: 'SettledPeer',
            originalAmount: 120,
            signedAmount: -120,
            remainingAmount: 0,
            settled: true,
            isDirectDebt: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

    // Attempt resurrection of deleted tx/contact and overwrite of settledTxId via backup-merge
    const mergeAttack = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        contacts: [
          {
            id: delContactId,
            name: 'ToDelete',
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
            createdAt: new Date().toISOString(),
          },
        ],
        transactions: [
          {
            id: delTxId,
            contactId: delContactId,
            contactName: 'ToDelete',
            originalAmount: 999,
            signedAmount: -999,
            isDirectDebt: true,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
          {
            id: settledTxId,
            contactName: 'SettledPeer',
            originalAmount: 9999,
            signedAmount: -9999,
            remainingAmount: 9999,
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(mergeAttack.status).toBe(200);

    const primAfterMerge = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: owner.user.id, mode: 'ONLINE' });
    expect(primAfterMerge.status).toBe(200);
    expect((primAfterMerge.body.contacts || []).some((c: any) => c.id === delContactId)).toBe(false);
    expect((primAfterMerge.body.transactions || []).some((t: any) => t.id === delTxId)).toBe(false);
    const lockedTx = (primAfterMerge.body.transactions || []).find((t: any) => t.id === settledTxId);
    expect(lockedTx).toBeDefined();
    expect(lockedTx.settled).toBe(true);
    expect(lockedTx.originalAmount).toBe(120);
    expect(lockedTx.remainingAmount).toBe(0);

    // backup-merge creating fresh sub-account ledger MUST initialize walletCash = 0
    const subFreshCreate = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-device-id', `deep8b-dev-${baseSeed}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `acc_sub_bm_${baseSeed}`,
            username: `deep8_sub_bm_${baseSeed}`,
            name: 'Sub BM Vault',
            mode: 'ONLINE',
          },
        ],
      });
    expect(subFreshCreate.status).toBe(200);
    const subFreshId = (subFreshCreate.body.accounts || []).find((a: any) => a.username === `deep8_sub_bm_${baseSeed}`)?.id || `acc_sub_bm_${baseSeed}`;
    const subMergeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: subFreshId,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: `tx_sub_bm_${baseSeed}`,
            contactName: 'SubBmPeer',
            originalAmount: 15,
            signedAmount: -15,
            isDirectDebt: true,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(subMergeRes.status).toBe(200);
    const subBmRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${owner.token}`)
      .query({ userId: owner.user.id, accountId: subFreshId, mode: 'ONLINE' });
    expect(subBmRestore.status).toBe(200);
    expect(subBmRestore.body.walletCash).toBe(0);
  });

  it('[#9] isolates contacts/validate-delete and export-backup strictly between primary and sub-account ledgers', async () => {
    const owner = await createUser('deep9_iso', baseSeed + 60);
    const subCreate9 = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-device-id', `deep9-dev-${baseSeed}`)
      .send({
        userId: owner.user.id,
        accounts: [
          {
            id: `acc_sub_iso9_${baseSeed}`,
            username: `deep9_sub_${baseSeed}`,
            name: 'Sub Iso9 Vault',
            mode: 'ONLINE',
          },
        ],
      });
    expect(subCreate9.status).toBe(200);
    const subId = (subCreate9.body.accounts || []).find((a: any) => a.username === `deep9_sub_${baseSeed}`)?.id || `acc_sub_iso9_${baseSeed}`;
    const primContactId = `c-online-local-prim9-${baseSeed}`;
    const subContactId = `c-online-local-sub9-${baseSeed}`;

    const botHdr9 = { 'x-test-bot-secret': process.env.TEST_BOT_SECRET || 'fairshare-live-test-bot-2026' };
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .set(botHdr9)
      .send({ userId: owner.user.id, walletCash: 600, walletCurrency: 'USD', mode: 'ONLINE' });

    // Primary has a settled local contact
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        walletCash: 600,
        contacts: [
          {
            id: primContactId,
            name: 'SharedLabel',
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          },
        ],
        transactions: [],
      });

    // Sub-account has an UNSETTLED local contact with netBalanceUSD = -200
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: subId,
        mode: 'ONLINE',
        contacts: [
          {
            id: subContactId,
            name: 'SharedLabel',
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
            netBalanceUSD: -200,
            totalGivenUSD: 200,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
          },
        ],
        transactions: [
          {
            id: `tx_sub_open9_${baseSeed}`,
            contactId: subContactId,
            contactName: 'SharedLabel',
            signedAmount: -200,
            originalAmount: 200,
            remainingAmount: 200,
            settled: false,
            isDirectDebt: true,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

    // Primary delete validation MUST succeed (sub-account debt cannot block primary)
    const primValDel = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        contactId: primContactId,
        contactName: 'SharedLabel',
        mode: 'ONLINE',
        isOnlineLocal: true,
      });
    expect(primValDel.status).toBe(200);
    expect(primValDel.body.canDelete).toBe(true);

    // Sub-account delete validation MUST fail (400) because of its unsettled -200 balance
    const subValDel = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: subId,
        contactId: subContactId,
        contactName: 'SharedLabel',
        mode: 'ONLINE',
        isOnlineLocal: true,
      });
    expect(subValDel.status).toBe(400);
    expect(subValDel.body.canDelete).toBe(false);

    // export-backup scoped to subId returns sub-account ledger ONLY (walletCash 0, subContactId)
    const subExp = await request(app)
      .post('/api/export-backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: owner.user.id, accountId: subId });
    expect(subExp.status).toBe(200);
    expect(subExp.body.data.walletCash).toBe(0);
    expect((subExp.body.data.contacts || []).some((c: any) => c.id === subContactId)).toBe(true);
    expect((subExp.body.data.contacts || []).some((c: any) => c.id === primContactId)).toBe(false);

    // export-backup (GET & POST) scoped to primary MUST exclude sub-account contacts/txs and preserve primary's 600 USD
    const primExp = await request(app)
      .get('/api/export-backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .query({ userId: owner.user.id, accountId: owner.user.id });
    expect(primExp.status).toBe(200);
    expect(primExp.body.data.walletCash).toBe(600);
    expect((primExp.body.data.contacts || []).some((c: any) => c.id === primContactId)).toBe(true);
    expect((primExp.body.data.contacts || []).some((c: any) => c.id === subContactId)).toBe(false);
    expect((primExp.body.data.transactions || []).some((t: any) => t.id === `tx_sub_open9_${baseSeed}`)).toBe(false);
  });

  it('[#10] enforces cross-OTP escalating lockout (429 rateLimitExceeded) across all 4 OTP endpoints including identifier-switching and Gmail alias evasion', async () => {
    const u = await createUser('deep10_otp', baseSeed + 70);

    // 1. Exhaust deletion OTP #1 (5 fails), request OTP #2, then fail once (#6) from different IP -> 429 rateLimitExceeded
    const req1 = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, password: u.password });
    expect(req1.status).toBe(200);
    const badDelOtp = req1.body.code === '111111' ? '222222' : '111111';

    for (let i = 0; i < 4; i++) {
      const r = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${u.token}`)
        .set('X-Forwarded-For', `198.51.100.${i + 10}`)
        .send({ userId: u.user.id, password: u.password, otp: badDelOtp, secureDelete: true });
      expect(r.status).toBe(401);
    }
    const r5 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .set('X-Forwarded-For', '198.51.100.14')
      .send({ userId: u.user.id, password: u.password, otp: badDelOtp, secureDelete: true });
    expect(r5.status).toBe(429);
    expect(r5.body.otpLocked).toBe(true);

    const req2 = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, password: u.password });
    expect(req2.status).toBe(200);
    const badDelOtp2 = req2.body.code === '333333' ? '444444' : '333333';

    const r6 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .set('X-Forwarded-For', '203.0.113.55')
      .send({ userId: u.user.id, password: u.password, otp: badDelOtp2, secureDelete: true });
    expect(r6.status).toBe(401);

    const r7 = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .set('X-Forwarded-For', '203.0.113.56')
      .send({ userId: u.user.id, password: u.password, otp: req2.body.code, secureDelete: true });
    expect(r7.status).toBe(429);
    expect(r7.body.rateLimitExceeded).toBe(true);

    // 2. reset-password-with-otp: test BOTH cross-OTP escalation AND {email} -> {userId} / Gmail-alias switching!
    const rstGmail = `deeprst${baseSeed}@gmail.com`;
    const rstDotGmail = `deep.rst.${baseSeed}+alias@gmail.com`;
    const botTokRst = await getBotToken();
    const rstUserReg = await request(app)
      .post('/api/auth/register-init')
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .send({
        name: 'Deep Reset Gmail',
        username: `deep_rst_${baseSeed}`,
        email: rstGmail,
        password: 'Str0ng!Password123',
        botToken: botTokRst,
      });
    expect(rstUserReg.status).toBe(201);
    const rstUser = rstUserReg.body.user;
    const rstToken = rstUserReg.body.token as string;
    const rstVerReq = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${rstToken}`)
      .send({ email: rstGmail, userId: rstUser.id });
    expect(rstVerReq.status).toBe(200);
    expect(rstVerReq.body?.code).toBeTruthy();
    const rstVerRes = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${rstToken}`)
      .send({ email: rstGmail, userId: rstUser.id, otp: rstVerReq.body.code });
    expect(rstVerRes.status).toBe(200);

    const rst1 = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email: rstGmail, userId: rstUser.id, username: rstUser.username });
    expect(rst1.status).toBe(200);
    const badRst = rst1.body.code === '555555' ? '666666' : '555555';

    // First 3 attempts using Gmail dot+plus variant WITHOUT userId
    for (let i = 0; i < 3; i++) {
      const rr = await request(app)
        .post('/api/auth/reset-password-with-otp')
        .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
        .set('X-Forwarded-For', `198.51.100.${30 + i}`)
        .send({
          email: rstDotGmail,
          otp: badRst,
          newPassword: 'An0ther!StrongPassword9',
          confirmPassword: 'An0ther!StrongPassword9',
        });
      expect(rr.status).toBe(400);
    }
    // Attempt 4 switches to userId WITHOUT email
    const rr4 = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .set('X-Forwarded-For', '198.51.100.33')
      .send({
        userId: rstUser.id,
        otp: badRst,
        newPassword: 'An0ther!StrongPassword9',
        confirmPassword: 'An0ther!StrongPassword9',
      });
    expect(rr4.status).toBe(400);

    // Attempt 5 exhausts OTP #1
    const rr5 = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .set('X-Forwarded-For', '198.51.100.34')
      .send({
        userId: rstUser.id,
        email: rstGmail,
        otp: badRst,
        newPassword: 'An0ther!StrongPassword9',
        confirmPassword: 'An0ther!StrongPassword9',
      });
    expect(rr5.status).toBe(400);
    expect(rr5.body.otpExhausted).toBe(true);

    const rst2 = await request(app)
      .post('/api/auth/send-reset-otp')
      .set('x-bypass-cooldown', 'true')
      .send({ email: rstGmail, userId: rstUser.id, username: rstUser.username });
    expect(rst2.status).toBe(200);
    const badRst2 = rst2.body.code === '777777' ? '888888' : '777777';

    // Attempt 6 fails using dot+plus alias (accumulates to 6 failures across resolved keys!)
    const rr6 = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .set('X-Forwarded-For', '203.0.113.77')
      .send({
        email: rstDotGmail,
        otp: badRst2,
        newPassword: 'An0ther!StrongPassword9',
        confirmPassword: 'An0ther!StrongPassword9',
      });
    expect(rr6.status).toBe(400);

    // Attempt 7 switches back to userId + real OTP from new IP -> MUST be 429 rateLimitExceeded!
    const rr7 = await request(app)
      .post('/api/auth/reset-password-with-otp')
      .set('User-Agent', 'Mozilla/5.0 FairShare-DeepAuditTest')
      .set('X-Forwarded-For', '203.0.113.78')
      .send({
        userId: rstUser.id,
        otp: rst2.body.code,
        newPassword: 'An0ther!StrongPassword9',
        confirmPassword: 'An0ther!StrongPassword9',
      });
    expect(rr7.status).toBe(429);
    expect(rr7.body.rateLimitExceeded).toBe(true);

    // 3. confirm-verify-email-otp cross-OTP & identifier-switching lockout
    const unv = await createUser('deep10_ev', baseSeed + 71, { skipVerify: true });
    const evReq1 = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ email: unv.email, userId: unv.user.id });
    expect(evReq1.status).toBe(200);
    const badEv1 = evReq1.body.code === '121212' ? '343434' : '121212';

    for (let i = 0; i < 4; i++) {
      const er = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${unv.token}`)
        .set('X-Forwarded-For', `198.51.100.${50 + i}`)
        .send(i % 2 === 0 ? { email: unv.email, otp: badEv1 } : { userId: unv.user.id, otp: badEv1 });
      expect(er.status).toBe(400);
    }
    const er5 = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('X-Forwarded-For', '198.51.100.54')
      .send({ email: unv.email, otp: badEv1 });
    expect(er5.status).toBe(400);
    expect(er5.body.otpExhausted).toBe(true);

    const evReq2 = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ email: unv.email, userId: unv.user.id });
    expect(evReq2.status).toBe(200);
    const badEv2 = evReq2.body.code === '565656' ? '787878' : '565656';

    const er6 = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('X-Forwarded-For', '203.0.113.85')
      .send({ email: unv.email, otp: badEv2 });
    expect(er6.status).toBe(400);

    const er7 = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${unv.token}`)
      .set('X-Forwarded-For', '203.0.113.86')
      .send({ userId: unv.user.id, otp: evReq2.body.code });
    expect(er7.status).toBe(429);
    expect(er7.body.rateLimitExceeded).toBe(true);

    // 4. register-verify cross-OTP & Gmail-alias lockout
    const pendingFile10 = path.join(os.tmpdir(), `fairshare-test-data-${process.pid}`, 'pending_registrations.json');
    const regCanonEmail = `deepreg${baseSeed}@gmail.com`;
    const regAliasEmail = `deep.reg.${baseSeed}+test@gmail.com`;
    const seedPendingReg = (otpCode: string) => {
      let curP: Record<string, any> = {};
      try {
        curP = JSON.parse(fs.readFileSync(pendingFile10, 'utf-8') || '{}');
      } catch {}
      const rec = {
        otp: otpCode,
        expiresAt: Date.now() + 15 * 60 * 1000,
        failedAttempts: 0,
        userData: {
          username: `deep_reg10_${baseSeed}`,
          email: regCanonEmail,
          password: 'Str0ng!Password123',
          name: 'Deep Reg 10',
        },
      };
      curP[regCanonEmail] = rec;
      fs.mkdirSync(path.dirname(pendingFile10), { recursive: true });
      fs.writeFileSync(pendingFile10, JSON.stringify(curP, null, 2), 'utf-8');
    };
    try {
      seedPendingReg('135790');
      for (let i = 0; i < 4; i++) {
        const rv = await request(app)
          .post('/api/auth/register-verify')
          .set('X-Forwarded-For', `198.51.100.${70 + i}`)
          .send({ email: i % 2 === 0 ? regCanonEmail : regAliasEmail, otp: '999999' });
        expect(rv.status).toBe(400);
      }
      const rv5 = await request(app)
        .post('/api/auth/register-verify')
        .set('X-Forwarded-For', '198.51.100.74')
        .send({ email: regAliasEmail, otp: '999999' });
      expect(rv5.status).toBe(400);
      expect(rv5.body.otpExhausted).toBe(true);

      // Re-issue pending registration OTP #2
      seedPendingReg('246810');
      const rv6 = await request(app)
        .post('/api/auth/register-verify')
        .set('X-Forwarded-For', '203.0.113.95')
        .send({ email: regCanonEmail, otp: '888888' });
      expect(rv6.status).toBe(400);

      const rv7 = await request(app)
        .post('/api/auth/register-verify')
        .set('X-Forwarded-For', '203.0.113.96')
        .send({ email: regAliasEmail, otp: '246810' });
      expect(rv7.status).toBe(429);
      expect(rv7.body.rateLimitExceeded).toBe(true);
    } finally {
      try {
        const cleanupP = JSON.parse(fs.readFileSync(pendingFile10, 'utf-8') || '{}');
        delete cleanupP[regCanonEmail];
        delete cleanupP[regAliasEmail];
        fs.writeFileSync(pendingFile10, JSON.stringify(cleanupP, null, 2), 'utf-8');
      } catch {}
    }
  });

  it('[#11] encrypts PENDING_UNLOAD_BACKUP_KEY and fairshare_settings_* vaults via fs_enc_v2 and WebCrypto fs_aes_v1 AES-GCM', async () => {
    const store = new Map<string, string>();
    const prevLS = (global as any).localStorage;
    const prevWin = (global as any).window;

    const mockLS = {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => store.set(k, String(v)),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
    const origSubtle = (globalThis as any).crypto?.subtle;
    (global as any).localStorage = mockLS;
    (global as any).window = {
      localStorage: mockLS,
      crypto: (globalThis as any).crypto,
    };

    try {
      clearVaultCacheForTest();
      const accId = `u_vault11_${baseSeed}`;
      const settingsKey = `fairshare_settings_${accId}_ONLINE`;

      // 1. Save pending unload financial backup snapshot
      savePendingUnloadBackup(`${accId}_${accId}`, {
        userId: accId,
        accountId: accId,
        mode: 'ONLINE',
        walletCash: 845,
        contacts: [
          {
            id: `c_vault11_${baseSeed}`,
            name: 'ConfidentialVaultContact',
            phone: '+96170999888',
            netBalanceUSD: -120,
            totalGivenUSD: 120,
            totalPaidUSD: 0,
            createdAt: new Date().toISOString(),
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
        ],
        transactions: [],
      });

      // 2. Save account settings
      storageService.saveSettings(
        {
          language: 'ar',
          theme: 'light',
          currency: 'USD',
          walletCurrency: 'USD',
          hapticsEnabled: true,
          currentWalletCash: 845,
        },
        accId,
        'ONLINE'
      );

      // Immediate localStorage representation is encrypted (never plaintext)
      const rawUnloadSync = store.get(PENDING_UNLOAD_BACKUP_KEY) || '';
      const rawSettingsSync = store.get(settingsKey) || '';
      expect(rawUnloadSync.startsWith('fs_enc_v2:') || rawUnloadSync.startsWith('fs_aes_v1:')).toBe(true);
      expect(rawUnloadSync).not.toContain('ConfidentialVaultContact');
      expect(rawSettingsSync.startsWith('fs_enc_v2:') || rawSettingsSync.startsWith('fs_aes_v1:')).toBe(true);
      expect(rawSettingsSync).not.toContain('currentWalletCash');

      // Upgrade via Web Crypto AES-GCM and verify full reload hydration roundtrip
      expect(origSubtle).toBeDefined();
      await flushPendingVaultEncryption();
      expect((store.get(PENDING_UNLOAD_BACKUP_KEY) || '').startsWith('fs_aes_v1:')).toBe(true);
      expect((store.get(settingsKey) || '').startsWith('fs_aes_v1:')).toBe(true);

      clearVaultCacheForTest();
      await hydrateVaultAesGcmCache();

      const restoredUnload = getPendingUnloadBackup(accId, accId);
      expect(restoredUnload?.walletCash).toBe(845);
      expect(restoredUnload?.contacts?.[0]?.name).toBe('ConfidentialVaultContact');

      const restoredSettings = storageService.getSettings(accId, 'ONLINE');
      expect(restoredSettings.currency).toBe('USD');
      expect(restoredSettings.currentWalletCash).toBe(845);

      clearPendingUnloadBackup(accId, accId);
      expect(getPendingUnloadBackup(accId, accId)).toBeNull();
    } finally {
      clearVaultCacheForTest();
      (global as any).localStorage = prevLS;
      (global as any).window = prevWin;
    }
  });

  it('[#12] verifies runtime tamper detection in SecurityLockScreen, IndexedDB key isolation in storageService, and WebAuthn assertion checks', async () => {
    // Helper creating an in-memory IndexedDB mock compatible with storageService & biometrics
    const idbDatabases = new Map<string, Map<string, Map<string, any>>>();
    const createMockIndexedDB = () => ({
      open: (dbName: string) => {
        const req: any = {
          result: null,
          error: null,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          let stores = idbDatabases.get(dbName);
          const isNew = !stores;
          if (!stores) {
            stores = new Map();
            idbDatabases.set(dbName, stores);
          }
          const dbObj: any = {
            objectStoreNames: {
              contains: (sName: string) => stores!.has(sName),
            },
            createObjectStore: (sName: string) => {
              if (!stores!.has(sName)) stores!.set(sName, new Map());
              return {};
            },
            transaction: (sName: string) => {
              const storeData = stores!.get(sName) || new Map<string, any>();
              stores!.set(sName, storeData);
              const tx: any = {
                oncomplete: null,
                onerror: null,
                error: null,
                objectStore: () => ({
                  get: (key: string) => {
                    const gReq: any = { result: undefined, onsuccess: null, onerror: null };
                    queueMicrotask(() => {
                      gReq.result = storeData.get(key);
                      gReq.onsuccess?.();
                      tx.oncomplete?.();
                    });
                    return gReq;
                  },
                  put: (val: any) => {
                    const k = val?.id;
                    if (k !== undefined) storeData.set(k, val);
                    queueMicrotask(() => {
                      tx.oncomplete?.();
                    });
                    return {};
                  },
                }),
              };
              return tx;
            },
            close: () => {},
          };
          req.result = dbObj;
          if (isNew && typeof req.onupgradeneeded === 'function') {
            req.onupgradeneeded();
          }
          req.onsuccess?.();
        });
        return req;
      },
    });

    const origLs = (globalThis as any).localStorage;
    const origIdb = (globalThis as any).indexedDB;
    const origWin = (globalThis as any).window;
    const origNav = (globalThis as any).navigator;
    const storeMap = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, String(v)); },
      removeItem: (k: string) => { storeMap.delete(k); },
      key: (idx: number) => Array.from(storeMap.keys())[idx] ?? null,
      get length() { return storeMap.size; },
    };
    (globalThis as any).indexedDB = createMockIndexedDB();

    try {
      // 1. SecurityLockScreen runtime tamper & deletion-during-throttle resistance
      const lockUid = `rt_lock_${baseSeed}`;
      clearLockState(lockUid);
      const lockedFuture = Date.now() + 30000;
      saveLockState(lockUid, { failCount: 4, lockedUntil: lockedFuture });
      const loadedOk = loadLockState(lockUid);
      expect(loadedOk.failCount).toBe(4);
      expect(loadedOk.tampered).toBeUndefined();

      const lockKey = `fairshare_lock_attempts_${lockUid}`;
      const existingRaw = JSON.parse(storeMap.get(lockKey) || '{}');
      // Mutate counter without recomputing tag -> tampered: true + escalated counter
      storeMap.set(lockKey, JSON.stringify({ ...existingRaw, failCount: 0, lockedUntil: 0 }));
      const loadedMutated = loadLockState(lockUid);
      expect(loadedMutated.tampered).toBe(true);
      expect(loadedMutated.failCount).toBeGreaterThanOrEqual(5);
      expect(loadedMutated.lockedUntil).toBeGreaterThan(Date.now());

      // Delete localStorage entry completely mid-throttle -> inMemoryLockThrottle catches & escalates
      storeMap.delete(lockKey);
      const loadedDeleted = loadLockState(lockUid);
      expect(loadedDeleted.tampered).toBe(true);
      expect(loadedDeleted.failCount).toBe(5);
      expect(loadedDeleted.lockedUntil).toBeGreaterThanOrEqual(Date.now() + 50000);
      clearLockState(lockUid);

      // 2. storageService with IndexedDB enabled: never persists raw vault seed in localStorage and writes fs_aes_v1 directly
      clearVaultCacheForTest();
      const idbTxKey = `fairshare_txs_idb_rt_${baseSeed}_ONLINE`;
      const secretNotePayload = JSON.stringify([{ id: 'tx_idb_1', note: 'IDB AES Vault Only' }]);
      storageService.saveTransactions(JSON.parse(secretNotePayload), `idb_rt_${baseSeed}`, 'ONLINE');
      await flushPendingVaultEncryption();
      expect(storeMap.get('fairshare_device_vault_seed_v1')).toBeUndefined();
      expect(storeMap.get(idbTxKey)).toMatch(/^fs_aes_v1:/);
      clearVaultCacheForTest();
      await hydrateVaultAesGcmCache();
      const reloadedFromIdb = storageService.getTransactions(`idb_rt_${baseSeed}`, 'ONLINE');
      expect(reloadedFromIdb).toHaveLength(1);
      expect(reloadedFromIdb[0].note).toBe('IDB AES Vault Only');

      // 3. biometrics.ts performWebAuthnAssertion & registerBiometricCredential runtime verification
      const bioReg = await registerBiometricCredential(`bio_rt_${baseSeed}`);
      expect(bioReg).not.toBeNull();
      expect(bioReg?.credentialId).toMatch(/^cred_/);
      expect(bioReg?.publicKeySpki).toBeTruthy();
      expect(await registerBiometricCredential('default')).toBeNull();

      const subtle = globalThis.crypto.subtle;
      const expectedHostname = 'app.fairshare.example';
      const expectedOrigin = `https://${expectedHostname}`;
      const rpHash = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(expectedHostname)));
      const challengeBytes = new Uint8Array(32).fill(7);
      const challengeB64Url = Buffer.from(challengeBytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

      let mockAssertionConfig = {
        type: 'webauthn.get',
        challenge: challengeB64Url,
        origin: expectedOrigin,
        flags: 0x05, // UP (0x01) + UV (0x04)
        rpHashOverride: rpHash,
      };

      const buildMockCredential = () => {
        const authData = new Uint8Array(37);
        authData.set(mockAssertionConfig.rpHashOverride, 0);
        authData[32] = mockAssertionConfig.flags;
        const clientDataBytes = new TextEncoder().encode(
          JSON.stringify({
            type: mockAssertionConfig.type,
            challenge: mockAssertionConfig.challenge,
            origin: mockAssertionConfig.origin,
          })
        );
        return {
          rawId: new Uint8Array([1, 2, 3, 4]).buffer,
          response: {
            signature: new Uint8Array([9, 8, 7, 6]).buffer,
            authenticatorData: authData.buffer,
            clientDataJSON: clientDataBytes.buffer,
          },
        };
      };

      (globalThis as any).window = {
        PublicKeyCredential: class {},
        location: { hostname: expectedHostname, origin: expectedOrigin },
        crypto: globalThis.crypto,
      };
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: {
          credentials: {
            get: async () => buildMockCredential(),
          },
        },
      });

      expect(await performWebAuthnAssertion(challengeBytes)).toBe(true);

      mockAssertionConfig = { ...mockAssertionConfig, origin: 'https://evil.example' };
      expect(await performWebAuthnAssertion(challengeBytes)).toBe(false);

      mockAssertionConfig = { ...mockAssertionConfig, origin: expectedOrigin, type: 'webauthn.create' };
      expect(await performWebAuthnAssertion(challengeBytes)).toBe(false);

      mockAssertionConfig = { ...mockAssertionConfig, type: 'webauthn.get', flags: 0x01 }; // Missing UV
      expect(await performWebAuthnAssertion(challengeBytes)).toBe(false);

      const badRpHash = new Uint8Array(rpHash);
      badRpHash[0] ^= 0xff;
      mockAssertionConfig = { ...mockAssertionConfig, flags: 0x05, rpHashOverride: badRpHash };
      expect(await performWebAuthnAssertion(challengeBytes)).toBe(false);
    } finally {
      clearVaultCacheForTest();
      (globalThis as any).localStorage = origLs;
      (globalThis as any).indexedDB = origIdb;
      (globalThis as any).window = origWin;
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        writable: true,
        value: origNav,
      });
    }
  });
});
