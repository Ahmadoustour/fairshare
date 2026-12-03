import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import { notificationService } from '../src/services/notificationService.ts';
import { calculateContactDebtMetrics, canArchiveContact, cleanUsername } from '../src/utils/debtMatching.ts';
import { Contact, Transaction } from '../src/types/index.ts';

const TEST_TIMEOUT_MS = 360_000;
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
  const m = String(ch.body.prompt || '2 + 3').match(/(\d+)\s*([+\-×*])\s*(\d+)/);
  const a = m ? Number(m[1]) : 2;
  const op = m ? m[2] : '+';
  const b = m ? Number(m[3]) : 3;
  const answer = op === '-' ? a - b : op === '×' || op === '*' ? a * b : a + b;
  await new Promise((r) => setTimeout(r, 660));
  const vr = await apiReq()
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(answer),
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
}

/**
 * Polls & reloads ALL specified users concurrently across 6 cycles spaced by 2.5s (15 seconds total).
 * Fails immediately if ANY number, transaction, contact, archive state, friend request, or notification disappears or oscillates.
 */
async function verifyNetworkStability15s(
  checks: ExpectedUserCheck[],
  reloadCount = OSCILLATION_ROUNDS,
  intervalMs = OSCILLATION_INTERVAL_MS
) {
  const baselines = new Map<
    string,
    {
      walletCash: number;
      txCount: number;
      settledCount: number;
      archivedTxCount: number;
      contactCount: number;
      archivedContactCount: number;
      friendsCount: number;
      friendsSorted: string[];
      incomingReqCount: number;
      outgoingReqCount: number;
      notifIds: string[];
      notifUnreadCount: number;
      owedToMe: number;
      iOwe: number;
      remainingSum: number;
      perContactDigest: string[];
    }
  >();

  let lastSnapshots = new Map<string, Awaited<ReturnType<typeof fetchUserSnapshot>>>();

  for (let round = 1; round <= reloadCount; round++) {
    if (round > 1 && intervalMs > 0) {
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

      const idSet = new Set<string>();
      for (const t of txs) {
        if (t.id) {
          idSet.add(t.id);
          idSet.add(String(t.id).replace(/^tx_mirror_/, ''));
        }
        if (t.originalTxId) idSet.add(t.originalTxId);
      }
      for (const reqId of chk.requiredTxIds || []) {
        expect(idSet.has(reqId)).toBe(true);
      }
      for (const absId of chk.absentTxIds || []) {
        expect(idSet.has(absId)).toBe(false);
      }

      // Mirror local encrypted vault parity on every reload cycle
      storageService.saveTransactions(txs, chk.user.user.id, 'ONLINE');
      storageService.saveContacts(contacts, chk.user.user.id, 'ONLINE');
      storageService.saveWalletCash(walletCash, chk.user.user.id, 'ONLINE');
      clearVaultCacheForTest();
      expect(storageService.getTransactions(chk.user.user.id, 'ONLINE')).toHaveLength(txs.length);
      expect(Math.abs(storageService.getWalletCash(chk.user.user.id, 'ONLINE') - walletCash)).toBeLessThanOrEqual(0.01);

      const notifIdsSorted = notifs.map((n) => String(n.id || '')).sort();
      const friendsSorted = friends.map((f) => cleanUsername(typeof f === 'string' ? f : (f.username || f.name))).sort();
      let remainingSum = 0;
      for (const tx of txs) {
        if (!tx.settled && tx.status !== 'REJECTED') {
          remainingSum += Number(tx.remainingAmount ?? tx.originalAmount ?? Math.abs(tx.signedAmount || 0));
        }
      }
      const perContactDigest = contacts
        .map((c: any) => {
          const uname = cleanUsername(c.username || c.name || c.id);
          return `${uname}:${balances.byPeer.get(uname) ?? 0}:${Boolean(c.isArchived)}`;
        })
        .sort();
      const currentSummary = {
        walletCash,
        txCount: txs.length,
        settledCount: txs.filter((t) => Boolean(t.settled)).length,
        archivedTxCount: txs.filter((t) => Boolean(t.isArchived)).length,
        contactCount: contacts.length,
        archivedContactCount: contacts.filter((c) => Boolean(c.isArchived)).length,
        friendsCount: friends.length,
        friendsSorted,
        incomingReqCount: incoming.length,
        outgoingReqCount: outgoing.length,
        notifIds: notifIdsSorted,
        notifUnreadCount: notifs.filter((n) => !n.isRead && !n.read).length,
        owedToMe: balances.owedToMe,
        iOwe: balances.iOwe,
        remainingSum: round2(remainingSum),
        perContactDigest,
      };

      const prev = baselines.get(chk.user.username);
      if (!prev) {
        baselines.set(chk.user.username, currentSummary);
      } else {
        expect(currentSummary.walletCash).toBe(prev.walletCash);
        expect(currentSummary.txCount).toBe(prev.txCount);
        expect(currentSummary.settledCount).toBe(prev.settledCount);
        expect(currentSummary.archivedTxCount).toBe(prev.archivedTxCount);
        expect(currentSummary.contactCount).toBe(prev.contactCount);
        expect(currentSummary.archivedContactCount).toBe(prev.archivedContactCount);
        expect(currentSummary.friendsCount).toBe(prev.friendsCount);
        expect(currentSummary.friendsSorted).toEqual(prev.friendsSorted);
        expect(currentSummary.incomingReqCount).toBe(prev.incomingReqCount);
        expect(currentSummary.outgoingReqCount).toBe(prev.outgoingReqCount);
        expect(currentSummary.notifIds).toEqual(prev.notifIds);
        expect(currentSummary.notifUnreadCount).toBe(prev.notifUnreadCount);
        expect(currentSummary.owedToMe).toBe(prev.owedToMe);
        expect(currentSummary.iOwe).toBe(prev.iOwe);
        expect(currentSummary.remainingSum).toBe(prev.remainingSum);
        expect(currentSummary.perContactDigest).toEqual(prev.perContactDigest);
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
    'Scenario A: Multi-friend network (6 accounts, 8 bilateral tx types per friend = 40 txs) + Friend Requests (Send/Cancel/Reject/Accept) + edit-pending >2x + zero cross-friend pollution + 15s stability',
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
        //    - Sender cannot self-accept/self-reject via /api/friends/respond -> 403
        //    - Sender cancels pending request BEFORE acceptance via /api/friends/cancel -> cleared from outgoing, recipient incoming & recipient notification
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

        // Pre-accept cancel via sender-only /api/friends/cancel
        const cancelReqRes = await apiReq()
          .post('/api/friends/cancel')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({ requestId: pendReq.body.request.id, username: owner.username, userId: owner.user.id });
        expect(cancelReqRes.status).toBe(200);
        expect(cancelReqRes.body.success).toBe(true);
        const cancelPeerSnapAfter = await fetchUserSnapshot(extraPeerCancel);
        expect(cancelPeerSnapAfter.requests.incoming.some((r: any) => r.id === pendReq.body.request.id && r.status === 'PENDING')).toBe(false);
        expect(cancelPeerSnapAfter.notifications.some((n: any) => n.id === `freq_${pendReq.body.request.id}`)).toBe(false);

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

        // Verify friend lists & friend requests stability over 15s (6 reloads every 2.5s)
        await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: owner.initialCash,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedFriendUsernames: friends.map((f) => f.username),
            absentFriendUsernames: [extraPeerCancel.username, extraPeerReject.username],
          },
          ...friends.map((f) => ({
            user: f,
            expectedCash: f.initialCash,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedFriendUsernames: [owner.username],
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

        // Also test Reject & Cancel of extra pending bilateral transactions on Friend 1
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

        const cancTxId = `tx_net_canc_${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${owner.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: owner.user.id,
            senderUsername: owner.username,
            senderName: owner.user.name,
            targetUsername: friends[1].username,
            transaction: {
              id: cancTxId,
              contactName: `@${friends[1].username}`,
              signedAmount: -65,
              originalAmount: 65,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        const cancTxRes = await apiReq()
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            responderUsername: owner.username,
            senderUsername: owner.username,
            actionType: 'CANCEL',
            transactionId: cancTxId,
          });
        expect(cancTxRes.status).toBe(200);

        // 3. Verify 15s stability (6 reloads every 2.5s) across ALL 6 accounts at once!
        const netSnapsA = await verifyNetworkStability15s([
          {
            user: owner,
            expectedCash: round2(expectedOwnerCash),
            expectedPeerBalances: expectedPeerNetForOwner,
            expectedFriendUsernames: friends.map((f) => f.username),
            requiredTxIds: allCreatedIds,
          },
          ...friends.map((f) => ({
            user: f,
            expectedCash: expectedFriendState.get(f.username)!.cash,
            expectedFriendUsernames: [owner.username],
            requiredTxIds: confirmedIdsByFriend.get(f.username),
          })),
        ]);
        const ownCancelled = (netSnapsA.get(owner.username)!.restore.transactions || []).find((t: any) => t.id === cancTxId || t.originalTxId === cancTxId);
        const f1Cancelled = (netSnapsA.get(friends[1].username)!.restore.transactions || []).find((t: any) => t.id === cancTxId || t.originalTxId === cancTxId);
        expect(ownCancelled?.status).toBe('REJECTED');
        expect(f1Cancelled?.status).toBe('REJECTED');
        const ownRej = (netSnapsA.get(owner.username)!.restore.transactions || []).find((t: any) => t.id === rejTxId || t.originalTxId === rejTxId);
        expect(ownRej?.status).toBe('REJECTED');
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

        // 3. Creditor Waiver / Partial Reduction (125 -> 85, waive 40) & Debtor MUST be forbidden from waiving!
        clearRateLimitFor(cred.user.id);
        clearRateLimitFor(deb.user.id);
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

        // 3B. Full Creditor Waiver check (on a fresh 60 USD debt waived down to 0, settled: true, ZERO fake cash minted!)
        const txFullWaiveId = `tx_scb_fw_${baseSeed}`;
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
              id: txFullWaiveId,
              contactName: `@${deb.username}`,
              signedAmount: -60,
              originalAmount: 60,
              remainingAmount: 60,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              date: new Date().toISOString(),
            },
          });
        expect(
          (await apiReq().post('/api/transactions/respond-online').set('Authorization', `Bearer ${deb.token}`).send({ responderUsername: deb.username, senderUsername: cred.username, actionType: 'CONFIRM', transactionId: txFullWaiveId })).status
        ).toBe(200);
        const fullWaiveRes = await apiReq()
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({
            debtTransactionId: txFullWaiveId,
            payerUsername: cred.username,
            recipientUsername: deb.username,
            paymentAmount: 60,
            currency: 'USD',
            isCreditorWaiver: true,
            actorUsername: cred.username,
            counterpartyUsername: deb.username,
          });
        expect(fullWaiveRes.status).toBe(200);
        expect(fullWaiveRes.body.remainingAmount).toBe(0);
        expect(fullWaiveRes.body.isSettled).toBe(true);
        const [credAfterFullW, debAfterFullW] = await Promise.all([fetchUserSnapshot(cred), fetchUserSnapshot(deb)]);
        expect(Number(credAfterFullW.restore.walletCash)).toBe(9815); // 9875 - 60 principal, zero fake cash on full waiver
        expect(Number(debAfterFullW.restore.walletCash)).toBe(10185); // 10125 + 60 principal

        // 4. Extension (Debtor requests -> Reject -> Request -> Cancel -> Request -> Accept; Creditor requests -> Debtor Reject -> Creditor requests -> Debtor Accept; Creditor Direct Extend)
        clearRateLimitFor(cred.user.id);
        clearRateLimitFor(deb.user.id);
        const due2 = new Date(Date.now() + 21 * 86_400_000).toISOString();
        const due3 = new Date(Date.now() + 28 * 86_400_000).toISOString();
        const due4 = new Date(Date.now() + 35 * 86_400_000).toISOString();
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

        const extReqCancel = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'REQUEST', newDueDate: due2 });
        expect(extReqCancel.status).toBe(200);
        const extCancRes = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'CANCEL' });
        expect(extCancRes.status).toBe(200);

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

        // Creditor initiates extension -> Debtor rejects -> Creditor initiates -> Debtor accepts
        const extCredReq1 = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'REQUEST', newDueDate: due3 });
        expect(extCredReq1.status).toBe(200);
        const extDebRej = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'REJECT' });
        expect(extDebRej.status).toBe(200);
        const extCredReq2 = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'REQUEST', newDueDate: due3 });
        expect(extCredReq2.status).toBe(200);
        const extDebAcc = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${deb.token}`)
          .send({ transactionId: txId, requestedBy: deb.username, counterpartyUsername: cred.username, actionType: 'ACCEPT', newDueDate: due3 });
        expect(extDebAcc.status).toBe(200);

        const extDirect = await apiReq()
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${cred.token}`)
          .send({ transactionId: txId, requestedBy: cred.username, counterpartyUsername: deb.username, actionType: 'DIRECT_EXTEND', newDueDate: due4 });
        expect(extDirect.status).toBe(200);

        // 5. Manual Debt Reminder (Creditor -> Debtor ONLY)
        clearRateLimitFor(cred.user.id);
        clearRateLimitFor(deb.user.id);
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

        // Extending dueDate > 7d clears old deadline alert automatically on both sides
        const extendedDueIso = new Date(now + 21 * 86_400_000).toISOString();
        notificationService.checkDebtDeadlines(
          credStageTxs.map((t) => (t.id === `dl_exp_${baseSeed}` ? { ...t, dueDate: extendedDueIso } : t)),
          cred.user.id,
          cred.username,
          true
        );
        notificationService.checkDebtDeadlines(
          debStageTxs.map((t) => (t.id === `dl_exp_${baseSeed}` ? { ...t, dueDate: extendedDueIso } : t)),
          deb.user.id,
          deb.username,
          true
        );
        expect(notificationService.getNotifications(cred.user.id).some((n) => n.transactionId === `dl_exp_${baseSeed}`)).toBe(false);
        expect(notificationService.getNotifications(deb.user.id).some((n) => n.transactionId === `dl_exp_${baseSeed}`)).toBe(false);

        // Settling cleans up all remaining deadline alerts automatically on both sides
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

        // 7. Read & Delete server notifications cleanly + 15s Stability Check across BOTH Creditor and Debtor!
        const preNotifs = (await fetchUserSnapshot(deb)).notifications;
        if (preNotifs.length > 0) {
          await apiReq()
            .post('/api/notifications/read')
            .set('Authorization', `Bearer ${deb.token}`)
            .send({ username: deb.username, notificationIds: [preNotifs[0].id] });
          if (preNotifs.length > 1) {
            await apiReq()
              .post('/api/notifications/delete')
              .set('Authorization', `Bearer ${deb.token}`)
              .send({ username: deb.username, notificationIds: [preNotifs[1].id] });
          }
        }

        await verifyNetworkStability15s([
          {
            user: cred,
            expectedCash: 9815,
            expectedOwedToMe: 85,
            expectedIOwe: 0,
            expectedPeerBalances: { [deb.username]: -85 },
            requiredTxIds: [txId, txFullWaiveId],
          },
          {
            user: deb,
            expectedCash: 10185,
            expectedOwedToMe: 0,
            expectedIOwe: 85,
            expectedPeerBalances: { [cred.username]: 85 },
            requiredTxIds: [txId, txFullWaiveId],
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
        const dAtoB3 = `tx_scc_ab3_${baseSeed}`;
        const dEurId = `tx_scc_eur_fix_${baseSeed}`;
        const dEurFloatId = `tx_scc_eur_flt_${baseSeed}`;

        const createAndConfirm = async (
          sender: FriendTestUser,
          receiver: FriendTestUser,
          id: string,
          amt: number,
          curr = 'USD',
          rateType?: 'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE'
        ) => {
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
                ...(rateType ? { settlementRateType: rateType } : {}),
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

        // Add dAtoB2 (80 USD) & dAtoB3 (30 USD) -> now Alice is net +110 over Bob (total A->B 210, B->A 100)
        await createAndConfirm(alice, bob, dAtoB2, 80, 'USD');
        await createAndConfirm(alice, bob, dAtoB3, 30, 'USD');

        // 2. Bilateral Netting (/api/debts/netting): offsets 100 USD opposing debts -> B->A settled, A->B remaining = 110 USD (dAtoB2=80, dAtoB3=30)!
        const netRes = await apiReq()
          .post('/api/debts/netting')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userA: alice.username, userB: bob.username, currency: 'USD' });
        expect(netRes.status).toBe(200);
        expect(netRes.body.offsetAmount).toBe(100);

        // 3. Two-Stage Settlement Request (tx-settle-*): Both Debtor-initiated AND Creditor-initiated Reject/Cancel, then Confirm!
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

        //    b2) Creditor-initiated tx-settle-* request: Alice sends settlement confirmation request -> Bob rejects; then Alice sends & cancels own request!
        const credSettleRejId = `tx-settle-credrej-${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: alice.user.id,
            senderUsername: alice.username,
            senderName: alice.user.name,
            targetUsername: bob.username,
            transaction: {
              id: credSettleRejId,
              debtTransactionId: dAtoB2,
              subType: 'SETTLEMENT',
              mode: 'ONLINE',
              signedAmount: 20,
              originalAmount: 20,
              originalCurrency: 'USD',
              note: 'طلب تأكيد سداد من الدائن سيُرفض',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
        expect(
          (await apiReq().post('/api/transactions/respond-online').set('Authorization', `Bearer ${bob.token}`).send({ responderUsername: bob.username, senderUsername: alice.username, actionType: 'REJECT', transactionId: credSettleRejId })).status
        ).toBe(200);

        const credSettleCancId = `tx-settle-credcanc-${baseSeed}`;
        await apiReq()
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: alice.user.id,
            senderUsername: alice.username,
            senderName: alice.user.name,
            targetUsername: bob.username,
            transaction: {
              id: credSettleCancId,
              debtTransactionId: dAtoB2,
              subType: 'SETTLEMENT',
              mode: 'ONLINE',
              signedAmount: 20,
              originalAmount: 20,
              originalCurrency: 'USD',
              note: 'طلب تأكيد سداد من الدائن سيُلغى',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
            },
          });
        expect(
          (await apiReq().post('/api/transactions/respond-online').set('Authorization', `Bearer ${alice.token}`).send({ responderUsername: alice.username, senderUsername: alice.username, actionType: 'CANCEL', transactionId: credSettleCancId })).status
        ).toBe(200);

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

        // 4. Multi-Debt Settlement (/api/transactions/settle-multi-debt) across MULTIPLE (>1) debts [dAtoB2=50, dAtoB3=30] -> 80 USD!
        const multiSettleRes = await apiReq()
          .post('/api/transactions/settle-multi-debt')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            payerUsername: bob.username,
            recipientUsername: alice.username,
            paymentAmount: 80,
            currency: 'USD',
            debtTransactionIds: [dAtoB2, dAtoB3],
          });
        expect(multiSettleRes.status).toBe(200);

        // 5. Multi-Currency + Both Exchange Rate Options (FIXED_AT_CREATION & FLOATING_MARKET_RATE) + Tri-Currency Settlement
        clearRateLimitFor(alice.user.id);
        clearRateLimitFor(bob.user.id);
        await createAndConfirm(alice, bob, dEurId, 100, 'EUR', 'FIXED_AT_CREATION');
        await createAndConfirm(alice, bob, dEurFloatId, 50, 'EUR', 'FLOATING_MARKET_RATE');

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

        const cTriFloat = await apiReq()
          .post('/api/transactions/tri-currency-settle')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            debtTransactionId: dEurFloatId,
            debtCurrency: 'EUR',
            settlementCurrency: 'USD',
            accountLedgerCurrency: 'USD',
            paymentAmountInB: 10,
          });
        expect(cTriFloat.status).toBe(200);
        expect(cTriFloat.body.isSettled).toBe(false);

        // Settle remaining EUR debts cleanly via /api/ledger/settle
        const remEur = Number(cTriPart.body.remainingAmount);
        const eurFull = await apiReq()
          .post('/api/ledger/settle')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ transactionId: dEurId, amount: remEur, currency: 'EUR' });
        expect(eurFull.status).toBe(200);
        expect(eurFull.body.settled).toBe(true);

        const remEurFloat = Number(cTriFloat.body.remainingAmount);
        const eurFloatFull = await apiReq()
          .post('/api/ledger/settle')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ transactionId: dEurFloatId, amount: remEurFloat, currency: 'EUR' });
        expect(eurFloatFull.status).toBe(200);
        expect(eurFloatFull.body.settled).toBe(true);

        // Check 15s stability (6 reloads every 2.5s) after all settlements, netting & both multi-currency options!
        const postSettleSnaps = await verifyNetworkStability15s([
          {
            user: alice,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedPeerBalances: { [bob.username]: 0 },
            requiredTxIds: [dAtoB1, dBtoA1, dAtoB2, dAtoB3, dEurId, dEurFloatId],
          },
          {
            user: bob,
            expectedOwedToMe: 0,
            expectedIOwe: 0,
            expectedPeerBalances: { [alice.username]: 0 },
            requiredTxIds: [dAtoB1, dBtoA1, dAtoB2, dAtoB3, dEurId, dEurFloatId],
          },
        ]);
        const aliceTxsSettled = postSettleSnaps.get(alice.username)!.restore.transactions || [];
        const aliceCancelledSettle = aliceTxsSettled.find((t: any) => t.id === settleCancId || t.originalTxId === settleCancId);
        expect(aliceCancelledSettle?.status).toBe('REJECTED');
        expect(aliceTxsSettled.find((t: any) => t.id === dEurId || t.originalTxId === dEurId)?.settlementRateType).toBe('FIXED_AT_CREATION');
        expect(aliceTxsSettled.find((t: any) => t.id === dEurFloatId || t.originalTxId === dEurFloatId)?.settlementRateType).toBe('FLOATING_MARKET_RATE');

        // 6. Archive x2 -> Restore x2 (with 15s checks on BOTH Archive #1/#2 and Restore #1/#2) -> Unfriend -> Re-Friend Lifecycle!
        const aliceSnap = postSettleSnaps.get(alice.username)!;
        const aliceCashSettled = Number(aliceSnap.restore.walletCash);
        const bobCashSettled = Number(postSettleSnaps.get(bob.username)!.restore.walletCash);

        let curAliceContacts = aliceSnap.restore.contacts || [];
        const curAliceTxs = aliceSnap.restore.transactions || [];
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

          await verifyNetworkStability15s([
            { user: alice, expectedCash: aliceCashSettled, expectedOwedToMe: 0, expectedIOwe: 0 },
            { user: bob, expectedCash: bobCashSettled, expectedOwedToMe: 0, expectedIOwe: 0 },
          ]);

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

          await verifyNetworkStability15s([
            { user: alice, expectedCash: aliceCashSettled, expectedOwedToMe: 0, expectedIOwe: 0 },
            { user: bob, expectedCash: bobCashSettled, expectedOwedToMe: 0, expectedIOwe: 0 },
          ]);
        }

        // Unfriend Bob cleanly when settled -> verify unfriend succeeds & Bob removed from friends
        const ufOk = await apiReq()
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ userId: alice.user.id, username: alice.username, friendUsername: bob.username, friendUserId: bob.user.id });
        expect(ufOk.status).toBe(200);

        await verifyNetworkStability15s([
          { user: alice, expectedCash: aliceCashSettled, absentFriendUsernames: [bob.username] },
          { user: bob, expectedCash: bobCashSettled, absentFriendUsernames: [alice.username] },
        ]);

        // Re-friend Bob cleanly and verify zero oscillation over 15s
        await connectAsFriends(alice, bob);
        await verifyNetworkStability15s([
          { user: alice, expectedCash: aliceCashSettled, expectedFriendUsernames: [bob.username] },
          { user: bob, expectedCash: bobCashSettled, expectedFriendUsernames: [alice.username] },
        ]);
      } finally {
        ls.restore();
      }
    },
    TEST_TIMEOUT_MS
  );
});
