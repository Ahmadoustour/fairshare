import { Transaction, Contact } from '../src/types';
import { isTransactionOnline, isFriendContact, isLocalContact } from '../src/utils/debtMatching';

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

    const isDebtUnsettled = (tx: Transaction) =>
      !isDirectCashflow && !isRequestCashflow && !tx.settled && tx.status !== 'REJECTED' && !tx.canceledBy;

    const isDeleteDisabled = (tx: Transaction) =>
      isDebtUnsettled(tx) || isBilateralOnlineDebt(tx);

    expect(isBilateralOnlineDebt(settledDirectDebt)).toBe(false);
    expect(isDebtUnsettled(settledDirectDebt)).toBe(false);
    expect(isDeleteDisabled(settledDirectDebt)).toBe(false); // Can be deleted!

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

    const canEditDirectOrOffline = (tx: Transaction, mode: import('../src/types').AppSyncMode) => Boolean(
      (tx.isDirectCashflow && !isRequestCashflow) ||
      ((tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') && !isRequestCashflow) ||
      Boolean(tx.isDirectDebt) ||
      mode === 'OFFLINE' ||
      tx.mode === 'OFFLINE'
    );

    const requiresPeerApproval = (tx: Transaction, previewDelta: number, isCreditor: boolean) =>
      tx.status !== 'PENDING_APPROVAL' &&
      activeSyncMode === 'ONLINE' &&
      !tx.isDirectDebt &&
      Boolean(tx.targetUsername) &&
      (previewDelta > 0.001 || (!isCreditor && previewDelta < -0.001));

    expect(canEditDirectOrOffline(directDebt, activeSyncMode)).toBe(true);
    // Increasing amount by 50:
    expect(requiresPeerApproval(directDebt, 50, true)).toBe(false); // Does NOT require peer approval!
  });
});
