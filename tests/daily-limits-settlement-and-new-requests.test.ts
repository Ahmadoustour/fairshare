import request from 'supertest';
import { app } from '../api/index.ts';
import {
  getSettlementRequestCountInLast24Hours,
  getTimeUntilNextSettlementRequestSlot,
  getDailyNewRequestCountForPeer,
  isDailyPeerRejectionShieldActive,
  getPendingEditCountInLast24Hours,
  getNegotiationCountInLast24Hours,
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

    test('resets to 0 cleanly across mirror IDs and every accepted modification (while ignoring extension/pending/unilateral edits)', () => {
      const now = Date.now();
      const baseTime = now - 10 * 3600 * 1000;

      const timestamps: string[] = [];
      const settleRecords: Transaction[] = [];
      for (let i = 0; i < 3; i++) {
        const ts1 = new Date(baseTime + i * 10 * 60 * 1000).toISOString();
        timestamps.push(ts1);
        settleRecords.push({
          id: `tx-settle-c1-${i}`,
          debtTransactionId: 'tx_debt_multi',
          originalTxId: 'tx_debt_multi',
          subType: 'SETTLEMENT',
          contactName: '@peerMulti',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: ts1,
          status: 'REJECTED',
        });
      }

      const mod1At = new Date(baseTime + 1 * 3600 * 1000).toISOString();
      const mod2At = new Date(baseTime + 3 * 3600 * 1000).toISOString();
      const mod3At = new Date(baseTime + 5 * 3600 * 1000).toISOString();
      const extAt = new Date(baseTime + 6 * 3600 * 1000).toISOString();

      for (let i = 0; i < 3; i++) {
        const ts2 = new Date(baseTime + 1 * 3600 * 1000 + (i + 1) * 10 * 60 * 1000).toISOString();
        timestamps.push(ts2);
        settleRecords.push({
          id: `tx-settle-c2-${i}`,
          debtTransactionId: 'tx_debt_multi',
          originalTxId: 'tx_debt_multi',
          subType: 'SETTLEMENT',
          contactName: '@peerMulti',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: ts2,
          status: 'REJECTED',
        });
      }

      for (let i = 0; i < 3; i++) {
        const ts3 = new Date(baseTime + 3 * 3600 * 1000 + (i + 1) * 10 * 60 * 1000).toISOString();
        timestamps.push(ts3);
        settleRecords.push({
          id: `tx-settle-c3-${i}`,
          debtTransactionId: 'tx_debt_multi',
          originalTxId: 'tx_debt_multi',
          subType: 'SETTLEMENT',
          contactName: '@peerMulti',
          signedAmount: -10,
          originalAmount: 10,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          date: ts3,
          status: 'REJECTED',
        });
      }

      // Mirror debt referencing originalTxId: 'tx_debt_multi' with ACCEPTED mod3
      const mirrorDebtAfterMod3: Transaction = {
        id: 'tx_mirror_multi',
        originalTxId: 'tx_debt_multi',
        contactName: '@peerMulti',
        signedAmount: 200,
        originalAmount: 200,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        date: new Date(now - 48 * 3600 * 1000).toISOString(),
        settlementRequestTimestamps: timestamps,
        settlementLimitResetAt: mod3At,
        amountModificationHistory: [
          {
            modId: 'mod_m_1',
            modifiedBy: 'me',
            previousAmount: 200,
            newAmount: 190,
            deltaAmount: -10,
            currency: 'USD',
            modifiedAt: mod1At,
            status: 'ACCEPTED',
          },
          {
            modId: 'mod_m_2',
            modifiedBy: 'me',
            previousAmount: 190,
            newAmount: 180,
            deltaAmount: -10,
            currency: 'USD',
            modifiedAt: mod2At,
            status: 'ACCEPTED',
          },
          {
            modId: 'mod_m_3',
            modifiedBy: 'me',
            previousAmount: 180,
            newAmount: 170,
            deltaAmount: -10,
            currency: 'USD',
            modifiedAt: mod3At,
            status: 'ACCEPTED',
          },
          // Extension and pending edit after mod3 do NOT interfere with mod3 reset
          {
            modId: 'ext_1',
            modifiedBy: 'me',
            previousAmount: 170,
            newAmount: 170,
            deltaAmount: 0,
            currency: 'USD',
            editKind: 'EXTENSION',
            modifiedAt: extAt,
            status: 'ACCEPTED',
          },
        ],
      };

      expect(getSettlementRequestCountInLast24Hours(mirrorDebtAfterMod3, settleRecords, now)).toBe(0);
      expect(getTimeUntilNextSettlementRequestSlot(mirrorDebtAfterMod3, settleRecords, true, now)).toBeNull();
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

    test('resets cleanly on server after every ACCEPTED modification (even without waiting, across 3 cycles)', async () => {
      // Create a fresh debt between PeerA and Sender: $500
      const multiDebtId = `tx_debt_multi_${ts}`;
      const cr = await request(app)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: peerAObj.id,
          senderUsername: uPeerA,
          senderName: peerAObj.name,
          targetUsername: uSender,
          transaction: {
            id: multiDebtId,
            contactName: `@${uSender}`,
            signedAmount: -500,
            originalAmount: 500,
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
        transactionId: multiDebtId,
        amount: 500,
        currency: 'USD',
      });
      expect(cf.status).toBe(200);

      // Cycle 1, Cycle 2, Cycle 3: each allows 3 settlements, then blocked (429), then ACCEPTED mod resets to 0 immediately
      let currentAmt = 500;
      for (let cycle = 1; cycle <= 3; cycle++) {
        for (let i = 1; i <= 3; i++) {
          const sId = `tx-settle-m-c${cycle}-${i}-${ts}`;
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
                originalTxId: multiDebtId,
                debtTransactionId: multiDebtId,
                subType: 'SETTLEMENT',
                contactName: `@${uPeerA}`,
                signedAmount: -10,
                originalAmount: 10,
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
            amount: 10,
            currency: 'USD',
          });
          expect(rej.status).toBe(200);
        }

        // 4th attempt in the same cycle is blocked (429)
        const blocked = await request(app)
          .post('/api/transactions/create-online')
          .set('x-check-settlement-limit', 'true')
          .send({
            senderUserId: senderObj.id,
            senderUsername: uSender,
            senderName: senderObj.name,
            targetUsername: uPeerA,
            transaction: {
              id: `tx-settle-m-c${cycle}-4-${ts}`,
              originalTxId: multiDebtId,
              debtTransactionId: multiDebtId,
              subType: 'SETTLEMENT',
              contactName: `@${uPeerA}`,
              signedAmount: -10,
              originalAmount: 10,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(blocked.status).toBe(429);
        expect(blocked.body.settlementLimitReached).toBe(true);

        // Propose and accept a modification -> immediately resets cycle limit to 0 (same-ms safe)
        currentAmt -= 20;
        const prop = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: multiDebtId,
          actorUsername: uSender,
          counterpartyUsername: uPeerA,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: currentAmt,
          currency: 'USD',
        });
        expect(prop.status).toBe(200);
        expect(prop.body.requiresApproval).toBe(true);

        const acc = await request(app).post('/api/transactions/modify-debt').send({
          transactionId: multiDebtId,
          actorUsername: uPeerA,
          counterpartyUsername: uSender,
          actionType: 'ACCEPT',
        });
        expect(acc.status).toBe(200);
        expect(acc.body.status).toBe('ACCEPTED');
      }

      // Immediately after Accepted Modification #3, settlement limit is reset to 0 so a new settlement succeeds
      const srAfterMod3 = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-settlement-limit', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uPeerA,
          transaction: {
            id: `tx-settle-m-post3-${ts}`,
            originalTxId: multiDebtId,
            debtTransactionId: multiDebtId,
            subType: 'SETTLEMENT',
            contactName: `@${uPeerA}`,
            signedAmount: -10,
            originalAmount: 10,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(srAfterMod3.status).toBe(200);

      // Clean up pending settlement
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-m-post3-${ts}`,
        amount: 10,
        currency: 'USD',
      });
    });

    test('isDailyPeerRejectionShieldActive deduplicates mirrors, ignores self-cancellations/direct txs, and resets after intervening CONFIRMED request', () => {
      const now = Date.now();
      // Single rejected tx + mirror copy + self-canceled tx + direct tx => MUST NOT trigger shield (only 1 counterparty rejection)
      const partialTxs: Transaction[] = [
        {
          id: 'tx_r1',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 3 * 3600 * 1000).toISOString(),
          status: 'REJECTED',
          rejectedBy: 'peerR',
        },
        {
          id: 'tx_mirror_r1',
          originalTxId: 'tx_r1',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 3 * 3600 * 1000).toISOString(),
          status: 'REJECTED',
          rejectedBy: 'peerR',
        },
        {
          id: 'tx_self_cancel',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -15,
          category: 'General',
          date: new Date(now - 2 * 3600 * 1000).toISOString(),
          status: 'REJECTED',
          canceledBy: 'me',
          rejectedBy: 'me',
        },
        {
          id: 'tx_direct_ignored',
          contactName: '@peerR',
          isDirectDebt: true,
          signedAmount: -20,
          category: 'Loan & Repayment',
          date: new Date(now - 1 * 3600 * 1000).toISOString(),
          status: 'REJECTED',
        },
      ];
      expect(
        isDailyPeerRejectionShieldActive(partialTxs, { myUsername: 'me', targetUsername: 'peerR', nowMs: now })
      ).toBe(false);

      // 3 rejections interrupted by a newer CONFIRMED request -> resets consecutive count
      const resetTxs: Transaction[] = [
        ...partialTxs,
        {
          id: 'tx_r2',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 120 * 60 * 1000).toISOString(),
          status: 'REJECTED',
          rejectedBy: 'peerR',
        },
        {
          id: 'tx_r3',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 90 * 60 * 1000).toISOString(),
          status: 'REJECTED',
          rejectedBy: 'peerR',
        },
        {
          id: 'tx_ok',
          contactName: '@peerR',
          senderUsername: 'me',
          targetUsername: 'peerR',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 30 * 60 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
      ];
      expect(
        isDailyPeerRejectionShieldActive(resetTxs, { myUsername: 'me', targetUsername: 'peerR', nowMs: now })
      ).toBe(false);

      // Remove intervening confirmed -> 3 consecutive rejections -> active
      const blockedTxs = resetTxs.filter((t) => t.id !== 'tx_ok');
      expect(
        isDailyPeerRejectionShieldActive(blockedTxs, { myUsername: 'me', targetUsername: 'peerR', nowMs: now })
      ).toBe(true);
    });

    test('getPendingEditCountInLast24Hours & getNegotiationCountInLast24Hours handle sub-second bursts, clock skew, and non-double-counting', () => {
      const now = Date.now();
      const burstPending: Transaction = {
        id: 'tx_burst_pend',
        contactName: '@peerB',
        signedAmount: -50,
        category: 'General',
        date: new Date(now - 3600 * 1000).toISOString(),
        status: 'PENDING_APPROVAL',
        pendingEditTimestamps: [
          new Date(now - 20).toISOString(),
          new Date(now - 10).toISOString(),
          new Date(now + 5000).toISOString(), // slight clock skew (+5s)
        ],
        amountModificationHistory: [
          { modId: 'm1', modifiedBy: 'me', previousAmount: 50, newAmount: 55, deltaAmount: 5, currency: 'USD', editKind: 'PENDING_REQUEST_EDIT', modifiedAt: new Date(now - 20).toISOString(), status: 'APPLIED_DIRECTLY' },
          { modId: 'm2', modifiedBy: 'me', previousAmount: 55, newAmount: 60, deltaAmount: 5, currency: 'USD', editKind: 'PENDING_REQUEST_EDIT', modifiedAt: new Date(now - 10).toISOString(), status: 'APPLIED_DIRECTLY' },
          { modId: 'm3', modifiedBy: 'me', previousAmount: 60, newAmount: 65, deltaAmount: 5, currency: 'USD', editKind: 'PENDING_REQUEST_EDIT', modifiedAt: new Date(now + 5000).toISOString(), status: 'APPLIED_DIRECTLY' },
        ],
      };
      expect(getPendingEditCountInLast24Hours(burstPending, now)).toBe(3);

      const negTx: Transaction = {
        id: 'tx_neg_meta',
        contactName: '@peerB',
        signedAmount: -100,
        category: 'Loan & Repayment',
        date: new Date(now - 7200 * 1000).toISOString(),
        negotiationTimestamps: [
          new Date(now - 30).toISOString(),
          new Date(now - 30).toISOString(), // duplicate stamp ignored
          new Date(now + 4000).toISOString(), // clock skew tolerated
        ],
        amountModificationHistory: [
          { modId: 'meta1', modifiedBy: 'me', previousAmount: 100, newAmount: 100, deltaAmount: 0, currency: 'USD', editKind: 'METADATA', modifiedAt: new Date(now - 5).toISOString(), status: 'APPLIED_DIRECTLY' },
          { modId: 'neg1', modifiedBy: 'me', previousAmount: 100, newAmount: 120, deltaAmount: 20, currency: 'USD', editKind: 'AMOUNT', modifiedAt: new Date(now - 30).toISOString(), status: 'ACCEPTED' },
          { modId: 'neg2', modifiedBy: 'me', previousAmount: 120, newAmount: 130, deltaAmount: 10, currency: 'USD', editKind: 'AMOUNT', modifiedAt: new Date(now + 4000).toISOString(), status: 'ACCEPTED' },
        ],
      };
      expect(getNegotiationCountInLast24Hours(negTx, now)).toBe(2);
    });

    test('server enforces 3-rejection shield on create-online, sub-account batch limit on sync-profile, and cross-ledger reminder cooldown', async () => {
      const shieldSuffix = `${ts}_sh`;
      const uShield = `peer_sh_${shieldSuffix}`;
      const rSh = await request(app).post('/api/auth/register-init').send({
        name: 'Shield Peer',
        username: uShield,
        email: `${uShield}@fairshare-test.org`,
        password: 'Password123!',
      });
      const shieldPeerObj = rSh.body.user;

      await request(app).post('/api/friends/send-request').send({
        senderUsername: uSender,
        targetIdentifier: uShield,
      });
      const shReqList = await request(app).get(`/api/friends/requests?username=${uShield}`);
      await request(app).post('/api/friends/respond').send({
        requestId: shReqList.body.incoming[0]?.id,
        username: uShield,
        action: 'ACCEPT',
      });

      // 3 consecutive counterparty rejections
      for (let i = 1; i <= 3; i++) {
        const txId = `tx_sh_${i}_${shieldSuffix}`;
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('x-check-quota', 'true')
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: senderObj.id,
            senderUsername: uSender,
            senderName: senderObj.name,
            targetUsername: uShield,
            transaction: {
              id: txId,
              contactName: `@${uShield}`,
              signedAmount: -15,
              originalAmount: 15,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        const rj = await request(app).post('/api/transactions/respond-online').send({
          responderUsername: uShield,
          senderUsername: uSender,
          actionType: 'REJECT',
          transactionId: txId,
          amount: 15,
          currency: 'USD',
        });
        expect(rj.status).toBe(200);
      }

      // 4th attempt MUST be blocked by 3-rejection shield
      const blockedByShield = await request(app)
        .post('/api/transactions/create-online')
        .set('x-check-quota', 'true')
        .send({
          senderUserId: senderObj.id,
          senderUsername: uSender,
          senderName: senderObj.name,
          targetUsername: uShield,
          transaction: {
            id: `tx_sh_4_${shieldSuffix}`,
            contactName: `@${uShield}`,
            signedAmount: -15,
            originalAmount: 15,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(blockedByShield.status).toBe(429);
      expect(blockedByShield.body.rejectionShieldActive).toBe(true);

      // Sub-account batch device limit (4 allowed, then +2 rejected cleanly so total never exceeds 5)
      const devHeaders = {
        'x-check-device-limit': 'true',
        'x-device-id': `dev_batch_${shieldSuffix}`,
        'x-forwarded-for': '203.0.113.55',
      };
      const batch4 = Array.from({ length: 4 }, (_, idx) => ({
        id: `sub_b_${idx}_${shieldSuffix}`,
        name: `Sub ${idx}`,
        username: `sub_b_${idx}_${shieldSuffix}`,
        email: `sub_b_${idx}_${shieldSuffix}@fairshare-test.org`,
      }));
      const syncOk = await request(app)
        .post('/api/sync/accounts')
        .set(devHeaders)
        .send({ accounts: batch4, userId: senderObj.id });
      expect(syncOk.status).toBe(200);

      const batchOverflow = [0, 1].map((idx) => ({
        id: `sub_ov_${idx}_${shieldSuffix}`,
        name: `Sub Ov ${idx}`,
        username: `sub_ov_${idx}_${shieldSuffix}`,
        email: `sub_ov_${idx}_${shieldSuffix}@fairshare-test.org`,
      }));
      const syncBlocked = await request(app)
        .post('/api/sync/accounts')
        .set(devHeaders)
        .send({ accounts: batchOverflow, userId: senderObj.id });
      expect(syncBlocked.status).toBe(429);

      // Reminder cooldown enforcement
      const remDebtId = `tx_rem_${shieldSuffix}`;
      await request(app)
        .post('/api/transactions/create-online')
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: shieldPeerObj.id,
          senderUsername: uShield,
          senderName: shieldPeerObj.name,
          targetUsername: uSender,
          transaction: {
            id: remDebtId,
            contactName: `@${uSender}`,
            signedAmount: -40,
            originalAmount: 40,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uSender,
        senderUsername: uShield,
        actionType: 'CONFIRM',
        transactionId: remDebtId,
        amount: 40,
        currency: 'USD',
      });

      const rem1 = await request(app).post('/api/transactions/send-debt-reminder').send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
      });
      expect(rem1.status).toBe(200);

      const rem2 = await request(app).post('/api/transactions/send-debt-reminder').send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
      });
      expect(rem2.status).toBe(429);

      const rem2En = await request(app).post('/api/transactions/send-debt-reminder').send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
        lang: 'en',
      });
      expect(rem2En.status).toBe(429);
      expect(rem2En.body.error).toBe('Maximum limit reached. Please try again after 24 hours.');
    });

    test('enforces strict ID matching on reminders, pending edit limit on edit-direct cashflow requests, and English limit errors', async () => {
      const regSuffix = `${String(ts).slice(-7)}_${Math.random().toString(36).slice(2, 6)}`;
      const uA = `pa_${regSuffix}`;
      const uB = `pb_${regSuffix}`;
      const rA = await request(app).post('/api/auth/register-init').send({
        name: 'Peer A',
        username: uA,
        email: `${uA}@fairshare-test.org`,
        password: 'Password123!',
      });
      const rB = await request(app).post('/api/auth/register-init').send({
        name: 'Peer B',
        username: uB,
        email: `${uB}@fairshare-test.org`,
        password: 'Password123!',
      });
      const objA = rA.body.user;
      const objB = rB.body.user;

      await request(app).post('/api/friends/send-request').send({
        senderUsername: uA,
        targetIdentifier: uB,
      });
      const fReqs = await request(app).get(`/api/friends/requests?username=${uB}`);
      await request(app).post('/api/friends/respond').send({
        requestId: fReqs.body.incoming[0]?.id,
        username: uB,
        action: 'ACCEPT',
      });

      // 1. Substring ID non-collision: tx_sub_1 (CONFIRMED) vs tx_sub_10 (REJECTED)
      const shortId = `tx_sub_${regSuffix}_1`;
      const longId = `tx_sub_${regSuffix}_10`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: objA.id,
        senderUsername: uA,
        senderName: objA.name,
        targetUsername: uB,
        transaction: {
          id: shortId,
          contactName: `@${uB}`,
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
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uB,
        senderUsername: uA,
        actionType: 'CONFIRM',
        transactionId: shortId,
        amount: 25,
        currency: 'USD',
      });

      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: objA.id,
        senderUsername: uA,
        senderName: objA.name,
        targetUsername: uB,
        transaction: {
          id: longId,
          contactName: `@${uB}`,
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
      await request(app).post('/api/transactions/respond-online').send({
        responderUsername: uB,
        senderUsername: uA,
        actionType: 'REJECT',
        transactionId: longId,
        amount: 25,
        currency: 'USD',
      });

      const strictRem = await request(app).post('/api/transactions/send-debt-reminder').send({
        transactionId: shortId,
        senderUsername: uA,
        targetUsername: uB,
        amount: 25,
        currency: 'USD',
      });
      expect(strictRem.status).toBe(200);

      // 2. edit-direct enforces 3/24h pending edit limit for pending isRequestCashflow
      const cashReqId = `tx_cash_pend_${regSuffix}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: objA.id,
        senderUsername: uA,
        senderName: objA.name,
        targetUsername: uB,
        transaction: {
          id: cashReqId,
          contactName: `@${uB}`,
          signedAmount: 30,
          originalAmount: 30,
          originalCurrency: 'USD',
          category: 'Work',
          flowType: 'INCOME',
          isDirectCashflow: false,
          isRequestCashflow: true,
          requestCashflowKind: 'INCOME',
          date: new Date().toISOString(),
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
        },
      });

      for (let i = 1; i <= 3; i++) {
        const ed = await request(app)
          .post('/api/transactions/edit-direct')
          .set('x-check-pending-edit-limit', 'true')
          .send({
            userId: objA.id,
            username: uA,
            transactionId: cashReqId,
            updates: { originalAmount: 30 + i, note: `rev ${i}` },
          });
        expect(ed.status).toBe(200);
      }

      const ed4 = await request(app)
        .post('/api/transactions/edit-direct')
        .set('x-check-pending-edit-limit', 'true')
        .send({
          userId: objA.id,
          username: uA,
          transactionId: cashReqId,
          lang: 'en',
          updates: { originalAmount: 40, note: 'rev 4' },
        });
      expect(ed4.status).toBe(400);
      expect(ed4.body.pendingEditLimitReached).toBe(true);
      expect(ed4.body.error).toBe('Maximum limit reached. Please try again after 24 hours.');

      // 3. edit-pending respects lang: 'en' on 4th edit
      const pendDebtId = `tx_pend_en_${regSuffix}`;
      await request(app).post('/api/transactions/create-online').set('x-bypass-cooldown', 'true').send({
        senderUserId: objA.id,
        senderUsername: uA,
        senderName: objA.name,
        targetUsername: uB,
        transaction: {
          id: pendDebtId,
          contactName: `@${uB}`,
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
      for (let i = 1; i <= 3; i++) {
        const ep = await request(app)
          .post('/api/transactions/edit-pending')
          .set('x-check-pending-edit-limit', 'true')
          .send({
            transactionId: pendDebtId,
            senderUsername: uA,
            newAmount: 50 + i,
          });
        expect(ep.status).toBe(200);
      }
      const ep4En = await request(app)
        .post('/api/transactions/edit-pending')
        .set('x-check-pending-edit-limit', 'true')
        .send({
          transactionId: pendDebtId,
          senderUsername: uA,
          newAmount: 60,
          lang: 'en',
        });
      expect(ep4En.status).toBe(400);
      expect(ep4En.body.pendingEditLimitReached).toBe(true);
      expect(ep4En.body.error).toBe('Maximum limit reached. Please try again after 24 hours.');
    });
  });
});

