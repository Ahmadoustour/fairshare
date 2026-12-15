/**
 * FairShare - Comprehensive Transaction Hardening Tests
 * Covers:
 *  1. Surgical rollback helpers (settlement, extension, delete) preserving concurrent siblings
 *  2. Client apiService safe HTML/502/503/504 handling, 1x idempotent retry, polite AR/EN errors
 *  3. Server ledger-persisted cross-worker idempotency (with idempotencyCache cleared) for:
 *     create-online, extend-debt, settle-multi-debt, debts/netting, tri-currency-settle
 *  4. Cloudflare distributed TX lock 409 contention & finally-release for extend-debt, settle-direct, delete-direct
 *  5. Sequential partial direct settlements allowed after lock release
 */

import request from 'supertest';
import { app, idempotencyCache } from '../api/index';
import { apiService } from '../src/services/apiService';
import {
  applySurgicalDeleteRollback,
  applySurgicalExtensionRollback,
  applySurgicalSettlementRollback,
} from '../src/utils/optimisticSync';
import { Contact, Transaction } from '../src/types';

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

async function quickVerifiedUser(prefix: string) {
  const uniq = `${prefix}_${String(Date.now()).slice(-6)}_${Math.random().toString(36).slice(2, 6)}`.slice(0, 24);
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('x-fairshare-test', 'true')
    .send({
      name: `User ${uniq}`,
      username: uniq,
      email: `${uniq}@gmail.com`,
      password: 'Password123!',
    });
  expect([200, 201]).toContain(regRes.status);
  const createdUser = regRes.body.user;
  const token = regRes.body.token as string;
  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: createdUser.id, email: createdUser.email, username: createdUser.username });
  expect(otpRes.status).toBe(200);
  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ userId: createdUser.id, email: createdUser.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);
  return { ...createdUser, token };
}

async function linkFriends(
  sender: { username: string; id: string; name: string; token: string },
  target: { username: string; id: string; name: string; token: string }
) {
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

async function createAndConfirmOnlineDebt(
  creditor: { username: string; id: string; name: string; token: string },
  debtor: { username: string; id: string; name: string; token: string },
  amount: number,
  currency = 'USD',
  suffix = ''
) {
  const txId = `tx_test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}${suffix}`;
  const due = new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0];
  const createRes = await request(app)
    .post('/api/transactions/create-online')
    .set('Authorization', `Bearer ${creditor.token}`)
    .set('x-idempotency-key', `create_${txId}`)
    .send({
      senderUserId: creditor.id,
      senderUsername: creditor.username,
      senderName: creditor.name,
      targetUsername: debtor.username,
      transaction: {
        id: txId,
        contactId: `c_${debtor.username}`,
        contactName: `@${debtor.username}`,
        signedAmount: -amount,
        originalAmount: amount,
        originalCurrency: currency,
        remainingAmount: amount,
        category: 'Loan & Repayment',
        note: `Debt ${amount} ${currency}`,
        date: new Date().toISOString(),
        dueDate: due,
        settled: false,
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        senderUsername: creditor.username,
        targetUsername: debtor.username,
      },
    });
  expect(createRes.status).toBe(200);
  expect(createRes.body.success).toBe(true);
  const createdId = createRes.body.transaction?.id || txId;

  const accRes = await request(app)
    .post('/api/transactions/respond-online')
    .set('Authorization', `Bearer ${debtor.token}`)
    .set('x-idempotency-key', `acc_${createdId}`)
    .send({
      responderUsername: debtor.username,
      senderUsername: creditor.username,
      targetUsername: debtor.username,
      actionType: 'ACCEPT',
      transactionId: createdId,
      amount,
      currency,
    });
  expect(accRes.status).toBe(200);
  expect(accRes.body.success).toBe(true);
  return createdId;
}

function setupMockCloudflareKVAndD1Locks() {
  const kvStore = new Map<string, string>();
  const d1Locks = new Map<string, { lock_key: string; locked_at: number; holder: string; expires_at: number | null }>();
  const stats = {
    kvPuts: [] as string[],
    kvDeletes: [] as string[],
  };

  const origEnv = {
    TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_KV_NAMESPACE_ID: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
    CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
  };
  const origFetch = globalThis.fetch;

  process.env.TEST_CLOUDFLARE = '1';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-tx-hardening';
  process.env.CLOUDFLARE_API_TOKEN = 'cf-tok-tx-hardening';
  process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf-kv-tx-hardening';
  delete process.env.CLOUDFLARE_D1_DATABASE_ID;

  (globalThis as any).fetch = async (input: any, init?: any) => {
    const urlStr = typeof input === 'string' ? input : String(input?.url || '');
    const method = String(init?.method || 'GET').toUpperCase();

    if (urlStr.includes('/d1/database/') && urlStr.endsWith('/query')) {
      const body = JSON.parse(String(init?.body || '{}'));
      const sql = String(body.sql || '').trim();
      const params = Array.isArray(body.params) ? body.params : [];
      if (sql.includes('CREATE TABLE IF NOT EXISTS') || sql.startsWith('ALTER TABLE')) {
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('DELETE FROM distributed_locks WHERE lock_key IN')) {
        const now = Number(params[params.length - 1] || Date.now());
        for (const k of params.slice(0, -1).map(String)) {
          const row = d1Locks.get(k);
          if (row && row.expires_at !== null && row.expires_at <= now) d1Locks.delete(k);
        }
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('INSERT OR IGNORE INTO distributed_locks')) {
        for (let i = 0; i < params.length; i += 4) {
          const lk = String(params[i]);
          if (!d1Locks.has(lk)) {
            d1Locks.set(lk, {
              lock_key: lk,
              locked_at: Number(params[i + 1]),
              holder: String(params[i + 2]),
              expires_at: params[i + 3] === null ? null : Number(params[i + 3]),
            });
          }
        }
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('SELECT lock_key, holder FROM distributed_locks')) {
        const keys = params.map(String);
        const rows = keys
          .map((k) => d1Locks.get(k))
          .filter(Boolean)
          .map((r) => ({ lock_key: r!.lock_key, holder: r!.holder }));
        return new Response(JSON.stringify({ success: true, result: [{ results: rows }] }), { status: 200 });
      }
      if (sql.startsWith('DELETE FROM distributed_locks WHERE holder =')) {
        const holder = String(params[0]);
        const keys = new Set(params.slice(1).map(String));
        for (const k of keys) {
          if (d1Locks.get(k)?.holder === holder) d1Locks.delete(k);
        }
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
    }

    if (urlStr.includes('/storage/kv/namespaces/')) {
      if (urlStr.includes('/keys')) {
        const parsed = new URL(urlStr);
        const prefix = parsed.searchParams.get('prefix') || '';
        const matches = Array.from(kvStore.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name }));
        return new Response(JSON.stringify({ success: true, result: matches, result_info: {} }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.includes('/bulk') && method === 'DELETE') {
        const keys = JSON.parse(String(init?.body || '[]'));
        if (Array.isArray(keys)) {
          for (const k of keys) kvStore.delete(k);
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      const idx = urlStr.indexOf('/values/');
      if (idx >= 0) {
        const rawKey = urlStr.slice(idx + '/values/'.length).split('?')[0];
        const key = decodeURIComponent(rawKey);
        if (method === 'GET') {
          if (!kvStore.has(key)) return new Response('Not Found', { status: 404 });
          return new Response(kvStore.get(key)!, { status: 200 });
        }
        if (method === 'PUT') {
          kvStore.set(key, String(init?.body || ''));
          stats.kvPuts.push(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === 'DELETE') {
          kvStore.delete(key);
          stats.kvDeletes.push(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
    }

    return origFetch(input, init);
  };

  return {
    kvStore,
    stats,
    restore: () => {
      globalThis.fetch = origFetch;
      for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

describe('Comprehensive Transaction Hardening Suite', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
    idempotencyCache.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  describe('1. Surgical Frontend Rollbacks Preserve Sibling Concurrent Mutations', () => {
    const baseContacts: Contact[] = [
      {
        id: 'c_alice',
        name: 'Alice',
        username: 'alice',
        netBalanceUSD: 150,
        totalPaidUSD: 0,
        totalGivenUSD: 0,
      },
    ];

    it('applySurgicalSettlementRollback reverts failed settlement and removes claim tx while keeping sibling tx & cash intact', () => {
      const origDebtA: Transaction = {
        id: 'tx_debt_a',
        contactId: 'c_alice',
        contactName: 'Alice',
        signedAmount: 100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'Debt A',
        date: '2026-01-01T00:00:00.000Z',
        settled: false,
        flowType: 'THEY_GAVE_YOU',
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const siblingDebtB: Transaction = {
        id: 'tx_debt_b',
        contactId: 'c_alice',
        contactName: 'Alice',
        signedAmount: 50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'Sibling committed concurrently',
        date: '2026-01-02T00:00:00.000Z',
        settled: false,
        flowType: 'THEY_GAVE_YOU',
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const failedOptimisticDebtA: Transaction = {
        ...origDebtA,
        remainingAmount: 0,
        settled: true,
      };
      const claimTx: Transaction = {
        id: 'tx-settle-claim-1',
        debtTransactionId: 'tx_debt_a',
        contactId: 'c_alice',
        contactName: 'Alice',
        signedAmount: -100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'Claim',
        date: '2026-01-03T00:00:00.000Z',
        settled: false,
        flowType: 'YOU_PAID_THEM',
        subType: 'FULL_SETTLEMENT',
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
      };

      // Optimistic state: debt A was settled (-100 cash) AND sibling B added (+50 cash) => cash went from 200 -> 100 -> 150
      const rolled = applySurgicalSettlementRollback({
        currentTxs: [claimTx, failedOptimisticDebtA, siblingDebtB],
        txAliases: new Set(['tx_debt_a', 'tx-settle-claim-1']),
        prevTxsById: new Map([['tx_debt_a', origDebtA]]),
        removeTxIds: new Set(['tx-settle-claim-1']),
        currentContacts: baseContacts,
        currentCash: 150,
        walletCashDeltaApplied: -100,
        walletCurrency: 'USD',
      });

      // Target claim removed, Debt A reverted to remainingAmount=100 & settled=false
      expect(rolled.transactions.find((t) => t.id === 'tx-settle-claim-1')).toBeUndefined();
      const revertedA = rolled.transactions.find((t) => t.id === 'tx_debt_a');
      expect(revertedA?.remainingAmount).toBe(100);
      expect(revertedA?.settled).toBe(false);
      // Concurrent sibling preserved!
      expect(rolled.transactions.find((t) => t.id === 'tx_debt_b')).toBeDefined();
      // Wallet cash reversed ONLY -100 => 150 - (-100) = 250 (keeps sibling +50!)
      expect(rolled.walletCash).toBe(250);
    });

    it('applySurgicalExtensionRollback reverts failed extension without touching concurrent sibling transactions', () => {
      const origTx: Transaction = {
        id: 'tx_ext_target',
        contactId: 'c_alice',
        contactName: 'Alice',
        signedAmount: 80,
        originalAmount: 80,
        remainingAmount: 80,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        note: 'Debt',
        date: '2026-01-01T00:00:00.000Z',
        dueDate: '2026-01-10',
        settled: false,
        flowType: 'THEY_GAVE_YOU',
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const extendedOptimistic: Transaction = {
        ...origTx,
        dueDate: '2026-01-20',
        extensionHistory: [{ newDueDate: '2026-01-20', status: 'DIRECT', extendedBy: 'me', extendedAt: '2026-01-05' }],
      };
      const siblingTx: Transaction = {
        ...origTx,
        id: 'tx_sibling_edited',
        dueDate: '2026-02-01',
        note: 'Edited concurrently',
      };

      const rolled = applySurgicalExtensionRollback({
        currentTxs: [extendedOptimistic, siblingTx],
        txAliases: new Set(['tx_ext_target']),
        prevTxsById: new Map([['tx_ext_target', origTx]]),
        currentContacts: baseContacts,
      });

      expect(rolled.transactions.find((t) => t.id === 'tx_ext_target')?.dueDate).toBe('2026-01-10');
      expect(rolled.transactions.find((t) => t.id === 'tx_ext_target')?.extensionHistory).toBeUndefined();
      expect(rolled.transactions.find((t) => t.id === 'tx_sibling_edited')?.dueDate).toBe('2026-02-01');
    });

    it('applySurgicalDeleteRollback restores deleted tx and reverses only delete delta while keeping sibling', () => {
      const deletedTx: Transaction = {
        id: 'tx_deleted_target',
        contactId: 'c_alice',
        contactName: 'Alice',
        signedAmount: -40,
        originalAmount: 40,
        originalCurrency: 'USD',
        category: 'Food',
        note: 'Direct Expense',
        date: '2026-01-01T00:00:00.000Z',
        settled: true,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const siblingAdded: Transaction = {
        ...deletedTx,
        id: 'tx_sibling_income',
        signedAmount: 25,
        flowType: 'INCOME',
      };

      // Initial cash 100 -> delete refunded +40 (140) -> sibling added +25 (165)
      const rolled = applySurgicalDeleteRollback({
        currentTxs: [siblingAdded],
        prevTxsById: new Map([['tx_deleted_target', deletedTx]]),
        currentContacts: baseContacts,
        currentCash: 165,
        walletCashDeltaApplied: 40,
        walletCurrency: 'USD',
      });

      expect(rolled.transactions.find((t) => t.id === 'tx_deleted_target')).toBeDefined();
      expect(rolled.transactions.find((t) => t.id === 'tx_sibling_income')).toBeDefined();
      expect(rolled.walletCash).toBe(125); // 165 - 40 = 125 (preserves +25 sibling!)
    });
  });

  describe('2. Client apiService Safe HTML Parsing, 1x Retry & Polite Error Masking', () => {
    it('retries once with identical x-idempotency-key on 502/503/504 HTML proxy error and succeeds on recovery', async () => {
      const origFetch = (global as any).fetch;
      const token = 'test_session_tok';
      (global as any).localStorage.setItem('fairshare_auth_token', token);

      const callsByOp: Array<{ url: string; headers: Record<string, any>; keepalive?: boolean }> = [];
      const attemptCountByPath = new Map<string, number>();

      (global as any).fetch = async (url: string, init: any) => {
        const n = (attemptCountByPath.get(url) || 0) + 1;
        attemptCountByPath.set(url, n);
        callsByOp.push({ url, headers: init?.headers || {}, keepalive: init?.keepalive });
        if (n % 2 === 1) {
          // Simulate Vercel/Cloudflare 502 HTML page on attempt 1
          return new Response('<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response(
          JSON.stringify({
            success: true,
            walletCash: 120,
            hasData: true,
            transactions: [],
            contacts: [],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      };

      try {
        const resPartial = await apiService.partialRepayDebt({
          debtTransactionId: 'tx_1',
          payerUsername: 'bob',
          recipientUsername: 'alice',
          paymentAmount: 20,
          currency: 'USD',
          clientRepaymentId: 'rep_fixed_1',
        });
        expect(resPartial.success).toBe(true);

        const resDirectSettle = await apiService.settleDirectTransaction({
          userId: 'u_1',
          username: 'bob',
          transactionId: 'tx_d1',
          debtAmount: 15,
          clientRepaymentId: 'rep_dir_1',
        });
        expect(resDirectSettle.success).toBe(true);

        const resMulti = await apiService.settleMultiDebtOnline({
          payerUsername: 'bob',
          recipientUsername: 'alice',
          paymentAmount: 30,
          currency: 'USD',
          clientMultiSettleId: 'ms_fixed_1',
        });
        expect(resMulti.success).toBe(true);

        const resNet = await apiService.performBilateralNetting({
          userA: 'bob',
          userB: 'alice',
          currency: 'USD',
          clientNettingId: 'net_fixed_1',
        });
        expect(resNet.success).toBe(true);

        const resExt = await apiService.extendDebtOnline({
          transactionId: 'tx_1',
          requestedBy: 'bob',
          newDueDate: '2026-12-30',
          actionType: 'REQUEST',
          extId: 'ext_fixed_1',
        });
        expect(resExt.success).toBe(true);

        const resDel = await apiService.deleteDirectTransaction({
          userId: 'u_1',
          username: 'bob',
          transactionId: 'tx_d2',
          idempotencyKey: 'del_fixed_1',
        });
        expect(resDel.success).toBe(true);

        const resRem = await apiService.sendDebtReminderOnline({
          transactionId: 'tx_1',
          senderUsername: 'alice',
          targetUsername: 'bob',
          amount: 10,
          currency: 'USD',
        });
        expect(resRem.success).toBe(true);

        const resRestore = await apiService.restoreLedger({ userId: 'u_1', accountId: 'acc_1', mode: 'ONLINE' });
        expect(resRestore.success).toBe(true);

        const resCash = await apiService.syncWalletCash({ userId: 'u_1', accountId: 'acc_1', walletCash: 120 });
        expect(resCash.success).toBe(true);

        // Verify exact x-idempotency-key reuse across retry 1 -> retry 2 for write operations
        const partialCalls = callsByOp.filter((c) => c.url.includes('partial-repayment'));
        expect(partialCalls).toHaveLength(2);
        expect(partialCalls[0].headers['x-idempotency-key']).toBe('rep_fixed_1');
        expect(partialCalls[1].headers['x-idempotency-key']).toBe('rep_fixed_1');

        const multiCalls = callsByOp.filter((c) => c.url.includes('settle-multi-debt'));
        expect(multiCalls).toHaveLength(2);
        expect(multiCalls[0].headers['x-idempotency-key']).toBe('ms_fixed_1');
        expect(multiCalls[1].headers['x-idempotency-key']).toBe('ms_fixed_1');

        const netCalls = callsByOp.filter((c) => c.url.includes('debts/netting'));
        expect(netCalls).toHaveLength(2);
        expect(netCalls[0].headers['x-idempotency-key']).toBe('net_fixed_1');
        expect(netCalls[1].headers['x-idempotency-key']).toBe('net_fixed_1');

        const delCalls = callsByOp.filter((c) => c.url.includes('delete-direct'));
        expect(delCalls).toHaveLength(2);
        expect(delCalls[0].headers['x-idempotency-key']).toBe('del_fixed_1');
        expect(delCalls[1].headers['x-idempotency-key']).toBe('del_fixed_1');
        expect(delCalls[0].keepalive).toBeUndefined();
      } finally {
        (global as any).fetch = origFetch;
      }
    });

    it('masks raw HTML / Vercel / distributed-lock errors behind polite AR/EN messages on permanent 503/409', async () => {
      const origFetch = (global as any).fetch;
      (global as any).localStorage.setItem('fairshare_auth_token', 'tok_mask');

      (global as any).fetch = async () =>
        new Response('<html><body><h1>504 Gateway Timeout</h1> Vercel Serverless Invocation Failed</body></html>', {
          status: 504,
          headers: { 'content-type': 'text/html' },
        });

      try {
        const res = await apiService.partialRepayDebt({
          debtTransactionId: 'tx_1',
          payerUsername: 'bob',
          recipientUsername: 'alice',
          paymentAmount: 25,
          currency: 'USD',
        });
        expect(res.success).toBe(false);
        expect(res.statusCode).toBe(504);
        expect(res.error).toBeTruthy();
        expect(res.error!).not.toMatch(/<html|504 Gateway|Vercel|distributed lock/i);
      } finally {
        (global as any).fetch = origFetch;
      }

      // Also verify polite masking on raw 409 distributed lock message
      (global as any).fetch = async () =>
        new Response(
          JSON.stringify({
            success: false,
            conflict: true,
            error: 'Cloudflare KV distributed lock busy on ledger',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } }
        );

      try {
        const resLock = await apiService.deleteDirectTransaction({
          userId: 'u_1',
          transactionId: 'tx_d1',
        });
        expect(resLock.success).toBe(false);
        expect(resLock.error).toBeTruthy();
        expect(resLock.error!).not.toMatch(/distributed lock|Cloudflare/i);
      } finally {
        (global as any).fetch = origFetch;
      }
    });
  });

  describe('3. Cross-Worker Persisted Idempotency Across Serverless Instances (idempotencyCache cleared)', () => {
    it('prevents duplication across create-online, extend-debt, settle-multi-debt, debts/netting & tri-currency-settle even after idempotencyCache.clear()', async () => {
      const alice = await quickVerifiedUser('cw_a');
      const bob = await quickVerifiedUser('cw_b');
      await linkFriends(alice, bob);

      // Give both users initial cash via direct income
      const fundA = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({
          userId: alice.id,
          username: alice.username,
          transaction: {
            id: `tx_fund_a_${Date.now()}`,
            contactId: 'wallet',
            contactName: 'Cash',
            signedAmount: 500,
            originalAmount: 500,
            originalCurrency: 'USD',
            category: 'Income',
            note: 'Initial funds',
            date: new Date().toISOString(),
            settled: true,
            flowType: 'INCOME',
            isDirectCashflow: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        });
      expect(fundA.status).toBe(200);

      const fundB = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${bob.token}`)
        .send({
          userId: bob.id,
          username: bob.username,
          transaction: {
            id: `tx_fund_b_${Date.now()}`,
            contactId: 'wallet',
            contactName: 'Cash',
            signedAmount: 500,
            originalAmount: 500,
            originalCurrency: 'USD',
            category: 'Income',
            note: 'Initial funds',
            date: new Date().toISOString(),
            settled: true,
            flowType: 'INCOME',
            isDirectCashflow: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        });
      expect(fundB.status).toBe(200);

      // A) create-online cross-worker replay
      const createKey = `idemp_co_${Date.now()}`;
      const coTxId = `tx_co_${Date.now()}`;
      const coPayload = {
        senderUserId: alice.id,
        senderUsername: alice.username,
        senderName: alice.name,
        targetUsername: bob.username,
        idempotencyKey: createKey,
        transaction: {
          id: coTxId,
          contactId: `c_${bob.username}`,
          contactName: `@${bob.username}`,
          signedAmount: -100,
          originalAmount: 100,
          originalCurrency: 'USD',
          remainingAmount: 100,
          category: 'Loan & Repayment',
          note: 'Cross-worker test',
          date: new Date().toISOString(),
          dueDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
          settled: false,
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          senderUsername: alice.username,
          targetUsername: bob.username,
        },
      };
      const co1 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', createKey)
        .send(coPayload);
      expect(co1.status).toBe(200);
      expect(co1.body.success).toBe(true);

      // Simulate cold worker!
      idempotencyCache.clear();
      const co2 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', createKey)
        .send(coPayload);
      expect(co2.status).toBe(200);
      expect(co2.body.success).toBe(true);
      expect(co2.body.isIdempotentReplay).toBe(true);

      // Confirm debt co1 by Bob
      const confirmedDebt1 = co1.body.transaction?.id || coTxId;
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${bob.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          responderUsername: bob.username,
          senderUsername: alice.username,
          targetUsername: bob.username,
          actionType: 'ACCEPT',
          transactionId: confirmedDebt1,
          amount: 100,
          currency: 'USD',
        });

      // B) extend-debt cross-worker replay
      const extKey = `ext_${Date.now()}`;
      const newDue = new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0];
      const ext1 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', extKey)
        .send({
          transactionId: confirmedDebt1,
          requestedBy: alice.username,
          counterpartyUsername: bob.username,
          actionType: 'DIRECT_EXTEND',
          newDueDate: newDue,
          extId: extKey,
        });
      expect(ext1.status).toBe(200);
      expect(ext1.body.success).toBe(true);

      idempotencyCache.clear();
      const ext2 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', extKey)
        .send({
          transactionId: confirmedDebt1,
          requestedBy: alice.username,
          counterpartyUsername: bob.username,
          actionType: 'DIRECT_EXTEND',
          newDueDate: newDue,
          extId: extKey,
        });
      expect(ext2.status).toBe(200);
      expect(ext2.body.isIdempotentReplay).toBe(true);

      // C) settle-multi-debt cross-worker replay
      const debt2 = await createAndConfirmOnlineDebt(alice, bob, 40, 'USD', '_m2');
      const msKey = `ms_${Date.now()}`;
      const msPayload = {
        payerUsername: bob.username,
        recipientUsername: alice.username,
        paymentAmount: 50,
        currency: 'USD',
        debtTransactionIds: [confirmedDebt1, debt2],
        clientMultiSettleId: msKey,
      };
      const ms1 = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', msKey)
        .send(msPayload);
      expect(ms1.status).toBe(200);
      expect(ms1.body.success).toBe(true);

      idempotencyCache.clear();
      const ms2 = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', msKey)
        .send(msPayload);
      expect(ms2.status).toBe(200);
      expect(ms2.body.isIdempotentReplay).toBe(true);

      // Remaining total between Alice and Bob was 140 - 50 = 90 (not 140 - 100 = 40!)
      const restoreBob = await request(app)
        .get(`/api/sync/restore?userId=${encodeURIComponent(bob.id)}&mode=ONLINE`)
        .set('Authorization', `Bearer ${bob.token}`);
      expect(restoreBob.status).toBe(200);
      const bobOpenTotal = (restoreBob.body.transactions || [])
        .filter((t: any) => !t.isDirectCashflow && t.status === 'CONFIRMED' && !t.settled && t.subType !== 'SETTLEMENT')
        .reduce((s: number, t: any) => s + Number(t.remainingAmount ?? t.originalAmount ?? 0), 0);
      expect(bobOpenTotal).toBe(90);

      // D) debts/netting cross-worker replay (Bob lends Alice $30 so opposing debts exist)
      const oppDebt = await createAndConfirmOnlineDebt(bob, alice, 30, 'USD', '_opp');
      const netKey = `net_${Date.now()}`;
      const netPayload = {
        userA: alice.username,
        userB: bob.username,
        currency: 'USD',
        mode: 'ONLINE',
        debtTransactionIds: [confirmedDebt1, debt2, oppDebt],
        clientNettingId: netKey,
      };
      const net1 = await request(app)
        .post('/api/debts/netting')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', netKey)
        .send(netPayload);
      expect(net1.status).toBe(200);
      expect(net1.body.success).toBe(true);

      idempotencyCache.clear();
      const net2 = await request(app)
        .post('/api/debts/netting')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', netKey)
        .send(netPayload);
      expect(net2.status).toBe(200);
      expect(net2.body.isIdempotentReplay).toBe(true);

      // Remaining owed by Bob should be 90 - 30 = 60
      const restoreBobAfterNet = await request(app)
        .get(`/api/sync/restore?userId=${encodeURIComponent(bob.id)}&mode=ONLINE`)
        .set('Authorization', `Bearer ${bob.token}`);
      const bobRemAfterNet = (restoreBobAfterNet.body.transactions || [])
        .filter((t: any) => !t.isDirectCashflow && t.status === 'CONFIRMED' && !t.settled && t.subType !== 'SETTLEMENT')
        .reduce((s: number, t: any) => s + Number(t.remainingAmount ?? t.originalAmount ?? 0), 0);
      expect(bobRemAfterNet).toBe(60);

      // E) tri-currency-settle cross-worker replay
      const triDebt = await createAndConfirmOnlineDebt(alice, bob, 20, 'USD', '_tri');
      const triKey = `tri_${Date.now()}`;
      const triPayload = {
        debtTransactionId: triDebt,
        debtCurrency: 'USD',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 5,
        exchangeRates: { USD: 1 },
        payerUsername: bob.username,
        actorUsername: alice.username,
        clientTriSettleId: triKey,
      };
      const tri1 = await request(app)
        .post('/api/transactions/tri-currency-settle')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', triKey)
        .send(triPayload);
      expect(tri1.status).toBe(200);
      expect(tri1.body.success).toBe(true);

      idempotencyCache.clear();
      const tri2 = await request(app)
        .post('/api/transactions/tri-currency-settle')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .set('x-idempotency-key', triKey)
        .send(triPayload);
      expect(tri2.status).toBe(200);
      expect(tri2.body.isIdempotentReplay).toBe(true);
      // Debt was 20, paid 5 once => remaining must be 15 (not 10!)
      expect(tri1.body.remainingAmount).toBe(15);
      expect(tri2.body.remainingAmount).toBe(15);
    });
  });

  describe('4. Cloudflare Distributed Locks on extend-debt, settle-direct & delete-direct', () => {
    it('returns 409 when TX lock is busy, releases cleanly in finally, and allows sequential partial settle-direct', async () => {
      const cf = setupMockCloudflareKVAndD1Locks();
      try {
        const alice = await quickVerifiedUser('cf_tx_a');
        const bob = await quickVerifiedUser('cf_tx_b');
        await linkFriends(alice, bob);

        // Give Alice direct cash & create a direct debt
        const directDebtId = `tx_dir_${Date.now()}`;
        await request(app)
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            userId: alice.id,
            username: alice.username,
            transaction: {
              id: `tx_dir_inc_${Date.now()}`,
              contactId: 'wallet',
              contactName: 'Cash',
              signedAmount: 300,
              originalAmount: 300,
              originalCurrency: 'USD',
              category: 'Income',
              note: 'Seed',
              date: new Date().toISOString(),
              settled: true,
              flowType: 'INCOME',
              isDirectCashflow: true,
              mode: 'ONLINE',
              status: 'CONFIRMED',
            },
          });

        const dirDebtRes = await request(app)
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            userId: alice.id,
            username: alice.username,
            transaction: {
              id: directDebtId,
              contactId: 'local_1',
              contactName: 'Local Friend',
              signedAmount: -100,
              originalAmount: 100,
              remainingAmount: 100,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              note: 'Direct debt',
              date: new Date().toISOString(),
              dueDate: new Date(Date.now() + 7 * 86400000).toISOString().split('T')[0],
              settled: false,
              flowType: 'YOU_PAID_THEM',
              isDirectDebt: true,
              mode: 'ONLINE',
              status: 'CONFIRMED',
            },
          });
        expect(dirDebtRes.status).toBe(200);

        const onlineDebtId = await createAndConfirmOnlineDebt(alice, bob, 60, 'USD', '_cf');
        const cfTxLockKey = (id: string) =>
          `fairshare_resolved_lock_${encodeURIComponent(id.replace(/[^a-zA-Z0-9_-]/g, '_'))}`;

        // 1) Simulate busy distributed lock on onlineDebtId -> extend-debt returns 409
        cf.kvStore.set(
          cfTxLockKey(onlineDebtId),
          JSON.stringify({ holder: 'other_worker', action: 'MODIFY', lockedAt: Date.now() })
        );
        const busyExt = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: onlineDebtId,
            requestedBy: alice.username,
            counterpartyUsername: bob.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
          });
        expect(busyExt.status).toBe(409);
        expect(busyExt.body.conflict).toBe(true);

        // Clear synthetic lock & execute extend-debt -> succeeds & lock released afterwards!
        cf.kvStore.delete(cfTxLockKey(onlineDebtId));
        const okExt = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            transactionId: onlineDebtId,
            requestedBy: alice.username,
            counterpartyUsername: bob.username,
            actionType: 'DIRECT_EXTEND',
            newDueDate: new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
            extId: `ext_ok_${Date.now()}`,
          });
        expect(okExt.status).toBe(200);
        expect(cf.kvStore.has(cfTxLockKey(onlineDebtId))).toBe(false);

        // 2) Simulate busy distributed lock on directDebtId -> settle-direct returns 409
        cf.kvStore.set(
          cfTxLockKey(directDebtId),
          JSON.stringify({ holder: 'other_worker', action: 'SETTLE_DIRECT', lockedAt: Date.now() })
        );
        const busySettle = await request(app)
          .post('/api/transactions/settle-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: alice.id,
            username: alice.username,
            transactionId: directDebtId,
            debtAmount: 20,
            clientRepaymentId: 'rep_seq_1',
          });
        expect(busySettle.status).toBe(409);
        cf.kvStore.delete(cfTxLockKey(directDebtId));

        // Sequential partial direct settlements on the SAME direct debt must both succeed!
        const settlePart1 = await request(app)
          .post('/api/transactions/settle-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: alice.id,
            username: alice.username,
            transactionId: directDebtId,
            debtAmount: 20,
            clientRepaymentId: 'rep_seq_1',
          });
        expect(settlePart1.status).toBe(200);
        expect(settlePart1.body.success).toBe(true);
        expect(cf.kvStore.has(cfTxLockKey(directDebtId))).toBe(false);

        const settlePart2 = await request(app)
          .post('/api/transactions/settle-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            userId: alice.id,
            username: alice.username,
            transactionId: directDebtId,
            debtAmount: 30,
            clientRepaymentId: 'rep_seq_2',
          });
        expect(settlePart2.status).toBe(200);
        expect(settlePart2.body.success).toBe(true);
        expect(cf.kvStore.has(cfTxLockKey(directDebtId))).toBe(false);

        // 3) Simulate busy distributed lock on delete-direct -> returns 409, clears & deletes cleanly
        const delTargetId = `tx_dir_del_${Date.now()}`;
        await request(app)
          .post('/api/transactions/create-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({
            userId: alice.id,
            username: alice.username,
            transaction: {
              id: delTargetId,
              contactId: 'wallet',
              contactName: 'Cash',
              signedAmount: -10,
              originalAmount: 10,
              originalCurrency: 'USD',
              category: 'Food',
              note: 'Temp coffee',
              date: new Date().toISOString(),
              settled: true,
              flowType: 'EXPENSE',
              isDirectCashflow: true,
              mode: 'ONLINE',
              status: 'CONFIRMED',
            },
          });

        cf.kvStore.set(
          cfTxLockKey(delTargetId),
          JSON.stringify({ holder: 'other_worker', action: 'DELETE_DIRECT', lockedAt: Date.now() })
        );
        const busyDel = await request(app)
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ userId: alice.id, username: alice.username, transactionId: delTargetId });
        expect(busyDel.status).toBe(409);

        cf.kvStore.delete(cfTxLockKey(delTargetId));
        const okDel = await request(app)
          .post('/api/transactions/delete-direct')
          .set('Authorization', `Bearer ${alice.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ userId: alice.id, username: alice.username, transactionId: delTargetId });
        expect(okDel.status).toBe(200);
        expect(okDel.body.success).toBe(true);
        expect(cf.kvStore.has(cfTxLockKey(delTargetId))).toBe(false);
      } finally {
        cf.restore();
      }
    });
  });

  describe('5. Additional Gap Fixes: respondOnline autoTok & network retry, backupLedger & non-TX retries, and /settle idempotency', () => {
    it('respondOnlineTransaction preserves resolved biometric stepUpToken across 503 HTML retry and retries once on network error', async () => {
      const origFetch = (global as any).fetch;
      const origResolveStepUp = apiService.resolveBiometricStepUp;
      apiService.saveSession({
        id: 'u_resp_1',
        username: 'bob',
        email: 'bob@example.com',
        name: 'Bob',
        createdAt: new Date().toISOString(),
        emailVerified: true,
      }, 'tok_resp_1');

      const seenStepUpTokens: Array<string | undefined> = [];
      let respondAttempts = 0;

      (apiService as any).resolveBiometricStepUp = async () => 'bio_tok_resolved_99';
      (global as any).fetch = async (_input: any, init?: RequestInit) => {
        const hdrs = (init?.headers || {}) as Record<string, string>;
        seenStepUpTokens.push(hdrs['x-step-up-token'] || hdrs['X-Step-Up-Token']);
        respondAttempts += 1;
        if (respondAttempts === 1) {
          return new Response(
            JSON.stringify({ success: false, stepUpRequired: true, action: 'RESPOND_TRANSACTION' }),
            { status: 403, headers: { 'content-type': 'application/json' } }
          );
        }
        if (respondAttempts === 2) {
          return new Response('<html>503 Service Unavailable</html>', {
            status: 503,
            headers: { 'content-type': 'text/html' },
          });
        }
        return new Response(JSON.stringify({ success: true, finalStatus: 'CONFIRMED' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      try {
        const res = await apiService.respondOnlineTransaction({
          responderUsername: 'bob',
          senderUsername: 'alice',
          actionType: 'CONFIRM',
          transactionId: 'tx_bio_1',
        });
        expect(res.success).toBe(true);
        expect(respondAttempts).toBe(3);
        expect(seenStepUpTokens).toEqual([undefined, 'bio_tok_resolved_99', 'bio_tok_resolved_99']);

        // Also verify 1x automatic retry when first fetch throws a network error, and retryable: true on persistent throw
        let netCall = 0;
        (global as any).fetch = async () => {
          netCall += 1;
          if (netCall === 1) throw new TypeError('Failed to fetch');
          return new Response(JSON.stringify({ success: true, finalStatus: 'REJECTED' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        };
        const recoveredNet = await apiService.respondOnlineTransaction({
          responderUsername: 'bob',
          senderUsername: 'alice',
          actionType: 'REJECT',
          transactionId: 'tx_bio_2',
        });
        expect(recoveredNet.success).toBe(true);
        expect(netCall).toBe(2);

        (global as any).fetch = async () => {
          throw new TypeError('Network down');
        };
        const failNet = await apiService.respondOnlineTransaction({
          responderUsername: 'bob',
          senderUsername: 'alice',
          actionType: 'CONFIRM',
          transactionId: 'tx_bio_3',
        });
        expect(failNet.success).toBe(false);
        expect(failNet.retryable).toBe(true);
        expect(failNet.error).toBeTruthy();
      } finally {
        (global as any).fetch = origFetch;
        (apiService as any).resolveBiometricStepUp = origResolveStepUp;
      }
    });

    it('retries once on 502 HTML across backupLedger, account sync, session refresh, friends, and notifications with polite error fallback', async () => {
      const origFetch = (global as any).fetch;
      apiService.saveSession({
        id: 'u_sync_1',
        username: 'sara',
        email: 'sara@example.com',
        name: 'Sara',
        createdAt: new Date().toISOString(),
        emailVerified: true,
      }, 'tok_sync_1');

      const attemptsByPath = new Map<string, number>();
      (global as any).fetch = async (input: any) => {
        const url = String(input || '');
        const count = (attemptsByPath.get(url) || 0) + 1;
        attemptsByPath.set(url, count);
        if (count === 1) {
          return new Response('<html>502 Bad Gateway Vercel</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
        }
        if (url.includes('/api/auth/me')) {
          return new Response(JSON.stringify({ success: true, user: { id: 'u_sync_1', username: 'sara', email: 'sara@example.com', name: 'Sara Updated', createdAt: new Date().toISOString(), emailVerified: true } }), { status: 200 });
        }
        if (url.includes('/api/sync/get-accounts')) {
          return new Response(JSON.stringify({ success: true, hasData: true, accounts: [{ id: 'u_sync_1', name: 'Sara', mode: 'ONLINE' }] }), { status: 200 });
        }
        if (url.includes('/api/friends/requests')) {
          return new Response(JSON.stringify({ success: true, incoming: [], outgoing: [], friends: ['ali'] }), { status: 200 });
        }
        if (url.includes('/api/notifications?')) {
          return new Response(JSON.stringify({ success: true, notifications: [{ id: 'n1', title: 'Hi' }], deletedIds: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ success: true, action: 'ACCEPTED', removed: true }), { status: 200 });
      };

      try {
        const bRes = await apiService.backupLedger({
          userId: 'u_sync_1',
          accountId: 'u_sync_1',
          mode: 'ONLINE',
          contacts: [],
          transactions: [],
        });
        expect(bRes.success).toBe(true);
        expect(attemptsByPath.get('/api/sync/backup')).toBe(2);

        const meRes = await apiService.refreshSessionUser();
        expect(meRes?.name).toBe('Sara Updated');

        const accSave = await apiService.saveUserAccounts('u_sync_1', [{ id: 'u_sync_1', name: 'Sara', mode: 'ONLINE', createdAt: new Date().toISOString() } as any]);
        expect(accSave).toBe(true);

        const accGet = await apiService.getUserAccounts('u_sync_1');
        expect(accGet).toHaveLength(1);

        const frGet = await apiService.getFriendRequests('sara', 'u_sync_1');
        expect(frGet.success).toBe(true);
        expect(frGet.friends).toEqual(['ali']);

        const frSend = await apiService.sendFriendRequest({ senderUsername: 'sara', targetUsername: 'ali' });
        expect(frSend.success).toBe(true);

        const frResp = await apiService.respondFriendRequest({ requestId: 'req_1', action: 'ACCEPT', username: 'sara' });
        expect(frResp.success).toBe(true);

        const notifGet = await apiService.getServerNotifications('sara', 'u_sync_1');
        expect(notifGet.success).toBe(true);
        expect(notifGet.notifications).toHaveLength(1);

        const unfRes = await apiService.unfriendPeer({ userId: 'u_sync_1', username: 'sara', friendUsername: 'ali' });
        expect(unfRes.success).toBe(true);

        // Permanent 502 HTML -> returns polite error without raw HTML/Vercel text
        (global as any).fetch = async () =>
          new Response('<html><body>502 Bad Gateway Vercel</body></html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          });
        const permFail = await apiService.sendFriendRequest({ senderUsername: 'sara', targetUsername: 'ali' });
        expect(permFail.success).toBe(false);
        expect(permFail.retryable).toBe(true);
        expect(permFail.error).toBeTruthy();
        expect(permFail.error!).not.toMatch(/<html|502 Bad Gateway|Vercel/i);
      } finally {
        (global as any).fetch = origFetch;
      }
    });

    it('/api/transactions/settle prevents duplicate execution across workers via persisted idempotencyKey', async () => {
      const alice = await quickVerifiedUser('settle_idem_a');
      const bob = await quickVerifiedUser('settle_idem_b');
      await linkFriends(alice, bob);
      const seedRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({
          userId: alice.id,
          username: alice.username,
          transaction: {
            id: `tx_seed_settle_${Date.now()}`,
            contactId: 'wallet',
            contactName: 'Cash',
            signedAmount: 200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'Income',
            note: 'Seed balance',
            date: new Date().toISOString(),
            settled: true,
            flowType: 'INCOME',
            isDirectCashflow: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        });
      expect(seedRes.status).toBe(200);
      const debtId = await createAndConfirmOnlineDebt(alice, bob, 40, 'USD', '_s_idem');

      const idemKey = `settle_idem_${Date.now()}`;
      const res1 = await request(app)
        .post('/api/transactions/settle')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          transactionId: debtId,
          payerUsername: bob.username,
          amount: 15,
          idempotencyKey: idemKey,
        });
      expect({ status: res1.status, body: res1.body }).toEqual({
        status: 200,
        body: expect.objectContaining({ success: true, remainingAmount: 25 }),
      });

      idempotencyCache.clear();
      const res2 = await request(app)
        .post('/api/transactions/settle')
        .set('Authorization', `Bearer ${alice.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          transactionId: debtId,
          payerUsername: bob.username,
          amount: 15,
          idempotencyKey: idemKey,
        });
      expect(res2.status).toBe(200);
      expect(res2.body.success).toBe(true);
      expect(res2.body.remainingAmount).toBe(25);
    });
  });
});

