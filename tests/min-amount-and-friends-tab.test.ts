import request from 'supertest';
import { app } from '../api/index.ts';
import { MIN_TRANSACTION_AMOUNT, isAmountBelowMinimum } from '../src/utils/currencyRates';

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

describe('Minimum 0.05 Transaction/Settlement Enforcement & Friends Modal Invariants', () => {
  const ts = Date.now();
  const userA = `mina_${ts}`;
  const userB = `minb_${ts}`;

  beforeAll(async () => {
    // Reset test data
    await request(app).post('/api/test/reset');

    // Register User A
    await request(app).post('/api/auth/register-init').send({
      username: userA,
      email: `${userA}@test.com`,
      password: 'Password123!',
      name: 'User Min A',
    });

    // Register User B
    await request(app).post('/api/auth/register-init').send({
      username: userB,
      email: `${userB}@test.com`,
      password: 'Password123!',
      name: 'User Min B',
    });

    // Connect them as friends
    await request(app).post('/api/friends/send').send({
      senderUsername: userA,
      targetUsername: userB,
    });

    const pendingReqs = await request(app).get(`/api/friends/requests?username=${userB}`);
    const reqId = pendingReqs.body?.incoming?.[0]?.id;
    if (reqId) {
      await request(app).post('/api/friends/respond').send({
        requestId: reqId,
        username: userB,
        action: 'ACCEPT',
      });
    }
  });

  describe('1. Currency Rates Utility & Minimum Amount Constant', () => {
    test('MIN_TRANSACTION_AMOUNT is exactly 0.05', () => {
      expect(MIN_TRANSACTION_AMOUNT).toBe(0.05);
    });

    test('isAmountBelowMinimum correctly validates threshold', () => {
      expect(isAmountBelowMinimum(0.04)).toBe(true);
      expect(isAmountBelowMinimum(0.0499)).toBe(true);
      expect(isAmountBelowMinimum(0.01)).toBe(true);
      expect(isAmountBelowMinimum(0)).toBe(true);
      expect(isAmountBelowMinimum(-5)).toBe(true);
      expect(isAmountBelowMinimum('0.04')).toBe(true);

      expect(isAmountBelowMinimum(0.05)).toBe(false);
      expect(isAmountBelowMinimum(0.051)).toBe(false);
      expect(isAmountBelowMinimum(1)).toBe(false);
      expect(isAmountBelowMinimum(100)).toBe(false);
      expect(isAmountBelowMinimum('0.05')).toBe(false);
    });
  });

  describe('2. Backend Transaction Creation Enforcement (< 0.05 rejected)', () => {
    test('create-online rejects amount 0.04 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userA,
          targetUsername: userB,
          transaction: {
            id: `tx_sub_${Date.now()}`,
            contactName: userB,
            originalAmount: 0.04,
            signedAmount: -0.04,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
          },
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    test('create-online accepts amount 0.05 with 200/201', async () => {
      const res = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userA,
          targetUsername: userB,
          transaction: {
            id: `tx_ok_${Date.now()}`,
            contactName: userB,
            originalAmount: 0.05,
            signedAmount: -0.05,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
          },
        });

      expect(res.status).toBeLessThan(400);
      expect(res.body.success).toBe(true);
    });
  });

  describe('3. Backend Partial Repayment & Settlement Enforcement (< 0.05 rejected)', () => {
    let testDebtId = '';

    beforeAll(async () => {
      // Create a valid 50.00 debt for testing repayments
      testDebtId = `tx_debt_${Date.now()}`;
      await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userA,
          targetUsername: userB,
          transaction: {
            id: testDebtId,
            contactName: userB,
            originalAmount: 50,
            signedAmount: -50,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
          },
        });
    });

    test('partial-repayment rejects paymentAmount 0.03 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/partial-repayment')
        .send({
          debtTransactionId: testDebtId,
          payerUsername: userB,
          recipientUsername: userA,
          paymentAmount: 0.03,
          currency: 'USD',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    test('settle-multi-debt rejects paymentAmount 0.02 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .send({
          payerUsername: userB,
          recipientUsername: userA,
          paymentAmount: 0.02,
          currency: 'USD',
          debtTransactionIds: [testDebtId],
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    test('tri-currency-settle rejects paymentAmountInB 0.04 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/tri-currency-settle')
        .send({
          debtTransactionId: testDebtId,
          payerUsername: userB,
          recipientUsername: userA,
          paymentAmountInB: 0.04,
          debtCurrency: 'USD',
          settlementCurrency: 'USD',
          accountLedgerCurrency: 'USD',
          exchangeRates: { rateAtoB: 1, rateBtoC: 1, rateAtoC: 1 },
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    test('ledger settle rejects amount 0.01 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/settle')
        .send({
          transactionId: testDebtId,
          payerUsername: userB,
          amount: 0.01,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('4. Backend Modifications & Edit Enforcement (< 0.05 rejected)', () => {
    let pendingTxId = '';

    beforeAll(async () => {
      pendingTxId = `tx_pend_${Date.now()}`;
      await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userA,
          targetUsername: userB,
          transaction: {
            id: pendingTxId,
            contactName: userB,
            originalAmount: 10,
            signedAmount: -10,
            originalCurrency: 'USD',
            category: 'General',
            date: new Date().toISOString(),
          },
        });
    });

    test('edit-pending rejects newAmount 0.02 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/edit-pending')
        .send({
          transactionId: pendingTxId,
          senderUsername: userA,
          newAmount: 0.02,
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    test('modify-debt rejects newAmount 0.04 (< 0.05) with 400', async () => {
      const res = await request(app)
        .post('/api/transactions/modify-debt')
        .send({
          transactionId: pendingTxId,
          actorUsername: userA,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 0.04,
          currency: 'USD',
        });

      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });
});
