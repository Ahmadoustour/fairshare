import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import { storageService, clearVaultCacheForTest } from '../src/services/storageService.ts';
import { convertBetweenCurrencies, roundCurrencyAmount } from '../src/utils/currencyRates.ts';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge.ts';
import { canArchiveContact } from '../src/utils/debtMatching.ts';
import { Transaction, Contact } from '../src/types/index.ts';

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
    restore: () => {
      (globalThis as any).localStorage = origLs;
      clearVaultCacheForTest();
    },
  };
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-ClientFixes'): Promise<string> {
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

async function createVerifiedUser(prefix: string, seed: number, initialCash = 1_000) {
  const username = `${prefix}_${seed}`.toLowerCase();
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-ClientFixes')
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

describe('Client & Server Regression Fixes for Direct Cashflow, Dated Reload, Contact Delete, and Quick Settle', () => {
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

  it('1. edit-direct returns authoritative walletCash on INCOME & EXPENSE edits with zero restore oscillation', async () => {
    const u = await createVerifiedUser('cf_edit', baseSeed + 1, 1_000);
    txWriteRateLimitStore.delete(`txw:sub:${u.user.id.toLowerCase()}`);

    const incId = `tx-inc-edit-${baseSeed}`;
    const expId = `tx-exp-edit-${baseSeed}`;

    const cInc = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: incId,
          contactId: 'c-cashflow',
          contactName: 'عائد مباشر',
          signedAmount: 10,
          originalAmount: 10,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isDirectCashflow: true,
          category: 'Salary & Bonus',
          date: new Date().toISOString(),
        },
      });
    expect(cInc.status).toBe(200);
    expect(cInc.body.walletCash).toBe(1_010);

    const cExp = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: expId,
          contactId: 'c-cashflow',
          contactName: 'مصروف مباشر',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'Groceries',
          date: new Date().toISOString(),
        },
      });
    expect(cExp.status).toBe(200);
    expect(cExp.body.walletCash).toBe(1_000);

    // Edit INCOME 10 -> 14 -> 12: server anti-mint guard keeps walletCash capped at 1000 and returns walletCash
    const eInc1 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: incId,
        updates: { originalAmount: 14, note: 'تعديل 1' },
      });
    expect(eInc1.status).toBe(200);
    expect(eInc1.body.walletCash).toBe(1_000);

    const eInc2 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: incId,
        updates: { originalAmount: 12, note: 'تعديل 2' },
      });
    expect(eInc2.status).toBe(200);
    expect(eInc2.body.walletCash).toBe(1_000);

    // Edit EXPENSE 10 -> 14 -> 12: net delta -2
    const eExp1 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: expId,
        updates: { originalAmount: 14, note: 'تعديل مصروف 1' },
      });
    expect(eExp1.status).toBe(200);
    expect(eExp1.body.walletCash).toBe(996);

    const eExp2 = await apiReq()
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transactionId: expId,
        updates: { originalAmount: 12, note: 'تعديل مصروف 2' },
      });
    expect(eExp2.status).toBe(200);
    expect(eExp2.body.walletCash).toBe(998);

    const rest1 = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    const rest2 = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    expect(rest1.body.walletCash).toBe(998);
    expect(rest2.body.walletCash).toBe(998);
  });

  it('2. Dated direct cashflows do not inflate/deflate pre-sync mount walletCash or server walletCash on sync', async () => {
    const ls = installMemoryLocalStorage();
    try {
      const u = await createVerifiedUser('cf_dated', baseSeed + 2, 500);
      const dueIso = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const nowIso = new Date().toISOString();

      const datedDirectExp: Transaction = {
        id: `tx-dated-exp-${baseSeed}`,
        contactId: 'c-cashflow',
        contactName: 'مصروف مباشر بأجل',
        signedAmount: -120,
        originalAmount: 120,
        originalCurrency: 'USD',
        category: 'Bills',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: false,
        dueDate: dueIso,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: false,
        remainingAmount: 120,
        date: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        offlinePendingSync: true,
      };
      const undatedDirectInc: Transaction = {
        id: `tx-undated-inc-${baseSeed}`,
        contactId: 'c-cashflow',
        contactName: 'عائد فوري',
        signedAmount: 40,
        originalAmount: 40,
        originalCurrency: 'USD',
        category: 'Salary & Bonus',
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: false,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        settled: true,
        date: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
        offlinePendingSync: true,
      };

      storageService.enqueueOfflineDirectOp({
        opId: datedDirectExp.id,
        userId: u.user.id,
        accountId: u.user.id,
        createdAt: nowIso,
        transaction: datedDirectExp,
      });
      storageService.enqueueOfflineDirectOp({
        opId: undatedDirectInc.id,
        userId: u.user.id,
        accountId: u.user.id,
        createdAt: nowIso,
        transaction: undatedDirectInc,
      });

      const outbox = storageService.getOfflineDirectOutbox(u.user.id);
      expect(outbox).toHaveLength(2);

      // Replicate App.tsx mount restore delta loop and verify dated direct cashflow is excluded
      let netDelta = 0;
      for (const ut of outbox.map((o) => o.transaction)) {
        const isUndatedDirectCf = Boolean(ut.isDirectCashflow && !ut.dueDate);
        if (ut.status === 'REJECTED' || (ut.settled && !isUndatedDirectCf)) continue;
        const isDatedCf = Boolean(
          (ut.isRequestCashflow ||
            ut.isDirectCashflow ||
            (!ut.isDirectDebt && (ut.flowType === 'INCOME' || ut.flowType === 'EXPENSE'))) &&
          ut.dueDate
        );
        if (isDatedCf) continue;
        const amtInWallet = convertBetweenCurrencies(
          ut.originalAmount !== undefined ? ut.originalAmount : Math.abs(ut.signedAmount || 0),
          ut.originalCurrency || 'USD',
          'USD'
        );
        if (ut.flowType === 'INCOME' || ut.flowType === 'THEY_GAVE_YOU' || (ut.signedAmount || 0) > 0) {
          netDelta += amtInWallet;
        } else {
          netDelta -= amtInWallet;
        }
      }
      const preSyncExpectedCash = roundCurrencyAmount(500 + netDelta, 'USD');
      expect(preSyncExpectedCash).toBe(540); // dated EXPENSE (-120) must NOT be deducted

      // Sync batch online and assert exact parity with server walletCash
      const syncRes = await apiReq()
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${u.token}`)
        .send({
          userId: u.user.id,
          accountId: u.user.id,
          username: u.username,
          mode: 'ONLINE',
          items: outbox.map((q) => ({ opId: q.opId, accountId: q.accountId, transaction: q.transaction })),
        });
      expect(syncRes.status).toBe(200);
      expect(syncRes.body.appliedCount).toBe(2);
      expect(syncRes.body.primaryWalletCash).toBe(540);
    } finally {
      ls.restore();
    }
  });

  it('3. Deleting a contact after sequential delete-direct reverses direct cashflow walletCash cleanly on server', async () => {
    const u = await createVerifiedUser('cf_cdel', baseSeed + 3, 1_000);
    txWriteRateLimitStore.delete(`txw:sub:${u.user.id.toLowerCase()}`);

    const contactId = `c-online-local-del-${baseSeed}`;
    const incTxId = `tx-cdel-inc-${baseSeed}`;
    const expTxId = `tx-cdel-exp-${baseSeed}`;

    const contactObj = {
      id: contactId,
      name: `مورد_حذف_${baseSeed}`,
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
    };

    const r1 = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        localContact: contactObj,
        transaction: {
          id: incTxId,
          contactId,
          contactName: contactObj.name,
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'INCOME',
          isDirectCashflow: true,
          category: 'Sales',
          date: new Date().toISOString(),
        },
      });
    expect(r1.status).toBe(200);
    expect(r1.body.walletCash).toBe(1_050);

    const r2 = await apiReq()
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        mode: 'ONLINE',
        transaction: {
          id: expTxId,
          contactId,
          contactName: contactObj.name,
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          category: 'Transport',
          date: new Date().toISOString(),
        },
      });
    expect(r2.status).toBe(200);
    expect(r2.body.walletCash).toBe(1_030);

    // Sequential delete-direct BEFORE /api/sync/backup (matching fixed handleDeleteContact)
    const d1 = await apiReq()
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE', transactionId: incTxId });
    expect(d1.status).toBe(200);
    expect(d1.body.walletCash).toBe(980);

    const d2 = await apiReq()
      .post('/api/transactions/delete-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE', transactionId: expTxId });
    expect(d2.status).toBe(200);
    expect(d2.body.walletCash).toBe(1_000);

    const bRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        accountId: u.user.id,
        username: u.username,
        mode: 'ONLINE',
        walletCash: d2.body.walletCash,
        contacts: [],
        transactions: [],
        deletedTransactionIds: [incTxId, expTxId],
        deletedContactIds: [contactId],
      });
    expect(bRes.status).toBe(200);

    const rest = await apiReq()
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .query({ userId: u.user.id, accountId: u.user.id, mode: 'ONLINE' });
    expect(rest.status).toBe(200);
    expect(rest.body.walletCash).toBe(1_000);
    expect(rest.body.contacts).toHaveLength(0);
    expect(rest.body.transactions).toHaveLength(0);
  });

  it('4. App.tsx source guards enforce all 4 client sync fixes without race/silent networkError skip', () => {
    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');

    // Fix 1: handleEditPendingTransaction wraps editDirectTransaction in runTrackedMutation & adopts res.walletCash
    expect(appSrc).toContain('const serverCash = typeof res.walletCash === \'number\' && !isNaN(res.walletCash)');
    expect(appSrc).not.toMatch(/editDirectTransaction\([\s\S]{0,600}\)\.then\(\(res\) => \{[\s\S]{0,300}broadcastRealtimeSync\(\);\s*\}\)/);

    // Fix 2: mount restore excludes dated direct cashflows (isDirectCashflow && dueDate)
    expect(appSrc).toContain('(ut.isRequestCashflow ||\n                      ut.isDirectCashflow ||');

    // Fix 3: handleDeleteContact runs deleteDirectTransaction before syncCurrentLedger and rolls back on error
    expect(appSrc).toContain('const rollbackContactDelete = (errMsg?: string');
    expect(appSrc).toContain('for (const dtx of directTxsToDelete)');

    // Fix 4: handleQuickSettle does not bypass rollback on networkError
    expect(appSrc).not.toContain('if (!settleRes || (!settleRes.success && !settleRes.networkError))');
    expect(appSrc).toContain('rollbackDirectMultiSettle(settleRes?.error)');
  });

  it('5. mergeServerAndLocalContacts clears offlinePendingSync, canArchiveContact blocks opposing zero-net debts, and App.tsx supports safe offline local contact deletion & lazy prefetch', () => {
    const serverContact: Contact = {
      id: 'c-online-local-synced-1',
      name: 'Synced Peer',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: new Date().toISOString(),
    };
    const localSyncedCopy: Contact = { ...serverContact, offlinePendingSync: true };
    const localUnsyncedCopy: Contact = {
      id: 'c-online-local-unsynced-2',
      name: 'Offline Peer',
      mode: 'ONLINE',
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      offlinePendingSync: true,
      createdAt: new Date().toISOString(),
    };

    const merged = mergeServerAndLocalContacts({
      serverContacts: [serverContact],
      localContacts: [localSyncedCopy, localUnsyncedCopy],
      deletedKeys: [],
      unfriendedPeers: [],
      archivedKeys: [],
      hasServerData: true,
    });

    const syncedMerged = merged.contacts.find((c) => c.id === serverContact.id);
    const unsyncedMerged = merged.contacts.find((c) => c.id === localUnsyncedCopy.id);
    expect(syncedMerged?.offlinePendingSync).toBe(false);
    expect(unsyncedMerged?.offlinePendingSync).toBe(true);

    // Opposing unsettled debts totaling 0.00 net MUST still block archiving/deleting
    const nowIso = new Date().toISOString();
    const opposingTxs: Transaction[] = [
      {
        id: 'tx-opp-1',
        contactId: serverContact.id,
        contactName: serverContact.name,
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
        date: nowIso,
      },
      {
        id: 'tx-opp-2',
        contactId: serverContact.id,
        contactName: serverContact.name,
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
        date: nowIso,
      },
    ];
    expect(canArchiveContact(serverContact, opposingTxs).allowed).toBe(false);

    const appSrc = fs.readFileSync(path.join(process.cwd(), 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain('const deleteObligationCheck = canArchiveContact(');
    expect(appSrc).toContain('const canDeleteOfflineLocalContact = Boolean(');
    expect(appSrc).toContain('loadQuickInputModal(),');
    expect(appSrc).toContain('loadUnifiedExpensesAndGroups(),');
    expect(appSrc).toContain('loadArchiveView(),');
  });
});
