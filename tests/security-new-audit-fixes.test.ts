import crypto from 'crypto';
import request from 'supertest';
import {
  app,
  activeResolvingTransactions,
  getLedgers,
} from '../api/index.ts';

function generateTotp(secretBase32: string, stepOffset = 0): string {
  const alpha = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const ch of secretBase32.replace(/=+$/, '').toUpperCase()) {
    const idx = alpha.indexOf(ch);
    if (idx >= 0) bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const step = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(step), 0);
  const dig = crypto.createHmac('sha1', Buffer.from(bytes)).update(buf).digest();
  const off = dig[dig.length - 1] & 0x0f;
  const bin =
    ((dig[off] & 0x7f) << 24) |
    ((dig[off + 1] & 0xff) << 16) |
    ((dig[off + 2] & 0xff) << 8) |
    (dig[off + 3] & 0xff);
  return String(bin % 1000000).padStart(6, '0');
}

async function getBotToken(ua = 'Mozilla/5.0 FairShare-NewAudit', ip?: string): Promise<string> {
  const reqCh = request(app).get('/api/auth/bot-challenge').set('User-Agent', ua);
  if (ip) reqCh.set('X-Forwarded-For', ip);
  const ch = await reqCh;
  expect(ch.status).toBe(200);
  const [a, b] = String(ch.body.prompt || '2 + 3')
    .split('+')
    .map((s) => Number(s.trim()));
  await new Promise((r) => setTimeout(r, 650));
  const reqVr = request(app)
    .post('/api/auth/verify-bot-challenge')
    .set('User-Agent', ua)
    .send({
      challengeId: ch.body.challengeId,
      answer: String(a + b),
      telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 700 },
    });
  if (ip) reqVr.set('X-Forwarded-For', ip);
  const vr = await reqVr;
  expect(vr.status).toBe(200);
  return vr.body.token;
}

async function createVerifiedUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-NewAudit')
    .send({
      name: `Name ${username}`,
      username,
      email,
      password,
      botToken,
    });
  expect(reg.status).toBe(201);
  const token = reg.body.token as string;
  const user = reg.body.user;

  const otpReq = await request(app)
    .post('/api/auth/send-verification-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id });
  expect(otpReq.status).toBe(200);
  expect(otpReq.body?.code).toBeTruthy();
  const ver = await request(app)
    .post('/api/auth/confirm-verify-email-otp')
    .set('Authorization', `Bearer ${token}`)
    .send({ email, userId: user.id, otp: otpReq.body.code });
  expect(ver.status).toBe(200);
  return { user, token, email, password, username };
}

async function makeFriends(
  a: { user: { id: string }; token: string; username: string },
  b: { user: { id: string }; token: string; username: string }
) {
  const fr = await request(app)
    .post('/api/friends/send-request')
    .set('Authorization', `Bearer ${a.token}`)
    .send({ senderUserId: a.user.id, senderUsername: a.username, targetUsername: b.username });
  expect([200, 201]).toContain(fr.status);
  const frId = fr.body.request?.id || fr.body.id;
  const resp = await request(app)
    .post('/api/friends/respond')
    .set('Authorization', `Bearer ${b.token}`)
    .send({ requestId: frId, action: 'ACCEPT', username: b.username });
  expect(resp.status).toBe(200);
}

describe('Security Remediation Verification for 7 Newly Identified Vulnerabilities', () => {
  const baseSeed = Date.now() % 1000000;

  beforeAll(async () => {
    await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
  });

  afterAll(async () => {
    await request(app).post('/api/test/reset').send({ cleanAllTestUsers: true, cleanUsers: true });
  });

  it('[1] Rejects invalid sync/backup metrics, sanitizes XSS/proto pollution, and ignores stale archive timestamp tampering', async () => {
    const u = await createVerifiedUser('new1_usr', baseSeed + 10);
    const peer = await createVerifiedUser('new1_peer', baseSeed + 11);
    await makeFriends(u, peer);

    // Invalid currency rejected across backup, backup-merge, and sync-batch
    const badCurrencyTx = {
      id: `tx-bad-curr-${baseSeed}`,
      mode: 'ONLINE',
      isDirectCashflow: true,
      flowType: 'EXPENSE',
      originalAmount: 25,
      originalCurrency: 'FAKECOIN',
      signedAmount: -25,
      category: 'Food',
      note: 'Lunch',
      date: new Date().toISOString(),
    };
    const rBackupBadCurr = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [badCurrencyTx] });
    expect(rBackupBadCurr.status).toBe(400);
    expect(rBackupBadCurr.body.invalidCurrency).toBe(true);

    const rMergeBadCurr = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [badCurrencyTx] });
    expect(rMergeBadCurr.status).toBe(400);
    expect(rMergeBadCurr.body.invalidCurrency).toBe(true);

    // Negative / overflow amounts rejected
    const badAmtTx = {
      ...badCurrencyTx,
      id: `tx-bad-amt-${baseSeed}`,
      originalCurrency: 'USD',
      originalAmount: -500,
    };
    const rBackupBadAmt = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [badAmtTx] });
    expect(rBackupBadAmt.status).toBe(400);
    expect(rBackupBadAmt.body.invalidAmount).toBe(true);

    const overflowTx = {
      ...badCurrencyTx,
      id: `tx-overflow-${baseSeed}`,
      originalCurrency: 'USD',
      originalAmount: 1e15,
    };
    const rMergeOverflow = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [overflowTx] });
    expect(rMergeOverflow.status).toBe(400);
    expect(rMergeOverflow.body.invalidAmount).toBe(true);

    // Zero or < 0.05 direct non-settlement transactions rejected across sync routes
    const dustDirectTx = {
      ...badCurrencyTx,
      id: `tx-dust-${baseSeed}`,
      originalCurrency: 'USD',
      originalAmount: 0.01,
      signedAmount: -0.01,
    };
    const rBackupDust = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [dustDirectTx] });
    expect(rBackupDust.status).toBe(400);
    expect(rBackupDust.body.invalidAmount).toBe(true);

    // XSS payload, arbitrary history properties, & prototype keys are sanitized on stored direct transactions
    const xssPayload: any = JSON.parse(
      JSON.stringify({
        id: `tx-xss-${baseSeed}`,
        mode: 'ONLINE',
        isDirectCashflow: true,
        flowType: 'EXPENSE',
        originalAmount: 15,
        originalCurrency: 'USD',
        signedAmount: -15,
        category: '<script>alert(1)</script>Groceries',
        note: '<img src=x onerror=alert(2)>Milk',
        contactName: '<b>Vendor</b>',
        date: 'not-a-valid-iso-date',
        repaymentHistory: [
          {
            repaymentId: 'rep-xss-1',
            amount: 5,
            paymentCurrency: 'USD',
            debtCurrency: 'USD',
            note: '<script>badRep()</script>ok',
            arbitraryInjectedProp: '<img onerror=hack>',
          },
        ],
        __proto__: { polluted: true },
        constructor: { prototype: { hacked: true } },
      })
    );
    const rCleanSave = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, transactions: [xssPayload] });
    expect(rCleanSave.status).toBe(200);

    const storedAfter = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(storedAfter.status).toBe(200);
    const savedXssTx = (storedAfter.body.transactions || []).find((t: any) => t.id === xssPayload.id);
    expect(savedXssTx).toBeTruthy();
    expect(String(savedXssTx.category)).not.toMatch(/<script/i);
    expect(String(savedXssTx.note)).not.toMatch(/onerror/i);
    expect(String(savedXssTx.contactName)).not.toMatch(/<b>/);
    expect(Number.isNaN(new Date(savedXssTx.date).getTime())).toBe(false);
    expect(savedXssTx.repaymentHistory?.[0]?.arbitraryInjectedProp).toBeUndefined();
    expect(String(savedXssTx.repaymentHistory?.[0]?.note)).not.toMatch(/<script/i);
    expect(({} as any).polluted).toBeUndefined();

    // Unprotected direct transaction archive timestamp protection across backup-merge and sync-batch
    const archDirectTs = new Date(Date.now() + 90_000).toISOString();
    const staleDirectUnarchTs = new Date(Date.now() - 180_000).toISOString();
    const archDirectRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [
          { ...savedXssTx, isArchived: true, archivedAt: archDirectTs },
        ],
      });
    expect(archDirectRes.status).toBe(200);

    const staleMergeDirect = await request(app)
      .post('/api/sync/backup-merge')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [
          { ...savedXssTx, isArchived: false, unarchivedAt: staleDirectUnarchTs },
        ],
      });
    expect(staleMergeDirect.status).toBe(200);

    const staleBatchDirect = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        batchId: `batch_arch_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          { ...savedXssTx, isArchived: false, unarchivedAt: staleDirectUnarchTs },
        ],
      });
    expect(staleBatchDirect.status).toBe(200);

    const restoredDirectArch = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    const checkedDirectArch = (restoredDirectArch.body.transactions || []).find((t: any) => t.id === xssPayload.id);
    expect(checkedDirectArch?.isArchived).toBe(true);
    expect(checkedDirectArch?.archivedAt).toBe(archDirectTs);

    // Settled direct transaction cannot have originalAmount/signedAmount mutated via /api/sync/backup even with settled:true and newer updatedAt
    const settledDirectId = `tx-settled-shield-${baseSeed}`;
    const seedSettledDirect = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [
          {
            id: settledDirectId,
            contactId: 'c-direct-settled',
            contactName: 'Settled Direct',
            mode: 'ONLINE',
            isDirectDebt: true,
            flowType: 'YOU_GAVE_THEM',
            originalAmount: 50,
            originalCurrency: 'USD',
            signedAmount: -50,
            remainingAmount: 0,
            settled: true,
            date: new Date().toISOString(),
            updatedAt: new Date(Date.now() - 10_000).toISOString(),
          },
        ],
      });
    expect(seedSettledDirect.status).toBe(200);

    const tamperSettledDirect = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [
          {
            id: settledDirectId,
            contactId: 'c-direct-settled',
            contactName: 'Tampered Direct',
            mode: 'ONLINE',
            isDirectDebt: true,
            flowType: 'YOU_GAVE_THEM',
            originalAmount: 9999,
            originalCurrency: 'USD',
            signedAmount: -9999,
            remainingAmount: 0,
            settled: true,
            date: new Date().toISOString(),
            updatedAt: new Date(Date.now() + 10_000).toISOString(),
          },
        ],
      });
    expect(tamperSettledDirect.status).toBe(200);
    const restoreSettledDirect = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    const protectedSettledDirect = (restoreSettledDirect.body.transactions || []).find((t: any) => t.id === settledDirectId);
    expect(protectedSettledDirect?.originalAmount).toBe(50);
    expect(protectedSettledDirect?.signedAmount).toBe(-50);

    // Archive state resolution protects server archived state against forged older unarchivedAt on bilateral tx
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, walletCash: 200, currency: 'USD' });
    const createDebt = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        senderUserId: u.user.id,
        senderUsername: u.username,
        targetUsername: peer.username,
        transaction: {
          id: `tx-arch-bilat-${baseSeed}`,
          mode: 'ONLINE',
          flowType: 'YOU_GAVE_THEM',
          originalAmount: 40,
          originalCurrency: 'USD',
          signedAmount: -40,
          category: 'Loan',
        },
      });
    expect([200, 201]).toContain(createDebt.status);
    const createdTx = createDebt.body.transaction;
    expect(createdTx?.id).toBeTruthy();

    const peerApprove = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${peer.token}`)
      .send({
        transactionId: createdTx.id,
        actionType: 'CONFIRM',
        responderUsername: peer.username,
        senderUsername: u.username,
      });
    expect(peerApprove.status).toBe(200);

    const archivedTs = new Date(Date.now() + 60_000).toISOString();
    const staleUnarchiveTs = new Date(Date.now() - 120_000).toISOString();

    const markArchived = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [{ ...createdTx, status: 'CONFIRMED', isArchived: true, archivedAt: archivedTs }],
      });
    expect(markArchived.status).toBe(200);

    const forgedStaleUnarchive = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [{ ...createdTx, status: 'CONFIRMED', isArchived: false, unarchivedAt: staleUnarchiveTs }],
      });
    expect(forgedStaleUnarchive.status).toBe(200);

    const restoredCheck = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    const protectedTx = (restoredCheck.body.transactions || []).find((t: any) => t.id === createdTx.id);
    expect(protectedTx?.isArchived).toBe(true);
    expect(protectedTx?.archivedAt).toBe(archivedTs);
  });

  it('[2] Enforces per-debt candidate locks and blocks multi-currency rounding-to-zero debt clearing in settle-multi-debt', async () => {
    const creditor = await createVerifiedUser('new2_cred', baseSeed + 20);
    const debtor = await createVerifiedUser('new2_debt', baseSeed + 21);
    await makeFriends(creditor, debtor);

    const seedNewCred = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, walletCash: 100000, currency: 'LBP' });
    expect(seedNewCred.status).toBe(200);
    const seedNewDeb = await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({ userId: debtor.user.id, walletCash: 500, currency: 'USD' });
    expect(seedNewDeb.status).toBe(200);

    // 100 LBP (~0.0011 USD) is < 0.01 USD, so paying in USD rounds applied reduction to 0.00
    const lbpDebtRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: `tx-lbp-dust-${baseSeed}`,
          mode: 'ONLINE',
          flowType: 'YOU_GAVE_THEM',
          originalAmount: 100,
          originalCurrency: 'LBP',
          signedAmount: -1,
          category: 'Dust LBP Debt',
        },
      });
    expect([200, 201]).toContain(lbpDebtRes.status);
    const lbpTx = lbpDebtRes.body.transaction;

    const accLbp = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: lbpTx.id,
        actionType: 'CONFIRM',
        responderUsername: debtor.username,
        senderUsername: creditor.username,
      });
    expect(accLbp.status).toBe(200);

    // Rounding-to-zero attack when debtTransactionIds omitted
    const dustSettleRes = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 1,
        paymentCurrency: 'USD',
      });
    expect(dustSettleRes.status).toBe(400);
    expect(dustSettleRes.body.roundingToZeroBlocked).toBe(true);

    // Ensure debt remained unsettled after blocked rounding-to-zero attempt
    const restoreCreditor = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id });
    const intactLbpDebt = (restoreCreditor.body.transactions || []).find((t: any) => t.id === lbpTx.id);
    expect(intactLbpDebt).toBeTruthy();
    expect(intactLbpDebt.settled).not.toBe(true);
    expect(Number(intactLbpDebt.originalAmount)).toBe(100);
    expect(intactLbpDebt.remainingAmount).toBeUndefined();

    // Candidate lock test when debtTransactionIds is omitted: if candidate tx is already active in resolving set, return 409 Conflict
    activeResolvingTransactions.add(lbpTx.id);
    try {
      const conflictRes = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${creditor.token}`)
        .send({
          payerUsername: debtor.username,
          recipientUsername: creditor.username,
          paymentAmount: 100,
          paymentCurrency: 'LBP',
        });
      expect(conflictRes.status).toBe(409);
      expect(conflictRes.body.conflict).toBe(true);
    } finally {
      activeResolvingTransactions.delete(lbpTx.id);
    }

    // Settling in matching LBP succeeds cleanly once lock released
    const validSettle = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 100,
        paymentCurrency: 'LBP',
      });
    expect(validSettle.status).toBe(200);
    expect(validSettle.body.success).toBe(true);

    // Partial settlement leaving 0 < remaining < 0.05 in settle-multi-debt must be rejected (400)
    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({ userId: creditor.user.id, walletCash: 100, currency: 'USD' });
    const usdDebtRes = await request(app)
      .post('/api/transactions/create-online')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        senderUserId: creditor.user.id,
        senderUsername: creditor.username,
        targetUsername: debtor.username,
        transaction: {
          id: `tx-usd-rem-${baseSeed}`,
          mode: 'ONLINE',
          flowType: 'YOU_GAVE_THEM',
          originalAmount: 10,
          originalCurrency: 'USD',
          signedAmount: -10,
          category: 'Partial Floor Check',
        },
      });
    expect([200, 201]).toContain(usdDebtRes.status);
    const usdTx = usdDebtRes.body.transaction;
    const accUsd = await request(app)
      .post('/api/transactions/respond-online')
      .set('Authorization', `Bearer ${debtor.token}`)
      .send({
        transactionId: usdTx.id,
        actionType: 'CONFIRM',
        responderUsername: debtor.username,
        senderUsername: creditor.username,
      });
    expect(accUsd.status).toBe(200);

    const subMinRemSettle = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 9.98,
        paymentCurrency: 'USD',
        debtTransactionIds: [usdTx.id],
      });
    expect(subMinRemSettle.status).toBe(400);
    expect(subMinRemSettle.body.belowMinimumRemaining).toBe(true);

    // Reverse rounding-to-zero: 10 LBP (~0.00011 USD) against 10 USD debt rounds to 0.00 USD and must return 400 roundingToZeroBlocked
    const revDustSettle = await request(app)
      .post('/api/transactions/settle-multi-debt')
      .set('Authorization', `Bearer ${creditor.token}`)
      .send({
        payerUsername: debtor.username,
        recipientUsername: creditor.username,
        paymentAmount: 10,
        paymentCurrency: 'LBP',
        debtTransactionIds: [usdTx.id],
      });
    expect(revDustSettle.status).toBe(400);
    expect(revDustSettle.body.roundingToZeroBlocked).toBe(true);
  });

  it('[3] Hardens sync-batch against duplicate flooding, cross-tenant lockout, invalid chunk metrics, and ledger alias desync', async () => {
    const uA = await createVerifiedUser('new3_a', baseSeed + 30);
    const uB = await createVerifiedUser('new3_b', baseSeed + 31);

    // Invalid chunk metric rejected immediately
    const badChunk = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        batchId: `batch_bad_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: `tx-b-invalid-${baseSeed}`,
            mode: 'ONLINE',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 10,
            originalCurrency: 'NOPE',
            signedAmount: -10,
            date: new Date().toISOString(),
          },
        ],
      });
    expect(badChunk.status).toBe(400);
    expect(badChunk.body.invalidCurrency).toBe(true);

    // First valid direct batch commit
    const dupContact = 'CoffeeHouseDup';
    const firstBatch = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        batchId: `batch_dup1_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: `tx-b-dup1-${baseSeed}`,
            mode: 'ONLINE',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 22.5,
            originalCurrency: 'USD',
            signedAmount: -22.5,
            contactName: dupContact,
            category: 'Coffee',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(firstBatch.status).toBe(200);
    expect(firstBatch.body.completed).toBe(true);

    // Verify duplicate direct transaction within 10s window is blocked with 429 duplicateBlocked
    const secondDupBatch = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        batchId: `batch_dup2_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: `tx-b-dup2-${baseSeed}`,
            mode: 'ONLINE',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 22.5,
            originalCurrency: 'USD',
            signedAmount: -22.5,
            contactName: dupContact,
            category: 'Coffee',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(secondDupBatch.status).toBe(429);
    expect(secondDupBatch.body.duplicateBlocked).toBe(true);

    // Per-user batch cap (max 5 open incomplete batches for uA) does not block unrelated uB
    for (let i = 0; i < 5; i++) {
      const openRes = await request(app)
        .post('/api/transactions/sync-batch')
        .set('Authorization', `Bearer ${uA.token}`)
        .send({
          userId: uA.user.id,
          batchId: `batch_hold_${baseSeed}_${i}`,
          chunkIndex: 0,
          totalChunks: 2,
          transactionsChunk: [],
        });
      expect(openRes.status).toBe(200);
    }
    const sixthForA = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uA.token}`)
      .send({
        userId: uA.user.id,
        batchId: `batch_hold_${baseSeed}_overflow`,
        chunkIndex: 0,
        totalChunks: 2,
        transactionsChunk: [],
      });
    expect(sixthForA.status).toBe(429);

    // Unrelated tenant uB still succeeds seamlessly
    const bBatch = await request(app)
      .post('/api/transactions/sync-batch')
      .set('Authorization', `Bearer ${uB.token}`)
      .send({
        userId: uB.user.id,
        batchId: `batch_uB_${baseSeed}`,
        chunkIndex: 0,
        totalChunks: 1,
        transactionsChunk: [
          {
            id: `tx-uB-${baseSeed}`,
            mode: 'ONLINE',
            isDirectCashflow: true,
            flowType: 'INCOME',
            originalAmount: 35,
            originalCurrency: 'USD',
            signedAmount: 35,
            contactName: 'ClientB',
            category: 'Freelance',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(bBatch.status).toBe(200);
    expect(bBatch.body.completed).toBe(true);

    // Verify all primary ledger aliases for uB stay synchronized
    const ledgersMap = getLedgers();
    const uBPrimaryKeys = Object.entries(ledgersMap).filter(
      ([k, entry]) =>
        !k.endsWith('_accounts_list') &&
        entry?.userId?.toLowerCase() === uB.user.id.toLowerCase() &&
        !k.includes('acc_sub_')
    );
    expect(uBPrimaryKeys.length).toBeGreaterThanOrEqual(1);
    for (const [, entry] of uBPrimaryKeys) {
      expect((entry.transactions || []).some((t: any) => t.id === `tx-uB-${baseSeed}`)).toBe(true);
    }
  });

  it('[4] Enforces MAX_SAFE_FINANCIAL_AMOUNT ceiling and text bounds on /api/transactions/edit-direct', async () => {
    const u = await createVerifiedUser('new4_usr', baseSeed + 40);
    const txId = `tx-edit4-${baseSeed}`;

    await request(app)
      .post('/api/test/seed-wallet-cash')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, walletCash: 250, currency: 'USD' });

    const backupRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactions: [
          {
            id: txId,
            mode: 'ONLINE',
            isDirectCashflow: true,
            flowType: 'EXPENSE',
            originalAmount: 50,
            originalCurrency: 'USD',
            signedAmount: -50,
            category: 'Food',
            note: 'Dinner',
            date: new Date().toISOString(),
          },
        ],
      });
    expect(backupRes.status).toBe(200);

    const overflowEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactionId: txId,
        updates: {
          originalAmount: 9e15,
        },
      });
    expect(overflowEdit.status).toBe(400);

    const hugeNote = '<script>bad()</script>' + 'A'.repeat(2500);
    const boundedEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        transactionId: txId,
        updates: {
          originalAmount: 75,
          category: '<b>Travel</b>' + 'C'.repeat(200),
          note: hugeNote,
        },
      });
    expect(boundedEdit.status).toBe(200);
    const restoreEdited = await request(app)
      .post('/api/sync/restore')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    const editedTx = (restoreEdited.body.transactions || []).find((t: any) => t.id === txId);
    expect(editedTx).toBeTruthy();
    expect(editedTx.category.length).toBeLessThanOrEqual(120);
    expect(editedTx.category).not.toMatch(/<b>/);
    expect(editedTx.note.length).toBeLessThanOrEqual(1000);
    expect(editedTx.note).not.toMatch(/<script/i);
  });

  it('[5] Randomizes bot-challenge SVG glyph palette/order, validates elapsedMs telemetry, and enforces tighter rate/fail caps', async () => {
    const uniqueIp = `203.0.113.${(baseSeed % 200) + 10}`;
    const ua = 'Mozilla/5.0 FairShare-SvgAudit';
    const prevTrustProxy = process.env.TRUST_PROXY;
    const prevVercel = process.env.VERCEL_ENV;

    try {
      process.env.TRUST_PROXY = 'true';

      const svgs: string[] = [];
      for (let i = 0; i < 4; i++) {
        const ch = await request(app)
          .get('/api/auth/bot-challenge')
          .set('User-Agent', ua)
          .set('X-Forwarded-For', uniqueIp);
        expect(ch.status).toBe(200);
        const svg = String(ch.body.challengeSvg || '');
        expect(svg).toContain('<path');
        expect(svg).toContain('rotate(');
        expect(svg).not.toContain('<text');
        // Operator-only distinct color tell (#0d9488) removed; shared randomized palette used
        expect(svg).not.toContain('#0d9488');
        svgs.push(svg);
      }
      expect(new Set(svgs).size).toBe(4);

      // Fetch one more valid challenge before simulating production runtime
      const chForTelemetry = await request(app)
        .get('/api/auth/bot-challenge')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', uniqueIp);
      expect(chForTelemetry.status).toBe(200);
      const [n1, n2] = String(chForTelemetry.body.prompt || '2 + 3').split('+').map((s) => Number(s.trim()));

      await new Promise((r) => setTimeout(r, 650));

      process.env.VERCEL_ENV = 'production';

      // Spoofed ultra-fast elapsedMs < 500 must be rejected in prod runtime
      const fastTelemetryRes = await request(app)
        .post('/api/auth/verify-bot-challenge')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', uniqueIp)
        .send({
          challengeId: chForTelemetry.body.challengeId,
          answer: String(n1 + n2),
          telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 120 },
        });
      expect(fastTelemetryRes.status).toBe(403);
      expect(fastTelemetryRes.body.isBot).toBe(true);

      // Tighten bot-challenge issue rate cap to 20/min
      const rateIp = `203.0.113.${(baseSeed % 200) + 11}`;
      for (let i = 0; i < 20; i++) {
        const okRes = await request(app)
          .get('/api/auth/bot-challenge')
          .set('User-Agent', ua)
          .set('X-Forwarded-For', rateIp);
        expect(okRes.status).toBe(200);
      }
      const rateBlocked = await request(app)
        .get('/api/auth/bot-challenge')
        .set('User-Agent', ua)
        .set('X-Forwarded-For', rateIp);
      expect(rateBlocked.status).toBe(429);
      expect(rateBlocked.body.rateLimitExceeded).toBe(true);
    } finally {
      if (prevTrustProxy === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrustProxy;
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
    }
  });

  it('[6] Locks down /api/auth/handshake + /check-availability against UA spoofing, token mixing, and IP enumeration', async () => {
    const ipHs = `198.51.100.${(baseSeed % 200) + 20}`;
    const browserUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36';
    const prevVercel = process.env.VERCEL_ENV;

    try {
      process.env.VERCEL_ENV = 'production';

      // Automation UA blocked on /handshake
      const botHs = await request(app)
        .post('/api/auth/handshake')
        .set('User-Agent', 'python-requests/2.31.0')
        .set('X-Forwarded-For', ipHs)
        .send({});
      expect(botHs.status).toBe(403);
      expect(botHs.body.botBlocked).toBe(true);

      // Acquire handshake token #1
      const hs1 = await request(app)
        .post('/api/auth/handshake')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({});
      expect(hs1.status).toBe(200);
      const token1 = hs1.body.token;
      expect(token1).toBeTruthy();

      // Bogus botToken MUST fail immediately even when paired with a valid handshakeToken
      const mixedBadBot = await request(app)
        .post('/api/auth/check-availability')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({
          username: 'probe_user_1',
          botToken: 'bot_ok_forged_token_123',
          handshakeToken: token1,
        });
      expect(mixedBadBot.status).toBe(403);
      expect(mixedBadBot.body.invalidBotToken).toBe(true);

      // User-Agent binding on handshake token rejects mismatched UA
      const wrongUaCheck = await request(app)
        .post('/api/auth/check-availability')
        .set('User-Agent', 'Mozilla/5.0 DifferentBrowser/99.0')
        .set('X-Forwarded-For', ipHs)
        .send({
          username: 'probe_user_2',
          handshakeToken: token1,
        });
      expect(wrongUaCheck.status).toBe(403);
      expect(wrongUaCheck.body.invalidToken).toBe(true);

      // Single handshake token capped at 8 checks in production
      for (let i = 0; i < 8; i++) {
        const chk = await request(app)
          .post('/api/auth/check-availability')
          .set('User-Agent', browserUa)
          .set('X-Forwarded-For', ipHs)
          .send({
            username: `probe_hs1_${i}_${baseSeed}`,
            handshakeToken: token1,
          });
        expect(chk.status).toBe(200);
      }
      const ninthWithToken1 = await request(app)
        .post('/api/auth/check-availability')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({
          username: `probe_hs1_overflow_${baseSeed}`,
          handshakeToken: token1,
        });
      expect(ninthWithToken1.status).toBe(403);
      expect(ninthWithToken1.body.limitExceeded).toBe(true);

      // Issue handshake token #2 & #3 on same IP -> remaining 4 checks succeed up to IP cap of 12, #13 returns 429 requiresCaptcha, and #4 handshake hits 3/min limit
      const hs2 = await request(app)
        .post('/api/auth/handshake')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({});
      expect(hs2.status).toBe(200);
      const token2 = hs2.body.token;

      for (let i = 0; i < 4; i++) {
        const chk = await request(app)
          .post('/api/auth/check-availability')
          .set('User-Agent', browserUa)
          .set('X-Forwarded-For', ipHs)
          .send({
            username: `probe_hs2_${i}_${baseSeed}`,
            handshakeToken: token2,
          });
        expect(chk.status).toBe(200);
      }
      const ipCappedCheck = await request(app)
        .post('/api/auth/check-availability')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({
          username: `probe_ip_cap_${baseSeed}`,
          handshakeToken: token2,
        });
      expect(ipCappedCheck.status).toBe(429);
      expect(ipCappedCheck.body.requiresCaptcha).toBe(true);

      // 3rd handshake succeeds, 4th within 1 minute hits 429
      const hs3 = await request(app)
        .post('/api/auth/handshake')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({});
      expect(hs3.status).toBe(200);

      const hs4Blocked = await request(app)
        .post('/api/auth/handshake')
        .set('User-Agent', browserUa)
        .set('X-Forwarded-For', ipHs)
        .send({});
      expect(hs4Blocked.status).toBe(429);
      expect(hs4Blocked.body.rateLimitExceeded).toBe(true);
    } finally {
      if (prevVercel === undefined) delete process.env.VERCEL_ENV;
      else process.env.VERCEL_ENV = prevVercel;
    }
  });

  it('[7] Enforces 2FA (TOTP) with replay and brute-force protection on /api/auth/delete-account', async () => {
    const u = await createVerifiedUser('new7_del', baseSeed + 70);

    // Enable 2FA for user
    const setupRes = await request(app)
      .post('/api/auth/2fa/setup')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id, currentPassword: u.password });
    expect(setupRes.status).toBe(200);
    const secret = String(setupRes.body.secret || '');
    expect(secret.length).toBeGreaterThanOrEqual(16);

    const enableRes = await request(app)
      .post('/api/auth/2fa/enable')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        totpCode: generateTotp(secret, -1),
      });
    expect(enableRes.status).toBe(200);
    expect(enableRes.body.twoFactorEnabled).toBe(true);

    // Preflight surfaces twoFactorEnabled: true
    const preflight = await request(app)
      .post('/api/auth/delete-account/preflight')
      .set('Authorization', `Bearer ${u.token}`)
      .send({ userId: u.user.id });
    expect(preflight.status).toBe(200);
    expect(preflight.body.canDelete).toBe(true);
    expect(preflight.body.twoFactorEnabled).toBe(true);

    // Request deletion Email OTP
    const reqOtp = await request(app)
      .post('/api/auth/delete-account/request-otp')
      .set('Authorization', `Bearer ${u.token}`)
      .set('x-bypass-cooldown', 'true')
      .send({ userId: u.user.id, password: u.password });
    expect(reqOtp.status).toBe(200);
    const emailOtp = String(reqOtp.body.code || '');
    expect(emailOtp).toMatch(/^\d{6}$/);

    // Missing TOTP blocked with 401 requires2FA: true
    const delMissingTotp = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        otp: emailOtp,
        secureDelete: true,
      });
    expect(delMissingTotp.status).toBe(401);
    expect(delMissingTotp.body.requires2FA).toBe(true);

    // Wrong TOTP rejected with 401 requires2FA: true
    const delWrongTotp = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        otp: emailOtp,
        totpCode: '000000',
        secureDelete: true,
      });
    expect(delWrongTotp.status).toBe(401);
    expect(delWrongTotp.body.requires2FA).toBe(true);

    // Test replay prevention & throttling using a fresh valid TOTP code on wrong Email OTP first, then valid deletion on a fresh step
    const step0Code = generateTotp(secret, 0);
    const delWrongEmailOtp = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        otp: '999999',
        totpCode: step0Code,
        secureDelete: true,
      });
      expect(delWrongEmailOtp.status).toBe(401);
      expect(delWrongEmailOtp.body.invalidOtp).toBe(true);

    // Replaying the consumed TOTP step0Code must be blocked
    const replayTotp = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        otp: emailOtp,
        totpCode: step0Code,
        secureDelete: true,
      });
    expect(replayTotp.status).toBe(401);
    expect(replayTotp.body.requires2FA).toBe(true);

    // Advancing to next TOTP window (stepOffset +1) with Password + Email OTP completes account deletion
    const step1Code = generateTotp(secret, 1);
    const delSuccess = await request(app)
      .post('/api/auth/delete-account')
      .set('Authorization', `Bearer ${u.token}`)
      .send({
        userId: u.user.id,
        password: u.password,
        otp: emailOtp,
        totpCode: step1Code,
        secureDelete: true,
      });
    expect(delSuccess.status).toBe(200);
    expect(delSuccess.body.success).toBe(true);
  });
});
