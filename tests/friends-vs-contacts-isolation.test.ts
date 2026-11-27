/**
 * FairShare - Strict Isolation Tests Between Friends (الأصدقاء) and Local Contacts (جهات الاتصال)
 * & Bulk 10-20 Contact Deletion + Immediate Recreation Across Repeated Reload/Restore Polls
 */
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import { AccountSecurityView } from '../src/components/AccountSecurityView';
import { storageService } from '../src/services/storageService';
import {
  isFriendContact,
  isLocalContact,
  isTransactionAssociatedWithContact,
  isTransactionForContact,
  calculateContactDebtMetrics,
  filterContactsForTab,
  resolveCategoryAfterContactCreation,
} from '../src/utils/debtMatching';
import { resolveContactAvatar } from '../src/utils/avatarColors';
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

describe('Friends vs Contacts Strict Isolation & Bulk Delete/Re-add Persistence', () => {
  const accountId = 'acc_iso_test_user';
  const mode = 'ONLINE';

  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  it('1. Password change tab labels use exact updated Arabic strings ("عبر كلمة المرور القديمة" and "عبر الإيميل") in rendered AccountSecurityView', () => {
    const html = renderToStaticMarkup(
      React.createElement(AccountSecurityView, {
        authUser: {
          id: accountId,
          username: 'iso_tester',
          email: 'iso@example.com',
          name: 'Iso Tester',
          emailVerified: true,
          createdAt: new Date().toISOString(),
        },
        accounts: [
          {
            id: accountId,
            name: 'Iso Tester',
            avatarColor: 'from-emerald-500 to-teal-600',
            createdAt: new Date().toISOString(),
            mode: 'ONLINE',
          },
        ],
        activeAccount: {
          id: accountId,
          name: 'Iso Tester',
          avatarColor: 'from-emerald-500 to-teal-600',
          createdAt: new Date().toISOString(),
          mode: 'ONLINE',
        },
        onUpdateAccount: () => {},
        onSwitchAccount: () => {},
        onDeleteAccount: () => {},
        security: { isEnabled: false, method: 'none', biometricsEnabled: false, hideBalances: false },
        onSaveSecurity: () => {},
        onLogout: () => {},
        contacts: [],
        transactions: [],
        walletCash: 0,
        onShowToast: () => {},
        lang: 'ar',
        initialSection: 'PROFILE',
        initialEditingPassword: true,
      })
    );
    expect(html).toContain('عبر كلمة المرور القديمة');
    expect(html).toContain('عبر الإيميل');
    expect(html).not.toContain('بكلمة المرور القديمة');
    expect(html).not.toContain('نسيت كلمة المرور (كود للايميل)');
  });

  it('2. Adding a transaction with same-named Friend & Local Contact NEVER mixes debts, balances, or cashflows', () => {
    const nowIso = new Date().toISOString();
    const myUsername = 'owner_u';
    const friendAhmad: Contact = {
      id: 'c-online-ahmad',
      name: '@ahmad',
      username: 'ahmad',
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      isOnlineLocal: false,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };
    const localAhmad: Contact = {
      id: 'c-online-local-ahmad-1',
      name: 'ahmad',
      isOnline: true,
      isOnlineVerified: false,
      isFriend: false,
      isOnlineLocal: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    const localDirectDebt: Transaction = {
      id: 'tx-local-dd-1',
      contactId: localAhmad.id,
      contactName: 'ahmad',
      senderUsername: myUsername,
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      category: 'General',
      isDirectDebt: true,
      status: 'CONFIRMED',
      settled: false,
      date: nowIso,
      mode: 'ONLINE',
    };
    // Even if a legacy/direct tx lacked contactId
    const localDirectNoId: Transaction = {
      id: 'tx-local-dd-2',
      contactName: 'ahmad',
      senderUsername: myUsername,
      signedAmount: -15,
      originalAmount: 15,
      originalCurrency: 'USD',
      category: 'Food & Dining',
      isDirectDebt: true,
      status: 'CONFIRMED',
      settled: false,
      date: nowIso,
      mode: 'ONLINE',
    };
    const friendPeerRequest: Transaction = {
      id: 'tx-peer-1',
      contactId: friendAhmad.id,
      contactName: '@ahmad',
      senderUsername: myUsername,
      targetUsername: 'ahmad',
      signedAmount: -120,
      originalAmount: 120,
      originalCurrency: 'USD',
      category: 'Loan & Repayment',
      status: 'CONFIRMED',
      settled: false,
      date: nowIso,
      mode: 'ONLINE',
    };

    const allTxs = [localDirectDebt, localDirectNoId, friendPeerRequest];

    // Direct debt NEVER matches Friend; Peer request NEVER matches Local Contact
    expect(isTransactionAssociatedWithContact(localDirectDebt, friendAhmad, myUsername)).toBe(false);
    expect(isTransactionAssociatedWithContact(localDirectNoId, friendAhmad, myUsername)).toBe(false);
    expect(isTransactionForContact(localDirectDebt, friendAhmad, myUsername)).toBe(false);
    expect(isTransactionForContact(localDirectNoId, friendAhmad, myUsername)).toBe(false);

    expect(isTransactionAssociatedWithContact(friendPeerRequest, localAhmad, myUsername)).toBe(false);
    expect(isTransactionForContact(friendPeerRequest, localAhmad, myUsername)).toBe(false);

    expect(isTransactionAssociatedWithContact(localDirectNoId, localAhmad, myUsername)).toBe(true);
    expect(isTransactionForContact(friendPeerRequest, friendAhmad, myUsername)).toBe(true);

    const friendMetrics = calculateContactDebtMetrics(friendAhmad, allTxs, myUsername);
    const localMetrics = calculateContactDebtMetrics(localAhmad, allTxs, myUsername);
    expect(friendMetrics.netBalanceUSD).toBe(-120);
    expect(localMetrics.netBalanceUSD).toBe(-55);
  });

  it('3. Archiving or restoring Friend @ahmad NEVER archives Local Contact ahmad or its transactions (and archive tabs stay isolated)', () => {
    const nowIso = new Date().toISOString();
    const friendAhmad: Contact = {
      id: 'c-online-ahmad',
      name: '@ahmad',
      username: 'ahmad',
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      isOnlineLocal: false,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isArchived: false,
    };
    const localAhmad: Contact = {
      id: 'c-online-local-ahmad-2',
      name: 'ahmad',
      isOnline: true,
      isOnlineVerified: false,
      isFriend: false,
      isOnlineLocal: true,
      mode: 'ONLINE',
      createdAt: nowIso,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isArchived: false,
    };
    const friendTx: Transaction = {
      id: 'tx-fr-1',
      contactId: friendAhmad.id,
      contactName: '@ahmad',
      senderUsername: 'owner_u',
      targetUsername: 'ahmad',
      signedAmount: -25,
      originalAmount: 25,
      originalCurrency: 'USD',
      category: 'General',
      settled: true,
      status: 'CONFIRMED',
      date: nowIso,
      mode: 'ONLINE',
    };
    const localTx: Transaction = {
      id: 'tx-loc-1',
      contactId: localAhmad.id,
      contactName: 'ahmad',
      senderUsername: 'owner_u',
      signedAmount: -10,
      originalAmount: 10,
      originalCurrency: 'USD',
      category: 'General',
      isDirectDebt: true,
      settled: true,
      status: 'CONFIRMED',
      date: nowIso,
      mode: 'ONLINE',
    };

    storageService.saveUserProfile({
      username: 'ahmad',
      name: '@ahmad',
      avatarColor: 'from-violet-500 to-purple-600',
      avatarImage: 'data:image/png;base64,FRIEND_IMG',
    });

    storageService.saveContacts([friendAhmad, localAhmad], accountId, mode);
    storageService.saveTransactions([friendTx, localTx], accountId, mode);

    // Archive Friend using friend ID + friend-user prefix (as App.tsx handleArchiveContact does)
    storageService.trackArchivedContactKey(friendAhmad.id, accountId);
    storageService.trackArchivedContactKey('friend-user:ahmad', accountId);

    const contactsAfterArchive = storageService.getContacts(accountId, mode);
    const txsAfterArchive = storageService.getTransactions(accountId, mode);

    const restoredFriend = contactsAfterArchive.find((c) => c.id === friendAhmad.id)!;
    const restoredLocal = contactsAfterArchive.find((c) => c.id === localAhmad.id)!;
    expect(restoredFriend.isArchived).toBe(true);
    expect(restoredLocal.isArchived).toBe(false);

    expect(txsAfterArchive.find((t) => t.id === friendTx.id)!.isArchived).toBe(true);
    expect(Boolean(txsAfterArchive.find((t) => t.id === localTx.id)!.isArchived)).toBe(false);

    // Archived Friend stays strictly in FRIENDS tab; never in CONTACTS tab
    const archivedOnly = contactsAfterArchive.filter((c) => c.isArchived);
    expect(filterContactsForTab(archivedOnly, 'FRIENDS').map((c) => c.id)).toEqual([friendAhmad.id]);
    expect(filterContactsForTab(archivedOnly, 'CONTACTS')).toHaveLength(0);

    // Local contact NEVER inherits friend avatar from profile cache
    const localAvatar = resolveContactAvatar(restoredLocal, (u) => storageService.getUserProfile(u));
    expect(localAvatar.avatarImage).toBeUndefined();
  });

  it('4. Adding a local contact (even starting with @ or matching a friend name) always routes to CONTACTS and never FRIENDS', () => {
    const newLocalAt: Contact = {
      id: `c-online-local-${Date.now()}`,
      name: '@my_local_friend',
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
    };
    expect(isLocalContact(newLocalAt)).toBe(true);
    expect(isFriendContact(newLocalAt)).toBe(false);
    expect(resolveCategoryAfterContactCreation(newLocalAt)).toBe('CONTACTS');
    expect(filterContactsForTab([newLocalAt], 'CONTACTS').map((c) => c.id)).toEqual([newLocalAt.id]);
    expect(filterContactsForTab([newLocalAt], 'FRIENDS')).toHaveLength(0);
  });

  it('5. Bulk deleting 15 contacts (each with 2-5 txs) and immediately re-adding same contacts + identical & new txs persists across 6 reload/restore polls', async () => {
    const ts = Date.now();
    const bulkUname = `bulk_jest_${ts}`;
    const regBulk = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Bulk Tester',
      username: bulkUname,
      email: `${bulkUname}@gmail.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regBulk.status);
    const userId = regBulk.body.user.id;
    const bulkTok = regBulk.body.token as string;
    const BULK_COUNT = 15;
    const oldCounts = [2, 3, 4, 5, 2, 3, 4, 5, 2, 3, 4, 5, 3, 3, 4]; // 52 txs
    const newCounts = [3, 4, 5, 5, 3, 3, 4, 5, 2, 3, 4, 5, 3, 4, 4]; // 57 txs

    const oldContacts: Contact[] = [];
    const oldTxs: Transaction[] = [];
    const nowIso = new Date().toISOString();

    for (let i = 0; i < BULK_COUNT; i++) {
      const cId = `c-online-local-jold-${ts}-${i}`;
      const cName = `BulkPerson_${i + 1}`;
      for (let j = 0; j < oldCounts[i]; j++) {
        const isDebt = j % 2 === 0;
        const amt = 10 + i + j * 2;
        oldTxs.push({
          id: `tx-jold-${ts}-${i}-${j}`,
          contactId: cId,
          contactName: cName,
          signedAmount: -amt,
          originalAmount: amt,
          originalCurrency: 'USD',
          flowType: isDebt ? 'YOU_PAID_THEM' : 'EXPENSE',
          category: 'General',
          isDirectDebt: isDebt,
          isDirectCashflow: !isDebt,
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
          date: nowIso,
          updatedAt: nowIso,
        });
      }
      oldContacts.push({
        id: cId,
        name: cName,
        netBalanceUSD: -20,
        totalGivenUSD: 0,
        totalPaidUSD: 20,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
        createdAt: nowIso,
      });
    }

    // 1. Seed 15 contacts + 52 transactions
    const rSeed = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${bulkTok}`)
      .send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: oldContacts,
        transactions: oldTxs,
        walletCash: 2500,
      });
    expect(rSeed.status).toBe(200);

    // 2. Simultaneously delete ALL 15 contacts and their 52 transactions
    const delCIds = oldContacts.map((c) => c.id);
    const delTxIds = oldTxs.map((t) => t.id);
    const rDel = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${bulkTok}`)
      .send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 2500,
        deletedContactIds: delCIds,
        deletedTransactionIds: delTxIds,
      });
    expect(rDel.status).toBe(200);

    // 3. Re-add ALL 15 same-named contacts with NEW IDs + identical & new transactions (57 txs)
    const newContacts: Contact[] = [];
    const newTxs: Transaction[] = [];
    for (let i = 0; i < BULK_COUNT; i++) {
      const cId = `c-online-local-jnew-${ts}-${i}`;
      const cName = `BulkPerson_${i + 1}`;
      for (let j = 0; j < newCounts[i]; j++) {
        const isIdentical = j < 2;
        const amt = isIdentical ? (10 + i + j * 2) : (100 + i * 3 + j * 5);
        const isDebt = j % 2 === 0;
        newTxs.push({
          id: `tx-jnew-${ts}-${i}-${j}`,
          contactId: cId,
          contactName: cName,
          signedAmount: -amt,
          originalAmount: amt,
          originalCurrency: 'USD',
          flowType: isDebt ? 'YOU_PAID_THEM' : 'EXPENSE',
          category: isIdentical ? 'General' : 'Shopping',
          isDirectDebt: isDebt,
          isDirectCashflow: !isDebt,
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
          date: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        });
      }
      newContacts.push({
        id: cId,
        name: cName,
        netBalanceUSD: -30,
        totalGivenUSD: 0,
        totalPaidUSD: 30,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
      });
    }

    const rReadd = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${bulkTok}`)
      .send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: newContacts,
        transactions: newTxs,
        walletCash: 1900,
        deletedContactIds: delCIds,
        deletedTransactionIds: delTxIds,
      });
    expect(rReadd.status).toBe(200);

    // 4. Perform 6 consecutive reload/restore checks verifying none disappear or revert
    for (let p = 0; p < 6; p++) {
      const rPoll = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${bulkTok}`)
        .send({ userId, accountId: 'acc_current', mode: 'ONLINE' });
      expect(rPoll.status).toBe(200);
      const pContacts: Contact[] = rPoll.body?.contacts || [];
      const pTxs: Transaction[] = rPoll.body?.transactions || [];
      expect(pContacts.length).toBe(BULK_COUNT);
      expect(pTxs.length).toBe(newTxs.length);
      for (const nc of newContacts) {
        const found = pContacts.find((c) => c.id === nc.id);
        expect(found).toBeDefined();
        expect(found!.isArchived).not.toBe(true);
        expect(isLocalContact(found!)).toBe(true);
        expect(isFriendContact(found!)).toBe(false);
      }
      for (const oldCId of delCIds) {
        expect(pContacts.some((c) => c.id === oldCId)).toBe(false);
      }
    }
  });

  it('6. Accepting a friend request (both A->B accepted by B and mutual auto-accept) places accepted friends ONLY in FRIENDS and NEVER in CONTACTS for both users', async () => {
    const shortTs = String(Date.now()).slice(-7);
    const u1 = `acc_u1_${shortTs}`;
    const u2 = `acc_u2_${shortTs}`;
    const u3 = `acc_u3_${shortTs}`;

    const [r1, r2, r3] = await Promise.all([
      request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'User One',
        username: u1,
        email: `${u1}@gmail.com`,
        password: 'Password123!',
      }),
      request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'User Two',
        username: u2,
        email: `${u2}@gmail.com`,
        password: 'Password123!',
      }),
      request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        name: 'User Three',
        username: u3,
        email: `${u3}@gmail.com`,
        password: 'Password123!',
      }),
    ]);
    expect([200, 201]).toContain(r1.status);
    expect([200, 201]).toContain(r2.status);
    expect([200, 201]).toContain(r3.status);
    const tok1 = r1.body.token as string;
    const tok2 = r2.body.token as string;
    const tok3 = r3.body.token as string;
    for (const [uid, em, tok] of [
      [r1.body.user.id, `${u1}@gmail.com`, tok1],
      [r2.body.user.id, `${u2}@gmail.com`, tok2],
      [r3.body.user.id, `${u3}@gmail.com`, tok3],
    ]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    // Case A: u1 sends to u2, u2 accepts
    await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).set('x-fairshare-test', 'true').send({
      senderUsername: u1,
      targetUsername: u2,
    });
    const reqList = await request(app).get(`/api/friends/requests?username=${u2}`).set('Authorization', `Bearer ${tok2}`);
    const reqId = reqList.body?.incoming?.find((r: any) => r.senderUsername === u1)?.id;
    expect(reqId).toBeDefined();
    const accRes = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok2}`).set('x-fairshare-test', 'true').send({
      requestId: reqId,
      username: u2,
      action: 'ACCEPT',
    });
    expect(accRes.status).toBe(200);

    // Case B: Mutual auto-accept between u1 and u3
    await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok1}`).set('x-fairshare-test', 'true').send({
      senderUsername: u1,
      targetUsername: u3,
    });
    const autoRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok3}`).set('x-fairshare-test', 'true').send({
      senderUsername: u3,
      targetUsername: u1,
    });
    expect(autoRes.status).toBe(200);
    expect(autoRes.body.autoAccepted).toBe(true);

    const [rest1, rest2, rest3] = await Promise.all([
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok1}`).send({ userId: r1.body.user.id, accountId: r1.body.user.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok2}`).send({ userId: r2.body.user.id, accountId: r2.body.user.id, mode: 'ONLINE' }),
      request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok3}`).send({ userId: r3.body.user.id, accountId: r3.body.user.id, mode: 'ONLINE' }),
    ]);

    expect(filterContactsForTab(rest1.body.contacts || [], 'CONTACTS')).toHaveLength(0);
    expect(filterContactsForTab(rest1.body.contacts || [], 'FRIENDS').map((c) => c.username)).toEqual(
      expect.arrayContaining([u2, u3])
    );

    expect(filterContactsForTab(rest2.body.contacts || [], 'CONTACTS')).toHaveLength(0);
    expect(filterContactsForTab(rest2.body.contacts || [], 'FRIENDS').map((c) => c.username)).toEqual([u1]);

    expect(filterContactsForTab(rest3.body.contacts || [], 'CONTACTS')).toHaveLength(0);
    expect(filterContactsForTab(rest3.body.contacts || [], 'FRIENDS').map((c) => c.username)).toEqual([u1]);
  });

  it('7. Server /api/sync/restore preserves archived Friend in FRIENDS archive while keeping same-named Local Contact & txs active in CONTACTS', async () => {
    const archUname = `arch_iso_${String(Date.now()).slice(-8)}`;
    const regArch = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Arch Iso Tester',
      username: archUname,
      email: `${archUname}@gmail.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regArch.status);
    const userId = regArch.body.user.id;
    const archTok = regArch.body.token as string;
    const sameName = 'samer_peer';
    const archivedFriend: Contact = {
      id: `c-online-${sameName}`,
      name: `@${sameName}`,
      username: sameName,
      isOnline: true,
      isOnlineVerified: true,
      isFriend: true,
      isOnlineLocal: false,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isArchived: true,
      archivedAt: new Date().toISOString(),
    };
    const activeLocal: Contact = {
      id: `c-online-local-${Date.now()}`,
      name: sameName,
      isOnline: true,
      isOnlineVerified: false,
      isFriend: false,
      isOnlineLocal: true,
      mode: 'ONLINE',
      createdAt: new Date().toISOString(),
      netBalanceUSD: -45,
      totalGivenUSD: 0,
      totalPaidUSD: 45,
      isArchived: false,
    };
    const activeLocalTx: Transaction = {
      id: `tx-loc-srv-${Date.now()}`,
      contactId: activeLocal.id,
      contactName: sameName,
      signedAmount: -45,
      originalAmount: 45,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'General',
      isDirectDebt: true,
      status: 'CONFIRMED',
      settled: false,
      mode: 'ONLINE',
      date: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const bRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${archTok}`)
      .send({
        userId,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [archivedFriend, activeLocal],
        transactions: [activeLocalTx],
        walletCash: 100,
      });
    expect(bRes.status).toBe(200);

    const rRes = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${archTok}`)
      .send({ userId, accountId: 'acc_current', mode: 'ONLINE' });
    expect(rRes.status).toBe(200);

    const contacts: Contact[] = rRes.body.contacts || [];
    const friendRestored = contacts.find((c) => c.id === archivedFriend.id)!;
    const localRestored = contacts.find((c) => c.id === activeLocal.id)!;
    expect(friendRestored.isArchived).toBe(true);
    expect(isFriendContact(friendRestored)).toBe(true);
    expect(localRestored.isArchived).toBe(false);
    expect(isLocalContact(localRestored)).toBe(true);
    expect(filterContactsForTab(contacts.filter((c) => c.isArchived), 'FRIENDS').map((c) => c.id)).toEqual([archivedFriend.id]);
    expect(filterContactsForTab(contacts.filter((c) => !c.isArchived), 'CONTACTS').map((c) => c.id)).toEqual([activeLocal.id]);
  });
});
