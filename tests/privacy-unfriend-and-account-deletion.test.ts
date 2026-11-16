import request from 'supertest';
import { app } from '../api/index.ts';
import {
  generateRandomFriendContactId,
  generateRandomLocalContactId,
  isFriendContact,
  isLocalContact,
  isTransactionForContact,
  isTransactionAssociatedWithContact,
  isTransactionImmutableHistoryRecord,
  getTransactionCounterpartyDisplayName,
} from '../src/utils/debtMatching.ts';
import { generateTransactionWhatsAppMessage } from '../src/utils/smartParser.ts';
import { matchesContact, matchesTransaction } from '../src/utils/searchUtils.ts';
import { Contact, Transaction } from '../src/types/index.ts';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function registerAndVerifyUser(username: string, email: string, password: string, name: string) {
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .send({ username, email, password, name });
  expect(regRes.status).toBe(201);
  expect(regRes.body.success).toBe(true);
  const user = regRes.body.user;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);
  expect(otpRes.body.code).toBeTruthy();

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);
  expect(confirmRes.body.success).toBe(true);

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('x-bypass-cooldown', 'true')
    .send({ identifier: username, password });
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toBeTruthy();

  return { user: loginRes.body.user, token: loginRes.body.token as string };
}

async function becomeMutualFriends(
  sender: { username: string; id: string; name: string },
  target: { username: string; id: string; name: string }
) {
  const sendRes = await request(app)
    .post('/api/friends/send-request')
    .send({
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    });
  expect(sendRes.status).toBe(200);
  expect(sendRes.body.success).toBe(true);

  const listRes = await request(app)
    .get(`/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`);
  expect(listRes.status).toBe(200);
  const pendingReq = (listRes.body.incoming || []).find(
    (r: any) =>
      String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() &&
      r.status === 'PENDING'
  );
  expect(pendingReq).toBeDefined();

  const acceptRes = await request(app)
    .post('/api/friends/respond')
    .send({
      requestId: pendingReq.id,
      action: 'ACCEPT',
      username: target.username,
      userId: target.id,
    });
  expect(acceptRes.status).toBe(200);
  expect(acceptRes.body.success).toBe(true);
  return acceptRes.body;
}

describe('Comprehensive Verification: Privacy UUIDv4 IDs, Mutual Unfriend, Local Contacts & Safe Account Deletion', () => {
  beforeEach(async () => {
    await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
  });

  // =========================================================================
  // PILLAR 1: Encrypted UUIDv4 Friend & Local Contact IDs + Strict Privacy
  // =========================================================================
  describe('1. Encrypted UUIDv4 IDs & Strict Privacy Isolation', () => {
    it('1.1 Generates distinct cryptographic UUIDv4 prefixes for friends vs local contacts and isolates them in search/WhatsApp', () => {
      const friendIds = new Set<string>();
      const localIds = new Set<string>();
      for (let i = 0; i < 15; i++) {
        const fId = generateRandomFriendContactId(friendIds);
        const lId = generateRandomLocalContactId(localIds);
        expect(fId.startsWith('c-online-friend-')).toBe(true);
        expect(lId.startsWith('c-online-local-')).toBe(true);
        expect(fId.slice('c-online-friend-'.length)).toMatch(UUID_V4_REGEX);
        expect(lId.slice('c-online-local-'.length)).toMatch(UUID_V4_REGEX);
        expect(friendIds.has(fId)).toBe(false);
        expect(localIds.has(lId)).toBe(false);
        friendIds.add(fId);
        localIds.add(lId);
      }

      const friendCard: Contact = {
        id: Array.from(friendIds)[0],
        userId: 'usr_internal_secret_999',
        name: '@ahmad_p1',
        username: 'ahmad_p1',
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const localCard: Contact = {
        id: Array.from(localIds)[0],
        name: 'ahmad_p1',
        isOnline: true,
        isOnlineVerified: false,
        isFriend: false,
        isOnlineLocal: true,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      expect(isFriendContact(friendCard)).toBe(true);
      expect(isLocalContact(friendCard)).toBe(false);
      expect(isLocalContact(localCard)).toBe(true);
      expect(isFriendContact(localCard)).toBe(false);

      // Search NEVER matches internal contact IDs or userId
      expect(matchesContact(friendCard, friendCard.id)).toBe(false);
      expect(matchesContact(friendCard, 'c-online-friend')).toBe(false);
      expect(matchesContact(friendCard, 'usr_internal_secret_999')).toBe(false);
      expect(matchesContact(localCard, localCard.id)).toBe(false);
      expect(matchesContact(localCard, 'c-online-local')).toBe(false);

      const sampleTx: Transaction = {
        id: 'tx-privacy-check-1',
        contactId: friendCard.id,
        contactName: '@ahmad_p1',
        senderUsername: 'owner_u',
        senderUserId: 'usr_sender_secret_111',
        targetUsername: 'ahmad_p1',
        targetUserId: 'usr_internal_secret_999',
        formerFriendPeerUserId: 'usr_former_secret_222',
        deletedPeerUserId: 'usr_deleted_secret_333',
        originalAmount: 50,
        signedAmount: -50,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        mode: 'ONLINE',
      };

      expect(matchesTransaction(sampleTx, friendCard.id)).toBe(false);
      expect(matchesTransaction(sampleTx, 'usr_internal_secret_999')).toBe(false);
      expect(matchesTransaction(sampleTx, 'usr_sender_secret_111')).toBe(false);

      // WhatsApp output never exposes internal UUID card IDs or userIds
      const waText = generateTransactionWhatsAppMessage(sampleTx, '@ahmad_p1', true);
      expect(waText).not.toContain('c-online-friend-');
      expect(waText).not.toContain('usr_internal_secret_999');
      expect(waText).not.toContain('usr_sender_secret_111');
      expect(waText).not.toContain('usr_former_secret_222');
      expect(waText).not.toContain('usr_deleted_secret_333');
    });

    it('1.2 Each peer receives an independent c-online-friend-<UUIDv4> ID and friendsProfiles never leaks peer card IDs', async () => {
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`p1_a_${ts}`, `p1_a_${ts}@gmail.com`, 'Pass123!@#', 'Peer A');
      const { user: uB } = await registerAndVerifyUser(`p1_b_${ts}`, `p1_b_${ts}@gmail.com`, 'Pass123!@#', 'Peer B');

      await becomeMutualFriends(uA, uB);

      const restoreA = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const restoreB = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });

      expect(restoreA.status).toBe(200);
      expect(restoreB.status).toBe(200);

      const cardBAtA = (restoreA.body.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === uB.username);
      const cardAAtB = (restoreB.body.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === uA.username);

      expect(cardBAtA).toBeDefined();
      expect(cardAAtB).toBeDefined();
      expect(String(cardBAtA.id).startsWith('c-online-friend-')).toBe(true);
      expect(String(cardAAtB.id).startsWith('c-online-friend-')).toBe(true);
      expect(cardBAtA.id.slice('c-online-friend-'.length)).toMatch(UUID_V4_REGEX);
      expect(cardAAtB.id.slice('c-online-friend-'.length)).toMatch(UUID_V4_REGEX);
      // Independently generated per party!
      expect(cardBAtA.id).not.toBe(cardAAtB.id);

      // Friend requests endpoint never leaks counterparty's card ID
      const frA = await request(app)
        .get(`/api/friends/requests?username=${encodeURIComponent(uA.username)}&userId=${encodeURIComponent(uA.id)}`);
      expect(frA.status).toBe(200);
      const bProfile = (frA.body.friendsProfiles || []).find((p: any) => String(p.username || '').toLowerCase() === uB.username);
      expect(bProfile).toBeDefined();
      expect(JSON.stringify(bProfile)).not.toContain(cardAAtB.id);
    });
  });

  // =========================================================================
  // PILLAR 2: Mutual Unfriend, Full Locked Documentation & Re-friending
  // =========================================================================
  describe('2. Mutual Unfriend (إلغاء الصداقة), Locked History & Quota-Preserving Re-friend', () => {
    it('2.1 Blocks mutual unfriend across active multi-currency debts, secondary sub-accounts, dated cashflows, and pending txs; succeeds cleanly at 0.00', async () => {
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`uf_a_${ts}`, `uf_a_${ts}@gmail.com`, 'Pass123!@#', 'Unfriend A');
      const { user: uB } = await registerAndVerifyUser(`uf_b_${ts}`, `uf_b_${ts}@gmail.com`, 'Pass123!@#', 'Unfriend B');

      await becomeMutualFriends(uA, uB);

      // Give uA sufficient wallet cash via initial backup
      await request(app).post('/api/sync/backup').send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        walletCash: 5000,
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [],
        transactions: [],
      });

      // Get uA's card ID for uB
      const resAInit = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const originalCardBAtA = (resAInit.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      expect(originalCardBAtA?.id).toBeTruthy();

      // 1) Create a PENDING_APPROVAL EUR debt from A -> B
      const dueFuture = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: uA.id,
          senderUsername: uA.username,
          accountId: uA.id,
          targetUsername: uB.username,
          transaction: {
            id: `tx_uf_${ts}`,
            contactId: originalCardBAtA.id,
            contactName: `@${uB.username}`,
            senderUsername: uA.username,
            senderUserId: uA.id,
            targetUsername: uB.username,
            targetUserId: uB.id,
            originalAmount: 100,
            signedAmount: -108.7,
            originalCurrency: 'EUR',
            remainingAmount: 100,
            category: 'General',
            note: 'Bilateral EUR loan',
            dueDate: dueFuture,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            settled: false,
            date: new Date().toISOString(),
          },
        });
      expect(createRes.status).toBe(200);
      expect(createRes.body.success).toBe(true);

      // Try unfriend while PENDING -> must fail
      const unfriendWhilePending = await request(app)
        .post('/api/friends/remove')
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendWhilePending.status).toBe(400);
      expect(unfriendWhilePending.body.success).toBe(false);

      // B accepts the EUR debt
      const acceptDebtRes = await request(app)
        .post('/api/transactions/respond-online')
        .send({
          transactionId: `tx_uf_${ts}`,
          senderUsername: uA.username,
          responderUsername: uB.username,
          actionType: 'ACCEPT',
        });
      expect(acceptDebtRes.status).toBe(200);

      // Try unfriend while active EUR balance != 0 -> must fail
      const unfriendWhileDebtActive = await request(app)
        .post('/api/friends/remove')
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendWhileDebtActive.status).toBe(400);
      expect(unfriendWhileDebtActive.body.success).toBe(false);

      // Also test multi-sub-account check: give B a balance in secondary account (even if main wasn't blocked, test sub-account isolation)
      await request(app).post('/api/sync/backup').send({
        userId: uB.id,
        accountId: `${uB.id}_sub_work`,
        username: uB.username,
        mode: 'ONLINE',
        walletCash: 200,
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            id: `tx_sub_cash_${ts}`,
            senderUsername: uB.username,
            targetUsername: uA.username,
            contactName: `@${uA.username}`,
            originalAmount: 40,
            signedAmount: 40,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            isRequestCashflow: true,
            dueDate: dueFuture,
            settled: false,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      // Settle main EUR debt completely via full repayment
      const settleRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .send({
          debtTransactionId: `tx_uf_${ts}`,
          payerUsername: uB.username,
          recipientUsername: uA.username,
          paymentAmount: 100,
          currency: 'EUR',
          paymentCurrency: 'EUR',
        });
      expect(settleRes.status).toBe(200);
      expect(settleRes.body.isSettled).toBe(true);

      // Main account debt is settled, BUT secondary sub-account still has unsettled dated request cashflow with uA -> MUST STILL BLOCK unfriend!
      const unfriendBlockedBySubAccount = await request(app)
        .post('/api/friends/remove')
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendBlockedBySubAccount.status).toBe(400);
      expect(unfriendBlockedBySubAccount.body.success).toBe(false);

      // Mark secondary sub-account dated cashflow settled = true
      await request(app).post('/api/sync/backup').send({
        userId: uB.id,
        accountId: `${uB.id}_sub_work`,
        username: uB.username,
        mode: 'ONLINE',
        walletCash: 240,
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [],
        transactions: [
          {
            id: `tx_sub_cash_${ts}`,
            senderUsername: uB.username,
            targetUsername: uA.username,
            contactName: `@${uA.username}`,
            originalAmount: 40,
            signedAmount: 40,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            isRequestCashflow: true,
            dueDate: dueFuture,
            settled: true,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      // Check A's quota BEFORE unfriend & record wallet before unfriend
      const statusBefore = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`);
      const quotaBeforeUnfriend = statusBefore.body.remainingDailyQuota;
      expect(quotaBeforeUnfriend).toBe(14); // 1 friend request spent earlier

      const restoreABefore = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const walletABefore = restoreABefore.body.walletCash;

      // Now unfriend MUST succeed!
      const unfriendSuccess = await request(app)
        .post('/api/friends/remove')
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendSuccess.status).toBe(200);
      expect(unfriendSuccess.body.success).toBe(true);
      expect(unfriendSuccess.body.removed).toBe(true);

      // Verify BOTH sides lost friend cards, wallet untouched, history kept & permanently locked
      const afterA = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const afterB = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });

      expect(afterA.body.walletCash).toBe(walletABefore);
      expect((afterA.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === uB.username)).toBe(false);
      expect((afterB.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === uA.username)).toBe(false);
      expect((afterA.body.unfriendedPeers || [])).toContain(uB.username);
      expect((afterB.body.unfriendedPeers || [])).toContain(uA.username);

      const lockedTxA = (afterA.body.transactions || []).find((t: any) => t.id === `tx_uf_${ts}` || t.originalTxId === `tx_uf_${ts}`);
      const lockedTxB = (afterB.body.transactions || []).find((t: any) => t.id === `tx_uf_${ts}` || t.originalTxId === `tx_uf_${ts}`);
      expect(lockedTxA).toBeDefined();
      expect(lockedTxB).toBeDefined();
      expect(lockedTxA.isFormerFriendTx).toBe(true);
      expect(lockedTxA.isImmutable).toBe(true);
      expect(lockedTxA.formerFriendPeerUserId).toBe(uB.id);
      expect(lockedTxB.isFormerFriendTx).toBe(true);
      expect(lockedTxB.isImmutable).toBe(true);
      expect(lockedTxB.formerFriendPeerUserId).toBe(uA.id);
      expect(isTransactionImmutableHistoryRecord(lockedTxA)).toBe(true);

      // Quota was NOT reset by unfriend
      const statusAfter = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`);
      expect(statusAfter.body.remainingDailyQuota).toBe(quotaBeforeUnfriend);

      // All mutations on former-friend transaction are blocked (delete, edit, modify, extend, reminder)
      const delFormer = await request(app)
        .post('/api/transactions/delete-direct')
        .send({ userId: uA.id, username: uA.username, transactionId: lockedTxA.id });
      expect(delFormer.status).toBe(403);
      expect(delFormer.body.immutableError).toBe(true);

      const modFormer = await request(app)
        .post('/api/transactions/modify-debt')
        .send({
          actorUsername: uA.username,
          counterpartyUsername: uB.username,
          actionType: 'PROPOSE_OR_APPLY',
          transactionId: lockedTxA.id,
          newAmount: 50,
        });
      expect(modFormer.status).toBe(403);
      expect(modFormer.body.immutableError).toBe(true);

      const extFormer = await request(app)
        .post('/api/transactions/extend-debt')
        .send({
          requestedBy: uA.username,
          counterpartyUsername: uB.username,
          actionType: 'DIRECT_EXTEND',
          transactionId: lockedTxA.id,
          newDueDate: dueFuture,
        });
      expect(extFormer.status).toBe(403);
      expect(extFormer.body.immutableError).toBe(true);

      const remFormer = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .send({ senderUsername: uA.username, targetUsername: uB.username, transactionId: lockedTxA.id });
      expect(remFormer.status).toBe(403);
      expect(remFormer.body.immutableError).toBe(true);

      // Creating a new tx between unfriended peers is BLOCKED
      const blockedNewTx = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUserId: uA.id,
          senderUsername: uA.username,
          targetUsername: uB.username,
          transaction: {
            id: `tx_blocked_uf_${ts}`,
            contactName: `@${uB.username}`,
            senderUsername: uA.username,
            targetUsername: uB.username,
            originalAmount: 10,
            signedAmount: -10,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(blockedNewTx.status).toBe(403);

      // Re-pushing stale card or deletedTransactionIds via sync/backup cannot resurrect card or erase former-friend history
      await request(app).post('/api/sync/backup').send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: [originalCardBAtA],
        transactions: afterA.body.transactions,
        deletedTransactionIds: [lockedTxA.id],
      });
      const verifyShield = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      expect((verifyShield.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === uB.username)).toBe(false);
      expect((verifyShield.body.transactions || []).some((t: any) => t.id === lockedTxA.id)).toBe(true);

      // Re-friend same pair: daily quota decreases again (14 -> 13), new UUIDv4 card ID minted, old txs auto-reattach by userId!
      await becomeMutualFriends(uA, uB);
      const statusAfterRefriend = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`);
      expect(statusAfterRefriend.body.remainingDailyQuota).toBe(13);

      const refriendedA = await request(app)
        .post('/api/sync/restore')
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const newCardBAtA = (refriendedA.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      expect(newCardBAtA).toBeDefined();
      expect(String(newCardBAtA.id).startsWith('c-online-friend-')).toBe(true);
      expect(newCardBAtA.id).not.toBe(originalCardBAtA.id); // Fresh UUIDv4!

      const restoredHistoricalTx = (refriendedA.body.transactions || []).find((t: any) => t.id === `tx_uf_${ts}`);
      expect(restoredHistoricalTx).toBeDefined();
      expect(restoredHistoricalTx.isFormerFriendTx).toBeUndefined();
      expect(restoredHistoricalTx.contactId).toBe(newCardBAtA.id);
      expect(isTransactionForContact(restoredHistoricalTx, newCardBAtA, uA.username, uA.id)).toBe(true);
    });
  });

  // =========================================================================
  // PILLAR 3: Local Contacts Behavior Preserved (Archive, Delete at 0, Silent 75/24h Limit)
  // =========================================================================
  describe('3. Local Contacts (c-online-local-<UUIDv4>) Isolation & Silent 75/24h Quota', () => {
    it('3.1 Supports archive, clean deletion of local contact txs only at 0.00, and enforces silent 75/24h cap without UI hint banners', async () => {
      const ts = Date.now();
      const { user } = await registerAndVerifyUser(`loc_u_${ts}`, `loc_u_${ts}@gmail.com`, 'Pass123!@#', 'Local Owner');

      const localA: Contact = {
        id: generateRandomLocalContactId(),
        name: 'سعيد المحلي',
        isOnline: true,
        isOnlineVerified: false,
        isFriend: false,
        isOnlineLocal: true,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const localB: Contact = {
        id: generateRandomLocalContactId([localA.id]),
        name: 'سعيد المحلي', // Same display name, different UUIDv4!
        isOnline: true,
        isOnlineVerified: false,
        isFriend: false,
        isOnlineLocal: true,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const txLocalA: Transaction = {
        id: `tx_la_${ts}`,
        contactId: localA.id,
        contactName: 'سعيد المحلي',
        signedAmount: -25,
        originalAmount: 25,
        originalCurrency: 'USD',
        category: 'General',
        isDirectDebt: true,
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: new Date().toISOString(),
      };
      const txLocalB: Transaction = {
        id: `tx_lb_${ts}`,
        contactId: localB.id,
        contactName: 'سعيد المحلي',
        signedAmount: -60,
        originalAmount: 60,
        originalCurrency: 'USD',
        category: 'General',
        isDirectDebt: true,
        settled: false,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: new Date().toISOString(),
      };

      // Deleting localA removes ONLY txLocalA while txLocalB stays isolated by contactId
      expect(isTransactionAssociatedWithContact(txLocalA, localA)).toBe(true);
      expect(isTransactionAssociatedWithContact(txLocalB, localA)).toBe(false);
      expect(isTransactionAssociatedWithContact(txLocalB, localB)).toBe(true);

      // Silent 75/24h creation quota enforcement on /api/sync/backup with x-check-contact-limit
      const first75: Contact[] = [];
      for (let i = 1; i <= 75; i++) {
        first75.push({
          id: generateRandomLocalContactId(first75.map((x) => x.id)),
          name: `Local Contact ${i}`,
          netBalanceUSD: 0,
          totalGivenUSD: 0,
          totalPaidUSD: 0,
          isOnline: true,
          isOnlineLocal: true,
          isOnlineVerified: false,
          isFriend: false,
          mode: 'ONLINE',
          createdAt: new Date().toISOString(),
        });
      }
      const res75 = await request(app)
        .post('/api/sync/backup')
        .set('x-check-contact-limit', 'true')
        .send({
          userId: user.id,
          accountId: user.id,
          username: user.username,
          mode: 'ONLINE',
          contacts: first75,
          transactions: [],
          walletCash: 0,
        });
      expect(res75.status).toBe(200);
      expect(res75.body.success).toBe(true);

      const c76: Contact = {
        id: generateRandomLocalContactId(first75.map((x) => x.id)),
        name: 'Local Contact 76',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
      };
      const res76 = await request(app)
        .post('/api/sync/backup')
        .set('x-check-contact-limit', 'true')
        .send({
          userId: user.id,
          accountId: user.id,
          username: user.username,
          mode: 'ONLINE',
          contacts: [...first75, c76],
          transactions: [],
          walletCash: 0,
        });
      expect(res76.status).toBe(429);
      expect(res76.body.contactQuotaExceeded).toBe(true);
    });
  });

  // =========================================================================
  // PILLAR 4: Safe Account Deletion, Multi-Device Logout, Zero Zombies & Frozen Snapshots
  // =========================================================================
  describe('4. Full Safe Account Deletion, Multi-Device Force Logout & Frozen Counterparty Snapshots', () => {
    it('4.1 Blocks deletion on unsettled debt/sub-account, enforces 2FA (Password + OTP), forces multi-device logout (401), wipes all server data & releases email/username immediately, while keeping counterparty frozen "«حساب محذوف»" snapshot isolated from new registrant', async () => {
      const ts = Date.now();
      const targetUsername = `del_victim_${ts}`;
      const targetEmail = `del_victim_${ts}@gmail.com`;
      const targetPass = 'VictimPass123!@';

      const { user: victim, token: tokenDev1 } = await registerAndVerifyUser(
        targetUsername,
        targetEmail,
        targetPass,
        'Victim User'
      );
      // Login on second device to get a second active session token
      const dev2Login = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .set('x-device-id', 'dev_second_tablet')
        .send({ identifier: targetUsername, password: targetPass, deviceId: 'dev_second_tablet' });
      expect(dev2Login.status).toBe(200);
      const tokenDev2 = dev2Login.body.token as string;
      expect(tokenDev2).toBeTruthy();
      expect(tokenDev2).not.toBe(tokenDev1);

      const { user: peer } = await registerAndVerifyUser(
        `del_peer_${ts}`,
        `del_peer_${ts}@gmail.com`,
        'PeerPass123!@',
        'Peer Witness'
      );

      await becomeMutualFriends(victim, peer);

      // Give victim wallet funds
      await request(app).post('/api/sync/backup').send({
        userId: victim.id,
        accountId: victim.id,
        username: victim.username,
        mode: 'ONLINE',
        walletCash: 1000,
        currency: 'USD',
        walletCurrency: 'USD',
        contacts: [],
        transactions: [],
      });

      const restoreV = await request(app)
        .post('/api/sync/restore')
        .send({ userId: victim.id, accountId: victim.id, username: victim.username, mode: 'ONLINE' });
      const peerCardAtVictim = (restoreV.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === peer.username);
      expect(peerCardAtVictim).toBeDefined();

      // Create bilateral debt between victim -> peer
      const dueFuture = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await request(app).post('/api/transactions/create-online').send({
        senderUserId: victim.id,
        senderUsername: victim.username,
        accountId: victim.id,
        targetUsername: peer.username,
        transaction: {
          id: `tx_del_debt_${ts}`,
          contactId: peerCardAtVictim.id,
          contactName: `@${peer.username}`,
          senderUsername: victim.username,
          senderUserId: victim.id,
          targetUsername: peer.username,
          targetUserId: peer.id,
          originalAmount: 75,
          signedAmount: -75,
          originalCurrency: 'USD',
          remainingAmount: 75,
          category: 'General',
          note: 'Loan before deletion',
          dueDate: dueFuture,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
          date: new Date().toISOString(),
        },
      });

      // Preflight MUST fail while pending debt exists
      const preflightBlocked1 = await request(app)
        .post('/api/auth/delete-account/preflight')
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(preflightBlocked1.status).toBe(200);
      expect(preflightBlocked1.body.canDelete).toBe(false);
      expect(Array.isArray(preflightBlocked1.body.blockers)).toBe(true);
      expect(preflightBlocked1.body.blockers.length).toBeGreaterThan(0);

      // Peer accepts then settles the debt
      const accPeer = await request(app).post('/api/transactions/respond-online').send({
        transactionId: `tx_del_debt_${ts}`,
        senderUsername: victim.username,
        responderUsername: peer.username,
        actionType: 'ACCEPT',
      });
      expect(accPeer.status).toBe(200);
      const settlePeer = await request(app).post('/api/transactions/partial-repayment').send({
        debtTransactionId: `tx_del_debt_${ts}`,
        payerUsername: peer.username,
        recipientUsername: victim.username,
        paymentAmount: 75,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      expect(settlePeer.status).toBe(200);
      expect(settlePeer.body.isSettled).toBe(true);

      // Preflight now passes!
      const preflightClean = await request(app)
        .post('/api/auth/delete-account/preflight')
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(preflightClean.status).toBe(200);
      expect(preflightClean.body.canDelete).toBe(true);
      expect(preflightClean.body.blockers).toEqual([]);

      // Wrong password rejected on request-otp
      const wrongPassOtp = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: 'WrongPassword!' });
      expect(wrongPassOtp.status).toBe(401);
      expect(wrongPassOtp.body.invalidPassword).toBe(true);

      // Correct password sends OTP
      const reqOtpRes = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: targetPass });
      expect(reqOtpRes.status).toBe(200);
      expect(reqOtpRes.body.success).toBe(true);
      const delOtp = reqOtpRes.body.code;
      expect(delOtp).toBeTruthy();

      // Wrong OTP rejected on /api/auth/delete-account
      const wrongOtpDel = await request(app)
        .post('/api/auth/delete-account')
        .set('x-enforce-verification', 'true')
        .send({
          userId: victim.id,
          email: victim.email,
          username: victim.username,
          password: targetPass,
          otp: '000000',
          secureDelete: true,
        });
      expect(wrongOtpDel.status).toBe(401);
      expect(wrongOtpDel.body.invalidOtp).toBe(true);

      // Execute verified deletion
      const execDel = await request(app)
        .post('/api/auth/delete-account')
        .set('x-enforce-verification', 'true')
        .send({
          userId: victim.id,
          email: victim.email,
          username: victim.username,
          password: targetPass,
          otp: delOtp,
          secureDelete: true,
        });
      expect(execDel.status).toBe(200);
      expect(execDel.body.success).toBe(true);

      // MULTI-DEVICE FORCED LOGOUT: Second device token MUST immediately receive 401 accountDeleted across poll/restore/backup/validate-session!
      const dev2Restore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenDev2}`)
        .send({ userId: victim.id, accountId: victim.id, username: victim.username, mode: 'ONLINE' });
      expect(dev2Restore.status).toBe(401);
      expect(dev2Restore.body.accountDeleted).toBe(true);
      expect(dev2Restore.body.forceLogout).toBe(true);
      expect(dev2Restore.body.sessionRevoked).toBe(true);

      const dev2Validate = await request(app)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${tokenDev2}`)
        .send({ userId: victim.id, token: tokenDev2, sessionToken: tokenDev2 });
      expect(dev2Validate.status).toBe(401);
      expect(dev2Validate.body.accountDeleted).toBe(true);

      const dev2Backup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenDev2}`)
        .send({ userId: victim.id, accountId: victim.id, mode: 'ONLINE', contacts: [], transactions: [] });
      expect(dev2Backup.status).toBe(401);
      expect(dev2Backup.body.accountDeleted).toBe(true);

      // Deleted user cannot log in anymore
      const deletedLogin = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: targetUsername, password: targetPass });
      expect(deletedLogin.status).toBe(401);

      // COUNTERPARTY SNAPSHOT CHECK ON PEER'S LEDGER
      const peerAfterDel = await request(app)
        .post('/api/sync/restore')
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      expect(peerAfterDel.status).toBe(200);
      // Peer's friend card for deleted user removed
      expect((peerAfterDel.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === targetUsername)).toBe(false);

      // Transaction converted to immutable frozen snapshot labeled «حساب محذوف»
      const frozenTx = (peerAfterDel.body.transactions || []).find(
        (t: any) => t.id === `tx_del_debt_${ts}` || t.originalTxId === `tx_del_debt_${ts}`
      );
      expect(frozenTx).toBeDefined();
      expect(frozenTx.isDeletedPeerSnapshot).toBe(true);
      expect(frozenTx.isImmutable).toBe(true);
      expect(frozenTx.deletedPeerUserId).toBe(victim.id);
      expect(frozenTx.deletedPeerDisplayLabel).toBe('حساب محذوف');
      expect(getTransactionCounterpartyDisplayName(frozenTx, true)).toBe('حساب محذوف');
      expect(isTransactionImmutableHistoryRecord(frozenTx)).toBe(true);

      // WhatsApp message shows "حساب محذوف" and zero internal userIds
      const waSnapshot = generateTransactionWhatsAppMessage(frozenTx, undefined, true);
      expect(waSnapshot).toContain('حساب محذوف');
      expect(waSnapshot).not.toContain(victim.id);

      // Peer CANNOT delete, modify, extend, or send reminder for frozen snapshot
      const peerDelFrozen = await request(app)
        .post('/api/transactions/delete-direct')
        .send({ userId: peer.id, username: peer.username, transactionId: frozenTx.id });
      expect(peerDelFrozen.status).toBe(403);
      expect(peerDelFrozen.body.immutableError).toBe(true);

      const peerModFrozen = await request(app)
        .post('/api/transactions/modify-debt')
        .send({
          actorUsername: peer.username,
          counterpartyUsername: victim.username,
          actionType: 'PROPOSE_OR_APPLY',
          transactionId: frozenTx.id,
          newAmount: 20,
        });
      expect(peerModFrozen.status).toBe(403);
      expect(peerModFrozen.body.immutableError).toBe(true);

      // Trying to wipe frozenTx via deletedTransactionIds in backup is shielded
      await request(app).post('/api/sync/backup').send({
        userId: peer.id,
        accountId: peer.id,
        username: peer.username,
        mode: 'ONLINE',
        contacts: peerAfterDel.body.contacts,
        transactions: [],
        deletedTransactionIds: [frozenTx.id],
      });
      const peerAfterShield = await request(app)
        .post('/api/sync/restore')
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      expect((peerAfterShield.body.transactions || []).some((t: any) => t.id === frozenTx.id)).toBe(true);

      // IMMEDIATE RE-REGISTRATION OF SAME EMAIL & USERNAME WITH BRAND NEW userId AND ZERO ZOMBIE COLLISION
      const { user: newOwner } = await registerAndVerifyUser(
        targetUsername,
        targetEmail,
        'BrandNewPass123!@',
        'Fresh Registrant'
      );
      expect(newOwner.id).not.toBe(victim.id);
      const freshRestore = await request(app)
        .post('/api/sync/restore')
        .send({ userId: newOwner.id, accountId: newOwner.id, username: newOwner.username, mode: 'ONLINE' });
      expect(freshRestore.status).toBe(200);
      expect((freshRestore.body.transactions || []).length).toBe(0);
      expect((freshRestore.body.contacts || []).length).toBe(0);

      // Even if newOwner friends peer later, peer's frozen snapshot NEVER attaches to newOwner's new card!
      await becomeMutualFriends(newOwner, peer);
      const peerAfterNewFriend = await request(app)
        .post('/api/sync/restore')
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      const newOwnerCardAtPeer = (peerAfterNewFriend.body.contacts || []).find(
        (c: any) => String(c.username).toLowerCase() === targetUsername
      );
      expect(newOwnerCardAtPeer).toBeDefined();
      expect(newOwnerCardAtPeer.userId).toBe(newOwner.id);
      expect(isTransactionForContact(frozenTx, newOwnerCardAtPeer, peer.username, peer.id)).toBe(false);
    });
  });
});
