import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { app } from '../api/index.ts';
import { getNegotiationCountInLast24Hours } from '../src/utils/debtMatching.ts';

describe('Unified Modifications & Payments Log ("سجل التعديلات والدفعات") Lifecycle', () => {
  const ts = Date.now();
  const userA = `modlog_a_${ts}`;
  const userB = `modlog_b_${ts}`;
  let userAId = '';
  let userBId = '';

  beforeAll(async () => {
    const regA = await request(app)
      .post('/api/auth/register-init')
      .set('x-test-bypass-bot', 'true')
      .send({
        name: 'ModLog User A',
        username: userA,
        email: `${userA}@test.org`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regA.status);
    userAId = regA.body.user?.id || `usr_${userA}`;

    const regB = await request(app)
      .post('/api/auth/register-init')
      .set('x-test-bypass-bot', 'true')
      .send({
        name: 'ModLog User B',
        username: userB,
        email: `${userB}@test.org`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regB.status);
    userBId = regB.body.user?.id || `usr_${userB}`;
  });

  test('1. Direct Cashflow edit records DIRECT_EDIT (APPLIED_DIRECTLY) in amountModificationHistory without consuming 24h negotiation quota', async () => {
    const txId = `tx_direct_cf_${ts}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'ModLog User A',
        targetUsername: 'Grocery Store',
        transaction: {
          id: txId,
          contactName: 'Grocery Store',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Groceries',
          reasons: ['Groceries'],
          note: 'Initial groceries',
          date: new Date().toISOString(),
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
        },
      });
    expect(createRes.status).toBe(200);

    const editRes = await request(app)
      .post('/api/transactions/edit-direct')
      .send({
        userId: userAId,
        username: userA,
        transactionId: txId,
        updates: {
          originalAmount: 75,
          signedAmount: -75,
          originalCurrency: 'USD',
          note: 'Updated groceries note',
          reasons: ['Groceries', 'Shopping'],
        },
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.success).toBe(true);

    const restoreRes = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userAId, mode: 'ONLINE' });
    expect(restoreRes.status).toBe(200);

    const tx = restoreRes.body.transactions.find((t: any) => t.id === txId);
    expect(tx).toBeDefined();
    expect(tx.originalAmount).toBe(75);
    expect(Array.isArray(tx.amountModificationHistory)).toBe(true);
    expect(tx.amountModificationHistory.length).toBe(1);
    expect(tx.amountModificationHistory[0].status).toBe('APPLIED_DIRECTLY');
    expect(tx.amountModificationHistory[0].editKind).toBe('DIRECT_EDIT');
    expect(tx.amountModificationHistory[0].previousAmount).toBe(50);
    expect(tx.amountModificationHistory[0].newAmount).toBe(75);
    expect(tx.amountModificationHistory[0].previousNote).toBe('Initial groceries');
    expect(tx.amountModificationHistory[0].newNote).toBe('Updated groceries note');

    // Direct edits must NOT count toward the 3/3 confirmed-debt negotiation limit
    expect(getNegotiationCountInLast24Hours(tx)).toBe(0);
  });

  test('2. Pending Request edit records PENDING_REQUEST_EDIT on both sender & peer ledgers and stays after acceptance, modification, rejection & full settlement', async () => {
    const txId = `tx_req_debt_${ts}`;

    // Step A: User A sends a pending debt request to User B (User A lent 100 USD to User B)
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'ModLog User A',
        targetUsername: userB,
        transaction: {
          id: txId,
          contactName: `@${userB}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          reasons: ['Loan & Repayment'],
          note: 'Initial loan note',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createRes.status).toBe(200);

    // Step B: Sender edits pending request from 100 -> 120 USD
    const editPendingRes = await request(app)
      .post('/api/transactions/edit-pending')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        transactionId: txId,
        newAmount: 120,
        newCurrency: 'USD',
        newNote: 'Updated loan note',
        newReasons: ['Loan & Repayment'],
      });
    expect(editPendingRes.status).toBe(200);
    expect(editPendingRes.body.success).toBe(true);

    // Verify both User A and User B have the PENDING_REQUEST_EDIT entry before approval
    const restorePendingA = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userAId, mode: 'ONLINE' });
    const pendingTxA = restorePendingA.body.transactions.find((t: any) => t.id === txId);
    expect(pendingTxA).toBeDefined();
    expect(pendingTxA.amountModificationHistory?.length).toBe(1);
    expect(pendingTxA.amountModificationHistory[0].editKind).toBe('PENDING_REQUEST_EDIT');
    expect(pendingTxA.amountModificationHistory[0].status).toBe('APPLIED_DIRECTLY');
    expect(pendingTxA.amountModificationHistory[0].previousAmount).toBe(100);
    expect(pendingTxA.amountModificationHistory[0].newAmount).toBe(120);
    expect(getNegotiationCountInLast24Hours(pendingTxA)).toBe(0);

    const restorePendingB = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userBId, mode: 'ONLINE' });
    const pendingTxB = restorePendingB.body.transactions.find(
      (t: any) => t.id === txId || t.originalTxId === txId
    );
    expect(pendingTxB).toBeDefined();
    expect(pendingTxB.amountModificationHistory?.length).toBe(1);
    expect(pendingTxB.amountModificationHistory[0].editKind).toBe('PENDING_REQUEST_EDIT');

    // Step C: User B confirms the pending transaction
    const confirmRes = await request(app)
      .post('/api/transactions/respond-online')
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: txId,
      });
    expect(confirmRes.status).toBe(200);

    // Step D: User B (Debtor) proposes reduction 120 -> 90, and User A (Creditor) REJECTS it
    const propRejectRes = await request(app)
      .post('/api/transactions/modify-debt')
      .send({
        transactionId: txId,
        actorUsername: userB,
        counterpartyUsername: userA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 90,
        reason: 'طلب تخفيض مرفوض',
      });
    expect(propRejectRes.status).toBe(200);
    expect(propRejectRes.body.requiresApproval).toBe(true);

    const rejectModRes = await request(app)
      .post('/api/transactions/modify-debt')
      .send({
        transactionId: txId,
        actorUsername: userA,
        counterpartyUsername: userB,
        actionType: 'REJECT',
      });
    expect(rejectModRes.status).toBe(200);

    // Step E: User B proposes reduction 120 -> 100, and User A ACCEPTS it
    const propAcceptRes = await request(app)
      .post('/api/transactions/modify-debt')
      .send({
        transactionId: txId,
        actorUsername: userB,
        counterpartyUsername: userA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 100,
        reason: 'طلب تخفيض مقبول',
      });
    expect(propAcceptRes.status).toBe(200);

    const acceptModRes = await request(app)
      .post('/api/transactions/modify-debt')
      .send({
        transactionId: txId,
        actorUsername: userA,
        counterpartyUsername: userB,
        actionType: 'ACCEPT',
      });
    expect(acceptModRes.status).toBe(200);

    // Step E.2: Debtor requests deadline extension (REJECTED), then requests again (ACCEPTED) -> both appear on both parties
    const extDue1 = new Date(Date.now() + 7 * 86400000).toISOString();
    const extReq1 = await request(app)
      .post('/api/transactions/extend-debt')
      .send({
        transactionId: txId,
        requestedBy: userB,
        counterpartyUsername: userA,
        actionType: 'REQUEST',
        newDueDate: extDue1,
        reason: 'طلب تمديد مرفوض',
      });
    expect(extReq1.status).toBe(200);

    const extRej1 = await request(app)
      .post('/api/transactions/extend-debt')
      .send({
        transactionId: txId,
        requestedBy: userA,
        counterpartyUsername: userB,
        actionType: 'REJECT',
        reason: 'غير مناسب',
      });
    expect(extRej1.status).toBe(200);

    const extDue2 = new Date(Date.now() + 14 * 86400000).toISOString();
    const extReq2 = await request(app)
      .post('/api/transactions/extend-debt')
      .send({
        transactionId: txId,
        requestedBy: userB,
        counterpartyUsername: userA,
        actionType: 'REQUEST',
        newDueDate: extDue2,
        reason: 'طلب تمديد مقبول',
      });
    expect(extReq2.status).toBe(200);

    const extAcc2 = await request(app)
      .post('/api/transactions/extend-debt')
      .send({
        transactionId: txId,
        requestedBy: userA,
        counterpartyUsername: userB,
        actionType: 'ACCEPT',
      });
    expect(extAcc2.status).toBe(200);

    // Also verify creditor DIRECT_EXTEND records status: 'DIRECT' on both parties
    const extDue3 = new Date(Date.now() + 21 * 86400000).toISOString();
    const extDirectRes = await request(app)
      .post('/api/transactions/extend-debt')
      .send({
        transactionId: txId,
        requestedBy: userA,
        counterpartyUsername: userB,
        actionType: 'DIRECT_EXTEND',
        newDueDate: extDue3,
        reason: 'تمديد مباشر من الدائن',
      });
    expect(extDirectRes.status).toBe(200);

    // Step F: Partial repayment (40 USD) then full remaining settlement (60 USD)
    const pay1Res = await request(app)
      .post('/api/transactions/partial-repayment')
      .send({
        debtTransactionId: txId,
        payerUsername: userB,
        recipientUsername: userA,
        paymentAmount: 40,
        currency: 'USD',
        note: 'الدفعة الأولى',
      });
    expect(pay1Res.status).toBe(200);
    expect(pay1Res.body.remainingAmount).toBe(60);

    const pay2Res = await request(app)
      .post('/api/transactions/partial-repayment')
      .send({
        debtTransactionId: txId,
        payerUsername: userB,
        recipientUsername: userA,
        paymentAmount: 60,
        currency: 'USD',
        note: 'السداد الكامل',
      });
    expect(pay2Res.status).toBe(200);
    expect(pay2Res.body.isSettled).toBe(true);
    expect(pay2Res.body.remainingAmount).toBe(0);

    // Step G: Verify ALL modifications (PENDING_REQUEST_EDIT finalized -> ACCEPTED + REJECTED + ACCEPTED), extensions (REJECTED + ACCEPTED + DIRECT) & repayments remain intact on BOTH parties AFTER full settlement!
    const afterSettleA = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userAId, mode: 'ONLINE' });
    const settledTxA = afterSettleA.body.transactions.find((t: any) => t.id === txId);
    expect(settledTxA).toBeDefined();
    expect(settledTxA.settled).toBe(true);
    expect(settledTxA.repaymentHistory?.length).toBe(2);
    expect(settledTxA.extensionHistory?.length).toBe(3);
    expect(settledTxA.extensionHistory.map((e: any) => e.status)).toEqual(['REJECTED', 'ACCEPTED', 'DIRECT']);
    expect(settledTxA.amountModificationHistory?.length).toBe(3);
    expect(settledTxA.amountModificationHistory.map((m: any) => m.status)).toEqual([
      'ACCEPTED',
      'REJECTED',
      'ACCEPTED',
    ]);

    const afterSettleB = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userBId, mode: 'ONLINE' });
    const settledTxB = afterSettleB.body.transactions.find(
      (t: any) => t.id === txId || t.originalTxId === txId
    );
    expect(settledTxB).toBeDefined();
    expect(settledTxB.settled).toBe(true);
    expect(settledTxB.repaymentHistory?.length).toBe(2);
    expect(settledTxB.extensionHistory?.length).toBe(3);
    expect(settledTxB.extensionHistory.map((e: any) => e.status)).toEqual(['REJECTED', 'ACCEPTED', 'DIRECT']);
    expect(settledTxB.amountModificationHistory?.length).toBe(3);
    expect(settledTxB.amountModificationHistory.map((m: any) => m.status)).toEqual([
      'ACCEPTED',
      'REJECTED',
      'ACCEPTED',
    ]);

    // Step H: Backup sync with stale local settled tx does NOT strip amountModificationHistory or extensionHistory
    const staleBackupRes = await request(app)
      .post('/api/sync/backup')
      .send({
        userId: userAId,
        mode: 'ONLINE',
        contacts: afterSettleA.body.contacts || [],
        transactions: afterSettleA.body.transactions.map((t: any) =>
          t.id === txId ? { ...t, amountModificationHistory: [], extensionHistory: [] } : t
        ),
        walletCash: afterSettleA.body.walletCash,
      });
    expect(staleBackupRes.status).toBe(200);

    const afterBackupRestore = await request(app)
      .post('/api/sync/restore')
      .send({ userId: userAId, mode: 'ONLINE' });
    const preservedTxA = afterBackupRestore.body.transactions.find((t: any) => t.id === txId);
    expect(preservedTxA.amountModificationHistory?.length).toBe(3);
    expect(preservedTxA.extensionHistory?.length).toBe(3);

    // Step I: Pending request edited while pending and then REJECTED transitions single entry in-place to REJECTED on both parties
    const rejTxId = `tx_req_rej_${ts}`;
    const createRejRes = await request(app)
      .post('/api/transactions/create-online')
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'ModLog User A',
        targetUsername: userB,
        transaction: {
          id: rejTxId,
          contactName: `@${userB}`,
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          reasons: ['Loan & Repayment'],
          note: 'Loan to reject',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createRejRes.status).toBe(200);

    const editBeforeRejRes = await request(app)
      .post('/api/transactions/edit-pending')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        transactionId: rejTxId,
        newAmount: 65,
        newCurrency: 'USD',
      });
    expect(editBeforeRejRes.status).toBe(200);

    const rejectPendRes = await request(app)
      .post('/api/transactions/respond-online')
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'REJECT',
        transactionId: rejTxId,
      });
    expect(rejectPendRes.status).toBe(200);

    const afterRejA = await request(app).post('/api/sync/restore').send({ userId: userAId, mode: 'ONLINE' });
    const afterRejB = await request(app).post('/api/sync/restore').send({ userId: userBId, mode: 'ONLINE' });
    const rejTxA = afterRejA.body.transactions.find((t: any) => t.id === rejTxId);
    const rejTxB = afterRejB.body.transactions.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
    expect(rejTxA.amountModificationHistory?.length).toBe(1);
    expect(rejTxA.amountModificationHistory[0].status).toBe('REJECTED');
    expect(rejTxB.amountModificationHistory?.length).toBe(1);
    expect(rejTxB.amountModificationHistory[0].status).toBe('REJECTED');
  });

  test('3. UI permanently removes separate extension/amount/repayment boxes, renders unified "سجل التعديلات وتمديد المهلة والدفع", hides status on direct txs/extensions, and supports deferred INCOME/EXPENSE in DebtExtensionModal', () => {
    const uiPath = path.resolve(process.cwd(), 'src/components/UnifiedExpensesAndGroups.tsx');
    const uiCode = fs.readFileSync(uiPath, 'utf8');

    expect(uiCode).not.toContain('سجل دفعات السداد');
    expect(uiCode).not.toContain('Repayment History');
    expect(uiCode).not.toContain('سجل تعديلات مبلغ الدين');
    expect(uiCode).not.toContain('Debt Amount Modification History');
    expect(uiCode).not.toContain('سجل تمديد المهلة والطلبات');
    expect(uiCode).not.toContain('Extension & Requests History');
    expect(uiCode).not.toContain('سجل التعديلات والدفعات');
    expect(uiCode).not.toContain('Modifications & Payments Log');
    expect(uiCode).not.toContain('تعديل مباشر على الطلب');

    expect(uiCode).toContain('سجل التعديلات وتمديد المهلة والدفع');
    expect(uiCode).toContain('Modifications, Extensions & Payments Log');
    expect(uiCode).toContain('isUndatedDirectCashflow');
    expect(uiCode).toContain('سجل التعديلات(${unifiedLogItems.length})');
    expect(uiCode).toContain('Modifications Log (${unifiedLogItems.length})');
    expect(uiCode).toContain('تم زيادة المبلغ من');
    expect(uiCode).toContain('تم تخفيض المبلغ من');
    expect(uiCode).toContain('مقبولة');
    expect(uiCode).toContain('مرفوضة');
    expect(uiCode).toContain('showModStatus');
    expect(uiCode).toContain('showExtStatus');
    expect(uiCode).toContain("h.status === 'DIRECT'");

    const extModalPath = path.resolve(process.cwd(), 'src/components/DebtExtensionModal.tsx');
    const extModalCode = fs.readFileSync(extModalPath, 'utf8');
    expect(extModalCode).toContain('transaction.isRequestCashflow');
    expect(extModalCode).toContain("transaction.flowType === 'INCOME'");
  });
});
