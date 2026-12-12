import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index.ts';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ContactCardList } from '../src/components/ContactCardList';
import { DebtExtensionModal } from '../src/components/DebtExtensionModal';
import { reconcilePendingAmountModification } from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

describe('User Fixes Verification: Modification Log Dedup, Creditor Approval Settlement & Deadline Shortening', () => {
  const ts = Date.now();
  const userA = `ufix_a_${ts}`;
  const userB = `ufix_b_${ts}`;
  let userAId = '';
  let userBId = '';
  let tokenA = '';
  let tokenB = '';

  beforeAll(async () => {
    const regA = await request(app)
      .post('/api/auth/register-init')
      .set('x-test-bypass-bot', 'true')
      .send({
        name: 'User Fix A',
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
        name: 'User Fix B',
        username: userB,
        email: `${userB}@test.org`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(regB.status);
    userBId = regB.body.user?.id || `usr_${userB}`;
    tokenB = regB.body.token as string;

    for (const [uid, em, tok] of [
      [userAId, `${userA}@test.org`, tokenA],
      [userBId, `${userB}@test.org`, tokenB],
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${tok}`)
        .send({ email: em, userId: uid });
      await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${tok}`)
        .send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    const frRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'User Fix A',
        targetUsername: userB,
      });
    if (frRes.body?.request?.id) {
      await request(app)
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          requestId: frRes.body.request.id,
          username: userB,
          action: 'ACCEPT',
        });
    }

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        walletCash: 1000,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        userId: userBId,
        walletCash: 50,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });
  });

  test('1. Direct edit with modId + note whitespace + sync backup/restore never duplicates amountModificationHistory', async () => {
    const txId = `tx_direct_dedup_${ts}`;
    const modId = `mod_direct_${ts}_1`;

    const seedRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        accountId: userAId,
        mode: 'ONLINE',
        walletCash: 900,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            id: txId,
            contactName: 'Cafe Shop',
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            category: 'Food',
            reasons: ['Food'],
            note: 'Coffee initial  ',
            date: new Date().toISOString(),
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });
    expect(seedRes.status).toBe(200);

    const editRes = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        username: userA,
        transactionId: txId,
        modId,
        updates: {
          originalAmount: 55,
          signedAmount: -55,
          originalCurrency: 'USD',
          note: 'Coffee updated  ',
          reasons: ['Food'],
        },
      });
    expect(editRes.status).toBe(200);
    expect(editRes.body.success).toBe(true);
    expect(editRes.body.transaction?.amountModificationHistory?.length).toBe(1);

    // Simulate client calling sync/backup with an optimistic entry that had a different modId & trimmed/untrimmed note
    const clientOptimisticEntry = {
      modId: `client_opt_${ts}`,
      modifiedBy: userA,
      previousAmount: 40,
      newAmount: 55,
      previousCurrency: 'USD',
      newCurrency: 'USD',
      previousNote: 'Coffee initial',
      newNote: 'Coffee updated',
      modifiedAt: new Date(Date.now() + 2000).toISOString(),
      status: 'APPLIED_DIRECTLY',
      editKind: 'DIRECT_EDIT',
    };

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        accountId: userAId,
        mode: 'ONLINE',
        walletCash: 885,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            ...editRes.body.transaction,
            amountModificationHistory: [clientOptimisticEntry],
          },
        ],
      });
    expect(backupRes.status).toBe(200);

    const restoreRes = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    expect(restoreRes.status).toBe(200);

    const restoredTx = restoreRes.body.transactions.find((t: any) => t.id === txId);
    expect(restoredTx).toBeDefined();
    expect(restoredTx.amountModificationHistory.length).toBe(1);

    // Client-side helper should also deduplicate mismatched modId + whitespace
    const reconciled = reconcilePendingAmountModification(
      {
        amountModificationHistory: [
          {
            modId: 'srv_mod_1',
            modifiedBy: userA,
            previousAmount: 40,
            newAmount: 55,
            previousCurrency: 'USD',
            newCurrency: 'USD',
            previousNote: 'Coffee initial ',
            newNote: 'Coffee updated ',
            modifiedAt: new Date().toISOString(),
            status: 'APPLIED_DIRECTLY',
          },
        ],
      },
      {
        amountModificationHistory: [
          {
            modId: 'local_mod_99',
            modifiedBy: userA,
            previousAmount: 40,
            newAmount: 55,
            previousCurrency: 'USD',
            newCurrency: 'USD',
            previousNote: 'Coffee initial',
            newNote: 'Coffee updated',
            modifiedAt: new Date(Date.now() + 4000).toISOString(),
            status: 'APPLIED_DIRECTLY',
          },
        ],
      }
    );
    expect(reconciled.amountModificationHistory?.length).toBe(1);
  });

  test('2. Request transactions (edit-pending & modify-debt) + sync backup/restore never duplicate amountModificationHistory', async () => {
    const txId = `tx_req_dedup_${ts}`;
    const pendingModId = `mod_pend_${ts}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'User Fix A',
        targetUsername: userB,
        transaction: {
          id: txId,
          contactName: `@${userB}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'Loan',
          reasons: ['Loan'],
          note: 'Loan req  ',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createRes.status).toBe(200);

    const editPendRes = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        transactionId: txId,
        modId: pendingModId,
        newAmount: 120,
        newCurrency: 'USD',
        newNote: 'Loan req edited ',
        newReasons: ['Loan'],
      });
    expect(editPendRes.status).toBe(200);

    // User B accepts
    const acceptRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: txId,
      });
    expect(acceptRes.status).toBe(200);

    // Creditor modifies note directly with modId
    const noteModId = `mod_note_${ts}`;
    const modNoteRes = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        transactionId: txId,
        actorUsername: userA,
        counterpartyUsername: userB,
        actionType: 'PROPOSE_OR_APPLY',
        modId: noteModId,
        newAmount: 120,
        newNote: 'Updated confirmed note ',
        newReasons: ['Loan'],
      });
    expect(modNoteRes.status).toBe(200);

    const restoreA = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    const txA = restoreA.body.transactions.find((t: any) => t.id === txId);
    expect(txA.amountModificationHistory.length).toBe(2);

    // Push a backup containing near-duplicate entries without matching modId -> server must merge into 2, not 4
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        accountId: userAId,
        mode: 'ONLINE',
        walletCash: 880,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            ...txA,
            amountModificationHistory: [
              {
                modId: `diff_mod_1_${ts}`,
                modifiedBy: userA,
                previousAmount: 100,
                newAmount: 120,
                previousCurrency: 'USD',
                newCurrency: 'USD',
                previousNote: 'Loan req',
                newNote: 'Loan req edited',
                modifiedAt: new Date(Date.now() + 2000).toISOString(),
                status: 'APPLIED_DIRECTLY',
                editKind: 'PENDING_REQUEST_EDIT',
              },
              {
                modId: `diff_mod_2_${ts}`,
                modifiedBy: userA,
                previousAmount: 120,
                newAmount: 120,
                previousCurrency: 'USD',
                newCurrency: 'USD',
                previousNote: 'Loan req edited',
                newNote: 'Updated confirmed note',
                modifiedAt: new Date(Date.now() + 2000).toISOString(),
                status: 'APPLIED_DIRECTLY',
                editKind: 'NOTE_UPDATE',
              },
            ],
          },
        ],
      });

    const restoreAfter = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    const txAfter = restoreAfter.body.transactions.find((t: any) => t.id === txId);
    expect(txAfter.amountModificationHistory.length).toBe(2);
  });

  test('3. Request transactions require approval request for ALL settlements including Creditor (UI + Backend)', async () => {
    const peerContact: Contact = {
      id: `c-online-${userB}`,
      name: 'User Fix B',
      username: userB,
      isFriend: true,
      netBalanceUSD: -100,
      totalGivenUSD: 100,
      totalPaidUSD: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    const creditorFriendDebt: Transaction = {
      id: `tx_ui_cred_debt_${ts}`,
      contactId: peerContact.id,
      contactName: peerContact.name,
      senderUsername: userA,
      targetUsername: userB,
      signedAmount: -100,
      originalAmount: 100,
      remainingAmount: 100,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
      category: 'Loan',
    };

    const creditorRequestCashflow: Transaction = {
      id: `tx_ui_cred_rcf_${ts}`,
      contactId: peerContact.id,
      contactName: peerContact.name,
      senderUsername: userA,
      targetUsername: userB,
      signedAmount: 80,
      originalAmount: 80,
      remainingAmount: 80,
      originalCurrency: 'USD',
      flowType: 'INCOME',
      requestCashflowKind: 'INCOME',
      isDirectCashflow: false,
      isRequestCashflow: true,
      dueDate: new Date(Date.now() + 5 * 86400000).toISOString(),
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
      category: 'Service',
    };

    // UI 1: SettleConfirmModal for Creditor on Friend Debt shows request settlement & ignores Creditor's 0 wallet
    const modalDebtHtml = renderToStaticMarkup(
      React.createElement(SettleConfirmModal, {
        isOpen: true,
        contact: peerContact,
        transaction: creditorFriendDebt,
        transactions: [creditorFriendDebt],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        walletCash: 0,
        walletCurrency: 'USD',
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(modalDebtHtml).toContain('طلب تأكيد السداد');
    expect(modalDebtHtml).not.toContain('رصيد المحفظة غير كافٍ لإتمام السداد');

    // UI 2: SettleConfirmModal for Creditor on dated Request Cashflow shows request settlement
    const modalRcfHtml = renderToStaticMarkup(
      React.createElement(SettleConfirmModal, {
        isOpen: true,
        contact: peerContact,
        transaction: creditorRequestCashflow,
        transactions: [creditorRequestCashflow],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        walletCash: 0,
        walletCurrency: 'USD',
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(modalRcfHtml).toContain('طلب تأكيد السداد');

    // UI 3: UnifiedExpensesAndGroups renders طلب تأكيد السداد on Creditor Request cashflow
    const feedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [creditorRequestCashflow],
        contacts: [peerContact],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        onSettleSingleTransaction: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: creditorRequestCashflow.id,
      })
    );
    expect(feedHtml).toContain('<span>طلب تأكيد السداد</span>');

    // UI 4: ContactCardList renders طلب تصفية الحساب for Creditor online friend
    const contactsHtml = renderToStaticMarkup(
      React.createElement(ContactCardList, {
        contacts: [peerContact],
        transactions: [creditorFriendDebt],
        currencyCode: 'USD',
        lang: 'ar',
        onQuickSettle: () => {},
        onShareWhatsApp: () => {},
        onOpenQuickInputForContact: () => {},
        onUpdateContact: () => {},
        currentUsername: userA,
        activeSyncMode: 'ONLINE',
        viewCategory: 'FRIENDS',
        initialExpandedContactId: peerContact.id,
      })
    );
    expect(contactsHtml).toContain('طلب تصفية الحساب');

    // Backend E2E: Create confirmed 100 USD debt (A lent 100 to B), then Creditor A sends tx-settle- approval request
    const debtId = `tx_settle_req_e2e_${ts}`;
    const crRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'User Fix A',
        targetUsername: userB,
        transaction: {
          id: debtId,
          contactName: `@${userB}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'Loan',
          reasons: ['Loan'],
          note: 'E2E creditor settle req',
          date: new Date().toISOString(),
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
        },
      });
    expect(crRes.status).toBe(200);
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: debtId,
      });

    const settleReqId = `tx-settle-${ts}-cred`;
    const sendSettleReq = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'User Fix A',
        targetUsername: userB,
        transaction: {
          id: settleReqId,
          contactName: `@${userB}`,
          signedAmount: 100,
          originalAmount: 100,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          note: `تأكيد استلام دفعة سداد #${debtId}`,
          date: new Date().toISOString(),
          flowType: 'THEY_GAVE_YOU',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          debtTransactionId: debtId,
          settledDebtIds: [debtId],
          subType: 'FULL_SETTLEMENT',
          fullSettlement: true,
          repaymentMeta: {
            paidAmount: 100,
            paymentCurrency: 'USD',
            debtCurrency: 'USD',
            exchangeRate: 1,
          },
        },
      });
    expect(sendSettleReq.status).toBe(200);

    // Simulate User B having only $50 left after borrowing before Creditor sends settlement request
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        userId: userBId,
        walletCash: 50,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });

    // User B currently has 50 USD wallet -> trying to CONFIRM 100 USD settlement must be rejected (insufficient wallet)
    const confirmFail = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: settleReqId,
      });
    expect(confirmFail.status).toBe(400);

    // Give User B 200 USD wallet and retry CONFIRM
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        userId: userBId,
        walletCash: 200,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });

    const beforeA = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    const walletABefore = Number(beforeA.body.walletCash || 0);

    const confirmOk = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: settleReqId,
      });
    expect(confirmOk.status).toBe(200);

    const afterA = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ userId: userAId, mode: 'ONLINE' });
    const afterB = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ userId: userBId, mode: 'ONLINE' });

    expect(Number(afterA.body.walletCash)).toBeCloseTo(walletABefore + 100, 2);
    expect(Number(afterB.body.walletCash)).toBeCloseTo(100, 2); // 200 - 100

    const settledDebtA = afterA.body.transactions.find((t: any) => t.id === debtId);
    expect(settledDebtA).toBeDefined();
    expect(settledDebtA.settled).toBe(true);
    expect(Number(settledDebtA.remainingAmount)).toBe(0);
  });

  test('4. Request deadlines: lengthening allowed directly by Creditor, shortening NEVER direct (requires request + counterparty accept), Direct allows both', async () => {
    const due10Days = new Date(Date.now() + 10 * 86400000).toISOString();
    const due5Days = new Date(Date.now() + 5 * 86400000).toISOString();
    const due15Days = new Date(Date.now() + 15 * 86400000).toISOString();
    const due6Days = new Date(Date.now() + 6 * 86400000).toISOString();

    const reqDebtId = `tx_ext_short_${ts}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokenA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'User Fix A',
        targetUsername: userB,
        transaction: {
          id: reqDebtId,
          contactName: `@${userB}`,
          signedAmount: -150,
          originalAmount: 150,
          originalCurrency: 'USD',
          category: 'Loan',
          reasons: ['Loan'],
          note: 'Extension shortening test',
          date: new Date().toISOString(),
          dueDate: due10Days,
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        responderUsername: userB,
        senderUsername: userA,
        actionType: 'CONFIRM',
        transactionId: reqDebtId,
      });

    // 4A. Creditor tries DIRECT_EXTEND with shorter date (+5d < +10d) -> MUST fail 400
    const directShortFail = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        transactionId: reqDebtId,
        accountId: userAId,
        requestedBy: userA,
        newDueDate: due5Days,
        actionType: 'DIRECT_EXTEND',
        counterpartyUsername: userB,
      });
    expect(directShortFail.status).toBe(400);
    expect(directShortFail.body.shorteningRequiresRequest).toBe(true);

    // 4B. Creditor lengthens directly (+15d > +10d) -> succeeds 200
    const directLongOk = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        transactionId: reqDebtId,
        accountId: userAId,
        requestedBy: userA,
        newDueDate: due15Days,
        reason: 'تمديد مباشر للدائن',
        actionType: 'DIRECT_EXTEND',
        counterpartyUsername: userB,
      });
    expect(directLongOk.status).toBe(200);
    expect(directLongOk.body.transaction?.extensionHistory?.[0]?.isShortening).toBe(false);

    // 4C. Creditor requests shortening (+6d < +15d) via REQUEST -> succeeds 200 with pendingExtension.isShortening = true
    const reqShortOk = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        transactionId: reqDebtId,
        accountId: userAId,
        requestedBy: userA,
        newDueDate: due6Days,
        reason: 'طلب تقصير المهلة',
        actionType: 'REQUEST',
        counterpartyUsername: userB,
      });
    expect(reqShortOk.status).toBe(200);
    expect(reqShortOk.body.transaction?.pendingExtension?.isShortening).toBe(true);
    expect(reqShortOk.body.transaction?.pendingExtension?.requestedByRole).toBe('CREDITOR');

    // 4D. Debtor accepts shortening request -> updates dueDate to +6d and marks isShortening: true in extensionHistory
    const acceptShortOk = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        transactionId: reqDebtId,
        accountId: userBId,
        requestedBy: userB,
        newDueDate: '',
        actionType: 'ACCEPT',
        counterpartyUsername: userA,
      });
    expect(acceptShortOk.status).toBe(200);
    expect(acceptShortOk.body.transaction?.pendingExtension).toBeUndefined();
    const lastExt =
      acceptShortOk.body.transaction?.extensionHistory?.[
        acceptShortOk.body.transaction.extensionHistory.length - 1
      ];
    expect(lastExt?.status).toBe('ACCEPTED');
    expect(lastExt?.isShortening).toBe(true);

    // 4E. Direct transaction allows direct shortening
    const directDebtId = `tx_direct_short_${ts}`;
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        userId: userAId,
        accountId: userAId,
        mode: 'ONLINE',
        walletCash: 900,
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            id: directDebtId,
            contactName: 'Local Contact',
            signedAmount: -100,
            originalAmount: 100,
            remainingAmount: 100,
            originalCurrency: 'USD',
            category: 'Loan',
            note: 'Direct debt',
            date: new Date().toISOString(),
            dueDate: due15Days,
            flowType: 'YOU_PAID_THEM',
            isDirectDebt: true,
            isDirectCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        ],
      });

    const directTxShortOk = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        transactionId: directDebtId,
        accountId: userAId,
        requestedBy: userA,
        newDueDate: due5Days,
        actionType: 'DIRECT_EXTEND',
      });
    expect(directTxShortOk.status).toBe(200);

    // UI check: DebtExtensionModal renders without crashing on Request transaction
    const extModalHtml = renderToStaticMarkup(
      React.createElement(DebtExtensionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: {
          id: reqDebtId,
          contactName: userB,
          senderUsername: userA,
          targetUsername: userB,
          signedAmount: -150,
          originalAmount: 150,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
          dueDate: due15Days,
          mode: 'ONLINE',
          status: 'CONFIRMED',
        } as Transaction,
        lang: 'ar',
        onExtendDirect: () => {},
        onRequestExtension: () => {},
        isOnlineMode: true,
      })
    );
    expect(extModalHtml).toContain('<span>تمديد المهلة</span>');
  });
});
