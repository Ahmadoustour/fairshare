import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import {
  app,
  SERVER_CURRENCY_RATES_FROM_USD,
} from '../api/index.ts';
import {
  CURRENCY_CONFIG,
  stampFixedCreationRates,
  getTxEffectiveRateFromUSD,
  hasFixedRateSnapshotForCurrencies,
  convertForTransaction,
  getTransactionAmountInCurrency,
  convertBetweenCurrencies,
} from '../src/utils/currencyRates.ts';
import {
  calculateContactDebtMetrics,
  getRepaymentCreditInDebtCurrency,
  getTotalRepaidInDebtCurrency,
  computeRepaymentDeltaInUSD,
  evaluateEditAmountWalletSufficiency,
  recalculateAndSummarizeContacts,
} from '../src/utils/debtMatching.ts';
import { SettleConfirmModal, computeSettlePaymentValidation } from '../src/components/SettleConfirmModal.tsx';
import { Contact, Transaction } from '../src/types/index.ts';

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

let ipCounter = 10;
const nextIp = () => {
  const n = ipCounter++;
  return `198.51.${120 + Math.floor(n / 200)}.${(n % 200) + 1}`;
};

interface TestAccount {
  id: string;
  username: string;
  email: string;
  token: string;
}

let userSeq = 1;
async function createVerifiedUser(prefix: string, name: string): Promise<TestAccount> {
  const shortTs = String(Date.now()).slice(-6);
  const seq = userSeq++;
  const username = `${prefix}_${shortTs}_${seq}`.toLowerCase().slice(0, 25).replace(/[._]+$/, 'x');
  const email = `${username}@fxtest.org`;
  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('x-forwarded-for', nextIp())
    .set('x-test-bypass-bot', 'true')
    .send({
      name,
      username,
      email,
      password: 'Password123!',
    });
  expect([200, 201]).toContain(reg.status);
  const id = reg.body.user?.id || `usr_${username}`;
  const token = String(reg.body.token || '');
  expect(token.length).toBeGreaterThan(10);

  const otpRes = await request(app)
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: id });
  expect(otpRes.status).toBe(200);
  const otp = otpRes.body?.code;
  expect(otp).toBeTruthy();

  const confRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: id, email, otp });
  expect(confRes.status).toBe(200);

  return { id, username, email, token };
}

async function linkFriends(a: TestAccount, b: TestAccount): Promise<void> {
  const reqRes = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({
      senderUserId: a.id,
      senderUsername: a.username,
      senderName: a.username,
      targetUsername: b.username,
    });
  expect([200, 201]).toContain(reqRes.status);
  const reqId = reqRes.body?.request?.id;
  expect(reqId).toBeTruthy();

  const accRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({
      requestId: reqId,
      username: b.username,
      action: 'ACCEPT',
    });
  expect(accRes.status).toBe(200);
}

async function seedWallet(u: TestAccount, walletCash: number, currency = 'USD'): Promise<void> {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${u.token}`)
    .send({
      userId: u.id,
      walletCash,
      currency,
      walletCurrency: currency,
      mode: 'ONLINE',
    });
  expect(res.status).toBe(200);
}

async function restoreOnline(u: TestAccount) {
  const res = await request(app)
    .get('/api/sync/restore')
    .set('Authorization', `Bearer ${u.token}`)
    .query({ userId: u.id, accountId: u.id, mode: 'ONLINE' });
  expect(res.status).toBe(200);
  return res.body;
}

describe('FIXED_AT_CREATION vs FLOATING_MARKET_RATE End-to-End Exchange Rate Locking', () => {
  beforeAll(async () => {
    await request(app).post('/api/test/set-rate').send({ resetAll: true });
  });

  afterAll(async () => {
    await request(app).post('/api/test/set-rate').send({ resetAll: true });
  });

  describe('1. Client Unit Logic & UI Verification', () => {
    test('1.1 stampFixedCreationRates locks snapshot; market rate changes affect FLOATING_MARKET_RATE only', () => {
      const origEur = CURRENCY_CONFIG.EUR.rateFromUSD;
      const origSar = CURRENCY_CONFIG.SAR.rateFromUSD;
      try {
        CURRENCY_CONFIG.EUR.rateFromUSD = 0.92;
        CURRENCY_CONFIG.SAR.rateFromUSD = 3.75;

        const snap = stampFixedCreationRates('EUR');
        expect(snap.fixedRateFromUSD).toBeCloseTo(0.92, 5);
        expect(snap.fixedRatesFromUSD.EUR).toBeCloseTo(0.92, 5);
        expect(snap.fixedRatesFromUSD.SAR).toBeCloseTo(3.75, 5);

        const fixedTx: Transaction = {
          id: 'tx-client-fixed-1',
          contactId: 'c1',
          contactName: '@peer',
          signedAmount: -108.7,
          originalAmount: 100,
          originalCurrency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          ...snap,
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000).toISOString(),
          settled: false,
          status: 'CONFIRMED',
          mode: 'ONLINE',
        };

        const floatingTx: Transaction = {
          ...fixedTx,
          id: 'tx-client-float-1',
          settlementRateType: 'FLOATING_MARKET_RATE',
          fixedRateFromUSD: undefined,
          fixedRatesFromUSD: undefined,
        };

        expect(hasFixedRateSnapshotForCurrencies(fixedTx, 'EUR', 'SAR')).toBe(true);
        expect(hasFixedRateSnapshotForCurrencies(floatingTx, 'EUR', 'SAR')).toBe(false);

        // Shift live market rates dramatically: EUR -> 0.50, SAR -> 7.50
        CURRENCY_CONFIG.EUR.rateFromUSD = 0.50;
        CURRENCY_CONFIG.SAR.rateFromUSD = 7.50;

        // Effective rates for fixedTx remain locked at 0.92 / 3.75
        expect(getTxEffectiveRateFromUSD(fixedTx, 'EUR')).toBeCloseTo(0.92, 5);
        expect(getTxEffectiveRateFromUSD(fixedTx, 'SAR')).toBeCloseTo(3.75, 5);

        // Effective rates for floatingTx follow new live market rates
        expect(getTxEffectiveRateFromUSD(floatingTx, 'EUR')).toBeCloseTo(0.50, 5);
        expect(getTxEffectiveRateFromUSD(floatingTx, 'SAR')).toBeCloseTo(7.50, 5);

        // Conversion for fixedTx: 100 EUR -> USD uses 0.92 (108.70 USD), to SAR uses 3.75 (407.61 SAR)
        expect(convertForTransaction(fixedTx, 100, 'EUR', 'USD')).toBeCloseTo(100 / 0.92, 2);
        expect(convertForTransaction(fixedTx, 100, 'EUR', 'SAR')).toBeCloseTo((100 / 0.92) * 3.75, 2);
        expect(getTransactionAmountInCurrency(fixedTx, 'USD')).toBeCloseTo(100 / 0.92, 2);

        // Conversion for floatingTx: 100 EUR -> USD uses 0.50 (200 USD), to SAR uses 7.50 (1500 SAR)
        expect(convertForTransaction(floatingTx, 100, 'EUR', 'USD')).toBeCloseTo(200, 2);
        expect(convertForTransaction(floatingTx, 100, 'EUR', 'SAR')).toBeCloseTo(1500, 2);
        expect(getTransactionAmountInCurrency(floatingTx, 'USD')).toBeCloseTo(200, 2);
        expect(convertBetweenCurrencies(100, 'EUR', 'SAR')).toBeCloseTo(1500, 2);

        // Repayment credit & USD delta use locked snapshot on fixedTx vs live on floatingTx
        const fixedRepayCredit = getRepaymentCreditInDebtCurrency(
          { paidAmount: 407.61, paymentCurrency: 'SAR', debtCurrency: 'EUR' },
          'EUR',
          fixedTx
        );
        expect(fixedRepayCredit).toBeCloseTo(100, 1);

        const floatRepayCredit = getRepaymentCreditInDebtCurrency(
          { paidAmount: 750, paymentCurrency: 'SAR', debtCurrency: 'EUR' },
          'EUR',
          floatingTx
        );
        expect(floatRepayCredit).toBeCloseTo(50, 1);

        const fixedWithPartial: Transaction = {
          ...fixedTx,
          repaymentHistory: [
            {
              id: 'rep-1',
              amount: 50,
              paidAmount: 203.8,
              paymentCurrency: 'SAR',
              debtCurrency: 'EUR',
              date: new Date().toISOString(),
            },
          ],
        };
        expect(getTotalRepaidInDebtCurrency(fixedWithPartial)).toBeCloseTo(50, 1);
        expect(computeRepaymentDeltaInUSD(fixedTx, 100, false)).toBeCloseTo(100 / 0.92, 1);
        expect(computeRepaymentDeltaInUSD(floatingTx, 100, false)).toBeCloseTo(200, 1);

        // Contact balance metrics & sufficiency checks respect fixedTx vs floatingTx
        const contact: Contact = {
          id: 'c1',
          name: '@peer',
          username: 'peer',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
        };
        const fixedMetrics = calculateContactDebtMetrics(contact, [fixedTx], 'me', 'usr_me');
        expect(fixedMetrics.netBalanceUSD).toBeCloseTo(-(100 / 0.92), 2);

        const floatMetrics = calculateContactDebtMetrics(contact, [floatingTx], 'me', 'usr_me');
        expect(floatMetrics.netBalanceUSD).toBeCloseTo(-200, 2);

        const summarized = recalculateAndSummarizeContacts([contact], [fixedTx], 'me', 'usr_me');
        expect(summarized.owedToMe).toBeCloseTo(100 / 0.92, 2);

        // Edit sufficiency check on fixedTx uses locked 0.92 rate (100 -> 192 EUR delta = 92 EUR = 100 USD, fits in 110 USD wallet!)
        const fixedSuff = evaluateEditAmountWalletSufficiency(
          fixedTx,
          192,
          'EUR',
          110,
          'USD'
        );
        expect(fixedSuff.isExceedingWallet).toBe(false);

        // Same edit under FLOATING_MARKET_RATE (0.50): 92 EUR = 184 USD -> exceeds 110 USD wallet!
        const floatSuff = evaluateEditAmountWalletSufficiency(
          floatingTx,
          192,
          'EUR',
          110,
          'USD'
        );
        expect(floatSuff.isExceedingWallet).toBe(true);

        // SettleConfirmModal validation helper & rendered lock notice
        const settleVal = computeSettlePaymentValidation({
          hasOpposingDebts: false,
          offsetAmount: 0,
          validPayAmt: 407.61,
          paymentCurrency: 'SAR',
          debtCurrency: 'EUR',
          rawAmount: 100,
          transaction: fixedTx,
        });
        expect(settleVal.isExact).toBe(true);

        const htmlAr = renderToStaticMarkup(
          React.createElement(SettleConfirmModal, {
            isOpen: true,
            transaction: fixedTx,
            currencyCode: 'EUR',
            lang: 'ar',
            walletCash: 1000,
            walletCurrency: 'USD',
            onClose: () => {},
            onConfirm: () => {},
          })
        );
        expect(htmlAr).toContain('السعر المثبت عند الإنشاء مُعتمد');
        expect(htmlAr).toContain('0.92 EUR');

        // Also verify Contact-Card SettleConfirmModal (transaction=undefined, single active fixed debt in transactions)
        const htmlContactAr = renderToStaticMarkup(
          React.createElement(SettleConfirmModal, {
            isOpen: true,
            contact,
            netBalance: {
              id: contact.id,
              name: contact.name,
              netAmount: -(100 / 0.92),
              status: 'OWES_YOU',
            },
            transactions: [fixedTx],
            currencyCode: 'EUR',
            lang: 'ar',
            currentUsername: 'me',
            walletCash: 1000,
            walletCurrency: 'USD',
            onClose: () => {},
            onConfirm: () => {},
          })
        );
        expect(htmlContactAr).toContain('value="100"');
        expect(htmlContactAr).toContain('السعر المثبت عند الإنشاء مُعتمد');
        expect(htmlContactAr).toContain('0.92 EUR');
      } finally {
        CURRENCY_CONFIG.EUR.rateFromUSD = origEur;
        CURRENCY_CONFIG.SAR.rateFromUSD = origSar;
      }
    });
  });

  describe('2. Server Security, Rate Locking, Repayments, Settlements, Direct Debts & Netting', () => {
    test('2.1 Server strips client-spoofed fixed rates, stamps authoritative rates, and prevents backup tampering', async () => {
      await request(app).post('/api/test/set-rate').send({ resetAll: true });
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.92 });
      await request(app).post('/api/test/set-rate').send({ currency: 'SAR', rate: 3.75 });

      const cred = await createVerifiedUser('fx_sec_c', 'FX Sec Creditor');
      const deb = await createVerifiedUser('fx_sec_d', 'FX Sec Debtor');
      await linkFriends(cred, deb);
      await seedWallet(cred, 1000, 'USD');
      await seedWallet(deb, 1000, 'USD');

      const spoofTxId = `tx_fx_spoof_${Date.now()}`;
      const cr = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: cred.id,
          senderUsername: cred.username,
          targetUsername: deb.username,
          transaction: {
            id: spoofTxId,
            contactId: `c-online-${deb.username}`,
            contactName: `@${deb.username}`,
            senderUsername: cred.username,
            targetUsername: deb.username,
            signedAmount: -108.7,
            originalAmount: 100,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            fixedRateFromUSD: 0.01,
            fixedRatesFromUSD: { EUR: 0.01, SAR: 999 },
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(cr.status).toBe(200);
      const createdTx = cr.body.transaction;
      expect(createdTx.settlementRateType).toBe('FIXED_AT_CREATION');
      expect(createdTx.fixedRateFromUSD).toBeCloseTo(0.92, 4);
      expect(createdTx.fixedRatesFromUSD?.EUR).toBeCloseTo(0.92, 4);
      expect(createdTx.fixedRatesFromUSD?.SAR).toBeCloseTo(3.75, 4);

      // Shift live rate and attempt backup overwrite of locked snapshot
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.50 });
      const credSnap = await restoreOnline(cred);
      const tamperedTxs = (credSnap.transactions || []).map((t: any) =>
        t.id === spoofTxId
          ? { ...t, fixedRateFromUSD: 0.2, fixedRatesFromUSD: { EUR: 0.2, SAR: 50 } }
          : t
      );
      const bk = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${cred.token}`)
        .send({
          userId: cred.id,
          accountId: cred.id,
          mode: 'ONLINE',
          walletCash: credSnap.walletCash,
          walletCurrency: 'USD',
          contacts: credSnap.contacts,
          transactions: tamperedTxs,
        });
      expect(bk.status).toBe(200);

      const postTamper = await restoreOnline(cred);
      const restoredTx = (postTamper.transactions || []).find((t: any) => t.id === spoofTxId);
      expect(restoredTx).toBeDefined();
      expect(restoredTx.fixedRateFromUSD).toBeCloseTo(0.92, 4);
      expect(restoredTx.fixedRatesFromUSD?.EUR).toBeCloseTo(0.92, 4);
      expect(restoredTx.fixedRatesFromUSD?.SAR).toBeCloseTo(3.75, 4);
    });

    test('2.2 Pending confirm, partial repayment + ±10% cross-currency guard, wallet delta & balance stay locked for FIXED vs track live for FLOATING', async () => {
      await request(app).post('/api/test/set-rate').send({ resetAll: true });
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.92 });
      await request(app).post('/api/test/set-rate').send({ currency: 'SAR', rate: 3.75 });

      const cred = await createVerifiedUser('fx_main_c', 'FX Main Creditor');
      const deb = await createVerifiedUser('fx_main_d', 'FX Main Debtor');
      await linkFriends(cred, deb);
      await seedWallet(cred, 2000, 'USD');
      await seedWallet(deb, 2000, 'USD');

      // 1) Create a FIXED_AT_CREATION debt (100 EUR, at EUR=0.92 => 108.70 USD) BEFORE rate shift
      // Notice: Debtor requests I_OWE_THEM? Wait: use YOU_PAID_THEM from Creditor (deducts on create) AND a second FIXED debt created by Debtor (THEY_PAID_ME -> credits Debtor? No, Debtor confirming YOU_PAID_THEM receives cash AFTER shift!)
      const fixedTxId = `tx_fixed_main_${Date.now()}`;
      const floatTxId = `tx_float_main_${Date.now()}`;

      // Creditor creates FIXED debt (YOU_PAID_THEM 100 EUR => Creditor pays 108.70 USD immediately at 0.92)
      const crFixed = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: cred.id,
          senderUsername: cred.username,
          targetUsername: deb.username,
          transaction: {
            id: fixedTxId,
            contactId: `c-online-${deb.username}`,
            contactName: `@${deb.username}`,
            senderUsername: cred.username,
            targetUsername: deb.username,
            signedAmount: -108.7,
            originalAmount: 100,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(crFixed.status).toBe(200);

      // Creditor creates FLOATING debt (YOU_PAID_THEM 100 EUR => Creditor pays 108.70 USD at current 0.92)
      const crFloat = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: cred.id,
          senderUsername: cred.username,
          targetUsername: deb.username,
          transaction: {
            id: floatTxId,
            contactId: `c-online-${deb.username}`,
            contactName: `@${deb.username}`,
            senderUsername: cred.username,
            targetUsername: deb.username,
            signedAmount: -108.7,
            originalAmount: 100,
            originalCurrency: 'EUR',
            settlementRateType: 'FLOATING_MARKET_RATE',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(crFloat.status).toBe(200);

      // Now shift market rates BEFORE Debtor confirms! EUR -> 0.50, SAR -> 7.50
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.50 });
      await request(app).post('/api/test/set-rate').send({ currency: 'SAR', rate: 7.50 });

      // Debtor confirms FIXED debt -> Debtor receives cash at FIXED creation rate (100 / 0.92 = 108.70 USD, NOT 200 USD!)
      const confFixed = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${deb.token}`)
        .send({
          responderUserId: deb.id,
          responderUsername: deb.username,
          senderUsername: cred.username,
          transactionId: fixedTxId,
          actionType: 'CONFIRM',
        });
      expect(confFixed.status).toBe(200);

      const debAfterFixed = await restoreOnline(deb);
      expect(debAfterFixed.walletCash).toBeCloseTo(2000 + 100 / 0.92, 1);

      // Debtor confirms FLOATING debt -> Debtor receives cash at NEW live rate (100 / 0.50 = 200 USD)
      const confFloat = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${deb.token}`)
        .send({
          responderUserId: deb.id,
          responderUsername: deb.username,
          senderUsername: cred.username,
          transactionId: floatTxId,
          actionType: 'CONFIRM',
        });
      expect(confFloat.status).toBe(200);

      const debAfterBoth = await restoreOnline(deb);
      const expectedDebCashAfterConfirm = 2000 + 100 / 0.92 + 200;
      expect(debAfterBoth.walletCash).toBeCloseTo(expectedDebCashAfterConfirm, 1);

      // Check Partial Repayment on FIXED debt in cross-currency SAR:
      // Shifted live ratio is 0.50 EUR / 7.50 SAR (= 0.0667 EUR/SAR), while FIXED is 0.92 EUR / 3.75 SAR (= 0.2453 EUR/SAR).
      // Passing the shifted live exchangeRate MUST be rejected by ±10% guard (rateDeviationBlocked: true)!
      const badGuardFixed = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${cred.token}`)
        .send({
          debtTransactionId: fixedTxId,
          payerUsername: deb.username,
          recipientUsername: cred.username,
          paymentAmount: 750,
          paymentCurrency: 'SAR',
          currency: 'SAR',
          debtCurrency: 'EUR',
          exchangeRate: 0.50 / 7.50,
        });
      expect(badGuardFixed.status).toBe(400);
      expect(badGuardFixed.body.rateDeviationBlocked).toBe(true);

      // Paying FIXED debt at its creation rate: half = 203.80 SAR (= 54.35 USD = 50 EUR at 0.92/3.75)
      const credBeforeRepay = (await restoreOnline(cred)).walletCash;
      const debBeforeRepay = (await restoreOnline(deb)).walletCash;

      const payFixed = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${cred.token}`)
        .send({
          debtTransactionId: fixedTxId,
          payerUsername: deb.username,
          recipientUsername: cred.username,
          paymentAmount: 203.80,
          paymentCurrency: 'SAR',
          currency: 'SAR',
          debtCurrency: 'EUR',
          creditedAmountInDebtCurrency: 50,
        });
      expect(payFixed.status).toBe(200);
      expect(payFixed.body.remainingAmount).toBeCloseTo(50, 1);

      // USD wallet delta for 203.80 SAR under FIXED rate (3.75 SAR/USD) = 54.35 USD (NOT 203.80 / 7.50 = 27.17 USD!)
      const expectedFixedUsdDelta = Math.round((203.80 / 3.75) * 100) / 100;
      const credAfterFixedPay = (await restoreOnline(cred)).walletCash;
      const debAfterFixedPay = (await restoreOnline(deb)).walletCash;
      expect(credAfterFixedPay - credBeforeRepay).toBeCloseTo(expectedFixedUsdDelta, 1);
      expect(debBeforeRepay - debAfterFixedPay).toBeCloseTo(expectedFixedUsdDelta, 1);

      // Now repay FLOATING debt in SAR using the NEW live market rate (750 SAR = 100 USD = 50 EUR at 0.50/7.50)
      const payFloat = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${cred.token}`)
        .send({
          debtTransactionId: floatTxId,
          payerUsername: deb.username,
          recipientUsername: cred.username,
          paymentAmount: 750,
          paymentCurrency: 'SAR',
          currency: 'SAR',
          debtCurrency: 'EUR',
          creditedAmountInDebtCurrency: 50,
        });
      expect(payFloat.status).toBe(200);
      expect(payFloat.body.remainingAmount).toBeCloseTo(50, 1);

      // USD wallet delta for 750 SAR under FLOATING live rate (7.50 SAR/USD) = 100 USD!
      const credAfterFloatPay = (await restoreOnline(cred)).walletCash;
      const debAfterFloatPay = (await restoreOnline(deb)).walletCash;
      expect(credAfterFloatPay - credAfterFixedPay).toBeCloseTo(100, 1);
      expect(debAfterFixedPay - debAfterFloatPay).toBeCloseTo(100, 1);

      // Settle remaining 50 EUR of FIXED debt via two-stage tx-settle-* request
      const settleReqId = `tx-settle-${Date.now()}`;
      const settleReq = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${deb.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: deb.id,
          senderUsername: deb.username,
          targetUsername: cred.username,
          transaction: {
            id: settleReqId,
            contactId: `c-online-${cred.username}`,
            contactName: `@${cred.username}`,
            senderUsername: deb.username,
            targetUsername: cred.username,
            signedAmount: -(50 / 0.92),
            originalAmount: 50,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            debtTransactionId: fixedTxId,
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(settleReq.status).toBe(200);
      // Settlement request inherited fixed snapshot (EUR = 0.92)
      expect(settleReq.body.transaction.fixedRateFromUSD).toBeCloseTo(0.92, 4);

      const debAfterSettleReq = (await restoreOnline(deb)).walletCash;
      expect(debAfterSettleReq).toBeCloseTo(debAfterFloatPay, 1);

      const confirmSettle = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${cred.token}`)
        .send({
          responderUserId: cred.id,
          responderUsername: cred.username,
          senderUsername: deb.username,
          transactionId: settleReqId,
          actionType: 'CONFIRM',
        });
      expect(confirmSettle.status).toBe(200);

      const credAfterSettle = await restoreOnline(cred);
      const debAfterSettle = await restoreOnline(deb);
      expect(debAfterFloatPay - debAfterSettle.walletCash).toBeCloseTo(50 / 0.92, 1);
      expect(credAfterSettle.walletCash - credAfterFloatPay).toBeCloseTo(50 / 0.92, 1);
      const settledFixed = (credAfterSettle.transactions || []).find((t: any) => t.id === fixedTxId);
      expect(settledFixed?.settled).toBe(true);
      expect(settledFixed?.remainingAmount).toBe(0);

      // Verify remaining contact net balance reflects ONLY remaining 50 EUR of FLOATING debt at live 0.50 (= 100 USD)
      const debContactOnCred = (credAfterSettle.contacts || []).find(
        (c: any) => String(c.username || '').toLowerCase() === deb.username
      );
      expect(debContactOnCred?.netBalanceUSD).toBeCloseTo(-100, 1);
      const credContactOnDeb = (debAfterSettle.contacts || []).find(
        (c: any) => String(c.username || '').toLowerCase() === cred.username
      );
      expect(credContactOnDeb?.netBalanceUSD).toBeCloseTo(100, 1);
    });

    test('2.3 Direct debts (create-direct & settle-direct) lock wallet deltas for FIXED_AT_CREATION', async () => {
      await request(app).post('/api/test/set-rate').send({ resetAll: true });
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.92 });

      const owner = await createVerifiedUser('fx_dir_o', 'FX Direct Owner');
      await seedWallet(owner, 1000, 'USD');

      const localContactId = `c-online-local-${Date.now()}`;
      const fixedDirId = `tx_dir_fixed_${Date.now()}`;
      const floatDirId = `tx_dir_float_${Date.now()}`;

      // Create FIXED direct debt (YOU_PAID_THEM 92 EUR -> 100 USD at EUR=0.92)
      const cFixed = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.id,
          accountId: owner.id,
          mode: 'ONLINE',
          localContact: {
            id: localContactId,
            name: 'Local FX Peer',
            isOnlineLocal: true,
            mode: 'ONLINE',
          },
          transaction: {
            id: fixedDirId,
            contactId: localContactId,
            contactName: 'Local FX Peer',
            signedAmount: -100,
            originalAmount: 92,
            originalCurrency: 'EUR',
            settlementRateType: 'FIXED_AT_CREATION',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
          },
        });
      expect(cFixed.status).toBe(200);
      expect(cFixed.body.transaction.fixedRateFromUSD).toBeCloseTo(0.92, 4);
      expect(cFixed.body.walletCash).toBeCloseTo(900, 1);

      // Create FLOATING direct debt (YOU_PAID_THEM 92 EUR -> 100 USD at EUR=0.92)
      const cFloat = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${owner.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: owner.id,
          accountId: owner.id,
          mode: 'ONLINE',
          transaction: {
            id: floatDirId,
            contactId: localContactId,
            contactName: 'Local FX Peer',
            signedAmount: -100,
            originalAmount: 92,
            originalCurrency: 'EUR',
            settlementRateType: 'FLOATING_MARKET_RATE',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
          },
        });
      expect(cFloat.status).toBe(200);
      expect(cFloat.body.walletCash).toBeCloseTo(800, 1);

      // Shift EUR -> 0.46 (half, so 92 EUR is now 200 USD on live market!)
      await request(app).post('/api/test/set-rate').send({ currency: 'EUR', rate: 0.46 });

      // Settle FIXED direct debt -> credits 92 / 0.92 = 100 USD (800 -> 900 USD)
      const sFixed = await request(app)
        .post('/api/transactions/settle-direct')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.id,
          accountId: owner.id,
          username: owner.username,
          transactionId: fixedDirId,
          debtAmount: 92,
          paymentAmount: 92,
          paymentCurrency: 'EUR',
          clientRepaymentId: `rep_dir_fix_${Date.now()}`,
        });
      expect(sFixed.status).toBe(200);
      expect(sFixed.body.walletCash).toBeCloseTo(900, 1);

      // Settle FLOATING direct debt -> credits 92 / 0.46 = 200 USD (900 -> 1100 USD)
      const sFloat = await request(app)
        .post('/api/transactions/settle-direct')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.id,
          accountId: owner.id,
          username: owner.username,
          transactionId: floatDirId,
          debtAmount: 92,
          paymentAmount: 92,
          paymentCurrency: 'EUR',
          clientRepaymentId: `rep_dir_flt_${Date.now()}`,
        });
      expect(sFloat.status).toBe(200);
      expect(sFloat.body.walletCash).toBeCloseTo(1100, 1);
    });

    test('2.4 Cross-currency bilateral netting uses locked creation rates for FIXED_AT_CREATION debts', async () => {
      await request(app).post('/api/test/set-rate').send({ resetAll: true });
      await request(app).post('/api/test/set-rate').send({ currency: 'SAR', rate: 3.75 });

      const m1 = await createVerifiedUser('fx_net_a', 'FX Net A');
      const m2 = await createVerifiedUser('fx_net_b', 'FX Net B');
      await linkFriends(m1, m2);
      await seedWallet(m1, 2000, 'USD');
      await seedWallet(m2, 2000, 'USD');

      const usdDebt = `tx_fxnet_usd_${Date.now()}`;
      const sarDebt = `tx_fxnet_sar_${Date.now()}`;

      // m1 lends m2 100 USD (FIXED_AT_CREATION)
      const r1 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${m1.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: m1.id,
          senderUsername: m1.username,
          targetUsername: m2.username,
          transaction: {
            id: usdDebt,
            contactId: `c-online-${m2.username}`,
            contactName: `@${m2.username}`,
            senderUsername: m1.username,
            targetUsername: m2.username,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            settlementRateType: 'FIXED_AT_CREATION',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(r1.status).toBe(200);
      const c1 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${m2.token}`)
        .send({
          responderUserId: m2.id,
          responderUsername: m2.username,
          senderUsername: m1.username,
          transactionId: usdDebt,
          actionType: 'CONFIRM',
        });
      expect(c1.status).toBe(200);

      // m2 lends m1 187.5 SAR (FIXED_AT_CREATION at SAR=3.75 => 50 USD)
      const r2 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${m2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: m2.id,
          senderUsername: m2.username,
          targetUsername: m1.username,
          transaction: {
            id: sarDebt,
            contactId: `c-online-${m1.username}`,
            contactName: `@${m1.username}`,
            senderUsername: m2.username,
            targetUsername: m1.username,
            signedAmount: -50,
            originalAmount: 187.5,
            originalCurrency: 'SAR',
            settlementRateType: 'FIXED_AT_CREATION',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(r2.status).toBe(200);
      const c2 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${m1.token}`)
        .send({
          responderUserId: m1.id,
          responderUsername: m1.username,
          senderUsername: m2.username,
          transactionId: sarDebt,
          actionType: 'CONFIRM',
        });
      expect(c2.status).toBe(200);

      // Shift live SAR -> 7.50 (so on live market 187.5 SAR would only be 25 USD!)
      await request(app).post('/api/test/set-rate').send({ currency: 'SAR', rate: 7.50 });

      const netRes = await request(app)
        .post('/api/debts/netting')
        .set('Authorization', `Bearer ${m1.token}`)
        .send({
          userA: m1.username,
          userB: m2.username,
          currency: 'MULTI',
          mode: 'ONLINE',
        });
      expect(netRes.status).toBe(200);
      expect(netRes.body.success).toBe(true);
      expect(netRes.body.isNetting).toBe(true);
      // Offset MUST be 50 USD (using locked 3.75 SAR/USD rate), leaving 50 USD remaining on usdDebt!
      expect(netRes.body.offsetAmount).toBeCloseTo(50, 1);

      const m1Rest = await restoreOnline(m1);
      const remUsdTx = (m1Rest.transactions || []).find((t: any) => t.id === usdDebt || t.originalTxId === usdDebt);
      const remSarTx = (m1Rest.transactions || []).find((t: any) => t.id === sarDebt || t.originalTxId === sarDebt);
      expect(remSarTx?.settled).toBe(true);
      expect(remSarTx?.remainingAmount).toBe(0);
      expect(remUsdTx?.settled).toBe(false);
      expect(remUsdTx?.remainingAmount).toBeCloseTo(50, 1);
    });
  });
});
