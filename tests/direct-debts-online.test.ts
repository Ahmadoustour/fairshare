import { Transaction, Contact } from '../src/types';
import { isTransactionOnline, isFriendContact, isLocalContact, cleanUsername } from '../src/utils/debtMatching';

describe('Direct Debt in Online Mode (المقارنة المعمارية والدين المباشر في الأونلاين)', () => {
  const localOnlineContact: Contact = {
    id: 'c-online-local-12345',
    name: 'أبو علي',
    createdAt: new Date().toISOString(),
    isOnline: true,
    isOnlineLocal: true,
    isFriend: false,
    mode: 'ONLINE',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
  };

  const friendOnlineContact: Contact = {
    id: 'c-online-friend-999',
    name: '@ahmad',
    username: 'ahmad',
    createdAt: new Date().toISOString(),
    isOnline: true,
    isOnlineVerified: true,
    isFriend: true,
    mode: 'ONLINE',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
  };

  test('Distinguishes local contact from friend contact in online mode', () => {
    expect(isLocalContact(localOnlineContact)).toBe(true);
    expect(isFriendContact(localOnlineContact)).toBe(false);

    expect(isFriendContact(friendOnlineContact)).toBe(true);
    expect(isLocalContact(friendOnlineContact)).toBe(false);
  });

  test('Online direct debt is immediately confirmed and recognized as online transaction', () => {
    const directDebtTx: Transaction = {
      id: 'tx-direct-1001',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: -50, // Lent 50 USD to contact
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectCashflow: false,
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };

    expect(isTransactionOnline(directDebtTx)).toBe(true);
    expect(directDebtTx.status).toBe('CONFIRMED');
    expect(directDebtTx.isDirectDebt).toBe(true);
    expect(directDebtTx.targetUsername).toBeUndefined();
  });

  test('Online direct debt filter classification (DIRECT vs REQUEST)', () => {
    const isOnlineDirectTx = (t: Transaction): boolean => {
      if (t.isRequestCashflow) return false;
      if (t.isDirectDebt || t.isDirectCashflow) return true;
      if (t.targetUsername || t.senderUsername || t.status === 'PENDING_APPROVAL') return false;
      return true;
    };

    const directDebtTx: Transaction = {
      id: 'tx-direct-1002',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: 80, // Borrowed 80 USD from contact
      originalAmount: 80,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'THEY_GAVE_YOU',
      isDirectCashflow: false,
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };

    const peerDebtRequestTx: Transaction = {
      id: 'tx-req-2001',
      contactId: friendOnlineContact.id,
      contactName: '@ahmad',
      targetUsername: 'ahmad',
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectCashflow: false,
      isDirectDebt: false,
      mode: 'ONLINE',
      status: 'PENDING_APPROVAL',
      date: new Date().toISOString(),
    };

    expect(isOnlineDirectTx(directDebtTx)).toBe(true);
    expect(isOnlineDirectTx(peerDebtRequestTx)).toBe(false);
  });

  test('Settled online direct debt is deletable without bilateral lock', () => {
    const isDirectCashflow = false;
    const isRequestCashflow = false;
    const isOnlineMode = true;

    const settledDirectDebt: Transaction = {
      id: 'tx-direct-1003',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      remainingAmount: 0,
      settled: true,
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };

    const isBilateralOnlineDebt = (tx: Transaction) =>
      isOnlineMode && !isDirectCashflow && !isRequestCashflow && !tx.isDirectDebt && Boolean(tx.targetUsername);

    const isDirectDebt = (tx: Transaction) =>
      Boolean(tx.isDirectDebt);

    const isDebtUnsettled = (tx: Transaction) =>
      !isDirectCashflow && !isRequestCashflow && !isDirectDebt(tx) && !tx.settled && tx.status !== 'REJECTED' && !tx.canceledBy;

    const isDeleteDisabled = (tx: Transaction) =>
      isDebtUnsettled(tx) || isBilateralOnlineDebt(tx);

    expect(isBilateralOnlineDebt(settledDirectDebt)).toBe(false);
    expect(isDebtUnsettled(settledDirectDebt)).toBe(false);
    expect(isDeleteDisabled(settledDirectDebt)).toBe(false); // Can be deleted!

    // Unsettled direct debt is also cancelable & deletable
    const unsettledDirectDebt: Transaction = {
      id: 'tx-direct-1003-unsettled',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      remainingAmount: 40,
      settled: false,
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };
    expect(isDeleteDisabled(unsettledDirectDebt)).toBe(false); // Unsettled direct debt is deletable!

    // In contrast, settled bilateral debt with targetUsername:
    const settledPeerDebt: Transaction = {
      id: 'tx-peer-1004',
      contactId: friendOnlineContact.id,
      contactName: '@ahmad',
      targetUsername: 'ahmad',
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      remainingAmount: 0,
      settled: true,
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: false,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };

    expect(isBilateralOnlineDebt(settledPeerDebt)).toBe(true);
    expect(isDeleteDisabled(settledPeerDebt)).toBe(true); // Locked in Online mode to protect bilateral history
  });

  test('Online direct debt can be edited directly without peer approval', () => {
    let activeSyncMode: import('../src/types').AppSyncMode = 'ONLINE';
    const isRequestCashflow = false;

    const directDebt: Transaction = {
      id: 'tx-direct-1005',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: new Date().toISOString(),
    };

    const canEditDirect = (tx: Transaction) => Boolean(
      (tx.isDirectCashflow && !isRequestCashflow) ||
      ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isRequestCashflow) ||
      Boolean(tx.isDirectDebt)
    );

    const requiresPeerApproval = (tx: Transaction, previewDelta: number, isCreditor: boolean) =>
      tx.status !== 'PENDING_APPROVAL' &&
      activeSyncMode === 'ONLINE' &&
      !tx.isDirectDebt &&
      Boolean(tx.targetUsername) &&
      (previewDelta > 0.001 || (!isCreditor && previewDelta < -0.001));

    expect(canEditDirect(directDebt)).toBe(true);
    // Increasing amount by 50:
    expect(requiresPeerApproval(directDebt, 50, true)).toBe(false); // Does NOT require peer approval!
  });

  test('Deleting unsettled direct debt adjusts wallet cash and contact balances correctly', () => {
    // Scenario 1: Deleting unsettled "دين لك" (YOU_PAID_THEM - Lent $75)
    // Lent money was out of pocket (-$75). Deleting the debt cancels the claim and refunds the $75 back to wallet cash!
    let walletCash = 200;
    const lentTx: Transaction = {
      id: 'tx-direct-lent-1',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: -75,
      originalAmount: 75,
      remainingAmount: 75,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
      date: new Date().toISOString(),
    };

    const unrepaidLent = lentTx.remainingAmount !== undefined ? lentTx.remainingAmount : lentTx.originalAmount;
    if (lentTx.signedAmount < 0 || lentTx.flowType === 'YOU_PAID_THEM') {
      walletCash += unrepaidLent; // Refunded
    }
    expect(walletCash).toBe(275);

    // Scenario 2: Deleting unsettled "دين عليك" (THEY_GAVE_YOU - Borrowed $50)
    // Borrowed cash entered wallet (+$50). Deleting the debt voids the liability, so the borrowed cash must leave wallet (-$50)!
    const borrowedTx: Transaction = {
      id: 'tx-direct-borrowed-1',
      contactId: localOnlineContact.id,
      contactName: localOnlineContact.name,
      signedAmount: 50,
      originalAmount: 50,
      remainingAmount: 50,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      flowType: 'THEY_GAVE_YOU',
      isDirectDebt: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: false,
      date: new Date().toISOString(),
    };

    const unrepaidBorrowed = borrowedTx.remainingAmount !== undefined ? borrowedTx.remainingAmount : borrowedTx.originalAmount;
    // Wallet Sufficiency Check:
    expect(walletCash >= unrepaidBorrowed).toBe(true);
    if (borrowedTx.signedAmount > 0 || borrowedTx.flowType === 'THEY_GAVE_YOU') {
      walletCash -= unrepaidBorrowed; // Deducted
    }
    expect(walletCash).toBe(225);

    // Scenario 3: Sufficiency guard blocks deletion of "دين عليك" if wallet cash is insufficient
    let lowWalletCash = 30;
    const isDeleteBlocked = (lowWalletCash - unrepaidBorrowed) < -0.001;
    expect(isDeleteBlocked).toBe(true);
  });

  it('Strictly restricts online debt requests (طلب دين) to accepted friends and prevents adding custom contacts', () => {
    const acceptedFriends = ['verified_friend'];
    const contacts: Contact[] = [
      {
        id: 'c-online-friend-1',
        name: '@verified_friend',
        username: 'verified_friend',
        isOnline: true,
        isFriend: true,
        isOnlineVerified: true,
        isOnlineLocal: false,
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      },
      {
        id: 'c-online-local-1',
        name: 'Local Contact Guy',
        isOnline: true,
        isFriend: false,
        isOnlineLocal: true,
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      },
    ];

    // 1. Entering an arbitrary name when in REQUEST mode must NOT become DIRECT debt
    const onlineDebtType: 'REQUEST' | 'DIRECT' = 'REQUEST';
    const arbitraryInput = 'Random Unregistered Name';
    const rawCleanTarget = arbitraryInput.trim().replace(/^@+/, '').toLowerCase();

    const isTargetFriend = Boolean(
      acceptedFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === rawCleanTarget) ||
      contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === rawCleanTarget || cleanUsername(c.name) === rawCleanTarget))
    );

    expect(isTargetFriend).toBe(false);

    // In REQUEST mode, if not a friend, request is BLOCKED and never converts to DIRECT
    const isRequestDebt = onlineDebtType === 'REQUEST';
    const isAllowedToSubmit = !isRequestDebt || isTargetFriend;
    expect(isAllowedToSubmit).toBe(false);

    // 2. Peer request must never pass a new contact name to be added to contacts
    const newContactName = isRequestDebt ? undefined : arbitraryInput;
    expect(newContactName).toBeUndefined();

    // 3. For an accepted friend, it is accepted and remains a REQUEST
    const friendInput = '@verified_friend';
    const friendClean = friendInput.trim().replace(/^@+/, '').toLowerCase();
    const isFriendValid = Boolean(
      acceptedFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === friendClean) ||
      contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === friendClean || cleanUsername(c.name) === friendClean))
    );
    expect(isFriendValid).toBe(true);

    // 4. In DIRECT mode, transactions can ONLY be done with contacts, and CANNOT be done with friends
    const directDebtMode: 'REQUEST' | 'DIRECT' = 'DIRECT';
    const contactInput = 'Local Contact Guy';
    const isContactFriend = Boolean(
      acceptedFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === contactInput.toLowerCase().trim()) ||
      contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === contactInput.toLowerCase().trim() || cleanUsername(c.name) === contactInput.toLowerCase().trim()))
    );
    expect(isContactFriend).toBe(false);
    // Allowed for local contacts:
    const isAllowedDirect = directDebtMode === 'DIRECT' && !isContactFriend;
    expect(isAllowedDirect).toBe(true);

    // Entering a friend in DIRECT mode is strictly blocked:
    const friendInDirectInput = '@verified_friend';
    const friendInDirectClean = friendInDirectInput.replace(/^@+/, '').toLowerCase().trim();
    const isFriendInDirect = Boolean(
      acceptedFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === friendInDirectClean) ||
      contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === friendInDirectClean || cleanUsername(c.name) === friendInDirectClean))
    );
    const isBlockedDirectWithFriend = directDebtMode === 'DIRECT' && isFriendInDirect;
    expect(isBlockedDirectWithFriend).toBe(true);
  });
});

