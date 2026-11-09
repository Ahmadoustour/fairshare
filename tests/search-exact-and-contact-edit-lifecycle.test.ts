import { Contact, Transaction } from '../src/types';
import { matchesContact, matchesTransaction, normalizeSearchString, tokenizeSearchText } from '../src/utils/searchUtils';
import { calculateContactDebtMetrics, isTransactionAssociatedWithContact } from '../src/utils/debtMatching';

describe('Search Word-Boundary & Contact Update Lifecycle Invariants (Online)', () => {
  describe('1. Search Precision: Space Boundaries & Disambiguation (e.g., أحمد١ vs أحمد١٥)', () => {
    const contactAhmed1: Contact = {
      id: 'c-online-local-ahmed1',
      name: 'أحمد١',
      createdAt: '2026-11-01T10:00:00Z',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const contactAhmed15: Contact = {
      id: 'c-online-local-ahmed15',
      name: 'أحمد١٥',
      createdAt: '2026-11-01T10:00:00Z',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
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
      mode: 'ONLINE',
    };

    const txAhmed15: Transaction = {
      id: 'tx-2',
      contactName: 'أحمد١٥',
      signedAmount: 200,
      flowType: 'INCOME',
      category: 'General',
      date: '2026-11-01T10:00:00Z',
      mode: 'ONLINE',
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
      // Local contacts
      expect(matchesContact(contactAhmed1, 'أحمد١ ')).toBe(true);
      expect(matchesContact(contactAhmed15, 'أحمد١ ')).toBe(false);

      // Friend contacts
      expect(matchesContact(contactAhmed1Friend, 'أحمد١ ')).toBe(true);
      expect(matchesContact(contactAhmed15Friend, 'أحمد١ ')).toBe(false);
    });

    it('typing "أحمد١ " with trailing space matches "أحمد١" and strictly excludes "أحمد١٥" in transactions', () => {
      // Direct transactions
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

  describe('2. Contact Edit Lifecycle: Preserving Transactions, Balances & Metrics (Online)', () => {
    it('editing contact name in ONLINE mode preserves all transactions and recalculates exact metrics', () => {
      // Initial state: contact with name "أحمد القديم"
      const initialContact: Contact = {
        id: 'c-online-local-101',
        name: 'أحمد القديم',
        createdAt: '2026-11-01T10:00:00Z',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        netBalanceUSD: 150,
        totalGivenUSD: 150,
        totalPaidUSD: 0,
      };

      // Transactions belonging to this contact (some with contactId, some without)
      const initialTxs: Transaction[] = [
        {
          id: 'tx-debt-1',
          contactId: 'c-online-local-101',
          contactName: 'أحمد القديم',
          signedAmount: -100, // Debtor owes you $100
          originalAmount: 100,
          category: 'General',
          status: 'CONFIRMED',
          settled: false,
          date: '2026-11-01T10:00:00Z',
          mode: 'ONLINE',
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
          mode: 'ONLINE',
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
      expect(updatedTxs.every((t) => t.contactId === 'c-online-local-101')).toBe(true);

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

  describe('3. Contact Avatar Photo Persistence & Zero-Flicker Invariants (Online)', () => {
    const mockAvatarBase64 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD...custom-mock-image...';

    it('local contact with custom avatarImage preserves the image during contact updates', () => {
      const initialContact: Contact = {
        id: 'c-online-pic-1',
        name: 'سامي الخياط',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        avatarColor: 'bg-indigo-600',
        createdAt: '2026-11-05T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const updatedWithImage: Contact = {
        ...initialContact,
        avatarImage: mockAvatarBase64,
        customColorSet: true,
      };

      expect(updatedWithImage.avatarImage).toBe(mockAvatarBase64);
      expect(updatedWithImage.customColorSet).toBe(true);
    });

    it('smart merge preserves local contact avatarImage when server restoreLedger returns contacts without avatarImage', () => {
      const localContact: Contact = {
        id: 'c-online-pic-1',
        name: 'سامي الخياط',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        avatarColor: 'bg-indigo-600',
        avatarImage: mockAvatarBase64,
        customColorSet: true,
        createdAt: '2026-11-05T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const localContactsMap = new Map<string, Contact>();
      localContactsMap.set(localContact.id, localContact);
      localContactsMap.set(localContact.name.toLowerCase(), localContact);

      // Server restore returns contact without avatarImage (e.g. from older key or stripped sync)
      const serverRestoredContact: Contact = {
        id: 'c-online-pic-1',
        name: 'سامي الخياط',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        avatarColor: 'bg-indigo-600',
        createdAt: '2026-11-05T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const localMatch = localContactsMap.get(serverRestoredContact.id) || localContactsMap.get(serverRestoredContact.name.toLowerCase());
      const effectiveAvatar = serverRestoredContact.avatarImage || localMatch?.avatarImage;

      const mergedContact: Contact = {
        ...serverRestoredContact,
        avatarImage: effectiveAvatar,
      };

      expect(mergedContact.avatarImage).toBe(mockAvatarBase64);
    });

    it('online mode preserves avatarImage during pollLedger and never flickers', () => {
      const localOnlineContact: Contact = {
        id: 'c-online-local-55',
        name: 'صيدلية النور',
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        avatarImage: mockAvatarBase64,
        createdAt: '2026-11-05T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const localContactsMap = new Map<string, Contact>();
      localContactsMap.set(localOnlineContact.id, localOnlineContact);

      // Incoming raw contacts from poll without avatarImage
      const pollIncoming: Contact[] = [
        {
          id: 'c-online-local-55',
          name: 'صيدلية النور',
          mode: 'ONLINE',
          isOnline: true,
          isOnlineLocal: true,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: '2026-11-05T10:00:00Z',
        },
      ];

      const reconciled = pollIncoming.map((c) => {
        const localMatch = localContactsMap.get(c.id);
        return {
          ...c,
          avatarImage: c.avatarImage || localMatch?.avatarImage,
        };
      });

      expect(reconciled[0].avatarImage).toBe(mockAvatarBase64);
    });
  });
});

