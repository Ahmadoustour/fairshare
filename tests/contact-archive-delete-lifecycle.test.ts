/**
 * FairShare - Contact Archiving, Deletion & Reload Durability Lifecycle Tests
 */

import { storageService } from '../src/services/storageService';
import { offlineVaultService } from '../src/services/offlineVaultService';
import { Contact, Transaction, UserAccount } from '../src/types';
import { isFriendContact, isLocalContact, isTransactionForContact, cleanUsername } from '../src/utils/debtMatching';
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
      storageService.saveContacts([{ ...c, isArchived: false, isOnline: true }], accountId, 'ONLINE');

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
      expect(onlineRestored.some((t: any) => t.id === 'tx-backup-keep-2')).toBe(false);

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
      const testUserId = `user_wallet_del_test_${Date.now()}`;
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
        .send({
          userId: testUserId,
          accountId: 'acc_current',
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.walletCash).toBe(0);
      const remainingTxs = restoreRes.body.transactions || [];
      expect(remainingTxs.some((t: any) => t.id === directTxId)).toBe(false);

      // 4. In OFFLINE mode: local storage deletion preserves exact cash
      storageService.saveWalletCash(250, 'acc_current', 'OFFLINE');
      expect(storageService.getWalletCash('acc_current', 'OFFLINE')).toBe(250);

      // Deleting expense/income brings wallet cash to 0
      storageService.saveWalletCash(0, 'acc_current', 'OFFLINE');
      expect(storageService.getWalletCash('acc_current', 'OFFLINE')).toBe(0);
      const settings = storageService.getSettings('acc_current', 'OFFLINE');
      expect(settings.currentWalletCashUSD).toBe(0);
    });

    it('Rapid reload after deleting direct income, direct expense, and 2 contacts: wallet cash stays 0 and never resurrects income', async () => {
      const testUserId = `user_rapid_reload_${Date.now()}`;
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
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(restoreAfterTx1.status).toBe(200);

      // 3. User deletes income transaction
      await request(app)
        .post('/api/transactions/delete-direct')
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
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(restoreAfterTx2.status).toBe(200);
      expect(restoreAfterTx2.body.walletCash).toBe(0);

      // 4. User deletes contact 1 and contact 2, clearing the ledger
      await request(app)
        .post('/api/sync/backup')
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
        .send({ userId: testUserId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(finalRestore.status).toBe(200);
      expect(finalRestore.body.walletCash).toBe(0);
      expect(finalRestore.body.contacts || []).toHaveLength(0);
      expect(finalRestore.body.transactions || []).toHaveLength(0);
    });

    it('Offline contact creation & rapid switch to Online: offline contact is strictly isolated and never leaks into online friends or storage', async () => {
      const testAccId = 'acc_rapid_switch_user';
      const offlineContact: Contact = {
        id: `c-${Date.now()}`,
        name: 'سامر الأوفلاين',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: false,
      };

      // 1. Add contact in OFFLINE mode
      storageService.saveContacts([offlineContact], testAccId, 'OFFLINE');
      expect(storageService.getContacts(testAccId, 'OFFLINE')).toHaveLength(1);

      // 2. Switch quickly to ONLINE mode: online contacts must be strictly empty
      const onlineContacts = storageService.getContacts(testAccId, 'ONLINE');
      expect(onlineContacts).toHaveLength(0);

      // 3. Attempting to backup ledger with offline contact in ONLINE mode must strictly filter it out
      const backupRes = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: testAccId,
          accountId: testAccId,
          mode: 'ONLINE',
          contacts: [offlineContact],
          transactions: [],
          walletCash: 0,
        });
      expect(backupRes.status).toBe(200);

      // 4. On page reload or /api/sync/restore in ONLINE mode: offline contact is never returned
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .send({
          userId: testAccId,
          accountId: testAccId,
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      const restoredContacts = restoreRes.body.contacts || [];
      expect(restoredContacts.some((c: any) => c.name === 'سامر الأوفلاين')).toBe(false);

      // 5. Offline contacts in OFFLINE mode remain 100% intact
      const preservedOffline = storageService.getContacts(testAccId, 'OFFLINE');
      expect(preservedOffline).toHaveLength(1);
      expect(preservedOffline[0].name).toBe('سامر الأوفلاين');
    });

    it('Settled offline debts deletion lifecycle: deleting settled $55 and $10 debts permanently removes them without touching wallet cash', async () => {
      const accId = `acc_settled_del_${Date.now()}`;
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
        mode: 'OFFLINE',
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
        mode: 'OFFLINE',
      };

      // Initial state: Wallet = 0, Contact has 2 settled transactions
      storageService.saveWalletCash(0, accId, 'OFFLINE');
      storageService.saveContacts([contact], accId, 'OFFLINE');
      storageService.saveTransactions([tx55, tx10], accId, 'OFFLINE');

      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(0);
      expect(storageService.getTransactions(accId, 'OFFLINE')).toHaveLength(2);

      // Simulate deleting tx10:
      storageService.trackDeletedTransactionKey(tx10.id, accId);
      const remainingAfter10 = [tx55];
      storageService.saveTransactions(remainingAfter10, accId, 'OFFLINE');
      // Wallet cash must stay 0 (no fake +10 refund!)
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(0);
      expect(storageService.isTransactionDeleted(tx10.id, accId)).toBe(true);

      // Simulate deleting tx55:
      storageService.trackDeletedTransactionKey(tx55.id, accId);
      const remainingAfter55: Transaction[] = [];
      storageService.saveTransactions(remainingAfter55, accId, 'OFFLINE');
      // Wallet cash must stay 0 (no deficit error, no deduction!)
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(0);
      expect(storageService.isTransactionDeleted(tx55.id, accId)).toBe(true);
      expect(storageService.getTransactions(accId, 'OFFLINE')).toHaveLength(0);

      // Verify server backup & restore respects the deleted keys
      const backupRes = await request(app)
        .post('/api/sync/backup')
        .send({
          userId: accId,
          accountId: accId,
          mode: 'OFFLINE',
          contacts: [contact],
          transactions: [],
          walletCash: 0,
          deletedTransactionIds: [tx10.id, tx55.id],
        });
      expect(backupRes.status).toBe(200);

      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .send({
          userId: accId,
          accountId: accId,
          mode: 'OFFLINE',
        });
      expect(restoreRes.status).toBe(200);
      const restored = restoreRes.body.transactions || [];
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

      const offlineContact: Contact = {
        id: 'c-67890',
        name: 'ahmed',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: false,
        mode: 'OFFLINE',
      };

      expect(isFriendContact(friend)).toBe(true);
      expect(isLocalContact(friend)).toBe(false);

      expect(isFriendContact(localContact)).toBe(false);
      expect(isLocalContact(localContact)).toBe(true);

      expect(isFriendContact(offlineContact)).toBe(false);
      expect(isLocalContact(offlineContact)).toBe(true);
    });

    it('Allows a friend and a local contact with the identical name to coexist without deduplication collision', () => {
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

      const list = [friend, localContact];
      const seen = new Set<string>();
      const deduplicated: Contact[] = [];

      for (const c of list) {
        const cleanName = String(c.username || c.name || '')
          .trim()
          .toLowerCase()
          .replace(/^@+/, '')
          .replace(/@+$/, '');
        const isOnlineContact = c.isOnline === true;
        const isFriend = isFriendContact(c);
        const key = isFriend
          ? `friend:${cleanName}`
          : (isOnlineContact ? `online:local:${c.id || cleanName}` : `offline:${c.id || cleanName}`);
        if (seen.has(key)) continue;
        seen.add(key);
        deduplicated.push(c);
      }

      expect(deduplicated).toHaveLength(2);
      expect(deduplicated.find(isFriendContact)?.id).toBe('c-online-ahmed');
      expect(deduplicated.find(isLocalContact)?.id).toBe('c-online-local-99999');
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

    it('10. Contacts view categorization invariant: No ALL/FRIENDS in offline, and No ALL in online', () => {
      // In OFFLINE mode: only local contacts are visible, no friends or combined all
      const offlineContacts: Contact[] = [
        makeTestContact('c-1', 'طارق', 0),
        makeTestContact('c-2', 'سامر', 10),
      ];
      // In offline mode, all contacts are local contacts
      expect(offlineContacts.every(isLocalContact)).toBe(true);
      expect(offlineContacts.some(isFriendContact)).toBe(false);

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

