/**
 * FairShare - Contact Archiving, Deletion & Reload Durability Lifecycle Tests
 */

import { storageService } from '../src/services/storageService';
import { offlineVaultService } from '../src/services/offlineVaultService';
import { Contact, Transaction, UserAccount } from '../src/types';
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
  const accountId = 'acc_test_offline_user';
  const mode = 'OFFLINE';

  const makeTestContact = (id: string, name: string, netBalanceUSD: number = 0): Contact => ({
    id,
    name,
    netBalanceUSD,
    totalGivenUSD: netBalanceUSD > 0 ? netBalanceUSD : 0,
    totalPaidUSD: netBalanceUSD < 0 ? Math.abs(netBalanceUSD) : 0,
    createdAt: new Date().toISOString(),
  });

  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  describe('1. Contact Archiving Invariant (Offline & Online)', () => {
    it('Blocks archiving a contact with active debt balance (> 0 or < 0)', () => {
      const contactWithDebt = makeTestContact('c-debtee-1', 'كريم', 150);
      const contactOwed = makeTestContact('c-debtor-2', 'رامي', -50);
      const settledContact = makeTestContact('c-settled-3', 'خالد', 0);

      // Guard check function as implemented in App.tsx
      const canArchive = (contact: Contact, transactions: Transaction[]) => {
        const hasUnsettledDebt = transactions.some(
          (tx) =>
            (tx.contactId === contact.id || tx.contactName.toLowerCase() === contact.name.toLowerCase()) &&
            !tx.settled &&
            !tx.isDirectCashflow &&
            tx.signedAmount !== 0 &&
            tx.status !== 'REJECTED'
        );
        return Math.abs(contact.netBalanceUSD || 0) <= 0.01 && !hasUnsettledDebt;
      };

      expect(canArchive(contactWithDebt, [])).toBe(false);
      expect(canArchive(contactOwed, [])).toBe(false);
      expect(canArchive(settledContact, [])).toBe(true);
    });

    it('Blocks archiving a contact with zero balance if there are still unsettled debt transactions', () => {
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

      const canArchive = (c: Contact, txs: Transaction[]) => {
        const hasUnsettledDebt = txs.some(
          (tx) =>
            (tx.contactId === c.id || tx.contactName.toLowerCase() === c.name.toLowerCase()) &&
            !tx.settled &&
            !tx.isDirectCashflow &&
            tx.signedAmount !== 0 &&
            tx.status !== 'REJECTED'
        );
        return Math.abs(c.netBalanceUSD || 0) <= 0.01 && !hasUnsettledDebt;
      };

      expect(canArchive(contact, transactions)).toBe(false);

      // Once all transactions are marked settled
      transactions[0].settled = true;
      transactions[1].settled = true;
      expect(canArchive(contact, transactions)).toBe(true);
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

    it('Prevents offlineVaultService.checkAndAutoRestore from resurrecting deleted contact after reload', async () => {
      const contact = makeTestContact('c-solo', 'وحيد', 0);
      const testAccount: UserAccount = {
        id: accountId,
        name: 'حسابي',
        avatarColor: 'bg-emerald-600',
        mode: 'OFFLINE',
        createdAt: new Date().toISOString(),
        isCurrent: true,
      };

      // Initial state: 1 contact
      storageService.saveAccounts([testAccount]);
      storageService.setActiveAccount(accountId);
      storageService.saveContacts([contact], accountId, 'OFFLINE');
      storageService.saveTransactions([], accountId, 'OFFLINE');

      // Sync to secret vault
      await offlineVaultService.syncToVault();

      // Now user deletes the only contact
      storageService.addDeletedContact(contact.id, contact.name, accountId, 'OFFLINE');
      storageService.saveContacts([], accountId, 'OFFLINE');
      await offlineVaultService.syncToVault();

      // Simulate Page Reload (App reboots, checkAndAutoRestore is called with empty contacts)
      const restoreResult = await offlineVaultService.checkAndAutoRestore();
      expect(restoreResult.restored).toBe(false);
      expect(restoreResult.reason).toBe('EXISTING_DATA_FOUND');

      const reloadedContacts = storageService.getContacts(accountId, 'OFFLINE');
      expect(reloadedContacts).toHaveLength(0);
    });

    it('Backend /api/sync/backup with deletedContactIds purges contact permanently and /api/sync/restore never resurrects it', async () => {
      const testUserId = `user_del_test_${Date.now()}`;
      const c1 = makeTestContact('c-alpha', 'Alpha', 0);
      const c2 = makeTestContact('c-beta', 'Beta', 0);

      // 1. Initial backup with 2 contacts
      const initialBackup = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
          contacts: [c1, c2],
          transactions: [],
          walletCash: 0,
        });
      expect(initialBackup.status).toBe(200);

      // 2. Delete Alpha, sending deletedContactIds: ['c-alpha', 'Alpha']
      const deleteBackup = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
          contacts: [c2],
          transactions: [],
          walletCash: 0,
          deletedContactIds: ['c-alpha', 'Alpha'],
        });
      expect(deleteBackup.status).toBe(200);

      // 3. Restore ledger on reload
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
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

      // Clear deleted mark on re-add
      const newContactId = 'c-sami-new';
      storageService.clearDeletedContact(newContactId, contactName, accountId, mode);
      expect(storageService.isContactDeleted(newContactId, contactName, accountId, mode)).toBe(false);

      const newContact = makeTestContact(newContactId, contactName, 0);
      storageService.saveContacts([newContact], accountId, mode);

      const retrieved = storageService.getContacts(accountId, mode);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0].name).toBe(contactName);
    });

    it('Cross-mode Archiving Persistence: Archived contact remains archived when retrieved across modes', () => {
      const contactId = 'c-archive-cross-1';
      const c = makeTestContact(contactId, 'فادي', 0);
      c.isArchived = true;
      c.archivedAt = new Date().toISOString();

      storageService.trackArchivedContactKey(contactId, accountId);
      storageService.saveContacts([c], accountId, 'OFFLINE');
      storageService.saveContacts([{ ...c, isArchived: false }], accountId, 'ONLINE');

      const onlineContacts = storageService.getContacts(accountId, 'ONLINE');
      const retrieved = onlineContacts.find((item) => item.id === contactId);
      expect(retrieved?.isArchived).toBe(true);
    });

    it('Transaction Deletion Persistence across modes: Deleted tx never returns in OFFLINE or ONLINE', () => {
      const txId = 'tx-test-del-cross-99';
      storageService.trackDeletedTransactionKey(txId, accountId);
      expect(storageService.isTransactionDeleted(txId, accountId, 'OFFLINE')).toBe(true);
      expect(storageService.isTransactionDeleted(txId, accountId, 'ONLINE')).toBe(true);

      const tx: Transaction = {
        id: txId,
        contactName: 'مروان',
        signedAmount: 10,
        originalAmount: 10,
        originalCurrency: 'USD',
        date: new Date().toISOString(),
        category: 'General',
        type: 'INCOME',
        isDirectCashflow: true,
      };

      storageService.saveTransactions([tx], accountId, 'OFFLINE');
      const offlineTxs = storageService.getTransactions(accountId, 'OFFLINE');
      expect(offlineTxs.some((t) => t.id === txId)).toBe(false);

      storageService.saveTransactions([tx], accountId, 'ONLINE');
      const onlineTxs = storageService.getTransactions(accountId, 'ONLINE');
      expect(onlineTxs.some((t) => t.id === txId)).toBe(false);
    });

    it('Backend /api/sync/backup with deletedTransactionIds purges transactions and /api/sync/restore never resurrects them', async () => {
      const testUserId = `user_tx_del_test_${Date.now()}`;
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
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
          contacts: [],
          transactions: [tx1, tx2],
          walletCash: 0,
        });
      expect(res1.status).toBe(200);

      // 2. Backup with deletedTransactionIds: ['tx-backup-del-1']
      const res2 = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
          contacts: [],
          transactions: [tx2],
          walletCash: 0,
          deletedTransactionIds: ['tx-backup-del-1'],
        });
      expect(res2.status).toBe(200);

      // 3. Restore in ONLINE mode: deleted transaction must not appear
      const restoreOnline = await request(app)
        .post('/api/sync/restore')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'ONLINE',
        });
      expect(restoreOnline.status).toBe(200);
      const onlineRestored = restoreOnline.body.transactions || [];
      expect(onlineRestored.some((t: any) => t.id === 'tx-backup-del-1')).toBe(false);
      expect(onlineRestored.some((t: any) => t.id === 'tx-backup-keep-2')).toBe(true);

      // 4. Restore in OFFLINE mode: deleted transaction must not appear
      const restoreOffline = await request(app)
        .post('/api/sync/restore')
        .send({
          userId: testUserId,
          accountId: 'acc_main',
          mode: 'OFFLINE',
        });
      expect(restoreOffline.status).toBe(200);
      const offlineRestored = restoreOffline.body.transactions || [];
      expect(offlineRestored.some((t: any) => t.id === 'tx-backup-del-1')).toBe(false);
      expect(offlineRestored.some((t: any) => t.id === 'tx-backup-keep-2')).toBe(true);
    });
  });
});

