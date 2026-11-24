import request from 'supertest';
import {
  app,
  hasValidCreditorSettlementApproval,
} from '../api/index.ts';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-Test'): Promise<string> {
  const ch = await request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const vr = await request(app)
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

async function createUser(prefix: string, seed: number, verifyEmail = true) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
    .send({
      name: `Name ${prefix} ${seed}`,
      username,
      email,
      password,
      botToken,
    });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  if (verifyEmail) {
    const otpReq = await request(app)
      .post('/api/auth/send-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ userId: user.id, email });
    expect(otpReq.status).toBe(200);
    const otpConf = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ userId: user.id, email, otp: otpReq.body.code });
    expect(otpConf.status).toBe(200);
    user.emailVerified = true;
  }

  return { user, token, email, username, password };
}

async function makeFriends(
  a: Awaited<ReturnType<typeof createUser>>,
  b: Awaited<ReturnType<typeof createUser>>
) {
  const fr = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ senderUsername: a.username, targetUsername: b.username });
  expect([200, 201]).toContain(fr.status);
  const frId = fr.body.request?.id || fr.body.id;
  const resp = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({ requestId: frId, action: 'ACCEPT', username: b.username });
  expect(resp.status).toBe(200);
}

async function createConfirmedBilateralDebt(
  creditor: Awaited<ReturnType<typeof createUser>>,
  debtor: Awaited<ReturnType<typeof createUser>>,
  txId: string,
  amount = 100,
  currency = 'USD'
) {
  const createRes = await request(app)
    .post('/api/transactions/create-online')
    .set('Authorization', `Bearer ${creditor.token}`)
    .send({
      senderUserId: creditor.user.id,
      senderUsername: creditor.username,
      targetUsername: debtor.username,
      transaction: {
        id: txId,
        contactName: debtor.username,
        flowType: 'YOU_GAVE_THEM',
        signedAmount: -Math.abs(amount),
        originalAmount: Math.abs(amount),
        originalCurrency: currency,
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        note: `Debt ${txId}`,
      },
    });
  expect(createRes.status).toBe(200);

  const acceptRes = await request(app)
    .post('/api/transactions/respond-online')
    .set('Authorization', `Bearer ${debtor.token}`)
    .send({
      transactionId: txId,
      senderUsername: creditor.username,
      responderUsername: debtor.username,
      actionType: 'ACCEPT',
    });
  expect(acceptRes.status).toBe(200);
}

describe('FairShare 10-Point Deep Security Audit Fixes', () => {
  const seed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({});
  });

  // =========================================================================
  // [Vuln #1] Forged pendingSettlement / pendingExtension in sync & settlement creditor approval
  // =========================================================================
  it('[Vuln #1] strips forged pendingSettlement/pendingExtension across sync routes and validates creditor approvedBy on settlement', async () => {
    const [creditor, debtor, outsider] = await Promise.all([
      createUser('v1cred', seed + 1),
      createUser('v1debt', seed + 2),
      createUser('v1out', seed + 3),
    ]);
    await makeFriends(creditor, debtor);
    const txId = `tx_v1_${seed}`;
    await createConfirmedBilateralDebt(creditor, debtor, txId, 100, 'USD');

    // Debtor tries to inject forged pendingSettlement & pendingExtension via /api/sync/backup
    const backupForgeRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        userId: debtor.user.id,
        accountId: debtor.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: txId,
            originalTxId: txId,
            senderUsername: creditor.username,
            targetUsername: debtor.username,
            contactName: creditor.username,
            signedAmount: 100,
            originalAmount: 100,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            pendingSettlement: {
              status: 'APPROVED',
              approvedBy: debtor.username,
              approvedAt: new Date().toISOString(),
            },
            pendingExtension: {
              status: 'APPROVED',
              requestedDueDate: '2030-01-01',
            },
          },
        ],
      });
    expect(backupForgeRes.status).toBe(200);

    // Ensure sync/backup stripped forged pendingSettlement & pendingExtension
    const restoreDebtor = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${debtor.token}`)
      .query({ userId: debtor.user.id, accountId: debtor.user.id, mode: 'ONLINE' });
    expect(restoreDebtor.status).toBe(200);
    const syncedTx = (restoreDebtor.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(syncedTx).toBeTruthy();
    expect(syncedTx.pendingSettlement).toBeUndefined();
    expect(syncedTx.pendingExtension).toBeUndefined();

    // Also test backup-merge strips pendingSettlement & pendingExtension in storage
    const mergeForgeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        userId: debtor.user.id,
        accountId: debtor.user.id,
        mode: 'ONLINE',
        transactions: [
          {
            id: txId,
            originalTxId: txId,
            senderUsername: creditor.username,
            targetUsername: debtor.username,
            signedAmount: 100,
            originalAmount: 100,
            originalCurrency: 'USD',
            pendingSettlement: { status: 'APPROVED', approvedBy: debtor.username },
            pendingExtension: { status: 'APPROVED' },
          },
        ],
      });
    expect(mergeForgeRes.status).toBe(200);

    const afterMergeRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${debtor.token}`)
      .query({ userId: debtor.user.id, accountId: debtor.user.id, mode: 'ONLINE' });
    const mergedDebtorTx = (afterMergeRestore.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(mergedDebtorTx).toBeTruthy();
    expect(mergedDebtorTx.pendingSettlement).toBeUndefined();
    expect(mergedDebtorTx.pendingExtension).toBeUndefined();

    // Also test sync-batch with valid chunk format strips pendingSettlement & pendingExtension in storage
    const batchForgeRes = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        userId: debtor.user.id,
        accountId: debtor.user.id,
        batchId: `v1_batch_${seed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: txId,
            originalTxId: txId,
            senderUsername: creditor.username,
            targetUsername: debtor.username,
            signedAmount: 100,
            originalAmount: 100,
            originalCurrency: 'USD',
            pendingSettlement: { status: 'APPROVED', approvedBy: debtor.username },
            pendingExtension: { status: 'APPROVED' },
          },
        ],
      });
    expect(batchForgeRes.status).toBe(200);
    expect(batchForgeRes.body.batchComplete).toBe(true);

    const afterBatchRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${debtor.token}`)
      .query({ userId: debtor.user.id, accountId: debtor.user.id, mode: 'ONLINE' });
    const batchedDebtorTx = (afterBatchRestore.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(batchedDebtorTx).toBeTruthy();
    expect(batchedDebtorTx.pendingSettlement).toBeUndefined();
    expect(batchedDebtorTx.pendingExtension).toBeUndefined();

    // All 4 settlement endpoints must STILL reject debtor after forged sync attempts (403 debtorDirectSettleForbidden)
    const prSelf = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: txId,
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 40,
        currency: 'USD',
      });
    expect(prSelf.status).toBe(403);
    expect(prSelf.body.debtorDirectSettleForbidden).toBe(true);

    const settleSelf = await request(app)
      .post('/api/ledger/settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ transactionId: txId, payerUsername: debtor.username });
    expect(settleSelf.status).toBe(403);
    expect(settleSelf.body.debtorDirectSettleForbidden).toBe(true);

    const multiSelf = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 40,
        debtTransactionIds: [txId],
      });
    expect(multiSelf.status).toBe(403);
    expect(multiSelf.body.debtorDirectSettleForbidden).toBe(true);

    const triSelf = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'USD',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'USD',
        paymentAmountInB: 40,
        payerUsername: debtor.username,
      });
    expect(triSelf.status).toBe(403);
    expect(triSelf.body.debtorDirectSettleForbidden).toBe(true);

    // Direct verification of hasValidCreditorSettlementApproval:
    // Rejects missing approvedBy, self-approval by debtor, or outsider approvedBy; accepts verified creditor approvedBy
    const baseDebtorTx = {
      id: txId,
      senderUsername: creditor.username,
      senderUserId: creditor.user.id,
      targetUsername: debtor.username,
      targetUserId: debtor.user.id,
      signedAmount: 100,
    };
    expect(
      await hasValidCreditorSettlementApproval(
        { ...baseDebtorTx, pendingSettlement: { status: 'APPROVED' } },
        baseDebtorTx,
        debtor.user,
        false,
        false
      )
    ).toBe(false);
    expect(
      await hasValidCreditorSettlementApproval(
        { ...baseDebtorTx, pendingSettlement: { status: 'APPROVED', approvedBy: debtor.username, approvedByUserId: debtor.user.id } },
        baseDebtorTx,
        debtor.user,
        false,
        false
      )
    ).toBe(false);
    expect(
      await hasValidCreditorSettlementApproval(
        { ...baseDebtorTx, pendingSettlement: { status: 'APPROVED', approvedBy: outsider.username, approvedByUserId: outsider.user.id } },
        baseDebtorTx,
        debtor.user,
        false,
        false
      )
    ).toBe(false);
    // Reject mixed spoofed pair where approvedBy matches creditor username but approvedByUserId belongs to outsider
    expect(
      await hasValidCreditorSettlementApproval(
        { ...baseDebtorTx, pendingSettlement: { status: 'APPROVED', approvedBy: creditor.username, approvedByUserId: outsider.user.id } },
        baseDebtorTx,
        debtor.user,
        false,
        false
      )
    ).toBe(false);
    expect(
      await hasValidCreditorSettlementApproval(
        { ...baseDebtorTx, pendingSettlement: { status: 'APPROVED', approvedBy: creditor.username, approvedByUserId: creditor.user.id } },
        baseDebtorTx,
        debtor.user,
        false,
        false
      )
    ).toBe(true);

    // Verify debtor ledger remained unsettled after all 4 blocked settlement attempts
    const preLegitRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${debtor.token}`)
      .query({ userId: debtor.user.id, accountId: debtor.user.id, mode: 'ONLINE' });
    const preLegitTx = (preLegitRestore.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    expect(preLegitTx).toBeTruthy();
    expect(preLegitTx.settled).not.toBe(true);

    // Genuine creditor direct partial-repayment succeeds (200)
    const prLegit = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: txId,
        actorUsername: creditor.username,
        counterpartyUsername: debtor.username,
        paymentAmount: 40,
        currency: 'USD',
      });
    expect(prLegit.status).toBe(200);
    expect(prLegit.body.remainingAmount).toBe(60);
  });

  // =========================================================================
  // [Vuln #2] Client custom id/userId ignored in registration endpoints
  // =========================================================================
  it('[Vuln #2] ignores client-supplied id/userId in registration and forces server-generated usr-* IDs', async () => {
    const victim = await createUser('v2vic', seed + 10);
    const bot1 = await getBotToken();
    const attackerUsername = `v2att1_${seed}`;
    const regInit = await request(app)
      .post('/api/auth/register-init')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        id: victim.user.id,
        userId: victim.user.id,
        name: 'Attacker One',
        username: attackerUsername,
        email: `${attackerUsername}@example.com`,
        password: 'Str0ng!Password123',
        botToken: bot1,
      });
    expect(regInit.status).toBe(201);
    expect(regInit.body.user.id).not.toBe(victim.user.id);
    expect(regInit.body.user.id).toMatch(/^usr-/);

    // Legacy /api/auth/register endpoint is strictly disabled with 403 Forbidden
    const bot2 = await getBotToken();
    const attacker2Username = `v2att2_${seed}`;
    const regLegacy = await request(app)
      .post('/api/auth/register')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        id: 'custom_admin_id_999',
        userId: victim.username,
        name: 'Attacker Two',
        username: attacker2Username,
        email: `${attacker2Username}@example.com`,
        password: 'Str0ng!Password123',
        botToken: bot2,
      });
    expect(regLegacy.status).toBe(403);

    // Second /api/auth/register-init with arbitrary custom id/userId also ignores client IDs
    const bot3 = await getBotToken();
    const regCustom = await request(app)
      .post('/api/auth/register-init')
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        id: 'custom_admin_id_999',
        userId: victim.username,
        name: 'Attacker Three',
        username: attacker2Username,
        email: `${attacker2Username}@example.com`,
        password: 'Str0ng!Password123',
        botToken: bot3,
      });
    expect(regCustom.status).toBe(201);
    expect(regCustom.body.user.id).not.toBe('custom_admin_id_999');
    expect(regCustom.body.user.id).not.toBe(victim.username);
    expect(regCustom.body.user.id).toMatch(/^usr-/);

    // Confirm victim's stored account remained completely intact and distinct from attacker's account
    const [vicMe, attMe] = await Promise.all([
      request(app).get('/api/auth/me').set('Authorization', `Bearer ${victim.token}`),
      request(app).get('/api/auth/me').set('Authorization', `Bearer ${regInit.body.token}`),
    ]);
    expect(vicMe.status).toBe(200);
    expect(vicMe.body.user.id).toBe(victim.user.id);
    expect(vicMe.body.user.username).toBe(victim.username);
    expect(attMe.status).toBe(200);
    expect(attMe.body.user.id).toBe(regInit.body.user.id);
    expect(attMe.body.user.id).not.toBe(victim.user.id);
  });

  // =========================================================================
  // [Vuln #3] Pre-confirmed / immutable injection in POST /api/transactions/create-online
  // =========================================================================
  it('[Vuln #3] forces PENDING_APPROVAL/unsettled/mutable on create-online and rejects direct tx flags', async () => {
    const [uA, uB] = await Promise.all([
      createUser('v3a', seed + 20),
      createUser('v3b', seed + 21),
    ]);
    await makeFriends(uA, uB);

    // Direct flags rejected with 400
    const directRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: `tx_v3_dir_${seed}`,
          flowType: 'EXPENSE',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          isDirectDebt: true,
          mode: 'ONLINE',
        },
      });
    expect(directRes.status).toBe(400);

    const directCashflowRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: `tx_v3_dircf_${seed}`,
          flowType: 'EXPENSE',
          signedAmount: -30,
          originalAmount: 30,
          originalCurrency: 'USD',
          isDirectCashflow: true,
          mode: 'ONLINE',
        },
      });
    expect(directCashflowRes.status).toBe(400);

    // Unsupported currency on create-online rejected with 400 invalidCurrency
    const badCurrCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: `tx_v3_badcurr_${seed}`,
          contactName: uB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'FAKECOIN',
          mode: 'ONLINE',
        },
      });
    expect(badCurrCreate.status).toBe(400);
    expect(badCurrCreate.body.invalidCurrency).toBe(true);

    // Forged CONFIRMED, settled, isImmutable, confirmedBy, remainingAmount: 0, repaymentHistory stripped and forced PENDING_APPROVAL
    const txId = `tx_v3_forged_${seed}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: txId,
          contactName: uB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -120,
          originalAmount: 120,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'CONFIRMED',
          settled: true,
          isImmutable: true,
          remainingAmount: 0,
          repaymentHistory: [{ repaymentId: 'forged_rep', amount: 120 }],
          confirmedBy: uB.username,
          pendingSettlement: { status: 'APPROVED', approvedBy: uB.username },
        },
      });
    expect(createRes.status).toBe(200);
    expect(createRes.body.transaction.status).toBe('PENDING_APPROVAL');
    expect(createRes.body.transaction.settled).toBe(false);
    expect(createRes.body.transaction.isImmutable).toBe(false);
    expect(createRes.body.transaction.confirmedBy).toBeUndefined();
    expect(createRes.body.transaction.pendingSettlement).toBeUndefined();
    expect(createRes.body.transaction.remainingAmount).toBeUndefined();
    expect(createRes.body.transaction.repaymentHistory).toBeUndefined();

    const [senderRestore, targetRestore] = await Promise.all([
      request(app)
        .get('/api/sync/restore')
        .set('Authorization', `Bearer ${uA.token}`)
        .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' }),
      request(app)
        .get('/api/sync/restore')
        .set('Authorization', `Bearer ${uB.token}`)
        .query({ userId: uB.user.id, accountId: uB.user.id, mode: 'ONLINE' }),
    ]);
    const senderCopy = (senderRestore.body.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
    const mirrored = (targetRestore.body.transactions || []).find((t: any) => t.originalTxId === txId || t.id === txId);
    for (const copy of [senderCopy, mirrored]) {
      expect(copy).toBeTruthy();
      expect(copy.status).toBe('PENDING_APPROVAL');
      expect(copy.settled).toBe(false);
      expect(copy.isImmutable).toBe(false);
      expect(copy.confirmedBy).toBeUndefined();
      expect(copy.pendingSettlement).toBeUndefined();
      expect(copy.remainingAmount).toBeUndefined();
      expect(copy.repaymentHistory).toBeUndefined();
    }

    // Confirming via respond-online + partial repayment retains full 120 original balance (spoofed remainingAmount: 0 was neutralized)
    const acceptForged = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        transactionId: txId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });
    expect(acceptForged.status).toBe(200);
    const partialAfterAccept = await request(app)
      .post('/api/transactions/partial-repayment')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        debtTransactionId: txId,
        actorUsername: uA.username,
        counterpartyUsername: uB.username,
        paymentAmount: 20,
        currency: 'USD',
      });
    expect(partialAfterAccept.status).toBe(200);
    expect(partialAfterAccept.body.remainingAmount).toBe(100);
  });

  // =========================================================================
  // [Vuln #4] Mutual friendship & dual-ledger confirmed debt checks in POST /api/debts/netting
  // =========================================================================
  it('[Vuln #4] blocks netting for non-friends and single-ledger/direct debts while permitting confirmed mutual debts', async () => {
    const [uA, uB, stranger] = await Promise.all([
      createUser('v4a', seed + 30),
      createUser('v4b', seed + 31),
      createUser('v4str', seed + 32),
    ]);

    // 1. Non-friends rejected with 403 notFriends
    const nonFriendNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userA: uA.username, userB: stranger.username, currency: 'USD' });
    expect(nonFriendNet.status).toBe(403);
    expect(nonFriendNet.body.notFriends).toBe(true);

    // 2. Friends with only local/direct spoofed debt or single-ledger debt rejected with 400
    await makeFriends(uA, uB);
    await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: `tx_v4_fake_${seed}`,
            senderUsername: uA.username,
            targetUsername: uB.username,
            contactName: uB.username,
            signedAmount: -90,
            originalAmount: 90,
            originalCurrency: 'USD',
            mode: 'ONLINE',
            status: 'CONFIRMED',
            isDirectDebt: true,
          },
        ],
      });

    const singleLedgerNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userA: uA.username, userB: uB.username, currency: 'USD' });
    expect(singleLedgerNet.status).toBe(400);

    // 3. Real mutually confirmed bilateral debts in both directions succeed (200)
    await createConfirmedBilateralDebt(uA, uB, `tx_v4_ab_${seed}`, 100, 'USD');
    await createConfirmedBilateralDebt(uB, uA, `tx_v4_ba_${seed}`, 40, 'USD');

    const okNet = await request(app)
      .post('/api/debts/netting')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userA: uA.username, userB: uB.username, currency: 'USD' });
    expect(okNet.status).toBe(200);
    expect(okNet.body.success).toBe(true);
    expect(okNet.body.offsetAmount).toBe(40);
    expect(okNet.body.netBalance).toBe(60);
    expect(okNet.body.netDebtor).toBe(uB.username);

    // Verify netted ledger balances persisted accurately (ba=40 settled, ab=100 reduced to 60 remaining)
    const afterNetRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const txAB = (afterNetRestore.body.transactions || []).find((t: any) => t.id === `tx_v4_ab_${seed}` || t.originalTxId === `tx_v4_ab_${seed}`);
    const txBA = (afterNetRestore.body.transactions || []).find((t: any) => t.id === `tx_v4_ba_${seed}` || t.originalTxId === `tx_v4_ba_${seed}`);
    expect(txBA?.settled).toBe(true);
    expect(txAB?.remainingAmount).toBe(60);
  });

  // =========================================================================
  // [Vuln #5] Currency-change unilateral bypass in POST /api/transactions/modify-debt
  // =========================================================================
  it('[Vuln #5] prevents unilateral currency switch in modify-debt and rejects unknown currencies', async () => {
    const [creditor, debtor] = await Promise.all([
      createUser('v5cred', seed + 40),
      createUser('v5debt', seed + 41),
    ]);
    await makeFriends(creditor, debtor);
    const txId = `tx_v5_${seed}`;
    await createConfirmedBilateralDebt(creditor, debtor, txId, 100, 'EUR');

    // Invalid currency -> 400
    const badCurr = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        transactionId: txId,
        actorUsername: creditor.username,
        counterpartyUsername: debtor.username,
        newAmount: 90,
        currency: 'FAKESCAM',
        actionType: 'PROPOSE_OR_APPLY',
      });
    expect(badCurr.status).toBe(400);
    expect(badCurr.body.invalidCurrency).toBe(true);

    // Creditor tries switching 100 EUR -> 99 KWD (nominally smaller number, much higher real USD value)
    // Must NOT apply immediately; must require debtor approval!
    const switchCurr = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        transactionId: txId,
        actorUsername: creditor.username,
        counterpartyUsername: debtor.username,
        newAmount: 99,
        currency: 'KWD',
        actionType: 'PROPOSE_OR_APPLY',
        reason: 'Currency change test',
      });
    expect(switchCurr.status).toBe(200);
    expect(switchCurr.body.appliedImmediately).toBe(false);
    expect(switchCurr.body.requiresApproval).toBe(true);
    expect(switchCurr.body.pendingAmountModification).toBeTruthy();
    expect(switchCurr.body.pendingAmountModification.previousCurrency).toBe('EUR');
    expect(switchCurr.body.pendingAmountModification.currency).toBe('KWD');
    expect(switchCurr.body.pendingAmountModification.deltaAmount).toBeGreaterThan(0);

    // Reject pending proposal, then creditor decreases in same currency (100 EUR -> 70 EUR) -> applies immediately
    await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: txId,
        actorUsername: debtor.username,
        counterpartyUsername: creditor.username,
        actionType: 'REJECT',
      });

    const sameCurrDecrease = await request(app)
      .post('/api/transactions/modify-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        transactionId: txId,
        actorUsername: creditor.username,
        counterpartyUsername: debtor.username,
        newAmount: 70,
        currency: 'EUR',
        actionType: 'PROPOSE_OR_APPLY',
      });
    expect(sameCurrDecrease.status).toBe(200);
    expect(sameCurrDecrease.body.appliedImmediately).toBe(true);
    expect(sameCurrDecrease.body.remainingAmount).toBe(70);
  });

  // =========================================================================
  // [Vuln #6] Forged debtCurrency rejected in POST /api/transactions/tri-currency-settle
  // =========================================================================
  it('[Vuln #6] rejects forged or unsupported currencies in tri-currency-settle and enforces server debt currency', async () => {
    const [creditor, debtor] = await Promise.all([
      createUser('v6cred', seed + 50),
      createUser('v6debt', seed + 51),
    ]);
    await makeFriends(creditor, debtor);
    const txId = `tx_v6_${seed}`;
    await createConfirmedBilateralDebt(creditor, debtor, txId, 100, 'USD');

    // Unsupported currency -> 400
    const unknownCurr = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'USD',
        settlementCurrency: 'FAKECOIN',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 50,
      });
    expect(unknownCurr.status).toBe(400);
    expect(unknownCurr.body.invalidCurrency).toBe(true);

    // Mismatched client debtCurrency (claims KWD on a USD debt) -> 400 currencyMismatch
    const mismatchCurr = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'KWD',
        settlementCurrency: 'USD',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 50,
      });
    expect(mismatchCurr.status).toBe(400);
    expect(mismatchCurr.body.currencyMismatch).toBe(true);
    expect(mismatchCurr.body.expectedCurrency).toBe('USD');

    // Matching debtCurrency succeeds (200)
    const okTri = await request(app)
      .post('/api/transactions/tri-currency-settle')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        debtTransactionId: txId,
        debtCurrency: 'USD',
        settlementCurrency: 'EUR',
        accountLedgerCurrency: 'SAR',
        paymentAmountInB: 46, // ~50 USD (EUR ref rate 0.92)
      });
    expect(okTri.status).toBe(200);
    expect(okTri.body.success).toBe(true);
    expect(okTri.body.currencyA).toBe('USD');
  });

  // =========================================================================
  // [Vuln #7] Mixed-identifier / responder spoofing on friend endpoints
  // =========================================================================
  it('[Vuln #7] blocks mixed-identifier conflicts on friends/requests, friends/respond, and friends/status', async () => {
    const [uA, uB] = await Promise.all([
      createUser('v7a', seed + 60),
      createUser('v7b', seed + 61),
    ]);

    const fr = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ senderUsername: uA.username, targetUsername: uB.username });
    expect([200, 201]).toContain(fr.status);
    const frId = fr.body.request?.id || fr.body.id;

    // Mixed senderUserId + attacker username on POST /api/friends/send-request -> 403
    const sendConflict = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ senderUserId: uB.user.id, senderUsername: uA.username, targetUsername: uB.username });
    expect(sendConflict.status).toBe(403);

    // Mixed userId + victim username on GET /api/friends/requests -> 403
    const reqConflict = await request(app)
      .get('/api/friends/requests')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, username: uB.username });
    expect(reqConflict.status).toBe(403);

    // Querying victim username directly without userId on GET /api/friends/requests -> 403
    const reqOtherUser = await request(app)
      .get('/api/friends/requests')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ username: uB.username });
    expect(reqOtherUser.status).toBe(403);

    // Mixed userId + victim username on GET /api/friends/status -> 403
    const statusConflict = await request(app)
      .get('/api/friends/status')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, username: uB.username });
    expect(statusConflict.status).toBe(403);

    // Mismatched username vs responderUsername on POST /api/friends/respond -> 403
    const respMismatch = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        requestId: frId,
        action: 'ACCEPT',
        username: uA.username,
        responderUsername: uB.username,
      });
    expect(respMismatch.status).toBe(403);

    // Valid responder completes accept cleanly
    const respOk = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        requestId: frId,
        action: 'ACCEPT',
        username: uB.username,
      });
    expect(respOk.status).toBe(200);
  });

  // =========================================================================
  // [Vuln #8] Hardening POST /api/sync/accounts (validation, no direct email swap, server IDs)
  // =========================================================================
  it('[Vuln #8] validates formats, blocks direct email change, and assigns server IDs on /api/sync/accounts', async () => {
    const u = await createUser('v8u', seed + 70);

    // Rejects invalid username format
    const badUser = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: u.user.id,
        accounts: [
          {
            id: u.user.id,
            username: 'bad user!@#',
            email: u.email,
            name: 'Valid Name',
          },
        ],
      });
    expect(badUser.status).toBe(400);

    // Blocks direct email change on existing account (requiresEmailOtpVerification)
    const emailChangeRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: u.user.id,
        accounts: [
          {
            id: u.user.id,
            username: u.username,
            email: `new_hijack_${seed}@example.com`,
            name: u.user.name,
          },
        ],
      });
    expect(emailChangeRes.status).toBe(400);
    expect(emailChangeRes.body.requiresEmailOtpVerification).toBe(true);

    // Same-owner sync with spoofed new sub-account ID assigns usr-* server ID & strips secrets
    const subUser = `v8sub_${seed}`;
    const validSync = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${u.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .set('x-bypass-cooldown', 'true')
      .send({
        userId: u.user.id,
        accounts: [
          {
            id: u.user.id,
            username: u.username,
            email: u.email,
            name: u.user.name,
          },
          {
            id: 'forged_sub_id_123',
            username: subUser,
            email: `${subUser}@example.com`,
            name: 'Sub Account',
          },
        ],
      });
    expect(validSync.status).toBe(200);
    const createdSub = (validSync.body.accounts || []).find((a: any) => a.username === subUser);
    expect(createdSub).toBeTruthy();
    expect(createdSub.id).not.toBe('forged_sub_id_123');
    expect(createdSub.id).toMatch(/^usr-/);
    expect(createdSub.passwordHash).toBeUndefined();
  });

  // =========================================================================
  // [Vuln #9] signedAmount spoofing & currency validation on edit-direct & edit-pending
  // =========================================================================
  it('[Vuln #9] ignores spoofed signedAmount in edit-direct and rejects invalid currencies in edit-direct and edit-pending', async () => {
    const [uA, uB] = await Promise.all([
      createUser('v9a', seed + 80),
      createUser('v9b', seed + 81),
    ]);
    await makeFriends(uA, uB);

    // Seed a direct cashflow transaction via sync/backup
    const dirTxId = `tx_v9_dir_${seed}`;
    const seedDirRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        walletCash: 500,
        contacts: [],
        transactions: [
          {
            id: dirTxId,
            contactId: 'direct_local',
            contactName: 'Coffee Shop',
            flowType: 'EXPENSE',
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: true,
          },
        ],
      });
    expect(seedDirRes.status).toBe(200);

    // Reject unknown currency in edit-direct
    const badCurrDir = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        transactionId: dirTxId,
        updates: {
          originalAmount: 50,
          originalCurrency: 'INVALIDCURR',
        },
      });
    expect(badCurrDir.status).toBe(400);
    expect(badCurrDir.body.invalidCurrency).toBe(true);

    // Attacker sends EXPENSE 50 USD but tries to spoof signedAmount: +999999 to inflate walletCash!
    const spoofEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        transactionId: dirTxId,
        updates: {
          originalAmount: 50,
          originalCurrency: 'USD',
          flowType: 'EXPENSE',
          signedAmount: 999999,
        },
      });
    expect(spoofEdit.status).toBe(200);
    expect(spoofEdit.body.walletCash).toBe(470); // 500 + (-50 - (-20)) = 470, NOT +999999

    const restored = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const editedTx = (restored.body.transactions || []).find((t: any) => t.id === dirTxId);
    expect(editedTx).toBeTruthy();
    expect(editedTx.signedAmount).toBe(-50);

    // Pending tx currency validation on edit-pending
    const pendTxId = `tx_v9_pend_${seed}`;
    const createPendRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: pendTxId,
          contactName: uB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -30,
          originalAmount: 30,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createPendRes.status).toBe(200);

    const badCurrPend = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: pendTxId,
        senderUsername: uA.username,
        newAmount: 40,
        newCurrency: 'NOTACURRENCY',
      });
    expect(badCurrPend.status).toBe(400);
    expect(badCurrPend.body.invalidCurrency).toBe(true);

    // Valid currency on edit-pending succeeds (200)
    const okCurrPend = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: pendTxId,
        senderUsername: uA.username,
        newAmount: 40,
        newCurrency: 'EUR',
      });
    expect(okCurrPend.status).toBe(200);
  });

  // =========================================================================
  // [Vuln #10] 24h freeze + PIN/Biometric step-up coverage across sensitive routes
  // =========================================================================
  it('[Vuln #10] enforces 24h freeze and step-up verification across email-change, 2FA, sync/accounts, create-online, respond-online, edit-pending, and extend-debt', async () => {
    const [uA, uB] = await Promise.all([
      createUser('v10a', seed + 90),
      createUser('v10b', seed + 91),
    ]);
    await makeFriends(uA, uB);

    // Configure security PIN on uA via update-profile
    const pinRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        pinCode: '2468',
        securityLockType: 'pin',
      });
    expect(pinRes.status).toBe(200);

    // 1. Step-up required when PIN is configured on create-online, edit-pending, extend-debt, send-email-change-otp, verify-email-change, and respond-online
    const noStepEmailOtp = await request(app)
      .post('/api/auth/send-email-change-otp')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, newEmail: `v10new_${seed}@example.com` });
    expect(noStepEmailOtp.status).toBe(403);
    expect(noStepEmailOtp.body.stepUpRequired).toBe(true);

    const noStepEmailVerify = await request(app)
      .post('/api/auth/verify-email-change')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, newEmail: `v10new_${seed}@example.com`, otp: '123456' });
    expect(noStepEmailVerify.status).toBe(403);
    expect(noStepEmailVerify.body.stepUpRequired).toBe(true);

    const stepEmail = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, action: 'CHANGE_EMAIL', pinCode: '2468' });
    expect(stepEmail.status).toBe(200);
    expect(stepEmail.body.stepUpToken).toBeTruthy();

    const stepCreate = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, action: 'CREATE_TRANSACTION', pinCode: '2468' });
    expect(stepCreate.status).toBe(200);

    const datedTxId = `tx_v10_dated_${seed}`;
    const futureDue = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const noStepCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: datedTxId,
          contactName: uB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          dueDate: futureDue,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(noStepCreate.status).toBe(403);
    expect(noStepCreate.body.stepUpRequired).toBe(true);

    const okCreate = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        stepUpToken: stepCreate.body.stepUpToken,
        transaction: {
          id: datedTxId,
          contactName: uB.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -50,
          originalAmount: 50,
          originalCurrency: 'USD',
          dueDate: futureDue,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(okCreate.status).toBe(200);

    const noStepEditPend = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ transactionId: datedTxId, senderUsername: uA.username, newAmount: 55 });
    expect(noStepEditPend.status).toBe(403);
    expect(noStepEditPend.body.stepUpRequired).toBe(true);

    const stepEditPend = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, action: 'EDIT_TRANSACTION', pinCode: '2468' });
    expect(stepEditPend.status).toBe(200);

    const okEditPend = await request(app)
      .post('/api/transactions/edit-pending')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: datedTxId,
        senderUsername: uA.username,
        newAmount: 55,
        stepUpToken: stepEditPend.body.stepUpToken,
      });
    expect(okEditPend.status).toBe(200);

    // uB accepts datedTxId, then uA tests respond-online step-up via an incoming tx from uB
    const acceptB = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        transactionId: datedTxId,
        senderUsername: uA.username,
        responderUsername: uB.username,
        actionType: 'ACCEPT',
      });
    expect(acceptB.status).toBe(200);

    const extNoStep = await request(app)
      .post('/api/transactions/extend-debt')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: datedTxId,
        requestedBy: uA.username,
        counterpartyUsername: uB.username,
        actionType: 'PROPOSE_OR_APPLY',
        newDueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
      });
    expect(extNoStep.status).toBe(403);
    expect(extNoStep.body.stepUpRequired).toBe(true);

    // uB sends two txs to uA (one used to test respond-online step-up, one used under 24h freeze)
    const incomingTxId = `tx_v10_in_${seed}`;
    const incomingFreezeTxId = `tx_v10_infrz_${seed}`;
    const inRes1 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        senderUserId: uB.user.id,
        senderUsername: uB.username,
        targetUsername: uA.username,
        transaction: {
          id: incomingTxId,
          contactName: uA.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(inRes1.status).toBe(200);

    const inRes2 = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        senderUserId: uB.user.id,
        senderUsername: uB.username,
        targetUsername: uA.username,
        transaction: {
          id: incomingFreezeTxId,
          contactName: uA.username,
          flowType: 'YOU_GAVE_THEM',
          signedAmount: -15,
          originalAmount: 15,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(inRes2.status).toBe(200);

    const respNoStep = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: incomingTxId,
        senderUsername: uB.username,
        responderUsername: uA.username,
        actionType: 'ACCEPT',
      });
    expect(respNoStep.status).toBe(403);
    expect(respNoStep.body.stepUpRequired).toBe(true);

    const stepResp = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({ userId: uA.user.id, action: 'RESPOND_TRANSACTION', pinCode: '2468' });
    expect(stepResp.status).toBe(200);

    const respOk = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        transactionId: incomingTxId,
        senderUsername: uB.username,
        responderUsername: uA.username,
        actionType: 'ACCEPT',
        stepUpToken: stepResp.body.stepUpToken,
      });
    expect(respOk.status).toBe(200);

    // 2. Activate 24h freeze on uA legitimately via /api/auth/change-password and test all 11 routes reject with 403 sensitiveActionFrozen
    const newPwd = 'Fr3sh!PassV10_999';
    const chRes = await request(app)
      .post('/api/auth/change-password')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        oldPassword: uA.password,
        newPassword: newPwd,
        confirmPassword: newPwd,
      });
    expect(chRes.status).toBe(200);
    expect(chRes.body.inCoolDown).toBe(true);
    const frozenTok = chRes.body.token as string;

    const frozenRoutes = await Promise.all([
      request(app).post('/api/auth/send-email-change-otp').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id, newEmail: `x_${seed}@example.com` }),
      request(app).post('/api/auth/verify-email-change').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id, newEmail: `x_${seed}@example.com`, otp: '000000' }),
      request(app).post('/api/auth/update-profile').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id, name: 'Frozen Rename' }),
      request(app).post('/api/sync/accounts').set('Authorization', `Bearer ${frozenTok}`).set('User-Agent', 'Mozilla/5.0 FairShare-Test').send({ userId: uA.user.id, accounts: [] }),
      request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${frozenTok}`).send({ senderUserId: uA.user.id, senderUsername: uA.username, targetUsername: uB.username, transaction: { id: 'tx_frz', flowType: 'YOU_GAVE_THEM', signedAmount: -10, originalAmount: 10, originalCurrency: 'USD', mode: 'ONLINE' } }),
      request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${frozenTok}`).send({ transactionId: incomingFreezeTxId, senderUsername: uB.username, responderUsername: uA.username, actionType: 'ACCEPT' }),
      request(app).post('/api/transactions/edit-pending').set('Authorization', `Bearer ${frozenTok}`).send({ transactionId: datedTxId, senderUsername: uA.username, newAmount: 60 }),
      request(app).post('/api/transactions/extend-debt').set('Authorization', `Bearer ${frozenTok}`).send({ transactionId: datedTxId, requestedBy: uA.username, counterpartyUsername: uB.username, actionType: 'PROPOSE_OR_APPLY', newDueDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) }),
      request(app).post('/api/auth/2fa/setup').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id }),
      request(app).post('/api/auth/2fa/enable').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id, password: newPwd, totpCode: '000000' }),
      request(app).post('/api/auth/2fa/disable').set('Authorization', `Bearer ${frozenTok}`).send({ userId: uA.user.id, password: newPwd }),
    ]);

    for (const r of frozenRoutes) {
      expect(r.status).toBe(403);
      expect(r.body.sensitiveActionFrozen).toBe(true);
    }
  });

  // =========================================================================
  // [Deep Audit #11] Strip pendingSettlement/pendingExtension/confirmedBy on bare non-direct sync txs
  // =========================================================================
  it('[Deep Audit #11] strips forged approval/settlement fields on bare non-direct transactions across sync/backup and sync/backup-merge', async () => {
    const uA = await createUser('d11a', seed + 101);
    const bareBackupId = `tx_d11_bare_${seed}`;
    const bareMergeId = `tx_d11_merge_${seed}`;

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        walletCash: 200,
        contacts: [],
        transactions: [
          {
            id: bareBackupId,
            contactId: 'c_local_test',
            contactName: 'Local Contact',
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            isDirectDebt: false,
            isDirectCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            confirmedBy: 'victim',
            pendingSettlement: { status: 'APPROVED', approvedBy: 'victim' },
            pendingExtension: { status: 'APPROVED', newDueDate: '2030-01-01' },
            canceledBy: 'victim',
          },
        ],
      });
    expect(backupRes.status).toBe(200);

    const mergeRes = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        mode: 'ONLINE',
        contacts: [],
        transactions: [
          {
            id: bareMergeId,
            contactId: 'c_local_test',
            contactName: 'Local Contact',
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            isDirectDebt: false,
            isDirectCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            confirmedBy: 'victim',
            pendingSettlement: { status: 'APPROVED', approvedBy: 'victim' },
            pendingExtension: { status: 'APPROVED', newDueDate: '2030-01-01' },
            isDeletedPeerSnapshot: true,
          },
        ],
      });
    expect(mergeRes.status).toBe(200);

    const restored = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    expect(restored.status).toBe(200);

    for (const tid of [bareBackupId, bareMergeId]) {
      const tx = (restored.body.transactions || []).find((t: any) => t.id === tid);
      expect(tx).toBeTruthy();
      expect(tx.pendingSettlement).toBeUndefined();
      expect(tx.pendingExtension).toBeUndefined();
      expect(tx.confirmedBy).toBeUndefined();
      expect(tx.canceledBy).toBeUndefined();
      expect(tx.isDeletedPeerSnapshot).toBeUndefined();
    }

    // Now attempt UPDATING existing bare transaction across backup, backup-merge, and sync-batch while flipping isDirectDebt & injecting pendingSettlement
    const updBatchRes = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        batchId: `d11_upd_batch_${seed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: bareBackupId,
            contactId: 'c_local_test',
            contactName: 'Local Contact',
            flowType: 'YOU_GAVE_THEM',
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            isDirectDebt: true,
            pendingSettlement: { status: 'APPROVED', approvedBy: 'victim' },
            pendingExtension: { status: 'APPROVED' },
            confirmedBy: 'victim',
          },
        ],
      });
    expect(updBatchRes.status).toBe(200);

    const afterUpdateRestore = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const updatedBareTx = (afterUpdateRestore.body.transactions || []).find((t: any) => t.id === bareBackupId);
    expect(updatedBareTx).toBeTruthy();
    expect(updatedBareTx.isDirectDebt).toBe(false);
    expect(updatedBareTx.pendingSettlement).toBeUndefined();
    expect(updatedBareTx.pendingExtension).toBeUndefined();
    expect(updatedBareTx.confirmedBy).toBeUndefined();
  });

  // =========================================================================
  // [Deep Audit #12] Cross-user batchId collision isolation on sync-batch
  // =========================================================================
  it('[Deep Audit #12] isolates sync-batch batchId per authenticated user so another user cannot poison chunks', async () => {
    const [uA, uB] = await Promise.all([
      createUser('d12a', seed + 102),
      createUser('d12b', seed + 103),
    ]);
    const sharedBatchId = `batch_shared_${seed}`;

    // uA starts chunk 0 of 2
    const chunkA0 = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        batchId: sharedBatchId,
        chunkIndex: 0,
        totalChunks: 2,
        transactionsChunk: [
          {
            id: `tx_d12_a_${seed}`,
            contactId: 'direct_local',
            contactName: 'Shop A',
            flowType: 'EXPENSE',
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            mode: 'ONLINE',
          },
        ],
      });
    expect(chunkA0.status).toBe(200);
    expect(chunkA0.body.batchComplete).toBe(false);

    // uB sends chunk 1 with the SAME batchId; must NOT complete uA's batch!
    const chunkB1 = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        userId: uB.user.id,
        accountId: uB.user.id,
        batchId: sharedBatchId,
        chunkIndex: 1,
        totalChunks: 2,
        transactionsChunk: [
          {
            id: `tx_d12_b_${seed}`,
            contactId: 'direct_local',
            contactName: 'Shop B',
            flowType: 'EXPENSE',
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            mode: 'ONLINE',
          },
        ],
      });
    expect(chunkB1.status).toBe(200);
    expect(chunkB1.body.batchComplete).toBe(false);
    expect(chunkB1.body.receivedChunks).toBe(1);

    // Now uA completes uA's own chunk 1 of 2; uA's ledger must contain ONLY uA's 2 txs and NEVER uB's tx!
    const chunkA1 = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        batchId: sharedBatchId,
        chunkIndex: 1,
        totalChunks: 2,
        transactionsChunk: [
          {
            id: `tx_d12_a2_${seed}`,
            contactId: 'direct_local',
            contactName: 'Shop A2',
            flowType: 'EXPENSE',
            signedAmount: -15,
            originalAmount: 15,
            originalCurrency: 'USD',
            isDirectCashflow: true,
            mode: 'ONLINE',
          },
        ],
      });
    expect(chunkA1.status).toBe(200);
    expect(chunkA1.body.batchComplete).toBe(true);
    expect(chunkA1.body.totalTransactions).toBe(2);

    const restoreUA = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uA.token}`)
      .query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' });
    const idsUA = (restoreUA.body.transactions || []).map((t: any) => t.id);
    expect(idsUA).toContain(`tx_d12_a_${seed}`);
    expect(idsUA).toContain(`tx_d12_a2_${seed}`);
    expect(idsUA).not.toContain(`tx_d12_b_${seed}`);
  });

  // =========================================================================
  // [Deep Audit #13] Reject raw scrypt$ password bypass & strip privilege fields in sync/accounts
  // =========================================================================
  it('[Deep Audit #13] blocks raw scrypt$ passwords and strips privilege/secret fields on /api/sync/accounts', async () => {
    const uA = await createUser('d13a', seed + 104);

    // Reject forged raw scrypt$ hash on new sub-account
    const forgedScryptRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: uA.user.id,
        accounts: [
          {
            id: `sub_scrypt_${seed}`,
            username: `d13sub_${seed}`,
            email: `d13sub_${seed}@example.com`,
            passwordHash: 'scrypt$1234567890abcdef:deadbeefdeadbeef',
          },
        ],
      });
    expect(forgedScryptRes.status).toBe(400);

    // Legitimate sub-account sync must strip injected role/isAdmin/pinHash fields
    const okSubRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: uA.user.id,
        accounts: [
          {
            id: `sub_clean_${seed}`,
            username: `d13ok_${seed}`,
            email: `d13ok_${seed}@example.com`,
            name: 'Sub Clean',
            role: 'superadmin',
            isAdmin: true,
            pinHash: 'forged_pin_hash',
          },
        ],
      });
    expect(okSubRes.status).toBe(200);
    const createdSub = (okSubRes.body.accounts || []).find((a: any) => a.username === `d13ok_${seed}`);
    expect(createdSub).toBeTruthy();
    expect(createdSub.role).toBeUndefined();
    expect(createdSub.isAdmin).toBeUndefined();
    expect(createdSub.pinHash).toBeUndefined();

    // Also test existing passwordless sub-account branch: raw scrypt$ hash must be rejected (400)
    const existingScryptRes = await request(app)
      .post('/api/sync/accounts')
      .set('Authorization', `Bearer ${uA.token}`)
      .set('User-Agent', 'Mozilla/5.0 FairShare-Test')
      .send({
        userId: uA.user.id,
        accounts: [
          {
            id: createdSub.id,
            username: createdSub.username,
            email: createdSub.email,
            passwordHash: 'scrypt$abcdef1234567890:0011223344556677',
          },
        ],
      });
    expect(existingScryptRes.status).toBe(400);
  });

  // =========================================================================
  // [Deep Audit #14] Block recipient from editing pending request cashflow via edit-direct
  // =========================================================================
  it('[Deep Audit #14] blocks recipient from editing a PENDING_APPROVAL request cashflow via /api/transactions/edit-direct', async () => {
    const [uA, uB] = await Promise.all([
      createUser('d14a', seed + 105),
      createUser('d14b', seed + 106),
    ]);
    await makeFriends(uA, uB);

    const reqCfId = `tx_d14_rcf_${seed}`;
    const createRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        senderUserId: uA.user.id,
        senderUsername: uA.username,
        targetUsername: uB.username,
        transaction: {
          id: reqCfId,
          contactName: uB.username,
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          signedAmount: -45,
          originalAmount: 45,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
    expect(createRes.status).toBe(200);

    // Recipient uB tries to edit uA's pending request cashflow on uB's own ledger via edit-direct
    const recipientEditRes = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        userId: uB.user.id,
        accountId: uB.user.id,
        transactionId: reqCfId,
        updates: { originalAmount: 1 },
      });
    expect(recipientEditRes.status).toBe(403);

    // Confirm uB's copy remained untouched at 45
    const restoreBPre = await request(app)
      .get('/api/sync/restore')
      .set('Authorization', `Bearer ${uB.token}`)
      .query({ userId: uB.user.id, accountId: uB.user.id, mode: 'ONLINE' });
    const txBPre = (restoreBPre.body.transactions || []).find((t: any) => t.id === reqCfId || t.originalTxId === reqCfId);
    expect(txBPre?.originalAmount).toBe(45);

    // Sender uA can legitimately edit their pending request cashflow before acceptance and both ledgers update to 55
    const senderEditRes = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        accountId: uA.user.id,
        transactionId: reqCfId,
        updates: { originalAmount: 55 },
      });
    expect(senderEditRes.status).toBe(200);

    const [restoreAAfter, restoreBAfter] = await Promise.all([
      request(app).get('/api/sync/restore').set('Authorization', `Bearer ${uA.token}`).query({ userId: uA.user.id, accountId: uA.user.id, mode: 'ONLINE' }),
      request(app).get('/api/sync/restore').set('Authorization', `Bearer ${uB.token}`).query({ userId: uB.user.id, accountId: uB.user.id, mode: 'ONLINE' }),
    ]);
    const txAAfter = (restoreAAfter.body.transactions || []).find((t: any) => t.id === reqCfId || t.originalTxId === reqCfId);
    const txBAfter = (restoreBAfter.body.transactions || []).find((t: any) => t.id === reqCfId || t.originalTxId === reqCfId);
    expect(txAAfter?.originalAmount).toBe(55);
    expect(txBAfter?.originalAmount).toBe(55);
  });
});

