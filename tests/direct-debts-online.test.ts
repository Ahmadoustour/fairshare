import request from 'supertest';
import { app } from '../api/index';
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
  computeDirectDeletionWalletCash,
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

  test('Deleting unsettled direct debt adjusts wallet cash and contact balances via production helper & server endpoint', async () => {
    const ddUname = `usr_dd_del_${Date.now()}`;
    const regRes = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Direct Debt Tester',
      username: ddUname,
      email: `${ddUname}@example.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regRes.status);
    const uid = regRes.body.user.id;
    const tok = regRes.body.token as string;
    const lentTx: Transaction = {
      id: `tx-direct-lent-${Date.now()}`,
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

    const borrowedTx: Transaction = {
      id: `tx-direct-borrowed-${Date.now()}`,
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

    // 1. Production helper refunds lent ($75) onto $200 -> $275
    const lentDel = computeDirectDeletionWalletCash({ tx: lentTx, currentCash: 200, walletCurrency: 'USD' });
    expect(lentDel.allowed).toBe(true);
    expect(lentDel.nextCash).toBe(275);

    // 2. Production helper deducts borrowed ($50) from $275 -> $225
    const borDel = computeDirectDeletionWalletCash({ tx: borrowedTx, currentCash: lentDel.nextCash, walletCurrency: 'USD' });
    expect(borDel.allowed).toBe(true);
    expect(borDel.nextCash).toBe(225);

    // 3. Production helper blocks deletion of borrowed debt when cash is insufficient (30 < 50 -> deficit 20)
    const blockedDel = computeDirectDeletionWalletCash({ tx: borrowedTx, currentCash: 30, walletCurrency: 'USD' });
    expect(blockedDel.allowed).toBe(false);
    expect(blockedDel.deficitAmount).toBe(20);

    // 4. Server endpoint verification: seed walletCash $30 via authoritative test helper, backup unbacked borrowedTx ($50),
    // and verify delete-direct removes borrowedTx while keeping server-authoritative walletCash intact (anti-wallet-inflation shield).
    const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      walletCash: 30,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });
    expect(seedRes.status).toBe(200);
    const bkpRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      walletCash: 999,
      walletCurrency: 'USD',
      contacts: [localOnlineContact],
      transactions: [borrowedTx],
    });
    expect(bkpRes.status).toBe(200);
    expect(bkpRes.body.walletCash).toBe(30);

    const serverDelRes = await request(app).post('/api/transactions/delete-direct').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      transactionId: borrowedTx.id,
      mode: 'ONLINE',
    });
    expect(serverDelRes.status).toBe(200);
    expect(serverDelRes.body.deletedCount).toBeGreaterThanOrEqual(1);
    expect(serverDelRes.body.walletCash).toBe(30);

    const restored = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({ userId: uid, accountId: uid, mode: 'ONLINE' });
    expect(restored.status).toBe(200);
    expect(restored.body.walletCash).toBe(30);
    expect((restored.body.transactions || []).some((t: any) => t.id === borrowedTx.id)).toBe(false);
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


