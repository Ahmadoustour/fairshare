import request from 'supertest';
import { app } from '../api/index.ts';
import { MIN_TRANSACTION_AMOUNT, isAmountBelowMinimum } from '../src/utils/currencyRates.ts';
import {
  isTransactionForContact,
  getNormalizedSignedAmount,
  calculateContactDebtMetrics,
} from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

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

  describe('Issue 3: Universal 0.05 Minimum Amount Invariant (Online & Offline, Repayments, Settlements, Edits)', () => {
    const ts = Date.now();
    const userMinA = `mina_${ts}`;
    const userMinB = `minb_${ts}`;
    let testDebtId = '';

    beforeAll(async () => {
      // Register User Min A & B
      await request(app).post('/api/auth/register-init').send({
        username: userMinA,
        email: `${userMinA}@test.com`,
        password: 'Password123!',
        name: 'User Min A',
      });

      await request(app).post('/api/auth/register-init').send({
        username: userMinB,
        email: `${userMinB}@test.com`,
        password: 'Password123!',
        name: 'User Min B',
      });

      // Connect as friends
      await request(app).post('/api/friends/send-request').send({
        senderUsername: userMinA,
        targetUsername: userMinB,
      });

      const pendingReqs = await request(app).get(`/api/friends/requests?username=${userMinB}`);
      const reqId = pendingReqs.body?.incoming?.[0]?.id;
      if (reqId) {
        await request(app).post('/api/friends/respond').send({
          requestId: reqId,
          username: userMinB,
          action: 'ACCEPT',
        });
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
            date: new Date().toISOString(),
          },
        });
      expect(okRes.status).toBeLessThan(400);
      expect(okRes.body.success).toBe(true);

      // Create a 50 USD debt for testing settlements
      testDebtId = `tx_debt_${Date.now()}`;
      await request(app)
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
            date: new Date().toISOString(),
          },
        });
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
});
