import request from 'supertest';
import { app } from '../api/index.ts';
import {
  CURRENCY_CONFIG,
  convertForTransaction,
  convertBetweenCurrencies,
} from '../src/utils/currencyRates.ts';
import {
  calculateContactDebtMetrics,
  evaluateEditAmountWalletSufficiency,
} from '../src/utils/debtMatching.ts';
import { computeSettlePaymentValidation } from '../src/components/SettleConfirmModal.tsx';
import { computePreSyncOfflineWalletDelta } from '../src/utils/optimisticSync.ts';
import { Contact, Transaction } from '../src/types/index.ts';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

let ipSeq = 10;
const nextIp = () => {
  const n = ipSeq++;
  return `198.51.${140 + Math.floor(n / 200)}.${(n % 200) + 1}`;
};

interface TestUser {
  id: string;
  username: string;
  email: string;
  token: string;
}

let uSeq = 1;
async function createVerifiedUser(prefix: string, name: string): Promise<TestUser> {
  const shortTs = String(Date.now()).slice(-6);
  const seq = uSeq++;
  const username = `${prefix}_${shortTs}_${seq}`.toLowerCase().slice(0, 25).replace(/[._]+$/, 'x');
  const email = `${username}@flttest.org`;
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

async function linkFriends(a: TestUser, b: TestUser): Promise<void> {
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

async function seedWallet(u: TestUser, walletCash: number, currency = 'USD'): Promise<void> {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${u.token}`)
    .send({
      userId: u.id,
      accountId: u.id,
      walletCash,
      currency,
      walletCurrency: currency,
      mode: 'ONLINE',
    });
  expect(res.status).toBe(200);
}

async function restoreOnline(u: TestUser) {
  const res = await request(app)
    .get('/api/sync/restore')
    .set('Authorization', `Bearer ${u.token}`)
    .query({ userId: u.id, accountId: u.id, mode: 'ONLINE' });
  expect(res.status).toBe(200);
  return res.body;
}

async function getNotifs(u: TestUser) {
  const res = await request(app)
    .get('/api/notifications')
    .set('Authorization', `Bearer ${u.token}`)
    .query({ username: u.username });
  expect(res.status).toBe(200);
  return res.body?.notifications || [];
}

async function setTestRates(rates: Record<string, number>) {
  for (const [currency, rate] of Object.entries(rates)) {
    const r = await request(app).post('/api/test/set-rate').send({ currency, rate });
    expect(r.status).toBe(200);
  }
}

describe('Compact Floating-Rate (FLOATING_MARKET_RATE) 8-Direct + 8-Request E2E Suite (+ Mixed Appendix)', () => {
  const origEur = CURRENCY_CONFIG.EUR.rateFromUSD;
  const origSar = CURRENCY_CONFIG.SAR.rateFromUSD;
  const origLbp = CURRENCY_CONFIG.LBP.rateFromUSD;

  beforeAll(async () => {
    await request(app).post('/api/test/set-rate').send({ resetAll: true });
  });

  afterAll(async () => {
    CURRENCY_CONFIG.EUR.rateFromUSD = origEur;
    CURRENCY_CONFIG.SAR.rateFromUSD = origSar;
    CURRENCY_CONFIG.LBP.rateFromUSD = origLbp;
    await request(app).post('/api/test/set-rate').send({ resetAll: true });
  });

  test('1. Compact 8 Direct + 8 Bilateral Requests under Floating Rate Shifts, Wallet Currency Switch, Guards, Netting & Final Lifecycle', async () => {
    // Base rates: EUR = 0.92, SAR = 3.75, LBP = 89500
    await setTestRates({ EUR: 0.92, SAR: 3.75, LBP: 89500 });
    CURRENCY_CONFIG.EUR.rateFromUSD = 0.92;
    CURRENCY_CONFIG.SAR.rateFromUSD = 3.75;
    CURRENCY_CONFIG.LBP.rateFromUSD = 89500;

    const owner = await createVerifiedUser('flt_own', 'Compact Owner');
    const friend1 = await createVerifiedUser('flt_f1', 'Compact Friend1');
    const friend2 = await createVerifiedUser('flt_f2', 'Compact Friend2');

    await linkFriends(owner, friend1);
    await linkFriends(owner, friend2);

    // Non-USD wallet on Owner: starts at 10,000 EUR
    await seedWallet(owner, 10000, 'EUR');
    await seedWallet(friend1, 5000, 'USD');
    await seedWallet(friend2, 5000, 'USD');

    const local1Id = `c-online-local-${Date.now()}_1`;
    const local2Id = `c-online-local-${Date.now()}_2`;
    const local1 = { id: local1Id, name: 'Local One', isOnlineLocal: true, mode: 'ONLINE' as const };
    const local2 = { id: local2Id, name: 'Local Two', isOnlineLocal: true, mode: 'ONLINE' as const };

    // =========================================================================
    // GROUP A: EXACTLY 8 DIRECT TRANSACTIONS (Local1 & Local2)
    // =========================================================================
    const d1Id = `tx_flt_d1_${Date.now()}`; // DIRECT_LEND (EUR)
    const d2Id = `tx_flt_d2_${Date.now()}`; // DIRECT_BORROW (SAR) -> opposing for Local1 Stage 1 offset
    const d3Id = `tx_flt_d3_${Date.now()}`; // DIRECT_DATED_EXPENSE (EUR)
    const d4Id = `tx_flt_d4_${Date.now()}`; // DIRECT_DATED_INCOME (LBP zero-decimal)
    const d5Id = `tx_flt_d5_${Date.now()}`; // DIRECT_EXPENSE_UNDATED (EUR)
    const d6Id = `tx_flt_d6_${Date.now()}`; // DIRECT_INCOME_UNDATED (SAR)
    const d7Id = `tx_flt_d7_${Date.now()}`; // DIRECT_LEND_OFFLINE (EUR, queued offline -> sync-direct-batch + sync-batch)
    const d8Id = `tx_flt_d8_${Date.now()}`; // DIRECT_BORROW_MULTI_TRI (SAR -> multi-settle & tri-currency-settle)

    // D1: Direct Lend 92 EUR (= 100 USD) on Local1, Owner wallet EUR -> 10000 - 92 = 9908 EUR
    let res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local1,
        transaction: {
          id: d1Id,
          contactId: local1Id,
          contactName: local1.name,
          signedAmount: -100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          // Spoofed fixed fields MUST be stripped by server for FLOATING
          fixedRateFromUSD: 0.01,
          fixedRatesFromUSD: { EUR: 0.01, SAR: 99 },
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.transaction.settlementRateType).toBe('FLOATING_MARKET_RATE');
    expect(res.body.transaction.fixedRateFromUSD).toBeUndefined();
    expect(res.body.transaction.fixedRatesFromUSD).toBeUndefined();
    expect(res.body.walletCash).toBeCloseTo(9908, 2);

    // D2: Direct Borrow 150 SAR (= 40 USD = 36.8 EUR at 0.92/3.75) on Local1 -> 9908 + 36.8 = 9944.8 EUR
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local1,
        transaction: {
          id: d2Id,
          contactId: local1Id,
          contactName: local1.name,
          signedAmount: 40,
          originalAmount: 150,
          originalCurrency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(9944.8, 2);

    // D3: Direct Dated Expense 46 EUR (overdue dueDate, no wallet deduction on creation!)
    const d3OverdueIso = new Date(Date.now() - 2 * 86400000).toISOString();
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local2,
        transaction: {
          id: d3Id,
          contactId: local2Id,
          contactName: local2.name,
          signedAmount: -50,
          originalAmount: 46,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          isDirectCashflow: true,
          flowType: 'EXPENSE',
          category: 'Food & Dining',
          date: new Date(Date.now() - 5 * 86400000).toISOString(),
          dueDate: d3OverdueIso,
        },
      });
    expect(res.status).toBe(200);
    expect(new Date(res.body.transaction.dueDate).getTime()).toBeLessThan(Date.now());
    expect(res.body.walletCash).toBeCloseTo(9944.8, 2);

    // D4: Direct Dated Income 89500 LBP (zero-decimal, no wallet deduction on creation!)
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local2,
        transaction: {
          id: d4Id,
          contactId: local2Id,
          contactName: local2.name,
          signedAmount: 1,
          originalAmount: 89500,
          originalCurrency: 'LBP',
          settlementRateType: 'FLOATING_MARKET_RATE',
          isDirectCashflow: true,
          flowType: 'INCOME',
          category: 'General',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 86400000).toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.transaction.originalAmount).toBe(89500);
    expect(res.body.walletCash).toBeCloseTo(9944.8, 2);

    // D5: Direct Undated Expense 20 EUR (deducts 20 EUR immediately -> 9924.8 EUR)
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local2,
        transaction: {
          id: d5Id,
          contactId: local2Id,
          contactName: local2.name,
          signedAmount: -(20 / 0.92),
          originalAmount: 20,
          originalCurrency: 'EUR',
          isDirectCashflow: true,
          flowType: 'EXPENSE',
          category: 'Shopping',
          date: new Date().toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(9924.8, 2);

    // D6: Direct Undated Income 37.5 SAR (= 10 USD = 9.2 EUR -> 9934.0 EUR)
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local2,
        transaction: {
          id: d6Id,
          contactId: local2Id,
          contactName: local2.name,
          signedAmount: 10,
          originalAmount: 37.5,
          originalCurrency: 'SAR',
          isDirectCashflow: true,
          flowType: 'INCOME',
          category: 'General',
          date: new Date().toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(9934.0, 2);

    // D7: Direct Lend Offline 50 EUR (FLOATING) synced via sync-direct-batch with spoofed fixed rate stripped
    // Verify client optimistic delta first at initial rates
    const d7OfflineTx: Transaction = {
      id: d7Id,
      contactId: local2Id,
      contactName: local2.name,
      signedAmount: -(50 / 0.92),
      originalAmount: 50,
      originalCurrency: 'EUR',
      settlementRateType: 'FLOATING_MARKET_RATE',
      fixedRateFromUSD: 0.05,
      fixedRatesFromUSD: { EUR: 0.05 },
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: new Date().toISOString(),
      settled: false,
      status: 'CONFIRMED',
      mode: 'ONLINE',
      isDirectDebt: true,
    };
    expect(computePreSyncOfflineWalletDelta([d7OfflineTx], 'EUR')).toBeCloseTo(-50, 2);

    res = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        items: [
          {
            opId: `op_${d7Id}`,
            accountId: owner.id,
            transaction: d7OfflineTx,
          },
        ],
      });
    expect(res.status).toBe(200);
    expect(res.body.appliedCount).toBe(1);
    expect(res.body.results[0].transaction.fixedRateFromUSD).toBeUndefined();
    expect(res.body.results[0].transaction.fixedRatesFromUSD).toBeUndefined();
    // 9934.0 - 50 = 9884.0 EUR
    const cashAfterD7 = res.body.walletCashByAccount?.[owner.id] ?? res.body.results?.[0]?.walletCash;
    expect(cashAfterD7).toBeCloseTo(9884.0, 2);

    // D8: Direct Borrow 75 SAR (= 20 USD = 18.4 EUR -> 9884 + 18.4 = 9902.4 EUR)
    res = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: local2,
        transaction: {
          id: d8Id,
          contactId: local2Id,
          contactName: local2.name,
          signedAmount: 20,
          originalAmount: 75,
          originalCurrency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(9902.4, 2);

    // Also verify sync-batch & backup-merge strip spoofed fixed rates on FLOATING transactions
    const syncBatchRes = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        batchId: `b_flt_${Date.now()}`,
        chunkIndex: 0,
        totalChunks: 1,
        userId: owner.id,
        accountId: owner.id,
        transactionsChunk: [{ ...d7OfflineTx }],
      });
    expect(syncBatchRes.status).toBe(200);

    const mergeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [{ ...d7OfflineTx, fixedRateFromUSD: 0.02, fixedRatesFromUSD: { EUR: 0.02 } }],
      });
    expect(mergeRes.status).toBe(200);
    const d7AfterMerge = ((await restoreOnline(owner)).transactions || []).find((t: any) => t.id === d7Id);
    expect(d7AfterMerge?.fixedRateFromUSD).toBeUndefined();
    expect(d7AfterMerge?.fixedRatesFromUSD).toBeUndefined();

    // =========================================================================
    // GROUP B: EXACTLY 8 BILATERAL REQUESTS (Friend1 & Friend2)
    // =========================================================================
    const r1Id = `tx_flt_r1_${Date.now()}`; // REQUEST_LEND_UNDATED (EUR)
    const r2Id = `tx_flt_r2_${Date.now()}`; // REQUEST_LEND_DATED (SAR)
    const r3Id = `tx_flt_r3_${Date.now()}`; // REQUEST_BORROW_UNDATED (EUR)
    const r4Id = `tx_flt_r4_${Date.now()}`; // REQUEST_BORROW_DATED (LBP zero-decimal)
    const r5Id = `tx_flt_r5_${Date.now()}`; // REQUEST_EXPENSE_UNDATED (EUR prepaid -> REJECT refund)
    const r6Id = `tx_flt_r6_${Date.now()}`; // REQUEST_EXPENSE_DATED (SAR -> tri-currency-settle)
    const r7Id = `tx_flt_r7_${Date.now()}`; // REQUEST_INCOME_UNDATED (EUR -> ledger/settle)
    const r8Id = `tx_flt_r8_${Date.now()}`; // REQUEST_INCOME_DATED (SAR -> settle-multi-debt FIFO)

    // R1: Owner lends Friend1 46 EUR (FLOATING) -> prepaid 46 EUR deducted (9902.4 - 46 = 9856.4 EUR)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend1.username,
        transaction: {
          id: r1Id,
          contactId: `c-online-${friend1.username}`,
          contactName: `@${friend1.username}`,
          senderUsername: owner.username,
          targetUsername: friend1.username,
          signedAmount: -50,
          originalAmount: 46,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          fixedRateFromUSD: 0.1,
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);
    expect(res.body.transaction.fixedRateFromUSD).toBeUndefined();
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(9856.4, 2);

    // Pending Edit > 2x (3 edits) on R1 BEFORE confirm: 46 -> 50 -> 55 -> 60 EUR (additional 14 EUR deducted -> 9842.4 EUR)
    for (const nextAmt of [50, 55, 60]) {
      const editRes = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${owner.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: owner.id,
          username: owner.username,
          transactionId: r1Id,
          newAmount: nextAmt,
          newCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
        });
      expect(editRes.status).toBe(200);
    }
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(9842.4, 2);

    // R2: Owner lends Friend1 150 SAR (dated, FLOATING) -> prepaid 150 SAR (= 40 USD = 36.8 EUR -> 9805.6 EUR)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend1.username,
        transaction: {
          id: r2Id,
          contactId: `c-online-${friend1.username}`,
          contactName: `@${friend1.username}`,
          senderUsername: owner.username,
          targetUsername: friend1.username,
          signedAmount: -40,
          originalAmount: 150,
          originalCurrency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(9805.6, 2);

    // R3: Owner borrows from Friend1 46 EUR (undated, FLOATING, THEY_GAVE_YOU)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend1.username,
        transaction: {
          id: r3Id,
          contactId: `c-online-${friend1.username}`,
          contactName: `@${friend1.username}`,
          senderUsername: owner.username,
          targetUsername: friend1.username,
          signedAmount: 50,
          originalAmount: 46,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);

    // R4: Friend1 sends Owner Borrow Dated 100000 LBP (zero-decimal, FLOATING)
    let r4ServerId = r4Id;
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: friend1.id,
        senderUsername: friend1.username,
        targetUsername: owner.username,
        transaction: {
          id: r4Id,
          contactId: `c-online-${owner.username}`,
          contactName: `@${owner.username}`,
          senderUsername: friend1.username,
          targetUsername: owner.username,
          signedAmount: -(100000 / 89500),
          originalAmount: 100000,
          originalCurrency: 'LBP',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);
    r4ServerId = res.body?.transaction?.id || r4Id;

    // R5: Owner -> Friend1 Expense Undated 20 EUR (prepaid 20 EUR deducted -> 9785.6 EUR, later REJECTED to verify refund under new rate vs prepaid currency)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend1.username,
        transaction: {
          id: r5Id,
          contactId: `c-online-${friend1.username}`,
          contactName: `@${friend1.username}`,
          senderUsername: owner.username,
          targetUsername: friend1.username,
          signedAmount: -(20 / 0.92),
          originalAmount: 20,
          originalCurrency: 'EUR',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          flowType: 'EXPENSE',
          category: 'Food & Dining',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(9785.6, 2);

    // R6: Owner -> Friend2 Expense Dated 150 SAR (FLOATING)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend2.username,
        transaction: {
          id: r6Id,
          contactId: `c-online-${friend2.username}`,
          contactName: `@${friend2.username}`,
          senderUsername: owner.username,
          targetUsername: friend2.username,
          signedAmount: -40,
          originalAmount: 150,
          originalCurrency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          flowType: 'EXPENSE',
          category: 'Transport & Uber',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 5 * 86400000).toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);

    // R7: Owner -> Friend2 Income Undated 46 EUR
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend2.username,
        transaction: {
          id: r7Id,
          contactId: `c-online-${friend2.username}`,
          contactName: `@${friend2.username}`,
          senderUsername: owner.username,
          targetUsername: friend2.username,
          signedAmount: 50,
          originalAmount: 46,
          originalCurrency: 'EUR',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          flowType: 'INCOME',
          category: 'General',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);

    // R8: Owner -> Friend2 Income Dated 375 SAR (FLOATING)
    res = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: friend2.username,
        transaction: {
          id: r8Id,
          contactId: `c-online-${friend2.username}`,
          contactName: `@${friend2.username}`,
          senderUsername: owner.username,
          targetUsername: friend2.username,
          signedAmount: 100,
          originalAmount: 375,
          originalCurrency: 'SAR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          flowType: 'INCOME',
          category: 'General',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 6 * 86400000).toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(res.status).toBe(200);

    // =========================================================================
    // SHIFT EXCHANGE RATES DRAMATICALLY BEFORE CONFIRMATION, NEGOTIATION & SETTLEMENT!
    // EUR: 0.92 -> 0.50 (1 EUR = 2 USD)
    // SAR: 3.75 -> 7.50 (7.5 SAR = 1 USD)
    // LBP: 89500 -> 100000 (100,000 LBP = 1 USD)
    // =========================================================================
    await setTestRates({ EUR: 0.50, SAR: 7.50, LBP: 100000 });
    CURRENCY_CONFIG.EUR.rateFromUSD = 0.50;
    CURRENCY_CONFIG.SAR.rateFromUSD = 7.50;
    CURRENCY_CONFIG.LBP.rateFromUSD = 100000;

    // Verify /api/rates/status reflects shifted rates immediately
    const rateStatusRes = await request(app).get('/api/rates/status');
    expect(rateStatusRes.status).toBe(200);
    expect(rateStatusRes.body.rates.EUR).toBeCloseTo(0.50, 4);
    expect(rateStatusRes.body.rates.SAR).toBeCloseTo(7.50, 4);
    expect(rateStatusRes.body.rates.LBP).toBeCloseTo(100000, 1);

    // Friend1 confirms R1 (60 EUR = 120 USD under new EUR=0.50!), R2 (150 SAR = 20 USD under new SAR=7.50!)
    const f1CashBefore = (await restoreOnline(friend1)).walletCash;
    for (const txId of [r1Id, r2Id]) {
      res = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${friend1.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUserId: friend1.id,
          responderUsername: friend1.username,
          senderUsername: owner.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
      expect(res.status).toBe(200);
    }

    // Before confirming R3 (Friend1 lends 46 EUR = 92 USD outflow), verify insufficient wallet blocks confirm (400)
    const f1CashBeforeR3 = (await restoreOnline(friend1)).walletCash;
    await seedWallet(friend1, 10, 'USD');
    const lowR3Confirm = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUserId: friend1.id,
        responderUsername: friend1.username,
        senderUsername: owner.username,
        transactionId: r3Id,
        actionType: 'CONFIRM',
      });
    expect(lowR3Confirm.status).toBe(400);
    await seedWallet(friend1, f1CashBeforeR3, 'USD');

    res = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUserId: friend1.id,
        responderUsername: friend1.username,
        senderUsername: owner.username,
        transactionId: r3Id,
        actionType: 'CONFIRM',
      });
    expect(res.status).toBe(200);
    const f1CashAfter = (await restoreOnline(friend1)).walletCash;
    // Friend1 received +120 USD (R1) + 20 USD (R2) - 92 USD (R3) = +48 USD at live shifted rates!
    expect(f1CashAfter - f1CashBefore).toBeCloseTo(48, 1);

    // Friend1 REJECTS R5 (20 EUR prepaid undated expense) -> Owner refunded exact 20 EUR (9785.6 -> 9805.6 EUR)
    const ownCashBeforeR5Rej = (await restoreOnline(owner)).walletCash;
    res = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUserId: friend1.id,
        responderUsername: friend1.username,
        senderUsername: owner.username,
        transactionId: r5Id,
        actionType: 'REJECT',
      });
    expect(res.status).toBe(200);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(ownCashBeforeR5Rej + 20, 2);
    const [ownNotifsAfterR5, f1NotifsAfterR5] = await Promise.all([getNotifs(owner), getNotifs(friend1)]);
    expect(ownNotifsAfterR5.some((n: any) => n.type === 'TRANSACTION_REJECTED' && n.transactionId === r5Id)).toBe(true);
    expect(ownNotifsAfterR5.some((n: any) => n.type === 'TRANSACTION_PENDING' && n.transactionId === r5Id)).toBe(false);
    expect(f1NotifsAfterR5.some((n: any) => n.type === 'TRANSACTION_PENDING' && n.transactionId === r5Id)).toBe(false);

    // Owner confirms R4 (100000 LBP = 1 USD = 0.50 EUR at shifted rate!)
    const ownBeforeR4 = (await restoreOnline(owner)).walletCash; // 9805.6 EUR
    res = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUserId: owner.id,
        responderUsername: owner.username,
        senderUsername: friend1.username,
        transactionId: r4ServerId,
        actionType: 'CONFIRM',
      });
    expect(res.status).toBe(200);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(ownBeforeR4 + 0.5, 2);

    // Owner confirms R3 wallet inflow (+46 EUR) already applied on Friend1 confirm -> Owner wallet = 9806.1 + 46 = 9852.1 EUR
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(9852.1, 1);

    // Friend2 confirms R6 (150 SAR), R7 (46 EUR), R8 (375 SAR)
    for (const txId of [r6Id, r7Id, r8Id]) {
      res = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${friend2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUserId: friend2.id,
          responderUsername: friend2.username,
          senderUsername: owner.username,
          transactionId: txId,
          actionType: 'CONFIRM',
        });
      expect(res.status).toBe(200);
    }

    // =========================================================================
    // CHECK CLIENT UNIT CONVERSIONS & WALLET CURRENCY SWITCH UNDER SHIFTED RATES
    // =========================================================================
    const ownSnapMid = await restoreOnline(owner);
    const r1Tx = (ownSnapMid.transactions || []).find((t: any) => t.id === r1Id);
    expect(convertForTransaction(r1Tx, 60, 'EUR', 'USD')).toBeCloseTo(120, 2);
    expect(convertForTransaction(r1Tx, 60, 'EUR', 'SAR')).toBeCloseTo(900, 2);

    // Check SettleConfirmModal validation helper under live shifted rates (60 EUR = 900 SAR at 0.50/7.50)
    const valR1 = computeSettlePaymentValidation({
      hasOpposingDebts: false,
      offsetAmount: 0,
      validPayAmt: 900,
      paymentCurrency: 'SAR',
      debtCurrency: 'EUR',
      rawAmount: 60,
      transaction: r1Tx,
    });
    expect(valR1.isExact).toBe(true);

    // Check evaluateEditAmountWalletSufficiency under live rate
    const editSuff = evaluateEditAmountWalletSufficiency(r1Tx, 100, 'EUR', 100, 'EUR');
    expect(editSuff.isExceedingWallet).toBe(false);

    // Wallet currency switch: EUR -> SAR -> EUR via /api/sync/wallet-cash (9852.1 + 46 from R7? Wait: check exact server cash)
    const cashEurBeforeSwitch = (await restoreOnline(owner)).walletCash;
    res = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        currency: 'SAR',
        walletCurrency: 'SAR',
        secondaryCurrency: 'USD',
      });
    expect(res.status).toBe(200);
    // 1 EUR = 15 SAR under (EUR=0.50, SAR=7.50)!
    expect(res.body.walletCash).toBeCloseTo(cashEurBeforeSwitch * 15, 0);

    // Switch wallet back to EUR for deterministic checks
    res = await request(app)
      .post('/api/sync/wallet-cash')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        currency: 'EUR',
        walletCurrency: 'EUR',
        secondaryCurrency: 'SAR',
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(cashEurBeforeSwitch, 0);

    // =========================================================================
    // DIRECT LIFECYCLE TESTS: edit-direct, delete-direct, settle-direct, tri-currency-settle, Stage 1 Offset (Local1)
    // =========================================================================
    // D5 edit-direct: verify insufficient wallet check (400) first, then 20 EUR -> 35 EUR (-15 EUR from wallet) and delete-direct (+35 EUR restored)
    const cashBeforeD5Edit = (await restoreOnline(owner)).walletCash;
    await seedWallet(owner, 5, 'EUR');
    const lowD5Edit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d5Id,
        updates: { originalAmount: 35, originalCurrency: 'EUR' },
        modId: `mod_d5_low_${Date.now()}`,
      });
    expect(lowD5Edit.status).toBe(400);
    await seedWallet(owner, cashBeforeD5Edit, 'EUR');

    res = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d5Id,
        updates: {
          originalAmount: 35,
          originalCurrency: 'EUR',
        },
        modId: `mod_d5_${Date.now()}`,
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(cashBeforeD5Edit - 15, 1);

    // D5 edit-direct decrease: 35 EUR -> 25 EUR (+10 EUR restored -> net -5 from cashBeforeD5Edit)
    res = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d5Id,
        updates: {
          originalAmount: 25,
          originalCurrency: 'EUR',
        },
        modId: `mod_d5_dec_${Date.now()}`,
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(cashBeforeD5Edit - 5, 1);

    res = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d5Id,
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(cashBeforeD5Edit + 20, 1);

    // D3 settle-direct (Overdue Dated Expense 46 EUR settled in different currency SAR = 690 SAR at EUR=0.50, SAR=7.50)
    const cashBeforeD3 = (await restoreOnline(owner)).walletCash;
    res = await request(app)
      .post('/api/transactions/settle-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d3Id,
        debtAmount: 46,
        paymentAmount: 690,
        paymentCurrency: 'SAR',
        exchangeRate: 46 / 690,
        clientRepaymentId: `rep_d3_${Date.now()}`,
      });
    expect(res.status).toBe(200);
    expect(res.body.walletCash).toBeCloseTo(cashBeforeD3 - 46, 1);
    const d3AfterSettle = ((await restoreOnline(owner)).transactions || []).find((t: any) => t.id === d3Id);
    expect(d3AfterSettle?.settled).toBe(true);
    expect(d3AfterSettle?.repaymentHistory?.[0]?.paymentCurrency).toBe('SAR');
    expect(d3AfterSettle?.repaymentHistory?.[0]?.paidAmount).toBeCloseTo(690, 1);

    // D4 & D7 multi-settlement via settle-direct array
    res = await request(app)
      .post('/api/transactions/settle-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        settlements: [
          { transactionId: d4Id, debtAmount: 89500, paymentAmount: 89500, paymentCurrency: 'LBP', clientRepaymentId: `rep_d4_${Date.now()}` },
          { transactionId: d7Id, debtAmount: 50, paymentAmount: 50, paymentCurrency: 'EUR', clientRepaymentId: `rep_d7_${Date.now()}` },
        ],
      });
    expect(res.status).toBe(200);

    // D8 tri-currency-settle: SAR debt (75 SAR = 10 USD = 5 EUR) settled in USD (10 USD) from EUR wallet
    // First test ±10% guard & 5% triangulation guard
    res = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: d8Id,
        debtCurrency: 'SAR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'EUR',
        paymentAmountInB: 10,
        exchangeRates: { rateAtoB: 0.5, rateBtoC: 0.5, rateAtoC: 0.25 }, // wrong SAR->USD rate (>10% deviation)
        payerUsername: owner.username,
      });
    expect(res.status).toBe(400);
    expect(res.body.rateDeviationBlocked).toBe(true);

    res = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: d8Id,
        debtCurrency: 'SAR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'EUR',
        paymentAmountInB: 10,
        exchangeRates: { rateAtoB: 1 / 7.5, rateBtoC: 0.5, rateAtoC: 0.5 / 7.5 },
        payerUsername: owner.username,
      });
    expect(res.status).toBe(200);
    expect(res.body.settledAmountInA).toBeCloseTo(75, 1);
    expect(res.body.creditedAmountInC).toBeCloseTo(5, 1);

    // Local1 Stage 1 Mutual Offset (D1: Lend 92 EUR = 184 USD vs D2: Borrow 150 SAR = 20 USD -> offset 20 USD!)
    const preLocalNetSnap = await restoreOnline(owner);
    const d1Rec = (preLocalNetSnap.transactions || []).find((t: any) => t.id === d1Id);
    const d2Rec = (preLocalNetSnap.transactions || []).find((t: any) => t.id === d2Id);
    const d1Usd = convertForTransaction(d1Rec, d1Rec.remainingAmount, 'EUR', 'USD');
    const d2Usd = convertForTransaction(d2Rec, d2Rec.remainingAmount, 'SAR', 'USD');
    expect(d1Usd).toBeCloseTo(184, 1);
    expect(d2Usd).toBeCloseTo(20, 1);
    // Offset 20 USD => 10 EUR off D1 (leaving 82 EUR = 164 USD), D2 settled (0 SAR remaining)
    const offsetTxs = (preLocalNetSnap.transactions || []).map((t: any) => {
      if (t.id === d1Id) return { ...t, remainingAmount: 82, settled: false, updatedAt: new Date().toISOString() };
      if (t.id === d2Id) return { ...t, remainingAmount: 0, settled: true, settledAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      return t;
    });
    const cashBeforeLocalNet = preLocalNetSnap.walletCash;
    res = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        walletCash: cashBeforeLocalNet,
        walletCurrency: 'EUR',
        contacts: preLocalNetSnap.contacts,
        transactions: offsetTxs,
      });
    expect(res.status).toBe(200);
    const postLocalNetSnap = await restoreOnline(owner);
    expect(postLocalNetSnap.walletCash).toBeCloseTo(cashBeforeLocalNet, 2); // wallet untouched
    const l1Card = (postLocalNetSnap.contacts || []).find((c: any) => c.id === local1Id);
    expect(Math.abs(l1Card.netBalanceUSD)).toBeCloseTo(164, 1);

    // Check Local1 validate-delete before & after settling D1 remaining 82 EUR!
    res = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.id, accountId: owner.id, contactId: local1Id, contactName: local1.name, isOnlineLocal: true, mode: 'ONLINE' });
    expect(res.status).toBe(400);
    expect(res.body.canDelete).toBe(false);

    res = await request(app)
      .post('/api/transactions/settle-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        username: owner.username,
        transactionId: d1Id,
        debtAmount: 82,
        paymentAmount: 82,
        paymentCurrency: 'EUR',
        clientRepaymentId: `rep_d1_final_${Date.now()}`,
      });
    expect(res.status).toBe(200);

    res = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.id, accountId: owner.id, contactId: local1Id, contactName: local1.name, isOnlineLocal: true, mode: 'ONLINE' });
    expect(res.status).toBe(200);
    expect(res.body.canDelete).toBe(true);

    // =========================================================================
    // BILATERAL REQUESTS LIFECYCLE: >2x Negotiations, Waiver, Extension, Reminder, Partial + ±10% Guard, Netting, Multi-Settle, Ledger Settle
    // =========================================================================
    res = await request(app)
      .post('/api/transactions/send-debt-reminder')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r1Id, senderUsername: owner.username, targetUsername: friend1.username });
    expect(res.status).toBe(200);
    const f1Notifs = await getNotifs(friend1);
    const ownNotifs = await getNotifs(owner);
    expect(f1Notifs.some((n: any) => n.type === 'DEBT_REMINDER_RECEIVED')).toBe(true);
    expect(ownNotifs.some((n: any) => n.type === 'DEBT_REMINDER_RECEIVED')).toBe(false);

    // Creditor partial waiver of 10 EUR on R1 (60 -> 50 EUR), walletCash MUST NOT change!
    const cashBeforeWaiver = (await restoreOnline(owner)).walletCash;
    res = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: r1Id,
        payerUsername: friend1.username,
        recipientUsername: owner.username,
        paymentAmount: 10,
        currency: 'EUR',
        paymentCurrency: 'EUR',
        isCreditorWaiver: true,
        clientRepaymentId: `waive_r1_${Date.now()}`,
      });
    expect(res.status).toBe(200);
    expect(res.body.remainingAmount).toBeCloseTo(50, 1);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(cashBeforeWaiver, 2);

    // ±10% cross-currency guard on R1 (live EUR=0.50, SAR=7.50 => ref EUR/SAR = 0.06667; pass stale 0.245 => 400!)
    res = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: r1Id,
        payerUsername: friend1.username,
        recipientUsername: owner.username,
        paymentAmount: 300,
        paymentCurrency: 'SAR',
        currency: 'SAR',
        debtCurrency: 'EUR',
        exchangeRate: 0.92 / 3.75,
      });
    expect(res.status).toBe(400);
    expect(res.body.rateDeviationBlocked).toBe(true);

    // Valid partial repayment of 300 SAR (= 40 USD = 20 EUR at live 0.50/7.50) on R1 -> 50 -> 30 EUR remaining
    res = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: r1Id,
        payerUsername: friend1.username,
        recipientUsername: owner.username,
        paymentAmount: 300,
        paymentCurrency: 'SAR',
        currency: 'SAR',
        debtCurrency: 'EUR',
        creditedAmountInDebtCurrency: 20,
        clientRepaymentId: `rep_r1_part_${Date.now()}`,
      });
    expect(res.status).toBe(200);
    expect(res.body.remainingAmount).toBeCloseTo(30, 1);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(cashBeforeWaiver + 20, 1);

    // Low-wallet guard on delete-direct of D6 (37.5 SAR = 5 USD = 2.5 EUR): seed temporary low cash -> 400, then restore exact cash!
    const cashSavedBeforeLowGuard = (await restoreOnline(owner)).walletCash;
    await seedWallet(owner, 1, 'EUR');
    const lowDelRes = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: owner.id, accountId: owner.id, username: owner.username, transactionId: d6Id });
    expect(lowDelRes.status).toBe(400);
    await seedWallet(owner, cashSavedBeforeLowGuard, 'EUR');

    // R2: >2 Negotiations (3 rounds) + Extension (Cancel -> Reject -> Accept) + Netting block while pending mod exists!
    // Round 1: Owner proposes 180 SAR -> Friend1 rejects
    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'PROPOSE_OR_APPLY',
        actorUsername: owner.username,
        counterpartyUsername: friend1.username,
        newAmount: 180,
        currency: 'SAR',
      });
    expect(res.status).toBe(200);

    // While pending modification exists on R2, netting MUST be blocked / return 409/400
    const blockedNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userA: owner.username, userB: friend1.username, currency: 'MULTI', mode: 'ONLINE', debtTransactionIds: [r2Id, r3Id] });
    expect([400, 409]).toContain(blockedNet.status);

    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'REJECT',
        actorUsername: friend1.username,
        counterpartyUsername: owner.username,
      });
    expect(res.status).toBe(200);

    // Round 2: Friend1 proposes 225 SAR (= 30 USD = 15 EUR at live SAR=7.50) -> Owner accepts
    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'PROPOSE_OR_APPLY',
        actorUsername: friend1.username,
        counterpartyUsername: owner.username,
        newAmount: 225,
        currency: 'SAR',
      });
    expect(res.status).toBe(200);
    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'ACCEPT',
        actorUsername: owner.username,
        counterpartyUsername: friend1.username,
      });
    expect(res.status).toBe(200);

    // Round 3 (>2 rounds!): Friend1 proposes 300 SAR -> Friend1 cancels
    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'PROPOSE_OR_APPLY',
        actorUsername: friend1.username,
        counterpartyUsername: owner.username,
        newAmount: 300,
        currency: 'SAR',
      });
    expect(res.status).toBe(200);
    res = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'CANCEL',
        actorUsername: friend1.username,
        counterpartyUsername: owner.username,
      });
    expect(res.status).toBe(200);

    // Round 4 attempt MUST fail with 400 (24h 3-negotiation cap reached on R2!)
    const round4CapRes = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        transactionId: r2Id,
        actionType: 'PROPOSE_OR_APPLY',
        actorUsername: friend1.username,
        counterpartyUsername: owner.username,
        newAmount: 320,
        currency: 'SAR',
      });
    expect(round4CapRes.status).toBe(400);

    // Extension lifecycle on R2: Cancel -> Reject -> Request + Accept
    const extDue1 = new Date(Date.now() + 18 * 86400000).toISOString();
    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'REQUEST', requestedBy: friend1.username, counterpartyUsername: owner.username, newDueDate: extDue1 });
    expect(res.status).toBe(200);
    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'CANCEL', requestedBy: friend1.username, counterpartyUsername: owner.username });
    expect(res.status).toBe(200);

    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'REQUEST', requestedBy: friend1.username, counterpartyUsername: owner.username, newDueDate: extDue1 });
    expect(res.status).toBe(200);
    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'REJECT', requestedBy: owner.username, counterpartyUsername: friend1.username });
    expect(res.status).toBe(200);

    const newDueIso = new Date(Date.now() + 20 * 86400000).toISOString();
    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${friend1.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'REQUEST', requestedBy: friend1.username, counterpartyUsername: owner.username, newDueDate: newDueIso });
    expect(res.status).toBe(200);
    res = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r2Id, actionType: 'ACCEPT', requestedBy: owner.username, counterpartyUsername: friend1.username });
    expect(res.status).toBe(200);

    // Debtor unilateral settle attempt on R3 (Owner owes Friend1 46 EUR) MUST be rejected with 403!
    res = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ transactionId: r3Id, payerUsername: owner.username });
    expect(res.status).toBe(403);

    // =========================================================================
    // BILATERAL FLOATING NETTING (Owner <-> Friend1):
    // 1) Explicit single-currency ('EUR') netting on [R1 (30 EUR), R3 (46 EUR)]:
    //    offset = 30 EUR, net = 16 EUR (leaves R3 = 16 EUR = 32 USD!)
    // 2) Remaining multi-currency ('MULTI') netting on R2 (225 SAR = 30 USD) vs R3 (32 USD) + R4 (100000 LBP = 1 USD):
    //    offset = 30 USD, net = 3 USD! WalletCash untouched in BOTH!
    // =========================================================================
    const cashBeforeNet = (await restoreOnline(owner)).walletCash;
    const singleCurrNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userA: owner.username, userB: friend1.username, currency: 'EUR', mode: 'ONLINE', debtTransactionIds: [r1Id, r3Id] });
    expect(singleCurrNet.status).toBe(200);
    expect(singleCurrNet.body.isNetting).toBe(true);
    expect(singleCurrNet.body.currency).toBe('EUR');
    expect(singleCurrNet.body.offsetAmount).toBeCloseTo(30, 1);
    expect(singleCurrNet.body.netBalance).toBeCloseTo(16, 1);

    res = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userA: owner.username, userB: friend1.username, currency: 'MULTI', mode: 'ONLINE' });
    expect(res.status).toBe(200);
    expect(res.body.isNetting).toBe(true);
    expect(res.body.offsetAmount).toBeCloseTo(30, 1);
    expect(res.body.netBalance).toBeCloseTo(3, 1);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(cashBeforeNet, 2);

    // Settle remaining 3 USD via Friend1 creditor settle
    const f1AfterNet = await restoreOnline(friend1);
    const openF1Txs = (f1AfterNet.transactions || []).filter(
      (t: any) =>
        !t.settled &&
        t.status === 'CONFIRMED' &&
        (t.senderUsername === owner.username || t.targetUsername === owner.username) &&
        Number(t.remainingAmount ?? t.originalAmount ?? 0) > 0
    );
    expect(openF1Txs.length).toBeGreaterThanOrEqual(1);
    for (const remTx of openF1Txs) {
      const sRes = await request(app)
        .post('/api/ledger/settle')
        .set('Authorization', `Bearer ${friend1.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: remTx.id, payerUsername: owner.username });
      expect(sRes.status).toBe(200);
    }

    // R6 (Owner owes Friend2 150 SAR = 20 USD = 10 EUR) via tri-currency-settle (SAR -> USD 20 -> EUR 10)
    res = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${friend2.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        debtTransactionId: r6Id,
        debtCurrency: 'SAR',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'EUR',
        paymentAmountInB: 20,
        exchangeRates: { rateAtoB: 1 / 7.5, rateBtoC: 0.5, rateAtoC: 0.5 / 7.5 },
        payerUsername: owner.username,
      });
    expect(res.status).toBe(200);

    // R7 (Owner -> Friend2 Undated Income 46 EUR) was instant cashflow: verify already settled on confirmation!
    const snapBeforeR8 = await restoreOnline(owner);
    const r7TxCheck = (snapBeforeR8.transactions || []).find((t: any) => t.id === r7Id || t.originalTxId === r7Id);
    expect(r7TxCheck?.settled).toBe(true);

    // R8 (Friend2 owes Owner 375 SAR = 50 USD at live SAR=7.50): test settle-multi-debt + concurrent 409 Conflict guard via Promise.all!
    const [r8MultiA, r8MultiB] = await Promise.all([
      request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${owner.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          payerUsername: friend2.username,
          recipientUsername: owner.username,
          paymentAmount: 50,
          currency: 'USD',
          paymentCurrency: 'USD',
          debtTransactionIds: [r8Id],
        }),
      request(app)
        .post('/api/ledger/settle')
        .set('Authorization', `Bearer ${owner.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: r8Id, payerUsername: friend2.username }),
    ]);
    const r8Statuses = [r8MultiA.status, r8MultiB.status].sort();
    expect(r8Statuses).toEqual([200, 409]);
    if (r8MultiA.status === 200) {
      expect(r8MultiA.body.settledTxIds.length).toBe(1);
    }

    // Verify Friend1 validate-delete is now 200 canDelete=true, archive x2 -> restore, then unfriend Friend1 -> immutable history locked!
    res = await request(app)
      .post('/api/contacts/validate-delete')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.id, accountId: owner.id, peerUsername: friend1.username, mode: 'ONLINE' });
    if (res.status !== 200) {
      const dbgSnap = await restoreOnline(owner);
      throw new Error(`validate-delete failed (${res.status}): ${JSON.stringify(res.body)} | txs=${JSON.stringify((dbgSnap.transactions || []).filter((t: any) => t.senderUsername === friend1.username || t.targetUsername === friend1.username).map((t: any) => ({ id: t.id, settled: t.settled, rem: t.remainingAmount, status: t.status }))) } | contacts=${JSON.stringify((dbgSnap.contacts || []).filter((c: any) => String(c.name).includes(friend1.username) || String(c.username).includes(friend1.username)))}`);
    }
    expect(res.status).toBe(200);
    expect(res.body.canDelete).toBe(true);

    // Archive Local1 & Friend1 x2 -> restore via /api/sync/backup
    const preArchSnap = await restoreOnline(owner);
    const archivedContacts = (preArchSnap.contacts || []).map((c: any) =>
      c.id === local1Id || c.id === `c-online-${friend1.username}` || c.name === local1.name
        ? { ...c, isArchived: true, archivedAt: new Date().toISOString() }
        : c
    );
    res = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        walletCash: preArchSnap.walletCash,
        walletCurrency: 'EUR',
        contacts: archivedContacts,
        transactions: preArchSnap.transactions,
      });
    expect(res.status).toBe(200);
    const restoredArchSnap = await restoreOnline(owner);
    expect((restoredArchSnap.contacts || []).some((c: any) => c.id === local1Id && c.isArchived === true)).toBe(true);

    // Restore Local1 & Friend1 from archive
    const unarchivedContacts = (restoredArchSnap.contacts || []).map((c: any) => ({ ...c, isArchived: false }));
    res = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        walletCash: restoredArchSnap.walletCash,
        walletCurrency: 'EUR',
        contacts: unarchivedContacts,
        transactions: restoredArchSnap.transactions,
      });
    expect(res.status).toBe(200);

    res = await request(app)
      .post('/api/friends/remove')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userId: owner.id, username: owner.username, friendUsername: friend1.username, mode: 'ONLINE' });
    expect(res.status).toBe(200);

    const postUnfriend = await restoreOnline(owner);
    const immutableTxs = (postUnfriend.transactions || []).filter(
      (t: any) => t.id === r1Id || t.id === r2Id || t.id === r3Id
    );
    expect(immutableTxs.length).toBeGreaterThanOrEqual(2);
    expect(immutableTxs.every((t: any) => t.isImmutable || t.isFormerFriendTx)).toBe(true);
  });

  test('2. Appendix (Outside 8+8): Direct Comparison + Mixed (FIXED + FLOATING) Netting for BOTH Requests and Direct', async () => {
    await setTestRates({ EUR: 0.92, SAR: 3.75, LBP: 89500 });
    CURRENCY_CONFIG.EUR.rateFromUSD = 0.92;
    CURRENCY_CONFIG.SAR.rateFromUSD = 3.75;

    const owner = await createVerifiedUser('flt_app_o', 'Appendix Owner');
    const peer = await createVerifiedUser('flt_app_p', 'Appendix Peer');
    await linkFriends(owner, peer);
    await seedWallet(owner, 5000, 'USD');
    await seedWallet(peer, 5000, 'USD');

    // A) Request Mixed Netting:
    // Req 1: Owner lends Peer 92 EUR FIXED_AT_CREATION (= 100 USD at EUR=0.92)
    // Req 2: Peer lends Owner 92 EUR FLOATING_MARKET_RATE (= 100 USD at 0.92, becomes 184 USD when EUR->0.50!)
    const reqFixedId = `tx_app_req_fix_${Date.now()}`;
    const reqFloatId = `tx_app_req_flt_${Date.now()}`;

    let r = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: owner.id,
        senderUsername: owner.username,
        targetUsername: peer.username,
        transaction: {
          id: reqFixedId,
          contactId: `c-online-${peer.username}`,
          contactName: `@${peer.username}`,
          senderUsername: owner.username,
          targetUsername: peer.username,
          signedAmount: -100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(r.status).toBe(200);
    r = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({ responderUserId: peer.id, responderUsername: peer.username, senderUsername: owner.username, transactionId: reqFixedId, actionType: 'CONFIRM' });
    expect(r.status).toBe(200);

    r = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${peer.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: peer.id,
        senderUsername: peer.username,
        targetUsername: owner.username,
        transaction: {
          id: reqFloatId,
          contactId: `c-online-${owner.username}`,
          contactName: `@${owner.username}`,
          senderUsername: peer.username,
          targetUsername: owner.username,
          signedAmount: -100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(r.status).toBe(200);
    r = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ responderUserId: owner.id, responderUsername: owner.username, senderUsername: peer.username, transactionId: reqFloatId, actionType: 'CONFIRM' });
    expect(r.status).toBe(200);

    // B) Direct Mixed Netting on LocalMix:
    // Dir 1: Owner lends LocalMix 92 EUR FIXED_AT_CREATION (= 100 USD at EUR=0.92)
    // Dir 2: Owner borrows from LocalMix 92 EUR FLOATING_MARKET_RATE (= 184 USD when EUR->0.50!)
    const localMixId = `c-online-local-mix_${Date.now()}`;
    const localMix = { id: localMixId, name: 'Local Mix Net', isOnlineLocal: true, mode: 'ONLINE' as const };
    const dirFixedId = `tx_app_dir_fix_${Date.now()}`;
    const dirFloatId = `tx_app_dir_flt_${Date.now()}`;

    r = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: localMix,
        transaction: {
          id: dirFixedId,
          contactId: localMixId,
          contactName: localMix.name,
          signedAmount: -100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FIXED_AT_CREATION',
          flowType: 'YOU_PAID_THEM',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
        },
      });
    expect(r.status).toBe(200);

    r = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        localContact: localMix,
        transaction: {
          id: dirFloatId,
          contactId: localMixId,
          contactName: localMix.name,
          signedAmount: 100,
          originalAmount: 92,
          originalCurrency: 'EUR',
          settlementRateType: 'FLOATING_MARKET_RATE',
          flowType: 'THEY_GAVE_YOU',
          category: 'Loan & Repayment',
          date: new Date().toISOString(),
        },
      });
    expect(r.status).toBe(200);

    // Shift EUR: 0.92 -> 0.50
    await setTestRates({ EUR: 0.50 });
    CURRENCY_CONFIG.EUR.rateFromUSD = 0.50;

    // 1) Comparison check on LocalMix before netting: Fixed = 100 USD, Floating = 184 USD, Net = +84 USD owed by Owner
    const preSnap = await restoreOnline(owner);
    const dirFixTx = (preSnap.transactions || []).find((t: any) => t.id === dirFixedId);
    const dirFltTx = (preSnap.transactions || []).find((t: any) => t.id === dirFloatId);
    expect(convertForTransaction(dirFixTx, 92, 'EUR', 'USD')).toBeCloseTo(100, 1);
    expect(convertForTransaction(dirFltTx, 92, 'EUR', 'USD')).toBeCloseTo(184, 1);
    const mixMetrics = calculateContactDebtMetrics(
      { id: localMixId, name: localMix.name, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, isOnlineLocal: true } as Contact,
      [dirFixTx, dirFltTx],
      owner.username,
      owner.id
    );
    expect(mixMetrics.netBalanceUSD).toBeCloseTo(84, 1);

    // 2) Mixed Request Netting via /api/debts/netting (currency: 'MULTI' so USD compares fixed 100 vs floating 184!)
    const cashBeforeMixedReqNet = preSnap.walletCash;
    const reqNetRes = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({ userA: owner.username, userB: peer.username, currency: 'MULTI', mode: 'ONLINE' });
    expect(reqNetRes.status).toBe(200);
    expect(reqNetRes.body.offsetAmount).toBeCloseTo(100, 1);
    expect(reqNetRes.body.netBalance).toBeCloseTo(84, 1);
    expect((await restoreOnline(owner)).walletCash).toBeCloseTo(cashBeforeMixedReqNet, 2);

    const postReqNet = await restoreOnline(owner);
    const postReqFixed = (postReqNet.transactions || []).find((t: any) => t.id === reqFixedId || t.originalTxId === reqFixedId);
    const postReqFloat = (postReqNet.transactions || []).find((t: any) => t.id === reqFloatId || t.originalTxId === reqFloatId);
    expect(postReqFixed.settled).toBe(true);
    expect(postReqFixed.remainingAmount).toBe(0);
    // Floating was 184 USD (92 EUR @ 0.50); 100 USD offset = 50 EUR deducted -> 42 EUR remaining!
    expect(postReqFloat.settled).toBe(false);
    expect(postReqFloat.remainingAmount).toBeCloseTo(42, 1);

    // 3) Mixed Direct Stage 1 Netting on LocalMix (convertForTransaction: fixed 100 USD settled -> 42 EUR remaining on floating!)
    const dirOffsetUSD = Math.min(
      convertForTransaction(dirFixTx, 92, 'EUR', 'USD'),
      convertForTransaction(dirFltTx, 92, 'EUR', 'USD')
    );
    expect(dirOffsetUSD).toBeCloseTo(100, 1);
    const updatedDirTxs = (postReqNet.transactions || []).map((t: any) => {
      if (t.id === dirFixedId) return { ...t, remainingAmount: 0, settled: true, settledAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      if (t.id === dirFloatId) {
        const remUsd = 184 - dirOffsetUSD;
        const remEur = Math.round(convertForTransaction(dirFltTx, remUsd, 'USD', 'EUR') * 100) / 100;
        return { ...t, remainingAmount: remEur, settled: false, updatedAt: new Date().toISOString() };
      }
      return t;
    });
    const bkRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.id,
        accountId: owner.id,
        mode: 'ONLINE',
        walletCash: postReqNet.walletCash,
        walletCurrency: 'USD',
        contacts: postReqNet.contacts,
        transactions: updatedDirTxs,
      });
    expect(bkRes.status).toBe(200);

    const finalSnap = await restoreOnline(owner);
    expect(finalSnap.walletCash).toBeCloseTo(postReqNet.walletCash, 2);
    const finalDirFix = (finalSnap.transactions || []).find((t: any) => t.id === dirFixedId);
    const finalDirFlt = (finalSnap.transactions || []).find((t: any) => t.id === dirFloatId);
    expect(finalDirFix.settled).toBe(true);
    expect(finalDirFix.remainingAmount).toBe(0);
    expect(finalDirFlt.settled).toBe(false);
    expect(finalDirFlt.remainingAmount).toBeCloseTo(42, 1);
  });
});
