import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import { Transaction, Contact } from '../src/types';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ArchiveView } from '../src/components/ArchiveView';
import { ContactCardList } from '../src/components/ContactCardList';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner';
import { VerificationConfirmModal } from '../src/components/VerificationConfirmModal';
import { NotificationCenterModal } from '../src/components/NotificationCenterModal';
import {
  isTransactionDeleteDisabled,
  isOverdueTransaction,
  computeDirectDeletionWalletCash,
  getTransactionCancelOrRejectDisplay,
  getRecordedTransactionNoteText,
  filterLedgerTransactions,
  isCancelledOrRejectedTransaction,
  isDirectTransactionEntity,
  isRequestOrBilateralTransaction,
  getPendingPeerLimitReachedMessage,
} from '../src/utils/debtMatching';
import { storageService } from '../src/services/storageService';
import { normalizeOtpDigits, formatOtpCountdown } from '../src/utils/authValidation';
import { translateServerMessage } from '../src/utils/translations';
import { AccountSecurityView } from '../src/components/AccountSecurityView';
import { CooldownStorage } from '../src/utils/cooldown';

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

  test('6. PendingOnlineBanner, ArchiveView, and ContactCardList match updated Arabic UI requirements', () => {
    const incomingDebtDated: Transaction = {
      id: 'tx_banner_debt_1',
      contactId: 'c-online-friend-ahmad2',
      contactName: '@ahmad2',
      senderUsername: 'ahmad2',
      targetUsername: 'bob',
      signedAmount: 60,
      originalAmount: 60,
      originalCurrency: 'USD',
      flowType: 'THEY_GAVE_YOU',
      category: 'General',
      note: '[معاملة من @ahmad2]',
      date: nowIso,
      dueDate: futureDueIso,
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
    };
    const incomingCashflowUndated: Transaction = {
      id: 'tx_banner_cf_1',
      contactId: 'c-online-friend-ahmad2',
      contactName: '@ahmad2',
      senderUsername: 'ahmad2',
      targetUsername: 'bob',
      signedAmount: -25,
      originalAmount: 25,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      category: 'General',
      note: '[معاملة من @ahmad2]',
      date: nowIso,
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
    };

    const bannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [incomingDebtDated, incomingCashflowUndated],
        contacts: [],
        authUser: { id: 'usr_bob', username: 'bob', name: 'Bob' } as any,
        activeAccount: { id: 'usr_bob', username: 'bob', name: 'Bob' },
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onRespondDebtModification: () => {},
      })
    );

    expect(bannerHtml).toContain('الطلبات المعلقة');
    expect(bannerHtml).not.toContain('الطلبات المعلقة للبت');
    expect(bannerHtml).not.toContain('مرتبة من الأحدث إلى الأقدم');
    expect(bannerHtml).not.toContain('طلب اعتماد معاملة مالية واردة');
    expect(bannerHtml).not.toContain('[معاملة من @ahmad2]');
    expect(bannerHtml).toContain('animate-bell-shake');
    expect(bannerHtml).toContain('طلب إقراضك بأجل');
    expect(bannerHtml).toContain('طلب سداد مصروف دون أجل');
    expect(bannerHtml).toContain('قبول');
    expect(bannerHtml).toContain('مفاوضة');
    expect(bannerHtml).toContain('رفض');

    // Undated cashflow request alone must NOT show Negotiate button
    const cfOnlyBannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [incomingCashflowUndated],
        contacts: [],
        authUser: { id: 'usr_bob', username: 'bob', name: 'Bob' } as any,
        activeAccount: { id: 'usr_bob', username: 'bob', name: 'Bob' },
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onRespondDebtModification: () => {},
      })
    );
    expect(cfOnlyBannerHtml).toContain('قبول');
    expect(cfOnlyBannerHtml).toContain('رفض');
    expect(cfOnlyBannerHtml).not.toContain('مفاوضة');

    // ArchiveView removes Verified Online badge & shows فارغة when note is placeholder
    const archFriend: Contact = {
      id: 'c-online-friend-ahmad2',
      userId: 'usr_ahmad2',
      name: '@ahmad2',
      username: 'ahmad2',
      isOnline: true,
      isFriend: true,
      isArchived: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const confirmedPlaceholderTx: Transaction = {
      ...incomingDebtDated,
      id: 'tx_arch_clean_note',
      status: 'CONFIRMED',
      settled: true,
      isArchived: true,
    };
    const archCleanHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archFriend],
        transactions: [confirmedPlaceholderTx],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'bob',
        onRestoreContact: () => {},
        initialExpandedGroupKey: archFriend.id,
        initialExpandedTxId: confirmedPlaceholderTx.id,
      })
    );
    expect(archCleanHtml).not.toContain('موثق أونلاين');
    expect(archCleanHtml).not.toContain('[معاملة من @ahmad2]');
    expect(archCleanHtml).toContain('الملاحظة المسجلة:');
    expect(archCleanHtml).toContain('فارغة');

    // ContactCardList friend inline activity strips [معاملة من @ahmad2] and renders category cleanly
    const activeFriend: Contact = { ...archFriend, isArchived: false };
    const friendCardHtml = renderToStaticMarkup(
      React.createElement(ContactCardList, {
        contacts: [activeFriend],
        transactions: [{ ...confirmedPlaceholderTx, isArchived: false }],
        currencyCode: 'USD',
        lang: 'ar',
        onQuickSettle: () => {},
        onShareWhatsApp: () => {},
        onOpenQuickInputForContact: () => {},
        onUpdateContact: () => {},
        currentUsername: 'bob',
        viewCategory: 'FRIENDS',
        initialExpandedContactId: activeFriend.id,
      })
    );
    expect(friendCardHtml).not.toContain('[معاملة من @ahmad2]');
    expect(friendCardHtml).toContain('عام');
  });

  test('7. Enforces CANCELLED status consistency, VerificationConfirmModal note cleaning, NotificationCenterModal label cleanup, and actor fallbacks', () => {
    const cancelledOnlyStatusTx: Transaction = {
      id: 'tx_status_cancelled_only',
      contactId: 'c-online-friend-bob',
      contactName: 'Bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -110,
      originalAmount: 110,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      note: '[معاملة من @alice] • غداء',
      date: nowIso,
      dueDate: futureDueIso,
      mode: 'ONLINE',
      status: 'CANCELLED',
      settled: false,
    };

    expect(isCancelledOrRejectedTransaction(cancelledOnlyStatusTx)).toBe(true);
    const ledgerFilteredRejected = filterLedgerTransactions([cancelledOnlyStatusTx], { txStatusFilter: 'REJECTED' });
    expect(ledgerFilteredRejected.filteredTransactions).toHaveLength(1);
    expect(ledgerFilteredRejected.filteredNetBalance).toBe(0);
    const ledgerFilteredConfirmed = filterLedgerTransactions([cancelledOnlyStatusTx], { txStatusFilter: 'CONFIRMED' });
    expect(ledgerFilteredConfirmed.filteredTransactions).toHaveLength(0);

    // UnifiedExpensesAndGroups hides active debt/modify actions for CANCELLED status and shows date without countdown
    const cancelledExpandedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [cancelledOnlyStatusTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: cancelledOnlyStatusTx.id,
      })
    );
    expect(cancelledExpandedHtml).toContain('قمت بإلغاء المعاملة');
    expect(cancelledExpandedHtml).toContain('أجل استحقاق الدين:');
    expect(cancelledExpandedHtml).not.toContain('متبقي:');
    expect(cancelledExpandedHtml).not.toContain('تمديد المهلة');
    expect(cancelledExpandedHtml).not.toContain('طلب تعديل المعاملة');
    expect(cancelledExpandedHtml).not.toContain('تأكيد السداد');
    expect(cancelledExpandedHtml).not.toContain('[معاملة من @alice]');
    expect(cancelledExpandedHtml).toContain('غداء');

    // Actor fallback checks without '@' prefix on contactName and empty rejectedBy on target view
    const rejectedWithoutRejectedBy: Transaction = {
      ...cancelledOnlyStatusTx,
      status: 'REJECTED',
      rejectionReason: 'تم الرفض',
      contactName: 'Ahmad',
      canceledBy: undefined,
    };
    expect(getTransactionCancelOrRejectDisplay(rejectedWithoutRejectedBy, 'bob', true)).toBe('قمت برفض المعاملة');
    expect(getTransactionCancelOrRejectDisplay(rejectedWithoutRejectedBy, 'alice', true)).toBe('قام @bob برفض طلبك');

    // VerificationConfirmModal strips [معاملة من @alice]
    const verifyHtml = renderToStaticMarkup(
      React.createElement(VerificationConfirmModal, {
        isOpen: true,
        onClose: () => {},
        transaction: { ...cancelledOnlyStatusTx, status: 'PENDING_APPROVAL', note: '[معاملة من @alice]' },
        actionType: 'CONFIRM',
        onExecute: () => {},
        currencyCode: 'USD',
        lang: 'ar',
      })
    );
    expect(verifyHtml).not.toContain('[معاملة من @alice]');

    // NotificationCenterModal removes 'للبت' from button label
    const notifHtml = renderToStaticMarkup(
      React.createElement(NotificationCenterModal, {
        isOpen: true,
        onClose: () => {},
        notifications: [
          {
            id: 'n1',
            accountId: 'acc1',
            type: 'TRANSACTION_PENDING',
            title: 'طلب جديد',
            message: 'لديك طلب جديد',
            createdAt: nowIso,
            isRead: false,
            transactionId: 'tx_1',
          },
        ],
        onMarkAsRead: () => {},
        onMarkAllAsRead: () => {},
        onDeleteNotification: () => {},
        onClearAll: () => {},
        onOpenTransactionDetails: () => {},
        lang: 'ar',
      })
    );
    expect(notifHtml).toContain('عرض في صفحة المعاملات 📋');
    expect(notifHtml).not.toContain('للبت');
  });

  test('8. Enforces clean badges/labels, flipping hourglass, unfriend summary, OTP normalization, and limit wording', () => {
    const archCancelledTx: Transaction = {
      id: 'tx_arch_can_ui_1',
      contactId: 'c-online-friend-senderx',
      contactName: '@sender_x',
      senderUsername: 'sender_x',
      targetUsername: 'receiver_y',
      signedAmount: -55,
      originalAmount: 55,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'CANCELLED',
      canceledBy: 'sender_x',
      isArchived: true,
    };
    const archFriendCard: Contact = {
      id: 'c-online-friend-senderx',
      userId: 'usr_senderx',
      name: '@sender_x',
      username: 'sender_x',
      isOnline: true,
      isFriend: true,
      isArchived: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const archCollapsedHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archFriendCard],
        transactions: [archCancelledTx],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'receiver_y',
        onRestoreContact: () => {},
        initialExpandedGroupKey: archFriendCard.id,
      })
    );
    expect(archCollapsedHtml).not.toContain('ملغاة من المرسل');
    expect(archCollapsedHtml).not.toContain('Cancelled by sender');
    expect(archCollapsedHtml).not.toMatch(/(?:^|[>\s•])عام(?:$|[<\s•])/);

    const archExpandedHtml = renderToStaticMarkup(
      React.createElement(ArchiveView, {
        archivedContacts: [archFriendCard],
        transactions: [archCancelledTx],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'receiver_y',
        onRestoreContact: () => {},
        initialExpandedGroupKey: archFriendCard.id,
        initialExpandedTxId: archCancelledTx.id,
      })
    );
    expect(archExpandedHtml).not.toContain('ملغاة من المرسل');
    expect(archExpandedHtml).toMatch(/(?:^|[>\s•])عام(?:$|[<\s•])/);

    // UnifiedExpensesAndGroups removes "ملغاة من المرسل" badge too
    const txFeedCancelledHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [archCancelledTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'receiver_y',
        activeSyncMode: 'ONLINE',
      })
    );
    expect(txFeedCancelledHtml).not.toContain('ملغاة من المرسل');

    // ContactCardList Friends card removes "قام @... بإلغاء الطلب"
    const friendPeer: Contact = {
      id: 'c-online-friend-senderx',
      userId: 'usr_senderx',
      name: '@sender_x',
      username: 'sender_x',
      isOnline: true,
      isFriend: true,
      isArchived: false,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const friendListCancelledHtml = renderToStaticMarkup(
      React.createElement(ContactCardList, {
        contacts: [friendPeer],
        transactions: [{ ...archCancelledTx, contactId: friendPeer.id, contactName: '@sender_x', isArchived: false }],
        currencyCode: 'USD',
        lang: 'ar',
        onQuickSettle: () => {},
        onShareWhatsApp: () => {},
        onOpenQuickInputForContact: () => {},
        onUpdateContact: () => {},
        currentUsername: 'receiver_y',
        viewCategory: 'FRIENDS',
      })
    );
    expect(friendListCancelledHtml).not.toContain('قام @sender_x بإلغاء الطلب');

    // PendingOnlineBanner outgoing cards use flipping hourglass, clean title, and no "أرسلت المعاملة إلى:" prefix
    const outgoingIncomeReqTx: Transaction = {
      id: 'tx_out_inc_1',
      contactId: friendPeer.id,
      contactName: '@ahmad1',
      senderUsername: 'bob',
      targetUsername: 'ahmad1',
      signedAmount: 80,
      originalAmount: 80,
      originalCurrency: 'USD',
      flowType: 'INCOME',
      isRequestCashflow: true,
      requestCashflowKind: 'INCOME',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
    };
    const outgoingBannerHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [outgoingIncomeReqTx],
        contacts: [],
        authUser: { id: 'usr_bob', username: 'bob', name: 'Bob' } as any,
        activeAccount: { id: 'usr_bob', username: 'bob', name: 'Bob' },
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onRespondDebtModification: () => {},
      })
    );
    expect(outgoingBannerHtml).toContain('animate-hourglass-flip');
    expect(outgoingBannerHtml).toContain('طلب عائد دون أجل');
    expect(outgoingBannerHtml).not.toContain('بانتظار موافقة الطرف الآخر');
    expect(outgoingBannerHtml).not.toContain('أرسلت المعاملة إلى:');
    expect(outgoingBannerHtml).toContain('@ahmad1');

    // OTP helper normalization and countdown formatting
    expect(normalizeOtpDigits('١٢٣٤٥٦')).toBe('123456');
    expect(normalizeOtpDigits('۰۹۸۷۶۵')).toBe('098765');
    expect(formatOtpCountdown(9)).toBe('00:09');
    expect(formatOtpCountdown(45)).toBe('00:45');

    // Blocker wording omits sub-account parenthesis and limit message avoids 24h / numeric cap
    const blockerAr = 'لا يمكن حذف الحساب قبل تصفية كافة الديون والطلبات المعلقة بجميع العملات.';
    expect(translateServerMessage(blockerAr, 'en')).not.toContain('sub-accounts');
    expect(getPendingPeerLimitReachedMessage(true)).not.toContain('٢٤');
    expect(getPendingPeerLimitReachedMessage(false)).not.toContain('24');
    expect(getPendingPeerLimitReachedMessage(false)).not.toContain('8');
  });

  test('9. Request tx deletion: active/confirmed/settled/incoming-pending stay strictly locked; rejected/cancelled delete works ONLY on caller side; Arabic OTP deletion works', async () => {
    const ts = Date.now();
    const uA = `iso_a_${ts}`;
    const uB = `iso_b_${ts}`;

    const regA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Iso A',
      username: uA,
      email: `${uA}@example.com`,
      password: 'Password123!',
    });
    const regB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Iso B',
      username: uB,
      email: `${uB}@example.com`,
      password: 'Password123!',
    });
    expect(regA.status).toBe(201);
    expect(regB.status).toBe(201);

    const idA = regA.body.user.id;
    const tokA = regA.body.token as string;
    const idB = regB.body.user.id;
    const tokB = regB.body.token as string;

    for (const u of [
      { id: idA, email: `${uA}@example.com`, token: tokA },
      { id: idB, email: `${uB}@example.com`, token: tokB },
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.id });
      await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ email: u.email, userId: u.id, otp: otpRes.body.code });
    }

    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ senderUserId: idA, senderUsername: uA, senderName: 'Iso A', targetUsername: uB });
    await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${tokB}`)
      .send({ requestId: fr.body.request.id, username: uB, action: 'ACCEPT' });

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tokA}`)
      .set('x-fairshare-test', 'true')
      .send({ userId: idA, accountId: idA, mode: 'ONLINE', walletCash: 500, currency: 'USD', walletCurrency: 'USD' });

    // Create a confirmed undated request transaction -> MUST stay strictly locked on UI and server
    const reqConfirmedId = `tx_req_conf_${ts}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: idA,
        senderUsername: uA,
        senderName: 'Iso A',
        targetUsername: uB,
        transaction: {
          id: reqConfirmedId,
          contactName: `@${uB}`,
          targetUsername: uB,
          senderUsername: uA,
          signedAmount: -30,
          originalAmount: 30,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokB}`)
      .send({ responderUsername: uB, senderUsername: uA, actionType: 'CONFIRM', transactionId: reqConfirmedId });

    const delConfirmedAttempt = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: idA, accountId: idA, username: uA, transactionId: reqConfirmedId, mode: 'ONLINE' });
    expect(delConfirmedAttempt.status).toBe(403);
    expect(delConfirmedAttempt.body.immutableError).toBe(true);

    // Check UI delete disabled across confirmed/settled/incoming-pending request transactions
    const confirmedReqObj: Transaction = {
      id: reqConfirmedId,
      contactName: `@${uB}`,
      senderUsername: uA,
      targetUsername: uB,
      signedAmount: -30,
      originalAmount: 30,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: true,
    };
    const incomingPendingReqObj: Transaction = {
      ...confirmedReqObj,
      id: 'tx_in_pend_req',
      status: 'PENDING_APPROVAL',
      settled: false,
    };
    expect(isTransactionDeleteDisabled(confirmedReqObj, true, uA)).toBe(true);
    expect(isTransactionDeleteDisabled(incomingPendingReqObj, true, uB)).toBe(true);
    const uiLockedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [confirmedReqObj],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: uA,
        activeSyncMode: 'ONLINE',
        highlightedTxId: reqConfirmedId,
      })
    );
    expect(uiLockedHtml).toMatch(/disabled=""|disabled(?=[ >])/);

    // Create a request transaction -> recipient B rejects -> A deletes from A's side -> B MUST still keep it!
    const reqRejId = `tx_req_rej_${ts}`;
    await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tokA}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: idA,
        senderUsername: uA,
        senderName: 'Iso A',
        targetUsername: uB,
        transaction: {
          id: reqRejId,
          contactName: `@${uB}`,
          targetUsername: uB,
          senderUsername: uA,
          signedAmount: -45,
          originalAmount: 45,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tokB}`)
      .send({ responderUsername: uB, senderUsername: uA, actionType: 'REJECT', transactionId: reqRejId });

    // Even after restore, rejected request tx MUST NOT be stamped isImmutable: true
    const restoreABeforeDel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: idA, accountId: idA, mode: 'ONLINE' });
    const restoredRejA = (restoreABeforeDel.body.transactions || []).find((t: any) => t.id === reqRejId || t.originalTxId === reqRejId);
    expect(restoredRejA).toBeTruthy();
    expect(restoredRejA.isImmutable).toBe(false);
    expect(isTransactionDeleteDisabled(restoredRejA, true, uA)).toBe(false);

    // Client storage tracking for A does NOT affect B
    storageService.trackDeletedTransactionKey(reqRejId, idA, 'ONLINE');
    expect(storageService.isTransactionDeleted(reqRejId, idA, 'ONLINE')).toBe(true);
    expect(storageService.isTransactionDeleted(reqRejId, idB, 'ONLINE')).toBe(false);
    expect(storageService.getGlobalDeletedTransactionKeys(idB, 'ONLINE')).not.toContain(reqRejId);

    // Server delete by A removes ONLY from A, NOT from B!
    const delABySelf = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: idA, accountId: idA, username: uA, transactionId: reqRejId, mode: 'ONLINE' });
    expect(delABySelf.status).toBe(200);

    const restoreAAfter = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: idA, accountId: idA, mode: 'ONLINE' });
    expect((restoreAAfter.body.transactions || []).some((t: any) => t.id === reqRejId || t.originalTxId === reqRejId)).toBe(false);

    const restoreBAfter = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tokB}`)
      .send({ userId: idB, accountId: idB, mode: 'ONLINE' });
    expect((restoreBAfter.body.transactions || []).some((t: any) => t.id === reqRejId || t.originalTxId === reqRejId)).toBe(true);

    // Clear balance-independent test user C to test Arabic-Indic OTP account deletion flow
    const uC = `del_ar_${ts}`;
    const regC = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Del Ar',
      username: uC,
      email: `${uC}@example.com`,
      password: 'Password123!',
    });
    const idC = regC.body.user.id;
    const tokC = regC.body.token as string;
    const otpVerifyC = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${tokC}`)
      .set('x-bypass-cooldown', 'true')
      .send({ email: `${uC}@example.com`, userId: idC });
    await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${tokC}`)
      .send({ email: `${uC}@example.com`, userId: idC, otp: otpVerifyC.body.code });

    // Deleting before requesting OTP returns otpMissing (never falsely asks for 6 digits when 6 digits were typed)
    const delBeforeReq = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${tokC}`)
      .send({ userId: idC, password: 'Password123!', otp: '123456', secureDelete: true, lang: 'ar' });
    expect(delBeforeReq.status).toBe(400);
    expect(delBeforeReq.body.otpMissing).toBe(true);
    expect(delBeforeReq.body.error).not.toBe('يرجى إدخال رمز التحقق المكون من 6 أرقام');

    // Request deletion OTP and submit using Arabic-Indic numerals via generic 'acc_current' fallback key simulation
    const reqDelOtp = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${tokC}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: idC, email: `${uC}@example.com`, password: 'Password123!', lang: 'ar' });
    expect(reqDelOtp.status).toBe(200);
    expect(reqDelOtp.body.code).toBeTruthy();

    const arabicIndicOtp = String(reqDelOtp.body.code).replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    const delSuccess = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${tokC}`)
      .send({ userId: idC, password: 'Password123!', otp: arabicIndicOtp, secureDelete: true, lang: 'ar' });
    expect(delSuccess.status).toBe(200);
    expect(delSuccess.body.success).toBe(true);
  });

  test('10. Hardened fixes: OTP countdown always visible & disabled, bidi/fullwidth OTP deletion, concise limit msg, complete request delete-lock audit, and single-side-only deletion', async () => {
    // A. Limit message check: no spam, no 24h, no numeric 8
    const arLim = getPendingPeerLimitReachedMessage(true);
    const enLim = getPendingPeerLimitReachedMessage(false);
    expect(arLim).not.toContain('سبام');
    expect(arLim).not.toContain('٢٤');
    expect(arLim).not.toContain('8');
    expect(enLim.toLowerCase()).not.toContain('spam');
    expect(enLim).not.toContain('24');
    expect(enLim).not.toContain('8');
    expect(translateServerMessage(arLim, 'en')).toBe(enLim);

    // B. Hardened OTP digit normalization (invisible Unicode bidi/zero-width marks + fullwidth + Arabic-Indic + dashes)
    expect(normalizeOtpDigits('\u200F\u202B١٢٣-٤٥٦\u202C\u200B', 6)).toBe('123456');
    expect(normalizeOtpDigits('  １２ ３４\uFEFF５６  ', 6)).toBe('123456');

    // C. AccountSecurityView OTP countdown visible & resend disabled until 00:00, with maxLength=24
    CooldownStorage.set('email_verify_usr_cd_test', 42);
    CooldownStorage.set('password_reset_usr_cd_test', 35);
    const cdHtml = renderToStaticMarkup(
      React.createElement(AccountSecurityView, {
        authUser: {
          id: 'usr_cd_test',
          name: 'Timer User',
          username: 'timeruser',
          email: 'timer@example.com',
          emailVerified: false,
        } as any,
        accounts: [
          {
            id: 'usr_cd_test',
            name: 'Timer User',
            username: 'timeruser',
            email: 'timer@example.com',
            emailVerified: false,
            phone: '',
            avatarColor: 'from-emerald-500 to-teal-600',
            createdAt: nowIso,
            mode: 'ONLINE',
            isCurrent: true,
          },
        ],
        activeAccount: {
          id: 'usr_cd_test',
          name: 'Timer User',
          username: 'timeruser',
          email: 'timer@example.com',
          emailVerified: false,
          phone: '',
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: nowIso,
          mode: 'ONLINE',
          isCurrent: true,
        },
        onUpdateAccount: () => {},
        onSwitchAccount: () => {},
        onDeleteAccount: async () => ({ success: true }),
        security: { isEnabled: false, method: 'pin', biometricsEnabled: false, hideBalances: false } as any,
        onSaveSecurity: () => {},
        onLogout: () => {},
        contacts: [],
        transactions: [],
        walletCash: 0,
        onShowToast: () => {},
        lang: 'ar',
        autoOpenVerifyEmail: true,
        initialEditingPassword: true,
      })
    );
    expect(cdHtml).toContain('00:42');
    expect(cdHtml).toContain('maxLength="24"');
    expect(cdHtml).toMatch(/disabled=""|disabled(?=[ >])/);
    CooldownStorage.clear('email_verify_usr_cd_test');
    CooldownStorage.clear('password_reset_usr_cd_test');

    // D. Exhaustive audit: ALL non-rejected/non-cancelled request transactions MUST keep Delete button disabled
    const reqVariants: Array<{ label: string; tx: Transaction; viewer?: string }> = [
      {
        label: 'undated income request CONFIRMED',
        viewer: 'alice',
        tx: {
          id: 'req_u_inc_conf',
          contactId: 'c-online-friend-bob',
          contactName: '@bob',
          senderUsername: 'alice',
          targetUsername: 'bob',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          category: 'General',
          date: nowIso,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: true,
        },
      },
      {
        label: 'undated expense request CONFIRMED (mirror copy on recipient)',
        viewer: 'bob',
        tx: {
          id: 'tx_mirror_req_u_exp_conf',
          originalTxId: 'req_u_exp_conf',
          contactId: 'c-online-friend-alice',
          contactName: '@alice',
          senderUsername: 'alice',
          targetUsername: 'bob',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          category: 'General',
          date: nowIso,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: true,
        },
      },
      {
        label: 'dated expense request CONFIRMED settled',
        viewer: 'alice',
        tx: {
          id: 'req_d_exp_conf_settled',
          contactId: 'c-online-friend-bob',
          contactName: '@bob',
          senderUsername: 'alice',
          targetUsername: 'bob',
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          dueDate: futureDueIso,
          category: 'General',
          date: nowIso,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: true,
        },
      },
      {
        label: 'incoming pending request with omitted currentUsername (fail-closed)',
        viewer: undefined,
        tx: {
          id: 'tx_mirror_req_in_pend',
          originalTxId: 'req_in_pend',
          contactId: 'c-online-friend-alice',
          contactName: '@alice',
          senderUsername: 'alice',
          targetUsername: 'bob',
          signedAmount: 70,
          originalAmount: 70,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          category: 'General',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
        },
      },
      {
        label: 'request with targetUserId only and lowercase confirmed status',
        viewer: 'alice',
        tx: {
          id: 'req_uid_only_conf',
          contactId: 'c-online-friend-bob',
          contactName: '@bob',
          senderUserId: 'usr_a',
          targetUserId: 'usr_b',
          signedAmount: -35,
          originalAmount: 35,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          category: 'General',
          date: nowIso,
          mode: 'ONLINE',
          status: 'confirmed' as any,
          settled: true,
        },
      },
      {
        label: 'settled bilateral settlement request',
        viewer: 'alice',
        tx: {
          id: 'tx-settle-123',
          contactId: 'c-online-friend-bob',
          contactName: '@bob',
          senderUsername: 'alice',
          targetUsername: 'bob',
          subType: 'SETTLEMENT',
          signedAmount: -60,
          originalAmount: 60,
          originalCurrency: 'USD',
          category: 'Settlement',
          date: nowIso,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: true,
        },
      },
    ];

    for (const v of reqVariants) {
      expect(isTransactionDeleteDisabled(v.tx, true, v.viewer)).toBe(true);
      if (v.tx.status === 'PENDING_APPROVAL') {
        // Pending incoming requests are displayed in PendingOnlineBanner (Accept/Reject only, no delete action)
        expect(isTransactionDeleteDisabled(v.tx, true, 'bob')).toBe(true);
        continue;
      }
      const html = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: [v.tx],
          currencyCode: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          currentUsername: v.viewer,
          activeSyncMode: 'ONLINE',
          highlightedTxId: v.tx.id,
        })
      );
      expect(html).toContain('حذف المعاملة');
      expect(html).toMatch(/<button[^>]*disabled=""[^>]*>.*?حذف المعاملة|<button[^>]*disabled[^>]*>.*?حذف المعاملة/);
    }

    // E. Server API test: Stale-pending caller ledger copy of rejected request MUST delete cleanly without 403,
    // AND B deleting tx_mirror_ MUST leave A's copy completely intact + A deleting never touches B + bidi OTP deletes account!
    const ts = Date.now() + 17;
    const u1 = `iso_s1_${ts}`;
    const u2 = `iso_s2_${ts}`;
    const reg1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Iso S1',
      username: u1,
      email: `${u1}@example.com`,
      password: 'Password123!',
    });
    const reg2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Iso S2',
      username: u2,
      email: `${u2}@example.com`,
      password: 'Password123!',
    });
    const id1 = reg1.body.user.id;
    const tok1 = reg1.body.token as string;
    const id2 = reg2.body.user.id;
    const tok2 = reg2.body.token as string;

    for (const u of [
      { id: id1, email: `${u1}@example.com`, token: tok1 },
      { id: id2, email: `${u2}@example.com`, token: tok2 },
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.id });
      await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ email: u.email, userId: u.id, otp: otpRes.body.code });
    }

    const fr2 = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ senderUserId: id1, senderUsername: u1, senderName: 'Iso S1', targetUsername: u2 });
    expect(fr2.status).toBe(200);
    const fr2Resp = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ requestId: fr2.body.request.id, username: u2, action: 'ACCEPT' });
    expect(fr2Resp.status).toBe(200);

    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-fairshare-test', 'true')
      .send({ userId: id1, accountId: id1, mode: 'ONLINE', walletCash: 500, currency: 'USD', walletCurrency: 'USD' });
    expect(seedRes.status).toBe(200);

    // 1. User 1 sends request -> User 2 rejects -> User 2 deletes ONLY tx_mirror_ -> User 1 MUST keep copy!
    const reqIdSingleSide = `tx_req_mirror_iso_${ts}`;
    const crSingle = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: id1,
        senderUsername: u1,
        senderName: 'Iso S1',
        targetUsername: u2,
        transaction: {
          id: reqIdSingleSide,
          contactName: `@${u2}`,
          targetUsername: u2,
          senderUsername: u1,
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(crSingle.status).toBe(200);
    const rejSingle = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ responderUsername: u2, senderUsername: u1, actionType: 'REJECT', transactionId: reqIdSingleSide });
    expect(rejSingle.status).toBe(200);

    const rest2BeforeDel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ userId: id2, accountId: id2, mode: 'ONLINE' });
    const user2MirrorTx = (rest2BeforeDel.body.transactions || []).find((t: any) => t.originalTxId === reqIdSingleSide || t.id === reqIdSingleSide);
    expect(user2MirrorTx).toBeTruthy();

    const delBy2Mirror = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ userId: id2, accountId: id2, username: u2, transactionId: user2MirrorTx.id, mode: 'ONLINE' });
    expect({ status: delBy2Mirror.status, body: delBy2Mirror.body }).toEqual(expect.objectContaining({ status: 200 }));

    const rest2AfterDel = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ userId: id2, accountId: id2, mode: 'ONLINE' });
    expect((rest2AfterDel.body.transactions || []).some((t: any) => t.id === reqIdSingleSide || t.originalTxId === reqIdSingleSide)).toBe(false);

    const rest1StillHasIt = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, mode: 'ONLINE' });
    expect((rest1StillHasIt.body.transactions || []).some((t: any) => t.id === reqIdSingleSide)).toBe(true);

    // 2. User 1 deletes their copy EVEN IF caller has a second stale PENDING_APPROVAL ledger copy (acc_current)
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: id1,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: reqIdSingleSide,
            contactName: `@${u2}`,
            targetUsername: u2,
            senderUsername: u1,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isRequestCashflow: true,
            requestCashflowKind: 'EXPENSE',
            date: nowIso,
            mode: 'ONLINE',
            status: 'REJECTED',
            rejectedBy: u2,
          },
        ],
      });
    const delBy1 = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, username: u1, transactionId: reqIdSingleSide, mode: 'ONLINE' });
    expect(delBy1.status).toBe(200);

    // 3. Delete account with Arabic-Indic OTP wrapped in invisible Unicode RTL marks and hyphen
    const delUser = `del_bidi_${ts}`;
    const regDelBidi = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Del Bidi',
      username: delUser,
      email: `${delUser}@example.com`,
      password: 'Password123!',
    });
    const idDelBidi = regDelBidi.body.user.id;
    const tokDelBidi = regDelBidi.body.token as string;
    const verOtpBidi = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${tokDelBidi}`)
      .set('x-bypass-cooldown', 'true')
      .send({ email: `${delUser}@example.com`, userId: idDelBidi });
    await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${tokDelBidi}`)
      .send({ email: `${delUser}@example.com`, userId: idDelBidi, otp: verOtpBidi.body.code });

    const reqOtpBidi = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${tokDelBidi}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: idDelBidi, email: `${delUser}@example.com`, password: 'Password123!', lang: 'ar' });
    expect(reqOtpBidi.status).toBe(200);
    const bidiWrappedOtp =
      '\u200F' +
      String(reqOtpBidi.body.code)
        .replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)))
        .replace(/^(.{3})(.{3})$/, '$1-$2') +
      '\u202C';
    const delBidiRes = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${tokDelBidi}`)
      .send({ userId: idDelBidi, password: 'Password123!', otp: bidiWrappedOtp, secureDelete: true, lang: 'ar' });
    expect(delBidiRes.status).toBe(200);
    expect(delBidiRes.body.success).toBe(true);
  });

  test('11. Enforces universal delete policy: ANY direct tx & rejected/cancelled requests are deletable; accepted & ended/settled requests are strictly locked', async () => {
    const directIncome: Transaction = {
      id: 'tx_dir_inc_11',
      contactId: 'c_direct_income',
      contactName: 'Salary',
      signedAmount: 200,
      originalAmount: 200,
      originalCurrency: 'USD',
      flowType: 'INCOME',
      category: 'Income',
      date: nowIso,
      dueDate: futureDueIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: true,
      isImmutable: true, // even if stale data stamped isImmutable, direct tx must remain deletable
    };
    const directDebtNoFlag: Transaction = {
      id: 'tx_dir_debt_noflag_11',
      contactId: 'c_local_personal_1',
      contactName: 'Khalid Personal',
      signedAmount: -120,
      originalAmount: 120,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: nowIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
    };
    const directDebtSettled: Transaction = {
      ...directDebtNoFlag,
      id: 'tx_dir_debt_settled_11',
      settled: true,
      isDirectDebt: true,
    };

    for (const dtx of [directIncome, directDebtNoFlag, directDebtSettled]) {
      expect(isDirectTransactionEntity(dtx)).toBe(true);
      expect(isRequestOrBilateralTransaction(dtx)).toBe(false);
      expect(isTransactionDeleteDisabled(dtx, true, 'alice')).toBe(false);
      const html = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: [dtx],
          contacts: [
            {
              id: 'c_local_personal_1',
              name: 'Khalid Personal',
              isOnline: false,
              netBalanceUSD: -120,
              totalGivenUSD: 120,
              totalPaidUSD: 0,
              createdAt: nowIso,
            },
          ],
          currencyCode: 'USD',
          walletCash: 500,
          walletCurrency: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          currentUsername: 'alice',
          activeSyncMode: 'ONLINE',
          highlightedTxId: dtx.id,
        })
      );
      expect(html).toMatch(/حذف المعاملة|إلغاء وحذف/);
      expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>.*?(?:حذف المعاملة|إلغاء وحذف)|<button[^>]*disabled[^>]*>.*?(?:حذف المعاملة|إلغاء وحذف)/);
    }

    // Rejected/cancelled inflows are NOT blocked by 0 wallet cash
    const rejectedInflow: Transaction = {
      id: 'tx_rej_inflow_0cash',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: 300,
      originalAmount: 300,
      originalCurrency: 'USD',
      flowType: 'INCOME',
      isRequestCashflow: true,
      requestCashflowKind: 'INCOME',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'REJECTED',
      rejectedBy: 'bob',
    };
    expect(isTransactionDeleteDisabled(rejectedInflow, true, 'alice')).toBe(false);
    expect(computeDirectDeletionWalletCash({ tx: rejectedInflow, currentCash: 0, walletCurrency: 'USD' })).toMatchObject({
      allowed: true,
      oldCashDelta: 0,
      nextCash: 0,
    });
    const rejInflowHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejectedInflow],
        currencyCode: 'USD',
        walletCash: 0,
        walletCurrency: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejectedInflow.id,
      })
    );
    expect(rejInflowHtml).not.toMatch(/<button[^>]*disabled=""[^>]*>.*?حذف المعاملة|<button[^>]*disabled[^>]*>.*?حذف المعاملة/);

    // Accepted / Ended / Settled bilateral debt & request transactions MUST stay strictly disabled on UI
    const acceptedBilateralDebt: Transaction = {
      id: 'tx_bilat_accepted_11',
      contactId: 'c-online-friend-bob',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -150,
      originalAmount: 150,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      date: nowIso,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
    };
    const settledBilateralDebt: Transaction = {
      ...acceptedBilateralDebt,
      id: 'tx_bilat_settled_11',
      status: 'SETTLED' as any,
      settled: true,
      isSettled: true,
      remainingAmount: 0,
    };
    for (const lockedTx of [acceptedBilateralDebt, settledBilateralDebt]) {
      expect(isRequestOrBilateralTransaction(lockedTx)).toBe(true);
      expect(isTransactionDeleteDisabled(lockedTx, true, 'alice')).toBe(true);
      const lockedHtml = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: [lockedTx],
          currencyCode: 'USD',
          walletCash: 500,
          walletCurrency: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          currentUsername: 'alice',
          activeSyncMode: 'ONLINE',
          highlightedTxId: lockedTx.id,
        })
      );
      expect(lockedHtml).toMatch(/<button[^>]*disabled=""[^>]*>.*?حذف المعاملة|<button[^>]*disabled[^>]*>.*?حذف المعاملة/);
    }

    // Real server API verification
    const ts = Date.now() + 99;
    const u1 = `pol_a_${ts}`;
    const u2 = `pol_b_${ts}`;
    const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Pol A',
      username: u1,
      email: `${u1}@example.com`,
      password: 'Password123!',
    });
    const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Pol B',
      username: u2,
      email: `${u2}@example.com`,
      password: 'Password123!',
    });
    const id1 = r1.body.user.id;
    const tok1 = r1.body.token as string;
    const id2 = r2.body.user.id;
    const tok2 = r2.body.token as string;

    for (const u of [
      { id: id1, email: `${u1}@example.com`, token: tok1 },
      { id: id2, email: `${u2}@example.com`, token: tok2 },
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ email: u.email, userId: u.id });
      await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ email: u.email, userId: u.id, otp: otpRes.body.code });
    }

    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ senderUserId: id1, senderUsername: u1, senderName: 'Pol A', targetUsername: u2 });
    await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ requestId: fr.body.request.id, username: u2, action: 'ACCEPT' });

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-fairshare-test', 'true')
      .send({ userId: id1, accountId: id1, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });

    // Backup direct transactions (cashflow + direct debt without isDirectDebt flag + settled direct debt)
    const dirCfId = `tx_srv_dir_cf_${ts}`;
    const dirDebtId = `tx_srv_dir_debt_${ts}`;
    const dirDebtSettledId = `tx_srv_dir_debt_set_${ts}`;
    const bkRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: id1,
        accountId: id1,
        mode: 'ONLINE',
        contacts: [
          {
            id: `c_local_khalid_${ts}`,
            name: 'Khalid Personal',
            isOnline: false,
            netBalanceUSD: -50,
            totalGivenUSD: 50,
            totalPaidUSD: 0,
            createdAt: nowIso,
          },
        ],
        transactions: [
          {
            id: dirCfId,
            contactId: 'c_direct_expense',
            contactName: 'Direct Coffee',
            signedAmount: -15,
            originalAmount: 15,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            category: 'General',
            date: nowIso,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: true,
          },
          {
            id: dirDebtId,
            contactId: `c_local_khalid_${ts}`,
            contactName: 'Khalid Personal',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            date: nowIso,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
          },
          {
            id: dirDebtSettledId,
            contactId: `c_local_khalid_${ts}`,
            contactName: 'Khalid Personal',
            signedAmount: -80,
            originalAmount: 80,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'General',
            date: nowIso,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: true,
          },
        ],
      });
    expect(bkRes.status).toBe(200);

    // Restored direct transactions must NOT be stamped isImmutable: true
    const restAfterBk = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, mode: 'ONLINE' });
    for (const id of [dirCfId, dirDebtId, dirDebtSettledId]) {
      const found = (restAfterBk.body.transactions || []).find((t: any) => t.id === id);
      expect(found).toBeTruthy();
      expect(found.isImmutable).toBe(false);
    }

    // All direct transactions delete cleanly with 200 OK
    for (const id of [dirCfId, dirDebtId, dirDebtSettledId]) {
      const delRes = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ userId: id1, accountId: id1, username: u1, transactionId: id, mode: 'ONLINE' });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);
    }

    // Bilateral debt: create -> confirm -> 403 -> settle -> STILL 403 (never deletable once accepted/ended!)
    const bilatDebtId = `tx_srv_bilat_debt_${ts}`;
    const crBilat = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${tok1}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: id1,
        senderUsername: u1,
        senderName: 'Pol A',
        targetUsername: u2,
        transaction: {
          id: bilatDebtId,
          contactName: `@${u2}`,
          targetUsername: u2,
          senderUsername: u1,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
          date: nowIso,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(crBilat.status).toBe(200);

    const confBilat = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${tok2}`)
      .send({ responderUsername: u2, senderUsername: u1, actionType: 'CONFIRM', transactionId: bilatDebtId });
    expect(confBilat.status).toBe(200);

    const delAcceptedDebt = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, username: u1, transactionId: bilatDebtId, mode: 'ONLINE' });
    expect(delAcceptedDebt.status).toBe(403);

    const settleBilat = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ transactionId: bilatDebtId, creditorUsername: u1, payerUsername: u2, amount: 100 });
    expect(settleBilat.status).toBe(200);

    const delSettledDebt1 = await request(app)
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, username: u1, transactionId: bilatDebtId, mode: 'ONLINE' });
    expect(delSettledDebt1.status).toBe(403);
    expect(delSettledDebt1.body.immutableError).toBe(true);

    const delSettledDebt2 = await request(app)
      .post('/api/transactions/delete')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: id1, accountId: id1, username: u1, transactionId: bilatDebtId, mode: 'ONLINE' });
    expect(delSettledDebt2.status).toBe(403);
  });
});
