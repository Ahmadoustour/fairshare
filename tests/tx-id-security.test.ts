import request from 'supertest';
import { app, txWriteRateLimitStore, txCancelRateLimitStore } from '../api/index';

const BROWSER_UA = 'Mozilla/5.0 FairShare-TxIdSecurityTest';
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TX_UUID_RE = new RegExp(`^tx-${UUID_V4_RE.source.slice(1, -1)}$`, 'i');
const SETTLE_UUID_RE = new RegExp(`^tx-settle-${UUID_V4_RE.source.slice(1, -1)}$`, 'i');
const WAIVER_UUID_RE = new RegExp(`^tx-waiver-${UUID_V4_RE.source.slice(1, -1)}$`, 'i');

function apiReq() {
  return request(app);
}

function clearRateLimitFor(userId: string) {
  const key = String(userId || '').trim().toLowerCase();
  txWriteRateLimitStore.delete(`txw:sub:${key}`);
  txCancelRateLimitStore.delete(`txc:sub:${key}`);
}

async function getBotToken(): Promise<string> {
  const ch = await apiReq().get('/api/auth/bot-challenge').set('User-Agent', BROWSER_UA);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await apiReq()
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', BROWSER_UA)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createVerifiedUser(prefix: string, seed: number, initialCash = 5_000) {
  const username = `${prefix}_${seed}`.toLowerCase();
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await apiReq()
    .post('/api/auth/register-init')
    .set('User-Agent', BROWSER_UA)
    .send({ name: `User ${username}`, username, email, password, botToken });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await apiReq()
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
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

  return { user, token, email, password, username };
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
  const reqId = fr.body?.request?.id;
  expect(reqId).toBeTruthy();

  const acc = await apiReq()
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({
      requestId: reqId,
      responderUsername: b.username,
      action: 'ACCEPT',
    });
  expect(acc.status).toBe(200);
}

describe('Transaction ID & UUID security hardening', () => {
  const ts = Date.now() % 1_000_000;
  let alice: TestUser;
  let bob: TestUser;
  let charlie: TestUser;

  beforeAll(async () => {
    await apiReq().post('/api/test/reset').set('x-fairshare-test', 'true');
    alice = await createVerifiedUser('uidalice', ts, 10_000);
    bob = await createVerifiedUser('uidbob', ts, 10_000);
    charlie = await createVerifiedUser('uidchar', ts, 10_000);
    await connectFriends(alice, bob);
    await connectFriends(alice, charlie);
  });

  const pullTransactions = async (u: TestUser): Promise<any[]> => {
    const res = await apiReq()
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, accountId: u.user.id, username: u.username, mode: 'ONLINE' });
    expect(res.status).toBe(200);
    return Array.isArray(res.body?.transactions) ? res.body.transactions : [];
  };

  const makeOnlineTx = (sender: TestUser, target: TestUser, overrides: Record<string, any> = {}) => ({
    id: `tx-base-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    contactName: `@${target.username}`,
    senderUsername: sender.username,
    targetUsername: target.username,
    originalAmount: 25,
    signedAmount: -25,
    originalCurrency: 'USD',
    flowType: 'YOU_PAID_THEM',
    category: 'General',
    mode: 'ONLINE',
    status: 'PENDING_APPROVAL',
    date: new Date().toISOString(),
    ...overrides,
  });

  it('create-online replaces empty, oversized (>128), tx_mirror_-prefixed, and colliding IDs with fresh UUID v4 IDs and strips spoofed tx_mirror_ originalTxId', async () => {
    clearRateLimitFor(alice.user.id);
    clearRateLimitFor(bob.user.id);
    clearRateLimitFor(charlie.user.id);

    // 1. Seed a legitimate transaction between Alice and Charlie
    const charlieTxId = `tx-charlie-seed-${ts}`;
    const seedRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: alice.user.id,
        senderUsername: alice.username,
        senderName: alice.user.name,
        targetUsername: charlie.username,
        transaction: makeOnlineTx(alice, charlie, { id: charlieTxId, originalAmount: 10, signedAmount: -10 }),
      });
    expect(seedRes.status).toBe(200);
    expect(seedRes.body.transaction.id).toBe(charlieTxId);

    // 2. Colliding ID sent by Bob to Alice (cross-ledger collision with Charlie's existing tx)
    const collideRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, { id: charlieTxId, originalAmount: 11, signedAmount: -11 }),
      });
    expect(collideRes.status).toBe(200);
    expect(collideRes.body.transaction.id).not.toBe(charlieTxId);
    expect(collideRes.body.transaction.id).toMatch(TX_UUID_RE);

    // 3. Empty ID
    const emptyRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, { id: '   ', originalAmount: 12, signedAmount: -12 }),
      });
    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.transaction.id).toMatch(TX_UUID_RE);

    // 4. Oversized ID (129 chars — must be replaced because unified cap is 128)
    const oversizedId = `tx-${'a'.repeat(126)}`;
    expect(oversizedId.length).toBe(129);
    const overRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, { id: oversizedId, originalAmount: 13, signedAmount: -13 }),
      });
    expect(overRes.status).toBe(200);
    expect(overRes.body.transaction.id).not.toBe(oversizedId);
    expect(overRes.body.transaction.id).toMatch(TX_UUID_RE);

    // 5. tx_mirror_ prefix on both id and originalTxId (including uppercase TX_MIRROR_)
    const mirrorRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: `TX_MIRROR_spoof_${ts}`,
          originalTxId: `TX_MIRROR_fake_orig_${ts}`,
          originalAmount: 14,
          signedAmount: -14,
        }),
      });
    expect(mirrorRes.status).toBe(200);
    expect(mirrorRes.body.transaction.id).toMatch(TX_UUID_RE);
    expect(mirrorRes.body.transaction.originalTxId).toBeUndefined();

    // 6. Case-variant collision with Charlie's existing tx ID
    const caseCollideRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: charlieTxId.toUpperCase(),
          originalAmount: 15,
          signedAmount: -15,
        }),
      });
    expect(caseCollideRes.status).toBe(200);
    expect(caseCollideRes.body.transaction.id.toLowerCase()).not.toBe(charlieTxId.toLowerCase());
    expect(caseCollideRes.body.transaction.id).toMatch(TX_UUID_RE);

    // 7. Spoofed non-tx_mirror_ originalTxId on non-settlement request must be stripped
    const spoofOrigRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: `tx-spoof-orig-${ts}`,
          originalTxId: charlieTxId,
          originalAmount: 16,
          signedAmount: -16,
        }),
      });
    expect(spoofOrigRes.status).toBe(200);
    expect(spoofOrigRes.body.transaction.originalTxId).toBeUndefined();
  });

  it('create-online preserves original transaction.id on idempotencyKey replay', async () => {
    clearRateLimitFor(alice.user.id);
    clearRateLimitFor(charlie.user.id);
    const idempKey = `idemp-replay-${ts}`;
    const originalId = `tx-idemp-${ts}`;

    const first = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .set('x-bypass-cooldown', 'true')
      .set('x-idempotency-key', idempKey)
      .send({
        senderUserId: alice.user.id,
        senderUsername: alice.username,
        senderName: alice.user.name,
        targetUsername: charlie.username,
        transaction: makeOnlineTx(alice, charlie, { id: originalId, originalAmount: 19, signedAmount: -19 }),
      });
    expect(first.status).toBe(200);
    expect(first.body.transaction.id).toBe(originalId);

    const replay = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .set('x-bypass-cooldown', 'true')
      .set('x-idempotency-key', idempKey)
      .send({
        senderUserId: alice.user.id,
        senderUsername: alice.username,
        senderName: alice.user.name,
        targetUsername: charlie.username,
        transaction: makeOnlineTx(alice, charlie, { id: originalId, originalAmount: 19, signedAmount: -19 }),
      });
    expect(replay.status).toBe(200);
    expect(replay.body.isIdempotentReplay).toBe(true);
    expect(replay.body.transaction.id).toBe(originalId);
  });

  it('create-online prevents bypassing 409 active-settlement conflict by reusing pending settlement ID', async () => {
    clearRateLimitFor(alice.user.id);
    clearRateLimitFor(bob.user.id);

    const debtId = `tx-debt-settle-${ts}`;
    const debtCreate = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: alice.user.id,
        senderUsername: alice.username,
        senderName: alice.user.name,
        targetUsername: bob.username,
        transaction: makeOnlineTx(alice, bob, { id: debtId, originalAmount: 100, signedAmount: -100, remainingAmount: 100 }),
      });
    expect(debtCreate.status).toBe(200);

    const confirmDebt = await apiReq()
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ responderUsername: bob.username, senderUsername: alice.username, actionType: 'CONFIRM', transactionId: debtId });
    expect(confirmDebt.status).toBe(200);

    // Bob submits a pending settlement request
    const pendingSettleId = `tx-settle-pend-${ts}`;
    const settleReq = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: pendingSettleId,
          subType: 'SETTLEMENT',
          type: 'SETTLEMENT',
          isSettlementClaim: true,
          debtTransactionId: debtId,
          originalAmount: 40,
          signedAmount: -40,
        }),
      });
    expect(settleReq.status).toBe(200);
    expect(settleReq.body.transaction.id).toBe(pendingSettleId);

    // Reusing pendingSettleId MUST still hit 409 active settlement conflict!
    const bypassAttempt = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: pendingSettleId,
          subType: 'SETTLEMENT',
          type: 'SETTLEMENT',
          isSettlementClaim: true,
          debtTransactionId: debtId,
          originalAmount: 40,
          signedAmount: -40,
        }),
      });
    expect(bypassAttempt.status).toBe(409);
    expect(bypassAttempt.body.conflict).toBe(true);

    // Clean up pending settlement so subsequent tests are unaffected
    await apiReq()
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ responderUsername: alice.username, senderUsername: bob.username, actionType: 'REJECT', transactionId: pendingSettleId });

    // Confirm oversized tx-settle- ID generates a fresh tx-settle-<uuidv4>
    const overSettleRes = await apiReq()
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${bob.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        senderUserId: bob.user.id,
        senderUsername: bob.username,
        senderName: bob.user.name,
        targetUsername: alice.username,
        transaction: makeOnlineTx(bob, alice, {
          id: `tx-settle-${'s'.repeat(130)}`,
          subType: 'SETTLEMENT',
          type: 'SETTLEMENT',
          isSettlementClaim: true,
          debtTransactionId: debtId,
          originalAmount: 20,
          signedAmount: -20,
        }),
      });
    expect(overSettleRes.status).toBe(200);
    expect(overSettleRes.body.transaction.id).toMatch(SETTLE_UUID_RE);

    // Reject so Alice can perform a creditor waiver in the next test
    await apiReq()
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        responderUsername: alice.username,
        senderUsername: bob.username,
        actionType: 'REJECT',
        transactionId: overSettleRes.body.transaction.id,
      });
  });

  it('partial-repayment replaces oversized or colliding tx-waiver- IDs with fresh server tx-waiver-<uuidv4>', async () => {
    clearRateLimitFor(alice.user.id);
    const aliceTxs = await pullTransactions(alice);
    const debt = aliceTxs.find((t: any) => t.id === `tx-debt-settle-${ts}`);
    expect(debt).toBeTruthy();

    // 1. Oversized waiver ID (>128 chars) must be replaced
    const overWaiverId = `tx-waiver-${'w'.repeat(130)}`;
    const waive1 = await apiReq()
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        debtTransactionId: debt.id,
        payerUsername: alice.username,
        actorUsername: alice.username,
        paymentAmount: 5,
        paymentCurrency: 'USD',
        isCreditorWaiver: true,
        clientRepaymentId: `rep-waive-1-${ts}`,
        waiverTransaction: {
          id: overWaiverId,
          originalAmount: 5,
          signedAmount: 0,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
        },
      });
    expect(waive1.status).toBe(200);
    const afterWaive1 = await pullTransactions(alice);
    const createdWaiver1 = afterWaive1.find((t: any) => t.repaymentId === `rep-waive-1-${ts}`);
    expect(createdWaiver1).toBeTruthy();
    expect(createdWaiver1.id).not.toBe(overWaiverId);
    expect(createdWaiver1.id).toMatch(WAIVER_UUID_RE);

    // 2. Colliding waiver ID reusing createdWaiver1.id must be replaced with a distinct server tx-waiver-<uuidv4>
    const waive2 = await apiReq()
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({
        debtTransactionId: debt.id,
        payerUsername: alice.username,
        actorUsername: alice.username,
        paymentAmount: 5,
        paymentCurrency: 'USD',
        isCreditorWaiver: true,
        clientRepaymentId: `rep-waive-2-${ts}`,
        waiverTransaction: {
          id: createdWaiver1.id,
          originalAmount: 5,
          signedAmount: 0,
          originalCurrency: 'USD',
          flowType: 'YOU_PAID_THEM',
        },
      });
    expect(waive2.status).toBe(200);
    const afterWaive2 = await pullTransactions(alice);
    const createdWaiver2 = afterWaive2.find((t: any) => t.repaymentId === `rep-waive-2-${ts}`);
    expect(createdWaiver2).toBeTruthy();
    expect(createdWaiver2.id).not.toBe(createdWaiver1.id);
    expect(createdWaiver2.id).toMatch(WAIVER_UUID_RE);
  });

  it('create-direct & sync-direct-batch reject empty, >128, tx-settle-, and tx_mirror_ IDs (case-insensitive)', async () => {
    const badIds = [
      '',
      `tx-${'x'.repeat(126)}`,
      `tx-settle-bad-${ts}`,
      `TX-SETTLE-bad-${ts}`,
      `tx_mirror_bad_${ts}`,
      `TX_MIRROR_bad_${ts}`,
    ];
    for (const badId of badIds) {
      clearRateLimitFor(charlie.user.id);
      const res = await apiReq()
        .post('/api/transactions/create-direct')
        .set('Authorization', `Bearer ${charlie.token}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: charlie.user.id,
          accountId: charlie.user.id,
          username: charlie.username,
          mode: 'ONLINE',
          transaction: {
            id: badId,
            originalAmount: 10,
            signedAmount: -10,
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        });
      expect(res.status).toBe(400);
      expect(res.body.invalidTransactionId).toBe(true);
    }

    clearRateLimitFor(charlie.user.id);
    const batchRes = await apiReq()
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${charlie.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.username,
        mode: 'ONLINE',
        items: badIds.map((badId, idx) => ({
          opId: `op-bad-${idx}-${ts}`,
          accountId: charlie.user.id,
          transaction: {
            id: badId,
            originalAmount: 10 + idx,
            signedAmount: -(10 + idx),
            originalCurrency: 'USD',
            flowType: 'EXPENSE',
            isDirectCashflow: true,
            date: new Date().toISOString(),
          },
        })),
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.rejectedCount).toBe(badIds.length);
    expect(Array.isArray(batchRes.body.results)).toBe(true);
    expect(batchRes.body.results.length).toBe(badIds.length);
    for (const r of batchRes.body.results) {
      expect(r.status).toBe('REJECTED');
      expect(r.reasonCode).toBe('INVALID_TRANSACTION_ID');
    }
  });

  it('sync/backup, sync/backup-merge, and sync-batch drop invalid direct tx IDs while accepting valid direct UUID IDs', async () => {
    clearRateLimitFor(charlie.user.id);
    const mkDirect = (id: string, amt: number, originalTxId?: string) => ({
      id,
      ...(originalTxId ? { originalTxId } : {}),
      originalAmount: amt,
      signedAmount: -amt,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      settled: true,
      date: new Date().toISOString(),
      category: 'Test',
    });

    const validBackupId = `tx-valid-bkp-${ts}`;
    const badBackupMirror = `tx_mirror_bkp_${ts}`;
    const badBackupMirrorUpper = `TX_MIRROR_bkp_${ts}`;
    const badBackupSettle = `tx-settle-bkp-${ts}`;
    const badBackupSettleUpper = `TX-SETTLE-bkp_${ts}`;
    const badBackupOver = `tx-${'b'.repeat(130)}`;

    const bkpRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${charlie.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          mkDirect(validBackupId, 11),
          mkDirect(badBackupMirror, 12),
          mkDirect(badBackupMirrorUpper, 12),
          mkDirect(badBackupSettle, 13),
          mkDirect(badBackupSettleUpper, 13),
          mkDirect(badBackupOver, 14),
        ],
      });
    expect(bkpRes.status).toBe(200);

    // Without x-bypass-cooldown, two duplicate invalid direct txs must NOT trigger 429 duplicateBlocked
    const bkpInvalidOnlyRes = await apiReq()
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${charlie.token}`)
      .send({
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          mkDirect(`TX_MIRROR_dup_a_${ts}`, 77),
          mkDirect(`TX-SETTLE-dup_b_${ts}`, 77),
        ],
      });
    expect(bkpInvalidOnlyRes.status).toBe(200);

    const validMergeId = `tx-valid-mrg-${ts}`;
    const badMergeMirror = `tx_mirror_mrg_${ts}`;
    const badMergeSettle = `tx-settle-mrg-${ts}`;
    const mrgRes = await apiReq()
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${charlie.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: charlie.user.id,
        accountId: charlie.user.id,
        username: charlie.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          mkDirect(validMergeId, 21),
          mkDirect(badMergeMirror, 22),
          mkDirect(badMergeSettle, 23),
        ],
      });
    expect(mrgRes.status).toBe(200);

    const validBatchId = `tx-valid-bat-${ts}`;
    const badBatchMirror = `tx_mirror_bat_${ts}`;
    const badBatchSettle = `tx-settle-bat-${ts}`;
    const badBatchOrig = `tx-orig-bat-${ts}`;
    const batRes = await apiReq()
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${charlie.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        batchId: `batch-id-sec-${ts}`,
        chunkIndex: 0,
        totalChunks: 1,
        userId: charlie.user.id,
        accountId: charlie.user.id,
        transactionsChunk: [
          mkDirect(validBatchId, 31),
          mkDirect(badBatchMirror, 32),
          mkDirect(badBatchSettle, 33),
          mkDirect(badBatchOrig, 34, `tx_mirror_bad_orig_${ts}`),
        ],
      });
    expect(batRes.status).toBe(200);

    // Sending the same validBatchId with surrounding whitespace must NOT create a duplicate entry
    const batTrimRes = await apiReq()
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${charlie.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({
        batchId: `batch-id-trim-${ts}`,
        chunkIndex: 0,
        totalChunks: 1,
        userId: charlie.user.id,
        accountId: charlie.user.id,
        transactionsChunk: [mkDirect(`  ${validBatchId}  `, 31)],
      });
    expect(batTrimRes.status).toBe(200);

    const charlieTxs = await pullTransactions(charlie);
    const ids = new Set(charlieTxs.map((t: any) => t.id));
    expect(ids.has(validBackupId)).toBe(true);
    expect(ids.has(validMergeId)).toBe(true);
    expect(ids.has(validBatchId)).toBe(true);
    expect(charlieTxs.filter((t: any) => String(t.id || '').trim() === validBatchId).length).toBe(1);
    for (const forbidden of [
      badBackupMirror,
      badBackupMirrorUpper,
      badBackupSettle,
      badBackupSettleUpper,
      badBackupOver,
      badBackupOver.slice(0, 128),
      badMergeMirror,
      badMergeSettle,
      badBatchMirror,
      badBatchSettle,
      badBatchOrig,
      `TX_MIRROR_dup_a_${ts}`,
      `TX-SETTLE-dup_b_${ts}`,
    ]) {
      expect(ids.has(forbidden)).toBe(false);
    }
  });
});
