import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import { notificationService } from '../src/services/notificationService.ts';
import { calculateContactDebtMetrics, canArchiveContact, cleanUsername, isTransactionDeleteDisabled } from '../src/utils/debtMatching.ts';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { Contact, Transaction } from '../src/types/index.ts';

function expectRenderedDeleteDisabled(tx: any, viewerUsername: string, expectedDisabled: boolean) {
  const html = renderToStaticMarkup(
    React.createElement(UnifiedExpensesAndGroups, {
      transactions: [tx],
      currencyCode: 'USD',
      walletCash: 5000,
      walletCurrency: 'USD',
      lang: 'ar',
      onDeleteTransaction: () => {},
      currentUsername: viewerUsername,
      activeSyncMode: 'ONLINE',
      highlightedTxId: tx.id,
    })
  );
  if (expectedDisabled) {
    expect(html).toMatch(/<button[^>]*?(?:disabled=""|\sdisabled(?:\s|>|=))[^>]*>(?:(?!<\/button>).)*?(?:حذف المعاملة|إلغاء وحذف)/);
  } else {
    expect(html).toContain('حذف المعاملة');
    expect(html).not.toMatch(/<button[^>]*?(?:disabled=""|\sdisabled(?:\s|>|=))[^>]*>(?:(?!<\/button>).)*?(?:حذف المعاملة|إلغاء وحذف)/);
  }
}

const TEST_TIMEOUT_MS = 600_000;
const OSCILLATION_ROUNDS = Number(process.env.OSCILLATION_ROUNDS || 6);
const OSCILLATION_INTERVAL_MS = Number(process.env.OSCILLATION_INTERVAL_MS || 2500);
let sharedServer: any = null;
const apiReq = () => request(sharedServer || app);

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const origLs = (globalThis as any).localStorage;
  (globalThis as any).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  };
  return {
    store,
    restore: () => {
      (globalThis as any).localStorage = origLs;
      clearVaultCacheForTest();
    },
  };
}

function clearRateLimitFor(userId: string) {
  txWriteRateLimitStore.delete(`txw:sub:${String(userId || '').trim().toLowerCase()}`);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface FriendTestUser {
  user: any;
  token: string;
  username: string;
  email: string;
  initialCash: number;
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-BilateralFriendsE2E'): Promise<string> {
  const ch = await apiReq().get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await apiReq()
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createVerifiedFriendUser(
  prefix: string,
  seed: number,
  initialCash = 20_000,
  walletCurrency: 'USD' | 'EUR' = 'USD'
): Promise<FriendTestUser> {
  const uname = `${prefix}_${seed}`.toLowerCase().slice(0, 26);
  const email = `${uname}@example.com`;
  const botToken = await getBotToken();
  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('x-fairshare-test', 'true')
    .send({
      name: `User ${prefix}`,
      username: uname,
      email,
      password: 'Password123!',
      botChallengeToken: botToken,
    });
  expect([200, 201]).toContain(reg.status);
  const user = reg.body.user;
  const token = reg.body.token as string;

  const otpRes = await apiReq()
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email });
  expect(otpRes.status).toBe(200);

  const verRes = await apiReq()
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email, otp: otpRes.body.code });
  expect(verRes.status).toBe(200);

  const seedCash = await apiReq()
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .set('x-fairshare-test', 'true')
    .send({
      userId: user.id,
      accountId: user.id,
      mode: 'ONLINE',
      walletCash: initialCash,
      currency: walletCurrency,
      walletCurrency,
    });
  expect(seedCash.status).toBe(200);

  return { user, token, username: uname, email, initialCash };
}

async function fetchUserSnapshot(u: FriendTestUser) {
  const [restoreRes, reqsRes, notifsRes] = await Promise.all([
    apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' }),
    apiReq()
      .get('/api/friends/requests')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ username: u.username, userId: u.user.id }),
    apiReq()
      .get('/api/notifications')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ username: u.username }),
  ]);
  expect(restoreRes.status).toBe(200);
  expect(reqsRes.status).toBe(200);
  expect(notifsRes.status).toBe(200);
  return {
    restore: restoreRes.body,
    requests: reqsRes.body,
    notifications: (notifsRes.body.notifications || []) as any[],
  };
}

function summarizeUserBalances(contacts: Contact[], txs: Transaction[], ownerUsername: string) {
  const myUser = cleanUsername(ownerUsername);
  const byPeer = new Map<string, number>();
  let owedToMe = 0;
  let iOwe = 0;
  for (const c of contacts || []) {
    const metrics = calculateContactDebtMetrics(c, txs, myUser);
    const nb = round2(Number(metrics.netBalanceUSD || 0));
    byPeer.set(cleanUsername(c.username || c.name), nb);
    if (nb < -0.001) owedToMe += Math.abs(nb);
    else if (nb > 0.001) iOwe += nb;
  }
  return {
    owedToMe: round2(owedToMe),
    iOwe: round2(iOwe),
    byPeer,
  };
}

interface ExpectedUserCheck {
  user: FriendTestUser;
  expectedCash?: number;
  expectedOwedToMe?: number;
  expectedIOwe?: number;
  expectedPeerBalances?: Record<string, number>;
  expectedFriendUsernames?: string[];
  absentFriendUsernames?: string[];
  expectedMinNotifs?: number;
  requiredTxIds?: string[];
  absentTxIds?: string[];
  expectedTxStatuses?: Record<string, string>;
  expectedDueDates?: Record<string, string | null>;
  expectedTxSettled?: string[];
  expectedMinHistoryLen?: Record<string, number>;
  expectedCleanPendingTxIds?: string[];
  expectedArchivedContactIds?: string[];
  expectedArchivedTxIds?: string[];
  expectedArchivedContactCount?: number;
  expectedAbsentNotifIds?: string[];
  expectedReadNotifIds?: string[];
  expectedUnreadNotifCount?: number;
  staleBackupAttempt?: {
    updatedAt?: string;
    txOverrides?: any[];
    contactOverrides?: any[];
    walletCashOverride?: number;
  };
}

/**
 * Polls & reloads ALL specified users concurrently across 6 cycles spaced by 2.5s (15 seconds total).
 * Fails immediately if ANY number, transaction, contact, archive state, friend request, or notification disappears, reverts, or oscillates.
 */
async function verifyNetworkStability15s(
  checks: ExpectedUserCheck[],
  reloadCount = OSCILLATION_ROUNDS,
  intervalMs = OSCILLATION_INTERVAL_MS
) {
  for (const chk of checks) {
    if (!chk.staleBackupAttempt) continue;
    const preSnap = await fetchUserSnapshot(chk.user);
    const staleIso = chk.staleBackupAttempt.updatedAt || '2020-01-01T00:00:00.000Z';
    const baseTxs = (preSnap.restore.transactions || []) as any[];
    const baseContacts = (preSnap.restore.contacts || []) as any[];
    const staleTxs = (chk.staleBackupAttempt.txOverrides ?? baseTxs).map((t: any) => ({ ...t, updatedAt: staleIso }));
    const staleContacts = (chk.staleBackupAttempt.contactOverrides ?? baseContacts).map((c: any) => ({ ...c, updatedAt: staleIso }));
    const staleRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${chk.user.token}`)
      .send({
        userId: chk.user.user.id,
        accountId: chk.user.user.id,
        username: chk.user.username,
        mode: 'ONLINE',
        walletCash: chk.staleBackupAttempt.walletCashOverride ?? Number(preSnap.restore.walletCash ?? 0),
        contacts: staleContacts,
        transactions: staleTxs,
        clientUpdatedAt: staleIso,
        updatedAt: staleIso,
      });
    expect([200, 400, 409, 429]).toContain(staleRes.status);
  }

  const baselines = new Map<
    string,
    {
      walletCash: number;
      txCount: number;
      settledCount: number;
      txRemainingState: string[];
      archivedTxIds: string[];
      archivedContactIds: string[];
      contactCount: number;
      perPersonNet: Array<[string, number]>;
      friendsCount: number;
      friendUsernames: string[];
      incomingReqCount: number;
      incomingReqIds: string[];
      outgoingReqCount: number;
      outgoingReqIds: string[];
      notifIds: string[];
      notifUnreadCount: number;
      owedToMe: number;
      iOwe: number;
    }
  >();

  let lastSnapshots = new Map<string, Awaited<ReturnType<typeof fetchUserSnapshot>>>();

  for (let round = 1; round <= reloadCount; round++) {
    if (intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }

    const roundSnapshots = new Map<string, Awaited<ReturnType<typeof fetchUserSnapshot>>>();
    for (const chk of checks) {
      clearVaultCacheForTest();
      const snap = await fetchUserSnapshot(chk.user);
      roundSnapshots.set(chk.user.username, snap);

      const txs = (snap.restore.transactions || []) as Transaction[];
      const contacts = (snap.restore.contacts || []) as Contact[];
      const friends = (snap.requests.friends || []) as any[];
      const incoming = (snap.requests.incoming || []) as any[];
      const outgoing = (snap.requests.outgoing || []) as any[];
      const notifs = snap.notifications;
      const walletCash = Number(snap.restore.walletCash ?? 0);
      const balances = summarizeUserBalances(contacts, txs, chk.user.username);

      if (chk.expectedCash !== undefined) {
        expect(Math.abs(walletCash - chk.expectedCash)).toBeLessThanOrEqual(0.05);
      }
      if (chk.expectedOwedToMe !== undefined) {
        expect(Math.abs(balances.owedToMe - chk.expectedOwedToMe)).toBeLessThanOrEqual(0.05);
      }
      if (chk.expectedIOwe !== undefined) {
        expect(Math.abs(balances.iOwe - chk.expectedIOwe)).toBeLessThanOrEqual(0.05);
      }
      if (chk.expectedPeerBalances) {
        for (const [peerU, expNb] of Object.entries(chk.expectedPeerBalances)) {
          const actualNb = balances.byPeer.get(cleanUsername(peerU)) ?? 0;
          expect(Math.abs(actualNb - expNb)).toBeLessThanOrEqual(0.05);
        }
      }
      if (chk.expectedFriendUsernames) {
        const friendSet = new Set(friends.map((f) => cleanUsername(typeof f === 'string' ? f : (f.username || f.name))));
        for (const fu of chk.expectedFriendUsernames) {
          expect(friendSet.has(cleanUsername(fu))).toBe(true);
        }
      }
      if (chk.absentFriendUsernames) {
        const friendSet = new Set(friends.map((f) => cleanUsername(typeof f === 'string' ? f : (f.username || f.name))));
        for (const afu of chk.absentFriendUsernames) {
          expect(friendSet.has(cleanUsername(afu))).toBe(false);
        }
      }
      if (chk.expectedMinNotifs !== undefined) {
        expect(notifs.length).toBeGreaterThanOrEqual(chk.expectedMinNotifs);
      }
      if (chk.expectedAbsentNotifIds) {
        const notifIdSet = new Set(notifs.map((n) => String(n.id || '')));
        for (const absNid of chk.expectedAbsentNotifIds) {
          expect(notifIdSet.has(absNid)).toBe(false);
        }
      }
      if (chk.expectedReadNotifIds) {
        const notifById = new Map(notifs.map((n) => [String(n.id || ''), n]));
        for (const readNid of chk.expectedReadNotifIds) {
          const foundN = notifById.get(readNid);
          expect(foundN).toBeDefined();
          expect(Boolean(foundN?.isRead || foundN?.read)).toBe(true);
        }
      }
      if (chk.expectedUnreadNotifCount !== undefined) {
        const unreadCount = notifs.filter((n) => !n.isRead && !n.read).length;
        expect(unreadCount).toBe(chk.expectedUnreadNotifCount);
      }

      const idSet = new Set<string>();
      const txByCanonicalId = new Map<string, any>();
      for (const t of txs) {
        if (t.id) {
          idSet.add(t.id);
          idSet.add(String(t.id).replace(/^tx_mirror_/, ''));
          txByCanonicalId.set(t.id, t);
          txByCanonicalId.set(String(t.id).replace(/^tx_mirror_/, ''), t);
        }
        if (t.originalTxId) {
          idSet.add(t.originalTxId);
          txByCanonicalId.set(t.originalTxId, t);
        }
      }
      for (const reqId of chk.requiredTxIds || []) {
        expect(idSet.has(reqId)).toBe(true);
      }
      for (const absId of chk.absentTxIds || []) {
        expect(idSet.has(absId)).toBe(false);
      }
      if (chk.expectedTxStatuses) {
        for (const [tid, expStatus] of Object.entries(chk.expectedTxStatuses)) {
          expect(txByCanonicalId.get(tid)?.status).toBe(expStatus);
        }
      }
      if (chk.expectedDueDates) {
        for (const [tid, expDue] of Object.entries(chk.expectedDueDates)) {
          const foundT = txByCanonicalId.get(tid);
          expect(foundT).toBeDefined();
          if (expDue === null) {
            expect(foundT?.dueDate || null).toBeNull();
          } else {
            expect(foundT?.dueDate).toBe(expDue);
          }
        }
      }
      if (chk.expectedTxSettled) {
        for (const tid of chk.expectedTxSettled) {
          const foundT = txByCanonicalId.get(tid);
          expect(foundT).toBeDefined();
          expect(Boolean(foundT?.settled)).toBe(true);
          expect(Number(foundT?.remainingAmount || 0)).toBe(0);
        }
      }
      if (chk.expectedMinHistoryLen) {
        for (const [tid, minLen] of Object.entries(chk.expectedMinHistoryLen)) {
          const foundT = txByCanonicalId.get(tid);
          expect(foundT).toBeDefined();
          const hLen = Array.isArray(foundT?.amountModificationHistory) ? foundT.amountModificationHistory.length : 0;
          expect(hLen).toBeGreaterThanOrEqual(minLen);
        }
      }
      if (chk.expectedCleanPendingTxIds) {
        for (const tid of chk.expectedCleanPendingTxIds) {
          const foundT = txByCanonicalId.get(tid);
          expect(foundT).toBeDefined();
          expect(foundT?.pendingAmountModification?.status).not.toBe('PENDING');
          expect(foundT?.pendingExtension?.status).not.toBe('PENDING');
          expect(foundT?.pendingSettlement?.status).not.toBe('PENDING');
        }
      }

      const archivedTxIds = txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort();
      const archivedContactIds = contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort();
      if (chk.expectedArchivedContactCount !== undefined) {
        expect(archivedContactIds.length).toBe(chk.expectedArchivedContactCount);
      }
      if (chk.expectedArchivedContactIds) {
        const archCSet = new Set(archivedContactIds);
        for (const cid of chk.expectedArchivedContactIds) {
          expect(archCSet.has(cid)).toBe(true);
        }
      }
      if (chk.expectedArchivedTxIds) {
        const archTSet = new Set(archivedTxIds);
        for (const tid of chk.expectedArchivedTxIds) {
          expect(archTSet.has(tid)).toBe(true);
        }
      }

      // Mirror local encrypted vault parity on every reload cycle
      storageService.saveTransactions(txs, chk.user.user.id, 'ONLINE');
      storageService.saveContacts(contacts, chk.user.user.id, 'ONLINE');
      storageService.saveWalletCash(walletCash, chk.user.user.id, 'ONLINE');
      clearVaultCacheForTest();
      expect(storageService.getTransactions(chk.user.user.id, 'ONLINE')).toHaveLength(txs.length);
      expect(Math.abs(storageService.getWalletCash(chk.user.user.id, 'ONLINE') - walletCash)).toBeLessThanOrEqual(0.01);

      const notifIdsSorted = notifs.map((n) => String(n.id || '')).sort();
      const txRemainingState = txs
        .map((t: any) => {
          const hLen = Array.isArray(t.amountModificationHistory) ? t.amountModificationHistory.length : 0;
          const pMod = Boolean(t.pendingAmountModification?.status === 'PENDING');
          const pExt = Boolean(t.pendingExtension?.status === 'PENDING');
          const pSet = Boolean(t.pendingSettlement?.status === 'PENDING');
          return `${t.id}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${Boolean(t.settled)}:${t.status || ''}:${t.dueDate || ''}:${hLen}:${pMod}:${pExt}:${pSet}:${Boolean(t.isArchived)}`;
        })
        .sort();
      const perPersonNet: Array<[string, number]> = Array.from(balances.byPeer.entries()).sort((a, b) => a[0].localeCompare(b[0]));

      const friendUsernames = friends
        .map((f) => cleanUsername(typeof f === 'string' ? f : (f.username || f.name || '')))
        .sort();
      const incomingReqIds = incoming.map((r) => String(r.id || '')).sort();
      const outgoingReqIds = outgoing.map((r) => String(r.id || '')).sort();

      const currentSummary = {
        walletCash,
        txCount: txs.length,
        settledCount: txs.filter((t) => Boolean(t.settled)).length,
        txRemainingState,
        archivedTxIds,
        archivedContactIds,
        contactCount: contacts.length,
        perPersonNet,
        friendsCount: friends.length,
        friendUsernames,
        incomingReqCount: incoming.length,
        incomingReqIds,
        outgoingReqCount: outgoing.length,
        outgoingReqIds,
        notifIds: notifIdsSorted,
        notifUnreadCount: notifs.filter((n) => !n.isRead && !n.read).length,
        owedToMe: balances.owedToMe,
        iOwe: balances.iOwe,
      };

      const prev = baselines.get(chk.user.username);
      if (!prev) {
        baselines.set(chk.user.username, currentSummary);
      } else {
        expect(currentSummary.walletCash).toBe(prev.walletCash);
        expect(currentSummary.txCount).toBe(prev.txCount);
        expect(currentSummary.settledCount).toBe(prev.settledCount);
        expect(currentSummary.txRemainingState).toEqual(prev.txRemainingState);
        expect(currentSummary.archivedTxIds).toEqual(prev.archivedTxIds);
        expect(currentSummary.archivedContactIds).toEqual(prev.archivedContactIds);
        expect(currentSummary.contactCount).toBe(prev.contactCount);
        expect(currentSummary.perPersonNet).toEqual(prev.perPersonNet);
        expect(currentSummary.friendsCount).toBe(prev.friendsCount);
        expect(currentSummary.friendUsernames).toEqual(prev.friendUsernames);
        expect(currentSummary.incomingReqCount).toBe(prev.incomingReqCount);
        expect(currentSummary.incomingReqIds).toEqual(prev.incomingReqIds);
        expect(currentSummary.outgoingReqCount).toBe(prev.outgoingReqCount);
        expect(currentSummary.outgoingReqIds).toEqual(prev.outgoingReqIds);
        expect(currentSummary.notifIds).toEqual(prev.notifIds);
        expect(currentSummary.notifUnreadCount).toBe(prev.notifUnreadCount);
        expect(currentSummary.owedToMe).toBe(prev.owedToMe);
        expect(currentSummary.iOwe).toBe(prev.iOwe);
      }
    }
    lastSnapshots = roundSnapshots;
  }

  return lastSnapshots;
}

async function connectAsFriends(sender: FriendTestUser, receiver: FriendTestUser) {
  const sendRes = await apiReq()
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${sender.token}`)
    .send({
      senderUserId: sender.user.id,
      senderUsername: sender.username,
      senderName: sender.user.name,
      targetUsername: receiver.username,
    });
  expect(sendRes.status).toBe(200);
  const reqId = sendRes.body.request?.id;
  expect(reqId).toBeDefined();

  // Notification check: ONLY receiver gets FRIEND_REQUEST_RECEIVED
  const [sNotifs, rNotifs] = await Promise.all([
    apiReq().get(`/api/notifications?username=${sender.username}`).set('Authorization', `Bearer ${sender.token}`),
    apiReq().get(`/api/notifications?username=${receiver.username}`).set('Authorization', `Bearer ${receiver.token}`),
  ]);
  expect(
    (rNotifs.body.notifications || []).some(
      (n: any) => n.type === 'FRIEND_REQUEST_RECEIVED' && String(n.message || '').includes(sender.username)
    )
  ).toBe(true);
  expect(
    (sNotifs.body.notifications || []).some(
      (n: any) => n.type === 'FRIEND_REQUEST_RECEIVED' && String(n.message || '').includes(sender.username)
    )
  ).toBe(false);

  const accRes = await apiReq()
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${receiver.token}`)
    .send({
      requestId: reqId,
      action: 'ACCEPT',
      username: receiver.username,
      userId: receiver.user.id,
    });
  expect(accRes.status).toBe(200);

  // Notification check: ONLY original sender gets FRIEND_REQUEST_ACCEPTED (NOT receiver who clicked accept)
  const [sNotifsAfter, rNotifsAfter] = await Promise.all([
    apiReq().get(`/api/notifications?username=${sender.username}`).set('Authorization', `Bearer ${sender.token}`),
    apiReq().get(`/api/notifications?username=${receiver.username}`).set('Authorization', `Bearer ${receiver.token}`),
  ]);
  expect(
    (sNotifsAfter.body.notifications || []).some(
      (n: any) => n.type === 'FRIEND_REQUEST_ACCEPTED' && String(n.message || '').includes(receiver.username)
    )
  ).toBe(true);
  expect(
    (rNotifsAfter.body.notifications || []).some(
      (n: any) => n.type === 'FRIEND_REQUEST_ACCEPTED' && String(n.message || '').includes(receiver.username)
    )
  ).toBe(false);
}

describe('Bilateral Friends Online Network E2E (Multi-Friend, All Tx Forms, >2 Edits, Waiver, Extension, Reminders, Netting, Settle, Archive, Unfriend & 15s Stability)', () => {
  const baseSeed = Date.now() % 1_000_000;

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      sharedServer = app.listen(0, () => resolve());
    });
  });

  afterAll(async () => {
    if (sharedServer) {
      await new Promise<void>((resolve) => sharedServer.close(() => resolve()));
      sharedServer = null;
    }
  });

  it(
    'Scenario A: Multi-friend network (6 accounts, 8 bilateral tx types per friend = 40 txs) + Friend Requests (Send/No-Sender-Cancel/Reject/Accept) + edit-pending >2x + zero cross-friend pollution + 15s stability',
    async () => {
      const ls = installMemoryLocalStorage();
      try {
        const owner = await createVerifiedFriendUser('net_own', baseSeed + 1, 50_000);
        const friends: FriendTestUser[] = [];
        for (let f = 1; f <= 5; f++) {
          friends.push(await createVerifiedFriendUser(`net_f${f}`, baseSeed + 10 + f, 20_000));
        }
        const extraPeerCancel = await createVerifiedFriendUser('net_canc', baseSeed + 91, 5_000);
        const extraPeerReject = await createVerifiedFriendUser('net_rej', baseSeed + 92, 5_000);

        // 1. Test Friend Request:
        //    - Sender cannot ACCEPT/REJECT/CANCEL own outgoing request (403)
        //    - Stranger cannot CANCEL another user's outgoing request (403)
        //    - Recipient cannot use CANCEL (400; only ACCEPT/REJECT allowed) -> pending request stays intact
        //    - Rejected request (recipient REJECTS -> dismissed, NOT in friends list)
        const pendReq = await apiReq()
          .post('/api/friends/send-request')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ senderUserId: owner.user.id, senderUsername: owner.username, targetUsername: extraPeerCancel.username });
        expect(pendReq.status).toBe(200);
        const senderSelfRespond = await apiReq()
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ requestId: pendReq.body.request.id, action: 'REJECT', username: owner.username, userId: owner.user.id });
        expect(senderSelfRespond.status).toBe(403);
        const strangerCancelRes = await apiReq()
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${extraPeerReject.token}`)
          .send({ requestId: pendReq.body.request.id, action: 'CANCEL', username: extraPeerReject.username, userId: extraPeerReject.user.id });
        expect(strangerCancelRes.status).toBe(403);
        const senderCancelDenied = await apiReq()
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ requestId: pendReq.body.request.id, action: 'CANCEL', username: owner.username, userId: owner.user.id });
        expect(senderCancelDenied.status).toBe(403);
        const recipientCancelInvalid = await apiReq()
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${extraPeerCancel.token}`)
          .send({ requestId: pendReq.body.request.id, action: 'CANCEL', username: extraPeerCancel.username, userId: extraPeerCancel.user.id });
        expect(recipientCancelInvalid.status).toBe(400);
        const cancelTargetSnap = await fetchUserSnapshot(extraPeerCancel);
        expect((cancelTargetSnap.requests.incoming || []).some((r: any) => r.id === pendReq.body.request.id)).toBe(true);

        const rejReq = await apiReq()
          .post('/api/friends/send-request')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ senderUserId: owner.user.id, senderUsername: owner.username, targetUsername: extraPeerReject.username });
        expect(rejReq.status).toBe(200);
        const rejResp = await apiReq()
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${extraPeerReject.token}`)
          .send({ requestId: rejReq.body.request.id, action: 'REJECT', username: extraPeerReject.username, userId: extraPeerReject.user.id });
        expect(rejResp.status).toBe(200);

        // Verify extraPeerReject & extraPeerCancel do NOT appear as accepted friends
        for (const f of friends) {
          await connectAsFriends(owner, f);
        }

        // Verify friend lists & friend requests stability over 15s (6 reloads every 2.5s) + staleBackupAttempt on all 6 sides
        await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: owner.initialCash,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedFriendUsernames: friends.map((f) => f.username),
            absentFriendUsernames: [extraPeerCancel.username, extraPeerReject.username],
            staleBackupAttempt: { walletCashOverride: owner.initialCash + 5000, contactOverrides: [] },
          },
          ...friends.map((f) => ({
            user: f,
            expectedCash: f.initialCash,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedFriendUsernames: [owner.username],
            staleBackupAttempt: { walletCashOverride: f.initialCash + 5000, contactOverrides: [] },
          })),
        ]);

        // 2. For EACH of the 5 friends, create 8 distinct bilateral transactions covering ALL 8 forms (40 txs total):
        //   1) LEND undated (100)
        //   2) LEND dated (80, FIXED_AT_CREATION)
        //   3) BORROW undated (30)
        //   4) BORROW dated (20, FLOATING_MARKET_RATE)
        //   5) Request EXPENSE undated (15) -> sender paid expense for receiver
        //   6) Request EXPENSE dated (25)
        //   7) Request INCOME undated (10)
        //   8) Request INCOME dated (40)
        const futureDue = new Date(Date.now() + 14 * 86_400_000).toISOString();
        const confirmedIdsByFriend = new Map<string, string[]>();
        const allCreatedIds: string[] = [];

        let expectedOwnerCash = owner.initialCash;
        let expectedOwnerOwed = 0;
        let expectedOwnerIOwe = 0;
        const expectedPeerNetForOwner: Record<string, number> = {};
        const expectedFriendState = new Map<string, { cash: number; owed: number; iOwe: number }>();

        for (let fIdx = 0; fIdx < friends.length; fIdx++) {
          const f = friends[fIdx];
          const fTag = `f${fIdx + 1}_${baseSeed}`;
          const fTxIds: string[] = [];
          let fCash = f.initialCash;
          let fOwed = 0;
          let fIOwe = 0;

          const specs = [
            { key: 'lend_u', amt: 100, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: false, rateType: undefined },
            { key: 'lend_d', amt: 80, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: true, rateType: 'FIXED_AT_CREATION' },
            { key: 'bor_u', amt: 30, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: false, rateType: undefined },
            { key: 'bor_d', amt: 20, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: true, rateType: 'FLOATING_MARKET_RATE' },
            { key: 'exp_u', amt: 15, flowType: 'EXPENSE', isReqCf: true, dated: false, rateType: undefined },
            { key: 'exp_d', amt: 25, flowType: 'EXPENSE', isReqCf: true, dated: true, rateType: undefined },
            { key: 'inc_u', amt: 10, flowType: 'INCOME', isReqCf: true, dated: false, rateType: undefined },
            { key: 'inc_d', amt: 40, flowType: 'INCOME', isReqCf: true, dated: true, rateType: undefined },
          ];

          for (const sp of specs) {
            clearRateLimitFor(owner.user.id);
            clearRateLimitFor(f.user.id);
            const txId = `tx_net_${fTag}_${sp.key}`;
            const signedAmt =
              sp.flowType === 'YOU_PAID_THEM' || sp.flowType === 'EXPENSE' ? -sp.amt : sp.amt;

            const crRes = await apiReq()
              .post('/api/transactions/create-online')
              .set('Authorization', `Bearer ${owner.token}`)
              .set('x-bypass-cooldown', 'true')
              .send({
                senderUserId: owner.user.id,
                senderUsername: owner.username,
                senderName: owner.user.name,
                targetUsername: f.username,
                transaction: {
                  id: txId,
                  contactName: `@${f.username}`,
                  signedAmount: signedAmt,
                  originalAmount: sp.amt,
                  originalCurrency: 'USD',
                  category: sp.isReqCf ? (sp.flowType === 'EXPENSE' ? 'Groceries' : 'Salary & Bonus') : 'Loan & Repayment',
                  flowType: sp.flowType,
                  isDirectCashflow: false,
                  isRequestCashflow: sp.isReqCf,
                  ...(sp.isReqCf ? { requestCashflowKind: sp.flowType } : {}),
                  ...(sp.dated ? { dueDate: futureDue, remainingAmount: sp.amt } : {}),
                  ...(sp.rateType ? { settlementRateType: sp.rateType } : {}),
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                  date: new Date().toISOString(),
                  note: `شبكة_${fTag}_${sp.key}`,
                },
              });
            expect(crRes.status).toBe(200);

            // On the first friend's pending tx, test >2 edits BEFORE acceptance (3 edits allowed, 4th blocked!)
            let finalAmt = sp.amt;
            if (fIdx === 0 && sp.key === 'lend_u') {
              for (let ed = 1; ed <= 4; ed++) {
                clearRateLimitFor(owner.user.id);
                const edRes = await apiReq()
                  .post('/api/transactions/edit-pending')
                  .set('Authorization', `Bearer ${owner.token}`)
                  .send({
                    transactionId: txId,
                    actorUsername: owner.username,
                    newAmount: 100 + ed * 5,
                    newCurrency: 'USD',
                    newNote: `تعديل معلق ${ed}`,
                  });
                if (ed <= 3) {
                  expect(edRes.status).toBe(200);
                  finalAmt = 100 + ed * 5; // 115 after 3rd edit
                } else {
                  expect(edRes.status).toBe(400);
                  expect(edRes.body.pendingEditLimitReached).toBe(true);
                }
              }
            }

            // Verify recipient receives pending request notification and sender does NOT
            const [ownNotifsPend, fNotifsPend] = await Promise.all([
              apiReq().get(`/api/notifications?username=${owner.username}`).set('Authorization', `Bearer ${owner.token}`),
              apiReq().get(`/api/notifications?username=${f.username}`).set('Authorization', `Bearer ${f.token}`),
            ]);
            expect(
              (fNotifsPend.body.notifications || []).some((n: any) => n.transactionId === txId && n.type === 'TRANSACTION_PENDING')
            ).toBe(true);
            expect(
              (ownNotifsPend.body.notifications || []).some((n: any) => n.transactionId === txId && n.type === 'TRANSACTION_PENDING')
            ).toBe(false);

            // Friend confirms
            const cfRes = await apiReq()
              .post('/api/transactions/respond-online')
              .set('Authorization', `Bearer ${f.token}`)
              .send({
                responderUsername: f.username,
                senderUsername: owner.username,
                actionType: 'CONFIRM',
                transactionId: txId,
                amount: finalAmt,
                currency: 'USD',
              });
            expect(cfRes.status).toBe(200);

            // Acceptance notification goes ONLY to original sender (owner), NOT to confirmer (friend)!
            const [ownNotifsConf, fNotifsConf] = await Promise.all([
              apiReq().get(`/api/notifications?username=${owner.username}`).set('Authorization', `Bearer ${owner.token}`),
              apiReq().get(`/api/notifications?username=${f.username}`).set('Authorization', `Bearer ${f.token}`),
            ]);
            expect(
              (ownNotifsConf.body.notifications || []).some((n: any) => n.transactionId === txId && n.type === 'TRANSACTION_CONFIRMED')
            ).toBe(true);
            expect(
              (fNotifsConf.body.notifications || []).some((n: any) => n.transactionId === txId && n.type === 'TRANSACTION_CONFIRMED')
            ).toBe(false);

            fTxIds.push(txId);
            allCreatedIds.push(txId);

            // Calculate exact accounting effect on BOTH owner and friend
            if (sp.flowType === 'YOU_PAID_THEM') {
              expectedOwnerCash -= finalAmt;
              fCash += finalAmt;
              expectedOwnerOwed += finalAmt;
              fIOwe += finalAmt;
            } else if (sp.flowType === 'THEY_GAVE_YOU') {
              expectedOwnerCash += finalAmt;
              fCash -= finalAmt;
              expectedOwnerIOwe += finalAmt;
              fOwed += finalAmt;
            } else if (sp.flowType === 'EXPENSE') {
              // Sender paid/incurred expense -> if undated: cash -amt for sender, +amt for receiver? Wait: check server balance logic!
              if (!sp.dated) {
                expectedOwnerCash -= finalAmt;
                fCash += finalAmt;
              } else {
                // Dated request expense: sender owes receiver? No, sender EXPENSE -> owner iOwe += amt, friend owedToMe += amt
                expectedOwnerIOwe += finalAmt;
                fOwed += finalAmt;
              }
            } else if (sp.flowType === 'INCOME') {
              if (!sp.dated) {
                expectedOwnerCash += finalAmt;
                fCash -= finalAmt;
              } else {
                expectedOwnerOwed += finalAmt;
                fIOwe += finalAmt;
              }
            }
          }

          confirmedIdsByFriend.set(f.username, fTxIds);
          // Net balance from owner's perspective: negative = friend owes owner, positive = owner owes friend
          const friendLendSum = fIdx === 0 ? 115 + 80 : 100 + 80;
          const friendBorrowSum = 30 + 20;
          const friendDatedExpSum = 25;
          const friendDatedIncSum = 40;
          // Owner owedToMe = friendLendSum + friendDatedIncSum; Owner iOwe = friendBorrowSum + friendDatedExpSum
          const netForOwner = round2((friendBorrowSum + friendDatedExpSum) - (friendLendSum + friendDatedIncSum));
          expectedPeerNetForOwner[f.username] = netForOwner;
          expectedFriendState.set(f.username, {
            cash: round2(fCash),
            owed: round2(fOwed),
            iOwe: round2(fIOwe),
          });
        }

        // 2b. Reverse direction (friends[0..4] -> owner) covering ALL 8 literal bilateral types
        const reverseSpecs = [
          { fIdx: 0, key: 'rev_lend_u', amt: 12, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: false, rateType: undefined },
          { fIdx: 1, key: 'rev_lend_d', amt: 14, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: true, rateType: 'FIXED_AT_CREATION' },
          { fIdx: 2, key: 'rev_bor_u', amt: 16, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: false, rateType: undefined },
          { fIdx: 3, key: 'rev_bor_d', amt: 18, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: true, rateType: 'FLOATING_MARKET_RATE' },
          { fIdx: 4, key: 'rev_exp_u', amt: 11, flowType: 'EXPENSE', isReqCf: true, dated: false, rateType: undefined },
          { fIdx: 0, key: 'rev_exp_d', amt: 13, flowType: 'EXPENSE', isReqCf: true, dated: true, rateType: undefined },
          { fIdx: 1, key: 'rev_inc_u', amt: 17, flowType: 'INCOME', isReqCf: true, dated: false, rateType: undefined },
          { fIdx: 2, key: 'rev_inc_d', amt: 19, flowType: 'INCOME', isReqCf: true, dated: true, rateType: undefined },
        ];
        const reverseTxEntries: Array<{ id: string; sender: FriendTestUser }> = [];
        for (const rsp of reverseSpecs) {
          const senderF = friends[rsp.fIdx];
          clearRateLimitFor(senderF.user.id);
          clearRateLimitFor(owner.user.id);
          const revTxId = `tx_net_rev_${rsp.key}_${baseSeed}`;
          const revSignedAmt =
            rsp.flowType === 'YOU_PAID_THEM' || rsp.flowType === 'EXPENSE' ? -rsp.amt : rsp.amt;

          const crRevRes = await apiReq()
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${senderF.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: senderF.user.id,
              senderUsername: senderF.username,
              senderName: senderF.user.name,
              targetUsername: owner.username,
              transaction: {
                id: revTxId,
                contactName: `@${owner.username}`,
                signedAmount: revSignedAmt,
                originalAmount: rsp.amt,
                originalCurrency: 'USD',
                category: rsp.isReqCf ? (rsp.flowType === 'EXPENSE' ? 'Groceries' : 'Salary & Bonus') : 'Loan & Repayment',
                flowType: rsp.flowType,
                isDirectCashflow: false,
                isRequestCashflow: rsp.isReqCf,
                ...(rsp.isReqCf ? { requestCashflowKind: rsp.flowType } : {}),
                ...(rsp.dated ? { dueDate: futureDue, remainingAmount: rsp.amt } : {}),
                ...(rsp.rateType ? { settlementRateType: rsp.rateType } : {}),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
                note: `عكسي_${rsp.key}_${baseSeed}`,
              },
            });
          expect(crRevRes.status).toBe(200);

          const cfRevRes = await apiReq()
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${owner.token}`)
            .send({
              responderUsername: owner.username,
              senderUsername: senderF.username,
              actionType: 'CONFIRM',
              transactionId: revTxId,
              amount: rsp.amt,
              currency: 'USD',
            });
          expect(cfRevRes.status).toBe(200);

          reverseTxEntries.push({ id: revTxId, sender: senderF });
          allCreatedIds.push(revTxId);
          confirmedIdsByFriend.get(senderF.username)!.push(revTxId);
          const fState = expectedFriendState.get(senderF.username)!;

          if (rsp.flowType === 'YOU_PAID_THEM') {
            fState.cash -= rsp.amt;
            expectedOwnerCash += rsp.amt;
            fState.owed += rsp.amt;
            expectedOwnerIOwe += rsp.amt;
            expectedPeerNetForOwner[senderF.username] = round2(expectedPeerNetForOwner[senderF.username] + rsp.amt);
          } else if (rsp.flowType === 'THEY_GAVE_YOU') {
            fState.cash += rsp.amt;
            expectedOwnerCash -= rsp.amt;
            fState.iOwe += rsp.amt;
            expectedOwnerOwed += rsp.amt;
            expectedPeerNetForOwner[senderF.username] = round2(expectedPeerNetForOwner[senderF.username] - rsp.amt);
          } else if (rsp.flowType === 'EXPENSE') {
            if (!rsp.dated) {
              fState.cash -= rsp.amt;
              expectedOwnerCash += rsp.amt;
            } else {
              fState.iOwe += rsp.amt;
              expectedOwnerOwed += rsp.amt;
              expectedPeerNetForOwner[senderF.username] = round2(expectedPeerNetForOwner[senderF.username] - rsp.amt);
            }
          } else if (rsp.flowType === 'INCOME') {
            if (!rsp.dated) {
              fState.cash += rsp.amt;
              expectedOwnerCash -= rsp.amt;
            } else {
              fState.owed += rsp.amt;
              expectedOwnerIOwe += rsp.amt;
              expectedPeerNetForOwner[senderF.username] = round2(expectedPeerNetForOwner[senderF.username] + rsp.amt);
            }
          }
          fState.cash = round2(fState.cash);
          fState.owed = round2(fState.owed);
          fState.iOwe = round2(fState.iOwe);
        }

        // 2c. Edit-pending (>2x) -> REJECT, plus dedicated 15s stability cycle!
        const rejTxId = `tx_net_rej_${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${owner.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: owner.user.id,
            senderUsername: owner.username,
            senderName: owner.user.name,
            targetUsername: friends[0].username,
            transaction: {
              id: rejTxId,
              contactName: `@${friends[0].username}`,
              signedAmount: -55,
              originalAmount: 55,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        for (let rEd = 1; rEd <= 3; rEd++) {
          clearRateLimitFor(owner.user.id);
          expect(
            (await apiReq().post('/api/transactions/edit-pending').set('Authorization', `Bearer ${owner.token}`).send({
              transactionId: rejTxId,
              actorUsername: owner.username,
              newAmount: 55 + rEd * 5,
              newCurrency: 'USD',
              newNote: `تعديل معلق قبل الرفض ${rEd}`,
            })).status
          ).toBe(200);
        }
        const rejTxRes = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${friends[0].token}`)
          .send({
            responderUsername: friends[0].username,
            senderUsername: owner.username,
            actionType: 'REJECT',
            transactionId: rejTxId,
          });
        expect(rejTxRes.status).toBe(200);
        // Rejection notif goes ONLY to owner, NOT to rejector
        const [ownAfterRej, f0AfterRej] = await Promise.all([
          apiReq().get(`/api/notifications?username=${owner.username}`).set('Authorization', `Bearer ${owner.token}`),
          apiReq().get(`/api/notifications?username=${friends[0].username}`).set('Authorization', `Bearer ${friends[0].token}`),
        ]);
        expect((ownAfterRej.body.notifications || []).some((n: any) => n.transactionId === rejTxId && n.type === 'TRANSACTION_REJECTED')).toBe(true);
        expect((f0AfterRej.body.notifications || []).some((n: any) => n.transactionId === rejTxId && n.type === 'TRANSACTION_REJECTED')).toBe(false);

        // Dedicated 15s stability check after edit-pending >2x + REJECT (+ staleBackupAttempt on both parties)
        const postRejSnaps = await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: round2(expectedOwnerCash),
            expectedPeerBalances: expectedPeerNetForOwner,
            requiredTxIds: [rejTxId],
            expectedTxStatuses: { [rejTxId]: 'REJECTED' },
            staleBackupAttempt: { walletCashOverride: owner.initialCash + 7777 },
          },
          {
            user: friends[0],
            expectedCash: expectedFriendState.get(friends[0].username)!.cash,
            requiredTxIds: [rejTxId],
            expectedTxStatuses: { [rejTxId]: 'REJECTED' },
            staleBackupAttempt: { walletCashOverride: friends[0].initialCash + 7777 },
          },
        ]);
        const ownRejModified = (postRejSnaps.get(owner.username)!.restore.transactions || []).find((t: any) => t.id === rejTxId);
        expect(ownRejModified?.originalAmount).toBe(70);

        // 2d. Create 8 pending requests covering ALL 8 literal bilateral types across friends[0..4], edit first via edit-pending, then CANCEL ALL 8!
        const cancelSpecs = [
          { key: 'canc_lend_u', amt: 61, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: false, fIdx: 0 },
          { key: 'canc_lend_d', amt: 62, flowType: 'YOU_PAID_THEM', isReqCf: false, dated: true, fIdx: 1 },
          { key: 'canc_bor_u', amt: 63, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: false, fIdx: 2 },
          { key: 'canc_bor_d', amt: 64, flowType: 'THEY_GAVE_YOU', isReqCf: false, dated: true, fIdx: 3 },
          { key: 'canc_exp_u', amt: 65, flowType: 'EXPENSE', isReqCf: true, dated: false, fIdx: 4 },
          { key: 'canc_exp_d', amt: 66, flowType: 'EXPENSE', isReqCf: true, dated: true, fIdx: 0 },
          { key: 'canc_inc_u', amt: 67, flowType: 'INCOME', isReqCf: true, dated: false, fIdx: 1 },
          { key: 'canc_inc_d', amt: 68, flowType: 'INCOME', isReqCf: true, dated: true, fIdx: 2 },
        ];
        const batchCancelledEntries: Array<{ id: string; target: FriendTestUser }> = [];
        for (let ci = 0; ci < cancelSpecs.length; ci++) {
          const csp = cancelSpecs[ci];
          const cid = `tx_net_${csp.key}_${baseSeed}`;
          const targetF = friends[csp.fIdx];
          batchCancelledEntries.push({ id: cid, target: targetF });
          clearRateLimitFor(owner.user.id);
          const crC = await apiReq()
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${owner.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: owner.user.id,
              senderUsername: owner.username,
              senderName: owner.user.name,
              targetUsername: targetF.username,
              transaction: {
                id: cid,
                contactName: `@${targetF.username}`,
                signedAmount: csp.flowType === 'YOU_PAID_THEM' || csp.flowType === 'EXPENSE' ? -csp.amt : csp.amt,
                originalAmount: csp.amt,
                originalCurrency: 'USD',
                category: csp.isReqCf ? (csp.flowType === 'EXPENSE' ? 'Groceries' : 'Salary & Bonus') : 'Loan & Repayment',
                flowType: csp.flowType,
                isDirectCashflow: false,
                isRequestCashflow: csp.isReqCf,
                ...(csp.isReqCf ? { requestCashflowKind: csp.flowType } : {}),
                ...(csp.dated ? { dueDate: futureDue, remainingAmount: csp.amt } : {}),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
              },
            });
          expect(crC.status).toBe(200);
          if (ci === 0) {
            expect(
              (await apiReq().post('/api/transactions/edit-pending').set('Authorization', `Bearer ${owner.token}`).send({
                transactionId: cid,
                actorUsername: owner.username,
                newAmount: 77,
                newCurrency: 'USD',
                newNote: 'تعديل معلق قبل الإلغاء',
              })).status
            ).toBe(200);
          }
        }
        const batchCancelledIds = batchCancelledEntries.map((e) => e.id);
        for (const cid of batchCancelledIds) {
          clearRateLimitFor(owner.user.id);
          const cRes = await apiReq()
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${owner.token}`)
            .send({
              responderUsername: owner.username,
              senderUsername: owner.username,
              actionType: 'CANCEL',
              transactionId: cid,
            });
          expect(cRes.status).toBe(200);
        }

        // Dedicated 15s stability check after cancelling all 8 request types + stale backup attempt on ALL 6 accounts!
        await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: round2(expectedOwnerCash),
            expectedPeerBalances: expectedPeerNetForOwner,
            requiredTxIds: batchCancelledIds,
            expectedTxStatuses: Object.fromEntries(batchCancelledIds.map((id) => [id, 'REJECTED'])),
            staleBackupAttempt: {
              walletCashOverride: owner.initialCash,
              txOverrides: batchCancelledIds.map((id) => ({
                id,
                senderUsername: owner.username,
                status: 'PENDING_APPROVAL',
                originalAmount: 65,
                signedAmount: -65,
                originalCurrency: 'USD',
                mode: 'ONLINE',
                date: new Date().toISOString(),
              })),
            },
          },
          ...friends.map((f) => {
            const cancForFriend = batchCancelledEntries.filter((e) => e.target.username === f.username).map((e) => e.id);
            const expectedTxStatuses = Object.fromEntries(cancForFriend.map((id) => [id, 'REJECTED']));
            return {
              user: f,
              expectedCash: expectedFriendState.get(f.username)!.cash,
              requiredTxIds: cancForFriend,
              expectedTxStatuses,
              staleBackupAttempt: {
                walletCashOverride: f.initialCash + 4321,
                txOverrides: cancForFriend.map((id) => ({
                  id: `tx_mirror_${id}`,
                  originalTxId: id,
                  status: 'PENDING_APPROVAL',
                  originalAmount: 65,
                  originalCurrency: 'USD',
                  mode: 'ONLINE',
                  date: new Date().toISOString(),
                })),
              },
            };
          }),
        ]);

        // Dedicated multi-currency FX check (EUR with FIXED_AT_CREATION & SAR with FLOATING_MARKET_RATE) between friends[2] and friends[3]
        await connectAsFriends(friends[2], friends[3]);
        const fxEurId = `tx_net_fx_eur_${baseSeed}`;
        const fxSarId = `tx_net_fx_sar_${baseSeed}`;
        for (const fxSpec of [
          { id: fxEurId, curr: 'EUR', amt: 50, rateType: 'FIXED_AT_CREATION' },
          { id: fxSarId, curr: 'SAR', amt: 150, rateType: 'FLOATING_MARKET_RATE' },
        ]) {
          clearRateLimitFor(friends[2].user.id);
          const fxCr = await apiReq()
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${friends[2].token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: friends[2].user.id,
              senderUsername: friends[2].username,
              senderName: friends[2].user.name,
              targetUsername: friends[3].username,
              transaction: {
                id: fxSpec.id,
                contactName: `@${friends[3].username}`,
                signedAmount: -fxSpec.amt,
                originalAmount: fxSpec.amt,
                remainingAmount: fxSpec.amt,
                originalCurrency: fxSpec.curr,
                settlementRateType: fxSpec.rateType,
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                dueDate: futureDue,
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
              },
            });
          expect(fxCr.status).toBe(200);
          const fxCf = await apiReq()
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${friends[3].token}`)
            .send({ responderUsername: friends[3].username, senderUsername: friends[2].username, actionType: 'CONFIRM', transactionId: fxSpec.id });
          expect(fxCf.status).toBe(200);
        }
        const f2FxSnap = await fetchUserSnapshot(friends[2]);
        const f2Eur = (f2FxSnap.restore.transactions || []).find((t: any) => t.id === fxEurId);
        const f2Sar = (f2FxSnap.restore.transactions || []).find((t: any) => t.id === fxSarId);
        expect(f2Eur?.originalCurrency).toBe('EUR');
        expect(f2Eur?.settlementRateType).toBe('FIXED_AT_CREATION');
        expect(f2Sar?.originalCurrency).toBe('SAR');
        expect(f2Sar?.settlementRateType).toBe('FLOATING_MARKET_RATE');

        // 3. Verify 15s stability (6 reloads every 2.5s) across ALL 6 accounts + zero resurrection of the 8 cancelled txs!
        await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: round2(expectedOwnerCash),
            expectedPeerBalances: expectedPeerNetForOwner,
            expectedFriendUsernames: friends.map((f) => f.username),
            requiredTxIds: [...allCreatedIds, ...batchCancelledIds],
            expectedTxStatuses: Object.fromEntries(batchCancelledIds.map((id) => [id, 'REJECTED'])),
            staleBackupAttempt: { walletCashOverride: owner.initialCash + 8888 },
          },
          ...friends.map((f) => ({
            user: f,
            expectedCash: f.username === friends[2].username || f.username === friends[3].username ? undefined : expectedFriendState.get(f.username)!.cash,
            expectedFriendUsernames: [owner.username],
            requiredTxIds: confirmedIdsByFriend.get(f.username),
            staleBackupAttempt: { walletCashOverride: f.initialCash + 8888 },
          })),
        ]);

        // 4. Strict Deletion & Lock Rule across ALL 8 literal types on BOTH parties (API + UI isTransactionDeleteDisabled):
        //    First check UI helper isTransactionDeleteDisabled === false on REJECTED & CANCELLED txs BEFORE deleting them!
        const [preDelOwnSnap, ...preDelFriendSnaps] = await Promise.all([
          fetchUserSnapshot(owner),
          ...friends.map((f) => fetchUserSnapshot(f)),
        ]);
        const preDelSnapMap = new Map<string, any>([
          [owner.username, preDelOwnSnap],
          ...friends.map((f, idx) => [f.username, preDelFriendSnaps[idx]] as const),
        ]);
        const findUserTx = (uSnap: any, canonicalOrId: string) => {
          const stripped = String(canonicalOrId).replace(/^tx_mirror_/, '');
          return (uSnap?.restore?.transactions || []).find(
            (t: any) => t.id === canonicalOrId || t.originalTxId === canonicalOrId || t.id === stripped || t.originalTxId === stripped
          );
        };
        const findSnapTx = (u: FriendTestUser, canonicalOrId: string) => findUserTx(preDelSnapMap.get(u.username), canonicalOrId);

        const ownRejTx = findSnapTx(owner, rejTxId);
        const f0RejTx = findSnapTx(friends[0], rejTxId);
        expect(ownRejTx).toBeDefined();
        expect(f0RejTx).toBeDefined();
        expect(isTransactionDeleteDisabled(ownRejTx, true, owner.username)).toBe(false);
        expect(isTransactionDeleteDisabled(f0RejTx, true, friends[0].username)).toBe(false);
        expectRenderedDeleteDisabled(ownRejTx, owner.username, false);
        expectRenderedDeleteDisabled(f0RejTx, friends[0].username, false);
        for (const entry of batchCancelledEntries) {
          const targetCanTx = findSnapTx(entry.target, entry.id);
          const ownerCanTx = findSnapTx(owner, entry.id);
          expect(targetCanTx).toBeDefined();
          expect(ownerCanTx).toBeDefined();
          expect(isTransactionDeleteDisabled(targetCanTx, true, entry.target.username)).toBe(false);
          expect(isTransactionDeleteDisabled(ownerCanTx, true, owner.username)).toBe(false);
          expectRenderedDeleteDisabled(targetCanTx, entry.target.username, false);
          expectRenderedDeleteDisabled(ownerCanTx, owner.username, false);
        }

        //   a) REJECTED & CANCELLED txs MUST be immediately deletable on the deleting party
        for (const [delUser, delTxId] of [
          [owner, ownRejTx.id],
          [friends[0], f0RejTx.id],
          ...batchCancelledEntries.flatMap((e) => [
            [owner, findSnapTx(owner, e.id).id] as const,
            [e.target, findSnapTx(e.target, e.id).id] as const,
          ]),
        ]) {
          const delOk = await apiReq()
            .post('/api/transactions/delete-direct')
            .set('Authorization', `Bearer ${delUser.token}`)
            .send({ userId: delUser.user.id, accountId: delUser.user.id, username: delUser.username, transactionId: delTxId });
          expect(delOk.status).toBe(200);
        }

        //   b) CONFIRMED txs across ALL 8 literal types MUST be locked (403 API + disabled UI button) on BOTH sender & receiver (mirror)!
        const f0Tag = `f1_${baseSeed}`;
        const all8TypesF0 = ['lend_u', 'lend_d', 'bor_u', 'bor_d', 'exp_u', 'exp_d', 'inc_u', 'inc_d'].map((k) => `tx_net_${f0Tag}_${k}`);
        for (const confId of all8TypesF0) {
          for (const actor of [owner, friends[0]] as const) {
            const txObj = findSnapTx(actor, confId);
            expect(txObj).toBeDefined();
            expect(isTransactionDeleteDisabled(txObj, true, actor.username)).toBe(true);
            expectRenderedDeleteDisabled(txObj, actor.username, true);
            const lockConf = await apiReq()
              .post('/api/transactions/delete-direct')
              .set('Authorization', `Bearer ${actor.token}`)
              .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: txObj.id });
            expect(lockConf.status).toBe(403);
          }
        }

        //   b2) Reverse-direction CONFIRMED txs across ALL 8 literal types MUST ALSO be locked (403 API + disabled UI button) on BOTH senderF & owner (mirror)!
        for (const revEntry of reverseTxEntries) {
          for (const actor of [revEntry.sender, owner] as const) {
            const txObj = findSnapTx(actor, revEntry.id);
            expect(txObj).toBeDefined();
            expect(isTransactionDeleteDisabled(txObj, true, actor.username)).toBe(true);
            expectRenderedDeleteDisabled(txObj, actor.username, true);
            const lockRev = await apiReq()
              .post('/api/transactions/delete-direct')
              .set('Authorization', `Bearer ${actor.token}`)
              .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: txObj.id });
            expect(lockRev.status).toBe(403);
          }
        }

        //   c) Settle friends[4]'s 8 confirmed txs across ALL 8 literal types -> MUST remain locked (403 API + disabled UI button) on BOTH owner & friends[4]!
        const f4 = friends[4];
        const f4Tag = `f5_${baseSeed}`;
        const f4SettleOps: Array<{ key: string; creditor: FriendTestUser; amt: number }> = [
          { key: 'lend_u', creditor: owner, amt: 100 },
          { key: 'lend_d', creditor: owner, amt: 80 },
          { key: 'bor_u', creditor: f4, amt: 30 },
          { key: 'bor_d', creditor: f4, amt: 20 },
          { key: 'exp_d', creditor: f4, amt: 25 },
          { key: 'inc_d', creditor: owner, amt: 40 },
        ];
        for (const sop of f4SettleOps) {
          const stRes = await apiReq()
            .post('/api/ledger/settle')
            .set('Authorization', `Bearer ${sop.creditor.token}`)
            .send({ transactionId: `tx_net_${f4Tag}_${sop.key}`, amount: sop.amt, currency: 'USD' });
          expect(stRes.status).toBe(200);
        }
        const [postSettleOwnSnap, postSettleF4Snap] = await Promise.all([fetchUserSnapshot(owner), fetchUserSnapshot(f4)]);
        const all8TypesF4 = ['lend_u', 'lend_d', 'bor_u', 'bor_d', 'exp_u', 'exp_d', 'inc_u', 'inc_d'].map((k) => `tx_net_${f4Tag}_${k}`);
        for (const settledId of all8TypesF4) {
          for (const [actor, actorSnap] of [
            [owner, postSettleOwnSnap],
            [f4, postSettleF4Snap],
          ] as const) {
            const txObj = findUserTx(actorSnap, settledId);
            expect(txObj).toBeDefined();
            expect(isTransactionDeleteDisabled(txObj, true, actor.username)).toBe(true);
            expectRenderedDeleteDisabled(txObj, actor.username, true);
            const lockSettled = await apiReq()
              .post('/api/transactions/delete-direct')
              .set('Authorization', `Bearer ${actor.token}`)
              .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: txObj.id });
            expect(lockSettled.status).toBe(403);
          }
        }
        // Adjust expected balances after settling f4's 6 open debts
        const f4SettlePeerDeltaOwner = -(80 + 100 + 40) + (30 + 20 + 25); // before settle f4 net was -145; settled -> 0
        expectedPeerNetForOwner[f4.username] = 0;
        expectedOwnerCash = round2(expectedOwnerCash + (100 + 80 + 40) - (30 + 20 + 25));
        const f4StateAfter = expectedFriendState.get(f4.username)!;
        f4StateAfter.cash = round2(f4StateAfter.cash - (100 + 80 + 40) + (30 + 20 + 25));

        const expectedDatedDueDatesOwner: Record<string, string | null> = {};
        for (let fIdx = 0; fIdx < friends.length; fIdx++) {
          for (const k of ['lend_d', 'bor_d', 'exp_d', 'inc_d']) {
            expectedDatedDueDatesOwner[`tx_net_f${fIdx + 1}_${baseSeed}_${k}`] = futureDue;
          }
        }
        for (const rsp of reverseSpecs.filter((r) => r.dated)) {
          expectedDatedDueDatesOwner[`tx_net_rev_${rsp.key}_${baseSeed}`] = futureDue;
        }

        //   d) Final Scenario A 15s stability check: deleted REJECTED/CANCELLED stay absent on all sides, dated dueDates & settled/confirmed stay intact, stale backup fails on ALL 6 accounts!
        await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: expectedOwnerCash,
            expectedPeerBalances: { ...expectedPeerNetForOwner, [f4.username]: 0 },
            requiredTxIds: allCreatedIds,
            absentTxIds: [rejTxId, ...batchCancelledIds],
            expectedTxSettled: all8TypesF4,
            expectedDueDates: expectedDatedDueDatesOwner,
            staleBackupAttempt: { walletCashOverride: owner.initialCash },
          },
          ...friends.map((f, fIdx) => {
            const cancForF = batchCancelledEntries.filter((e) => e.target.username === f.username).map((e) => e.id);
            const absIds = f.username === friends[0].username ? [rejTxId, ...cancForF] : cancForF;
            const friendDatedDueDates: Record<string, string | null> = {};
            for (const k of ['lend_d', 'bor_d', 'exp_d', 'inc_d']) {
              friendDatedDueDates[`tx_net_f${fIdx + 1}_${baseSeed}_${k}`] = futureDue;
            }
            for (const rsp of reverseSpecs.filter((r) => r.dated && friends[r.fIdx].username === f.username)) {
              friendDatedDueDates[`tx_net_rev_${rsp.key}_${baseSeed}`] = futureDue;
            }
            return {
              user: f,
              expectedCash: f.username === friends[2].username || f.username === friends[3].username ? undefined : expectedFriendState.get(f.username)!.cash,
              requiredTxIds: confirmedIdsByFriend.get(f.username),
              absentTxIds: absIds,
              expectedDueDates: friendDatedDueDates,
              staleBackupAttempt: { walletCashOverride: f.initialCash + 6543 },
              ...(f.username === f4.username ? { expectedTxSettled: all8TypesF4, staleBackupAttempt: { walletCashOverride: f4.initialCash } } : {}),
            };
          }),
        ]);
      } finally {
        ls.restore();
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'Scenario B: >2 Bilateral Negotiations from Both Parties (Accept/Reject/Cancel/Counter + 4th Limit), Creditor Waiver, Extension, Manual Reminder, 4 Deadline Stages (WEEK/DAY/HOUR/EXPIRED) & 15s Stability',
    async () => {
      const ls = installMemoryLocalStorage();
      try {
        const cred = await createVerifiedFriendUser('scb_cred', baseSeed + 201, 10_000);
        const deb = await createVerifiedFriendUser('scb_deb', baseSeed + 202, 10_000);
        await connectAsFriends(cred, deb);

        // 1. Create & confirm primary bilateral debt (100 USD with 14-day dueDate)
        const txId = `tx_scb_main_${baseSeed}`;
        const due1 = new Date(Date.now() + 14 * 86_400_000).toISOString();
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${cred.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: cred.user.id,
            senderUsername: cred.username,
            senderName: cred.user.name,
            targetUsername: deb.username,
            transaction: {
              id: txId,
              contactName: `@${deb.username}`,
              signedAmount: -100,
              originalAmount: 100,
              remainingAmount: 100,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              dueDate: due1,
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        const confMain = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ responderUsername: deb.username, senderUsername: cred.username, actionType: 'CONFIRM', transactionId: txId });
        expect(confMain.status).toBe(200);

        // 2. Bilateral Negotiations (>2 rounds from BOTH parties: Round 1 Reject, Round 2 Accept, Round 3 Cancel, Round 4 Blocked by 24h cap)
        // Round 1: Creditor proposes 140 (requireApproval) -> Debtor gets notif (Creditor does not) -> Debtor Rejects -> Creditor gets notif (Debtor does not)
        const r1Prop = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'PROPOSE_OR_APPLY',
            requireApproval: true,
            newAmount: 140,
            currency: 'USD',
            newNote: 'جولة 1',
          });
        expect(r1Prop.status).toBe(200);
        const r1Rej = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            transactionId: txId,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'REJECT',
          });
        expect(r1Rej.status).toBe(200);

        // Round 2: Debtor proposes 125 -> Creditor Accepts 125
        const r2DebProp = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            transactionId: txId,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 125,
            currency: 'USD',
            newNote: 'جولة 2 من المدين',
          });
        expect(r2DebProp.status).toBe(200);

        const r2CredAccept = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            transactionId: txId,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
            actionType: 'ACCEPT',
          });
        expect(r2CredAccept.status).toBe(200);

        // Round 3 (>2 edits!): Debtor proposes 150, then Cancels own proposal
        const r3DebProp = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            transactionId: txId,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 150,
            currency: 'USD',
          });
        expect(r3DebProp.status).toBe(200);
        const r3DebCancel = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            transactionId: txId,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'CANCEL',
          });
        expect(r3DebCancel.status).toBe(200);

        // 3 rounds done -> 4th numeric negotiation on same debt within 24h MUST be blocked (400)!
        const r4Blocked = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            transactionId: txId,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 160,
            currency: 'USD',
          });
        expect(r4Blocked.status).toBe(400);

        // Also verify Bilateral Counter-Proposal flow + Creditor Direct Decrease on a separate debt, then settle it cleanly
        const txCounterId = `tx_scb_cnt_${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${cred.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: cred.user.id,
            senderUsername: cred.username,
            senderName: cred.user.name,
            targetUsername: deb.username,
            transaction: {
              id: txCounterId,
              contactName: `@${deb.username}`,
              signedAmount: -90,
              originalAmount: 90,
              remainingAmount: 90,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        expect(
          (await apiReq().post('/api/transactions/respond-online').set('Authorization', `Bearer ${deb.token}`).send({ responderUsername: deb.username, senderUsername: cred.username, actionType: 'CONFIRM', transactionId: txCounterId })).status
        ).toBe(200);
        // Debtor proposes 70 -> Creditor counter-proposes 80 -> Debtor Accepts 80
        expect(
          (await apiReq().post('/api/transactions/modify-debt').set('Authorization', `Bearer ${deb.token}`).send({ transactionId: txCounterId, actorUsername: deb.username, counterpartyUsername: cred.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 70, currency: 'USD' })).status
        ).toBe(200);
        expect(
          (await apiReq().post('/api/transactions/modify-debt').set('Authorization', `Bearer ${cred.token}`).send({ transactionId: txCounterId, actorUsername: cred.username, counterpartyUsername: deb.username, actionType: 'PROPOSE_OR_APPLY', requireApproval: true, newAmount: 80, currency: 'USD' })).status
        ).toBe(200);
        expect(
          (await apiReq().post('/api/transactions/modify-debt').set('Authorization', `Bearer ${deb.token}`).send({ transactionId: txCounterId, actorUsername: deb.username, counterpartyUsername: cred.username, actionType: 'ACCEPT' })).status
        ).toBe(200);
        // Settle txCounterId cleanly so cash & remaining checks for main txId stay exact (85 USD open)
        expect(
          (await apiReq().post('/api/ledger/settle').set('Authorization', `Bearer ${cred.token}`).send({ transactionId: txCounterId, amount: 80, currency: 'USD' })).status
        ).toBe(200);

        // Intermediate 15s stability check after >2 bilateral negotiations + settled counter-proposal debt
        await verifyNetworkStability15s([
          {
            user: cred,
            expectedCash: 9875,
            expectedOwedToMe: 125,
            expectedIOwe: 0,
            expectedPeerBalances: { [deb.username]: -125 },
            requiredTxIds: [txId, txCounterId],
            expectedTxSettled: [txCounterId],
            expectedMinHistoryLen: { [txId]: 1, [txCounterId]: 1 },
            expectedCleanPendingTxIds: [txId, txCounterId],
            staleBackupAttempt: { walletCashOverride: 10000 },
          },
          {
            user: deb,
            expectedCash: 10125,
            expectedOwedToMe: 0,
            expectedIOwe: 125,
            expectedPeerBalances: { [cred.username]: 125 },
            requiredTxIds: [txId, txCounterId],
            expectedTxSettled: [txCounterId],
            expectedMinHistoryLen: { [txId]: 1, [txCounterId]: 1 },
            expectedCleanPendingTxIds: [txId, txCounterId],
            staleBackupAttempt: { walletCashOverride: 10000 },
          },
        ]);

        // 3. Creditor Waiver / Partial Reduction (125 -> 85, waive 40) & Debtor MUST be forbidden from waiving!
        const debWaiveForbidden = await apiReq()
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({
            debtTransactionId: txId,
            payerUsername: deb.username,
            recipientUsername: cred.username,
            paymentAmount: 20,
            currency: 'USD',
            isCreditorWaiver: true,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
          });
        expect(debWaiveForbidden.status).toBe(403);

        const credWaiveOk = await apiReq()
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            debtTransactionId: txId,
            payerUsername: cred.username,
            recipientUsername: deb.username,
            paymentAmount: 40,
            currency: 'USD',
            isCreditorWaiver: true,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
          });
        expect(credWaiveOk.status).toBe(200);
        expect(credWaiveOk.body.remainingAmount).toBe(85);

        // Check DEBT_REDUCED notification: ONLY debtor received it, NOT creditor; and wallets did NOT mint fake cash!
        const [credAfterWaive, debAfterWaive] = await Promise.all([
          fetchUserSnapshot(cred),
          fetchUserSnapshot(deb),
        ]);
        expect(debAfterWaive.notifications.some((n) => n.transactionId === txId && n.type === 'DEBT_REDUCED')).toBe(true);
        expect(credAfterWaive.notifications.some((n) => n.transactionId === txId && n.type === 'DEBT_REDUCED')).toBe(false);
        expect(Number(credAfterWaive.restore.walletCash)).toBe(9875); // 10000 - 125
        expect(Number(debAfterWaive.restore.walletCash)).toBe(10125); // 10000 + 125
        // Verify "أموال عند الناس" (contacts netBalanceUSD) decreased by 40 on BOTH creditor (-125 -> -85) and debtor (+125 -> +85)!
        const credPeerAfterPartWaive = (credAfterWaive.restore.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === deb.username.toLowerCase());
        const debPeerAfterPartWaive = (debAfterWaive.restore.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === cred.username.toLowerCase());
        expect(credPeerAfterPartWaive?.netBalanceUSD).toBe(-85);
        expect(debPeerAfterPartWaive?.netBalanceUSD).toBe(85);

        // Also verify Creditor FULL Waiver (100% forgiveness -> remaining=0, settled=true, zero fake cash) on a separate debt
        const fullWaiveId = `tx_scb_fwaive_${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${cred.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: cred.user.id,
            senderUsername: cred.username,
            senderName: cred.user.name,
            targetUsername: deb.username,
            transaction: {
              id: fullWaiveId,
              contactName: `@${deb.username}`,
              signedAmount: -35,
              originalAmount: 35,
              remainingAmount: 35,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        expect(
          (await apiReq().post('/api/transactions/respond-online').set('Authorization', `Bearer ${deb.token}`).send({ responderUsername: deb.username, senderUsername: cred.username, actionType: 'CONFIRM', transactionId: fullWaiveId })).status
        ).toBe(200);
        // Debtor forbidden from full waiver too
        expect(
          (await apiReq().post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${deb.token}`).send({
            debtTransactionId: fullWaiveId,
            payerUsername: deb.username,
            recipientUsername: cred.username,
            paymentAmount: 35,
            currency: 'USD',
            isCreditorWaiver: true,
            actorUsername: deb.username,
            counterpartyUsername: cred.username,
          })).status
        ).toBe(403);
        const fullWaiveOk = await apiReq()
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            debtTransactionId: fullWaiveId,
            payerUsername: cred.username,
            recipientUsername: deb.username,
            paymentAmount: 35,
            currency: 'USD',
            isCreditorWaiver: true,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
          });
        expect(fullWaiveOk.status).toBe(200);
        expect(fullWaiveOk.body.remainingAmount).toBe(0);
        expect(fullWaiveOk.body.isSettled).toBe(true);
        // Zero fake cash minted: cred stays 9875 - 35 = 9840; deb stays 10125 + 35 = 10160
        const [credAfterFullWaive, debAfterFullWaive] = await Promise.all([fetchUserSnapshot(cred), fetchUserSnapshot(deb)]);
        expect(Number(credAfterFullWaive.restore.walletCash)).toBe(9840);
        expect(Number(debAfterFullWaive.restore.walletCash)).toBe(10160);
        // Full waiver (35 -> 0) dropped "أموال عند الناس" back to exact 85 remaining (cred -85, deb +85)!
        const credPeerAfterFullWaive = (credAfterFullWaive.restore.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === deb.username.toLowerCase());
        const debPeerAfterFullWaive = (debAfterFullWaive.restore.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === cred.username.toLowerCase());
        expect(credPeerAfterFullWaive?.netBalanceUSD).toBe(-85);
        expect(debPeerAfterFullWaive?.netBalanceUSD).toBe(85);

        // 4. Extension (Debtor requests -> Debtor CANCELS -> Debtor requests -> Reject -> Request -> Accept; plus Creditor direct extend)
        const due2 = new Date(Date.now() + 21 * 86_400_000).toISOString();
        const due3 = new Date(Date.now() + 28 * 86_400_000).toISOString();
        const extReqCancel = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'REQUEST', newDueDate: due2 });
        expect(extReqCancel.status).toBe(200);
        // Creditor cannot CANCEL debtor's extension request (403)
        const extNonReqCancel = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'CANCEL' });
        expect(extNonReqCancel.status).toBe(403);
        const extDebCancel = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'CANCEL' });
        expect(extDebCancel.status).toBe(200);

        const extReq1 = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'REQUEST', newDueDate: due2 });
        expect(extReq1.status).toBe(200);
        const extRej = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'REJECT' });
        expect(extRej.status).toBe(200);

        const extReq2 = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'REQUEST', newDueDate: due2 });
        expect(extReq2.status).toBe(200);
        const extAcc = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'ACCEPT', newDueDate: due2 });
        expect(extAcc.status).toBe(200);

        const extDirect = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'DIRECT_EXTEND', newDueDate: due3 });
        expect(extDirect.status).toBe(200);

        // 5. Manual Debt Reminder (Creditor -> Debtor ONLY, after 24h from creation)
        await apiReq()
          .post('/api/test/backdate-pending-request')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, hoursAgo: 25, targetKind: 'CONFIRMED' });

        const remRes = await apiReq()
          .post('/api/transactions/send-debt-reminder')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            transactionId: txId,
            senderUsername: cred.username,
            targetUsername: deb.username,
            amount: 85,
            currency: 'USD',
            customMessage: 'تذكير ودي بالسداد',
          });
        expect(remRes.status).toBe(200);

        // 6. Automatic 4 Deadline Stages (WEEK, DAY, HOUR, EXPIRED) -> BOTH Creditor AND Debtor receive stage alerts!
        const now = Date.now();
        const mkDeadlineTx = (id: string, createdAgoMs: number, dueInMs: number, isCred: boolean): Transaction => ({
          id,
          contactId: isCred ? deb.user.id : cred.user.id,
          contactName: isCred ? `@${deb.username}` : `@${cred.username}`,
          senderUsername: cred.username,
          targetUsername: deb.username,
          signedAmount: isCred ? -50 : 50,
          originalAmount: 50,
          remainingAmount: 50,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: isCred ? 'YOU_PAID_THEM' : 'THEY_GAVE_YOU',
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: false,
          date: new Date(now - createdAgoMs).toISOString(),
          createdAt: new Date(now - createdAgoMs).toISOString(),
          dueDate: new Date(now + dueInMs).toISOString(),
        });

        const credStageTxs = [
          mkDeadlineTx(`dl_week_${baseSeed}`, 10 * 86_400_000, 5 * 86_400_000, true),   // total 15d -> WEEK
          mkDeadlineTx(`dl_day_${baseSeed}`, 2 * 86_400_000, 12 * 3_600_000, true),  // total 2.5d -> DAY
          mkDeadlineTx(`dl_hour_${baseSeed}`, 2 * 3_600_000, 30 * 60_000, true),     // total 2.5h -> HOUR
          mkDeadlineTx(`dl_exp_${baseSeed}`, 5 * 86_400_000, -10 * 60_000, true),    // past due -> EXPIRED
          mkDeadlineTx(`dl_short_${baseSeed}`, 2 * 3_600_000, 12 * 3_600_000, true), // total 14h (<1d) -> MUST NOT fire DAY/WEEK!
        ];
        const debStageTxs = [
          mkDeadlineTx(`dl_week_${baseSeed}`, 10 * 86_400_000, 5 * 86_400_000, false),
          mkDeadlineTx(`dl_day_${baseSeed}`, 2 * 86_400_000, 12 * 3_600_000, false),
          mkDeadlineTx(`dl_hour_${baseSeed}`, 2 * 3_600_000, 30 * 60_000, false),
          mkDeadlineTx(`dl_exp_${baseSeed}`, 5 * 86_400_000, -10 * 60_000, false),
          mkDeadlineTx(`dl_short_${baseSeed}`, 2 * 3_600_000, 12 * 3_600_000, false),
        ];

        notificationService.checkDebtDeadlines(credStageTxs, cred.user.id, cred.username, true);
        notificationService.checkDebtDeadlines(debStageTxs, deb.user.id, deb.username, true);

        const credDeadlines = notificationService.getNotifications(cred.user.id);
        const debDeadlines = notificationService.getNotifications(deb.user.id);

        for (const [id, expectedStage] of [
          [`dl_week_${baseSeed}`, 'WEEK'],
          [`dl_day_${baseSeed}`, 'DAY'],
          [`dl_hour_${baseSeed}`, 'HOUR'],
          [`dl_exp_${baseSeed}`, 'EXPIRED'],
        ] as const) {
          const cN = credDeadlines.find((n) => n.transactionId === id);
          const dN = debDeadlines.find((n) => n.transactionId === id);
          expect(cN?.meta?.deadlineStage).toBe(expectedStage);
          expect(dN?.meta?.deadlineStage).toBe(expectedStage);
          expect(cN?.meta?.role).toBe('CREDITOR');
          expect(dN?.meta?.role).toBe('DEBTOR');
        }
        // Short 14h deadline must NOT falsely trigger DAY or WEEK
        expect(credDeadlines.some((n) => n.transactionId === `dl_short_${baseSeed}`)).toBe(false);
        expect(debDeadlines.some((n) => n.transactionId === `dl_short_${baseSeed}`)).toBe(false);

        // Extending an expired debt cleans up its stale EXPIRED alert automatically
        notificationService.checkDebtDeadlines(
          credStageTxs.map((t) => (t.id === `dl_exp_${baseSeed}` ? { ...t, dueDate: new Date(now + 10 * 86_400_000).toISOString() } : t)),
          cred.user.id,
          cred.username,
          true
        );
        expect(notificationService.getNotifications(cred.user.id).some((n) => n.transactionId === `dl_exp_${baseSeed}` && n.type === 'DEBT_EXPIRED')).toBe(false);

        // Settling cleans up remaining deadline alerts automatically on both sides
        notificationService.checkDebtDeadlines(
          credStageTxs.map((t) => ({ ...t, settled: true, remainingAmount: 0 })),
          cred.user.id,
          cred.username,
          true
        );
        notificationService.checkDebtDeadlines(
          debStageTxs.map((t) => ({ ...t, settled: true, remainingAmount: 0 })),
          deb.user.id,
          deb.username,
          true
        );
        expect(notificationService.getNotifications(cred.user.id).some((n) => n.type === 'DEBT_DUE_SOON' || n.type === 'DEBT_EXPIRED')).toBe(false);
        expect(notificationService.getNotifications(deb.user.id).some((n) => n.type === 'DEBT_DUE_SOON' || n.type === 'DEBT_EXPIRED')).toBe(false);

        // Verify strict 403 delete lock on BOTH parties for CONFIRMED (txId) and SETTLED (fullWaiveId) debts
        for (const [actor, tid] of [
          [cred, txId],
          [deb, `tx_mirror_${txId}`],
          [cred, fullWaiveId],
          [deb, `tx_mirror_${fullWaiveId}`],
        ] as const) {
          expect(
            (await apiReq().post('/api/transactions/delete-direct').set('Authorization', `Bearer ${actor.token}`).send({
              userId: actor.user.id,
              accountId: actor.user.id,
              username: actor.username,
              transactionId: tid,
            })).status
          ).toBe(403);
        }

        // 7. Read & Delete server notifications cleanly + 15s Stability Check across BOTH Creditor and Debtor!
        const preNotifs = (await fetchUserSnapshot(deb)).notifications;
        let readNotifId: string | undefined;
        let deletedNotifId: string | undefined;
        if (preNotifs.length > 0) {
          readNotifId = String(preNotifs[0].id);
          const readNotifRes = await apiReq()
            .post('/api/notifications/read')
            .set('Authorization', `Bearer ${deb.token}`)
            .send({ userId: deb.user.id, username: deb.username, notificationId: readNotifId });
          expect(readNotifRes.status).toBe(200);
          if (preNotifs.length > 1) {
            deletedNotifId = String(preNotifs[1].id);
            const delNotifRes = await apiReq()
              .post('/api/notifications/delete')
              .set('Authorization', `Bearer ${deb.token}`)
              .send({ userId: deb.user.id, username: deb.username, notificationId: deletedNotifId });
            expect(delNotifRes.status).toBe(200);
          }
        }
        const postNotifsSnapshot = (await fetchUserSnapshot(deb)).notifications;
        const expectedDebUnreadCount = postNotifsSnapshot.filter((n: any) => !n.isRead && !n.read).length;

        await verifyNetworkStability15s([
          {
            user: cred,
            expectedCash: 9840,
            expectedOwedToMe: 85,
            expectedIOwe: 0,
            expectedPeerBalances: { [deb.username]: -85 },
            requiredTxIds: [txId, fullWaiveId, txCounterId],
            expectedTxSettled: [fullWaiveId, txCounterId],
            expectedDueDates: { [txId]: due3 },
            expectedMinHistoryLen: { [txId]: 1 },
            expectedCleanPendingTxIds: [txId],
            staleBackupAttempt: { walletCashOverride: 10000 },
          },
          {
            user: deb,
            expectedCash: 10160,
            expectedOwedToMe: 0,
            expectedIOwe: 85,
            expectedPeerBalances: { [cred.username]: 85 },
            requiredTxIds: [txId, fullWaiveId, txCounterId],
            expectedTxSettled: [fullWaiveId, txCounterId],
            expectedDueDates: { [txId]: due3 },
            expectedMinHistoryLen: { [txId]: 1 },
            expectedCleanPendingTxIds: [txId],
            ...(readNotifId ? { expectedReadNotifIds: [readNotifId], expectedUnreadNotifCount: expectedDebUnreadCount } : {}),
            ...(deletedNotifId ? { expectedAbsentNotifIds: [deletedNotifId] } : {}),
            staleBackupAttempt: { walletCashOverride: 10000 },
          },
        ]);
      } finally {
        ls.restore();
      }
    },
    TEST_TIMEOUT_MS
  );

  it(
    'Scenario C: Settlement Requests (Reject/Cancel/Confirm from Both Parties), Multi-Debt Settle, Netting, Tri-Currency Settle, Archive Blocking/Restore, Unfriend/Re-Friend & 15s Stability',
    async () => {
      const ls = installMemoryLocalStorage();
      try {
        const alice = await createVerifiedFriendUser('scc_a', baseSeed + 301, 20_000);
        const bob = await createVerifiedFriendUser('scc_b', baseSeed + 302, 20_000);
        await connectAsFriends(alice, bob);

        // 1. Create opposing debts: Alice->Bob 100 USD + Bob->Alice 100 USD (net = 0.00, active = 2!)
        const dAtoB1 = `tx_scc_ab1_${baseSeed}`;
        const dBtoA1 = `tx_scc_ba1_${baseSeed}`;
        const dAtoB2 = `tx_scc_ab2_${baseSeed}`;
        const dEurId = `tx_scc_eur_${baseSeed}`;

        const createAndConfirm = async (sender: FriendTestUser, receiver: FriendTestUser, id: string, amt: number, curr = 'USD') => {
          clearRateLimitFor(sender.user.id);
          clearRateLimitFor(receiver.user.id);
          const cr = await apiReq()
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${sender.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: sender.user.id,
              senderUsername: sender.username,
              senderName: sender.user.name,
              targetUsername: receiver.username,
              transaction: {
                id,
                contactName: `@${receiver.username}`,
                signedAmount: curr === 'EUR' ? -amt * 1.1 : -amt,
                originalAmount: amt,
                remainingAmount: amt,
                originalCurrency: curr,
                category: 'Loan & Repayment',
                flowType: 'YOU_PAID_THEM',
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
                date: new Date().toISOString(),
              },
            });
          expect(cr.status).toBe(200);
          const cf = await apiReq()
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${receiver.token}`)
            .send({ responderUsername: receiver.username, senderUsername: sender.username, actionType: 'CONFIRM', transactionId: id });
          expect(cf.status).toBe(200);
        };

        await createAndConfirm(alice, bob, dAtoB1, 100, 'USD');
        await createAndConfirm(bob, alice, dBtoA1, 100, 'USD');

        // Guard check: even though net balance is 0.00 (100 vs 100), Unfriend MUST be blocked and canArchiveContact MUST return false!
        const ufBlockedZeroNet = await apiReq()
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, friendUsername: bob.username, friendUserId: bob.user.id });
        expect(ufBlockedZeroNet.status).toBe(400);

        const snapZeroNet = await fetchUserSnapshot(alice);
        const bobContactOnAlice = (snapZeroNet.restore.contacts || []).find((c: any) => cleanUsername(c.username || c.name) === bob.username);
        expect(bobContactOnAlice).toBeDefined();
        expect(canArchiveContact(bobContactOnAlice, snapZeroNet.restore.transactions || [], alice.username, alice.user.id).allowed).toBe(false);

        // Add dAtoB2 (80 USD) -> now Alice is net +80 over Bob (total A->B 180, B->A 100)
        await createAndConfirm(alice, bob, dAtoB2, 80, 'USD');

        // 2. Bilateral Netting (/api/debts/netting): offsets 100 USD opposing debts -> B->A settled, A->B remaining = 80 USD!
        const netRes = await apiReq()
          .post('/api/debts/netting')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userA: alice.username, userB: bob.username, currency: 'USD' });
        expect(netRes.status).toBe(200);
        expect(netRes.body.offsetAmount).toBe(100);

        // 3. Two-Stage Settlement Request (tx-settle-*): Reject, Cancel, then Confirm!
        //    a) Bob (debtor) sends partial settle request 30 USD -> Alice rejects -> debt stays at 80!
        const settleRejId = `tx-settle-rej-${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${bob.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: bob.user.id,
            senderUsername: bob.username,
            senderName: bob.user.name,
            targetUsername: alice.username,
            transaction: {
              id: settleRejId,
              debtTransactionId: dAtoB2,
              subType: 'SETTLEMENT',
              mode: 'ONLINE',
              signedAmount: -30,
              originalAmount: 30,
              originalCurrency: 'USD',
              note: 'طلب سداد سيُرفض',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
        const srRej = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ responderUsername: alice.username, senderUsername: bob.username, actionType: 'REJECT', transactionId: settleRejId });
        expect(srRej.status).toBe(200);

        //    b) Bob sends partial settle request 25 USD, then Cancels it himself -> parent debt dAtoB2 stays untouched!
        const settleCancId = `tx-settle-canc-${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${bob.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: bob.user.id,
            senderUsername: bob.username,
            senderName: bob.user.name,
            targetUsername: alice.username,
            transaction: {
              id: settleCancId,
              debtTransactionId: dAtoB2,
              subType: 'SETTLEMENT',
              mode: 'ONLINE',
              signedAmount: -25,
              originalAmount: 25,
              originalCurrency: 'USD',
              note: 'طلب سداد سيُلغى',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
        const srCanc = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${bob.token}`)
          .send({ responderUsername: bob.username, senderUsername: bob.username, actionType: 'CANCEL', transactionId: settleCancId });
        expect(srCanc.status).toBe(200);

        //    c) Bob sends partial settle request 30 USD -> Alice Confirms! (dAtoB2 remaining drops from 80 -> 50)
        const settleAccId = `tx-settle-acc-${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${bob.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: bob.user.id,
            senderUsername: bob.username,
            senderName: bob.user.name,
            targetUsername: alice.username,
            transaction: {
              id: settleAccId,
              debtTransactionId: dAtoB2,
              subType: 'SETTLEMENT',
              mode: 'ONLINE',
              signedAmount: -30,
              originalAmount: 30,
              originalCurrency: 'USD',
              note: 'طلب سداد جزئي مقبول',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
        const srAcc = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ responderUsername: alice.username, senderUsername: bob.username, actionType: 'CONFIRM', transactionId: settleAccId });
        expect(srAcc.status).toBe(200);

        //    d) Creditor partial repayment (/api/transactions/partial-repayment) 15 USD (50 -> 35), then Multi-Debt Settle remaining 35 USD!
        const credPartRes = await apiReq()
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            debtTransactionId: dAtoB2,
            payerUsername: bob.username,
            recipientUsername: alice.username,
            paymentAmount: 15,
            currency: 'USD',
            actorUsername: alice.username,
            counterpartyUsername: bob.username,
          });
        expect(credPartRes.status).toBe(200);
        expect(credPartRes.body.remainingAmount).toBe(35);

        // 4. Multi-Debt Settlement (/api/transactions/settle-multi-debt) by Creditor Alice across remaining 35 USD!
        const multiSettleRes = await apiReq()
          .post('/api/transactions/settle-multi-debt')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            payerUsername: bob.username,
            recipientUsername: alice.username,
            paymentAmount: 35,
            currency: 'USD',
            debtTransactionIds: [dAtoB2],
          });
        expect(multiSettleRes.status).toBe(200);

        // 5. Tri-Currency Settlement (/api/transactions/tri-currency-settle): EUR debt settled via USD
        await createAndConfirm(alice, bob, dEurId, 100, 'EUR');
        const cTriPart = await apiReq()
          .post('/api/transactions/tri-currency-settle')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            debtTransactionId: dEurId,
            debtCurrency: 'EUR',
            settlementCurrency: 'USD',
            accountLedgerCurrency: 'USD',
            paymentAmountInB: 20,
          });
        expect(cTriPart.status).toBe(200);
        expect(cTriPart.body.isSettled).toBe(false);

        // Settle remaining EUR debt cleanly via /api/ledger/settle
        const remEur = Number(cTriPart.body.remainingAmount);
        const eurFull = await apiReq()
          .post('/api/ledger/settle')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ transactionId: dEurId, amount: remEur, currency: 'EUR' });
        expect(eurFull.status).toBe(200);
        expect(eurFull.body.settled).toBe(true);

        // Check 15s stability (6 reloads every 2.5s) after all settlements & netting!
        const postSettleSnaps = await verifyNetworkStability15s([
          {
            user: alice,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedPeerBalances: { [bob.username]: 0 },
            requiredTxIds: [dAtoB1, dBtoA1, dAtoB2, dEurId, settleAccId, settleRejId, settleCancId],
            expectedTxSettled: [dAtoB1, dBtoA1, dAtoB2, dEurId, settleAccId],
            expectedTxStatuses: { [settleRejId]: 'REJECTED', [settleCancId]: 'REJECTED' },
            staleBackupAttempt: { walletCashOverride: 20000 },
          },
          {
            user: bob,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedPeerBalances: { [alice.username]: 0 },
            requiredTxIds: [dAtoB1, dBtoA1, dAtoB2, dEurId, settleAccId, settleRejId, settleCancId],
            expectedTxSettled: [dAtoB1, dBtoA1, dAtoB2, dEurId, settleAccId],
            expectedTxStatuses: { [settleRejId]: 'REJECTED', [settleCancId]: 'REJECTED' },
            staleBackupAttempt: { walletCashOverride: 20000 },
          },
        ]);

        // Strict Deletion & Lock Rule in Scenario C:
        //   - Settled debts/settlements (403 on BOTH Alice & Bob)
        for (const sid of [dAtoB1, dBtoA1, dAtoB2, dEurId, settleAccId]) {
          for (const [actor, tid] of [
            [alice, sid],
            [bob, sid],
            [alice, `tx_mirror_${sid}`],
            [bob, `tx_mirror_${sid}`],
          ] as const) {
            expect(
              (await apiReq().post('/api/transactions/delete-direct').set('Authorization', `Bearer ${actor.token}`).send({
                userId: actor.user.id,
                accountId: actor.user.id,
                username: actor.username,
                transactionId: tid,
              })).status
            ).toBe(403);
          }
        }
        //   - Rejected/Cancelled settlement requests (200 deletable cleanly on BOTH Alice & Bob and stay deleted!)
        for (const [actor, delId] of [
          [alice, settleRejId],
          [bob, settleRejId],
          [alice, settleCancId],
          [bob, settleCancId],
        ] as const) {
          expect(
            (await apiReq().post('/api/transactions/delete-direct').set('Authorization', `Bearer ${actor.token}`).send({
              userId: actor.user.id,
              accountId: actor.user.id,
              username: actor.username,
              transactionId: delId,
            })).status
          ).toBe(200);
        }

        // 6. Archive x2 -> Restore (with dedicated post-restore 15s check) -> Unfriend -> Re-Friend Lifecycle (zero oscillation over 15s!)
        const aliceSnap = postSettleSnaps.get(alice.username)!;
        const aliceCashSettled = Number(aliceSnap.restore.walletCash);
        const bobCashSettled = Number(postSettleSnaps.get(bob.username)!.restore.walletCash);

        let curAliceContacts = aliceSnap.restore.contacts || [];
        let curAliceTxs = (aliceSnap.restore.transactions || []).filter((t: any) => t.id !== settleRejId && t.id !== settleCancId);
        const bobContactId = curAliceContacts.find((c: any) => cleanUsername(c.username || c.name) === bob.username)?.id;
        expect(bobContactId).toBeDefined();

        for (let r = 1; r <= 2; r++) {
          const archIso = new Date(Date.now() + r * 2000).toISOString();
          const archContacts = curAliceContacts.map((c: any) =>
            c.id === bobContactId ? { ...c, isArchived: true, archivedAt: archIso, updatedAt: archIso, unarchivedAt: undefined } : c
          );
          const archRes = await apiReq()
            .post('/api/sync/backup')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ userId: alice.user.id, accountId: alice.user.id, username: alice.username, mode: 'ONLINE', contacts: archContacts, transactions: curAliceTxs });
          expect(archRes.status).toBe(200);

          if (r === 1) {
            await verifyNetworkStability15s([
              {
                user: alice,
                expectedCash: aliceCashSettled,
                expectedOwedToMe: 0,
                expectedIOwe: 0,
                expectedArchivedContactIds: [bobContactId],
                expectedArchivedContactCount: 1,
                absentTxIds: [settleRejId, settleCancId],
                staleBackupAttempt: { walletCashOverride: 25000, contactOverrides: curAliceContacts },
              },
              {
                user: bob,
                expectedCash: bobCashSettled,
                expectedOwedToMe: 0,
                expectedIOwe: 0,
                absentTxIds: [settleRejId, settleCancId],
                staleBackupAttempt: { walletCashOverride: 25000 },
              },
            ]);
          }

          const unarchIso = new Date(Date.now() + r * 2000 + 1000).toISOString();
          const unarchContacts = archContacts.map((c: any) => {
            if (c.id !== bobContactId) return c;
            const copy = { ...c, isArchived: false, unarchivedAt: unarchIso, updatedAt: unarchIso };
            delete copy.archivedAt;
            return copy;
          });
          const unarchRes = await apiReq()
            .post('/api/sync/backup')
            .set('Authorization', `Bearer ${alice.token}`)
            .send({ userId: alice.user.id, accountId: alice.user.id, username: alice.username, mode: 'ONLINE', contacts: unarchContacts, transactions: curAliceTxs });
          expect(unarchRes.status).toBe(200);
          curAliceContacts = unarchContacts;
        }

        // Dedicated 15s stability check AFTER Restore #2 and BEFORE Unfriend (with stale archived override!)
        await verifyNetworkStability15s([
          {
            user: alice,
            expectedCash: aliceCashSettled,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedArchivedContactCount: 0,
            expectedFriendUsernames: [bob.username],
            absentTxIds: [settleRejId, settleCancId],
            staleBackupAttempt: {
              walletCashOverride: 25000,
              contactOverrides: curAliceContacts.map((c: any) => (c.id === bobContactId ? { ...c, isArchived: true } : c)),
            },
          },
          {
            user: bob,
            expectedCash: bobCashSettled,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedFriendUsernames: [alice.username],
            absentTxIds: [settleRejId, settleCancId],
            staleBackupAttempt: { walletCashOverride: 25000 },
          },
        ]);

        // Unfriend Bob cleanly when settled -> verify unfriend succeeds & Bob removed from friends
        const ufOk = await apiReq()
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, friendUsername: bob.username, friendUserId: bob.user.id });
        expect(ufOk.status).toBe(200);

        await verifyNetworkStability15s([
          {
            user: alice,
            expectedCash: aliceCashSettled,
            absentFriendUsernames: [bob.username],
            absentTxIds: [settleRejId, settleCancId],
            staleBackupAttempt: { walletCashOverride: 25000, contactOverrides: curAliceContacts },
          },
          {
            user: bob,
            expectedCash: bobCashSettled,
            absentFriendUsernames: [alice.username],
            absentTxIds: [settleRejId, settleCancId],
            staleBackupAttempt: { walletCashOverride: 25000 },
          },
        ]);

        // Re-friend Bob cleanly and verify zero oscillation over 15s (+ staleBackupAttempt on BOTH parties!)
        await connectAsFriends(alice, bob);
        await verifyNetworkStability15s([
          {
            user: alice,
            expectedCash: aliceCashSettled,
            expectedFriendUsernames: [bob.username],
            staleBackupAttempt: { walletCashOverride: 25000, contactOverrides: [] },
          },
          {
            user: bob,
            expectedCash: bobCashSettled,
            expectedFriendUsernames: [alice.username],
            staleBackupAttempt: { walletCashOverride: 25000, contactOverrides: [] },
          },
        ]);
      } finally {
        ls.restore();
      }
    },
    TEST_TIMEOUT_MS
  );
});
