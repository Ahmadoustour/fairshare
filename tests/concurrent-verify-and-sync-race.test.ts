import request from 'supertest';
import { app, getLedgers, mergeRemoteLedgerEntry, getSafeServerErrorMessage } from '../api/index';
import { apiService } from '../src/services/apiService';
import {
  applySurgicalVerificationRollback,
  shouldBilateralTxKeepLocalFinalStatus,
} from '../src/utils/optimisticSync';
import { translateServerMessage } from '../src/utils/translations';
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

describe('Concurrent Multi-Transaction Accept/Reject & Sync Desync Fixes', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  it('1. Handles 6 concurrent/overlapping accept & reject responses on undated THEY_GAVE_YOU debts with 100% sender-recipient symmetry', async () => {
    const sender = await quickAuthedUser('unds');
    const recipient = await quickAuthedUser('undr');
    await linkMutualFriends(sender, recipient);

    // Give recipient sufficient cash via test wallet seeder to cover accepted borrowing requests (recipient is lender)
    const seedCashRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${recipient.token}`)
      .set('x-fairshare-test', 'true')
      .send({
        userId: recipient.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 500,
        hasManualBaseCash: true,
      });
    expect(seedCashRes.status).toBe(200);

    const createdTxIds: string[] = [];
    for (let i = 0; i < 6; i++) {
      const txId = `tx_undated_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      createdTxIds.push(txId);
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
            signedAmount: 20,
            originalAmount: 20,
            originalCurrency: 'USD',
            flowType: 'THEY_GAVE_YOU', // دين عليك من دون أجل
            date: new Date().toISOString(),
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            note: `دين عليك من دون أجل #${i + 1}`,
          },
        });
      expect(createRes.status).toBe(200);
      expect(createRes.body.success).toBe(true);
    }

    // Recipient restores to get mirrored IDs and simultaneously fires 3 CONFIRM + 3 REJECT + overlapping backup/restore
    const preRestore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${recipient.token}`)
      .send({ userId: recipient.id, accountId: 'acc_current', mode: 'ONLINE' });
    expect(preRestore.status).toBe(200);

    const mirroredIds = createdTxIds.map((origId) => {
      const match = (preRestore.body.transactions || []).find(
        (t: any) => t.id === origId || t.originalTxId === origId
      );
      expect(match).toBeDefined();
      expect(match.dueDate).toBeUndefined();
      return match.id as string;
    });

    const concurrentResponses = mirroredIds.map((mId, idx) =>
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${recipient.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: recipient.username,
          senderUsername: sender.username,
          actionType: idx < 3 ? 'CONFIRM' : 'REJECT',
          transactionId: mId,
          amount: 20,
          currency: 'USD',
        })
    );

    const overlappingBackup = request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: createdTxIds.map((id) => ({
          id,
          contactName: `@${recipient.username}`,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          signedAmount: 20,
          originalAmount: 20,
          originalCurrency: 'USD',
          flowType: 'THEY_GAVE_YOU',
          status: 'PENDING_APPROVAL',
          date: new Date().toISOString(),
          mode: 'ONLINE',
        })),
        walletCash: 0,
      });

    const results = await Promise.all([...concurrentResponses, overlappingBackup]);
    for (const r of results) {
      expect(r.status).toBe(200);
      expect(r.body.success).toBe(true);
    }

    // Both Sender and Recipient restore from server and must see exact same 3 CONFIRMED + 3 REJECTED (0 PENDING_APPROVAL!)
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

    for (let i = 0; i < createdTxIds.length; i++) {
      const expectedStatus = i < 3 ? 'CONFIRMED' : 'REJECTED';
      const sTx = (senderAfter.body.transactions || []).find(
        (t: any) => t.id === createdTxIds[i] || t.originalTxId === createdTxIds[i]
      );
      const rTx = (recipientAfter.body.transactions || []).find(
        (t: any) => t.id === createdTxIds[i] || t.originalTxId === createdTxIds[i]
      );
      expect(sTx).toBeDefined();
      expect(rTx).toBeDefined();
      expect(sTx.status).toBe(expectedStatus);
      expect(rTx.status).toBe(expectedStatus);
    }

    expect(recipientAfter.body.walletCash).toBe(440);
    expect(senderAfter.body.walletCash).toBe(60);
  });

  it('2. Concurrent sender CANCEL vs recipient CONFIRM on undated debt resolves deterministically with zero split-brain', async () => {
    const sender = await quickAuthedUser('csnd');
    const recipient = await quickAuthedUser('crcv');
    await linkMutualFriends(sender, recipient);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${recipient.token}`)
      .set('x-fairshare-test', 'true')
      .send({
        userId: recipient.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 300,
        hasManualBaseCash: true,
      });

    const txId = `tx_race_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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

    const [cancelRes, confirmRes] = await Promise.all([
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: sender.username,
          senderUsername: sender.username,
          actionType: 'CANCEL',
          transactionId: txId,
          amount: 50,
          currency: 'USD',
        }),
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${recipient.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: recipient.username,
          senderUsername: sender.username,
          actionType: 'CONFIRM',
          transactionId: txId,
          amount: 50,
          currency: 'USD',
        }),
    ]);

    const statuses = [cancelRes.status, confirmRes.status].sort();
    expect(statuses).toEqual([200, 409]);

    const [sFinal, rFinal] = await Promise.all([
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, accountId: 'acc_current', mode: 'ONLINE' }),
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${recipient.token}`)
        .send({ userId: recipient.id, accountId: 'acc_current', mode: 'ONLINE' }),
    ]);

    const sTx = (sFinal.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    const rTx = (rFinal.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(sTx.status).toBe(rTx.status);
    expect(['CONFIRMED', 'REJECTED']).toContain(sTx.status);
  });

  it('3. Backup sameModeKeys merge prefers CONFIRMED/REJECTED over stale PENDING_APPROVAL alias copies', async () => {
    const sender = await quickAuthedUser('bksn');
    const recipient = await quickAuthedUser('bkrc');
    await linkMutualFriends(sender, recipient);

    const txId = `tx_alias_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const staleDateIso = new Date(Date.now() - 10000).toISOString();
    const staleTx = {
      id: txId,
      contactId: `c-online-friend-${recipient.id}`,
      contactName: `@${recipient.username}`,
      senderUsername: sender.username,
      targetUsername: recipient.username,
      signedAmount: 30,
      originalAmount: 30,
      originalCurrency: 'USD',
      flowType: 'THEY_GAVE_YOU',
      date: staleDateIso,
      updatedAt: staleDateIso,
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const crRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUsername: sender.username,
        senderUserId: sender.id,
        senderName: sender.name,
        targetUsername: recipient.username,
        targetUserId: recipient.id,
        transaction: staleTx,
      });
    expect(crRes.status).toBe(200);

    // Ensure both primary alias ledger keys exist in memoryLedgers
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: sender.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [staleTx],
        walletCash: 0,
      });
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [staleTx],
        walletCash: 0,
      });

    // Simulate divergent alias copies: primary `${sender.id}_${sender.id}_ONLINE` has stale PENDING_APPROVAL
    // while `${sender.id}_acc_current_ONLINE` has finalized CONFIRMED
    const ledgers = getLedgers();
    const keySelf = `${sender.id}_${sender.id}_ONLINE`;
    const keyAccCurr = `${sender.id}_acc_current_ONLINE`;
    expect(ledgers[keySelf]).toBeDefined();
    expect(ledgers[keyAccCurr]).toBeDefined();
    ledgers[keySelf].transactions = [{ ...staleTx, status: 'PENDING_APPROVAL', isImmutable: false, updatedAt: staleDateIso }];
    ledgers[keyAccCurr].transactions = [
      {
        ...staleTx,
        status: 'CONFIRMED',
        isImmutable: true,
        confirmedBy: recipient.username,
        updatedAt: new Date().toISOString(),
      },
    ];

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: sender.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [staleTx],
        walletCash: 0,
      });

    expect(backupRes.status).toBe(200);
    const restoreAfterBackup = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({
        userId: sender.id,
        accountId: sender.id,
        mode: 'ONLINE',
      });
    expect(restoreAfterBackup.status).toBe(200);
    const savedTx = (restoreAfterBackup.body.transactions || []).find((t: any) => t.id === txId);
    expect(savedTx).toBeDefined();
    expect(savedTx.status).toBe('CONFIRMED');
  });

  it('4. Surgical rollback reverts ONLY the failed transaction & its wallet delta without reverting confirmed/rejected siblings', () => {
    const mkTx = (id: string, status: Transaction['status'], signedAmount = 25): Transaction => ({
      id,
      contactId: 'c-friend-1',
      contactName: '@friend',
      senderUsername: 'sender',
      targetUsername: 'me',
      signedAmount,
      originalAmount: Math.abs(signedAmount),
      originalCurrency: 'USD',
      flowType: signedAmount >= 0 ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM',
      date: '2026-01-01T00:00:00.000Z',
      status,
      mode: 'ONLINE',
    });

    const contacts: Contact[] = [
      {
        id: 'c-friend-1',
        name: '@friend',
        username: 'friend',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        isOnline: true,
        isFriend: true,
        mode: 'ONLINE',
      },
    ];

    const tx1Confirmed = mkTx('tx-1', 'CONFIRMED', -25);
    const tx2Rejected = mkTx('tx-2', 'REJECTED', -25);
    const tx3OptimisticallyConfirmed = mkTx('tx-3', 'CONFIRMED', -25);
    const tx3OriginalPending = mkTx('tx-3', 'PENDING_APPROVAL', -25);
    const tx4Confirmed = mkTx('tx-4', 'CONFIRMED', -25);

    const rolled = applySurgicalVerificationRollback({
      currentTxs: [tx1Confirmed, tx2Rejected, tx3OptimisticallyConfirmed, tx4Confirmed],
      txAliases: new Set(['tx-3', 'tx_mirror_tx-3']),
      prevTargetTx: tx3OriginalPending,
      prevAffectedDebts: new Map(),
      currentContacts: contacts,
      currentCash: 425, // 500 - 25 (tx1) - 25 (tx3) - 25 (tx4)
      walletCashDeltaApplied: -25, // tx3's optimistic deduction
      walletCurrency: 'USD',
      ownerUsername: 'me',
    });

    expect(rolled.transactions.find((t) => t.id === 'tx-1')?.status).toBe('CONFIRMED');
    expect(rolled.transactions.find((t) => t.id === 'tx-2')?.status).toBe('REJECTED');
    expect(rolled.transactions.find((t) => t.id === 'tx-3')?.status).toBe('PENDING_APPROVAL');
    expect(rolled.transactions.find((t) => t.id === 'tx-4')?.status).toBe('CONFIRMED');
    expect(rolled.walletCash).toBe(450); // Only tx3's -25 was reversed!
  });

  it('5. Bilateral status authority prevents recipient desync and apiService sanitizes raw development/lock errors', async () => {
    expect(
      shouldBilateralTxKeepLocalFinalStatus({
        isBilateralServerTx: true,
        stFinal: false,
        localFinal: true,
        isActivelyVerifyingInFlight: false,
      })
    ).toBe(false);

    expect(
      shouldBilateralTxKeepLocalFinalStatus({
        isBilateralServerTx: true,
        stFinal: false,
        localFinal: true,
        isActivelyVerifyingInFlight: true,
      })
    ).toBe(true);

    expect(
      getSafeServerErrorMessage(
        Object.assign(new Error('Distributed lock acquisition timeout for key: abc'), {
          safeClientMessage: 'الخادم مشغول حالياً بمعالجة عمليات متزامنة، يرجى المحاولة بعد لحظات',
        }),
        'خطأ في معالجة الرد',
        503
      )
    ).toBe('الخادم مشغول حالياً بمعالجة عمليات متزامنة، يرجى المحاولة بعد لحظات');

    expect(
      translateServerMessage('This endpoint is only enabled in development mode', 'ar')
    ).toBe('حدث خطأ مؤقت في السيرفر، يرجى المحاولة مجدداً');

    const origFetch = (global as any).fetch;
    let callCount = 0;
    (global as any).fetch = async () => {
      callCount += 1;
      if (callCount === 1) {
        return {
          ok: false,
          status: 503,
          json: async () => ({ success: false, retryable: true, error: 'Distributed lock timeout' }),
        };
      }
      return {
        ok: false,
        status: 500,
        json: async () => ({ success: false, error: 'development runtime internal error' }),
      };
    };

    try {
      const res = await apiService.respondOnlineTransaction({
        responderUsername: 'alice',
        senderUsername: 'bob',
        actionType: 'CONFIRM',
        transactionId: 'tx_test_1',
      });
      expect(callCount).toBe(2); // Retried once on 503 retryable
      expect(res.success).toBe(false);
      expect(String(res.error || '').toLowerCase()).not.toContain('development');
      expect(String(res.error || '').toLowerCase()).not.toContain('distributed lock');
    } finally {
      (global as any).fetch = origFetch;
    }
  });

  it('6. mergeRemoteLedgerEntry preserves CONFIRMED/REJECTED even when stale PENDING_APPROVAL copy carries a newer updatedAt', () => {
    const olderFinalTime = '2026-12-10T10:00:00.000Z';
    const newerPendingTime = '2026-12-10T10:00:05.000Z';
    const finalizedTx = {
      id: 'tx_merge_final_1',
      signedAmount: 50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'THEY_GAVE_YOU',
      status: 'CONFIRMED',
      isImmutable: true,
      date: olderFinalTime,
      updatedAt: olderFinalTime,
    };
    const staleNewerPendingTx = {
      id: 'tx_merge_final_1',
      signedAmount: 50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'THEY_GAVE_YOU',
      status: 'PENDING_APPROVAL',
      isImmutable: false,
      date: olderFinalTime,
      updatedAt: newerPendingTime,
    };

    const mergedA = mergeRemoteLedgerEntry(
      'u1_u1_ONLINE',
      {
        userId: 'u1',
        contacts: [],
        transactions: [finalizedTx],
        walletCash: 50,
        currency: 'USD',
        updatedAt: olderFinalTime,
      },
      {
        userId: 'u1',
        contacts: [],
        transactions: [staleNewerPendingTx],
        walletCash: 0,
        currency: 'USD',
        updatedAt: newerPendingTime,
      }
    );
    expect(mergedA.transactions.find((t: any) => t.id === 'tx_merge_final_1')?.status).toBe('CONFIRMED');

    const mergedB = mergeRemoteLedgerEntry(
      'u1_u1_ONLINE',
      {
        userId: 'u1',
        contacts: [],
        transactions: [staleNewerPendingTx],
        walletCash: 0,
        currency: 'USD',
        updatedAt: newerPendingTime,
      },
      {
        userId: 'u1',
        contacts: [],
        transactions: [finalizedTx],
        walletCash: 50,
        currency: 'USD',
        updatedAt: olderFinalTime,
      }
    );
    expect(mergedB.transactions.find((t: any) => t.id === 'tx_merge_final_1')?.status).toBe('CONFIRMED');
  });

  it('7. Double pending CANCEL + split-brain CANCELLED/canceledBy copy strictly blocks CONFIRM with 409 and keeps netBalanceUSD=0', async () => {
    const sender = await quickAuthedUser('dcns');
    const recipient = await quickAuthedUser('dcnr');
    await linkMutualFriends(sender, recipient);

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('x-fairshare-test', 'true')
      .send({
        userId: sender.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        walletCash: 500,
        hasManualBaseCash: true,
      });

    const txId1 = `tx_dbl_can_1_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const txId2 = `tx_dbl_can_2_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;

    for (const id of [txId1, txId2]) {
      const cr = await request(app)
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
            id,
            contactId: `c-online-friend-${recipient.id}`,
            contactName: `@${recipient.username}`,
            senderUsername: sender.username,
            targetUsername: recipient.username,
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(cr.status).toBe(200);
    }

    // Cancel both concurrently with targetUsername hint
    const [can1, can2] = await Promise.all([
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: sender.username,
          senderUsername: sender.username,
          targetUsername: recipient.username,
          actionType: 'CANCEL',
          transactionId: txId1,
          amount: 40,
          currency: 'USD',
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
          transactionId: txId2,
          amount: 40,
          currency: 'USD',
        }),
    ]);
    expect(can1.status).toBe(200);
    expect(can2.status).toBe(200);

    // Simulate a legacy/split-brain scenario on txId2: counterparty ledger still has PENDING_APPROVAL
    // while sender copy has status='CANCELLED' or canceledBy=sender.username
    const ledgers = getLedgers();
    const senderLedgerKey = Object.keys(ledgers).find(
      (k) => k.endsWith('_ONLINE') && !k.endsWith('_accounts_list') && k.includes(sender.id)
    )!;
    const recipLedgerKey = Object.keys(ledgers).find(
      (k) => k.endsWith('_ONLINE') && !k.endsWith('_accounts_list') && k.includes(recipient.id)
    )!;
    const senderCopy2 = ledgers[senderLedgerKey].transactions.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
    const recipCopy2 = ledgers[recipLedgerKey].transactions.find((t: any) => t.id === txId2 || t.originalTxId === txId2);
    expect(senderCopy2).toBeDefined();
    expect(recipCopy2).toBeDefined();
    senderCopy2.status = 'CANCELLED';
    senderCopy2.canceledBy = sender.username;
    recipCopy2.status = 'PENDING_APPROVAL';
    delete recipCopy2.canceledBy;
    delete recipCopy2.rejectedBy;

    // Recipient tries to CONFIRM both tx1 and split-brain tx2 -> BOTH MUST be rejected with 409!
    const [conf1, conf2] = await Promise.all([
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${recipient.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: recipient.username,
          senderUsername: sender.username,
          actionType: 'CONFIRM',
          transactionId: txId1,
          amount: 40,
          currency: 'USD',
        }),
      request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${recipient.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: recipient.username,
          senderUsername: sender.username,
          actionType: 'CONFIRM',
          transactionId: txId2,
          amount: 40,
          currency: 'USD',
        }),
    ]);
    expect(conf1.status).toBe(409);
    expect(conf1.body.conflict).toBe(true);
    expect(conf2.status).toBe(409);
    expect(conf2.body.conflict).toBe(true);

    const [sRestored, rRestored] = await Promise.all([
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, accountId: 'acc_current', mode: 'ONLINE' }),
      request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${recipient.token}`)
        .send({ userId: recipient.id, accountId: 'acc_current', mode: 'ONLINE' }),
    ]);

    expect(sRestored.body.walletCash).toBe(500);
    const sContact = (sRestored.body.contacts || []).find((c: any) => c.username === recipient.username);
    const rContact = (rRestored.body.contacts || []).find((c: any) => c.username === sender.username);
    expect(sContact?.netBalanceUSD || 0).toBe(0);
    expect(rContact?.netBalanceUSD || 0).toBe(0);
  });

  it('8. mergeRemoteLedgerEntry strips contradictory canceledBy/rejectedBy on CONFIRMED and confirmedBy on REJECTED/CANCELLED', () => {
    const nowIso = '2026-12-11T10:00:00.000Z';
    const pollutedConfirmed: any = {
      id: 'tx_polluted_conf_1',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      status: 'CONFIRMED',
      isImmutable: true,
      confirmedBy: 'bob',
      canceledBy: 'alice',
      rejectedBy: 'alice',
      rejectionReason: 'ملغاة بواسطة صاحب المعاملة',
      date: nowIso,
      updatedAt: nowIso,
    };
    const pollutedRejected: any = {
      id: 'tx_polluted_rej_1',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      status: 'REJECTED',
      isImmutable: false,
      confirmedBy: 'bob',
      canceledBy: 'alice',
      rejectedBy: 'alice',
      date: nowIso,
      updatedAt: nowIso,
    };

    const merged = mergeRemoteLedgerEntry(
      'u1_u1_ONLINE',
      {
        userId: 'u1',
        contacts: [],
        transactions: [pollutedConfirmed, pollutedRejected],
        walletCash: 100,
        currency: 'USD',
        updatedAt: nowIso,
      },
      undefined
    );

    const conf = merged.transactions.find((t: any) => t.id === 'tx_polluted_conf_1');
    const rej = merged.transactions.find((t: any) => t.id === 'tx_polluted_rej_1');
    expect(conf?.status).toBe('CONFIRMED');
    expect(conf?.canceledBy).toBeUndefined();
    expect(conf?.rejectedBy).toBeUndefined();
    expect(conf?.rejectionReason).toBeUndefined();
    expect(conf?.confirmedBy).toBe('bob');

    expect(rej?.status).toBe('REJECTED');
    expect(rej?.confirmedBy).toBeUndefined();
    expect(rej?.canceledBy).toBe('alice');
  });
});

