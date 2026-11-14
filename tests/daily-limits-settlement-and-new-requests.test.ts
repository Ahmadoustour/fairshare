import request from 'supertest';
import { app } from '../api/index.ts';
import {
  getSettlementRequestCountInLast24Hours,
  getTimeUntilNextSettlementRequestSlot,
  getDailyNewRequestCountForPeer,
} from '../src/utils/debtMatching.ts';
import { Transaction } from '../src/types/index.ts';

describe('Per-Transaction 3/24h Settlement Limit & Per-Person 7/24h New Request Quota', () => {
  describe('1. Client Helper Unit Tests', () => {
    test('getSettlementRequestCountInLast24Hours enforces 3/24h strictly per individual debt transaction', () => {
      const now = Date.now();
      const debtA: Transaction = {
        id: 'tx_debt_A',
        contactName: '@peerA',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date(now - 48 * 3600 * 1000).toISOString(),
        settlementRequestTimestamps: [
          new Date(now - 30 * 3600 * 1000).toISOString(), // expired (>24h) -> ignored
          new Date(now - 5 * 3600 * 1000).toISOString(),  // active 1
          new Date(now - 2 * 3600 * 1000).toISOString(),  // active 2
        ],
      };

      const debtB: Transaction = {
        id: 'tx_debt_B',
        contactName: '@peerA',
        signedAmount: 50,
        originalAmount: 50,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date(now - 48 * 3600 * 1000).toISOString(),
      };

      const settleRecordA3: Transaction = {
        id: 'tx-settle-a3',
        debtTransactionId: 'tx_debt_A',
        originalTxId: 'tx_debt_A',
        subType: 'SETTLEMENT',
        contactName: '@peerA',
        signedAmount: -20,
        originalAmount: 20,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date(now - 10 * 60 * 1000).toISOString(), // active 3
        status: 'REJECTED',
      };

      const allTxs = [debtA, debtB, settleRecordA3];

      expect(getSettlementRequestCountInLast24Hours(debtA, allTxs, now)).toBe(3);
      expect(getSettlementRequestCountInLast24Hours(debtB, allTxs, now)).toBe(0);

      const waitAr = getTimeUntilNextSettlementRequestSlot(debtA, allTxs, true, now);
      expect(waitAr).toContain('ساعة');
      expect(getTimeUntilNextSettlementRequestSlot(debtB, allTxs, true, now)).toBeNull();
    });

    test('getSettlementRequestCountInLast24Hours resets to 0 after each ACCEPTED modification (and ignores REJECTED)', () => {
      const now = Date.now();
      const s1Time = now - 5 * 3600 * 1000;
      const s2Time = now - 4 * 3600 * 1000;
      const s3Time = now - 3 * 3600 * 1000;
      const rejModTime = now - 2.5 * 3600 * 1000;
      const accMod1Time = now - 2 * 3600 * 1000;
      const s4Time = now - 1.5 * 3600 * 1000;
      const s5Time = now - 1.2 * 3600 * 1000;
      const s6Time = now - 1.0 * 3600 * 1000;
      const accMod2Time = now - 30 * 60 * 1000;

      const baseDebt: Transaction = {
        id: 'tx_debt_reset',
        contactName: '@peerR',
        signedAmount: 200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date(now - 48 * 3600 * 1000).toISOString(),
        settlementRequestTimestamps: [
          new Date(s1Time).toISOString(),
          new Date(s2Time).toISOString(),
          new Date(s3Time).toISOString(),
        ],
        amountModificationHistory: [
          {
            modId: 'mod_rej_1',
            modifiedBy: 'me',
            previousAmount: 200,
            newAmount: 180,
            deltaAmount: -20,
            currency: 'USD',
            modifiedAt: new Date(rejModTime).toISOString(),
            status: 'REJECTED',
          },
        ],
      };

      const settleRecordsBefore: Transaction[] = [
        {
          id: 'tx-settle-r1',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s1Time).toISOString(),
          status: 'REJECTED',
        },
        {
          id: 'tx-settle-r2',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s2Time).toISOString(),
          status: 'REJECTED',
        },
        {
          id: 'tx-settle-r3',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -20,
          originalAmount: 20,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s3Time).toISOString(),
          status: 'REJECTED',
        },
      ];

      // REJECTED modification does NOT reset counter -> remains 3
      expect(getSettlementRequestCountInLast24Hours(baseDebt, settleRecordsBefore, now)).toBe(3);

      // Accepted modification resets counter to 0 while earlier settlement records stay intact
      const debtAfterAcc1: Transaction = {
        ...baseDebt,
        amountModificationHistory: [
          ...(baseDebt.amountModificationHistory || []),
          {
            modId: 'mod_acc_1',
            modifiedBy: 'me',
            previousAmount: 200,
            newAmount: 150,
            deltaAmount: -50,
            currency: 'USD',
            modifiedAt: new Date(accMod1Time).toISOString(),
            status: 'ACCEPTED',
          },
        ],
        settlementLimitResetAt: new Date(accMod1Time).toISOString(),
      };
      expect(getSettlementRequestCountInLast24Hours(debtAfterAcc1, settleRecordsBefore, now)).toBe(0);
      expect(getTimeUntilNextSettlementRequestSlot(debtAfterAcc1, settleRecordsBefore, true, now)).toBeNull();

      // 3 new settlements after Accepted Modification #1 count as 3 again
      const debtAfter3More: Transaction = {
        ...debtAfterAcc1,
        settlementRequestTimestamps: [
          ...(debtAfterAcc1.settlementRequestTimestamps || []),
          new Date(s4Time).toISOString(),
          new Date(s5Time).toISOString(),
          new Date(s6Time).toISOString(),
        ],
      };
      const allSettleRecords: Transaction[] = [
        ...settleRecordsBefore,
        {
          id: 'tx-settle-r4',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s4Time).toISOString(),
          status: 'REJECTED',
        },
        {
          id: 'tx-settle-r5',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s5Time).toISOString(),
          status: 'REJECTED',
        },
        {
          id: 'tx-settle-r6',
          debtTransactionId: 'tx_debt_reset',
          originalTxId: 'tx_debt_reset',
          subType: 'SETTLEMENT',
          contactName: '@peerR',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: new Date(s6Time).toISOString(),
          status: 'REJECTED',
        },
      ];
      expect(getSettlementRequestCountInLast24Hours(debtAfter3More, allSettleRecords, now)).toBe(3);

      // Accepted Modification #2 resets counter back to 0 again
      const debtAfterAcc2: Transaction = {
        ...debtAfter3More,
        amountModificationHistory: [
          ...(debtAfter3More.amountModificationHistory || []),
          {
            modId: 'mod_acc_2',
            modifiedBy: 'me',
            previousAmount: 150,
            newAmount: 120,
            deltaAmount: -30,
            currency: 'USD',
            modifiedAt: new Date(accMod2Time).toISOString(),
            status: 'ACCEPTED',
          },
        ],
        settlementLimitResetAt: new Date(accMod2Time).toISOString(),
      };
      expect(getSettlementRequestCountInLast24Hours(debtAfterAcc2, allSettleRecords, now)).toBe(0);
    });

    test('getDailyNewRequestCountForPeer counts ONLY outgoing non-direct, non-settlement, non-rejected requests per person', () => {
      const now = Date.now();
      const txs: Transaction[] = [
        // 2 outgoing new requests to peer1
        {
          id: 'tx_new_1',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'me',
          targetUsername: 'peer1',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 1 * 3600 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        {
          id: 'tx_new_2',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'me',
          targetUsername: 'peer1',
          signedAmount: -20,
          category: 'General',
          date: new Date(now - 2 * 3600 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        // Expired (>24h) -> excluded
        {
          id: 'tx_old',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'me',
          targetUsername: 'peer1',
          signedAmount: -30,
          category: 'General',
          date: new Date(now - 25 * 3600 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        // Settlement request -> excluded
        {
          id: 'tx-settle-1',
          debtTransactionId: 'tx_new_1',
          subType: 'SETTLEMENT',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'me',
          targetUsername: 'peer1',
          signedAmount: 10,
          category: 'Loan & Repayment',
          date: new Date(now - 30 * 60 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        // Direct debt & Direct cashflow -> excluded
        {
          id: 'tx_direct_debt',
          contactId: 'c_p1',
          contactName: '@peer1',
          isDirectDebt: true,
          signedAmount: -15,
          category: 'Loan & Repayment',
          date: new Date(now - 15 * 60 * 1000).toISOString(),
        },
        {
          id: 'tx_direct_cf',
          contactId: 'c_p1',
          contactName: '@peer1',
          isDirectCashflow: true,
          signedAmount: -5,
          category: 'General',
          date: new Date(now - 10 * 60 * 1000).toISOString(),
        },
        // Incoming request from peer1 -> excluded (different sender)
        {
          id: 'tx_incoming_p1',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'peer1',
          targetUsername: 'me',
          signedAmount: 50,
          category: 'General',
          date: new Date(now - 20 * 60 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        // Rejected request -> excluded from new-request quota
        {
          id: 'tx_rej_p1',
          contactId: 'c_p1',
          contactName: '@peer1',
          senderUsername: 'me',
          targetUsername: 'peer1',
          signedAmount: -12,
          category: 'General',
          date: new Date(now - 10 * 60 * 1000).toISOString(),
          status: 'REJECTED',
        },
        // Outgoing request to peer2 -> isolated to peer2
        {
          id: 'tx_p2_1',
          contactId: 'c_p2',
          contactName: '@peer2',
          senderUsername: 'me',
          targetUsername: 'peer2',
          signedAmount: -40,
          category: 'General',
          date: new Date(now - 1 * 3600 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
      ];

      expect(
        getDailyNewRequestCountForPeer(txs, {
          myUsername: 'me',
          contactId: 'c_p1',
          contactName: '@peer1',
          targetUsername: 'peer1',
          nowMs: now,
        })
      ).toBe(2);

      expect(
        getDailyNewRequestCountForPeer(txs, {
          myUsername: 'me',
          contactId: 'c_p2',
          contactName: '@peer2',
          targetUsername: 'peer2',
          nowMs: now,
        })
      ).toBe(1);
    });
  });

  describe('2. Server Endpoint Enforcement Tests', () => {
    const ts = Date.now();
    const uSender = `lim_s_${ts}`;
    const uPeerA = `lim_a_${ts}`;
    const uPeerB = `lim_b_${ts}`;
    let senderObj: any;
    let peerAObj: any;
    let peerBObj: any;

    beforeAll(async () => {
      const [rS, rA, rB] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'Limit Sender',
          username: uSender,
          email: `${uSender}@fairshare-test.org`,
          password: 'Password123!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Limit Peer A',
          username: uPeerA,
          email: `${uPeerA}@fairshare-test.org`,
          password: 'Password123!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Limit Peer B',
          username: uPeerB,
          email: `${uPeerB}@fairshare-test.org`,
          password: 'Password123!',
        }),
      ]);
      senderObj = rS.body.user;
      peerAObj = rA.body.user;
      peerBObj = rB.body.user;

      // Connect Sender <-> PeerA and Sender <-> PeerB
      for (const [peerName] of [[uPeerA], [uPeerB]]) {
        await request(app).post('/api/friends/send-request').send({
          senderUsername: uSender,
          targetIdentifier: peerName,
        });
        const reqList = await request(app).get(`/api/friends/requests?username=${peerName}`);
        const reqId = reqList.body.incoming[0]?.id;
        await request(app).post('/api/friends/respond').send({
          requestId: reqId,
          username: peerName,
          action: 'ACCEPT',
        });
      }
    });

    test('enforces max 3 settlement requests per 24h PER TRANSACTION ONLY (separate debt succeeds)', async () => {
      // PeerA lends Sender Debt1 ($100) and Debt2 ($50), both confirmed
      const debt1Id = `tx_debt1_${ts}`;
      const debt2Id = `tx_debt2_${ts}`;

      for (const [dId, amt] of [
        [debt1Id, 100],
        [debt2Id, 50],
      ] as const) {
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: peerAObj.id,
            senderUsername: uPeerA,
            senderName: peerAObj.name,
            targetUsername: uSender,
            transaction: {
              id: dId,
              contactName: `@${uSender}`,
              signedAmount: -amt,
              originalAmount: amt,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        const cf = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: uSender,
          senderUsername: uPeerA,
          actionType: 'CONFIRM',
          transactionId: dId,
          amount: amt,
          currency: 'USD',
        });
        expect(cf.status).toBe(200);
      }

      // Sender sends 3 settlement requests on Debt 1 (PeerA rejects each so there is no active pending collision)
      for (let i = 1; i <= 3; i++) {
        const sId = `tx-settle-d1-${i}-${ts}`;
        const sr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-check-settlement-limit', 'true')
          .send({
            senderUserId: senderObj.id,
            senderUsername: uSender,
            senderName: senderObj.name,
            targetUsername: uPeerA,
            transaction: {
              id: sId,
              originalTxId: debt1Id,
              debtTransactionId: debt1Id,
              subType: 'SETTLEMENT',
              contactName: `@${uPeerA}`,
              signedAmount: -20,
              originalAmount: 20,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(sr.status).toBe(200);

        const rej = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: uPeerA,
          senderUsername: uSender,
          actionType: 'REJECT',
          transactionId: sId,
          amount: 20,
          currency: 'USD',
        });
        expect(rej.status).toBe(200);
      }

      // 4th settlement request on Debt 1 MUST be blocked with 429 settlementLimitReached
      const sr4 = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-d1-4-${ts}`,
            originalTxId: debt1Id,
            debtTransactionId: debt1Id,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(sr4.status).toBe(429);
      expect(sr4.body.settlementLimitReached).toBe(true);

      // Settlement request on Debt 2 with the SAME peer MUST still succeed!
      const srDebt2 = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-d2-1-${ts}`,
            originalTxId: debt2Id,
            debtTransactionId: debt2Id,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(srDebt2.status).toBe(200);

      // Clean up Debt 2 pending settlement by rejecting it so subsequent tests don't see an active settlement
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-d2-1-${ts}`,
        amount: 50,
        currency: 'USD',
      });
    });

    test('enforces max 7 NEW requests per 24h per person (isolated per peer, excludes settlements)', async () => {
      // Previous test only created settlements for uSender -> uPeerA (0 new requests sent by uSender to uPeerA!)
      // Send 7 NEW requests from uSender to uPeerA -> all 7 must succeed
      for (let i = 1; i <= 7; i++) {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('x-check-quota', 'true')
          .send({
            senderUserId: senderObj.id,
            senderUsername: uSender,
            senderName: senderObj.name,
            targetUsername: uPeerA,
            transaction: {
              id: `tx_quota_a_${i}_${ts}`,
              contactName: `@${uPeerA}`,
              signedAmount: -(10 + i),
              originalAmount: 10 + i,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(res.status).toBe(200);
      }

      // 8th NEW request to PeerA MUST be blocked with 429 quotaExceeded (maxDailyNewRequests: 7)
      const res8 = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-quota', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx_quota_a_8_${ts}`,
            contactName: `@${uPeerA}`,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res8.status).toBe(429);
      expect(res8.body.quotaExceeded).toBe(true);
      expect(res8.body.maxDailyNewRequests).toBe(7);

      // Sending a settlement request on Debt 2 to PeerA STILL works even when 7/7 new requests are exhausted!
      const settleAfterQuota = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-quota', 'true')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-d2-2-${ts}`,
            originalTxId: `tx_debt2_${ts}`,
            debtTransactionId: `tx_debt2_${ts}`,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(settleAfterQuota.status).toBe(200);

      // Resolve the pending settlement so subsequent peer new-request test doesn't hit settlement collision guard
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-d2-2-${ts}`,
        amount: 50,
        currency: 'USD',
      });

      // Sending a NEW request to Peer B STILL works independently (7 slots available for Peer B)
      const resPeerB = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-quota', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerB,
          transaction: {
            id: `tx_quota_b_1_${ts}`,
            contactName: `@${uPeerB}`,
            signedAmount: -30,
            originalAmount: 30,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(resPeerB.status).toBe(200);

      // Peer A sending a NEW request back to Sender STILL works (Sender's outgoing count doesn't block Peer A)
      const resReverse = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-quota', 'true')
        .send({
          senderUserId: peerAObj.id,
          senderUsername: uPeerA,
          senderName: peerAObj.name,
          targetUsername: uSender,
          transaction: {
            id: `tx_quota_rev_1_${ts}`,
            contactName: `@${uSender}`,
            signedAmount: -45,
            originalAmount: 45,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(resReverse.status).toBe(200);
    });

    test('ACCEPTED modification resets the 3/24h settlement limit on server (REJECTED does NOT)', async () => {
      // PeerA already lent Debt1 (tx_debt1_${ts}, $100) to Sender, and Sender already hit 3/3 settlements on Debt1!
      const debt1Id = `tx_debt1_${ts}`;

      // Propose a modification and REJECT it -> Debt1 must remain blocked (429)
      const propRej = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debt1Id,
        actorUsername: uSender,
        counterpartyUsername: uPeerA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 90,
        currency: 'USD',
      });
      expect(propRej.status).toBe(200);
      expect(propRej.body.requiresApproval).toBe(true);

      const rejMod = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debt1Id,
        actorUsername: uPeerA,
        counterpartyUsername: uSender,
        actionType: 'REJECT',
      });
      expect(rejMod.status).toBe(200);

      const blockedAfterReject = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-d1-after-rej-${ts}`,
            originalTxId: debt1Id,
            debtTransactionId: debt1Id,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(blockedAfterReject.status).toBe(429);
      expect(blockedAfterReject.body.settlementLimitReached).toBe(true);

      // Propose a modification (increase from 100 -> 120 by PeerA or decrease 100 -> 80 by Sender) and ACCEPT it
      const propAcc = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debt1Id,
        actorUsername: uSender,
        counterpartyUsername: uPeerA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 80,
        currency: 'USD',
      });
      expect(propAcc.status).toBe(200);
      expect(propAcc.body.requiresApproval).toBe(true);

      const accMod = await request(app).post('/api/transactions/modify-debt').send({
        transactionId: debt1Id,
        actorUsername: uPeerA,
        counterpartyUsername: uSender,
        actionType: 'ACCEPT',
      });
      expect(accMod.status).toBe(200);
      expect(accMod.body.status).toBe('ACCEPTED');

      // Wait briefly so settlement timestamps are strictly newer than ACCEPT modifiedAt
      await new Promise((r) => setTimeout(r, 15));

      // Now Sender can send 3 more settlement requests on Debt 1!
      for (let i = 1; i <= 3; i++) {
        const sId = `tx-settle-d1-postacc-${i}-${ts}`;
        const sr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-check-settlement-limit', 'true')
          .send({
            senderUserId: senderObj.id,
            senderUsername: uSender,
            senderName: senderObj.name,
            targetUsername: uPeerA,
            transaction: {
              id: sId,
              originalTxId: debt1Id,
              debtTransactionId: debt1Id,
              subType: 'SETTLEMENT',
              contactName: `@${uPeerA}`,
              signedAmount: -15,
              originalAmount: 15,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(sr.status).toBe(200);

        const rej = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: uPeerA,
          senderUsername: uSender,
          actionType: 'REJECT',
          transactionId: sId,
          amount: 15,
          currency: 'USD',
        });
        expect(rej.status).toBe(200);
      }

      // And the 4th settlement request after the accepted modification is blocked with 429 again
      const srPostAcc4 = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-d1-postacc-4-${ts}`,
            originalTxId: debt1Id,
            debtTransactionId: debt1Id,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -15,
            originalAmount: 15,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(srPostAcc4.status).toBe(429);
      expect(srPostAcc4.body.settlementLimitReached).toBe(true);
    });
  });
});

