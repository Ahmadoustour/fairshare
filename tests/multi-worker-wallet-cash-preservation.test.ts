import fs from 'fs';
import path from 'path';
import request from 'supertest';
import {
  app,
  USERS_SPLIT_DIR,
  LEDGERS_SPLIT_DIR,
  mergeRemoteLedgerEntry,
  migrateAllLegacyStorageToSplit,
} from '../api/index.ts';

async function registerVerifiedUser(prefix: string) {
  const sfx = `${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 900 + 100)}`;
  const username = `${prefix}_${sfx}`;
  const email = `${username}@example.com`;
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('x-test-bypass-bot', 'true')
    .send({ username, email, password: 'Password123!', name: `${prefix} User` });
  expect([200, 201]).toContain(regRes.status);
  const user = regRes.body.user;
  const regToken = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email, username });
  expect(otpRes.status).toBe(200);

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .send({ userId: user.id, email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('x-bypass-cooldown', 'true')
    .send({ identifier: username, password: 'Password123!' });
  expect(loginRes.status).toBe(200);
  return { user: loginRes.body.user, token: loginRes.body.token as string };
}

function setupMockCloudflareKV() {
  const kvStore = new Map<string, string>();
  const origEnv = {
    TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_KV_NAMESPACE_ID: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
    CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
  };
  const origFetch = globalThis.fetch;

  process.env.TEST_CLOUDFLARE = '1';
  process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-multiworker-test';
  process.env.CLOUDFLARE_API_TOKEN = 'cf-tok-multiworker-test';
  process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf-kv-multiworker-test';
  delete process.env.CLOUDFLARE_D1_DATABASE_ID;

  (globalThis as any).fetch = async (input: any, init?: any) => {
    const urlStr = typeof input === 'string' ? input : String(input?.url || '');
    const method = String(init?.method || 'GET').toUpperCase();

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
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      const marker = '/values/';
      const idx = urlStr.indexOf(marker);
      if (idx !== -1) {
        const key = decodeURIComponent(urlStr.slice(idx + marker.length).split('?')[0]);
        if (method === 'GET') {
          if (!kvStore.has(key)) {
            return new Response('', { status: 404 });
          }
          return new Response(kvStore.get(key)!, { status: 200 });
        }
        if (method === 'PUT') {
          kvStore.set(key, String(init?.body ?? ''));
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (method === 'DELETE') {
          kvStore.delete(key);
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
      }
    }

    return new Response(JSON.stringify({ success: false }), { status: 404 });
  };

  return {
    kvStore,
    restore: () => {
      (globalThis as any).fetch = origFetch;
      if (origEnv.TEST_CLOUDFLARE === undefined) delete process.env.TEST_CLOUDFLARE;
      else process.env.TEST_CLOUDFLARE = origEnv.TEST_CLOUDFLARE;
      if (origEnv.CLOUDFLARE_ACCOUNT_ID === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
      else process.env.CLOUDFLARE_ACCOUNT_ID = origEnv.CLOUDFLARE_ACCOUNT_ID;
      if (origEnv.CLOUDFLARE_API_TOKEN === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
      else process.env.CLOUDFLARE_API_TOKEN = origEnv.CLOUDFLARE_API_TOKEN;
      if (origEnv.CLOUDFLARE_KV_NAMESPACE_ID === undefined) delete process.env.CLOUDFLARE_KV_NAMESPACE_ID;
      else process.env.CLOUDFLARE_KV_NAMESPACE_ID = origEnv.CLOUDFLARE_KV_NAMESPACE_ID;
      if (origEnv.CLOUDFLARE_D1_DATABASE_ID === undefined) delete process.env.CLOUDFLARE_D1_DATABASE_ID;
      else process.env.CLOUDFLARE_D1_DATABASE_ID = origEnv.CLOUDFLARE_D1_DATABASE_ID;
    },
  };
}

describe('Multi-Worker Distributed Cache & Wallet Cash Preservation', () => {
  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  it('preserves $150 wallet cash across stale Worker B cache, pending online requests, /api/sync/backup, /api/sync/restore, /api/auth/me, and lending debt creation', async () => {
    const cf = setupMockCloudflareKV();
    try {
      // 1. Register two verified users and become bilateral friends
      const userA = await registerVerifiedUser('mw_a');
      const userB = await registerVerifiedUser('mw_b');

      const frRes = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ senderUsername: userA.user.username, targetUsername: userB.user.username });
      expect(frRes.status).toBe(200);

      const listRes = await request(app)
        .get(`/api/friends/requests?username=${userB.user.username}`)
        .set('Authorization', `Bearer ${userB.token}`);
      expect(listRes.status).toBe(200);
      const reqId = (listRes.body.incoming || []).find((x: any) => x.senderUsername === userA.user.username)?.id;
      expect(reqId).toBeDefined();

      const accRes = await request(app)
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ requestId: reqId, action: 'ACCEPT', username: userB.user.username });
      expect(accRes.status).toBe(200);

      // 2. Add a local contact first and sync backup with walletCash: 0 (initial state before $150 return)
      const localContactId = `c-online-local-mw-${Date.now()}`;
      const localContact = {
        id: localContactId,
        name: 'Local Peer MW',
        netBalance: 0,
        currency: 'USD',
        isOnline: true,
        isOnlineLocal: true,
        mode: 'ONLINE',
      };

      const initBackupRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          username: userA.user.username,
          accountId: userA.user.id,
          mode: 'ONLINE',
          walletCash: 0,
          currency: 'USD',
          contacts: [localContact],
          transactions: [],
        });
      expect(initBackupRes.status).toBe(200);
      expect(initBackupRes.body.walletCash).toBe(0);

      // 3. Record +$150 direct return/income via /api/transactions/create-direct (Worker A)
      const incomeTxId = `tx_mw_inc_${Date.now()}`;
      const incomeRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.user.username,
          mode: 'ONLINE',
          transaction: {
            id: incomeTxId,
            contactId: 'c-cash-1',
            contactName: 'Direct Income',
            signedAmount: 150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'INCOME',
            isDirectCashflow: true,
            category: 'Cash & Wallet',
            date: new Date().toISOString(),
          },
        });
      expect(incomeRes.status).toBe(200);
      expect(incomeRes.body.walletCash).toBe(150);

      // 4. Send two pending online requests to friend B via /api/transactions/create-online
      for (let i = 1; i <= 2; i += 1) {
        const reqOnlineRes = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${userA.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userA.user.id,
            senderUsername: userA.user.username,
            senderName: 'MW User A',
            targetUsername: userB.user.username,
            transaction: {
              id: `tx_mw_pend_${i}_${Date.now()}`,
              contactName: `@${userB.user.username}`,
              signedAmount: 30 * i,
              originalAmount: 30 * i,
              originalCurrency: 'USD',
              flowType: 'THEY_OWE_YOU',
              category: 'Loan & Repayment',
              dueDate: new Date(Date.now() + 86400000).toISOString(),
            },
          });
        expect(reqOnlineRes.status).toBe(200);
        expect(reqOnlineRes.body.walletCash).toBe(150);
      }

      // 5. Verify Cloudflare KV holds walletCash: 150
      const kvUserKey = `fairshare_user:${encodeURIComponent(String(userA.user.id).toLowerCase())}`;
      const kvUserBefore = JSON.parse(cf.kvStore.get(kvUserKey) || '{}');
      expect(kvUserBefore.walletCash).toBe(150);
      expect(typeof kvUserBefore.walletCashUpdatedAt).toBe('number');

      // 6. Simulate Worker B warm stale cache (holds old user.walletCash = 0 and stale ledger walletCash = 0 on disk/memory,
      // while Cloudflare KV holds Worker A's 150!)
      const userSplitPath = path.join(USERS_SPLIT_DIR, `${encodeURIComponent(String(userA.user.id).toLowerCase())}.json`);
      if (fs.existsSync(userSplitPath)) {
        const staleUser = JSON.parse(fs.readFileSync(userSplitPath, 'utf-8'));
        staleUser.walletCash = 0;
        staleUser.walletCashUpdatedAt = 1;
        fs.writeFileSync(userSplitPath, JSON.stringify(staleUser), 'utf-8');
      }
      const ledgerFilePrefix = encodeURIComponent(`${String(userA.user.id).toLowerCase()}_`);
      for (const fname of fs.readdirSync(LEDGERS_SPLIT_DIR)) {
        if (fname.startsWith(ledgerFilePrefix) && fname.endsWith('_ONLINE.json')) {
          const fpath = path.join(LEDGERS_SPLIT_DIR, fname);
          const staleLedger = JSON.parse(fs.readFileSync(fpath, 'utf-8'));
          staleLedger.walletCash = 0;
          staleLedger.walletCashUpdatedAt = 1;
          fs.writeFileSync(fpath, JSON.stringify(staleLedger), 'utf-8');
        }
      }
      // Reload memory caches from the stale split disk (simulating a separate worker container)
      await migrateAllLegacyStorageToSplit();

      // Also introduce split-brain inside Cloudflare KV: stale user record has walletCash: 0 at older timestamp,
      // while ledger in KV has walletCash: 150 at newer walletCashUpdatedAt!
      const staleKvUser = {
        ...kvUserBefore,
        walletCash: 0,
        walletCashUpdatedAt: (kvUserBefore.walletCashUpdatedAt || 1000) - 5000,
      };
      cf.kvStore.set(kvUserKey, JSON.stringify(staleKvUser));

      // 7. Browser sends stale /api/sync/backup with walletCash: 0 AND runs poll /api/sync/restore + /api/auth/me immediately
      const backupOnWorkerB = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          username: userA.user.username,
          accountId: userA.user.id,
          mode: 'ONLINE',
          walletCash: 0,
          currency: 'USD',
          contacts: [localContact],
          transactions: [
            {
              id: incomeTxId,
              contactId: 'c-cash-1',
              contactName: 'Direct Income',
              signedAmount: 150,
              originalAmount: 150,
              originalCurrency: 'USD',
              flowType: 'INCOME',
              isDirectCashflow: true,
              status: 'CONFIRMED',
              date: new Date().toISOString(),
            },
          ],
        });
      expect(backupOnWorkerB.status).toBe(200);
      expect(backupOnWorkerB.body.walletCash).toBe(150);

      const restoreOnWorkerB = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          username: userA.user.username,
          accountId: userA.user.id,
          mode: 'ONLINE',
        });
      expect(restoreOnWorkerB.status).toBe(200);
      expect(restoreOnWorkerB.body.walletCash).toBe(150);

      const meOnWorkerB = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(meOnWorkerB.status).toBe(200);
      expect(meOnWorkerB.body.user.walletCash).toBe(150);

      // Confirm KV user was healed back to 150 (never overwritten with 0!)
      const kvUserAfter = JSON.parse(cf.kvStore.get(kvUserKey) || '{}');
      expect(kvUserAfter.walletCash).toBe(150);

      // 8. User creates lending debt ("دين لك" / YOU_PAID_THEM) for $100 using the preserved $150 wallet cash
      const lendDebtRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.user.username,
          mode: 'ONLINE',
          localContact,
          transaction: {
            id: `tx_mw_lend_${Date.now()}`,
            contactId: localContactId,
            contactName: localContact.name,
            signedAmount: -100,
            originalAmount: 100,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 86400000).toISOString(),
          },
        });
      expect(lendDebtRes.status).toBe(200);
      expect(lendDebtRes.body.walletCash).toBe(50);

      // Verify restore & /api/auth/me persist exact remaining $50
      const postLendRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ userId: userA.user.id, username: userA.user.username, accountId: userA.user.id, mode: 'ONLINE' });
      expect(postLendRestore.status).toBe(200);
      expect(postLendRestore.body.walletCash).toBe(50);

      const postLendMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(postLendMe.status).toBe(200);
      expect(postLendMe.body.user.walletCash).toBe(50);

      // 9. Legitimate spend-to-zero ($50 expense) propagates cleanly across stale cache & workers
      const spendZeroRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.user.username,
          mode: 'ONLINE',
          transaction: {
            id: `tx_mw_spend_zero_${Date.now()}`,
            contactId: 'c-cash-1',
            contactName: 'Direct Expense',
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            category: 'Cash & Wallet',
            date: new Date().toISOString(),
          },
        });
      expect(spendZeroRes.status).toBe(200);
      expect(spendZeroRes.body.walletCash).toBe(0);

      // Even if an older stale ledger entry on disk still holds 50 with an older walletCashUpdatedAt,
      // canonical resolution picks 0 because its walletCashUpdatedAt is strictly newer!
      for (const fname of fs.readdirSync(LEDGERS_SPLIT_DIR)) {
        if (fname.startsWith(ledgerFilePrefix) && fname.endsWith('_ONLINE.json')) {
          const fpath = path.join(LEDGERS_SPLIT_DIR, fname);
          const olderCache = JSON.parse(fs.readFileSync(fpath, 'utf-8'));
          olderCache.walletCash = 50;
          olderCache.walletCashUpdatedAt = 1;
          fs.writeFileSync(fpath, JSON.stringify(olderCache), 'utf-8');
        }
      }
      await migrateAllLegacyStorageToSplit();

      const afterZeroRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ userId: userA.user.id, username: userA.user.username, accountId: userA.user.id, mode: 'ONLINE' });
      expect(afterZeroRestore.status).toBe(200);
      expect(afterZeroRestore.body.walletCash).toBe(0);

      const afterZeroMe = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(afterZeroMe.status).toBe(200);
      expect(afterZeroMe.body.user.walletCash).toBe(0);
    } finally {
      cf.restore();
    }
  });

  it('mergeRemoteLedgerEntry preserves transactions & walletCash from remote when local has empty transactions or stale 0, and respects newer spend-to-zero walletCashUpdatedAt', () => {
    const t1 = 1700000001000;
    const t2 = 1700000005000;

    // Case A: Local stale worker has empty transactions & walletCash: 0 (with newer updatedAt),
    // Remote has real transaction + walletCash: 150 at t1
    const mergedA = mergeRemoteLedgerEntry(
      'u1_u1_ONLINE',
      {
        userId: 'u1',
        accountId: 'u1',
        mode: 'ONLINE',
        walletCash: 150,
        walletCashUpdatedAt: t1,
        contacts: [{ id: 'c1', name: 'Peer 1' }],
        transactions: [{ id: 'tx_1', signedAmount: 150, status: 'CONFIRMED', date: new Date(t1).toISOString() }],
        updatedAt: new Date(t1).toISOString(),
      },
      {
        userId: 'u1',
        accountId: 'u1',
        mode: 'ONLINE',
        walletCash: 0,
        contacts: [],
        transactions: [],
        updatedAt: new Date(t2).toISOString(),
      }
    );
    expect(mergedA.walletCash).toBe(150);
    expect(mergedA.walletCashUpdatedAt).toBe(t1);
    expect(mergedA.transactions.map((t: any) => t.id)).toContain('tx_1');
    expect(mergedA.contacts.map((c: any) => c.id)).toContain('c1');

    // Case B: Legitimate spend-to-zero on remote (t2 > t1) overrides older local 150 (t1)
    const mergedB = mergeRemoteLedgerEntry(
      'u1_u1_ONLINE',
      {
        userId: 'u1',
        accountId: 'u1',
        mode: 'ONLINE',
        walletCash: 0,
        walletCashUpdatedAt: t2,
        contacts: [],
        transactions: [{ id: 'tx_2', signedAmount: -150, status: 'CONFIRMED', date: new Date(t2).toISOString() }],
        updatedAt: new Date(t2).toISOString(),
      },
      {
        userId: 'u1',
        accountId: 'u1',
        mode: 'ONLINE',
        walletCash: 150,
        walletCashUpdatedAt: t1,
        contacts: [],
        transactions: [{ id: 'tx_1', signedAmount: 150, status: 'CONFIRMED', date: new Date(t1).toISOString() }],
        updatedAt: new Date(t1).toISOString(),
      }
    );
    expect(mergedB.walletCash).toBe(0);
    expect(mergedB.walletCashUpdatedAt).toBe(t2);
  });

  it('recovers primary ledger walletCash from KV even when fairshare_user_ledger_keys index is missing and Worker B cache holds 0', async () => {
    const cf = setupMockCloudflareKV();
    try {
      const userA = await registerVerifiedUser('mw_idx');

      const incomeRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.user.username,
          mode: 'ONLINE',
          transaction: {
            id: `tx_mw_idx_${Date.now()}`,
            contactId: 'c-cash-1',
            contactName: 'Direct Income',
            signedAmount: 150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'INCOME',
            isDirectCashflow: true,
            category: 'Cash & Wallet',
            date: new Date().toISOString(),
          },
        });
      expect(incomeRes.status).toBe(200);
      expect(incomeRes.body.walletCash).toBe(150);

      // Delete all KV ledger index keys so Worker B cannot rely on fairshare_user_ledger_keys
      for (const k of Array.from(cf.kvStore.keys())) {
        if (k.startsWith('fairshare_user_ledger_keys:')) {
          cf.kvStore.delete(k);
        }
      }

      // Corrupt KV user record with stale walletCash: 0 at older timestamp
      const kvUserKey = `fairshare_user:${encodeURIComponent(String(userA.user.id).toLowerCase())}`;
      const kvUserBefore = JSON.parse(cf.kvStore.get(kvUserKey) || '{}');
      cf.kvStore.set(
        kvUserKey,
        JSON.stringify({
          ...kvUserBefore,
          walletCash: 0,
          walletCashUpdatedAt: Math.max(1, (kvUserBefore.walletCashUpdatedAt || 1000) - 5000),
        })
      );

      // Wipe Worker B local split disk files to simulate a cold/stale container
      const userSplitPath = path.join(USERS_SPLIT_DIR, `${encodeURIComponent(String(userA.user.id).toLowerCase())}.json`);
      if (fs.existsSync(userSplitPath)) {
        const staleUser = JSON.parse(fs.readFileSync(userSplitPath, 'utf-8'));
        staleUser.walletCash = 0;
        staleUser.walletCashUpdatedAt = 1;
        fs.writeFileSync(userSplitPath, JSON.stringify(staleUser), 'utf-8');
      }
      const ledgerFilePrefix = encodeURIComponent(`${String(userA.user.id).toLowerCase()}_`);
      for (const fname of fs.readdirSync(LEDGERS_SPLIT_DIR)) {
        if (fname.startsWith(ledgerFilePrefix) && fname.endsWith('_ONLINE.json')) {
          const fpath = path.join(LEDGERS_SPLIT_DIR, fname);
          const staleLedger = JSON.parse(fs.readFileSync(fpath, 'utf-8'));
          staleLedger.walletCash = 0;
          staleLedger.walletCashUpdatedAt = 1;
          fs.writeFileSync(fpath, JSON.stringify(staleLedger), 'utf-8');
        }
      }
      await migrateAllLegacyStorageToSplit();

      // Worker B restore must still find <userId>_<userId>_ONLINE directly in KV and restore $150
      const restoreRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          username: userA.user.username,
          accountId: userA.user.id,
          mode: 'ONLINE',
        });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.walletCash).toBe(150);

      const meRes = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(meRes.status).toBe(200);
      expect(meRes.body.user.walletCash).toBe(150);
    } finally {
      cf.restore();
    }
  });

  it('returns deducted walletCash from /api/transactions/create-online outflow and prevents stale KV user cache from clobbering it', async () => {
    const cf = setupMockCloudflareKV();
    try {
      const userA = await registerVerifiedUser('mw_onl_a');
      const userB = await registerVerifiedUser('mw_onl_b');

      const frRes = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({ senderUsername: userA.user.username, targetUsername: userB.user.username });
      expect(frRes.status).toBe(200);

      const listRes = await request(app)
        .get(`/api/friends/requests?username=${userB.user.username}`)
        .set('Authorization', `Bearer ${userB.token}`);
      const reqId = (listRes.body.incoming || []).find((x: any) => x.senderUsername === userA.user.username)?.id;
      expect(reqId).toBeDefined();

      const accRes = await request(app)
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${userB.token}`)
        .send({ requestId: reqId, action: 'ACCEPT', username: userB.user.username });
      expect(accRes.status).toBe(200);

      // Seed $150 wallet cash
      const incomeRes = await request(app)
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.user.username,
          mode: 'ONLINE',
          transaction: {
            id: `tx_mw_onl_inc_${Date.now()}`,
            contactId: 'c-cash-1',
            contactName: 'Direct Income',
            signedAmount: 150,
            originalAmount: 150,
            originalCurrency: 'USD',
            flowType: 'INCOME',
            isDirectCashflow: true,
            category: 'Cash & Wallet',
            date: new Date().toISOString(),
          },
        });
      expect(incomeRes.status).toBe(200);
      expect(incomeRes.body.walletCash).toBe(150);

      // Send online lending request (YOU_PAID_THEM, $40) via /api/transactions/create-online
      const lendOnlineRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${userA.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: userA.user.id,
          senderUsername: userA.user.username,
          senderName: 'MW Online User A',
          targetUsername: userB.user.username,
          transaction: {
            id: `tx_mw_onl_lend_${Date.now()}`,
            contactName: `@${userB.user.username}`,
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            dueDate: new Date(Date.now() + 86400000).toISOString(),
          },
        });
      expect(lendOnlineRes.status).toBe(200);
      expect(lendOnlineRes.body.walletCash).toBe(110);
      expect(typeof lendOnlineRes.body.walletCashUpdatedAt).toBe('number');

      // Put stale walletCash: 0 with older timestamp into KV user record while memory has newer 110;
      // mergeUserIntoMemoryCache on /api/auth/me must keep 110 instead of clobbering memory with stale KV 0.
      const kvUserKey = `fairshare_user:${encodeURIComponent(String(userA.user.id).toLowerCase())}`;
      const kvUserCurrent = JSON.parse(cf.kvStore.get(kvUserKey) || '{}');
      cf.kvStore.set(
        kvUserKey,
        JSON.stringify({
          ...kvUserCurrent,
          walletCash: 0,
          walletCashUpdatedAt: Math.max(1, (kvUserCurrent.walletCashUpdatedAt || 1000) - 5000),
        })
      );

      const meAfterStaleKv = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${userA.token}`);
      expect(meAfterStaleKv.status).toBe(200);
      expect(meAfterStaleKv.body.user.walletCash).toBe(110);

      const restoreAfterStaleKv = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          username: userA.user.username,
          accountId: userA.user.id,
          mode: 'ONLINE',
        });
      expect(restoreAfterStaleKv.status).toBe(200);
      expect(restoreAfterStaleKv.body.walletCash).toBe(110);
    } finally {
      cf.restore();
    }
  });
});
