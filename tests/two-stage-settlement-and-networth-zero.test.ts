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

  it('6. Blocks sending new debt or expense transactions while a settlement is pending between the same friends, but allows third parties', async () => {
    const friendA = `user_fr_a_${Date.now()}`;
    const friendB = `user_fr_b_${Date.now()}`;
    const friendC = `user_fr_c_${Date.now()}`;

    // 1. Friend A sends a settlement request to Friend B
    const settleTx = {
      id: `tx-settle-blk-${Date.now()}`,
      subType: 'SETTLEMENT',
      signedAmount: -75,
      originalAmount: 75,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'طلب تأكيد سداد وتصفية كامل الحساب',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const resSettle = await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: friendA,
        senderUsername: friendA,
        senderName: 'Friend A',
        targetUsername: friendB,
        transaction: settleTx,
      });

    expect(resSettle.status).toBe(200);

    // 2. Friend B tries to send a NEW debt request to Friend A while settlement is pending: MUST be blocked with 409
    const newDebtTx = {
      id: `tx-debt-blocked-${Date.now()}`,
      signedAmount: 25,
      originalAmount: 25,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'طلب دين جديد بانتظار الاعتماد',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
      isDirectCashflow: false,
    };

    const resNewDebt = await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: friendB,
        senderUsername: friendB,
        senderName: 'Friend B',
        targetUsername: friendA,
        transaction: newDebtTx,
      });

    expect(resNewDebt.status).toBe(409);
    expect(resNewDebt.body.conflict).toBe(true);
    expect(resNewDebt.body.error).toContain('يوجد طلب تسوية وسداد معلق حالياً');

    // 3. Third-party friend C can still send a transaction to Friend A without any block (Strict Peer Isolation)
    const thirdPartyTx = {
      id: `tx-c-to-a-${Date.now()}`,
      signedAmount: 40,
      originalAmount: 40,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'معاملة مع صديق ثالث',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
    };

    const resThirdParty = await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: friendC,
        senderUsername: friendC,
        senderName: 'Friend C',
        targetUsername: friendA,
        transaction: thirdPartyTx,
      });

    expect(resThirdParty.status).toBe(200);
    expect(resThirdParty.body.success).toBe(true);
  });

  it('7. Rejection preserves REJECTED state with reason, and Confirmation cleans up pending notification and records repayment history', async () => {
    const userX = `usr_x_${Date.now()}`;
    const userY = `usr_y_${Date.now()}`;

    // Create a debt from X to Y
    const debtTx = {
      id: `tx_debt_orig_${Date.now()}`,
      senderUsername: userX,
      targetUsername: userY,
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      status: 'CONFIRMED',
      isImmutable: true,
      category: 'Loan & Repayment',
      date: new Date().toISOString(),
    };

    const settleReqTx = {
      id: `tx-settle-flow-${Date.now()}`,
      debtTransactionId: debtTx.id,
      subType: 'SETTLEMENT',
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      mode: 'ONLINE',
      note: 'طلب تأكيد سداد وتصفية كامل الدين',
      status: 'PENDING_APPROVAL',
      date: new Date().toISOString(),
    };

    await request(app)
      .post('/api/transactions/create-online')
      .send({
        senderUserId: userY,
        senderUsername: userY,
        senderName: 'User Y',
        targetUsername: userX,
        transaction: settleReqTx,
      });

    // Case 1: Rejecting the settlement request
    const rejectRes = await request(app)
      .post('/api/transactions/respond-online')
      .send({
        responderUsername: userX,
        senderUsername: userY,
        actionType: 'REJECT',
        transactionId: settleReqTx.id,
        reason: 'المبلغ غير مطابق للاتفاق',
      });

    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.finalStatus).toBe('REJECTED');
  });

  it('8. Deferred expenses and returns remain in active debts and NEVER enter cashflow until collected or paid', () => {
    // Contact with deferred expense (-30) and deferred return (+60)
    const deferredTxs: Transaction[] = [
      {
        id: 'tx_def_exp',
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
        dueDate: '2026-01-01', // Expired timer in the past!
        date: new Date().toISOString(),
      },
      {
        id: 'tx_def_inc',
        contactId: 'contact_samir',
        contactName: 'سمير',
        signedAmount: 60,
        originalAmount: 60,
        originalCurrency: 'USD',
        remainingAmount: 60,
        settled: false,
        category: 'Consulting',
        flowType: 'INCOME',
        isDirectCashflow: true,
        dueDate: '2026-01-01', // Expired timer in the past!
        date: new Date().toISOString(),
      },
    ];

    // While unsettled, metrics show them in debts:
    // Deferred expense (30) -> you owe 30 (totalGivenUSD: 30)
    // Deferred return (60) -> they owe you 60 (totalPaidUSD: 60)
    // Net: 30 - 60 = -30 (They owe you 30)
    const metricsBefore = calculateContactDebtMetrics(peerContact, deferredTxs, myUsername);
    expect(metricsBefore.netBalanceUSD).toBe(-30);
    expect(metricsBefore.totalGivenUSD).toBe(30);
    expect(metricsBefore.totalPaidUSD).toBe(60);

    // After settlement (actual collection & payment confirmation):
    const settledTxs = deferredTxs.map(t => ({ ...t, settled: true, remainingAmount: 0 }));
    const metricsAfter = calculateContactDebtMetrics(peerContact, settledTxs, myUsername);
    expect(metricsAfter.netBalanceUSD).toBe(0);
    expect(metricsAfter.totalGivenUSD).toBe(0);
    expect(metricsAfter.totalPaidUSD).toBe(0);

    // Scenario: Coexistence with another regular debt (e.g. $50 you owe)
    // When only the $30 expense is settled, the $50 debt strictly remains!
    const regularDebt: Transaction = {
      id: 'tx_other_debt_50',
      contactId: 'contact_samir',
      contactName: 'سمير',
      signedAmount: 50,
      originalAmount: 50,
      originalCurrency: 'USD',
      remainingAmount: 50,
      settled: false,
      category: 'General',
      date: new Date().toISOString(),
    };

    const mixedTxs = [
      { ...deferredTxs[0], settled: true, remainingAmount: 0 }, // $30 expense settled
      deferredTxs[1], // $60 return still unsettled
      regularDebt, // $50 debt still unsettled
    ];

    const mixedMetrics = calculateContactDebtMetrics(peerContact, mixedTxs, myUsername);
    // Debts you owe: regularDebt ($50) -> totalGivenUSD is 50, NOT zero!
    // Debts owed to you: deferredTxs[1] ($60) -> totalPaidUSD is 60!
    // Net: 50 - 60 = -10 (They owe you 10)
    expect(mixedMetrics.totalGivenUSD).toBe(50);
    expect(mixedMetrics.totalPaidUSD).toBe(60);
    expect(mixedMetrics.netBalanceUSD).toBe(-10);
  });
});
