/**
 * FairShare - Friend Requests Anti-Revert & Bilateral Netting Lifecycle Tests
 * Covers:
 * 1. Sender CANCEL all 8 literal pending bilateral transaction requests + concurrent stale /api/sync/backup -> stays deleted/cancelled, never resurrects.
 * 2. Receiver REJECT settlement request + /api/transactions/delete-direct of settlement tx + /api/sync/backup -> settlement deleted, pendingSettlement cleared, confirmed parent debt intact.
 * 3. /api/transactions/edit-pending amount increase + walletCash update -> /api/sync/restore preserves increased originalAmount & remainingAmount.
 * 4. /api/transactions/modify-debt amount increase -> ACCEPT / REJECT / CANCEL (including tx_mirror_ IDs) -> /api/sync/restore preserves updated amounts, history, and cleared pendingAmountModification.
 * 5. /api/transactions/extend-debt (REQUEST->ACCEPT, REQUEST->REJECT, REQUEST->CANCEL, DIRECT_EXTEND) returns updated transaction and persists cleanly on restore.
 * 6. /api/debts/netting in non-USD (SAR) with omitted currency AND multi-currency (USD vs SAR) -> settles mutual debts without reverting, returns nettingRecord + updatedTransactions, clears pending refs.
 */

import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index';
import { calculateContactDebtMetrics, cleanUsername } from '../src/utils/debtMatching';

const TEST_TIMEOUT_MS = 180_000;
const OSCILLATION_ROUNDS = Number(process.env.OSCILLATION_ROUNDS || 6);
const OSCILLATION_INTERVAL_MS = Number(process.env.OSCILLATION_INTERVAL_MS || 2500);

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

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

interface StabilityUser {
  id: string;
  username: string;
  name: string;
  token: string;
}

interface StabilityCheck {
  user: StabilityUser;
  expectedCash?: number;
  requiredTxIds?: string[];
  absentTxIds?: string[];
  expectedTxStatuses?: Record<string, string>;
  expectedOriginalAmounts?: Record<string, number>;
  expectedRemainingAmounts?: Record<string, number>;
  expectedSettled?: Record<string, boolean>;
  expectedDueDates?: Record<string, string | null>;
  expectedCleanPendingTxIds?: string[];
  expectedMinHistoryLen?: Record<string, number>;
  expectedHasNettingTx?: boolean;
  staleBackupAttempt?: {
    updatedAt?: string;
    txOverrides?: any[];
    contactOverrides?: any[];
    walletCashOverride?: number;
  };
}

async function fetchDomainSnapshot(u: StabilityUser) {
  const [restoreRes, reqsRes, notifsRes] = await Promise.all([
    request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.id, accountId: u.id, mode: 'ONLINE' }),
    request(app)
      .get(`/api/friends/requests?username=${encodeURIComponent(u.username)}&userId=${encodeURIComponent(u.id)}`)
      .set('Authorization', `Bearer ${u.token}`),
    request(app)
      .get(`/api/notifications?username=${encodeURIComponent(u.username)}`)
      .set('Authorization', `Bearer ${u.token}`),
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

async function verifyStability15s(
  checks: StabilityCheck[],
  rounds = OSCILLATION_ROUNDS,
  intervalMs = OSCILLATION_INTERVAL_MS
) {
  for (const chk of checks) {
    if (!chk.staleBackupAttempt) continue;
    const pre = await fetchDomainSnapshot(chk.user);
    const staleIso = chk.staleBackupAttempt.updatedAt || '2020-01-01T00:00:00.000Z';
    const staleRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${chk.user.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: chk.user.id,
        accountId: chk.user.id,
        username: chk.user.username,
        mode: 'ONLINE',
        walletCash: chk.staleBackupAttempt.walletCashOverride ?? Number(pre.restore.walletCash ?? 0),
        contacts: (chk.staleBackupAttempt.contactOverrides ?? (pre.restore.contacts || [])).map((c: any) => ({ ...c, updatedAt: staleIso })),
        transactions: (chk.staleBackupAttempt.txOverrides ?? (pre.restore.transactions || [])).map((t: any) => ({ ...t, updatedAt: staleIso })),
        clientUpdatedAt: staleIso,
        updatedAt: staleIso,
      });
    expect([200, 400, 409, 429]).toContain(staleRes.status);
  }

  const baselines = new Map<string, any>();
  const lastSnapshots = new Map<string, Awaited<ReturnType<typeof fetchDomainSnapshot>>>();

  for (let round = 1; round <= rounds; round++) {
    if (intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    for (const chk of checks) {
      const snap = await fetchDomainSnapshot(chk.user);
      lastSnapshots.set(chk.user.username, snap);

      const txs = (snap.restore.transactions || []) as any[];
      const contacts = (snap.restore.contacts || []) as any[];
      const friends = (snap.requests.friends || []) as any[];
      const incoming = (snap.requests.incoming || []) as any[];
      const outgoing = (snap.requests.outgoing || []) as any[];
      const notifs = snap.notifications;
      const walletCash = round2(Number(snap.restore.walletCash ?? 0));

      if (chk.expectedCash !== undefined) {
        expect(Math.abs(walletCash - chk.expectedCash)).toBeLessThanOrEqual(0.05);
      }

      const idSet = new Set<string>();
      const txByCanonicalId = new Map<string, any>();
      for (const t of txs) {
        if (t.id) {
          idSet.add(t.id);
          txByCanonicalId.set(t.id, t);
          const stripped = String(t.id).replace(/^tx_mirror_/, '');
          idSet.add(stripped);
          if (!txByCanonicalId.has(stripped)) txByCanonicalId.set(stripped, t);
        }
        if (t.originalTxId) {
          idSet.add(t.originalTxId);
          if (!txByCanonicalId.has(t.originalTxId)) txByCanonicalId.set(t.originalTxId, t);
        }
      }

      for (const reqId of chk.requiredTxIds || []) {
        expect(idSet.has(reqId)).toBe(true);
      }
      for (const absId of chk.absentTxIds || []) {
        expect(idSet.has(absId)).toBe(false);
      }
      if (chk.expectedTxStatuses) {
        for (const [tid, st] of Object.entries(chk.expectedTxStatuses)) {
          expect(txByCanonicalId.get(tid)?.status).toBe(st);
        }
      }
      if (chk.expectedOriginalAmounts) {
        for (const [tid, amt] of Object.entries(chk.expectedOriginalAmounts)) {
          expect(Number(txByCanonicalId.get(tid)?.originalAmount)).toBe(amt);
        }
      }
      if (chk.expectedRemainingAmounts) {
        for (const [tid, rem] of Object.entries(chk.expectedRemainingAmounts)) {
          const found = txByCanonicalId.get(tid);
          expect(found).toBeDefined();
          expect(Number(found?.remainingAmount ?? found?.originalAmount)).toBe(rem);
        }
      }
      if (chk.expectedSettled) {
        for (const [tid, isSet] of Object.entries(chk.expectedSettled)) {
          expect(Boolean(txByCanonicalId.get(tid)?.settled)).toBe(isSet);
        }
      }
      if (chk.expectedDueDates) {
        for (const [tid, expDue] of Object.entries(chk.expectedDueDates)) {
          const found = txByCanonicalId.get(tid);
          expect(found).toBeDefined();
          if (expDue === null) {
            expect(found?.dueDate || null).toBeNull();
          } else {
            expect(found?.dueDate).toBe(expDue);
          }
        }
      }
      if (chk.expectedCleanPendingTxIds) {
        for (const tid of chk.expectedCleanPendingTxIds) {
          const found = txByCanonicalId.get(tid);
          expect(found).toBeDefined();
          expect(found?.pendingAmountModification).toBeUndefined();
          expect(found?.pendingExtension).toBeUndefined();
          expect(found?.pendingSettlement).toBeUndefined();
        }
      }
      if (chk.expectedMinHistoryLen) {
        for (const [tid, minLen] of Object.entries(chk.expectedMinHistoryLen)) {
          const h = txByCanonicalId.get(tid)?.amountModificationHistory || [];
          expect(h.length).toBeGreaterThanOrEqual(minLen);
        }
      }
      if (chk.expectedHasNettingTx) {
        expect(txs.some((t) => t.isNetting === true)).toBe(true);
      }

      const myUser = cleanUsername(chk.user.username);
      let owedToMe = 0;
      let iOwe = 0;
      const perPersonNet: Array<[string, number]> = contacts
        .map((c: any) => {
          const metrics = calculateContactDebtMetrics(c, txs, myUser);
          const nb = round2(Number(metrics.netBalanceUSD || 0));
          if (nb < -0.001) owedToMe += Math.abs(nb);
          else if (nb > 0.001) iOwe += nb;
          return [String(c.id || c.username || c.name), nb] as [string, number];
        })
        .sort((a, b) => a[0].localeCompare(b[0]));

      const currentSummary = {
        walletCash,
        owedToMe: round2(owedToMe),
        iOwe: round2(iOwe),
        perPersonNet,
        txCount: txs.length,
        txState: txs
          .map((t: any) => {
            const hLen = Array.isArray(t.amountModificationHistory) ? t.amountModificationHistory.length : 0;
            const pMod = Boolean(t.pendingAmountModification?.status === 'PENDING');
            const pExt = Boolean(t.pendingExtension?.status === 'PENDING');
            const pSet = Boolean(t.pendingSettlement?.status === 'PENDING');
            return `${t.id}:${t.status || ''}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${Boolean(t.settled)}:${t.dueDate || ''}:${hLen}:${pMod}:${pExt}:${pSet}:${Boolean(t.isArchived)}`;
          })
          .sort(),
        archivedTxIds: txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort(),
        archivedContactIds: contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
        friendUsernames: friends.map((f) => cleanUsername(typeof f === 'string' ? f : (f.username || f.name || ''))).sort(),
        incomingReqIds: incoming.map((r) => String(r.id || '')).sort(),
        outgoingReqIds: outgoing.map((r) => String(r.id || '')).sort(),
        notifIds: notifs.map((n) => String(n.id || '')).sort(),
        notifUnreadCount: notifs.filter((n) => !n.isRead && !n.read).length,
      };

      const prev = baselines.get(chk.user.username);
      if (!prev) {
        baselines.set(chk.user.username, currentSummary);
      } else {
        expect(currentSummary).toEqual(prev);
      }
    }
  }

  return lastSnapshots;
}

async function registerVerifiedUser(prefix: string, name: string): Promise<StabilityUser> {
  const uniq = `${prefix}_${String(Date.now()).slice(-6)}_${Math.random().toString(36).slice(2, 5)}`.slice(0, 24);
  const chRes = await request(app).get('/api/auth/bot-challenge');
  expect(chRes.status).toBe(200);
  const { challengeId, prompt } = chRes.body;
  const parts = String(prompt || '')
    .split('+')
    .map((n: string) => Number(n.trim()));
  const answer = parts[0] + parts[1];
  await new Promise((r) => setTimeout(r, 650));
  const verRes = await request(app).post('/api/auth/verify-bot-challenge').send({
    challengeId,
    answer,
    telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 650 },
  });
  expect(verRes.status).toBe(200);

  const regRes = await request(app)
    .post('/api/auth/register-init')
    .send({
      name,
      username: uniq,
      email: `${uniq}@gmail.com`,
      password: 'Password123!',
      botToken: verRes.body.token,
    });
  expect([200, 201]).toContain(regRes.status);
  const user = regRes.body.user;
  const token = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);

  return { id: user.id, username: user.username, name: user.name, token };
}

async function linkMutualFriends(sender: StabilityUser, target: StabilityUser) {
  const sendRes = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${sender.token}`)
    .send({
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    });
  expect(sendRes.status).toBe(200);

  const listRes = await request(app)
    .get(`/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`)
    .set('Authorization', `Bearer ${target.token}`);
  expect(listRes.status).toBe(200);

  const pendingReq = (listRes.body.incoming || []).find(
    (r: any) => String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() && r.status === 'PENDING'
  );
  expect(pendingReq).toBeDefined();

  const acceptRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${target.token}`)
    .send({
      requestId: pendingReq.id,
      action: 'ACCEPT',
      username: target.username,
      userId: target.id,
    });
  expect(acceptRes.status).toBe(200);
}

describe('Friend Requests Anti-Revert & Bilateral Netting Lifecycle', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  test(
    '1. Sender CANCEL all 8 literal bilateral request types + concurrent stale /api/sync/backup stay cancelled/deleted cleanly across 15s (6x2.5s)',
    async () => {
      const sender = await registerVerifiedUser('ar_can_s', 'Cancel Sender');
      const receiver1 = await registerVerifiedUser('ar_can_r1', 'Cancel Receiver 1');
      const receiver2 = await registerVerifiedUser('ar_can_r2', 'Cancel Receiver 2');
      await linkMutualFriends(sender, receiver1);
      await linkMutualFriends(sender, receiver2);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, walletCash: 1500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const ts = Date.now();
      const dueIso = new Date(ts + 5 * 86400000).toISOString();
      const nowIso = new Date(ts).toISOString();

      // Distribute all 8 literal bilateral types across receiver1 (4) and receiver2 (4) so daily cap (7/peer) is respected
      const eightSpecs = [
        { key: 'lend_u', receiver: receiver1, flowType: 'YOU_PAID_THEM', isReq: false, amt: 100, dated: false },
        { key: 'lend_d', receiver: receiver1, flowType: 'YOU_PAID_THEM', isReq: false, amt: 110, dated: true },
        { key: 'exp_u', receiver: receiver1, flowType: 'EXPENSE', isReq: true, amt: 30, dated: false },
        { key: 'inc_d', receiver: receiver1, flowType: 'INCOME', isReq: true, amt: 45, dated: true },
        { key: 'bor_u', receiver: receiver2, flowType: 'THEY_GAVE_YOU', isReq: false, amt: 80, dated: false },
        { key: 'bor_d', receiver: receiver2, flowType: 'THEY_GAVE_YOU', isReq: false, amt: 90, dated: true },
        { key: 'exp_d', receiver: receiver2, flowType: 'EXPENSE', isReq: true, amt: 35, dated: true },
        { key: 'inc_u', receiver: receiver2, flowType: 'INCOME', isReq: true, amt: 55, dated: false },
      ];

      const staleTxs: any[] = [];
      const createdByReceiver1: Array<{ id: string; dueDate: string | null }> = [];
      const createdByReceiver2: Array<{ id: string; dueDate: string | null }> = [];

      for (const spec of eightSpecs) {
        txWriteRateLimitStore.delete(`txw:sub:${sender.id.toLowerCase()}`);
        const txId = `tx_cancel8_${spec.key}_${ts}`;
        const signedAmount =
          spec.flowType === 'YOU_PAID_THEM' || spec.flowType === 'EXPENSE' ? -spec.amt : spec.amt;
        const txObj: any = {
          id: txId,
          contactId: `c-online-${spec.receiver.username}`,
          contactName: `@${spec.receiver.username}`,
          senderUsername: sender.username,
          targetUsername: spec.receiver.username,
          signedAmount,
          originalAmount: spec.amt,
          originalCurrency: 'USD',
          flowType: spec.flowType,
          ...(spec.isReq ? { isRequestCashflow: true, requestCashflowKind: spec.flowType } : {}),
          category: spec.isReq ? 'General' : 'Loan & Repayment',
          date: nowIso,
          ...(spec.dated ? { dueDate: dueIso } : {}),
          settled: false,
          status: 'PENDING_APPROVAL',
          mode: 'ONLINE',
        };
        staleTxs.push(txObj);

        const crRes = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${sender.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: sender.id,
            senderUsername: sender.username,
            targetUsername: spec.receiver.username,
            transaction: txObj,
          });
        expect(crRes.status).toBe(200);

        const cancelRes = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({
            responderUsername: sender.username,
            senderUsername: sender.username,
            actionType: 'CANCEL',
            transactionId: txId,
            amount: spec.amt,
            currency: 'USD',
          });
        expect(cancelRes.status).toBe(200);
        expect(cancelRes.body.success).toBe(true);

        if (spec.receiver.id === receiver1.id) {
          createdByReceiver1.push({ id: txId, dueDate: spec.dated ? dueIso : null });
        } else {
          createdByReceiver2.push({ id: txId, dueDate: spec.dated ? dueIso : null });
        }
      }

      const allCancelledIds = staleTxs.map((t) => t.id);

      // Verify BOTH sender and receivers currently see REJECTED records with canceledBy=sender
      const [sMid, r1Mid, r2Mid] = await Promise.all([
        fetchDomainSnapshot(sender),
        fetchDomainSnapshot(receiver1),
        fetchDomainSnapshot(receiver2),
      ]);
      const r1StaleOverrides = (r1Mid.restore.transactions || []).map((t: any) => ({
        ...t,
        status: 'PENDING_APPROVAL',
        canceledBy: undefined,
        rejectedBy: undefined,
      }));
      const r2StaleOverrides = (r2Mid.restore.transactions || []).map((t: any) => ({
        ...t,
        status: 'PENDING_APPROVAL',
        canceledBy: undefined,
        rejectedBy: undefined,
      }));
      expect((sMid.restore.transactions || []).length).toBe(8);
      expect(r1StaleOverrides.length).toBe(4);
      expect(r2StaleOverrides.length).toBe(4);
      for (const rt of [
        ...(sMid.restore.transactions || []),
        ...(r1Mid.restore.transactions || []),
        ...(r2Mid.restore.transactions || []),
      ]) {
        expect(rt.status).toBe('REJECTED');
        expect(String(rt.canceledBy || '').toLowerCase()).toBe(sender.username.toLowerCase());
      }

      // 15s (6x2.5s) 6-domain stability + stale backup anti-revert check on ALL 3 parties
      const sStatuses: Record<string, string> = {};
      const sDueDates: Record<string, string | null> = {};
      for (const st of staleTxs) {
        sStatuses[st.id] = 'REJECTED';
        if (st.dueDate) sDueDates[st.id] = st.dueDate;
      }
      const r1Statuses: Record<string, string> = {};
      const r1DueDates: Record<string, string | null> = {};
      for (const item of createdByReceiver1) {
        r1Statuses[item.id] = 'REJECTED';
        if (item.dueDate) r1DueDates[item.id] = item.dueDate;
      }
      const r2Statuses: Record<string, string> = {};
      const r2DueDates: Record<string, string | null> = {};
      for (const item of createdByReceiver2) {
        r2Statuses[item.id] = 'REJECTED';
        if (item.dueDate) r2DueDates[item.id] = item.dueDate;
      }

      const finalSnaps = await verifyStability15s([
        {
          user: sender,
          expectedCash: 1500,
          requiredTxIds: allCancelledIds,
          expectedTxStatuses: sStatuses,
          expectedDueDates: sDueDates,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: staleTxs,
            walletCashOverride: 999,
          },
        },
        {
          user: receiver1,
          expectedCash: 0,
          requiredTxIds: createdByReceiver1.map((x) => x.id),
          expectedTxStatuses: r1Statuses,
          expectedDueDates: r1DueDates,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: r1StaleOverrides,
          },
        },
        {
          user: receiver2,
          expectedCash: 0,
          requiredTxIds: createdByReceiver2.map((x) => x.id),
          expectedTxStatuses: r2Statuses,
          expectedDueDates: r2DueDates,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: r2StaleOverrides,
          },
        },
      ]);

      // Verify canceledBy preserved on all 3 sides after 15s + stale backups, then explicit sender delete removes ONLY sender copies
      for (const st of finalSnaps.get(sender.username)!.restore.transactions || []) {
        expect(String(st.canceledBy || '').toLowerCase()).toBe(sender.username.toLowerCase());
      }
      for (const tid of allCancelledIds) {
        const delS = await request(app)
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({ userId: sender.id, accountId: sender.id, username: sender.username, transactionId: tid, mode: 'ONLINE' });
        expect(delS.status).toBe(200);
      }
      const [sAfterDel, r1AfterDel, r2AfterDel] = await Promise.all([
        fetchDomainSnapshot(sender),
        fetchDomainSnapshot(receiver1),
        fetchDomainSnapshot(receiver2),
      ]);
      expect(sAfterDel.restore.walletCash).toBe(1500);
      for (const tid of allCancelledIds) {
        expect(sAfterDel.restore.deletedTransactionIds || []).toContain(tid);
        expect((sAfterDel.restore.transactions || []).some((t: any) => t.id === tid)).toBe(false);
      }
      expect((r1AfterDel.restore.transactions || []).length).toBe(4);
      expect((r2AfterDel.restore.transactions || []).length).toBe(4);

      // Verify 15s stability after single-sided sender deletion (sender absent, receivers still retain their 4 REJECTED copies)
      await verifyStability15s([
        {
          user: sender,
          expectedCash: 1500,
          absentTxIds: allCancelledIds,
          staleBackupAttempt: { updatedAt: '2020-01-01T00:00:00.000Z', walletCashOverride: 9999 },
        },
        { user: receiver1, expectedCash: 0, requiredTxIds: createdByReceiver1.map((x) => x.id), expectedTxStatuses: r1Statuses },
        { user: receiver2, expectedCash: 0, requiredTxIds: createdByReceiver2.map((x) => x.id), expectedTxStatuses: r2Statuses },
      ]);

      // Receivers now explicitly delete their mirror REJECTED copies -> 15s (6x2.5s) confirms ALL 8 stay absent on ALL 3 accounts!
      for (const x of createdByReceiver1) {
        const delR1 = await request(app)
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${receiver1.token}`)
          .send({ userId: receiver1.id, accountId: receiver1.id, username: receiver1.username, transactionId: `tx_mirror_${x.id}`, mode: 'ONLINE' });
        expect(delR1.status).toBe(200);
      }
      for (const x of createdByReceiver2) {
        const delR2 = await request(app)
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${receiver2.token}`)
          .send({ userId: receiver2.id, accountId: receiver2.id, username: receiver2.username, transactionId: `tx_mirror_${x.id}`, mode: 'ONLINE' });
        expect(delR2.status).toBe(200);
      }

      await verifyStability15s([
        {
          user: sender,
          expectedCash: 1500,
          absentTxIds: allCancelledIds,
          staleBackupAttempt: { updatedAt: '2020-01-01T00:00:00.000Z', walletCashOverride: 9999 },
        },
        {
          user: receiver1,
          expectedCash: 0,
          absentTxIds: createdByReceiver1.map((x) => x.id),
          staleBackupAttempt: { updatedAt: '2020-01-01T00:00:00.000Z', walletCashOverride: 9999 },
        },
        {
          user: receiver2,
          expectedCash: 0,
          absentTxIds: createdByReceiver2.map((x) => x.id),
          staleBackupAttempt: { updatedAt: '2020-01-01T00:00:00.000Z', walletCashOverride: 9999 },
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '2. Receiver REJECT settlement request + delete-direct + stale backup leaves confirmed parent debt intact for 15s (6x2.5s)',
    async () => {
      const lender = await registerVerifiedUser('ar_set_l', 'Settlement Lender');
      const borrower = await registerVerifiedUser('ar_set_b', 'Settlement Borrower');
      await linkMutualFriends(lender, borrower);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({ userId: lender.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ userId: borrower.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const ts = Date.now();
      const debtId = `tx_parent_debt_${ts}`;
      const settleId = `tx-settle-${ts}`;
      const nowIso = new Date().toISOString();

      await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lender.id,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          transaction: {
            id: debtId,
            contactId: `c-online-${borrower.username}`,
            contactName: `@${borrower.username}`,
            senderUsername: lender.username,
            targetUsername: borrower.username,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: nowIso,
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });

      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          responderUsername: borrower.username,
          senderUsername: lender.username,
          actionType: 'CONFIRM',
          transactionId: debtId,
          amount: 150,
          currency: 'USD',
        });

      const createSettle = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${borrower.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: borrower.id,
          senderUsername: borrower.username,
          targetUsername: lender.username,
          transaction: {
            id: settleId,
            originalTxId: debtId,
            debtTransactionId: debtId,
            subType: 'SETTLEMENT',
            contactId: `c-online-${lender.username}`,
            contactName: `@${lender.username}`,
            senderUsername: borrower.username,
            targetUsername: lender.username,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            note: 'طلب تأكيد سداد',
            date: nowIso,
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(createSettle.status).toBe(200);

      const rejectSettle = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          responderUsername: lender.username,
          senderUsername: borrower.username,
          actionType: 'REJECT',
          transactionId: settleId,
          amount: 150,
          currency: 'USD',
        });
      expect(rejectSettle.status).toBe(200);

      const delRes = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          userId: borrower.id,
          accountId: borrower.id,
          username: borrower.username,
          transactionId: settleId,
        });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      const bRestoreBefore = await fetchDomainSnapshot(borrower);
      const staleParent = (bRestoreBefore.restore.transactions || []).find(
        (t: any) => t.id === debtId || t.originalTxId === debtId
      );
      expect(staleParent).toBeDefined();

      await verifyStability15s([
        {
          user: borrower,
          expectedCash: 650,
          requiredTxIds: [debtId],
          absentTxIds: [settleId],
          expectedTxStatuses: { [debtId]: 'CONFIRMED' },
          expectedSettled: { [debtId]: false },
          expectedRemainingAmounts: { [debtId]: 150 },
          expectedCleanPendingTxIds: [debtId],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...staleParent,
                pendingSettlement: {
                  settlementTxId: settleId,
                  amount: 150,
                  currency: 'USD',
                  requestedBy: borrower.username,
                  requestedAt: nowIso,
                  status: 'PENDING',
                },
              },
              {
                id: settleId,
                originalTxId: debtId,
                subType: 'SETTLEMENT',
                senderUsername: borrower.username,
                targetUsername: lender.username,
                signedAmount: -150,
                originalAmount: 150,
                originalCurrency: 'USD',
                category: 'Loan & Repayment',
                date: nowIso,
                status: 'REJECTED',
                settled: false,
                mode: 'ONLINE',
              },
            ],
            walletCashOverride: 350,
          },
        },
        {
          user: lender,
          expectedCash: 350,
          requiredTxIds: [debtId],
          expectedTxStatuses: { [debtId]: 'CONFIRMED' },
          expectedSettled: { [debtId]: false },
          expectedRemainingAmounts: { [debtId]: 150 },
          expectedCleanPendingTxIds: [debtId],
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '3. /api/transactions/edit-pending amount increase returns updated transaction + walletCash and resists stale backup for 15s (6x2.5s)',
    async () => {
      const sender = await registerVerifiedUser('ar_ep_s', 'Edit Pending Sender');
      const receiver = await registerVerifiedUser('ar_ep_r', 'Edit Pending Receiver');
      await linkMutualFriends(sender, receiver);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, walletCash: 500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const txId = `tx_ep_${Date.now()}`;
      const originalPendingTx = {
        id: txId,
        contactId: `c-online-${receiver.username}`,
        contactName: `@${receiver.username}`,
        senderUsername: sender.username,
        targetUsername: receiver.username,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        date: new Date().toISOString(),
        settled: false,
        status: 'PENDING_APPROVAL',
        mode: 'ONLINE',
      };

      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: sender.id,
          senderUsername: sender.username,
          targetUsername: receiver.username,
          transaction: originalPendingTx,
        });
      expect(createRes.status).toBe(200);

      const editRes = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({
          senderUserId: sender.id,
          senderUsername: sender.username,
          transactionId: txId,
          newAmount: 185,
          newCurrency: 'USD',
          newNote: 'مبلغ محدث بالزيادة',
        });
      expect(editRes.status).toBe(200);
      expect(editRes.body.success).toBe(true);
      expect(editRes.body.transaction?.originalAmount).toBe(185);
      expect(editRes.body.transaction?.remainingAmount ?? editRes.body.transaction?.originalAmount).toBe(185);
      expect(editRes.body.walletCash).toBe(315);

      await verifyStability15s([
        {
          user: sender,
          expectedCash: 315,
          requiredTxIds: [txId],
          expectedOriginalAmounts: { [txId]: 185 },
          expectedRemainingAmounts: { [txId]: 185 },
          expectedTxStatuses: { [txId]: 'PENDING_APPROVAL' },
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [originalPendingTx],
            walletCashOverride: 400,
          },
        },
        {
          user: receiver,
          expectedCash: 0,
          requiredTxIds: [txId],
          expectedOriginalAmounts: { [txId]: 185 },
          expectedRemainingAmounts: { [txId]: 185 },
          expectedTxStatuses: { [txId]: 'PENDING_APPROVAL' },
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '4. /api/transactions/modify-debt amount increase (ACCEPT, REJECT, CANCEL including tx_mirror_ IDs) persists cleanly across 15s (6x2.5s)',
    async () => {
      const lender = await registerVerifiedUser('ar_mod_l', 'Mod Lender');
      const borrower = await registerVerifiedUser('ar_mod_b', 'Mod Borrower');
      await linkMutualFriends(lender, borrower);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({ userId: lender.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ userId: borrower.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const txId = `tx_mod_${Date.now()}`;
      const mirrorId = `tx_mirror_${txId}`;
      const nowIso = new Date().toISOString();

      await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lender.id,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          transaction: {
            id: txId,
            contactId: `c-online-${borrower.username}`,
            contactName: `@${borrower.username}`,
            senderUsername: lender.username,
            targetUsername: borrower.username,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: nowIso,
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });

      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          responderUsername: borrower.username,
          senderUsername: lender.username,
          actionType: 'CONFIRM',
          transactionId: txId,
          amount: 100,
          currency: 'USD',
        });

      const propAccept = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 140,
          currency: 'USD',
          reason: 'زيادة متفق عليها',
        });
      expect(propAccept.status).toBe(200);
      expect(propAccept.body.requiresApproval).toBe(true);
      expect(propAccept.body.transaction?.pendingAmountModification?.status).toBe('PENDING');

      const acceptMod = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: mirrorId,
          actorUsername: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(acceptMod.status).toBe(200);
      expect(acceptMod.body.transaction?.originalAmount).toBe(140);
      expect(acceptMod.body.transaction?.remainingAmount).toBe(140);
      expect(acceptMod.body.transaction?.pendingAmountModification).toBeUndefined();

      const propCancel = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 175,
          currency: 'USD',
          reason: 'تعديل ملغى',
        });
      expect(propCancel.status).toBe(200);

      const cancelMod = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: mirrorId,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'CANCEL',
        });
      expect(cancelMod.status).toBe(200);
      expect(cancelMod.body.transaction?.pendingAmountModification).toBeUndefined();
      expect(cancelMod.body.transaction?.originalAmount).toBe(140);

      const propReject = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 190,
          currency: 'USD',
          reason: 'زيادة مرفوضة',
        });
      expect(propReject.status).toBe(200);

      const rejectMod = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: mirrorId,
          actorUsername: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'REJECT',
        });
      expect(rejectMod.status).toBe(200);
      expect(rejectMod.body.transaction?.pendingAmountModification).toBeUndefined();

      const preL = await fetchDomainSnapshot(lender);
      const lBaseTx = (preL.restore.transactions || []).find((t: any) => t.id === txId);

      const finalSnaps = await verifyStability15s([
        {
          user: lender,
          requiredTxIds: [txId],
          expectedOriginalAmounts: { [txId]: 140 },
          expectedRemainingAmounts: { [txId]: 140 },
          expectedCleanPendingTxIds: [txId],
          expectedMinHistoryLen: { [txId]: 3 },
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseTx,
                originalAmount: 100,
                remainingAmount: 100,
                signedAmount: -100,
                pendingAmountModification: {
                  requestedAmount: 190,
                  status: 'PENDING',
                  requestedBy: lender.username,
                },
              },
            ],
          },
        },
        {
          user: borrower,
          requiredTxIds: [txId],
          expectedOriginalAmounts: { [txId]: 140 },
          expectedRemainingAmounts: { [txId]: 140 },
          expectedCleanPendingTxIds: [txId],
          expectedMinHistoryLen: { [txId]: 3 },
        },
      ]);

      const lTxFinal = (finalSnaps.get(lender.username)!.restore.transactions || []).find((t: any) => t.id === txId);
      expect((lTxFinal?.amountModificationHistory || []).map((m: any) => m.status)).toEqual([
        'ACCEPTED',
        'REJECTED',
        'REJECTED',
      ]);
      expect(lTxFinal?.amountModificationHistory?.[1]?.reason).toContain('إلغاء');
    },
    TEST_TIMEOUT_MS
  );

  test(
    '5. /api/transactions/extend-debt (REQUEST->ACCEPT, REQUEST->REJECT, REQUEST->CANCEL, DIRECT_EXTEND) resists stale revert across 15s (6x2.5s)',
    async () => {
      const lender = await registerVerifiedUser('ar_ext_l', 'Ext Lender');
      const borrower = await registerVerifiedUser('ar_ext_b', 'Ext Borrower');
      await linkMutualFriends(lender, borrower);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({ userId: lender.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ userId: borrower.id, walletCash: 1000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const txId = `tx_ext_${Date.now()}`;
      const due0 = new Date(Date.now() + 2 * 86400000).toISOString();

      const createExtRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lender.id,
          senderUsername: lender.username,
          targetUsername: borrower.username,
          transaction: {
            id: txId,
            contactId: `c-online-${borrower.username}`,
            contactName: `@${borrower.username}`,
            senderUsername: lender.username,
            targetUsername: borrower.username,
            signedAmount: -120,
            originalAmount: 120,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            dueDate: due0,
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(createExtRes.status).toBe(200);

      const confExtRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          responderUsername: borrower.username,
          senderUsername: lender.username,
          actionType: 'CONFIRM',
          transactionId: txId,
        });
      expect(confExtRes.status).toBe(200);

      const due1 = new Date(Date.now() + 5 * 86400000).toISOString();
      const req1 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: txId,
          requestedBy: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'REQUEST',
          newDueDate: due1,
          reason: 'سألغي لاحقاً',
        });
      expect(req1.status).toBe(200);
      expect(req1.body.transaction?.pendingExtension?.status).toBe('PENDING');

      const can1 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: txId,
          requestedBy: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'CANCEL',
        });
      expect(can1.status).toBe(200);
      expect(can1.body.transaction?.pendingExtension).toBeUndefined();

      const due2 = new Date(Date.now() + 6 * 86400000).toISOString();
      await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: txId,
          requestedBy: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'REQUEST',
          newDueDate: due2,
          reason: 'طلب مرفوض',
        });

      const rej2 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          requestedBy: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'REJECT',
        });
      expect(rej2.status).toBe(200);
      expect(rej2.body.transaction?.pendingExtension).toBeUndefined();

      const due3 = new Date(Date.now() + 10 * 86400000).toISOString();
      await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: txId,
          requestedBy: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'REQUEST',
          newDueDate: due3,
          reason: 'طلب مقبول',
        });

      const acc3 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          requestedBy: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'ACCEPT',
        });
      expect(acc3.status).toBe(200);
      expect(acc3.body.transaction?.pendingExtension).toBeUndefined();
      expect(acc3.body.transaction?.dueDate).toBe(due3);

      const due4 = new Date(Date.now() + 15 * 86400000).toISOString();
      const dir4 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txId,
          requestedBy: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'DIRECT_EXTEND',
          newDueDate: due4,
          reason: 'تمديد مباشر',
        });
      expect(dir4.status).toBe(200);
      expect(dir4.body.transaction?.dueDate).toBe(due4);

      const preL = await fetchDomainSnapshot(lender);
      const lBaseTx = (preL.restore.transactions || []).find((t: any) => t.id === txId);

      await verifyStability15s([
        {
          user: lender,
          requiredTxIds: [txId],
          expectedDueDates: { [txId]: due4 },
          expectedCleanPendingTxIds: [txId],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseTx,
                dueDate: due0,
                pendingExtension: { newDueDate: due1, status: 'PENDING', requestedBy: borrower.username },
              },
            ],
          },
        },
        {
          user: borrower,
          requiredTxIds: [txId],
          expectedDueDates: { [txId]: due4 },
          expectedCleanPendingTxIds: [txId],
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '6. /api/debts/netting supports non-USD (SAR) with omitted currency AND multi-currency (USD vs SAR) without reverting across 15s (6x2.5s)',
    async () => {
      const u1 = await registerVerifiedUser('ar_net1_a', 'Netting SAR A');
      const u2 = await registerVerifiedUser('ar_net1_b', 'Netting SAR B');
      await linkMutualFriends(u1, u2);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({ userId: u1.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });
      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({ userId: u2.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });

      const ts = Date.now();
      const sarAtoB = `tx_net_sar1_${ts}`;
      const sarBtoA = `tx_net_sar2_${ts}`;

      const cr1 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${u1.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: u1.id,
          senderUsername: u1.username,
          targetUsername: u2.username,
          transaction: {
            id: sarAtoB,
            contactId: `c-online-${u2.username}`,
            contactName: `@${u2.username}`,
            senderUsername: u1.username,
            targetUsername: u2.username,
            signedAmount: -300,
            originalAmount: 300,
            originalCurrency: 'SAR',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(cr1.status).toBe(200);
      const cf1 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({
          responderUsername: u2.username,
          senderUsername: u1.username,
          actionType: 'CONFIRM',
          transactionId: sarAtoB,
        });
      expect(cf1.status).toBe(200);

      const cr2 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${u2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: u2.id,
          senderUsername: u2.username,
          targetUsername: u1.username,
          transaction: {
            id: sarBtoA,
            contactId: `c-online-${u1.username}`,
            contactName: `@${u1.username}`,
            senderUsername: u2.username,
            targetUsername: u1.username,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'SAR',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(cr2.status).toBe(200);
      const cf2 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          responderUsername: u1.username,
          senderUsername: u2.username,
          actionType: 'CONFIRM',
          transactionId: sarBtoA,
        });
      expect(cf2.status).toBe(200);

      const netSarRes = await request(app)
        .post('/api/debts/netting')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          userA: u1.username,
          userB: u2.username,
          mode: 'ONLINE',
        });
      expect(netSarRes.status).toBe(200);
      expect(netSarRes.body.success).toBe(true);
      expect(netSarRes.body.isNetting).toBe(true);
      expect(netSarRes.body.currency).toBe('SAR');
      expect(netSarRes.body.offsetAmount).toBe(200);
      expect(netSarRes.body.nettingRecord?.isNetting).toBe(true);
      expect(Array.isArray(netSarRes.body.updatedTransactions)).toBe(true);
      expect(netSarRes.body.updatedTransactions.length).toBeGreaterThanOrEqual(2);

      // Part B: Multi-currency mutual debts (100 USD vs 187.5 SAR -> ~50 USD offset)
      const m1 = await registerVerifiedUser('ar_net2_a', 'Netting Multi A');
      const m2 = await registerVerifiedUser('ar_net2_b', 'Netting Multi B');
      await linkMutualFriends(m1, m2);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${m1.token}`)
        .send({ userId: m1.id, walletCash: 2000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${m2.token}`)
        .send({ userId: m2.id, walletCash: 2000, currency: 'SAR', walletCurrency: 'SAR', mode: 'ONLINE' });

      const usdDebt = `tx_net_musd_${ts}`;
      const sarDebt = `tx_net_msar_${ts}`;

      const mcr1 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${m1.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: m1.id,
          senderUsername: m1.username,
          targetUsername: m2.username,
          transaction: {
            id: usdDebt,
            contactId: `c-online-${m2.username}`,
            contactName: `@${m2.username}`,
            senderUsername: m1.username,
            targetUsername: m2.username,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(mcr1.status).toBe(200);
      const mcf1 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${m2.token}`)
        .send({
          responderUsername: m2.username,
          senderUsername: m1.username,
          actionType: 'CONFIRM',
          transactionId: usdDebt,
        });
      expect(mcf1.status).toBe(200);

      const mcr2 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${m2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: m2.id,
          senderUsername: m2.username,
          targetUsername: m1.username,
          transaction: {
            id: sarDebt,
            contactId: `c-online-${m1.username}`,
            contactName: `@${m1.username}`,
            senderUsername: m2.username,
            targetUsername: m1.username,
            signedAmount: -187.5,
            originalAmount: 187.5,
            originalCurrency: 'SAR',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
          },
        });
      expect(mcr2.status).toBe(200);
      const mcf2 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${m1.token}`)
        .send({
          responderUsername: m1.username,
          senderUsername: m2.username,
          actionType: 'CONFIRM',
          transactionId: sarDebt,
        });
      expect(mcf2.status).toBe(200);

      const multiNetRes = await request(app)
        .post('/api/debts/netting')
        .set('Authorization', `Bearer ${m1.token}`)
        .send({
          userA: m1.username,
          userB: m2.username,
          currency: 'MULTI',
          mode: 'ONLINE',
        });
      expect(multiNetRes.status).toBe(200);
      expect(multiNetRes.body.success).toBe(true);
      expect(multiNetRes.body.isNetting).toBe(true);
      expect(multiNetRes.body.offsetAmount).toBe(50);

      const [u1Pre, m1Pre] = await Promise.all([fetchDomainSnapshot(u1), fetchDomainSnapshot(m1)]);

      // Concurrent 15s (6x2.5s) verification across ALL 4 netting users (u1, u2, m1, m2) with stale un-settle backups
      await verifyStability15s([
        {
          user: u1,
          requiredTxIds: [sarAtoB, sarBtoA],
          expectedRemainingAmounts: { [sarAtoB]: 100, [sarBtoA]: 0 },
          expectedSettled: { [sarAtoB]: false, [sarBtoA]: true },
          expectedCleanPendingTxIds: [sarAtoB, sarBtoA],
          expectedHasNettingTx: true,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: (u1Pre.restore.transactions || []).map((t: any) => ({
              ...t,
              settled: false,
              remainingAmount: t.originalAmount,
            })),
          },
        },
        {
          user: u2,
          requiredTxIds: [sarAtoB, sarBtoA],
          expectedRemainingAmounts: { [sarAtoB]: 100, [sarBtoA]: 0 },
          expectedSettled: { [sarAtoB]: false, [sarBtoA]: true },
          expectedCleanPendingTxIds: [sarAtoB, sarBtoA],
          expectedHasNettingTx: true,
        },
        {
          user: m1,
          requiredTxIds: [usdDebt, sarDebt],
          expectedRemainingAmounts: { [usdDebt]: 50, [sarDebt]: 0 },
          expectedSettled: { [usdDebt]: false, [sarDebt]: true },
          expectedCleanPendingTxIds: [usdDebt, sarDebt],
          expectedHasNettingTx: true,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: (m1Pre.restore.transactions || []).map((t: any) => ({
              ...t,
              settled: false,
              remainingAmount: t.originalAmount,
            })),
          },
        },
        {
          user: m2,
          requiredTxIds: [usdDebt, sarDebt],
          expectedRemainingAmounts: { [usdDebt]: 50, [sarDebt]: 0 },
          expectedSettled: { [usdDebt]: false, [sarDebt]: true },
          expectedCleanPendingTxIds: [usdDebt, sarDebt],
          expectedHasNettingTx: true,
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );
});
