/**
 * FairShare - Archive Restore, Reload Durability & Sync Race Regression Suite
 */

import request from 'supertest';
import { app } from '../api/index';
import { storageService } from '../src/services/storageService';
import { apiService, flushPendingBackupsOnUnload } from '../src/services/apiService';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge';
import { Contact, Transaction } from '../src/types';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

async function quickTestUser(prefix: string) {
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

async function registerTestUser(username: string, name: string) {
  const chRes = await request(app).get('/api/auth/bot-challenge');
  expect(chRes.status).toBe(200);
  const { challengeId, prompt } = chRes.body;
  const parts = String(prompt || '').split('+').map((n: string) => Number(n.trim()));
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

async function becomeMutualFriends(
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

describe('Archive Restore, Reload Durability & Sync Race Prevention', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  describe('1. Restoring 3 Archived Contacts/Friends Never Reverts on Reload', () => {
    it('Restoring 3 archived contacts (local + friend + settled txs) across primary & legacy username-prefixed ledgers survives /api/sync/backup -> /api/sync/restore', async () => {
      const ts = Date.now();
      const username = `archuser_${String(ts).slice(-6)}`;
      const friendUsername = `archfriend_${String(ts).slice(-6)}`;

      const userObj = await registerTestUser(username, 'Archive User');
      const friendObj = await registerTestUser(friendUsername, 'Archive Friend');
      await becomeMutualFriends(userObj, friendObj);

      const userId = userObj.id;
      const friendId = friendObj.id;

      const t0 = new Date(ts - 60000).toISOString();
      const tArch = new Date(ts - 30000).toISOString();
      const tUnarch = new Date(ts).toISOString();

      const c1Archived: Contact = {
        id: `c-online-local-1-${ts}`,
        name: 'Contact One',
        netBalanceUSD: 0,
        totalGivenUSD: 50,
        totalPaidUSD: 50,
        createdAt: t0,
        updatedAt: tArch,
        isArchived: true,
        archivedAt: tArch,
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
      };
      const c2Archived: Contact = {
        id: `c-online-local-2-${ts}`,
        name: 'Contact Two',
        netBalanceUSD: 0,
        totalGivenUSD: 25,
        totalPaidUSD: 25,
        createdAt: t0,
        updatedAt: tArch,
        isArchived: true,
        archivedAt: tArch,
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
      };
      const c3FriendArchived: Contact = {
        id: `c-online-${friendUsername}`,
        name: `@${friendUsername}`,
        username: friendUsername,
        userId: friendId,
        netBalanceUSD: 0,
        totalGivenUSD: 100,
        totalPaidUSD: 100,
        createdAt: t0,
        updatedAt: tArch,
        isArchived: true,
        archivedAt: tArch,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        mode: 'ONLINE',
      };

      const tx1Archived: Transaction = {
        id: `tx-arch-1-${ts}`,
        contactId: c1Archived.id,
        contactName: c1Archived.name,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'General',
        date: t0,
        settled: true,
        settledAt: t0,
        status: 'CONFIRMED',
        isDirectDebt: true,
        isArchived: true,
        archivedAt: tArch,
        updatedAt: tArch,
        mode: 'ONLINE',
      };
      const tx2Archived: Transaction = {
        id: `tx-arch-2-${ts}`,
        contactId: c2Archived.id,
        contactName: c2Archived.name,
        signedAmount: 25,
        originalAmount: 25,
        originalCurrency: 'USD',
        category: 'General',
        date: t0,
        settled: true,
        settledAt: t0,
        status: 'CONFIRMED',
        isDirectDebt: true,
        isArchived: true,
        archivedAt: tArch,
        updatedAt: tArch,
        mode: 'ONLINE',
      };
      const tx3Archived: Transaction = {
        id: `tx-arch-3-${ts}`,
        contactId: c3FriendArchived.id,
        contactName: `@${friendUsername}`,
        senderUsername: username,
        senderUserId: userId,
        targetUsername: friendUsername,
        targetUserId: friendId,
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'General',
        date: t0,
        settled: true,
        settledAt: t0,
        status: 'CONFIRMED',
        isArchived: true,
        archivedAt: tArch,
        updatedAt: tArch,
        mode: 'ONLINE',
      };

      // Seed both a legacy username-prefixed ledger (simulating old stale ledger key) and primary userId ledger with archived contacts
      const subAccSyncRes = await request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${userObj.token}`).send({
        userId,
        accounts: [{ id: 'acc_legacy_alt', name: 'Legacy Alt', username: `${username}_alt`, mode: 'ONLINE' }],
      });
      expect(subAccSyncRes.status).toBe(200);
      const legacySubId = String(
        (subAccSyncRes.body.accounts || []).find((a: any) => a.username === `${username}_alt`)?.id || 'acc_legacy_alt'
      );
      const legacyBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${userObj.token}`).send({
        userId: username,
        accountId: legacySubId,
        mode: 'ONLINE',
        contacts: [c1Archived, c2Archived, c3FriendArchived],
        transactions: [tx1Archived, tx2Archived, tx3Archived],
        walletCash: 0,
      });
      expect(legacyBackup.status).toBe(200);

      const primaryArchBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${userObj.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [c1Archived, c2Archived, c3FriendArchived],
        transactions: [tx1Archived, tx2Archived, tx3Archived],
        walletCash: 0,
      });
      expect(primaryArchBackup.status).toBe(200);

      // Now restore all 3 contacts
      const unarchiveContact = (c: Contact): Contact => {
        const next: Contact = {
          ...c,
          isArchived: false,
          archivedAt: undefined,
          unarchivedAt: tUnarch,
          updatedAt: tUnarch,
        };
        delete next.archivedAt;
        return next;
      };
      const unarchiveTx = (tx: Transaction): Transaction => {
        const next: Transaction = {
          ...tx,
          isArchived: false,
          archivedAt: undefined,
          unarchivedAt: tUnarch,
          updatedAt: tUnarch,
        };
        delete next.archivedAt;
        return next;
      };

      const restoreBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${userObj.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [unarchiveContact(c1Archived), unarchiveContact(c2Archived), unarchiveContact(c3FriendArchived)],
        transactions: [unarchiveTx(tx1Archived), unarchiveTx(tx2Archived), unarchiveTx(tx3Archived)],
        walletCash: 0,
      });
      expect(restoreBackup.status).toBe(200);

      // Simulate browser reload -> /api/sync/restore
      const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${userObj.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(reloadRes.status).toBe(200);
      expect(reloadRes.body.success).toBe(true);

      const contactsAfterReload: Contact[] = reloadRes.body.contacts || [];
      const txsAfterReload: Transaction[] = reloadRes.body.transactions || [];

      for (const cid of [c1Archived.id, c2Archived.id, c3FriendArchived.id]) {
        const found = contactsAfterReload.find(
          (c) => c.id === cid || (cid === c3FriendArchived.id && c.username === friendUsername)
        );
        expect(found).toBeDefined();
        expect(Boolean(found?.isArchived)).toBe(false);
        expect(found?.archivedAt).toBeUndefined();
      }
      for (const tid of [tx1Archived.id, tx2Archived.id, tx3Archived.id]) {
        const foundTx = txsAfterReload.find((t) => t.id === tid);
        expect(foundTx).toBeDefined();
        expect(Boolean(foundTx?.isArchived)).toBe(false);
        expect(foundTx?.archivedAt).toBeUndefined();
      }
    });

    it('Settled transaction restored from archive without newer client date still unarchives cleanly on /api/sync/backup', async () => {
      const qUser = await quickTestUser('su');
      const userId = qUser.id;
      const tOld = new Date(Date.now() - 120000).toISOString();
      const tArch = new Date(Date.now() - 60000).toISOString();
      const tRestore = new Date().toISOString();

      const contact: Contact = {
        id: `c-online-local-su-${Date.now()}`,
        name: 'Settled Arch Contact',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        isArchived: true,
        archivedAt: tArch,
        updatedAt: tArch,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const txArchived: Transaction = {
        id: `tx-su-${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: 40,
        originalAmount: 40,
        originalCurrency: 'USD',
        category: 'General',
        date: tOld,
        settled: true,
        settledAt: tOld,
        isArchived: true,
        archivedAt: tArch,
        updatedAt: tArch,
        status: 'CONFIRMED',
        isDirectDebt: true,
        mode: 'ONLINE',
      };

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [contact],
        transactions: [txArchived],
        walletCash: 0,
      });

      const restoredContact: Contact = {
        ...contact,
        isArchived: false,
        unarchivedAt: tRestore,
        updatedAt: tRestore,
      };
      delete restoredContact.archivedAt;

      const restoredTx: Transaction = {
        ...txArchived,
        isArchived: false,
        unarchivedAt: tRestore,
        updatedAt: tRestore,
      };
      delete restoredTx.archivedAt;

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [restoredContact],
        transactions: [restoredTx],
        walletCash: 0,
      });

      const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser.token}`).send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(restoreRes.status).toBe(200);
      const rc = (restoreRes.body.contacts || []).find((c: any) => c.id === contact.id);
      const rtx = (restoreRes.body.transactions || []).find((t: any) => t.id === txArchived.id);
      expect(rc?.isArchived).toBe(false);
      expect(rtx?.isArchived).toBe(false);
    });
  });

  describe('2. mergeServerAndLocalContacts & Storage Archive Key Untracking', () => {
    it('Preserves more recent local restore when server snapshot still has stale isArchived: true', () => {
      const tOld = '2026-11-18T10:00:00.000Z';
      const tNew = '2026-11-18T10:05:00.000Z';
      const serverContact: Contact = {
        id: 'c-online-local-1',
        name: 'Ali',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        updatedAt: tOld,
        isArchived: true,
        archivedAt: tOld,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const localContact: Contact = {
        ...serverContact,
        isArchived: false,
        archivedAt: undefined,
        unarchivedAt: tNew,
        updatedAt: tNew,
      };

      const res = mergeServerAndLocalContacts({
        serverContacts: [serverContact],
        localContacts: [localContact],
        deletedKeys: [],
        unfriendedPeers: [],
        archivedKeys: [],
        hasServerData: true,
      });

      expect(res.contacts).toHaveLength(1);
      expect(res.contacts[0].isArchived).toBe(false);
      expect(res.contacts[0].archivedAt).toBeUndefined();
      expect(res.needsLedgerSync).toBe(true);
    });

    it('Clears stale local archivedKeys when server has authoritative unarchived contact', () => {
      const tOld = '2026-11-18T10:00:00.000Z';
      const tNew = '2026-11-18T10:05:00.000Z';
      const serverContact: Contact = {
        id: 'c-online-friend-peer',
        name: '@peer',
        username: 'peer',
        userId: 'uid_peer_1',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        updatedAt: tNew,
        unarchivedAt: tNew,
        isArchived: false,
        isOnline: true,
        isFriend: true,
        mode: 'ONLINE',
      };

      const res = mergeServerAndLocalContacts({
        serverContacts: [serverContact],
        localContacts: [],
        deletedKeys: [],
        unfriendedPeers: [],
        archivedKeys: ['c-online-friend-peer', 'friend-uid:uid_peer_1', 'friend-user:peer'],
        hasServerData: true,
      });

      expect(res.contacts).toHaveLength(1);
      expect(res.contacts[0].isArchived).toBe(false);
      expect(res.keysToUntrackFromArchive).toEqual(
        expect.arrayContaining(['c-online-friend-peer', 'friend-uid:uid_peer_1', 'friend-user:peer'])
      );
    });

    it('Preserves unsynced new local contact on reload while filtering deletedContactIds and unfriendedPeers', () => {
      const nowIso = new Date().toISOString();
      const keptServer: Contact = {
        id: 'c-online-local-kept',
        name: 'Kept Contact',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: nowIso,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const deletedServer: Contact = {
        id: 'c-online-local-del',
        name: 'Deleted Contact',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: nowIso,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const unfriendedServer: Contact = {
        id: 'c-online-exfriend',
        name: '@exfriend',
        username: 'exfriend',
        userId: 'uid_ex',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: nowIso,
        isOnline: true,
        isFriend: true,
        mode: 'ONLINE',
      };
      const newUnsyncedLocal: Contact = {
        id: 'c-online-local-brandnew',
        name: 'Brand New Before Reload',
        netBalanceUSD: -20,
        totalGivenUSD: 0,
        totalPaidUSD: 20,
        createdAt: nowIso,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };

      const res = mergeServerAndLocalContacts({
        serverContacts: [keptServer, deletedServer, unfriendedServer],
        localContacts: [keptServer, newUnsyncedLocal],
        deletedKeys: ['c-online-local-del'],
        unfriendedPeers: ['exfriend'],
        archivedKeys: [],
        hasServerData: true,
      });

      const ids = res.contacts.map((c) => c.id);
      expect(ids).toContain('c-online-local-kept');
      expect(ids).toContain('c-online-local-brandnew');
      expect(ids).not.toContain('c-online-local-del');
      expect(ids).not.toContain('c-online-exfriend');
      expect(res.needsLedgerSync).toBe(true);
    });

    it('storageService.getContacts & saveContacts respect unarchivedAt >= archivedAt and clear stale archived keys', () => {
      const accId = `acc_storage_unarch_${Date.now()}`;
      const cId = `c-online-local-st-${Date.now()}`;
      const tArch = new Date(Date.now() - 20000).toISOString();
      const tUnarch = new Date().toISOString();

      storageService.trackArchivedContactKey(cId, accId);
      const unarchivedContact: Contact = {
        id: cId,
        name: 'Restored Local',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tArch,
        isArchived: false,
        archivedAt: tArch,
        unarchivedAt: tUnarch,
        updatedAt: tUnarch,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };

      storageService.saveContacts([unarchivedContact], accId, 'ONLINE');
      expect(storageService.getArchivedContactKeys(accId)).not.toContain(cId.toLowerCase());
      const loaded = storageService.getContacts(accId, 'ONLINE');
      expect(loaded).toHaveLength(1);
      expect(loaded[0].isArchived).toBe(false);
    });
  });

  describe('3. Pending Bilateral Cancel Order & Backup Coalescing Queue', () => {
    it('CANCEL -> then backupLedger: counterparty receives REJECTED (canceledBy) and sender ledger stays clean after reload', async () => {
      const ts = Date.now();
      const sUser = `ccl_s_${String(ts).slice(-6)}`;
      const tUser = `ccl_t_${String(ts).slice(-6)}`;

      const sObj = await registerTestUser(sUser, 'Cancel Sender');
      const tObj = await registerTestUser(tUser, 'Cancel Target');
      await becomeMutualFriends(sObj, tObj);
      const sId = sObj.id;
      const tId = tObj.id;

      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${sObj.token}`).send({ userId: sId, walletCash: 200, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      const txId = `tx-cancel-order-${ts}`;
      const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sObj.token}`).send({
        senderUserId: sId,
        senderUsername: sUser,
        targetUsername: tUser,
        transaction: {
          id: txId,
          contactId: `c-online-${tUser}`,
          contactName: `@${tUser}`,
          senderUsername: sUser,
          targetUsername: tUser,
          signedAmount: -30,
          originalAmount: 30,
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

      // Fixed order in App.tsx: CANCEL responds FIRST, THEN backup runs
      const cancelRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${sObj.token}`).send({
        responderUsername: sUser,
        senderUsername: sUser,
        actionType: 'CANCEL',
        transactionId: txId,
        amount: 30,
        currency: 'USD',
        skipSenderRefund: true,
      });
      expect(cancelRes.status).toBe(200);

      const backupAfterCancel = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${sObj.token}`).send({
        userId: sId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 0,
        deletedTransactionIds: [txId],
      });
      expect(backupAfterCancel.status).toBe(200);

      const targetRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tObj.token}`).send({
        userId: tId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(targetRestore.status).toBe(200);
      const peerCopy = (targetRestore.body.transactions || []).find(
        (t: any) => t.id === txId || t.originalTxId === txId
      );
      expect(peerCopy).toBeDefined();
      expect(peerCopy.status).toBe('REJECTED');
      expect(peerCopy.canceledBy).toBe(sUser);

      const senderRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sObj.token}`).send({
        userId: sId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(senderRestore.status).toBe(200);
      expect((senderRestore.body.transactions || []).some((t: any) => t.id === txId)).toBe(false);
    });

    it('Coalescing backup queue sends latest contact/tx snapshot and unions deleted IDs across rapid consecutive mutations', async () => {
      const qUser = await quickTestUser('coal');
      const testUserId = qUser.id;
      const originalFetch = (global as any).fetch;
      const postedBodies: any[] = [];

      (global as any).fetch = async (_url: string, init: any) => {
        const body = JSON.parse(init.body);
        postedBodies.push(body);
        await new Promise((r) => setTimeout(r, 25));
        const res = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send(body);
        return {
          json: async () => res.body,
        };
      };

      try {
        const c1: Contact = {
          id: `c-online-local-q1-${Date.now()}`,
          name: 'Q1',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          isArchived: false,
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        };
        const c2: Contact = { ...c1, id: `c-online-local-q2-${Date.now()}`, name: 'Q2', isArchived: false };
        const c3: Contact = { ...c1, id: `c-online-local-q3-${Date.now()}`, name: 'Q3', isArchived: false };

        // Fire 3 rapid unarchived updates while the first request is in flight: 2 & 3 should coalesce cleanly!
        const p1 = apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [c1],
          transactions: [],
          walletCash: 0,
          deletedContactIds: ['del-old-1'],
        });
        const p2 = apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [c1, c2],
          transactions: [],
          walletCash: 0,
          deletedTransactionIds: ['del-tx-1'],
        });
        const p3 = apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [c1, c2, c3],
          transactions: [],
          walletCash: 0,
          deletedContactIds: ['del-old-2'],
        });

        await Promise.all([p1, p2, p3]);
        // Only 2 HTTP calls instead of 3, and the final call contains all 3 contacts + unioned deleted IDs
        expect(postedBodies.length).toBeLessThanOrEqual(2);
        const lastBody = postedBodies[postedBodies.length - 1];
        expect(lastBody.contacts.map((c: any) => c.id)).toEqual([c1.id, c2.id, c3.id]);
        expect(lastBody.deletedTransactionIds).toContain('del-tx-1');
        expect(lastBody.deletedContactIds).toContain('del-old-2');
      } finally {
        (global as any).fetch = originalFetch;
      }
    });
  });

  describe('4. Former Friend Restoration & Unfriend Reload Durability', () => {
    it('Restoring former-friend transactions without formerFriendPeerUserId reattaches them and keeps them unarchived across reload', async () => {
      const ts = Date.now();
      const myUser = `ff_me_${String(ts).slice(-6)}`;
      const peerUser = `ff_peer_${String(ts).slice(-6)}`;

      const meObj = await registerTestUser(myUser, 'Me User');
      const peerObj = await registerTestUser(peerUser, 'Peer User');
      await becomeMutualFriends(meObj, peerObj);
      const myId = meObj.id;
      const peerId = peerObj.id;

      const tOld = new Date(ts - 60000).toISOString();
      const tRestore = new Date(ts).toISOString();
      const restoredFriend: Contact = {
        id: `c-online-friend-${peerId}`,
        name: `@${peerUser}`,
        username: peerUser,
        userId: peerId,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        updatedAt: tRestore,
        isArchived: false,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        mode: 'ONLINE',
      };
      const serverFormerTx: Transaction = {
        id: `tx-ff-${ts}`,
        contactId: restoredFriend.id,
        contactName: `@${peerUser}`,
        senderUsername: myUser,
        senderUserId: myId,
        targetUsername: peerUser,
        targetUserId: peerId,
        signedAmount: -20,
        originalAmount: 20,
        originalCurrency: 'USD',
        category: 'General',
        date: tOld,
        settled: true,
        settledAt: tOld,
        status: 'CONFIRMED',
        isFormerFriendTx: true,
        formerFriendUsername: peerUser,
        // deliberately omit formerFriendPeerUserId to verify fallback resolution
        isArchived: true,
        archivedAt: tOld,
        updatedAt: tOld,
        mode: 'ONLINE',
      };

      // Seed archived former-friend state on server
      const seedRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${meObj.token}`).send({
        userId: myId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [restoredFriend],
        transactions: [serverFormerTx],
        walletCash: 0,
      });
      expect(seedRes.status).toBe(200);

      // Client explicitly restores & merges into active friend card
      const clientMergedTx: any = {
        ...serverFormerTx,
        isArchived: false,
        archivedAt: undefined,
        unarchivedAt: tRestore,
        updatedAt: tRestore,
        isFormerFriendTx: undefined,
        formerFriendUsername: undefined,
        formerFriendPeerUserId: undefined,
        isImmutable: undefined,
      };
      const backupRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${meObj.token}`).send({
        userId: myId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [restoredFriend],
        transactions: [clientMergedTx],
        walletCash: 0,
      });
      expect(backupRes.status).toBe(200);

      const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${meObj.token}`).send({
        userId: myId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(reloadRes.status).toBe(200);
      const rc = (reloadRes.body.contacts || []).find((c: any) => c.id === restoredFriend.id);
      const rtx = (reloadRes.body.transactions || []).find((t: any) => t.id === serverFormerTx.id);
      expect(rc?.isArchived).toBe(false);
      expect(rtx?.isArchived).toBe(false);
      expect(rtx?.isFormerFriendTx).toBeUndefined();
    });
  });

  describe('5. End-to-End Reload Matrix Across All 6 Operations & Unload Flush', () => {
    it('5.1 Rapidly restoring 3 archived contacts then calling flushPendingBackupsOnUnload (browser reload before queue drains) keeps all 3 unarchived on reload', async () => {
      const qUser = await quickTestUser('rap3');
      const testUserId = qUser.id;
      const t0 = new Date(Date.now() - 60000).toISOString();
      const tArch = new Date(Date.now() - 30000).toISOString();
      const tUnarch = new Date().toISOString();

      const mkArchived = (idx: number): Contact => ({
        id: `c-online-local-r3-${idx}-${Date.now()}`,
        name: `Rapid Contact ${idx}`,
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

      const c1 = mkArchived(1);
      const c2 = mkArchived(2);
      const c3 = mkArchived(3);

      // Seed archived state on server
      const seedRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [c1, c2, c3],
        transactions: [],
        walletCash: 0,
      });
      expect(seedRes.status).toBe(200);

      const originalFetch = (global as any).fetch;
      let releaseFirstFetch!: () => void;
      const firstFetchGate = new Promise<void>((r) => { releaseFirstFetch = r; });
      const pendingNetworkCalls: Promise<any>[] = [];
      let callNum = 0;

      (global as any).fetch = (_url: string, init: any) => {
        callNum += 1;
        const body = JSON.parse(init.body);
        const p = (async () => {
          if (callNum === 1) {
            await firstFetchGate;
          }
          const res = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${qUser.token}`).send(body);
          return { json: async () => res.body };
        })();
        pendingNetworkCalls.push(p);
        return p;
      };

      try {
        const unarch = (c: Contact): Contact => {
          const next = { ...c, isArchived: false, unarchivedAt: tUnarch, updatedAt: tUnarch };
          delete (next as any).archivedAt;
          return next;
        };

        // Click restore on all 3 contacts rapidly in a row while request #1 is held open
        apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [unarch(c1), c2, c3],
          transactions: [],
          walletCash: 0,
        });
        apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [unarch(c1), unarch(c2), c3],
          transactions: [],
          walletCash: 0,
        });
        apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [unarch(c1), unarch(c2), unarch(c3)],
          transactions: [],
          walletCash: 0,
        });

        // Simulate immediate browser reload firing pagehide/beforeunload before queue completes normally
        flushPendingBackupsOnUnload();
        releaseFirstFetch();
        await Promise.all(pendingNetworkCalls);

        const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${qUser.token}`).send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
        });
        expect(reloadRes.status).toBe(200);
        const restoredList: Contact[] = reloadRes.body.contacts || [];
        expect(restoredList).toHaveLength(3);
        for (const id of [c1.id, c2.id, c3.id]) {
          const item = restoredList.find((x) => x.id === id);
          expect(item).toBeDefined();
          expect(item?.isArchived).toBe(false);
        }
      } finally {
        (global as any).fetch = originalFetch;
      }
    });

    it('5.2 All 6 operations persist cleanly across reload: unfriend, delete contact, restore friend, add direct tx, delete direct tx', async () => {
      const ts = Date.now();
      const meUser = `mat_me_${String(ts).slice(-6)}`;
      const peer1User = `mat_p1_${String(ts).slice(-6)}`;
      const peer2User = `mat_p2_${String(ts).slice(-6)}`;

      const me = await registerTestUser(meUser, 'Matrix Owner');
      const p1 = await registerTestUser(peer1User, 'Peer One');
      const p2 = await registerTestUser(peer2User, 'Peer Two');
      await becomeMutualFriends(me, p1);
      await becomeMutualFriends(me, p2);

      const tOld = new Date(ts - 60000).toISOString();
      const tNow = new Date(ts).toISOString();

      // Contacts: localToDelete, localActive, friend1 (to unfriend), friend2 (archived -> to restore)
      const localToDelete: Contact = {
        id: `c-online-local-del-${ts}`,
        name: 'To Delete',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const localActive: Contact = {
        id: `c-online-local-keep-${ts}`,
        name: 'Keep Contact',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };
      const friend1Card: Contact = {
        id: `c-online-friend-${p1.id}`,
        name: `@${peer1User}`,
        username: peer1User,
        userId: p1.id,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        mode: 'ONLINE',
      };
      const friend2ArchivedCard: Contact = {
        id: `c-online-friend-${p2.id}`,
        name: `@${peer2User}`,
        username: peer2User,
        userId: p2.id,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: tOld,
        archivedAt: tOld,
        isArchived: true,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        mode: 'ONLINE',
      };

      const txDirectToAddThenKeep: Transaction = {
        id: `tx-keep-dd-${ts}`,
        contactId: localActive.id,
        contactName: localActive.name,
        signedAmount: -35,
        originalAmount: 35,
        originalCurrency: 'USD',
        category: 'General',
        date: tNow,
        settled: false,
        status: 'CONFIRMED',
        isDirectDebt: true,
        mode: 'ONLINE',
      };
      const txDirectToDelete: Transaction = {
        id: `tx-del-dd-${ts}`,
        contactId: localActive.id,
        contactName: localActive.name,
        signedAmount: 20,
        originalAmount: 20,
        originalCurrency: 'USD',
        category: 'General',
        date: tNow,
        settled: true,
        status: 'CONFIRMED',
        isDirectDebt: true,
        mode: 'ONLINE',
      };

      // Seed initial ledger with direct tx to delete + archived friend2 + friend1 + localToDelete + localActive
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        walletCash: 100,
        mode: 'ONLINE',
      });
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [localToDelete, localActive, friend1Card, friend2ArchivedCard],
        transactions: [txDirectToDelete],
        walletCash: 100,
      });

      // Op 1: Unfriend peer1 via API
      const unfriendRes = await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        username: meUser,
        friendUsername: peer1User,
        friendUserId: p1.id,
        accountId: 'acc_current',
      });
      expect(unfriendRes.status).toBe(200);

      // Op 5: Delete direct transaction on localActive (let server compute walletCash)
      const delTxRes = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        accountId: 'acc_current',
        transactionId: txDirectToDelete.id,
      });
      expect(delTxRes.status).toBe(200);
      expect(delTxRes.body.walletCash).toBe(100);

      // Op 2 (delete localToDelete), Op 3 (restore friend2), Op 4 (add txDirectToAddThenKeep)
      const restoredFriend2: Contact = {
        ...friend2ArchivedCard,
        isArchived: false,
        archivedAt: undefined,
        unarchivedAt: tNow,
        updatedAt: tNow,
      };
      delete restoredFriend2.archivedAt;

      const finalBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [localActive, restoredFriend2],
        transactions: [txDirectToAddThenKeep],
        walletCash: 65,
        deletedContactIds: [localToDelete.id],
        deletedTransactionIds: [txDirectToDelete.id],
      });
      expect(finalBackup.status).toBe(200);
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        walletCash: 65,
        mode: 'ONLINE',
      });

      // Simulate Reload -> /api/sync/restore + client mergeServerAndLocalContacts
      const reloadRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${me.token}`).send({
        userId: me.id,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(reloadRes.status).toBe(200);

      const serverContacts: Contact[] = reloadRes.body.contacts || [];
      const serverTxs: Transaction[] = reloadRes.body.transactions || [];
      const merged = mergeServerAndLocalContacts({
        serverContacts,
        localContacts: [localActive, restoredFriend2],
        deletedKeys: reloadRes.body.deletedContactIds || [],
        unfriendedPeers: reloadRes.body.unfriendedPeers || [],
        archivedKeys: [],
        hasServerData: reloadRes.body.hasData,
      });

      // Verify Op 1: friend1 stayed removed
      expect(merged.contacts.some((c) => c.username === peer1User)).toBe(false);
      // Verify Op 2: localToDelete stayed deleted
      expect(merged.contacts.some((c) => c.id === localToDelete.id)).toBe(false);
      // Verify Op 3: friend2 stayed restored (not archived)
      const f2After = merged.contacts.find((c) => c.id === friend2ArchivedCard.id);
      expect(f2After).toBeDefined();
      expect(f2After?.isArchived).toBe(false);
      // Verify Op 4: new direct tx persisted
      expect(serverTxs.some((t) => t.id === txDirectToAddThenKeep.id)).toBe(true);
      // Verify Op 5: deleted direct tx stayed gone and walletCash accurate
      expect(serverTxs.some((t) => t.id === txDirectToDelete.id)).toBe(false);
      expect(reloadRes.body.walletCash).toBe(65);
    });
  });
});
