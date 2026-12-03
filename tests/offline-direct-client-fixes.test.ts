import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge.ts';
import { canArchiveContact } from '../src/utils/debtMatching.ts';
import {
  resolveMountRestoreWalletCash,
  canDeleteOfflineLocalContactSafely,
  executeOptimisticMutationWithRollback,
  resolveAuthoritativeDirectCash,
  executeSequentialDirectTxDeletes,
} from '../src/utils/optimisticSync.ts';
import { Transaction, Contact } from '../src/types/index.ts';

let sharedServer: any = null;
const apiReq = () => request(sharedServer || app);

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const origLs = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  return {
    restore: () => {
      (globalThis as any).localStorage = origLs;
      clearVaultCacheForTest();
    },
  };
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-ClientFixes'): Promise<string> {
  const ch = await apiReq().get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await apiReq()
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createVerifiedUser(prefix: string, seed: number, initialCash = 1_000) {
  const username = `${prefix}_${seed}`.toLowerCase();
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-ClientFixes')
    .send({ name: `User ${username}`, username, email, password, botToken });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await apiReq()
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
  if (otpReq.body?.code) {
    const ver = await apiReq()
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ email, userId: user.id, otp: otpReq.body.code });
    expect(ver.status).toBe(200);
  }

  const seedRes = await apiReq()
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, walletCash: initialCash, currency: 'USD', walletCurrency: 'USD' });
  expect(seedRes.status).toBe(200);

  return { user, token, email, password, username, initialCash };
}

describe('Client & Server Regression Fixes for Direct Cashflow, Dated Reload, Contact Delete, and Quick Settle', () => {
  const baseSeed = Date.now() % 1_000_000;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      sharedServer = app.listen(0, () => resolve());
    });
  });

  afterAll(async () => {
    if (sharedServer) {
      await new Promise<void>((resolve) => sharedServer.close(() => resolve()));
      sharedServer = null;
    }
  });

  it('1. edit-direct returns authoritative walletCash on INCOME & EXPENSE edits with zero restore oscillation', async () => {
    const u = await createVerifiedUser('cf_edit', baseSeed + 1, 1_000);
    txWriteRateLimitStore.delete(`txw:sub:${u.user.id.toLowerCase()}`);

    const incId = `tx-inc-edit-${baseSeed}`;
    const expId = `tx-exp-edit-${baseSeed}`;

    const cInc = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: incId,
          contactId: 'c-cashflow',
          contactName: 'عائد مباشر',
          signedAmount: 10,
          originalAmount: 10,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isDirectCashflow: true,
          category: 'Salary & Bonus',
          date: new Date().toISOString(),
        },
      });
    expect(cInc.status).toBe(200);
    expect(cInc.body.walletCash).toBe(1_010);

    const cExp = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: expId,
          contactId: 'c-cashflow',
          contactName: 'مصروف مباشر',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'Groceries',
          date: new Date().toISOString(),
        },
      });
    expect(cExp.status).toBe(200);
    expect(cExp.body.walletCash).toBe(1_000);

    // Edit INCOME 10 -> 14 -> 12: server anti-mint guard keeps walletCash capped at 1000 and returns walletCash
    const eInc1 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: incId,
        updates: { originalAmount: 14, note: 'تعديل 1' },
      });
    expect(eInc1.status).toBe(200);
    expect(eInc1.body.walletCash).toBe(1_000);

    const eInc2 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: incId,
        updates: { originalAmount: 12, note: 'تعديل 2' },
      });
    expect(eInc2.status).toBe(200);
    expect(eInc2.body.walletCash).toBe(1_000);

    // Edit EXPENSE 10 -> 14 -> 12: net delta -2
    const eExp1 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: expId,
        updates: { originalAmount: 14, note: 'تعديل مصروف 1' },
      });
    expect(eExp1.status).toBe(200);
    expect(eExp1.body.walletCash).toBe(996);

    const eExp2 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: expId,
        updates: { originalAmount: 12, note: 'تعديل مصروف 2' },
      });
    expect(eExp2.status).toBe(200);
    expect(eExp2.body.walletCash).toBe(998);

    const rest1 = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    const rest2 = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    expect(rest1.body.walletCash).toBe(998);
    expect(rest2.body.walletCash).toBe(998);
  });

  it('2. Dated direct cashflows do not inflate/deflate pre-sync mount walletCash or server walletCash on sync', async () => {
    const ls = installMemoryLocalStorage();
    try {
      const u = await createVerifiedUser('cf_dated', baseSeed + 2, 500);
      const dueIso = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const nowIso = new Date().toISOString();

      const datedDirectExp: Transaction = {
        id: `tx-dated-exp-${baseSeed}`,
        contactId: 'c-cashflow',
        contactName: 'مصروف مباشر بأجل',
        signedAmount: -120,
        originalAmount: 120,
        originalCurrency: 'USD',
        category: 'Bills',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: false,
        dueDate: dueIso,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: 120,
        date: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        offlinePendingSync: true,
      };
      const undatedDirectInc: Transaction = {
        id: `tx-undated-inc-${baseSeed}`,
        contactId: 'c-cashflow',
        contactName: 'عائد فوري',
        signedAmount: 40,
        originalAmount: 40,
        originalCurrency: 'USD',
        category: 'Salary & Bonus',
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: false,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: true,
        date: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        offlinePendingSync: true,
      };

      storageService.enqueueOfflineDirectOp({
        opId: datedDirectExp.id,
        userId: u.user.id,
        accountId: u.user.id,
        createdAt: nowIso,
        transaction: datedDirectExp,
      });
      storageService.enqueueOfflineDirectOp({
        opId: undatedDirectInc.id,
        userId: u.user.id,
        accountId: u.user.id,
        createdAt: nowIso,
        transaction: undatedDirectInc,
      });

      const outbox = storageService.getOfflineDirectOutbox(u.user.id);
      expect(outbox).toHaveLength(2);

      // Call real App.tsx mount restore delta calculator and verify dated direct cashflow is excluded
      const preSyncExpectedCash = resolveMountRestoreWalletCash(
        500,
        outbox.map((o) => o.transaction),
        'USD'
      );
      expect(preSyncExpectedCash).toBe(540); // dated EXPENSE (-120) must NOT be deducted

      // Sync batch online and assert exact parity with server walletCash
      const syncRes = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: u.user.id,
          accountId: u.user.id,
          username: u.username,
          mode: 'ONLINE',
          items: outbox.map((q) => ({ opId: q.opId, accountId: q.accountId, transaction: q.transaction })),
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.appliedCount).toBe(2);
      expect(syncRes.body.primaryWalletCash).toBe(540);
    } finally {
      ls.restore();
    }
  });

  it('3. Deleting a contact after sequential delete-direct reverses direct cashflow walletCash cleanly on server', async () => {
    const u = await createVerifiedUser('cf_cdel', baseSeed + 3, 1_000);
    txWriteRateLimitStore.delete(`txw:sub:${u.user.id.toLowerCase()}`);

    const contactId = `c-online-local-del-${baseSeed}`;
    const incTxId = `tx-cdel-inc-${baseSeed}`;
    const expTxId = `tx-cdel-exp-${baseSeed}`;

    const contactObj = {
      id: contactId,
      name: `مورد_حذف_${baseSeed}`,
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
    };

    const r1 = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        localContact: contactObj,
        transaction: {
          id: incTxId,
          contactId,
          contactName: contactObj.name,
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isDirectCashflow: true,
          category: 'Sales',
          date: new Date().toISOString(),
        },
      });
    expect(r1.status).toBe(200);
    expect(r1.body.walletCash).toBe(1_050);

    const r2 = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: expTxId,
          contactId,
          contactName: contactObj.name,
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'Transport',
          date: new Date().toISOString(),
        },
      });
    expect(r2.status).toBe(200);
    expect(r2.body.walletCash).toBe(1_030);

    // Sequential delete-direct BEFORE /api/sync/backup (matching fixed handleDeleteContact)
    const d1 = await apiReq()
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE', transactionId: incTxId });
    expect(d1.status).toBe(200);
    expect(d1.body.walletCash).toBe(980);

    const d2 = await apiReq()
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE', transactionId: expTxId });
    expect(d2.status).toBe(200);
    expect(d2.body.walletCash).toBe(1_000);

    const bRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        username: u.username,
        mode: 'ONLINE',
        walletCash: d2.body.walletCash,
        contacts: [],
        transactions: [],
        deletedTransactionIds: [incTxId, expTxId],
        deletedContactIds: [contactId],
      });
    expect(bRes.status).toBe(200);

    const rest = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    expect(rest.status).toBe(200);
    expect(rest.body.walletCash).toBe(1_000);
    expect(rest.body.contacts).toHaveLength(0);
    expect(rest.body.transactions).toHaveLength(0);
  });

  it('4. Client optimistic sync helpers enforce authoritative walletCash, networkError rollback, forced logout, and sequential direct deletes', async () => {
    // Fix 1: editDirect adopts authoritative server walletCash & rolls back on rejection/networkError
    const adopted = resolveAuthoritativeDirectCash(1000, 1014);
    expect(adopted.serverCash).toBe(1000);
    expect(adopted.differsFromOptimistic).toBe(true);

    let editCommittedCash: number | undefined;
    let editRolledBack = false;
    let editForcedLogout = false;
    const commitOutcome = await executeOptimisticMutationWithRollback({
      mutate: async () => ({ success: true, walletCash: 998 }),
      onForceLogout: () => { editForcedLogout = true; },
      onRollback: () => { editRolledBack = true; },
      onCommit: (cash) => { editCommittedCash = cash; },
    });
    expect(commitOutcome.kind).toBe('COMMIT');
    expect(editCommittedCash).toBe(998);
    expect(editRolledBack).toBe(false);
    expect(editForcedLogout).toBe(false);

    // Fix 4: networkError MUST NOT bypass rollback (settleDirect / quickSettle)
    let settleRollbackErr: string | undefined;
    let settleRollbackCount = 0;
    const netErrOutcome = await executeOptimisticMutationWithRollback({
      mutate: async () => ({ success: false, networkError: true, error: 'Network error during settle' }),
      onForceLogout: () => { throw new Error('Should not force logout on networkError'); },
      onRollback: (err) => {
        settleRollbackCount += 1;
        settleRollbackErr = err;
      },
      onCommit: () => { throw new Error('Should not commit on networkError'); },
    });
    expect(netErrOutcome.kind).toBe('ROLLBACK');
    expect(settleRollbackCount).toBe(1);
    expect(settleRollbackErr).toBe('Network error during settle');

    // Rejected promise also triggers rollback cleanly
    let rejectRollbackCount = 0;
    const throwOutcome = await executeOptimisticMutationWithRollback({
      mutate: async () => { throw new Error('socket hangup'); },
      onForceLogout: () => {},
      onRollback: () => { rejectRollbackCount += 1; },
      onCommit: () => {},
    });
    expect(throwOutcome.kind).toBe('ROLLBACK');
    expect(rejectRollbackCount).toBe(1);

    // Revoked session triggers forced logout without rollback/commit
    let logoutMsg: string | undefined;
    const revokeOutcome = await executeOptimisticMutationWithRollback({
      mutate: async () => ({ success: false, sessionRevoked: true, error: 'Session revoked' }),
      onForceLogout: (err) => { logoutMsg = err; },
      onRollback: () => { throw new Error('Should not rollback on sessionRevoked'); },
      onCommit: () => { throw new Error('Should not commit on sessionRevoked'); },
    });
    expect(revokeOutcome.kind).toBe('FORCE_LOGOUT');
    expect(logoutMsg).toBe('Session revoked');

    // Fix 3: sequential direct-tx delete runs sequentially and rolls back remaining txs cleanly on mid-loop failure
    const dtx1: Transaction = {
      id: 'tx-seq-1',
      contactName: 'Vendor',
      signedAmount: 50,
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'General',
      date: new Date().toISOString(),
      mode: 'ONLINE',
      isDirectCashflow: true,
    };
    const dtx2: Transaction = {
      ...dtx1,
      id: 'tx-seq-2',
      originalTxId: 'tx-orig-2',
      signedAmount: -20,
      originalAmount: 20,
    };

    const deletedOrder: string[] = [];
    let rolledBackSucceeded: Set<string> | undefined;
    let rolledBackCash: number | undefined;
    let rolledBackMsg: string | undefined;
    const seqResult = await executeSequentialDirectTxDeletes({
      directTxs: [dtx1, dtx2],
      deleteTx: async (tx) => {
        deletedOrder.push(tx.id);
        if (tx.id === 'tx-seq-1') return { success: true, walletCash: 950 };
        return { success: false, networkError: true, error: '2nd delete failed' };
      },
      onForceLogout: () => { throw new Error('Unexpected force logout'); },
      onRollback: (err, succeededIds, latestCash) => {
        rolledBackMsg = err;
        rolledBackSucceeded = succeededIds;
        rolledBackCash = latestCash;
      },
      onComplete: () => { throw new Error('Should not complete on failed 2nd delete'); },
    });
    expect(seqResult).toBe('ROLLBACK');
    expect(deletedOrder).toEqual(['tx-seq-1', 'tx-seq-2']);
    expect(rolledBackMsg).toBe('2nd delete failed');
    expect(Array.from(rolledBackSucceeded || [])).toEqual(['tx-seq-1']);
    expect(rolledBackCash).toBe(950);
  });

  it('5. mergeServerAndLocalContacts clears offlinePendingSync, canArchiveContact blocks opposing zero-net debts, and App.tsx supports safe offline local contact deletion & lazy prefetch', async () => {
    const serverContact: Contact = {
      id: 'c-online-local-synced-1',
      name: 'Synced Peer',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
    };
    const localSyncedCopy: Contact = { ...serverContact, offlinePendingSync: true };
    const localUnsyncedCopy: Contact = {
      id: 'c-online-local-unsynced-2',
      name: 'Offline Peer',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      offlinePendingSync: true,
      createdAt: new Date().toISOString(),
    };

    const merged = mergeServerAndLocalContacts({
      serverContacts: [serverContact],
      localContacts: [localSyncedCopy, localUnsyncedCopy],
      deletedKeys: [],
      unfriendedPeers: [],
      archivedKeys: [],
      hasServerData: true,
    });

    const syncedMerged = merged.contacts.find((c) => c.id === serverContact.id);
    const unsyncedMerged = merged.contacts.find((c) => c.id === localUnsyncedCopy.id);
    expect(syncedMerged?.offlinePendingSync).toBe(false);
    expect(unsyncedMerged?.offlinePendingSync).toBe(true);

    // Opposing unsettled debts totaling 0.00 net MUST still block archiving/deleting
    const nowIso = new Date().toISOString();
    const opposingTxs: Transaction[] = [
      {
        id: 'tx-opp-1',
        contactId: serverContact.id,
        contactName: serverContact.name,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: 50,
        date: nowIso,
      },
      {
        id: 'tx-opp-2',
        contactId: serverContact.id,
        contactName: serverContact.name,
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'THEY_GAVE_YOU',
        isDirectDebt: true,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: 50,
        date: nowIso,
      },
    ];
    expect(canArchiveContact(serverContact, opposingTxs).allowed).toBe(false);

    // Offline local contact deletion guard: allows offline-only queued local contacts, blocks synced/friend contacts
    const queuedTx: Transaction = {
      id: 'tx-offline-local-1',
      contactId: localUnsyncedCopy.id,
      contactName: localUnsyncedCopy.name,
      signedAmount: -25,
      originalAmount: 25,
      originalCurrency: 'USD',
      category: 'General',
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      mode: 'ONLINE',
      date: nowIso,
    };
    const allowedOfflineDel = canDeleteOfflineLocalContactSafely({
      isOfflineMode: true,
      targetContact: localUnsyncedCopy,
      currentTxs: [queuedTx],
      authUserId: 'usr_offline_1',
      isTxQueuedOffline: (_uid, tid) => tid === queuedTx.id,
    });
    expect(allowedOfflineDel.canDeleteOfflineLocalContact).toBe(true);
    expect(allowedOfflineDel.mustRequireNetwork).toBe(false);

    // Once transaction is no longer queued offline (already synced), offline deletion must require network
    const blockedSyncedOfflineDel = canDeleteOfflineLocalContactSafely({
      isOfflineMode: true,
      targetContact: localUnsyncedCopy,
      currentTxs: [queuedTx],
      authUserId: 'usr_offline_1',
      isTxQueuedOffline: () => false,
    });
    expect(blockedSyncedOfflineDel.canDeleteOfflineLocalContact).toBe(false);
    expect(blockedSyncedOfflineDel.mustRequireNetwork).toBe(true);

    // Verified friend contact can never bypass offline network guard
    const friendContact: Contact = {
      ...localUnsyncedCopy,
      id: 'c-online-friend-1',
      isFriend: true,
      isOnlineLocal: false,
      username: 'verified_peer',
    };
    const blockedFriendDel = canDeleteOfflineLocalContactSafely({
      isOfflineMode: true,
      targetContact: friendContact,
      currentTxs: [],
      authUserId: 'usr_offline_1',
      isTxQueuedOffline: () => true,
    });
    expect(blockedFriendDel.canDeleteOfflineLocalContact).toBe(false);
    expect(blockedFriendDel.mustRequireNetwork).toBe(true);

    // Verify lazy-loaded route/modal components resolve cleanly
    const [quickMod, unifiedMod, archiveMod] = await Promise.all([
      import('../src/components/QuickInputModal'),
      import('../src/components/UnifiedExpensesAndGroups'),
      import('../src/components/ArchiveView'),
    ]);
    expect(quickMod.QuickInputModal).toBeDefined();
    expect(unifiedMod.UnifiedExpensesAndGroups).toBeDefined();
    expect(archiveMod.ArchiveView).toBeDefined();
  });
});
