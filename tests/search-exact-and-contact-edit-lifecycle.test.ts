import { Contact, Transaction } from '../src/types';
import { matchesContact, matchesTransaction, normalizeSearchString, tokenizeSearchText } from '../src/utils/searchUtils';
import { calculateContactDebtMetrics, isTransactionAssociatedWithContact } from '../src/utils/debtMatching';

describe('Search Word-Boundary & Contact Update Lifecycle Invariants (Offline & Online)', () => {
  describe('1. Search Precision: Space Boundaries & Disambiguation (e.g., أحمد١ vs أحمد١٥)', () => {
    const contactAhmed1: Contact = {
      id: 'c-offline-ahmed1',
      name: 'أحمد١',
      createdAt: '2026-11-01T10:00:00Z',
      mode: 'OFFLINE',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const contactAhmed15: Contact = {
      id: 'c-offline-ahmed15',
      name: 'أحمد١٥',
      createdAt: '2026-11-01T10:00:00Z',
      mode: 'OFFLINE',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const contactAhmed1Friend: Contact = {
      id: 'c-online-ahmed1',
      name: 'أحمد١',
      username: 'ahmed1',
      createdAt: '2026-11-01T10:00:00Z',
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      mode: 'ONLINE',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const contactAhmed15Friend: Contact = {
      id: 'c-online-ahmed15',
      name: 'أحمد١٥',
      username: 'ahmed15',
      createdAt: '2026-11-01T10:00:00Z',
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      mode: 'ONLINE',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const txAhmed1: Transaction = {
      id: 'tx-1',
      contactName: 'أحمد١',
      signedAmount: 100,
      flowType: 'INCOME',
      category: 'General',
      date: '2026-11-01T10:00:00Z',
      mode: 'OFFLINE',
    };

    const txAhmed15: Transaction = {
      id: 'tx-2',
      contactName: 'أحمد١٥',
      signedAmount: 200,
      flowType: 'INCOME',
      category: 'General',
      date: '2026-11-01T10:00:00Z',
      mode: 'OFFLINE',
    };

    const txOnlineAhmed1: Transaction = {
      id: 'tx-online-1',
      contactName: 'أحمد١',
      targetUsername: 'ahmed1',
      signedAmount: -50,
      category: 'General',
      date: '2026-11-01T10:00:00Z',
      mode: 'ONLINE',
    };

    const txOnlineAhmed15: Transaction = {
      id: 'tx-online-2',
      contactName: 'أحمد١٥',
      targetUsername: 'ahmed15',
      signedAmount: -75,
      category: 'General',
      date: '2026-11-01T10:00:00Z',
      mode: 'ONLINE',
    };

    it('typing "أحمد١ " with trailing space matches "أحمد١" and strictly excludes "أحمد١٥" in contacts', () => {
      // Offline contacts
      expect(matchesContact(contactAhmed1, 'أحمد١ ')).toBe(true);
      expect(matchesContact(contactAhmed15, 'أحمد١ ')).toBe(false);

      // Online contacts
      expect(matchesContact(contactAhmed1Friend, 'أحمد١ ')).toBe(true);
      expect(matchesContact(contactAhmed15Friend, 'أحمد١ ')).toBe(false);
    });

    it('typing "أحمد١ " with trailing space matches "أحمد١" and strictly excludes "أحمد١٥" in transactions', () => {
      // Offline transactions
      expect(matchesTransaction(txAhmed1, 'أحمد١ ')).toBe(true);
      expect(matchesTransaction(txAhmed15, 'أحمد١ ')).toBe(false);

      // Online transactions
      expect(matchesTransaction(txOnlineAhmed1, 'أحمد١ ')).toBe(true);
      expect(matchesTransaction(txOnlineAhmed15, 'أحمد١ ')).toBe(false);
    });

    it('searching with Western digits "1" also matches normalized Arabic-Indic "١" accurately', () => {
      expect(matchesContact(contactAhmed1, 'أحمد1 ')).toBe(true);
      expect(matchesContact(contactAhmed15, 'أحمد1 ')).toBe(false);

      expect(matchesTransaction(txAhmed1, 'أحمد1 ')).toBe(true);
      expect(matchesTransaction(txAhmed15, 'أحمد1 ')).toBe(false);
    });

    it('multi-word names with spaces isolate each token correctly', () => {
      const contactMulti1: Contact = {
        id: 'c-multi-1',
        name: 'أحمد١ محمد',
        createdAt: '2026-11-01T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const contactMulti2: Contact = {
        id: 'c-multi-2',
        name: 'أحمد١٥ محمد',
        createdAt: '2026-11-01T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      expect(matchesContact(contactMulti1, 'أحمد١ ')).toBe(true);
      expect(matchesContact(contactMulti2, 'أحمد١ ')).toBe(false);

      expect(matchesContact(contactMulti1, 'محمد ')).toBe(true);
      expect(matchesContact(contactMulti2, 'محمد ')).toBe(true);
    });
  });

  describe('2. Contact Edit Lifecycle: Preserving Transactions, Balances & Metrics (Offline & Online)', () => {
    it('editing contact name in OFFLINE mode preserves all transactions and recalculates exact metrics', () => {
      // Initial state: contact with name "أحمد القديم"
      const initialContact: Contact = {
        id: 'c-offline-101',
        name: 'أحمد القديم',
        createdAt: '2026-11-01T10:00:00Z',
        mode: 'OFFLINE',
        netBalanceUSD: 150,
        totalGivenUSD: 150,
        totalPaidUSD: 0,
      };

      // Transactions belonging to this contact (some with contactId, some without)
      const initialTxs: Transaction[] = [
        {
          id: 'tx-debt-1',
          contactId: 'c-offline-101',
          contactName: 'أحمد القديم',
          signedAmount: -100, // Debtor owes you $100
          originalAmount: 100,
          category: 'General',
          status: 'CONFIRMED',
          settled: false,
          date: '2026-11-01T10:00:00Z',
          mode: 'OFFLINE',
        },
        {
          id: 'tx-debt-2',
          contactId: undefined, // legacy or quick input tx without contactId
          contactName: 'أحمد القديم',
          signedAmount: -50, // Debtor owes you $50
          originalAmount: 50,
          category: 'General',
          status: 'CONFIRMED',
          settled: false,
          date: '2026-11-02T10:00:00Z',
          mode: 'OFFLINE',
        },
      ];

      // Simulate contact update to "أحمد الجديد"
      const updatedContactPayload: Contact = {
        ...initialContact,
        name: 'أحمد الجديد',
        notes: 'ملاحظة محدثة',
      };

      // Execute update logic matching handleUpdateContact
      const oldContact = initialContact;
      const oldId = oldContact.id;
      const oldName = oldContact.name;

      const updatedTxs = initialTxs.map((tx) => {
        const txCId = String(tx.contactId || '').trim().toLowerCase();
        const txCName = (tx.contactName || '').trim();
        const isMatch =
          (oldId && txCId === String(oldId).trim().toLowerCase()) ||
          txCName === oldName ||
          isTransactionAssociatedWithContact(tx, oldContact);

        if (isMatch) {
          return {
            ...tx,
            contactName: updatedContactPayload.name,
            contactId: updatedContactPayload.id,
          };
        }
        return tx;
      });

      // Verify that all transactions are now bound to "أحمد الجديد" and have contactId
      expect(updatedTxs.every((t) => t.contactName === 'أحمد الجديد')).toBe(true);
      expect(updatedTxs.every((t) => t.contactId === 'c-offline-101')).toBe(true);

      // Verify metrics calculation on updated contact with updated transactions
      const metrics = calculateContactDebtMetrics(updatedContactPayload, updatedTxs);
      expect(metrics.netBalanceUSD).toBe(-150);
      expect(metrics.totalGivenUSD).toBe(0);
      expect(metrics.totalPaidUSD).toBe(150);

      // Verify transaction association
      expect(isTransactionAssociatedWithContact(updatedTxs[0], updatedContactPayload)).toBe(true);
      expect(isTransactionAssociatedWithContact(updatedTxs[1], updatedContactPayload)).toBe(true);
    });

    it('editing local contact in ONLINE mode preserves transactions and never zeroes out balance', () => {
      const initialOnlineContact: Contact = {
        id: 'c-online-local-202',
        name: 'تاجر الخضار',
        createdAt: '2026-11-01T10:00:00Z',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        netBalanceUSD: -80,
        totalGivenUSD: 80,
        totalPaidUSD: 0,
      };

      const onlineTxs: Transaction[] = [
        {
          id: 'tx-on-loc-1',
          contactId: 'c-online-local-202',
          contactName: 'تاجر الخضار',
          signedAmount: -80,
          originalAmount: 80,
          category: 'Food',
          status: 'CONFIRMED',
          settled: false,
          date: '2026-11-03T10:00:00Z',
          mode: 'ONLINE',
        },
      ];

      const updatedOnlineContact: Contact = {
        ...initialOnlineContact,
        name: 'محل الخضار المركزي',
      };

      const updatedOnlineTxs = onlineTxs.map((tx) => {
        const isMatch =
          tx.contactId === initialOnlineContact.id ||
          tx.contactName === initialOnlineContact.name ||
          isTransactionAssociatedWithContact(tx, initialOnlineContact);

        if (isMatch) {
          return {
            ...tx,
            contactName: updatedOnlineContact.name,
            contactId: updatedOnlineContact.id,
          };
        }
        return tx;
      });

      expect(updatedOnlineTxs[0].contactName).toBe('محل الخضار المركزي');
      expect(updatedOnlineTxs[0].contactId).toBe('c-online-local-202');

      const metrics = calculateContactDebtMetrics(updatedOnlineContact, updatedOnlineTxs);
      expect(metrics.netBalanceUSD).toBe(-80);
      expect(isTransactionAssociatedWithContact(updatedOnlineTxs[0], updatedOnlineContact)).toBe(true);
    });
  });
});
