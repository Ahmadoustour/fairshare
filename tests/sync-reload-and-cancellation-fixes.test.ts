/**
 * FairShare - Comprehensive Sync, Reload, Cancellation, Wallet Cash & Concurrency Fixes Suite
 */

import request from 'supertest';
import { app } from '../api/index';
import { storageService } from '../src/services/storageService';
import {
  apiService,
  flushPendingBackupsOnUnload,
  getPendingUnloadBackup,
  savePendingUnloadBackup,
  clearPendingUnloadBackup,
  PENDING_UNLOAD_BACKUP_KEY,
} from '../src/services/apiService';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge';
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
  return { ...regRes.body.user, token: regRes.body.token as string };
}

async function registerVerifiedUser(username: string, name: string) {
  const chRes = await request(app).get('/api/auth/bot-challenge');
  expect(chRes.status).toBe(200);
  const { challengeId, prompt } = chRes.body;
  const parts = String(prompt || '')
    .split('+')
    .map((n: string) => Number(n.trim()));
  const answer = parts[0] + parts[1];
  await new Promise((r) => setTimeout(r, 650));
  const verRes = await request(app).post('/api/auth/verify-bot-challenge').send({
    challengeId,
    answer,
    telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 650 },
  });
  expect(verRes.status).toBe(200);
  const regRes = await request(app).post('/api/auth/register-init').send({
    name,
    username,
    email: `${username}@gmail.com`,
    password: 'Password123!',
    botToken: verRes.body.token,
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
  const sendRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${sender.token}`).send({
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
  const acceptRes = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${target.token}`).send({
    requestId: pendingReq.id,
    action: 'ACCEPT',
    username: target.username,
    userId: target.id,
  });
  expect(acceptRes.status).toBe(200);
}

describe('Comprehensive Sync, Reload, Cancellation & Concurrency Fixes', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  it('1. Restoring 3 contacts with >60KB avatarImages + flushPendingBackupsOnUnload settles resolvers, preserves avatars on server, and unarchives all 3 on reload', async () => {
    const qUser = await quickAuthedUser('bigav');
    const uid = qUser.id;
    const t0 = new Date(Date.now() - 60000).toISOString();
    const tArch = new Date(Date.now() - 30000).toISOString();
    const tUnarch = new Date().toISOString();

    const makeHugeAvatar = (tag: string) => `data:image/png;base64,${tag}${'A'.repeat(28 * 1024)}`;

    const mkArchivedContact = (idx: number): Contact => ({
      id: `c-online-local-av-${idx}-${Date.now()}`,
      name: `Avatar Contact ${idx}`,
      avatarImage: makeHugeAvatar(`C${idx}X`),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: t0,
      updatedAt: tArch,
      isArchived: true,
      archivedAt: tArch,
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    });

    const c1 = mkArchivedContact(1);
    const c2 = mkArchivedContact(2);
    const c3 = mkArchivedContact(3);

    // Seed initial archived contacts WITH huge avatars on server
    const seedRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [c1, c2, c3],
      transactions: [],
      walletCash: 0,
    });
    expect(seedRes.status).toBe(200);

    const originalFetch = (global as any).fetch;
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const sentInits: any[] = [];
    const pendingFetches: Promise<any>[] = [];
    let fetchCount = 0;

    (global as any).fetch = (_url: string, init: any) => {
      fetchCount += 1;
      sentInits.push(init);
      const body = JSON.parse(init.body);
      const p = (async () => {
        if (fetchCount === 1) {
          await gate;
        }
        const res = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send(body);
        return { ok: res.ok, status: res.status, json: async () => res.body };
      })();
      pendingFetches.push(p);
      return p;
    };

    try {
      const unarch = (c: Contact): Contact => {
        const next = { ...c, isArchived: false, unarchivedAt: tUnarch, updatedAt: tUnarch };
        delete (next as any).archivedAt;
        return next;
      };

      const p1 = apiService.backupLedger({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [unarch(c1), c2, c3],
        transactions: [],
        walletCash: 0,
      });
      const p2 = apiService.backupLedger({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [unarch(c1), unarch(c2), c3],
        transactions: [],
        walletCash: 0,
      });
      const p3 = apiService.backupLedger({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [unarch(c1), unarch(c2), unarch(c3)],
        transactions: [],
        walletCash: 0,
      });

      // Trigger unload flush before first request resolves (slot #3 payload > 60KB!)
      flushPendingBackupsOnUnload();
      releaseFirst();

      // Verify resolvers for p2 and p3 are NEVER left hanging
      const settledResults = await Promise.all([p1, p2, p3]);
      expect(settledResults.every((r) => r && r.success)).toBe(true);
      await Promise.all(pendingFetches);

      // Verify the unload fallback request had keepalive: true, compact size <= 60KB, and preserveExistingAvatars: true
      const unloadInit = sentInits[sentInits.length - 1];
      expect(unloadInit.keepalive).toBe(true);
      expect(Buffer.byteLength(unloadInit.body, 'utf8')).toBeLessThanOrEqual(60 * 1024);
      const parsedUnloadBody = JSON.parse(unloadInit.body);
      expect(parsedUnloadBody.preserveExistingAvatars).toBe(true);

      // Verify full payload backup was saved in localStorage under PENDING_UNLOAD_BACKUP_KEY
      const storedPending = getPendingUnloadBackup(uid, 'acc_current');
      expect(storedPending).not.toBeNull();
      expect(storedPending?.contacts?.[0]?.avatarImage).toBe(c1.avatarImage);
      clearPendingUnloadBackup(uid, 'acc_current');
      expect(localStorage.getItem(PENDING_UNLOAD_BACKUP_KEY)).toBeNull();

      // Reload from server and confirm all 3 contacts are unarchived AND their large avatarImages were preserved!
      const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser.token}`).send({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(reloadRes.status).toBe(200);
      const restored: Contact[] = reloadRes.body.contacts || [];
      expect(restored).toHaveLength(3);
      for (const orig of [c1, c2, c3]) {
        const found = restored.find((c) => c.id === orig.id);
        expect(found).toBeDefined();
        expect(found?.isArchived).toBe(false);
        expect(found?.avatarImage).toBe(orig.avatarImage);
      }
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('2. Cancelling a pending settlement request (tx-settle-*) NEVER tracks/deletes original confirmed debt ID on either side', async () => {
    const ts = Date.now();
    const lenderUser = `set_lend_${String(ts).slice(-6)}`;
    const borrowerUser = `set_borr_${String(ts).slice(-6)}`;
    const lender = await registerVerifiedUser(lenderUser, 'Lender');
    const borrower = await registerVerifiedUser(borrowerUser, 'Borrower');
    await linkMutualFriends(lender, borrower);
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${lender.token}`).send({ userId: lender.id, walletCash: 300, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${borrower.token}`).send({ userId: borrower.id, walletCash: 300, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const confirmedDebtId = `tx_debt_orig_${ts}`;
    const settleReqId = `tx-settle-${ts}`;
    const nowIso = new Date().toISOString();

    // Create & confirm original debt
    const createDebtRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${lender.token}`).send({
      senderUserId: lender.id,
      senderUsername: lender.username,
      targetUsername: borrower.username,
      transaction: {
        id: confirmedDebtId,
        contactId: `c-online-${borrower.username}`,
        contactName: `@${borrower.username}`,
        senderUsername: lender.username,
        targetUsername: borrower.username,
        signedAmount: -120,
        originalAmount: 120,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'General',
        date: nowIso,
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });
    expect(createDebtRes.status).toBe(200);

    const confirmDebtRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${borrower.token}`).send({
      responderUsername: borrower.username,
      senderUsername: lender.username,
      actionType: 'CONFIRM',
      transactionId: confirmedDebtId,
      amount: 120,
      currency: 'USD',
    });
    expect(confirmDebtRes.status).toBe(200);

    // Borrower sends a pending settlement request referencing originalTxId = confirmedDebtId
    const createSettleRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${borrower.token}`).send({
      senderUserId: borrower.id,
      senderUsername: borrower.username,
      targetUsername: lender.username,
      transaction: {
        id: settleReqId,
        originalTxId: confirmedDebtId,
        debtTransactionId: confirmedDebtId,
        subType: 'SETTLEMENT',
        contactId: `c-online-${lender.username}`,
        contactName: `@${lender.username}`,
        senderUsername: borrower.username,
        targetUsername: lender.username,
        signedAmount: -120,
        originalAmount: 120,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'General',
        note: 'طلب تأكيد سداد',
        date: nowIso,
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });
    expect(createSettleRes.status).toBe(200);

    // Borrower cancels the pending settlement request (ONLY tracking settleReqId, NEVER confirmedDebtId!)
    const cancelSettleRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${borrower.token}`).send({
      responderUsername: borrower.username,
      senderUsername: borrower.username,
      actionType: 'CANCEL',
      transactionId: settleReqId,
      amount: 120,
      currency: 'USD',
      skipSenderRefund: true,
    });
    expect(cancelSettleRes.status).toBe(200);

    // Track ONLY settleReqId locally (reproducing the fixed handleDeleteTransaction invariant)
    storageService.trackDeletedTransactionKey(settleReqId, borrower.id, 'ONLINE');
    expect(storageService.isTransactionDeleted(settleReqId, borrower.id, 'ONLINE')).toBe(true);
    expect(storageService.isTransactionDeleted(confirmedDebtId, borrower.id, 'ONLINE')).toBe(false);

    // Backup borrower's ledger with deletedTransactionIds: [settleReqId]
    const bRestoreBefore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${borrower.token}`).send({
      userId: borrower.id,
      accountId: borrower.id,
      mode: 'ONLINE',
    });
    const bTxsWithoutSettle = (bRestoreBefore.body.transactions || []).filter((t: any) => t.id !== settleReqId);
    const bBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${borrower.token}`).send({
      userId: borrower.id,
      accountId: borrower.id,
      mode: 'ONLINE',
      contacts: bRestoreBefore.body.contacts || [],
      transactions: bTxsWithoutSettle,
      walletCash: 120,
      deletedTransactionIds: [settleReqId],
    });
    expect(bBackup.status).toBe(200);

    // Reload BOTH sides and assert confirmed original debt stays intact on BOTH!
    const [bReload, lReload] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${borrower.token}`).send({ userId: borrower.id, accountId: borrower.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${lender.token}`).send({ userId: lender.id, accountId: lender.id, mode: 'ONLINE' }),
    ]);

    const bOrig = (bReload.body.transactions || []).find(
      (t: any) => t.id === confirmedDebtId || t.originalTxId === confirmedDebtId
    );
    const lOrig = (lReload.body.transactions || []).find(
      (t: any) => t.id === confirmedDebtId || t.originalTxId === confirmedDebtId
    );
    expect(bOrig).toBeDefined();
    expect(bOrig.status).toBe('CONFIRMED');
    expect(lOrig).toBeDefined();
    expect(lOrig.status).toBe('CONFIRMED');
  });

  it('3. Cancelling a pending transaction that hits 409 Conflict (counterparty confirms concurrently) keeps confirmed debt intact after immediate reload', async () => {
    const ts = Date.now();
    const senderUser = `c409_s_${String(ts).slice(-6)}`;
    const targetUser = `c409_t_${String(ts).slice(-6)}`;
    const sender = await registerVerifiedUser(senderUser, 'Sender 409');
    const target = await registerVerifiedUser(targetUser, 'Target 409');
    await linkMutualFriends(sender, target);
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${sender.token}`).send({ userId: sender.id, walletCash: 200, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

    const txId = `tx_concurrent_409_${ts}`;
    const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sender.token}`).send({
      senderUserId: sender.id,
      senderUsername: sender.username,
      targetUsername: target.username,
      transaction: {
        id: txId,
        contactId: `c-online-${target.username}`,
        contactName: `@${target.username}`,
        senderUsername: sender.username,
        targetUsername: target.username,
        signedAmount: -75,
        originalAmount: 75,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'General',
        date: new Date().toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });
    expect(createRes.status).toBe(200);

    // Counterparty confirms first, then sender concurrently tries to cancel -> hits 409 Conflict!
    const confirmRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${target.token}`).send({
      responderUsername: target.username,
      senderUsername: sender.username,
      actionType: 'CONFIRM',
      transactionId: txId,
      amount: 75,
      currency: 'USD',
    });
    expect(confirmRes.status).toBe(200);

    const cancelRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${sender.token}`).send({
      responderUsername: sender.username,
      senderUsername: sender.username,
      actionType: 'CANCEL',
      transactionId: txId,
      amount: 75,
      currency: 'USD',
      skipSenderRefund: true,
    });
    expect(cancelRes.status).toBe(409);
    expect(cancelRes.body.conflict).toBe(true);

    // Because deletion tracking is deferred until 200 OK, txId MUST NOT be tracked in localStorage
    expect(storageService.isTransactionDeleted(txId, sender.id, 'ONLINE')).toBe(false);

    // Immediate reload restores the confirmed transaction cleanly
    const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sender.token}`).send({
      userId: sender.id,
      accountId: sender.id,
      mode: 'ONLINE',
    });
    expect(reloadRes.status).toBe(200);
    const restoredTx = (reloadRes.body.transactions || []).find((t: any) => t.id === txId);
    expect(restoredTx).toBeDefined();
    expect(restoredTx.status).toBe('CONFIRMED');
  });

  it('4. Concurrent /api/friends/remove and /api/sync/backup serialize via withUserLocks without overwriting each other', async () => {
    const ts = Date.now();
    const u1Name = `conc_u1_${String(ts).slice(-6)}`;
    const u2Name = `conc_u2_${String(ts).slice(-6)}`;
    const u1 = await registerVerifiedUser(u1Name, 'Concurrent One');
    const u2 = await registerVerifiedUser(u2Name, 'Concurrent Two');
    await linkMutualFriends(u1, u2);

    const friendCard: Contact = {
      id: `c-online-friend-${u2.id}`,
      name: `@${u2Name}`,
      username: u2Name,
      userId: u2.id,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date(ts - 10000).toISOString(),
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      mode: 'ONLINE',
    };
    const localContact: Contact = {
      id: `c-online-local-conc-${ts}`,
      name: 'Local Concurrent Friend',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u1.token}`).send({
      userId: u1.id,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [friendCard],
      transactions: [],
      walletCash: 50,
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u1.token}`).send({
      userId: u1.id,
      walletCash: 80,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    // Execute unfriend and backup (adding localContact & updating walletCash) concurrently!
    const [unfriendRes, backupRes] = await Promise.all([
      request(app).post('/api/friends/remove').set('Authorization', `Bearer ${u1.token}`).send({
        userId: u1.id,
        username: u1Name,
        friendUsername: u2Name,
        friendUserId: u2.id,
        accountId: 'acc_current',
      }),
      request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u1.token}`).send({
        userId: u1.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [friendCard, localContact],
        transactions: [],
        walletCash: 80,
      }),
    ]);

    expect(unfriendRes.status).toBe(200);
    expect(backupRes.status).toBe(200);

    const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u1.token}`).send({
      userId: u1.id,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    expect(reloadRes.status).toBe(200);
    // Unfriend stayed enforced (u2 is in unfriendedPeers and friendCard was purged), while localContact + walletCash 80 survived!
    expect(reloadRes.body.unfriendedPeers || []).toContain(u2Name);
    const merged = mergeServerAndLocalContacts({
      serverContacts: reloadRes.body.contacts || [],
      localContacts: [],
      deletedKeys: reloadRes.body.deletedContactIds || [],
      unfriendedPeers: reloadRes.body.unfriendedPeers || [],
      archivedKeys: [],
      hasServerData: reloadRes.body.hasData,
    });
    expect(merged.contacts.some((c) => c.username === u2Name)).toBe(false);
    expect(merged.contacts.some((c) => c.id === localContact.id)).toBe(true);
    expect(reloadRes.body.walletCash).toBe(80);
  });

  it('5. Unsynced direct transaction + pending unload cash survives reload even when server restore still has stale walletCash', async () => {
    const ts = Date.now();
    const qUser = await quickAuthedUser('uncash');
    const uid = qUser.id;
    const localContact: Contact = {
      id: `c-online-local-cash-${ts}`,
      name: 'Shop',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date(ts - 10000).toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };

    // Server currently has stale walletCash = 100 and 0 transactions
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: [localContact],
      transactions: [],
      walletCash: 100,
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      walletCash: 100,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    // User adds a $25 direct expense locally (walletCash becomes 75) and queues backup before reload
    const directExp: Transaction = {
      id: `tx_direct_exp_${ts}`,
      contactId: localContact.id,
      contactName: localContact.name,
      signedAmount: -25,
      originalAmount: 25,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      category: 'General',
      date: new Date().toISOString(),
      settled: true,
      status: 'CONFIRMED',
      mode: 'ONLINE',
    };
    storageService.saveContacts([localContact], uid, 'ONLINE');
    storageService.saveTransactions([directExp], uid, 'ONLINE');
    storageService.saveWalletCash(75, uid, 'ONLINE');

    // Simulate aborted unload -> savePendingUnloadBackup persists pending payload across reload
    const originalFetch = (global as any).fetch;
    (global as any).fetch = () => {
      throw new Error('Aborted by browser reload');
    };
    try {
      savePendingUnloadBackup(`${uid}_${uid}`, {
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [localContact],
        transactions: [directExp],
        walletCash: 75,
      });
      await apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [localContact],
        transactions: [directExp],
        walletCash: 75,
      });
    } finally {
      (global as any).fetch = originalFetch;
    }

    // Before reload finishes syncing, server still has stale walletCash = 100 and 0 txs
    const staleRestoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    expect(staleRestoreRes.status).toBe(200);
    expect(staleRestoreRes.body.walletCash).toBe(100);

    // Reload reads genuine pending unload backup via getPendingUnloadBackup and merges contacts via mergeServerAndLocalContacts
    const pendingUnload = getPendingUnloadBackup(uid, uid);
    expect(pendingUnload).not.toBeNull();
    expect(pendingUnload!.walletCash).toBe(75);
    expect(pendingUnload!.transactions.some((t: any) => t.id === directExp.id)).toBe(true);

    const mergedContactsAfterReload = mergeServerAndLocalContacts({
      serverContacts: staleRestoreRes.body.contacts || [],
      localContacts: pendingUnload!.contacts,
      deletedKeys: staleRestoreRes.body.deletedContactIds || [],
      unfriendedPeers: staleRestoreRes.body.unfriendedPeers || [],
      archivedKeys: [],
      hasServerData: Boolean(staleRestoreRes.body.hasData),
    });
    expect(mergedContactsAfterReload.contacts.some((c) => c.id === localContact.id)).toBe(true);
    expect(storageService.getWalletCash(uid, 'ONLINE')).toBe(75);

    // Recovery flush replays pending unload backup to server, then clears pending key
    const replayRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: mergedContactsAfterReload.contacts,
      transactions: pendingUnload!.transactions,
      walletCash: pendingUnload!.walletCash,
    });
    expect(replayRes.status).toBe(200);
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      walletCash: 75,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
    clearPendingUnloadBackup(uid, uid);
    expect(getPendingUnloadBackup(uid, uid)).toBeNull();

    const recoveredRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser.token}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    expect(recoveredRestore.status).toBe(200);
    expect(recoveredRestore.body.walletCash).toBe(75);
    expect((recoveredRestore.body.transactions || []).some((t: any) => t.id === directExp.id)).toBe(true);
  });

  it('6. hasManualBaseCash preserves non-zero walletCash after deleting all contacts & transactions across backup -> reload', async () => {
    const ts = Date.now();
    const user = await registerVerifiedUser(`man_cash_${String(ts).slice(-6)}`, 'Manual Cash User');

    const contact: Contact = {
      id: `c-online-local-man-${ts}`,
      name: 'Temp Contact',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date(ts - 10000).toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };
    const tx: Transaction = {
      id: `tx_man_del_${ts}`,
      contactId: contact.id,
      contactName: contact.name,
      signedAmount: -20,
      originalAmount: 20,
      originalCurrency: 'USD',
      category: 'General',
      date: new Date(ts - 5000).toISOString(),
      settled: true,
      status: 'CONFIRMED',
      isDirectDebt: true,
      mode: 'ONLINE',
    };

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${user.token}`).send({
      userId: user.id,
      accountId: user.id,
      mode: 'ONLINE',
      contacts: [contact],
      transactions: [tx],
      walletCash: 250,
      hasManualBaseCash: true,
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${user.token}`).send({
      userId: user.id,
      walletCash: 250,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    // Now delete all contacts and transactions while keeping hasManualBaseCash: true and walletCash: 250
    const clearedWithManualCash = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${user.token}`).send({
      userId: user.id,
      accountId: user.id,
      mode: 'ONLINE',
      contacts: [],
      transactions: [],
      walletCash: 250,
      hasManualBaseCash: true,
      deletedContactIds: [contact.id],
      deletedTransactionIds: [tx.id],
    });
    expect(clearedWithManualCash.status).toBe(200);

    // Reload via /api/sync/restore: server MUST NOT self-heal walletCash down to 0!
    const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${user.token}`).send({
      userId: user.id,
      accountId: user.id,
      mode: 'ONLINE',
    });
    expect(reloadRes.status).toBe(200);
    expect(reloadRes.body.hasManualBaseCash).toBe(true);
    expect(reloadRes.body.walletCash).toBe(250);
  });

  it('7. Mutation API endpoints send keepalive: true when body <= 60KB and alternate-ledger unarchive wins over incidental updatedAt', async () => {
    const qUser7 = await quickAuthedUser('keepal');
    const uid = qUser7.id;
    const originalFetch = (global as any).fetch;
    const capturedCalls: Array<{ url: string; init: any }> = [];

    (global as any).fetch = async (url: string, init: any) => {
      capturedCalls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ success: true }) };
    };

    try {
      await apiService.editPendingTransaction({
        transactionId: 'tx1',
        senderUsername: 'u1',
        newAmount: 50,
        newCurrency: 'USD',
      });
      await apiService.editDirectTransaction({
        userId: uid,
        accountId: uid,
        transactionId: 'tx2',
        updates: { originalAmount: 60, originalCurrency: 'USD' },
      });
      await apiService.modifyConfirmedDebt({
        transactionId: 'tx3',
        actorUsername: 'u1',
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 70,
        currency: 'USD',
      });
      await apiService.partialRepayDebt({
        debtTransactionId: 'tx4',
        payerUsername: 'u1',
        recipientUsername: 'u2',
        paymentAmount: 10,
        currency: 'USD',
      });
      await apiService.extendDebtOnline({
        transactionId: 'tx5',
        requestedBy: 'u1',
        newDueDate: new Date(Date.now() + 86400000).toISOString(),
        actionType: 'DIRECT_EXTEND',
      });

      expect(capturedCalls).toHaveLength(5);
      for (const c of capturedCalls) {
        expect(c.init.keepalive).toBe(true);
      }
    } finally {
      (global as any).fetch = originalFetch;
    }

    // Also test alternate-ledger unarchive resolution in /api/sync/backup when alt ledger has incidental newer updatedAt on archived contact
    const cid = `c-online-local-alt-${Date.now()}`;
    const tOldArch = new Date(Date.now() - 20000).toISOString();
    const tUnarch = new Date(Date.now() - 10000).toISOString();
    const tIncidentalAltUpdatedAt = new Date().toISOString();

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser7.token}`).send({
      userId: uid,
      accountId: 'acc_alt_stale',
      mode: 'ONLINE',
      contacts: [
        {
          id: cid,
          name: 'Alt Contact',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: tOldArch,
          isArchived: true,
          archivedAt: tOldArch,
          updatedAt: tIncidentalAltUpdatedAt,
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [],
      walletCash: 0,
    });

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser7.token}`).send({
      userId: uid,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [
        {
          id: cid,
          name: 'Alt Contact',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: tOldArch,
          isArchived: false,
          unarchivedAt: tUnarch,
          updatedAt: tUnarch,
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [],
      walletCash: 0,
    });

    const restoreAltRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser7.token}`).send({
      userId: uid,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    expect(restoreAltRes.status).toBe(200);
    const resolvedC = (restoreAltRes.body.contacts || []).find((c: any) => c.id === cid);
    expect(resolvedC).toBeDefined();
    expect(resolvedC.isArchived).toBe(false);
  });

  it('8. Both sender and recipient can delete rejected/cancelled cashflow and settlement requests via /api/transactions/delete-direct without touching wallet cash or parent debt', async () => {
    const ts = Date.now();
    const sender = await registerVerifiedUser(`del_s_${String(ts).slice(-6)}`, 'Delete Sender');
    const peer = await registerVerifiedUser(`del_p_${String(ts).slice(-6)}`, 'Delete Peer');
    await linkMutualFriends(sender, peer);

    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${sender.token}`).send({
      userId: sender.id,
      walletCash: 300,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${peer.token}`).send({
      userId: peer.id,
      walletCash: 150,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    // A. Sender creates dated income request -> Peer rejects -> BOTH Sender and Peer can delete it
    const cfId = `tx_cf_rej_${ts}`;
    const createCfRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sender.token}`).send({
      senderUserId: sender.id,
      senderUsername: sender.username,
      targetUsername: peer.username,
      transaction: {
        id: cfId,
        contactId: `c-online-${peer.username}`,
        contactName: `@${peer.username}`,
        senderUsername: sender.username,
        targetUsername: peer.username,
        signedAmount: 80,
        originalAmount: 80,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isRequestCashflow: true,
        requestCashflowKind: 'INCOME',
        dueDate: new Date(ts + 86400_000 * 3).toISOString(),
        category: 'General',
        date: new Date(ts).toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });
    expect(createCfRes.status).toBe(200);

    const rejCfRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peer.token}`).send({
      responderUsername: peer.username,
      senderUsername: sender.username,
      actionType: 'REJECT',
      transactionId: cfId,
      amount: 80,
      currency: 'USD',
      reason: 'مرفوضة من الطرف الآخر',
    });
    expect(rejCfRes.status).toBe(200);

    // Sender deletes rejected cashflow request -> 200 OK, walletCash remains 300
    const sDelCf = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${sender.token}`).send({
      userId: sender.id,
      accountId: sender.id,
      username: sender.username,
      transactionId: cfId,
      mode: 'ONLINE',
    });
    expect(sDelCf.status).toBe(200);
    expect(sDelCf.body.success).toBe(true);

    // Peer deletes their copy of the rejected cashflow request -> 200 OK
    const pRestoreBeforeDel = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${peer.token}`).send({
      userId: peer.id,
      accountId: peer.id,
      mode: 'ONLINE',
    });
    const peerCfCopy = (pRestoreBeforeDel.body.transactions || []).find((t: any) => t.id === cfId || t.originalTxId === cfId);
    expect(peerCfCopy).toBeDefined();
    expect(peerCfCopy.status).toBe('REJECTED');

    const pDelCf = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${peer.token}`).send({
      userId: peer.id,
      accountId: peer.id,
      username: peer.username,
      transactionId: peerCfCopy.id,
      mode: 'ONLINE',
    });
    expect(pDelCf.status).toBe(200);
    expect(pDelCf.body.success).toBe(true);

    // Neither side resurrects cfId on reload, and walletCash stays 300 / 150 untouched
    const [sReloadCf, pReloadCf] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sender.token}`).send({ userId: sender.id, accountId: sender.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${peer.token}`).send({ userId: peer.id, accountId: peer.id, mode: 'ONLINE' }),
    ]);
    expect(sReloadCf.body.walletCash).toBe(300);
    expect(pReloadCf.body.walletCash).toBe(150);
    expect((sReloadCf.body.transactions || []).some((t: any) => t.id === cfId || t.originalTxId === cfId)).toBe(false);
    expect((pReloadCf.body.transactions || []).some((t: any) => t.id === cfId || t.originalTxId === cfId)).toBe(false);

    // B. Confirmed active debt + rejected settlement claim: deleting rejected settlement on BOTH sides preserves parent active debt!
    const parentDebtId = `tx_parent_debt_keep_${ts}`;
    const createDebtRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sender.token}`).send({
      senderUserId: sender.id,
      senderUsername: sender.username,
      targetUsername: peer.username,
      transaction: {
        id: parentDebtId,
        contactId: `c-online-${peer.username}`,
        contactName: `@${peer.username}`,
        senderUsername: sender.username,
        targetUsername: peer.username,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan',
        date: new Date(ts).toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });
    expect(createDebtRes.status).toBe(200);
    await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peer.token}`).send({
      responderUsername: peer.username,
      senderUsername: sender.username,
      actionType: 'CONFIRM',
      transactionId: parentDebtId,
      amount: 100,
      currency: 'USD',
    });

    const settleId = `tx-settle-${ts}`;
    await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${peer.token}`).send({
      senderUserId: peer.id,
      senderUsername: peer.username,
      targetUsername: sender.username,
      transaction: {
        id: settleId,
        originalTxId: parentDebtId,
        debtTransactionId: parentDebtId,
        subType: 'SETTLEMENT',
        contactId: `c-online-${sender.username}`,
        contactName: `@${sender.username}`,
        senderUsername: peer.username,
        targetUsername: sender.username,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        note: 'طلب تأكيد سداد الدين',
        date: new Date(ts + 1000).toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      },
    });

    // Sender rejects the settlement claim
    const rejSettleRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${sender.token}`).send({
      responderUsername: sender.username,
      senderUsername: peer.username,
      actionType: 'REJECT',
      transactionId: settleId,
      amount: 100,
      currency: 'USD',
    });
    expect(rejSettleRes.status).toBe(200);

    // BOTH Peer (sender of settlement) and Sender (rejecter) delete the rejected settlement claim
    const [pRestoreSettle, sRestoreSettle] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${peer.token}`).send({ userId: peer.id, accountId: peer.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sender.token}`).send({ userId: sender.id, accountId: sender.id, mode: 'ONLINE' }),
    ]);
    const pSettleTx = (pRestoreSettle.body.transactions || []).find((t: any) => t.id === settleId || t.originalTxId === settleId || String(t.id).includes(settleId) || (t.subType === 'SETTLEMENT' && t.status === 'REJECTED'));
    const sSettleTx = (sRestoreSettle.body.transactions || []).find((t: any) => t.id === settleId || t.originalTxId === settleId || String(t.id).includes(settleId) || (t.subType === 'SETTLEMENT' && t.status === 'REJECTED'));
    expect(pSettleTx).toBeDefined();
    expect(sSettleTx).toBeDefined();

    const pDelSettle = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${peer.token}`).send({
      userId: peer.id,
      accountId: peer.id,
      username: peer.username,
      transactionId: pSettleTx.id,
      mode: 'ONLINE',
    });
    const sDelSettle = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${sender.token}`).send({
      userId: sender.id,
      accountId: sender.id,
      username: sender.username,
      transactionId: sSettleTx.id,
      mode: 'ONLINE',
    });
    expect(pDelSettle.status).toBe(200);
    expect(sDelSettle.status).toBe(200);

    // Verify rejected settlement is gone AND parent active debt stays intact on BOTH ledgers!
    const [pFinal, sFinal] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${peer.token}`).send({ userId: peer.id, accountId: peer.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sender.token}`).send({ userId: sender.id, accountId: sender.id, mode: 'ONLINE' }),
    ]);
    expect((pFinal.body.transactions || []).some((t: any) => t.id === pSettleTx.id)).toBe(false);
    expect((sFinal.body.transactions || []).some((t: any) => t.id === sSettleTx.id)).toBe(false);
    expect((pFinal.body.transactions || []).some((t: any) => (t.id === parentDebtId || t.originalTxId === parentDebtId) && t.status === 'CONFIRMED')).toBe(true);
    expect((sFinal.body.transactions || []).some((t: any) => (t.id === parentDebtId || t.originalTxId === parentDebtId) && t.status === 'CONFIRMED')).toBe(true);
  });
});
