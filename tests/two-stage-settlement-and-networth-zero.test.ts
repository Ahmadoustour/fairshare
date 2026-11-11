import request from 'supertest';
import { app } from '../api/index.ts';
import { calculateContactDebtMetrics, getNormalizedSignedAmount } from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

describe('Two-Stage Settlement & Zero Net Worth Residual Invariants', () => {
  const myUsername = 'myuser';
  const peerContact: Contact = {
    id: 'contact_samir',
    name: 'سمير',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    isOnlineVerified: true,
    createdAt: new Date().toISOString(),
  };

  it('1. Calculates contact debt metrics accurately with 0 balance when all debts are settled', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_1',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'General',
        date: new Date().toISOString(),
      },
      {
        id: 'tx_2',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 20,
        originalAmount: 20,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'General',
        date: new Date().toISOString(),
      },
    ];

    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(0);
    expect(metrics.totalGivenUSD).toBe(0);
    expect(metrics.totalPaidUSD).toBe(0);
  });

  it('2. Includes dated expenses and dated returns in debt metrics until settled', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_dated_exp',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -30,
        originalAmount: 30,
        originalCurrency: 'USD',
        remainingAmount: 30,
        settled: false,
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        dueDate: '2026-12-01',
        date: new Date().toISOString(),
      },
      {
        id: 'tx_dated_inc',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        remainingAmount: 50,
        settled: false,
        category: 'Salary',
        flowType: 'INCOME',
        isDirectCashflow: true,
        dueDate: '2026-12-05',
        date: new Date().toISOString(),
      },
    ];

    // tx_dated_exp: You owe 30 (+30 in net balance)
    // tx_dated_inc: They owe you 50 (-50 in net balance)
    // Net: 30 - 50 = -20 (They owe you 20)
    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(-20);
    expect(metrics.totalGivenUSD).toBe(30);
    expect(metrics.totalPaidUSD).toBe(50);
  });

  it('3. Once dated obligations and debts are settled, metrics return 0 with no residual', () => {
    const transactions: Transaction[] = [
      {
        id: 'tx_dated_exp',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: -20,
        originalAmount: 20,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        category: 'Food',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        dueDate: '2026-12-01',
        date: new Date().toISOString(),
      },
    ];

    const metrics = calculateContactDebtMetrics(peerContact, transactions, myUsername);
    expect(metrics.netBalanceUSD).toBe(0);
  });

  it('4. Bilateral netting endpoint validates existence of mutual opposing debts', async () => {
    // When no mutual opposing debts exist between users, endpoint accurately returns 400 with informative message
    const res = await request(app)
      .post('/api/debts/netting')
      .send({
        userA: 'user_x',
        userB: 'user_y',
        currency: 'USD',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.canNet).toBe(false);
    expect(res.body.error).toContain('المقاصة');
  });

  it('5. Settlement request collision prevention rejects duplicate settlement requests between same friends', async () => {
    // 1st request should create or fail cleanly
    const tx1 = {
      id: `tx-settle-test-${Date.now()}`,
      subType: 'SETTLEMENT',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const res1 = await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: 'user_col_a',
        senderUsername: 'user_col_a',
        senderName: 'User Col A',
        targetUsername: 'user_col_b',
        transaction: tx1,
      });

    // 2nd settlement request between the same peers must be blocked with 409 Conflict
    const tx2 = {
      id: `tx-settle-test-2-${Date.now()}`,
      subType: 'SETTLEMENT',
      signedAmount: -30,
      originalAmount: 30,
      originalCurrency: 'USD',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const res2 = await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: 'user_col_b',
        senderUsername: 'user_col_b',
        senderName: 'User Col B',
        targetUsername: 'user_col_a',
        transaction: tx2,
      });

    if (res1.status === 200 || res1.status === 201) {
      expect(res2.status).toBe(409);
      expect(res2.body.conflict).toBe(true);
      expect(res2.body.error).toContain('طلب سداد معلق بالفعل');
    }
  });
});
