import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import {
  app,
  activeAccountDeletionLocks,
  activeUnfriendLocks,
  getLedgers,
  pendingAccountDeletions,
  pushServerNotification,
} from '../api/index.ts';
import {
  generateRandomFriendContactId,
  generateRandomLocalContactId,
  generateRandomTransactionId,
  generateRandomAccountId,
  isFriendContact,
  isLocalContact,
  isTransactionForContact,
  isTransactionAssociatedWithContact,
  isTransactionImmutableHistoryRecord,
  getTransactionCounterpartyDisplayName,
  computeArchivePersonsCount,
} from '../src/utils/debtMatching.ts';
import { generateTransactionWhatsAppMessage } from '../src/utils/smartParser.ts';
import { matchesContact, matchesTransaction } from '../src/utils/searchUtils.ts';
import { buildSafePreDeleteBackupPayload } from '../src/utils/safeExport.ts';
import { mergeServerAndLocalContacts } from '../src/utils/ledgerMerge.ts';
import { DeleteConfirmModal } from '../src/components/DeleteConfirmModal.tsx';
import { NotificationCenterModal } from '../src/components/NotificationCenterModal.tsx';
import { ArchiveView } from '../src/components/ArchiveView.tsx';
import { ContactCardList } from '../src/components/ContactCardList.tsx';
import { storageService } from '../src/services/storageService.ts';
import {
  buildUnifiedRequestNotification,
  buildExtensionAppliedNotification,
  notificationService,
} from '../src/services/notificationService.ts';
import { Contact, Transaction, UserAccount } from '../src/types/index.ts';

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

const testTokensByKey = new Map<string, string>();
function tokFor(user: { id: string; username: string }): string {
  return testTokensByKey.get(user.id) || testTokensByKey.get(user.username.toLowerCase()) || '';
}
async function seedTestWallet(user: { id: string; username: string }, amount = 5000, currency = 'USD', accountId?: string) {
  await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${tokFor(user)}`)
    .set('x-fairshare-test', 'true')
    .send({
      userId: user.id,
      accountId: accountId || user.id,
      mode: 'ONLINE',
      walletCash: amount,
      currency,
      walletCurrency: currency,
    });
}

async function registerAndVerifyUser(username: string, email: string, password: string, name: string) {
  const regRes = await request(app)
    .post('/api/auth/register-init')
    .set('x-fairshare-test', 'true')
    .send({ username, email, password, name });
  expect(regRes.status).toBe(201);
  expect(regRes.body.success).toBe(true);
  const user = regRes.body.user;
  const regToken = regRes.body.token as string;

  const otpRes = await request(app)
    .post('/api/auth/send-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .set('x-bypass-cooldown', 'true')
    .send({ userId: user.id, email: user.email, username: user.username });
  expect(otpRes.status).toBe(200);
  expect(otpRes.body.code).toBeTruthy();

  const confirmRes = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${regToken}`)
    .send({ userId: user.id, email: user.email, otp: otpRes.body.code });
  expect(confirmRes.status).toBe(200);
  expect(confirmRes.body.success).toBe(true);

  const loginRes = await request(app)
    .post('/api/auth/login')
    .set('x-bypass-cooldown', 'true')
    .send({ identifier: username, password });
  expect(loginRes.status).toBe(200);
  expect(loginRes.body.token).toBeTruthy();

  const loggedUser = loginRes.body.user;
  const tok = loginRes.body.token as string;
  testTokensByKey.set(loggedUser.id, tok);
  testTokensByKey.set(String(loggedUser.username || '').toLowerCase(), tok);
  return { user: loggedUser, token: tok };
}

async function becomeMutualFriends(
  sender: { username: string; id: string; name: string },
  target: { username: string; id: string; name: string }
) {
  const sendRes = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${tokFor(sender)}`)
    .send({
      senderUsername: sender.username,
      senderId: sender.id,
      senderName: sender.name,
      targetUsername: target.username,
    });
  expect(sendRes.status).toBe(200);
  expect(sendRes.body.success).toBe(true);

  const listRes = await request(app)
    .get(`/api/friends/requests?username=${encodeURIComponent(target.username)}&userId=${encodeURIComponent(target.id)}`)
    .set('Authorization', `Bearer ${tokFor(target)}`);
  expect(listRes.status).toBe(200);
  const pendingReq = (listRes.body.incoming || []).find(
    (r: any) =>
      String(r.senderUsername || '').toLowerCase() === sender.username.toLowerCase() &&
      r.status === 'PENDING'
  );
  expect(pendingReq).toBeDefined();

  const acceptRes = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${tokFor(target)}`)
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
    testTokensByKey.clear();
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const restoreB = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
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
        .get(`/api/friends/requests?username=${encodeURIComponent(uA.username)}&userId=${encodeURIComponent(uA.id)}`)
        .set('Authorization', `Bearer ${tokFor(uA)}`);
      expect(frA.status).toBe(200);
      const bProfile = (frA.body.friendsProfiles || []).find((p: any) => String(p.username || '').toLowerCase() === uB.username);
      expect(bProfile).toBeDefined();
      expect(JSON.stringify(bProfile)).not.toContain(cardAAtB.id);

      // Sending an online request must NEVER leak sender's internal card ID (cardBAtA.id) onto peer's mirrored tx
      await seedTestWallet(uA, 500);
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: [cardBAtA],
        transactions: [],
        walletCash: 500,
      });
      const createMirrorCheck = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: uA.id,
          senderUsername: uA.username,
          targetUsername: uB.username,
          transaction: {
            id: `tx_mirror_privacy_${ts}`,
            contactId: cardBAtA.id,
            contactName: `@${uB.username}`,
            senderUsername: uA.username,
            targetUsername: uB.username,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            flowType: 'YOU_PAID_THEM',
            category: 'Loan & Repayment',
            date: new Date().toISOString(),
            status: 'PENDING_APPROVAL',
            settled: false,
            mode: 'ONLINE',
          },
        });
      expect(createMirrorCheck.status).toBe(200);

      const restoreBAfterMirror = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
        .send({ userId: uB.id, accountId: uB.id, username: uB.username, mode: 'ONLINE' });
      const mirroredAtB = (restoreBAfterMirror.body.transactions || []).find(
        (t: any) => t.originalTxId === `tx_mirror_privacy_${ts}` || t.id === `tx_mirror_privacy_${ts}`
      );
      expect(mirroredAtB).toBeDefined();
      expect(mirroredAtB.contactId).toBe(cardAAtB.id);
      expect(JSON.stringify(mirroredAtB)).not.toContain(cardBAtA.id);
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

      // Give uA sufficient wallet cash cleanly
      await seedTestWallet(uA, 5000);
      await seedTestWallet(uB, 5000);

      // Get uA's card ID for uB
      const resAInit = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const originalCardBAtA = (resAInit.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      expect(originalCardBAtA?.id).toBeTruthy();

      // 1) Create a PENDING_APPROVAL EUR debt from A -> B
      const dueFuture = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .set('x-bypass-cooldown', 'true')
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendWhilePending.status).toBe(400);
      expect(unfriendWhilePending.body.success).toBe(false);

      // B accepts the EUR debt
      const acceptDebtRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendWhileDebtActive.status).toBe(400);
      expect(unfriendWhileDebtActive.body.success).toBe(false);

      // Also test multi-sub-account check: give B a balance in secondary account (even if main wasn't blocked, test sub-account isolation)
      const uBSubSync = await request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${tokFor(uB)}`).set('x-bypass-cooldown', 'true').send({
        userId: uB.id,
        accounts: [
          { id: uB.id, username: uB.username, email: uB.email, name: uB.name, mode: 'ONLINE' },
          { id: `${uB.id}_sub_work`, username: `${uB.username}_sub`, email: `${uB.username}_sub@gmail.com`, name: 'Work Sub', parentUserId: uB.id, isSubAccount: true, mode: 'ONLINE' },
        ],
      });
      expect(uBSubSync.status).toBe(200);
      const uBSubAccId = String((uBSubSync.body.accounts || []).find((a: any) => a.username === `${uB.username}_sub`)?.id || '');
      expect(uBSubAccId).toBeTruthy();

      await seedTestWallet(uB, 200, 'USD', uBSubAccId);
      const subCreateRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: uB.id,
          accountId: uBSubAccId,
          senderUsername: uB.username,
          targetUsername: uA.username,
          transaction: {
            id: `tx_sub_cash_${ts}`,
            senderUsername: uB.username,
            targetUsername: uA.username,
            contactName: `@${uA.username}`,
            originalAmount: 40,
            signedAmount: 40,
            originalCurrency: 'USD',
            flowType: 'INCOME',
            isDirectCashflow: false,
            isRequestCashflow: true,
            requestCashflowKind: 'INCOME',
            dueDate: dueFuture,
            settled: false,
            status: 'PENDING_APPROVAL',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(subCreateRes.status).toBe(200);
      const subConfirmRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({
          transactionId: `tx_sub_cash_${ts}`,
          senderUsername: uB.username,
          responderUsername: uA.username,
          actionType: 'CONFIRM',
        });
      expect(subConfirmRes.status).toBe(200);

      // Settle main EUR debt completely via full repayment (creditor token + actorUsername)
      const settleRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({
          debtTransactionId: `tx_uf_${ts}`,
          actorUsername: uA.username,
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendBlockedBySubAccount.status).toBe(400);
      expect(unfriendBlockedBySubAccount.body.success).toBe(false);

      // Mark secondary sub-account dated cashflow settled via server partial-repayment endpoint
      const settleSubRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
        .send({
          debtTransactionId: `tx_sub_cash_${ts}`,
          actorUsername: uB.username,
          payerUsername: uA.username,
          recipientUsername: uB.username,
          paymentAmount: 40,
          currency: 'USD',
          paymentCurrency: 'USD',
        });
      expect(settleSubRes.status).toBe(200);
      expect(settleSubRes.body.isSettled).toBe(true);

      // Check A's quota BEFORE unfriend & record wallet before unfriend
      const statusBefore = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`).set('Authorization', `Bearer ${tokFor(uA)}`);
      const quotaBeforeUnfriend = statusBefore.body.remainingDailyQuota;
      expect(quotaBeforeUnfriend).toBe(29); // 1 friend request spent earlier

      const restoreABefore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const walletABefore = restoreABefore.body.walletCash;

      // Now unfriend MUST succeed!
      const unfriendSuccess = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(unfriendSuccess.status).toBe(200);
      expect(unfriendSuccess.body.success).toBe(true);
      expect(unfriendSuccess.body.removed).toBe(true);

      // Verify BOTH sides lost friend cards, wallet untouched, history kept & permanently locked
      const afterA = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const afterB = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uB)}`)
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
      expect(lockedTxA.isArchived).toBe(true);
      expect(lockedTxA.archivedAt).toBeTruthy();
      expect(lockedTxA.isFormerFriendTx).toBe(true);
      expect(lockedTxA.isImmutable).toBe(true);
      expect(lockedTxA.formerFriendPeerUserId).toBe(uB.id);
      expect(lockedTxB.isArchived).toBe(true);
      expect(lockedTxB.archivedAt).toBeTruthy();
      expect(lockedTxB.isFormerFriendTx).toBe(true);
      expect(lockedTxB.isImmutable).toBe(true);
      expect(lockedTxB.formerFriendPeerUserId).toBe(uA.id);
      expect(isTransactionImmutableHistoryRecord(lockedTxA)).toBe(true);

      // Quota was NOT reset by unfriend
      const statusAfter = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`).set('Authorization', `Bearer ${tokFor(uA)}`);
      expect(statusAfter.body.remainingDailyQuota).toBe(quotaBeforeUnfriend);

      // All mutations on former-friend transaction are blocked (delete, edit, modify, extend, reminder)
      const delFormer = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, transactionId: lockedTxA.id });
      expect(delFormer.status).toBe(403);
      expect(delFormer.body.immutableError).toBe(true);

      const modFormer = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ senderUsername: uA.username, targetUsername: uB.username, transactionId: lockedTxA.id });
      expect(remFormer.status).toBe(403);
      expect(remFormer.body.immutableError).toBe(true);

      // Creating a new tx between unfriended peers is BLOCKED
      const blockedNewTx = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .set('x-bypass-cooldown', 'true')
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
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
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
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      expect((verifyShield.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === uB.username)).toBe(false);
      expect((verifyShield.body.transactions || []).some((t: any) => t.id === lockedTxA.id)).toBe(true);

      // Re-friend same pair: daily quota decreases again (29 -> 28), new UUIDv4 card ID minted,
      // historical archived txs stay in Friends Archive until user explicitly triggers Restore (Option 1 + Merge)!
      await becomeMutualFriends(uA, uB);
      const statusAfterRefriend = await request(app).get(`/api/friends/status?username=${uA.username}&userId=${uA.id}`).set('Authorization', `Bearer ${tokFor(uA)}`);
      expect(statusAfterRefriend.body.remainingDailyQuota).toBe(28);

      const refriendedA = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const newCardBAtA = (refriendedA.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      expect(newCardBAtA).toBeDefined();
      expect(String(newCardBAtA.id).startsWith('c-online-friend-')).toBe(true);
      expect(newCardBAtA.id).not.toBe(originalCardBAtA.id); // Fresh UUIDv4!

      // Before explicit Restore in Archive, historical tx stays archived & unattached to new active card
      const stillArchivedTx = (refriendedA.body.transactions || []).find((t: any) => t.id === `tx_uf_${ts}`);
      expect(stillArchivedTx).toBeDefined();
      expect(stillArchivedTx.isArchived).toBe(true);
      expect(stillArchivedTx.isFormerFriendTx).toBe(true);
      expect(stillArchivedTx.formerFriendPeerUserId).toBe(uB.id);
      expect(isTransactionForContact(stillArchivedTx, newCardBAtA, uA.username, uA.id)).toBe(false);

      // Explicit manual Restore from Friends Archive merges former-friend txs cleanly into active friend card
      const manuallyRestoredTx = {
        ...stillArchivedTx,
        contactId: newCardBAtA.id,
        contactName: `@${uB.username}`,
        isArchived: false,
        archivedAt: undefined,
        isFormerFriendTx: undefined,
        formerFriendUsername: undefined,
        formerFriendPeerUserId: undefined,
        isImmutable: undefined,
      };
      const manualRestoreBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: refriendedA.body.contacts,
        transactions: (refriendedA.body.transactions || []).map((t: any) =>
          t.id === stillArchivedTx.id ? manuallyRestoredTx : t
        ),
      });
      expect(manualRestoreBackup.status).toBe(200);

      const afterManualRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const restoredHistoricalTx = (afterManualRestore.body.transactions || []).find((t: any) => t.id === `tx_uf_${ts}`);
      expect(restoredHistoricalTx).toBeDefined();
      expect(restoredHistoricalTx.isArchived).toBe(false);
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

      // Silent 75/24h creation quota enforcement on /api/sync/backup with default production rules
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
        .set('Authorization', `Bearer ${tokFor(user)}`)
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
        .set('Authorization', `Bearer ${tokFor(user)}`)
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

      // Give victim wallet funds cleanly
      await seedTestWallet(victim, 1000);
      await seedTestWallet(peer, 1000);

      const restoreV = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenDev1}`)
        .send({ userId: victim.id, accountId: victim.id, username: victim.username, mode: 'ONLINE' });
      const peerCardAtVictim = (restoreV.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === peer.username);
      expect(peerCardAtVictim).toBeDefined();

      // Create bilateral debt between victim -> peer
      const dueFuture = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokenDev1}`).set('x-bypass-cooldown', 'true').send({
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
        .set('Authorization', `Bearer ${tokenDev1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(preflightBlocked1.status).toBe(200);
      expect(preflightBlocked1.body.canDelete).toBe(false);
      expect(Array.isArray(preflightBlocked1.body.blockers)).toBe(true);
      expect(preflightBlocked1.body.blockers.length).toBeGreaterThan(0);
      expect(preflightBlocked1.body.blockerSummary?.pendingTransactions).toBeGreaterThan(0);

      // Peer accepts then creditor settles the debt
      const accPeer = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        transactionId: `tx_del_debt_${ts}`,
        senderUsername: victim.username,
        responderUsername: peer.username,
        actionType: 'ACCEPT',
      });
      expect(accPeer.status).toBe(200);
      const settlePeer = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokenDev1}`).send({
        debtTransactionId: `tx_del_debt_${ts}`,
        actorUsername: victim.username,
        payerUsername: peer.username,
        recipientUsername: victim.username,
        paymentAmount: 75,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      expect(settlePeer.status).toBe(200);
      expect(settlePeer.body.isSettled).toBe(true);

      // Unsettled dated direct cashflow/invoice MUST also block account deletion
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokenDev1}`).send({
        userId: victim.id,
        accountId: victim.id,
        username: victim.username,
        mode: 'ONLINE',
        walletCash: 1000,
        contacts: [],
        transactions: [
          {
            id: `tx_dated_cashflow_${ts}`,
            contactId: 'local_cf',
            contactName: 'Electricity Bill',
            signedAmount: -40,
            originalAmount: 40,
            remainingAmount: 40,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            dueDate: dueFuture,
            settled: false,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });
      const preflightBlockedCf = await request(app)
        .post('/api/auth/delete-account/preflight')
        .set('Authorization', `Bearer ${tokenDev1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(preflightBlockedCf.status).toBe(200);
      expect(preflightBlockedCf.body.canDelete).toBe(false);
      expect(preflightBlockedCf.body.blockerSummary?.unsettledCashflows).toBe(1);
      expect(preflightBlockedCf.body.blockerSummary?.unsettledCurrencies).toEqual([
        { currency: 'USD', netAmount: 40 },
      ]);

      // Settle / clear the dated cashflow so preflight passes
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokenDev1}`).send({
        userId: victim.id,
        accountId: victim.id,
        username: victim.username,
        mode: 'ONLINE',
        walletCash: 960,
        contacts: [],
        transactions: [],
        deletedTransactionIds: [`tx_dated_cashflow_${ts}`],
      });

      // Preflight now passes!
      const preflightClean = await request(app)
        .post('/api/auth/delete-account/preflight')
        .set('Authorization', `Bearer ${tokenDev1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(preflightClean.status).toBe(200);
      expect(preflightClean.body.canDelete).toBe(true);
      expect(preflightClean.body.blockers).toEqual([]);
      expect(preflightClean.body.blockerSummary).toEqual({
        unsettledDebts: 0,
        unsettledCurrencies: [],
        unsettledCashflows: 0,
        pendingTransactions: 0,
        pendingFriendRequests: 0,
      });

      // Wrong password rejected on request-otp
      const wrongPassOtp = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tokenDev1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: 'WrongPassword!' });
      expect(wrongPassOtp.status).toBe(401);
      expect(wrongPassOtp.body.invalidPassword).toBe(true);

      // Correct password sends OTP
      const reqOtpRes = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tokenDev1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: targetPass });
      expect(reqOtpRes.status).toBe(200);
      expect(reqOtpRes.body.success).toBe(true);
      const delOtp = reqOtpRes.body.code;
      expect(delOtp).toBeTruthy();

      // Wrong OTP rejected on /api/auth/delete-account
      const wrongOtpDel = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tokenDev1}`)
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
        .set('Authorization', `Bearer ${tokenDev1}`)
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
        .set('Authorization', `Bearer ${tokFor(peer)}`)
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      expect(peerAfterDel.status).toBe(200);
      // Peer's friend card for deleted user removed
      expect((peerAfterDel.body.contacts || []).some((c: any) => String(c.username).toLowerCase() === targetUsername)).toBe(false);

      // Transaction converted to immutable frozen snapshot moved directly to Archive, preserving @username alongside «الحساب محذوف»
      const frozenTx = (peerAfterDel.body.transactions || []).find(
        (t: any) => t.id === `tx_del_debt_${ts}` || t.originalTxId === `tx_del_debt_${ts}`
      );
      expect(frozenTx).toBeDefined();
      expect(frozenTx.isDeletedPeerSnapshot).toBe(true);
      expect(frozenTx.isArchived).toBe(true);
      expect(frozenTx.archivedAt).toBeTruthy();
      expect(frozenTx.isImmutable).toBe(true);
      expect(frozenTx.deletedPeerUserId).toBe(victim.id);
      expect(frozenTx.deletedPeerUsername).toBe(targetUsername);
      expect(frozenTx.deletedPeerDisplayLabel).toBe('الحساب محذوف');
      expect(frozenTx.contactName).toBe(`@${targetUsername} (الحساب محذوف)`);
      expect(frozenTx.formerFriendUsername).toBeUndefined();
      expect(frozenTx.isFormerFriendTx).toBeUndefined();
      expect(getTransactionCounterpartyDisplayName(frozenTx, true)).toBe(`@${targetUsername} (الحساب محذوف)`);
      expect(isTransactionImmutableHistoryRecord(frozenTx)).toBe(true);
      expect(matchesTransaction(frozenTx, 'حساب محذوف', 'ar')).toBe(true);
      expect(matchesTransaction(frozenTx, targetUsername, 'ar')).toBe(true);

      // WhatsApp message preserves @username + "الحساب محذوف" with zero internal userIds
      const waSnapshot = generateTransactionWhatsAppMessage(frozenTx, undefined, true);
      expect(waSnapshot).toContain('الحساب محذوف');
      expect(waSnapshot).toContain(`@${targetUsername}`);
      expect(waSnapshot).not.toContain(victim.id);

      // Peer CANNOT delete, modify, extend, or send reminder for frozen snapshot
      const peerDelFrozen = await request(app)
        .post('/api/transactions/delete-direct')
        .set('Authorization', `Bearer ${tokFor(peer)}`)
        .send({ userId: peer.id, username: peer.username, transactionId: frozenTx.id });
      expect(peerDelFrozen.status).toBe(403);
      expect(peerDelFrozen.body.immutableError).toBe(true);

      const peerModFrozen = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokFor(peer)}`)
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
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(peer)}`).send({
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
        .set('Authorization', `Bearer ${tokFor(peer)}`)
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
        .set('Authorization', `Bearer ${tokFor(newOwner)}`)
        .send({ userId: newOwner.id, accountId: newOwner.id, username: newOwner.username, mode: 'ONLINE' });
      expect(freshRestore.status).toBe(200);
      expect((freshRestore.body.transactions || []).length).toBe(0);
      expect((freshRestore.body.contacts || []).length).toBe(0);

      // Even if newOwner friends peer later, peer's frozen snapshot NEVER attaches to newOwner's new card!
      await becomeMutualFriends(newOwner, peer);
      const peerAfterNewFriend = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(peer)}`)
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      const newOwnerCardAtPeer = (peerAfterNewFriend.body.contacts || []).find(
        (c: any) => String(c.username).toLowerCase() === targetUsername
      );
      expect(newOwnerCardAtPeer).toBeDefined();
      expect(newOwnerCardAtPeer.userId).toBe(newOwner.id);
      expect(isTransactionForContact(frozenTx, newOwnerCardAtPeer, peer.username, peer.id)).toBe(false);
    });
  });

  // =========================================================================
  // PILLAR 5: Deep Edge-Case Rejection & Acceptance Matrix (Locks, Sub-Accounts, Multi-Currency, 5x OTP Lockout, Scrubbing & Safe Export UI)
  // =========================================================================
  describe('5. Deep Edge-Case Matrix: Safe Export, UI Modals, Concurrency Locks, Multi-Currency/Sub-Account Guards & 5x OTP Lockout', () => {
    it('5.1 Safe pre-delete export strips all internal IDs/userIds and DeleteConfirmModal renders blocked vs unblocked unfriend states cleanly', () => {
      const fId = generateRandomFriendContactId();
      const lId = generateRandomLocalContactId();
      const payload = buildSafePreDeleteBackupPayload(
        { id: 'usr_owner_secret_1', name: 'Owner', username: 'owner_u', email: 'owner@gmail.com' },
        250,
        [
          {
            id: fId,
            userId: 'usr_friend_secret_2',
            name: '@friend_u',
            username: 'friend_u',
            isFriend: true,
            isOnline: true,
            isOnlineLocal: false,
            mode: 'ONLINE',
            createdAt: new Date().toISOString(),
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
          },
          {
            id: lId,
            name: 'Local Ali',
            isFriend: false,
            isOnline: true,
            isOnlineLocal: true,
            mode: 'ONLINE',
            createdAt: new Date().toISOString(),
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
          },
        ],
        [
          {
            id: 'tx_secret_1',
            contactId: fId,
            contactName: '@deleted_peer_old (الحساب محذوف)',
            deletedPeerUsername: 'deleted_peer_old',
            senderUserId: 'usr_owner_secret_1',
            targetUserId: 'usr_deleted_secret_9',
            formerFriendPeerUserId: 'usr_former_secret_8',
            deletedPeerUserId: 'usr_deleted_secret_9',
            originalAmount: 45,
            signedAmount: -45,
            originalCurrency: 'USD',
            category: 'General',
            note: '[من @deleted_peer_old] فاتورة عشاء',
            date: new Date().toISOString(),
            settled: true,
            isDeletedPeerSnapshot: true,
            isArchived: true,
            isImmutable: true,
          },
        ],
        true
      );

      const serialized = JSON.stringify(payload);
      expect(payload.format).toBe('FAIRSHARE_USER_BACKUP_V1');
      expect(serialized).not.toContain(fId);
      expect(serialized).not.toContain(lId);
      expect(serialized).not.toContain('usr_owner_secret_1');
      expect(serialized).not.toContain('usr_friend_secret_2');
      expect(serialized).not.toContain('usr_deleted_secret_9');
      expect(serialized).not.toContain('usr_former_secret_8');
      expect(payload.transactions[0].contactName).toBe('@deleted_peer_old (الحساب محذوف)');
      expect(payload.transactions[0].note).toBe('فاتورة عشاء');

      const forbiddenKeys = ['id', 'contactId', 'userId', 'senderUserId', 'targetUserId', 'formerFriendPeerUserId', 'deletedPeerUserId'];
      for (const c of payload.contacts) {
        for (const fk of forbiddenKeys) {
          expect(Object.keys(c)).not.toContain(fk);
        }
      }
      for (const tx of payload.transactions) {
        for (const fk of forbiddenKeys) {
          expect(Object.keys(tx)).not.toContain(fk);
        }
      }

      // Notification helpers and NotificationCenterModal MUST never prepend @ to 'حساب محذوف' or 'Deleted Account'
      const reqAr = buildUnifiedRequestNotification({
        kind: 'MODIFICATION',
        phase: 'ACCEPTED',
        actorUsername: 'حساب محذوف',
        amount: 25,
        currency: 'USD',
        isArabic: true,
      });
      expect(reqAr.message).toContain('حساب محذوف');
      expect(reqAr.message).not.toContain('@حساب محذوف');

      const extEn = buildExtensionAppliedNotification({
        actorUsername: 'Deleted Account',
        previousDueDate: '2026-11-01T10:00:00Z',
        newDueDate: '2026-11-05T10:00:00Z',
        amount: 25,
        currency: 'USD',
        isArabic: false,
      });
      expect(extEn.message).toContain('Deleted Account');
      expect(extEn.message).not.toContain('@Deleted Account');

      const notifModalHtml = renderToStaticMarkup(
        React.createElement(NotificationCenterModal, {
          isOpen: true,
          onClose: () => {},
          lang: 'ar',
          onRefreshNotifications: () => {},
          notifications: [
            {
              id: 'n_del_1',
              type: 'DEBT_REDUCED',
              title: 'تم تخفيض مبلغ المعاملة',
              message: 'قام حساب محذوف بتخفيض مبلغ المعاملة',
              createdAt: new Date().toISOString(),
              read: false,
              meta: {
                contactName: 'حساب محذوف',
                isDeletedPeerSnapshot: true,
                previousAmount: 100,
                amount: 80,
                currency: 'USD',
              },
            },
            {
              id: 'n_del_2',
              type: 'DEBT_REMINDER_RECEIVED',
              title: 'تذكير',
              message: 'تذكير',
              createdAt: new Date().toISOString(),
              read: false,
              meta: {
                contactName: 'حساب محذوف',
                isDeletedPeerSnapshot: true,
                amount: 50,
                currency: 'USD',
              },
            },
            {
              id: 'n_del_3',
              type: 'FRIEND_REQUEST_ACCEPTED',
              title: 'طلب صداقة',
              message: 'تم القبول',
              createdAt: new Date().toISOString(),
              read: false,
              meta: {
                contactName: 'حساب محذوف',
                isDeletedPeerSnapshot: true,
              },
            },
          ],
        })
      );
      expect(notifModalHtml).toContain('حساب محذوف');
      expect(notifModalHtml).not.toContain('@حساب محذوف');

      const blockedHtml = renderToStaticMarkup(
        React.createElement(DeleteConfirmModal, {
          isOpen: true,
          onClose: () => {},
          onConfirm: () => {},
          lang: 'ar',
          isBlocked: true,
          blockedReason: 'لا يمكن حذف الصديق قبل تصفية الأرصدة (0.00)',
          confirmBtnText: 'حذف الصديق',
        })
      );
      expect(blockedHtml).toContain('لا يمكن حذف الصديق قبل تصفية الأرصدة');
      expect(blockedHtml).toContain('فهمت ذلك (إغلاق)');
      expect(blockedHtml).not.toContain('حذف الصديق</button>');

      const allowedHtml = renderToStaticMarkup(
        React.createElement(DeleteConfirmModal, {
          isOpen: true,
          onClose: () => {},
          onConfirm: () => {},
          lang: 'ar',
          isBlocked: false,
          confirmBtnText: 'حذف الصديق',
        })
      );
      expect(allowedHtml).toContain('حذف الصديق');
    });

    it('5.2 Mutual unfriend rejects PENDING friend request, pending mod/ext/settlement, actor sub-account, multi-currency LBP, and concurrent lock (409), while preserving same-named local contact', async () => {
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`uf2_a_${ts}`, `uf2_a_${ts}@gmail.com`, 'Pass123!@#', 'Unfriend2 A');
      const { user: uB } = await registerAndVerifyUser(`uf2_b_${ts}`, `uf2_b_${ts}@gmail.com`, 'Pass123!@#', 'Unfriend2 B');
      const { user: uC } = await registerAndVerifyUser(`uf2_c_${ts}`, `uf2_c_${ts}@gmail.com`, 'Pass123!@#', 'Unfriend2 C');

      // 1) Pending friend request blocks unfriend (400 PENDING_FRIEND_REQUEST)
      const sendPendingRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        senderUsername: uA.username,
        senderId: uA.id,
        senderName: uA.name,
        targetUsername: uC.username,
      });
      expect(sendPendingRes.status).toBe(200);
      const ufBlockedByPendingReq = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uC.username, friendUserId: uC.id });
      expect(ufBlockedByPendingReq.status).toBe(400);
      expect(ufBlockedByPendingReq.body.blockers.some((b: any) => b.type === 'PENDING_FRIEND_REQUEST')).toBe(true);

      // Establish A <-> B friendship
      await becomeMutualFriends(uA, uB);
      const resA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const friendCardB = (resA.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      expect(friendCardB).toBeDefined();

      // Add a same-named LOCAL contact on A's ledger (must NOT be removed or turned into former friend)
      const sameNamedLocal: Contact = {
        id: generateRandomLocalContactId([friendCardB.id]),
        name: uB.username,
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
      const localTxSameName: Transaction = {
        id: `tx_local_same_${ts}`,
        contactId: sameNamedLocal.id,
        contactName: uB.username,
        signedAmount: -15,
        originalAmount: 15,
        originalCurrency: 'USD',
        category: 'General',
        isDirectDebt: true,
        settled: false,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: new Date().toISOString(),
      };

      // 2) Pending amount modification / extension / settlement request blocks unfriend even if USD debt appears settled or zero
      await seedTestWallet(uA, 2000);
      await seedTestWallet(uB, 2000);
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: [friendCardB, sameNamedLocal],
        transactions: [localTxSameName],
      });

      const dueFuture = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
      const dueExtended = new Date(Date.now() + 96 * 3600 * 1000).toISOString();
      const txModBlockId = `tx_mod_block_${ts}`;
      const txLbpBlockId = `tx_lbp_block_${ts}`;
      const txSettleClaimId = `tx-settle-${ts}`;

      const cModRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uA)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uA.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: txModBlockId,
          contactId: friendCardB.id,
          contactName: `@${uB.username}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          originalAmount: 50,
          signedAmount: -50,
          originalCurrency: 'USD',
          dueDate: dueFuture,
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
      expect(cModRes.status).toBe(200);
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txModBlockId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });

      const cLbpRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uA)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uA.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: txLbpBlockId,
          contactId: friendCardB.id,
          contactName: `@${uB.username}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          originalAmount: 500000,
          signedAmount: -6,
          originalCurrency: 'LBP',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
      expect(cLbpRes.status).toBe(200);
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txLbpBlockId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });

      const modReqRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        transactionId: txModBlockId,
        actorUsername: uA.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 60,
        currency: 'USD',
        reason: 'Pending mod check',
      });
      expect(modReqRes.status).toBe(200);

      const extReqRes = await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txModBlockId,
        requestedBy: uB.username,
        actionType: 'REQUEST',
        newDueDate: dueExtended,
        reason: 'Pending ext check',
      });
      expect(extReqRes.status).toBe(200);

      const settleClaimRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uB)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uB.id,
        senderUsername: uB.username,
        targetUsername: uA.username,
        transaction: {
          id: txSettleClaimId,
          contactName: `@${uA.username}`,
          senderUsername: uB.username,
          targetUsername: uA.username,
          debtTransactionId: txModBlockId,
          type: 'SETTLEMENT',
          subType: 'FULL_SETTLEMENT',
          originalAmount: 50,
          signedAmount: 50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
      expect(settleClaimRes.status).toBe(200);

      const ufBlockedMulti = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(ufBlockedMulti.status).toBe(400);
      const blockerTypes = (ufBlockedMulti.body.blockers || []).map((b: any) => b.type);
      expect(blockerTypes).toContain('PENDING_MODIFICATION');
      expect(blockerTypes).toContain('PENDING_EXTENSION');
      expect(blockerTypes).toContain('PENDING_APPROVAL');
      expect(ufBlockedMulti.body.blockers.some((b: any) => b.currency === 'LBP')).toBe(true);

      // Clear primary USD & pending items, keep ONLY USD=0 and LBP unsettled -> MUST STILL BLOCK!
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        transactionId: txSettleClaimId,
        senderUsername: uB.username,
        responderUsername: uA.username,
        actionType: 'REJECT',
      });
      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txModBlockId,
        actorUsername: uB.username,
        actionType: 'REJECT',
      });
      await request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        transactionId: txModBlockId,
        requestedBy: uA.username,
        actionType: 'REJECT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        debtTransactionId: txModBlockId,
        actorUsername: uA.username,
        payerUsername: uB.username,
        recipientUsername: uA.username,
        paymentAmount: 50,
        currency: 'USD',
        paymentCurrency: 'USD',
      });

      const ufBlockedLbpOnly = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(ufBlockedLbpOnly.status).toBe(400);
      expect(ufBlockedLbpOnly.body.blockers.some((b: any) => b.currency === 'LBP')).toBe(true);

      // Settle LBP on primary, BUT add pending/unsettled tx on ACTOR uA's registered secondary sub-account -> MUST BLOCK!
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        debtTransactionId: txLbpBlockId,
        actorUsername: uA.username,
        payerUsername: uB.username,
        recipientUsername: uA.username,
        paymentAmount: 500000,
        currency: 'LBP',
        paymentCurrency: 'LBP',
      });

      const actorSubSync = await request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${tokFor(uA)}`).set('x-bypass-cooldown', 'true').send({
        userId: uA.id,
        accounts: [
          { id: uA.id, username: uA.username, email: uA.email, name: uA.name, mode: 'ONLINE' },
          { id: `${uA.id}_sub_actor`, username: `${uA.username}_sub`, email: `${uA.username}_sub@gmail.com`, name: 'Sub Actor', parentUserId: uA.id, isSubAccount: true, mode: 'ONLINE' },
        ],
      });
      expect(actorSubSync.status).toBe(200);
      const actorSubAccId = String((actorSubSync.body.accounts || []).find((a: any) => a.username === `${uA.username}_sub`)?.id || '');
      expect(actorSubAccId).toBeTruthy();

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: actorSubAccId,
        username: uA.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: `tx_actor_sub_${ts}`,
            senderUsername: uA.username,
            targetUsername: uB.username,
            contactName: `@${uB.username}`,
            originalAmount: 30,
            signedAmount: -30,
            remainingAmount: 30,
            originalCurrency: 'USD',
            settled: false,
            status: 'CONFIRMED',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        ],
      });

      const ufBlockedByActorSub = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(ufBlockedByActorSub.status).toBe(400);

      // Clear actor's sub-account pending debt cleanly
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: actorSubAccId,
        username: uA.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [],
        deletedTransactionIds: [`tx_actor_sub_${ts}`],
      });

      // 3) Concurrency lock: activeUnfriendLocks triggers 409 on remove and 403 on create-online
      const pairKey = [uA.username, uB.username].sort().join('::');
      activeUnfriendLocks.add(pairKey);
      try {
        const lockUnfriendRes = await request(app)
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${tokFor(uA)}`)
          .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
        expect(lockUnfriendRes.status).toBe(409);
        expect(lockUnfriendRes.body.inProgress).toBe(true);

        const blockedDuringUnfriend = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokFor(uA)}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: uA.id,
            senderUsername: uA.username,
            targetUsername: uB.username,
            transaction: {
              id: `tx_during_uf_${ts}`,
              contactId: friendCardB.id,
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
        expect(blockedDuringUnfriend.status).toBe(403);
      } finally {
        activeUnfriendLocks.delete(pairKey);
      }

      // Now execute REAL concurrent Promise.all unfriend -> one 200 (removed: true), one 409 (inProgress: true), and preserve same-named local contact intact!
      const [ufRace1, ufRace2] = await Promise.all([
        request(app)
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${tokFor(uA)}`)
          .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }),
        request(app)
          .post('/api/friends/remove')
          .set('Authorization', `Bearer ${tokFor(uA)}`)
          .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id }),
      ]);
      const ufStatuses = [ufRace1.status, ufRace2.status].sort((a, b) => a - b);
      expect(ufStatuses).toEqual([200, 409]);
      const ufWinner = ufRace1.status === 200 ? ufRace1 : ufRace2;
      const ufLoser = ufRace1.status === 409 ? ufRace1 : ufRace2;
      expect(ufWinner.body.removed).toBe(true);
      expect(ufLoser.body.inProgress).toBe(true);

      const afterUfA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const preservedLocal = (afterUfA.body.contacts || []).find((c: any) => c.id === sameNamedLocal.id);
      const preservedLocalTx = (afterUfA.body.transactions || []).find((t: any) => t.id === localTxSameName.id);
      expect(preservedLocal).toBeDefined();
      expect(isLocalContact(preservedLocal)).toBe(true);
      expect(preservedLocalTx).toBeDefined();
      expect(preservedLocalTx.isFormerFriendTx).toBeUndefined();
      expect(preservedLocalTx.contactId).toBe(sameNamedLocal.id);
    });

    it('5.3 Account deletion rejects sub-account/multi-currency blockers while allowing pending friend requests, enforces OTP cooldown/expiry/missing/5x-lockout & concurrency 409, scrubs peer histories & purges pending requests/notifications, and revokes all protected endpoints', async () => {
      const ts = Date.now();
      const victimUsername = `del2_v_${ts}`;
      const victimEmail = `del2_v_${ts}@gmail.com`;
      const victimPass = 'Victim2Pass!@#';

      const { user: victim, token: token1 } = await registerAndVerifyUser(victimUsername, victimEmail, victimPass, 'Victim 2');
      const dev2Login = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .set('x-device-id', 'dev2_tablet_edge')
        .send({ identifier: victimUsername, password: victimPass, deviceId: 'dev2_tablet_edge' });
      expect(dev2Login.status).toBe(200);
      const token2 = dev2Login.body.token as string;

      const { user: peer } = await registerAndVerifyUser(`del2_p_${ts}`, `del2_p_${ts}@gmail.com`, 'Peer2Pass!@#', 'Peer 2');
      const { user: friendNoTx } = await registerAndVerifyUser(`del2_notx_${ts}`, `del2_notx_${ts}@gmail.com`, 'NoTx2Pass!@#', 'NoTx Peer');
      const { user: stranger } = await registerAndVerifyUser(`del2_s_${ts}`, `del2_s_${ts}@gmail.com`, 'Stranger2!@#', 'Stranger 2');

      // Peer and friendNoTx become mutual friends with victim; friendNoTx has 0 transactions with victim
      await becomeMutualFriends(victim, peer);
      await becomeMutualFriends(victim, friendNoTx);

      // Outgoing pending friend request to stranger MUST NOT block deletion and MUST be purged on recipient side upon deletion
      const sendToStrangerRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${token1}`).send({
        senderUsername: victim.username,
        senderId: victim.id,
        senderName: victim.name,
        targetUsername: stranger.username,
      });
      expect(sendToStrangerRes.status).toBe(200);
      const strangerReqsBeforeDel = await request(app).get(`/api/friends/requests?username=${stranger.username}&userId=${stranger.id}`).set('Authorization', `Bearer ${tokFor(stranger)}`);
      const pendingVtoS = (strangerReqsBeforeDel.body.incoming || []).find((r: any) => String(r.senderUsername).toLowerCase() === victim.username);
      expect(pendingVtoS).toBeDefined();
      const pendingFreqNotifId = `freq_${pendingVtoS.id}`;
      pushServerNotification(stranger.username, {
        id: pendingFreqNotifId,
        type: 'FRIEND_REQUEST_RECEIVED',
        title: 'قام أحد بطلب صداقتك',
        message: `قام @${victim.username} بطلب صداقتك`,
        meta: {
          counterUsername: victim.username,
        },
      });

      // Multi-currency debts + pending mod in secondary sub-account of victim (created via real flows)
      await seedTestWallet(victim, 2000);
      await seedTestWallet(peer, 2000);
      const victimSubSync = await request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${token1}`).set('x-bypass-cooldown', 'true').send({
        userId: victim.id,
        accounts: [
          { id: victim.id, username: victim.username, email: victim.email, name: victim.name, mode: 'ONLINE' },
          { id: `${victim.id}_sub_edge`, username: `${victim.username}_sub`, email: `${victim.username}_sub@gmail.com`, name: 'Sub Edge', parentUserId: victim.id, isSubAccount: true, mode: 'ONLINE' },
        ],
      });
      expect(victimSubSync.status).toBe(200);
      const victimSubAccId = String((victimSubSync.body.accounts || []).find((a: any) => a.username === `${victim.username}_sub`)?.id || '');
      expect(victimSubAccId).toBeTruthy();
      await seedTestWallet(victim, 2000, 'USD', victimSubAccId);

      const dueFuture = new Date(Date.now() + 72 * 3600 * 1000).toISOString();
      const txSubEurId = `tx_sub_eur_${ts}`;
      const txSubUsdId = `tx_sub_usd_${ts}`;
      const txSubLbpId = `tx_sub_lbp_${ts}`;

      for (const item of [
        { id: txSubEurId, amt: 40, signed: -44, curr: 'EUR' },
        { id: txSubUsdId, amt: 15, signed: -15, curr: 'USD' },
        { id: txSubLbpId, amt: 250000, signed: -3, curr: 'LBP' },
      ]) {
        const cr = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${token1}`).set('x-bypass-cooldown', 'true').send({
          senderUserId: victim.id,
          accountId: victimSubAccId,
          senderUsername: victim.username,
          targetUsername: peer.username,
          transaction: {
            id: item.id,
            accountId: victimSubAccId,
            senderUsername: victim.username,
            targetUsername: peer.username,
            contactName: `@${peer.username}`,
            originalAmount: item.amt,
            signedAmount: item.signed,
            originalCurrency: item.curr,
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
        expect(cr.status).toBe(200);
        await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(peer)}`).send({
          transactionId: item.id,
          senderUsername: victim.username,
          responderUsername: peer.username,
          actionType: 'ACCEPT',
        });
      }
      const modSubRes = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${token1}`).send({
        transactionId: txSubEurId,
        actorUsername: victim.username,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 55,
        currency: 'EUR',
      });
      expect(modSubRes.status).toBe(200);

      const pfMulti = await request(app)
        .post('/api/auth/delete-account/preflight')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(pfMulti.status).toBe(200);
      expect(pfMulti.body.canDelete).toBe(false);
      expect(pfMulti.body.blockerSummary.pendingFriendRequests).toBe(0);
      expect(pfMulti.body.blockerSummary.pendingTransactions).toBeGreaterThanOrEqual(1);
      const currCodes = (pfMulti.body.blockerSummary.unsettledCurrencies || []).map((c: any) => c.currency);
      expect(currCodes).toContain('USD');
      expect(currCodes).toContain('EUR');
      expect(currCodes).toContain('LBP');

      // Direct /api/auth/delete-account AND request-otp MUST ALSO reject with 400 (canDelete: false) when sub-account blockers remain
      const directDelBlocked = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username, password: victimPass, otp: '123456', secureDelete: true });
      expect(directDelBlocked.status).toBe(400);
      expect(directDelBlocked.body.canDelete).toBe(false);

      const reqOtpBlocked = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${token1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: victimPass });
      expect(reqOtpBlocked.status).toBe(400);
      expect(reqOtpBlocked.body.canDelete).toBe(false);

      // Clear sub-account debts via real rejections & repayments (leaving outgoing pending friend request to stranger intact!)

      await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        transactionId: txSubEurId,
        actorUsername: peer.username,
        actionType: 'REJECT',
      });
      // Trigger a real counterparty DEBT_REMINDER_RECEIVED notification while txSubUsdId is open & confirmed
      const remSeedRes = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${token1}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          transactionId: txSubUsdId,
          senderUsername: victim.username,
          targetUsername: peer.username,
          amount: 15,
          currency: 'USD',
        });
      expect(remSeedRes.status).toBe(200);
      expect(remSeedRes.body.success).toBe(true);

      for (const settleItem of [
        { id: txSubEurId, amt: 40, curr: 'EUR' },
        { id: txSubUsdId, amt: 15, curr: 'USD' },
        { id: txSubLbpId, amt: 250000, curr: 'LBP' },
      ]) {
        const repR = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${token1}`).send({
          debtTransactionId: settleItem.id,
          actorUsername: victim.username,
          payerUsername: peer.username,
          recipientUsername: victim.username,
          paymentAmount: settleItem.amt,
          currency: settleItem.curr,
          paymentCurrency: settleItem.curr,
        });
        expect(repR.status).toBe(200);
      }

      const peerNotifsBefore = await request(app).get(`/api/notifications?username=${peer.username}&userId=${peer.id}`).set('Authorization', `Bearer ${tokFor(peer)}`);
      expect(peerNotifsBefore.status).toBe(200);
      const preDeleteReminder = (peerNotifsBefore.body.notifications || []).find((n: any) => n.type === 'DEBT_REMINDER_RECEIVED');
      expect(preDeleteReminder).toBeDefined();
      expect(preDeleteReminder.meta?.counterUsername).toBe(victim.username);

      // Seed peer ledger with rich settled debt containing repaymentHistory, amountModificationHistory, extensionHistory mentioning @victim, PLUS same-named local contact!
      const resPeerInit = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(peer)}`).send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      const victimCardAtPeer = (resPeerInit.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === victim.username);
      expect(victimCardAtPeer).toBeDefined();

      const peerSameNamedLocal: Contact = {
        id: generateRandomLocalContactId([victimCardAtPeer.id]),
        name: victim.username,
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
      const richTxId = `tx_rich_scrub_${ts}`;
      const peerRichSettledTx: any = {
        id: richTxId,
        contactId: victimCardAtPeer.id,
        contactName: `@${victim.username}`,
        senderUsername: victim.username,
        senderUserId: victim.id,
        targetUsername: peer.username,
        targetUserId: peer.id,
        originalAmount: 100,
        remainingAmount: 0,
        signedAmount: 100,
        originalCurrency: 'USD',
        note: `Loan with @${victim.username} and bare ${victim.username}`,
        settled: true,
        status: 'CONFIRMED',
        confirmedBy: victim.username,
        mode: 'ONLINE',
        date: new Date().toISOString(),
        repaymentHistory: [
          {
            id: `rep_${ts}`,
            amount: 100,
            currency: 'USD',
            date: new Date().toISOString(),
            recordedBy: victim.username,
            payerUserId: peer.id,
            recipientUserId: victim.id,
            note: `Paid to ${victim.username}`,
          },
        ],
        amountModificationHistory: [
          {
            modId: `mod_${ts}`,
            previousAmount: 80,
            newAmount: 100,
            currency: 'USD',
            proposerUsername: victim.username,
            respondedBy: peer.username,
            modifiedBy: `@${victim.username}`,
            requestedBy: victim.username,
            previousNote: `Note by @${victim.username}`,
            newNote: `Updated by ${victim.username}`,
            reason: `Requested by ${victim.username}`,
            status: 'ACCEPTED',
            modifiedAt: new Date().toISOString(),
          },
        ],
        extensionHistory: [
          {
            newDueDate: dueFuture,
            proposerUsername: victim.username,
            respondedBy: peer.username,
            extendedBy: `@${victim.username}`,
            modifiedBy: victim.username,
            requestedBy: `@${victim.username}`,
            reason: `Extended by ${victim.username}`,
            status: 'ACCEPTED',
            extendedAt: new Date().toISOString(),
          },
        ],
      };

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        userId: peer.id,
        accountId: peer.id,
        username: peer.username,
        mode: 'ONLINE',
        contacts: [victimCardAtPeer, peerSameNamedLocal],
        transactions: [],
      });
      // Inject rich historical settled record directly into peer's loaded server ledger entry so scrubDeletedPeerData tests all history fields without weakening /api/sync/backup
      const peerLedgerMap = getLedgers();
      const peerLedgerKey = Object.keys(peerLedgerMap).find(
        (k) => k === `${peer.id}_${peer.id}_ONLINE` || (peerLedgerMap[k]?.userId === peer.id && k.endsWith('_ONLINE'))
      );
      expect(peerLedgerKey).toBeDefined();
      peerLedgerMap[peerLedgerKey!].transactions.push(peerRichSettledTx);

      const leakyNotifId = `notif_${victim.username}_${ts}`;
      pushServerNotification(peer.username, {
        id: leakyNotifId,
        type: 'FRIEND_REQUEST_ACCEPTED',
        title: `وافق @${victim.username}`,
        message: `وافق ${victim.username} على طلبك`,
        meta: {
          contactName: victim.username,
          counterUsername: victim.username,
          senderUserId: victim.id,
          reason: `Reason mentioning ${victim.username}`,
        },
      });

      // Verify preflight is clean now
      const pfReady = await request(app)
        .post('/api/auth/delete-account/preflight')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username });
      expect(pfReady.status).toBe(200);
      expect(pfReady.body.canDelete).toBe(true);

      // Cooldown test on request-otp (first without bypass succeeds, immediate second without bypass gets rateLimitExceeded: true)
      const otpFirst = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, password: victimPass });
      expect(otpFirst.status).toBe(200);
      expect(otpFirst.body.success).toBe(true);
      const validOtp1 = otpFirst.body.code as string;

      const otpCooldown = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, password: victimPass });
      expect(otpCooldown.body.success).toBe(false);
      expect(otpCooldown.body.rateLimitExceeded).toBe(true);

      // Missing OTP -> 400 otpRequired: true
      const missingOtpDel = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, email: victim.email, username: victim.username, password: victimPass, secureDelete: true });
      expect(missingOtpDel.status).toBe(400);
      expect(missingOtpDel.body.otpRequired).toBe(true);

      // 5 wrong OTP attempts -> first 4 return 401 invalidOtp, 5th returns 429 otpLocked & clears pending OTP!
      for (let i = 1; i <= 4; i++) {
        const badAttempt = await request(app)
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${token1}`)
          .send({
            userId: victim.id,
            email: victim.email,
            username: victim.username,
            password: victimPass,
            otp: `99990${i}`,
            secureDelete: true,
          });
        expect(badAttempt.status).toBe(401);
        expect(badAttempt.body.invalidOtp).toBe(true);
      }
      const fifthAttempt = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          userId: victim.id,
          email: victim.email,
          username: victim.username,
          password: victimPass,
          otp: '999905',
          secureDelete: true,
        });
      expect(fifthAttempt.status).toBe(429);
      expect(fifthAttempt.body.otpLocked).toBe(true);

      // Even the old valid OTP is rejected now because pending OTP was purged
      const afterLockOldOtp = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          userId: victim.id,
          email: victim.email,
          username: victim.username,
          password: victimPass,
          otp: validOtp1,
          secureDelete: true,
        });
      expect(afterLockOldOtp.status).toBe(400);
      expect(afterLockOldOtp.body.otpRequired).toBe(true);

      // Request a fresh OTP and verify expired OTP guard (otpExpired: true)
      const otpFreshRes = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${token1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: victimPass });
      expect(otpFreshRes.status).toBe(200);
      const validOtp2 = otpFreshRes.body.code as string;

      const pendingEntry = pendingAccountDeletions.get(victim.id.toLowerCase());
      expect(pendingEntry).toBeDefined();
      const origExp = pendingEntry!.expiresAt;
      pendingEntry!.expiresAt = Date.now() - 1000;
      const expiredDelRes = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${token1}`)
        .send({
          userId: victim.id,
          email: victim.email,
          username: victim.username,
          password: victimPass,
          otp: validOtp2,
          secureDelete: true,
        });
      expect(expiredDelRes.status).toBe(400);
      expect(expiredDelRes.body.otpExpired).toBe(true);

      // Request a fresh valid OTP since expired check cleared the expired pending record
      const otpFresh3Res = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${token1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: victim.id, password: victimPass });
      expect(otpFresh3Res.status).toBe(200);
      const validOtp3 = otpFresh3Res.body.code as string;

      // Concurrency lock test: activeAccountDeletionLocks -> 409 on delete-account & 403 on create-online
      activeAccountDeletionLocks.add(victim.id.toLowerCase());
      try {
        const lockDelRes = await request(app)
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${token1}`)
          .send({
            userId: victim.id,
            email: victim.email,
            username: victim.username,
            password: victimPass,
            otp: validOtp3,
            secureDelete: true,
          });
        expect(lockDelRes.status).toBe(409);
        expect(lockDelRes.body.inProgress).toBe(true);

        const txWhileDeleting = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokFor(peer)}`)
          .send({
            senderUserId: peer.id,
            senderUsername: peer.username,
            targetUsername: victim.username,
            transaction: {
              id: `tx_while_del_${ts}`,
              contactId: victimCardAtPeer.id,
              contactName: `@${victim.username}`,
              senderUsername: peer.username,
              targetUsername: victim.username,
              originalAmount: 10,
              signedAmount: -10,
              originalCurrency: 'USD',
              mode: 'ONLINE',
              date: new Date().toISOString(),
            },
          });
        expect(txWhileDeleting.status).toBe(403);
      } finally {
        activeAccountDeletionLocks.delete(victim.id.toLowerCase());
      }

      // Execute FINAL valid deletion with REAL concurrent Promise.all race -> one 200, one 409 (inProgress: true)
      const [delRace1, delRace2] = await Promise.all([
        request(app)
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${token1}`)
          .send({
            userId: victim.id,
            email: victim.email,
            username: victim.username,
            password: victimPass,
            otp: validOtp3,
            secureDelete: true,
          }),
        request(app)
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${token1}`)
          .send({
            userId: victim.id,
            email: victim.email,
            username: victim.username,
            password: victimPass,
            otp: validOtp3,
            secureDelete: true,
          }),
      ]);
      const delStatuses = [delRace1.status, delRace2.status].sort((a, b) => a - b);
      expect(delStatuses).toEqual([200, 409]);
      const delWinner = delRace1.status === 200 ? delRace1 : delRace2;
      const delLoser = delRace1.status === 409 ? delRace1 : delRace2;
      expect(delWinner.body.success).toBe(true);
      expect(delLoser.body.inProgress).toBe(true);

      // Verify ALL protected endpoints reject both token1 and token2 immediately with 401
      const sessionsAfter = await request(app)
        .get('/api/auth/sessions')
        .set('Authorization', `Bearer ${token2}`);
      expect(sessionsAfter.status).toBe(401);

      const validateTok1 = await request(app)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${token1}`)
        .send({ userId: victim.id, token: token1 });
      expect(validateTok1.status).toBe(401);
      expect(validateTok1.body.accountDeleted).toBe(true);

      const protectedRoutesChecks = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${token2}`).send({ userId: victim.id, mode: 'ONLINE' }),
        request(app).post('/api/sync/backup').set('Authorization', `Bearer ${token2}`).send({ userId: victim.id, mode: 'ONLINE', contacts: [], transactions: [], walletCash: 0 }),
        request(app).post('/api/users/update-profile').set('Authorization', `Bearer ${token1}`).send({ userId: victim.id, name: 'Hijacked' }),
        request(app).post('/api/sync/wallet-cash').set('Authorization', `Bearer ${token2}`).send({ userId: victim.id, walletCash: 999 }),
        request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${token1}`).send({ userId: victim.id, accounts: [] }),
        request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${token2}`).send({ senderId: victim.id, senderUsername: victim.username, targetUsername: peer.username }),
        request(app).get(`/api/notifications?username=${victim.username}&userId=${victim.id}`).set('Authorization', `Bearer ${token1}`),
      ]);
      for (const r of protectedRoutesChecks) {
        expect(r.status).toBe(401);
        expect(r.body.accountDeleted).toBe(true);
      }

      // Verify snapshot on peer's ledger preserves @username + "الحساب محذوف", archives directly, and strips ALL internal userIds
      const peerAfter = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(peer)}`).send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      expect(peerAfter.status).toBe(200);
      const scrubbedTx = (peerAfter.body.transactions || []).find((t: any) => t.id === peerRichSettledTx.id);
      expect(scrubbedTx).toBeDefined();
      const { deletedPeerUserId: _ignoredDeletedUid, ...scrubbedWithoutIsolationKey } = scrubbedTx;
      const expectedDeletedActorLabel = `@${victim.username} (الحساب محذوف)`;
      expect(JSON.stringify(scrubbedWithoutIsolationKey)).not.toContain(victim.id);
      expect(scrubbedTx.isArchived).toBe(true);
      expect(scrubbedTx.isDeletedPeerSnapshot).toBe(true);
      expect(scrubbedTx.deletedPeerUserId).toBe(victim.id);
      expect(scrubbedTx.deletedPeerUsername).toBe(victim.username);
      expect(scrubbedTx.contactName).toBe(expectedDeletedActorLabel);
      expect(scrubbedTx.senderUserId).toBeUndefined();
      expect(scrubbedTx.confirmedBy).toBe(expectedDeletedActorLabel);
      expect(scrubbedTx.repaymentHistory[0].recipientUserId).toBe('');
      expect(scrubbedTx.repaymentHistory[0].recordedBy).toBe(expectedDeletedActorLabel);
      expect(JSON.stringify(scrubbedTx.repaymentHistory)).not.toContain(victim.id);
      expect(scrubbedTx.amountModificationHistory[0].modifiedBy).toBe(expectedDeletedActorLabel);
      expect(scrubbedTx.amountModificationHistory[0].requestedBy).toBe(expectedDeletedActorLabel);
      expect(scrubbedTx.extensionHistory[0].extendedBy).toBe(expectedDeletedActorLabel);
      expect(scrubbedTx.extensionHistory[0].requestedBy).toBe(expectedDeletedActorLabel);

      const peerNotifs = await request(app).get(`/api/notifications?username=${peer.username}&userId=${peer.id}`).set('Authorization', `Bearer ${tokFor(peer)}`);
      expect(peerNotifs.status).toBe(200);
      const notifsJson = JSON.stringify(peerNotifs.body.notifications || []);
      expect(notifsJson).not.toContain(victim.username);
      expect(notifsJson).not.toContain(victim.id);
      expect(Array.isArray(peerNotifs.body.deletedIds)).toBe(true);
      expect(peerNotifs.body.deletedIds).toContain(leakyNotifId);
      const scrubbedReminderNotif = (peerNotifs.body.notifications || []).find((n: any) => n.type === 'DEBT_REMINDER_RECEIVED');
      expect(scrubbedReminderNotif).toBeDefined();
      expect(scrubbedReminderNotif.message).toContain('حساب محذوف');
      expect(scrubbedReminderNotif.message).not.toContain('@حساب محذوف');
      expect(scrubbedReminderNotif.message).not.toContain(victim.username);
      expect(scrubbedReminderNotif.meta?.counterUsername).toBeUndefined();
      expect(scrubbedReminderNotif.meta?.contactName).toBe('حساب محذوف');
      expect(scrubbedReminderNotif.meta?.isDeletedPeerSnapshot).toBe(true);

      const peerLocalKept = (peerAfter.body.contacts || []).find((c: any) => c.id === peerSameNamedLocal.id);
      expect(peerLocalKept).toBeDefined();
      expect(isLocalContact(peerLocalKept)).toBe(true);

      // Stranger's incoming pending friend request AND its notification MUST be deleted immediately when victim deletes account
      const strangerReqsAfterDel = await request(app)
        .get(`/api/friends/requests?username=${stranger.username}&userId=${stranger.id}`)
        .set('Authorization', `Bearer ${tokFor(stranger)}`);
      expect(strangerReqsAfterDel.status).toBe(200);
      expect((strangerReqsAfterDel.body.incoming || []).some((r: any) => String(r.senderUsername).toLowerCase() === victim.username)).toBe(false);

      const strangerNotifsAfterDel = await request(app)
        .get(`/api/notifications?username=${stranger.username}&userId=${stranger.id}`)
        .set('Authorization', `Bearer ${tokFor(stranger)}`);
      expect(strangerNotifsAfterDel.status).toBe(200);
      expect((strangerNotifsAfterDel.body.notifications || []).some((n: any) => n.id === pendingFreqNotifId || n.type === 'FRIEND_REQUEST_RECEIVED')).toBe(false);
      expect(strangerNotifsAfterDel.body.deletedIds || []).toContain(pendingFreqNotifId);

      // Friend with 0 transactions (friendNoTx): removed as friend immediately AND shows nothing in Archive (0 transactions)
      const noTxPeerAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(friendNoTx)}`)
        .send({ userId: friendNoTx.id, accountId: friendNoTx.id, username: friendNoTx.username, mode: 'ONLINE' });
      expect(noTxPeerAfter.status).toBe(200);
      expect((noTxPeerAfter.body.contacts || []).some((c: any) => String(c.username || '').toLowerCase() === victim.username)).toBe(false);
      expect((noTxPeerAfter.body.transactions || []).some((t: any) => t.isDeletedPeerSnapshot || String(t.deletedPeerUsername || '').toLowerCase() === victim.username)).toBe(false);

      // Client mergeServerNotifications must immediately drop the pre-cached leaky notification using deletedIds
      notificationService.clearAccountNotifications(peer.id);
      notificationService.addNotification(
        {
          id: leakyNotifId,
          type: 'FRIEND_REQUEST_ACCEPTED',
          title: `وافق @${victim.username}`,
          message: `وافق @${victim.username} على طلبك`,
          meta: { contactName: `@${victim.username}`, counterUsername: victim.username },
        },
        peer.id
      );
      notificationService.mergeServerNotifications(peerNotifs.body.notifications, peer.id, peerNotifs.body.deletedIds);
      const mergedPeerClientNotifs = notificationService.getNotifications(peer.id);
      expect(mergedPeerClientNotifs.some((n) => n.id === leakyNotifId)).toBe(false);
      expect(JSON.stringify(mergedPeerClientNotifs)).not.toContain(victim.username);

      // English mode NotificationCenterModal must translate 'حساب محذوف' cleanly on cancel and deadline notifications
      localStorage.setItem('fairshare_archive_view_tab_v1', 'FRIENDS');
      const enNotifHtml = renderToStaticMarkup(
        React.createElement(NotificationCenterModal, {
          isOpen: true,
          onClose: () => {},
          lang: 'en',
          accountId: peer.id,
          notifications: [
            {
              id: 'en_cancel_del',
              type: 'TRANSACTION_REJECTED',
              title: '✕ تم إلغاء المعاملة',
              message: 'تم إلغاء المعاملة المالية مع حساب محذوف.',
              createdAt: new Date().toISOString(),
              read: false,
              meta: { contactName: 'حساب محذوف', isDeletedPeerSnapshot: true },
            },
            {
              id: 'en_deadline_del',
              type: 'DEBT_EXPIRED',
              title: 'تنبيه موعد سداد',
              message: 'حان موعد سداد الدين 50 USD مع حساب محذوف',
              createdAt: new Date().toISOString(),
              read: false,
              meta: { contactName: 'حساب محذوف', amount: 50, currency: 'USD', deadlineStage: 'EXPIRED', isDeletedPeerSnapshot: true },
            },
          ],
          onRefreshNotifications: () => {},
        })
      );
      expect(enNotifHtml).toContain('Deleted Account');
      expect(enNotifHtml).not.toContain('حساب محذوف');
      expect(enNotifHtml).not.toContain('@Deleted Account');

      // ArchiveView must retain archived Former-Friend transactions even after mutual unfriend deletes the Contact card
      const archiveFormerHtml = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [],
          transactions: [
            {
              id: `tx_arch_former_${ts}`,
              contactName: '@ex_bestie',
              formerFriendUsername: 'ex_bestie',
              senderUsername: 'peer',
              targetUsername: 'ex_bestie',
              signedAmount: -120,
              originalAmount: 120,
              originalCurrency: 'USD',
              category: 'Other',
              note: 'Settled archived loan before unfriend',
              date: new Date().toISOString(),
              settled: true,
              isArchived: true,
              isFormerFriendTx: true,
              isImmutable: true,
              status: 'CONFIRMED',
              mode: 'ONLINE',
            } as Transaction,
          ],
          currencyCode: 'USD',
          lang: 'en',
          onRestoreContact: () => {},
        })
      );
      expect(archiveFormerHtml).toContain('@ex_bestie');
      expect(archiveFormerHtml).toContain('Former Friend • Archived &amp; Locked');
    });

    it('5.4 Allows deletion with both outgoing & incoming pending friend requests, purges all requests/notifications, hides 0-tx friend from friends & Archive, and blocks stale card resurrection', async () => {
      const ts = Date.now();
      const targetPass = 'DelBothFr!@#1';
      const { user: delUser, token: delTok } = await registerAndVerifyUser(`del_fr_${ts}`, `del_fr_${ts}@gmail.com`, targetPass, 'Del Fr');
      const { user: outRecip } = await registerAndVerifyUser(`out_rcp_${ts}`, `out_rcp_${ts}@gmail.com`, 'OutRcp!@#1', 'Out Recip');
      const { user: inSender } = await registerAndVerifyUser(`in_snd_${ts}`, `in_snd_${ts}@gmail.com`, 'InSnd!@#1', 'In Sender');
      const { user: zeroTxFriend } = await registerAndVerifyUser(`zero_fr_${ts}`, `zero_fr_${ts}@gmail.com`, 'ZeroFr!@#1', 'Zero Tx Friend');

      // 1) Zero-tx friend (archived card at zeroTxFriend, zero transactions)
      await becomeMutualFriends(delUser, zeroTxFriend);
      const zeroBefore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`)
        .send({ userId: zeroTxFriend.id, accountId: zeroTxFriend.id, username: zeroTxFriend.username, mode: 'ONLINE' });
      const delCardAtZero = (zeroBefore.body.contacts || []).find((c: any) => String(c.username || '').toLowerCase() === delUser.username);
      expect(delCardAtZero).toBeDefined();

      // Archive delUser's card at zeroTxFriend (still 0 transactions)
      await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`)
        .send({
          userId: zeroTxFriend.id,
          accountId: zeroTxFriend.id,
          username: zeroTxFriend.username,
          mode: 'ONLINE',
          contacts: [{ ...delCardAtZero, isArchived: true, archivedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }],
          transactions: [],
        });

      // 2) Outgoing pending request: delUser -> outRecip
      const sendOutRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${delTok}`).send({
        senderUsername: delUser.username,
        senderId: delUser.id,
        senderName: delUser.name,
        targetUsername: outRecip.username,
      });
      expect(sendOutRes.status).toBe(200);
      const outReqsBefore = await request(app).get(`/api/friends/requests?username=${outRecip.username}&userId=${outRecip.id}`).set('Authorization', `Bearer ${tokFor(outRecip)}`);
      const outReqObj = (outReqsBefore.body.incoming || []).find((r: any) => String(r.senderUsername).toLowerCase() === delUser.username);
      expect(outReqObj).toBeDefined();
      pushServerNotification(outRecip.username, {
        id: `req_${outReqObj.id}`,
        type: 'FRIEND_REQUEST_RECEIVED',
        title: 'قام أحد بطلب صداقتك',
        message: `قام @${delUser.username} بطلب صداقتك`,
        meta: { counterUsername: delUser.username },
      });

      // 3) Incoming pending request: inSender -> delUser
      const sendInRes = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokFor(inSender)}`).send({
        senderUsername: inSender.username,
        senderId: inSender.id,
        senderName: inSender.name,
        targetUsername: delUser.username,
      });
      expect(sendInRes.status).toBe(200);

      // Preflight MUST pass with zero blockers despite both outgoing & incoming pending friend requests
      const pf = await request(app)
        .post('/api/auth/delete-account/preflight')
        .set('Authorization', `Bearer ${delTok}`)
        .send({ userId: delUser.id, email: delUser.email, username: delUser.username });
      expect(pf.status).toBe(200);
      expect(pf.body.canDelete).toBe(true);
      expect(pf.body.blockerSummary.pendingFriendRequests).toBe(0);

      // Execute account deletion with OTP
      const otpRes = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${delTok}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: delUser.id, password: targetPass });
      expect(otpRes.status).toBe(200);
      const delRes = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${delTok}`)
        .send({ userId: delUser.id, email: delUser.email, username: delUser.username, password: targetPass, otp: otpRes.body.code, secureDelete: true });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      // Both outgoing (at outRecip) & incoming (at inSender) pending friend requests & notifications are immediately purged
      const [outReqsAfter, outNotifsAfter, inReqsAfter] = await Promise.all([
        request(app).get(`/api/friends/requests?username=${outRecip.username}&userId=${outRecip.id}`).set('Authorization', `Bearer ${tokFor(outRecip)}`),
        request(app).get(`/api/notifications?username=${outRecip.username}&userId=${outRecip.id}`).set('Authorization', `Bearer ${tokFor(outRecip)}`),
        request(app).get(`/api/friends/requests?username=${inSender.username}&userId=${inSender.id}`).set('Authorization', `Bearer ${tokFor(inSender)}`),
      ]);
      expect((outReqsAfter.body.incoming || []).length).toBe(0);
      expect((outNotifsAfter.body.notifications || []).some((n: any) => n.type === 'FRIEND_REQUEST_RECEIVED')).toBe(false);
      expect(outNotifsAfter.body.deletedIds || []).toContain(`req_${outReqObj.id}`);
      expect((inReqsAfter.body.outgoing || []).some((r: any) => String(r.targetUsername || '').toLowerCase() === delUser.username)).toBe(false);

      // zeroTxFriend: friend list empty, Archive empty, and stale /api/sync/backup cannot resurrect delUser's card
      const zeroAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`)
        .send({ userId: zeroTxFriend.id, accountId: zeroTxFriend.id, username: zeroTxFriend.username, mode: 'ONLINE' });
      expect(zeroAfter.body.contacts || []).toEqual([]);
      expect(zeroAfter.body.transactions || []).toEqual([]);

      const zeroFriendReqsAfter = await request(app)
        .get(`/api/friends/requests?username=${zeroTxFriend.username}&userId=${zeroTxFriend.id}`)
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`);
      expect(zeroFriendReqsAfter.body.friends || []).toEqual([]);

      // Stale client backup attempting to push old delCardAtZero MUST be rejected/filtered out
      const stalePushRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`)
        .send({
          userId: zeroTxFriend.id,
          accountId: zeroTxFriend.id,
          username: zeroTxFriend.username,
          mode: 'ONLINE',
          contacts: [delCardAtZero],
          transactions: [],
        });
      expect(stalePushRes.status).toBe(200);
      const zeroAfterStalePush = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(zeroTxFriend)}`)
        .send({ userId: zeroTxFriend.id, accountId: zeroTxFriend.id, username: zeroTxFriend.username, mode: 'ONLINE' });
      expect(zeroAfterStalePush.body.contacts || []).toEqual([]);

      // Client mergeServerAndLocalContacts drops cached friend card when serverContacts is [] with hasServerData: true, keeping local-only contacts
      const localOnlyPeer: Contact = {
        id: generateRandomLocalContactId([]),
        name: 'Local Only Buddy',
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
      const mergedEmptyServer = mergeServerAndLocalContacts({
        serverContacts: [],
        localContacts: [delCardAtZero, localOnlyPeer],
        deletedKeys: [],
        unfriendedPeers: [],
        archivedKeys: [],
        hasServerData: true,
      });
      expect(mergedEmptyServer.contacts).toHaveLength(1);
      expect(mergedEmptyServer.contacts[0].id).toBe(localOnlyPeer.id);

      // ArchiveView count & HTML confirm zero entries for zeroTxFriend
      expect(
        computeArchivePersonsCount(
          zeroAfterStalePush.body.contacts || [],
          zeroAfterStalePush.body.transactions || [],
          zeroTxFriend.username,
          zeroTxFriend.id
        )
      ).toBe(0);
      const zeroArchiveHtml = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [],
          transactions: [],
          currencyCode: 'USD',
          lang: 'ar',
          onRestoreContact: () => {},
        })
      );
      expect(zeroArchiveHtml).not.toContain(delUser.username);
      expect(zeroArchiveHtml).not.toContain('الحساب محذوف');
    });
  });

  // =========================================================================
  // PILLAR 6: New Product Rules — Unfriend Button Visibility, Conditional Restore/Merge,
  //           Deleted Snapshots in Archive, UUIDv4 Account/Tx IDs & Isolated Single-Account Switch
  // =========================================================================
  describe('6. Unfriend Visibility, Archive Conditional Restore & Merge, Deleted Snapshot Isolation & Single-Account Older Switch', () => {
    it('6.1 ContactCardList hides Unfriend button when unsettled and shows Unfriend next to Archive only when settled (0.00)', () => {
      const friendCard: Contact = {
        id: generateRandomFriendContactId(),
        userId: 'usr-friend-vis-1',
        name: '@settled_friend',
        username: 'settled_friend',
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
      const unsettledTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactId: friendCard.id,
        contactName: '@settled_friend',
        senderUsername: 'owner_u',
        targetUsername: 'settled_friend',
        signedAmount: -50,
        originalAmount: 50,
        remainingAmount: 50,
        originalCurrency: 'USD',
        category: 'General',
        isDirectDebt: false,
        settled: false,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: new Date().toISOString(),
      };
      const settledTx: Transaction = {
        ...unsettledTx,
        id: generateRandomTransactionId('tx'),
        remainingAmount: 0,
        settled: true,
        settledAt: new Date().toISOString(),
      };

      localStorage.setItem('fairshare_contacts_view_category_v1', 'FRIENDS');

      const unsettledHtml = renderToStaticMarkup(
        React.createElement(ContactCardList, {
          contacts: [friendCard],
          transactions: [unsettledTx],
          currencyCode: 'USD',
          lang: 'ar',
          onQuickSettle: () => {},
          onShareWhatsApp: () => {},
          onOpenQuickInputForContact: () => {},
          onUpdateContact: () => {},
          onArchiveContact: () => {},
          onUnfriendPeer: () => {},
          currentUsername: 'owner_u',
          currentUserId: 'usr-owner-vis-1',
          viewCategory: 'FRIENDS',
          initialExpandedContactId: friendCard.id,
        })
      );
      expect(unsettledHtml).toContain('@settled_friend');
      expect(unsettledHtml).toContain('تصفية الحساب');
      expect(unsettledHtml).not.toContain('إلغاء الصداقة');
      expect(unsettledHtml).not.toContain('نقل الحساب المسوى إلى غرفة الأرشيف');

      const settledHtml = renderToStaticMarkup(
        React.createElement(ContactCardList, {
          contacts: [friendCard],
          transactions: [settledTx],
          currencyCode: 'USD',
          lang: 'ar',
          onQuickSettle: () => {},
          onShareWhatsApp: () => {},
          onOpenQuickInputForContact: () => {},
          onUpdateContact: () => {},
          onArchiveContact: () => {},
          onUnfriendPeer: () => {},
          currentUsername: 'owner_u',
          currentUserId: 'usr-owner-vis-1',
          viewCategory: 'FRIENDS',
          initialExpandedContactId: friendCard.id,
        })
      );
      expect(settledHtml).toContain('@settled_friend');
      expect(settledHtml).toContain('إلغاء الصداقة');
      expect(settledHtml).toContain('نقل الحساب المسوى إلى غرفة الأرشيف');
    });

    it('6.2 ArchiveView shows Restore ONLY for exact re-friended peer userId (never for recycled username or deleted account) and separates deleted snapshots per deletedPeerUserId', () => {
      localStorage.setItem('fairshare_archive_view_tab_v1', 'FRIENDS');
      const oldFriendUid = 'usr-00000000-0000-4000-8000-000000000001';
      const newRecycledUid = 'usr-00000000-0000-4000-8000-000000000002';
      const deletedUid1 = 'usr-00000000-0000-4000-8000-000000000003';
      const deletedUid2 = 'usr-00000000-0000-4000-8000-000000000004';

      const formerTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@sami',
        formerFriendUsername: 'sami',
        formerFriendPeerUserId: oldFriendUid,
        senderUsername: 'me_u',
        targetUsername: 'sami',
        signedAmount: -40,
        originalAmount: 40,
        remainingAmount: 0,
        originalCurrency: 'USD',
        category: 'General',
        settled: true,
        isArchived: true,
        archivedAt: '2026-10-01T10:00:00Z',
        isFormerFriendTx: true,
        isImmutable: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: '2026-09-20T10:00:00Z',
      };

      const deletedTx1: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@ghost_user (الحساب محذوف)',
        deletedPeerUsername: 'ghost_user',
        deletedPeerUserId: deletedUid1,
        deletedPeerDisplayLabel: 'الحساب محذوف',
        senderUsername: 'me_u',
        targetUsername: '',
        signedAmount: 90,
        originalAmount: 90,
        remainingAmount: 0,
        originalCurrency: 'USD',
        category: 'General',
        settled: true,
        isArchived: true,
        archivedAt: '2026-10-05T10:00:00Z',
        isDeletedPeerSnapshot: true,
        isImmutable: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: '2026-09-25T10:00:00Z',
      };

      const deletedTx2: Transaction = {
        ...deletedTx1,
        id: generateRandomTransactionId('tx'),
        deletedPeerUserId: deletedUid2, // Same recycled username deleted a second time under different userId
        originalAmount: 15,
        signedAmount: -15,
        date: '2026-10-10T10:00:00Z',
      };

      // Case A: Someone registered the SAME username 'sami' with a DIFFERENT userId -> Restore button MUST stay hidden!
      const recycledActiveFriend: Contact = {
        id: generateRandomFriendContactId(),
        userId: newRecycledUid,
        name: '@sami',
        username: 'sami',
        isFriend: true,
        isOnline: true,
        isOnlineVerified: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const htmlRecycled = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [],
          activeFriends: [recycledActiveFriend],
          transactions: [formerTx, deletedTx1, deletedTx2],
          currencyCode: 'USD',
          lang: 'ar',
          onRestoreContact: () => {},
          onRestoreFormerFriend: () => {},
        })
      );
      expect(htmlRecycled).toContain('@sami');
      expect(htmlRecycled).toContain('@ghost_user');
      expect(htmlRecycled).toContain('الحساب محذوف • مؤرشف ومقفل');
      expect(htmlRecycled).not.toContain('استعادة الصديق');
      expect(htmlRecycled).not.toContain('استعادة ودمج السجل التاريخي مع نفس الصديق');

      // Case B: Exact same former peer (oldFriendUid) became friend again -> Restore button appears ONLY for former friend, NEVER for deleted snapshots!
      // Also verify expanding a former-friend group + clicking a transaction renders full details & chronological modifications log
      const enrichedFormerTx: Transaction = {
        ...formerTx,
        note: 'Detailed archived loan memo',
        dueDate: '2026-09-28T10:00:00Z',
        settledAt: '2026-09-29T12:00:00Z',
        repaymentHistory: [
          {
            repaymentId: generateRandomTransactionId('tx'),
            amount: 40,
            debtCurrency: 'USD',
            date: '2026-09-29T12:00:00Z',
            payerUsername: 'sami',
            note: 'Full bank repayment',
          },
        ],
        amountModificationHistory: [
          {
            previousAmount: 30,
            newAmount: 40,
            deltaAmount: 10,
            currency: 'USD',
            modifiedAt: '2026-09-22T09:00:00Z',
            modifiedBy: 'me_u',
            reason: 'Added parking share',
            status: 'ACCEPTED',
          },
        ],
        extensionHistory: [
          {
            previousDueDate: '2026-09-25T10:00:00Z',
            newDueDate: '2026-09-28T10:00:00Z',
            extendedAt: '2026-09-24T11:00:00Z',
            extendedBy: 'sami',
            reason: '3 extra days',
            status: 'ACCEPTED',
          },
        ],
      };
      const sameReFriendedContact: Contact = {
        ...recycledActiveFriend,
        userId: oldFriendUid,
      };
      const htmlSameRefriended = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [],
          activeFriends: [sameReFriendedContact],
          transactions: [enrichedFormerTx, deletedTx1],
          currencyCode: 'USD',
          lang: 'ar',
          onRestoreContact: () => {},
          onRestoreFormerFriend: () => {},
          initialExpandedGroupKey: `archive_former_friend_${oldFriendUid.toLowerCase()}`,
          initialExpandedTxId: enrichedFormerTx.id,
        })
      );
      expect(htmlSameRefriended).toContain('استعادة ودمج السجل التاريخي مع نفس الصديق');
      expect(htmlSameRefriended).toContain('<span>استعادة</span>');
      expect(htmlSameRefriended).toContain('Detailed archived loan memo');
      expect(htmlSameRefriended).toContain('سجل التعديلات وتمديد المهلة والدفع');
      expect(htmlSameRefriended).toContain('Added parking share');
      expect(htmlSameRefriended).toContain('3 extra days');
      expect(htmlSameRefriended).toContain('Full bank repayment');
    });

    it('6.3 Former-friend shield blocks manual restore if userId does not match an accepted friend, and allows restore when exact userId matches', async () => {
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`sh_a_${ts}`, `sh_a_${ts}@gmail.com`, 'Pass123!@#', 'Shield A');
      const { user: uB } = await registerAndVerifyUser(`sh_b_${ts}`, `sh_b_${ts}@gmail.com`, 'Pass123!@#', 'Shield B');
      const { user: uC } = await registerAndVerifyUser(`sh_c_${ts}`, `sh_c_${ts}@gmail.com`, 'Pass123!@#', 'Shield C');

      await becomeMutualFriends(uA, uB);
      await seedTestWallet(uA, 500);
      const restoreA0 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const cardB = (restoreA0.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);

      const dueFuture = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const txId = generateRandomTransactionId('tx');
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        senderUserId: uA.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: txId,
          contactId: cardB.id,
          contactName: `@${uB.username}`,
          senderUsername: uA.username,
          senderUserId: uA.id,
          targetUsername: uB.username,
          targetUserId: uB.id,
          originalAmount: 30,
          signedAmount: -30,
          originalCurrency: 'USD',
          remainingAmount: 30,
          category: 'General',
          dueDate: dueFuture,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
          date: new Date().toISOString(),
        },
      });
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        debtTransactionId: txId,
        actorUsername: uA.username,
        payerUsername: uB.username,
        recipientUsername: uA.username,
        paymentAmount: 30,
        currency: 'USD',
        paymentCurrency: 'USD',
      });

      const uf = await request(app)
        .post('/api/friends/remove')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, username: uA.username, friendUsername: uB.username, friendUserId: uB.id });
      expect(uf.status).toBe(200);

      // uA friends uC (different userId) -> shield MUST block unlocking uB's archived former-friend tx even if client tries
      await becomeMutualFriends(uA, uC);
      const restoreAC = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const cardC = (restoreAC.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uC.username);
      const lockedB = (restoreAC.body.transactions || []).find((t: any) => t.id === txId);
      expect(lockedB.isArchived).toBe(true);
      expect(lockedB.isFormerFriendTx).toBe(true);

      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: restoreAC.body.contacts,
        transactions: (restoreAC.body.transactions || []).map((t: any) =>
          t.id === txId
            ? { ...t, isArchived: false, isFormerFriendTx: undefined, formerFriendPeerUserId: undefined, contactId: cardC.id }
            : t
        ),
      });
      const verifyStillLocked = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const lockedAfterAttempt = (verifyStillLocked.body.transactions || []).find((t: any) => t.id === txId);
      expect(lockedAfterAttempt.isArchived).toBe(true);
      expect(lockedAfterAttempt.isFormerFriendTx).toBe(true);
      expect(lockedAfterAttempt.formerFriendPeerUserId).toBe(uB.id);

      // Part 2: When uA re-friends exact same peer uB (matching userId) and explicitly restores onto uB's card, unlock succeeds
      await becomeMutualFriends(uA, uB);
      const restoreAB2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      expect(restoreAB2.status).toBe(200);
      const cardB2 = (restoreAB2.body.contacts || []).find(
        (c: any) => String(c.username).toLowerCase() === uB.username && c.isFriend === true
      );
      expect(cardB2).toBeDefined();
      expect(String(cardB2.userId).toLowerCase()).toBe(uB.id.toLowerCase());

      const unlockBackup = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: restoreAB2.body.contacts,
        transactions: (restoreAB2.body.transactions || []).map((t: any) =>
          t.id === txId
            ? {
                ...t,
                isArchived: false,
                isFormerFriendTx: false,
                formerFriendPeerUserId: undefined,
                contactId: cardB2.id,
              }
            : t
        ),
      });
      expect(unlockBackup.status).toBe(200);

      const verifyUnlocked = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(uA)}`)
        .send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      expect(verifyUnlocked.status).toBe(200);
      const unlockedTx = (verifyUnlocked.body.transactions || []).find((t: any) => t.id === txId);
      expect(unlockedTx).toBeDefined();
      expect(unlockedTx.isArchived).toBe(false);
      expect(unlockedTx.isFormerFriendTx).toBeFalsy();
      expect(unlockedTx.formerFriendPeerUserId).toBeUndefined();
      expect(unlockedTx.contactId).toBe(cardB2.id);
    });

    it('6.4 Generates UUIDv4 IDs for accounts and transactions and isolates single-account deletion (both client switcher older-fallback & server backup independence)', async () => {
      // UUIDv4 checks for generated client IDs
      const accId = generateRandomAccountId('usr');
      const txId = generateRandomTransactionId('tx');
      expect(accId.startsWith('usr-')).toBe(true);
      expect(accId.slice('usr-'.length)).toMatch(UUID_V4_REGEX);
      expect(txId.startsWith('tx-')).toBe(true);
      expect(txId.slice('tx-'.length)).toMatch(UUID_V4_REGEX);

      // Client storageService.deleteAccount: deleting active index 2 switches to index 1 (immediately older),
      // deleting non-active index 0 preserves current active account, deleting index 0 switches to earliest remaining.
      const mkAcc = (idx: number): UserAccount => ({
        id: generateRandomAccountId('usr'),
        name: `Account ${idx}`,
        username: `acc_${idx}`,
        email: `acc_${idx}@gmail.com`,
        mode: 'ONLINE',
        avatarColor: 'from-blue-500 to-indigo-600',
        createdAt: new Date(Date.now() + idx * 1000).toISOString(),
      });
      const a0 = mkAcc(0);
      const a1 = mkAcc(1);
      const a2 = mkAcc(2);
      storageService.saveAccounts([a0, a1, a2]);
      storageService.setActiveAccount(a2.id);

      // Deleting non-active a0 keeps a2 active!
      const afterDelNonActive = storageService.deleteAccount(a0.id);
      expect(afterDelNonActive.id).toBe(a2.id);
      expect(storageService.getActiveAccount().id).toBe(a2.id);

      // Add a third again so order is [a1, a2, a3], active = a2 (middle)
      const a3 = mkAcc(3);
      storageService.saveAccounts([a1, a2, a3]);
      storageService.setActiveAccount(a2.id);

      // Deleting active middle account a2 switches to immediately older a1 (NOT newer a3)!
      const afterDelMiddle = storageService.deleteAccount(a2.id);
      expect(afterDelMiddle.id).toBe(a1.id);
      expect(storageService.getActiveAccount().id).toBe(a1.id);

      // Server single-account deletion: deleting user A does NOT delete or corrupt independent account B even if listed in browser switcher
      const ts = Date.now();
      const { user: srvA } = await registerAndVerifyUser(`iso_a_${ts}`, `iso_a_${ts}@gmail.com`, 'Pass123!@#', 'Iso A');
      const { user: srvB } = await registerAndVerifyUser(`iso_b_${ts}`, `iso_b_${ts}@gmail.com`, 'Pass123!@#', 'Iso B');
      expect(srvA.id.startsWith('usr-')).toBe(true);
      expect(srvA.id.slice('usr-'.length)).toMatch(UUID_V4_REGEX);

      await request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${tokFor(srvA)}`).send({
        userId: srvA.id,
        accounts: [
          { id: srvA.id, username: srvA.username, name: srvA.name, mode: 'ONLINE' },
          { id: srvB.id, username: srvB.username, name: srvB.name, mode: 'ONLINE' },
        ],
      });
      await seedTestWallet(srvB, 555);
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(srvB)}`).send({
        userId: srvB.id,
        accountId: srvB.id,
        username: srvB.username,
        mode: 'ONLINE',
        walletCash: 555,
        contacts: [],
        transactions: [],
      });

      const otpA = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tokFor(srvA)}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: srvA.id, password: 'Pass123!@#' });
      expect(otpA.status).toBe(200);

      const delSrvA = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tokFor(srvA)}`)
        .send({
          userId: srvA.id,
          email: srvA.email,
          username: srvA.username,
          password: 'Pass123!@#',
          otp: otpA.body.code,
          secureDelete: true,
        });
      expect(delSrvA.status).toBe(200);

      // srvB must still be able to log in and keep all its wallet data untouched!
      const loginSrvB = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: srvB.username, password: 'Pass123!@#' });
      expect(loginSrvB.status).toBe(200);
      const restoreSrvB = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(srvB)}`)
        .send({ userId: srvB.id, accountId: srvB.id, username: srvB.username, mode: 'ONLINE' });
      expect(restoreSrvB.status).toBe(200);
      expect(restoreSrvB.body.walletCash).toBe(555);
    });

    it('6.5 Merges old former-friend & new txs into ONE archived card for same userId while isolating former, deleted & newly registered peers sharing the same @username', async () => {
      localStorage.setItem('fairshare_archive_view_tab_v1', 'FRIENDS');

      const deletedSamiUid = 'usr-00000000-0000-4000-8000-000000000101';
      const formerOtherSamiUid = 'usr-00000000-0000-4000-8000-000000000102';
      const activeSameSamiUid = 'usr-00000000-0000-4000-8000-000000000103';

      const archivedActiveSamiCard: Contact = {
        id: generateRandomFriendContactId(),
        userId: activeSameSamiUid,
        name: '@sami',
        username: 'sami',
        isFriend: true,
        isOnline: true,
        isOnlineVerified: true,
        isOnlineLocal: false,
        isArchived: true,
        archivedAt: '2026-11-10T10:00:00Z',
        mode: 'ONLINE',
        createdAt: '2026-11-01T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const oldFormerTxForSameSami: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@sami',
        formerFriendUsername: 'sami',
        formerFriendPeerUserId: activeSameSamiUid,
        senderUsername: 'me_u',
        targetUsername: 'sami',
        signedAmount: -25,
        originalAmount: 25,
        remainingAmount: 0,
        originalCurrency: 'USD',
        category: 'General',
        settled: true,
        isArchived: true,
        archivedAt: '2026-10-01T10:00:00Z',
        isFormerFriendTx: true,
        isImmutable: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: '2026-09-15T10:00:00Z',
        note: 'OLD_SAME_SAMI_TX',
      };

      const newTxForSameSami: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactId: archivedActiveSamiCard.id,
        contactName: '@sami',
        senderUsername: 'me_u',
        senderUserId: 'usr-me-001',
        targetUsername: 'sami',
        targetUserId: activeSameSamiUid,
        signedAmount: -75,
        originalAmount: 75,
        remainingAmount: 0,
        originalCurrency: 'USD',
        category: 'General',
        settled: true,
        isArchived: true,
        archivedAt: '2026-11-10T10:00:00Z',
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: '2026-11-05T10:00:00Z',
        note: 'NEW_SAME_SAMI_TX',
      };

      const formerTxForDifferentUserSameName: Transaction = {
        ...oldFormerTxForSameSami,
        id: generateRandomTransactionId('tx'),
        formerFriendPeerUserId: formerOtherSamiUid,
        note: 'OTHER_FORMER_SAMI_TX',
      };

      const deletedSnapshotSameName: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@sami (الحساب محذوف)',
        deletedPeerUsername: 'sami',
        deletedPeerUserId: deletedSamiUid,
        deletedPeerDisplayLabel: 'الحساب محذوف',
        senderUsername: 'me_u',
        targetUsername: '',
        signedAmount: -120,
        originalAmount: 120,
        remainingAmount: 0,
        originalCurrency: 'USD',
        category: 'General',
        settled: true,
        isArchived: true,
        archivedAt: '2026-08-01T10:00:00Z',
        isDeletedPeerSnapshot: true,
        isImmutable: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: '2026-07-01T10:00:00Z',
        note: 'DELETED_SAMI_TX',
      };

      const htmlAllThree = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [archivedActiveSamiCard],
          transactions: [
            oldFormerTxForSameSami,
            newTxForSameSami,
            formerTxForDifferentUserSameName,
            deletedSnapshotSameName,
          ],
          currencyCode: 'USD',
          lang: 'ar',
          onRestoreContact: () => {},
          onRestoreFormerFriend: () => {},
          initialExpandedGroupKey: archivedActiveSamiCard.id,
        })
      );

      // Merged single archived card has BOTH old + new txs (2 معاملة) and does NOT create a duplicate former-friend card for activeSameSamiUid!
      expect(htmlAllThree).toContain('2 معاملة');
      expect(htmlAllThree).toContain('OLD_SAME_SAMI_TX');
      expect(htmlAllThree).toContain('NEW_SAME_SAMI_TX');
      // Distinct deleted account and distinct former account sharing "@sami" remain isolated in their own cards (3 cards total, not 4!)
      expect(htmlAllThree).toContain('الحساب محذوف • مؤرشف ومقفل');
      expect(htmlAllThree).toContain('صديق سابق • مؤرشف ومقفل');
      expect(htmlAllThree).toContain('>3</span>'); // totalArchivedPersonsCount = 3
      expect(htmlAllThree).toContain('>4</span>'); // totalArchivedTxsCount = 4

      // Backend check: archiving a re-friended card merges same-userId former-friend tx seamlessly while rejecting cross-userId attach
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`mrg_a_${ts}`, `mrg_a_${ts}@gmail.com`, 'Pass123!@#', 'Merge A');
      const { user: uB } = await registerAndVerifyUser(`mrg_b_${ts}`, `mrg_b_${ts}@gmail.com`, 'Pass123!@#', 'Merge B');
      const { user: uC } = await registerAndVerifyUser(`mrg_c_${ts}`, `mrg_c_${ts}@gmail.com`, 'Pass123!@#', 'Merge C');

      await becomeMutualFriends(uA, uB);
      await seedTestWallet(uA, 500);
      const resA0 = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const cardB0 = (resA0.body.contacts || []).find((c: any) => String(c.username).toLowerCase() === uB.username);
      const dueFuture = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const oldTxId = generateRandomTransactionId('tx');
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        senderUserId: uA.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: oldTxId,
          contactId: cardB0.id,
          contactName: `@${uB.username}`,
          senderUsername: uA.username,
          senderUserId: uA.id,
          targetUsername: uB.username,
          targetUserId: uB.id,
          originalAmount: 45,
          signedAmount: -45,
          originalCurrency: 'USD',
          remainingAmount: 45,
          category: 'General',
          dueDate: dueFuture,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          settled: false,
          date: new Date().toISOString(),
        },
      });
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: oldTxId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        debtTransactionId: oldTxId,
        actorUsername: uA.username,
        payerUsername: uB.username,
        recipientUsername: uA.username,
        paymentAmount: 45,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        username: uA.username,
        friendUsername: uB.username,
        friendUserId: uB.id,
      });

      // Re-friend uB AND also friend unrelated uC
      await becomeMutualFriends(uA, uB);
      await becomeMutualFriends(uA, uC);

      const resRefriended = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const newCardB = (resRefriended.body.contacts || []).find((c: any) => c.userId === uB.id);
      const cardC = (resRefriended.body.contacts || []).find((c: any) => c.userId === uC.id);
      const lockedOldTx = (resRefriended.body.transactions || []).find((t: any) => t.id === oldTxId);
      expect(lockedOldTx.isArchived).toBe(true);
      expect(lockedOldTx.isFormerFriendTx).toBe(true);

      // 1) Cross-user merge attempt onto archived cardC MUST be rejected by server shield!
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: (resRefriended.body.contacts || []).map((c: any) =>
          c.id === cardC.id ? { ...c, isArchived: true, archivedAt: new Date().toISOString() } : c
        ),
        transactions: (resRefriended.body.transactions || []).map((t: any) =>
          t.id === oldTxId
            ? { ...t, contactId: cardC.id, isArchived: true, isFormerFriendTx: undefined, formerFriendPeerUserId: undefined }
            : t
        ),
      });
      const verifyShieldCross = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const stillLocked = (verifyShieldCross.body.transactions || []).find((t: any) => t.id === oldTxId);
      expect(stillLocked.isFormerFriendTx).toBe(true);
      expect(stillLocked.formerFriendPeerUserId).toBe(uB.id);

      // 2) Same-userId merge when archiving newCardB MUST succeed & bind cleanly to newCardB.id while keeping isArchived: true!
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        accountId: uA.id,
        username: uA.username,
        mode: 'ONLINE',
        contacts: (verifyShieldCross.body.contacts || []).map((c: any) =>
          c.id === newCardB.id ? { ...c, isArchived: true, archivedAt: new Date().toISOString() } : c
        ),
        transactions: (verifyShieldCross.body.transactions || []).map((t: any) =>
          t.id === oldTxId
            ? { ...t, contactId: newCardB.id, isArchived: true, isFormerFriendTx: undefined, formerFriendUsername: undefined, formerFriendPeerUserId: undefined }
            : t
        ),
      });
      const verifyMergedArchive = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uA)}`).send({ userId: uA.id, accountId: uA.id, username: uA.username, mode: 'ONLINE' });
      const mergedArchiveTx = (verifyMergedArchive.body.transactions || []).find((t: any) => t.id === oldTxId);
      expect(mergedArchiveTx.isArchived).toBe(true);
      expect(mergedArchiveTx.isFormerFriendTx).toBeUndefined();
      expect(mergedArchiveTx.contactId).toBe(newCardB.id);
    });

    it('6.6 Audit Guards: ArchiveView outgoing attribution with currentUserId, computeArchivePersonsCount badge parity, storageService friend-uid isolation & server unfriend cross-userId protection', async () => {
      const myUid = generateRandomAccountId('usr');
      const newSamiUid = generateRandomAccountId('usr');
      const oldFormerSamiUid = generateRandomAccountId('usr');
      const oldDeletedSamiUid = generateRandomAccountId('usr');

      const archivedNewSami: Contact = {
        id: generateRandomFriendContactId(),
        userId: newSamiUid,
        name: '@sami',
        username: 'sami',
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        isArchived: true,
        archivedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      // Outgoing tx sent by myUid to newSamiUid WITHOUT matching contactId (e.g. legacy/re-attached card)
      const outgoingNewSamiTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactId: 'c-online-friend-stale-id',
        contactName: '@sami',
        senderUsername: 'me',
        senderUserId: myUid,
        targetUsername: 'sami',
        targetUserId: newSamiUid,
        signedAmount: -33,
        originalAmount: 33,
        originalCurrency: 'USD',
        category: 'General',
        note: 'OUTGOING_NEW_SAMI_AUDIT_TX',
        date: '2026-04-01T10:00:00.000Z',
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        isArchived: true,
        archivedAt: new Date().toISOString(),
      };

      const formerOtherSamiTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@sami',
        senderUsername: 'me',
        senderUserId: myUid,
        targetUsername: 'sami',
        targetUserId: oldFormerSamiUid,
        signedAmount: 20,
        originalAmount: 20,
        originalCurrency: 'USD',
        category: 'General',
        note: 'FORMER_OLD_SAMI_AUDIT_TX',
        date: '2025-05-01T10:00:00.000Z',
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        isArchived: true,
        isFormerFriendTx: true,
        formerFriendUsername: 'sami',
        formerFriendPeerUserId: oldFormerSamiUid,
        isImmutable: true,
      };

      const deletedSamiTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactName: '@sami (الحساب محذوف)',
        senderUsername: 'me',
        senderUserId: myUid,
        targetUsername: '',
        signedAmount: 15,
        originalAmount: 15,
        originalCurrency: 'USD',
        category: 'General',
        note: 'DELETED_OLD_SAMI_AUDIT_TX',
        date: '2024-06-01T10:00:00.000Z',
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        isArchived: true,
        isDeletedPeerSnapshot: true,
        deletedPeerUserId: oldDeletedSamiUid,
        deletedPeerUsername: 'sami',
        isImmutable: true,
      };

      // Badge count helper MUST equal 3 (archived card + 1 deleted-peer group + 1 orphan former-friend group)
      const badgeCount = computeArchivePersonsCount(
        [archivedNewSami],
        [outgoingNewSamiTx, formerOtherSamiTx, deletedSamiTx],
        'me',
        myUid
      );
      expect(badgeCount).toBe(3);

      const archiveHtml = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [archivedNewSami],
          activeFriends: [],
          transactions: [outgoingNewSamiTx, formerOtherSamiTx, deletedSamiTx],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: 'me',
          currentUserId: myUid,
          onRestoreContact: () => {},
          onRestoreFormerFriend: () => {},
          initialExpandedGroupKey: archivedNewSami.id,
        })
      );

      // Outgoing tx for newSamiUid IS rendered inside archivedNewSami card despite senderUserId === myUid!
      expect(archiveHtml).toContain('OUTGOING_NEW_SAMI_AUDIT_TX');
      expect(archiveHtml).toContain('1 معاملة');
      expect(archiveHtml).toContain('>3</span>'); // totalArchivedPersonsCount parity with badgeCount

      // storageService friend-uid archive tracking MUST NOT auto-archive a DIFFERENT userId sharing username "@sami"
      const testAccId = generateRandomAccountId('acc');
      storageService.trackArchivedContactKey(`friend-uid:${oldFormerSamiUid}`, testAccId);
      const brandNewSamiCard: Contact = {
        id: generateRandomFriendContactId(),
        userId: newSamiUid,
        name: '@sami',
        username: 'sami',
        isOnline: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      storageService.saveContacts([brandNewSamiCard], testAccId, 'ONLINE');
      const reloadedContacts = storageService.getContacts(testAccId, 'ONLINE');
      const savedNewSami = reloadedContacts.find((c) => c.id === brandNewSamiCard.id);
      expect(savedNewSami).toBeDefined();
      expect(Boolean(savedNewSami?.isArchived)).toBe(false);

      // Server-side unfriend protection: unfriending a new user sharing the same handle MUST NEVER mutate old former/deleted txs with different userIds
      const ts = Date.now();
      const sharedHandle = `sami_rec_${ts}`;
      const { user: uHost } = await registerAndVerifyUser(`host_uf_${ts}`, `host_uf_${ts}@gmail.com`, 'Pass123!@#', 'Host Audit');
      const { user: uSami1 } = await registerAndVerifyUser(sharedHandle, `sami1_${ts}@gmail.com`, 'Pass123!@#', 'Sami One');

      await becomeMutualFriends(uHost, uSami1);
      await seedTestWallet(uHost, 500);
      const txSami1Id = generateRandomTransactionId('tx');
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uHost)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uHost.id,
        senderUsername: uHost.username,
        targetUsername: sharedHandle,
        transaction: {
          id: txSami1Id,
          contactName: `@${sharedHandle}`,
          senderUsername: uHost.username,
          targetUsername: sharedHandle,
          originalAmount: 10,
          signedAmount: -10,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          date: new Date().toISOString(),
        },
      });
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uSami1)}`).send({
        transactionId: txSami1Id,
        senderUsername: uHost.username,
        responderUsername: sharedHandle,
        actionType: 'ACCEPT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uHost)}`).send({
        debtTransactionId: txSami1Id,
        actorUsername: uHost.username,
        payerUsername: sharedHandle,
        recipientUsername: uHost.username,
        paymentAmount: 10,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${tokFor(uHost)}`).send({
        userId: uHost.id,
        username: uHost.username,
        friendUsername: sharedHandle,
        friendUserId: uSami1.id,
      });

      // Delete uSami1, freeing username for uSami2 — verify BOTH:
      // 1) Deleted snapshot txSami1Id stays isDeletedPeerSnapshot (deletedPeerUserId === uSami1.id)
      // 2) An explicit legacy former-friend tx referencing another userId keeps its original formerFriendPeerUserId
      const preDelHost = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uHost)}`).send({ userId: uHost.id, accountId: uHost.id, username: uHost.username, mode: 'ONLINE' });
      const lockedFormerTxS1 = (preDelHost.body.transactions || []).find((t: any) => t.id === txSami1Id);
      expect(lockedFormerTxS1.isFormerFriendTx).toBe(true);
      expect(lockedFormerTxS1.formerFriendPeerUserId).toBe(uSami1.id);

      // Delete uSami1 securely -> txSami1Id becomes isDeletedPeerSnapshot; then register uSami2 with SAME sharedHandle
      const otpRes = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tokFor(uSami1)}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: uSami1.id, email: uSami1.email, username: uSami1.username, password: 'Pass123!@#' });
      expect(otpRes.status).toBe(200);
      const delS1Res = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tokFor(uSami1)}`)
        .send({
          userId: uSami1.id,
          email: uSami1.email,
          username: uSami1.username,
          password: 'Pass123!@#',
          otp: otpRes.body.code || otpRes.body.otp,
          secureDelete: true,
        });
      expect(delS1Res.status).toBe(200);

      const { user: uSami2 } = await registerAndVerifyUser(sharedHandle, `sami2_${ts}@gmail.com`, 'Pass123!@#', 'Sami Two');
      await becomeMutualFriends(uHost, uSami2);

      // Seed an existing unrelated historical formerFriendTx that happened to use targetUsername=sharedHandle with a distinct formerFriendPeerUserId
      const unrelatedFormerId = generateRandomTransactionId('tx');
      const otherPeerId = generateRandomAccountId('usr');
      await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uHost)}`).send({ userId: uHost.id, accountId: uHost.id, username: uHost.username, mode: 'ONLINE' });
      const hostLedgersMap = getLedgers();
      const hostLedgerKey = Object.keys(hostLedgersMap).find(
        (k) => k === `${uHost.id}_${uHost.id}_ONLINE` || (hostLedgersMap[k]?.userId === uHost.id && k.endsWith('_ONLINE'))
      );
      expect(hostLedgerKey).toBeDefined();
      hostLedgersMap[hostLedgerKey!].transactions.push({
        id: unrelatedFormerId,
        contactName: `@${sharedHandle}`,
        senderUsername: uHost.username,
        senderUserId: uHost.id,
        targetUsername: sharedHandle,
        targetUserId: otherPeerId,
        originalAmount: 18,
        signedAmount: -18,
        originalCurrency: 'USD',
        remainingAmount: 0,
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        date: new Date().toISOString(),
        isArchived: true,
        isFormerFriendTx: true,
        formerFriendUsername: sharedHandle,
        formerFriendPeerUserId: otherPeerId,
        isImmutable: true,
      });

      const unfS2 = await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${tokFor(uHost)}`).send({
        userId: uHost.id,
        username: uHost.username,
        friendUsername: sharedHandle,
        friendUserId: uSami2.id,
      });
      expect(unfS2.status).toBe(200);

      const afterS2Unf = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uHost)}`).send({ userId: uHost.id, accountId: uHost.id, username: uHost.username, mode: 'ONLINE' });
      const snapS1 = (afterS2Unf.body.transactions || []).find((t: any) => t.id === txSami1Id);
      const preservedOther = (afterS2Unf.body.transactions || []).find((t: any) => t.id === unrelatedFormerId);
      expect(snapS1.isDeletedPeerSnapshot).toBe(true);
      expect(snapS1.deletedPeerUserId).toBe(uSami1.id);
      expect(snapS1.isFormerFriendTx).toBeUndefined();
      expect(preservedOther.isFormerFriendTx).toBe(true);
      expect(preservedOther.formerFriendPeerUserId).toBe(otherPeerId);
    });

    it('6.7 Audit Regression: Unfriend -> Re-friend same userId (without clicking Restore) -> new tx -> Archive -> Server backup/restore keeps single merged card & zero duplicates', async () => {
      const ts = Date.now();
      const { user: host } = await registerAndVerifyUser(`merge_host_${ts}`, `mhost_${ts}@gmail.com`, 'Pass123!@#', 'Merge Host');
      const { user: peer } = await registerAndVerifyUser(`merge_peer_${ts}`, `mpeer_${ts}@gmail.com`, 'Pass123!@#', 'Merge Peer');

      await becomeMutualFriends(host, peer);

      // 1. Add old settled transaction & unfriend via real endpoints
      await seedTestWallet(host, 500);
      await seedTestWallet(peer, 500);
      const oldTxId = generateRandomTransactionId('tx');
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(host)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: host.id,
        senderUsername: host.username,
        targetUsername: peer.username,
        transaction: {
          id: oldTxId,
          contactName: `@${peer.username}`,
          senderUsername: host.username,
          targetUsername: peer.username,
          originalAmount: 40,
          signedAmount: -40,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'OLD_BEFORE_UNFRIEND_TX',
          date: '2025-01-10T10:00:00.000Z',
        },
      });
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        transactionId: oldTxId,
        senderUsername: host.username,
        responderUsername: peer.username,
        actionType: 'ACCEPT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(host)}`).send({
        debtTransactionId: oldTxId,
        actorUsername: host.username,
        payerUsername: peer.username,
        recipientUsername: host.username,
        paymentAmount: 40,
        currency: 'USD',
        paymentCurrency: 'USD',
      });

      const unfRes = await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${tokFor(host)}`).send({
        userId: host.id,
        username: host.username,
        friendUsername: peer.username,
        friendUserId: peer.id,
      });
      expect(unfRes.status).toBe(200);

      // 2. Re-friend exact same userId (without clicking Restore on oldTxId)
      await becomeMutualFriends(host, peer);

      // 3. Record NEW settled tx on active card, then archive active friend card (merging old former-friend tx)
      const newTxId = generateRandomTransactionId('tx');
      await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(peer)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: peer.id,
        senderUsername: peer.username,
        targetUsername: host.username,
        transaction: {
          id: newTxId,
          contactName: `@${host.username}`,
          senderUsername: peer.username,
          targetUsername: host.username,
          originalAmount: 15,
          signedAmount: -15,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'NEW_AFTER_REFRIEND_TX',
          date: '2025-05-12T12:00:00.000Z',
        },
      });
      await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(host)}`).send({
        transactionId: newTxId,
        senderUsername: peer.username,
        responderUsername: host.username,
        actionType: 'ACCEPT',
      });
      await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        debtTransactionId: newTxId,
        actorUsername: peer.username,
        payerUsername: host.username,
        recipientUsername: peer.username,
        paymentAmount: 15,
        currency: 'USD',
        paymentCurrency: 'USD',
      });

      // Fetch active card created on re-friend + verify oldTxId is still former-friend
      const afterRefriend = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(host)}`).send({
        userId: host.id,
        accountId: host.id,
        username: host.username,
        mode: 'ONLINE',
      });
      const activeFriendCard = (afterRefriend.body.contacts || []).find(
        (c: any) => isFriendContact(c) && String(c.userId || '').toLowerCase() === peer.id.toLowerCase()
      );
      const oldTxServer = (afterRefriend.body.transactions || []).find((t: any) => t.id === oldTxId || t.originalTxId === oldTxId);
      const newTxServer = (afterRefriend.body.transactions || []).find((t: any) => t.id === newTxId || t.originalTxId === newTxId);
      expect(activeFriendCard).toBeDefined();
      expect(oldTxServer.isFormerFriendTx).toBe(true);
      expect(oldTxServer.isArchived).toBe(true);
      expect(newTxServer).toBeDefined();
      expect(newTxServer.settled).toBe(true);

      const nowIso = new Date().toISOString();
      const archivedCard = { ...activeFriendCard, isArchived: true, archivedAt: nowIso };
      const mergedOldTx = {
        ...oldTxServer,
        isArchived: true,
        archivedAt: oldTxServer.archivedAt || nowIso,
        contactId: activeFriendCard.id,
        updatedAt: nowIso,
      };
      delete mergedOldTx.isFormerFriendTx;
      delete mergedOldTx.formerFriendUsername;
      delete mergedOldTx.formerFriendPeerUserId;

      const archivedNewTx = {
        ...newTxServer,
        contactId: activeFriendCard.id,
        isArchived: true,
        archivedAt: nowIso,
        updatedAt: nowIso,
      };

      const backupArchived = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(host)}`).send({
        userId: host.id,
        accountId: host.id,
        username: host.username,
        mode: 'ONLINE',
        contacts: [archivedCard],
        transactions: [mergedOldTx, archivedNewTx],
      });
      expect(backupArchived.status).toBe(200);

      // 4. Restore from server and verify single merged card, chronological order & zero duplicates
      const afterArchiveRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(host)}`).send({
        userId: host.id,
        accountId: host.id,
        username: host.username,
        mode: 'ONLINE',
      });
      const restoredPeerCards = (afterArchiveRestore.body.contacts || []).filter(
        (c: any) => isFriendContact(c) && String(c.userId || '').toLowerCase() === peer.id.toLowerCase()
      );
      expect(restoredPeerCards).toHaveLength(1);
      expect(restoredPeerCards[0].isArchived).toBe(true);

      const restoredOld = (afterArchiveRestore.body.transactions || []).find((t: any) => t.id === oldTxId || t.originalTxId === oldTxId);
      const restoredNew = (afterArchiveRestore.body.transactions || []).find((t: any) => t.id === newTxId || t.originalTxId === newTxId);
      expect(restoredOld).toBeDefined();
      expect(restoredNew).toBeDefined();
      expect(restoredOld.contactId).toBe(restoredPeerCards[0].id);
      expect(restoredOld.isFormerFriendTx).toBeUndefined();
      expect(restoredOld.isArchived).toBe(true);

      // Render ArchiveView (also inject an accidental duplicate card with same userId + verify deduplication & 1 card count)
      const dupArchivedCard = { ...restoredPeerCards[0], id: generateRandomFriendContactId() };
      const count = computeArchivePersonsCount([restoredPeerCards[0], dupArchivedCard], [restoredOld, restoredNew], host.username, host.id);
      expect(count).toBe(1);

      const html = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [restoredPeerCards[0], dupArchivedCard],
          activeFriends: [],
          transactions: [restoredOld, restoredNew],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: host.username,
          currentUserId: host.id,
          onRestoreContact: () => {},
          initialExpandedGroupKey: restoredPeerCards[0].id,
        })
      );
      expect(html).toContain('OLD_BEFORE_UNFRIEND_TX');
      expect(html).toContain('NEW_AFTER_REFRIEND_TX');
      expect(html).toContain('2 معاملة');
      expect(html.indexOf('NEW_AFTER_REFRIEND_TX')).toBeLessThan(html.indexOf('OLD_BEFORE_UNFRIEND_TX'));
    });

    it('6.8 Audit Regression: ArchiveView expanded details omit removed summary grid while preserving exchange rate agreement, full mod/extension/payment log, memos, cancelled status, and read-only lock', () => {
      const myUid = generateRandomAccountId('usr');
      const peerUid = generateRandomAccountId('usr');
      const archFriend: Contact = {
        id: generateRandomFriendContactId(),
        userId: peerUid,
        name: '@layla',
        username: 'layla',
        isOnline: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        isArchived: true,
        archivedAt: '2025-05-10T10:00:00.000Z',
        createdAt: '2025-01-01T10:00:00.000Z',
        netBalanceUSD: 0,
        totalGivenUSD: 100,
        totalPaidUSD: 100,
      };
      const detailedTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactId: archFriend.id,
        contactName: '@layla',
        senderUsername: 'me_user',
        senderUserId: myUid,
        targetUsername: 'layla',
        targetUserId: peerUid,
        signedAmount: -100,
        originalAmount: 9000000,
        originalCurrency: 'LBP',
        settlementRateType: 'FIXED_AT_CREATION',
        category: 'Food',
        reasons: ['Food', 'Travel'],
        note: 'FULL_ARCHIVE_MEMO',
        date: '2025-03-01T08:30:00.000Z',
        dueDate: '2025-04-01T08:30:00.000Z',
        settledAt: '2025-04-02T09:00:00.000Z',
        archivedAt: '2025-05-10T10:00:00.000Z',
        settled: true,
        status: 'REJECTED',
        canceledBy: 'me_user',
        rejectionReason: 'تم الإلغاء بالاتفاق',
        isArchived: true,
        isImmutable: true,
        mode: 'ONLINE',
        amountModificationHistory: [
          {
            modId: 'mod_test_1',
            previousAmount: 8000000,
            newAmount: 9000000,
            deltaAmount: 1000000,
            previousCurrency: 'LBP',
            currency: 'LBP',
            previousNote: 'ملاحظة قديمة',
            newNote: 'FULL_ARCHIVE_MEMO',
            previousDueDate: '2025-03-20T08:30:00.000Z',
            newDueDate: '2025-04-01T08:30:00.000Z',
            previousReasons: ['Food'],
            newReasons: ['Food', 'Travel'],
            modifiedBy: 'layla',
            status: 'ACCEPTED',
            modifiedAt: '2025-03-05T10:00:00.000Z',
          },
        ],
      };

      const html = renderToStaticMarkup(
        React.createElement(ArchiveView, {
          archivedContacts: [archFriend],
          transactions: [detailedTx],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: 'me_user',
          currentUserId: myUid,
          onRestoreContact: () => {},
          initialExpandedGroupKey: archFriend.id,
          initialExpandedTxId: detailedTx.id,
        })
      );

      expect(html).not.toContain('المبلغ والعملة:');
      expect(html).not.toContain('المُرسل:');
      expect(html).not.toContain('المُستقبل:');
      expect(html).not.toContain('تاريخ الإنشاء:');
      expect(html).not.toContain('تاريخ التسوية:');
      expect(html).not.toContain('تاريخ الأرشفة:');
      expect(html).toContain('اتفاقية سعر الصرف:');
      expect(html).toContain('سعر مثبت وقت الإنشاء');
      expect(html).toContain('سجل التعديلات وتمديد المهلة والدفع (1)');
      expect(html).toContain('قمت بإلغاء المعاملة');
      expect(html).toContain('@layla');
      expect(html).toContain('مقفل للقراءة فقط');
      expect(html).toContain('ملغاة من قِبلك');
      expect(html).toContain('ملاحظة قديمة');
      expect(html).toContain('FULL_ARCHIVE_MEMO');
      expect(html).toContain('التصنيفات:');
      expect(html).toContain('الأجل:');
    });

    it('6.9 Audit Regression: storageService friend-uid untrack isolation, server distinct-userId backup isolation, and ContactCardList pending/dated unfriend & archive guards', async () => {
      // A. storageService untrackArchivedContactKey('friend-uid:...') must unarchive ONLY matching userId
      const accId = generateRandomAccountId('acc');
      const oldPeerUid = generateRandomAccountId('usr');
      const newPeerUid = generateRandomAccountId('usr');
      const oldCard: Contact = {
        id: generateRandomFriendContactId(),
        userId: oldPeerUid,
        name: '@rami',
        username: 'rami',
        isOnline: true,
        isFriend: true,
        isOnlineLocal: false,
        isArchived: true,
        archivedAt: new Date().toISOString(),
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const newCard: Contact = {
        ...oldCard,
        id: generateRandomFriendContactId(),
        userId: newPeerUid,
      };
      storageService.saveContacts([oldCard, newCard], accId, 'ONLINE');
      storageService.trackArchivedContactKey(`friend-uid:${oldPeerUid}`, accId);
      storageService.trackArchivedContactKey(`friend-uid:${newPeerUid}`, accId);

      // Untrack ONLY newPeerUid
      storageService.untrackArchivedContactKey(`friend-uid:${newPeerUid}`, accId);
      const afterUntrack = storageService.getContacts(accId, 'ONLINE');
      expect(afterUntrack.find((c) => c.id === oldCard.id)?.isArchived).toBe(true);
      expect(Boolean(afterUntrack.find((c) => c.id === newCard.id)?.isArchived)).toBe(false);

      // B. ContactCardList hides Archive & Unfriend when pendingAmountModification or unsettled dated cashflow exists
      const myUid = generateRandomAccountId('usr');
      const friendCard: Contact = {
        id: generateRandomFriendContactId(),
        userId: newPeerUid,
        name: '@rami',
        username: 'rami',
        isOnline: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };
      const pendingModTx: Transaction = {
        id: generateRandomTransactionId('tx'),
        contactId: friendCard.id,
        contactName: '@rami',
        senderUsername: 'me_u',
        senderUserId: myUid,
        targetUsername: 'rami',
        targetUserId: newPeerUid,
        signedAmount: 0,
        originalAmount: 25,
        originalCurrency: 'USD',
        category: 'General',
        date: new Date().toISOString(),
        settled: true,
        status: 'CONFIRMED',
        mode: 'ONLINE',
        pendingAmountModification: {
          modId: 'mod_pend',
          previousAmount: 25,
          newAmount: 30,
          deltaAmount: 5,
          currency: 'USD',
          requestedBy: 'me_u',
          requestedByRole: 'CREDITOR',
          requestedAt: new Date().toISOString(),
          status: 'PENDING',
        },
      };

      const cardListWithPendingMod = renderToStaticMarkup(
        React.createElement(ContactCardList, {
          contacts: [friendCard],
          transactions: [pendingModTx],
          currencyCode: 'USD',
          lang: 'ar',
          activeSyncMode: 'ONLINE',
          viewCategory: 'FRIENDS',
          initialExpandedContactId: friendCard.id,
          currentUsername: 'me_u',
          currentUserId: myUid,
          onQuickSettle: () => {},
          onShareWhatsApp: () => {},
          onOpenQuickInputForContact: () => {},
          onUpdateContact: () => {},
          onDeleteContact: () => {},
          onArchiveContact: () => {},
          onUnfriendPeer: async () => ({ success: true }),
        })
      );
      expect(cardListWithPendingMod).not.toContain('إلغاء الصداقة');
      expect(cardListWithPendingMod).not.toContain('نقل الحساب المسوى إلى غرفة الأرشيف');

      // When settled & zero pending items exist, BOTH Archive & Unfriend appear cleanly
      const clearTx: Transaction = {
        ...pendingModTx,
        pendingAmountModification: undefined,
      };
      const cardListClear = renderToStaticMarkup(
        React.createElement(ContactCardList, {
          contacts: [friendCard],
          transactions: [clearTx],
          currencyCode: 'USD',
          lang: 'ar',
          activeSyncMode: 'ONLINE',
          viewCategory: 'FRIENDS',
          initialExpandedContactId: friendCard.id,
          currentUsername: 'me_u',
          currentUserId: myUid,
          onQuickSettle: () => {},
          onShareWhatsApp: () => {},
          onOpenQuickInputForContact: () => {},
          onUpdateContact: () => {},
          onDeleteContact: () => {},
          onArchiveContact: () => {},
          onUnfriendPeer: async () => ({ success: true }),
        })
      );
      expect(cardListClear).toContain('إلغاء الصداقة');
      expect(cardListClear).toContain('أرشفة');

      // C. Server backup-merge keeps distinct userIds sharing the same @username completely separate
      const ts = Date.now();
      const { user: uOwner } = await registerAndVerifyUser(`bm_${ts}`, `bmo_${ts}@gmail.com`, 'Pass123!@#', 'BM Owner');
      const cardUid1 = {
        id: generateRandomFriendContactId(),
        userId: generateRandomAccountId('usr'),
        name: '@shared_peer_bm',
        username: 'shared_peer_bm',
        isFriend: true,
        isOnline: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        isArchived: true,
      };
      const cardUid2 = {
        id: generateRandomFriendContactId(),
        userId: generateRandomAccountId('usr'),
        name: '@shared_peer_bm',
        username: 'shared_peer_bm',
        isFriend: true,
        isOnline: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
        isArchived: false,
      };
      await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uOwner)}`).send({
        userId: uOwner.id,
        accountId: uOwner.id,
        username: uOwner.username,
        mode: 'ONLINE',
        contacts: [cardUid1],
        transactions: [],
      });
      await request(app).post('/api/sync/backup-merge').set('Authorization', `Bearer ${tokFor(uOwner)}`).send({
        userId: uOwner.id,
        accountId: uOwner.id,
        username: uOwner.username,
        mode: 'ONLINE',
        contacts: [cardUid2],
        transactions: [],
      });
      const afterBmRestore = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uOwner)}`).send({
        userId: uOwner.id,
        accountId: uOwner.id,
        username: uOwner.username,
        mode: 'ONLINE',
      });
      const bmCards = (afterBmRestore.body.contacts || []).filter((c: any) => c.username === 'shared_peer_bm');
      expect(bmCards.some((c: any) => c.userId === cardUid1.userId)).toBe(true);
      expect(bmCards.some((c: any) => c.userId === cardUid2.userId)).toBe(true);
    });

    it('6.10 Stale backup after unfriend + re-friend NEVER unlocks isFormerFriendTx, NEVER re-attaches deleted contactId, and NEVER hides settled tx on /api/sync/restore', async () => {
      const ts = Date.now();
      const { user: uA } = await registerAndVerifyUser(`stale_rf_a_${ts}`, `stalerfa_${ts}@gmail.com`, 'Pass123!@#', 'StaleRF A');
      const { user: uB } = await registerAndVerifyUser(`stale_rf_b_${ts}`, `stalerfb_${ts}@gmail.com`, 'Pass123!@#', 'StaleRF B');
      await becomeMutualFriends(uA, uB);
      await seedTestWallet(uA, 500);
      await seedTestWallet(uB, 500);

      const txId = generateRandomTransactionId('tx');
      const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokFor(uA)}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: uA.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: txId,
          contactName: `@${uB.username}`,
          senderUsername: uA.username,
          targetUsername: uB.username,
          originalAmount: 25,
          signedAmount: -25,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'SETTLED_BEFORE_UNFRIEND_STALE_TEST',
          date: new Date().toISOString(),
        },
      });
      expect(createRes.status).toBe(200);

      const acceptRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        transactionId: txId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });
      expect(acceptRes.status).toBe(200);

      const settleRes = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        debtTransactionId: txId,
        actorUsername: uA.username,
        payerUsername: uB.username,
        recipientUsername: uA.username,
        paymentAmount: 25,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      expect(settleRes.status).toBe(200);

      // Capture Phase-2 pre-unfriend snapshots on both sides (containing old contactId and active settled tx)
      const preUfB = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        userId: uB.id,
        accountId: uB.id,
        username: uB.username,
        mode: 'ONLINE',
      });
      expect(preUfB.status).toBe(200);
      const oldMirroredTx = (preUfB.body.transactions || []).find((t: any) => t.id === `tx_mirror_${txId}` || t.originalTxId === txId);
      expect(oldMirroredTx).toBeDefined();
      expect(oldMirroredTx.settled).toBe(true);
      expect(Number(oldMirroredTx.remainingAmount || 0)).toBe(0);

      // Mutual unfriend -> locks tx as isFormerFriendTx: true, isArchived: true, contactId: undefined, adds old card to deletedContactIds
      const ufRes = await request(app).post('/api/friends/remove').set('Authorization', `Bearer ${tokFor(uA)}`).send({
        userId: uA.id,
        username: uA.username,
        friendUsername: uB.username,
        friendUserId: uB.id,
      });
      expect(ufRes.status).toBe(200);

      // Re-friend exact same user
      await becomeMutualFriends(uA, uB);

      // Simulate stale 2020 backup from B's out-of-date device carrying pre-unfriend contact & tx
      const staleIso = '2020-01-01T00:00:00.000Z';
      const staleBackupRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        userId: uB.id,
        accountId: uB.id,
        username: uB.username,
        mode: 'ONLINE',
        walletCash: 999999,
        contacts: (preUfB.body.contacts || []).map((c: any) => ({ ...c, updatedAt: staleIso })),
        transactions: [oldMirroredTx].map((t: any) => ({ ...t, updatedAt: staleIso })),
        clientUpdatedAt: staleIso,
      });
      expect(staleBackupRes.status).toBe(200);

      // Also test stale payload WITHOUT clientUpdatedAt (only stale tx updatedAt & deleted contactId)
      const staleNoClientTsRes = await request(app).post('/api/sync/backup').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        userId: uB.id,
        accountId: uB.id,
        username: uB.username,
        mode: 'ONLINE',
        contacts: (preUfB.body.contacts || []).map((c: any) => ({ ...c, updatedAt: staleIso })),
        transactions: [oldMirroredTx].map((t: any) => ({ ...t, updatedAt: staleIso })),
      });
      expect(staleNoClientTsRes.status).toBe(200);

      // /api/sync/restore MUST return the settled transaction intact and still protected
      const afterRestoreB = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokFor(uB)}`).send({
        userId: uB.id,
        accountId: uB.id,
        username: uB.username,
        mode: 'ONLINE',
      });
      expect(afterRestoreB.status).toBe(200);
      const restoredTx = (afterRestoreB.body.transactions || []).find((t: any) => t.id === `tx_mirror_${txId}` || t.originalTxId === txId);
      expect(restoredTx).toBeDefined();
      expect(restoredTx.settled).toBe(true);
      expect(Number(restoredTx.remainingAmount || 0)).toBe(0);
      expect(restoredTx.isFormerFriendTx).toBe(true);
      expect(restoredTx.isArchived).toBe(true);
      expect(restoredTx.contactId).toBeUndefined();
    });

    it('6.11 Email change -> Delete account OTP goes ONLY to new email -> Old/deleted logins blocked even after re-registering with same email & username -> Zero deleted data in new accounts & counterparty keeps frozen snapshot', async () => {
      const ts = Date.now();
      const uAlice = `echg_del_${ts}`;
      const oldGmail = `echg.old.${ts}@gmail.com`;
      const newGmail = `echg.new.${ts}@gmail.com`;
      const oldPass = 'OldPass123!@#';
      const newPassA = 'BrandNewPassA456!@#';
      const newPassB = 'BrandNewPassB789!@#';

      // 1. Register Alice (verified) & Peer, become mutual friends, create & settle a real debt
      const { user: alice, token: tokAlice1 } = await registerAndVerifyUser(uAlice, oldGmail, oldPass, 'Alice Original');
      const { user: peer } = await registerAndVerifyUser(`echg_peer_${ts}`, `echgpeer_${ts}@gmail.com`, 'PeerPass123!@#', 'Peer User');
      await becomeMutualFriends(alice, peer);
      await seedTestWallet(alice, 500);
      await seedTestWallet(peer, 500);

      // Second active device session for Alice
      const dev2Login = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: oldGmail, password: oldPass });
      expect(dev2Login.status).toBe(200);
      const tokAliceDev2 = dev2Login.body.token as string;
      expect(tokAliceDev2).toBeTruthy();

      const txId = generateRandomTransactionId('tx');
      const createRes = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokAlice1}`).set('x-bypass-cooldown', 'true').send({
        senderUserId: alice.id,
        senderUsername: alice.username,
        targetUsername: peer.username,
        transaction: {
          id: txId,
          contactName: `@${peer.username}`,
          senderUsername: alice.username,
          targetUsername: peer.username,
          originalAmount: 60,
          signedAmount: -60,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          note: 'PRE_EMAIL_CHANGE_DEBT',
          date: new Date().toISOString(),
        },
      });
      expect(createRes.status).toBe(200);

      const acceptRes = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokFor(peer)}`).send({
        transactionId: txId,
        senderUsername: alice.username,
        responderUsername: peer.username,
        actionType: 'ACCEPT',
      });
      expect(acceptRes.status).toBe(200);

      const settleRes = await request(app).post('/api/transactions/partial-repayment').set('Authorization', `Bearer ${tokAlice1}`).send({
        debtTransactionId: txId,
        actorUsername: alice.username,
        payerUsername: peer.username,
        recipientUsername: alice.username,
        paymentAmount: 60,
        currency: 'USD',
        paymentCurrency: 'USD',
      });
      expect(settleRes.status).toBe(200);

      // 2. Change Alice's email: oldGmail -> newGmail
      const chgOtpReq = await request(app)
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${tokAlice1}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: alice.id,
          username: alice.username,
          currentEmail: oldGmail,
          newEmail: newGmail,
          currentPassword: oldPass,
        });
      expect(chgOtpReq.status).toBe(200);
      expect(chgOtpReq.body.success).toBe(true);
      const chgOtp = chgOtpReq.body.code;
      expect(chgOtp).toBeTruthy();

      const chgVerify = await request(app)
        .post('/api/auth/verify-email-change')
        .set('Authorization', `Bearer ${tokAlice1}`)
        .send({
          userId: alice.id,
          username: alice.username,
          currentEmail: oldGmail,
          newEmail: newGmail,
          otp: chgOtp,
          currentPassword: oldPass,
        });
      expect(chgVerify.status).toBe(200);
      expect(chgVerify.body.success).toBe(true);
      expect(chgVerify.body.user.email).toBe(newGmail);

      // After email change: logging in with OLD email MUST fail (401); NEW email succeeds
      const loginOldEmailBeforeDel = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: oldGmail, password: oldPass });
      expect(loginOldEmailBeforeDel.status).toBe(401);

      const loginNewEmailBeforeDel = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: newGmail, password: oldPass });
      expect(loginNewEmailBeforeDel.status).toBe(200);
      expect(loginNewEmailBeforeDel.body.user.id).toBe(alice.id);

      // 3. Request account deletion OTP -> MUST be routed ONLY to newGmail, NEVER oldGmail
      const delOtpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tokAlice1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: alice.id, password: oldPass });
      expect(delOtpReq.status).toBe(200);
      expect(delOtpReq.body.success).toBe(true);

      const otpLookupOld = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(oldGmail)}`);
      expect(otpLookupOld.status).toBe(404);

      const otpLookupNew = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(newGmail)}`);
      expect(otpLookupNew.status).toBe(200);
      expect(otpLookupNew.body.type).toBe('account_deletion');
      const delOtp = otpLookupNew.body.otp;
      expect(delOtp).toBeTruthy();
      expect(pendingAccountDeletions.get(newGmail.toLowerCase())?.email).toBe(newGmail.toLowerCase());
      expect(pendingAccountDeletions.has(oldGmail.toLowerCase())).toBe(false);

      // 4. Execute account deletion
      const execDel = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tokAlice1}`)
        .send({
          userId: alice.id,
          email: newGmail,
          username: uAlice,
          password: oldPass,
          otp: delOtp,
          secureDelete: true,
        });
      expect(execDel.status).toBe(200);
      expect(execDel.body.success).toBe(true);

      // Deleted session token & all deleted credentials immediately rejected
      const dev2Validate = await request(app)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${tokAliceDev2}`)
        .send({ userId: alice.id, token: tokAliceDev2, sessionToken: tokAliceDev2 });
      expect(dev2Validate.status).toBe(401);
      expect(dev2Validate.body.accountDeleted).toBe(true);

      for (const idCandidate of [oldGmail, newGmail, uAlice]) {
        const failLogin = await request(app)
          .post('/api/auth/login')
          .set('x-bypass-cooldown', 'true')
          .send({ identifier: idCandidate, password: oldPass });
        expect(failLogin.status).toBe(401);
      }

      // 5. Re-register brand-new account using the SAME newGmail and SAME username (with newPassA)
      const { user: freshWithNewGmail, token: tokFreshNew } = await registerAndVerifyUser(
        uAlice,
        newGmail,
        newPassA,
        'Fresh NewGmail User'
      );
      expect(freshWithNewGmail.id).not.toBe(alice.id);
      expect(freshWithNewGmail.id).toMatch(/^usr-/);

      // CRITICAL: Cannot log into the deleted account even AFTER re-registering with the SAME Gmail & username!
      // - Deleted account's old password MUST fail for newGmail, uAlice, and oldGmail
      for (const idCandidate of [newGmail, uAlice, oldGmail]) {
        const oldPassAttempt = await request(app)
          .post('/api/auth/login')
          .set('x-bypass-cooldown', 'true')
          .send({ identifier: idCandidate, password: oldPass });
        expect(oldPassAttempt.status).toBe(401);
      }
      // - Old Gmail with new password also fails (not linked to freshWithNewGmail)
      const oldGmailWithNewPass = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: oldGmail, password: newPassA });
      expect(oldGmailWithNewPass.status).toBe(401);

      // - Old session token STILL rejected with accountDeleted
      const oldDev2AfterReReg = await request(app)
        .post('/api/auth/validate-session')
        .set('Authorization', `Bearer ${tokAliceDev2}`)
        .send({ userId: alice.id, token: tokAliceDev2, sessionToken: tokAliceDev2 });
      expect(oldDev2AfterReReg.status).toBe(401);
      expect(oldDev2AfterReReg.body.accountDeleted).toBe(true);

      // - Logging in with new account's password opens ONLY the clean brand-new account (0 old records)
      const loginFreshNew = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: newGmail, password: newPassA });
      expect(loginFreshNew.status).toBe(200);
      expect(loginFreshNew.body.user.id).toBe(freshWithNewGmail.id);
      expect(loginFreshNew.body.user.id).not.toBe(alice.id);

      const restoreFreshNew = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFreshNew}`)
        .send({ userId: freshWithNewGmail.id, accountId: freshWithNewGmail.id, username: freshWithNewGmail.username, mode: 'ONLINE' });
      expect(restoreFreshNew.status).toBe(200);
      expect(restoreFreshNew.body.transactions || []).toHaveLength(0);
      expect(restoreFreshNew.body.contacts || []).toHaveLength(0);

      // 6. Also register a brand-new account using the OLD Gmail (oldGmail) -> zero leaked data from deleted account
      const { user: freshWithOldGmail, token: tokFreshOld } = await registerAndVerifyUser(
        `fresh_old_${ts}`,
        oldGmail,
        newPassB,
        'Fresh OldGmail User'
      );
      expect(freshWithOldGmail.id).not.toBe(alice.id);
      expect(freshWithOldGmail.id).not.toBe(freshWithNewGmail.id);

      const oldPassOnOldGmailAfterReReg = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: oldGmail, password: oldPass });
      expect(oldPassOnOldGmailAfterReReg.status).toBe(401);

      const restoreFreshOld = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFreshOld}`)
        .send({ userId: freshWithOldGmail.id, accountId: freshWithOldGmail.id, username: freshWithOldGmail.username, mode: 'ONLINE' });
      expect(restoreFreshOld.status).toBe(200);
      expect(restoreFreshOld.body.transactions || []).toHaveLength(0);
      expect(restoreFreshOld.body.contacts || []).toHaveLength(0);

      // 7. Counterparty (peer) STILL keeps ONLY the frozen immutable snapshot ("الحساب محذوف"), isolated from both new accounts
      const peerRestore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokFor(peer)}`)
        .send({ userId: peer.id, accountId: peer.id, username: peer.username, mode: 'ONLINE' });
      expect(peerRestore.status).toBe(200);
      expect((peerRestore.body.contacts || []).some((c: any) => String(c.username || '').toLowerCase() === uAlice)).toBe(false);
      const frozenTx = (peerRestore.body.transactions || []).find(
        (t: any) => t.id === `tx_mirror_${txId}` || t.originalTxId === txId
      );
      expect(frozenTx).toBeDefined();
      expect(frozenTx.isDeletedPeerSnapshot).toBe(true);
      expect(frozenTx.isArchived).toBe(true);
      expect(frozenTx.isImmutable).toBe(true);
      expect(frozenTx.deletedPeerUserId).toBe(alice.id);
      expect(frozenTx.contactName).toBe(`@${uAlice} (الحساب محذوف)`);
    });

    it('6.12 Deleting account permanently purges server & client notifications even when re-registering with the same Gmail and username', async () => {
      const ts = Date.now();
      const sameUser = `nre_${ts}`;
      const sameGmail = `nre.${ts}@gmail.com`;
      const pass1 = 'StrongAlpha#91!';
      const pass2 = 'StrongBeta#82!';

      const { user: acc1, token: tok1 } = await registerAndVerifyUser(sameUser, sameGmail, pass1, 'First Account');
      const { user: sender } = await registerAndVerifyUser(`nsend_${ts}`, `nsend_${ts}@gmail.com`, 'SenderGamma#73!', 'Sender');

      await pushServerNotification(acc1.username, {
        id: `notif_old_tx_${ts}`,
        type: 'TRANSACTION_CONFIRMED',
        title: 'تم قبول معاملة قديمة',
        message: `وافق @${sender.username} على معاملة قديمة`,
        transactionId: `tx_old_${ts}`,
      });
      await pushServerNotification(acc1.id, {
        id: `notif_old_uid_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير دين قديم',
        message: 'تذكير من الحساب المحذوف',
      });

      const beforeDelNotifs = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc1.username)}&userId=${encodeURIComponent(acc1.id)}`)
        .set('Authorization', `Bearer ${tok1}`);
      expect(beforeDelNotifs.status).toBe(200);
      expect((beforeDelNotifs.body.notifications || []).length).toBeGreaterThanOrEqual(2);

      // Client notification & deadline cache state for deleted account
      notificationService.clearAccountNotifications(acc1.id);
      notificationService.mergeServerNotifications(beforeDelNotifs.body.notifications, acc1.id, beforeDelNotifs.body.deletedIds);
      expect(notificationService.getNotifications(acc1.id).length).toBeGreaterThanOrEqual(2);

      // Request deletion OTP and delete first account
      const delOtpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: acc1.id, password: pass1 });
      expect(delOtpReq.status).toBe(200);
      const delOtpRes = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(sameGmail)}`);
      expect(delOtpRes.status).toBe(200);

      const delRes = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          userId: acc1.id,
          email: sameGmail,
          username: sameUser,
          password: pass1,
          otp: delOtpRes.body.otp,
          secureDelete: true,
        });
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      notificationService.clearAccountNotifications(acc1.id);
      notificationService.clearAccountNotifications(acc1.username);
      storageService.purgeOnlineVault(acc1.id);
      expect(notificationService.getNotifications(acc1.id)).toHaveLength(0);

      // Re-register brand-new account using the EXACT same Gmail and username
      const { user: acc2, token: tok2 } = await registerAndVerifyUser(sameUser, sameGmail, pass2, 'Second Account');
      expect(acc2.id).not.toBe(acc1.id);

      const afterReRegNotifs = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect(afterReRegNotifs.status).toBe(200);
      expect(afterReRegNotifs.body.notifications || []).toHaveLength(0);
      expect(afterReRegNotifs.body.deletedIds || []).toHaveLength(0);

      notificationService.mergeServerNotifications(
        afterReRegNotifs.body.notifications || [],
        acc2.id,
        afterReRegNotifs.body.deletedIds || []
      );
      expect(notificationService.getNotifications(acc2.id)).toHaveLength(0);
    });

    it('6.13 Blocks post/concurrent notification pushes to deleted account, isolates old deletedIds tombstones, and allows clean login after re-registration', async () => {
      const ts = Date.now() + 1;
      const sameUser = `nrace_${ts}`;
      const sameGmail = `nrace.${ts}@gmail.com`;
      const pass1 = 'RacePassOne#91!';
      const pass2 = 'RacePassTwo#82!';

      const { user: acc1, token: tok1 } = await registerAndVerifyUser(sameUser, sameGmail, pass1, 'Race One');

      await pushServerNotification(acc1.username, {
        id: `notif_reuse_id_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير قديم',
        message: 'إشعار سيتم حذفه من الحساب الأول',
      });

      // Delete that notification on acc1 to create a server deletedIds tombstone before deleting acc1
      const delNotifRes = await request(app)
        .post('/api/notifications/delete')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ username: acc1.username, userId: acc1.id, notificationId: `notif_reuse_id_${ts}` });
      expect(delNotifRes.status).toBe(200);

      // Push another unread notification on acc1 before deleting
      await pushServerNotification(acc1.username, {
        id: `notif_before_del_${ts}`,
        type: 'TRANSACTION_CONFIRMED',
        title: 'إشعار قبل الحذف',
        message: 'لا يجب أن يظهر بعد إعادة التسجيل',
      });

      const delOtpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: acc1.id, password: pass1 });
      expect(delOtpReq.status).toBe(200);
      const delOtpRes = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(sameGmail)}`);
      expect(delOtpRes.status).toBe(200);

      // Race account deletion against concurrent pushServerNotification calls targeting the deleted username & id
      const [delRes] = await Promise.all([
        request(app)
          .post('/api/auth/delete-account')
          .set('Authorization', `Bearer ${tok1}`)
          .send({
            userId: acc1.id,
            email: sameGmail,
            username: sameUser,
            password: pass1,
            otp: delOtpRes.body.otp,
            secureDelete: true,
          }),
        pushServerNotification(sameUser, {
          id: `notif_race_user_${ts}`,
          type: 'DEBT_REMINDER_RECEIVED',
          title: 'إشعار متزامن مع الحذف',
          message: 'يجب تجاهله أو عزله تماماً',
        }),
        pushServerNotification(acc1.id, {
          id: `notif_race_uid_${ts}`,
          type: 'DEBT_REMINDER_RECEIVED',
          title: 'إشعار متزامن على المعرف',
          message: 'يجب تجاهله تماماً',
        }),
      ]);
      expect(delRes.status).toBe(200);
      expect(delRes.body.success).toBe(true);

      // Late push after deletion must also be ignored
      await pushServerNotification(sameUser, {
        id: `notif_after_del_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'إشعار متأخر بعد الحذف',
        message: 'لا يجب تخزينه',
      });

      // Re-register with the exact same email & username
      const { user: acc2, token: tok2 } = await registerAndVerifyUser(sameUser, sameGmail, pass2, 'Race Two');
      expect(acc2.id).not.toBe(acc1.id);

      const fetchAcc2 = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect(fetchAcc2.status).toBe(200);
      expect(fetchAcc2.body.notifications || []).toHaveLength(0);
      expect(fetchAcc2.body.deletedIds || []).toHaveLength(0);

      // Re-using the same deterministic notification ID on the brand-new acc2 must NOT be suppressed by acc1's old tombstone
      await pushServerNotification(acc2.username, {
        id: `notif_reuse_id_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير جديد للحساب الجديد',
        message: 'يجب أن يصل للحساب الجديد بشكل سليم',
      });
      const fetchAcc2AfterNewPush = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect(fetchAcc2AfterNewPush.status).toBe(200);
      expect((fetchAcc2AfterNewPush.body.notifications || []).map((n: any) => n.id)).toEqual([`notif_reuse_id_${ts}`]);
      expect((fetchAcc2AfterNewPush.body.notifications || [])[0].ownerUserId).toBe(acc2.id);

      // Verify re-registered account can also log in normally with its new password
      const loginAcc2 = await request(app)
        .post('/api/auth/login')
        .set('x-bypass-cooldown', 'true')
        .send({ identifier: sameGmail, password: pass2 });
      expect(loginAcc2.status).toBe(200);
      expect(loginAcc2.body.success).toBe(true);
      expect(loginAcc2.body.user?.id).toBe(acc2.id);
    });

    it('6.14 Client notificationService filters out mismatched ownerUserId and pre-registration untagged notifications on merge', () => {
      const nowMs = Date.now();
      const acc1Id = `usr_old_${nowMs}`;
      const acc2Id = `usr_new_${nowMs}`;
      const acc2CreatedAt = new Date(nowMs).toISOString();

      notificationService.clearAccountNotifications(acc2Id);
      notificationService.clearAccountNotifications('@ReusedUser');

      notificationService.mergeServerNotifications(
        [
          {
            id: `old_owned_${nowMs}`,
            type: 'DEBT_REMINDER_RECEIVED',
            title: 'Old Owned',
            message: 'Belongs to deleted acc1',
            createdAt: new Date(nowMs + 1000).toISOString(),
            read: false,
            ownerUserId: acc1Id,
          },
          {
            id: `old_untagged_${nowMs}`,
            type: 'TRANSACTION_CONFIRMED',
            title: 'Old Untagged',
            message: 'Created before acc2 registration',
            createdAt: new Date(nowMs - 60_000).toISOString(),
            read: false,
          },
          {
            id: `valid_new_${nowMs}`,
            type: 'FRIEND_REQUEST_RECEIVED',
            title: 'New Valid',
            message: 'Belongs to acc2',
            createdAt: new Date(nowMs + 500).toISOString(),
            read: false,
            ownerUserId: acc2Id,
          },
        ],
        acc2Id,
        [],
        { ownerUserId: acc2Id, minCreatedAt: acc2CreatedAt }
      );

      const merged = notificationService.getNotifications(acc2Id);
      expect(merged.map((n) => n.id)).toEqual([`valid_new_${nowMs}`]);
    });

    it('6.15 Same Gmail ONLY + DIFFERENT username after deletion: 0 old server/client notifications, 0 deletedIds, and clean login', async () => {
      const ts = Date.now() + 2;
      const sameGmail = `samegmail.only.${ts}@gmail.com`;
      const user1 = `sg_first_${ts}`;
      const user2 = `sg_second_${ts}`;
      const pass1 = 'SameGmailOne#91!';
      const pass2 = 'SameGmailTwo#82!';

      const { user: acc1, token: tok1 } = await registerAndVerifyUser(user1, sameGmail, pass1, 'Same Gmail One');
      await pushServerNotification(acc1.username, {
        id: `notif_sg_tomb_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير محذوف',
        message: 'سيتم حذفه قبل حذف الحساب',
      });
      await request(app)
        .post('/api/notifications/delete')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ username: acc1.username, userId: acc1.id, notificationId: `notif_sg_tomb_${ts}` });

      await pushServerNotification(acc1.id, {
        id: `notif_sg_old_${ts}`,
        type: 'TRANSACTION_CONFIRMED',
        title: 'إشعار نفس الجيميل القديم',
        message: 'لا يجب أن يظهر عند إعادة التسجيل بنفس الجيميل واسم مستخدم جديد',
      });

      const beforeDel = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc1.username)}&userId=${encodeURIComponent(acc1.id)}`)
        .set('Authorization', `Bearer ${tok1}`);
      expect(beforeDel.status).toBe(200);
      expect((beforeDel.body.notifications || []).length).toBeGreaterThanOrEqual(1);
      notificationService.mergeServerNotifications(beforeDel.body.notifications, acc1.id, beforeDel.body.deletedIds);
      expect(notificationService.getNotifications(acc1.id).length).toBeGreaterThanOrEqual(1);

      const otpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: acc1.id, password: pass1 });
      expect(otpReq.status).toBe(200);
      const otpRes = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(sameGmail)}`);
      expect(otpRes.status).toBe(200);

      const delRes = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ userId: acc1.id, email: sameGmail, username: user1, password: pass1, otp: otpRes.body.otp, secureDelete: true });
      expect(delRes.status).toBe(200);
      notificationService.clearAccountNotifications(acc1.id);
      notificationService.clearAccountNotifications(acc1.username);

      // Re-register with the EXACT SAME Gmail and a BRAND-NEW username
      const { user: acc2, token: tok2 } = await registerAndVerifyUser(user2, sameGmail, pass2, 'Same Gmail Two');
      expect(acc2.id).not.toBe(acc1.id);
      expect(acc2.username).toBe(user2);

      const afterRes = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect(afterRes.status).toBe(200);
      expect(afterRes.body.notifications || []).toHaveLength(0);
      expect(afterRes.body.deletedIds || []).toHaveLength(0);

      notificationService.mergeServerNotifications(afterRes.body.notifications || [], acc2.id, afterRes.body.deletedIds || [], {
        ownerUserId: acc2.id,
        minCreatedAt: acc2.createdAt,
      });
      expect(notificationService.getNotifications(acc2.id)).toHaveLength(0);

      // Same deterministic ID pushed to acc2 works cleanly and login works cleanly
      await pushServerNotification(acc2.username, {
        id: `notif_sg_tomb_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير جديد',
        message: 'إشعار جديد بعد التسجيل بنفس الجيميل',
      });
      const afterNewPush = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect((afterNewPush.body.notifications || []).map((n: any) => n.id)).toEqual([`notif_sg_tomb_${ts}`]);

      const login2 = await request(app).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: sameGmail, password: pass2 });
      expect(login2.status).toBe(200);
      expect(login2.body.user?.id).toBe(acc2.id);
    });

    it('6.16 Same USERNAME ONLY + DIFFERENT Gmail after deletion: 0 old server/client notifications, 0 deletedIds, and clean login', async () => {
      const ts = Date.now() + 3;
      const sameUser = `su_shared_${ts}`;
      const gmail1 = `su.first.${ts}@gmail.com`;
      const gmail2 = `su.second.${ts}@gmail.com`;
      const pass1 = 'SameUserOne#91!';
      const pass2 = 'SameUserTwo#82!';

      const { user: acc1, token: tok1 } = await registerAndVerifyUser(sameUser, gmail1, pass1, 'Same User One');
      await pushServerNotification(acc1.username, {
        id: `notif_su_tomb_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير سيُحذف',
        message: 'لا يجب أن يمنع الإشعار بنفس المعرف في الحساب الجديد',
      });
      await request(app)
        .post('/api/notifications/delete')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ username: acc1.username, userId: acc1.id, notificationId: `notif_su_tomb_${ts}` });

      await pushServerNotification(acc1.username, {
        id: `notif_su_old_${ts}`,
        type: 'TRANSACTION_CONFIRMED',
        title: 'إشعار نفس اسم المستخدم القديم',
        message: 'لا يجب أن يتسرب إلى الحساب الجديد بجيميل آخر',
      });

      const otpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: acc1.id, password: pass1 });
      expect(otpReq.status).toBe(200);
      const otpRes = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(gmail1)}`);
      expect(otpRes.status).toBe(200);

      const delRes = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ userId: acc1.id, email: gmail1, username: sameUser, password: pass1, otp: otpRes.body.otp, secureDelete: true });
      expect(delRes.status).toBe(200);
      notificationService.clearAccountNotifications(acc1.id);
      notificationService.clearAccountNotifications(acc1.username);

      // Re-register with the EXACT SAME username and a BRAND-NEW Gmail
      const { user: acc2, token: tok2 } = await registerAndVerifyUser(sameUser, gmail2, pass2, 'Same User Two');
      expect(acc2.id).not.toBe(acc1.id);
      expect(acc2.username).toBe(sameUser);

      const afterRes = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect(afterRes.status).toBe(200);
      expect(afterRes.body.notifications || []).toHaveLength(0);
      expect(afterRes.body.deletedIds || []).toHaveLength(0);

      notificationService.mergeServerNotifications(afterRes.body.notifications || [], acc2.id, afterRes.body.deletedIds || [], {
        ownerUserId: acc2.id,
        minCreatedAt: acc2.createdAt,
      });
      expect(notificationService.getNotifications(acc2.id)).toHaveLength(0);

      await pushServerNotification(acc2.username, {
        id: `notif_su_tomb_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'تذكير جديد لنفس اسم المستخدم',
        message: 'يصل للحساب الجديد فقط',
      });
      const afterNewPush = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(acc2.username)}&userId=${encodeURIComponent(acc2.id)}`)
        .set('Authorization', `Bearer ${tok2}`);
      expect((afterNewPush.body.notifications || []).map((n: any) => n.id)).toEqual([`notif_su_tomb_${ts}`]);

      const login2 = await request(app).post('/api/auth/login').set('x-bypass-cooldown', 'true').send({ identifier: sameUser, password: pass2 });
      expect(login2.status).toBe(200);
      expect(login2.body.user?.id).toBe(acc2.id);
    });

    it('6.17 Change Email (oldGmail -> newGmail) -> Accumulate notifications -> Delete -> Re-register with newGmail+sameUser, oldGmail+newUser, and newGmail+anotherUser: 0 old notifications everywhere', async () => {
      const ts = Date.now() + 4;
      const uSame = `echg_notif_${ts}`;
      const uAlt1 = `echg_alt1_${ts}`;
      const uAlt2 = `echg_alt2_${ts}`;
      const oldGmail = `echg.notif.old.${ts}@gmail.com`;
      const newGmail = `echg.notif.new.${ts}@gmail.com`;
      const pass1 = 'EmailChgNotif1#9!';
      const pass2 = 'EmailChgNotif2#8!';
      const pass3 = 'EmailChgNotif3#7!';
      const pass4 = 'EmailChgNotif4#6!';

      // 1. Register acc1 with oldGmail and push notifications + tombstone BEFORE email change
      const { user: acc1, token: tok1 } = await registerAndVerifyUser(uSame, oldGmail, pass1, 'Changed Email User');
      await pushServerNotification(acc1.username, {
        id: `notif_pre_chg_${ts}`,
        type: 'TRANSACTION_CONFIRMED',
        title: 'إشعار قبل تغيير الإيميل',
        message: 'إشعار قديم قبل تغيير البريد',
      });
      await pushServerNotification(acc1.username, {
        id: `notif_chg_tomb_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'إشعار محذوف قبل التغيير',
        message: 'سيترك tombstone قبل التغيير',
      });
      await request(app)
        .post('/api/notifications/delete')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ username: acc1.username, userId: acc1.id, notificationId: `notif_chg_tomb_${ts}` });

      // 2. Change email oldGmail -> newGmail
      const chgOtpReq = await request(app)
        .post('/api/auth/send-email-change-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: acc1.id,
          username: acc1.username,
          currentEmail: oldGmail,
          newEmail: newGmail,
          currentPassword: pass1,
        });
      expect(chgOtpReq.status).toBe(200);
      const chgVerify = await request(app)
        .post('/api/auth/verify-email-change')
        .set('Authorization', `Bearer ${tok1}`)
        .send({
          userId: acc1.id,
          username: acc1.username,
          currentEmail: oldGmail,
          newEmail: newGmail,
          otp: chgOtpReq.body.code,
          currentPassword: pass1,
        });
      expect(chgVerify.status).toBe(200);
      expect(chgVerify.body.user.email).toBe(newGmail);

      // Push notification AFTER email change as well + client local alert
      await pushServerNotification(acc1.username, {
        id: `notif_post_chg_${ts}`,
        type: 'DEBT_REMINDER_RECEIVED',
        title: 'إشعار بعد تغيير الإيميل',
        message: 'إشعار جديد على البريد المحدث',
      });
      notificationService.addNotification({
        type: 'SECURITY_EMAIL_CHANGED',
        title: 'تغيير البريد',
        message: 'تم تغيير البريد',
        meta: { email: newGmail, oldEmail: oldGmail },
      }, acc1.id);

      // 3. Delete acc1 (OTP goes only to newGmail)
      const delOtpReq = await request(app)
        .post('/api/auth/delete-account/request-otp')
        .set('Authorization', `Bearer ${tok1}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: acc1.id, password: pass1 });
      expect(delOtpReq.status).toBe(200);
      const delOtpNew = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(newGmail)}`);
      expect(delOtpNew.status).toBe(200);

      const delRes1 = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tok1}`)
        .send({ userId: acc1.id, email: newGmail, username: uSame, password: pass1, otp: delOtpNew.body.otp, secureDelete: true });
      expect(delRes1.status).toBe(200);
      notificationService.clearAccountNotifications(acc1.id);
      notificationService.clearAccountNotifications(acc1.username);

      // Variant A: Re-register with NEW Gmail + SAME username
      const { user: accA, token: tokA } = await registerAndVerifyUser(uSame, newGmail, pass2, 'Variant A');
      expect(accA.id).not.toBe(acc1.id);
      const notifsA = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(accA.username)}&userId=${encodeURIComponent(accA.id)}`)
        .set('Authorization', `Bearer ${tokA}`);
      expect(notifsA.status).toBe(200);
      expect(notifsA.body.notifications || []).toHaveLength(0);
      expect(notifsA.body.deletedIds || []).toHaveLength(0);

      // Delete Variant A so we can test Variant B & Variant C too
      await request(app).post('/api/auth/delete-account/request-otp').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({ userId: accA.id, password: pass2 });
      const delOtpA = await request(app).get(`/api/test/get-otp?email=${encodeURIComponent(newGmail)}`);
      const delResA = await request(app)
        .post('/api/auth/delete-account')
        .set('Authorization', `Bearer ${tokA}`)
        .send({ userId: accA.id, email: newGmail, username: uSame, password: pass2, otp: delOtpA.body.otp, secureDelete: true });
      expect(delResA.status).toBe(200);

      // Variant B: Re-register with OLD Gmail + NEW username
      const { user: accB, token: tokB } = await registerAndVerifyUser(uAlt1, oldGmail, pass3, 'Variant B');
      expect(accB.id).not.toBe(acc1.id);
      const notifsB = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(accB.username)}&userId=${encodeURIComponent(accB.id)}`)
        .set('Authorization', `Bearer ${tokB}`);
      expect(notifsB.status).toBe(200);
      expect(notifsB.body.notifications || []).toHaveLength(0);
      expect(notifsB.body.deletedIds || []).toHaveLength(0);

      // Variant C: Re-register with NEW Gmail + DIFFERENT username
      const { user: accC, token: tokC } = await registerAndVerifyUser(uAlt2, newGmail, pass4, 'Variant C');
      expect(accC.id).not.toBe(acc1.id);
      const notifsC = await request(app)
        .get(`/api/notifications?username=${encodeURIComponent(accC.username)}&userId=${encodeURIComponent(accC.id)}`)
        .set('Authorization', `Bearer ${tokC}`);
      expect(notifsC.status).toBe(200);
      expect(notifsC.body.notifications || []).toHaveLength(0);
      expect(notifsC.body.deletedIds || []).toHaveLength(0);
    });
  });
});



