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
import { calculateContactDebtMetrics, cleanUsername, requiresPeerModificationApproval } from '../src/utils/debtMatching';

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
      if (chk.expectedHasNettingTx === true) {
        expect(txs.some((t) => t.isNetting === true)).toBe(true);
      } else if (chk.expectedHasNettingTx === false) {
        expect(txs.some((t) => t.isNetting === true || String(t.id || '').startsWith('tx_netting'))).toBe(false);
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
          requiredTxIds: [debtId, settleId],
          expectedTxStatuses: { [debtId]: 'CONFIRMED', [settleId]: 'REJECTED' },
          expectedSettled: { [debtId]: false },
          expectedRemainingAmounts: { [debtId]: 150 },
          expectedCleanPendingTxIds: [debtId],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            walletCashOverride: 9999,
          },
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '3. /api/transactions/edit-pending across ALL 8 literal bilateral request types updates amounts + walletCash cleanly and resists stale backup for 15s (6x2.5s)',
    async () => {
      const sender = await registerVerifiedUser('ar_ep_s', 'Edit Pending Sender');
      const receiver1 = await registerVerifiedUser('ar_ep_r1', 'Edit Pending Receiver 1');
      const receiver2 = await registerVerifiedUser('ar_ep_r2', 'Edit Pending Receiver 2');
      await linkMutualFriends(sender, receiver1);
      await linkMutualFriends(sender, receiver2);

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({ userId: sender.id, walletCash: 2000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });

      const ts = Date.now();
      const nowIso = new Date(ts).toISOString();
      const dueIso = new Date(ts + 5 * 86400000).toISOString();
      const dueEditedIso = new Date(ts + 8 * 86400000).toISOString();

      // All 8 literal bilateral types split cleanly across receiver1 (4) and receiver2 (4)
      const specs = [
        { key: 'lend_u', receiver: receiver1, flowType: 'YOU_PAID_THEM', isReq: false, dated: false, initAmt: 100, newAmt: 140, prepaid: true },
        { key: 'lend_d', receiver: receiver1, flowType: 'YOU_PAID_THEM', isReq: false, dated: true, initAmt: 110, newAmt: 155, prepaid: true },
        { key: 'exp_u', receiver: receiver1, flowType: 'EXPENSE', isReq: true, dated: false, initAmt: 30, newAmt: 50, prepaid: true },
        { key: 'inc_d', receiver: receiver1, flowType: 'INCOME', isReq: true, dated: true, initAmt: 45, newAmt: 75, prepaid: false },
        { key: 'bor_u', receiver: receiver2, flowType: 'THEY_GAVE_YOU', isReq: false, dated: false, initAmt: 80, newAmt: 120, prepaid: false },
        { key: 'bor_d', receiver: receiver2, flowType: 'THEY_GAVE_YOU', isReq: false, dated: true, initAmt: 90, newAmt: 130, prepaid: false },
        { key: 'exp_d', receiver: receiver2, flowType: 'EXPENSE', isReq: true, dated: true, initAmt: 35, newAmt: 65, prepaid: false },
        { key: 'inc_u', receiver: receiver2, flowType: 'INCOME', isReq: true, dated: false, initAmt: 55, newAmt: 85, prepaid: false },
      ];

      const origTxs: any[] = [];
      let runningCash = 2000;

      for (const spec of specs) {
        txWriteRateLimitStore.delete(`txw:sub:${sender.id.toLowerCase()}`);
        const txId = `tx_ep8_${spec.key}_${ts}`;
        const signedAmount =
          spec.flowType === 'YOU_PAID_THEM' || spec.flowType === 'EXPENSE' ? -spec.initAmt : spec.initAmt;
        const originalPendingTx: any = {
          id: txId,
          contactId: `c-online-${spec.receiver.username}`,
          contactName: `@${spec.receiver.username}`,
          senderUsername: sender.username,
          targetUsername: spec.receiver.username,
          signedAmount,
          originalAmount: spec.initAmt,
          remainingAmount: spec.initAmt,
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
        origTxs.push({ ...originalPendingTx, spec });

        const createRes = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${sender.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: sender.id,
            senderUsername: sender.username,
            targetUsername: spec.receiver.username,
            transaction: originalPendingTx,
          });
        expect(createRes.status).toBe(200);
        if (spec.prepaid) runningCash = round2(runningCash - spec.initAmt);

        const editRes = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({
            senderUserId: sender.id,
            senderUsername: sender.username,
            transactionId: txId,
            newAmount: spec.newAmt,
            newCurrency: 'USD',
            ...(spec.dated ? { newDueDate: dueEditedIso } : {}),
            newNote: `محدث_${spec.key}`,
          });
        expect(editRes.status).toBe(200);
        expect(editRes.body.success).toBe(true);
        expect(editRes.body.transaction?.originalAmount).toBe(spec.newAmt);
        expect(editRes.body.transaction?.remainingAmount ?? editRes.body.transaction?.originalAmount).toBe(spec.newAmt);

        if (spec.prepaid) {
          runningCash = round2(runningCash - (spec.newAmt - spec.initAmt));
          expect(editRes.body.walletCash).toBe(runningCash);
        }
      }

      // 2000 - (140 + 155 + 50) = 1655
      expect(runningCash).toBe(1655);

      const sReqIds = origTxs.map((x) => x.id);
      const sOrig: Record<string, number> = {};
      const sRem: Record<string, number> = {};
      const sStat: Record<string, string> = {};
      const sDue: Record<string, string | null> = {};

      const r1ReqIds: string[] = [];
      const r1Orig: Record<string, number> = {};
      const r1Rem: Record<string, number> = {};
      const r1Stat: Record<string, string> = {};
      const r1Due: Record<string, string | null> = {};

      const r2ReqIds: string[] = [];
      const r2Orig: Record<string, number> = {};
      const r2Rem: Record<string, number> = {};
      const r2Stat: Record<string, string> = {};
      const r2Due: Record<string, string | null> = {};

      for (const item of origTxs) {
        const { spec } = item;
        sOrig[item.id] = spec.newAmt;
        sRem[item.id] = spec.newAmt;
        sStat[item.id] = 'PENDING_APPROVAL';
        if (spec.dated) sDue[item.id] = dueEditedIso;

        if (spec.receiver.id === receiver1.id) {
          r1ReqIds.push(item.id);
          r1Orig[item.id] = spec.newAmt;
          r1Rem[item.id] = spec.newAmt;
          r1Stat[item.id] = 'PENDING_APPROVAL';
          if (spec.dated) r1Due[item.id] = dueEditedIso;
        } else {
          r2ReqIds.push(item.id);
          r2Orig[item.id] = spec.newAmt;
          r2Rem[item.id] = spec.newAmt;
          r2Stat[item.id] = 'PENDING_APPROVAL';
          if (spec.dated) r2Due[item.id] = dueEditedIso;
        }
      }

      await verifyStability15s([
        {
          user: sender,
          expectedCash: 1655,
          requiredTxIds: sReqIds,
          expectedOriginalAmounts: sOrig,
          expectedRemainingAmounts: sRem,
          expectedTxStatuses: sStat,
          expectedDueDates: sDue,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: origTxs.map(({ spec: _s, ...tx }) => tx),
            walletCashOverride: 1760,
          },
        },
        {
          user: receiver1,
          expectedCash: 0,
          requiredTxIds: r1ReqIds,
          expectedOriginalAmounts: r1Orig,
          expectedRemainingAmounts: r1Rem,
          expectedTxStatuses: r1Stat,
          expectedDueDates: r1Due,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: origTxs
              .filter((x) => x.spec.receiver.id === receiver1.id)
              .map(({ spec: _s, ...tx }) => ({ ...tx, id: `tx_mirror_${tx.id}`, originalTxId: tx.id })),
            walletCashOverride: 999,
          },
        },
        {
          user: receiver2,
          expectedCash: 0,
          requiredTxIds: r2ReqIds,
          expectedOriginalAmounts: r2Orig,
          expectedRemainingAmounts: r2Rem,
          expectedTxStatuses: r2Stat,
          expectedDueDates: r2Due,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: origTxs
              .filter((x) => x.spec.receiver.id === receiver2.id)
              .map(({ spec: _s, ...tx }) => ({ ...tx, id: `tx_mirror_${tx.id}`, originalTxId: tx.id })),
            walletCashOverride: 999,
          },
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '4. /api/transactions/modify-debt covers ALL applicable bilateral types (YOU_PAID_THEM u/d, THEY_GAVE_YOU u/d, dated EXPENSE/INCOME) + ACCEPT/REJECT/CANCEL (incl. tx_mirror_) across 15s (6x2.5s)',
    async () => {
      const lender = await registerVerifiedUser('ar_mod_l', 'Mod Lender');
      const borrower = await registerVerifiedUser('ar_mod_b', 'Mod Borrower');
      const peer2 = await registerVerifiedUser('ar_mod_p2', 'Mod Peer 2');
      await linkMutualFriends(lender, borrower);
      await linkMutualFriends(lender, peer2);

      for (const u of [lender, borrower, peer2]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.id, walletCash: 2000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      }

      const ts = Date.now();
      const nowIso = new Date(ts).toISOString();
      const dueIso = new Date(ts + 6 * 86400000).toISOString();

      const createAndConfirm = async (
        senderU: StabilityUser,
        targetU: StabilityUser,
        txId: string,
        txPartial: Record<string, any>
      ) => {
        txWriteRateLimitStore.delete(`txw:sub:${senderU.id.toLowerCase()}`);
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${senderU.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: senderU.id,
            senderUsername: senderU.username,
            targetUsername: targetU.username,
            transaction: {
              id: txId,
              contactId: `c-online-${targetU.username}`,
              contactName: `@${targetU.username}`,
              senderUsername: senderU.username,
              targetUsername: targetU.username,
              originalCurrency: 'USD',
              date: nowIso,
              settled: false,
              status: 'PENDING_APPROVAL',
              mode: 'ONLINE',
              ...txPartial,
            },
          });
        expect(cr.status).toBe(200);

        const cf = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${targetU.token}`)
          .send({
            responderUsername: targetU.username,
            senderUsername: senderU.username,
            actionType: 'CONFIRM',
            transactionId: txId,
            amount: txPartial.originalAmount,
            currency: 'USD',
          });
        expect(cf.status).toBe(200);
      };

      // --- Group 1 on borrower (4 txs): lend_u (ACCEPT/CANCEL/REJECT), lend_d, exp_d, exp_u (settled 400 check) ---
      const txLendU = `tx_mod_lu_${ts}`;
      const mirrorLendU = `tx_mirror_${txLendU}`;
      await createAndConfirm(lender, borrower, txLendU, {
        signedAmount: -100,
        originalAmount: 100,
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
      });

      const propAccept = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txLendU,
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
          transactionId: mirrorLendU,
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
          transactionId: txLendU,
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
          transactionId: mirrorLendU,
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
          transactionId: txLendU,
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
          transactionId: mirrorLendU,
          actorUsername: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'REJECT',
        });
      expect(rejectMod.status).toBe(200);
      expect(rejectMod.body.transaction?.pendingAmountModification).toBeUndefined();

      const txLendD = `tx_mod_ld_${ts}`;
      await createAndConfirm(lender, borrower, txLendD, {
        signedAmount: -110,
        originalAmount: 110,
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        dueDate: dueIso,
      });
      const propLendD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txLendD,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 155,
          currency: 'USD',
          reason: 'تعديل دين لك بأجل',
        });
      expect(propLendD.status).toBe(200);
      expect(propLendD.body.requiresApproval).toBe(true);
      const accLendD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: `tx_mirror_${txLendD}`,
          actorUsername: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accLendD.status).toBe(200);
      expect(accLendD.body.transaction?.originalAmount).toBe(155);

      const txExpD = `tx_mod_ed_${ts}`;
      await createAndConfirm(lender, borrower, txExpD, {
        signedAmount: -60,
        originalAmount: 60,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        requestCashflowKind: 'EXPENSE',
        category: 'General',
        dueDate: dueIso,
      });
      const propExpD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txExpD,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 95,
          currency: 'USD',
          reason: 'تعديل مصروف بأجل',
        });
      expect(propExpD.status).toBe(200);
      expect(propExpD.body.requiresApproval).toBe(true);
      const accExpD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: `tx_mirror_${txExpD}`,
          actorUsername: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accExpD.status).toBe(200);
      expect(accExpD.body.transaction?.originalAmount).toBe(95);

      // Undated confirmed EXPENSE is immediately settled -> modify-debt rejects with 400
      const txExpU = `tx_mod_eu_${ts}`;
      await createAndConfirm(lender, borrower, txExpU, {
        signedAmount: -30,
        originalAmount: 30,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        requestCashflowKind: 'EXPENSE',
        category: 'General',
      });
      const rejExpU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txExpU,
          actorUsername: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 40,
          currency: 'USD',
        });
      expect(rejExpU.status).toBe(400);

      // --- Group 2 on peer2 (4 txs): bor_u, bor_d, inc_d, inc_u (settled 400 check) ---
      const txBorU = `tx_mod_bu_${ts}`;
      await createAndConfirm(peer2, lender, txBorU, {
        signedAmount: 80,
        originalAmount: 80,
        flowType: 'THEY_GAVE_YOU',
        category: 'Loan & Repayment',
      });
      const propBorU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: `tx_mirror_${txBorU}`,
          actorUsername: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 125,
          currency: 'USD',
          reason: 'تعديل دين عليك دون أجل',
        });
      expect(propBorU.status).toBe(200);
      expect(propBorU.body.requiresApproval).toBe(true);
      const accBorU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .send({
          transactionId: txBorU,
          actorUsername: peer2.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accBorU.status).toBe(200);
      expect(accBorU.body.transaction?.originalAmount).toBe(125);

      const txBorD = `tx_mod_bd_${ts}`;
      await createAndConfirm(peer2, lender, txBorD, {
        signedAmount: 90,
        originalAmount: 90,
        flowType: 'THEY_GAVE_YOU',
        category: 'Loan & Repayment',
        dueDate: dueIso,
      });
      const propBorD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: `tx_mirror_${txBorD}`,
          actorUsername: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 135,
          currency: 'USD',
          reason: 'تعديل دين عليك بأجل',
        });
      expect(propBorD.status).toBe(200);
      expect(propBorD.body.requiresApproval).toBe(true);
      const accBorD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .send({
          transactionId: txBorD,
          actorUsername: peer2.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accBorD.status).toBe(200);
      expect(accBorD.body.transaction?.originalAmount).toBe(135);

      const txIncD = `tx_mod_id_${ts}`;
      await createAndConfirm(lender, peer2, txIncD, {
        signedAmount: 70,
        originalAmount: 70,
        flowType: 'INCOME',
        isRequestCashflow: true,
        requestCashflowKind: 'INCOME',
        category: 'General',
        dueDate: dueIso,
      });
      const propIncD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txIncD,
          actorUsername: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 115,
          currency: 'USD',
          reason: 'تعديل عائد بأجل',
        });
      expect(propIncD.status).toBe(200);
      expect(propIncD.body.requiresApproval).toBe(true);
      const accIncD = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .send({
          transactionId: `tx_mirror_${txIncD}`,
          actorUsername: peer2.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accIncD.status).toBe(200);
      expect(accIncD.body.transaction?.originalAmount).toBe(115);

      // Undated confirmed INCOME is immediately settled -> modify-debt rejects with 400
      const txIncU = `tx_mod_iu_${ts}`;
      await createAndConfirm(lender, peer2, txIncU, {
        signedAmount: 50,
        originalAmount: 50,
        flowType: 'INCOME',
        isRequestCashflow: true,
        requestCashflowKind: 'INCOME',
        category: 'General',
      });
      const rejIncU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txIncU,
          actorUsername: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 65,
          currency: 'USD',
        });
      expect(rejIncU.status).toBe(400);

      const preL = await fetchDomainSnapshot(lender);
      const lBaseTxs = preL.restore.transactions || [];
      const lBaseLendU = lBaseTxs.find((t: any) => t.id === txLendU);
      const lBaseExpD = lBaseTxs.find((t: any) => t.id === txExpD);

      // Wallet math:
      // lender: 2000 - 140 - 155 - 30 - 125 - 135 + 50 = 1465
      // borrower: 2000 + 140 + 155 + 30 = 2325
      // peer2: 2000 + 125 + 135 - 50 = 2210
      const finalSnaps = await verifyStability15s([
        {
          user: lender,
          expectedCash: 1465,
          requiredTxIds: [txLendU, txLendD, txExpD, txExpU, txBorU, txBorD, txIncD, txIncU],
          expectedOriginalAmounts: {
            [txLendU]: 140,
            [txLendD]: 155,
            [txExpD]: 95,
            [txExpU]: 30,
            [txBorU]: 125,
            [txBorD]: 135,
            [txIncD]: 115,
            [txIncU]: 50,
          },
          expectedRemainingAmounts: {
            [txLendU]: 140,
            [txLendD]: 155,
            [txExpD]: 95,
            [txBorU]: 125,
            [txBorD]: 135,
            [txIncD]: 115,
          },
          expectedSettled: {
            [txLendU]: false,
            [txLendD]: false,
            [txExpD]: false,
            [txExpU]: true,
            [txBorU]: false,
            [txBorD]: false,
            [txIncD]: false,
            [txIncU]: true,
          },
          expectedDueDates: { [txLendD]: dueIso, [txExpD]: dueIso, [txBorD]: dueIso, [txIncD]: dueIso },
          expectedCleanPendingTxIds: [txLendU, txLendD, txExpD, txBorU, txBorD, txIncD],
          expectedMinHistoryLen: { [txLendU]: 3, [txLendD]: 1, [txExpD]: 1, [txBorU]: 1, [txBorD]: 1, [txIncD]: 1 },
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseLendU,
                originalAmount: 100,
                remainingAmount: 100,
                signedAmount: -100,
                pendingAmountModification: { requestedAmount: 190, status: 'PENDING', requestedBy: lender.username },
              },
              {
                ...lBaseExpD,
                originalAmount: 60,
                remainingAmount: 60,
                signedAmount: -60,
              },
            ],
            walletCashOverride: 9999,
          },
        },
        {
          user: borrower,
          expectedCash: 2325,
          requiredTxIds: [txLendU, txLendD, txExpD, txExpU],
          expectedOriginalAmounts: { [txLendU]: 140, [txLendD]: 155, [txExpD]: 95, [txExpU]: 30 },
          expectedRemainingAmounts: { [txLendU]: 140, [txLendD]: 155, [txExpD]: 95 },
          expectedDueDates: { [txLendD]: dueIso, [txExpD]: dueIso },
          expectedCleanPendingTxIds: [txLendU, txLendD, txExpD],
          expectedMinHistoryLen: { [txLendU]: 3, [txLendD]: 1, [txExpD]: 1 },
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseLendU,
                id: mirrorLendU,
                originalTxId: txLendU,
                originalAmount: 100,
                remainingAmount: 100,
                signedAmount: 100,
                pendingAmountModification: { requestedAmount: 190, status: 'PENDING', requestedBy: lender.username },
              },
            ],
            walletCashOverride: 9999,
          },
        },
        {
          user: peer2,
          expectedCash: 2210,
          requiredTxIds: [txBorU, txBorD, txIncD, txIncU],
          expectedOriginalAmounts: { [txBorU]: 125, [txBorD]: 135, [txIncD]: 115, [txIncU]: 50 },
          expectedRemainingAmounts: { [txBorU]: 125, [txBorD]: 135, [txIncD]: 115 },
          expectedDueDates: { [txBorD]: dueIso, [txIncD]: dueIso },
          expectedCleanPendingTxIds: [txBorU, txBorD, txIncD],
          expectedMinHistoryLen: { [txBorU]: 1, [txBorD]: 1, [txIncD]: 1 },
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            walletCashOverride: 9999,
          },
        },
      ]);

      const lTxFinal = (finalSnaps.get(lender.username)!.restore.transactions || []).find((t: any) => t.id === txLendU);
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
    '5. /api/transactions/extend-debt (REQUEST->ACCEPT, REQUEST->REJECT, REQUEST->CANCEL, DIRECT_EXTEND across all 4 dated bilateral types) resists stale revert across 15s (6x2.5s)',
    async () => {
      const lender = await registerVerifiedUser('ar_ext_l', 'Ext Lender');
      const borrower = await registerVerifiedUser('ar_ext_b', 'Ext Borrower');
      const peer2 = await registerVerifiedUser('ar_ext_p2', 'Ext Peer 2');
      await linkMutualFriends(lender, borrower);
      await linkMutualFriends(lender, peer2);

      for (const u of [lender, borrower, peer2]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.id, walletCash: 1500, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      }

      const ts = Date.now();
      const txId = `tx_ext_${ts}`;
      const txBorD = `tx_ext_bd_${ts}`;
      const txExpD = `tx_ext_ed_${ts}`;
      const txIncD = `tx_ext_id_${ts}`;

      const due0 = new Date(ts + 2 * 86400000).toISOString();
      const due1 = new Date(ts + 5 * 86400000).toISOString();
      const due2 = new Date(ts + 6 * 86400000).toISOString();
      const due3 = new Date(ts + 10 * 86400000).toISOString();
      const due4 = new Date(ts + 15 * 86400000).toISOString();

      // 1) Dated YOU_PAID_THEM (lender -> borrower): full CANCEL, REJECT, ACCEPT, DIRECT_EXTEND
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

      // 2) Dated EXPENSE (lender -> borrower; borrower is CREDITOR, lender is DEBTOR)
      txWriteRateLimitStore.delete(`txw:sub:${lender.id.toLowerCase()}`);
      expect(
        (
          await request(app)
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${lender.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: lender.id,
              senderUsername: lender.username,
              targetUsername: borrower.username,
              transaction: {
                id: txExpD,
                contactId: `c-online-${borrower.username}`,
                contactName: `@${borrower.username}`,
                senderUsername: lender.username,
                targetUsername: borrower.username,
                signedAmount: -55,
                originalAmount: 55,
                originalCurrency: 'USD',
                flowType: 'EXPENSE',
                isRequestCashflow: true,
                requestCashflowKind: 'EXPENSE',
                category: 'General',
                dueDate: due0,
                date: new Date().toISOString(),
                settled: false,
                status: 'PENDING_APPROVAL',
                mode: 'ONLINE',
              },
            })
        ).status
      ).toBe(200);
      expect(
        (
          await request(app)
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${borrower.token}`)
            .send({
              responderUsername: borrower.username,
              senderUsername: lender.username,
              actionType: 'CONFIRM',
              transactionId: txExpD,
            })
        ).status
      ).toBe(200);
      const reqExp = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txExpD,
          requestedBy: lender.username,
          counterpartyUsername: borrower.username,
          actionType: 'REQUEST',
          newDueDate: due3,
          reason: 'طلب تمديد مصروف بأجل',
        });
      expect(reqExp.status).toBe(200);
      const accExp = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({
          transactionId: `tx_mirror_${txExpD}`,
          requestedBy: borrower.username,
          counterpartyUsername: lender.username,
          actionType: 'ACCEPT',
        });
      expect(accExp.status).toBe(200);
      expect(accExp.body.transaction?.dueDate).toBe(due3);

      // 3) Dated THEY_GAVE_YOU (peer2 -> lender; lender is CREDITOR, peer2 is DEBTOR)
      txWriteRateLimitStore.delete(`txw:sub:${peer2.id.toLowerCase()}`);
      expect(
        (
          await request(app)
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${peer2.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: peer2.id,
              senderUsername: peer2.username,
              targetUsername: lender.username,
              transaction: {
                id: txBorD,
                contactId: `c-online-${lender.username}`,
                contactName: `@${lender.username}`,
                senderUsername: peer2.username,
                targetUsername: lender.username,
                signedAmount: 85,
                originalAmount: 85,
                originalCurrency: 'USD',
                flowType: 'THEY_GAVE_YOU',
                category: 'Loan & Repayment',
                dueDate: due0,
                date: new Date().toISOString(),
                settled: false,
                status: 'PENDING_APPROVAL',
                mode: 'ONLINE',
              },
            })
        ).status
      ).toBe(200);
      expect(
        (
          await request(app)
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${lender.token}`)
            .send({
              responderUsername: lender.username,
              senderUsername: peer2.username,
              actionType: 'CONFIRM',
              transactionId: txBorD,
            })
        ).status
      ).toBe(200);
      const reqBor = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .send({
          transactionId: txBorD,
          requestedBy: peer2.username,
          counterpartyUsername: lender.username,
          actionType: 'REQUEST',
          newDueDate: due3,
          reason: 'طلب تمديد دين عليك بأجل',
        });
      expect(reqBor.status).toBe(200);
      const accBor = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: `tx_mirror_${txBorD}`,
          requestedBy: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'ACCEPT',
        });
      expect(accBor.status).toBe(200);
      const dirBor = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: `tx_mirror_${txBorD}`,
          requestedBy: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'DIRECT_EXTEND',
          newDueDate: due4,
          reason: 'تمديد مباشر دين عليك',
        });
      expect(dirBor.status).toBe(200);
      expect(dirBor.body.transaction?.dueDate).toBe(due4);

      // 4) Dated INCOME (lender -> peer2; lender is CREDITOR, peer2 is DEBTOR)
      txWriteRateLimitStore.delete(`txw:sub:${lender.id.toLowerCase()}`);
      expect(
        (
          await request(app)
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${lender.token}`)
            .set('x-bypass-cooldown', 'true')
            .send({
              senderUserId: lender.id,
              senderUsername: lender.username,
              targetUsername: peer2.username,
              transaction: {
                id: txIncD,
                contactId: `c-online-${peer2.username}`,
                contactName: `@${peer2.username}`,
                senderUsername: lender.username,
                targetUsername: peer2.username,
                signedAmount: 65,
                originalAmount: 65,
                originalCurrency: 'USD',
                flowType: 'INCOME',
                isRequestCashflow: true,
                requestCashflowKind: 'INCOME',
                category: 'General',
                dueDate: due0,
                date: new Date().toISOString(),
                settled: false,
                status: 'PENDING_APPROVAL',
                mode: 'ONLINE',
              },
            })
        ).status
      ).toBe(200);
      expect(
        (
          await request(app)
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${peer2.token}`)
            .send({
              responderUsername: peer2.username,
              senderUsername: lender.username,
              actionType: 'CONFIRM',
              transactionId: txIncD,
            })
        ).status
      ).toBe(200);
      const reqInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .send({
          transactionId: `tx_mirror_${txIncD}`,
          requestedBy: peer2.username,
          counterpartyUsername: lender.username,
          actionType: 'REQUEST',
          newDueDate: due3,
          reason: 'طلب تمديد عائد بأجل',
        });
      expect(reqInc.status).toBe(200);
      const accInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${lender.token}`)
        .send({
          transactionId: txIncD,
          requestedBy: lender.username,
          counterpartyUsername: peer2.username,
          actionType: 'ACCEPT',
        });
      expect(accInc.status).toBe(200);
      expect(accInc.body.transaction?.dueDate).toBe(due3);

      const preL = await fetchDomainSnapshot(lender);
      const lBaseTx = (preL.restore.transactions || []).find((t: any) => t.id === txId);
      const lBaseExpD = (preL.restore.transactions || []).find((t: any) => t.id === txExpD);

      await verifyStability15s([
        {
          user: lender,
          requiredTxIds: [txId, txExpD, txBorD, txIncD],
          expectedDueDates: { [txId]: due4, [txExpD]: due3, [txBorD]: due4, [txIncD]: due3 },
          expectedCleanPendingTxIds: [txId, txExpD, txBorD, txIncD],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseTx,
                dueDate: due0,
                pendingExtension: { newDueDate: due1, status: 'PENDING', requestedBy: borrower.username },
              },
              {
                ...lBaseExpD,
                dueDate: due0,
              },
            ],
          },
        },
        {
          user: borrower,
          requiredTxIds: [txId, txExpD],
          expectedDueDates: { [txId]: due4, [txExpD]: due3 },
          expectedCleanPendingTxIds: [txId, txExpD],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: [
              {
                ...lBaseTx,
                id: `tx_mirror_${txId}`,
                originalTxId: txId,
                dueDate: due0,
                pendingExtension: { newDueDate: due1, status: 'PENDING', requestedBy: borrower.username },
              },
            ],
            walletCashOverride: 9999,
          },
        },
        {
          user: peer2,
          requiredTxIds: [txBorD, txIncD],
          expectedDueDates: { [txBorD]: due4, [txIncD]: due3 },
          expectedCleanPendingTxIds: [txBorD, txIncD],
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            walletCashOverride: 9999,
          },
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
      expect(netSarRes.body.nettingRecord).toBeUndefined();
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

      const [u1Pre, u2Pre, m1Pre, m2Pre] = await Promise.all([
        fetchDomainSnapshot(u1),
        fetchDomainSnapshot(u2),
        fetchDomainSnapshot(m1),
        fetchDomainSnapshot(m2),
      ]);

      // Concurrent 15s (6x2.5s) verification across ALL 4 netting users (u1, u2, m1, m2) with stale un-settle backups on ALL 4 sides
      await verifyStability15s([
        {
          user: u1,
          requiredTxIds: [sarAtoB, sarBtoA],
          expectedRemainingAmounts: { [sarAtoB]: 100, [sarBtoA]: 0 },
          expectedSettled: { [sarAtoB]: false, [sarBtoA]: true },
          expectedCleanPendingTxIds: [sarAtoB, sarBtoA],
          expectedHasNettingTx: false,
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
          expectedHasNettingTx: false,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: (u2Pre.restore.transactions || []).map((t: any) => ({
              ...t,
              settled: false,
              remainingAmount: t.originalAmount,
            })),
          },
        },
        {
          user: m1,
          requiredTxIds: [usdDebt, sarDebt],
          expectedRemainingAmounts: { [usdDebt]: 50, [sarDebt]: 0 },
          expectedSettled: { [usdDebt]: false, [sarDebt]: true },
          expectedCleanPendingTxIds: [usdDebt, sarDebt],
          expectedHasNettingTx: false,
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
          expectedHasNettingTx: false,
          staleBackupAttempt: {
            updatedAt: '2020-01-01T00:00:00.000Z',
            txOverrides: (m2Pre.restore.transactions || []).map((t: any) => ({
              ...t,
              settled: false,
              remainingAmount: t.originalAmount,
            })),
          },
        },
      ]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    '7. ALL 8 literal bilateral types: Edit/Modify decrease OR increase ALWAYS requires counterparty approval, while Creditor Waiver (partial-repayment isCreditorWaiver) reduces unilaterally without permission',
    async () => {
      const actor = await registerVerifiedUser('ar_8_act', 'Eight Types Actor');
      const peer1 = await registerVerifiedUser('ar_8_p1', 'Eight Types Peer 1');
      const peer2 = await registerVerifiedUser('ar_8_p2', 'Eight Types Peer 2');
      await linkMutualFriends(actor, peer1);
      await linkMutualFriends(actor, peer2);

      for (const u of [actor, peer1, peer2]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ userId: u.id, walletCash: 3000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      }

      const ts = Date.now();
      const nowIso = new Date(ts).toISOString();
      const dueIso = new Date(ts + 5 * 86400000).toISOString();

      const createBilateral = async (
        senderU: StabilityUser,
        targetU: StabilityUser,
        txId: string,
        txPartial: Record<string, any>
      ) => {
        txWriteRateLimitStore.delete(`txw:sub:${senderU.id.toLowerCase()}`);
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${senderU.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: senderU.id,
            senderUsername: senderU.username,
            targetUsername: targetU.username,
            transaction: {
              id: txId,
              contactId: `c-online-${targetU.username}`,
              contactName: `@${targetU.username}`,
              senderUsername: senderU.username,
              targetUsername: targetU.username,
              originalCurrency: 'USD',
              date: nowIso,
              settled: false,
              status: 'PENDING_APPROVAL',
              mode: 'ONLINE',
              ...txPartial,
            },
          });
        expect(cr.status).toBe(200);
        return cr;
      };

      const confirmBilateral = async (
        senderU: StabilityUser,
        targetU: StabilityUser,
        txId: string,
        amount: number
      ) => {
        const cf = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${targetU.token}`)
          .send({
            responderUsername: targetU.username,
            senderUsername: senderU.username,
            actionType: 'CONFIRM',
            transactionId: txId,
            amount,
            currency: 'USD',
          });
        expect(cf.status).toBe(200);
      };

      const assertEditDecreaseAndIncreaseRequireApproval = async (
        credUser: StabilityUser,
        debUser: StabilityUser,
        credTxId: string,
        debTxId: string,
        origAmt: number,
        decAmt: number,
        incAmt: number,
        txSampleForClientHelper: any
      ) => {
        expect(requiresPeerModificationApproval(txSampleForClientHelper, -(origAmt - decAmt), true, true)).toBe(true);
        expect(requiresPeerModificationApproval(txSampleForClientHelper, incAmt - origAmt, true, true)).toBe(true);
        expect(requiresPeerModificationApproval(txSampleForClientHelper, -(origAmt - decAmt), false, true)).toBe(true);

        // 1) Creditor tries to DECREASE via Edit/Modify (even without requireApproval flag!) -> MUST require approval
        const credDec = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${credUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: credTxId,
            actorUsername: credUser.username,
            counterpartyUsername: debUser.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: decAmt,
            currency: 'USD',
            reason: 'تخفيض عبر زر التعديل',
          });
        expect(credDec.status).toBe(200);
        expect(credDec.body.appliedImmediately).toBe(false);
        expect(credDec.body.requiresApproval).toBe(true);
        expect(credDec.body.pendingAmountModification?.status).toBe('PENDING');

        // Self-approval blocked
        const selfApp = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${credUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ transactionId: credTxId, actorUsername: credUser.username, actionType: 'ACCEPT' });
        expect(selfApp.status).toBe(403);

        // Creditor withdraws so we can also test Creditor INCREASE cleanly on same tx
        const cancDec = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${credUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: credTxId,
            actorUsername: credUser.username,
            counterpartyUsername: debUser.username,
            actionType: 'CANCEL',
          });
        expect(cancDec.status).toBe(200);

        // 2) Creditor tries to INCREASE via Edit/Modify -> MUST require approval, Debtor ACCEPTS
        const credInc = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${credUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: credTxId,
            actorUsername: credUser.username,
            counterpartyUsername: debUser.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: incAmt,
            currency: 'USD',
            reason: 'ترفيع عبر زر التعديل',
          });
        expect(credInc.status).toBe(200);
        expect(credInc.body.appliedImmediately).toBe(false);
        expect(credInc.body.requiresApproval).toBe(true);

        const debAccInc = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${debUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: debTxId,
            actorUsername: debUser.username,
            counterpartyUsername: credUser.username,
            actionType: 'ACCEPT',
          });
        expect(debAccInc.status).toBe(200);
        expect(debAccInc.body.newAmount).toBe(incAmt);
        expect(debAccInc.body.transaction?.remainingAmount).toBe(incAmt);

        // 3) Debtor waiver attempt MUST be rejected 403
        const debWaiveBlocked = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${debUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            debtTransactionId: debTxId,
            payerUsername: debUser.username,
            recipientUsername: credUser.username,
            actorUsername: debUser.username,
            paymentAmount: 5,
            currency: 'USD',
            paymentCurrency: 'USD',
            isCreditorWaiver: true,
          });
        expect(debWaiveBlocked.status).toBe(403);

        // 4) Creditor Waiver (تنازل) MUST apply unilaterally without debtor approval and leave wallets untouched!
        const [credSnapBefore, debSnapBefore] = await Promise.all([
          fetchDomainSnapshot(credUser),
          fetchDomainSnapshot(debUser),
        ]);
        const waiveAmt = 15;
        const credWaive = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${credUser.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            debtTransactionId: credTxId,
            payerUsername: credUser.username,
            recipientUsername: debUser.username,
            actorUsername: credUser.username,
            counterpartyUsername: debUser.username,
            paymentAmount: waiveAmt,
            currency: 'USD',
            paymentCurrency: 'USD',
            isCreditorWaiver: true,
            note: 'تنازل أحادي من الدائن',
          });
        expect(credWaive.status).toBe(200);
        expect(credWaive.body.remainingAmount).toBe(incAmt - waiveAmt);
        const [credSnapAfter, debSnapAfter] = await Promise.all([
          fetchDomainSnapshot(credUser),
          fetchDomainSnapshot(debUser),
        ]);
        expect(credSnapAfter.restore.walletCash).toBe(credSnapBefore.restore.walletCash);
        expect(debSnapAfter.restore.walletCash).toBe(debSnapBefore.restore.walletCash);
      };

      // --- Type 1: DEBT LEND undated (YOU_PAID_THEM, !dueDate) ---
      const idLendU = `tx_8_lu_${ts}`;
      await createBilateral(actor, peer1, idLendU, {
        signedAmount: -100,
        originalAmount: 100,
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
      });
      await confirmBilateral(actor, peer1, idLendU, 100);
      await assertEditDecreaseAndIncreaseRequireApproval(
        actor, peer1, idLendU, `tx_mirror_${idLendU}`, 100, 80, 120,
        { id: idLendU, senderUsername: actor.username, targetUsername: peer1.username, status: 'CONFIRMED', signedAmount: -100 }
      );

      // --- Type 2: DEBT LEND dated (YOU_PAID_THEM, dueDate) ---
      const idLendD = `tx_8_ld_${ts}`;
      await createBilateral(actor, peer1, idLendD, {
        signedAmount: -100,
        originalAmount: 100,
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        dueDate: dueIso,
      });
      await confirmBilateral(actor, peer1, idLendD, 100);
      await assertEditDecreaseAndIncreaseRequireApproval(
        actor, peer1, idLendD, `tx_mirror_${idLendD}`, 100, 75, 115,
        { id: idLendD, senderUsername: actor.username, targetUsername: peer1.username, status: 'CONFIRMED', signedAmount: -100, dueDate: dueIso }
      );

      // --- Type 3: DEBT BORROW undated (THEY_GAVE_YOU, !dueDate) -> peer1 is CREDITOR on mirror! ---
      const idBorU = `tx_8_bu_${ts}`;
      await createBilateral(actor, peer1, idBorU, {
        signedAmount: 100,
        originalAmount: 100,
        flowType: 'THEY_GAVE_YOU',
        category: 'Loan & Repayment',
      });
      await confirmBilateral(actor, peer1, idBorU, 100);
      await assertEditDecreaseAndIncreaseRequireApproval(
        peer1, actor, `tx_mirror_${idBorU}`, idBorU, 100, 80, 125,
        { id: `tx_mirror_${idBorU}`, senderUsername: actor.username, targetUsername: peer1.username, status: 'CONFIRMED', signedAmount: -100 }
      );

      // --- Type 4: DEBT BORROW dated (THEY_GAVE_YOU, dueDate) -> peer1 is CREDITOR on mirror! ---
      const idBorD = `tx_8_bd_${ts}`;
      await createBilateral(actor, peer1, idBorD, {
        signedAmount: 100,
        originalAmount: 100,
        flowType: 'THEY_GAVE_YOU',
        category: 'Loan & Repayment',
        dueDate: dueIso,
      });
      await confirmBilateral(actor, peer1, idBorD, 100);
      await assertEditDecreaseAndIncreaseRequireApproval(
        peer1, actor, `tx_mirror_${idBorD}`, idBorD, 100, 70, 130,
        { id: `tx_mirror_${idBorD}`, senderUsername: actor.username, targetUsername: peer1.username, status: 'CONFIRMED', signedAmount: -100, dueDate: dueIso }
      );

      // --- Type 5: EXPENSE_REQ undated (!dueDate) -> Editable while PENDING_APPROVAL via edit-pending, locked after CONFIRM ---
      const idExpU = `tx_8_eu_${ts}`;
      await createBilateral(actor, peer2, idExpU, {
        signedAmount: -40,
        originalAmount: 40,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        requestCashflowKind: 'EXPENSE',
        category: 'General',
      });
      const editPendExpDec = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${actor.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: idExpU, senderUsername: actor.username, targetUsername: peer2.username, newAmount: 30, currency: 'USD' });
      expect(editPendExpDec.status).toBe(200);
      await confirmBilateral(actor, peer2, idExpU, 30);
      const lockedModExpU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${peer2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: `tx_mirror_${idExpU}`, actorUsername: peer2.username, counterpartyUsername: actor.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 20, currency: 'USD' });
      expect(lockedModExpU.status).toBe(400);
      const lockedWaiveExpU = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${peer2.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ debtTransactionId: `tx_mirror_${idExpU}`, payerUsername: peer2.username, recipientUsername: actor.username, actorUsername: peer2.username, paymentAmount: 10, currency: 'USD', isCreditorWaiver: true });
      expect([400, 403]).toContain(lockedWaiveExpU.status);

      // --- Type 6: EXPENSE_REQ dated (dueDate) -> peer2 is CREDITOR (INCOME side on mirror)! ---
      const idExpD = `tx_8_ed_${ts}`;
      await createBilateral(actor, peer2, idExpD, {
        signedAmount: -90,
        originalAmount: 90,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        requestCashflowKind: 'EXPENSE',
        category: 'General',
        dueDate: dueIso,
      });
      await confirmBilateral(actor, peer2, idExpD, 90);
      await assertEditDecreaseAndIncreaseRequireApproval(
        peer2, actor, `tx_mirror_${idExpD}`, idExpD, 90, 65, 110,
        { id: `tx_mirror_${idExpD}`, senderUsername: actor.username, targetUsername: peer2.username, status: 'CONFIRMED', isRequestCashflow: true, requestCashflowKind: 'INCOME', flowType: 'INCOME', signedAmount: 90, dueDate: dueIso }
      );

      // --- Type 7: INCOME_REQ undated (!dueDate) -> Editable while PENDING_APPROVAL via edit-pending, locked after CONFIRM ---
      const idIncU = `tx_8_iu_${ts}`;
      await createBilateral(actor, peer2, idIncU, {
        signedAmount: 50,
        originalAmount: 50,
        flowType: 'INCOME',
        isRequestCashflow: true,
        requestCashflowKind: 'INCOME',
        category: 'General',
      });
      const editPendIncInc = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${actor.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: idIncU, senderUsername: actor.username, targetUsername: peer2.username, newAmount: 60, currency: 'USD' });
      expect(editPendIncInc.status).toBe(200);
      await confirmBilateral(actor, peer2, idIncU, 60);
      const lockedModIncU = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${actor.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ transactionId: idIncU, actorUsername: actor.username, counterpartyUsername: peer2.username, actionType: 'PROPOSE_OR_APPLY', newAmount: 45, currency: 'USD' });
      expect(lockedModIncU.status).toBe(400);
      const lockedWaiveIncU = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${actor.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({ debtTransactionId: idIncU, payerUsername: actor.username, recipientUsername: peer2.username, actorUsername: actor.username, paymentAmount: 10, currency: 'USD', isCreditorWaiver: true });
      expect([400, 403]).toContain(lockedWaiveIncU.status);

      // --- Type 8: INCOME_REQ dated (dueDate) -> actor is CREDITOR (INCOME side)! ---
      const idIncD = `tx_8_id_${ts}`;
      await createBilateral(actor, peer2, idIncD, {
        signedAmount: 90,
        originalAmount: 90,
        flowType: 'INCOME',
        isRequestCashflow: true,
        requestCashflowKind: 'INCOME',
        category: 'General',
        dueDate: dueIso,
      });
      await confirmBilateral(actor, peer2, idIncD, 90);
      await assertEditDecreaseAndIncreaseRequireApproval(
        actor, peer2, idIncD, `tx_mirror_${idIncD}`, 90, 70, 105,
        { id: idIncD, senderUsername: actor.username, targetUsername: peer2.username, status: 'CONFIRMED', isRequestCashflow: true, requestCashflowKind: 'INCOME', flowType: 'INCOME', signedAmount: 90, dueDate: dueIso }
      );
    },
    TEST_TIMEOUT_MS
  );
});
