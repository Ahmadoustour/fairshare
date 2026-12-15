import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import {
  apiService,
  flushPendingBackupsNow,
} from '../src/services/apiService';
import { CancelTransactionModal } from '../src/components/CancelTransactionModal';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { DeleteConfirmModal } from '../src/components/DeleteConfirmModal';
import { FriendRequestsModal } from '../src/components/FriendRequestsModal';
import { EditContactModal } from '../src/components/EditContactModal';
import { LogoutConfirmModal } from '../src/components/LogoutConfirmModal';
import { AddContactModal } from '../src/components/AddContactModal';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal';
import { DebtExtensionModal } from '../src/components/DebtExtensionModal';
import { DebtReductionModal } from '../src/components/DebtReductionModal';
import { Contact, Transaction } from '../src/types';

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

async function quickAuthedUser(prefix: string) {
  const uniq = `${prefix}_${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 5)}`.slice(0, 24);
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('x-fairshare-test', 'true')
    .send({
      name: `User ${uniq}`,
      username: uniq,
      email: `${uniq}@gmail.com`,
      password: 'Password123!',
    });
  expect([200, 201]).toContain(regRes.status);
  const createdUser = regRes.body.user;
  const token = regRes.body.token as string;
  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: createdUser.id, email: createdUser.email, username: createdUser.username });
  expect(otpRes.status).toBe(200);
  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: createdUser.id, email: createdUser.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);
  return { ...createdUser, token };
}

async function linkMutualFriends(
  sender: { username: string; id: string; name: string; token: string },
  target: { username: string; id: string; name: string; token: string }
) {
  const sendRes = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${sender.token}`)
    .send({
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    });
  expect(sendRes.status).toBe(200);

  const listRes = await request(app)
    .get(`/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`)
    .set('Authorization', `Bearer ${target.token}`);
  expect(listRes.status).toBe(200);

  const pendingReq = (listRes.body.incoming || []).find(
    (r: any) => String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() && r.status === 'PENDING'
  );
  expect(pendingReq).toBeDefined();

  const acceptRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${target.token}`)
    .send({
      requestId: pendingReq.id,
      action: 'ACCEPT',
      username: target.username,
      userId: target.id,
    });
  expect(acceptRes.status).toBe(200);
}

describe('Part 1: Atomic Cancel Concurrency, Client Resilience, Close Labels & CancelTransactionModal', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  it('1. Server resolves simultaneous CONFIRM vs CANCEL strictly as [200, 409] with authoritativeTransaction & txVersion', async () => {
    const sender = await quickAuthedUser('race_s');
    const recipient = await quickAuthedUser('race_r');
    await linkMutualFriends(sender, recipient);

    // Seed sufficient wallet cash on recipient (lender in THEY_GAVE_YOU borrowing request)
    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${recipient.token}`)
      .set('x-fairshare-test', 'true')
      .send({
        userId: recipient.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 400,
        hasManualBaseCash: true,
      });
    expect(seedRes.status).toBe(200);

    const txId = `tx_race_cc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUsername: sender.username,
        senderUserId: sender.id,
        senderName: sender.name,
        targetUsername: recipient.username,
        targetUserId: recipient.id,
        transaction: {
          id: txId,
          contactId: `c-online-friend-${recipient.id}`,
          contactName: `@${recipient.username}`,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(createRes.status).toBe(200);

    const recRestore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ userId: recipient.id, accountId: 'acc_current', mode: 'ONLINE' });
    expect(recRestore.status).toBe(200);
    const mirrorTx = (recRestore.body.transactions || []).find(
      (t: any) => t.id === txId || t.originalTxId === txId
    );
    expect(mirrorTx).toBeDefined();

    // Fire CONFIRM from recipient and CANCEL from sender concurrently
    const [confirmRes, cancelRes] = await Promise.all([
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${recipient.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: recipient.username,
          senderUsername: sender.username,
          actionType: 'CONFIRM',
          transactionId: mirrorTx.id,
          amount: 50,
          currency: 'USD',
          idempotencyKey: `idem_confirm_${Date.now()}`,
        }),
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: sender.username,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          actionType: 'CANCEL',
          transactionId: txId,
          amount: 50,
          currency: 'USD',
          reason: 'Cancelled by transaction owner',
          idempotencyKey: `idem_cancel_${Date.now()}`,
        }),
    ]);

    const sortedStatuses = [confirmRes.status, cancelRes.status].sort((a, b) => a - b);
    expect(sortedStatuses).toEqual([200, 409]);

    const conflictRes = confirmRes.status === 409 ? confirmRes : cancelRes;
    const winnerRes = confirmRes.status === 200 ? confirmRes : cancelRes;
    expect(conflictRes.body.conflict).toBe(true);
    expect(winnerRes.body.success).toBe(true);
    if (conflictRes.body.authoritativeTransaction) {
      expect(['CONFIRMED', 'REJECTED', 'CANCELLED']).toContain(conflictRes.body.authoritativeStatus);
      expect(typeof conflictRes.body.txVersion).toBe('number');
      expect(typeof conflictRes.body.walletCash).toBe('number');
      expect(conflictRes.body.authoritativeTransaction.status).toBe(winnerRes.body.transaction.status);
    }

    // Both sender and recipient ledgers must converge symmetrically on the winner's final status
    const [senderAfter, recipientAfter] = await Promise.all([
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, accountId: 'acc_current', mode: 'ONLINE' }),
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${recipient.token}`)
        .send({ userId: recipient.id, accountId: 'acc_current', mode: 'ONLINE' }),
    ]);
    expect(senderAfter.status).toBe(200);
    expect(recipientAfter.status).toBe(200);
    const sTx = (senderAfter.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    const rTx = (recipientAfter.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(sTx?.status).toBe(winnerRes.body.transaction.status);
    expect(rTx?.status).toBe(winnerRes.body.transaction.status);

    // Follow-up CANCEL after CONFIRM has committed must return 409 with full authoritativeTransaction & txVersion
    if (winnerRes.body.transaction.status === 'CONFIRMED') {
      const postConfirmCancel = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: sender.username,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          actionType: 'CANCEL',
          transactionId: txId,
          amount: 50,
          currency: 'USD',
          reason: 'Cancelled by transaction owner',
        });
      expect(postConfirmCancel.status).toBe(409);
      expect(postConfirmCancel.body.conflict).toBe(true);
      expect(postConfirmCancel.body.authoritativeTransaction).toBeDefined();
      expect(postConfirmCancel.body.authoritativeStatus).toBe('CONFIRMED');
      expect(typeof postConfirmCancel.body.txVersion).toBe('number');
      expect(typeof postConfirmCancel.body.walletCash).toBe('number');
    }
  });

  it('2. Server rejects CANCEL on an already-REJECTED tx with 409 & rejects expectedTxVersion CAS mismatch', async () => {
    const sender = await quickAuthedUser('cas_s');
    const recipient = await quickAuthedUser('cas_r');
    await linkMutualFriends(sender, recipient);

    const txId = `tx_cas_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUsername: sender.username,
        senderUserId: sender.id,
        senderName: sender.name,
        targetUsername: recipient.username,
        targetUserId: recipient.id,
        transaction: {
          id: txId,
          contactId: `c-online-friend-${recipient.id}`,
          contactName: `@${recipient.username}`,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          signedAmount: 30,
          originalAmount: 30,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          date: new Date().toISOString(),
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        },
      });
    expect(createRes.status).toBe(200);
    const initialVersion = Number(createRes.body.txVersion ?? createRes.body.transaction?.txVersion ?? 1);

    // Mismatched expectedTxVersion on pending tx must return 409
    const staleCasRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUsername: sender.username,
        senderUsername: sender.username,
        targetUsername: recipient.username,
        actionType: 'CANCEL',
        transactionId: txId,
        amount: 30,
        currency: 'USD',
        reason: 'Cancelled by transaction owner',
        expectedTxVersion: initialVersion + 99,
      });
    expect(staleCasRes.status).toBe(409);
    expect(staleCasRes.body.conflict).toBe(true);
    expect(staleCasRes.body.authoritativeStatus).toBe('PENDING_APPROVAL');
    expect(staleCasRes.body.authoritativeTransaction).toBeDefined();

    // Recipient rejects normally
    const rejectRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${recipient.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUsername: recipient.username,
        senderUsername: sender.username,
        actionType: 'REJECT',
        transactionId: `tx_mirror_${txId}`,
        amount: 30,
        currency: 'USD',
        reason: 'Not needed',
      });
    expect(rejectRes.status).toBe(200);

    // Sender tries to CANCEL closed rejected tx -> strictly 409 with authoritative REJECTED state
    const postRejectCancelRes = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        responderUsername: sender.username,
        senderUsername: sender.username,
        targetUsername: recipient.username,
        actionType: 'CANCEL',
        transactionId: txId,
        amount: 30,
        currency: 'USD',
        reason: 'Cancelled by transaction owner',
      });
    expect(postRejectCancelRes.status).toBe(409);
    expect(postRejectCancelRes.body.conflict).toBe(true);
    expect(postRejectCancelRes.body.authoritativeStatus).toBe('REJECTED');
    expect(postRejectCancelRes.body.authoritativeTransaction?.rejectedBy).toBeTruthy();
  });

  it('3. apiService enforces interactive timeout/no-keepalive, offline & 429 fast-fail, 502 single-retry idempotency, 409 fields, and unload keepalive', async () => {
    const originalFetch = (global as any).fetch;
    const originalNavigator = (global as any).navigator;

    try {
      // A) Normal interactive respondOnlineTransaction omits keepalive, forwards idempotencyKey & expectedTxVersion, preserves 409 fields
      const captured: Array<{ url: string; init: any }> = [];
      (global as any).fetch = async (url: string, init: any) => {
        captured.push({ url, init });
        return {
          ok: false,
          status: 409,
          text: async () =>
            JSON.stringify({
              success: false,
              conflict: true,
              error: 'Transaction already confirmed',
              authoritativeStatus: 'CONFIRMED',
              txVersion: 4,
              walletCash: 125.5,
              walletCashUpdatedAt: 1700000123,
              walletCashVersion: 9,
              authoritativeTransaction: {
                id: 'tx_409_1',
                status: 'CONFIRMED',
                txVersion: 4,
              },
            }),
        };
      };

      const res409 = await apiService.respondOnlineTransaction({
        responderUsername: 'alice',
        senderUsername: 'alice',
        targetUsername: 'bob',
        actionType: 'CANCEL',
        transactionId: 'tx_409_1',
        amount: 50,
        currency: 'USD',
        reason: 'Cancelled by transaction owner',
        idempotencyKey: 'idem_key_fixed_1',
        expectedTxVersion: 3,
      });

      expect(captured).toHaveLength(1);
      expect(captured[0].init.keepalive).toBeUndefined();
      expect(captured[0].init.headers['x-idempotency-key']).toBe('idem_key_fixed_1');
      const sentBody = JSON.parse(captured[0].init.body);
      expect(sentBody.idempotencyKey).toBe('idem_key_fixed_1');
      expect(sentBody.expectedTxVersion).toBe(3);

      expect(res409.conflict).toBe(true);
      expect(res409.authoritativeStatus).toBe('CONFIRMED');
      expect(res409.txVersion).toBe(4);
      expect(res409.walletCash).toBe(125.5);
      expect(res409.walletCashUpdatedAt).toBe(1700000123);
      expect(res409.walletCashVersion).toBe(9);
      expect(res409.authoritativeTransaction?.id).toBe('tx_409_1');

      // B) 429 rate-limit fast-fails with ZERO retries
      let calls429 = 0;
      (global as any).fetch = async () => {
        calls429++;
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ success: false, error: 'Too many requests' }),
        };
      };
      const res429 = await apiService.respondOnlineTransaction({
        responderUsername: 'alice',
        actionType: 'CANCEL',
        transactionId: 'tx_429_1',
        idempotencyKey: 'idem_429_1',
      });
      expect(calls429).toBe(1);
      expect(res429.success).toBe(false);
      expect(String(res429.error || '')).toMatch(/حد الطلبات|Too many requests/i);

      // C) 502 HTML transient error retries ONCE with identical idempotencyKey
      const retryHeaders: string[] = [];
      let callCount502 = 0;
      (global as any).fetch = async (_url: string, init: any) => {
        callCount502++;
        retryHeaders.push(init.headers['x-idempotency-key']);
        if (callCount502 === 1) {
          return {
            ok: false,
            status: 502,
            text: async () => '<html><body>502 Bad Gateway</body></html>',
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              success: true,
              transaction: { id: 'tx_502_ok', status: 'REJECTED', txVersion: 2 },
              txVersion: 2,
            }),
        };
      };
      const res502Recovered = await apiService.respondOnlineTransaction({
        responderUsername: 'alice',
        actionType: 'CANCEL',
        transactionId: 'tx_502_ok',
        idempotencyKey: 'idem_retry_same_1',
      });
      expect(callCount502).toBe(2);
      expect(retryHeaders).toEqual(['idem_retry_same_1', 'idem_retry_same_1']);
      expect(res502Recovered.success).toBe(true);
      expect(res502Recovered.txVersion).toBe(2);

      // D) Offline fast-fail skips fetch completely when navigator.onLine === false
      Object.defineProperty(globalThis, 'navigator', {
        value: { onLine: false },
        configurable: true,
        writable: true,
      });
      let offlineFetchCount = 0;
      (global as any).fetch = async () => {
        offlineFetchCount++;
        return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
      };
      const offlineRes = await apiService.respondOnlineTransaction({
        responderUsername: 'alice',
        actionType: 'CANCEL',
        transactionId: 'tx_off_1',
        idempotencyKey: 'idem_off_1',
      });
      expect(offlineFetchCount).toBe(0);
      expect(offlineRes.success).toBe(false);
      Object.defineProperty(globalThis, 'navigator', {
        value: originalNavigator || { onLine: true },
        configurable: true,
        writable: true,
      });

      // E) Unload flush retains keepalive: true while interactive backupLedger omits keepalive
      const backupCalls: any[] = [];
      let releaseFirstBackup!: () => void;
      const firstBackupGate = new Promise<void>((res) => { releaseFirstBackup = res; });
      let backupCallIdx = 0;
      (global as any).fetch = async (_url: string, init: any) => {
        backupCallIdx++;
        backupCalls.push(init);
        if (backupCallIdx === 1) {
          await firstBackupGate;
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ success: true }) };
      };
      const firstBackupPromise = apiService.backupLedger({
        userId: 'u_unload_test',
        accountId: 'acc_unload',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 0,
      });
      const queuedBackupPromise = apiService.backupLedger({
        userId: 'u_unload_test',
        accountId: 'acc_unload',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 10,
      });
      flushPendingBackupsNow();
      releaseFirstBackup();
      await Promise.all([firstBackupPromise, queuedBackupPromise]);
      expect(backupCalls.length).toBeGreaterThanOrEqual(2);
      expect(backupCalls[0].keepalive).toBeUndefined();
      expect(backupCalls[1].keepalive).toBe(true);
    } finally {
      (global as any).fetch = originalFetch;
      if (originalNavigator === undefined) {
        delete (global as any).navigator;
      } else {
        Object.defineProperty(globalThis, 'navigator', {
          value: originalNavigator,
          configurable: true,
          writable: true,
        });
      }
    }
  });

  it('4. CancelTransactionModal renders exact AR/EN copy, name+price-only summary, checkbox lock, submitting spinner, and error recovery', () => {
    const sampleTx: Transaction = {
      id: 'tx_cancel_modal_1',
      contactId: 'c1',
      contactName: '@khaled',
      signedAmount: -75,
      originalAmount: 75,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: '2026-12-01T10:00:00.000Z',
      dueDate: '2026-12-30T10:00:00.000Z',
      note: 'SECRET_NOTE_SHOULD_NOT_SHOW_IN_CANCEL_MODAL',
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const arIdleHtml = renderToStaticMarkup(
      React.createElement(CancelTransactionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: sampleTx,
        onConfirm: () => {},
        currencyCode: 'USD',
        lang: 'ar',
        isSubmitting: false,
      })
    );
    expect(arIdleHtml).toContain('إلغاء المعاملة');
    expect(arIdleHtml).toContain('@khaled');
    expect(arIdleHtml).toMatch(/75|٧٥/);
    expect(arIdleHtml).toContain('هل أنت متأكد من إلغاء وسحب هذا الطلب نهائياً؟');
    expect(arIdleHtml).toContain('إغلاق');
    expect(arIdleHtml).not.toContain('SECRET_NOTE_SHOULD_NOT_SHOW_IN_CANCEL_MODAL');
    expect(arIdleHtml).not.toContain('2026-12-30');
    // Unchecked checkbox -> confirm button disabled
    expect(arIdleHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*إلغاء المعاملة/);

    const enIdleHtml = renderToStaticMarkup(
      React.createElement(CancelTransactionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: sampleTx,
        onConfirm: () => {},
        currencyCode: 'USD',
        lang: 'en',
        isSubmitting: false,
      })
    );
    expect(enIdleHtml).toContain('Cancel Transaction');
    expect(enIdleHtml).toContain('Are you sure you want to cancel and withdraw this request permanently?');
    expect(enIdleHtml).toContain('Close');
    expect(enIdleHtml).not.toContain('SECRET_NOTE_SHOULD_NOT_SHOW_IN_CANCEL_MODAL');

    const arSubmittingHtml = renderToStaticMarkup(
      React.createElement(CancelTransactionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: sampleTx,
        onConfirm: () => {},
        currencyCode: 'USD',
        lang: 'ar',
        isSubmitting: true,
      })
    );
    expect(arSubmittingHtml).toContain('جاري التحقق والإلغاء...');
    expect(arSubmittingHtml).toContain('animate-spin');
    // Close button locked while submitting & does not spin
    expect(arSubmittingHtml).toMatch(/<button[^>]*disabled=""[^>]*>إغلاق<\/button>/);

    const enSubmittingHtml = renderToStaticMarkup(
      React.createElement(CancelTransactionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: sampleTx,
        onConfirm: () => {},
        currencyCode: 'USD',
        lang: 'en',
        isSubmitting: true,
      })
    );
    expect(enSubmittingHtml).toContain('Checking &amp; cancelling...');
    expect(enSubmittingHtml).toMatch(/<button[^>]*disabled=""[^>]*>Close<\/button>/);

    const arErrorHtml = renderToStaticMarkup(
      React.createElement(CancelTransactionModal, {
        isOpen: true,
        onClose: () => {},
        transaction: sampleTx,
        onConfirm: () => {},
        currencyCode: 'USD',
        lang: 'ar',
        isSubmitting: false,
        errorMessage: '⚠️ تم الوصول للحد الأقصى للطلبات',
      })
    );
    expect(arErrorHtml).toContain('⚠️ تم الوصول للحد الأقصى للطلبات');
    expect(arErrorHtml).not.toContain('animate-spin');
    expect(arErrorHtml).toContain('إلغاء المعاملة');
  });

  it('5. All modals rename Close/Back buttons to إغلاق/Close, and PendingOnlineBanner + UnifiedExpensesAndGroups freeze inFlightTxIds', () => {
    const sampleContact: Contact = {
      id: 'c1',
      name: 'Bob',
      createdAt: new Date().toISOString(),
      netBalanceUSD: 50,
      totalGivenUSD: 50,
      totalPaidUSD: 0,
    };
    const sampleTx: Transaction = {
      id: 'tx_inflight_1',
      contactId: 'c1',
      contactName: '@bob',
      senderUsername: 'alice',
      targetUsername: 'bob',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan & Repayment',
      date: new Date().toISOString(),
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const modalsAr = [
      renderToStaticMarkup(React.createElement(DeleteConfirmModal, { isOpen: true, onClose: () => {}, onConfirm: () => {}, lang: 'ar' })),
      renderToStaticMarkup(React.createElement(FriendRequestsModal, { isOpen: true, onClose: () => {}, lang: 'ar', currentUsername: 'alice', currentUserId: 'u1', existingFriends: [] })),
      renderToStaticMarkup(React.createElement(EditContactModal, { isOpen: true, contact: sampleContact, onClose: () => {}, onSave: () => {}, lang: 'ar' })),
      renderToStaticMarkup(React.createElement(LogoutConfirmModal, { isOpen: true, onClose: () => {}, onConfirm: () => {}, lang: 'ar' })),
      renderToStaticMarkup(React.createElement(AddContactModal, { isOpen: true, onClose: () => {}, onAdd: () => {}, existingContacts: [], lang: 'ar' })),
      renderToStaticMarkup(React.createElement(SettleConfirmModal, { isOpen: true, contact: sampleContact, transactions: [sampleTx], currencyCode: 'USD', lang: 'ar', onClose: () => {}, onConfirm: () => {} })),
      renderToStaticMarkup(React.createElement(DebtExtensionModal, { isOpen: true, transaction: sampleTx, lang: 'ar', onClose: () => {}, onConfirm: () => {} })),
      renderToStaticMarkup(React.createElement(DebtReductionModal, { isOpen: true, transaction: sampleTx, lang: 'ar', currencyCode: 'USD', onClose: () => {}, onConfirm: () => {} })),
    ];
    for (const html of modalsAr) {
      expect(html).toContain('إغلاق');
    }

    const modalsEn = [
      renderToStaticMarkup(React.createElement(DeleteConfirmModal, { isOpen: true, onClose: () => {}, onConfirm: () => {}, lang: 'en' })),
      renderToStaticMarkup(React.createElement(FriendRequestsModal, { isOpen: true, onClose: () => {}, lang: 'en', currentUsername: 'alice', currentUserId: 'u1', existingFriends: [] })),
      renderToStaticMarkup(React.createElement(EditContactModal, { isOpen: true, contact: sampleContact, onClose: () => {}, onSave: () => {}, lang: 'en' })),
      renderToStaticMarkup(React.createElement(LogoutConfirmModal, { isOpen: true, onClose: () => {}, onConfirm: () => {}, lang: 'en' })),
      renderToStaticMarkup(React.createElement(AddContactModal, { isOpen: true, onClose: () => {}, onAdd: () => {}, existingContacts: [], lang: 'en' })),
      renderToStaticMarkup(React.createElement(SettleConfirmModal, { isOpen: true, contact: sampleContact, transactions: [sampleTx], currencyCode: 'USD', lang: 'en', onClose: () => {}, onConfirm: () => {} })),
      renderToStaticMarkup(React.createElement(DebtExtensionModal, { isOpen: true, transaction: sampleTx, lang: 'en', onClose: () => {}, onConfirm: () => {} })),
      renderToStaticMarkup(React.createElement(DebtReductionModal, { isOpen: true, transaction: sampleTx, lang: 'en', currencyCode: 'USD', onClose: () => {}, onConfirm: () => {} })),
    ];
    for (const html of modalsEn) {
      expect(html).toContain('Close');
    }

    // PendingOnlineBanner freezes buttons for inFlightTxIds
    const bannerInFlightHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [sampleTx],
        authUser: { id: 'u_alice', username: 'alice', name: 'Alice' } as any,
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onCancelPendingTransaction: () => {},
        inFlightTxIds: ['tx_inflight_1'],
      })
    );
    expect(bannerInFlightHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*إلغاء الطلب/);

    // UnifiedExpensesAndGroups freezes buttons for inFlightTxIds
    const listInFlightHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [sampleTx],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'alice',
        activeSyncMode: 'ONLINE',
        inFlightTxIds: ['tx_inflight_1'],
      })
    );
    expect(listInFlightHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*إلغاء الطلب/);
  });
});
