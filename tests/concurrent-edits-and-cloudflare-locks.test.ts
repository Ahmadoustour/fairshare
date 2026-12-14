import request from 'supertest';
import { app, withUserLocks } from '../api/index';
import {
  ensureD1Table,
  clearCloudflareDatabase,
} from '../api/cloudflare';
import { apiService } from '../src/services/apiService';
import { applySurgicalEditRollback } from '../src/utils/optimisticSync';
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
  const uniq = `${prefix}_${String(Date.now()).slice(-7)}_${Math.random().toString(36).slice(2, 5)}`.slice(0, 24);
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

function setupMockCloudflareKVAndD1Locks() {
  const kvStore = new Map<string, string>();
  const d1Locks = new Map<string, { lock_key: string; locked_at: number; holder: string; expires_at: number | null }>();
  const stats = {
    schemaInitQueries: 0,
    d1LockBatchInserts: 0,
    d1LockHolderReleases: 0,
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
  process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-edit-lock-test';
  process.env.CLOUDFLARE_API_TOKEN = 'cf-tok-edit-lock-test';
  process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf-kv-edit-lock-test';
  delete process.env.CLOUDFLARE_D1_DATABASE_ID;

  (globalThis as any).fetch = async (input: any, init?: any) => {
    const urlStr = typeof input === 'string' ? input : String(input?.url || '');
    const method = String(init?.method || 'GET').toUpperCase();

    if (urlStr.includes('/d1/database/') && urlStr.endsWith('/query')) {
      const body = JSON.parse(String(init?.body || '{}'));
      const sql = String(body.sql || '').trim();
      const params = Array.isArray(body.params) ? body.params : [];

      if (sql.includes('CREATE TABLE IF NOT EXISTS')) {
        stats.schemaInitQueries += 1;
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('ALTER TABLE')) {
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('DELETE FROM distributed_locks WHERE lock_key IN')) {
        const now = Number(params[params.length - 1] || Date.now());
        const keys = params.slice(0, -1).map(String);
        for (const k of keys) {
          const row = d1Locks.get(k);
          if (row && row.expires_at !== null && row.expires_at <= now) {
            d1Locks.delete(k);
          }
        }
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('INSERT OR IGNORE INTO distributed_locks')) {
        stats.d1LockBatchInserts += 1;
        for (let i = 0; i < params.length; i += 4) {
          const lk = String(params[i]);
          const lockedAt = Number(params[i + 1]);
          const holder = String(params[i + 2]);
          const expiresAt = params[i + 3] === null ? null : Number(params[i + 3]);
          if (!d1Locks.has(lk)) {
            d1Locks.set(lk, { lock_key: lk, locked_at: lockedAt, holder, expires_at: expiresAt });
          }
        }
        return new Response(JSON.stringify({ success: true, result: [{ results: [] }] }), { status: 200 });
      }
      if (sql.startsWith('SELECT lock_key, holder FROM distributed_locks WHERE lock_key IN')) {
        const rows = params
          .map((k: any) => d1Locks.get(String(k)))
          .filter(Boolean);
        return new Response(JSON.stringify({ success: true, result: [{ results: rows }] }), { status: 200 });
      }
      if (sql.startsWith('DELETE FROM distributed_locks WHERE holder = ?')) {
        stats.d1LockHolderReleases += 1;
        const holder = String(params[0] || '');
        for (const [k, row] of d1Locks.entries()) {
          if (row.holder === holder) d1Locks.delete(k);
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
      const marker = '/values/';
      const idx = urlStr.indexOf(marker);
      if (idx !== -1) {
        const key = decodeURIComponent(urlStr.slice(idx + marker.length).split('?')[0]);
        if (method === 'GET') {
          if (!kvStore.has(key)) return new Response('', { status: 404 });
          return new Response(kvStore.get(key)!, { status: 200 });
        }
        if (method === 'PUT') {
          kvStore.set(key, String(init?.body ?? ''));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === 'DELETE') {
          stats.kvDeletes.push(key);
          kvStore.delete(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
    }
    return new Response(JSON.stringify({ success: false }), { status: 404 });
  };

  return {
    kvStore,
    d1Locks,
    stats,
    enableD1LockTestMode: () => {
      process.env.CLOUDFLARE_D1_DATABASE_ID = `cf-d1-test-${Date.now()}`;
    },
    disableD1LockTestMode: () => {
      delete process.env.CLOUDFLARE_D1_DATABASE_ID;
    },
    restore: async () => {
      try {
        await clearCloudflareDatabase().catch(() => {});
      } catch {}
      (globalThis as any).fetch = origFetch;
      for (const [k, v] of Object.entries(origEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    },
  };
}

describe('Concurrent Edits, Cloudflare Lock Release, D1 Deduplication & Surgical Edit Rollback', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  afterEach(() => {
    (global as any).localStorage.clear();
  });

  it('1. Deduplicates ensureD1Table across 10 concurrent calls and batches/releases D1 distributed_locks cleanly', async () => {
    const cf = setupMockCloudflareKVAndD1Locks();
    try {
      cf.enableD1LockTestMode();
      const results = await Promise.all(Array.from({ length: 10 }, () => ensureD1Table()));
      expect(results.every(Boolean)).toBe(true);
      expect(cf.stats.schemaInitQueries).toBe(1);

      let completed = 0;
      await Promise.all([
        withUserLocks(['user_alpha', 'user_beta', 'tx_1'], async () => {
          await new Promise((r) => setTimeout(r, 20));
          completed += 1;
        }),
        withUserLocks(['tx_1', 'user_alpha', 'user_gamma'], async () => {
          await new Promise((r) => setTimeout(r, 15));
          completed += 1;
        }),
      ]);
      expect(completed).toBe(2);
      expect(cf.stats.d1LockBatchInserts).toBeGreaterThanOrEqual(2);
      expect(cf.stats.d1LockHolderReleases).toBeGreaterThanOrEqual(2);
      expect(cf.d1Locks.size).toBe(0);
    } finally {
      await cf.restore();
    }
  });

  it('2. Rapid consecutive edit-pending edits on the SAME pending transaction succeed under Cloudflare KV lock release (<1s) without 15s lock stall', async () => {
    const cf = setupMockCloudflareKVAndD1Locks();
    try {
      const sender = await quickVerifiedUser('rpeds');
      const target = await quickVerifiedUser('rpedt');
      await linkFriends(sender, target);

      const seedRes = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-fairshare-test', 'true')
        .send({
          userId: sender.id,
          accountId: 'acc_current',
          mode: 'ONLINE',
          walletCash: 500,
          hasManualBaseCash: true,
        });
      expect(seedRes.status).toBe(200);

      const txId = `tx_rapid_pend_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUsername: sender.username,
          senderUserId: sender.id,
          senderName: sender.name,
          targetUsername: target.username,
          targetUserId: target.id,
          transaction: {
            id: txId,
            contactId: `c-online-friend-${target.id}`,
            contactName: `@${target.username}`,
            senderUsername: sender.username,
            targetUsername: target.username,
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            note: 'Initial pending note',
          },
        });
      expect(createRes.status).toBe(200);

      // 3 rapid consecutive edits on the exact same pending tx within <1s (max 3/24h quota)
      const editAmounts = [35, 45, 60];
      let thirdModId = '';
      for (let i = 0; i < editAmounts.length; i++) {
        const modId = `mod_rapid_${i}_${Date.now()}`;
        if (i === 2) thirdModId = modId;
        const editRes = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({
            transactionId: txId,
            accountId: 'acc_current',
            senderUsername: sender.username,
            targetUsername: target.username,
            newAmount: editAmounts[i],
            newCurrency: 'USD',
            newNote: `Rapid Edit #${i + 1}`,
            modId,
            modifiedAt: new Date(Date.now() + i * 10).toISOString(),
          });
        expect(editRes.status).toBe(200);
        expect(editRes.body.success).toBe(true);
        expect(editRes.body.transaction?.originalAmount).toBe(editAmounts[i]);
      }

      // Ensure Cloudflare tx lock was actively released after edit-pending (no lingering 15s lock!)
      const lockKeysStillPresent = Array.from(cf.kvStore.keys()).filter((k) =>
        k.startsWith('fairshare_resolved_lock_')
      );
      expect(lockKeysStillPresent).toHaveLength(0);
      expect(cf.stats.kvDeletes.some((k) => k.startsWith('fairshare_resolved_lock_'))).toBe(true);

      // Replaying the 3rd edit's modId is idempotent (returns 200 without exceeding quota or duplicating history)
      const replayRes = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({
          transactionId: txId,
          accountId: 'acc_current',
          senderUsername: sender.username,
          targetUsername: target.username,
          newAmount: 60,
          newCurrency: 'USD',
          newNote: 'Rapid Edit #3',
          modId: thirdModId,
        });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.idempotentRetry).toBe(true);

      // 4th distinct edit hits the silent 3/24h pending edit limit (HTTP 400)
      const fourthLimitRes = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${sender.token}`)
        .send({
          transactionId: txId,
          accountId: 'acc_current',
          senderUsername: sender.username,
          targetUsername: target.username,
          newAmount: 65,
          newCurrency: 'USD',
          newNote: 'Rapid Edit #4',
          modId: `mod_rapid_4_${Date.now()}`,
        });
      expect(fourthLimitRes.status).toBe(400);

      const [sRestored, tRestored] = await Promise.all([
        request(app)
          .post('/api/sync/restore')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({ userId: sender.id, accountId: 'acc_current', mode: 'ONLINE' }),
        request(app)
          .post('/api/sync/restore')
          .set('Authorization', `Bearer ${target.token}`)
          .send({ userId: target.id, accountId: 'acc_current', mode: 'ONLINE' }),
      ]);
      expect(sRestored.status).toBe(200);
      expect(tRestored.status).toBe(200);

      const sTx = (sRestored.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      const tTx = (tRestored.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(sTx?.originalAmount).toBe(60);
      expect(tTx?.originalAmount).toBe(60);
      expect(sTx?.note).toBe('Rapid Edit #3');
      expect(String(tTx?.note || '')).toContain('Rapid Edit #3');
      expect(sTx?.pendingEditTimestamps?.length).toBe(3);
      expect(tTx?.pendingEditTimestamps?.length).toBe(3);
      expect(sRestored.body.walletCash).toBe(440);
    } finally {
      await cf.restore();
    }
  });

  it('3. Fires 5 simultaneous edit-pending requests across 5 pending transactions for the same user with zero failures and 100% ledger parity', async () => {
    const cf = setupMockCloudflareKVAndD1Locks();
    try {
      const sender = await quickVerifiedUser('bats');
      const target = await quickVerifiedUser('batt');
      await linkFriends(sender, target);

      const seedRes = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('x-fairshare-test', 'true')
        .send({
          userId: sender.id,
          accountId: 'acc_current',
          mode: 'ONLINE',
          walletCash: 1000,
          hasManualBaseCash: true,
        });
      expect(seedRes.status).toBe(200);

      const txIds: string[] = [];
      for (let i = 0; i < 5; i++) {
        const id = `tx_batch_pend_${i}_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
        txIds.push(id);
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${sender.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUsername: sender.username,
            senderUserId: sender.id,
            senderName: sender.name,
            targetUsername: target.username,
            targetUserId: target.id,
            transaction: {
              id,
              contactId: `c-online-friend-${target.id}`,
              contactName: `@${target.username}`,
              senderUsername: sender.username,
              targetUsername: target.username,
              signedAmount: -10,
              originalAmount: 10,
              originalCurrency: 'USD',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              status: 'PENDING_APPROVAL',
              mode: 'ONLINE',
            },
          });
        expect(cr.status).toBe(200);
      }

      // Edit all 5 simultaneously (from initial 10 each -> 30 each; total wallet delta = -100, remaining = 850)
      const concurrentEdits = txIds.map((id, idx) =>
        request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({
            transactionId: id,
            accountId: 'acc_current',
            senderUsername: sender.username,
            targetUsername: target.username,
            newAmount: 30,
            newCurrency: 'USD',
            newNote: `Batch Updated #${idx + 1}`,
            modId: `mod_batch_${idx}_${Date.now()}`,
            modifiedAt: new Date(Date.now() + idx * 5).toISOString(),
          })
      );

      const editResponses = await Promise.all(concurrentEdits);
      for (const r of editResponses) {
        expect(r.status).toBe(200);
        expect(r.body.success).toBe(true);
      }

      const [sFinal, tFinal] = await Promise.all([
        request(app)
          .post('/api/sync/restore')
          .set('Authorization', `Bearer ${sender.token}`)
          .send({ userId: sender.id, accountId: 'acc_current', mode: 'ONLINE' }),
        request(app)
          .post('/api/sync/restore')
          .set('Authorization', `Bearer ${target.token}`)
          .send({ userId: target.id, accountId: 'acc_current', mode: 'ONLINE' }),
      ]);

      expect(sFinal.status).toBe(200);
      expect(tFinal.status).toBe(200);
      expect(sFinal.body.walletCash).toBe(850); // 1000 - 5 * 30

      for (let i = 0; i < txIds.length; i++) {
        const sTx = (sFinal.body.transactions || []).find((t: any) => t.id === txIds[i] || t.originalTxId === txIds[i]);
        const tTx = (tFinal.body.transactions || []).find((t: any) => t.id === txIds[i] || t.originalTxId === txIds[i]);
        expect(sTx?.originalAmount).toBe(30);
        expect(tTx?.originalAmount).toBe(30);
        expect(sTx?.note).toBe(`Batch Updated #${i + 1}`);
        expect(String(tTx?.note || '')).toContain(`Batch Updated #${i + 1}`);
        expect(sTx?.pendingEditTimestamps?.length).toBe(1);
        expect(tTx?.pendingEditTimestamps?.length).toBe(1);
      }
    } finally {
      await cf.restore();
    }
  });

  it('4. apiService editPendingTransaction, editDirectTransaction, and modifyConfirmedDebt safely survive HTML 504 deployment error pages and retry once', async () => {
    const origFetch = (globalThis as any).fetch;
    try {
      const testRetryEndpoint = async (fn: () => Promise<any>) => {
        let calls = 0;
        (globalThis as any).fetch = async () => {
          calls += 1;
          if (calls === 1) {
            return new Response('<html><body>An error occurred on your deployment</body></html>', {
              status: 504,
              headers: { 'Content-Type': 'text/html' },
            });
          }
          return new Response(JSON.stringify({ success: true, walletCash: 120 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        };
        const res = await fn();
        expect(calls).toBe(2);
        expect(res.success).toBe(true);
        expect(res.walletCash).toBe(120);
      };

      await testRetryEndpoint(() =>
        apiService.editPendingTransaction({
          transactionId: 'tx_1',
          senderUsername: 'alice',
          newAmount: 50,
        })
      );
      await testRetryEndpoint(() =>
        apiService.editDirectTransaction({
          userId: 'u_1',
          transactionId: 'tx_2',
          updates: { originalAmount: 50, flowType: 'EXPENSE' },
        })
      );
      await testRetryEndpoint(() =>
        apiService.modifyConfirmedDebt({
          transactionId: 'tx_3',
          actorUsername: 'alice',
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 50,
        })
      );

      // When both attempts return non-JSON 504 HTML, return structured retryable error without SyntaxError crash
      (globalThis as any).fetch = async () =>
        new Response('An error occurred on your deployment', {
          status: 504,
          headers: { 'Content-Type': 'text/plain' },
        });
      const failRes = await apiService.editDirectTransaction({
        userId: 'u_1',
        transactionId: 'tx_2',
        updates: { originalAmount: 50, flowType: 'EXPENSE' },
      });
      expect(failRes.success).toBe(false);
      expect(failRes.statusCode).toBe(504);
      expect(failRes.retryable).toBe(true);
    } finally {
      (globalThis as any).fetch = origFetch;
    }
  });

  it('5. applySurgicalEditRollback reverts ONLY the failed edit transaction & wallet delta while keeping concurrent sibling edits intact', () => {
    const mkPending = (id: string, amount: number, note: string): Transaction => ({
      id,
      contactId: 'c-friend-1',
      contactName: '@friend',
      senderUsername: 'me',
      targetUsername: 'friend',
      signedAmount: -amount,
      originalAmount: amount,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      date: '2026-12-01T00:00:00.000Z',
      status: 'PENDING_APPROVAL',
      note,
      mode: 'ONLINE',
    });

    const contacts: Contact[] = [
      {
        id: 'c-friend-1',
        name: '@friend',
        username: 'friend',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: '2026-12-01T00:00:00.000Z',
        isOnline: true,
        isFriend: true,
        mode: 'ONLINE',
      },
    ];

    const tx1Before = mkPending('tx-pend-1', 20, 'Before 1');
    const tx1EditedOptimistic = mkPending('tx-pend-1', 50, 'Edited 1 (failed)'); // wallet delta -30
    const tx2EditedSibling = mkPending('tx-pend-2', 40, 'Edited 2 (succeeded)'); // started at 10 -> 40, delta -30

    // Starting cash was 200; tx1 delta -30 & tx2 delta -30 -> currentCash = 140
    const prevMap = new Map<string, Transaction>([['tx-pend-1', tx1Before]]);
    const rolled = applySurgicalEditRollback({
      currentTxs: [tx1EditedOptimistic, tx2EditedSibling],
      txAliases: new Set(['tx-pend-1', 'tx_mirror_tx-pend-1']),
      prevTxsById: prevMap,
      currentContacts: contacts,
      currentCash: 140,
      walletCashDeltaApplied: -30,
      walletCurrency: 'USD',
      ownerUsername: 'me',
    });

    const r1 = rolled.transactions.find((t) => t.id === 'tx-pend-1');
    const r2 = rolled.transactions.find((t) => t.id === 'tx-pend-2');
    expect(r1?.originalAmount).toBe(20);
    expect(r1?.note).toBe('Before 1');
    expect(r2?.originalAmount).toBe(40);
    expect(r2?.note).toBe('Edited 2 (succeeded)');
    expect(rolled.walletCash).toBe(170);
  });
});
