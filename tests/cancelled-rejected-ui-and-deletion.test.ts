import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import { Transaction, Contact } from '../src/types';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ArchiveView } from '../src/components/ArchiveView';
import { ContactCardList } from '../src/components/ContactCardList';
import {
  isTransactionDeleteDisabled,
  isOverdueTransaction,
  computeDirectDeletionWalletCash,
  getTransactionCancelOrRejectDisplay,
  getRecordedTransactionNoteText,
} from '../src/utils/debtMatching';

describe('Cancelled & Rejected Transactions UI, Notes, Timers, and Bilateral Deletion', () => {
  const pastDueIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
  const futureDueIso = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  const nowIso = new Date().toISOString();

  test('1. Removes Peer Request (Non-debt) / طلب متبادل (غير دين) badge completely', () => {
    const reqTx: Transaction = {
      id: 'tx_req_badge_1',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      category: 'Food & Dining',
      date: nowIso,
      dueDate: futureDueIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
    };

    const htmlAr = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [reqTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
      })
    );
    expect(htmlAr).not.toContain('طلب متبادل (غير دين)');
    expect(htmlAr).not.toContain('Peer Request (Non-debt)');

    const htmlEn = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [reqTx],
        currencyCode: 'USD',
        lang: 'en',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
      })
    );
    expect(htmlEn).not.toContain('Peer Request (Non-debt)');
    expect(htmlEn).not.toContain('طلب متبادل (غير دين)');
  });

  test('2. Renders exact 4 status texts cleanly without boilerplate rejection box', () => {
    const baseCancelledTx: Transaction = {
      id: 'tx_cancel_1',
      contactId: 'c-online-friend-peer',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: nowIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      canceledBy: 'alice',
      confirmedBy: 'alice',
      rejectionReason: 'ملغاة بواسطة صاحب المعاملة',
    };

    // Sender cancelled (sender view)
    const senderCancelHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [baseCancelledTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: baseCancelledTx.id,
      })
    );
    expect(senderCancelHtml).toContain('قمت بإلغاء المعاملة');
    expect(senderCancelHtml).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(senderCancelHtml).not.toContain('سبب الرفض');
    expect(senderCancelHtml).not.toContain('رُفِضت بواسطة');

    // Sender cancelled (recipient view)
    const recipientSeeCancelTx: Transaction = {
      ...baseCancelledTx,
      id: 'tx_mirror_cancel_1',
      originalTxId: baseCancelledTx.id,
      contactName: '@alice',
      signedAmount: 100,
      flowType: 'THEY_GAVE_YOU',
    };
    const recipientCancelCollapsedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [recipientSeeCancelTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'bob',
        activeSyncMode: 'ONLINE',
      })
    );
    expect(recipientCancelCollapsedHtml).not.toContain('قام @alice بإلغاء الطلب');

    const recipientCancelHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [recipientSeeCancelTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'bob',
        activeSyncMode: 'ONLINE',
        highlightedTxId: recipientSeeCancelTx.id,
      })
    );
    expect(recipientCancelHtml).toContain('قام @alice بإلغاء الطلب');
    expect(recipientCancelHtml).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(recipientCancelHtml).not.toContain('سبب الرفض');

    // Recipient rejected (recipient view & sender view)
    const rejectedTxSenderView: Transaction = {
      id: 'tx_reject_1',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: nowIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      rejectedBy: 'bob',
      confirmedBy: 'bob',
      rejectionReason: 'مرفوضة من الطرف الآخر',
    };
    const senderRejectHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejectedTxSenderView],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejectedTxSenderView.id,
      })
    );
    expect(senderRejectHtml).toContain('قام @bob برفض طلبك');
    expect(senderRejectHtml).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(senderRejectHtml).not.toContain('رُفِضت بواسطة');

    const rejectedTxRecipientView: Transaction = {
      ...rejectedTxSenderView,
      id: 'tx_mirror_reject_1',
      originalTxId: rejectedTxSenderView.id,
      contactName: '@alice',
      signedAmount: 100,
      flowType: 'THEY_GAVE_YOU',
    };
    const recipientRejectHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejectedTxRecipientView],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'bob',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejectedTxRecipientView.id,
      })
    );
    expect(recipientRejectHtml).toContain('قمت برفض المعاملة');
    expect(recipientRejectHtml).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(recipientRejectHtml).not.toContain('رُفِضت بواسطة');

    // ArchiveView consistency check
    const archFriend: Contact = {
      id: 'c-online-friend-alice',
      userId: 'usr_alice_arch',
      name: '@alice',
      username: 'alice',
      isOnline: true,
      isFriend: true,
      isArchived: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const archHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archFriend],
        transactions: [{ ...recipientSeeCancelTx, isArchived: true }],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'bob',
        onRestoreContact: () => {},
        initialExpandedGroupKey: archFriend.id,
        initialExpandedTxId: recipientSeeCancelTx.id,
      })
    );
    expect(archHtml).toContain('قام @alice بإلغاء الطلب');
    expect(archHtml).not.toContain('السبب:');
  });

  test('3. Recorded Note displays note when present and "فارغة" / "Empty" for both parties when absent', () => {
    expect(getRecordedTransactionNoteText('', true)).toEqual({ hasNote: false, displayNote: 'فارغة' });
    expect(getRecordedTransactionNoteText('[معاملة من @alice]', true)).toEqual({ hasNote: false, displayNote: 'فارغة' });
    expect(getRecordedTransactionNoteText('', false)).toEqual({ hasNote: false, displayNote: 'Empty' });
    expect(getRecordedTransactionNoteText('دفعة مشروع', true)).toEqual({ hasNote: true, displayNote: 'دفعة مشروع' });

    const senderEmptyTx: Transaction = {
      id: 'tx_note_empty_s',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      note: '',
      date: nowIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
    };
    const recipientMirrorEmptyTx: Transaction = {
      ...senderEmptyTx,
      id: 'tx_mirror_note_empty_r',
      originalTxId: senderEmptyTx.id,
      contactName: '@alice',
      signedAmount: 50,
      flowType: 'THEY_GAVE_YOU',
      note: '[معاملة من @alice]',
    };

    const htmlSenderEmpty = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [senderEmptyTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: senderEmptyTx.id,
      })
    );
    expect(htmlSenderEmpty).toContain('الملاحظة المسجلة:');
    expect(htmlSenderEmpty).toContain('فارغة');

    const htmlRecipientEmpty = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [recipientMirrorEmptyTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'bob',
        activeSyncMode: 'ONLINE',
        highlightedTxId: recipientMirrorEmptyTx.id,
      })
    );
    expect(htmlRecipientEmpty).toContain('الملاحظة المسجلة:');
    expect(htmlRecipientEmpty).toContain('فارغة');
    expect(htmlRecipientEmpty).not.toContain('[معاملة من @alice]');

    // Non-empty note
    const withNoteTx: Transaction = { ...senderEmptyTx, id: 'tx_with_note', note: 'عشاء العمل' };
    const htmlWithNote = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [withNoteTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: withNoteTx.id,
      })
    );
    expect(htmlWithNote).toContain('الملاحظة المسجلة:');
    expect(htmlWithNote).toContain('عشاء العمل');
  });

  test('4. Stops countdown timer completely for cancelled/rejected dated transactions and renders only the date', () => {
    const datedCancelledTx: Transaction = {
      id: 'tx_dated_cancel',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -120,
      originalAmount: 120,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: nowIso,
      dueDate: pastDueIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      canceledBy: 'alice',
      settled: false,
    };

    const datedRejectedTx: Transaction = {
      ...datedCancelledTx,
      id: 'tx_dated_reject',
      canceledBy: undefined,
      rejectedBy: 'bob',
      dueDate: futureDueIso,
    };

    expect(isOverdueTransaction(datedCancelledTx)).toBe(false);
    expect(isOverdueTransaction(datedRejectedTx)).toBe(false);

    const htmlLedger = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [datedCancelledTx, datedRejectedTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: datedCancelledTx.id,
      })
    );
    expect(htmlLedger).not.toContain('متبقي:');
    expect(htmlLedger).not.toContain('انقضت المهلة');
    expect(htmlLedger).not.toContain('animate-pulse');
    expect(htmlLedger).not.toContain('التاريخ:');
    expect(htmlLedger).toContain('أجل استحقاق الدين:');

    // ContactCardList also stops timer when expanded
    const bobContact: Contact = {
      id: 'c-online-friend-bob',
      name: '@bob',
      username: 'bob',
      isOnline: true,
      isFriend: true,
      isOnlineLocal: false,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const htmlContact = renderToStaticMarkup(
      React.createElement(ContactCardList, {
        contacts: [bobContact],
        transactions: [datedCancelledTx, datedRejectedTx],
        currencyCode: 'USD',
        lang: 'ar',
        onQuickSettle: () => {},
        onShareWhatsApp: () => {},
        onOpenQuickInputForContact: () => {},
        onUpdateContact: () => {},
        currentUsername: 'alice',
        viewCategory: 'FRIENDS',
        initialExpandedContactId: bobContact.id,
      })
    );
    expect(htmlContact).not.toContain('متبقي:');
    expect(htmlContact).not.toContain('انقضت المهلة');
  });

  test('5. Allows BOTH sender and recipient to delete cancelled and rejected transactions without affecting wallet cash', async () => {
    const cancelledPeerTx: Transaction = {
      id: 'tx_del_cancel',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -75,
      originalAmount: 75,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      canceledBy: 'alice',
      settled: false,
    };
    const rejectedDatedReqTx: Transaction = {
      id: 'tx_del_reject_req',
      contactId: 'c-online-friend-alice',
      contactName: '@alice',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: 90,
      originalAmount: 90,
      originalCurrency: 'USD',
      flowType: 'INCOME',
      isRequestCashflow: true,
      requestCashflowKind: 'INCOME',
      category: 'General',
      date: nowIso,
      dueDate: futureDueIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      rejectedBy: 'bob',
      settled: false,
    };

    expect(isTransactionDeleteDisabled(cancelledPeerTx, true)).toBe(false);
    expect(isTransactionDeleteDisabled(rejectedDatedReqTx, true)).toBe(false);
    expect(computeDirectDeletionWalletCash({ tx: rejectedDatedReqTx, currentCash: 0, walletCurrency: 'USD' })).toMatchObject({
      allowed: true,
      oldCashDelta: 0,
      nextCash: 0,
    });

    // Real API test: register & befriend two users, reject one tx and cancel another,
    // verify BOTH sender and recipient receive HTTP 200 on /api/transactions/delete-direct without touching walletCash.
    const ts = Date.now();
    const uSender = `del_s_${ts}`;
    const uReceiver = `del_r_${ts}`;

    const regS = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Del Sender',
      username: uSender,
      email: `${uSender}@example.com`,
      password: 'Password123!',
    });
    const regR = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Del Receiver',
      username: uReceiver,
      email: `${uReceiver}@example.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regS.status);
    expect([200, 201]).toContain(regR.status);

    const idS = regS.body.user.id;
    const tokS = regS.body.token as string;
    const idR = regR.body.user.id;
    const tokR = regR.body.token as string;

    for (const u of [
      { id: idS, email: `${uSender}@example.com`, token: tokS },
      { id: idR, email: `${uReceiver}@example.com`, token: tokR },
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.id });
      const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
      await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ email: u.email, userId: u.id, otp: otpCode });
    }

    const frRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tokS}`)
      .send({ senderUserId: idS, senderUsername: uSender, senderName: 'Del Sender', targetUsername: uReceiver });
    if (!frRes.body?.autoAccepted && frRes.body?.request?.id) {
      await request(app)
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${tokR}`)
        .send({ requestId: frRes.body.request.id, username: uReceiver, action: 'ACCEPT' });
    }

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokS}`)
      .set('x-fairshare-test', 'true')
      .send({ userId: idS, accountId: idS, mode: 'ONLINE', walletCash: 300, currency: 'USD', walletCurrency: 'USD' });
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokR}`)
      .set('x-fairshare-test', 'true')
      .send({ userId: idR, accountId: idR, mode: 'ONLINE', walletCash: 150, currency: 'USD', walletCurrency: 'USD' });

    // A: Sender creates txRej -> Receiver rejects -> Both Sender & Receiver delete
    const txRejId = `tx_both_rej_${ts}`;
    const crRej = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokS}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: idS,
        senderUsername: uSender,
        senderName: 'Del Sender',
        targetUsername: uReceiver,
        transaction: {
          id: txRejId,
          contactName: `@${uReceiver}`,
          targetUsername: uReceiver,
          senderUsername: uSender,
          signedAmount: -50,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 50,
          originalCurrency: 'USD',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(crRej.status).toBe(200);

    const rejAct = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokR}`)
      .send({
        responderUsername: uReceiver,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: txRejId,
      });
    expect(rejAct.status).toBe(200);

    // Recipient deletes rejected tx
    const recRestoreRej = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokR}`)
      .send({ userId: idR, accountId: idR, mode: 'ONLINE' });
    const recMirrorRej = (recRestoreRej.body.transactions || []).find((t: any) => t.originalTxId === txRejId || t.id === txRejId);
    expect(recMirrorRej).toBeTruthy();

    const delRecRej = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokR}`)
      .send({ userId: idR, accountId: idR, username: uReceiver, transactionId: recMirrorRej.id, mode: 'ONLINE' });
    expect(delRecRej.status).toBe(200);
    expect(delRecRej.body.success).toBe(true);

    // Sender STILL has rejected tx and deletes it too
    const delSenRej = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokS}`)
      .send({ userId: idS, accountId: idS, username: uSender, transactionId: txRejId, mode: 'ONLINE' });
    expect(delSenRej.status).toBe(200);
    expect(delSenRej.body.success).toBe(true);

    // B: Sender creates txCan -> Sender cancels -> Both Sender & Receiver delete
    const txCanId = `tx_both_can_${ts}`;
    const crCan = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokS}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: idS,
        senderUsername: uSender,
        senderName: 'Del Sender',
        targetUsername: uReceiver,
        transaction: {
          id: txCanId,
          contactName: `@${uReceiver}`,
          targetUsername: uReceiver,
          senderUsername: uSender,
          signedAmount: -40,
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          originalAmount: 40,
          originalCurrency: 'USD',
          date: nowIso,
          dueDate: futureDueIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(crCan.status).toBe(200);

    const canAct = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokS}`)
      .send({
        responderUsername: uSender,
        senderUsername: uSender,
        actionType: 'CANCEL',
        transactionId: txCanId,
      });
    expect(canAct.status).toBe(200);

    const delSenCan = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokS}`)
      .send({ userId: idS, accountId: idS, username: uSender, transactionId: txCanId, mode: 'ONLINE' });
    expect(delSenCan.status).toBe(200);

    const recRestoreCan = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokR}`)
      .send({ userId: idR, accountId: idR, mode: 'ONLINE' });
    const recMirrorCan = (recRestoreCan.body.transactions || []).find((t: any) => t.originalTxId === txCanId || t.id === txCanId);
    expect(recMirrorCan).toBeTruthy();

    const delRecCan = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokR}`)
      .send({ userId: idR, accountId: idR, username: uReceiver, transactionId: recMirrorCan.id, mode: 'ONLINE' });
    expect(delRecCan.status).toBe(200);

    // Wallets untouched after cancel/reject + bilateral deletion
    const finalS = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokS}`).send({ userId: idS, accountId: idS, mode: 'ONLINE' });
    const finalR = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokR}`).send({ userId: idR, accountId: idR, mode: 'ONLINE' });
    expect(finalS.body.walletCash).toBe(300);
    expect(finalR.body.walletCash).toBe(150);
  });
});
