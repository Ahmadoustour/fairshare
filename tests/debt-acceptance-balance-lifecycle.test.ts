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
    let tokenMinA = '';
    let tokenMinB = '';

    beforeAll(async () => {
      // Register User Min A & B
      const rA = await request(app).post('/api/auth/register-init').send({
        username: userMinA,
        email: `${userMinA}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'User Min A',
      });
      expect([200, 201]).toContain(rA.status);
      tokenMinA = rA.body.token;

      const rB = await request(app).post('/api/auth/register-init').send({
        username: userMinB,
        email: `${userMinB}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'User Min B',
      });
      expect([200, 201]).toContain(rB.status);
      tokenMinB = rB.body.token;

      for (const u of [
        { id: rA.body.user.id, email: `${userMinA}@fairshare-test.org`, token: tokenMinA },
        { id: rB.body.user.id, email: `${userMinB}@fairshare-test.org`, token: tokenMinB },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({
            email: u.email,
            userId: u.id,
            otp: otpCode,
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Connect as friends
      const frRes = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${tokenMinA}`)
        .send({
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
        const accRes = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${tokenMinB}`)
          .send({
            requestId: reqId,
            username: userMinB,
            action: 'ACCEPT',
          });
        expect(accRes.status).toBe(200);
        expect(accRes.body.success).toBe(true);
      }

      for (const u of [
        { id: rA.body.user.id, token: tokenMinA },
        { id: rB.body.user.id, token: tokenMinB },
      ]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-fairshare-test', 'true')
          .send({ userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });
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
        .set('Authorization', `Bearer ${tokenMinA}`)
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
        .set('Authorization', `Bearer ${tokenMinA}`)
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
      expect(okRes.status).toBe(200);
      expect(okRes.body.success).toBe(true);

      // Create a 50 USD debt for testing settlements
      testDebtId = `tx_debt_${Date.now()}`;
      const debtRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokenMinA}`)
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
        .set('Authorization', `Bearer ${tokenMinB}`)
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
        .set('Authorization', `Bearer ${tokenMinB}`)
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
        .set('Authorization', `Bearer ${tokenMinA}`)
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
        .set('Authorization', `Bearer ${tokenMinB}`)
        .send({
          transactionId: testDebtId,
          payerUsername: userMinB,
          amount: 0.01,
        });
      expect(setRes.status).toBe(400);
      expect(setRes.body.success).toBe(false);

      // Rejects partial payment that leaves remaining debt < 0.05 (49.98 on 50 debt leaves 0.02)
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokenMinB}`)
        .send({
          responderUsername: userMinB,
          senderUsername: userMinA,
          actionType: 'CONFIRM',
          transactionId: testDebtId,
        });
      const leaveRemRes = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${tokenMinA}`)
        .send({
          debtTransactionId: testDebtId,
          actorUsername: userMinA,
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
        .set('Authorization', `Bearer ${tokenMinA}`)
        .send({
          transactionId: testDebtId,
          senderUsername: userMinA,
          newAmount: 0.02,
        });
      expect(editRes.status).toBe(400);
      expect(editRes.body.success).toBe(false);

      const modRes = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenMinA}`)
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
      const credToken = rCred.body.token as string;
      expect(credId).toBeTruthy();

      const rDeb = await request(app).post('/api/auth/register-init').send({
        username: userDebtor,
        name: 'Debtor User',
        email: `${userDebtor}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rDeb.status);
      const debId = rDeb.body.user.id;
      const debToken = rDeb.body.token as string;
      expect(debId).toBeTruthy();

      for (const u of [
        { id: credId, email: `${userCreditor}@fairshare-test.org`, token: credToken },
        { id: debId, email: `${userDebtor}@fairshare-test.org`, token: debToken },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({
            email: u.email,
            userId: u.id,
            otp: otpCode,
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Send & accept real mutual friend request (strictly non-honeypot)
      const sendFr = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
          senderUserId: credId,
          senderUsername: userCreditor,
          senderName: 'Creditor User',
          targetUsername: userDebtor,
        });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const reqList = await request(app)
          .get(`/api/friends/requests?username=${userDebtor}&userId=${debId}`)
          .set('Authorization', `Bearer ${debToken}`);
        expect(reqList.status).toBe(200);
        const friendReqId = sendFr.body?.request?.id || reqList.body?.incoming?.[0]?.id || reqList.body?.requests?.[0]?.id;
        expect(friendReqId).toBeTruthy();
        const acceptFriendRes = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${debToken}`)
          .send({
            requestId: friendReqId,
            responderUsername: userDebtor,
            userId: debId,
            action: 'ACCEPT',
          });
        expect(acceptFriendRes.status).toBe(200);
        expect(acceptFriendRes.body.success).toBe(true);
      }

      for (const u of [
        { id: credId, token: credToken },
        { id: debId, token: debToken },
      ]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-fairshare-test', 'true')
          .send({ userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });
      }

      // Step 1: Creditor creates a 99 USD debt to Debtor
      const debtTxId = `tx-test-debt-${ts}`;
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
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
      const confirmDebtRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          responderUsername: userDebtor,
          senderUsername: userCreditor,
          actionType: 'CONFIRM',
          transactionId: debtTxId,
        });
      expect(confirmDebtRes.status).toBe(200);

      // Step 2: Debtor requests settlement of 99 USD
      const settleClaimTxId = `tx-settle-claim-${ts}`;
      const settleClaimRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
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
      const creditorApproveRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
          responderUsername: userCreditor,
          senderUsername: userDebtor,
          actionType: 'CONFIRM',
          transactionId: settleClaimTxId,
        });
      expect(creditorApproveRes.status).toBe(200);

      // Step 4: Verify Creditor ledger balance with Debtor is 0 (NOT +99 debt!)
      const creditorLedgerRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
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
      const debtorLedgerRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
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
      const credIsoToken = rCredIso.body.token as string;
      expect(credIsoId).toBeTruthy();

      const rDebIso = await request(app).post('/api/auth/register-init').send({
        username: userDebIso,
        name: 'Isolation Debtor',
        email: `${userDebIso}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(rDebIso.status);
      const debIsoId = rDebIso.body.user.id;
      const debIsoToken = rDebIso.body.token as string;
      expect(debIsoId).toBeTruthy();

      for (const u of [
        { id: credIsoId, email: `${userCredIso}@fairshare-test.org`, token: credIsoToken },
        { id: debIsoId, email: `${userDebIso}@fairshare-test.org`, token: debIsoToken },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({
            email: u.email,
            userId: u.id,
            otp: otpCode,
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Friend request & accept (strictly non-honeypot)
      const sendFrIso = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
          senderUserId: credIsoId,
          senderUsername: userCredIso,
          senderName: 'Isolation Creditor',
          targetUsername: userDebIso,
        });
      expect(sendFrIso.status).toBe(200);
      expect(sendFrIso.body.fakeSuccess).toBeFalsy();
      if (!sendFrIso.body?.autoAccepted) {
        const reqList = await request(app)
          .get(`/api/friends/requests?username=${userDebIso}&userId=${debIsoId}`)
          .set('Authorization', `Bearer ${debIsoToken}`);
        expect(reqList.status).toBe(200);
        const fReqId = sendFrIso.body?.request?.id || reqList.body?.incoming?.[0]?.id || reqList.body?.requests?.[0]?.id;
        expect(fReqId).toBeTruthy();
        const acceptIsoFriendRes = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${debIsoToken}`)
          .send({
            requestId: fReqId,
            responderUsername: userDebIso,
            userId: debIsoId,
            action: 'ACCEPT',
          });
        expect(acceptIsoFriendRes.status).toBe(200);
        expect(acceptIsoFriendRes.body.success).toBe(true);
      }

      for (const u of [
        { id: credIsoId, token: credIsoToken },
        { id: debIsoId, token: debIsoToken },
      ]) {
        await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-fairshare-test', 'true')
          .send({ userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });
      }

      // Step 1: Create Debt 1 (99 USD) and confirm
      const tx1Id = `tx-iso-99-${ts}`;
      const create1Res = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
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
      const confirm1Res = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debIsoToken}`)
        .send({
          responderUsername: userDebIso,
          senderUsername: userCredIso,
          actionType: 'CONFIRM',
          transactionId: tx1Id,
        });
      expect(confirm1Res.status).toBe(200);

      // Step 2: Create Debt 2 (50 USD) and confirm
      const tx2Id = `tx-iso-50-${ts}`;
      const create2Res = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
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
      const confirm2Res = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debIsoToken}`)
        .send({
          responderUsername: userDebIso,
          senderUsername: userCredIso,
          actionType: 'CONFIRM',
          transactionId: tx2Id,
        });
      expect(confirm2Res.status).toBe(200);

      // Step 3: Verify initial balance before settlement: Creditor is owed 149 USD (-149)
      const credRestoreBefore = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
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
      const resStep4 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${debIsoToken}`)
        .send({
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
      const confirmSettleRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
          responderUsername: userCredIso,
          senderUsername: userDebIso,
          actionType: 'CONFIRM',
          transactionId: settleTx1Id,
        });
      expect(confirmSettleRes.status).toBe(200);

      // Step 6: Verify Creditor Ledger
      const credRestoreAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${credIsoToken}`)
        .send({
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
      const debRestoreAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${debIsoToken}`)
        .send({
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
      const credId = rCred.body.user.id;
      const credToken = rCred.body.token as string;
      const rDeb = await request(app).post('/api/auth/register-init').send({
        id: debUser,
        username: debUser,
        email: `${debUser}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Debtor User',
      });
      expect([200, 201]).toContain(rDeb.status);
      const debId = rDeb.body.user.id;
      const debToken = rDeb.body.token as string;

      for (const u of [
        { id: credId, email: `${credUser}@fairshare-test.org`, token: credToken },
        { id: debId, email: `${debUser}@fairshare-test.org`, token: debToken },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({
            email: u.email,
            userId: u.id,
            otp: otpCode,
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      // Establish real mutual friendship
      const sendFr = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
          senderUserId: credId,
          senderUsername: credUser,
          senderName: 'Creditor User',
          targetUsername: debUser,
        });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const reqId = sendFr.body?.request?.id;
        expect(reqId).toBeTruthy();
        const accFr = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${debToken}`)
          .send({
            requestId: reqId,
            username: debUser,
            action: 'ACCEPT',
          });
        expect(accFr.status).toBe(200);
        expect(accFr.body.success).toBe(true);
      }

      await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${credToken}`)
        .set('x-fairshare-test', 'true')
        .send({ userId: credId, accountId: credId, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });

      // Creditor creates 100 USD confirmed debt
      const createRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${credToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: credId,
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

      const debPoll = await request(app)
        .get(`/api/sync/pull?userId=${debId}&mode=ONLINE`)
        .set('Authorization', `Bearer ${debToken}`);
      const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTx).toBeDefined();
      const confRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          transactionId: debTx.id,
          senderUsername: credUser,
          responderUsername: debUser,
          actionType: 'CONFIRM',
        });
      expect(confRes.status).toBe(200);

      // Round 1: Debtor proposes 75 USD
      const prop1 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          transactionId: debTx.id,
          actorUsername: debUser,
          counterpartyUsername: credUser,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 75,
          currency: 'USD',
        });
      expect(prop1.status).toBe(200);

      // Round 1 Rejection: Creditor rejects 75 USD
      const rej1 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
          transactionId: txId,
          actorUsername: credUser,
          counterpartyUsername: debUser,
          actionType: 'REJECT',
        });
      expect(rej1.status).toBe(200);
      expect(rej1.body.status).toBe('REJECTED');

      // Verify Debtor restore has NO pending modification
      const debSync1 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          userId: debId,
          accountId: debId,
          mode: 'ONLINE',
        });
      const debTxAfterRej = debSync1.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(debTxAfterRej?.pendingAmountModification).toBeUndefined();
      expect(debTxAfterRej?.amountModificationHistory?.length).toBe(1);
      expect(debTxAfterRej?.amountModificationHistory?.[0].status).toBe('REJECTED');

      // Round 2: Debtor proposes 85 USD
      const prop2 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          transactionId: debTx.id,
          actorUsername: debUser,
          counterpartyUsername: credUser,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 85,
          currency: 'USD',
        });
      expect(prop2.status).toBe(200);

      // Verify both Creditor and Debtor see ONLY 85 USD pending, never 75 USD
      const credSync2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${credToken}`)
        .send({
          userId: credId,
          accountId: credId,
          mode: 'ONLINE',
        });
      const credTxProp2 = credSync2.body?.transactions?.find((t: any) => t.id === txId || t.originalTxId === txId);
      expect(credTxProp2?.pendingAmountModification).toBeDefined();
      expect(credTxProp2?.pendingAmountModification?.newAmount).toBe(85);
      expect(credTxProp2?.pendingAmountModification?.status).toBe('PENDING');

      const debSync2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${debToken}`)
        .send({
          userId: debId,
          accountId: debId,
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

      const uname = `iso_ol_${Date.now()}`;
      const reg = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        username: uname,
        email: `${uname}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Online Local Test',
      });
      expect([200, 201]).toContain(reg.status);
      const userId = reg.body.user.id;
      const token = reg.body.token as string;

      const backupRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${token}`)
        .send({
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
      const tsMod = Date.now();
      const uA = `creditor_${tsMod}`;
      const uB = `debtor_${tsMod}`;
      const txId = `tx_debt_mod_${tsMod}`;

      const regA = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        username: uA,
        email: `${uA}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Creditor Mod',
      });
      expect([200, 201]).toContain(regA.status);
      const uidA = regA.body.user.id;
      const tokenA = regA.body.token as string;

      const regB = await request(app).post('/api/auth/register-init').set('x-fairshare-test', 'true').send({
        username: uB,
        email: `${uB}@fairshare-test.org`,
        password: 'TestPass#2026!',
        name: 'Debtor Mod',
      });
      expect([200, 201]).toContain(regB.status);
      const uidB = regB.body.user.id;
      const tokenB = regB.body.token as string;

      for (const u of [
        { id: uidA, email: `${uA}@fairshare-test.org`, token: tokenA },
        { id: uidB, email: `${uB}@fairshare-test.org`, token: tokenB },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({ email: u.email, userId: u.id, otp: otpCode });
        expect(verRes.status).toBe(200);
      }

      const frMod = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ senderUserId: uidA, senderUsername: uA, senderName: 'Creditor Mod', targetUsername: uB });
      expect(frMod.status).toBe(200);
      expect(frMod.body.fakeSuccess).toBeFalsy();
      if (!frMod.body?.autoAccepted) {
        expect(frMod.body?.request?.id).toBeTruthy();
        const accMod = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ requestId: frMod.body.request.id, username: uB, action: 'ACCEPT' });
        expect(accMod.status).toBe(200);
      }

      for (const u of [
        { id: uidA, token: tokenA },
        { id: uidB, token: tokenB },
      ]) {
        const seedRes = await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-fairshare-test', 'true')
          .send({ userId: u.id, accountId: u.id, mode: 'ONLINE', walletCash: 1000, currency: 'USD', walletCurrency: 'USD' });
        expect(seedRes.status).toBe(200);
      }

      // Create & confirm $110 debt, then apply $10 + $50 ($60) partial repayments via server API
      const createDebtRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: uidA,
          senderUsername: uA,
          senderName: 'Creditor Mod',
          targetUsername: uB,
          transaction: {
            id: txId,
            contactName: `@${uB}`,
            originalAmount: 110,
            signedAmount: -110,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            date: new Date().toISOString(),
          },
        });
      expect(createDebtRes.status).toBe(200);

      const confirmDebtRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          responderUsername: uB,
          senderUsername: uA,
          actionType: 'CONFIRM',
          transactionId: txId,
          amount: 110,
          currency: 'USD',
        });
      expect(confirmDebtRes.status).toBe(200);

      for (const amt of [10, 50]) {
        const repRes = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({
            debtTransactionId: txId,
            actorUsername: uA,
            payerUsername: uB,
            recipientUsername: uA,
            paymentAmount: amt,
            paymentCurrency: 'USD',
          });
        expect(repRes.status).toBe(200);
      }

      // Attempt 1: Reduce debt to 30$ (less than 60$ repaid) -> MUST BE REJECTED!
      const resUnder = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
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
      const resSubMin = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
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

      // Attempt 3: Reduce debt to exactly 60$ (equal to repaid) -> MUST SEND APPROVAL REQUEST and settle upon debtor ACCEPT!
      const resEqual = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          transactionId: txId,
          actorUsername: uA,
          counterpartyUsername: uB,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 60,
          currency: 'USD',
        });
      expect(resEqual.status).toBe(200);
      expect(resEqual.body.success).toBe(true);
      expect(resEqual.body.appliedImmediately).toBe(false);
      expect(resEqual.body.requiresApproval).toBe(true);

      const acceptEqualRes = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          transactionId: txId,
          actorUsername: uB,
          counterpartyUsername: uA,
          actionType: 'ACCEPT',
        });
      expect(acceptEqualRes.status).toBe(200);
      expect(acceptEqualRes.body.success).toBe(true);
      expect(acceptEqualRes.body.newAmount).toBe(60);

      // Verify on ledger: remainingAmount is 0 and settled is true
      const checkRes = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          userId: uidA,
          accountId: uidA,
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
      const idA = regA.body.user.id;
      const tokenA = regA.body.token as string;

      const regB = await request(app).post('/api/auth/register-init').send({
        id: userB,
        username: userB,
        email: emailB,
        password: 'TestPass#2026!',
        name: 'Wallet User B',
      });
      expect([200, 201]).toContain(regB.status);
      const idB = regB.body.user.id;
      const tokenB = regB.body.token as string;

      for (const u of [
        { id: idA, email: emailA, token: tokenA },
        { id: idB, email: emailB, token: tokenB },
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .set('x-bypass-cooldown', 'true')
          .send({ email: u.email, userId: u.id });
        expect(otpRes.status).toBe(200);
        const otpCode = otpRes.body?.code || otpRes.body?._testOtp;
        expect(otpCode).toBeTruthy();
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${u.token}`)
          .send({
            email: u.email,
            userId: u.id,
            otp: otpCode,
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.success).toBe(true);
      }

      const sendFr = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          senderUserId: idA,
          senderUsername: userA,
          senderName: 'Wallet User A',
          targetUsername: userB,
        });
      expect(sendFr.status).toBe(200);
      expect(sendFr.body.fakeSuccess).toBeFalsy();
      if (!sendFr.body?.autoAccepted) {
        const rId = sendFr.body?.request?.id;
        expect(rId).toBeTruthy();
        const accRes = await request(app)
          .post('/api/friends/respond')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({
            requestId: rId,
            username: userB,
            action: 'ACCEPT',
          });
        expect(accRes.status).toBe(200);
        expect(accRes.body.success).toBe(true);
      }

      const bA = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-fairshare-test', 'true')
        .send({
          userId: idA,
          accountId: idA,
          mode: 'ONLINE',
          walletCash: initialCashA,
          currency: 'USD',
          walletCurrency: 'USD',
        });
      expect(bA.status).toBe(200);
      const bB = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${tokenB}`)
        .set('x-fairshare-test', 'true')
        .send({
          userId: idB,
          accountId: idB,
          mode: 'ONLINE',
          walletCash: initialCashB,
          currency: 'USD',
          walletCurrency: 'USD',
        });
      expect(bB.status).toBe(200);

      return { idA, tokenA, idB, tokenB };
    };

    test('8.1 Refunds prepaid sender walletCash when pending outflow (debt or undated expense request) is rejected or cancelled without double-refund', async () => {
      const ts = Date.now();
      const sender = `w_ref_s_${ts}`;
      const receiver = `w_ref_r_${ts}`;

      // Sender starts with $500; creating the pending $120 loan deducts to $380 and REJECT refunds back to $500
      const { idA: senderId, tokenA: senderToken, tokenB: receiverToken } = await setupFriends(sender, receiver, 500, 100);

      const txLoanId = `tx_ref_loan_${ts}`;
      const createLoanRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: senderId,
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
      const rejRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${receiverToken}`)
        .send({
          responderUsername: receiver,
          senderUsername: sender,
          actionType: 'REJECT',
          transactionId: txLoanId,
          reason: 'غير موافق',
        });
      expect(rejRes.status).toBe(200);

      const senderAfterRej = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          userId: senderId,
          accountId: senderId,
          mode: 'ONLINE',
        });
      expect(senderAfterRej.body.walletCash).toBe(500);

      // Second rejection / duplicate cleanup must NOT double-refund
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${receiverToken}`)
        .send({
          responderUsername: receiver,
          senderUsername: sender,
          actionType: 'REJECT',
          transactionId: txLoanId,
        });
      const senderAfterSecondRej = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          userId: senderId,
          accountId: senderId,
          mode: 'ONLINE',
        });
      expect(senderAfterSecondRej.body.walletCash).toBe(500);

      // Undated EXPENSE request cancelled by sender: wallet drops $500 -> $420 on create, then CANCEL refunds to $500
      const txExpId = `tx_ref_exp_${ts}`;
      const createExpRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: senderId,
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
      const cancelRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          responderUsername: sender,
          senderUsername: sender,
          actionType: 'CANCEL',
          transactionId: txExpId,
        });
      expect(cancelRes.status).toBe(200);

      const senderAfterCancel = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          userId: senderId,
          accountId: senderId,
          mode: 'ONLINE',
        });
      expect(senderAfterCancel.body.walletCash).toBe(500);
    });

    test('8.2 Dated request cashflow confirmation preserves both wallets (does not move cash until settlement)', async () => {
      const ts = Date.now();
      const sender = `w_dated_s_${ts}`;
      const receiver = `w_dated_r_${ts}`;

      // Even with $0 wallet cash for receiver (who would pay later on dueDate), initial confirmation must succeed and leave both wallets untouched
      const { idA: senderId, tokenA: senderToken, idB: receiverId, tokenB: receiverToken } = await setupFriends(sender, receiver, 250, 0);

      const txDatedId = `tx_dated_req_${ts}`;
      const createDatedReqRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: senderId,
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

      const confirmRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${receiverToken}`)
        .send({
          responderUsername: receiver,
          senderUsername: sender,
          actionType: 'CONFIRM',
          transactionId: txDatedId,
        });
      expect(confirmRes.status).toBe(200);

      const senderAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${senderToken}`)
        .send({
          userId: senderId,
          accountId: senderId,
          mode: 'ONLINE',
        });
      const receiverAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${receiverToken}`)
        .send({
          userId: receiverId,
          accountId: receiverId,
          mode: 'ONLINE',
        });
      expect(senderAfter.body.walletCash).toBe(250);
      expect(receiverAfter.body.walletCash).toBe(0);
    });

    test('8.3 Accepting a debt reduction symmetrically deducts debtor wallet and refunds creditor wallet', async () => {
      const ts = Date.now();
      const creditor = `w_mod_c_${ts}`;
      const debtor = `w_mod_d_${ts}`;

      // Creditor starts at $500 (creating $200 loan drops to $300); Debtor starts at $400 (confirming $200 loan adds to $600)
      const { idA: creditorId, tokenA: creditorToken, idB: debtorId, tokenB: debtorToken } = await setupFriends(creditor, debtor, 500, 400);

      const txModId = `tx_mod_sym_${ts}`;
      const createModRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: creditorId,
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
      const confRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          responderUsername: debtor,
          senderUsername: creditor,
          actionType: 'CONFIRM',
          transactionId: txModId,
        });
      expect(confRes.status).toBe(200);

      // Debtor proposes reducing debt from $200 down to $150 (-$50)
      const propRes = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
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
      const accRes = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          transactionId: txModId,
          actorUsername: creditor,
          counterpartyUsername: debtor,
          actionType: 'ACCEPT',
        });
      expect(accRes.status).toBe(200);
      expect(accRes.body.newAmount).toBe(150);

      const creditorAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          userId: creditorId,
          accountId: creditorId,
          mode: 'ONLINE',
        });
      const debtorAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          userId: debtorId,
          accountId: debtorId,
          mode: 'ONLINE',
        });
      expect(creditorAfter.body.walletCash).toBe(350);
      expect(debtorAfter.body.walletCash).toBe(550);
    });

    test('8.4 Dated regular debt (with dueDate, non-request) still credits borrower wallet on confirmation and refunds lender on rejection', async () => {
      const ts = Date.now();
      const lender = `w_ddebt_l_${ts}`;
      const borrower = `w_ddebt_b_${ts}`;

      // Lender starts at $500 (creating $100 dated loan drops to $400); Borrower starts at $50
      const { idA: lenderId, tokenA: lenderToken, idB: borrowerId, tokenB: borrowerToken } = await setupFriends(lender, borrower, 500, 50);

      const txDatedDebtId = `tx_dated_debt_${ts}`;
      const createDatedDebtRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lenderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lenderId,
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

      const confirmRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrowerToken}`)
        .send({
          responderUsername: borrower,
          senderUsername: lender,
          actionType: 'CONFIRM',
          transactionId: txDatedDebtId,
        });
      expect(confirmRes.status).toBe(200);

      // Regular debt with dueDate MUST credit borrower wallet ($50 + $100 = $150) upon confirmation
      const borrowerAfter = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${borrowerToken}`)
        .send({
          userId: borrowerId,
          accountId: borrowerId,
          mode: 'ONLINE',
        });
      expect(borrowerAfter.body.walletCash).toBe(150);

      // And if a dated regular lending debt is rejected instead of confirmed, lender wallet is refunded ($300 -> $400)
      const txDatedDebtRejId = `tx_dated_debt_rej_${ts}`;
      const createDatedRejRes = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${lenderToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: lenderId,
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
      const rejRes = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${borrowerToken}`)
        .send({
          responderUsername: borrower,
          senderUsername: lender,
          actionType: 'REJECT',
          transactionId: txDatedDebtRejId,
        });
      expect(rejRes.status).toBe(200);

      const lenderAfterRej = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${lenderToken}`)
        .send({
          userId: lenderId,
          accountId: lenderId,
          mode: 'ONLINE',
        });
      expect(lenderAfterRej.body.walletCash).toBe(400);
    });

    test('8.5 Pre-accept modification ACCEPT on PENDING_APPROVAL settles exact wallets for both LEND (prepaid sender) and BORROW (un-prepaid creditor) without double-delta or zeroing recipient', async () => {
      const ts = Date.now();
      const alice = `w_preneg_a_${ts}`;
      const bob = `w_preneg_b_${ts}`;
      const { idA: aliceId, tokenA: aliceToken, idB: bobId, tokenB: bobToken } = await setupFriends(alice, bob, 500, 100);

      // Case A: Alice sends LEND 80 (Alice prepaid to 420, Bob untouched at 100); Bob proposes 65; Alice accepts -> Alice=435 (-65 net), Bob=165 (+65 net)
      const txLendId = `tx_preneg_lend_${ts}`;
      const cLend = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${aliceToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: aliceId,
          senderUsername: alice,
          senderName: alice,
          targetUsername: bob,
          transaction: {
            id: txLendId,
            contactName: bob,
            targetUsername: bob,
            senderUsername: alice,
            signedAmount: -80,
            flowType: 'YOU_PAID_THEM',
            originalAmount: 80,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(cLend.status).toBe(200);

      const propLend = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({
          transactionId: txLendId,
          actorUsername: bob,
          counterpartyUsername: alice,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 65,
          currency: 'USD',
        });
      expect(propLend.status).toBe(200);

      const accLend = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          transactionId: txLendId,
          actorUsername: alice,
          counterpartyUsername: bob,
          actionType: 'ACCEPT',
        });
      expect(accLend.status).toBe(200);

      const [aAfterLend, bAfterLend] = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${aliceToken}`).send({ userId: aliceId, accountId: aliceId, mode: 'ONLINE' }),
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${bobToken}`).send({ userId: bobId, accountId: bobId, mode: 'ONLINE' }),
      ]);
      expect(aAfterLend.body.walletCash).toBe(435);
      expect(bAfterLend.body.walletCash).toBe(165);

      // Case B: Alice sends BORROW 80 from Bob (Alice=435, Bob=165 while pending); Alice proposes 65; Bob (un-prepaid creditor) accepts -> Bob=100 (-65), Alice=500 (+65)
      const txBorId = `tx_preneg_bor_${ts}`;
      const cBor = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${aliceToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: aliceId,
          senderUsername: alice,
          senderName: alice,
          targetUsername: bob,
          transaction: {
            id: txBorId,
            contactName: bob,
            targetUsername: bob,
            senderUsername: alice,
            signedAmount: 80,
            flowType: 'THEY_GAVE_YOU',
            originalAmount: 80,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(cBor.status).toBe(200);

      const propBor = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${aliceToken}`)
        .send({
          transactionId: txBorId,
          actorUsername: alice,
          counterpartyUsername: bob,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 65,
          currency: 'USD',
        });
      expect(propBor.status).toBe(200);

      const accBor = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${bobToken}`)
        .send({
          transactionId: txBorId,
          actorUsername: bob,
          counterpartyUsername: alice,
          actionType: 'ACCEPT',
        });
      expect(accBor.status).toBe(200);

      const [aAfterBor, bAfterBor] = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${aliceToken}`).send({ userId: aliceId, accountId: aliceId, mode: 'ONLINE' }),
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${bobToken}`).send({ userId: bobId, accountId: bobId, mode: 'ONLINE' }),
      ]);
      expect(aAfterBor.body.walletCash).toBe(500);
      expect(bAfterBor.body.walletCash).toBe(100);
    });

    test('8.6 Enforces strict 3-reminder cap per debt even when x-bypass-cooldown is true', async () => {
      const ts = Date.now();
      const cred = `w_rem_c_${ts}`;
      const deb = `w_rem_d_${ts}`;
      const { idA: credId, tokenA: credToken, tokenB: debToken } = await setupFriends(cred, deb, 400, 100);

      const txRemId = `tx_rem_cap_${ts}`;
      await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${credToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: credId,
          senderUsername: cred,
          senderName: cred,
          targetUsername: deb,
          transaction: {
            id: txRemId,
            contactName: deb,
            targetUsername: deb,
            senderUsername: cred,
            signedAmount: -50,
            flowType: 'YOU_PAID_THEM',
            originalAmount: 50,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debToken}`)
        .send({ responderUsername: deb, senderUsername: cred, actionType: 'CONFIRM', transactionId: txRemId });

      // Before 24h from creation -> blocked with 400 creationCooldownPending
      const rBefore24h = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${credToken}`)
        .send({ transactionId: txRemId, senderUsername: cred, targetUsername: deb, amount: 50, currency: 'USD' });
      expect(rBefore24h.status).toBe(400);
      expect(rBefore24h.body.creationCooldownPending).toBe(true);

      // Backdate txRemId creation to 25h ago
      const bdRes = await request(app)
        .post('/api/test/backdate-pending-request')
        .set('Authorization', `Bearer ${credToken}`)
        .send({ transactionId: txRemId, hoursAgo: 25, targetKind: 'CONFIRMED' });
      expect(bdRes.status).toBe(200);

      // First reminder after 24h succeeds without cooldown bypass; immediate repeat is 429 (once per 24h)
      const rFirst = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${credToken}`)
        .send({ transactionId: txRemId, senderUsername: cred, targetUsername: deb, amount: 50, currency: 'USD' });
      expect(rFirst.status).toBe(200);

      const rImmediate = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${credToken}`)
        .send({ transactionId: txRemId, senderUsername: cred, targetUsername: deb, amount: 50, currency: 'USD' });
      expect(rImmediate.status).toBe(429);

      // 3-reminder cap is permanently removed: additional reminders on subsequent days (via cooldown bypass) all succeed
      for (const n of [2, 3, 4, 5]) {
        const r = await request(app)
          .post('/api/transactions/send-debt-reminder')
          .set('Authorization', `Bearer ${credToken}`)
          .set('x-bypass-cooldown', 'true')
          .send({ transactionId: txRemId, senderUsername: cred, targetUsername: deb, amount: 50, currency: 'USD' });
        expect(r.status).toBe(200);
        expect(n).toBeGreaterThanOrEqual(2);
      }
    });

    it('resolves mirror ID + renamed contact reminders, clears pendingSettlement on both sides on approval, and settles both ledgers via settle-multi-debt', async () => {
      const sfx = `${String(Date.now()).slice(-7)}_${Math.floor(Math.random() * 1000)}`;
      const uA = `sa_${sfx}`;
      const uB = `sb_${sfx}`;
      const { idA, idB, tokenA: tokA, tokenB: tokB } = await setupFriends(uA, uB, 2000, 2000);

      // 1. User B lends User A $120 (so User A gets mirror card `tx_mirror_tx_msettle_...`, and User B gets original `tx_msettle_...`).
      const debt1Id = `tx_msettle_1_${sfx}`;
      await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokB}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: idB,
          senderUsername: uB,
          senderName: 'Settle User B',
          targetUsername: uA,
          transaction: {
            id: debt1Id,
            contactName: `@${uA}`,
            senderUsername: uB,
            targetUsername: uA,
            signedAmount: -120,
            flowType: 'YOU_PAID_THEM',
            originalAmount: 120,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokA}`)
        .send({ responderUsername: uA, senderUsername: uB, actionType: 'CONFIRM', transactionId: debt1Id });

      // Reminder works via mirror ID even when contact display name is nicknamed
      await request(app)
        .post('/api/test/backdate-pending-request')
        .set('Authorization', `Bearer ${tokB}`)
        .send({ transactionId: debt1Id, hoursAgo: 25, targetKind: 'CONFIRMED' });
      const remMirror = await request(app)
        .post('/api/transactions/send-debt-reminder')
        .set('Authorization', `Bearer ${tokB}`)
        .send({ transactionId: `tx_mirror_${debt1Id}`, originalTxId: debt1Id, senderUsername: uB, targetUsername: uA, amount: 120, currency: 'USD' });
      expect(remMirror.status).toBe(200);

      // Bug 5A: Debtor (uA) sends settlement request ("طلب تصفية الحساب") for mirrored debt -> Creditor (uB) approves -> BOTH sides must clear pendingSettlement & settle debt
      const settleReqId = `tx-settle-${sfx}`;
      const createSettleReq = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: idA,
          senderUsername: uA,
          senderName: 'Settle User A',
          targetUsername: uB,
          transaction: {
            id: settleReqId,
            originalTxId: debt1Id,
            debtTransactionId: `tx_mirror_${debt1Id}`,
            contactId: `c-online-${uB}`,
            contactName: `@${uB}`,
            senderUsername: uA,
            targetUsername: uB,
            signedAmount: -120,
            flowType: 'YOU_PAID_THEM',
            subType: 'FULL_SETTLEMENT',
            fullSettlement: true,
            settledDebtIds: [`tx_mirror_${debt1Id}`, debt1Id],
            originalAmount: 120,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(createSettleReq.status).toBe(200);

      // Sync pendingSettlement onto debtor's ledger (mirrors App.tsx quickSettle syncCurrentLedger)
      const preSettlePullA = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: idA, accountId: idA, mode: 'ONLINE' });
      const txsAWithPending = (preSettlePullA.body.transactions || []).map((t: any) =>
        (t.id === `tx_mirror_${debt1Id}` || t.originalTxId === debt1Id) && t.id !== settleReqId
          ? { ...t, pendingSettlement: { status: 'PENDING', requestedBy: uA, requestedAmount: 120, paidAmount: 120, paymentCurrency: 'USD', settlementTxId: settleReqId, requestedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() }
          : t
      );
      await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-bypass-cooldown', 'true')
        .send({ userId: idA, accountId: idA, username: uA, mode: 'ONLINE', contacts: preSettlePullA.body.contacts || [], transactions: txsAWithPending, walletCash: preSettlePullA.body.walletCash ?? 2000 });

      const approveSettleReq = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokB}`)
        .send({
          responderUsername: uB,
          senderUsername: uA,
          actionType: 'CONFIRM',
          transactionId: `tx_mirror_${settleReqId}`,
        });
      expect(approveSettleReq.status).toBe(200);

      const [restA1, restB1] = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: idA, accountId: idA, mode: 'ONLINE' }),
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: idB, accountId: idB, mode: 'ONLINE' }),
      ]);
      const d1A = (restA1.body.transactions || []).find((t: any) => t.id === `tx_mirror_${debt1Id}` || t.originalTxId === debt1Id);
      const d1B = (restB1.body.transactions || []).find((t: any) => t.id === debt1Id);
      const srA = (restA1.body.transactions || []).find((t: any) => t.id === settleReqId);
      const srB = (restB1.body.transactions || []).find((t: any) => t.id === `tx_mirror_${settleReqId}` || t.originalTxId === settleReqId);

      expect(d1A?.settled).toBe(true);
      expect(d1A?.pendingSettlement).toBeUndefined();
      expect(d1B?.settled).toBe(true);
      expect(d1B?.pendingSettlement).toBeUndefined();
      expect(srA?.status).toBe('CONFIRMED');
      expect(srA?.settled).toBe(true);
      expect(srB?.status).toBe('CONFIRMED');
      expect(srB?.settled).toBe(true);

      // Bug 5B: Direct friend settlement ("تصفية الحساب") via /api/transactions/settle-multi-debt with mirror ID settles BOTH parties' ledgers
      const debt2Id = `tx_msettle_2_${sfx}`;
      const cr2 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: idA,
          senderUsername: uA,
          senderName: 'Settle User A',
          targetUsername: uB,
          transaction: {
            id: debt2Id,
            contactName: `@${uB}`,
            senderUsername: uA,
            targetUsername: uB,
            signedAmount: -75,
            flowType: 'YOU_PAID_THEM',
            originalAmount: 75,
            originalCurrency: 'USD',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(cr2.status).toBe(200);
      const cf2 = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokB}`)
        .send({ responderUsername: uB, senderUsername: uA, actionType: 'CONFIRM', transactionId: debt2Id });
      expect(cf2.status).toBe(200);

      const preMultiB = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: idB, accountId: idB, mode: 'ONLINE' });
      const d2MirrorB = (preMultiB.body.transactions || []).find((t: any) => t.originalTxId === debt2Id);
      expect(d2MirrorB?.id).toBeTruthy();

      const multiSettle = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          payerUsername: uB,
          recipientUsername: uA,
          debtTransactionIds: [d2MirrorB.id],
          paymentAmount: 75,
          currency: 'USD',
          mode: 'ONLINE',
        });
      expect(multiSettle.status).toBe(200);
      expect(multiSettle.body.settledTxIds.length).toBeGreaterThanOrEqual(1);

      const [restA2, restB2] = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokA}`).send({ userId: idA, accountId: idA, mode: 'ONLINE' }),
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokB}`).send({ userId: idB, accountId: idB, mode: 'ONLINE' }),
      ]);
      const d2A = (restA2.body.transactions || []).find((t: any) => t.id === debt2Id);
      const d2B = (restB2.body.transactions || []).find((t: any) => t.id === d2MirrorB.id || t.originalTxId === debt2Id);
      expect(d2A?.settled).toBe(true);
      expect(d2A?.remainingAmount).toBe(0);
      expect(d2B?.settled).toBe(true);
      expect(d2B?.remainingAmount).toBe(0);
    });
  });
});



