import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app } from '../api/index.ts';
import { AddContactModal } from '../src/components/AddContactModal';
import { QuickInputModal } from '../src/components/QuickInputModal';
import {
  MAX_DAILY_LOCAL_CONTACT_CREATIONS,
  pruneRolling24hContactTimestamps,
  countRolling24hContactCreations,
  generateRandomLocalContactId,
  isTransactionAssociatedWithContact,
  isLocalContact,
} from '../src/utils/debtMatching.ts';
import { storageService } from '../src/services/storageService.ts';

function ensureLocalStorageShim() {
  if (typeof globalThis.localStorage !== 'undefined') return;
  const store = new Map<string, string>();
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
}

describe('Silent Daily Limit of 75 Newly Created Local Contacts (Zero Notifications / Zero Hints)', () => {
  const realDateNow = Date.now.bind(Date);
  let baseNow = realDateNow();

  beforeAll(() => {
    ensureLocalStorageShim();
  });

  beforeEach(() => {
    baseNow = realDateNow() + 2000;
    Date.now = () => baseNow;
    try {
      globalThis.localStorage.clear();
    } catch {}
  });

  afterEach(() => {
    Date.now = realDateNow;
  });

  afterAll(async () => {
    try {
      await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
    } catch {}
  });

  it('1. Client helpers & storageService track 75 local contacts per 24h rolling window per user & expire after 24h', () => {
    expect(MAX_DAILY_LOCAL_CONTACT_CREATIONS).toBe(75);

    const userA = `u_client_a_${baseNow}`;
    const userB = `u_client_b_${baseNow}`;

    for (let i = 1; i <= 75; i++) {
      storageService.recordCreatedLocalContactTimestamp(userA, 1, baseNow + i);
    }

    expect(storageService.getDailyCreatedLocalContactCount(userA, baseNow + 100)).toBe(75);
    expect(storageService.getDailyCreatedLocalContactCount(userB, baseNow + 100)).toBe(0);

    // Pure helpers prune entries >= 24h old
    const timestamps = storageService.getCreatedLocalContactTimestamps(userA, baseNow + 100);
    expect(countRolling24hContactCreations(timestamps, baseNow + 100)).toBe(75);

    const after24h = baseNow + 24 * 60 * 60 * 1000 + 5000;
    expect(pruneRolling24hContactTimestamps(timestamps, after24h).length).toBe(0);
    expect(storageService.getDailyCreatedLocalContactCount(userA, after24h)).toBe(0);
  });

  it('2. Allows 75 newly created local contacts in 24h, silently blocks 76th with HTTP 429 & zero error/notification/hint', async () => {
    const ts = baseNow;
    const username = `climit75_${ts}`;
    const reg = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({
        name: 'Contact Limit 75',
        username,
        email: `${username}@example.com`,
        password: 'ContactLim#2026!',
      });
    expect([200, 201]).toContain(reg.status);
    const uid = reg.body.user.id;
    const tok = reg.body.token as string;

    // Create 75 local contacts across incremental backups
    const first74: any[] = [];
    for (let i = 1; i <= 74; i++) {
      first74.push({
        id: `c-online-local-${ts}-${i}`,
        name: `Local_${i}`,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
        createdAt: new Date(baseNow).toISOString(),
      });
    }

    const rBatch74 = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok}`)
      .send({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: first74,
        transactions: [],
        walletCash: 0,
      });
    expect(rBatch74.status).toBe(200);
    expect(rBatch74.body.success).toBe(true);

    // 75th contact succeeds
    const c75 = {
      id: `c-online-local-${ts}-75`,
      name: 'Local_75',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date(baseNow).toISOString(),
    };
    const r75 = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok}`)
      .send({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [...first74, c75],
        transactions: [],
        walletCash: 0,
      });
    expect(r75.status).toBe(200);

    // 76th contact is silently rejected (HTTP 429, contactQuotaExceeded: true, NO error/message hinting at limit)
    const c76 = {
      id: `c-online-local-${ts}-76`,
      name: 'Local_76',
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date(baseNow).toISOString(),
    };
    const r76 = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok}`)
      .send({
        userId: uid,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [...first74, c75, c76],
        transactions: [],
        walletCash: 0,
      });
    expect(r76.status).toBe(429);
    expect(r76.body.success).toBe(false);
    expect(r76.body.contactQuotaExceeded).toBe(true);
    expect(r76.body.error).toBeUndefined();
    expect(r76.body.message).toBeUndefined();

    // Verify 76th was NOT persisted & server holds exactly 75
    const restoreRes = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok}`).send({
      userId: uid,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    expect(restoreRes.status).toBe(200);
    expect((restoreRes.body.contacts || []).length).toBe(75);
    expect((restoreRes.body.contacts || []).some((c: any) => c.id === c76.id)).toBe(false);

    // Verify ZERO notifications were emitted to the user
    const pollRes = await request(app).get(`/api/notifications/poll?userId=${uid}&username=${username}`).set('Authorization', `Bearer ${tok}`);
    expect(pollRes.status).toBe(200);
    expect((pollRes.body.notifications || []).length).toBe(0);
  });

  it('3. Anti-bypass: Deleting contacts, backdating createdAt, or using sub-accounts cannot dodge 75/24h cap; editing & 24h reset work', async () => {
    const ts = baseNow;
    const sfx = String(ts).slice(-9);
    const usernameA = `cl_a_${sfx}`;
    const usernameB = `cl_b_${sfx}`;

    const regA = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({ name: 'Anti A', username: usernameA, email: `${usernameA}@example.com`, password: 'AntiPass#2026!' });
    const regB = await request(app)
      .post('/api/auth/register-init')
      .set('x-fairshare-test', 'true')
      .send({ name: 'Anti B', username: usernameB, email: `${usernameB}@example.com`, password: 'AntiPass#2026!' });
    expect([200, 201]).toContain(regA.status);
    expect([200, 201]).toContain(regB.status);
    const uidA = regA.body.user.id;
    const uidB = regB.body.user.id;
    const tokA = regA.body.token as string;
    const tokB = regB.body.token as string;

    // Seed 75 local contacts for User A
    const batch75 = Array.from({ length: 75 }, (_, idx) => ({
      id: `c-online-local-anti-${ts}-${idx + 1}`,
      name: `Anti_${idx + 1}`,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      isOnline: true,
      isOnlineLocal: true,
      isOnlineVerified: false,
      isFriend: false,
      mode: 'ONLINE',
      createdAt: new Date(baseNow).toISOString(),
    }));

    const seedRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: uidA, accountId: 'acc_current', mode: 'ONLINE', contacts: batch75, transactions: [], walletCash: 0 });
    expect(seedRes.status).toBe(200);

    // Editing & archiving an existing contact at 75/75 does NOT consume quota and MUST succeed
    const editedBatch = batch75.map((c, idx) =>
      idx === 0 ? { ...c, name: 'Anti_1_Edited', phone: '0501234567', isArchived: true } : c
    );
    const editRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({ userId: uidA, accountId: 'acc_current', mode: 'ONLINE', contacts: editedBatch, transactions: [], walletCash: 0 });
    expect(editRes.status).toBe(200);

    // User B is completely independent and unaffected by User A's 75/75
    const userBCreate = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokB}`)
      .send({
        userId: uidB,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [{
          id: `c-online-local-b-${ts}`,
          name: 'UserB_Local_1',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          mode: 'ONLINE',
        }],
        transactions: [],
        walletCash: 0,
      });
    expect(userBCreate.status).toBe(200);

    // Delete ALL 75 contacts for User A
    const delAllRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        walletCash: 0,
        deletedContactIds: batch75.map((c) => c.id),
      });
    expect(delAllRes.status).toBe(200);

    // Attempting to create a new contact after deleting all 75 (even with backdated createdAt 72h ago) MUST STILL fail with 429!
    const backdatedIso = new Date(baseNow - 72 * 60 * 60 * 1000).toISOString();
    const afterDelBlocked = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [{
          id: `c-online-local-afterdel-${ts}`,
          name: 'AfterDeleteNew',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          mode: 'ONLINE',
          createdAt: backdatedIso,
        }],
        transactions: [],
        walletCash: 0,
      });
    expect(afterDelBlocked.status).toBe(429);
    expect(afterDelBlocked.body.contactQuotaExceeded).toBe(true);
    expect(afterDelBlocked.body.error).toBeUndefined();

    // Register sub-account under User A's accounts list, then verify it shares User A's 75/24h quota -> still blocked
    const syncSubAccRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accounts: [{ id: `acc_sub_${ts}`, name: 'Sub Account', username: `subacc_${ts}`, mode: 'ONLINE' }],
      });
    expect(syncSubAccRes.status).toBe(200);
    const serverSubAccId = syncSubAccRes.body.accounts?.[0]?.id;
    expect(serverSubAccId).toBeTruthy();
    const subAccountBlocked = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accountId: serverSubAccId,
        mode: 'ONLINE',
        contacts: [{
          id: `c-online-local-sub-${ts}`,
          name: 'SubAccAttempt',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          mode: 'ONLINE',
        }],
        transactions: [],
        walletCash: 0,
      });
    expect(subAccountBlocked.status).toBe(429);

    // /api/sync/backup-merge also enforces the same silent 75/24h limit
    const mergeBlocked = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [{
          id: `c-online-local-merge-${ts}`,
          name: 'MergeAttempt',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          mode: 'ONLINE',
        }],
        transactions: [],
      });
    expect(mergeBlocked.status).toBe(429);
    expect(mergeBlocked.body.contactQuotaExceeded).toBe(true);
    expect(mergeBlocked.body.error).toBeUndefined();

    // Advance 24 hours + 10 seconds -> rolling quota resets automatically!
    baseNow += 24 * 60 * 60 * 1000 + 10000;
    const unlockedRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tokA}`)
      .send({
        userId: uidA,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [{
          id: `c-online-local-unlocked-${ts}`,
          name: 'UnlockedAfter24h',
          isOnline: true,
          isOnlineLocal: true,
          isFriend: false,
          mode: 'ONLINE',
        }],
        transactions: [],
        walletCash: 0,
      });
    expect(unlockedRes.status).toBe(200);
    expect(unlockedRes.body.success).toBe(true);
  });

  it('4. Friends are completely isolated: 75 local contacts never block Friends and Friends never consume the 75 quota', async () => {
    const ts = baseNow;
    const u1 = `fiso_a_${ts}`;
    const u2 = `fiso_b_${ts}`;

    const r1 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Friend Iso A', username: u1, email: `${u1}@example.com`, password: 'FriendIso#2026!',
    });
    const r2 = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Friend Iso B', username: u2, email: `${u2}@example.com`, password: 'FriendIso#2026!',
    });
    const uid1 = r1.body.user.id;
    const uid2 = r2.body.user.id;
    const tok1 = r1.body.token as string;
    const tok2 = r2.body.token as string;
    for (const [uid, em, tok] of [[uid1, `${u1}@example.com`, tok1], [uid2, `${u2}@example.com`, tok2]]) {
      const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
      await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body?.code });
    }

    // User 1 hits 75/75 local contacts
    const locals75 = Array.from({ length: 75 }, (_, i) => ({
      id: `c-online-local-fiso-${ts}-${i + 1}`,
      name: `LocalF_${i + 1}`,
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      mode: 'ONLINE',
    }));
    const s75 = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok1}`)
      .send({ userId: uid1, accountId: 'acc_current', mode: 'ONLINE', contacts: locals75, transactions: [], walletCash: 0 });
    expect(s75.status).toBe(200);

    // Accepting a Friend still works normally even when user has 75 local contacts
    const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tok2}`).send({
      senderUsername: u2,
      senderName: 'Friend Iso B',
      targetUsername: u1,
    });
    expect(fr.status).toBe(200);
    const reqId = fr.body?.request?.id;
    expect(reqId).toBeTruthy();

    const acc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tok1}`).send({
      requestId: reqId,
      username: u1,
      action: 'ACCEPT',
    });
    expect(acc.status).toBe(200);

    // Syncing with Friend contact included in backup at 75/75 local contacts still succeeds (Friend is NOT local contact)
    const restoreAfterFriend = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tok1}`).send({
      userId: uid1,
      accountId: 'acc_current',
      mode: 'ONLINE',
    });
    const friendEntry = (restoreAfterFriend.body.contacts || []).find((c: any) => c.username === u2 && c.isFriend === true);
    expect(friendEntry).toBeTruthy();
    expect(friendEntry.id).toMatch(/^c-online-friend-[0-9a-f-]{36}$/i);

    const backupWithFriend = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok1}`)
      .send({
        userId: uid1,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [...locals75, friendEntry],
        transactions: [],
        walletCash: 0,
      });
    expect(backupWithFriend.status).toBe(200);

    // Meanwhile 76th local contact is still blocked silently
    const local76Blocked = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${tok1}`)
      .send({
        userId: uid1,
        accountId: 'acc_current',
        mode: 'ONLINE',
        contacts: [
          ...locals75,
          friendEntry,
          { id: `c-online-local-fiso-${ts}-76`, name: 'LocalF_76', isOnline: true, isOnlineLocal: true, isFriend: false, mode: 'ONLINE' },
        ],
        transactions: [],
        walletCash: 0,
      });
    expect(local76Blocked.status).toBe(429);
    expect(local76Blocked.body.contactQuotaExceeded).toBe(true);
    expect(local76Blocked.body.error).toBeUndefined();
  });

  it('5. Frontend AddContactModal & QuickInputModal render cleanly with zero daily-limit toast, notification, or UI hint', () => {
    expect(MAX_DAILY_LOCAL_CONTACT_CREATIONS).toBe(75);
    const addAr = renderToStaticMarkup(
      React.createElement(AddContactModal, {
        isOpen: true,
        onClose: () => {},
        onAddContact: () => {},
        lang: 'ar',
        existingContactNames: [],
        currentAccountName: 'Owner',
        currentUsername: 'owner_u',
      })
    );
    const addEn = renderToStaticMarkup(
      React.createElement(AddContactModal, {
        isOpen: true,
        onClose: () => {},
        onAddContact: () => {},
        lang: 'en',
        existingContactNames: [],
        currentAccountName: 'Owner',
        currentUsername: 'owner_u',
      })
    );
    expect(addAr).toContain('إضافة');
    expect(addEn).toContain('Add');
    for (const html of [addAr, addEn]) {
      const visibleText = html.replace(/<[^>]+>/g, ' ');
      expect(visibleText).not.toMatch(/\b75\b|حد يومي|daily limit|contact.*limit|quota/i);
    }

    const quickAr = renderToStaticMarkup(
      React.createElement(QuickInputModal, {
        isOpen: true,
        onClose: () => {},
        onAddTransaction: () => {},
        contacts: [],
        transactions: [],
        lang: 'ar',
        currencyCode: 'USD',
        walletCash: 500,
        walletCurrency: 'USD',
      })
    );
    const visibleQuickText = quickAr.replace(/<[^>]+>/g, ' ');
    expect(visibleQuickText).not.toMatch(/\b75\b|حد يومي|daily limit|contact.*limit|quota/i);
  });

  it('6. generateRandomLocalContactId creates non-sequential, unique UUIDv4 contact IDs that never collide across UI or deleted records', () => {

    const generated: string[] = [];
    const uuidPattern = /^c-online-local-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const nextId = generateRandomLocalContactId(seen);
      expect(nextId).toMatch(uuidPattern);
      expect(isLocalContact({ id: nextId, name: `Test ${i}` })).toBe(true);
      expect(seen.has(nextId.toLowerCase())).toBe(false);
      seen.add(nextId.toLowerCase());
      generated.push(nextId);
    }

    // Non-sequential: IDs are not monotonically ordered strings or timestamps
    const sorted = [...generated].sort();
    expect(generated).not.toEqual(sorted);
  });

  it('7. Anti-bypass hardening: custom untyped IDs, forged isFriend without friendship, isOnline:false in backup-merge, and per-account export-backup isolation', async () => {
    const ts = baseNow;
    const sfx = String(ts).slice(-8);
    const uA = `abyp_a_${sfx}`;
    const uB = `abyp_b_${sfx}`;

    const regA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Bypass A', username: uA, email: `${uA}@example.com`, password: 'BypassPass#2026!',
    });
    const regB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
      name: 'Bypass B', username: uB, email: `${uB}@example.com`, password: 'BypassPass#2026!',
    });
    const uidA = regA.body.user.id;
    const uidB = regB.body.user.id;
    const tokA = regA.body.token as string;
    const tokB = regB.body.token as string;

    // Fill User A to 75/75
    const locals75 = Array.from({ length: 75 }, (_, i) => ({
      id: generateRandomLocalContactId(),
      name: `L_${i + 1}`,
      isOnline: true,
      isOnlineLocal: true,
      isFriend: false,
      mode: 'ONLINE',
    }));
    const r75 = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokA}`).send({
      userId: uidA, accountId: 'acc_current', mode: 'ONLINE', contacts: locals75, transactions: [], walletCash: 0,
    });
    expect(r75.status).toBe(200);

    // Bypass attempt 1: custom untyped ID without c-online-local- or isOnlineLocal
    const customBypass = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokA}`).send({
      userId: uidA,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [...locals75, { id: `custom_untyped_${ts}`, name: 'Custom Untyped', isOnline: true, mode: 'ONLINE' }],
      transactions: [],
      walletCash: 0,
    });
    expect(customBypass.status).toBe(429);
    expect(customBypass.body.contactQuotaExceeded).toBe(true);
    expect(customBypass.body.error).toBeUndefined();

    // Bypass attempt 2: forged isFriend:true without an accepted friendship in friend_requests
    const forgedFriendBypass = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokA}`).send({
      userId: uidA,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [
        ...locals75,
        { id: `c-online-forged_${ts}`, name: '@forged_fake', username: `forged_${ts}`, isFriend: true, isOnlineVerified: true, mode: 'ONLINE' },
      ],
      transactions: [],
      walletCash: 0,
    });
    expect(forgedFriendBypass.status).toBe(429);
    expect(forgedFriendBypass.body.contactQuotaExceeded).toBe(true);
    expect(forgedFriendBypass.body.error).toBeUndefined();

    // Bypass attempt 3: backup-merge with isOnline: false must NOT slip a 76th contact into storage
    const offlineFlagMerge = await request(app).post('/api/sync/backup-merge').set('Authorization', `Bearer ${tokA}`).send({
      userId: uidA,
      accountId: 'acc_current',
      mode: 'ONLINE',
      contacts: [{ id: generateRandomLocalContactId(), name: 'StealthOfflineMerge', isOnline: false, isFriend: false }],
      transactions: [],
    });
    expect(offlineFlagMerge.status).toBe(200);
    const restoreAfterOfflineFlag = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({
      userId: uidA, accountId: 'acc_current', mode: 'ONLINE',
    });
    expect((restoreAfterOfflineFlag.body.contacts || []).length).toBe(75);
    expect((restoreAfterOfflineFlag.body.contacts || []).some((c: any) => c.name === 'StealthOfflineMerge')).toBe(false);

    // Per-account export cooldown check: User A exporting does NOT block User B (even in NODE_ENV !== test behavior)
    const expA = await request(app).post('/api/export-backup').set('Authorization', `Bearer ${tokA}`).send({ userId: uidA });
    expect(expA.status).toBe(200);
    const expB = await request(app).post('/api/export-backup').set('Authorization', `Bearer ${tokB}`).send({ userId: uidB });
    expect(expB.status).toBe(200);
  });

  it('8. Direct transaction linking by contact.id isolates transactions, archiving, and deletion even when two local contacts share a name', () => {
    const id1 = generateRandomLocalContactId();
    const id2 = generateRandomLocalContactId([id1]);
    const c1 = { id: id1, name: 'Khaled', isOnline: true, isOnlineLocal: true, isFriend: false, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() };
    const c2 = { id: id2, name: 'Khaled', isOnline: true, isOnlineLocal: true, isFriend: false, netBalanceUSD: 0, totalGivenUSD: 0, totalPaidUSD: 0, createdAt: new Date().toISOString() };

    const txForC1: any = {
      id: 'tx-link-1',
      contactId: id1,
      contactName: 'Khaled',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'General',
      isDirectDebt: true,
      status: 'CONFIRMED',
      settled: false,
      date: new Date().toISOString(),
      mode: 'ONLINE',
    };
    const txForC2: any = {
      id: 'tx-link-2',
      contactId: id2,
      contactName: 'Khaled',
      signedAmount: 25,
      originalAmount: 25,
      originalCurrency: 'USD',
      category: 'General',
      isDirectDebt: true,
      status: 'CONFIRMED',
      settled: false,
      date: new Date().toISOString(),
      mode: 'ONLINE',
    };

    expect(isTransactionAssociatedWithContact(txForC1, c1 as any)).toBe(true);
    expect(isTransactionAssociatedWithContact(txForC1, c2 as any)).toBe(false);
    expect(isTransactionAssociatedWithContact(txForC2, c2 as any)).toBe(true);
    expect(isTransactionAssociatedWithContact(txForC2, c1 as any)).toBe(false);
  });
});
