import request from 'supertest';
import { app, txWriteRateLimitStore } from '../api/index.ts';
import {
  storageService,
  flushPendingVaultEncryption,
  hydrateVaultAesGcmCache,
  clearVaultCacheForTest,
} from '../src/services/storageService.ts';
import { isSettlementTransaction } from '../src/utils/debtMatching.ts';

async function getBotToken(ua = 'Mozilla/5.0 FairShare-OfflineDirectTest'): Promise<string> {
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

async function createVerifiedUser(prefix: string, seed: number) {
  const username = `${prefix}_${seed}`;
  const email = `${username}@example.com`;
  const password = 'Str0ng!Password123';
  const botToken = await getBotToken();

  const reg = await request(app)
    .post('/api/auth/register-init')
    .set('User-Agent', 'Mozilla/5.0 FairShare-OfflineDirectTest')
    .send({
      name: `User ${username}`,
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
  if (otpReq.body?.code) {
    const ver = await request(app)
      .post('/api/auth/confirm-verify-email-otp')
      .set('Authorization', `Bearer ${token}`)
      .send({ email, userId: user.id, otp: otpReq.body.code });
    expect(ver.status).toBe(200);
  }
  return { user, token, email, password, username };
}

async function seedWallet(u: Awaited<ReturnType<typeof createVerifiedUser>>, amount: number) {
  const res = await request(app)
    .post('/api/test/seed-wallet-cash')
    .set('Authorization', `Bearer ${u.token}`)
    .send({ userId: u.user.id, walletCash: amount, currency: 'USD' });
  expect(res.status).toBe(200);
}

describe('Offline Direct Transactions Outbox & Atomic Batch Sync (/api/transactions/sync-direct-batch)', () => {
  const baseSeed = Date.now() % 1000000;

  it('syncs 75 offline direct transactions (mixed cashflow & direct debt) without losing any item and enforces idempotency + #76 quota cap', async () => {
    const userA = await createVerifiedUser('off75', baseSeed + 1);
    await seedWallet(userA, 5000);

    const store: Record<string, string> = {};
    const origLs = (globalThis as any).localStorage;
    try {
      (globalThis as any).localStorage = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
        key: (i: number) => Object.keys(store)[i] ?? null,
        get length() { return Object.keys(store).length; },
      };

      const startCash = 5000;
      let expectedDeltaUSD = 0;
      const baseTimeMs = Date.now() - 120 * 60 * 1000; // 2 hours ago, strictly chronological

      const sharedContact = {
        id: `c-online-local-${baseSeed}-shared`,
        name: `مورد_محلي_${baseSeed}`,
        phone: '70112233',
        mode: 'ONLINE' as const,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        createdAt: new Date(baseTimeMs).toISOString(),
      };

      // Queue 75 distinct direct transactions offline (mix of all 8 forms: undated/dated INCOME, EXPENSE, LEND, BORROW)
      const dueIsoBatch = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
      for (let i = 1; i <= 75; i++) {
        const txTimeIso = new Date(baseTimeMs + i * 15_000).toISOString();
        const amt = Number((10 + i * 0.25).toFixed(2));
        const txId = `tx-off-${baseSeed}-${i}`;
        const kind = i % 8;
        let txObj: any;
        let localContact: any = undefined;

        if (kind === 1 || kind === 5) {
          // Direct INCOME (1: undated, 5: dated)
          const isDated = kind === 5;
          if (!isDated) expectedDeltaUSD += amt;
          txObj = {
            id: txId,
            contactId: 'c-cashflow',
            contactName: isDated ? 'عائد مجدول' : 'دخل مباشر',
            signedAmount: amt,
            originalAmount: amt,
            originalCurrency: 'USD',
            category: 'Salary & Bonus',
            flowType: 'INCOME',
            ...(isDated ? { dueDate: dueIsoBatch, remainingAmount: amt } : {}),
            isDirectCashflow: true,
            isRequestCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: !isDated,
            date: txTimeIso,
            createdAt: txTimeIso,
            updatedAt: txTimeIso,
            offlinePendingSync: true,
            note: isDated ? `عائد مؤجل رقم ${i}` : `دخل مباشر رقم ${i}`,
          };
        } else if (kind === 2 || kind === 4) {
          // Direct EXPENSE (2: undated, 4: dated)
          const isDated = kind === 4;
          if (!isDated) expectedDeltaUSD -= amt;
          txObj = {
            id: txId,
            contactId: 'c-cashflow',
            contactName: isDated ? 'التزام مجدول' : 'مصروف مباشر',
            signedAmount: -amt,
            originalAmount: amt,
            originalCurrency: 'USD',
            category: isDated ? 'Bills & Utilities' : 'Groceries',
            flowType: 'EXPENSE',
            ...(isDated ? { dueDate: dueIsoBatch, remainingAmount: amt } : {}),
            isDirectCashflow: true,
            isRequestCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: !isDated,
            date: txTimeIso,
            createdAt: txTimeIso,
            updatedAt: txTimeIso,
            offlinePendingSync: true,
            note: isDated ? `فاتورة مؤجلة رقم ${i}` : `مصروف مباشر رقم ${i}`,
          };
        } else if (kind === 3 || kind === 6) {
          // Direct Debt YOU_PAID_THEM / LEND (3: undated, 6: dated)
          const isDated = kind === 6;
          expectedDeltaUSD -= amt;
          localContact = sharedContact;
          txObj = {
            id: txId,
            contactId: sharedContact.id,
            contactName: sharedContact.name,
            signedAmount: -amt,
            originalAmount: amt,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            ...(isDated ? { dueDate: dueIsoBatch } : {}),
            isDirectDebt: true,
            isDirectCashflow: false,
            isRequestCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
            remainingAmount: amt,
            date: txTimeIso,
            createdAt: txTimeIso,
            updatedAt: txTimeIso,
            offlinePendingSync: true,
            note: isDated ? `دين مباشر لك بأجل رقم ${i}` : `دين مباشر لك رقم ${i}`,
          };
        } else {
          // Direct Debt THEY_GAVE_YOU / BORROW (7: undated, 0: dated)
          const isDated = kind === 0;
          expectedDeltaUSD += amt;
          localContact = sharedContact;
          txObj = {
            id: txId,
            contactId: sharedContact.id,
            contactName: sharedContact.name,
            signedAmount: amt,
            originalAmount: amt,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'THEY_GAVE_YOU',
            ...(isDated ? { dueDate: dueIsoBatch } : {}),
            isDirectDebt: true,
            isDirectCashflow: false,
            isRequestCashflow: false,
            mode: 'ONLINE',
            status: 'CONFIRMED',
            settled: false,
            remainingAmount: amt,
            date: txTimeIso,
            createdAt: txTimeIso,
            updatedAt: txTimeIso,
            offlinePendingSync: true,
            note: isDated ? `دين مباشر عليك بأجل رقم ${i}` : `دين مباشر عليك رقم ${i}`,
          };
        }

        storageService.enqueueOfflineDirectOp({
          opId: txId,
          userId: userA.user.id,
          accountId: userA.user.id,
          createdAt: txTimeIso,
          transaction: txObj,
          ...(localContact ? { localContact } : {}),
        });
      }

      // Verify synchronous encrypted persistence in localStorage
      const rawOutbox = store['fairshare_offline_direct_outbox_v1'];
      expect(rawOutbox).toMatch(/^fs_enc_v[12]:/);
      expect(rawOutbox).not.toContain(`tx-off-${baseSeed}-1`);

      const loadedOutbox = storageService.getOfflineDirectOutbox(userA.user.id);
      expect(loadedOutbox).toHaveLength(75);
      expect(storageService.isTxQueuedInOfflineDirectOutbox(userA.user.id, `tx-off-${baseSeed}-75`)).toBe(true);

      // Flush batch to server
      const syncRes = await request(app)
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.username,
          mode: 'ONLINE',
          items: loadedOutbox.map((q) => ({
            opId: q.opId,
            accountId: q.accountId,
            transaction: q.transaction,
            ...(q.localContact ? { localContact: q.localContact } : {}),
          })),
        });

      expect(syncRes.status).toBe(200);
      expect(syncRes.body.success).toBe(true);
      expect(syncRes.body.appliedCount).toBe(75);
      expect(syncRes.body.idempotentCount).toBe(0);
      expect(syncRes.body.rejectedCount).toBe(0);
      expect(syncRes.body.results).toHaveLength(75);
      expect(syncRes.body.results.every((r: any) => r.status === 'APPLIED')).toBe(true);

      const expectedWallet = Math.round((startCash + expectedDeltaUSD) * 100) / 100;
      expect(Math.abs(Number(syncRes.body.primaryWalletCash) - expectedWallet)).toBeLessThanOrEqual(0.01);

      // Verify ALL 75 transactions exist on server after /api/sync/restore
      const restoreRes = await request(app)
        .get('/api/sync/restore')
        .set('Authorization', `Bearer ${userA.token}`)
        .query({ userId: userA.user.id, accountId: userA.user.id, mode: 'ONLINE' });
      expect(restoreRes.status).toBe(200);
      expect(restoreRes.body.hasData).toBe(true);
      const serverIds = new Set((restoreRes.body.transactions || []).map((t: any) => t.id));
      for (let i = 1; i <= 75; i++) {
        expect(serverIds.has(`tx-off-${baseSeed}-${i}`)).toBe(true);
      }
      expect(Math.abs(Number(restoreRes.body.walletCash) - expectedWallet)).toBeLessThanOrEqual(0.01);

      // Remove synced ops from outbox
      storageService.removeOfflineDirectOps(
        userA.user.id,
        loadedOutbox.map((o) => o.opId)
      );
      expect(storageService.getOfflineDirectOutbox(userA.user.id)).toHaveLength(0);

      // Idempotent replay of exact same 75 items: must NOT double-apply wallet cash!
      const replayRes = await request(app)
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.username,
          mode: 'ONLINE',
          items: loadedOutbox.map((q) => ({
            opId: q.opId,
            accountId: q.accountId,
            transaction: q.transaction,
          })),
        });
      expect(replayRes.status).toBe(200);
      expect(replayRes.body.appliedCount).toBe(0);
      expect(replayRes.body.idempotentCount).toBe(75);
      expect(replayRes.body.rejectedCount).toBe(0);
      expect(Math.abs(Number(replayRes.body.primaryWalletCash) - expectedWallet)).toBeLessThanOrEqual(0.01);

      // #76 direct tx in 24h must be rejected with QUOTA_EXCEEDED without touching the 75 persisted txs
      const item76 = {
        opId: `tx-off-${baseSeed}-76`,
        accountId: userA.user.id,
        transaction: {
          id: `tx-off-${baseSeed}-76`,
          contactId: 'c-cashflow',
          contactName: 'دخل فائض',
          signedAmount: 25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Salary & Bonus',
          flowType: 'INCOME',
          isDirectCashflow: true,
          isRequestCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        },
      };
      const quotaRes = await request(app)
        .post('/api/transactions/sync-direct-batch')
        .set('Authorization', `Bearer ${userA.token}`)
        .send({
          userId: userA.user.id,
          accountId: userA.user.id,
          username: userA.username,
          mode: 'ONLINE',
          items: [item76],
        });
      expect(quotaRes.status).toBe(200);
      expect(quotaRes.body.appliedCount).toBe(0);
      expect(quotaRes.body.rejectedCount).toBe(1);
      expect(quotaRes.body.results[0].reasonCode).toBe('QUOTA_EXCEEDED');

      // Quarantine item #76 in storageService and ensure it reads back cleanly
      storageService.quarantineOfflineDirectOps(userA.user.id, [
        {
          opId: item76.opId,
          userId: userA.user.id,
          accountId: userA.user.id,
          createdAt: new Date().toISOString(),
          transaction: item76.transaction as any,
          reasonCode: 'QUOTA_EXCEEDED',
          error: quotaRes.body.results[0].error,
          failedAt: new Date().toISOString(),
        },
      ]);
      const quarantined = storageService.getOfflineDirectQuarantine(userA.user.id);
      expect(quarantined).toHaveLength(1);
      expect(quarantined[0].reasonCode).toBe('QUOTA_EXCEEDED');
    } finally {
      (globalThis as any).localStorage = origLs;
    }
  });

  it('isolates poison-pill items in a batch (valid items APPLIED, invalid/insufficient items REJECTED) and blocks peer/spoofing attacks', async () => {
    const userB = await createVerifiedUser('offsec_b', baseSeed + 2);
    const otherUser = await createVerifiedUser('offsec_c', baseSeed + 3);
    await seedWallet(userB, 100);

    // Cross-user unauthorized batch sync -> 403
    const crossUserRes = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({
        userId: otherUser.user.id,
        accountId: otherUser.user.id,
        mode: 'ONLINE',
        items: [],
      });
    expect(crossUserRes.status).toBe(403);

    const nowIso = new Date().toISOString();
    const spoofedPastQuota = new Date(Date.now() - 10 * 86400_000).toISOString();
    const mixedBatch = [
      // 0: Valid direct income (+50 USD -> wallet 150) WITH spoofed serverQuotaAt & settlement-like note
      {
        opId: `valid_inc_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_valid_inc_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'دخل',
          signedAmount: 50,
          originalAmount: 50,
          originalCurrency: 'USD',
          category: 'Salary & Bonus',
          flowType: 'INCOME',
          isDirectCashflow: true,
          isRequestCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: nowIso,
          serverQuotaAt: spoofedPastQuota,
          note: 'تصفية كامل الدين كملاحظة نصية فقط',
        },
      },
      // 1: Poison pill - Peer request disguised inside batch
      {
        opId: `peer_req_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_peer_req_${baseSeed}`,
          contactId: 'c-online-friend1',
          contactName: otherUser.username,
          targetUsername: otherUser.username,
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          isDirectCashflow: false,
          isRequestCashflow: true,
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: nowIso,
        },
      },
      // 2: Poison pill - Direct debt targeting a verified friend contact ID (c-online-...)
      {
        opId: `peer_cid_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_peer_cid_${baseSeed}`,
          contactId: 'c-online-99999',
          contactName: otherUser.username,
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          isDirectDebt: true,
          isRequestCashflow: false,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: nowIso,
        },
      },
      // 3: Poison pill - Reserved settlement ID prefix
      {
        opId: `settle_id_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx-settle-spoof-${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'x',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          category: 'Groceries',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: nowIso,
        },
      },
      // 4: Poison pill - Inversion attack (INCOME with negative signedAmount)
      {
        opId: `inv_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_inv_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'x',
          signedAmount: -15,
          originalAmount: 15,
          originalCurrency: 'USD',
          category: 'Salary & Bonus',
          flowType: 'INCOME',
          isDirectCashflow: true,
          date: nowIso,
        },
      },
      // 5: Poison pill - Insufficient wallet cash (wallet has 150, tries to spend 500)
      {
        opId: `insuff_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_insuff_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'شراء كبير',
          signedAmount: -500,
          originalAmount: 500,
          originalCurrency: 'USD',
          category: 'Shopping',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: nowIso,
        },
      },
      // 6: Poison pill - Below 0.05 minimum
      {
        opId: `min_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_min_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'صغير',
          signedAmount: -0.01,
          originalAmount: 0.01,
          originalCurrency: 'USD',
          category: 'Other',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: nowIso,
        },
      },
      // 7: Valid direct expense within remaining balance (-40 USD -> wallet 110)
      {
        opId: `valid_exp_${baseSeed}`,
        accountId: userB.user.id,
        transaction: {
          id: `tx_valid_exp_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'وقود',
          signedAmount: -40,
          originalAmount: 40,
          originalCurrency: 'USD',
          category: 'Transport',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: new Date(Date.now() + 1000).toISOString(),
        },
      },
    ];

    const res = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${userB.token}`)
      .send({
        userId: userB.user.id,
        accountId: userB.user.id,
        username: userB.username,
        mode: 'ONLINE',
        items: mixedBatch,
      });

    expect(res.status).toBe(200);
    expect(res.body.appliedCount).toBe(2);
    expect(res.body.rejectedCount).toBe(6);

    const results = res.body.results;
    expect(results[0].status).toBe('APPLIED');
    // Server must overwrite spoofed past serverQuotaAt with authoritative timestamp!
    expect(results[0].transaction.serverQuotaAt).not.toBe(spoofedPastQuota);
    // Settlement keyword inside direct tx note must NOT classify it as a settlement tx
    expect(isSettlementTransaction(results[0].transaction)).toBe(false);

    expect(results[1].status).toBe('REJECTED');
    expect(results[1].reasonCode).toBe('DIRECT_ONLY_REQUIRED');

    expect(results[2].status).toBe('REJECTED');
    expect(results[2].reasonCode).toBe('PEER_CONTACT_FORBIDDEN');

    expect(results[3].status).toBe('REJECTED');
    expect(results[3].reasonCode).toBe('INVALID_TRANSACTION_ID');

    expect(results[4].status).toBe('REJECTED');
    expect(results[4].reasonCode).toBe('INVERSION_ATTACK');

    expect(results[5].status).toBe('REJECTED');
    expect(results[5].reasonCode).toBe('INSUFFICIENT_WALLET_CASH');

    expect(results[6].status).toBe('REJECTED');
    expect(['INVALID_AMOUNT', 'BELOW_MINIMUM_OR_INVALID_AMOUNT']).toContain(results[6].reasonCode);

    expect(results[7].status).toBe('APPLIED');
    expect(Math.abs(Number(res.body.primaryWalletCash) - 110)).toBeLessThanOrEqual(0.01);
  });

  it('requires single CREATE_TRANSACTION Step-Up verification when account PIN lock is enabled and flushes entire batch once verified', async () => {
    const userPin = await createVerifiedUser('offpin', baseSeed + 4);
    await seedWallet(userPin, 300);

    const setPinRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${userPin.token}`)
      .send({
        userId: userPin.user.id,
        currentPassword: userPin.password,
        pinCode: '2468',
      });
    expect(setPinRes.status).toBe(200);

    const items = Array.from({ length: 5 }, (_, idx) => ({
      opId: `pin_tx_${baseSeed}_${idx}`,
      accountId: userPin.user.id,
      transaction: {
        id: `tx_pin_${baseSeed}_${idx}`,
        contactId: 'c-cashflow',
        contactName: 'مشتريات',
        signedAmount: -(10 + idx),
        originalAmount: 10 + idx,
        originalCurrency: 'USD',
        category: 'Shopping',
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        date: new Date(Date.now() + idx * 1000).toISOString(),
      },
    }));

    // Attempt batch flush without stepUpToken -> must return 403 stepUpRequired
    const blockedRes = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${userPin.token}`)
      .send({
        userId: userPin.user.id,
        accountId: userPin.user.id,
        username: userPin.username,
        mode: 'ONLINE',
        items,
      });
    expect(blockedRes.status).toBe(403);
    expect(blockedRes.body.stepUpRequired).toBe(true);
    expect(blockedRes.body.action).toBe('CREATE_TRANSACTION');

    // Verify Step-Up once for CREATE_TRANSACTION
    const stepUpRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${userPin.token}`)
      .send({
        userId: userPin.user.id,
        action: 'CREATE_TRANSACTION',
        pinCode: '2468',
      });
    expect(stepUpRes.status).toBe(200);
    expect(stepUpRes.body.stepUpToken).toBeTruthy();

    // Retry entire batch with single stepUpToken -> succeeds for all 5 items
    const allowedRes = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${userPin.token}`)
      .send({
        userId: userPin.user.id,
        accountId: userPin.user.id,
        username: userPin.username,
        mode: 'ONLINE',
        stepUpToken: stepUpRes.body.stepUpToken,
        items,
      });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.body.appliedCount).toBe(5);
    expect(allowedRes.body.rejectedCount).toBe(0);
    // 300 - (10+11+12+13+14 = 60) = 240
    expect(Math.abs(Number(allowedRes.body.primaryWalletCash) - 240)).toBeLessThanOrEqual(0.01);
  });

  it('prevents /api/sync/backup from hijacking offlinePendingSync direct txs and returns authoritative walletCash on all-rejected batch', async () => {
    const user = await createVerifiedUser('off_bkp_iso', baseSeed + 5);
    await seedWallet(user, 250);

    const offlineTxId = `tx_off_iso_${baseSeed}`;
    const nowIso = new Date().toISOString();
    const offlinePendingTx = {
      id: offlineTxId,
      contactId: 'c-cashflow',
      contactName: 'وقود',
      signedAmount: -35,
      originalAmount: 35,
      originalCurrency: 'USD',
      category: 'Transport',
      flowType: 'EXPENSE',
      isDirectCashflow: true,
      isRequestCashflow: false,
      offlinePendingSync: true,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      date: nowIso,
      createdAt: nowIso,
    };

    // 1. Even if /api/sync/backup is called before the outbox flushes, server must ignore offlinePendingSync direct txs
    const bkpRes = await request(app)
      .post('/api/sync/backup')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        username: user.username,
        mode: 'ONLINE',
        contacts: [],
        transactions: [offlinePendingTx],
      });
    expect(bkpRes.status).toBe(200);
    expect(bkpRes.body.walletCash).toBe(250);

    // 2. Subsequent /api/transactions/sync-direct-batch must apply it cleanly (NO ID_CONFLICT) with serverWalletApplied=true
    const batchRes = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        username: user.username,
        mode: 'ONLINE',
        items: [
          {
            opId: offlineTxId,
            accountId: user.user.id,
            transaction: offlinePendingTx,
          },
        ],
      });
    expect(batchRes.status).toBe(200);
    expect(batchRes.body.appliedCount).toBe(1);
    expect(batchRes.body.rejectedCount).toBe(0);
    expect(batchRes.body.results[0].status).toBe('APPLIED');
    expect(batchRes.body.results[0].transaction.serverWalletApplied).toBe(true);
    expect(Math.abs(Number(batchRes.body.primaryWalletCash) - 215)).toBeLessThanOrEqual(0.01);

    // 3. An ALL-rejected batch (e.g. 0.5 LBP below zero-decimal min 1) still returns authoritative walletCashByAccount & primaryWalletCash
    const allRejectedRes = await request(app)
      .post('/api/transactions/sync-direct-batch')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        username: user.username,
        mode: 'ONLINE',
        items: [
          {
            opId: `rej_lbp_${baseSeed}`,
            accountId: user.user.id,
            transaction: {
              id: `tx_rej_lbp_${baseSeed}`,
              contactId: 'c-cashflow',
              contactName: 'قهوة',
              signedAmount: -0.5,
              originalAmount: 0.5,
              originalCurrency: 'LBP',
              category: 'Dining',
              flowType: 'EXPENSE',
              isDirectCashflow: true,
              date: new Date().toISOString(),
            },
          },
        ],
      });
    expect(allRejectedRes.status).toBe(200);
    expect(allRejectedRes.body.appliedCount).toBe(0);
    expect(allRejectedRes.body.rejectedCount).toBe(1);
    expect(['INVALID_AMOUNT', 'BELOW_MINIMUM_OR_INVALID_AMOUNT']).toContain(allRejectedRes.body.results[0].reasonCode);
    expect(Math.abs(Number(allRejectedRes.body.primaryWalletCash) - 215)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(Number(allRejectedRes.body.walletCashByAccount?.[user.user.id]) - 215)).toBeLessThanOrEqual(0.01);
  });

  it('refunds TX_WRITE_MUTATION_PATHS write rate-limit slot on 403 stepUpRequired and aligns edit-direct zero-decimal minimum', async () => {
    const user = await createVerifiedUser('off_rl_step', baseSeed + 6);
    await seedWallet(user, 500);

    // Create a direct LBP transaction first (while no PIN is set)
    const lbpTxId = `tx_lbp_ed_${baseSeed}`;
    const createRes = await request(app)
      .post('/api/transactions/create-direct')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        mode: 'ONLINE',
        transaction: {
          id: lbpTxId,
          contactId: 'c-cashflow',
          contactName: 'سوبرماركت',
          signedAmount: -1,
          originalAmount: 50000,
          originalCurrency: 'LBP',
          category: 'Groceries',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          date: new Date().toISOString(),
        },
      });
    expect(createRes.status).toBe(200);

    // Enable PIN lock so edit-direct triggers 403 stepUpRequired
    const setPinRes = await request(app)
      .post('/api/auth/update-profile')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        currentPassword: user.password,
        pinCode: '1357',
      });
    expect(setPinRes.status).toBe(200);

    const rlKey = `txw:sub:${String(user.user.id).trim().toLowerCase()}`;
    txWriteRateLimitStore.delete(rlKey);

    // Trigger 403 stepUpRequired on /api/transactions/edit-direct (which is in TX_WRITE_MUTATION_PATHS)
    const challengeRes = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        transactionId: lbpTxId,
        updates: { note: 'Needs step-up' },
      });
    expect(challengeRes.status).toBe(403);
    expect(challengeRes.body.stepUpRequired).toBe(true);

    // The 403 stepUpRequired prompt MUST NOT leave a consumed slot in txWriteRateLimitStore
    expect(txWriteRateLimitStore.get(rlKey)?.timestamps?.length || 0).toBe(0);

    // Verify Step-Up once, then test edit-direct rejects 0.5 LBP (< 1)
    const stepUpRes = await request(app)
      .post('/api/security/verify-step-up')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ userId: user.user.id, action: 'EDIT_TRANSACTION', pinCode: '1357' });
    expect(stepUpRes.status).toBe(200);

    const invalidLbpEdit = await request(app)
      .post('/api/transactions/edit-direct')
      .set('Authorization', `Bearer ${user.token}`)
      .send({
        userId: user.user.id,
        accountId: user.user.id,
        transactionId: lbpTxId,
        stepUpToken: stepUpRes.body.stepUpToken,
        updates: { originalAmount: 0.5 },
      });
    expect(invalidLbpEdit.status).toBe(400);
    expect(invalidLbpEdit.body.belowMinimumAmount).toBe(true);
    // Only 1 actual write attempt consumed a slot
    expect(txWriteRateLimitStore.get(rlKey)?.timestamps?.length).toBe(1);
  });

  it('preserves pending AES outbox mutations during hydration, survives fast-tab-close seed before flush, and emits QuotaExceededEvent', async () => {
    const idbData = new Map<string, any>();
    const createMockIdb = () => ({
      open: () => {
        const req: any = { onsuccess: null, onerror: null, onupgradeneeded: null };
        queueMicrotask(() => {
          const dbObj = {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            transaction: () => {
              const tx: any = {
                oncomplete: null,
                onerror: null,
                objectStore: () => ({
                  get: (k: string) => {
                    const r: any = { onsuccess: null, onerror: null, result: idbData.get(k) };
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                  put: (val: any, k: string) => {
                    const r: any = { onsuccess: null, onerror: null };
                    idbData.set(k, val);
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                  delete: (k: string) => {
                    const r: any = { onsuccess: null, onerror: null };
                    idbData.delete(k);
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  },
                }),
              };
              queueMicrotask(() => tx.oncomplete?.());
              return tx;
            },
          };
          req.result = dbObj;
          req.onsuccess?.();
        });
        return req;
      },
    });

    const origLs = (globalThis as any).localStorage;
    const origIdb = (globalThis as any).indexedDB;
    const origWin = (globalThis as any).window;
    const origCustomEvent = (globalThis as any).CustomEvent;
    const storeMap = new Map<string, string>();
    const dispatchedEvents: string[] = [];

    (globalThis as any).localStorage = {
      getItem: (k: string) => storeMap.get(k) ?? null,
      setItem: (k: string, v: string) => { storeMap.set(k, String(v)); },
      removeItem: (k: string) => { storeMap.delete(k); },
      key: (idx: number) => Array.from(storeMap.keys())[idx] ?? null,
      get length() { return storeMap.size; },
    };
    (globalThis as any).indexedDB = createMockIdb();
    (globalThis as any).CustomEvent = class MockCustomEvent {
      type: string;
      detail: any;
      constructor(type: string, init?: { detail?: any }) {
        this.type = type;
        this.detail = init?.detail;
      }
    };
    (globalThis as any).window = {
      dispatchEvent: (ev: any) => {
        if (ev?.type) dispatchedEvents.push(ev.type);
        return true;
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };

    try {
      clearVaultCacheForTest();
      const uid = `vault_off_${baseSeed}`;
      storageService.enqueueOfflineDirectOp({
        opId: `op1_${baseSeed}`,
        userId: uid,
        accountId: uid,
        createdAt: new Date().toISOString(),
        transaction: {
          id: `tx1_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'بنزين',
          signedAmount: -12,
          originalAmount: 12,
          originalCurrency: 'USD',
          category: 'Transport',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        } as any,
      });

      // Before async AES upgrade completes, seed is temporarily present to guarantee fast-tab-close decryptability
      expect(storeMap.get('fairshare_device_vault_seed_v1')).toBeTruthy();

      // Once flush finishes with no legacy entries left, the seed is purged and outbox is fs_aes_v1:
      await flushPendingVaultEncryption();
      expect(storeMap.get('fairshare_device_vault_seed_v1')).toBeUndefined();
      expect(storeMap.get('fairshare_offline_direct_outbox_v1')).toMatch(/^fs_aes_v1:/);

      // Clear in-memory cache and trigger concurrent hydration while immediately enqueuing op2
      clearVaultCacheForTest();
      const hydPromise = hydrateVaultAesGcmCache();
      storageService.enqueueOfflineDirectOp({
        opId: `op2_${baseSeed}`,
        userId: uid,
        accountId: uid,
        createdAt: new Date().toISOString(),
        transaction: {
          id: `tx2_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'قهوة',
          signedAmount: -5,
          originalAmount: 5,
          originalCurrency: 'USD',
          category: 'Dining',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        } as any,
      });
      await hydPromise;
      await flushPendingVaultEncryption();

      const mergedOutbox = storageService.getOfflineDirectOutbox(uid);
      expect(mergedOutbox.map((x) => x.opId).sort()).toEqual([`op1_${baseSeed}`, `op2_${baseSeed}`].sort());

      // QuotaExceededError emits fairshare:storage-quota-exceeded and sets warning flag
      (globalThis as any).localStorage.setItem = () => {
        const err: any = new Error('Quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      };
      storageService.enqueueOfflineDirectOp({
        opId: `op3_${baseSeed}`,
        userId: uid,
        accountId: uid,
        createdAt: new Date().toISOString(),
        transaction: {
          id: `tx3_${baseSeed}`,
          contactId: 'c-cashflow',
          contactName: 'فائض',
          signedAmount: -1,
          originalAmount: 1,
          originalCurrency: 'USD',
          category: 'Other',
          flowType: 'EXPENSE',
          isDirectCashflow: true,
          mode: 'ONLINE',
          status: 'CONFIRMED',
          date: new Date().toISOString(),
        } as any,
      });
      expect(storageService.isStorageQuotaExceeded()).toBe(true);
      expect(dispatchedEvents).toContain('fairshare:storage-quota-exceeded');
    } finally {
      (globalThis as any).localStorage = origLs;
      (globalThis as any).indexedDB = origIdb;
      (globalThis as any).window = origWin;
      (globalThis as any).CustomEvent = origCustomEvent;
      clearVaultCacheForTest();
    }
  });
});
