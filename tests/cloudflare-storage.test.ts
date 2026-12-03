import fs from 'fs';
import path from 'path';
import { jest } from '@jest/globals';
import request from 'supertest';
import {
  app,
  DATA_DIR,
  USERS_FILE,
  LEDGERS_FILE,
  USERS_SPLIT_DIR,
  LEDGERS_SPLIT_DIR,
  clearCloudflareDatabase,
  migrateAllLegacyStorageToSplit,
  withUserLocks,
} from '../api/index.ts';
import {
  getCloudflareConfig,
  isCloudflareConfigured,
  saveOtpToCloudflare,
  getOtpFromCloudflare,
  deleteOtpFromCloudflare,
} from '../api/cloudflare.ts';

async function registerVerifiedTestUser(username: string, email: string, password: string, name: string) {
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .send({ username, email, password, name });
  expect(regRes.status).toBe(201);
  const user = regRes.body.user;
  const regToken = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('x-bypass-cooldown', 'true')
    .send({ identifier: username, password });
  expect(loginRes.status).toBe(200);
  return { user: loginRes.body.user, token: loginRes.body.token as string };
}

describe('Cloudflare Edge Storage Integration & Migration Invariants', () => {
  it('Cloud Provider Info endpoint confirms Cloudflare as primary cloud provider', async () => {
    const res = await request(app).get('/api/config/cloud-provider');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(typeof res.body.cloudflare).toBe('boolean');
  });

  it('Legacy /api/config/firebase endpoint returns decommissioned Cloudflare provider status without crash', async () => {
    const res = await request(app).get('/api/config/firebase');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(res.body.apiKey).toBe('');
  });

  it('Cloudflare status endpoint (/api/cloudflare/status) returns safe status report without leaking secrets', async () => {
    const res = await request(app).get('/api/cloudflare/status');
    expect(res.status).toBe(200);
    expect(res.body.provider).toBe('cloudflare');
    expect(typeof res.body.configured).toBe('boolean');
    expect(typeof res.body.verified).toBe('boolean');
    expect(res.body).not.toHaveProperty('apiToken');
    expect(res.body).not.toHaveProperty('token');
  });

  it('Cloudflare OTP helpers enforce unconfigured guard and perform KV PUT/GET/DELETE roundtrip when configured', async () => {
    expect(isCloudflareConfigured()).toBe(false);
    expect(
      await saveOtpToCloudflare('test_user@example.com', {
        otp: '123456',
        type: 'email_verification',
        email: 'test_user@example.com',
      })
    ).toBe(false);
    expect(await getOtpFromCloudflare('test_user@example.com')).toBeNull();
    expect(await deleteOtpFromCloudflare('test_user@example.com')).toBe(false);

    const prevEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CF_API_TOKEN: process.env.CF_API_TOKEN,
      CF_ACCOUNT_ID: process.env.CF_ACCOUNT_ID,
      CF_KV_NAMESPACE_ID: process.env.CF_KV_NAMESPACE_ID,
    };
    const origFetch = global.fetch;
    const kvStore = new Map<string, string>();

    try {
      process.env.TEST_CLOUDFLARE = 'true';
      process.env.CF_API_TOKEN = 'cf_test_token';
      process.env.CF_ACCOUNT_ID = 'cf_test_acc';
      process.env.CF_KV_NAMESPACE_ID = 'cf_test_kv';

      global.fetch = jest.fn(async (input: any, init?: any) => {
        const url = String(input);
        const method = String(init?.method || 'GET').toUpperCase();
        const keyPart = decodeURIComponent(url.split('/values/')[1]?.split('?')[0] || '');
        if (method === 'PUT') {
          kvStore.set(keyPart, String(init?.body || ''));
          return { ok: true, status: 200, json: async () => ({ success: true }) } as any;
        }
        if (method === 'GET') {
          if (!kvStore.has(keyPart)) {
            return { ok: false, status: 404, text: async () => '' } as any;
          }
          const raw = kvStore.get(keyPart)!;
          return { ok: true, status: 200, text: async () => raw } as any;
        }
        if (method === 'DELETE') {
          const existed = kvStore.delete(keyPart);
          return { ok: existed, status: existed ? 200 : 404 } as any;
        }
        return { ok: false, status: 400 } as any;
      }) as any;

      expect(isCloudflareConfigured()).toBe(true);
      const saved = await saveOtpToCloudflare('test_user@example.com', {
        otp: '654321',
        type: 'email_verification',
        email: 'test_user@example.com',
      });
      expect(saved).toBe(true);

      const loaded = await getOtpFromCloudflare('test_user@example.com');
      expect(loaded).not.toBeNull();
      expect(loaded?.otp).toBe('654321');
      expect(loaded?.type).toBe('email_verification');

      const deleted = await deleteOtpFromCloudflare('test_user@example.com');
      expect(deleted).toBe(true);
      expect(await getOtpFromCloudflare('test_user@example.com')).toBeNull();
    } finally {
      global.fetch = origFetch;
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('getCloudflareConfig reads trimmed environment variables or empty strings', () => {
    const cfg = getCloudflareConfig();
    expect(typeof cfg.apiToken).toBe('string');
    expect(typeof cfg.accountId).toBe('string');
    expect(cfg.apiToken).not.toMatch(/^\s+|\s+$/);
    expect(cfg.accountId).not.toMatch(/^\s+|\s+$/);
  });

  it('1) Concurrent isolated writes create separate split files per user and per ledger without cross-overwrite', async () => {
    const ts = Date.now();
    const u1 = await registerVerifiedTestUser(
      `split_iso_a_${ts}`,
      `split.iso.a.${ts}@example.com`,
      'Pass123!@#',
      'Split User A'
    );
    const u2 = await registerVerifiedTestUser(
      `split_iso_b_${ts}`,
      `split.iso.b.${ts}@example.com`,
      'Pass123!@#',
      'Split User B'
    );

    const [subARes, subBRes] = await Promise.all([
      request(app)
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${u1.token}`)
        .set('x-device-id', `cf-iso-dev-a-${ts}`)
        .set('User-Agent', 'Mozilla/5.0 FairShare-CFStorageTest')
        .send({
          userId: u1.user.id,
          accounts: [{ id: `acc_a_${ts}`, username: `sub_a_${ts}`, name: 'Sub A', mode: 'ONLINE' }],
        }),
      request(app)
        .post('/api/sync/accounts')
        .set('Authorization', `Bearer ${u2.token}`)
        .set('x-device-id', `cf-iso-dev-b-${ts}`)
        .set('User-Agent', 'Mozilla/5.0 FairShare-CFStorageTest')
        .send({
          userId: u2.user.id,
          accounts: [{ id: `acc_b_${ts}`, username: `sub_b_${ts}`, name: 'Sub B', mode: 'ONLINE' }],
        }),
    ]);
    expect(subARes.status).toBe(200);
    expect(subBRes.status).toBe(200);
    const accIdA = (subARes.body.accounts || []).find((a: any) => a.username === `sub_a_${ts}`)?.id || `acc_a_${ts}`;
    const accIdB = (subBRes.body.accounts || []).find((a: any) => a.username === `sub_b_${ts}`)?.id || `acc_b_${ts}`;

    await Promise.all([
      request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({ userId: u1.user.id, accountId: accIdA, walletCash: 250, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' }),
      request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({ userId: u2.user.id, accountId: accIdB, walletCash: 780, currency: 'EUR', walletCurrency: 'EUR', mode: 'ONLINE' }),
    ]);

    const [syncA, syncB] = await Promise.all([
      request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          userId: u1.user.id,
          username: u1.user.username,
          accountId: accIdA,
          currency: 'USD',
          contacts: [{ id: `lc_a_${ts}`, name: 'Local Contact A', netBalance: 40, currency: 'USD' }],
          transactions: [
            {
              id: `tx_a_${ts}`,
              contactId: `lc_a_${ts}`,
              contactName: 'Local Contact A',
              signedAmount: 40,
              currency: 'USD',
              status: 'CONFIRMED',
              date: new Date().toISOString(),
            },
          ],
        }),
      request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u2.token}`)
        .send({
          userId: u2.user.id,
          username: u2.user.username,
          accountId: accIdB,
          currency: 'EUR',
          contacts: [{ id: `lc_b_${ts}`, name: 'Local Contact B', netBalance: -95, currency: 'EUR' }],
          transactions: [
            {
              id: `tx_b_${ts}`,
              contactId: `lc_b_${ts}`,
              contactName: 'Local Contact B',
              signedAmount: -95,
              currency: 'EUR',
              status: 'CONFIRMED',
              date: new Date().toISOString(),
            },
          ],
        }),
    ]);

    expect(syncA.status).toBe(200);
    expect(syncA.body.success).toBe(true);
    expect(syncB.status).toBe(200);
    expect(syncB.body.success).toBe(true);

    const userSplitFiles = fs.readdirSync(USERS_SPLIT_DIR).filter((f) => f.endsWith('.json'));
    expect(userSplitFiles.some((f) => f.includes(encodeURIComponent(u1.user.id)))).toBe(true);
    expect(userSplitFiles.some((f) => f.includes(encodeURIComponent(u2.user.id)))).toBe(true);

    const ledgerSplitFiles = fs.readdirSync(LEDGERS_SPLIT_DIR).filter((f) => f.endsWith('.json'));
    const ledgerKeyA = `${u1.user.id}_${accIdA}_ONLINE`;
    const ledgerKeyB = `${u2.user.id}_${accIdB}_ONLINE`;
    expect(ledgerSplitFiles.some((f) => f.includes(encodeURIComponent(ledgerKeyA)))).toBe(true);
    expect(ledgerSplitFiles.some((f) => f.includes(encodeURIComponent(ledgerKeyB)))).toBe(true);

    const fileA = JSON.parse(
      fs.readFileSync(path.join(LEDGERS_SPLIT_DIR, `${encodeURIComponent(ledgerKeyA)}.json`), 'utf-8')
    );
    const fileB = JSON.parse(
      fs.readFileSync(path.join(LEDGERS_SPLIT_DIR, `${encodeURIComponent(ledgerKeyB)}.json`), 'utf-8')
    );
    expect(fileA.walletCash).toBe(250);
    expect(fileA.contacts.some((c: any) => c.id === `lc_a_${ts}`)).toBe(true);
    expect(fileA.contacts.some((c: any) => c.id === `lc_b_${ts}`)).toBe(false);
    expect(fileB.walletCash).toBe(780);
    expect(fileB.contacts.some((c: any) => c.id === `lc_b_${ts}`)).toBe(true);
    expect(fileB.contacts.some((c: any) => c.id === `lc_a_${ts}`)).toBe(false);
  });

  it('2) Bilateral withUserLocks prevents deadlocks under inverted key ordering and parallel bilateral HTTP mutations', async () => {
    const executionOrder: string[] = [];
    let sharedCounter = 0;

    // Reverse lock key orders concurrently: must sort canonically and never deadlock
    await Promise.all([
      withUserLocks(['peer_z', 'peer_a'], async () => {
        const before = sharedCounter;
        await new Promise((r) => setTimeout(r, 20));
        sharedCounter = before + 1;
        executionOrder.push('op1');
      }),
      withUserLocks(['peer_a', 'peer_z'], async () => {
        const before = sharedCounter;
        await new Promise((r) => setTimeout(r, 10));
        sharedCounter = before + 1;
        executionOrder.push('op2');
      }),
    ]);

    expect(sharedCounter).toBe(2);
    expect(executionOrder).toHaveLength(2);

    const ts = Date.now();
    const u1 = await registerVerifiedTestUser(
      `bilat_a_${ts}`,
      `bilat.a.${ts}@example.com`,
      'Pass123!@#',
      'Bilateral A'
    );
    const u2 = await registerVerifiedTestUser(
      `bilat_b_${ts}`,
      `bilat.b.${ts}@example.com`,
      'Pass123!@#',
      'Bilateral B'
    );

    const reqFriend = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({
        senderUsername: u1.user.username,
        senderId: u1.user.id,
        senderName: u1.user.name,
        targetUsername: u2.user.username,
      });
    expect(reqFriend.status).toBe(200);

    const listReqs = await request(app)
      .get(`/api/friends/requests?username=${encodeURIComponent(u2.user.username)}&userId=${encodeURIComponent(u2.user.id)}`)
      .set('Authorization', `Bearer ${u2.token}`);
    const pendingReq = (listReqs.body.incoming || []).find(
      (r: any) => String(r.senderUsername || '').toLowerCase() === u1.user.username.toLowerCase()
    );
    expect(pendingReq).toBeDefined();

    const acceptRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${u2.token}`)
      .send({
        requestId: pendingReq.id,
        action: 'ACCEPT',
        username: u2.user.username,
        userId: u2.user.id,
      });
    expect(acceptRes.status).toBe(200);

    const seedRes = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ userId: u1.user.id, walletCash: 55, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
    expect(seedRes.status).toBe(200);

    // Concurrent bilateral requests: unfriend racing sync/backup for same pair
    const [unfriendRes, backupRes] = await Promise.all([
      request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          userId: u1.user.id,
          username: u1.user.username,
          friendUsername: u2.user.username,
          friendUserId: u2.user.id,
        }),
      request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          userId: u1.user.id,
          username: u1.user.username,
          accountId: u1.user.id,
          currency: 'USD',
          contacts: [],
          transactions: [],
        }),
    ]);

    expect([200, 409]).toContain(unfriendRes.status);
    expect(backupRes.status).toBe(200);
    expect(backupRes.body.success).toBe(true);

    // Post-race server consistency verification: ledger backup must persist intact and friendship state must match unfriend outcome
    const postRaceRestore = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u1.token}`)
      .send({ userId: u1.user.id, accountId: u1.user.id, mode: 'ONLINE' });
    expect(postRaceRestore.status).toBe(200);
    expect(postRaceRestore.body.walletCash).toBe(55);

    const postRaceFriends = await request(app)
      .get(`/api/friends/requests?username=${encodeURIComponent(u1.user.username)}&userId=${encodeURIComponent(u1.user.id)}`)
      .set('Authorization', `Bearer ${u1.token}`);
    expect(postRaceFriends.status).toBe(200);
    const stillFriends = (postRaceFriends.body.friends || postRaceFriends.body.accepted || []).some(
      (f: any) => String(f.username || f.senderUsername || f.targetUsername || '').toLowerCase() === u2.user.username.toLowerCase()
    );
    if (unfriendRes.status === 200) {
      expect(stillFriends).toBe(false);
    } else {
      expect(unfriendRes.status).toBe(409);
      expect(unfriendRes.body.inProgress).toBe(true);
      expect(stillFriends).toBe(true);
      const retryUnfriend = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${u1.token}`)
        .send({
          userId: u1.user.id,
          username: u1.user.username,
          friendUsername: u2.user.username,
          friendUserId: u2.user.id,
        });
      expect(retryUnfriend.status).toBe(200);
      const afterRetryFriends = await request(app)
        .get(`/api/friends/requests?username=${encodeURIComponent(u1.user.username)}&userId=${encodeURIComponent(u1.user.id)}`)
        .set('Authorization', `Bearer ${u1.token}`);
      expect(afterRetryFriends.status).toBe(200);
      const stillFriendsAfterRetry = (afterRetryFriends.body.friends || afterRetryFriends.body.accepted || []).some(
        (f: any) => String(f.username || f.senderUsername || f.targetUsername || '').toLowerCase() === u2.user.username.toLowerCase()
      );
      expect(stillFriendsAfterRetry).toBe(false);
    }
  });

  it('3) Lazy migration converts legacy disk & KV blobs into split entities and clearCloudflareDatabase removes all split prefixes', async () => {
    const ts = Date.now();
    const legacyUid = `legacy_uid_${ts}`;
    const legacyUname = `legacy_user_${ts}`;
    const legacyEmail = `legacy.${ts}@example.com`;
    const legacyLedgerKey = `${legacyUid}_acc_legacy_${ts}_ONLINE`;

    // 3A. Legacy disk files -> split files via migrateAllLegacyStorageToSplit()
    const legacyUser = {
      id: legacyUid,
      username: legacyUname,
      email: legacyEmail,
      name: 'Legacy Migrated',
      passwordHash: 'hash_abc',
      emailVerified: true,
      walletCash: 420,
      currency: 'USD',
      createdAt: new Date().toISOString(),
    };
    const legacyLedger = {
      userId: legacyUid,
      username: legacyUname,
      accountId: `acc_legacy_${ts}`,
      mode: 'ONLINE',
      walletCash: 420,
      currency: 'USD',
      contacts: [
        { id: `c_arch_${ts}`, name: 'Archived Friend', netBalance: 0, isArchived: true, currency: 'USD' },
      ],
      transactions: [
        {
          id: `tx_former_${ts}`,
          contactId: `c_arch_${ts}`,
          contactName: 'Archived Friend',
          signedAmount: 35,
          currency: 'USD',
          status: 'CONFIRMED',
          isFormerFriendTx: true,
          date: new Date().toISOString(),
        },
      ],
      updatedAt: new Date().toISOString(),
    };

    const prevUsersRaw = fs.existsSync(USERS_FILE) ? fs.readFileSync(USERS_FILE, 'utf-8') : null;
    const prevLedgersRaw = fs.existsSync(LEDGERS_FILE) ? fs.readFileSync(LEDGERS_FILE, 'utf-8') : null;

    // 3B. Mock Cloudflare KV fetch & env
    const origEnv = {
      TEST_CLOUDFLARE: process.env.TEST_CLOUDFLARE,
      CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID,
      CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_KV_NAMESPACE_ID: process.env.CLOUDFLARE_KV_NAMESPACE_ID,
      CLOUDFLARE_D1_DATABASE_ID: process.env.CLOUDFLARE_D1_DATABASE_ID,
    };
    const origFetch = globalThis.fetch;
    const mockKV = new Map<string, string>();
    const kvWrites: string[] = [];

    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(USERS_FILE, JSON.stringify([legacyUser], null, 2), 'utf-8');
      fs.writeFileSync(LEDGERS_FILE, JSON.stringify({ [legacyLedgerKey]: legacyLedger }, null, 2), 'utf-8');

      // Remove pre-existing split files for this synthetic user so migration from legacy disk runs fresh
      const splitUserPath = path.join(USERS_SPLIT_DIR, `${encodeURIComponent(legacyUid)}.json`);
      const splitLedgerPath = path.join(LEDGERS_SPLIT_DIR, `${encodeURIComponent(legacyLedgerKey)}.json`);
      if (fs.existsSync(splitUserPath)) fs.unlinkSync(splitUserPath);
      if (fs.existsSync(splitLedgerPath)) fs.unlinkSync(splitLedgerPath);

      const kvUserId = `kv_uid_${ts}`;
      const kvUsername = `kv_user_${ts}`;
      const kvLedgerKey = `${kvUserId}_acc_kv_${ts}_ONLINE`;

      mockKV.set(
        'fairshare_users',
        JSON.stringify([
          {
            id: kvUserId,
            username: kvUsername,
            email: `kv.${ts}@example.com`,
            name: 'KV Legacy User',
            passwordHash: 'kv_hash',
            emailVerified: true,
            walletCash: 90,
            currency: 'USD',
            createdAt: new Date().toISOString(),
          },
        ])
      );
      mockKV.set(
        'fairshare_ledgers',
        JSON.stringify({
          [kvLedgerKey]: {
            userId: kvUserId,
            username: kvUsername,
            accountId: `acc_kv_${ts}`,
            mode: 'ONLINE',
            walletCash: 90,
            currency: 'USD',
            contacts: [{ id: `c_kv_${ts}`, name: 'KV Contact', netBalance: 15, isArchived: true, currency: 'USD' }],
            transactions: [
              {
                id: `tx_kv_${ts}`,
                contactId: `c_kv_${ts}`,
                contactName: 'KV Contact',
                signedAmount: 15,
                currency: 'USD',
                status: 'CONFIRMED',
                isFormerFriendTx: true,
                date: new Date().toISOString(),
              },
            ],
            updatedAt: new Date().toISOString(),
          },
        })
      );
      mockKV.set(
        'fairshare_notifications',
        JSON.stringify({
          itemsByUser: {
            [kvUsername]: [
              {
                id: `notif_kv_${ts}`,
                type: 'SYSTEM',
                title: 'KV Notice',
                message: 'Split check',
                createdAt: new Date().toISOString(),
                read: false,
              },
            ],
          },
          deletedIdsByUser: {},
        })
      );
      mockKV.set(
        'fairshare_friend_requests',
        JSON.stringify([
          {
            id: `freq_kv_${ts}`,
            senderId: kvUserId,
            senderUsername: kvUsername,
            targetUsername: legacyUname,
            createdAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
            status: 'PENDING',
          },
        ])
      );

      process.env.TEST_CLOUDFLARE = '1';
      process.env.CLOUDFLARE_ACCOUNT_ID = 'cf-acc-split-test';
      process.env.CLOUDFLARE_API_TOKEN = 'cf-tok-split-test';
      process.env.CLOUDFLARE_KV_NAMESPACE_ID = 'cf-kv-split-test';
      delete process.env.CLOUDFLARE_D1_DATABASE_ID;

      (globalThis as any).fetch = async (input: any, init?: any) => {
        const urlStr = typeof input === 'string' ? input : String(input?.url || '');
        const method = String(init?.method || 'GET').toUpperCase();

        if (urlStr.includes('/storage/kv/namespaces/')) {
          if (urlStr.includes('/keys')) {
            const parsed = new URL(urlStr);
            const prefix = parsed.searchParams.get('prefix') || '';
            const matches = Array.from(mockKV.keys())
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
              for (const k of keys) mockKV.delete(k);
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
              if (!mockKV.has(key)) {
                return new Response('', { status: 404 });
              }
              return new Response(mockKV.get(key)!, { status: 200 });
            }
            if (method === 'PUT') {
              kvWrites.push(key);
              mockKV.set(key, String(init?.body ?? ''));
              return new Response(JSON.stringify({ success: true }), { status: 200 });
            }
            if (method === 'DELETE') {
              mockKV.delete(key);
              return new Response(JSON.stringify({ success: true }), { status: 200 });
            }
          }
        }

        return new Response(JSON.stringify({ success: false }), { status: 404 });
      };

      const migResult = await migrateAllLegacyStorageToSplit();
      expect(migResult.users).toBeGreaterThanOrEqual(1);
      expect(migResult.ledgers).toBeGreaterThanOrEqual(1);

      // Verify legacy disk data preserved in split files
      expect(fs.existsSync(splitUserPath)).toBe(true);
      expect(fs.existsSync(splitLedgerPath)).toBe(true);
      const migratedDiskLedger = JSON.parse(fs.readFileSync(splitLedgerPath, 'utf-8'));
      expect(migratedDiskLedger.walletCash).toBe(420);
      expect(migratedDiskLedger.contacts[0].isArchived).toBe(true);
      expect(migratedDiskLedger.transactions[0].isFormerFriendTx).toBe(true);

      // Verify split KV keys were written (and NO monolithic fairshare_ledgers/fairshare_users PUTs)
      expect(mockKV.has(`fairshare_user:${encodeURIComponent(kvUserId)}`)).toBe(true);
      expect(mockKV.has(`fairshare_ledger:${encodeURIComponent(kvLedgerKey)}`)).toBe(true);
      expect(mockKV.has(`fairshare_user_ledger_keys:${encodeURIComponent(kvUserId)}`)).toBe(true);
      expect(mockKV.has(`fairshare_notif:${encodeURIComponent(kvUsername)}`)).toBe(true);
      expect(mockKV.has(`fairshare_freq:${encodeURIComponent(`freq_kv_${ts}`)}`)).toBe(true);
      expect(kvWrites).not.toContain('fairshare_users');
      expect(kvWrites).not.toContain('fairshare_ledgers');

      // Verify clearCloudflareDatabase() deletes both legacy keys AND all split prefix keys
      const cleared = await clearCloudflareDatabase();
      expect(cleared).toBe(true);
      expect(mockKV.size).toBe(0);
    } finally {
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

      if (prevUsersRaw === null) {
        if (fs.existsSync(USERS_FILE)) fs.unlinkSync(USERS_FILE);
      } else {
        fs.writeFileSync(USERS_FILE, prevUsersRaw, 'utf-8');
      }
      if (prevLedgersRaw === null) {
        if (fs.existsSync(LEDGERS_FILE)) fs.unlinkSync(LEDGERS_FILE);
      } else {
        fs.writeFileSync(LEDGERS_FILE, prevLedgersRaw, 'utf-8');
      }
    }
  });
});


