import request from 'supertest';
import { app } from '../api/index.ts';
import { MIN_TRANSACTION_AMOUNT, isAmountBelowMinimum } from '../src/utils/currencyRates.ts';
import {
  isTransactionForContact,
  getNormalizedSignedAmount,
  calculateContactDebtMetrics,
  reconcilePendingAmountModification,
  isContactOnline,
  isTransactionOnline,
} from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';
import { storageService } from '../src/services/storageService';

describe('Online Debt Acceptance, Transaction Stability & Counterparty Balance Display', () => {
  const userA_username = 'alice';
  const userB_username = 'bob';

  const txFromAlice: Transaction = {
    id: 'tx-1730000000-abcd',
    senderUsername: 'alice',
    targetUsername: 'bob',
    contactName: '@bob',
    originalAmount: 150,
    signedAmount: -150, // Alice lent 150 (people owe Alice, so negative in FairShare)
    originalCurrency: 'USD',
    mode: 'ONLINE',
    status: 'CONFIRMED',
    category: 'General',
    isDirectCashflow: false,
    flowType: 'THEY_GAVE_YOU',
    date: new Date().toISOString(),
  };

  const mirroredTxForBob: Transaction = {
    id: 'tx_mirror_1730000001_efgh',
    originalTxId: 'tx-1730000000-abcd',
    senderUsername: 'alice',
    targetUsername: 'bob',
    contactName: '@alice',
    originalAmount: 150,
    signedAmount: 150, // Bob owes 150 (Bob owes money, so positive in FairShare)
    originalCurrency: 'USD',
    mode: 'ONLINE',
    status: 'CONFIRMED',
    category: 'General',
    isDirectCashflow: false,
    flowType: 'YOU_PAID_THEM',
    date: new Date().toISOString(),
  };

  describe('Issue 1: Transaction Stability (No flickering, ID hopping, or sign flipping)', () => {
    test('Alice (sender) preserves authentic ID and sign even when encountering mirrored transaction', () => {
      // Alice perspective on original transaction
      const aliceNormalizedOriginal = getNormalizedSignedAmount(txFromAlice, userA_username);
      expect(aliceNormalizedOriginal).toBe(-150);

      // Alice perspective on mirrored copy if synced
      const aliceNormalizedMirror = getNormalizedSignedAmount(mirroredTxForBob, userA_username);
      expect(aliceNormalizedMirror).toBe(-150); // Inverted back to Alice's true perspective!
    });

    test('Bob (recipient) preserves recipient perspective on both copies', () => {
      // Bob perspective on mirrored copy
      const bobNormalizedMirror = getNormalizedSignedAmount(mirroredTxForBob, userB_username);
      expect(bobNormalizedMirror).toBe(150);

      // Bob perspective on original copy (if received via pending incoming)
      const bobNormalizedOriginal = getNormalizedSignedAmount(txFromAlice, userB_username);
      expect(bobNormalizedOriginal).toBe(150); // Inverted from Alice's sign for Bob!
    });
  });

  describe('Issue 2: Counterparty Balance Display in "أموال لك / عليك عند الناس"', () => {
    test('Bob correctly associates confirmed transaction with Alice contact regardless of format', () => {
      const contactAliceWithAt: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const contactAliceWithoutAt: Contact = {
        id: 'cnt-alice-2',
        name: 'alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      // Both should match mirrored transaction
      expect(isTransactionForContact(mirroredTxForBob, contactAliceWithAt, userB_username)).toBe(true);
      expect(isTransactionForContact(mirroredTxForBob, contactAliceWithoutAt, userB_username)).toBe(true);

      // Both should match original transaction
      expect(isTransactionForContact(txFromAlice, contactAliceWithAt, userB_username)).toBe(true);
      expect(isTransactionForContact(txFromAlice, contactAliceWithoutAt, userB_username)).toBe(true);
    });

    test('Bob calculates exact net balance of 150 USD owed to Alice', () => {
      const contactAlice: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactAlice, [mirroredTxForBob], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
      expect(metrics.totalPaidUSD).toBe(0);
    });

    test('Bob calculates exact net balance of 150 USD even if only original txFromAlice is present in ledger', () => {
      const contactAlice: Contact = {
        id: 'cnt-alice-1',
        name: '@alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactAlice, [txFromAlice], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
    });

    test('Bob calculates exact net balance of 150 USD even if contact has generic name "حسابي" but has peer id/username', () => {
      const contactWithGenericName: Contact = {
        id: 'c-online-alice',
        name: 'حسابي',
        username: 'alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      expect(isTransactionForContact(mirroredTxForBob, contactWithGenericName, userB_username)).toBe(true);

      const metrics = calculateContactDebtMetrics(contactWithGenericName, [mirroredTxForBob], userB_username);
      expect(metrics.netBalanceUSD).toBe(150);
      expect(metrics.totalGivenUSD).toBe(150);
      expect(metrics.totalPaidUSD).toBe(0);
    });

    test('Alice (sender) calculates exact net balance of -150 USD (people owe her)', () => {
      const contactBob: Contact = {
        id: 'c-online-bob',
        name: '@bob',
        username: 'bob',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      const metrics = calculateContactDebtMetrics(contactBob, [txFromAlice], userA_username);
      expect(metrics.netBalanceUSD).toBe(-150);
      expect(metrics.totalPaidUSD).toBe(150);
    });
  });

  describe('Issue 3: Universal 0.05 Minimum Amount Invariant (Online, Repayments, Settlements, Edits)', () => {
    const ts = Date.now();
    const userMinA = `mina_${ts}`;
    const userMinB = `minb_${ts}`;
    let testDebtId = '';

    beforeAll(async () => {
      // Register User Min A & B
      const rA = await request(app).post('/api/auth/register-init').send({
        username: userMinA,
        email: `${userMinA}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'User Min A',
      });
      expect([200, 201]).toContain(rA.status);

      const rB = await request(app).post('/api/auth/register-init').send({
        username: userMinB,
        email: `${userMinB}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'User Min B',
      });
      expect([200, 201]).toContain(rB.status);

      for (const u of [
        { id: rA.body.user.id, email: `${userMinA}@fairshare-test.org` },
        { id: rB.body.user.id, email: `${userMinB}@fairshare-test.org` },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').send({
          email: u.email,
          userId: u.id,
          otp: otpCode,
        });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Connect as friends
      const frRes = await request(app).post('/api/friends/send-request').send({
        senderUserId: rA.body.user.id,
        senderUsername: userMinA,
        senderName: 'User Min A',
        targetUsername: userMinB,
      });
      expect(frRes.status).toBe(200);
      expect(frRes.body.fakeSuccess).toBeFalsy();
      if (!frRes.body?.autoAccepted) {
        const reqId = frRes.body?.request?.id;
        expect(reqId).toBeTruthy();
        const accRes = await request(app).post('/api/friends/respond').send({
          requestId: reqId,
          username: userMinB,
          action: 'ACCEPT',
        });
        expect(accRes.status).toBe(200);
        expect(accRes.body.success).toBe(true);
      }
    });

    test('3.1 Currency Rates Utility & Minimum Amount Constant (0.05)', () => {
      expect(MIN_TRANSACTION_AMOUNT).toBe(0.05);
      expect(isAmountBelowMinimum(0.04)).toBe(true);
      expect(isAmountBelowMinimum(0.0499)).toBe(true);
      expect(isAmountBelowMinimum(0.01)).toBe(true);
      expect(isAmountBelowMinimum(0)).toBe(true);
      expect(isAmountBelowMinimum(-5)).toBe(true);
      expect(isAmountBelowMinimum('0.04')).toBe(true);

      expect(isAmountBelowMinimum(0.05)).toBe(false);
      expect(isAmountBelowMinimum(0.051)).toBe(false);
      expect(isAmountBelowMinimum(1)).toBe(false);
      expect(isAmountBelowMinimum('0.05')).toBe(false);
    });

    test('3.2 Backend Transaction Creation rejects amount < 0.05 and accepts >= 0.05', async () => {
      // Rejects 0.04
      const failRes = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userMinA,
          targetUsername: userMinB,
          transaction: {
            id: `tx_sub_${Date.now()}`,
            contactName: userMinB,
            originalAmount: 0.04,
            signedAmount: -0.04,
            originalCurrency: 'USD',
            category: 'General',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(failRes.status).toBe(400);
      expect(failRes.body.success).toBe(false);

      // Accepts 0.05
      const okRes = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userMinA,
          targetUsername: userMinB,
          transaction: {
            id: `tx_ok_${Date.now()}`,
            contactName: userMinB,
            originalAmount: 0.05,
            signedAmount: -0.05,
            originalCurrency: 'USD',
            category: 'General',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(okRes.status).toBeLessThan(400);
      expect(okRes.body.success).toBe(true);

      // Create a 50 USD debt for testing settlements
      testDebtId = `tx_debt_${Date.now()}`;
      const debtRes = await request(app)
        .post('/api/transactions/create-online')
        .send({
          senderUsername: userMinA,
          targetUsername: userMinB,
          transaction: {
            id: testDebtId,
            contactName: userMinB,
            originalAmount: 50,
            signedAmount: -50,
            originalCurrency: 'USD',
            category: 'General',
            mode: 'ONLINE',
            date: new Date().toISOString(),
          },
        });
      expect(debtRes.status).toBe(200);
    });

    test('3.3 Backend Partial Repayment & Settlement rejects amounts < 0.05', async () => {
      const repRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .send({
          debtTransactionId: testDebtId,
          payerUsername: userMinB,
          recipientUsername: userMinA,
          paymentAmount: 0.03,
          currency: 'USD',
        });
      expect(repRes.status).toBe(400);
      expect(repRes.body.success).toBe(false);

      const multiRes = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .send({
          payerUsername: userMinB,
          recipientUsername: userMinA,
          paymentAmount: 0.02,
          currency: 'USD',
          debtTransactionIds: [testDebtId],
        });
      expect(multiRes.status).toBe(400);
      expect(multiRes.body.success).toBe(false);

      const triRes = await request(app)
        .post('/api/transactions/tri-currency-settle')
        .send({
          debtTransactionId: testDebtId,
          payerUsername: userMinB,
          recipientUsername: userMinA,
          paymentAmountInB: 0.04,
          debtCurrency: 'USD',
          settlementCurrency: 'USD',
          accountLedgerCurrency: 'USD',
          exchangeRates: { rateAtoB: 1, rateBtoC: 1, rateAtoC: 1 },
        });
      expect(triRes.status).toBe(400);
      expect(triRes.body.success).toBe(false);

      const setRes = await request(app)
        .post('/api/transactions/settle')
        .send({
          transactionId: testDebtId,
          payerUsername: userMinB,
          amount: 0.01,
        });
      expect(setRes.status).toBe(400);
      expect(setRes.body.success).toBe(false);

      // Rejects partial payment that leaves remaining debt < 0.05 (49.98 on 50 debt leaves 0.02)
      const leaveRemRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .send({
          debtTransactionId: testDebtId,
          payerUsername: userMinB,
          recipientUsername: userMinA,
          paymentAmount: 49.98,
          currency: 'USD',
        });
      expect(leaveRemRes.status).toBe(400);
      expect(leaveRemRes.body.success).toBe(false);
    });

    test('3.4 Backend Modifications & Edit rejects new amounts < 0.05', async () => {
      const editRes = await request(app)
        .post('/api/transactions/edit-pending')
        .send({
          transactionId: testDebtId,
          senderUsername: userMinA,
          newAmount: 0.02,
        });
      expect(editRes.status).toBe(400);
      expect(editRes.body.success).toBe(false);

      const modRes = await request(app)
        .post('/api/transactions/modify-debt')
        .send({
          transactionId: testDebtId,
          actorUsername: userMinA,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 0.04,
          currency: 'USD',
        });
      expect(modRes.status).toBe(400);
      expect(modRes.body.success).toBe(false);
    });
  });

  describe('Issue 4: Debt Settlement Lifecycle & Elimination of Opposite Phantom Debts ($99 Scenario)', () => {
    test('Debtor requests 99 USD debt settlement and Creditor confirms: Both parties have exactly 0 net debt and no inverted debt', () => {
      const originalDebtId = 'tx-debt-99-usd';
      const settlementTxId = 'tx-settle-99-usd';

      // 1. Initial debt: Alice lent 99 USD to Bob
      const originalDebtAlice: Transaction = {
        id: originalDebtId,
        senderUsername: 'alice',
        targetUsername: 'bob',
        contactName: '@bob',
        originalAmount: 99,
        signedAmount: -99, // Alice lent 99 (people owe Alice)
        originalCurrency: 'USD',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        category: 'Loan & Repayment',
        isDirectCashflow: false,
        settled: false,
        date: new Date().toISOString(),
      };

      const originalDebtBob: Transaction = {
        id: `tx_mirror_${originalDebtId}`,
        originalTxId: originalDebtId,
        senderUsername: 'alice',
        targetUsername: 'bob',
        contactName: '@alice',
        originalAmount: 99,
        signedAmount: 99, // Bob owes 99
        originalCurrency: 'USD',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        category: 'Loan & Repayment',
        isDirectCashflow: false,
        settled: false,
        date: new Date().toISOString(),
      };

      const contactAliceForBob: Contact = {
        id: 'c-online-alice',
        name: '@alice',
        username: 'alice',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 99,
        totalGivenUSD: 99,
        totalPaidUSD: 0,
      };

      const contactBobForAlice: Contact = {
        id: 'c-online-bob',
        name: '@bob',
        username: 'bob',
        createdAt: new Date().toISOString(),
        netBalanceUSD: -99,
        totalGivenUSD: 0,
        totalPaidUSD: 99,
      };

      // Before settlement: Bob owes Alice 99 USD
      const bobInitialMetrics = calculateContactDebtMetrics(contactAliceForBob, [originalDebtBob], 'bob');
      expect(bobInitialMetrics.netBalanceUSD).toBe(99);

      // Before settlement: Alice is owed 99 USD by Bob
      const aliceInitialMetrics = calculateContactDebtMetrics(contactBobForAlice, [originalDebtAlice], 'alice');
      expect(aliceInitialMetrics.netBalanceUSD).toBe(-99);

      // 2. Bob requests settlement of 99 USD
      // Settlement transaction for Bob (debtor)
      const settlementTxForBob: Transaction = {
        id: settlementTxId,
        debtTransactionId: originalDebtId,
        originalTxId: originalDebtId,
        senderUsername: 'bob',
        targetUsername: 'alice',
        contactName: '@alice',
        signedAmount: -99, // Payment from Bob
        originalAmount: 99,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        note: 'طلب تأكيد سداد وتصفية كامل الدين',
        mode: 'ONLINE',
        status: 'CONFIRMED', // Approved by Alice
        settled: true,
        date: new Date().toISOString(),
      };

      // Mirrored settlement transaction in Alice's ledger (creditor receiving repayment)
      const settlementTxForAlice: Transaction = {
        id: `tx_mirror_${settlementTxId}`,
        originalTxId: settlementTxId,
        debtTransactionId: originalDebtId,
        senderUsername: 'bob',
        targetUsername: 'alice',
        contactName: '@bob',
        signedAmount: 99, // Mirrored receipt
        originalAmount: 99,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        category: 'Loan & Repayment',
        note: 'طلب تأكيد سداد وتصفية كامل الدين',
        mode: 'ONLINE',
        status: 'CONFIRMED', // Approved by Alice
        settled: true,
        date: new Date().toISOString(),
      };

      // Mark original debts settled
      const settledOriginalAlice: Transaction = {
        ...originalDebtAlice,
        settled: true,
        remainingAmount: 0,
      };

      const settledOriginalBob: Transaction = {
        ...originalDebtBob,
        settled: true,
        remainingAmount: 0,
      };

      // 3. Verify metrics for Alice (creditor):
      // Must NOT count settlementTxForAlice as a 99 USD debt to Bob!
      // Must have netBalanceUSD = 0, totalGivenUSD = 0, totalPaidUSD = 0!
      const aliceTxs = [settledOriginalAlice, settlementTxForAlice];
      const aliceMetricsAfterSettlement = calculateContactDebtMetrics(contactBobForAlice, aliceTxs, 'alice');
      expect(aliceMetricsAfterSettlement.netBalanceUSD).toBe(0);
      expect(aliceMetricsAfterSettlement.totalGivenUSD).toBe(0);
      expect(aliceMetricsAfterSettlement.totalPaidUSD).toBe(0);

      // 4. Verify metrics for Bob (debtor):
      // Must NOT have any lingering debt to Alice!
      const bobTxs = [settledOriginalBob, settlementTxForBob];
      const bobMetricsAfterSettlement = calculateContactDebtMetrics(contactAliceForBob, bobTxs, 'bob');
      expect(bobMetricsAfterSettlement.netBalanceUSD).toBe(0);
      expect(bobMetricsAfterSettlement.totalGivenUSD).toBe(0);
      expect(bobMetricsAfterSettlement.totalPaidUSD).toBe(0);
    });

    test('Backend /api/transactions/respond-online confirms settlement and settles debt atomically across ledgers', async () => {
      const ts = Date.now();
      const userCreditor = `test_cred_${ts}`;
      const userDebtor = `test_deb_${ts}`;

      // Register both users properly via register-init and verify their emails
      const rCred = await request(app).post('/api/auth/register-init').send({
        username: userCreditor,
        name: 'Creditor User',
        email: `${userCreditor}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rCred.status);
      const credId = rCred.body.user.id;
      expect(credId).toBeTruthy();

      const rDeb = await request(app).post('/api/auth/register-init').send({
        username: userDebtor,
        name: 'Debtor User',
        email: `${userDebtor}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rDeb.status);
      const debId = rDeb.body.user.id;
      expect(debId).toBeTruthy();

      for (const u of [
        { id: credId, email: `${userCreditor}@fairshare-test.org` },
        { id: debId, email: `${userDebtor}@fairshare-test.org` },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').send({
          email: u.email,
          userId: u.id,
          otp: otpCode,
        });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Send & accept real mutual friend request (strictly non-honeypot)
      const sendFr = await request(app).post('/api/friends/send-request').send({
        senderUserId: credId,
        senderUsername: userCreditor,
        senderName: 'Creditor User',
        targetUsername: userDebtor,
      });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const reqList = await request(app).get(`/api/friends/requests?username=${userDebtor}&userId=${debId}`);
        expect(reqList.status).toBe(200);
        const friendReqId = sendFr.body?.request?.id || reqList.body?.incoming?.[0]?.id || reqList.body?.requests?.[0]?.id;
        expect(friendReqId).toBeTruthy();
        const acceptFriendRes = await request(app).post('/api/friends/respond').send({
          requestId: friendReqId,
          responderUsername: userDebtor,
          userId: debId,
          action: 'ACCEPT',
        });
        expect(acceptFriendRes.status).toBe(200);
        expect(acceptFriendRes.body.success).toBe(true);
      }

      // Step 1: Creditor creates a 99 USD debt to Debtor
      const debtTxId = `tx-test-debt-${ts}`;
      const createRes = await request(app).post('/api/transactions/create-online').send({
        senderUserId: credId,
        senderUsername: userCreditor,
        senderName: 'Creditor User',
        targetUsername: userDebtor,
        transaction: {
          id: debtTxId,
          originalAmount: 99,
          signedAmount: -99,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
      expect(createRes.status).toBe(200);

      // Debtor confirms the initial debt
      const confirmDebtRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userDebtor,
        senderUsername: userCreditor,
        actionType: 'CONFIRM',
        transactionId: debtTxId,
      });
      expect(confirmDebtRes.status).toBe(200);

      // Step 2: Debtor requests settlement of 99 USD
      const settleClaimTxId = `tx-settle-claim-${ts}`;
      const settleClaimRes = await request(app).post('/api/transactions/create-online').send({
        senderUserId: debId,
        senderUsername: userDebtor,
        senderName: 'Debtor User',
        targetUsername: userCreditor,
        transaction: {
          id: settleClaimTxId,
          debtTransactionId: debtTxId,
          originalAmount: 99,
          signedAmount: -99,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          note: 'طلب تأكيد سداد وتصفية كامل الدين',
          date: new Date().toISOString(),
        },
      });
      expect(settleClaimRes.status).toBe(200);

      // Step 3: Creditor approves / confirms the settlement claim
      const creditorApproveRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userCreditor,
        senderUsername: userDebtor,
        actionType: 'CONFIRM',
        transactionId: settleClaimTxId,
      });
      expect(creditorApproveRes.status).toBe(200);

      // Step 4: Verify Creditor ledger balance with Debtor is 0 (NOT +99 debt!)
      const creditorLedgerRes = await request(app).post('/api/sync/restore').send({
        userId: credId,
        accountId: credId,
        mode: 'ONLINE',
      });
      expect(creditorLedgerRes.status).toBe(200);
      const debtorContactInCreditor = creditorLedgerRes.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userDebtor.toLowerCase() || c.name?.toLowerCase().includes(userDebtor.toLowerCase())
      );
      expect(debtorContactInCreditor).toBeDefined();
      expect(debtorContactInCreditor.netBalanceUSD).toBe(0);
      expect(debtorContactInCreditor.totalGivenUSD).toBe(0);
      expect(debtorContactInCreditor.totalPaidUSD).toBe(0);

      // Step 5: Verify Debtor ledger balance with Creditor is also 0
      const debtorLedgerRes = await request(app).post('/api/sync/restore').send({
        userId: debId,
        accountId: debId,
        mode: 'ONLINE',
      });
      expect(debtorLedgerRes.status).toBe(200);
      const creditorContactInDebtor = debtorLedgerRes.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userCreditor.toLowerCase() || c.name?.toLowerCase().includes(userCreditor.toLowerCase())
      );
      expect(creditorContactInDebtor).toBeDefined();
      expect(creditorContactInDebtor.netBalanceUSD).toBe(0);
      expect(creditorContactInDebtor.totalGivenUSD).toBe(0);
      expect(creditorContactInDebtor.totalPaidUSD).toBe(0);
    });

    test('Multi-Debt Target Isolation: settling one specific debt clears ONLY that debt and preserves other active debts with exact remaining balance', async () => {
      const ts = Date.now();
      const userCredIso = `iso_cred_${ts}`;
      const userDebIso = `iso_deb_${ts}`;

      // Register both users properly via register-init and verify their emails
      const rCredIso = await request(app).post('/api/auth/register-init').send({
        username: userCredIso,
        name: 'Isolation Creditor',
        email: `${userCredIso}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rCredIso.status);
      const credIsoId = rCredIso.body.user.id;
      expect(credIsoId).toBeTruthy();

      const rDebIso = await request(app).post('/api/auth/register-init').send({
        username: userDebIso,
        name: 'Isolation Debtor',
        email: `${userDebIso}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rDebIso.status);
      const debIsoId = rDebIso.body.user.id;
      expect(debIsoId).toBeTruthy();

      for (const u of [
        { id: credIsoId, email: `${userCredIso}@fairshare-test.org` },
        { id: debIsoId, email: `${userDebIso}@fairshare-test.org` },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').send({
          email: u.email,
          userId: u.id,
          otp: otpCode,
        });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Friend request & accept (strictly non-honeypot)
      const sendFrIso = await request(app).post('/api/friends/send-request').send({
        senderUserId: credIsoId,
        senderUsername: userCredIso,
        senderName: 'Isolation Creditor',
        targetUsername: userDebIso,
      });
      expect(sendFrIso.status).toBe(200);
      expect(sendFrIso.body.fakeSuccess).toBeFalsy();
      if (!sendFrIso.body?.autoAccepted) {
        const reqList = await request(app).get(`/api/friends/requests?username=${userDebIso}&userId=${debIsoId}`);
        expect(reqList.status).toBe(200);
        const fReqId = sendFrIso.body?.request?.id || reqList.body?.incoming?.[0]?.id || reqList.body?.requests?.[0]?.id;
        expect(fReqId).toBeTruthy();
        const acceptIsoFriendRes = await request(app).post('/api/friends/respond').send({
          requestId: fReqId,
          responderUsername: userDebIso,
          userId: debIsoId,
          action: 'ACCEPT',
        });
        expect(acceptIsoFriendRes.status).toBe(200);
        expect(acceptIsoFriendRes.body.success).toBe(true);
      }

      // Step 1: Create Debt 1 (99 USD) and confirm
      const tx1Id = `tx-iso-99-${ts}`;
      const create1Res = await request(app).post('/api/transactions/create-online').send({
        senderUserId: credIsoId,
        senderUsername: userCredIso,
        senderName: 'Isolation Creditor',
        targetUsername: userDebIso,
        transaction: {
          id: tx1Id,
          originalAmount: 99,
          signedAmount: -99,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
      expect(create1Res.status).toBe(200);
      const confirm1Res = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userDebIso,
        senderUsername: userCredIso,
        actionType: 'CONFIRM',
        transactionId: tx1Id,
      });
      expect(confirm1Res.status).toBe(200);

      // Step 2: Create Debt 2 (50 USD) and confirm
      const tx2Id = `tx-iso-50-${ts}`;
      const create2Res = await request(app).post('/api/transactions/create-online').send({
        senderUserId: credIsoId,
        senderUsername: userCredIso,
        senderName: 'Isolation Creditor',
        targetUsername: userDebIso,
        transaction: {
          id: tx2Id,
          originalAmount: 50,
          signedAmount: -50,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          date: new Date().toISOString(),
        },
      });
      expect(create2Res.status).toBe(200);
      const confirm2Res = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userDebIso,
        senderUsername: userCredIso,
        actionType: 'CONFIRM',
        transactionId: tx2Id,
      });
      expect(confirm2Res.status).toBe(200);

      // Step 3: Verify initial balance before settlement: Creditor is owed 149 USD (-149)
      const credRestoreBefore = await request(app).post('/api/sync/restore').send({
        userId: credIsoId,
        accountId: credIsoId,
        mode: 'ONLINE',
      });
      expect(credRestoreBefore.status).toBe(200);
      const debContactBefore = credRestoreBefore.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userDebIso.toLowerCase() || c.name?.toLowerCase().includes(userDebIso.toLowerCase())
      );
      expect(debContactBefore?.netBalanceUSD).toBe(-149);

      // Step 4: Debtor requests settlement ONLY for Debt 1 (99 USD)
      const settleTx1Id = `tx-settle-claim-99-${ts}`;
      const resStep4 = await request(app).post('/api/transactions/create-online').send({
        senderUserId: debIsoId,
        senderUsername: userDebIso,
        senderName: 'Isolation Debtor',
        targetUsername: userCredIso,
        transaction: {
          id: settleTx1Id,
          debtTransactionId: tx1Id,
          originalAmount: 99,
          signedAmount: -99,
          originalCurrency: 'USD',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          note: 'طلب تأكيد سداد وتصفية دين 99$',
          date: new Date().toISOString(),
        },
      });
      expect(resStep4.status).toBe(200);
      // Step 5: Creditor confirms settlement for Debt 1 (99 USD)
      const confirmSettleRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userCredIso,
        senderUsername: userDebIso,
        actionType: 'CONFIRM',
        transactionId: settleTx1Id,
      });
      expect(confirmSettleRes.status).toBe(200);

      // Step 6: Verify Creditor Ledger
      const credRestoreAfter = await request(app).post('/api/sync/restore').send({
        userId: credIsoId,
        accountId: credIsoId,
        mode: 'ONLINE',
      });
      expect(credRestoreAfter.status).toBe(200);
      const debContactAfter = credRestoreAfter.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userDebIso.toLowerCase() || c.name?.toLowerCase().includes(userDebIso.toLowerCase())
      );
      // ONLY 99 USD was cleared, 50 USD remains active!
      expect(debContactAfter?.netBalanceUSD).toBe(-50);
      expect(debContactAfter?.totalPaidUSD).toBe(50);

      const credTx1 = credRestoreAfter.body?.transactions?.find((t: any) => t.id === tx1Id || t.originalTxId === tx1Id);
      const credTx2 = credRestoreAfter.body?.transactions?.find((t: any) => t.id === tx2Id || t.originalTxId === tx2Id);
      expect(credTx1?.settled).toBe(true);
      expect(credTx1?.remainingAmount).toBe(0);
      expect(credTx2?.settled).toBeFalsy();

      // Step 7: Verify Debtor Ledger
      const debRestoreAfter = await request(app).post('/api/sync/restore').send({
        userId: debIsoId,
        accountId: debIsoId,
        mode: 'ONLINE',
      });
      expect(debRestoreAfter.status).toBe(200);
      const credContactInDeb = debRestoreAfter.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userCredIso.toLowerCase() || c.name?.toLowerCase().includes(userCredIso.toLowerCase())
      );
      // Debtor still owes 50 USD to Creditor!
      expect(credContactInDeb?.netBalanceUSD).toBe(50);
      expect(credContactInDeb?.totalGivenUSD).toBe(50);

      const debTx1 = debRestoreAfter.body?.transactions?.find((t: any) => t.id === tx1Id || t.originalTxId === tx1Id);
      const debTx2 = debRestoreAfter.body?.transactions?.find((t: any) => t.id === tx2Id || t.originalTxId === tx2Id);
      expect(debTx1?.settled).toBe(true);
      expect(debTx1?.remainingAmount).toBe(0);
      expect(debTx2?.settled).toBeFalsy();
    });
  });

  describe('Issue 5: Negotiation Anti-Oscillation & Bilateral Sync Invariants', () => {
    test('5.1 reconcilePendingAmountModification eliminates rejected/stale proposals without resurrection', () => {
      const t1 = new Date(Date.now() - 60000).toISOString();
      const t2 = new Date(Date.now() - 30000).toISOString();

      // Tx A has stale/rejected negotiation #1
      const txA: any = {
        id: 'tx_test_osc_1',
        amountModificationHistory: [],
        pendingAmountModification: {
          requestedBy: 'bob',
          requestedByRole: 'DEBTOR',
          previousAmount: 100,
          newAmount: 80,
          deltaAmount: -20,
          currency: 'USD',
          requestedAt: t1,
          status: 'PENDING',
        },
      };

      // Tx B has recorded rejection of negotiation #1
      const txB: any = {
        id: 'tx_test_osc_1',
        amountModificationHistory: [
          {
            modifiedBy: 'bob',
            modifiedByRole: 'DEBTOR',
            previousAmount: 100,
            newAmount: 80,
            deltaAmount: -20,
            currency: 'USD',
            requestedAt: t1,
            modifiedAt: t2,
            reason: 'Rejected',
            status: 'REJECTED',
          },
        ],
        pendingAmountModification: undefined,
      };

      // Merging A and B must strictly drop the stale pending proposal
      const res = reconcilePendingAmountModification(txA, txB);
      expect(res.pendingAmountModification).toBeUndefined();
      expect(res.amountModificationHistory?.length).toBe(1);
      expect(res.amountModificationHistory?.[0].status).toBe('REJECTED');
    });

    test('5.2 reconcilePendingAmountModification preserves fresh re-proposal (Round 2) after prior rejection', () => {
      const t1 = new Date(Date.now() - 60000).toISOString();
      const t2 = new Date(Date.now() - 40000).toISOString();
      const t3 = new Date(Date.now() - 10000).toISOString();

      // Tx A has the rejection of negotiation #1
      const txA: any = {
        id: 'tx_test_osc_2',
        amountModificationHistory: [
          {
            modifiedBy: 'bob',
            previousAmount: 100,
            newAmount: 80,
            deltaAmount: -20,
            currency: 'USD',
            requestedAt: t1,
            modifiedAt: t2,
            status: 'REJECTED',
          },
        ],
        pendingAmountModification: undefined,
      };

      // Tx B has the newly sent negotiation #2 (requestedAt t3 > t2)
      const txB: any = {
        id: 'tx_test_osc_2',
        amountModificationHistory: [
          {
            modifiedBy: 'bob',
            previousAmount: 100,
            newAmount: 80,
            deltaAmount: -20,
            currency: 'USD',
            requestedAt: t1,
            modifiedAt: t2,
            status: 'REJECTED',
          },
        ],
        pendingAmountModification: {
          requestedBy: 'bob',
          requestedByRole: 'DEBTOR',
          previousAmount: 100,
          newAmount: 90,
          deltaAmount: -10,
          currency: 'USD',
          requestedAt: t3,
          status: 'PENDING',
        },
      };

      const res = reconcilePendingAmountModification(txA, txB);
      expect(res.pendingAmountModification).toBeDefined();
      expect(res.pendingAmountModification?.newAmount).toBe(90);
      expect(res.pendingAmountModification?.status).toBe('PENDING');
      expect(res.amountModificationHistory?.length).toBe(1);
    });

    test('5.3 Full API Lifecycle: Send proposal -> Reject -> Re-propose -> Zero Oscillation', async () => {
      const ts = Date.now();
      const credUser = `u_osc_c_${ts}`;
      const debUser = `u_osc_d_${ts}`;
      const txId = `tx_osc_${ts}`;

      // Create & verify real users
      const rCred = await request(app).post('/api/auth/register-init').send({
        id: credUser,
        username: credUser,
        email: `${credUser}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Creditor User',
      });
      expect([200, 201]).toContain(rCred.status);
      const rDeb = await request(app).post('/api/auth/register-init').send({
        id: debUser,
        username: debUser,
        email: `${debUser}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Debtor User',
      });
      expect([200, 201]).toContain(rDeb.status);

      for (const u of [
        { id: credUser, email: `${credUser}@fairshare-test.org` },
        { id: debUser, email: `${debUser}@fairshare-test.org` },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').send({
          email: u.email,
          userId: u.id,
          otp: otpCode,
        });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Establish real mutual friendship
      const sendFr = await request(app).post('/api/friends/send-request').send({
        senderUserId: credUser,
        senderUsername: credUser,
        senderName: 'Creditor User',
        targetUsername: debUser,
      });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const reqId = sendFr.body?.request?.id;
        expect(reqId).toBeTruthy();
        const accFr = await request(app).post('/api/friends/respond').send({
          requestId: reqId,
          username: debUser,
          action: 'ACCEPT',
        });
        expect(accFr.status).toBe(200);
        expect(accFr.body.success).toBe(true);
      }

      // Creditor creates 100 USD confirmed debt
      const createRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: credUser,
        senderUsername: credUser,
        senderName: credUser,
        targetUsername: debUser,
        transaction: {
          id: txId,
          contactName: debUser,
          targetUsername: debUser,
          senderUsername: credUser,
          signedAmount: -100,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 100,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createRes.status).toBe(200);

      const debPoll = await request(app).get(`/api/sync/pull?userId=${debUser}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTx).toBeDefined();
      const confRes = await request(app).post('/api/transactions/respond-online').send({
        transactionId: debTx.id,
        senderUsername: credUser,
        responderUsername: debUser,
        actionType: 'CONFIRM',
      });
      expect(confRes.status).toBe(200);

      // Round 1: Debtor proposes 75 USD
      const prop1 = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debTx.id,
        actorUsername: debUser,
        counterpartyUsername: credUser,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 75,
        currency: 'USD',
      });
      expect(prop1.status).toBe(200);

      // Round 1 Rejection: Creditor rejects 75 USD
      const rej1 = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txId,
        actorUsername: credUser,
        counterpartyUsername: debUser,
        actionType: 'REJECT',
      });
      expect(rej1.status).toBe(200);
      expect(rej1.body.status).toBe('REJECTED');

      // Verify Debtor restore has NO pending modification
      const debSync1 = await request(app).post('/api/sync/restore').send({
        userId: debUser,
        accountId: debUser,
        mode: 'ONLINE',
      });
      const debTxAfterRej = debSync1.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTxAfterRej?.pendingAmountModification).toBeUndefined();
      expect(debTxAfterRej?.amountModificationHistory?.length).toBe(1);
      expect(debTxAfterRej?.amountModificationHistory?.[0].status).toBe('REJECTED');

      // Round 2: Debtor proposes 85 USD
      const prop2 = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debTx.id,
        actorUsername: debUser,
        counterpartyUsername: credUser,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 85,
        currency: 'USD',
      });
      expect(prop2.status).toBe(200);

      // Verify both Creditor and Debtor see ONLY 85 USD pending, never 75 USD
      const credSync2 = await request(app).post('/api/sync/restore').send({
        userId: credUser,
        accountId: credUser,
        mode: 'ONLINE',
      });
      const credTxProp2 = credSync2.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(credTxProp2?.pendingAmountModification).toBeDefined();
      expect(credTxProp2?.pendingAmountModification?.newAmount).toBe(85);
      expect(credTxProp2?.pendingAmountModification?.status).toBe('PENDING');

      const debSync2 = await request(app).post('/api/sync/restore').send({
        userId: debUser,
        accountId: debUser,
        mode: 'ONLINE',
      });
      const debTxProp2 = debSync2.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTxProp2?.pendingAmountModification).toBeDefined();
      expect(debTxProp2?.pendingAmountModification?.newAmount).toBe(85);
      expect(debTxProp2?.pendingAmountModification?.status).toBe('PENDING');
    });
  });

  describe('Issue 6: Online Local Contacts Classification', () => {
    test('6.1 Online Local Contacts (isOnlineLocal === true) are strictly ONLINE', async () => {
      const localOnlineContact: Contact = {
        id: `c-online-local-${Date.now()}`,
        name: 'مورد محلي في الأونلاين',
        isOnlineLocal: true,
        isOnline: true,
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
      };

      expect(isContactOnline(localOnlineContact)).toBe(true);

      const userId = `iso_online_local_${Date.now()}`;
      const backupRes = await request(app).post('/api/sync/backup').send({
        userId,
        accountId: userId,
        mode: 'ONLINE',
        contacts: [localOnlineContact],
      });
      expect(backupRes.status).toBe(200);
    });
  });

  describe('Issue 7: Zero-Overpayment Debt Modification Invariant (Online)', () => {
    test('Strictly rejects modifying a debt to an amount less than already repaid total (e.g. 110$ debt with 60$ repaid cannot be changed to 30$)', async () => {
      const uA = `creditor_${Date.now()}`;
      const uB = `debtor_${Date.now()}`;
      const txId = `tx_debt_mod_${Date.now()}`;

      // Set up confirmed debt with repayment history on server ledger
      const initialDebt: Transaction = {
        id: txId,
        senderUsername: uA,
        targetUsername: uB,
        contactName: `@${uB}`,
        originalAmount: 110,
        signedAmount: -110,
        remainingAmount: 50,
        originalCurrency: 'USD',
        category: 'General',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        isDirectCashflow: false,
        repaymentHistory: [
          { repaymentId: 'rep_1', amount: 10, date: new Date().toISOString() },
          { repaymentId: 'rep_2', amount: 50, date: new Date().toISOString() },
        ],
        date: new Date().toISOString(),
      };

      await request(app).post('/api/sync/backup').send({
        userId: uA,
        accountId: uA,
        mode: 'ONLINE',
        transactions: [initialDebt],
      });

      // Attempt 1: Reduce debt to 30$ (less than 60$ repaid) -> MUST BE REJECTED!
      const resUnder = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 30,
        currency: 'USD',
      });
      expect(resUnder.status).toBe(400);
      expect(resUnder.body.success).toBe(false);
      expect(resUnder.body.belowRepaidAmount).toBe(true);

      // Attempt 2: Reduce debt to 60.02$ (leaving 0.02$ remainder < 0.05) -> MUST BE REJECTED!
      const resSubMin = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 60.02,
        currency: 'USD',
      });
      expect(resSubMin.status).toBe(400);
      expect(resSubMin.body.success).toBe(false);
      expect(resSubMin.body.belowMinimumAmount).toBe(true);

      // Attempt 3: Reduce debt to exactly 60$ (equal to repaid) -> MUST SUCCEED and settle remaining to 0!
      const resEqual = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txId,
        actorUsername: uA,
        counterpartyUsername: uB,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 60,
        currency: 'USD',
      });
      expect(resEqual.status).toBe(200);
      expect(resEqual.body.success).toBe(true);
      expect(resEqual.body.newAmount).toBe(60);

      // Verify on ledger: remainingAmount is 0 and settled is true
      const checkRes = await request(app).post('/api/sync/restore').send({
        userId: uA,
        accountId: uA,
        mode: 'ONLINE',
      });
      const savedTx = checkRes.body.transactions.find((t: any) => t.id === txId);
      expect(savedTx).toBeDefined();
      expect(savedTx.originalAmount).toBe(60);
      expect(savedTx.remainingAmount).toBe(0);
      expect(savedTx.settled).toBe(true);
    });
  });

  describe('Issue 8: Pending Outflow Refund, Dated Request Confirmation & Symmetric Reduction Wallet Logic', () => {
    const setupFriends = async (userA: string, userB: string, initialCashA: number, initialCashB: number) => {
      const emailA = `${userA}@fairshare-test.org`;
      const emailB = `${userB}@fairshare-test.org`;

      const regA = await request(app).post('/api/auth/register-init').send({
        id: userA,
        username: userA,
        email: emailA,
        password: 'TestPass#2026!',
        name: 'Wallet User A',
      });
      expect([200, 201]).toContain(regA.status);

      const regB = await request(app).post('/api/auth/register-init').send({
        id: userB,
        username: userB,
        email: emailB,
        password: 'TestPass#2026!',
        name: 'Wallet User B',
      });
      expect([200, 201]).toContain(regB.status);

      for (const u of [
        { id: userA, email: emailA },
        { id: userB, email: emailB },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').send({
          email: u.email,
          userId: u.id,
          otp: otpCode,
        });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      const sendFr = await request(app).post('/api/friends/send-request').send({
        senderUserId: userA,
        senderUsername: userA,
        senderName: 'Wallet User A',
        targetUsername: userB,
      });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const rId = sendFr.body?.request?.id;
        expect(rId).toBeTruthy();
        const accRes = await request(app).post('/api/friends/respond').send({
          requestId: rId,
          username: userB,
          action: 'ACCEPT',
        });
        expect(accRes.status).toBe(200);
        expect(accRes.body.success).toBe(true);
      }

      const bA = await request(app).post('/api/sync/backup').send({
        userId: userA,
        accountId: userA,
        mode: 'ONLINE',
        walletCash: initialCashA,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      expect(bA.status).toBe(200);
      const bB = await request(app).post('/api/sync/backup').send({
        userId: userB,
        accountId: userB,
        mode: 'ONLINE',
        walletCash: initialCashB,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      expect(bB.status).toBe(200);
    };

    test('8.1 Refunds prepaid sender walletCash when pending outflow (debt or undated expense request) is rejected or cancelled without double-refund', async () => {
      const ts = Date.now();
      const sender = `w_ref_s_${ts}`;
      const receiver = `w_ref_r_${ts}`;

      // Sender started with $500, created a pending $120 loan (wallet becomes $380 locally & synced)
      await setupFriends(sender, receiver, 380, 100);

      const txLoanId = `tx_ref_loan_${ts}`;
      const createLoanRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: sender,
        senderUsername: sender,
        senderName: sender,
        targetUsername: receiver,
        transaction: {
          id: txLoanId,
          contactName: receiver,
          targetUsername: receiver,
          senderUsername: sender,
          signedAmount: -120,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 120,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createLoanRes.status).toBe(200);

      // Receiver rejects the pending loan -> sender walletCash must be refunded back to $500
      const rejRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: receiver,
        senderUsername: sender,
        actionType: 'REJECT',
        transactionId: txLoanId,
        reason: 'غير موافق',
      });
      expect(rejRes.status).toBe(200);

      const senderAfterRej = await request(app).post('/api/sync/restore').send({
        userId: sender,
        accountId: sender,
        mode: 'ONLINE',
      });
      expect(senderAfterRej.body.walletCash).toBe(500);

      // Second rejection / duplicate cleanup must NOT double-refund
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: receiver,
        senderUsername: sender,
        actionType: 'REJECT',
        transactionId: txLoanId,
      });
      const senderAfterSecondRej = await request(app).post('/api/sync/restore').send({
        userId: sender,
        accountId: sender,
        mode: 'ONLINE',
      });
      expect(senderAfterSecondRej.body.walletCash).toBe(500);

      // Undated EXPENSE request cancelled by sender: wallet drops $500 -> $420, then CANCEL refunds to $500
      await request(app).post('/api/sync/backup').send({
        userId: sender,
        accountId: sender,
        mode: 'ONLINE',
        walletCash: 420,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      const txExpId = `tx_ref_exp_${ts}`;
      const createExpRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: sender,
        senderUsername: sender,
        senderName: sender,
        targetUsername: receiver,
        transaction: {
          id: txExpId,
          contactName: receiver,
          targetUsername: receiver,
          senderUsername: sender,
          signedAmount: -80,
          flowType: 'EXPENSE',
          isRequestCashflow: true,
          requestCashflowKind: 'EXPENSE',
          originalAmount: 80,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createExpRes.status).toBe(200);
      const cancelRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: sender,
        senderUsername: sender,
        actionType: 'CANCEL',
        transactionId: txExpId,
      });
      expect(cancelRes.status).toBe(200);

      const senderAfterCancel = await request(app).post('/api/sync/restore').send({
        userId: sender,
        accountId: sender,
        mode: 'ONLINE',
      });
      expect(senderAfterCancel.body.walletCash).toBe(500);
    });

    test('8.2 Dated request cashflow confirmation preserves both wallets (does not move cash until settlement)', async () => {
      const ts = Date.now();
      const sender = `w_dated_s_${ts}`;
      const receiver = `w_dated_r_${ts}`;

      // Even with $0 wallet cash for receiver (who would pay later on dueDate), initial confirmation must succeed and leave both wallets untouched
      await setupFriends(sender, receiver, 250, 0);

      const txDatedId = `tx_dated_req_${ts}`;
      const createDatedReqRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: sender,
        senderUsername: sender,
        senderName: sender,
        targetUsername: receiver,
        transaction: {
          id: txDatedId,
          contactName: receiver,
          targetUsername: receiver,
          senderUsername: sender,
          signedAmount: 140,
          flowType: 'INCOME',
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          originalAmount: 140,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createDatedReqRes.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: receiver,
        senderUsername: sender,
        actionType: 'CONFIRM',
        transactionId: txDatedId,
      });
      expect(confirmRes.status).toBe(200);

      const senderAfter = await request(app).post('/api/sync/restore').send({
        userId: sender,
        accountId: sender,
        mode: 'ONLINE',
      });
      const receiverAfter = await request(app).post('/api/sync/restore').send({
        userId: receiver,
        accountId: receiver,
        mode: 'ONLINE',
      });
      expect(senderAfter.body.walletCash).toBe(250);
      expect(receiverAfter.body.walletCash).toBe(0);
    });

    test('8.3 Accepting a debt reduction symmetrically deducts debtor wallet and refunds creditor wallet', async () => {
      const ts = Date.now();
      const creditor = `w_mod_c_${ts}`;
      const debtor = `w_mod_d_${ts}`;

      // Creditor starts at $300 (after lending $200 from $500); Debtor starts at $400 (after receiving $200 loan onto $200)
      await setupFriends(creditor, debtor, 300, 400);

      const txModId = `tx_mod_sym_${ts}`;
      const createModRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: creditor,
        senderUsername: creditor,
        senderName: creditor,
        targetUsername: debtor,
        transaction: {
          id: txModId,
          contactName: debtor,
          targetUsername: debtor,
          senderUsername: creditor,
          signedAmount: -200,
          flowType: 'YOU_PAID_THEM',
          originalAmount: 200,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createModRes.status).toBe(200);
      // Confirm initial debt -> creditor wallet stays $300, debtor wallet becomes $400 + $200 = $600
      const confRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: debtor,
        senderUsername: creditor,
        actionType: 'CONFIRM',
        transactionId: txModId,
      });
      expect(confRes.status).toBe(200);

      // Debtor proposes reducing debt from $200 down to $150 (-$50)
      const propRes = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txModId,
        actorUsername: debtor,
        counterpartyUsername: creditor,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 150,
        currency: 'USD',
      });
      expect(propRes.status).toBe(200);
      expect(propRes.body.requiresApproval).toBe(true);

      // Creditor accepts the -$50 reduction -> creditor wallet +$50 ($350), debtor wallet -$50 ($550)
      const accRes = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: txModId,
        actorUsername: creditor,
        counterpartyUsername: debtor,
        actionType: 'ACCEPT',
      });
      expect(accRes.status).toBe(200);
      expect(accRes.body.newAmount).toBe(150);

      const creditorAfter = await request(app).post('/api/sync/restore').send({
        userId: creditor,
        accountId: creditor,
        mode: 'ONLINE',
      });
      const debtorAfter = await request(app).post('/api/sync/restore').send({
        userId: debtor,
        accountId: debtor,
        mode: 'ONLINE',
      });
      expect(creditorAfter.body.walletCash).toBe(350);
      expect(debtorAfter.body.walletCash).toBe(550);
    });

    test('8.4 Dated regular debt (with dueDate, non-request) still credits borrower wallet on confirmation and refunds lender on rejection', async () => {
      const ts = Date.now();
      const lender = `w_ddebt_l_${ts}`;
      const borrower = `w_ddebt_b_${ts}`;

      // Lender starts at $400 after sending $100 dated loan (was $500); Borrower starts at $50
      await setupFriends(lender, borrower, 400, 50);

      const txDatedDebtId = `tx_dated_debt_${ts}`;
      const createDatedDebtRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: lender,
        senderUsername: lender,
        senderName: lender,
        targetUsername: borrower,
        transaction: {
          id: txDatedDebtId,
          contactName: borrower,
          targetUsername: borrower,
          senderUsername: lender,
          signedAmount: -100,
          flowType: 'YOU_PAID_THEM',
          isRequestCashflow: false,
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          originalAmount: 100,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createDatedDebtRes.status).toBe(200);

      const confirmRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: borrower,
        senderUsername: lender,
        actionType: 'CONFIRM',
        transactionId: txDatedDebtId,
      });
      expect(confirmRes.status).toBe(200);

      // Regular debt with dueDate MUST credit borrower wallet ($50 + $100 = $150) upon confirmation
      const borrowerAfter = await request(app).post('/api/sync/restore').send({
        userId: borrower,
        accountId: borrower,
        mode: 'ONLINE',
      });
      expect(borrowerAfter.body.walletCash).toBe(150);

      // And if a dated regular lending debt is rejected instead of confirmed, lender wallet is refunded ($300 -> $400)
      const txDatedDebtRejId = `tx_dated_debt_rej_${ts}`;
      await request(app).post('/api/sync/backup').send({
        userId: lender,
        accountId: lender,
        mode: 'ONLINE',
        walletCash: 300,
        currency: 'USD',
        walletCurrency: 'USD',
      });
      const createDatedRejRes = await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: lender,
        senderUsername: lender,
        senderName: lender,
        targetUsername: borrower,
        transaction: {
          id: txDatedDebtRejId,
          contactName: borrower,
          targetUsername: borrower,
          senderUsername: lender,
          signedAmount: -100,
          flowType: 'YOU_PAID_THEM',
          isRequestCashflow: false,
          dueDate: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          originalAmount: 100,
          originalCurrency: 'USD',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });
      expect(createDatedRejRes.status).toBe(200);
      const rejRes = await request(app).post('/api/transactions/respond-online').send({
        responderUsername: borrower,
        senderUsername: lender,
        actionType: 'REJECT',
        transactionId: txDatedDebtRejId,
      });
      expect(rejRes.status).toBe(200);

      const lenderAfterRej = await request(app).post('/api/sync/restore').send({
        userId: lender,
        accountId: lender,
        mode: 'ONLINE',
      });
      expect(lenderAfterRej.body.walletCash).toBe(400);
    });
  });
});



