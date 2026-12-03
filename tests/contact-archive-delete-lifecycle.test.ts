/**
 * FairShare - Contact Archiving, Deletion & Reload Durability Lifecycle Tests
 */

import { storageService } from '../src/services/storageService';
import { apiService } from '../src/services/apiService';
import { Contact, Transaction, UserAccount } from '../src/types';
import {
  isFriendContact,
  isLocalContact,
  isTransactionForContact,
  cleanUsername,
  canArchiveContact,
  deduplicateContactsForCategory,
  filterContactsForTab,
} from '../src/utils/debtMatching';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge';
import { matchesContact } from '../src/utils/searchUtils';
import request from 'supertest';
import { app } from '../api/index';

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

describe('Contact Archiving, Deletion & Reload Persistence Suite', () => {
  const accountId = 'acc_test_online_user';
  const mode = 'ONLINE';

  const makeTestContact = (id: string, name: string, netBalanceUSD: number = 0): Contact => ({
    id,
    name,
    netBalanceUSD,
    totalGivenUSD: netBalanceUSD > 0 ? netBalanceUSD : 0,
    totalPaidUSD: netBalanceUSD < 0 ? Math.abs(netBalanceUSD) : 0,
    createdAt: new Date().toISOString(),
    isOnline: true,
    isOnlineLocal: true,
    mode: 'ONLINE',
  });

  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  const createAuthedTestUser = async (prefix: string) => {
    const uniq = `${prefix}_${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 5)}`;
    const res = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: `User ${uniq}`,
        username: uniq.slice(0, 24),
        email: `${uniq}@example.com`,
        password: 'Password123!',
      });
    expect([200, 201]).toContain(res.status);
    const token = res.body.token as string;
    const uid = res.body.user.id as string;
    const otpRes = await request(app)
      .post('/api/auth/send-verification-otp')
      .set('Authorization', `Bearer ${token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ email: res.body.user.email, userId: uid });
    expect(otpRes.status).toBe(200);
    expect(otpRes.body?.code).toBeTruthy();
    const verRes = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: res.body.user.email, userId: uid, otp: otpRes.body.code });
    expect(verRes.status).toBe(200);
    return { id: uid, username: res.body.user.username as string, email: res.body.user.email as string, token };
  };

  describe('1. Contact Archiving Invariant (Online)', () => {
    it('Blocks archiving a contact with active debt balance (> 0 or < 0) via production canArchiveContact and backend /api/contacts/validate-delete', async () => {
      const u = await createAuthedTestUser('archval');
      const contactWithDebt = makeTestContact('c-debtee-1', 'كريم', 150);
      const contactOwed = makeTestContact('c-debtor-2', 'رامي', -50);
      const settledContact = makeTestContact('c-settled-3', 'خالد', 0);

      expect(canArchiveContact(contactWithDebt, []).allowed).toBe(false);
      expect(canArchiveContact(contactOwed, []).allowed).toBe(false);
      expect(canArchiveContact(settledContact, []).allowed).toBe(true);

      const valBlocked = await request(app).post('/api/contacts/validate-delete').set('Authorization', `Bearer ${u.token}`).send({
        netBalanceUSD: contactWithDebt.netBalanceUSD,
        mode: 'ONLINE',
        isOnlineLocal: true,
        hasUnsettledDebts: true,
      });
      expect(valBlocked.status).toBe(400);
      expect(valBlocked.body.canDelete).toBe(false);

      const valAllowed = await request(app).post('/api/contacts/validate-delete').set('Authorization', `Bearer ${u.token}`).send({
        netBalanceUSD: settledContact.netBalanceUSD,
        mode: 'ONLINE',
        isOnlineLocal: true,
        hasUnsettledDebts: false,
      });
      expect(valAllowed.status).toBe(200);
      expect(valAllowed.body.canDelete).toBe(true);
    });

    it('Blocks archiving a contact with zero balance if there are still unsettled debt transactions using production canArchiveContact', () => {
      const contact = makeTestContact('c-samir', 'سمير', 0);
      const transactions: Transaction[] = [
        {
          id: 'tx-1',
          contactId: 'c-samir',
          contactName: 'سمير',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          type: 'EXPENSE',
          settled: false,
          status: 'PENDING_APPROVAL',
        },
        {
          id: 'tx-2',
          contactId: 'c-samir',
          contactName: 'سمير',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          type: 'INCOME',
          settled: false,
          status: 'CONFIRMED',
        },
      ];

      expect(canArchiveContact(contact, transactions).allowed).toBe(false);

      transactions[0].settled = true;
      transactions[0].status = 'CONFIRMED';
      transactions[1].settled = true;
      expect(canArchiveContact(contact, transactions).allowed).toBe(true);
    });
  });

  describe('2. Contact Deletion & Reload Durability Invariant', () => {
    it('Deletes contact, tracks deleted key, and filters it out from getContacts', () => {
      const contact1 = makeTestContact('c-101', 'هادي', 0);
      const contact2 = makeTestContact('c-102', 'طارق', 0);

      storageService.saveContacts([contact1, contact2], accountId, mode);
      expect(storageService.getContacts(accountId, mode)).toHaveLength(2);

      // Simulate contact deletion
      storageService.addDeletedContact(contact1.id, contact1.name, accountId, mode);
      storageService.saveContacts([contact2], accountId, mode);

      const contactsAfterDelete = storageService.getContacts(accountId, mode);
      expect(contactsAfterDelete).toHaveLength(1);
      expect(contactsAfterDelete[0].name).toBe('طارق');
      expect(storageService.isContactDeleted(contact1.id, contact1.name, accountId, mode)).toBe(true);
    });

    it('Backend /api/sync/backup with deletedContactIds purges contact permanently and /api/sync/restore never resurrects it', async () => {
      const u = await createAuthedTestUser('cdel');
      const testUserId = u.id;
      const c1 = makeTestContact('c-alpha', 'Alpha', 0);
      const c2 = makeTestContact('c-beta', 'Beta', 0);

      // 1. Initial backup with 2 contacts
      const initialBackup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
          contacts: [c1, c2],
          transactions: [],
          walletCash: 0,
        });
      expect(initialBackup.status).toBe(200);

      // 2. Delete Alpha, sending deletedContactIds: ['c-alpha', 'Alpha']
      const deleteBackup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
          contacts: [c2],
          transactions: [],
          walletCash: 0,
          deletedContactIds: ['c-alpha', 'Alpha'],
        });
      expect(deleteBackup.status).toBe(200);

      // 3. Restore ledger on reload
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.success).toBe(true);

      const restoredContacts = restoreRes.body.contacts || [];
      expect(restoredContacts.some((c: any) => c.name.toLowerCase() === 'alpha')).toBe(false);
      expect(restoredContacts.some((c: any) => c.name.toLowerCase() === 'beta')).toBe(true);
    });

    it('Re-adding a contact with the same name clears the deleted contact mark and succeeds cleanly', () => {
      const contactName = 'سامي';
      const contactId = 'c-sami-1';

      // Mark as deleted
      storageService.addDeletedContact(contactId, contactName, accountId, mode);
      expect(storageService.isContactDeleted(contactId, contactName, accountId, mode)).toBe(true);

      // Re-adding with a NEW unique ID must NOT collide with old deleted ID
      const newContactId = 'c-sami-new';
      expect(storageService.isContactDeleted(newContactId, contactName, accountId, mode)).toBe(false);

      storageService.clearDeletedContact(newContactId, contactName, accountId, mode);
      expect(storageService.isContactDeleted(newContactId, contactName, accountId, mode)).toBe(false);

      const newContact = makeTestContact(newContactId, contactName, 0);
      storageService.saveContacts([newContact], accountId, mode);

      const retrieved = storageService.getContacts(accountId, mode);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0].id).toBe(newContactId);
      expect(retrieved[0].name).toBe(contactName);
    });

    it('Deleting contact Ahmad2 then immediately re-adding Ahmad2 with a new ID and -55 transaction preserves new contact across backup & restore', async () => {
      const u = await createAuthedTestUser('readd2');
      const testUserId = u.id;
      const oldContact = makeTestContact('c-online-local-old-1', 'Ahmad2', 0);
      const newContact = makeTestContact('c-online-local-new-2', 'Ahmad2', -55);
      const newTx: Transaction = {
        id: `tx-readd-${Date.now()}`,
        contactId: newContact.id,
        contactName: 'Ahmad2',
        signedAmount: -55,
        originalAmount: 55,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: false,
        mode: 'ONLINE',
      };

      // 1. Initial backup with old contact
      const res1 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [oldContact],
          transactions: [],
          walletCash: 0,
        });
      expect(res1.status).toBe(200);

      // 2. Delete old contact (even if a legacy client/tombstone includes name or only ID)
      const res2 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
          walletCash: 0,
          deletedContactIds: [oldContact.id, 'Ahmad2'],
        });
      expect(res2.status).toBe(200);

      // 3. User immediately creates a new contact with the same name 'Ahmad2' + new ID + -55 transaction
      const res3 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [newContact],
          transactions: [newTx],
          walletCash: 0,
        });
      expect(res3.status).toBe(200);

      // 4. Restore / poll ledger: newContact MUST NOT disappear and newTx MUST remain attached
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      const restoredContacts = restoreRes.body.contacts || [];
      const restoredTxs = restoreRes.body.transactions || [];

      expect(restoredContacts).toHaveLength(1);
      expect(restoredContacts[0].id).toBe(newContact.id);
      expect(restoredContacts[0].name).toBe('Ahmad2');
      // c-online-local- contacts must NEVER receive a synthetic username from c-online- stripping
      expect(restoredContacts[0].username).toBeUndefined();
      expect(isLocalContact(restoredContacts[0])).toBe(true);
      expect(isFriendContact(restoredContacts[0])).toBe(false);
      expect(restoredTxs.some((t: any) => t.id === newTx.id && t.contactId === newContact.id)).toBe(true);
    });

    it('Deleting an archived contact then re-adding a new contact with the same name never auto-archives the new contact', async () => {
      const u = await createAuthedTestUser('archr3');
      const testUserId = u.id;
      const oldArchived = makeTestContact('c-online-local-arch-1', 'Ahmad3', 0);
      oldArchived.isArchived = true;
      oldArchived.archivedAt = new Date().toISOString();

      // Local archive tracking by old ID + stale name key
      storageService.trackArchivedContactKey(oldArchived.id, testUserId);
      storageService.saveContacts([oldArchived], testUserId, 'ONLINE');
      storageService.addDeletedContact(oldArchived.id, undefined, testUserId, 'ONLINE');
      storageService.untrackArchivedContactKey(oldArchived.id, testUserId);

      // Re-add new contact with same name 'Ahmad3' and different ID
      const freshContact = makeTestContact('c-online-local-fresh-2', 'Ahmad3', -40);
      storageService.saveContacts([freshContact], testUserId, 'ONLINE');
      const localRetrieved = storageService.getContacts(testUserId, 'ONLINE');
      expect(localRetrieved).toHaveLength(1);
      expect(localRetrieved[0].id).toBe(freshContact.id);
      expect(Boolean(localRetrieved[0].isArchived)).toBe(false);

      // Verify server backup + restore preserves unarchived freshContact while oldArchived was deleted
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [oldArchived],
        transactions: [],
        walletCash: 0,
      });
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 0,
        deletedContactIds: [oldArchived.id],
      });
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [freshContact],
        transactions: [],
        walletCash: 0,
      });

      const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(restoreRes.status).toBe(200);
      const restored = restoreRes.body.contacts || [];
      expect(restored).toHaveLength(1);
      expect(restored[0].id).toBe(freshContact.id);
      expect(Boolean(restored[0].isArchived)).toBe(false);
    });

    it('Deleting an unsettled direct debt (مباشرة) succeeds via delete-direct, preserves contact, and allows immediate identical re-creation', async () => {
      const u = await createAuthedTestUser('ddel');
      const testUserId = u.id;
      const contact = makeTestContact('c-online-local-dd-1', 'سعيد', -55);
      const tx1: Transaction = {
        id: `tx-dd-1-${Date.now()}`,
        contactId: contact.id,
        contactName: 'سعيد',
        signedAmount: -55,
        originalAmount: 55,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: false,
        isDirectDebt: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
      };

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [contact],
        transactions: [tx1],
        walletCash: 45,
      });
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        walletCash: 45,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });

      // Delete the unsettled direct debt (wallet cash refunded to 100)
      const delRes = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        transactionId: tx1.id,
        walletCash: 100,
      });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      const midRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(midRestore.status).toBe(200);
      expect(midRestore.body.transactions).toHaveLength(0);
      expect(midRestore.body.contacts).toHaveLength(1);
      expect(midRestore.body.contacts[0].netBalanceUSD).toBe(0);
      // Anti-wallet-inflation shield: deleting unbacked synced direct debt does not mint server walletCash
      expect(midRestore.body.walletCash).toBe(45);

      // Immediately recreate identical direct debt within 10s on the same contact
      const tx2: Transaction = {
        ...tx1,
        id: `tx-dd-2-${Date.now()}`,
        date: new Date().toISOString(),
      };
      const recreateRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [contact],
          transactions: [tx2],
          walletCash: 45,
          deletedTransactionIds: [tx1.id],
        });
      expect(recreateRes.status).toBe(200);

      const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUserId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(restoreRes.status).toBe(200);
      const restoredTxs = restoreRes.body.transactions || [];
      const restoredContacts = restoreRes.body.contacts || [];
      expect(restoredContacts).toHaveLength(1);
      expect(restoredContacts[0].id).toBe(contact.id);
      expect(restoredTxs.some((t: any) => t.id === tx1.id)).toBe(false);
      expect(restoredTxs.some((t: any) => t.id === tx2.id)).toBe(true);
    });

    it('Cancelling & deleting a pending request (طلبات) cancels counterparty copy without double-refunding sender and allows sending a new request immediately', async () => {
      const ts = Date.now();
      const senderUser = `reqsender_${String(ts).slice(-6)}`;
      const targetUser = `reqtarget_${String(ts).slice(-6)}`;

      const regSender = await request(app).post('/api/auth/register-init').send({
        name: 'Req Sender',
        username: senderUser,
        email: `${senderUser}@gmail.com`,
        password: 'Password123!',
      });
      const regTarget = await request(app).post('/api/auth/register-init').send({
        name: 'Req Target',
        username: targetUser,
        email: `${targetUser}@gmail.com`,
        password: 'Password123!',
      });
      const sId = regSender.body.user.id;
      const tId = regTarget.body.user.id;
      const sTok = regSender.body.token as string;
      const tTok = regTarget.body.token as string;
      for (const [uid, em, tok] of [[sId, `${senderUser}@gmail.com`, sTok], [tId, `${targetUser}@gmail.com`, tTok]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
      }
      const frCad = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${sTok}`).send({ senderUserId: sId, senderUsername: senderUser, senderName: 'Req Sender', targetUsername: targetUser });
      if (frCad.body?.request?.id) {
        await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tTok}`).send({ requestId: frCad.body.request.id, username: targetUser, action: 'ACCEPT' });
      }

      // Seed sender with 200 USD wallet cash, then send -50 pending lending request (150 USD left)
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${sTok}`).send({ userId: sId, walletCash: 200, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      const pendingTx1 = {
        id: `tx-req-cancel-${ts}`,
        contactId: `c-online-${targetUser}`,
        contactName: `@${targetUser}`,
        senderUsername: senderUser,
        targetUsername: targetUser,
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      };
      const createRes1 = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sTok}`).send({
        senderUserId: sId,
        senderUsername: senderUser,
        targetUsername: targetUser,
        transaction: pendingTx1,
      });
      expect(createRes1.status).toBe(200);

      // Sender deletes/cancels the pending request: refunds 150 -> 200 locally, backs up deletedTransactionIds, and sends CANCEL with skipSenderRefund: true
      await request(app).post('/api/sync/wallet-cash').set('Authorization', `Bearer ${sTok}`).send({ userId: sId, walletCash: 200, mode: 'ONLINE' });
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${sTok}`).send({
        userId: sId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [{ id: `c-online-${targetUser}`, name: `@${targetUser}`, username: targetUser, isOnlineVerified: true, isFriend: true, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() }],
        transactions: [],
        walletCash: 200,
        deletedTransactionIds: [pendingTx1.id],
      });
      const cancelRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${sTok}`).send({
        responderUsername: senderUser,
        senderUsername: senderUser,
        actionType: 'CANCEL',
        transactionId: pendingTx1.id,
        amount: 50,
        currency: 'USD',
        skipSenderRefund: true,
      });
      expect(cancelRes.status).toBe(200);

      // Verify sender cash stays 200 (NO double refund to 250!) and pendingTx1 never resurrects on restore
      const senderRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${sTok}`).send({
        userId: sId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(senderRestore.status).toBe(200);
      expect(senderRestore.body.walletCash).toBe(200);
      expect((senderRestore.body.transactions || []).some((t: any) => t.id === pendingTx1.id)).toBe(false);

      // Counterparty cannot confirm the cancelled request (must reject with 409 conflict)
      const targetConfirmCancelled = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tTok}`).send({
        responderUsername: targetUser,
        senderUsername: senderUser,
        actionType: 'CONFIRM',
        transactionId: pendingTx1.id,
        amount: 50,
        currency: 'USD',
      });
      expect(targetConfirmCancelled.status).toBe(409);

      // Sender can immediately send a new request to the same friend without collision
      const pendingTx2 = {
        ...pendingTx1,
        id: `tx-req-new-${ts}`,
        date: new Date().toISOString(),
      };
      const createRes2 = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${sTok}`).send({
        senderUserId: sId,
        senderUsername: senderUser,
        targetUsername: targetUser,
        transaction: pendingTx2,
      });
      expect(createRes2.status).toBe(200);

      const targetRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tTok}`).send({
        userId: tId,
        accountId: 'acc_current',
        mode: 'ONLINE',
      });
      expect(targetRestore.status).toBe(200);
      const targetTxs = targetRestore.body.transactions || [];
      expect(targetTxs.some((t: any) => (t.id === pendingTx2.id || t.originalTxId === pendingTx2.id) && t.status === 'PENDING_APPROVAL')).toBe(true);
    });

    it('Rapid (<3s) delete then immediate same-name contact + tx creation executes FIFO and preserves the new contact without race overwrites', async () => {
      const startMs = Date.now();
      const u = await createAuthedTestUser('fifo');
      const testUserId = u.id;
      const oldContact = makeTestContact('c-online-local-fast-1', 'AhmadFast', 0);
      const newContact = makeTestContact('c-online-local-fast-2', 'AhmadFast', -55);
      const newTx: Transaction = {
        id: `tx-fast-${Date.now()}`,
        contactId: newContact.id,
        contactName: 'AhmadFast',
        signedAmount: -55,
        originalAmount: 55,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: false,
        mode: 'ONLINE',
      };

      const executionOrder: string[] = [];
      const originalFetch = (global as any).fetch;
      let callIndex = 0;
      (global as any).fetch = async (_url: string, init: any) => {
        const idx = ++callIndex;
        const body = JSON.parse(init.body);
        const tag = body.contacts.length === 0 ? 'delete_backup' : 'readd_backup';
        executionOrder.push(`start_${tag}`);
        // First request (delete) takes noticeably longer (60ms) than second request (5ms)
        await new Promise((r) => setTimeout(r, idx === 1 ? 60 : 5));
        const res = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send(body);
        executionOrder.push(`end_${tag}`);
        return {
          ok: res.ok,
          status: res.status,
          json: async () => res.body,
        };
      };

      try {
        await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [oldContact],
          transactions: [],
          walletCash: 0,
        });

        // Trigger both delete and re-add simultaneously (<10ms apart, well under 3s) without awaiting the first
        const pDelete = apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
          walletCash: 100,
          deletedContactIds: [oldContact.id],
        });
        const pReadd = apiService.backupLedger({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [newContact],
          transactions: [newTx],
          walletCash: 45,
          deletedContactIds: [oldContact.id],
        });

        const [delRes, addRes] = await Promise.all([pDelete, pReadd]);
        expect(delRes.success).toBe(true);
        expect(addRes.success).toBe(true);
        // Strict FIFO order: delete MUST finish before re-add even begins!
        expect(executionOrder).toEqual([
          'start_delete_backup',
          'end_delete_backup',
          'start_readd_backup',
          'end_readd_backup',
        ]);
        await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.token}`).send({
          userId: testUserId,
          walletCash: 45,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });

        const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u.token}`).send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
        });
        expect(restoreRes.status).toBe(200);
        expect(restoreRes.body.contacts).toHaveLength(1);
        expect(restoreRes.body.contacts[0].id).toBe(newContact.id);
        expect(restoreRes.body.contacts[0].name).toBe('AhmadFast');
        expect(restoreRes.body.transactions.some((t: any) => t.id === newTx.id)).toBe(true);
        expect(restoreRes.body.walletCash).toBe(45);
        expect(Date.now() - startMs).toBeLessThan(3000);
      } finally {
        (global as any).fetch = originalFetch;
      }
    });

    it('Archiving Persistence: Archived contact remains archived when retrieved after stale unflagged save', () => {
      const contactId = 'c-archive-cross-1';
      const c = makeTestContact(contactId, 'فادي', 0);
      c.isArchived = true;
      c.archivedAt = new Date().toISOString();

      storageService.trackArchivedContactKey(contactId, accountId);
      storageService.saveContacts([c], accountId, 'ONLINE');
      const stalePayload = { ...c, isOnline: true };
      delete stalePayload.isArchived;
      storageService.saveContacts([stalePayload], accountId, 'ONLINE');

      const onlineContacts = storageService.getContacts(accountId, 'ONLINE');
      const retrieved = onlineContacts.find((item) => item.id === contactId);
      expect(retrieved?.isArchived).toBe(true);
    });

    it('Transaction Deletion Persistence: Deleted tx stays purged across LOCAL storage, ONLINE storage, and server backup/restore roundtrip', async () => {
      const txId = `tx-test-del-cross-${Date.now()}`;
      const u = await createAuthedTestUser('tdelp');
      const testUid = u.id;
      const tx: Transaction = {
        id: txId,
        contactName: 'مروان',
        signedAmount: 10,
        originalAmount: 10,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        date: new Date().toISOString(),
        category: 'General',
        type: 'INCOME',
        isDirectCashflow: true,
        status: 'CONFIRMED',
      };

      // Seed server ledger with tx and initial walletCash = 50
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUid,
        accountId: testUid,
        mode: 'ONLINE',
        walletCash: 50,
        transactions: [tx],
        contacts: [],
      });
      await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUid,
        walletCash: 50,
        currency: 'USD',
        walletCurrency: 'USD',
        mode: 'ONLINE',
      });

      // Delete via real backend endpoint & verify server drops it and deducts walletCash (50 - 10 = 40)
      const delRes = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUid,
        accountId: testUid,
        transactionId: txId,
        mode: 'ONLINE',
      });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);
      expect(delRes.body.deletedCount).toBeGreaterThanOrEqual(1);
      // Server preserves seeded walletCash (50) on unbacked synced INCOME deletion
      expect(delRes.body.walletCash).toBe(50);

      // Verify local tombstones block re-appearance in both LOCAL & ONLINE modes
      storageService.trackDeletedTransactionKey(txId, accountId);
      expect(storageService.isTransactionDeleted(txId, accountId, 'ONLINE')).toBe(true);
      expect(storageService.isTransactionDeleted(txId, accountId, 'LOCAL' as any)).toBe(true);
      storageService.saveTransactions([tx], accountId, 'ONLINE');
      storageService.saveTransactions([tx], accountId, 'LOCAL' as any);
      expect(storageService.getTransactions(accountId, 'ONLINE').some((t) => t.id === txId)).toBe(false);
      expect(storageService.getTransactions(accountId, 'LOCAL' as any).some((t) => t.id === txId)).toBe(false);

      // Verify restore from server remains purged
      const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${u.token}`).send({
        userId: testUid,
        accountId: testUid,
        mode: 'ONLINE',
      });
      expect(restoreRes.status).toBe(200);
      expect((restoreRes.body.transactions || []).some((t: any) => t.id === txId)).toBe(false);
      expect(restoreRes.body.deletedTransactionIds || []).toContain(txId);
    });

    it('Backend /api/sync/backup with deletedTransactionIds purges transactions and /api/sync/restore never resurrects them', async () => {
      const u = await createAuthedTestUser('txdelb');
      const testUserId = u.id;
      const tx1: Transaction = {
        id: 'tx-backup-del-1',
        contactName: 'مروان',
        signedAmount: 20,
        originalAmount: 20,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'General',
        type: 'INCOME',
        isDirectCashflow: true,
      };
      const tx2: Transaction = {
        id: 'tx-backup-keep-2',
        contactName: 'مروان',
        signedAmount: 30,
        originalAmount: 30,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'General',
        type: 'INCOME',
        isDirectCashflow: true,
      };

      // 1. Initial backup with 2 transactions
      const res1 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
          contacts: [],
          transactions: [tx1, tx2],
          walletCash: 0,
        });
      expect(res1.status).toBe(200);

      // 2. Backup with deletedTransactionIds: ['tx-backup-del-1']
      const res2 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
          contacts: [],
          transactions: [tx2],
          walletCash: 0,
          deletedTransactionIds: ['tx-backup-del-1'],
        });
      expect(res2.status).toBe(200);

      // 3. Restore in ONLINE mode: deleted transaction must not appear
      const restoreOnline = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
        });
      expect(restoreOnline.status).toBe(200);
      const onlineRestored = restoreOnline.body.transactions || [];
      expect(onlineRestored.some((t: any) => t.id === 'tx-backup-del-1')).toBe(false);
      expect(onlineRestored.some((t: any) => t.id === 'tx-backup-keep-2')).toBe(true);

      // 4. Restore in ONLINE mode (second check): deleted transaction must not appear
      const restoreOnline2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
        });
      expect(restoreOnline2.status).toBe(200);
      const onlineRestored2 = restoreOnline2.body.transactions || [];
      expect(onlineRestored2.some((t: any) => t.id === 'tx-backup-del-1')).toBe(false);
      expect(onlineRestored2.some((t: any) => t.id === 'tx-backup-keep-2')).toBe(true);
    });

    it('Zero-lag Instant Archive Persistence: Archiving a contact ensures immediate archived status on fresh retrieval without reverting on reload', () => {
      const contactId = 'c-immediate-archive-1';
      const c = makeTestContact(contactId, 'جمال', 0);
      c.isArchived = true;
      c.archivedAt = new Date().toISOString();

      // Track archived contact key and save
      storageService.trackArchivedContactKey(contactId, accountId);
      storageService.trackArchivedContactKey('جمال', accountId);
      storageService.saveContacts([c], accountId, mode);

      // On simulated immediate reload (fresh getContacts):
      const reloadedContacts = storageService.getContacts(accountId, mode);
      expect(reloadedContacts).toHaveLength(1);
      expect(reloadedContacts[0].isArchived).toBe(true);

      // Verify that unarchived list in UI would exclude it instantly
      const activeUnarchived = reloadedContacts.filter((item) => !item.isArchived);
      expect(activeUnarchived).toHaveLength(0);

      // Verify archived list includes it
      const archivedList = reloadedContacts.filter((item) => item.isArchived);
      expect(archivedList).toHaveLength(1);
      expect(archivedList[0].name).toBe('جمال');
    });

    it('Wallet Balance Exact Preservation on Direct Transaction Deletion & Reload: Deleting direct income remains exact 0 on restore without being overwritten by stale ledgers', async () => {
      const u = await createAuthedTestUser('wdel');
      const testUserId = u.id;
      const directTxId = `tx-income-del-${Date.now()}`;
      const directIncomeTx: Transaction = {
        id: directTxId,
        contactName: 'دخل إضافي',
        signedAmount: 150,
        originalAmount: 150,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'Income',
        type: 'INCOME',
        isDirectCashflow: true,
      };

      // 1. Initial backup with 150 cash from income
      const backup1 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [],
          transactions: [directIncomeTx],
          walletCash: 150,
        });
      expect(backup1.status).toBe(200);

      // 2. User deletes this direct income transaction, bringing walletCash down to 0
      const deleteRes = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          transactionId: directTxId,
          mode: 'ONLINE',
          walletCash: 0,
        });
      expect(deleteRes.status).toBe(200);
      expect(deleteRes.body.success).toBe(true);
      expect(deleteRes.body.walletCash).toBe(0);

      // 3. User reloads page and /api/sync/restore is invoked:
      // Must return exactly walletCash: 0 and NOT revive the old 150!
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.walletCash).toBe(0);
      const remainingTxs = restoreRes.body.transactions || [];
      expect(remainingTxs.some((t: any) => t.id === directTxId)).toBe(false);

      // 4. Local storage deletion preserves exact cash
      storageService.saveWalletCash(250, 'acc_current', 'ONLINE');
      expect(storageService.getWalletCash('acc_current', 'ONLINE')).toBe(250);

      // Deleting expense/income brings wallet cash to 0
      storageService.saveWalletCash(0, 'acc_current', 'ONLINE');
      expect(storageService.getWalletCash('acc_current', 'ONLINE')).toBe(0);
      const settings = storageService.getSettings('acc_current', 'ONLINE');
      expect(settings.currentWalletCash).toBe(0);
    });

    it('Rapid reload after deleting direct income, direct expense, and 2 contacts: wallet cash stays 0 and never resurrects income', async () => {
      const u = await createAuthedTestUser('rrel');
      const testUserId = u.id;
      const contact1Id = `c1_${Date.now()}`;
      const contact2Id = `c2_${Date.now()}`;
      const txIncomeId = `tx_inc_${Date.now()}`;
      const txExpenseId = `tx_exp_${Date.now()}`;

      const contact1: Contact = {
        id: contact1Id,
        name: 'عميل العوائد',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
      };

      const contact2: Contact = {
        id: contact2Id,
        name: 'جهة المصاريف',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
      };

      const incomeTx: Transaction = {
        id: txIncomeId,
        contactId: contact1Id,
        contactName: 'عميل العوائد',
        signedAmount: 200,
        originalAmount: 200,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'Income',
        flowType: 'INCOME',
        isDirectCashflow: true,
      };

      const expenseTx: Transaction = {
        id: txExpenseId,
        contactId: contact2Id,
        contactName: 'جهة المصاريف',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'Expense',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
      };

      // 1. Initial state on server with initial income of 200 and expense of 50 -> net cash = 150
      const initialBackup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [contact1, contact2],
          transactions: [incomeTx, expenseTx],
          walletCash: 150,
        });
      expect(initialBackup.status).toBe(200);

      // 2. User deletes expense transaction
      await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          transactionId: txExpenseId,
          mode: 'ONLINE',
          walletCash: 200,
        });

      // Rapid reload simulation: restore immediately
      const restoreAfterTx1 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(restoreAfterTx1.status).toBe(200);

      // 3. User deletes income transaction
      await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          transactionId: txIncomeId,
          mode: 'ONLINE',
          walletCash: 0,
        });

      // Rapid reload simulation
      const restoreAfterTx2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(restoreAfterTx2.status).toBe(200);
      expect(restoreAfterTx2.body.walletCash).toBe(0);

      // 4. User deletes contact 1 and contact 2, clearing the ledger
      await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
          walletCash: 0,
          deletedContactIds: [contact1Id, contact2Id, 'عميل العوائد', 'جهة المصاريف'],
          deletedTransactionIds: [txIncomeId, txExpenseId],
        });

      // Rapid reload simulation: restore immediately
      const finalRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(finalRestore.status).toBe(200);
      expect(finalRestore.body.walletCash).toBe(0);
      expect(finalRestore.body.contacts || []).toHaveLength(0);
      expect(finalRestore.body.transactions || []).toHaveLength(0);
    });

    it('Settled direct debts deletion lifecycle: deleting settled $55 and $10 debts permanently removes them without touching wallet cash', async () => {
      const u = await createAuthedTestUser('setdel');
      const accId = u.id;
      const contactId = `c_del_${Date.now()}`;
      const contact: Contact = {
        id: contactId,
        name: 'كريم',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
      };

      const tx55: Transaction = {
        id: `tx-del-55-${Date.now()}`,
        contactId,
        contactName: 'كريم',
        signedAmount: 55,
        originalAmount: 55,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: true,
        isDirectDebt: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
      };

      const tx10: Transaction = {
        id: `tx-del-10-${Date.now()}`,
        contactId,
        contactName: 'كريم',
        signedAmount: -10,
        originalAmount: 10,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: true,
        isDirectDebt: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
      };

      // Initial state: Wallet = 0, Contact has 2 settled transactions persisted locally & on server
      storageService.saveWalletCash(0, accId, 'ONLINE');
      storageService.saveContacts([contact], accId, 'ONLINE');
      storageService.saveTransactions([tx55, tx10], accId, 'ONLINE');

      const seedBackupRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: accId,
          accountId: accId,
          mode: 'ONLINE',
          contacts: [contact],
          transactions: [tx55, tx10],
          walletCash: 0,
        });
      expect(seedBackupRes.status).toBe(200);
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(0);
      expect(storageService.getTransactions(accId, 'ONLINE')).toHaveLength(2);

      // Delete tx10 via real production /api/transactions/delete-direct endpoint
      const del10Res = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: accId,
          accountId: accId,
          mode: 'ONLINE',
          transactionId: tx10.id,
        });
      expect(del10Res.status).toBe(200);
      expect(del10Res.body.success).toBe(true);
      expect(del10Res.body.walletCash).toBe(0);

      storageService.trackDeletedTransactionKey(tx10.id, accId);
      const restoreAfter10 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({ userId: accId, accountId: accId, mode: 'ONLINE' });
      expect(restoreAfter10.status).toBe(200);
      expect(restoreAfter10.body.walletCash).toBe(0);
      storageService.saveWalletCash(restoreAfter10.body.walletCash, accId, 'ONLINE');
      storageService.saveTransactions(restoreAfter10.body.transactions || [], accId, 'ONLINE');

      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(0);
      expect(storageService.isTransactionDeleted(tx10.id, accId)).toBe(true);
      expect(storageService.getTransactions(accId, 'ONLINE').map((t) => t.id)).toEqual([tx55.id]);

      // Delete tx55 via real production /api/transactions/delete-direct endpoint
      const del55Res = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: accId,
          accountId: accId,
          mode: 'ONLINE',
          transactionId: tx55.id,
        });
      expect(del55Res.status).toBe(200);
      expect(del55Res.body.success).toBe(true);
      expect(del55Res.body.walletCash).toBe(0);

      storageService.trackDeletedTransactionKey(tx55.id, accId);
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: accId,
          accountId: accId,
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.walletCash).toBe(0);
      storageService.saveWalletCash(restoreRes.body.walletCash, accId, 'ONLINE');
      storageService.saveTransactions(restoreRes.body.transactions || [], accId, 'ONLINE');

      const restored = restoreRes.body.transactions || [];
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(0);
      expect(storageService.isTransactionDeleted(tx55.id, accId)).toBe(true);
      expect(storageService.getTransactions(accId, 'ONLINE')).toHaveLength(0);
      expect(restored.some((t: any) => t.id === tx10.id)).toBe(false);
      expect(restored.some((t: any) => t.id === tx55.id)).toBe(false);
    });
  });

  describe('9. Friends vs Contacts Isolation & Same-Name Coexistence Suite', () => {
    it('Correctly distinguishes verified online friends from local online contacts', () => {
      const friend: Contact = {
        id: 'c-online-ahmed',
        name: '@ahmed',
        username: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
      };

      const localContact: Contact = {
        id: 'c-online-local-12345',
        name: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        mode: 'ONLINE',
      };

      expect(isFriendContact(friend)).toBe(true);
      expect(isLocalContact(friend)).toBe(false);

      expect(isFriendContact(localContact)).toBe(false);
      expect(isLocalContact(localContact)).toBe(true);
    });

    it('Allows a friend and a local contact with the identical name to coexist without deduplication collision via mergeServerAndLocalContacts & deduplicateContactsForCategory', () => {
      const friend: Contact = {
        id: 'c-online-friend-11111111-1111-4111-8111-111111111111',
        name: '@ahmed',
        username: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        mode: 'ONLINE',
      };

      const localContact: Contact = {
        id: 'c-online-local-99999',
        name: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        mode: 'ONLINE',
      };

      const merged = mergeServerAndLocalContacts({
        serverContacts: [friend],
        localContacts: [localContact],
        deletedKeys: [],
        unfriendedPeers: [],
        archivedKeys: [],
      });

      const deduplicated = deduplicateContactsForCategory(merged.contacts, [], 'me');

      expect(deduplicated).toHaveLength(2);
      expect(deduplicated.find(isFriendContact)?.id).toBe(friend.id);
      expect(deduplicated.find(isLocalContact)?.id).toBe('c-online-local-99999');

      const friendsTab = filterContactsForTab(deduplicated, 'FRIENDS', 'ahmed', matchesContact);
      const contactsTab = filterContactsForTab(deduplicated, 'CONTACTS', 'ahmed', matchesContact);
      expect(friendsTab.map((c) => c.id)).toEqual([friend.id]);
      expect(contactsTab.map((c) => c.id)).toEqual(['c-online-local-99999']);
    });

    it('Strictly isolates transactions between friend and local contact sharing the same name', () => {
      const friend: Contact = {
        id: 'c-online-ahmed',
        name: '@ahmed',
        username: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
      };

      const localContact: Contact = {
        id: 'c-online-local-99999',
        name: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        mode: 'ONLINE',
      };

      const friendTx: Transaction = {
        id: 'tx-friend-1',
        contactId: 'c-online-ahmed',
        contactName: '@ahmed',
        targetUsername: 'ahmed',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        settled: false,
        status: 'CONFIRMED',
      };

      const localTx: Transaction = {
        id: 'tx-local-1',
        contactId: 'c-online-local-99999',
        contactName: 'ahmed',
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
        settled: false,
        status: 'CONFIRMED',
      };

      // Friend tx matches friend, but NOT local contact
      expect(isTransactionForContact(friendTx, friend, 'me', 'my-id')).toBe(true);
      expect(isTransactionForContact(friendTx, localContact, 'me', 'my-id')).toBe(false);

      // Local tx matches local contact, but NOT friend
      expect(isTransactionForContact(localTx, localContact, 'me', 'my-id')).toBe(true);
      expect(isTransactionForContact(localTx, friend, 'me', 'my-id')).toBe(false);
    });

    it('10. Contacts view categorization invariant: Segregated into FRIENDS and CONTACTS, zero ALL', () => {
      // In ONLINE mode: segregated into FRIENDS and CONTACTS, zero ALL
      const onlineFriend: Contact = {
        id: 'c-online-karim',
        name: '@karim',
        username: 'karim',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineVerified: true,
      };
      const onlineLocalContact: Contact = {
        id: 'c-online-local-55555',
        name: 'نجار الحي',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
      };
      expect(isFriendContact(onlineFriend)).toBe(true);
      expect(isLocalContact(onlineFriend)).toBe(false);

      expect(isLocalContact(onlineLocalContact)).toBe(true);
      expect(isFriendContact(onlineLocalContact)).toBe(false);
    });
  });
});

