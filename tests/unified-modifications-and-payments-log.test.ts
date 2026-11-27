import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index.ts';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { DebtExtensionModal } from '../src/components/DebtExtensionModal';
import { getNegotiationCountInLast24Hours } from '../src/utils/debtMatching.ts';
import { Transaction } from '../src/types';

describe('Unified Modifications & Payments Log ("سجل التعديلات والدفعات") Lifecycle', () => {
  const ts = Date.now();
  const userA = `modlog_a_${ts}`;
  const userB = `modlog_b_${ts}`;
  let userAId = '';
  let userBId = '';
  let tokenA = '';
  let tokenB = '';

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
    tokenA = regA.body.token as string;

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
    tokenB = regB.body.token as string;

    for (const [uid, em, tok] of [[userAId, `${userA}@test.org`, tokenA], [userBId, `${userB}@test.org`, tokenB]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }
    const frRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokenA}`).send({
      senderUserId: userAId,
      senderUsername: userA,
      senderName: 'ModLog User A',
      targetUsername: userB,
    });
    if (frRes.body?.request?.id) {
      await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokenB}`).send({
        requestId: frRes.body.request.id,
        username: userB,
        action: 'ACCEPT',
      });
    }
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokenA}`).send({
      userId: userAId,
      walletCash: 500,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokenB}`).send({
      userId: userBId,
      walletCash: 500,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
  });

  test('1. Direct Cashflow edit records DIRECT_EDIT (APPLIED_DIRECTLY) in amountModificationHistory without consuming 24h negotiation quota', async () => {
    const txId = `tx_direct_cf_${ts}`;
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokenA}`).send({
      userId: userAId,
      accountId: userAId,
      mode: 'ONLINE',
      walletCash: 500,
      walletCurrency: 'USD',
      contacts: [],
      transactions: [],
    });
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    const preservedTxA = afterBackupRestore.body.transactions.find((t: any) => t.id === txId);
    expect(preservedTxA.amountModificationHistory?.length).toBe(3);
    expect(preservedTxA.extensionHistory?.length).toBe(3);

    // Step I: Pending request edited while pending and then REJECTED transitions single entry in-place to REJECTED on both parties
    const rejTxId = `tx_req_rej_${ts}`;
    const createRejRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenA}`)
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
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'REJECT',
        transactionId: rejTxId,
      });
    expect(rejectPendRes.status).toBe(200);

    const afterRejA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokenA}`).send({ userId: userAId, mode: 'ONLINE' });
    const afterRejB = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokenB}`).send({ userId: userBId, mode: 'ONLINE' });
    const rejTxA = afterRejA.body.transactions.find((t: any) => t.id === rejTxId);
    const rejTxB = afterRejB.body.transactions.find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
    expect(rejTxA.amountModificationHistory?.length).toBe(1);
    expect(rejTxA.amountModificationHistory[0].status).toBe('REJECTED');
    expect(rejTxB.amountModificationHistory?.length).toBe(1);
    expect(rejTxB.amountModificationHistory[0].status).toBe('REJECTED');
  });

  test('3. UI renders unified "سجل التعديلات وتمديد المهلة والدفع" without legacy split boxes, hides status on direct txs/extensions, and supports deferred INCOME/EXPENSE in DebtExtensionModal', () => {
    const nowIso = new Date().toISOString();
    const peerDebtTx: Transaction = {
      id: 'tx_ui_peer_log_1',
      contactId: `c-online-${userB}`,
      contactName: `@${userB}`,
      senderUsername: userA,
      targetUsername: userB,
      signedAmount: -120,
      originalAmount: 120,
      remainingAmount: 90,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      date: nowIso,
      dueDate: new Date(Date.now() + 86400_000 * 5).toISOString(),
      status: 'CONFIRMED',
      settled: false,
      mode: 'ONLINE',
      repaymentHistory: [
        {
          repaymentId: 'rep_1',
          amount: 30,
          paidAmount: 30,
          paymentCurrency: 'USD',
          debtCurrency: 'USD',
          date: nowIso,
          note: 'دفعة جزئية',
        },
      ],
      amountModificationHistory: [
        {
          modId: 'mod_inc',
          previousAmount: 80,
          newAmount: 150,
          deltaAmount: 70,
          currency: 'USD',
          modifiedBy: userA,
          status: 'ACCEPTED',
          requestedAt: nowIso,
          modifiedAt: nowIso,
        },
        {
          modId: 'mod_dec_rej',
          previousAmount: 150,
          newAmount: 120,
          deltaAmount: -30,
          currency: 'USD',
          modifiedBy: userB,
          status: 'REJECTED',
          requestedAt: nowIso,
          modifiedAt: nowIso,
        },
      ],
      extensionHistory: [
        {
          newDueDate: new Date(Date.now() + 86400_000 * 10).toISOString(),
          extendedAt: nowIso,
          extendedBy: userA,
          status: 'ACCEPTED',
          reason: 'تأخير الراتب',
        },
        {
          newDueDate: new Date(Date.now() + 86400_000 * 12).toISOString(),
          extendedAt: nowIso,
          extendedBy: userB,
          status: 'REJECTED',
          reason: 'مرفوضة لعدم التوافق',
        },
      ],
    };

    const undatedDirectCfTx: Transaction = {
      id: 'tx_ui_direct_cf_1',
      contactId: 'c-cash-1',
      contactName: 'Grocery',
      signedAmount: -45,
      originalAmount: 45,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      category: 'Food',
      date: nowIso,
      status: 'CONFIRMED',
      settled: true,
      mode: 'ONLINE',
      amountModificationHistory: [
        {
          modId: 'mod_direct',
          previousAmount: 30,
          newAmount: 45,
          deltaAmount: 15,
          currency: 'USD',
          modifiedBy: userA,
          editKind: 'DIRECT_EDIT',
          status: 'APPLIED_DIRECTLY',
          requestedAt: nowIso,
          modifiedAt: nowIso,
        },
      ],
    };

    // Expanded peer tx in AR
    const htmlPeerAr = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [peerDebtTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: peerDebtTx.id,
      })
    );
    expect(htmlPeerAr).toContain('سجل التعديلات وتمديد المهلة والدفع (5)');
    expect(htmlPeerAr).not.toContain('سجل دفعات السداد');
    expect(htmlPeerAr).not.toContain('سجل تعديلات مبلغ الدين');
    expect(htmlPeerAr).not.toContain('سجل تمديد المهلة والطلبات');
    expect(htmlPeerAr).not.toContain('سجل التعديلات والدفعات');
    expect(htmlPeerAr).toContain('تم زيادة المبلغ من');
    expect(htmlPeerAr).toContain('تم تخفيض المبلغ من');
    expect(htmlPeerAr).toContain('مقبولة');
    expect(htmlPeerAr).toContain('مرفوضة');

    // Expanded peer tx in EN
    const htmlPeerEn = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [peerDebtTx],
        currencyCode: 'USD',
        lang: 'en',
        onDeleteTransaction: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: peerDebtTx.id,
      })
    );
    expect(htmlPeerEn).toContain('Modifications, Extensions &amp; Payments Log (5)');
    expect(htmlPeerEn).not.toContain('Repayment History');
    expect(htmlPeerEn).not.toContain('Debt Amount Modification History');
    expect(htmlPeerEn).not.toContain('Extension &amp; Requests History');
    expect(htmlPeerEn).not.toContain('Modifications &amp; Payments Log');

    // Expanded undated direct cashflow in AR & EN (hides bilateral status badges & shows "سجل التعديلات(1)")
    const htmlDirectAr = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [undatedDirectCfTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: undatedDirectCfTx.id,
      })
    );
    expect(htmlDirectAr).toContain('سجل التعديلات(1)');
    expect(htmlDirectAr).not.toContain('✓ مقبولة');
    expect(htmlDirectAr).not.toContain('✕ مرفوضة');

    const htmlDirectEn = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [undatedDirectCfTx],
        currencyCode: 'USD',
        lang: 'en',
        onDeleteTransaction: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: undatedDirectCfTx.id,
      })
    );
    expect(htmlDirectEn).toContain('Modifications Log (1)');

    // DebtExtensionModal supports bilateral deferred INCOME (creditor/direct submit) & deferred EXPENSE (debtor approval request)
    const deferredIncomeHtml = renderToStaticMarkup(
      React.createElement(DebtExtensionModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'ar',
        isOnlineMode: true,
        onExtendDirect: () => {},
        onRequestExtension: () => {},
        transaction: {
          id: 'tx_ext_inc',
          contactId: `c-online-${userB}`,
          contactName: `@${userB}`,
          senderUsername: userA,
          targetUsername: userB,
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          requestCashflowKind: 'INCOME',
          isRequestCashflow: true,
          dueDate: new Date(Date.now() + 86400_000 * 3).toISOString(),
          category: 'Other',
          date: nowIso,
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
        },
      })
    );
    expect(deferredIncomeHtml).toContain('<span>تمديد المهلة</span>');
    expect(deferredIncomeHtml).not.toContain('طلب تمديد المهلة');

    const deferredExpenseHtml = renderToStaticMarkup(
      React.createElement(DebtExtensionModal, {
        isOpen: true,
        onClose: () => {},
        lang: 'ar',
        isOnlineMode: true,
        onExtendDirect: () => {},
        onRequestExtension: () => {},
        transaction: {
          id: 'tx_ext_exp',
          contactId: `c-online-${userB}`,
          contactName: `@${userB}`,
          senderUsername: userA,
          targetUsername: userB,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          requestCashflowKind: 'EXPENSE',
          isRequestCashflow: true,
          dueDate: new Date(Date.now() + 86400_000 * 3).toISOString(),
          category: 'Other',
          date: nowIso,
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
        },
      })
    );
    expect(deferredExpenseHtml).toContain('<span>طلب تمديد المهلة</span>');
  });
});
