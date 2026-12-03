import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import { calculateContactDebtMetrics, canArchiveContact, cleanUsername } from '../src/utils/debtMatching.ts';
import { Contact, Transaction } from '../src/types/index.ts';

const TEST_TIMEOUT_MS = 480_000;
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

async function getBotToken(ua = 'Mozilla/5.0 FairShare-70ScenariosE2E'): Promise<string> {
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
  if (otpReq.body?.code) {
    const ver = await apiReq()
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ email, userId: user.id, otp: otpReq.body.code });
    expect(ver.status).toBe(200);
  }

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
  if (!fr.body?.autoAccepted && fr.body?.request?.id) {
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
  reloadCount = 3
) {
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

    const idSet = new Set(txs.map((t) => t.id));
    for (const reqId of expectedTxIdsPresent) {
      expect(idSet.has(reqId)).toBe(true);
    }
    for (const absId of expectedTxIdsAbsent) {
      expect(idSet.has(absId)).toBe(false);
    }

    const people = summarizePeopleBalances(contacts, txs, owner.username);
    expect(Math.abs(people.owedToMe - expectedOwed)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(people.iOwe - expectedIOwe)).toBeLessThanOrEqual(0.05);
  }
}

/**
 * Verifies ZERO oscillation and ZERO missing transactions across 3 consecutive
 * server restore/poll reloads AFTER internet is restored, checking both the 70 offline direct
 * transactions and any extra (+3 friend + 3 direct) transactions.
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
  intervalMs = OSCILLATION_INTERVAL_MS
) {
  const restores: any[] = [];
  for (let round = 1; round <= reloadCount; round++) {
    if (round > 1 && intervalMs > 0) {
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    clearVaultCacheForTest();
    const [r, frRes, notifRes] = await Promise.all([
      restoreLedger(owner),
      apiReq()
        .get(`/api/friends/requests?username=${encodeURIComponent(owner.username)}&userId=${encodeURIComponent(owner.user.id)}`)
        .set('Authorization', `Bearer ${owner.token}`),
      apiReq()
        .get(`/api/notifications?username=${encodeURIComponent(owner.username)}`)
        .set('Authorization', `Bearer ${owner.token}`),
    ]);
    expect(frRes.status).toBe(200);
    expect(notifRes.status).toBe(200);

    expect(Math.abs(Number(r.walletCash) - expectedCash)).toBeLessThanOrEqual(0.05);
    const txs = (r.transactions || []) as Transaction[];
    const idSet = new Set<string>();
    let remainingSum = 0;
    for (const t of txs) {
      if (t.id) {
        idSet.add(t.id);
        idSet.add(String(t.id).replace(/^tx_mirror_/, ''));
      }
      if (t.originalTxId) {
        idSet.add(t.originalTxId);
      }
      if (!t.settled && t.status !== 'REJECTED') {
        remainingSum += Number(t.remainingAmount ?? t.originalAmount ?? Math.abs(t.signedAmount || 0));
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
    const people = summarizePeopleBalances(r.contacts || [], txs, owner.username);
    expect(Math.abs(people.owedToMe - expectedOwed)).toBeLessThanOrEqual(0.05);
    expect(Math.abs(people.iOwe - expectedIOwe)).toBeLessThanOrEqual(0.05);

    const perContactDigest = people.recalculated
      .map((c: any) => `${c.id}:${round2(Number(c.netBalanceUSD || 0))}:${Boolean(c.isArchived)}`)
      .sort();
    const friendsDigest = ((frRes.body?.friends || []) as any[])
      .map((f: any) => cleanUsername(typeof f === 'string' ? f : f.username || f.id))
      .sort();
    const pendingReqDigest = [
      ...((frRes.body?.incoming || []) as any[]).map((x: any) => `in:${x.id}:${x.status}`),
      ...((frRes.body?.outgoing || []) as any[]).map((x: any) => `out:${x.id}:${x.status}`),
    ].sort();
    const notifDigest = ((notifRes.body?.notifications || []) as any[])
      .map((n: any) => `${n.id}:${Boolean(n.read)}`)
      .sort();

    restores.push({
      ...r,
      __remainingSum: round2(remainingSum),
      __perContactDigest: perContactDigest,
      __friendsDigest: friendsDigest,
      __pendingReqDigest: pendingReqDigest,
      __notifDigest: notifDigest,
    });

    // Mirror browser local vault save & cold reload parity on every online reload
    storageService.saveTransactions(txs, owner.user.id, 'ONLINE');
    storageService.saveContacts(r.contacts || [], owner.user.id, 'ONLINE');
    storageService.saveWalletCash(Number(r.walletCash), owner.user.id, 'ONLINE');
    clearVaultCacheForTest();
    expect(storageService.getTransactions(owner.user.id, 'ONLINE')).toHaveLength(txs.length);
    expect(Math.abs(storageService.getWalletCash(owner.user.id, 'ONLINE') - Number(r.walletCash))).toBeLessThanOrEqual(0.01);
  }

  // Exact value parity across all consecutive server reloads over the 15s window (zero flicker/oscillation)
  const baseline = restores[0];
  const baseContactsArchived = (baseline.contacts || []).filter((c: any) => Boolean(c.isArchived)).length;
  const baseTxsArchived = (baseline.transactions || []).filter((t: any) => Boolean(t.isArchived)).length;
  const baseSettledCount = (baseline.transactions || []).filter((t: any) => Boolean(t.settled)).length;
  for (let i = 1; i < restores.length; i++) {
    expect(Number(restores[i].walletCash)).toBe(Number(baseline.walletCash));
    expect((restores[i].transactions || []).length).toBe((baseline.transactions || []).length);
    expect((restores[i].contacts || []).length).toBe((baseline.contacts || []).length);
    expect((restores[i].contacts || []).filter((c: any) => Boolean(c.isArchived)).length).toBe(baseContactsArchived);
    expect((restores[i].transactions || []).filter((t: any) => Boolean(t.isArchived)).length).toBe(baseTxsArchived);
    expect((restores[i].transactions || []).filter((t: any) => Boolean(t.settled)).length).toBe(baseSettledCount);
    expect(restores[i].__remainingSum).toBe(baseline.__remainingSum);
    expect(restores[i].__perContactDigest).toEqual(baseline.__perContactDigest);
    expect(restores[i].__friendsDigest).toEqual(baseline.__friendsDigest);
    expect(restores[i].__pendingReqDigest).toEqual(baseline.__pendingReqDigest);
    expect(restores[i].__notifDigest).toEqual(baseline.__notifDigest);
  }
  return restores[restores.length - 1];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function recalculateContactBalances(contacts: Contact[], txs: Transaction[], ownerUsername: string): Contact[] {
  const myUser = cleanUsername(ownerUsername);
  return (contacts || []).map((c) => ({
    ...c,
    ...calculateContactDebtMetrics(c, txs, myUser),
  }));
}

function summarizePeopleBalances(contacts: Contact[], txs: Transaction[], ownerUsername: string) {
  const recalculated = recalculateContactBalances(contacts, txs, ownerUsername);
  let owedToMe = 0; // sum of |netBalanceUSD| where netBalanceUSD < 0
  let iOwe = 0; // sum of netBalanceUSD where netBalanceUSD > 0
  for (const c of recalculated) {
    const nb = Number(c.netBalanceUSD || 0);
    if (nb < -0.001) owedToMe += Math.abs(nb);
    else if (nb > 0.001) iOwe += nb;
  }
  return {
    recalculated,
    owedToMe: round2(owedToMe),
    iOwe: round2(iOwe),
  };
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
      ? (['LEND', 'BORROW', 'DATED_LEND', 'DATED_BORROW'][i % 4] as string)
      : (['EXPENSE', 'INCOME', 'DATED_EXPENSE', 'DATED_INCOME', 'LEND', 'BORROW', 'DATED_LEND', 'DATED_BORROW'][i % 8] as string);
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
    } else if (kind === 'LEND' || kind === 'DATED_LEND') {
      const isDated = kind === 'DATED_LEND';
      // Dedicated shared creditor contacts s1..s3 (never mixed with BORROW so per-contact balances never cross-cancel)
      const targetC = contact || sharedContacts[i % 3];
      if (!contactMap.has(targetC.id)) contactMap.set(targetC.id, targetC);
      attachedContact = targetC;
      expectedWalletDelta -= amt;
      expectedOwedToMe += amt;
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
        ...(isDated ? { dueDate: futureDueIso } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDated ? `دين لك بأجل أوفلاين ${i}` : `دين لك أوفلاين ${i}`,
      };
    } else {
      const isDated = kind === 'DATED_BORROW';
      // Dedicated shared debtor contacts s4..s5
      const targetC = contact || sharedContacts[3 + (i % 2)];
      if (!contactMap.has(targetC.id)) contactMap.set(targetC.id, targetC);
      attachedContact = targetC;
      expectedWalletDelta += amt;
      expectedIOwe += amt;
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
        ...(isDated ? { dueDate: futureDueIso } : {}),
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: amt,
        date: txIso,
        createdAt: txIso,
        updatedAt: txIso,
        offlinePendingSync: true,
        note: isDated ? `دين عليك بأجل أوفلاين ${i}` : `دين عليك أوفلاين ${i}`,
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

function computeLocalOptimisticSnapshot(
  initialCash: number,
  localContacts: Contact[],
  txs: Transaction[],
  ownerUsername: string
) {
  let wallet = initialCash;
  for (const tx of txs) {
    if (tx.isDirectCashflow && !tx.dueDate) {
      wallet += Number(tx.signedAmount || 0);
    } else if (tx.isDirectDebt && !tx.settled) {
      wallet += Number(tx.signedAmount || 0);
    }
  }
  const people = summarizePeopleBalances(localContacts, txs, ownerUsername);
  return {
    walletCash: round2(wallet),
    owedToMe: people.owedToMe,
    iOwe: people.iOwe,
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
 * Adds 3 bilateral friend debts (A->B lend 30, B->A lend 20 confirmed by A, A->B lend 15) +
 * 3 online direct transactions (direct expense 12, direct income 25, direct debt lend 18)
 * returning exact deltas to assert zero conflict and zero wallet drift.
 */
async function add3FriendAnd3OnlineDirectTxs(
  owner: TestUser,
  friend: TestUser,
  tag: string
): Promise<{
  friendTxIds: string[];
  onlineDirectTxIds: string[];
  ownerWalletDelta: number;
  friendOwedDelta: number;
  friendIOweDelta: number;
  localDirectOwedDelta: number;
  friendContact: Contact;
}> {
  const baseMs = Date.now() - 60_000;
  const friendTxIds: string[] = [];
  const onlineDirectTxIds: string[] = [];

  // 3 bilateral friend transactions
  // F1: owner lends friend 30 USD -> owner wallet -30, friend owes owner +30
  clearRateLimitFor(owner.user.id);
  clearRateLimitFor(friend.user.id);
  const f1Id = `tx-fr1-${tag}`;
  const f1Create = await apiReq()
    .post('/api/transactions/create-online')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      senderUserId: owner.user.id,
      senderUsername: owner.username,
      senderName: owner.user.name,
      targetUsername: friend.username,
      transaction: {
        id: f1Id,
        contactName: friend.username,
        originalAmount: 30,
        signedAmount: -30,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        mode: 'ONLINE',
        date: new Date(baseMs).toISOString(),
      },
    });
  expect(f1Create.status).toBeLessThan(400);
  const f1Conf = await apiReq()
    .post('/api/transactions/respond-online')
    .set('Authorization', `Bearer ${friend.token}`)
    .send({ responderUsername: friend.username, senderUsername: owner.username, actionType: 'CONFIRM', transactionId: f1Id });
  expect(f1Conf.status).toBe(200);
  friendTxIds.push(f1Id);

  // F2: owner lends friend 40 USD -> owner wallet -40, friend owes owner +40
  const f2Id = `tx-fr2-${tag}`;
  const f2Create = await apiReq()
    .post('/api/transactions/create-online')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({
      senderUserId: owner.user.id,
      senderUsername: owner.username,
      senderName: owner.user.name,
      targetUsername: friend.username,
      transaction: {
        id: f2Id,
        contactName: friend.username,
        originalAmount: 40,
        signedAmount: -40,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        mode: 'ONLINE',
        date: new Date(baseMs + 20_000).toISOString(),
      },
    });
  expect(f2Create.status).toBeLessThan(400);
  const f2Conf = await apiReq()
    .post('/api/transactions/respond-online')
    .set('Authorization', `Bearer ${friend.token}`)
    .send({ responderUsername: friend.username, senderUsername: owner.username, actionType: 'CONFIRM', transactionId: f2Id });
  expect(f2Conf.status).toBe(200);
  friendTxIds.push(f2Id);

  // F3: friend lends owner 20 USD -> owner confirms -> owner wallet +20, owner owes friend +20 (net with friend: +50 owed to owner)
  const f3Id = `tx-fr3-${tag}`;
  const f3Create = await apiReq()
    .post('/api/transactions/create-online')
    .set('Authorization', `Bearer ${friend.token}`)
    .send({
      senderUserId: friend.user.id,
      senderUsername: friend.username,
      senderName: friend.user.name,
      targetUsername: owner.username,
      transaction: {
        id: f3Id,
        contactName: owner.username,
        originalAmount: 20,
        signedAmount: -20,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        mode: 'ONLINE',
        date: new Date(baseMs + 40_000).toISOString(),
      },
    });
  expect(f3Create.status).toBeLessThan(400);
  const f3Conf = await apiReq()
    .post('/api/transactions/respond-online')
    .set('Authorization', `Bearer ${owner.token}`)
    .send({ responderUsername: owner.username, senderUsername: friend.username, actionType: 'CONFIRM', transactionId: f3Id });
  expect(f3Conf.status).toBe(200);
  friendTxIds.push(f3Id);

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
    onlineDirectTxIds,
    // Wallet delta: -30 -40 +20 (friend) -12 +25 -18 (direct online) = -55
    ownerWalletDelta: -55,
    // Net friend balance: -30 -40 +20 = -50 -> owner is owed 50 by friend
    friendOwedDelta: 50,
    friendIOweDelta: 0,
    // Direct online debt d3 lends 18
    localDirectOwedDelta: 18,
    friendContact,
  };
}

/**
 * Edits all 70 direct transactions THREE TIMES (>2 edits) via production endpoints (/api/transactions/edit-direct or /api/transactions/modify-debt),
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
    const amt2 = round2(origAmt + 2); // Edit 2: +2
    const amt3 = round2(origAmt + 3); // Edit 3: +3 (>2 full edits!)

    if (tx.isDirectCashflow) {
      for (const [idxEdit, targetAmt] of [amt1, amt2, amt3].entries()) {
        const er = await apiReq()
          .post('/api/transactions/edit-direct')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            userId: owner.user.id,
            accountId: owner.user.id,
            mode: 'ONLINE',
            transactionId: tx.id,
            updates: { originalAmount: targetAmt, note: `تعديل ${idxEdit + 1} - ${tx.id}` },
          });
        expect(er.status).toBe(200);
      }

      // Note: edit-direct anti-mint guard keeps INCOME walletCash capped at initial serverWalletDelta,
      // dated direct cashflows do not affect walletCash until settled, while undated EXPENSE reflects exact net delta (-3 USD)!
      if (tx.flowType === 'EXPENSE' && !tx.dueDate) {
        walletDeltaChange -= 3;
      }
    } else if (tx.isDirectDebt) {
      for (const [idxEdit, targetAmt] of [amt1, amt2, amt3].entries()) {
        const mr = await apiReq()
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${owner.token}`)
          .send({
            transactionId: tx.id,
            accountId: owner.user.id,
            actorUsername: owner.username,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: targetAmt,
            currency: 'USD',
            newNote: `تعديل دين ${idxEdit + 1} - ${tx.id}`,
          });
        expect(mr.status).toBe(200);
      }

      if (tx.flowType === 'YOU_PAID_THEM' || Number(tx.signedAmount) < 0) {
        walletDeltaChange -= 3;
        owedToMeDelta += 3;
      } else {
        walletDeltaChange += 3;
        iOweDelta += 3;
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
    const totalAmt = Number(tx.remainingAmount ?? tx.originalAmount ?? Math.abs(tx.signedAmount));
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
  const midPeople = summarizePeopleBalances(midRest.contacts || [], midRest.transactions || [], owner.username);
  expect(Math.abs(midPeople.owedToMe - runningOwed)).toBeLessThanOrEqual(0.05);
  expect(Math.abs(midPeople.iOwe - runningIOwe)).toBeLessThanOrEqual(0.05);

  // Phase 2: Full Settlement (remaining balance)
  for (const tx of settleableTxs) {
    clearRateLimitFor(owner.user.id);
    const curTx = (midRest.transactions || []).find((t: any) => t.id === tx.id);
    const remAmt = Number(curTx?.remainingAmount ?? 0);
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
  const endPeople = summarizePeopleBalances(endRest.contacts || [], endRest.transactions || [], owner.username);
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

describe('Comprehensive 70 Offline-Direct & 70 Contacts E2E Verification (With and Without +3 Friend / +3 Direct)', () => {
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
      if (friend) await connectFriends(owner, friend);

      // 1. Offline Phase: Create 70 direct transactions in encrypted outbox + persist local ledger
      const debtsOnly = modeCfg.scenario === 'EDIT_PARTIAL_FULL' || modeCfg.scenario === 'SETTLE_ONLY' || modeCfg.scenario === 'EDIT_SETTLE_DELETE';
      const built = build70OfflineDirectBatch(owner, `${tag}_${baseSeed}`, { debtsOnly });
      const offlineTxs = built.items.map((it) => it.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSyncSnapshot = computeLocalOptimisticSnapshot(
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

      // Immediate post-sync verification, followed by optional +3/+3 Mix, then unified 15s (6x2.5s) stability cycle
      const immediateRest = await restoreLedger(owner);
      expect(Math.abs(Number(immediateRest.walletCash) - expectedCash)).toBeLessThanOrEqual(0.02);

      // 3. Optional "+3 bilateral friend transactions + 3 online direct transactions" conflict check
      let mixInfo: Awaited<ReturnType<typeof add3FriendAnd3OnlineDirectTxs>> | null = null;
      let extraMixIds: string[] = [];
      if (friend) {
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `${tag}_${baseSeed}`);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      let restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        offlineIds,
        new Set(),
        extraMixIds
      );
      let people = summarizePeopleBalances(restored.contacts || [], restored.transactions || [], owner.username);
      const target70FromServer = () =>
        ((restored.transactions || []) as Transaction[]).filter((t) => offlineIds.has(t.id));

      // 4. Scenario Actions
      if (modeCfg.scenario === 'EDIT_3X' || modeCfg.scenario === 'EDIT_PARTIAL_FULL' || modeCfg.scenario === 'EDIT_SETTLE_DELETE') {
        const editDelta = await editAll70ThreeTimes(owner, target70FromServer());
        expectedCash = round2(expectedCash + editDelta.walletDeltaChange);
        expectedOwed = round2(expectedOwed + editDelta.owedToMeDelta);
        expectedIOwe = round2(expectedIOwe + editDelta.iOweDelta);

        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          offlineIds,
          new Set(),
          extraMixIds
        );
        people = summarizePeopleBalances(restored.contacts || [], restored.transactions || [], owner.username);
        for (const t of target70FromServer()) {
          expect(Array.isArray(t.amountModificationHistory)).toBe(true);
          expect(t.amountModificationHistory!.length).toBeGreaterThanOrEqual(3);
        }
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
          extraMixIds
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
          extraMixIds
        );
        expect(target70FromServer()).toHaveLength(0);
        people = summarizePeopleBalances(restored.contacts || [], restored.transactions || [], owner.username);
      }

      // 5. If friend exists, verify friend's ledger was NEVER polluted by the 70 local direct txs
      if (friend && mixInfo) {
        const friendRest = await restoreLedger(friend);
        const fTxs = (friendRest.transactions || []) as Transaction[];
        expect(fTxs.some((t) => offlineIds.has(t.id))).toBe(false);
        expect(fTxs.length).toBe(3);
      }
    } finally {
      ls.restore();
    }
  }

  // --- PART A: Pure 70 Offline Direct Transactions Scenarios (1 through 6) ---
  it('Scenario 1: creates 70 direct transactions offline, restores internet, syncs all 70 with 15s (6x2.5s) stability', async () => {
    await runScenarioCore('sc1', { scenario: 'CREATE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 2: creates 70 direct txs offline, restores internet, edits all 70 three times (3x) cleanly + 15s stability', async () => {
    await runScenarioCore('sc2', { scenario: 'EDIT_3X', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 3: creates 70 direct txs offline, restores internet, edits 3x, settles partially then fully + 15s stability', async () => {
    await runScenarioCore('sc3', { scenario: 'EDIT_PARTIAL_FULL', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 4: creates 70 direct txs offline, restores internet, settles partially then fully (no edits) + 15s stability', async () => {
    await runScenarioCore('sc4', { scenario: 'SETTLE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 5: creates 70 direct txs offline, restores internet, deletes all 70 restoring exact wallet & people balances + 15s stability', async () => {
    await runScenarioCore('sc5', { scenario: 'DELETE_ONLY', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  it('Scenario 6: creates 70 direct txs offline, restores internet, edits 3x, settles partially+fully, then deletes all 70 with zero fake cash + 15s stability', async () => {
    await runScenarioCore('sc6', { scenario: 'EDIT_SETTLE_DELETE', withFriendAndDirectMix: false });
  }, TEST_TIMEOUT_MS);

  // --- PART B: Same 6 Scenarios + 3 Bilateral Friend Transactions + 3 Online Direct Transactions ---
  it('Scenario 1B (+3 friend & +3 direct): creates 70 direct txs offline + 3 friend + 3 direct online with zero conflict + 15s stability', async () => {
    await runScenarioCore('sc1b', { scenario: 'CREATE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 2B (+3 friend & +3 direct): edits all 70 three times (3x) cleanly alongside +3 friend & +3 direct + 15s stability', async () => {
    await runScenarioCore('sc2b', { scenario: 'EDIT_3X', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 3B (+3 friend & +3 direct): edits 3x then partial+full settle alongside +3 friend & +3 direct + 15s stability', async () => {
    await runScenarioCore('sc3b', { scenario: 'EDIT_PARTIAL_FULL', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 4B (+3 friend & +3 direct): partial+full settle alongside +3 friend & +3 direct + 15s stability', async () => {
    await runScenarioCore('sc4b', { scenario: 'SETTLE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 5B (+3 friend & +3 direct): deletes all 70 restoring wallet & keeping +3 friend & +3 direct intact + 15s stability', async () => {
    await runScenarioCore('sc5b', { scenario: 'DELETE_ONLY', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

  it('Scenario 6B (+3 friend & +3 direct): edits 3x, partial+full settle, then deletes all 70 alongside +3 friend & +3 direct + 15s stability', async () => {
    await runScenarioCore('sc6b', { scenario: 'EDIT_SETTLE_DELETE', withFriendAndDirectMix: true });
  }, TEST_TIMEOUT_MS);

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
      if (friend) await connectFriends(owner, friend);

      // 1. Offline: 70 distinct local contacts + 70 direct debts (1 per contact, staying under 75/24h limits)
      const built = build70OfflineDirectBatch(owner, `c70_${tag}_${baseSeed}`, { perContact: true, debtsOnly: true });
      expect(built.localContacts).toHaveLength(70);
      const offlineTxs = built.items.map((x) => x.transaction);
      const localContactIds = new Set(built.localContacts.map((c) => c.id));
      const localTxIds = new Set(offlineTxs.map((t) => t.id));

      const preSync = computeLocalOptimisticSnapshot(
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
        mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `c70_${tag}_${baseSeed}`);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      let restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        localTxIds,
        new Set(),
        extraMixIds
      );
      expect((restored.contacts || []).filter((c: any) => localContactIds.has(c.id))).toHaveLength(70);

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
        const editDelta = await editAll70ThreeTimes(
          owner,
          (restored.transactions || []).filter((t: any) => localTxIds.has(t.id))
        );
        expectedCash = round2(expectedCash + editDelta.walletDeltaChange);
        expectedOwed = round2(expectedOwed + editDelta.owedToMeDelta);
        expectedIOwe = round2(expectedIOwe + editDelta.iOweDelta);

        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          expectedOwed,
          expectedIOwe,
          localTxIds,
          new Set(),
          extraMixIds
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
        extraMixIds
      );

      const sampleZeroContact = (restored.contacts || []).find((c: any) => localContactIds.has(c.id));
      expect(canArchiveContact(sampleZeroContact, restored.transactions || [], owner.username, owner.user.id).allowed).toBe(true);

      // 4. Archive all 70 contacts & their remaining txs TWICE (Archive -> 3x Reload -> Restore -> 3x Reload)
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
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          postSettleOwed,
          postSettleIOwe,
          txsAlreadyDeleted ? new Set() : localTxIds,
          txsAlreadyDeleted ? localTxIds : new Set(),
          extraMixIds
        );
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
        restored = await restoreAndVerifyNoOscillation(
          owner,
          expectedCash,
          postSettleOwed,
          postSettleIOwe,
          txsAlreadyDeleted ? new Set() : localTxIds,
          txsAlreadyDeleted ? localTxIds : new Set(),
          extraMixIds
        );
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
          extraMixIds
        );
        expect((restored.contacts || []).filter((c: any) => localContactIds.has(c.id))).toHaveLength(70);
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
          extraMixIds
        );
        expect((restored.contacts || []).filter((c: any) => localContactIds.has(c.id))).toHaveLength(0);
      }

      // Final Wallet & People Balances Conservation Check
      expect(Math.abs(Number(restored.walletCash) - expectedCash)).toBeLessThanOrEqual(0.05);
      const finalPeople = summarizePeopleBalances(restored.contacts || [], restored.transactions || [], owner.username);
      expect(Math.abs(finalPeople.owedToMe - expectedEndOwed)).toBeLessThanOrEqual(0.05);
      expect(Math.abs(finalPeople.iOwe - expectedEndIOwe)).toBeLessThanOrEqual(0.05);

      if (friend) {
        const friendRest = await restoreLedger(friend);
        expect((friendRest.transactions || []).length).toBe(3);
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
      if (friend) await connectFriends(owner, friend);

      // 1. Create 70 direct txs offline -> 3 cold offline reloads
      const built = build70OfflineDirectBatch(owner, `od_${tag}_${baseSeed}`, { debtsOnly: false });
      const offlineTxs = built.items.map((it) => it.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSync = computeLocalOptimisticSnapshot(owner.initialCash, built.localContacts, offlineTxs, owner.username);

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
      const postOfflineDelSnapshot = computeLocalOptimisticSnapshot(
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
      let extraMixIds: string[] = [];

      if (friend) {
        const mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `od_${tag}_${baseSeed}`);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        keptIdsOffline,
        deletedIdsOffline,
        extraMixIds
      );
    } finally {
      ls.restore();
    }
  }

  it('Scenario 5-OfflineDelete: creates 70 offline -> 3x offline reloads -> deletes 35 while still offline -> 3x offline reloads -> syncs remaining -> 15s (6x2.5s) online reloads', async () => {
    await runOfflineOnlyDeleteScenario('nomix', false);
  }, TEST_TIMEOUT_MS);

  it('Scenario 5B-OfflineDelete (+3 friend & +3 direct): offline delete before reconnect alongside +3 friend & +3 direct with 3x offline + 15s online reloads', async () => {
    await runOfflineOnlyDeleteScenario('mix', true);
  }, TEST_TIMEOUT_MS);

  it('Scenario 7A (No Mix): 70 contacts + 70 direct debts offline -> 3x offline reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7a', 'DELETE_CONTACTS_AFTER_RESTORE', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7B (No Mix): 70 contacts + 70 direct debts offline -> 3x offline reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete 70 txs only -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7b', 'DELETE_TXS_ONLY', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7C (No Mix): 70 contacts + 70 direct debts offline -> 3x offline reload -> sync -> edit 3x -> settle -> archive 2x -> restore -> delete 70 txs then 70 contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7c', 'DELETE_TXS_THEN_CONTACTS', false, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7D (No Mix): 70 contacts + 70 debts -> 3x offline reload -> sync -> settle only (no edits) -> archive 2x -> restore -> delete txs then contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7d', 'DELETE_TXS_THEN_CONTACTS', false, 'SETTLE_ONLY_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7E (No Mix): 70 contacts + 70 debts -> 3x offline reload -> sync -> delete 70 txs -> archive empty contacts 2x -> restore -> delete contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7e', 'DELETE_CONTACTS_AFTER_RESTORE', false, 'DELETE_TXS_BEFORE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7A-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> edit 3x -> settle -> archive 2x -> restore -> delete contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7amix', 'DELETE_CONTACTS_AFTER_RESTORE', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7B-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> edit 3x -> settle -> archive 2x -> restore -> delete txs only -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7bmix', 'DELETE_TXS_ONLY', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7C-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> edit 3x -> settle -> archive 2x -> restore -> delete txs then contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7cmix', 'DELETE_TXS_THEN_CONTACTS', true, 'EDIT_SETTLE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7D-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> settle only -> archive 2x -> restore -> delete txs then contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7dmix', 'DELETE_TXS_THEN_CONTACTS', true, 'SETTLE_ONLY_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  it('Scenario 7E-Mix (+3 friend & +3 direct): 70 contacts + 70 debts + mix -> delete 70 txs -> archive 2x -> restore -> delete contacts -> 15s phase reloads', async () => {
    await run70ContactsLifecycle('7emix', 'DELETE_CONTACTS_AFTER_RESTORE', true, 'DELETE_TXS_BEFORE_ARCHIVE');
  }, TEST_TIMEOUT_MS);

  async function run70ContactsOfflineDeleteScenario(tag: string, withFriendAndDirectMix: boolean) {
    const ls = installMemoryLocalStorage();
    try {
      const owner = await createVerifiedUser(`c70od_${tag}_a`, baseSeed + Math.floor(Math.random() * 90000), 30_000);
      const friend = withFriendAndDirectMix
        ? await createVerifiedUser(`c70od_${tag}_b`, baseSeed + Math.floor(Math.random() * 90000) + 1, 10_000)
        : null;
      if (friend) await connectFriends(owner, friend);

      // 1. Offline: create 70 distinct local contacts + 70 direct debts -> 3 cold offline reloads
      const built = build70OfflineDirectBatch(owner, `c70od_${tag}_${baseSeed}`, { perContact: true, debtsOnly: true });
      expect(built.localContacts).toHaveLength(70);
      const offlineTxs = built.items.map((x) => x.transaction);
      const offlineIds = new Set(offlineTxs.map((t) => t.id));
      const preSync = computeLocalOptimisticSnapshot(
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

      const postOfflineDel = computeLocalOptimisticSnapshot(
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
        3
      );
      clearVaultCacheForTest();
      const postDelLocalContacts = storageService.getContacts(owner.user.id, 'ONLINE');
      expect(postDelLocalContacts.filter((c) => keptContactIds.has(c.id))).toHaveLength(35);
      expect(postDelLocalContacts.some((c) => deletedContactIds.has(c.id))).toBe(false);

      // 3. Restore internet -> flush only remaining 35 queued contact-debts -> (Mix +3/+3) -> 3x online reloads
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

      let expectedCash = postOfflineDel.walletCash;
      let expectedOwed = postOfflineDel.owedToMe;
      let expectedIOwe = postOfflineDel.iOwe;
      let extraMixIds: string[] = [];

      if (friend) {
        const mixInfo = await add3FriendAnd3OnlineDirectTxs(owner, friend, `c70od_${tag}_${baseSeed}`);
        extraMixIds = [...mixInfo.friendTxIds, ...mixInfo.onlineDirectTxIds];
        expectedCash = round2(expectedCash + mixInfo.ownerWalletDelta);
        expectedOwed = round2(expectedOwed + mixInfo.friendOwedDelta + mixInfo.localDirectOwedDelta);
        expectedIOwe = round2(expectedIOwe + mixInfo.friendIOweDelta);
      }

      const restored = await restoreAndVerifyNoOscillation(
        owner,
        expectedCash,
        expectedOwed,
        expectedIOwe,
        keptTxIds,
        deletedTxIds,
        extraMixIds
      );
      expect((restored.contacts || []).filter((c: any) => keptContactIds.has(c.id))).toHaveLength(35);
      expect((restored.contacts || []).some((c: any) => deletedContactIds.has(c.id))).toBe(false);

      if (friend) {
        const friendRest = await restoreLedger(friend);
        expect((friendRest.transactions || []).length).toBe(3);
      }
    } finally {
      ls.restore();
    }
  }

  it('Scenario 7-OfflineDelete (No Mix): 70 contacts + 70 debts offline -> 3x reload -> deletes 35 offline before reconnect -> 3x reload -> syncs 35 -> 3x online reload', async () => {
    await run70ContactsOfflineDeleteScenario('nomix', false);
  }, TEST_TIMEOUT_MS);

  it('Scenario 7-OfflineDelete-Mix (+3 friend & +3 direct): 70 contacts + 70 debts offline delete alongside +3 friend & +3 direct with 3x pre/post reloads', async () => {
    await run70ContactsOfflineDeleteScenario('mix', true);
  }, TEST_TIMEOUT_MS);
});
