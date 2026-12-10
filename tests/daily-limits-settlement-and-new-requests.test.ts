import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app, txWriteRateLimitStore, globalRateLimitStore, botChallenges } from '../api/index.ts';
import {
  getSettlementRequestCountInLast24Hours,
  getTimeUntilNextSettlementRequestSlot,
  getDailyNewRequestCountForPeer,
  isDailyPeerRejectionShieldActive,
  getPendingEditCountInLast24Hours,
  getNegotiationCountInLast24Hours,
  getDailyGlobalOnlineRequestCount,
  getPendingRequestCountForPeer,
  getDailyDirectTransactionCount,
  getActiveUnsettledTransactionCount,
  isDuplicateDirectTransaction,
  getUnifiedLimitReachedMessage,
  getPendingPeerLimitReachedMessage,
  MAX_PENDING_REQUESTS_PER_PEER,
} from '../src/utils/debtMatching.ts';
import { translateServerMessage } from '../src/utils/translations.ts';
import { QuickInputModal } from '../src/components/QuickInputModal.tsx';
import { Transaction } from '../src/types/index.ts';

describe('Per-Transaction 3/24h Settlement Limit & Per-Person 7/24h New Request Quota', () => {
  beforeEach(() => {
    txWriteRateLimitStore.clear();
    globalRateLimitStore.clear();
  });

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
    let senderToken = '';
    let peerAToken = '';
    let peerBToken = '';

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
      expect(rS.status).toBe(201);
      expect(rA.status).toBe(201);
      expect(rB.status).toBe(201);
      senderObj = rS.body.user;
      peerAObj = rA.body.user;
      peerBObj = rB.body.user;
      senderToken = rS.body.token as string;
      peerAToken = rA.body.token as string;
      peerBToken = rB.body.token as string;
      for (const [uid, em, tok] of [
        [senderObj.id, `${uSender}@fairshare-test.org`, senderToken],
        [peerAObj.id, `${uPeerA}@fairshare-test.org`, peerAToken],
        [peerBObj.id, `${uPeerB}@fairshare-test.org`, peerBToken],
      ]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({
          userId: uid,
          walletCash: 50000,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });
        expect(seedRes.status).toBe(200);
      }

      // Connect Sender <-> PeerA and Sender <-> PeerB
      for (const [peerName, peerTok] of [
        [uPeerA, peerAToken],
        [uPeerB, peerBToken],
      ]) {
        const srFr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${senderToken}`).send({
          senderUsername: uSender,
          targetUsername: peerName,
        });
        expect(srFr.status).toBe(200);
        const reqList = await request(app).get(`/api/friends/requests?username=${peerName}`).set('Authorization', `Bearer ${peerTok}`);
        expect(reqList.status).toBe(200);
        const reqId = srFr.body?.request?.id || reqList.body.incoming[0]?.id;
        expect(reqId).toBeTruthy();
        const accFr = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${peerTok}`).send({
          requestId: reqId,
          username: peerName,
          action: 'ACCEPT',
        });
        expect(accFr.status).toBe(200);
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
          .set('Authorization', `Bearer ${peerAToken}`)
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

        const cf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${senderToken}`).send({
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
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', '198.51.100.1')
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

        const rej = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peerAToken}`).send({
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.1')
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.1')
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
      const rejDebt2 = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peerAToken}`).send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-d2-1-${ts}`,
        amount: 50,
        currency: 'USD',
      });
      expect(rejDebt2.status).toBe(200);
    });

    test('allows >7 NEW requests per 24h per person once resolved (only permanent 8 pending per peer applies)', async () => {
      // Previous test only created settlements for uSender -> uPeerA (0 new requests sent by uSender to uPeerA!)
      // Send 7 NEW requests from uSender to uPeerA -> all 7 must succeed
      for (let i = 1; i <= 7; i++) {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', '198.51.100.2')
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
        // Resolve the request so pending count stays < 8
        const acc = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peerAToken}`).send({
          responderUsername: uPeerA,
          senderUsername: uSender,
          actionType: 'ACCEPT',
          transactionId: `tx_quota_a_${i}_${ts}`,
          amount: 10 + i,
          currency: 'USD',
        });
        expect(acc.status).toBe(200);
      }

      // 8th NEW request to PeerA MUST SUCCEED because there is no 24h per-peer cap (only 8 permanent pending cap)
      const res8 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.2')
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
      expect(res8.status).toBe(200);

      // Sending a settlement request on Debt 2 to PeerA STILL works independently
      const settleAfterQuota = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.2')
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
      const rejQuotaSettle = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peerAToken}`).send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-d2-2-${ts}`,
        amount: 50,
        currency: 'USD',
      });
      expect(rejQuotaSettle.status).toBe(200);

      // Sending a NEW request to Peer B STILL works independently (7 slots available for Peer B)
      const resPeerB = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.3')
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
        .set('Authorization', `Bearer ${peerAToken}`)
        .set('x-forwarded-for', '198.51.100.3')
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
      const propRej = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${senderToken}`).send({
        transactionId: debt1Id,
        actorUsername: uSender,
        counterpartyUsername: uPeerA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 90,
        currency: 'USD',
      });
      expect(propRej.status).toBe(200);
      expect(propRej.body.requiresApproval).toBe(true);

      const rejMod = await request(app).post('/api/transactions/modify-debt').set('Authorization', `Bearer ${peerAToken}`).send({
        transactionId: debt1Id,
        actorUsername: uPeerA,
        counterpartyUsername: uSender,
        actionType: 'REJECT',
      });
      expect(rejMod.status).toBe(200);

      const blockedAfterReject = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.4')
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
      const propAcc = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.41')
        .send({
        transactionId: debt1Id,
        actorUsername: uSender,
        counterpartyUsername: uPeerA,
        actionType: 'PROPOSE_OR_APPLY',
        newAmount: 80,
        currency: 'USD',
      });
      expect(propAcc.status).toBe(200);
      expect(propAcc.body.requiresApproval).toBe(true);

      const accMod = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${peerAToken}`)
        .set('x-forwarded-for', '198.51.100.41')
        .send({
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
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', '198.51.100.4')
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

        const rej = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${peerAToken}`)
          .set('x-forwarded-for', '198.51.100.4')
          .send({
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.4')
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
      txWriteRateLimitStore.clear();
      // Create a fresh debt between PeerA and Sender: $500
      const multiDebtId = `tx_debt_multi_${ts}`;
      const cr = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${peerAToken}`)
        .set('x-forwarded-for', '198.51.100.15')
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

      const cf = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.15')
        .send({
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
        txWriteRateLimitStore.clear();
        for (let i = 1; i <= 3; i++) {
          const sId = `tx-settle-m-c${cycle}-${i}-${ts}`;
          const sr = await request(app)
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${senderToken}`)
            .set('x-forwarded-for', `198.51.100.${10 + cycle}`)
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

          const rej = await request(app)
            .post('/api/transactions/respond-online')
            .set('Authorization', `Bearer ${peerAToken}`)
            .set('x-forwarded-for', `198.51.100.${10 + cycle}`)
            .send({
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
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', `198.51.100.${10 + cycle}`)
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
        const prop = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', `198.51.100.${10 + cycle}`)
          .send({
          transactionId: multiDebtId,
          actorUsername: uSender,
          counterpartyUsername: uPeerA,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: currentAmt,
          currency: 'USD',
        });
        expect(prop.status).toBe(200);
        expect(prop.body.requiresApproval).toBe(true);

        const acc = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${peerAToken}`)
          .set('x-forwarded-for', `198.51.100.${10 + cycle}`)
          .send({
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.15')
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
      const cleanRej = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${peerAToken}`).send({
        responderUsername: uPeerA,
        senderUsername: uSender,
        actionType: 'REJECT',
        transactionId: `tx-settle-m-post3-${ts}`,
        amount: 10,
        currency: 'USD',
      });
      expect(cleanRej.status).toBe(200);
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
      expect(rSh.status).toBe(201);
      const shieldPeerObj = rSh.body.user;
      const shieldToken = rSh.body.token as string;
      const otpSh = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${shieldToken}`).send({ email: `${uShield}@fairshare-test.org`, userId: shieldPeerObj.id });
      expect(otpSh.status).toBe(200);
      expect(otpSh.body?.code).toBeTruthy();
      const verSh = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${shieldToken}`).send({ userId: shieldPeerObj.id, email: `${uShield}@fairshare-test.org`, otp: otpSh.body.code });
      expect(verSh.status).toBe(200);
      const seedSh = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${shieldToken}`).send({ userId: shieldPeerObj.id, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedSh.status).toBe(200);

      const shFrSend = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${senderToken}`).send({
        senderUsername: uSender,
        targetUsername: uShield,
      });
      expect(shFrSend.status).toBe(200);
      const shReqList = await request(app).get(`/api/friends/requests?username=${uShield}`).set('Authorization', `Bearer ${shieldToken}`);
      expect(shReqList.status).toBe(200);
      const shReqId = shFrSend.body?.request?.id || shReqList.body.incoming[0]?.id;
      expect(shReqId).toBeTruthy();
      const shFrAcc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${shieldToken}`).send({
        requestId: shReqId,
        username: uShield,
        action: 'ACCEPT',
      });
      expect(shFrAcc.status).toBe(200);

      // 3 consecutive counterparty rejections
      for (let i = 1; i <= 3; i++) {
        const txId = `tx_sh_${i}_${shieldSuffix}`;
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${senderToken}`)
          .set('x-forwarded-for', '198.51.100.20')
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

        const rj = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${shieldToken}`)
          .set('x-forwarded-for', '198.51.100.20')
          .send({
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set('x-forwarded-for', '198.51.100.20')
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
        .set('Authorization', `Bearer ${senderToken}`)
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
        .set('Authorization', `Bearer ${senderToken}`)
        .set(devHeaders)
        .send({ accounts: batchOverflow, userId: senderObj.id });
      expect(syncBlocked.status).toBe(429);

      // Reminder cooldown enforcement
      const remDebtId = `tx_rem_${shieldSuffix}`;
      const crRem = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${shieldToken}`)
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
      expect(crRem.status).toBe(200);
      const cfRem = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${senderToken}`).send({
        responderUsername: uSender,
        senderUsername: uShield,
        actionType: 'CONFIRM',
        transactionId: remDebtId,
        amount: 40,
        currency: 'USD',
      });
      expect(cfRem.status).toBe(200);

      await request(app)
        .post('/api/test/backdate-pending-request')
        .set('Authorization', `Bearer ${shieldToken}`)
        .send({ transactionId: remDebtId, hoursAgo: 25, targetKind: 'CONFIRMED' });

      const rem1 = await request(app).post('/api/transactions/send-debt-reminder').set('Authorization', `Bearer ${shieldToken}`).send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
      });
      expect(rem1.status).toBe(200);

      const rem2 = await request(app).post('/api/transactions/send-debt-reminder').set('Authorization', `Bearer ${shieldToken}`).send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
      });
      expect(rem2.status).toBe(429);

      const rem2En = await request(app).post('/api/transactions/send-debt-reminder').set('Authorization', `Bearer ${shieldToken}`).send({
        transactionId: remDebtId,
        senderUsername: uShield,
        targetUsername: uSender,
        amount: 40,
        currency: 'USD',
        lang: 'en',
      });
      expect(rem2En.status).toBe(429);
      expect(rem2En.body.error).toBe('Only one reminder can be sent every 24 hours');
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
      expect(rA.status).toBe(201);
      expect(rB.status).toBe(201);
      const objA = rA.body.user;
      const objB = rB.body.user;
      const tokA = rA.body.token as string;
      const tokB = rB.body.token as string;
      const otpA = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tokA}`).send({ email: `${uA}@fairshare-test.org`, userId: objA.id });
      expect(otpA.status).toBe(200);
      expect(otpA.body?.code).toBeTruthy();
      const verA = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tokA}`).send({ userId: objA.id, email: `${uA}@fairshare-test.org`, otp: otpA.body.code });
      expect(verA.status).toBe(200);
      const otpB = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tokB}`).send({ email: `${uB}@fairshare-test.org`, userId: objB.id });
      expect(otpB.status).toBe(200);
      expect(otpB.body?.code).toBeTruthy();
      const verB = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tokB}`).send({ userId: objB.id, email: `${uB}@fairshare-test.org`, otp: otpB.body.code });
      expect(verB.status).toBe(200);
      for (const [uid, tok] of [[objA.id, tokA], [objB.id, tokB]]) {
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
        expect(seedRes.status).toBe(200);
      }

      const sendFrAB = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({
        senderUsername: uA,
        targetUsername: uB,
      });
      expect(sendFrAB.status).toBe(200);
      const fReqs = await request(app).get(`/api/friends/requests?username=${uB}`).set('Authorization', `Bearer ${tokB}`);
      expect(fReqs.status).toBe(200);
      const frAbId = sendFrAB.body?.request?.id || fReqs.body.incoming[0]?.id;
      expect(frAbId).toBeTruthy();
      const accFrAB = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({
        requestId: frAbId,
        username: uB,
        action: 'ACCEPT',
      });
      expect(accFrAB.status).toBe(200);

      // 1. Substring ID non-collision: tx_sub_1 (CONFIRMED) vs tx_sub_10 (REJECTED)
      const shortId = `tx_sub_${regSuffix}_1`;
      const longId = `tx_sub_${regSuffix}_10`;
      const crShort = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-forwarded-for', '198.51.100.31').send({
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
      expect(crShort.status).toBe(200);
      const cfShort = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).set('x-forwarded-for', '198.51.100.31').send({
        responderUsername: uB,
        senderUsername: uA,
        actionType: 'CONFIRM',
        transactionId: shortId,
        amount: 25,
        currency: 'USD',
      });
      expect(cfShort.status).toBe(200);

      const crLong = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-forwarded-for', '198.51.100.31').send({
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
      expect(crLong.status).toBe(200);
      const rjLong = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).set('x-forwarded-for', '198.51.100.31').send({
        responderUsername: uB,
        senderUsername: uA,
        actionType: 'REJECT',
        transactionId: longId,
        amount: 25,
        currency: 'USD',
      });
      expect(rjLong.status).toBe(200);

      await request(app)
        .post('/api/test/backdate-pending-request')
        .set('Authorization', `Bearer ${tokA}`)
        .send({ transactionId: shortId, hoursAgo: 25, targetKind: 'CONFIRMED' });

      const strictRem = await request(app).post('/api/transactions/send-debt-reminder').set('Authorization', `Bearer ${tokA}`).send({
        transactionId: shortId,
        senderUsername: uA,
        targetUsername: uB,
        amount: 25,
        currency: 'USD',
      });
      expect(strictRem.status).toBe(200);

      // 2. edit-direct enforces 3/24h pending edit limit for pending isRequestCashflow
      const cashReqId = `tx_cash_pend_${regSuffix}`;
      const crCashReq = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-forwarded-for', '198.51.100.32').send({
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
      expect(crCashReq.status).toBe(200);

      for (let i = 1; i <= 3; i++) {
        const ed = await request(app)
          .post('/api/transactions/edit-direct')
          .set('Authorization', `Bearer ${tokA}`)
          .set('x-forwarded-for', '198.51.100.32')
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
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-forwarded-for', '198.51.100.32')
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
      const crPendEn = await request(app).post('/api/transactions/create-online').set('Authorization', `Bearer ${tokA}`).set('x-bypass-cooldown', 'true').send({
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
      expect(crPendEn.status).toBe(200);
      for (let i = 1; i <= 3; i++) {
        const ep = await request(app)
          .post('/api/transactions/edit-pending')
          .set('Authorization', `Bearer ${tokA}`)
          .send({
            transactionId: pendDebtId,
            senderUsername: uA,
            newAmount: 50 + i,
          });
        expect(ep.status).toBe(200);
      }
      const ep4En = await request(app)
        .post('/api/transactions/edit-pending')
        .set('Authorization', `Bearer ${tokA}`)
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

  describe('3. Anti-Spam & Anti-Bot Limits (40 Global / 8 Permanent Pending / 75 Direct + 10s Dup / 2000 Active / 13-min Tx Write / Mandatory botToken)', () => {
    const antiTs = Date.now();

    test('Unit helpers accurately count 40 global, 8 pending per peer, 75 direct, and 2000 active unsettled without disclosing numbers', () => {
      const now = Date.now();
      const txs: Transaction[] = [
        // 2 outgoing online requests to different peers
        {
          id: 'u_g_1',
          contactName: '@peerX',
          senderUsername: 'me',
          targetUsername: 'peerX',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 3600 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        // Mirror copy of u_g_1 should deduplicate
        {
          id: 'u_g_1_mirror',
          originalTxId: 'u_g_1',
          contactName: '@peerX',
          senderUsername: 'me',
          targetUsername: 'peerX',
          signedAmount: -10,
          category: 'General',
          date: new Date(now - 3600 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        {
          id: 'u_g_2',
          contactName: '@peerY',
          senderUsername: 'me',
          targetUsername: 'peerY',
          signedAmount: -20,
          category: 'General',
          date: new Date(now - 2 * 3600 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        // Older than 24h PENDING_APPROVAL to peerX -> still pending for peerX, not counted in 24h global
        {
          id: 'u_pend_old',
          contactName: '@peerX',
          senderUsername: 'me',
          targetUsername: 'peerX',
          signedAmount: -15,
          category: 'General',
          date: new Date(now - 30 * 3600 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        // Settlement & REJECTED excluded from pending and global new
        {
          id: 'u-settle-pend',
          debtTransactionId: 'u_g_2',
          subType: 'SETTLEMENT',
          contactName: '@peerX',
          senderUsername: 'me',
          targetUsername: 'peerX',
          signedAmount: -5,
          category: 'Loan & Repayment',
          date: new Date(now - 10 * 60 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
        {
          id: 'u_rej',
          contactName: '@peerX',
          senderUsername: 'me',
          targetUsername: 'peerX',
          signedAmount: -5,
          category: 'General',
          date: new Date(now - 15 * 60 * 1000).toISOString(),
          status: 'REJECTED',
        },
        // Direct debt & direct cashflow (inside 24h)
        {
          id: 'u_dir_1',
          contactName: '@local1',
          isDirectDebt: true,
          signedAmount: -50,
          category: 'Loan & Repayment',
          date: new Date(now - 10 * 60 * 1000).toISOString(),
        },
        {
          id: 'u_dir_2',
          contactName: 'My Wallet',
          isDirectCashflow: true,
          signedAmount: -25,
          category: 'Food',
          date: new Date(now - 5 * 60 * 1000).toISOString(),
        },
        // Request cashflow is NOT a direct tx
        {
          id: 'u_req_cf',
          contactName: '@peerZ',
          senderUsername: 'me',
          targetUsername: 'peerZ',
          isDirectCashflow: false,
          isRequestCashflow: true,
          signedAmount: -12,
          category: 'Work',
          date: new Date(now - 4 * 60 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        // Direct tx older than 24h (still unsettled -> active, not daily direct)
        {
          id: 'u_dir_old',
          contactName: '@local1',
          isDirectDebt: true,
          signedAmount: -100,
          category: 'Loan & Repayment',
          date: new Date(now - 48 * 3600 * 1000).toISOString(),
        },
        // Settled direct tx -> excluded from active unsettled
        {
          id: 'u_dir_settled',
          contactName: '@local1',
          isDirectDebt: true,
          settled: true,
          signedAmount: -10,
          category: 'Loan & Repayment',
          date: new Date(now - 2 * 60 * 1000).toISOString(),
        },
        // Confirmed settlement receipt without settled flag -> excluded from active unsettled
        {
          id: 'tx-settle-conf-receipt',
          debtTransactionId: 'u_g_2',
          subType: 'SETTLEMENT',
          contactName: '@peerY',
          senderUsername: 'me',
          targetUsername: 'peerY',
          signedAmount: -20,
          category: 'Loan & Repayment',
          date: new Date(now - 3 * 60 * 1000).toISOString(),
          status: 'CONFIRMED',
        },
        // Incoming request missing senderUsername (targeted to me) -> excluded from outgoing global & pending counts
        {
          id: 'u_inc_no_sender',
          contactName: '@peerX',
          targetUsername: 'me',
          signedAmount: 30,
          category: 'General',
          date: new Date(now - 2 * 60 * 1000).toISOString(),
          status: 'PENDING_APPROVAL',
        },
      ];

      expect(getDailyGlobalOnlineRequestCount(txs, 'me', now)).toBe(4); // u_g_1, u_g_2, u_rej, u_req_cf
      expect(getPendingRequestCountForPeer(txs, { myUsername: 'me', targetUsername: 'peerX' })).toBe(2); // u_g_1, u_pend_old
      expect(getPendingRequestCountForPeer(txs, { myUsername: 'me', targetUsername: 'peerY' })).toBe(0);
      expect(getDailyDirectTransactionCount(txs, now)).toBe(3); // u_dir_1, u_dir_2, u_dir_settled
      expect(getActiveUnsettledTransactionCount(txs)).toBe(9); // includes u_inc_no_sender, excludes mirror, u_rej, u_dir_settled, tx-settle-conf-receipt

      // Client 10s duplicate direct guard checks
      expect(
        isDuplicateDirectTransaction(
          {
            isDirectCashflow: true,
            originalAmount: 25,
            signedAmount: -25,
            contactName: 'My Wallet',
            category: 'Food',
            originalCurrency: 'USD',
            date: new Date(now - 4 * 60 * 1000).toISOString(), // within 10s of u_dir_2? Wait: u_dir_2 is now - 5 min
          },
          txs,
          now - 4 * 60 * 1000
        )
      ).toBe(false);
      expect(
        isDuplicateDirectTransaction(
          {
            isDirectCashflow: true,
            originalAmount: 25,
            signedAmount: -25,
            contactName: 'My Wallet',
            category: 'Food',
            originalCurrency: 'USD',
            date: new Date(now - 5 * 60 * 1000 + 3000).toISOString(), // 3s after u_dir_2
          },
          txs,
          now
        )
      ).toBe(true);

      const msgAr = getUnifiedLimitReachedMessage(true);
      const msgEn = getUnifiedLimitReachedMessage(false);
      const pendMsgAr = getPendingPeerLimitReachedMessage(true);
      const pendMsgEn = getPendingPeerLimitReachedMessage(false);
      for (const forbidden of ['5', '7', '8', '10', '13', '40', '75', '2000', '2,000']) {
        expect(msgAr).not.toContain(forbidden);
        expect(msgEn).not.toContain(forbidden);
        expect(pendMsgAr).not.toContain(forbidden);
        expect(pendMsgEn).not.toContain(forbidden);
      }
      expect(pendMsgAr).not.toContain('24');
      expect(pendMsgAr).not.toContain('٢٤');
      expect(pendMsgEn.toLowerCase()).not.toContain('24');
    });

    test('enforces 13/min transaction write rate limiter without exposing limit number and leaves GET routes unblocked', async () => {
      const rlSuffix = `${antiTs}_rl`;
      const uRlA = `rla_${rlSuffix}`;
      const rlPeers = [`rlb1_${rlSuffix}`, `rlb2_${rlSuffix}`, `rlb3_${rlSuffix}`];
      const regResults = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'Rate A',
          username: uRlA,
          email: `${uRlA}@fairshare-test.org`,
          password: 'Password123!',
        }),
        ...rlPeers.map((pName, idx) =>
          request(app).post('/api/auth/register-init').send({
            name: `Rate B${idx + 1}`,
            username: pName,
            email: `${pName}@fairshare-test.org`,
            password: 'Password123!',
          })
        ),
      ]);
      const objA = regResults[0].body.user;
      const tokA = regResults[0].body.token as string;
      const peerTokens = regResults.slice(1).map((r) => r.body.token as string);
      for (const [idx, resReg] of regResults.entries()) {
        expect(resReg.status).toBe(201);
        const u = resReg.body.user;
        const tok = resReg.body.token as string;
        const em = idx === 0 ? `${uRlA}@fairshare-test.org` : `${rlPeers[idx - 1]}@fairshare-test.org`;
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: u.id });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: u.id, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const seedRlA = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokA}`).send({ userId: objA.id, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedRlA.status).toBe(200);
      for (let idx = 0; idx < rlPeers.length; idx++) {
        const pName = rlPeers[idx];
        const pTok = peerTokens[idx];
        const rlFrSend = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({
          senderUsername: uRlA,
          targetUsername: pName,
        });
        expect(rlFrSend.status).toBe(200);
        expect(rlFrSend.body?.request?.id).toBeTruthy();
        const rlFrAcc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${pTok}`).send({
          requestId: rlFrSend.body.request.id,
          username: pName,
          action: 'ACCEPT',
        });
        expect(rlFrAcc.status).toBe(200);
      }

      const rlHeaders = {
        'x-device-id': `dev_txw_${rlSuffix}`,
      };

      // 13 mutation requests spread across 3 peers (<=8 pending & <=5 daily per peer) must succeed
      for (let i = 1; i <= 13; i++) {
        const targetPeer = rlPeers[Math.floor((i - 1) / 5)];
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokA}`)
          .set(rlHeaders)
          .send({
            senderUserId: objA.id,
            senderUsername: uRlA,
            senderName: objA.name,
            targetUsername: targetPeer,
            transaction: {
              id: `tx_rl_${i}_${rlSuffix}`,
              contactName: `@${targetPeer}`,
              signedAmount: -(10 + i),
              originalAmount: 10 + i,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(res.status).toBe(200);
      }

      // 14th mutation request within 60s MUST be rejected with 429 & no '13' disclosed
      const res14Ar = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set(rlHeaders)
        .send({
          senderUserId: objA.id,
          senderUsername: uRlA,
          senderName: objA.name,
          targetUsername: rlPeers[2],
          transaction: {
            id: `tx_rl_14_${rlSuffix}`,
            contactName: `@${rlPeers[2]}`,
            signedAmount: -99,
            originalAmount: 99,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res14Ar.status).toBe(429);
      expect(res14Ar.body.rateLimitExceeded).toBe(true);
      expect(res14Ar.body.error).toBe('تم تجاوز الحد المسموح من الطلبات، يرجى المحاولة بعد قليل');
      expect(res14Ar.body.error).not.toContain('13');

      const res14En = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set({ ...rlHeaders, 'x-lang': 'en' })
        .send({
          senderUserId: objA.id,
          senderUsername: uRlA,
          senderName: objA.name,
          targetUsername: rlPeers[2],
          lang: 'en',
          transaction: {
            id: `tx_rl_14_en_${rlSuffix}`,
            contactName: `@${rlPeers[2]}`,
            signedAmount: -99,
            originalAmount: 99,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res14En.status).toBe(429);
      expect(res14En.body.error).toBe('Too many requests, please try again shortly.');
      expect(res14En.body.error).not.toContain('13');

      // Read endpoints with the exact same headers remain unaffected (not 429)
      const readRes = await request(app)
        .get(`/api/notifications?username=${uRlA}`)
        .set('Authorization', `Bearer ${tokA}`)
        .set(rlHeaders);
      expect(readRes.status).toBe(200);
    });

    test('enforces max 8 permanent pending requests per peer (not reset every 24h) and unblocks immediately once one is resolved', async () => {
      const pendSuffix = `${antiTs}_pend`;
      const uPA = `pa_${pendSuffix}`;
      const uPB = `pb_${pendSuffix}`;
      const [rA, rB] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'Pending A',
          username: uPA,
          email: `${uPA}@fairshare-test.org`,
          password: 'Password123!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Pending B',
          username: uPB,
          email: `${uPB}@fairshare-test.org`,
          password: 'Password123!',
        }),
      ]);
      expect(rA.status).toBe(201);
      expect(rB.status).toBe(201);
      const objA = rA.body.user;
      const objB = rB.body.user;
      const tokA = rA.body.token as string;
      const tokB = rB.body.token as string;
      for (const [uid, em, tok] of [[objA.id, `${uPA}@fairshare-test.org`, tokA], [objB.id, `${uPB}@fairshare-test.org`, tokB]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
        const seedRes = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tok}`).send({ userId: uid, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
        expect(seedRes.status).toBe(200);
      }
      const pFr1 = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokA}`).send({ senderUserId: objA.id, senderUsername: uPA, senderName: objA.name, targetUsername: uPB });
      expect(pFr1.status).toBe(200);
      expect(pFr1.body?.request?.id).toBeTruthy();
      const pAcc1 = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokB}`).send({ requestId: pFr1.body.request.id, username: uPB, action: 'ACCEPT' });
      expect(pAcc1.status).toBe(200);

      // Day 1: send 5 pending requests (stays under 7/24h daily per-peer cap)
      for (let i = 1; i <= 5; i++) {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokA}`)
          .set('x-forwarded-for', '198.51.100.30')
          .send({
            senderUserId: objA.id,
            senderUsername: uPA,
            senderName: objA.name,
            targetUsername: uPB,
            transaction: {
              id: `tx_p8_${i}_${pendSuffix}`,
              contactName: `@${uPB}`,
              signedAmount: -(10 + i),
              originalAmount: 10 + i,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(res.status).toBe(200);
        const shift = await request(app).post('/api/test/backdate-pending-request').send({ transactionId: `tx_p8_${i}_${pendSuffix}`, hoursAgo: 25 });
        expect(shift.status).toBe(200);
      }

      // Day 2 (>24h later): send 3 more pending requests -> total 8 permanent pending requests succeed
      for (let i = 6; i <= 8; i++) {
        const res = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokA}`)
          .set('x-forwarded-for', '198.51.100.30')
          .send({
            senderUserId: objA.id,
            senderUsername: uPA,
            senderName: objA.name,
            targetUsername: uPB,
            transaction: {
              id: `tx_p8_${i}_${pendSuffix}`,
              contactName: `@${uPB}`,
              signedAmount: -(10 + i),
              originalAmount: 10 + i,
              originalCurrency: 'USD',
              category: 'General',
              flowType: 'YOU_PAID_THEM',
              isDirectCashflow: false,
              date: new Date().toISOString(),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(res.status).toBe(200);
      }

      // 9th pending request to same peer MUST fail with dedicated non-24h pending message without disclosing '8'
      const res9 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-forwarded-for', '198.51.100.30')
        .send({
          senderUserId: objA.id,
          senderUsername: uPA,
          senderName: objA.name,
          targetUsername: uPB,
          transaction: {
            id: `tx_p8_9_${pendSuffix}`,
            contactName: `@${uPB}`,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res9.status).toBe(429);
      expect(res9.body.pendingLimitReached).toBe(true);
      expect(res9.body.error).toBe(getPendingPeerLimitReachedMessage(true));
      expect(res9.body.error).not.toContain('٢٤');
      expect(res9.body.error).not.toContain('8');

      // Even after advancing requests 6..8 past 24h, permanent pending count is STILL 8 -> 9th still fails (EN check too)
      for (let i = 6; i <= 8; i++) {
        await request(app).post('/api/test/backdate-pending-request').send({ transactionId: `tx_p8_${i}_${pendSuffix}`, hoursAgo: 25 });
      }
      const res9En = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-forwarded-for', '198.51.100.30')
        .send({
          senderUserId: objA.id,
          senderUsername: uPA,
          senderName: objA.name,
          targetUsername: uPB,
          lang: 'en',
          transaction: {
            id: `tx_p8_9_en_${pendSuffix}`,
            contactName: `@${uPB}`,
            signedAmount: -25,
            originalAmount: 25,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res9En.status).toBe(429);
      expect(res9En.body.pendingLimitReached).toBe(true);
      expect(res9En.body.error).toBe(getPendingPeerLimitReachedMessage(false));
      expect(res9En.body.error).not.toContain('24');
      expect(res9En.body.error).not.toContain('8');

      // Confirm 1st pending request -> pending count becomes 7 -> next request succeeds
      const cf = await request(app).post('/api/transactions/respond-online').set('Authorization', `Bearer ${tokB}`).send({
        responderUsername: uPB,
        senderUsername: uPA,
        actionType: 'CONFIRM',
        transactionId: `tx_p8_1_${pendSuffix}`,
        amount: 11,
        currency: 'USD',
      });
      expect(cf.status).toBe(200);

      const resAfterConfirm = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokA}`)
        .set('x-forwarded-for', '198.51.100.30')
        .send({
          senderUserId: objA.id,
          senderUsername: uPA,
          senderName: objA.name,
          targetUsername: uPB,
          transaction: {
            id: `tx_p8_after_${pendSuffix}`,
            contactName: `@${uPB}`,
            signedAmount: -30,
            originalAmount: 30,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(resAfterConfirm.status).toBe(200);
    });

    test('QuickInputModal enforces 8 permanent pending requests (allows 7 >24h old, blocks 8th with non-24h message) and translateServerMessage maps AR/EN cleanly', () => {
      const msgAr = getPendingPeerLimitReachedMessage(true);
      const msgEn = getPendingPeerLimitReachedMessage(false);
      expect(MAX_PENDING_REQUESTS_PER_PEER).toBe(8);
      expect(translateServerMessage(msgAr, 'en')).toBe(msgEn);
      expect(translateServerMessage(msgEn, 'ar')).toBe(msgAr);

      const now = Date.now();
      const oldPendingTxs: Transaction[] = Array.from({ length: 7 }, (_, idx) => ({
        id: `tx_ui_pend_${idx}`,
        contactName: '@friend_peer',
        senderUsername: 'me_user',
        targetUsername: 'friend_peer',
        signedAmount: -(10 + idx),
        originalAmount: 10 + idx,
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        date: new Date(now - (48 + idx) * 3600 * 1000).toISOString(),
      }));

      // 7 pending (>24h old) -> MUST NOT trigger pending peer limit in QuickInputModal
      const html7 = renderToStaticMarkup(
        React.createElement(QuickInputModal, {
          isOpen: true,
          onClose: () => {},
          contacts: [],
          transactions: oldPendingTxs,
          onAddTransaction: () => true,
          currencyCode: 'USD',
          lang: 'ar',
          initialContactName: '@friend_peer',
          initialIsFriend: true,
          activeSyncMode: 'ONLINE',
          currentUsername: 'me_user',
        })
      );
      expect(html7).not.toContain(msgAr);
      expect(html7).not.toContain(getUnifiedLimitReachedMessage(true));

      // 8 pending (>24h old) -> MUST block with dedicated non-24h message in AR and EN
      const eightPendingTxs: Transaction[] = [
        ...oldPendingTxs,
        {
          id: 'tx_ui_pend_7',
          contactName: '@friend_peer',
          senderUsername: 'me_user',
          targetUsername: 'friend_peer',
          signedAmount: -25,
          originalAmount: 25,
          originalCurrency: 'USD',
          category: 'Loan & Repayment',
          flowType: 'YOU_PAID_THEM',
          mode: 'ONLINE',
          status: 'PENDING_APPROVAL',
          date: new Date(now - 72 * 3600 * 1000).toISOString(),
        },
      ];

      const html8Ar = renderToStaticMarkup(
        React.createElement(QuickInputModal, {
          isOpen: true,
          onClose: () => {},
          contacts: [],
          transactions: eightPendingTxs,
          onAddTransaction: () => true,
          currencyCode: 'USD',
          lang: 'ar',
          initialContactName: '@friend_peer',
          initialIsFriend: true,
          activeSyncMode: 'ONLINE',
          currentUsername: 'me_user',
        })
      );
      expect(html8Ar).toContain(msgAr);
      expect(html8Ar).not.toContain(getUnifiedLimitReachedMessage(true));
      expect(html8Ar).toMatch(/disabled=""|disabled(?=[ >])/);

      const html8En = renderToStaticMarkup(
        React.createElement(QuickInputModal, {
          isOpen: true,
          onClose: () => {},
          contacts: [],
          transactions: eightPendingTxs,
          onAddTransaction: () => true,
          currencyCode: 'USD',
          lang: 'en',
          initialContactName: '@friend_peer',
          initialIsFriend: true,
          activeSyncMode: 'ONLINE',
          currentUsername: 'me_user',
        })
      );
      expect(html8En).toContain(msgEn);
      expect(html8En).not.toContain(getUnifiedLimitReachedMessage(false));
      expect(html8En).toMatch(/disabled=""|disabled(?=[ >])/);
    });

    test('enforces max 40 global online requests per 24h across all peers without exposing 40', async () => {
      const globSuffix = `${antiTs}_glob`;
      const uGS = `gs_${globSuffix}`;
      const rGS = await request(app).post('/api/auth/register-init').send({
        name: 'Global Sender',
        username: uGS,
        email: `${uGS}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect(rGS.status).toBe(201);
      const objGS = rGS.body.user;
      const tokGS = rGS.body.token as string;
      const otpGS = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tokGS}`).send({ email: `${uGS}@fairshare-test.org`, userId: objGS.id });
      expect(otpGS.status).toBe(200);
      expect(otpGS.body?.code).toBeTruthy();
      const verGS = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tokGS}`).send({ userId: objGS.id, email: `${uGS}@fairshare-test.org`, otp: otpGS.body.code });
      expect(verGS.status).toBe(200);
      const seedGS = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokGS}`).send({ userId: objGS.id, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedGS.status).toBe(200);

      // Register 9 peers (peers 0..7 get 5 requests each = 40 total; peer 8 is blocked on 41st)
      const peerNames = Array.from({ length: 9 }, (_, i) => `gp${i}_${globSuffix}`);
      const regPeers = await Promise.all(
        peerNames.map((pName) =>
          request(app).post('/api/auth/register-init').send({
            name: `Global Peer ${pName}`,
            username: pName,
            email: `${pName}@fairshare-test.org`,
            password: 'Password123!',
          })
        )
      );
      await Promise.all(
        peerNames.map(async (pName, idx) => {
          expect(regPeers[idx].status).toBe(201);
          const pUid = regPeers[idx].body.user.id;
          const pTok = regPeers[idx].body.token as string;
          const otpP = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${pTok}`).send({ email: `${pName}@fairshare-test.org`, userId: pUid });
          expect(otpP.status).toBe(200);
          expect(otpP.body?.code).toBeTruthy();
          const verP = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${pTok}`).send({ userId: pUid, email: `${pName}@fairshare-test.org`, otp: otpP.body.code });
          expect(verP.status).toBe(200);
          const fr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${pTok}`).send({
            senderUsername: pName,
            targetUsername: uGS,
          });
          expect(fr.status).toBe(200);
          expect(fr.body?.request?.id).toBeTruthy();
          const accFr = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokGS}`).send({
            requestId: fr.body.request.id,
            username: uGS,
            action: 'ACCEPT',
          });
          expect(accFr.status).toBe(200);
        })
      );

      for (let pIdx = 0; pIdx < 8; pIdx++) {
        for (let k = 1; k <= 5; k++) {
          txWriteRateLimitStore.clear();
          const res = await request(app)
            .post('/api/transactions/create-online')
            .set('Authorization', `Bearer ${tokGS}`)
            .set('x-forwarded-for', `198.51.101.${pIdx + 1}`)
            .send({
              senderUserId: objGS.id,
              senderUsername: uGS,
              senderName: objGS.name,
              targetUsername: peerNames[pIdx],
              transaction: {
                id: `tx_gl_${pIdx}_${k}_${globSuffix}`,
                contactName: `@${peerNames[pIdx]}`,
                signedAmount: -(10 + k),
                originalAmount: 10 + k,
                originalCurrency: 'USD',
                category: 'General',
                flowType: 'YOU_PAID_THEM',
                isDirectCashflow: false,
                date: new Date().toISOString(),
                mode: 'ONLINE',
                status: 'PENDING_APPROVAL',
              },
            });
          expect(res.status).toBe(200);
        }
      }

      // 41st request to a brand-new 9th peer MUST be rejected with 429 globalQuotaExceeded (and no '40' in error)
      const res41 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokGS}`)
        .set('x-forwarded-for', '198.51.101.99')
        .send({
          senderUserId: objGS.id,
          senderUsername: uGS,
          senderName: objGS.name,
          targetUsername: peerNames[8],
          lang: 'en',
          transaction: {
            id: `tx_gl_41_${globSuffix}`,
            contactName: `@${peerNames[8]}`,
            signedAmount: -20,
            originalAmount: 20,
            originalCurrency: 'USD',
            category: 'General',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(res41.status).toBe(429);
      expect(res41.body.globalQuotaExceeded).toBe(true);
      expect(res41.body.error).toBe('Maximum limit reached. Please try again after 24 hours.');
      expect(res41.body.error).not.toContain('40');
    });

    test('enforces 10s duplicate direct guard & 75/24h direct cap across /api/sync/backup and /api/transactions/create-online', async () => {
      const dirSuffix = `${antiTs}_dir`;
      const uDir = `udir_${dirSuffix}`;
      const rDir = await request(app).post('/api/auth/register-init').send({
        name: 'Direct User',
        username: uDir,
        email: `${uDir}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect(rDir.status).toBe(201);
      const objDir = rDir.body.user;
      const tokDir = rDir.body.token as string;
      const uDirPeer = `udirp_${dirSuffix}`;
      const rDirPeer = await request(app).post('/api/auth/register-init').send({
        name: 'Dir Peer User',
        username: uDirPeer,
        email: `${uDirPeer}@fairshare-test.org`,
        password: 'Password123!',
      });
      expect(rDirPeer.status).toBe(201);
      const tokDirPeer = rDirPeer.body.token as string;
      for (const [uid, em, tok] of [[objDir.id, `${uDir}@fairshare-test.org`, tokDir], [rDirPeer.body.user.id, `${uDirPeer}@fairshare-test.org`, tokDirPeer]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const seedDir = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokDir}`).send({ userId: objDir.id, walletCash: 50000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedDir.status).toBe(200);
      const dirFrSend = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokDir}`).send({
        senderUsername: uDir,
        targetUsername: uDirPeer,
      });
      expect(dirFrSend.status).toBe(200);
      expect(dirFrSend.body?.request?.id).toBeTruthy();
      const dirFrAcc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokDirPeer}`).send({
        requestId: dirFrSend.body.request.id,
        username: uDirPeer,
        action: 'ACCEPT',
      });
      expect(dirFrAcc.status).toBe(200);

      const baseDirectTx = {
        id: `tx_d_seed_0_${dirSuffix}`,
        contactName: 'My Wallet',
        isDirectCashflow: true,
        signedAmount: -15,
        originalAmount: 15,
        originalCurrency: 'USD',
        category: 'Food',
        flowType: 'EXPENSE',
        date: new Date().toISOString(),
        status: 'CONFIRMED',
      };

      const seed1 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDir}`)
        .send({
          userId: objDir.id,
          accountId: objDir.id,
          transactions: [baseDirectTx],
          contacts: [],
        });
      expect(seed1.status).toBe(200);

      // Immediate duplicate direct transaction with different id within 10s MUST be blocked
      const dupRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDir}`)
        .send({
          userId: objDir.id,
          accountId: objDir.id,
          transactions: [
            baseDirectTx,
            {
              ...baseDirectTx,
              id: `tx_d_dup_${dirSuffix}`,
              date: new Date().toISOString(),
            },
          ],
          contacts: [],
        });
      expect(dupRes.status).toBe(429);
      expect(dupRes.body.duplicateBlocked).toBe(true);
      expect(dupRes.body.error).toBe('تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.');
      expect(dupRes.body.error).not.toContain('10');

      // Seed up to 75 distinct direct transactions via /api/sync/backup (1 + 74 = 75)
      const all75 = [baseDirectTx];
      for (let i = 1; i <= 74; i++) {
        all75.push({
          id: `tx_d_batch_${i}_${dirSuffix}`,
          contactName: `LocalContact_${i}`,
          isDirectCashflow: true,
          signedAmount: -(20 + i),
          originalAmount: 20 + i,
          originalCurrency: 'USD',
          category: 'Transport',
          flowType: 'EXPENSE',
          date: new Date(Date.now() - i * 1000).toISOString(),
          status: 'CONFIRMED',
        });
      }
      const batch75Res = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDir}`)
        .send({
          userId: objDir.id,
          accountId: objDir.id,
          transactions: all75,
          contacts: [],
        });
      expect(batch75Res.status).toBe(200);

      // Direct transaction #76 via /api/sync/backup MUST be rejected (429) without revealing '75'
      const batch76Res = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDir}`)
        .send({
          userId: objDir.id,
          accountId: objDir.id,
          transactions: [
            ...all75,
            {
              id: `tx_d_76_backup_${dirSuffix}`,
              contactName: 'LocalContact_76',
              isDirectCashflow: true,
              signedAmount: -500,
              originalAmount: 500,
              originalCurrency: 'USD',
              category: 'Bills',
              flowType: 'EXPENSE',
              date: new Date().toISOString(),
              status: 'CONFIRMED',
            },
          ],
          contacts: [],
        });
      expect(batch76Res.status).toBe(429);
      expect(batch76Res.body.quotaExceeded).toBe(true);
      expect(batch76Res.body.error).not.toContain('75');

      // Direct local transactions are disallowed on the online bilateral route (400),
      // and 76th direct transaction via /api/sync/backup-merge MUST also be rejected (429) without revealing '75'
      const onlineDir76 = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokDir}`)
        .send({
          senderUserId: objDir.id,
          senderUsername: uDir,
          senderName: objDir.name,
          targetUsername: uDirPeer,
          lang: 'en',
          transaction: {
            id: `tx_d_76_online_${dirSuffix}`,
            contactName: uDirPeer,
            isDirectDebt: true,
            signedAmount: -250,
            originalAmount: 250,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'CONFIRMED',
          },
        });
      expect(onlineDir76.status).toBe(400);

      const mergeDir76 = await request(app)
        .post('/api/sync/backup-merge')
        .set('Authorization', `Bearer ${tokDir}`)
        .set('x-lang', 'en')
        .send({
          userId: objDir.id,
          accountId: objDir.id,
          lang: 'en',
          transactions: [
            {
              id: `tx_d_76_merge_${dirSuffix}`,
              contactName: 'LocalContact_76',
              isDirectCashflow: true,
              signedAmount: -250,
              originalAmount: 250,
              originalCurrency: 'USD',
              category: 'Bills',
              flowType: 'EXPENSE',
              date: new Date().toISOString(),
              status: 'CONFIRMED',
            },
          ],
          contacts: [],
        });
      expect(mergeDir76.status).toBe(429);
      expect(mergeDir76.body.quotaExceeded).toBe(true);
      expect(mergeDir76.body.error).toBe('Maximum limit reached. Please try again after 24 hours.');
      expect(mergeDir76.body.error).not.toContain('75');
    });

    test('enforces 2,000 active unsettled transactions cap without disclosing 2000', async () => {
      const capSuffix = `${antiTs}_cap`;
      const uCap = `ucap_${capSuffix}`;
      const uCapPeer = `ucapp_${capSuffix}`;
      const [rCap, rCapPeer] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'Cap User',
          username: uCap,
          email: `${uCap}@fairshare-test.org`,
          password: 'Password123!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'Cap Peer',
          username: uCapPeer,
          email: `${uCapPeer}@fairshare-test.org`,
          password: 'Password123!',
        }),
      ]);
      expect(rCap.status).toBe(201);
      expect(rCapPeer.status).toBe(201);
      const objCap = rCap.body.user;
      const objCapPeer = rCapPeer.body.user;
      const tokCap = rCap.body.token as string;
      const tokCapPeer = rCapPeer.body.token as string;
      for (const [uid, em, tok] of [[objCap.id, `${uCap}@fairshare-test.org`, tokCap], [objCapPeer.id, `${uCapPeer}@fairshare-test.org`, tokCapPeer]]) {
        const otpRes = await request(app).post('/api/auth/send-verification-otp').set('Authorization', `Bearer ${tok}`).send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        expect(otpRes.body?.code).toBeTruthy();
        const verRes = await request(app).post('/api/auth/confirm-verify-email-otp').set('Authorization', `Bearer ${tok}`).send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);
      }
      const seedCap = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokCap}`).send({ userId: objCap.id, walletCash: 500000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedCap.status).toBe(200);
      const capFr = await request(app).post('/api/friends/send-request').set('Authorization', `Bearer ${tokCap}`).send({ senderUserId: objCap.id, senderUsername: uCap, senderName: objCap.name, targetUsername: uCapPeer });
      expect(capFr.status).toBe(200);
      expect(capFr.body?.request?.id).toBeTruthy();
      const capAcc = await request(app).post('/api/friends/respond').set('Authorization', `Bearer ${tokCapPeer}`).send({ requestId: capFr.body.request.id, username: uCapPeer, action: 'ACCEPT' });
      expect(capAcc.status).toBe(200);

      // Seed 2,000 unsettled direct debts in a single backup payload (aged > 24h so 75/24h quota is not triggered)
      const oldDate = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
      const txs2000 = Array.from({ length: 2000 }, (_, i) => ({
        id: `tx_cap_${i}_${capSuffix}`,
        contactName: `CapContact_${i}`,
        isDirectDebt: true,
        signedAmount: -(10 + (i % 50)),
        originalAmount: 10 + (i % 50),
        originalCurrency: 'USD',
        category: 'Loan & Repayment',
        flowType: 'YOU_PAID_THEM',
        date: oldDate,
        status: 'CONFIRMED',
        settled: false,
      }));

      const seed2000 = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokCap}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          userId: objCap.id,
          accountId: objCap.id,
          transactions: txs2000,
          contacts: [],
        });
      expect(seed2000.status).toBe(200);

      // Adding transaction #2001 via /api/transactions/create-online MUST fail with 429 activeLimitReached
      const overCapOnline = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokCap}`)
        .send({
          senderUserId: objCap.id,
          senderUsername: uCap,
          senderName: objCap.name,
          targetUsername: uCapPeer,
          transaction: {
            id: `tx_cap_2001_${capSuffix}`,
            contactName: `@${uCapPeer}`,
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
      expect(overCapOnline.status).toBe(429);
      expect(overCapOnline.body.activeLimitReached).toBe(true);
      expect(overCapOnline.body.error).toBe('تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.');
      expect(overCapOnline.body.error).not.toContain('2000');
      expect(overCapOnline.body.error).not.toContain('2,000');

      // Adding direct transaction #2001 via /api/sync/backup MUST also fail with 429 activeLimitReached
      const overCapBackup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokCap}`)
        .send({
          userId: objCap.id,
          accountId: objCap.id,
          transactions: [
            ...txs2000,
            {
              id: `tx_cap_2001_dir_${capSuffix}`,
              contactName: 'CapContact_2001',
              isDirectDebt: true,
              signedAmount: -75,
              originalAmount: 75,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              flowType: 'YOU_PAID_THEM',
              date: new Date().toISOString(),
              status: 'CONFIRMED',
              settled: false,
            },
          ],
          contacts: [],
        });
      expect(overCapBackup.status).toBe(429);
      expect(overCapBackup.body.activeLimitReached).toBe(true);
      expect(overCapBackup.body.error).not.toContain('2000');
    }, 45000);

    test('enforces mandatory single-use AntiBotChallenge botToken on /api/auth/register-init even with spoofed Chrome User-Agent', async () => {
      const botSuffix = `${String(antiTs).slice(-6)}b`;
      const chromeUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
      const strippedHeaders = {
        'user-agent': chromeUA,
      };
      const origNodeEnv = process.env.NODE_ENV;
      const origSessionSecret = process.env.SESSION_SECRET;
      process.env.SESSION_SECRET = 'prod_bot_token_test_secret_32_chars_min_2026';
      process.env.NODE_ENV = 'production';
      try {
        // 1. Missing botToken + Chrome User-Agent -> MUST be rejected (403 isBot: true)
        const uNoTok = `bn_${botSuffix}_1`;
        const missingRes = await request(app)
          .post('/api/auth/register-init')
          .set(strippedHeaders)
          .send({
            name: 'Spoofed Chrome Bot',
            username: uNoTok,
            email: `${uNoTok}@gmail.com`,
            password: 'Password123!',
          });
        expect(missingRes.status).toBe(403);
        expect(missingRes.body.isBot).toBe(true);

        // 2. Fetch real AntiBotChallenge, wait >=650ms (human timing check), verify challenge -> obtain single-use token
        const chRes = await request(app).get('/api/auth/bot-challenge').set(strippedHeaders);
        expect(chRes.status).toBe(200);
        const { challengeId, prompt } = chRes.body;
        const storedRec = botChallenges.get(challengeId);
        const answer = storedRec
          ? storedRec.answer
          : String(prompt || '')
              .split('+')
              .map((n: string) => Number(n.trim()))
              .reduce((a, b) => a + b, 0);

        await new Promise((r) => setTimeout(r, 650));

        const verRes = await request(app)
          .post('/api/auth/verify-bot-challenge')
          .set(strippedHeaders)
          .send({
            challengeId,
            answer,
            telemetry: { isTrusted: true, isHeadless: false, elapsedMs: 650 },
          });
        expect(verRes.status).toBe(200);
        expect(verRes.body.token).toBeTruthy();
        const singleUseToken = verRes.body.token;

        // 3. Register WITH valid single-use botToken -> MUST succeed
        const uWithTok = `ht_${botSuffix}_2`;
        const validReg = await request(app)
          .post('/api/auth/register-init')
          .set(strippedHeaders)
          .send({
            name: 'Verified Human',
            username: uWithTok,
            email: `${uWithTok}@gmail.com`,
            password: 'Password123!',
            botToken: singleUseToken,
          });
        expect([200, 201]).toContain(validReg.status);
        expect(validReg.body.success).toBe(true);

        // 4. Reusing the same single-use botToken -> MUST be rejected (403 isBot: true)
        const uReplay = `br_${botSuffix}_3`;
        const replayReg = await request(app)
          .post('/api/auth/register-init')
          .set(strippedHeaders)
          .send({
            name: 'Replay Bot',
            username: uReplay,
            email: `${uReplay}@gmail.com`,
            password: 'Password123!',
            botToken: singleUseToken,
          });
        expect(replayReg.status).toBe(403);
        expect(replayReg.body.isBot).toBe(true);
      } finally {
        process.env.NODE_ENV = origNodeEnv;
        if (origSessionSecret === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = origSessionSecret;
      }
    });

    test('deduplicates stale unsettled copies when settled or rejected copies share canonical keys', () => {
      const mixed: Partial<Transaction>[] = [
        { id: 'tx_stale_1', status: 'PENDING_APPROVAL', settled: false },
        { id: 'tx_mirror_1', originalTxId: 'tx_stale_1', status: 'CONFIRMED', settled: true },
        { id: 'tx_stale_2', status: 'PENDING_APPROVAL', settled: false },
        { id: 'tx_mirror_2', originalTxId: 'tx_stale_2', status: 'REJECTED', settled: false },
        { id: 'tx_active_only', status: 'CONFIRMED', settled: false },
      ];
      expect(getActiveUnsettledTransactionCount(mixed)).toBe(1);
    });

    test('/api/sync/backup allows recreating a direct tx immediately after deleting the prior direct tx via deletedTransactionIds', async () => {
      const delSuffix = `${String(antiTs).slice(-6)}d`;
      const uDel = `udel_${delSuffix}`;
      const regDel = await request(app).post('/api/auth/register-init').send({
        name: 'Delete Recreate User',
        username: uDel,
        email: `${uDel}@gmail.com`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(regDel.status);
      const userObj = regDel.body.user;
      const tokDel = regDel.body.token as string;
      const seedDel = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokDel}`).send({ userId: userObj.id, walletCash: 5000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedDel.status).toBe(200);
      const nowIso = new Date().toISOString();

      const txFirst = {
        id: `tx_del_1_${delSuffix}`,
        contactName: 'Corner Store',
        isDirectCashflow: true,
        signedAmount: -15,
        originalAmount: 15,
        originalCurrency: 'USD',
        category: 'Food',
        flowType: 'EXPENSE',
        date: nowIso,
        status: 'CONFIRMED',
      };

      const seedFirst = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDel}`)
        .send({
          userId: userObj.id,
          accountId: userObj.id,
          transactions: [txFirst],
          contacts: [],
        });
      expect(seedFirst.status).toBe(200);

      // Recreate identical direct tx within 10s while deleting txFirst in deletedTransactionIds -> MUST succeed (200)
      const txRecreated = {
        ...txFirst,
        id: `tx_del_2_${delSuffix}`,
        date: new Date().toISOString(),
      };
      const recreateRes = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokDel}`)
        .send({
          userId: userObj.id,
          accountId: userObj.id,
          transactions: [txRecreated],
          deletedTransactionIds: [txFirst.id],
          contacts: [],
        });
      expect(recreateRes.status).toBe(200);
      expect(recreateRes.body.success).toBe(true);
    });

    test('/api/sync/backup-merge enforces 10s duplicate guard and 75/24h direct cap without polluting stored ledger on 429', async () => {
      const mSuffix = `${String(antiTs).slice(-6)}m`;
      const uMerge = `umrg_${mSuffix}`;
      const regMerge = await request(app).post('/api/auth/register-init').send({
        name: 'Merge Limit User',
        username: uMerge,
        email: `${uMerge}@gmail.com`,
        password: 'Password123!',
      });
      expect([200, 201]).toContain(regMerge.status);
      const userObj = regMerge.body.user;
      const tokMerge = regMerge.body.token as string;
      const seedMerge = await request(app).post('/api/test/seed-wallet-cash').set('Authorization', `Bearer ${tokMerge}`).send({ userId: userObj.id, walletCash: 5000, currency: 'USD', walletCurrency: 'USD', mode: 'ONLINE' });
      expect(seedMerge.status).toBe(200);
      const nowIso = new Date().toISOString();

      const txMergeBase = {
        id: `tx_mrg_1_${mSuffix}`,
        contactName: 'Bakery',
        isDirectCashflow: true,
        signedAmount: -22,
        originalAmount: 22,
        originalCurrency: 'USD',
        category: 'Food',
        flowType: 'EXPENSE',
        date: nowIso,
        status: 'CONFIRMED',
      };

      const firstMerge = await request(app)
        .post('/api/sync/backup-merge')
        .set('Authorization', `Bearer ${tokMerge}`)
        .send({
          userId: userObj.id,
          accountId: userObj.id,
          transactions: [txMergeBase],
          contacts: [],
        });
      expect(firstMerge.status).toBe(200);

      // Duplicate direct tx via backup-merge within 10s -> MUST be rejected (429 duplicateBlocked) and NOT persisted
      const dupMergeRes = await request(app)
        .post('/api/sync/backup-merge')
        .set('Authorization', `Bearer ${tokMerge}`)
        .send({
          userId: userObj.id,
          accountId: userObj.id,
          transactions: [
            {
              ...txMergeBase,
              id: `tx_mrg_dup_${mSuffix}`,
              date: new Date().toISOString(),
            },
          ],
          contacts: [],
        });
      expect(dupMergeRes.status).toBe(429);
      expect(dupMergeRes.body.duplicateBlocked).toBe(true);

      const restoreAfterReject = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokMerge}`)
        .send({ userId: userObj.id, mode: 'ONLINE' });
      expect(restoreAfterReject.status).toBe(200);
      expect(restoreAfterReject.body.transactions.some((t: any) => t.id === `tx_mrg_dup_${mSuffix}`)).toBe(false);
    });
  });
});
