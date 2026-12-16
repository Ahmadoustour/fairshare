import request from 'supertest';
import { app, txWriteRateLimitStore, txCancelRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import {
  calculateContactDebtMetrics,
  canArchiveContact,
  cleanUsername,
  recalculateAndSummarizeContacts,
} from '../src/utils/debtMatching.ts';
import { computeOptimisticLedgerSnapshot } from '../src/utils/optimisticSync.ts';
import { roundCurrencyAmount } from '../src/utils/currencyRates.ts';
import { Contact, Transaction } from '../src/types/index.ts';

const round2 = (n: number) => roundCurrencyAmount(n, 'USD');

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
  const key = String(userId || '').trim().toLowerCase();
  txWriteRateLimitStore.delete(`txw:sub:${key}`);
  txCancelRateLimitStore.delete(`txc:sub:${key}`);
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-70ScenariosE2E'): Promise<string> {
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

async function createVerifiedUser(prefix: string, seed: number, initialCash = 20_000) {
  const username = `${prefix}_${seed}`.toLowerCase();
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-70ScenariosE2E')
    .send({ name: `User ${username}`, username, email, password, botToken });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await apiReq()
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
  expect(otpReq.body?.code).toBeTruthy();
  const ver = await apiReq()
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id, otp: otpReq.body.code });
  expect(ver.status).toBe(200);

  const seedRes = await apiReq()
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: user.id, walletCash: initialCash, currency: 'USD', walletCurrency: 'USD' });
  expect(seedRes.status).toBe(200);

  return { user, token, email, password, username, initialCash };
}

type TestUser = Awaited<ReturnType<typeof createVerifiedUser>>;

async function connectFriends(a: TestUser, b: TestUser) {
  const fr = await apiReq()
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({
      senderUserId: a.user.id,
      senderUsername: a.username,
      senderName: a.user.name,
      targetUsername: b.username,
    });
  expect(fr.status).toBe(200);
  expect(fr.body.fakeSuccess).toBeFalsy();
  if (!fr.body?.autoAccepted) {
    expect(fr.body?.request?.id).toBeTruthy();
    const acc = await apiReq()
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${b.token}`)
      .send({ requestId: fr.body.request.id, username: b.username, action: 'ACCEPT' });
    expect(acc.status).toBe(200);
    expect(acc.body.success).toBe(true);
  }
}

async function restoreLedger(u: TestUser) {
  const res = await apiReq()
    .get('/api/sync/restore')
    .set('Authorization', `Bearer ${u.token}`)
    .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
  expect(res.status).toBe(200);
  return res.body;
}

interface OfflineReloadOpts {
  expectedPresentContactIds?: Set<string>;
  expectedAbsentContactIds?: Set<string>;
  expectedDueDates?: Map<string, string>;
  expectedSettledMap?: Map<string, boolean>;
}

/**
 * Verifies ZERO oscillation and ZERO missing transactions/contacts across 3 consecutive
 * offline cold reloads (wiping in-memory cache each reload) BEFORE internet is restored.
 */
function verifyOfflineReloads(
  owner: TestUser,
  expectedTxCount: number,
  expectedOutboxCount: number,
  expectedWalletCash: number,
  expectedOwed: number,
  expectedIOwe: number,
  expectedTxIdsPresent: Set<string>,
  expectedTxIdsAbsent: Set<string> = new Set(),
  expectedMinContactsCount = 0,
  reloadCount = 3,
  opts: OfflineReloadOpts = {}
) {
  let baselineSig: string | null = null;
  for (let round = 1; round <= reloadCount; round++) {
    clearVaultCacheForTest();
    const txs = storageService.getTransactions(owner.user.id, 'ONLINE');
    const contacts = storageService.getContacts(owner.user.id, 'ONLINE');
    const cash = storageService.getWalletCash(owner.user.id, 'ONLINE');
    const outbox = storageService.getOfflineDirectOutbox(owner.user.id);

    expect(txs).toHaveLength(expectedTxCount);
    expect(outbox).toHaveLength(expectedOutboxCount);
    expect(contacts.length).toBeGreaterThanOrEqual(expectedMinContactsCount);
    expect(Math.abs(Number(cash) - expectedWalletCash)).toBeLessThanOrEqual(0.05);

    const txById = new Map(txs.map((t) => [t.id, t]));
    const idSet = new Set(txs.map((t) => t.id));
    for (const reqId of expectedTxIdsPresent) {
      expect(idSet.has(reqId)).toBe(true);
    }
    for (const absId of expectedTxIdsAbsent) {
      expect(idSet.has(absId)).toBe(false);
    }
    if (opts.expectedDueDates) {
      for (const [tid, expDue] of opts.expectedDueDates.entries()) {
        expect(txById.get(tid)?.dueDate).toBe(expDue);
      }
    }
    if (opts.expectedSettledMap) {
      for (const [tid, expSet] of opts.expectedSettledMap.entries()) {
        expect(Boolean(txById.get(tid)?.settled)).toBe(expSet);
      }
    }

    const contactIdSet = new Set(contacts.map((c) => String(c.id)));
    for (const reqCid of opts.expectedPresentContactIds || []) {
      expect(contactIdSet.has(reqCid)).toBe(true);
    }
    for (const absCid of opts.expectedAbsentContactIds || []) {
      expect(contactIdSet.has(absCid)).toBe(false);
    }

    const people = recalculateAndSummarizeContacts(contacts, txs, owner.username);
    expect(Math.abs(people.owedToMe - expectedOwed)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(people.iOwe - expectedIOwe)).toBeLessThanOrEqual(0.05);

    const perPersonNet = contacts
      .map((c) => {
        const m = calculateContactDebtMetrics(c, txs, owner.username);
        return [String(c.id || c.username || c.name), round2(Number(m.netBalanceUSD || 0))];
      })
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

    const sig = JSON.stringify({
      cash: round2(Number(cash)),
      owed: round2(people.owedToMe),
      iOwe: round2(people.iOwe),
      perPersonNet,
      txStates: txs
        .map((t) => `${t.id}:${t.status || ''}:${Boolean(t.settled)}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${t.dueDate || ''}`)
        .sort(),
      contactIds: contacts.map((c) => `${c.id}:${Boolean(c.isArchived)}`).sort(),
    });
    if (!baselineSig) baselineSig = sig;
    else expect(sig).toBe(baselineSig);
  }
}

async function fetchFullDomainSnapshot(u: TestUser) {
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
    notifications: (notifsRes.body?.notifications || []) as any[],
  };
}

interface StabilityVerifyOpts {
  expectedPresentContactIds?: Set<string>;
  expectedAbsentContactIds?: Set<string>;
  expectedArchivedContactIds?: Set<string>;
  expectedArchivedCount?: number;
  expectedArchivedTxIds?: Set<string>;
  expectedSettledTxIds?: Set<string>;
  expectedMinHistoryTxIds?: Map<string, number>;
  expectedDueDates?: Map<string, string>;
  expectedStatuses?: Map<string, string>;
  expectedMinNotifs?: number;
  extraPeers?: Array<{
    user: TestUser;
    expectedTxIds: string[];
    expectedAbsentTxIds?: Set<string>;
    staleBackupAttempt?: {
      contacts?: Contact[];
      transactions?: Transaction[];
      walletCash?: number;
    };
  }>;
  staleBackupAttempt?: {
    contacts?: Contact[];
    transactions?: Transaction[];
    walletCash?: number;
  };
}

/**
 * Unified 15-second Anti-Oscillation Check (6 real reloads spaced every 2.5s = 15s total).
 * Verifies ALL 6 domains simultaneously in every cycle (rounds 1..6):
 *   1) Wallet (walletCash)
 *   2) People (owedToMe, iOwe, AND per-person net balances)
 *   3) Transactions (count, IDs, status, remainingAmount, settled, dueDate, pending*)
 *   4) Archive (archived txs & contacts counts/IDs)
 *   5) Friends & Friend Requests (friends, incoming, outgoing)
 *   6) Notifications (count, IDs, unread count)
 */
async function restoreAndVerifyNoOscillation(
  owner: TestUser,
  expectedCash: number,
  expectedOwed: number,
  expectedIOwe: number,
  expectedTxIdsPresent: Set<string>,
  expectedAbsentIds: Set<string> = new Set(),
  extraRequiredIds: string[] = [],
  reloadCount = OSCILLATION_ROUNDS,
  intervalMs = OSCILLATION_INTERVAL_MS,
  opts: StabilityVerifyOpts = {}
) {
  const sendStaleBackup = async (target: TestUser, spec: { contacts?: Contact[]; transactions?: Transaction[]; walletCash?: number }) => {
    const staleIso = '2020-01-01T00:00:00.000Z';
    const staleRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${target.token}`)
      .send({
        userId: target.user.id,
        accountId: target.user.id,
        username: target.username,
        mode: 'ONLINE',
        walletCash: spec.walletCash ?? 999_999,
        contacts: (spec.contacts || []).map((c) => ({ ...c, updatedAt: staleIso })),
        transactions: (spec.transactions || []).map((t) => ({ ...t, updatedAt: staleIso })),
        clientUpdatedAt: staleIso,
      });
    expect([200, 400, 409, 429]).toContain(staleRes.status);
  };
  if (opts.staleBackupAttempt) {
    await sendStaleBackup(owner, opts.staleBackupAttempt);
  }
  if (opts.extraPeers && opts.extraPeers.length > 0) {
    for (const peerSpec of opts.extraPeers) {
      if (peerSpec.staleBackupAttempt) {
        await sendStaleBackup(peerSpec.user, peerSpec.staleBackupAttempt);
      }
    }
  }

  const restores: any[] = [];
  const snapshots: Array<{
    walletCash: number;
    owedToMe: number;
    iOwe: number;
    perPersonNet: Array<[string, number]>;
    txCount: number;
    txRemainingState: string[];
    archivedTxIds: string[];
    archivedContactIds: string[];
    contactCount: number;
    friendsCount: number;
    incomingReqCount: number;
    outgoingReqCount: number;
    notifIds: string[];
    notifUnreadCount: number;
  }> = [];

  const peerBaselines = new Map<string, any>();

  for (let round = 1; round <= reloadCount; round++) {
    if (intervalMs > 0) {
      await new Promise((res) => setTimeout(res, intervalMs));
    }
    clearVaultCacheForTest();
    const full = await fetchFullDomainSnapshot(owner);
    const r = full.restore;
    restores.push(r);

    const walletCash = Number(r.walletCash);
    expect(Math.abs(walletCash - expectedCash)).toBeLessThanOrEqual(0.05);
    const txs = (r.transactions || []) as Transaction[];
    const contacts = (r.contacts || []) as Contact[];

    const txById = new Map<string, Transaction>();
    const idSet = new Set<string>();
    for (const t of txs) {
      if (t.id) {
        idSet.add(t.id);
        txById.set(t.id, t);
        const stripped = String(t.id).replace(/^tx_mirror_/, '');
        idSet.add(stripped);
        if (!txById.has(stripped)) txById.set(stripped, t);
      }
      if (t.originalTxId) {
        idSet.add(t.originalTxId);
        if (!txById.has(t.originalTxId)) txById.set(t.originalTxId, t);
      }
    }
    for (const reqId of expectedTxIdsPresent) {
      expect(idSet.has(reqId)).toBe(true);
    }
    for (const absId of expectedAbsentIds) {
      expect(idSet.has(absId)).toBe(false);
    }
    for (const extId of extraRequiredIds) {
      expect(idSet.has(extId)).toBe(true);
    }
    for (const settledId of opts.expectedSettledTxIds || []) {
      const stTx = txById.get(settledId);
      expect(stTx).toBeDefined();
      expect(Boolean(stTx?.settled)).toBe(true);
      expect(Number(stTx?.remainingAmount ?? 0)).toBe(0);
    }
    if (opts.expectedMinHistoryTxIds) {
      for (const [txId, minLen] of opts.expectedMinHistoryTxIds.entries()) {
        const hTx = txById.get(txId);
        expect(hTx).toBeDefined();
        expect(Array.isArray(hTx?.amountModificationHistory)).toBe(true);
        expect((hTx?.amountModificationHistory || []).length).toBeGreaterThanOrEqual(minLen);
      }
    }
    if (opts.expectedDueDates) {
      for (const [txId, expDue] of opts.expectedDueDates.entries()) {
        expect(txById.get(txId)?.dueDate).toBe(expDue);
      }
    }
    if (opts.expectedStatuses) {
      for (const [txId, expSt] of opts.expectedStatuses.entries()) {
        expect(txById.get(txId)?.status).toBe(expSt);
      }
    }
    if (typeof opts.expectedMinNotifs === 'number') {
      expect(full.notifications.length).toBeGreaterThanOrEqual(opts.expectedMinNotifs);
    }

    const contactById = new Map(contacts.map((c) => [String(c.id), c]));
    for (const reqCid of opts.expectedPresentContactIds || []) {
      expect(contactById.has(reqCid)).toBe(true);
    }
    for (const absCid of opts.expectedAbsentContactIds || []) {
      expect(contactById.has(absCid)).toBe(false);
    }
    if (opts.expectedArchivedContactIds) {
      for (const archCid of opts.expectedArchivedContactIds) {
        expect(Boolean(contactById.get(archCid)?.isArchived)).toBe(true);
      }
    }
    if (opts.expectedArchivedTxIds) {
      for (const archTid of opts.expectedArchivedTxIds) {
        expect(Boolean(txById.get(archTid)?.isArchived)).toBe(true);
      }
    }

    const people = recalculateAndSummarizeContacts(contacts, txs, owner.username);
    expect(Math.abs(people.owedToMe - expectedOwed)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(people.iOwe - expectedIOwe)).toBeLessThanOrEqual(0.05);

    const perPersonNet: Array<[string, number]> = contacts
      .map((c) => {
        const m = calculateContactDebtMetrics(c, txs, owner.username);
        return [String(c.id || c.username || c.name), round2(Number(m.netBalanceUSD || 0))] as [string, number];
      })
      .sort((a, b) => a[0].localeCompare(b[0]));

    const txRemainingState = txs
      .map((t) => {
        const rem = typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA';
        return `${t.id}:${t.status || ''}:${rem}:${Boolean(t.settled)}:${t.dueDate || ''}:${Boolean(t.isArchived)}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`;
      })
      .sort();

    const archivedTxIds = txs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort();
    const archivedContactIds = contacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort();
    if (typeof opts.expectedArchivedCount === 'number') {
      expect(archivedContactIds.length).toBe(opts.expectedArchivedCount);
    }
    const friendUsernames = (full.requests.friends || [])
      .map((f: any) => cleanUsername(typeof f === 'string' ? f : (f?.username || f?.name || f?.id)))
      .filter(Boolean)
      .sort();
    const incomingReqIds = (full.requests.incoming || []).map((r: any) => String(r?.id || '')).sort();
    const outgoingReqIds = (full.requests.outgoing || []).map((r: any) => String(r?.id || '')).sort();
    const friendsCount = friendUsernames.length;
    const incomingReqCount = incomingReqIds.length;
    const outgoingReqCount = outgoingReqIds.length;
    const notifIds = full.notifications.map((n: any) => String(n.id || '')).sort();
    const notifUnreadCount = full.notifications.filter((n: any) => !n.read && !n.isRead).length;

    // Mirror browser local vault save & cold reload parity on every online reload
    storageService.saveTransactions(txs, owner.user.id, 'ONLINE');
    storageService.saveContacts(contacts, owner.user.id, 'ONLINE');
    storageService.saveWalletCash(walletCash, owner.user.id, 'ONLINE');
    clearVaultCacheForTest();
    expect(storageService.getTransactions(owner.user.id, 'ONLINE')).toHaveLength(txs.length);
    expect(Math.abs(storageService.getWalletCash(owner.user.id, 'ONLINE') - walletCash)).toBeLessThanOrEqual(0.01);

    const snap = {
      walletCash,
      owedToMe: round2(people.owedToMe),
      iOwe: round2(people.iOwe),
      perPersonNet,
      txCount: txs.length,
      txRemainingState,
      archivedTxIds,
      archivedContactIds,
      contactCount: contacts.length,
      friendsCount,
      incomingReqCount,
      outgoingReqCount,
      friendUsernames,
      incomingReqIds,
      outgoingReqIds,
      notifIds,
      notifUnreadCount,
    };
    snapshots.push(snap);

    if (snapshots.length > 1) {
      const base = snapshots[0];
      expect(snap.walletCash).toBe(base.walletCash);
      expect(snap.owedToMe).toBe(base.owedToMe);
      expect(snap.iOwe).toBe(base.iOwe);
      expect(snap.perPersonNet).toEqual(base.perPersonNet);
      expect(snap.txCount).toBe(base.txCount);
      expect(snap.txRemainingState).toEqual(base.txRemainingState);
      expect(snap.archivedTxIds).toEqual(base.archivedTxIds);
      expect(snap.archivedContactIds).toEqual(base.archivedContactIds);
      expect(snap.contactCount).toBe(base.contactCount);
      expect(snap.friendsCount).toBe(base.friendsCount);
      expect(snap.incomingReqCount).toBe(base.incomingReqCount);
      expect(snap.outgoingReqCount).toBe(base.outgoingReqCount);
      expect(snap.friendUsernames).toEqual(base.friendUsernames);
      expect(snap.incomingReqIds).toEqual(base.incomingReqIds);
      expect(snap.outgoingReqIds).toEqual(base.outgoingReqIds);
      expect(snap.notifIds).toEqual(base.notifIds);
      expect(snap.notifUnreadCount).toBe(base.notifUnreadCount);
    }

    if (opts.extraPeers && opts.extraPeers.length > 0) {
      for (const peerSpec of opts.extraPeers) {
        const pFull = await fetchFullDomainSnapshot(peerSpec.user);
        const pTxs = (pFull.restore.transactions || []) as Transaction[];
        const pContacts = (pFull.restore.contacts || []) as Contact[];
        const pIdSet = new Set<string>();
        for (const t of pTxs) {
          if (t.id) {
            pIdSet.add(t.id);
            pIdSet.add(String(t.id).replace(/^tx_mirror_/, ''));
          }
          if (t.originalTxId) pIdSet.add(t.originalTxId);
        }
        for (const reqId of peerSpec.expectedTxIds) {
          expect(pIdSet.has(reqId)).toBe(true);
        }
        for (const absId of peerSpec.expectedAbsentTxIds || []) {
          expect(pIdSet.has(absId)).toBe(false);
        }
        const pPeople = recalculateAndSummarizeContacts(pContacts, pTxs, peerSpec.user.username);
        const pPerPersonNet: Array<[string, number]> = pContacts
          .map((c) => {
            const m = calculateContactDebtMetrics(c, pTxs, peerSpec.user.username);
            return [String(c.id || c.username || c.name), round2(Number(m.netBalanceUSD || 0))] as [string, number];
          })
          .sort((a, b) => a[0].localeCompare(b[0]));
        const pFriendUsernames = (pFull.requests.friends || [])
          .map((f: any) => cleanUsername(typeof f === 'string' ? f : (f?.username || f?.name || f?.id)))
          .filter(Boolean)
          .sort();
        const pIncomingReqIds = (pFull.requests.incoming || []).map((r: any) => String(r?.id || '')).sort();
        const pOutgoingReqIds = (pFull.requests.outgoing || []).map((r: any) => String(r?.id || '')).sort();
        const pNotifs = pFull.notifications || [];
        const pSnap = {
          walletCash: round2(Number(pFull.restore.walletCash ?? 0)),
          owedToMe: round2(pPeople.owedToMe),
          iOwe: round2(pPeople.iOwe),
          perPersonNet: pPerPersonNet,
          txCount: pTxs.length,
          txState: pTxs
            .map((t) => `${t.id}:${t.status || ''}:${typeof t.remainingAmount === 'number' ? round2(t.remainingAmount) : 'NA'}:${Boolean(t.settled)}:${t.dueDate || ''}:${Boolean(t.isArchived)}:${Boolean(t.pendingAmountModification)}:${Boolean(t.pendingExtension)}:${Boolean(t.pendingSettlement)}`)
            .sort(),
          archivedTxIds: pTxs.filter((t) => Boolean(t.isArchived)).map((t) => String(t.id)).sort(),
          archivedContactIds: pContacts.filter((c) => Boolean(c.isArchived)).map((c) => String(c.id)).sort(),
          friendUsernames: pFriendUsernames,
          incomingReqIds: pIncomingReqIds,
          outgoingReqIds: pOutgoingReqIds,
          notifIds: pNotifs.map((n: any) => String(n.id || '')).sort(),
          notifUnreadCount: pNotifs.filter((n: any) => !n.read && !n.isRead).length,
        };
        const pPrev = peerBaselines.get(peerSpec.user.username);
        if (!pPrev) {
          peerBaselines.set(peerSpec.user.username, pSnap);
        } else {
          expect(pSnap).toEqual(pPrev);
        }
      }
    }
  }

  return restores[restores.length - 1];
}

interface BuiltOfflineBatch {
  items: Array<{ opId: string; accountId: string; transaction: Transaction; localContact?: Contact }>;
  localContacts: Contact[];
  expectedWalletDelta: number;
  expectedOwedToMe: number;
  expectedIOwe: number;
}

/**
 * Builds 70 offline direct transactions:
 * - When `perContact = true`: 70 distinct local contacts (1 direct debt per contact = 70 total txs, respecting 75/24h limits)
 * - When `perContact = false`: mix of direct cashflows (INCOME/EXPENSE/dated EXPENSE) + direct debts across 5 shared local contacts
 */
function build70OfflineDirectBatch(
  owner: TestUser,
  seedTag: string,
  options: { perContact?: boolean; debtsOnly?: boolean } = {}
): BuiltOfflineBatch {
  const perContact = Boolean(options.perContact);
  const debtsOnly = Boolean(options.debtsOnly || perContact);
  const baseTimeMs = Date.now() - 180 * 60 * 1000;
  const items: BuiltOfflineBatch['items'] = [];
  const contactMap = new Map<string, Contact>();

  let expectedWalletDelta = 0;
  let expectedOwedToMe = 0;
  let expectedIOwe = 0;

  const sharedContacts: Contact[] = Array.from({ length: 5 }, (_, idx) => ({
    id: `c-online-local-${seedTag}-s${idx + 1}`,
    name: `جهة_محلية_${seedTag}_${idx + 1}`,
    phone: `701000${idx + 1}`,
    mode: 'ONLINE',
    isOnline: true,
    isOnlineLocal: true,
    isOnlineVerified: false,
    isFriend: false,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    createdAt: new Date(baseTimeMs).toISOString(),
  }));

  for (let i = 1; i <= 70; i++) {
    const txIso = new Date(baseTimeMs + i * 20_000).toISOString();
    const amt = round2(10 + i * 0.5);
    const txId = `tx-70-${seedTag}-${i}`;

    let contact: Contact | undefined;
    if (perContact) {
      contact = {
        id: `c-online-local-${seedTag}-c${i}`,
        name: `تاجر_${seedTag}_${i}`,
        phone: `71${String(100000 + i)}`,
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: txIso,
      };
      contactMap.set(contact.id, contact);
    }

    const kind = debtsOnly
      ? (i % 2 === 1 ? 'LEND' : 'BORROW')
      : (['EXPENSE', 'INCOME', 'DATED_EXPENSE', 'DATED_INCOME', 'LEND', 'BORROW'][i % 6] as string);
    const futureDueIso = new Date(Date.now() + 7 * 86_400_000).toISOString();
    let txObj: Transaction;
    let attachedContact: Contact | undefined;

    if (kind === 'INCOME' || kind === 'DATED_INCOME') {
      const isDated = kind === 'DATED_INCOME';
      if (!isDated) expectedWalletDelta += amt;
      txObj = {
        id: txId,
        contactId: 'c-cashflow',
        contactName: isDated ? 'عائد مباشر بأجل' : 'عائد مباشر',
        signedAmount: amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Salary & Bonus',
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: false,
        ...(isDated ? { dueDate: futureDueIso, remainingAmount: amt } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: !isDated,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDated ? `عائد بأجل أوفلاين ${i}` : `عائد أوفلاين ${i}`,
      };
    } else if (kind === 'EXPENSE' || kind === 'DATED_EXPENSE') {
      const isDated = kind === 'DATED_EXPENSE';
      if (!isDated) expectedWalletDelta -= amt;
      txObj = {
        id: txId,
        contactId: 'c-cashflow',
        contactName: isDated ? 'مصروف مباشر بأجل' : 'مصروف مباشر',
        signedAmount: -amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Groceries',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: false,
        ...(isDated ? { dueDate: futureDueIso, remainingAmount: amt } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: !isDated,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDated ? `مصروف بأجل أوفلاين ${i}` : `مصروف أوفلاين ${i}`,
      };
    } else if (kind === 'LEND') {
      // Dedicated shared creditor contacts s1..s3 (never mixed with BORROW so per-contact balances never cross-cancel)
      const targetC = contact || sharedContacts[i % 3];
      if (!contactMap.has(targetC.id)) contactMap.set(targetC.id, targetC);
      attachedContact = targetC;
      expectedWalletDelta -= amt;
      expectedOwedToMe += amt;
      const isDatedDebt = i % 4 === 0 || i % 4 === 1;
      txObj = {
        id: txId,
        contactId: targetC.id,
        contactName: targetC.name,
        signedAmount: -amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        isDirectCashflow: false,
        isRequestCashflow: false,
        ...(isDatedDebt ? { dueDate: futureDueIso } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDatedDebt ? `دين لك بأجل أوفلاين ${i}` : `دين لك أوفلاين ${i}`,
      };
    } else {
      // Dedicated shared debtor contacts s4..s5
      const targetC = contact || sharedContacts[3 + (i % 2)];
      if (!contactMap.has(targetC.id)) contactMap.set(targetC.id, targetC);
      attachedContact = targetC;
      expectedWalletDelta += amt;
      expectedIOwe += amt;
      const isDatedDebt = i % 4 === 0 || i % 4 === 1;
      txObj = {
        id: txId,
        contactId: targetC.id,
        contactName: targetC.name,
        signedAmount: amt,
        originalAmount: amt,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'THEY_GAVE_YOU',
        isDirectDebt: true,
        isDirectCashflow: false,
        isRequestCashflow: false,
        ...(isDatedDebt ? { dueDate: futureDueIso } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDatedDebt ? `دين عليك بأجل أوفلاين ${i}` : `دين عليك أوفلاين ${i}`,
      };
    }

    const op = {
      opId: txId,
      userId: owner.user.id,
      accountId: owner.user.id,
      createdAt: txIso,
      transaction: txObj,
      ...(attachedContact ? { localContact: attachedContact } : {}),
    };
    storageService.enqueueOfflineDirectOp(op);
    items.push({
      opId: op.opId,
      accountId: op.accountId,
      transaction: op.transaction,
      ...(attachedContact ? { localContact: attachedContact } : {}),
    });
  }

  return {
    items,
    localContacts: Array.from(contactMap.values()),
    expectedWalletDelta: round2(expectedWalletDelta),
    expectedOwedToMe: round2(expectedOwedToMe),
    expectedIOwe: round2(expectedIOwe),
  };
}

async function syncOfflineBatchOnline(owner: TestUser, built: BuiltOfflineBatch) {
  const outbox = storageService.getOfflineDirectOutbox(owner.user.id);
  expect(outbox).toHaveLength(built.items.length);

  const syncRes = await apiReq()
    .post('/api/transactions/sync-direct-batch')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      userId: owner.user.id,
      accountId: owner.user.id,
      username: owner.username,
      mode: 'ONLINE',
      items: outbox.map((q) => ({
        opId: q.opId,
        accountId: q.accountId,
        transaction: q.transaction,
        ...(q.localContact ? { localContact: q.localContact } : {}),
      })),
    });

  expect(syncRes.status).toBe(200);
  expect(syncRes.body.success).toBe(true);
  expect(syncRes.body.appliedCount).toBe(70);
  expect(syncRes.body.rejectedCount).toBe(0);

  storageService.removeOfflineDirectOps(
    owner.user.id,
    outbox.map((o) => o.opId)
  );
  expect(storageService.getOfflineDirectOutbox(owner.user.id)).toHaveLength(0);
  return syncRes.body;
}

/**
 * Adds ALL 8 literal bilateral friend types distributed across `friend` (5 + 1 reverse = 6)
 * and optional `friend2` (remaining 3 types -> total 9 bilateral txs <= 7/peer/24h cap)
 * + 3 online direct transactions, returning exact deltas to assert zero conflict and zero drift.
 */
async function add3FriendAnd3OnlineDirectTxs(
  owner: TestUser,
  friend: TestUser,
  tag: string,
  friend2?: TestUser | null
): Promise<{
  friendTxIds: string[];
  friend1TxIds: string[];
  friend2TxIds: string[];
  onlineDirectTxIds: string[];
  ownerWalletDelta: number;
  friendOwedDelta: number;
  friendIOweDelta: number;
  localDirectOwedDelta: number;
  friendContact: Contact;
}> {
  const baseMs = Date.now() - 60_000;
  const futureDueIso = new Date(Date.now() + 10 * 86_400_000).toISOString();
  const friendTxIds: string[] = [];
  const friend1TxIds: string[] = [];
  const friend2TxIds: string[] = [];
  const onlineDirectTxIds: string[] = [];

  const sendAndConfirm = async (
    sender: TestUser,
    receiver: TestUser,
    id: string,
    offsetMs: number,
    txBody: Record<string, any>,
    bucket: string[]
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
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date(baseMs + offsetMs).toISOString(),
          ...txBody,
        },
      });
    expect(cr.status).toBe(200);
    const cf = await apiReq()
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${receiver.token}`)
      .send({ responderUsername: receiver.username, senderUsername: sender.username, actionType: 'CONFIRM', transactionId: id });
    expect(cf.status).toBe(200);
    friendTxIds.push(id);
    bucket.push(id);
  };

  // --- Friend 1 (covers types 1, 2, reverse 1, 4, 5, 8) ---
  // 1) Owner -> Friend1: YOU_PAID_THEM undated (30 USD) => owner cash -30, owed +30
  await sendAndConfirm(owner, friend, `tx-fr1-${tag}`, 0, {
    originalAmount: 30,
    signedAmount: -30,
    flowType: 'YOU_PAID_THEM',
    category: 'Loan & Repayment',
  }, friend1TxIds);

  // 2) Owner -> Friend1: YOU_PAID_THEM dated (40 USD) => owner cash -40, owed +40
  await sendAndConfirm(owner, friend, `tx-fr2-${tag}`, 10_000, {
    originalAmount: 40,
    signedAmount: -40,
    remainingAmount: 40,
    dueDate: futureDueIso,
    flowType: 'YOU_PAID_THEM',
    category: 'Loan & Repayment',
  }, friend1TxIds);

  // 3) Friend1 -> Owner: YOU_PAID_THEM undated (20 USD) => owner cash +20, iOwe +20 (friend1 net -50 owed)
  await sendAndConfirm(friend, owner, `tx-fr3-${tag}`, 20_000, {
    originalAmount: 20,
    signedAmount: -20,
    flowType: 'YOU_PAID_THEM',
    category: 'Loan & Repayment',
  }, friend1TxIds);

  // 4) Owner -> Friend1: THEY_GAVE_YOU dated (15 USD) => owner cash +15, friend1 net -35 owed
  await sendAndConfirm(owner, friend, `tx-fr4-${tag}`, 30_000, {
    originalAmount: 15,
    signedAmount: 15,
    remainingAmount: 15,
    dueDate: futureDueIso,
    flowType: 'THEY_GAVE_YOU',
    category: 'Loan & Repayment',
  }, friend1TxIds);

  // 5) Owner -> Friend1: Request EXPENSE undated (10 USD) => owner cash -10
  await sendAndConfirm(owner, friend, `tx-fr5-${tag}`, 40_000, {
    originalAmount: 10,
    signedAmount: -10,
    flowType: 'EXPENSE',
    isRequestCashflow: true,
    requestCashflowKind: 'EXPENSE',
    category: 'Groceries',
  }, friend1TxIds);

  // 6) Owner -> Friend1: Request INCOME dated (25 USD) => owner friend1 net -60 owed
  await sendAndConfirm(owner, friend, `tx-fr6-${tag}`, 50_000, {
    originalAmount: 25,
    signedAmount: 25,
    remainingAmount: 25,
    dueDate: futureDueIso,
    flowType: 'INCOME',
    isRequestCashflow: true,
    requestCashflowKind: 'INCOME',
    category: 'Salary & Bonus',
  }, friend1TxIds);

  // --- Friend 2 (completes ALL 8 literal bilateral types: THEY_GAVE_YOU u, EXPENSE d, INCOME u) ---
  let f2WalletDelta = 0;
  let f2IOweDelta = 0;
  if (friend2) {
    // 7) Owner -> Friend2: THEY_GAVE_YOU undated (14 USD) => owner cash +14, iOwe +14
    await sendAndConfirm(owner, friend2, `tx-fr7-${tag}`, 52_000, {
      originalAmount: 14,
      signedAmount: 14,
      flowType: 'THEY_GAVE_YOU',
      category: 'Loan & Repayment',
    }, friend2TxIds);

    // 8) Owner -> Friend2: Request EXPENSE dated (12 USD) => owner iOwe +12
    await sendAndConfirm(owner, friend2, `tx-fr8-${tag}`, 54_000, {
      originalAmount: 12,
      signedAmount: -12,
      remainingAmount: 12,
      dueDate: futureDueIso,
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      category: 'Groceries',
    }, friend2TxIds);

    // 9) Owner -> Friend2: Request INCOME undated (18 USD) => owner cash +18
    await sendAndConfirm(owner, friend2, `tx-fr9-${tag}`, 56_000, {
      originalAmount: 18,
      signedAmount: 18,
      flowType: 'INCOME',
      isRequestCashflow: true,
      requestCashflowKind: 'INCOME',
      category: 'Salary & Bonus',
    }, friend2TxIds);

    f2WalletDelta = 14 + 18;
    f2IOweDelta = 14 + 12;
  }

  // 3 online direct transactions via /api/transactions/create-direct
  const d1Id = `tx-od1-${tag}`;
  const d2Id = `tx-od2-${tag}`;
  const d3Id = `tx-od3-${tag}`;
  const onlineDirectContactId = `c-online-local-${tag}-onl`;

  const d1 = await apiReq()
    .post('/api/transactions/create-direct')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      userId: owner.user.id,
      accountId: owner.user.id,
      mode: 'ONLINE',
      transaction: {
        id: d1Id,
        contactId: 'c-cashflow',
        contactName: 'مصروف مباشر أونلاين',
        signedAmount: -12,
        originalAmount: 12,
        originalCurrency: 'USD',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        category: 'Transport',
        date: new Date(baseMs + 60_000).toISOString(),
      },
    });
  expect(d1.status).toBe(200);
  onlineDirectTxIds.push(d1Id);

  const d2 = await apiReq()
    .post('/api/transactions/create-direct')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      userId: owner.user.id,
      accountId: owner.user.id,
      mode: 'ONLINE',
      transaction: {
        id: d2Id,
        contactId: 'c-cashflow',
        contactName: 'دخل مباشر أونلاين',
        signedAmount: 25,
        originalAmount: 25,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        isDirectCashflow: true,
        category: 'Salary & Bonus',
        date: new Date(baseMs + 80_000).toISOString(),
      },
    });
  expect(d2.status).toBe(200);
  onlineDirectTxIds.push(d2Id);

  const d3 = await apiReq()
    .post('/api/transactions/create-direct')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      userId: owner.user.id,
      accountId: owner.user.id,
      mode: 'ONLINE',
      localContact: {
        id: onlineDirectContactId,
        name: `مورد_أونلاين_${tag}`,
        mode: 'ONLINE',
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
      },
      transaction: {
        id: d3Id,
        contactId: onlineDirectContactId,
        contactName: `مورد_أونلاين_${tag}`,
        signedAmount: -18,
        originalAmount: 18,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        category: 'Loan & Repayment',
        date: new Date(baseMs + 100_000).toISOString(),
      },
    });
  expect(d3.status).toBe(200);
  onlineDirectTxIds.push(d3Id);

  const friendContact: Contact = {
    id: `c-online-${friend.username}`,
    name: friend.username,
    username: friend.username,
    userId: friend.user.id,
    isOnline: true,
    isOnlineVerified: true,
    isFriend: true,
    mode: 'ONLINE',
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
    createdAt: new Date(baseMs).toISOString(),
  };

  return {
    friendTxIds,
    friend1TxIds,
    friend2TxIds,
    onlineDirectTxIds,
    // Friend1+Direct delta = -50; Friend2 delta = +32
    ownerWalletDelta: round2(-50 + f2WalletDelta),
    friendOwedDelta: 60,
    friendIOweDelta: f2IOweDelta,
    localDirectOwedDelta: 18,
    friendContact,
  };
}

/**
 * Edits all 70 direct transactions THREE TIMES (3x) via production endpoints (/api/transactions/edit-direct or /api/transactions/modify-debt),
 * returning exact expected wallet delta change and people balance changes.
 */
async function editAll70ThreeTimes(
  owner: TestUser,
  txs: Transaction[]
): Promise<{ walletDeltaChange: number; owedToMeDelta: number; iOweDelta: number }> {
  let walletDeltaChange = 0;
  let owedToMeDelta = 0;
  let iOweDelta = 0;

  for (const tx of txs) {
    clearRateLimitFor(owner.user.id);
    const origAmt = Number(tx.originalAmount ?? Math.abs(tx.signedAmount || 0));
    const amt1 = round2(origAmt + 4); // Edit 1: +4
    const amt2 = round2(origAmt + 6); // Edit 2: +6
    const amt3 = round2(origAmt + 2); // Edit 3: +2 (three consecutive edits!)

    if (tx.isDirectCashflow) {
      for (const [stepIdx, nextAmt] of [amt1, amt2, amt3].entries()) {
        const eRes = await apiReq()
          .post('/api/transactions/edit-direct')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            mode: 'ONLINE',
            transactionId: tx.id,
            updates: { originalAmount: nextAmt, note: `تعديل ${stepIdx + 1} - ${tx.id}` },
          });
        expect(eRes.status).toBe(200);
      }

      // Note: edit-direct anti-mint guard keeps INCOME walletCash capped at initial serverWalletDelta,
      // dated direct cashflows do not affect walletCash until settled, while undated EXPENSE reflects exact net delta (-2 USD)!
      if (tx.flowType === 'EXPENSE' && !tx.dueDate) {
        walletDeltaChange -= 2;
      }
    } else if (tx.isDirectDebt) {
      for (const [stepIdx, nextAmt] of [amt1, amt2, amt3].entries()) {
        const mRes = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            transactionId: tx.id,
            accountId: owner.user.id,
            actorUsername: owner.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: nextAmt,
            currency: 'USD',
            newNote: `تعديل دين ${stepIdx + 1} - ${tx.id}`,
          });
        expect(mRes.status).toBe(200);
      }

      if (tx.flowType === 'YOU_PAID_THEM' || Number(tx.signedAmount) < 0) {
        walletDeltaChange -= 2;
        owedToMeDelta += 2;
      } else {
        walletDeltaChange += 2;
        iOweDelta += 2;
      }
    }
  }

  return {
    walletDeltaChange: round2(walletDeltaChange),
    owedToMeDelta: round2(owedToMeDelta),
    iOweDelta: round2(iOweDelta),
  };
}

/**
 * Partially settles all settleable txs (direct debts) by ~40%, checks mid-settlement invariants,
 * then settles remaining ~60% in full.
 */
async function settleAllDirectDebtsPartiallyThenFully(
  owner: TestUser,
  settleableTxs: Transaction[],
  expectedCashBefore: number,
  expectedOwedBefore: number,
  expectedIOweBefore: number
): Promise<{ finalExpectedCash: number }> {
  let runningCash = expectedCashBefore;
  let runningOwed = expectedOwedBefore;
  let runningIOwe = expectedIOweBefore;

  // Phase 1: Partial Settlement (~40%)
  for (const tx of settleableTxs) {
    clearRateLimitFor(owner.user.id);
    const totalAmt = typeof tx.remainingAmount === 'number' ? tx.remainingAmount : Number(tx.originalAmount);
    expect(Number.isFinite(totalAmt) && totalAmt > 0).toBe(true);
    const partAmt = round2(totalAmt * 0.4);
    const res = await apiReq()
      .post('/api/transactions/settle-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        username: owner.username,
        transactionId: tx.id,
        debtAmount: partAmt,
        paymentAmount: partAmt,
        paymentCurrency: 'USD',
        clientRepaymentId: `rep_part_${tx.id}`,
      });
    expect(res.status).toBe(200);
    if (tx.flowType === 'YOU_PAID_THEM' || Number(tx.signedAmount) < 0) {
      runningCash = round2(runningCash + partAmt);
      runningOwed = round2(runningOwed - partAmt);
    } else {
      runningCash = round2(runningCash - partAmt);
      runningIOwe = round2(runningIOwe - partAmt);
    }
    expect(Math.abs(Number(res.body.walletCash) - runningCash)).toBeLessThanOrEqual(0.02);
  }

  // Verify mid-settlement /api/sync/restore walletCash & people balances
  const midRest = await restoreLedger(owner);
  expect(Math.abs(Number(midRest.walletCash) - runningCash)).toBeLessThanOrEqual(0.02);
  const midPeople = recalculateAndSummarizeContacts(midRest.contacts || [], midRest.transactions || [], owner.username);
  expect(Math.abs(midPeople.owedToMe - runningOwed)).toBeLessThanOrEqual(0.05);
  expect(Math.abs(midPeople.iOwe - runningIOwe)).toBeLessThanOrEqual(0.05);

  // Phase 2: Full Settlement (remaining balance)
  for (const tx of settleableTxs) {
    clearRateLimitFor(owner.user.id);
    const curTx = (midRest.transactions || []).find((t: any) => t.id === tx.id);
    expect(curTx).toBeTruthy();
    expect(typeof curTx.remainingAmount).toBe('number');
    const remAmt = Number(curTx.remainingAmount);
    expect(remAmt).toBeGreaterThan(0);

    const res = await apiReq()
      .post('/api/transactions/settle-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        username: owner.username,
        transactionId: tx.id,
        debtAmount: remAmt,
        paymentAmount: remAmt,
        paymentCurrency: 'USD',
        clientRepaymentId: `rep_full_${tx.id}`,
      });
    expect(res.status).toBe(200);
    if (tx.flowType === 'YOU_PAID_THEM' || Number(tx.signedAmount) < 0) {
      runningCash = round2(runningCash + remAmt);
      runningOwed = round2(runningOwed - remAmt);
    } else {
      runningCash = round2(runningCash - remAmt);
      runningIOwe = round2(runningIOwe - remAmt);
    }
    expect(Math.abs(Number(res.body.walletCash) - runningCash)).toBeLessThanOrEqual(0.02);
  }

  const endRest = await restoreLedger(owner);
  expect(Math.abs(Number(endRest.walletCash) - runningCash)).toBeLessThanOrEqual(0.02);
  const endPeople = recalculateAndSummarizeContacts(endRest.contacts || [], endRest.transactions || [], owner.username);
  expect(Math.abs(endPeople.owedToMe - Math.max(0, runningOwed))).toBeLessThanOrEqual(0.05);
  expect(Math.abs(endPeople.iOwe - Math.max(0, runningIOwe))).toBeLessThanOrEqual(0.05);

  return { finalExpectedCash: runningCash };
}

async function deleteAllDirectTxsOnline(owner: TestUser, txsToDelete: Transaction[]) {
  let latestCash = 0;
  for (const tx of txsToDelete) {
    clearRateLimitFor(owner.user.id);
    const delRes = await apiReq()
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${owner.token}`)
      .send({
        userId: owner.user.id,
        accountId: owner.user.id,
        mode: 'ONLINE',
        transactionId: tx.id,
      });
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
    latestCash = Number(delRes.body.walletCash);
  }
  return latestCash;
}

export function registerOfflineDirect70ScenariosSuite(part: 1 | 2) {
describe(`Comprehensive 70 Offline-Direct & 70 Contacts E2E Verification (Part ${part}/2 - With and Without +3 Friend / +3 Direct)`, () => {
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

  async function runScenarioCore(
    tag: string,
    modeCfg: {
      scenario: 'CREATE_ONLY' | 'EDIT_3X' | 'EDIT_PARTIAL_FULL' | 'SETTLE_ONLY' | 'DELETE_ONLY' | 'EDIT_SETTLE_DELETE';
      withFriendAndDirectMix: boolean;
    }
  ) {
    const ls = installMemoryLocalStorage();
    try {
      const owner = await createVerifiedUser(`s_${tag}_a`, baseSeed + Math.floor(Math.random() * 90000), 25_000);
      const friend = modeCfg.withFriendAndDirectMix
        ? await createVerifiedUser(`s_${tag}_b`, baseSeed + Math.floor(Math.random() * 90000) + 1, 10_000)
        : null;
      const friend2 = modeCfg.withFriendAndDirectMix
        ? await createVerifiedUser(`s_${tag}_c`, baseSeed + Math.floor(Math.random() * 90000) + 2, 10_000)
        : null;
      if (friend) await connectFriends(owner, friend);
      if (friend2) await connectFriends(owner, friend2);

      // 1. Offline Phase: Create 70 direct transactions in encrypted outbox + persist local ledger
      const debtsOnly = modeCfg.scenario === 'EDIT_PARTIAL_FULL' || modeCfg.scenario === 'SETTLE_ONLY' || modeCfg.scenario === 'EDIT_SETTLE_DELETE';
      const built = build70OfflineDirectBatch(owner, `${tag}_${baseSeed}`, { debtsOnly });
      const offlineTxs = built.items.map((it) => it.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSyncSnapshot = computeOptimisticLedgerSnapshot(
        owner.initialCash,
        built.localContacts,
        offlineTxs,
        owner.username
      );
      expect(preSyncSnapshot.walletCash).toBe(round2(owner.initialCash + built.expectedWalletDelta));
      expect(preSyncSnapshot.owedToMe).toBe(built.expectedOwedToMe);
      expect(preSyncSnapshot.iOwe).toBe(built.expectedIOwe);

      // Persist offline ledger locally and perform 3 cold-cache offline reloads BEFORE restoring internet
      storageService.saveTransactions(offlineTxs, owner.user.id, 'ONLINE');
      storageService.saveContacts(built.localContacts, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(preSyncSnapshot.walletCash, owner.user.id, 'ONLINE');
      verifyOfflineReloads(
        owner,
        70,
        70,
        preSyncSnapshot.walletCash,
        preSyncSnapshot.owedToMe,
        preSyncSnapshot.iOwe,
        offlineIds,
        new Set(),
        built.localContacts.length,
        3
      );

      // 2. Reconnect & Flush 70 offline direct transactions atomically
      const syncBody = await syncOfflineBatchOnline(owner, built);
      let expectedCash = round2(owner.initialCash + built.expectedWalletDelta);
      let expectedOwed = built.expectedOwedToMe;
      let expectedIOwe = built.expectedIOwe;
      expect(Math.abs(Number(syncBody.primaryWalletCash) - expectedCash)).toBeLessThanOrEqual(0.02);

      // 3. Optional ALL 8 bilateral friend types (across friend+friend2) + 3 online direct transactions conflict check
      let mixInfo: Awaited<ReturnType<typeof add3FriendAnd3OnlineDirectTxs>> | null = null;
      let extraMixIds: string[] = [];
      if (friend) {
        // Quick single-round sanity restore right after 70-sync, then apply Mix & run full 15s (6x2.5s) cycle
        await restoreLedger(owner);
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `${tag}_${baseSeed}`, friend2);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      const extraPeers =
        friend && mixInfo
          ? [
              { user: friend, expectedTxIds: mixInfo.friend1TxIds, expectedAbsentTxIds: offlineIds, staleBackupAttempt: { walletCash: friend.initialCash + 9999 } },
              ...(friend2 ? [{ user: friend2, expectedTxIds: mixInfo.friend2TxIds, expectedAbsentTxIds: offlineIds, staleBackupAttempt: { walletCash: friend2.initialCash + 9999 } }] : []),
            ]
          : undefined;

      // Batched Stage 1: Unified 15s (6x2.5s) verification after 70-tx sync (+ Mix when present) + staleBackupAttempt
      let restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        offlineIds,
        new Set(),
        extraMixIds,
        OSCILLATION_ROUNDS,
        OSCILLATION_INTERVAL_MS,
        {
          extraPeers,
          staleBackupAttempt: {
            walletCash: owner.initialCash + 3333,
            contacts: built.localContacts,
            transactions: offlineTxs.slice(0, 5),
          },
        }
      );
      let people = recalculateAndSummarizeContacts(restored.contacts || [], restored.transactions || [], owner.username);
      const target70FromServer = () =>
        ((restored.transactions || []) as Transaction[]).filter((t) => offlineIds.has(t.id));

      // 4. Scenario Actions
      if (modeCfg.scenario === 'EDIT_3X' || modeCfg.scenario === 'EDIT_PARTIAL_FULL' || modeCfg.scenario === 'EDIT_SETTLE_DELETE') {
        const editDelta = await editAll70ThreeTimes(owner, target70FromServer());
        expectedCash = round2(expectedCash + editDelta.walletDeltaChange);
        expectedOwed = round2(expectedOwed + editDelta.owedToMeDelta);
        expectedIOwe = round2(expectedIOwe + editDelta.iOweDelta);

        const minHistMap = new Map<string, number>();
        for (const id of offlineIds) minHistMap.set(id, 3);
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          offlineIds,
          new Set(),
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers,
            expectedMinHistoryTxIds: minHistMap,
            staleBackupAttempt: {
              walletCash: owner.initialCash,
              contacts: restored.contacts || [],
              transactions: offlineTxs,
            },
          }
        );
        people = recalculateAndSummarizeContacts(restored.contacts || [], restored.transactions || [], owner.username);
      }

      if (modeCfg.scenario === 'EDIT_PARTIAL_FULL' || modeCfg.scenario === 'SETTLE_ONLY' || modeCfg.scenario === 'EDIT_SETTLE_DELETE') {
        const settleable = target70FromServer().filter((t) => t.isDirectDebt && !t.settled);
        const sRes = await settleAllDirectDebtsPartiallyThenFully(
          owner,
          settleable,
          expectedCash,
          expectedOwed,
          expectedIOwe
        );
        expectedCash = sRes.finalExpectedCash;
        expectedOwed = mixInfo ? round2(mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta) : 0;
        expectedIOwe = mixInfo ? round2(mixInfo.friendIOweDelta) : 0;
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          offlineIds,
          new Set(),
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers,
            expectedSettledTxIds: new Set(settleable.map((t) => t.id)),
            staleBackupAttempt: {
              walletCash: owner.initialCash,
              contacts: restored.contacts || [],
              transactions: offlineTxs,
            },
          }
        );
      }

      if (modeCfg.scenario === 'DELETE_ONLY' || modeCfg.scenario === 'EDIT_SETTLE_DELETE') {
        await deleteAllDirectTxsOnline(owner, target70FromServer());
        // If deleted before settlement, cash reverts the offline batch delta; if deleted AFTER settlement, cash stays settled (no fake cash!)
        if (modeCfg.scenario === 'DELETE_ONLY') {
          expectedCash = round2(owner.initialCash + (mixInfo ? mixInfo.ownerWalletDelta : 0));
          expectedOwed = mixInfo ? round2(mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta) : 0;
          expectedIOwe = mixInfo ? round2(mixInfo.friendIOweDelta) : 0;
        }
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          new Set(),
          offlineIds,
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers,
            staleBackupAttempt: {
              walletCash: owner.initialCash + 5000,
              contacts: restored.contacts || [],
              transactions: offlineTxs,
            },
          }
        );
        expect(target70FromServer()).toHaveLength(0);
        people = recalculateAndSummarizeContacts(restored.contacts || [], restored.transactions || [], owner.username);
      }

      // 5. If friend exists, verify friend & friend2 ledgers were NEVER polluted by the 70 local direct txs
      //    AND enforce Rule 3 strict 403 delete-lock on confirmed bilateral friend txs on BOTH sides!
      if (friend && mixInfo) {
        for (const [peer, expectedIds] of [
          [friend, mixInfo.friend1TxIds],
          ...(friend2 ? ([[friend2, mixInfo.friend2TxIds]] as const) : []),
        ] as Array<[TestUser, string[]]>) {
          const peerRest = await restoreLedger(peer);
          const fTxs = (peerRest.transactions || []) as Transaction[];
          expect(fTxs.some((t) => offlineIds.has(t.id))).toBe(false);
          expect(fTxs.length).toBe(expectedIds.length);
          for (const fTxId of expectedIds) {
            const ownCopy = (restored.transactions || []).find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            const friendCopy = fTxs.find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            expect(ownCopy).toBeDefined();
            expect(friendCopy).toBeDefined();
            for (const [actor, tid] of [
              [owner, ownCopy.id],
              [peer, friendCopy!.id],
            ] as const) {
              const lockRes = await apiReq()
                .post('/api/transactions/delete-direct')
                .set('Authorization', `Bearer ${actor.token}`)
                .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: tid });
              expect(lockRes.status).toBe(403);
            }
          }
        }
      }
    } finally {
      ls.restore();
    }
  }

  if (part === 1) {
  // --- PART A: Pure 70 Offline Direct Transactions Scenarios (1 through 6) ---
  it('Scenario 1: creates 70 direct transactions offline, restores internet, syncs all 70 with zero drift (15s stability)', async () => {
    await runScenarioCore('sc1', { scenario: 'CREATE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 2: creates 70 direct txs offline, restores internet, edits all 70 three times (3x) cleanly (15s stability)', async () => {
    await runScenarioCore('sc2', { scenario: 'EDIT_3X', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 3: creates 70 direct txs offline, restores internet, edits 3x, settles partially then fully (15s stability)', async () => {
    await runScenarioCore('sc3', { scenario: 'EDIT_PARTIAL_FULL', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 4: creates 70 direct txs offline, restores internet, settles partially then fully (no edits, 15s stability)', async () => {
    await runScenarioCore('sc4', { scenario: 'SETTLE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 5: creates 70 direct txs offline, restores internet, deletes all 70 restoring exact wallet & people balances (15s stability)', async () => {
    await runScenarioCore('sc5', { scenario: 'DELETE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 6: creates 70 direct txs offline, restores internet, edits 3x, settles partially+fully, then deletes all 70 with zero fake cash (15s stability)', async () => {
    await runScenarioCore('sc6', { scenario: 'EDIT_SETTLE_DELETE', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  // --- PART B: Same 6 Scenarios + 3 Bilateral Friend Transactions + 3 Online Direct Transactions ---
  it('Scenario 1B (+3 friend & +3 direct): creates 70 direct txs offline + 3 friend + 3 direct online with zero conflict (15s stability)', async () => {
    await runScenarioCore('sc1b', { scenario: 'CREATE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 2B (+3 friend & +3 direct): edits all 70 three times (3x) cleanly alongside +3 friend & +3 direct (15s stability)', async () => {
    await runScenarioCore('sc2b', { scenario: 'EDIT_3X', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 3B (+3 friend & +3 direct): edits 3x then partial+full settle alongside +3 friend & +3 direct (15s stability)', async () => {
    await runScenarioCore('sc3b', { scenario: 'EDIT_PARTIAL_FULL', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 4B (+3 friend & +3 direct): partial+full settle alongside +3 friend & +3 direct (15s stability)', async () => {
    await runScenarioCore('sc4b', { scenario: 'SETTLE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 5B (+3 friend & +3 direct): deletes all 70 restoring wallet & keeping +3 friend & +3 direct intact (15s stability)', async () => {
    await runScenarioCore('sc5b', { scenario: 'DELETE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 6B (+3 friend & +3 direct): edits 3x, partial+full settle, then deletes all 70 alongside +3 friend & +3 direct (15s stability)', async () => {
    await runScenarioCore('sc6b', { scenario: 'EDIT_SETTLE_DELETE', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);
  }

  // --- PART C: Scenario 7 (70 Contacts + 70 Direct Debts + Lifecycle Modes + Archive x2 + Restore + Delete Variants) ---
  async function run70ContactsLifecycle(
    tag: string,
    deletionMode: 'DELETE_CONTACTS_AFTER_RESTORE' | 'DELETE_TXS_ONLY' | 'DELETE_TXS_THEN_CONTACTS',
    withFriendAndDirectMix: boolean,
    lifecycleMode: 'EDIT_SETTLE_ARCHIVE' | 'SETTLE_ONLY_ARCHIVE' | 'DELETE_TXS_BEFORE_ARCHIVE' = 'EDIT_SETTLE_ARCHIVE'
  ) {
    const ls = installMemoryLocalStorage();
    try {
      const owner = await createVerifiedUser(`c70_${tag}_a`, baseSeed + Math.floor(Math.random() * 90000), 30_000);
      const friend = withFriendAndDirectMix
        ? await createVerifiedUser(`c70_${tag}_b`, baseSeed + Math.floor(Math.random() * 90000) + 1, 10_000)
        : null;
      const friend2 = withFriendAndDirectMix
        ? await createVerifiedUser(`c70_${tag}_c`, baseSeed + Math.floor(Math.random() * 90000) + 2, 10_000)
        : null;
      if (friend) await connectFriends(owner, friend);
      if (friend2) await connectFriends(owner, friend2);

      // 1. Offline: 70 distinct local contacts + 70 direct debts (1 per contact, staying under 75/24h limits)
      const built = build70OfflineDirectBatch(owner, `c70_${tag}_${baseSeed}`, { perContact: true, debtsOnly: true });
      expect(built.localContacts).toHaveLength(70);
      const offlineTxs = built.items.map((x) => x.transaction);
      const localContactIds = new Set(built.localContacts.map((c) => c.id));
      const localTxIds = new Set(offlineTxs.map((t) => t.id));

      const preSync = computeOptimisticLedgerSnapshot(
        owner.initialCash,
        built.localContacts,
        offlineTxs,
        owner.username
      );
      expect(preSync.walletCash).toBe(round2(owner.initialCash + built.expectedWalletDelta));

      // Verify 3 consecutive cold-cache offline reloads BEFORE restoring internet
      storageService.saveTransactions(offlineTxs, owner.user.id, 'ONLINE');
      storageService.saveContacts(built.localContacts, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(preSync.walletCash, owner.user.id, 'ONLINE');
      verifyOfflineReloads(
        owner,
        70,
        70,
        preSync.walletCash,
        preSync.owedToMe,
        preSync.iOwe,
        localTxIds,
        new Set(),
        70,
        3
      );

      // 2. Reconnect & atomic sync
      const syncBody = await syncOfflineBatchOnline(owner, built);
      let expectedCash = round2(owner.initialCash + built.expectedWalletDelta);
      let expectedOwed = built.expectedOwedToMe;
      let expectedIOwe = built.expectedIOwe;
      expect(Math.abs(Number(syncBody.primaryWalletCash) - expectedCash)).toBeLessThanOrEqual(0.02);

      let mixInfo: Awaited<ReturnType<typeof add3FriendAnd3OnlineDirectTxs>> | null = null;
      let extraMixIds: string[] = [];
      if (friend) {
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `c70_${tag}_${baseSeed}`, friend2);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      const archiveExtraPeers =
        friend && mixInfo
          ? [
              { user: friend, expectedTxIds: mixInfo.friend1TxIds, expectedAbsentTxIds: localTxIds, staleBackupAttempt: { walletCash: friend.initialCash + 9999 } },
              ...(friend2 ? [{ user: friend2, expectedTxIds: mixInfo.friend2TxIds, expectedAbsentTxIds: localTxIds, staleBackupAttempt: { walletCash: friend2.initialCash + 9999 } }] : []),
            ]
          : undefined;

      let restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        localTxIds,
        new Set(),
        extraMixIds,
        OSCILLATION_ROUNDS,
        OSCILLATION_INTERVAL_MS,
        {
          expectedPresentContactIds: localContactIds,
          expectedArchivedCount: 0,
          extraPeers: archiveExtraPeers,
          staleBackupAttempt: {
            walletCash: owner.initialCash + 3333,
            contacts: built.localContacts.slice(0, 5),
            transactions: offlineTxs.slice(0, 5),
          },
        }
      );

      // Guard check: archiving MUST be blocked while debts are still active/unsettled (even if opposing debts net to 0.00)
      const sampleActiveContact = (restored.contacts || []).find((c: any) => localContactIds.has(c.id));
      expect(canArchiveContact(sampleActiveContact, restored.transactions || [], owner.username, owner.user.id).allowed).toBe(false);
      const opposingZeroNetCheck = canArchiveContact(
        { ...sampleActiveContact, netBalanceUSD: 0 },
        [
          {
            id: `tx-opp-1-${tag}`,
            contactId: sampleActiveContact.id,
            contactName: sampleActiveContact.name,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
            remainingAmount: 50,
            date: new Date().toISOString(),
          } as Transaction,
          {
            id: `tx-opp-2-${tag}`,
            contactId: sampleActiveContact.id,
            contactName: sampleActiveContact.name,
            signedAmount: 50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'THEY_GAVE_YOU',
            isDirectDebt: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
            remainingAmount: 50,
            date: new Date().toISOString(),
          } as Transaction,
        ],
        owner.username,
        owner.user.id
      );
      expect(opposingZeroNetCheck.allowed).toBe(false);
      expect(opposingZeroNetCheck.hasUnsettledObligation).toBe(true);
      expect(opposingZeroNetCheck.hasNonZeroBalance).toBe(false);

      let txsAlreadyDeleted = false;
      if (lifecycleMode === 'EDIT_SETTLE_ARCHIVE') {
        const editedSet = (restored.transactions || []).filter((t: any) => localTxIds.has(t.id));
        const editDelta = await editAll70ThreeTimes(owner, editedSet);
        expectedCash = round2(expectedCash + editDelta.walletDeltaChange);
        expectedOwed = round2(expectedOwed + editDelta.owedToMeDelta);
        expectedIOwe = round2(expectedIOwe + editDelta.iOweDelta);

        const minHistMap = new Map<string, number>();
        for (const id of localTxIds) minHistMap.set(id, 3);
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          localTxIds,
          new Set(),
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers: archiveExtraPeers,
            expectedPresentContactIds: localContactIds,
            expectedMinHistoryTxIds: minHistMap,
            staleBackupAttempt: {
              walletCash: owner.initialCash,
              contacts: restored.contacts || [],
              transactions: offlineTxs,
            },
          }
        );
      }

      if (lifecycleMode === 'EDIT_SETTLE_ARCHIVE' || lifecycleMode === 'SETTLE_ONLY_ARCHIVE') {
        const settleRes = await settleAllDirectDebtsPartiallyThenFully(
          owner,
          (restored.transactions || []).filter((t: any) => localTxIds.has(t.id)),
          expectedCash,
          expectedOwed,
          expectedIOwe
        );
        expectedCash = settleRes.finalExpectedCash;
      } else if (lifecycleMode === 'DELETE_TXS_BEFORE_ARCHIVE') {
        await deleteAllDirectTxsOnline(
          owner,
          (restored.transactions || []).filter((t: any) => localTxIds.has(t.id))
        );
        expectedCash = round2(owner.initialCash + (mixInfo ? mixInfo.ownerWalletDelta : 0));
        txsAlreadyDeleted = true;
      }

      const postSettleOwed = mixInfo ? round2(mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta) : 0;
      const postSettleIOwe = mixInfo ? round2(mixInfo.friendIOweDelta) : 0;
      restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        postSettleOwed,
        postSettleIOwe,
        txsAlreadyDeleted ? new Set() : localTxIds,
        txsAlreadyDeleted ? localTxIds : new Set(),
        extraMixIds,
        OSCILLATION_ROUNDS,
        OSCILLATION_INTERVAL_MS,
        {
          expectedPresentContactIds: localContactIds,
          expectedSettledTxIds: txsAlreadyDeleted ? undefined : localTxIds,
          expectedArchivedCount: 0,
          extraPeers: archiveExtraPeers,
          staleBackupAttempt: {
            walletCash: owner.initialCash + 3700,
            contacts: built.localContacts.slice(0, 5),
            transactions: offlineTxs.slice(0, 5),
          },
        }
      );

      const sampleZeroContact = (restored.contacts || []).find((c: any) => localContactIds.has(c.id));
      expect(canArchiveContact(sampleZeroContact, restored.transactions || [], owner.username, owner.user.id).allowed).toBe(true);

      // 4. Archive all 70 contacts & their remaining txs TWICE (Archive #1 + 15s check -> Restore -> Archive #2 -> Restore #2 + 15s check)
      const archBaseMs = Date.now() + 500;
      for (let round = 1; round <= 2; round++) {
        const archiveIso = new Date(archBaseMs + (round - 1) * 2000).toISOString();
        const archivedContacts = (restored.contacts || []).map((c: any) =>
          localContactIds.has(c.id)
            ? { ...c, isArchived: true, archivedAt: archiveIso, updatedAt: archiveIso, unarchivedAt: undefined }
            : c
        );
        const archivedTxs = (restored.transactions || []).map((t: any) =>
          localTxIds.has(t.id)
            ? { ...t, isArchived: true, archivedAt: archiveIso, updatedAt: archiveIso, unarchivedAt: undefined }
            : t
        );

        const archRes = await apiReq()
          .post('/api/sync/backup')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            username: owner.username,
            mode: 'ONLINE',
            contacts: archivedContacts,
            transactions: archivedTxs,
          });
        expect(archRes.status).toBe(200);
        if (round === 1) {
          restored = await restoreAndVerifyNoOscillation(
            owner,
            expectedCash,
            postSettleOwed,
            postSettleIOwe,
            txsAlreadyDeleted ? new Set() : localTxIds,
            txsAlreadyDeleted ? localTxIds : new Set(),
            extraMixIds,
            OSCILLATION_ROUNDS,
            OSCILLATION_INTERVAL_MS,
            {
              extraPeers: archiveExtraPeers,
              expectedArchivedContactIds: localContactIds,
              expectedArchivedCount: 70,
              expectedArchivedTxIds: txsAlreadyDeleted ? undefined : localTxIds,
              expectedSettledTxIds: txsAlreadyDeleted ? undefined : localTxIds,
              staleBackupAttempt: {
                walletCash: owner.initialCash + 4000,
                contacts: built.localContacts,
                transactions: txsAlreadyDeleted ? [] : offlineTxs,
              },
            }
          );
        } else {
          restored = await restoreLedger(owner);
        }
        const archivedCount = (restored.contacts || []).filter((c: any) => localContactIds.has(c.id) && c.isArchived).length;
        expect(archivedCount).toBe(70);

        const unarchIso = new Date(archBaseMs + (round - 1) * 2000 + 1000).toISOString();
        const unarchivedContacts = (restored.contacts || []).map((c: any) => {
          if (!localContactIds.has(c.id)) return c;
          const copy = { ...c, isArchived: false, unarchivedAt: unarchIso, updatedAt: unarchIso };
          delete copy.archivedAt;
          return copy;
        });
        const unarchivedTxs = (restored.transactions || []).map((t: any) => {
          if (!localTxIds.has(t.id)) return t;
          const copy = { ...t, isArchived: false, unarchivedAt: unarchIso, updatedAt: unarchIso };
          delete copy.archivedAt;
          return copy;
        });
        const unarchRes = await apiReq()
          .post('/api/sync/backup')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            username: owner.username,
            mode: 'ONLINE',
            contacts: unarchivedContacts,
            transactions: unarchivedTxs,
          });
        expect(unarchRes.status).toBe(200);
        if (round === 2) {
          restored = await restoreAndVerifyNoOscillation(
            owner,
            expectedCash,
            postSettleOwed,
            postSettleIOwe,
            txsAlreadyDeleted ? new Set() : localTxIds,
            txsAlreadyDeleted ? localTxIds : new Set(),
            extraMixIds,
            OSCILLATION_ROUNDS,
            OSCILLATION_INTERVAL_MS,
            {
              extraPeers: archiveExtraPeers,
              expectedPresentContactIds: localContactIds,
              expectedArchivedCount: 0,
              expectedSettledTxIds: txsAlreadyDeleted ? undefined : localTxIds,
              staleBackupAttempt: {
                walletCash: owner.initialCash + 4000,
                contacts: archivedContacts,
                transactions: txsAlreadyDeleted ? [] : archivedTxs,
              },
            }
          );
        } else {
          restored = await restoreLedger(owner);
        }
        const activeCount = (restored.contacts || []).filter((c: any) => localContactIds.has(c.id) && !c.isArchived).length;
        expect(activeCount).toBe(70);
      }

      // 5. Post-Restore Deletion Variants
      const expectedEndOwed = mixInfo ? round2(mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta) : 0;
      const expectedEndIOwe = mixInfo ? round2(mixInfo.friendIOweDelta) : 0;
      if (!txsAlreadyDeleted && (deletionMode === 'DELETE_TXS_ONLY' || deletionMode === 'DELETE_TXS_THEN_CONTACTS')) {
        await deleteAllDirectTxsOnline(
          owner,
          (restored.transactions || []).filter((t: any) => localTxIds.has(t.id))
        );
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedEndOwed,
          expectedEndIOwe,
          new Set(),
          localTxIds,
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers: archiveExtraPeers,
            expectedPresentContactIds: localContactIds,
            expectedArchivedCount: 0,
            staleBackupAttempt: {
              walletCash: owner.initialCash + 4500,
              contacts: restored.contacts || [],
              transactions: offlineTxs,
            },
          }
        );
      }

      if (deletionMode === 'DELETE_CONTACTS_AFTER_RESTORE' || deletionMode === 'DELETE_TXS_THEN_CONTACTS') {
        if (!txsAlreadyDeleted && deletionMode === 'DELETE_CONTACTS_AFTER_RESTORE') {
          await deleteAllDirectTxsOnline(
            owner,
            (restored.transactions || []).filter((t: any) => localTxIds.has(t.id))
          );
        }
        const sampleContact = (restored.contacts || []).find((c: any) => localContactIds.has(c.id));
        const valDel = await apiReq()
          .post('/api/contacts/validate-delete')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            contactId: sampleContact.id,
            contactName: sampleContact.name,
            mode: 'ONLINE',
            isOnlineLocal: true,
            isFriend: false,
            netBalanceUSD: 0,
          });
        expect(valDel.status).toBe(200);
        expect(valDel.body.canDelete).toBe(true);

        const remainingContacts = (restored.contacts || []).filter((c: any) => !localContactIds.has(c.id));
        const remainingTxs = (restored.transactions || []).filter((t: any) => !localTxIds.has(t.id));
        const delContactsRes = await apiReq()
          .post('/api/sync/backup')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            username: owner.username,
            mode: 'ONLINE',
            contacts: remainingContacts,
            transactions: remainingTxs,
            deletedContactIds: Array.from(localContactIds),
            deletedTransactionIds: Array.from(localTxIds),
          });
        expect(delContactsRes.status).toBe(200);

        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedEndOwed,
          expectedEndIOwe,
          new Set(),
          localTxIds,
          extraMixIds,
          OSCILLATION_ROUNDS,
          OSCILLATION_INTERVAL_MS,
          {
            extraPeers: archiveExtraPeers,
            expectedAbsentContactIds: localContactIds,
            expectedArchivedCount: 0,
            staleBackupAttempt: {
              walletCash: owner.initialCash + 5000,
              contacts: built.localContacts,
              transactions: offlineTxs,
            },
          }
        );
      }

      // Final Wallet & People Balances Conservation Check
      expect(Math.abs(Number(restored.walletCash) - expectedCash)).toBeLessThanOrEqual(0.05);
      const finalPeople = recalculateAndSummarizeContacts(restored.contacts || [], restored.transactions || [], owner.username);
      expect(Math.abs(finalPeople.owedToMe - expectedEndOwed)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(finalPeople.iOwe - expectedEndIOwe)).toBeLessThanOrEqual(0.05);

      if (friend && mixInfo) {
        for (const [peer, expectedIds] of [
          [friend, mixInfo.friend1TxIds],
          ...(friend2 ? ([[friend2, mixInfo.friend2TxIds]] as const) : []),
        ] as Array<[TestUser, string[]]>) {
          const peerRest = await restoreLedger(peer);
          const fTxs = (peerRest.transactions || []) as any[];
          expect(fTxs.length).toBe(expectedIds.length);
          for (const fTxId of expectedIds) {
            const ownCopy = (restored.transactions || []).find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            const friendCopy = fTxs.find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            expect(ownCopy).toBeDefined();
            expect(friendCopy).toBeDefined();
            for (const [actor, tid] of [
              [owner, ownCopy.id],
              [peer, friendCopy.id],
            ] as const) {
              const lockRes = await apiReq()
                .post('/api/transactions/delete-direct')
                .set('Authorization', `Bearer ${actor.token}`)
                .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: tid });
              expect(lockRes.status).toBe(403);
            }
          }
        }
      }
    } finally {
      ls.restore();
    }
  }

  async function runOfflineOnlyDeleteScenario(tag: string, withFriendAndDirectMix: boolean) {
    const ls = installMemoryLocalStorage();
    try {
      const owner = await createVerifiedUser(`offdel_${tag}_a`, baseSeed + Math.floor(Math.random() * 90000), 25_000);
      const friend = withFriendAndDirectMix
        ? await createVerifiedUser(`offdel_${tag}_b`, baseSeed + Math.floor(Math.random() * 90000) + 1, 10_000)
        : null;
      const friend2 = withFriendAndDirectMix
        ? await createVerifiedUser(`offdel_${tag}_c`, baseSeed + Math.floor(Math.random() * 90000) + 2, 10_000)
        : null;
      if (friend) await connectFriends(owner, friend);
      if (friend2) await connectFriends(owner, friend2);

      // 1. Create 70 direct txs offline -> 3 cold offline reloads
      const built = build70OfflineDirectBatch(owner, `od_${tag}_${baseSeed}`, { debtsOnly: false });
      const offlineTxs = built.items.map((it) => it.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSync = computeOptimisticLedgerSnapshot(owner.initialCash, built.localContacts, offlineTxs, owner.username);

      storageService.saveTransactions(offlineTxs, owner.user.id, 'ONLINE');
      storageService.saveContacts(built.localContacts, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(preSync.walletCash, owner.user.id, 'ONLINE');
      verifyOfflineReloads(owner, 70, 70, preSync.walletCash, preSync.owedToMe, preSync.iOwe, offlineIds, new Set(), built.localContacts.length, 3);

      // 2. Delete 35 of the 70 queued offline direct txs WHILE STILL OFFLINE (App.tsx:5031), keep 35 queued
      const toDeleteOffline = offlineTxs.slice(0, 35);
      const remainingOffline = offlineTxs.slice(35);
      const deletedIdsOffline = new Set(toDeleteOffline.map((t) => t.id));
      const keptIdsOffline = new Set(remainingOffline.map((t) => t.id));

      storageService.removeOfflineDirectOps(owner.user.id, toDeleteOffline.map((t) => t.id));
      for (const dt of toDeleteOffline) {
        storageService.trackDeletedTransactionKey(dt.id, owner.user.id);
      }
      const postOfflineDelSnapshot = computeOptimisticLedgerSnapshot(
        owner.initialCash,
        built.localContacts,
        remainingOffline,
        owner.username
      );
      storageService.saveTransactions(remainingOffline, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(postOfflineDelSnapshot.walletCash, owner.user.id, 'ONLINE');

      // 3x cold offline reloads after offline deletion BEFORE restoring internet
      verifyOfflineReloads(
        owner,
        35,
        35,
        postOfflineDelSnapshot.walletCash,
        postOfflineDelSnapshot.owedToMe,
        postOfflineDelSnapshot.iOwe,
        keptIdsOffline,
        deletedIdsOffline,
        built.localContacts.length,
        3
      );

      // 3. Restore internet -> flush only the remaining 35 queued txs -> verify deleted 35 NEVER resurrect
      const outbox = storageService.getOfflineDirectOutbox(owner.user.id);
      expect(outbox).toHaveLength(35);
      const syncRes = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.user.id,
          accountId: owner.user.id,
          username: owner.username,
          mode: 'ONLINE',
          items: outbox.map((q) => ({
            opId: q.opId,
            accountId: q.accountId,
            transaction: q.transaction,
            ...(q.localContact ? { localContact: q.localContact } : {}),
          })),
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.appliedCount).toBe(35);
      expect(syncRes.body.rejectedCount).toBe(0);
      storageService.removeOfflineDirectOps(owner.user.id, outbox.map((o) => o.opId));

      let expectedCash = postOfflineDelSnapshot.walletCash;
      let expectedOwed = postOfflineDelSnapshot.owedToMe;
      let expectedIOwe = postOfflineDelSnapshot.iOwe;
      let mixInfo: Awaited<ReturnType<typeof add3FriendAnd3OnlineDirectTxs>> | null = null;
      let extraMixIds: string[] = [];

      if (friend) {
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `od_${tag}_${baseSeed}`, friend2);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      const odExtraPeers =
        friend && mixInfo
          ? [
              { user: friend, expectedTxIds: mixInfo.friend1TxIds, expectedAbsentTxIds: offlineIds, staleBackupAttempt: { walletCash: friend.initialCash + 9999 } },
              ...(friend2 ? [{ user: friend2, expectedTxIds: mixInfo.friend2TxIds, expectedAbsentTxIds: offlineIds, staleBackupAttempt: { walletCash: friend2.initialCash + 9999 } }] : []),
            ]
          : undefined;

      const postOffRest = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        keptIdsOffline,
        deletedIdsOffline,
        extraMixIds,
        OSCILLATION_ROUNDS,
        OSCILLATION_INTERVAL_MS,
        {
          extraPeers: odExtraPeers,
          expectedPresentContactIds: new Set(built.localContacts.map((c) => c.id)),
          staleBackupAttempt: {
            walletCash: owner.initialCash + 7777,
            contacts: built.localContacts,
            transactions: offlineTxs,
          },
        }
      );

      if (friend && mixInfo) {
        for (const [peer, expectedIds] of [
          [friend, mixInfo.friend1TxIds],
          ...(friend2 ? ([[friend2, mixInfo.friend2TxIds]] as const) : []),
        ] as Array<[TestUser, string[]]>) {
          const peerRest = await restoreLedger(peer);
          const fTxs = (peerRest.transactions || []) as any[];
          expect(fTxs.length).toBe(expectedIds.length);
          for (const fTxId of expectedIds) {
            const ownCopy = (postOffRest.transactions || []).find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            const friendCopy = fTxs.find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            expect(ownCopy).toBeDefined();
            expect(friendCopy).toBeDefined();
            for (const [actor, tid] of [
              [owner, ownCopy.id],
              [peer, friendCopy.id],
            ] as const) {
              const lockRes = await apiReq()
                .post('/api/transactions/delete-direct')
                .set('Authorization', `Bearer ${actor.token}`)
                .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: tid });
              expect(lockRes.status).toBe(403);
            }
          }
        }
      }
    } finally {
      ls.restore();
    }
  }

  if (part === 1) {
  it('Scenario 5-OfflineDelete: creates 70 offline -> 3x offline reloads -> deletes 35 while still offline -> 3x offline reloads -> syncs remaining -> 3x online reloads', async () => {
    await runOfflineOnlyDeleteScenario('nomix', false);
  }, TEST_TIMEOUT_MS);

  it('Scenario 5B-OfflineDelete (+3 friend & +3 direct): offline delete before reconnect alongside +3 friend & +3 direct with 3x pre/post reloads', async () => {
    await runOfflineOnlyDeleteScenario('mix', true);
  }, TEST_TIMEOUT_MS);

  it('Scenario 7A (No Mix): 70 contacts + 70 direct debts offline -> 3x reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7a', 'DELETE_CONTACTS_AFTER_RESTORE', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7B (No Mix): 70 contacts + 70 direct debts offline -> 3x reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete 70 txs only -> 15s stability', async () => {
    await run70ContactsLifecycle('7b', 'DELETE_TXS_ONLY', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7C (No Mix): 70 contacts + 70 direct debts offline -> 3x reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete 70 txs then 70 contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7c', 'DELETE_TXS_THEN_CONTACTS', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7D (No Mix): 70 contacts + 70 debts -> 3x reload -> sync -> settle only (no edits) -> archive 2x -> restore -> delete txs then contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7d', 'DELETE_TXS_THEN_CONTACTS', false, 'SETTLE_ONLY_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7E (No Mix): 70 contacts + 70 debts -> 3x reload -> sync -> delete 70 txs -> archive empty contacts 2x -> restore -> delete contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7e', 'DELETE_CONTACTS_AFTER_RESTORE', false, 'DELETE_TXS_BEFORE_ARCHIVE');
  }, TEST_TIMEOUT_MS);
  }

  if (part === 2) {
  it('Scenario 7A-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> 3x reload -> edit 3x -> settle -> archive 2x -> restore -> delete contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7amix', 'DELETE_CONTACTS_AFTER_RESTORE', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7B-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> 3x reload -> edit 3x -> settle -> archive 2x -> restore -> delete txs only -> 15s stability', async () => {
    await run70ContactsLifecycle('7bmix', 'DELETE_TXS_ONLY', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7C-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> 3x reload -> edit 3x -> settle -> archive 2x -> restore -> delete txs then contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7cmix', 'DELETE_TXS_THEN_CONTACTS', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7D-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> 3x reload -> settle only -> archive 2x -> restore -> delete txs then contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7dmix', 'DELETE_TXS_THEN_CONTACTS', true, 'SETTLE_ONLY_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7E-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> 3x reload -> delete 70 txs -> archive 2x -> restore -> delete contacts -> 15s stability', async () => {
    await run70ContactsLifecycle('7emix', 'DELETE_CONTACTS_AFTER_RESTORE', true, 'DELETE_TXS_BEFORE_ARCHIVE');
  }, TEST_TIMEOUT_MS);
  }

  async function run70ContactsOfflineDeleteScenario(tag: string, withFriendAndDirectMix: boolean) {
    const ls = installMemoryLocalStorage();
    try {
      const owner = await createVerifiedUser(`c70od_${tag}_a`, baseSeed + Math.floor(Math.random() * 90000), 30_000);
      const friend = withFriendAndDirectMix
        ? await createVerifiedUser(`c70od_${tag}_b`, baseSeed + Math.floor(Math.random() * 90000) + 1, 10_000)
        : null;
      const friend2 = withFriendAndDirectMix
        ? await createVerifiedUser(`c70od_${tag}_c`, baseSeed + Math.floor(Math.random() * 90000) + 2, 10_000)
        : null;
      if (friend) await connectFriends(owner, friend);
      if (friend2) await connectFriends(owner, friend2);

      // 1. Offline: create 70 distinct local contacts + 70 direct debts -> 3 cold offline reloads
      const built = build70OfflineDirectBatch(owner, `c70od_${tag}_${baseSeed}`, { perContact: true, debtsOnly: true });
      expect(built.localContacts).toHaveLength(70);
      const offlineTxs = built.items.map((x) => x.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSync = computeOptimisticLedgerSnapshot(
        owner.initialCash,
        built.localContacts,
        offlineTxs,
        owner.username
      );

      storageService.saveTransactions(offlineTxs, owner.user.id, 'ONLINE');
      storageService.saveContacts(built.localContacts, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(preSync.walletCash, owner.user.id, 'ONLINE');
      verifyOfflineReloads(
        owner,
        70,
        70,
        preSync.walletCash,
        preSync.owedToMe,
        preSync.iOwe,
        offlineIds,
        new Set(),
        70,
        3
      );

      // 2. While STILL offline: delete 35 offline contact-debts AND remove their now-settled/empty offline contacts
      const toDeleteTxs = offlineTxs.slice(0, 35);
      const keptTxs = offlineTxs.slice(35);
      const deletedTxIds = new Set(toDeleteTxs.map((t) => t.id));
      const keptTxIds = new Set(keptTxs.map((t) => t.id));
      const deletedContactIds = new Set(toDeleteTxs.map((t) => t.contactId));
      const keptContacts = built.localContacts.filter((c) => !deletedContactIds.has(c.id));
      const keptContactIds = new Set(keptContacts.map((c) => c.id));

      storageService.removeOfflineDirectOps(
        owner.user.id,
        toDeleteTxs.map((t) => t.id)
      );
      for (const dt of toDeleteTxs) {
        storageService.trackDeletedTransactionKey(dt.id, owner.user.id);
      }
      for (const dc of built.localContacts.filter((c) => deletedContactIds.has(c.id))) {
        storageService.addDeletedContact(dc.id, dc.name, owner.user.id, 'ONLINE');
      }

      const postOfflineDel = computeOptimisticLedgerSnapshot(
        owner.initialCash,
        keptContacts,
        keptTxs,
        owner.username
      );
      storageService.saveTransactions(keptTxs, owner.user.id, 'ONLINE');
      storageService.saveContacts(keptContacts, owner.user.id, 'ONLINE');
      storageService.saveWalletCash(postOfflineDel.walletCash, owner.user.id, 'ONLINE');

      // 3x cold offline reloads AFTER offline deletion of 35 contact-debts & contacts BEFORE restoring internet
      verifyOfflineReloads(
        owner,
        35,
        35,
        postOfflineDel.walletCash,
        postOfflineDel.owedToMe,
        postOfflineDel.iOwe,
        keptTxIds,
        deletedTxIds,
        35,
        3,
        {
          expectedPresentContactIds: keptContactIds,
          expectedAbsentContactIds: deletedContactIds,
        }
      );

      // 3. Restore internet -> flush only remaining 35 queued contact-debts -> (Mix +6/+3) -> 15s online reloads
      const outbox = storageService.getOfflineDirectOutbox(owner.user.id);
      expect(outbox).toHaveLength(35);
      const syncRes = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.user.id,
          accountId: owner.user.id,
          username: owner.username,
          mode: 'ONLINE',
          items: outbox.map((q) => ({
            opId: q.opId,
            accountId: q.accountId,
            transaction: q.transaction,
            ...(q.localContact ? { localContact: q.localContact } : {}),
          })),
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.appliedCount).toBe(35);
      expect(syncRes.body.rejectedCount).toBe(0);
      storageService.removeOfflineDirectOps(owner.user.id, outbox.map((o) => o.opId));

      const reconnectBackupRes = await apiReq()
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${owner.token}`)
        .send({
          userId: owner.user.id,
          accountId: owner.user.id,
          username: owner.username,
          mode: 'ONLINE',
          contacts: keptContacts,
          transactions: keptTxs,
          walletCash: postOfflineDel.walletCash,
          deletedContactIds: Array.from(deletedContactIds),
          deletedTransactionIds: Array.from(deletedTxIds),
        });
      expect(reconnectBackupRes.status).toBe(200);

      let expectedCash = postOfflineDel.walletCash;
      let expectedOwed = postOfflineDel.owedToMe;
      let expectedIOwe = postOfflineDel.iOwe;
      let mixInfo: Awaited<ReturnType<typeof add3FriendAnd3OnlineDirectTxs>> | null = null;
      let extraMixIds: string[] = [];

      if (friend) {
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `c70od_${tag}_${baseSeed}`, friend2);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      const c70OdExtraPeers =
        friend && mixInfo
          ? [
              { user: friend, expectedTxIds: mixInfo.friend1TxIds, expectedAbsentTxIds: new Set([...deletedTxIds, ...keptTxIds]), staleBackupAttempt: { walletCash: friend.initialCash + 9999 } },
              ...(friend2 ? [{ user: friend2, expectedTxIds: mixInfo.friend2TxIds, expectedAbsentTxIds: new Set([...deletedTxIds, ...keptTxIds]), staleBackupAttempt: { walletCash: friend2.initialCash + 9999 } }] : []),
            ]
          : undefined;

      const finalRestored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        keptTxIds,
        deletedTxIds,
        extraMixIds,
        OSCILLATION_ROUNDS,
        OSCILLATION_INTERVAL_MS,
        {
          extraPeers: c70OdExtraPeers,
          expectedPresentContactIds: keptContactIds,
          expectedAbsentContactIds: deletedContactIds,
          staleBackupAttempt: {
            walletCash: owner.initialCash + 8888,
            contacts: built.localContacts,
            transactions: offlineTxs,
          },
        }
      );

      if (friend && mixInfo) {
        for (const [peer, expectedIds] of [
          [friend, mixInfo.friend1TxIds],
          ...(friend2 ? ([[friend2, mixInfo.friend2TxIds]] as const) : []),
        ] as Array<[TestUser, string[]]>) {
          const peerRest = await restoreLedger(peer);
          const fTxs = (peerRest.transactions || []) as any[];
          expect(fTxs.length).toBe(expectedIds.length);
          for (const fTxId of expectedIds) {
            const ownCopy = (finalRestored.transactions || []).find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            const friendCopy = fTxs.find((t: any) => t.id === fTxId || t.originalTxId === fTxId);
            expect(ownCopy).toBeDefined();
            expect(friendCopy).toBeDefined();
            for (const [actor, tid] of [
              [owner, ownCopy.id],
              [peer, friendCopy.id],
            ] as const) {
              const lockRes = await apiReq()
                .post('/api/transactions/delete-direct')
                .set('Authorization', `Bearer ${actor.token}`)
                .send({ userId: actor.user.id, accountId: actor.user.id, username: actor.username, transactionId: tid });
              expect(lockRes.status).toBe(403);
            }
          }
        }
      }
    } finally {
      ls.restore();
    }
  }

  if (part === 2) {
  it('Scenario 7-OfflineDelete (No Mix): 70 contacts + 70 debts offline -> 3x reload -> deletes 35 offline before reconnect -> 3x reload -> syncs 35 -> 3x online reload', async () => {
    await run70ContactsOfflineDeleteScenario('nomix', false);
  }, TEST_TIMEOUT_MS);

  it('Scenario 7-OfflineDelete-Mix (+3 friend & +3 direct): 70 contacts + 70 debts offline delete alongside +3 friend & +3 direct with 3x pre/post reloads', async () => {
    await run70ContactsOfflineDeleteScenario('mix', true);
  }, TEST_TIMEOUT_MS);
  }
});
}
