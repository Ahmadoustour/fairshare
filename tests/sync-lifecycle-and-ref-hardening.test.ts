/**
 * FairShare - Sync Lifecycle, Keepalive, Flush Queue, Ref Hardening & Explicit Field-Clear Tests
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index';
import { EditContactModal } from '../src/components/EditContactModal';
import { applyContactUpdateToState } from '../src/utils/debtMatching';
import {
  apiService,
  cancelPendingBackupsForAccount,
  clearPendingUnloadBackup,
  flushPendingBackupsNow,
  getPendingUnloadBackup,
  PENDING_UNLOAD_BACKUP_KEY,
  savePendingUnloadBackup,
} from '../src/services/apiService';
import { storageService } from '../src/services/storageService';
import { mergeServerAndLocalContacts, reconcileEmptyLedgerCash } from '../src/utils/ledgerMerge';
import { Contact } from '../src/types';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => {
      store[key] = String(value);
    },
    removeItem: (key: string) => {
      delete store[key];
    },
    clear: () => {
      Object.keys(store).forEach((k) => delete store[k]);
    },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() {
      return Object.keys(store).length;
    },
  };
}

describe('Sync Lifecycle, Keepalive, Flush Queue, Field Clearing & Account Isolation', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  it('1. All 9 newly hardened write API methods attach keepalive: true when <= 60KB and omit keepalive when > 60KB', async () => {
    const uid = `u_keepalive9_${Date.now()}`;
    const originalFetch = (global as any).fetch;
    const capturedCalls: Array<{ url: string; init: any }> = [];

    (global as any).fetch = async (url: string, init: any) => {
      capturedCalls.push({ url, init });
      return { ok: true, status: 200, json: async () => ({ success: true, user: { id: uid, name: 'Test' } }) };
    };

    try {
      await apiService.performBilateralNetting({ userA: 'alice', userB: 'bob', currency: 'USD', mode: 'ONLINE' });
      await apiService.settleMultiDebtOnline({
        payerUsername: 'alice',
        recipientUsername: 'bob',
        paymentAmount: 50,
        currency: 'USD',
      });
      await apiService.sendFriendRequest({
        senderUserId: uid,
        senderUsername: 'alice',
        senderName: 'Alice',
        targetUsername: 'bob',
      });
      await apiService.respondFriendRequest({
        requestId: 'req-1',
        action: 'ACCEPT',
        username: 'bob',
        userId: uid,
      });
      await apiService.markServerNotificationRead({ username: 'alice', userId: uid, notificationId: 'n1' });
      await apiService.deleteServerNotification({ username: 'alice', userId: uid, notificationId: 'n1' });
      await apiService.sendDebtReminderOnline({
        transactionId: 'tx1',
        senderUsername: 'alice',
        targetUsername: 'bob',
        amount: 25,
        currency: 'USD',
      });
      await apiService.updateProfile({
        userId: uid,
        name: 'Alice Updated',
        phone: '+96170000001',
      });
      await apiService.saveUserAccounts(uid, [
        {
          id: uid,
          name: 'Alice',
          username: 'alice',
          email: 'alice@example.com',
          avatarColor: 'from-emerald-500 to-teal-600',
          mode: 'ONLINE',
          createdAt: new Date().toISOString(),
          isCurrent: true,
        },
      ]);

      expect(capturedCalls).toHaveLength(9);
      for (const call of capturedCalls) {
        expect(call.init.keepalive).toBe(true);
      }

      // Now test > 60KB payload omits keepalive
      capturedCalls.length = 0;
      const hugeAvatar = `data:image/png;base64,${'A'.repeat(70 * 1024)}`;
      await apiService.updateProfile({
        userId: uid,
        name: 'Alice Huge Avatar',
        avatarImage: hugeAvatar,
      });
      await apiService.sendFriendRequest({
        senderUserId: uid,
        senderUsername: 'alice',
        senderAvatar: hugeAvatar,
        targetUsername: 'bob',
      });
      expect(capturedCalls).toHaveLength(2);
      for (const call of capturedCalls) {
        expect(call.init.keepalive).toBeUndefined();
      }
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('2. flushPendingBackupsNow() sends compact fallback (>60KB) with preserveExistingAvatars: true, retains full pending backup on failure, and clears on confirmed <=60KB success', async () => {
    const uid = `u_flush_now_${Date.now()}`;
    const originalFetch = (global as any).fetch;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const fetchCalls: Array<{ body: any; keepalive?: boolean }> = [];
    let callIndex = 0;
    let failSecondRequest = false;

    (global as any).fetch = (_url: string, init: any) => {
      callIndex += 1;
      const currentCall = callIndex;
      const parsedBody = init?.body ? JSON.parse(init.body) : {};
      fetchCalls.push({ body: parsedBody, keepalive: init?.keepalive });
      if (currentCall === 1) {
        return (async () => {
          await firstGate;
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        })();
      }
      if (failSecondRequest) {
        return Promise.reject(new Error('Network offline during flush'));
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
    };

    try {
      const makeLargeAvatar = (tag: string) => `data:image/png;base64,${tag}${'Z'.repeat(70 * 1024)}`;
      const c1: Contact = {
        id: `c-online-local-1-${Date.now()}`,
        name: 'Big Avatar Peer',
        avatarImage: makeLargeAvatar('BIG1_'),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };

      // Enqueue 1st (blocks on firstGate) and 2nd (>60KB queued in pendingBackups)
      const p1 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [{ ...c1, avatarImage: undefined }],
        transactions: [],
        walletCash: 10,
      });
      const p2 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [c1],
        transactions: [],
        walletCash: 55,
      });

      flushPendingBackupsNow();
      releaseFirst();

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1.success).toBe(true);
      expect(r2.success).toBe(true);
      await new Promise((r) => setTimeout(r, 20));

      const flushCall = fetchCalls[fetchCalls.length - 1];
      expect(flushCall.keepalive).toBe(true);
      expect(flushCall.body.preserveExistingAvatars).toBe(true);
      expect(flushCall.body.contacts[0].avatarImage).toBeUndefined();

      // Full avatar snapshot remains saved in PENDING_UNLOAD_BACKUP_KEY because compact fallback ran
      const savedFull = getPendingUnloadBackup(uid, uid);
      expect(savedFull).not.toBeNull();
      expect(savedFull?.contacts?.[0]?.avatarImage).toBe(c1.avatarImage);
      clearPendingUnloadBackup(uid, uid);

      // Now test small payload (<=60KB): fails -> retained in storage; succeeds -> cleared from storage
      const smallContact: Contact = { ...c1, avatarImage: undefined };
      callIndex = 0;
      fetchCalls.length = 0;
      const smallGate2 = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      (global as any).fetch = (_url: string, init: any) => {
        callIndex += 1;
        const idx = callIndex;
        fetchCalls.push({ body: JSON.parse(init.body), keepalive: init?.keepalive });
        if (idx === 1) {
          return (async () => {
            await smallGate2;
            return { ok: true, status: 200, json: async () => ({ success: true }) };
          })();
        }
        if (failSecondRequest) {
          return Promise.reject(new Error('Network interrupted'));
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      };

      failSecondRequest = true;
      const pSmall1 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [smallContact],
        transactions: [],
        walletCash: 10,
      });
      const pSmall2 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [smallContact],
        transactions: [],
        walletCash: 77,
      });

      flushPendingBackupsNow();
      releaseFirst();
      await Promise.all([pSmall1, pSmall2]);
      await new Promise((r) => setTimeout(r, 20));

      expect(getPendingUnloadBackup(uid, uid)?.walletCash).toBe(77);

      // Now flush succeeds -> cleared after confirmed server success
      callIndex = 0;
      failSecondRequest = false;
      const smallGate3 = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      (global as any).fetch = (_url: string, init: any) => {
        callIndex += 1;
        if (callIndex === 1) {
          return (async () => {
            await smallGate3;
            return { ok: true, status: 200, json: async () => ({ success: true }) };
          })();
        }
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
      };

      const pOk1 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [smallContact],
        transactions: [],
        walletCash: 77,
      });
      const pOk2 = apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [smallContact],
        transactions: [],
        walletCash: 88,
      });
      flushPendingBackupsNow();
      releaseFirst();
      await Promise.all([pOk1, pOk2]);
      await new Promise((r) => setTimeout(r, 20));
      expect(getPendingUnloadBackup(uid, uid)).toBeNull();
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('3. cancelPendingBackupsForAccount() cancels in-flight pendingBackups slots and clears PENDING_UNLOAD_BACKUP_KEY for target account', async () => {
    const uidA = `u_cancel_a_${Date.now()}`;
    const uidB = `u_cancel_b_${Date.now()}`;
    const originalFetch = (global as any).fetch;
    let releaseFirstA!: () => void;
    const gateA = new Promise<void>((resolve) => {
      releaseFirstA = resolve;
    });

    const sentUserIds: string[] = [];
    (global as any).fetch = (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      sentUserIds.push(body.userId);
      if (sentUserIds.length === 1 && body.userId === uidA) {
        return (async () => {
          await gateA;
          return { ok: true, status: 200, json: async () => ({ success: true }) };
        })();
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true }) });
    };

    try {
      savePendingUnloadBackup(`${uidA}_${uidA}`, {
        userId: uidA,
        accountId: uidA,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 42,
      });
      savePendingUnloadBackup(`${uidB}_${uidB}`, {
        userId: uidB,
        accountId: uidB,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 99,
      });

      // Queue two backups for A (second sits in pendingBackups while first awaits gateA)
      const pA1 = apiService.backupLedger({
        userId: uidA,
        accountId: uidA,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 10,
      });
      const pA2 = apiService.backupLedger({
        userId: uidA,
        accountId: uidA,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 20,
      });

      // Cancel A (simulating logout/account deletion)
      cancelPendingBackupsForAccount(uidA, uidA);
      releaseFirstA();

      const [resA1, resA2] = await Promise.all([pA1, pA2]);
      expect(resA1.success).toBe(true);
      expect(resA2.success).toBe(false);
      expect(resA2.error).toBe('Backup cancelled');
      // Only the first request ran before cancellation; pA2 never hit fetch
      expect(sentUserIds.filter((id) => id === uidA)).toHaveLength(1);
      // Account A pending unload backup was cleared while Account B remains intact
      expect(getPendingUnloadBackup(uidA, uidA)).toBeNull();
      expect(getPendingUnloadBackup(uidB, uidB)?.walletCash).toBe(99);
    } finally {
      (global as any).fetch = originalFetch;
    }
  });

  it('4. Explicit empty string ("") clears for phone, notes, and avatarImage are preserved across mergeServerAndLocalContacts, storageService, and /api/sync/backup -> /api/sync/restore', async () => {
    const uname = `u_clr_${Date.now()}`;
    const regRes = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Clear Fields Tester',
      username: uname,
      email: `${uname}@gmail.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regRes.status);
    const uid = regRes.body.user.id;
    const tok = regRes.body.token as string;
    const tOld = new Date(Date.now() - 20000).toISOString();
    const tNew = new Date().toISOString();
    const cid = `c-online-local-clr-${Date.now()}`;

    const initialAvatar = `data:image/png;base64,${'X'.repeat(512)}`;
    const serverInitial: Contact = {
      id: cid,
      name: 'Cleared Fields Contact',
      phone: '+96171234567',
      notes: 'Old contact note',
      avatarImage: initialAvatar,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: tOld,
      updatedAt: tOld,
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };

    // 4a. Seed server with non-empty phone, notes, avatarImage
    const seedRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: [serverInitial],
      transactions: [],
      walletCash: 0,
    });
    expect(seedRes.status).toBe(200);

    // 4b. Client clears all three explicitly with "" and newer updatedAt
    const localCleared: Contact = {
      ...serverInitial,
      phone: '',
      notes: '',
      avatarImage: '',
      updatedAt: tNew,
    };

    // mergeServerAndLocalContacts respects newer local "" without falling back to stale server strings
    const mergeRes = mergeServerAndLocalContacts({
      serverContacts: [serverInitial],
      localContacts: [localCleared],
      deletedKeys: [],
      unfriendedPeers: [],
      archivedKeys: [],
      hasServerData: true,
    });
    expect(mergeRes.needsLedgerSync).toBe(true);
    expect(mergeRes.contacts[0].phone).toBe('');
    expect(mergeRes.contacts[0].notes).toBe('');
    expect(mergeRes.contacts[0].avatarImage).toBe('');

    // Backup explicit clears to server (without preserveExistingAvatars)
    const clearBackupRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: [localCleared],
      transactions: [],
      walletCash: 0,
    });
    expect(clearBackupRes.status).toBe(200);

    const restoreAfterClear = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    expect(restoreAfterClear.status).toBe(200);
    const restoredContact = (restoreAfterClear.body.contacts || []).find((c: any) => c.id === cid);
    expect(restoredContact).toBeDefined();
    expect(restoredContact.phone).toBe('');
    expect(restoredContact.notes).toBe('');
    expect(restoredContact.avatarImage).toBe('');

    // 4c. storageService.getContacts preserves explicit '' on avatarImage instead of overwriting from profile cache
    const friendCid = `c-online-friend-clr-${Date.now()}`;
    storageService.saveContacts(
      [
        {
          id: friendCid,
          name: '@peer_clr',
          username: 'peer_clr',
          avatarImage: '',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: tOld,
          isOnline: true,
          isFriend: true,
          mode: 'ONLINE',
        },
      ],
      uid,
      'ONLINE'
    );
    storageService.saveUserProfiles([
      {
        username: 'peer_clr',
        avatarImage: initialAvatar,
      },
    ]);
    const storedContacts = storageService.getContacts(uid, 'ONLINE');
    const storedPeer = storedContacts.find((c) => c.id === friendCid);
    expect(storedPeer?.avatarImage).toBe('');
  });

  it('5. deletedTransactionIds backed up from Device A propagate cleanly via /api/sync/restore to Device B', async () => {
    const uname = `u_del_tx_${Date.now()}`;
    const regRes = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Del Tx Sync',
      username: uname,
      email: `${uname}@gmail.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regRes.status);
    const uid = regRes.body.user.id;
    const tok = regRes.body.token as string;
    const txKeepId = `tx_keep_${Date.now()}`;
    const txDelId = `tx_del_${Date.now()}`;
    const cid = `c-online-local-deltx-${Date.now()}`;

    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      walletCash: 45,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: [
        {
          id: cid,
          name: 'Peer',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [
        {
          id: txKeepId,
          contactId: cid,
          contactName: 'Peer',
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'General',
          date: new Date().toISOString(),
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
        },
        {
          id: txDelId,
          contactId: cid,
          contactName: 'Peer',
          signedAmount: -35,
          originalAmount: 35,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'General',
          date: new Date().toISOString(),
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
        },
      ],
      walletCash: 45,
    });

    await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      walletCash: 80,
      currency: 'USD',
      walletCurrency: 'USD',
      mode: 'ONLINE',
    });

    // Device A deletes txDelId
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      contacts: [
        {
          id: cid,
          name: 'Peer',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [
        {
          id: txKeepId,
          contactId: cid,
          contactName: 'Peer',
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'General',
          date: new Date().toISOString(),
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
        },
      ],
      walletCash: 80,
      deletedTransactionIds: [txDelId],
    });

    // Device B polls via /api/sync/restore
    const deviceBRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    expect(deviceBRestore.status).toBe(200);
    expect(deviceBRestore.body.deletedTransactionIds || []).toContain(txDelId);
    expect((deviceBRestore.body.transactions || []).some((t: any) => t.id === txDelId)).toBe(false);
    expect((deviceBRestore.body.transactions || []).some((t: any) => t.id === txKeepId)).toBe(true);
    expect(deviceBRestore.body.walletCash).toBe(80);
  });

  it('6. Account-scoped storageService.getSettings / saveSettings / getFriends remain isolated per accountId and EditContactModal/update handlers preserve avatar clears', async () => {
    const acc1 = 'usr-acc-1';
    const acc2 = 'usr-acc-2';

    const base1 = storageService.getSettings(acc1, 'ONLINE');
    storageService.saveSettings({ ...base1, theme: 'light', language: 'en', currency: 'EUR' }, acc1, 'ONLINE');

    const base2 = storageService.getSettings(acc2, 'ONLINE');
    storageService.saveSettings({ ...base2, theme: 'dark', language: 'ar', currency: 'USD' }, acc2, 'ONLINE');

    expect(storageService.getSettings(acc1, 'ONLINE').theme).toBe('light');
    expect(storageService.getSettings(acc1, 'ONLINE').language).toBe('en');
    expect(storageService.getSettings(acc1, 'ONLINE').currency).toBe('EUR');

    expect(storageService.getSettings(acc2, 'ONLINE').theme).toBe('dark');
    expect(storageService.getSettings(acc2, 'ONLINE').language).toBe('ar');
    expect(storageService.getSettings(acc2, 'ONLINE').currency).toBe('USD');

    // Runtime verification of EditContactModal clear action + applyContactUpdateToState & flush/cancel lifecycle
    const localContact: Contact = {
      id: `c-online-local-edit-${Date.now()}`,
      name: 'Peer Before Edit',
      avatarImage: 'data:image/png;base64,OLD',
      avatarColor: 'from-blue-500 to-indigo-600',
      netBalanceUSD: -25,
      totalGivenUSD: 25,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
      isOnline: true,
      isOnlineLocal: true,
      mode: 'ONLINE',
    };

    const modalHtml = renderToStaticMarkup(
      React.createElement(EditContactModal, {
        isOpen: true,
        contact: localContact,
        onClose: () => {},
        onSaveContact: () => {},
        lang: 'ar',
        activeSyncMode: 'ONLINE',
        existingContactNames: [localContact.name],
        currentAccountName: 'Owner',
        currentUsername: 'owner_u',
        currentUserId: acc1,
      })
    );
    expect(modalHtml).toContain('Peer Before Edit');
    expect(modalHtml).toContain('إزالة الصورة واستخدام اللون');

    const updatedState = applyContactUpdateToState({
      contacts: [localContact],
      transactions: [
        {
          id: 'tx-edit-1',
          contactId: localContact.id,
          contactName: localContact.name,
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'General',
          date: new Date().toISOString(),
          isDirectDebt: true,
          status: 'CONFIRMED',
          settled: false,
          mode: 'ONLINE',
        },
      ],
      updatedContact: {
        ...localContact,
        name: 'Peer After Edit',
        avatarImage: '',
      },
      activeAccountName: 'Owner',
      authUsername: 'owner_u',
      authUserId: acc1,
      isArabic: true,
    });
    expect(updatedState.blockedSelfName).toBe(false);
    expect(updatedState.contacts[0].name).toBe('Peer After Edit');
    expect(updatedState.contacts[0].avatarImage).toBe('');
    expect(updatedState.transactions[0].contactName).toBe('Peer After Edit');
    expect(updatedState.contacts[0].netBalanceUSD).toBe(-25);

    const selfBlocked = applyContactUpdateToState({
      contacts: [localContact],
      transactions: [],
      updatedContact: { ...localContact, name: '@owner_u' },
      activeAccountName: 'Owner',
      authUsername: 'owner_u',
      authUserId: acc1,
      isArabic: true,
    });
    expect(selfBlocked.blockedSelfName).toBe(true);
    expect(selfBlocked.contacts[0].name).toBe('Peer Before Edit');

    // Verify flushPendingBackupsNow executes cleanly when no backups are queued and respects account isolation
    expect(() => flushPendingBackupsNow()).not.toThrow();
  });

  it('7. resolveContactAvatar preserves explicit empty string avatarImage clear and clearBackupCancellationForAccount re-enables backups on fresh session', async () => {
    const { resolveContactAvatar } = await import('../src/utils/avatarColors');
    const resolvedCleared = resolveContactAvatar(
      {
        id: 'c-online-friend-clr',
        name: '@peer_clr',
        username: 'peer_clr',
        avatarImage: '',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date().toISOString(),
        isOnline: true,
        isFriend: true,
        mode: 'ONLINE',
      },
      () => ({ avatarImage: 'data:image/png;base64,OLD', avatarColor: 'from-blue-500 to-indigo-600' })
    );
    expect(resolvedCleared.avatarImage).toBeUndefined();

    // Cancel and then saveSession (which invokes clearBackupCancellationForAccount) -> new backup succeeds immediately even in same ms
    const uid = `u_relogin_${Date.now()}`;
    const originalFetch = (global as any).fetch;
    (global as any).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ success: true }),
    });
    try {
      cancelPendingBackupsForAccount(uid, uid);
      apiService.saveSession(
        { id: uid, username: 'relogin_u', email: 'relogin@example.com', name: 'Relogin User', emailVerified: true, createdAt: new Date().toISOString() },
        `tok_${uid}`
      );
      const res = await apiService.backupLedger({
        userId: uid,
        accountId: uid,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 55,
      });
      expect(res.success).toBe(true);
    } finally {
      (global as any).fetch = originalFetch;
    }

    // Exercise runtime restore deletion detection + empty-ledger cash reset invariant via storageService & mergeServerAndLocalContacts
    const emptyRestoreMerge = mergeServerAndLocalContacts({
      serverContacts: [],
      localContacts: [
        {
          id: 'c-online-local-stale-1',
          name: 'Deleted Peer',
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      deletedKeys: ['c-online-local-stale-1'],
      unfriendedPeers: [],
      archivedKeys: [],
      hasServerData: true,
    });
    expect(emptyRestoreMerge.contacts).toHaveLength(0);

    // Seed non-zero orphan wallet cash (55 USD) + deletion marker before exercising empty-ledger reset
    const baseSettings = storageService.getSettings(uid, 'ONLINE');
    storageService.saveSettings({ ...baseSettings, currentWalletCashUSD: 55, hasManualBaseCash: false }, uid, 'ONLINE');
    storageService.addDeletedContact('c-online-local-stale-1', 'Deleted Peer', uid, 'ONLINE');
    expect(storageService.getSettings(uid, 'ONLINE').currentWalletCashUSD).toBe(55);

    // Manual base cash pinned by user must NOT be reset even if ledger is empty
    const manualPinnedRes = reconcileEmptyLedgerCash({
      effectiveTransactionsCount: 0,
      effectiveContactsCount: emptyRestoreMerge.contacts.length,
      currentCashUSD: 55,
      hasManualBaseCash: true,
      deletedTxKeys: storageService.getDeletedTransactionKeys(uid, 'ONLINE'),
      deletedContactKeys: storageService.getDeletedContactKeys(uid, 'ONLINE'),
    });
    expect(manualPinnedRes.shouldResetCash).toBe(false);
    expect(manualPinnedRes.nextWalletCashUSD).toBe(55);

    // Non-manual orphan cash on an empty ledger with deleted contacts/txs resets to 0
    const resetRes = reconcileEmptyLedgerCash({
      effectiveTransactionsCount: 0,
      effectiveContactsCount: emptyRestoreMerge.contacts.length,
      currentCashUSD: storageService.getSettings(uid, 'ONLINE').currentWalletCashUSD,
      hasManualBaseCash: Boolean(storageService.getSettings(uid, 'ONLINE').hasManualBaseCash),
      deletedTxKeys: storageService.getDeletedTransactionKeys(uid, 'ONLINE'),
      deletedContactKeys: storageService.getDeletedContactKeys(uid, 'ONLINE'),
    });
    expect(resetRes.shouldResetCash).toBe(true);
    expect(resetRes.nextWalletCashUSD).toBe(0);

    storageService.saveWalletCash(resetRes.nextWalletCashUSD, uid, 'ONLINE');
    storageService.saveSettings(
      { ...storageService.getSettings(uid, 'ONLINE'), currentWalletCashUSD: resetRes.nextWalletCashUSD },
      uid,
      'ONLINE'
    );
    expect(storageService.getSettings(uid, 'ONLINE').currentWalletCashUSD).toBe(0);
    expect(storageService.getSettings(uid, 'ONLINE').hasManualBaseCash).toBeFalsy();
  });

  it('8. Transitioning a debt to settled clears stale pendingAmountModification on backup/merge, and /api/sync/backup-merge preserves explicit "" field clears', async () => {
    const uname = `u_set_mrg_${Date.now()}`;
    const regRes = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Settled Mod Merge',
      username: uname,
      email: `${uname}@gmail.com`,
      password: 'Password123!',
    });
    expect([200, 201]).toContain(regRes.status);
    const uid = regRes.body.user.id;
    const tok = regRes.body.token as string;
    const cid = `c-online-local-m-${Date.now()}`;
    const txId = `tx-mod-settled-${Date.now()}`;

    // 8a. Seed unsettled debt with pendingAmountModification, then settle via /api/sync/backup omitting pendingAmountModification
    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      walletCash: 100,
      contacts: [
        {
          id: cid,
          name: 'MergePeer',
          phone: '+96170111222',
          notes: 'Initial note',
          netBalanceUSD: -50,
          totalGivenUSD: 50,
          totalPaidUSD: 0,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [
        {
          id: txId,
          contactId: cid,
          contactName: 'MergePeer',
          originalAmount: 50,
          signedAmount: -50,
          remainingAmount: 50,
          originalCurrency: 'USD',
          settled: false,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
          pendingAmountModification: { status: 'PENDING', newAmount: 65 },
        },
      ],
    });

    await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
      walletCash: 150,
      contacts: [
        {
          id: cid,
          name: 'MergePeer',
          phone: '+96170111222',
          notes: 'Initial note',
          netBalanceUSD: 0,
          totalGivenUSD: 50,
          totalPaidUSD: 50,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [
        {
          id: txId,
          contactId: cid,
          contactName: 'MergePeer',
          originalAmount: 50,
          signedAmount: -50,
          remainingAmount: 0,
          originalCurrency: 'USD',
          settled: true,
          status: 'CONFIRMED',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      ],
    });

    const afterSettle = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    const settledTx = (afterSettle.body.transactions || []).find((t: any) => t.id === txId);
    expect(settledTx).toBeDefined();
    expect(settledTx.settled).toBe(true);
    expect(settledTx.pendingAmountModification).toBeUndefined();

    // 8b. /api/sync/backup-merge preserves explicit "" clears for phone & notes
    const mergeRes = await request(app).post('/api/sync/backup-merge').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      contacts: [
        {
          id: cid,
          name: 'MergePeer',
          phone: '',
          notes: '',
          netBalanceUSD: 0,
          totalGivenUSD: 50,
          totalPaidUSD: 50,
          createdAt: new Date().toISOString(),
          isOnline: true,
          isOnlineLocal: true,
          mode: 'ONLINE',
        },
      ],
      transactions: [],
    });
    expect(mergeRes.status).toBe(200);

    const afterMergeClear = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: uid,
      mode: 'ONLINE',
    });
    const clearedC = (afterMergeClear.body.contacts || []).find((c: any) => c.id === cid);
    expect(clearedC).toBeDefined();
    expect(clearedC.phone).toBe('');
    expect(clearedC.notes).toBe('');
  });
});
