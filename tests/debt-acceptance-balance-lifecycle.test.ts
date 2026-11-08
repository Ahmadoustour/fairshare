import request from 'supertest';
import { app } from '../api/index.ts';
import { MIN_TRANSACTION_AMOUNT, isAmountBelowMinimum } from '../src/utils/currencyRates.ts';
import {
  isTransactionForContact,
  getNormalizedSignedAmount,
  calculateContactDebtMetrics,
  reconcilePendingAmountModification,
  isContactOnline,
  isContactOffline,
  isTransactionOnline,
  isTransactionOffline,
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
      const userCreditor = `test_cred_${Date.now()}`;
      const userDebtor = `test_deb_${Date.now()}`;

      // Register both users and make them friends
      await request(app).post('/api/auth/register').send({
        username: userCreditor,
        name: 'Creditor User',
        email: `${userCreditor}@test.com`,
        password: 'Password123!',
      });
      await request(app).post('/api/auth/register').send({
        username: userDebtor,
        name: 'Debtor User',
        email: `${userDebtor}@test.com`,
        password: 'Password123!',
      });

      // Send & accept friend request
      await request(app).post('/api/friends/request').send({
        senderUsername: userCreditor,
        targetUsername: userDebtor,
      });
      const reqList = await request(app).get(`/api/friends/requests?username=${userDebtor}`);
      const friendReqId = reqList.body?.requests?.[0]?.id;
      if (friendReqId) {
        await request(app).post('/api/friends/respond').send({
          requestId: friendReqId,
          responderUsername: userDebtor,
          action: 'ACCEPT',
        });
      }

      // Step 1: Creditor creates a 99 USD debt to Debtor
      const debtTxId = `tx-test-debt-${Date.now()}`;
      const createRes = await request(app).post('/api/transactions/create-online').send({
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
      const settleClaimTxId = `tx-settle-claim-${Date.now()}`;
      const settleClaimRes = await request(app).post('/api/transactions/create-online').send({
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
        userId: userCreditor,
        accountId: userCreditor,
        mode: 'ONLINE',
      });
      expect(creditorLedgerRes.status).toBe(200);
      const debtorContactInCreditor = creditorLedgerRes.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userDebtor.toLowerCase() || c.name?.toLowerCase().includes(userDebtor.toLowerCase())
      );
      if (debtorContactInCreditor) {
        expect(debtorContactInCreditor.netBalanceUSD).toBe(0);
        expect(debtorContactInCreditor.totalGivenUSD).toBe(0);
        expect(debtorContactInCreditor.totalPaidUSD).toBe(0);
      }

      // Step 5: Verify Debtor ledger balance with Creditor is also 0
      const debtorLedgerRes = await request(app).post('/api/sync/restore').send({
        userId: userDebtor,
        accountId: userDebtor,
        mode: 'ONLINE',
      });
      expect(debtorLedgerRes.status).toBe(200);
      const creditorContactInDebtor = debtorLedgerRes.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userCreditor.toLowerCase() || c.name?.toLowerCase().includes(userCreditor.toLowerCase())
      );
      if (creditorContactInDebtor) {
        expect(creditorContactInDebtor.netBalanceUSD).toBe(0);
        expect(creditorContactInDebtor.totalGivenUSD).toBe(0);
        expect(creditorContactInDebtor.totalPaidUSD).toBe(0);
      }
    });

    test('Multi-Debt Target Isolation: settling one specific debt clears ONLY that debt and preserves other active debts with exact remaining balance', async () => {
      const ts = Date.now();
      const userCredIso = `iso_cred_${ts}`;
      const userDebIso = `iso_deb_${ts}`;

      // Register both users
      await request(app).post('/api/auth/register').send({
        username: userCredIso,
        name: 'Isolation Creditor',
        email: `${userCredIso}@test.com`,
        password: 'Password123!',
      });
      await request(app).post('/api/auth/register').send({
        username: userDebIso,
        name: 'Isolation Debtor',
        email: `${userDebIso}@test.com`,
        password: 'Password123!',
      });

      // Friend request & accept
      await request(app).post('/api/friends/request').send({
        senderUsername: userCredIso,
        targetUsername: userDebIso,
      });
      const reqList = await request(app).get(`/api/friends/requests?username=${userDebIso}`);
      const fReqId = reqList.body?.requests?.[0]?.id;
      if (fReqId) {
        await request(app).post('/api/friends/respond').send({
          requestId: fReqId,
          responderUsername: userDebIso,
          action: 'ACCEPT',
        });
      }

      // Step 1: Create Debt 1 (99 USD) and confirm
      const tx1Id = `tx-iso-99-${ts}`;
      await request(app).post('/api/transactions/create-online').send({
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
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userDebIso,
        senderUsername: userCredIso,
        actionType: 'CONFIRM',
        transactionId: tx1Id,
      });

      // Step 2: Create Debt 2 (50 USD) and confirm
      const tx2Id = `tx-iso-50-${ts}`;
      await request(app).post('/api/transactions/create-online').send({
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
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userDebIso,
        senderUsername: userCredIso,
        actionType: 'CONFIRM',
        transactionId: tx2Id,
      });

      // Step 3: Verify initial balance before settlement: Creditor is owed 149 USD (-149)
      const credRestoreBefore = await request(app).post('/api/sync/restore').send({
        userId: userCredIso,
        accountId: userCredIso,
        mode: 'ONLINE',
      });
      const debContactBefore = credRestoreBefore.body?.contacts?.find(
        (c: any) => c.username?.toLowerCase() === userDebIso.toLowerCase() || c.name?.toLowerCase().includes(userDebIso.toLowerCase())
      );
      expect(debContactBefore?.netBalanceUSD).toBe(-149);

      // Step 4: Debtor requests settlement ONLY for Debt 1 (99 USD)
      const settleTx1Id = `tx-settle-claim-99-${ts}`;
      const resStep4 = await request(app).post('/api/transactions/create-online').send({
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
      // Step 5: Creditor confirms settlement for Debt 1 (99 USD)
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: userCredIso,
        senderUsername: userDebIso,
        actionType: 'CONFIRM',
        transactionId: settleTx1Id,
      });

      // Step 6: Verify Creditor Ledger
      const credRestoreAfter = await request(app).post('/api/sync/restore').send({
        userId: userCredIso,
        accountId: userCredIso,
        mode: 'ONLINE',
      });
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
        userId: userDebIso,
        accountId: userDebIso,
        mode: 'ONLINE',
      });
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

      // Create users
      await request(app).post('/api/auth/register-dev').send({
        id: credUser,
        username: credUser,
        email: `${credUser}@example.com`,
      });
      await request(app).post('/api/auth/register-dev').send({
        id: debUser,
        username: debUser,
        email: `${debUser}@example.com`,
      });

      // Establish friendship
      await request(app).post('/api/friends/send').send({
        senderUsername: credUser,
        targetUsername: debUser,
      });
      const reqs = await request(app).get(`/api/friends/requests?username=${debUser}`);
      const rId = reqs.body?.incoming?.[0]?.id;
      if (rId) {
        await request(app).post('/api/friends/respond').send({
          requestId: rId,
          username: debUser,
          action: 'ACCEPT',
        });
      }

      // Creditor creates 100 USD confirmed debt
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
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

      const debPoll = await request(app).get(`/api/sync/pull?userId=${debUser}&mode=ONLINE`);
      const debTx = (debPoll.body?.transactions || []).find((t: any) => t.id === txId || t.originalTxId === txId);
      await request(app).post('/api/transactions/respond-online').send({
        transactionId: debTx.id,
        senderUsername: credUser,
        responderUsername: debUser,
        actionType: 'CONFIRM',
      });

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

  describe('Issue 6: Complete Strict Isolation Between Offline and Online Modes (Zero Transaction Leakage & Multiple Contact Isolation)', () => {
    const isolateUserId = `user_isolation_${Date.now()}`;

    test('6.1 Multiple offline contacts (1, 2, 5 contacts) NEVER leak to ONLINE mode in storage or sync', async () => {
      // 1. Create multiple offline contacts (adding first, second, third, etc.)
      const c1: Contact = {
        id: `c-off-1-${Date.now()}`,
        name: 'جهة اتصال 1',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: false,
      };
      const c2: Contact = {
        id: `c-off-2-${Date.now()}`,
        name: 'جهة اتصال 2',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: false,
      };
      const c3: Contact = {
        id: `c-off-3-${Date.now()}`,
        name: 'جهة اتصال 3',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: false,
      };

      // Save in OFFLINE mode
      storageService.saveContacts([c1, c2, c3], isolateUserId, 'OFFLINE');
      expect(storageService.getContacts(isolateUserId, 'OFFLINE')).toHaveLength(3);

      // Verify ONLINE mode storage has strictly ZERO contacts
      expect(storageService.getContacts(isolateUserId, 'ONLINE')).toHaveLength(0);

      // Backup OFFLINE ledger to server
      const backupOff = await request(app).post('/api/sync/backup').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'OFFLINE',
        contacts: [c1, c2, c3],
        transactions: [],
        walletCash: 100,
      });
      expect(backupOff.status).toBe(200);

      // Restore in ONLINE mode: MUST NOT return any of the offline contacts!
      const restoreOnline = await request(app).post('/api/sync/restore').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'ONLINE',
      });
      expect(restoreOnline.status).toBe(200);
      const onlineContacts = restoreOnline.body?.contacts || [];
      expect(onlineContacts).toHaveLength(0);
      expect(onlineContacts.some((c: any) => c.name === 'جهة اتصال 1')).toBe(false);
      expect(onlineContacts.some((c: any) => c.name === 'جهة اتصال 2')).toBe(false);
      expect(onlineContacts.some((c: any) => c.name === 'جهة اتصال 3')).toBe(false);
    });

    test('6.2 Offline transactions (direct expenses, direct incomes, offline debts) NEVER leak to ONLINE mode', async () => {
      const txOffDirect: Transaction = {
        id: `tx-off-direct-${Date.now()}`,
        contactName: 'مصاريف تسوق',
        signedAmount: -40,
        originalAmount: 40,
        originalCurrency: 'USD',
        isDirectCashflow: true,
        flowType: 'EXPENSE',
        mode: 'OFFLINE',
        status: 'CONFIRMED',
        category: 'Shopping',
        date: new Date().toISOString(),
      };
      const txOffDebt: Transaction = {
        id: `tx-off-debt-${Date.now()}`,
        contactId: `c-off-1-${Date.now()}`,
        contactName: 'جهة اتصال 1',
        signedAmount: -25,
        originalAmount: 25,
        originalCurrency: 'USD',
        isDirectCashflow: false,
        flowType: 'YOU_PAID_THEM',
        mode: 'OFFLINE',
        status: 'CONFIRMED',
        category: 'General',
        date: new Date().toISOString(),
      };

      storageService.saveTransactions([txOffDirect, txOffDebt], isolateUserId, 'OFFLINE');
      expect(storageService.getTransactions(isolateUserId, 'OFFLINE')).toHaveLength(2);
      expect(storageService.getTransactions(isolateUserId, 'ONLINE')).toHaveLength(0);

      // Backup OFFLINE ledger to server
      const backupRes = await request(app).post('/api/sync/backup').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'OFFLINE',
        contacts: [],
        transactions: [txOffDirect, txOffDebt],
        walletCash: 100,
      });
      expect(backupRes.status).toBe(200);

      // Restore in ONLINE mode: MUST NOT return any offline transactions!
      const restoreOnline = await request(app).post('/api/sync/restore').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'ONLINE',
      });
      expect(restoreOnline.status).toBe(200);
      const onlineTxs = restoreOnline.body?.transactions || [];
      expect(onlineTxs).toHaveLength(0);
      expect(onlineTxs.some((t: any) => t.id === txOffDirect.id)).toBe(false);
      expect(onlineTxs.some((t: any) => t.id === txOffDebt.id)).toBe(false);
    });

    test('6.3 Online transactions and friend contacts NEVER leak to OFFLINE mode', async () => {
      const onlineFriend: Contact = {
        id: `c-online-friendx`,
        name: '@friendx',
        username: 'friendx',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
      };
      const txOnline: Transaction = {
        id: `tx-online-peer-${Date.now()}`,
        contactName: '@friendx',
        contactId: 'c-online-friendx',
        senderUsername: 'selfuser',
        targetUsername: 'friendx',
        signedAmount: -50,
        originalAmount: 50,
        originalCurrency: 'USD',
        isDirectCashflow: false,
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        category: 'General',
        date: new Date().toISOString(),
      };

      storageService.saveContacts([onlineFriend], isolateUserId, 'ONLINE');
      storageService.saveTransactions([txOnline], isolateUserId, 'ONLINE');

      // OFFLINE storage must NOT contain online friend or online transaction
      expect(storageService.getContacts(isolateUserId, 'OFFLINE').some((c) => c.name === '@friendx')).toBe(false);
      expect(storageService.getTransactions(isolateUserId, 'OFFLINE').some((t) => t.id === txOnline.id)).toBe(false);

      // Backup ONLINE ledger to server
      const backupOnline = await request(app).post('/api/sync/backup').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'ONLINE',
        contacts: [onlineFriend],
        transactions: [txOnline],
        walletCash: 500,
      });
      expect(backupOnline.status).toBe(200);

      // Restore in OFFLINE mode: MUST NOT return online friend or online transaction!
      const restoreOffline = await request(app).post('/api/sync/restore').send({
        userId: isolateUserId,
        accountId: isolateUserId,
        mode: 'OFFLINE',
      });
      expect(restoreOffline.status).toBe(200);
      const offlineContacts = restoreOffline.body?.contacts || [];
      const offlineTxs = restoreOffline.body?.transactions || [];
      expect(offlineContacts.some((c: any) => c.name === '@friendx')).toBe(false);
      expect(offlineTxs.some((t: any) => t.id === txOnline.id)).toBe(false);
    });

    test('6.4 Strict Isolation of Wallet Cash: Offline and Online cash balances never overwrite or leak to each other', async () => {
      const walletUserId = `user_cash_iso_${Date.now()}`;

      // 1. Client-side storage isolation
      storageService.saveWalletCash(250, walletUserId, 'OFFLINE');
      storageService.saveWalletCash(800, walletUserId, 'ONLINE');

      expect(storageService.getWalletCash(walletUserId, 'OFFLINE')).toBe(250);
      expect(storageService.getWalletCash(walletUserId, 'ONLINE')).toBe(800);

      // 2. Server backup isolation: sync OFFLINE with 250 USD
      const offSyncRes = await request(app).post('/api/sync/backup').send({
        userId: walletUserId,
        accountId: walletUserId,
        mode: 'OFFLINE',
        walletCash: 250,
      });
      expect(offSyncRes.status).toBe(200);
      expect(offSyncRes.body.walletCash).toBe(250);

      // 3. Server backup isolation: sync ONLINE with 800 USD
      const onSyncRes = await request(app).post('/api/sync/backup').send({
        userId: walletUserId,
        accountId: walletUserId,
        mode: 'ONLINE',
        walletCash: 800,
      });
      expect(onSyncRes.status).toBe(200);
      expect(onSyncRes.body.walletCash).toBe(800);

      // 4. Server restore isolation: OFFLINE restore returns exactly 250, ONLINE returns exactly 800
      const offRestore = await request(app).post('/api/sync/restore').send({
        userId: walletUserId,
        accountId: walletUserId,
        mode: 'OFFLINE',
      });
      expect(offRestore.status).toBe(200);
      expect(offRestore.body.walletCash).toBe(250);

      const onRestore = await request(app).post('/api/sync/restore').send({
        userId: walletUserId,
        accountId: walletUserId,
        mode: 'ONLINE',
      });
      expect(onRestore.status).toBe(200);
      expect(onRestore.body.walletCash).toBe(800);
    });

    test('6.5 Strict Isolation of Debts (دين لك / دين عليك): Offline and Online debt transactions never bleed into opposite debt calculations', () => {
      const debtUserId = `debt_iso_user_${Date.now()}`;

      // Offline contact & offline debt: You owe offline contact 150 USD (دين عليك)
      const offlineContact: Contact = {
        id: `c-off-debt-${Date.now()}`,
        name: 'أحمد تجاري أوفلاين',
        createdAt: new Date().toISOString(),
        netBalanceUSD: 150,
        totalGivenUSD: 150,
        totalPaidUSD: 0,
        isOnline: false,
      };

      const offlineTxDebt: Transaction = {
        id: `tx-off-owed-${Date.now()}`,
        contactId: offlineContact.id,
        contactName: offlineContact.name,
        signedAmount: 150, // positive = you owe them
        originalAmount: 150,
        originalCurrency: 'USD',
        flowType: 'THEY_GAVE_YOU',
        status: 'CONFIRMED',
        category: 'General',
        mode: 'OFFLINE',
        date: new Date().toISOString(),
      };

      // Online friend & online debt: Online friend owes you 300 USD (دين لك)
      const onlineFriend: Contact = {
        id: `c-online-friend-sam`,
        name: '@sam_trader',
        username: 'sam_trader',
        createdAt: new Date().toISOString(),
        netBalanceUSD: -300,
        totalGivenUSD: 0,
        totalPaidUSD: 300,
        isOnline: true,
        isOnlineVerified: true,
      };

      const onlineTxDebt: Transaction = {
        id: `tx-online-owed-to-me-${Date.now()}`,
        contactId: onlineFriend.id,
        contactName: onlineFriend.name,
        senderUsername: 'debt_iso_user',
        targetUsername: 'sam_trader',
        signedAmount: -300, // negative = they owe you
        originalAmount: 300,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        status: 'CONFIRMED',
        category: 'General',
        mode: 'ONLINE',
        date: new Date().toISOString(),
      };

      const allContacts = [offlineContact, onlineFriend];
      const allTransactions = [offlineTxDebt, onlineTxDebt];

      // In OFFLINE mode: effective contacts and txs must contain only offline entities
      const offlineEffectiveContacts = allContacts.filter(isContactOffline);
      const offlineEffectiveTxs = allTransactions.filter(isTransactionOffline);
      expect(offlineEffectiveContacts).toHaveLength(1);
      expect(offlineEffectiveContacts[0].name).toBe('أحمد تجاري أوفلاين');
      expect(offlineEffectiveTxs).toHaveLength(1);
      expect(offlineEffectiveTxs[0].id).toBe(offlineTxDebt.id);

      // In ONLINE mode: effective contacts and txs must contain only online entities
      const onlineEffectiveContacts = allContacts.filter(isContactOnline);
      const onlineEffectiveTxs = allTransactions.filter(isTransactionOnline);
      expect(onlineEffectiveContacts).toHaveLength(1);
      expect(onlineEffectiveContacts[0].name).toBe('@sam_trader');
      expect(onlineEffectiveTxs).toHaveLength(1);
      expect(onlineEffectiveTxs[0].id).toBe(onlineTxDebt.id);
    });

    test('6.6 Online Local Contacts (isOnlineLocal === true) are strictly ONLINE and never classified as OFFLINE', async () => {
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
      expect(isContactOffline(localOnlineContact)).toBe(false);

      const userId = `iso_online_local_${Date.now()}`;
      // Backup to server in ONLINE mode
      const backupRes = await request(app).post('/api/sync/backup').send({
        userId,
        accountId: userId,
        mode: 'ONLINE',
        contacts: [localOnlineContact],
      });
      expect(backupRes.status).toBe(200);

      // Restore in OFFLINE mode must NOT return this contact
      const restoreOff = await request(app).post('/api/sync/restore').send({
        userId,
        accountId: userId,
        mode: 'OFFLINE',
      });
      expect(restoreOff.status).toBe(200);
      expect(restoreOff.body?.contacts || []).toHaveLength(0);
    });
  });

  describe('Issue 7: Zero-Overpayment Debt Modification Invariant (Offline & Online)', () => {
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
});



