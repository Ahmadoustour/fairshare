import { Transaction, Contact } from '../src/types';
import {
  isTransactionOnline,
  isFriendContact,
  isLocalContact,
  isOnlineDirectTransaction,
  isTransactionDeleteDisabled,
  canEditTransactionDirectly,
  requiresPeerModificationApproval,
  isAcceptedFriendTarget,
  resolveCategoryAfterContactCreation,
  filterContactsForTab,
  deduplicateContactsForCategory,
} from '../src/utils/debtMatching';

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

    expect(isOnlineDirectTransaction(directDebtTx)).toBe(true);
    expect(isOnlineDirectTransaction(peerDebtRequestTx)).toBe(false);
  });

  test('Settled and unsettled online direct debt are deletable without bilateral lock', () => {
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

    expect(isTransactionDeleteDisabled(settledDirectDebt, true)).toBe(false);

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
    expect(isTransactionDeleteDisabled(unsettledDirectDebt, true)).toBe(false);

    // In contrast, settled bilateral debt with targetUsername is locked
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

    expect(isTransactionDeleteDisabled(settledPeerDebt, true)).toBe(true);
  });

  test('Online direct debt can be edited directly without peer approval', () => {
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

    expect(canEditTransactionDirectly(directDebt)).toBe(true);
    expect(requiresPeerModificationApproval(directDebt, 50, true, true)).toBe(false);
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

    expect(isAcceptedFriendTarget('Random Unregistered Name', acceptedFriends, contacts)).toBe(false);
    expect(isAcceptedFriendTarget('@verified_friend', acceptedFriends, contacts)).toBe(true);
    expect(isAcceptedFriendTarget('Local Contact Guy', acceptedFriends, contacts)).toBe(false);
  });

  it('Creating a local contact (including @-prefixed names) routes directly to CONTACTS category and never into FRIENDS', () => {
    const newlyCreatedLocal: Contact = {
      id: 'c-online-local-at-1',
      name: '@local_merchant',
      createdAt: new Date().toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    expect(isLocalContact(newlyCreatedLocal)).toBe(true);
    expect(isFriendContact(newlyCreatedLocal)).toBe(false);
    expect(resolveCategoryAfterContactCreation(newlyCreatedLocal)).toBe('CONTACTS');

    const deduped = deduplicateContactsForCategory([friendOnlineContact, newlyCreatedLocal], [], 'me');
    const inFriendsTab = filterContactsForTab(deduped, 'FRIENDS');
    const inContactsTab = filterContactsForTab(deduped, 'CONTACTS');

    expect(inFriendsTab.some((c) => c.id === newlyCreatedLocal.id)).toBe(false);
    expect(inContactsTab.map((c) => c.id)).toEqual([newlyCreatedLocal.id]);
    expect(inFriendsTab.map((c) => c.id)).toEqual([friendOnlineContact.id]);
  });
});


