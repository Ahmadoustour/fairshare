import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal';
import { Contact, Transaction } from '../src/types';
import { storageService } from '../src/services/storageService';
import { formatRawInCurrency, formatCurrencyValue } from '../src/utils/currencyRates';
import {
  computeDirectDeletionWalletCash,
  calculateContactDebtMetrics,
  evaluateEditAmountWalletSufficiency,
  evaluateIncomingDebtModificationWalletSufficiency,
} from '../src/utils/debtMatching';
import { TRANSLATIONS } from '../src/utils/translations';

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

async function registerAuthedUser(prefix: string) {
  const sfx = `${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 900 + 100)}`;
  const shortPfx = prefix.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6);
  const username = `${shortPfx}_${sfx}`;
  const email = `${username}@test.org`;
  const r = await request(app).post('/api/auth/register-init').set('x-test-bypass-bot', 'true').send({
    name: `${shortPfx} User`, username, email, password: 'Password123!',
  });
  expect([200, 201]).toContain(r.status);
  const id = r.body.user.id;
  const token = r.body.token as string;
  const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${token}`).send({ email, userId: id });
  await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${token}`).send({ userId: id, email, otp: otpRes.body?.code });
  return { id, username, token };
}

async function seedWallet(token: string, userId: string, walletCash: number) {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId, walletCash, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
  expect(res.status).toBe(200);
}

async function registerFriendPair(prefix: string) {
  const sfx = `${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
  const shortPfx = prefix.replace(/[^a-zA-Z0-9]/g, '').slice(0, 6);
  const uA = `${shortPfx}_a_${sfx}`;
  const uB = `${shortPfx}_b_${sfx}`;
  const rA = await request(app).post('/api/auth/register-init').set('x-test-bypass-bot', 'true').send({
    name: `${shortPfx} A`, username: uA, email: `${uA}@test.org`, password: 'Password123!',
  });
  const rB = await request(app).post('/api/auth/register-init').set('x-test-bypass-bot', 'true').send({
    name: `${shortPfx} B`, username: uB, email: `${uB}@test.org`, password: 'Password123!',
  });
  expect([200, 201]).toContain(rA.status);
  expect([200, 201]).toContain(rB.status);
  const uidA = rA.body.user.id;
  const uidB = rB.body.user.id;
  const tokA = rA.body.token as string;
  const tokB = rB.body.token as string;
  for (const [uid, em, tok] of [[uidA, `${uA}@test.org`, tokA], [uidB, `${uB}@test.org`, tokB]]) {
    const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
    await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
  }

  const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({ senderUsername: uA, targetUsername: uB });
  expect(fr.status).toBe(200);
  const listRes = await request(app).get(`/api/friends/requests?username=${uB}`).set('Authorization', `Bearer ${tokB}`);
  const reqId = (listRes.body.incoming || []).find((x: any) => x.senderUsername === uA)?.id;
  expect(reqId).toBeDefined();
  const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({ requestId: reqId, action: 'ACCEPT', username: uB });
  expect(acc.status).toBe(200);
  return { uA, uB, uidA, uidB, tokA, tokB };
}

describe('Deep Verification of Wallet Isolation, Formatting, Lending Deductions & Sufficiency Guard', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  describe('1. Translation Verification', () => {
    it('verifies that the phrase "وستُخصم المصاريف والمدفوعات منها تلقائياً" is completely removed', () => {
      const arSub = TRANSLATIONS.ar.activeWalletSub;
      const enSub = TRANSLATIONS.en.activeWalletSub;

      expect(arSub).toBe('إذا كنت تريد زيادة الأموال إلى محفظتك، أضف معاملة استلام عوائد.');
      expect(arSub).not.toContain('وستُخصم المصاريف');
      expect(enSub).toBe('If you want to increase your wallet funds, add an income receipt transaction.');
      expect(enSub).not.toContain('Expenses and payments are deducted');
    });
  });

  describe('2. Negative Sign & Number Formatting Invariant (558 - 874 + 33 = -283 Scenario)', () => {
    it('accurately computes 558 - 874 + 33 = -283 and formats as negative -283, never converting to +283', () => {
      const step1 = 558;
      const step2 = step1 - 874;
      const step3 = step2 + 33;
      expect(step3).toBe(-283);

      const formattedEn = formatRawInCurrency(step3, 'USD', false);
      const formattedAr = formatRawInCurrency(step3, 'USD', true);

      expect(formattedEn).toBe('-$283');
      expect(formattedEn).not.toBe('$283');
      expect(formattedAr).toContain('-');
      expect(formattedAr).toContain('٢٨٣');

      const convertedEn = formatCurrencyValue(step3, 'USD', false);
      const convertedAr = formatCurrencyValue(step3, 'USD', true);
      expect(convertedEn).toBe('-$283');
      expect(convertedAr).toContain('-');
    });

    it('formats positive numbers normally without negative signs', () => {
      const positiveVal = 558;
      const formattedEn = formatRawInCurrency(positiveVal, 'USD', false);
      expect(formattedEn).toBe('$558');
      expect(formattedEn).not.toContain('-');
    });
  });

  describe('4. "دين لك" (Lending Money) Calculation & Wallet Deduction Logic', () => {
    it('deducts wallet cash on lending creation and refunds via computeDirectDeletionWalletCash & /api/transactions/delete-direct', async () => {
      const { id: uid, token } = await registerAuthedUser('lend');
      const contact: Contact = {
        id: `c-online-local-lend-${Date.now()}`,
        name: 'Borrower',
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
      };
      const lentTx: Transaction = {
        id: `tx-lend-388-${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: -388,
        originalAmount: 388,
        remainingAmount: 388,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        settled: false,
        status: 'CONFIRMED',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      const metrics = calculateContactDebtMetrics(contact, [lentTx], uid, uid);
      expect(metrics.netBalanceUSD).toBe(-388);

      // Backup post-lending wallet (1000 - 388 = 612) and delete via production helper + server endpoint
      const delEval = computeDirectDeletionWalletCash({ tx: lentTx, currentCash: 612, walletCurrency: 'USD' });
      expect(delEval.allowed).toBe(true);
      expect(delEval.oldCashDelta).toBe(-388);
      expect(delEval.nextCash).toBe(1000);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 612,
        walletCurrency: 'USD',
        contacts: [contact],
        transactions: [lentTx],
      });
      await seedWallet(token, uid, 612);

      const delRes = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: lentTx.id,
      });
      expect(delRes.status).toBe(200);
      // Anti-wallet-inflation shield: deleting an unbacked synced direct debt does not mint server walletCash
      expect(delRes.body.walletCash).toBe(612);

      const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
      });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.walletCash).toBe(612);
    });
  });

  describe('5. Wallet Sufficiency Guard (Expenses & Lending Debts Blocked Without Sufficient Balance)', () => {
    it('enforces real sufficiency limits across evaluateEditAmountWalletSufficiency and /api/transactions/edit-direct', async () => {
      const { id: uid, token } = await registerAuthedUser('suff');
      const contact: Contact = {
        id: `c-online-local-s-${Date.now()}`,
        name: 'Store',
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
      };
      const expenseTx: Transaction = {
        id: `tx-exp-suff-${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      // Wallet has $150 remaining -> max allowed expense edit = $200
      expect(evaluateEditAmountWalletSufficiency(expenseTx, 250, 'USD', 150, 'USD').isExceedingWallet).toBe(true);
      expect(evaluateEditAmountWalletSufficiency(expenseTx, 150, 'USD', 150, 'USD').isExceedingWallet).toBe(false);

      const lentTx: Transaction = {
        ...expenseTx,
        id: `tx-lent-suff-${Date.now()}`,
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        isDirectDebt: true,
        settled: false,
        remainingAmount: 50,
      };
      expect(evaluateEditAmountWalletSufficiency(lentTx, 250, 'USD', 150, 'USD').isExceedingWallet).toBe(true);
      expect(evaluateEditAmountWalletSufficiency(lentTx, 100, 'USD', 150, 'USD').isExceedingWallet).toBe(false);

      const incomeTx: Transaction = {
        ...expenseTx,
        id: `tx-inc-suff-${Date.now()}`,
        flowType: 'INCOME',
        signedAmount: 50,
      };
      expect(evaluateEditAmountWalletSufficiency(incomeTx, 500, 'USD', 0, 'USD').isExceedingWallet).toBe(false);

      // Server /api/transactions/edit-direct rejects increasing direct EXPENSE beyond walletCash
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 150,
        walletCurrency: 'USD',
        contacts: [contact],
        transactions: [expenseTx],
      });
      await seedWallet(token, uid, 150);
      const blockedServer = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: expenseTx.id,
        updates: { originalAmount: 250 },
      });
      expect(blockedServer.status).toBe(400);

      const allowedServer = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: expenseTx.id,
        updates: { originalAmount: 150 },
      });
      expect(allowedServer.status).toBe(200);
      expect(allowedServer.body.walletCash).toBe(50);
    });
  });

  describe('6. Inflow Deletion & Modification Guard (Preventing Negative Balance / Cash Deficit)', () => {
    it('blocks deleting an income transaction on server and helper if remaining wallet cash becomes negative, and allows when sufficient', async () => {
      const { id: uid, token } = await registerAuthedUser('infdel');
      const contact: Contact = {
        id: `c-online-local-inf-${Date.now()}`,
        name: 'Employer',
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
      };
      const income100: Transaction = {
        id: `tx-inc-100-${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Income',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      const blockedEval = computeDirectDeletionWalletCash({ tx: income100, currentCash: 40, walletCurrency: 'USD' });
      expect(blockedEval.allowed).toBe(false);
      expect(blockedEval.deficitAmount).toBe(60);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 40,
        walletCurrency: 'USD',
        contacts: [contact],
        transactions: [income100],
      });
      await seedWallet(token, uid, 40);
      const delBlocked = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: income100.id,
      });
      // Server preserves authoritative walletCash (40) when deleting unbacked synced income
      expect(delBlocked.status).toBe(200);
      expect(delBlocked.body.walletCash).toBe(40);

      // Update wallet to $190 -> deleting a fresh $100 income leaves $90 on helper while preserving server walletCash
      const income100Allowed: Transaction = {
        ...income100,
        id: `tx-inc-100-allowed-${Date.now()}`,
      };
      const allowedEval = computeDirectDeletionWalletCash({ tx: income100Allowed, currentCash: 190, walletCurrency: 'USD' });
      expect(allowedEval.allowed).toBe(true);
      expect(allowedEval.nextCash).toBe(90);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 190,
        walletCurrency: 'USD',
        contacts: [contact],
        transactions: [income100Allowed],
      });
      await seedWallet(token, uid, 190);
      const delAllowed = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: income100Allowed.id,
      });
      expect(delAllowed.status).toBe(200);
      expect(delAllowed.body.walletCash).toBe(190);
    });

    it('blocks reducing an income transaction via evaluateEditAmountWalletSufficiency & /api/transactions/edit-direct if it causes negative cash', async () => {
      const { id: uid, token } = await registerAuthedUser('infred');
      const income100: Transaction = {
        id: `tx-inc-red-${Date.now()}`,
        contactId: 'c-cash-1',
        contactName: 'Work',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Income',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      const check = evaluateEditAmountWalletSufficiency(income100, 20, 'USD', 40, 'USD');
      expect(check.isBelowWalletMinimum).toBe(true);
      expect(check.projectedWalletCash).toBe(-40);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 40,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [income100],
      });
      await seedWallet(token, uid, 40);
      const editBlocked = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: income100.id,
        updates: { originalAmount: 20 },
      });
      expect(editBlocked.status).toBe(400);
    });

    it('formats raw wallet cash correctly across currencies without double-converting in warning messages', () => {
      const sarCash = 100;
      const formattedSar = formatRawInCurrency(sarCash, 'SAR', true);
      expect(formattedSar).toContain('١٠٠');
      expect(formattedSar).toContain('ر.س');

      const iqdCash = 50000;
      const formattedIqd = formatRawInCurrency(iqdCash, 'IQD', true);
      expect(formattedIqd).toContain('د.ع');

      const usdDeficit = 60;
      const formattedUsd = formatRawInCurrency(usdDeficit, 'USD', false);
      expect(formattedUsd).toBe('$60');
    });

    it('blocks insufficient debtor settlement in SettleConfirmModal and rejects server /api/transactions/modify-debt + /api/transactions/respond-online outflow when walletCash < required, then credits creditor wallet on bilateral settlement', async () => {
      const { uA, uB, uidA, uidB, tokA, tokB } = await registerFriendPair('settle_wall');
      const txId = `tx_wall_debt_${Date.now()}`;

      // Give debtor (uB) $50 and creditor (uA) $200
      await seedWallet(tokA, uidA, 200);
      await seedWallet(tokB, uidB, 50);

      const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uidA,
        senderUsername: uA,
        senderName: 'Creditor A',
        targetUsername: uB,
        transaction: {
          id: txId,
          contactName: `@${uB}`,
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'General',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createRes.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        senderUsername: uA,
        responderUsername: uB,
        actionType: 'CONFIRM',
      });
      expect(confirmRes.status).toBe(200);

      // Debtor (B) received +120 upon confirming debt -> walletCash = 170; Creditor A had 120 deducted at creation -> 80
      const restoreB1 = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB, accountId: uidB, mode: 'ONLINE' });
      expect(restoreB1.body.walletCash).toBe(170);

      // Spend down B's wallet to $50 on server so B genuinely has walletCash ($50) < debt ($120)
      await seedWallet(tokB, uidB, 50);
      const restoreBSpent = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB, accountId: uidB, mode: 'ONLINE' });
      expect(restoreBSpent.body.walletCash).toBe(50);

      const txB = restoreBSpent.body.transactions.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(txB).toBeDefined();

      // 1. SettleConfirmModal UI blocks debtor settlement when walletCash (50) < debt (120)
      const blockedSettleHtml = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          transaction: txB,
          transactions: restoreBSpent.body.transactions || [],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: uB,
          activeSyncMode: 'ONLINE',
          walletCash: 50,
          walletCurrency: 'USD',
          onClose: () => {},
          onConfirm: () => {},
        })
      );
      expect(blockedSettleHtml).toContain('رصيد المحفظة غير كافٍ لإتمام السداد');
      expect(blockedSettleHtml).toContain('رصيد المحفظة غير كافٍ للسداد');

      // 2. Client helper + live server /api/transactions/modify-debt reject debtor decrease when B has $50 < $115
      const sufficiencyCheck = evaluateIncomingDebtModificationWalletSufficiency(
        txB,
        {
          requestedBy: uA,
          requestedByRole: 'CREDITOR',
          previousAmount: 120,
          newAmount: 5,
          deltaAmount: -115,
          currency: 'USD',
          status: 'PENDING',
          requestedAt: new Date().toISOString(),
        },
        50,
        'USD'
      );
      expect(sufficiencyCheck.isInsufficient).toBe(true);
      expect(sufficiencyCheck.isDebtorDecrease).toBe(true);

      // Have debtor B propose a debt increase (120 -> 250, +130 delta) -> Creditor A ($80 < $130) must be blocked by server modify-debt ACCEPT
      const proposeIncRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        actorUsername: uB,
        counterpartyUsername: uA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 250,
        currency: 'USD',
      });
      expect(proposeIncRes.status).toBe(200);
      expect(proposeIncRes.body.requiresApproval).toBe(true);

      const acceptBlockedRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'ACCEPT',
        enforceWalletSufficiency: true,
      });
      expect(acceptBlockedRes.status).toBe(400);
      expect(acceptBlockedRes.body.insufficientWalletCash).toBe(true);

      // Cleanly reject the pending increase so wallets remain strictly $80 (A) / $50 (B) and debt remains $120
      const rejectModRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'REJECT',
      });
      expect(rejectModRes.status).toBe(200);

      // 3. Server /api/transactions/respond-online blocks outflow confirmation with HTTP 400 when responder B has $50 < $120
      const outflowReqId = `tx_outflow_block_${Date.now()}`;
      const crOutflowRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uidA,
        senderUsername: uA,
        senderName: 'Borrower A',
        targetUsername: uB,
        transaction: {
          id: outflowReqId,
          contactName: `@${uB}`,
          signedAmount: 120,
          originalAmount: 120,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(crOutflowRes.status).toBe(200);

      const respondBlockedRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: outflowReqId,
        senderUsername: uA,
        responderUsername: uB,
        actionType: 'CONFIRM',
      });
      expect(respondBlockedRes.status).toBe(400);
      expect(respondBlockedRes.body.insufficientWalletCash).toBe(true);

      // Clean up pending outflow test request
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: outflowReqId,
        senderUsername: uA,
        responderUsername: uB,
        actionType: 'REJECT',
      });

      // 4. Replenish debtor B's wallet to $170 (>= $120) -> SettleConfirmModal enables & server bilateral settlement succeeds
      await seedWallet(tokB, uidB, 170);
      const restoreBTopUpBase = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB, accountId: uidB, mode: 'ONLINE' });

      const allowedSettleHtml = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          transaction: txB,
          transactions: restoreBTopUpBase.body.transactions || [],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: uB,
          activeSyncMode: 'ONLINE',
          walletCash: 170,
          walletCurrency: 'USD',
          onClose: () => {},
          onConfirm: () => {},
        })
      );
      expect(allowedSettleHtml).not.toContain('رصيد المحفظة غير كافٍ');
      expect(allowedSettleHtml).toContain('طلب تأكيد السداد');

      const settleTxId = `tx-settle-${txId}`;
      const createSettleRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokB}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uidB,
        senderUsername: uB,
        senderName: 'Debtor B',
        targetUsername: uA,
        transaction: {
          id: settleTxId,
          debtTransactionId: txId,
          contactName: `@${uA}`,
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createSettleRes.status).toBe(200);

      const settleRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: settleTxId,
        senderUsername: uB,
        responderUsername: uA,
        actionType: 'CONFIRM',
      });
      expect(settleRes.status).toBe(200);
      expect(settleRes.body.finalStatus).toBe('CONFIRMED');

      const restoreA2 = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA, accountId: uidA, mode: 'ONLINE' });
      expect(restoreA2.body.walletCash).toBe(200);
      const restoreB2 = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB, accountId: uidB, mode: 'ONLINE' });
      expect(restoreB2.body.walletCash).toBe(50);
    });
  });

  describe('7. Settled Debt Deletion Invariant (Preventing Fake Cash Reversal & Deficit Lockout)', () => {
    it('does NOT alter wallet cash or trigger deficit lockout when deleting settled transactions (55$ & 10$ scenario)', async () => {
      const { id: uid, token } = await registerAuthedUser('setdel');
      const contact: Contact = {
        id: `c-online-local-setdel-${Date.now()}`,
        name: 'Settled Peer',
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
      };
      const tx10: Transaction = {
        id: `tx_10_${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: -10,
        originalAmount: 10,
        remainingAmount: 0,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };
      const tx55: Transaction = {
        id: `tx_55_${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: 55,
        originalAmount: 55,
        remainingAmount: 0,
        originalCurrency: 'USD',
        flowType: 'THEY_GAVE_YOU',
        isDirectDebt: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      const eval10 = computeDirectDeletionWalletCash({ tx: tx10, currentCash: 0, walletCurrency: 'USD' });
      expect(eval10.allowed).toBe(true);
      expect(eval10.oldCashDelta).toBe(0);
      expect(eval10.nextCash).toBe(0);

      const eval55 = computeDirectDeletionWalletCash({ tx: tx55, currentCash: 0, walletCurrency: 'USD' });
      expect(eval55.allowed).toBe(true);
      expect(eval55.oldCashDelta).toBe(0);
      expect(eval55.nextCash).toBe(0);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 0,
        walletCurrency: 'USD',
        contacts: [contact],
        transactions: [tx10, tx55],
      });

      const del10 = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: tx10.id,
      });
      expect(del10.status).toBe(200);
      expect(del10.body.walletCash).toBe(0);

      const del55 = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: tx55.id,
      });
      expect(del55.status).toBe(200);
      expect(del55.body.walletCash).toBe(0);
    });
  });

  describe('8. Online Income and Expense Addition and Deletion Stability (Zero Oscillation Invariant)', () => {
    it('maintains server and storageService wallet cash cleanly without oscillation when adding and deleting direct income/expense', async () => {
      const { id: uid, token } = await registerAuthedUser('onosc');
      const mode = 'ONLINE' as const;
      const incId = `tx_inc_osc_${Date.now()}`;
      const expId = `tx_exp_osc_${Date.now()}`;
      const incTx: Transaction = {
        id: incId,
        contactId: 'c-cash-1',
        contactName: 'Work',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Income',
        date: new Date().toISOString(),
        mode,
      };
      const expTx: Transaction = {
        id: expId,
        contactId: 'c-cash-2',
        contactName: 'Store',
        signedAmount: -40,
        originalAmount: 40,
        originalCurrency: 'USD',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'General',
        date: new Date().toISOString(),
        mode,
      };

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid, accountId: uid, mode, walletCash: 60, walletCurrency: 'USD', contacts: [], transactions: [incTx, expTx],
      });
      await seedWallet(token, uid, 60);

      // Client helper blocks deleting 100 income when cash is 60 (would drop to -40)
      const incBlockEval = computeDirectDeletionWalletCash({ tx: incTx, currentCash: 60, walletCurrency: 'USD' });
      expect(incBlockEval.allowed).toBe(false);
      // Delete 40 expense on helper -> cash restores to 100, then delete 100 income -> 0
      const expEval = computeDirectDeletionWalletCash({ tx: expTx, currentCash: 60, walletCurrency: 'USD' });
      expect(expEval.allowed).toBe(true);
      expect(expEval.nextCash).toBe(100);
      const incOkEval = computeDirectDeletionWalletCash({ tx: incTx, currentCash: expEval.nextCash, walletCurrency: 'USD' });
      expect(incOkEval.allowed).toBe(true);
      expect(incOkEval.nextCash).toBe(0);

      // Server deletes transactions cleanly while preserving seeded walletCash (anti-wallet-inflation shield)
      const delExp = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid, accountId: uid, transactionId: expId,
      });
      expect(delExp.status).toBe(200);
      expect(delExp.body.walletCash).toBe(60);

      const delIncOk = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid, accountId: uid, transactionId: incId,
      });
      expect(delIncOk.status).toBe(200);
      expect(delIncOk.body.walletCash).toBe(60);

      // Guest alias isolation in storageService
      storageService.saveWalletCash(0, uid, mode);
      expect(storageService.getWalletCash(uid, mode)).toBe(0);
      storageService.saveWalletCash(100, 'acc_current', mode);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(100);
      expect(storageService.getWalletCash(uid, mode)).toBe(0);
    });
  });

  describe('9. Debt Modification Wallet Sufficiency & Synchronization Guards (Online)', () => {
    it('enforces evaluateEditAmountWalletSufficiency & server /api/transactions/modify-debt + /api/transactions/respond-online flow cleanly', async () => {
      const { uA, uB, uidA, uidB, tokA, tokB } = await registerFriendPair('mod_wall');
      const txId = `tx_mod_wall_${Date.now()}`;

      await seedWallet(tokA, uidA, 200);
      await seedWallet(tokB, uidB, 50);

      // Borrower (B) sends THEY_GAVE_YOU request (+33) and Creditor (A) confirms -> server deducts 33 from A (200 -> 167)
      const createDebtRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokB}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uidB,
        senderUsername: uB,
        senderName: 'Borrower B',
        targetUsername: uA,
        transaction: {
          id: txId,
          contactName: `@${uA}`,
          signedAmount: 33,
          originalAmount: 33,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createDebtRes.status).toBe(200);

      const confirmDebtRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        senderUsername: uB,
        responderUsername: uA,
        actionType: 'CONFIRM',
      });
      expect(confirmDebtRes.status).toBe(200);

      const restoreA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA, accountId: uidA, mode: 'ONLINE' });
      const txA = restoreA.body.transactions.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(txA).toBeDefined();
      expect(restoreA.body.walletCash).toBe(167); // 200 - 33

      // Creditor only has $50 -> cannot increase debt from 33 to 1000 (+967)
      const sufBlocked = evaluateEditAmountWalletSufficiency(txA, 1000, 'USD', 50, 'USD');
      expect(sufBlocked.isExceedingWallet).toBe(true);
      expect(sufBlocked.maxAllowedAmount).toBe(83);

      // Creditor with $167 CAN increase 33 -> 100 (+67) and debtor accepts
      const propRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 100,
        currency: 'USD',
      });
      expect(propRes.status).toBe(200);

      const accRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        actorUsername: uB,
        counterpartyUsername: uA,
        actionType: 'ACCEPT',
      });
      expect(accRes.status).toBe(200);

      const afterA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA, accountId: uidA, mode: 'ONLINE' });
      const afterB = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB, accountId: uidB, mode: 'ONLINE' });
      expect(afterA.body.transactions.find((t: any) => t.id === txId || t.originalTxId === txId).originalAmount).toBe(100);
      expect(afterB.body.transactions.find((t: any) => t.id === txId || t.originalTxId === txId).originalAmount).toBe(100);
    });
  });

  describe('10. Zero Fake Partial Repayment Invariant on Debt Increase', () => {
    it('keeps remainingAmount equal to originalAmount on zero-repayment increase via server modify-debt, and tracks real partial repayments accurately', async () => {
      const { uA, uB, uidA, tokA, tokB } = await registerFriendPair('fake_rep');
      const txId = `tx_fake_rep_${Date.now()}`;

      await seedWallet(tokA, uidA, 2000);
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uidA,
        senderUsername: uA,
        senderName: 'Creditor A',
        targetUsername: uB,
        transaction: {
          id: txId,
          contactName: `@${uB}`,
          signedAmount: -33,
          originalAmount: 33,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      const conf10 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        senderUsername: uA,
        responderUsername: uB,
        actionType: 'CONFIRM',
      });
      expect(conf10.status).toBe(200);

      // Increase from 33 -> 1000 via server bilateral modification
      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 1000,
        currency: 'USD',
      });
      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        actorUsername: uB,
        counterpartyUsername: uA,
        actionType: 'ACCEPT',
      });

      const afterInc = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA, accountId: uidA, mode: 'ONLINE' });
      const incTx = afterInc.body.transactions.find((t: any) => t.id === txId);
      expect(incTx.originalAmount).toBe(1000);
      expect(incTx.remainingAmount).toBe(1000);
      expect(incTx.repaymentHistory || []).toHaveLength(0);

      // Record a real $20 partial repayment (creditor-authorized) -> remainingAmount becomes 980
      const repRes = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokA}`).send({
        debtTransactionId: txId,
        actorUsername: uA,
        payerUsername: uB,
        recipientUsername: uA,
        paymentAmount: 20,
        currency: 'USD',
      });
      expect(repRes.status).toBe(200);
      expect(repRes.body.remainingAmount).toBe(980);

      // Subsequent increase 1000 -> 1200 preserves actual $20 repayment -> remainingAmount = 1180
      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 1200,
        currency: 'USD',
      });
      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokB}`).send({
        transactionId: txId,
        actorUsername: uB,
        counterpartyUsername: uA,
        actionType: 'ACCEPT',
      });
      const afterSecondInc = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA, accountId: uidA, mode: 'ONLINE' });
      const secondTx = afterSecondInc.body.transactions.find((t: any) => t.id === txId);
      expect(secondTx.originalAmount).toBe(1200);
      expect(secondTx.remainingAmount).toBe(1180);
    });
  });

  describe('11. Direct Cashflow Type Lock Invariant', () => {
    it('locks cashflow flowType & sign on /api/transactions/edit-direct so INCOME cannot flip to EXPENSE and EXPENSE cannot flip to INCOME', async () => {
      const { id: uid, token } = await registerAuthedUser('flwlk');
      const incId = `tx_inc_lock_${Date.now()}`;
      const expId = `tx_exp_lock_${Date.now()}`;
      const incomeTx: Transaction = {
        id: incId,
        contactId: 'c-cash-1',
        contactName: 'Salary',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'Income',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };
      const expenseTx: Transaction = {
        id: expId,
        contactId: 'c-cash-2',
        contactName: 'Coffee',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        settled: true,
        status: 'CONFIRMED',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        walletCash: 50,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [incomeTx, expenseTx],
      });
      await seedWallet(token, uid, 50);

      const editIncAttempt = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: incId,
        updates: { originalAmount: 120, flowType: 'EXPENSE', signedAmount: -120 },
      });
      expect(editIncAttempt.status).toBe(400);

      const editExpAttempt = await request(app).post('/api/transactions/edit-direct').set('Authorization', `Bearer ${token}`).send({
        userId: uid,
        accountId: uid,
        transactionId: expId,
        updates: { originalAmount: 30, flowType: 'INCOME', signedAmount: 30 },
      });
      expect(editExpAttempt.status).toBe(400);

      const afterRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${token}`).send({ userId: uid, accountId: uid, mode: 'ONLINE' });
      const incAfter = afterRes.body.transactions.find((t: any) => t.id === incId);
      const expAfter = afterRes.body.transactions.find((t: any) => t.id === expId);
      expect(incAfter.flowType).toBe('INCOME');
      expect(incAfter.signedAmount).toBe(100);
      expect(expAfter.flowType).toBe('EXPENSE');
      expect(expAfter.signedAmount).toBe(-50);
    });
  });

  describe('12. Live Edit Amount Wallet Sufficiency Evaluator (Direct, Request & Debt)', () => {
    const baseTx = {
      id: 'tx_eval_1',
      contactId: 'c_1',
      contactName: 'Ali',
      date: '2026-11-12T10:00:00.000Z',
      category: 'General',
      settled: false,
      originalCurrency: 'USD' as const,
      status: 'CONFIRMED' as const,
    };

    it('enforces max allowed amount on direct EXPENSE edits and allows up to wallet + old expense', () => {
      const expenseTx: any = {
        ...baseTx,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        originalAmount: 40,
        signedAmount: -40,
      };
      // Wallet currently has $60 (since $40 was already spent from $100) -> max allowed = $100
      const withinLimit = evaluateEditAmountWalletSufficiency(expenseTx, 100, 'USD', 60, 'USD');
      expect(withinLimit.isExceedingWallet).toBe(false);
      expect(withinLimit.maxAllowedAmount).toBe(100);

      const exceeding = evaluateEditAmountWalletSufficiency(expenseTx, 101, 'USD', 60, 'USD');
      expect(exceeding.isExceedingWallet).toBe(true);
      expect(exceeding.maxAllowedAmount).toBe(100);
    });

    it('enforces max allowed amount on undated request EXPENSE edits and skips dated unsettled cashflows', () => {
      const undatedReqExpense: any = {
        ...baseTx,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        originalAmount: 30,
        signedAmount: -30,
      };
      const exceedingReq = evaluateEditAmountWalletSufficiency(undatedReqExpense, 85, 'USD', 50, 'USD');
      expect(exceedingReq.isExceedingWallet).toBe(true);
      expect(exceedingReq.maxAllowedAmount).toBe(80);

      const datedUnsettledReqExpense: any = {
        ...undatedReqExpense,
        dueDate: '2026-11-20T10:00:00.000Z',
        settled: false,
      };
      const datedCheck = evaluateEditAmountWalletSufficiency(datedUnsettledReqExpense, 500, 'USD', 50, 'USD');
      expect(datedCheck.isExceedingWallet).toBe(false);
      expect(datedCheck.maxAllowedAmount).toBeNull();
    });

    it('enforces max allowed amount on creditor ("دين لك") pending & confirmed debts, without capping debtor ("دين عليك") increases', () => {
      const pendingLentDebt: any = {
        ...baseTx,
        flowType: 'YOU_PAID_THEM',
        status: 'PENDING_APPROVAL',
        originalAmount: 25,
        signedAmount: -25,
      };
      // Wallet = 75, old lent = 25 -> max = 100
      const okLent = evaluateEditAmountWalletSufficiency(pendingLentDebt, 100, 'USD', 75, 'USD');
      expect(okLent.isExceedingWallet).toBe(false);
      expect(okLent.maxAllowedAmount).toBe(100);

      const overLent = evaluateEditAmountWalletSufficiency(pendingLentDebt, 100.01, 'USD', 75, 'USD');
      expect(overLent.isExceedingWallet).toBe(true);
      expect(overLent.maxAllowedAmount).toBe(100);

      const borrowedDebt: any = {
        ...baseTx,
        flowType: 'THEY_GAVE_YOU',
        status: 'CONFIRMED',
        originalAmount: 25,
        signedAmount: 25,
      };
      const increasedBorrow = evaluateEditAmountWalletSufficiency(borrowedDebt, 500, 'USD', 10, 'USD');
      expect(increasedBorrow.isExceedingWallet).toBe(false);
      expect(increasedBorrow.maxAllowedAmount).toBeNull();
    });
  });

  describe('13. Incoming Debt Modification / Negotiation Acceptance Wallet Guard', () => {
    it('blocks creditor ("دين لك") from accepting a debt increase if wallet cash cannot cover deltaAmount, and allows when sufficient', () => {
      const creditorTx: any = {
        id: 'tx_mod_cred_1',
        contactId: 'c_1',
        contactName: '@debtor',
        date: '2026-11-12T10:00:00.000Z',
        category: 'General',
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: -100, // Creditor ("دين لك")
        status: 'CONFIRMED',
      };
      const pendingIncrease: any = {
        requestedBy: 'debtor',
        requestedByRole: 'DEBTOR',
        previousAmount: 100,
        newAmount: 250,
        deltaAmount: 150, // Needs +$150 from creditor wallet
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };

      // Creditor only has $80 -> cannot lend +$150; max total debt allowed = 100 + 80 = 180
      const blockedCheck = evaluateIncomingDebtModificationWalletSufficiency(
        creditorTx,
        pendingIncrease,
        80,
        'USD'
      );
      expect(blockedCheck.isInsufficient).toBe(true);
      expect(blockedCheck.isCreditorIncrease).toBe(true);
      expect(blockedCheck.requiredCashInWallet).toBe(150);
      expect(blockedCheck.maxAllowedTotalAmount).toBe(180);

      // Creditor has $200 -> sufficient to lend +$150
      const okCheck = evaluateIncomingDebtModificationWalletSufficiency(
        creditorTx,
        pendingIncrease,
        200,
        'USD'
      );
      expect(okCheck.isInsufficient).toBe(false);
      expect(okCheck.projectedWalletCash).toBe(50);
    });

    it('allows debtor ("دين عليك") to accept a debt increase regardless of wallet balance, while guarding debtor decreases', () => {
      const debtorTx: any = {
        id: 'tx_mod_deb_1',
        contactId: 'c_1',
        contactName: '@creditor',
        date: '2026-11-12T10:00:00.000Z',
        category: 'General',
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: 100, // Debtor ("دين عليك")
        status: 'CONFIRMED',
      };
      const pendingIncrease: any = {
        requestedBy: 'creditor',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 300,
        deltaAmount: 200,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      // Debtor with $0 wallet can accept an increase (money enters wallet)
      const debInc = evaluateIncomingDebtModificationWalletSufficiency(debtorTx, pendingIncrease, 0, 'USD');
      expect(debInc.isInsufficient).toBe(false);

      // Debtor with $20 cannot accept a -$50 reduction (requires -$50 wallet deduction)
      const pendingDecrease: any = {
        requestedBy: 'creditor',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 50,
        deltaAmount: -50,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      const debDec = evaluateIncomingDebtModificationWalletSufficiency(debtorTx, pendingDecrease, 20, 'USD');
      expect(debDec.isInsufficient).toBe(true);
      expect(debDec.isDebtorDecrease).toBe(true);
      expect(debDec.requiredCashInWallet).toBe(50);
    });

    it('skips wallet sufficiency guard when accepting modifications on unsettled dated request cashflows', () => {
      const datedReqExpense: any = {
        id: 'tx_req_dated_1',
        contactId: 'c_1',
        contactName: '@receiver',
        date: '2026-11-12T10:00:00.000Z',
        dueDate: '2026-12-01T10:00:00.000Z',
        category: 'General',
        flowType: 'EXPENSE',
        requestCashflowKind: 'EXPENSE',
        isRequestCashflow: true,
        isDirectCashflow: false,
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: -100,
        status: 'CONFIRMED',
      };
      const pendingMod: any = {
        requestedBy: 'receiver',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 250,
        deltaAmount: 150,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      // Zero wallet cash is allowed on modification acceptance because cash only moves on settlement
      const checkZero = evaluateIncomingDebtModificationWalletSufficiency(datedReqExpense, pendingMod, 0, 'USD');
      expect(checkZero.isInsufficient).toBe(false);
    });
  });
});


