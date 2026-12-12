import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app, txWriteRateLimitStore, globalRateLimitStore } from '../api/index.ts';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { ContactCardList } from '../src/components/ContactCardList';
import { DebtExtensionModal } from '../src/components/DebtExtensionModal';
import {
  reconcilePendingAmountModification,
  mergeClientExtensionHistories,
} from '../src/utils/debtMatching';
import { Contact, Transaction } from '../src/types';

describe('All Transaction Types Matrix for the 3 Core Fixes (Dedup, Request-Only Settlement, Deadline Lengthen/Shorten)', () => {
  const ts = Date.now();
  const userA = `mx3_a_${ts}`;
  const userB = `mx3_b_${ts}`;
  let userAId = '';
  let userBId = '';
  let tokenA = '';
  let tokenB = '';

  const clearRateLimits = () => {
    txWriteRateLimitStore.clear();
    globalRateLimitStore.clear();
  };

  beforeAll(async () => {
    clearRateLimits();
    const [regA, regB] = await Promise.all([
      request(app)
        .post('/api/auth/register-init')
        .set('x-test-bypass-bot', 'true')
        .send({
          name: 'Matrix User A',
          username: userA,
          email: `${userA}@fairshare-test.org`,
          password: 'Password123!',
        }),
      request(app)
        .post('/api/auth/register-init')
        .set('x-test-bypass-bot', 'true')
        .send({
          name: 'Matrix User B',
          username: userB,
          email: `${userB}@fairshare-test.org`,
          password: 'Password123!',
        }),
    ]);
    expect([200, 201]).toContain(regA.status);
    expect([200, 201]).toContain(regB.status);
    userAId = regA.body.user?.id || `usr_${userA}`;
    userBId = regB.body.user?.id || `usr_${userB}`;
    tokenA = regA.body.token as string;
    tokenB = regB.body.token as string;

    for (const [uid, em, tok] of [
      [userAId, `${userA}@fairshare-test.org`, tokenA],
      [userBId, `${userB}@fairshare-test.org`, tokenB],
    ]) {
      const otpRes = await request(app)
        .post('/api/auth/send-verification-otp')
        .set('Authorization', `Bearer ${tok}`)
        .send({ email: em, userId: uid });
      expect(otpRes.status).toBe(200);
      const verRes = await request(app)
        .post('/api/auth/confirm-verify-email-otp')
        .set('Authorization', `Bearer ${tok}`)
        .send({ userId: uid, email: em, otp: otpRes.body?.code });
      expect(verRes.status).toBe(200);

      const seedRes = await request(app)
        .post('/api/test/seed-wallet-cash')
        .set('Authorization', `Bearer ${tok}`)
        .send({
          userId: uid,
          walletCash: 5000,
          currency: 'USD',
          walletCurrency: 'USD',
          mode: 'ONLINE',
        });
      expect(seedRes.status).toBe(200);
    }

    const frRes = await request(app)
      .post('/api/friends/send-request')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        senderUserId: userAId,
        senderUsername: userA,
        senderName: 'Matrix User A',
        targetUsername: userB,
      });
    expect(frRes.status).toBe(200);
    const reqList = await request(app)
      .get(`/api/friends/requests?username=${userB}`)
      .set('Authorization', `Bearer ${tokenB}`);
    const frId = frRes.body?.request?.id || reqList.body?.incoming?.[0]?.id;
    const accRes = await request(app)
      .post('/api/friends/respond')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ requestId: frId, username: userB, action: 'ACCEPT' });
    expect(accRes.status).toBe(200);
  });

  beforeEach(() => {
    clearRateLimits();
  });

  describe('Fix 1: Zero Duplication in Modification & Extension Logs Across ALL Transaction Types', () => {
    test('Direct Cashflow INCOME & Direct Debts (YOU_PAID_THEM & THEY_GAVE_YOU) never duplicate amountModificationHistory or extensionHistory', async () => {
      const dirIncId = `tx_mx_dir_inc_${ts}`;
      const dirDebtCredId = `tx_mx_dir_dcred_${ts}`;
      const dirDebtDebId = `tx_mx_dir_ddeb_${ts}`;
      const localPeer: Contact = {
        id: `c-online-local-mx1-${ts}`,
        name: 'Local Peer MX1',
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
        netBalanceUSD: -100,
        totalGivenUSD: 200,
        totalPaidUSD: 100,
      };
      const dueFuture = new Date(Date.now() + 10 * 86400000).toISOString();

      const seedBkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          userId: userAId,
          accountId: userAId,
          mode: 'ONLINE',
          contacts: [localPeer],
          transactions: [
            {
              id: dirIncId,
              contactName: 'Freelance Client',
              signedAmount: 200,
              originalAmount: 200,
              originalCurrency: 'USD',
              category: 'Salary',
              reasons: ['Salary'],
              note: 'Design work ',
              date: new Date().toISOString(),
              flowType: 'INCOME',
              isDirectCashflow: true,
              mode: 'ONLINE',
              status: 'CONFIRMED',
              settled: true,
            },
            {
              id: dirDebtCredId,
              contactId: localPeer.id,
              contactName: localPeer.name,
              signedAmount: -200,
              originalAmount: 200,
              remainingAmount: 200,
              originalCurrency: 'USD',
              category: 'Loan',
              reasons: ['Loan'],
              note: 'Direct loan lent ',
              date: new Date().toISOString(),
              dueDate: dueFuture,
              flowType: 'YOU_PAID_THEM',
              isDirectDebt: true,
              isDirectCashflow: false,
              mode: 'ONLINE',
              status: 'CONFIRMED',
              settled: false,
            },
            {
              id: dirDebtDebId,
              contactId: localPeer.id,
              contactName: localPeer.name,
              signedAmount: 100,
              originalAmount: 100,
              remainingAmount: 100,
              originalCurrency: 'USD',
              category: 'Loan',
              reasons: ['Loan'],
              note: 'Direct loan owed ',
              date: new Date().toISOString(),
              dueDate: dueFuture,
              flowType: 'THEY_GAVE_YOU',
              isDirectDebt: true,
              isDirectCashflow: false,
              mode: 'ONLINE',
              status: 'CONFIRMED',
              settled: false,
            },
          ],
        });
      expect(seedBkp.status).toBe(200);

      // 1A. Edit Direct INCOME
      clearRateLimits();
      const edInc = await request(app)
        .post('/api/transactions/edit-direct')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          userId: userAId,
          username: userA,
          transactionId: dirIncId,
          modId: `mod_inc_${ts}`,
          updates: {
            originalAmount: 260,
            signedAmount: 260,
            originalCurrency: 'USD',
            note: 'Design work final ',
            reasons: ['Salary'],
          },
        });
      expect(edInc.status).toBe(200);
      expect(edInc.body.transaction?.amountModificationHistory?.length).toBe(1);

      // 1B. Edit Direct Debt YOU_PAID_THEM via modify-debt Case A
      clearRateLimits();
      const edCred = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          transactionId: dirDebtCredId,
          actorUsername: userA,
          actionType: 'PROPOSE_OR_APPLY',
          modId: `mod_dcred_${ts}`,
          newAmount: 250,
          currency: 'USD',
          newNote: 'Direct loan lent updated ',
        });
      expect(edCred.status).toBe(200);
      expect(edCred.body.appliedImmediately).toBe(true);

      // 1C. Edit Direct Debt THEY_GAVE_YOU via modify-debt Case A
      clearRateLimits();
      const edDeb = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          transactionId: dirDebtDebId,
          actorUsername: userA,
          actionType: 'PROPOSE_OR_APPLY',
          modId: `mod_ddeb_${ts}`,
          newAmount: 130,
          currency: 'USD',
          newNote: 'Direct loan owed updated ',
        });
      expect(edDeb.status).toBe(200);
      expect(edDeb.body.appliedImmediately).toBe(true);

      // 1D. Extend Direct Debt once so extensionHistory also exists
      clearRateLimits();
      const extCred = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          transactionId: dirDebtCredId,
          requestedBy: userA,
          newDueDate: new Date(Date.now() + 14 * 86400000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          reason: 'Direct extend check',
        });
      expect(extCred.status).toBe(200);

      // Restore current server copies
      const rest1 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ userId: userAId, mode: 'ONLINE' });
      const incTx = rest1.body.transactions.find((t: any) => t.id === dirIncId);
      const dCredTx = rest1.body.transactions.find((t: any) => t.id === dirDebtCredId);
      const dDebTx = rest1.body.transactions.find((t: any) => t.id === dirDebtDebId);
      expect(incTx.amountModificationHistory.length).toBe(1);
      expect(dCredTx.amountModificationHistory.length).toBe(1);
      expect(dDebTx.amountModificationHistory.length).toBe(1);
      expect(dCredTx.extensionHistory.length).toBe(1);

      // Push backup with near-duplicate optimistic histories (different modId, trimmed notes, +2s timestamps)
      clearRateLimits();
      const dupBkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          userId: userAId,
          accountId: userAId,
          mode: 'ONLINE',
          contacts: [localPeer],
          transactions: [
            {
              ...incTx,
              amountModificationHistory: [
                {
                  modId: `opt_inc_${ts}`,
                  modifiedBy: userA,
                  previousAmount: 200,
                  newAmount: 260,
                  currency: 'USD',
                  previousCurrency: 'USD',
                  previousNote: 'Design work',
                  newNote: 'Design work final',
                  modifiedAt: new Date(Date.now() + 2000).toISOString(),
                  status: 'APPLIED_DIRECTLY',
                  editKind: 'DIRECT_EDIT',
                },
              ],
            },
            {
              ...dCredTx,
              amountModificationHistory: [
                {
                  modId: `opt_dcred_${ts}`,
                  modifiedBy: userA,
                  previousAmount: 200,
                  newAmount: 250,
                  currency: 'USD',
                  previousCurrency: 'USD',
                  previousNote: 'Direct loan lent',
                  newNote: 'Direct loan lent updated',
                  modifiedAt: new Date(Date.now() + 2000).toISOString(),
                  status: 'APPLIED_DIRECTLY',
                  editKind: 'DIRECT_EDIT',
                },
              ],
              extensionHistory: [
                {
                  extId: `opt_ext_${ts}`,
                  extendedBy: userA,
                  previousDueDate: dueFuture,
                  newDueDate: dCredTx.dueDate,
                  extendedAt: new Date(Date.now() + 2000).toISOString(),
                  status: 'DIRECT',
                  reason: 'Direct extend check',
                },
              ],
            },
            {
              ...dDebTx,
              amountModificationHistory: [
                {
                  modId: `opt_ddeb_${ts}`,
                  modifiedBy: userA,
                  previousAmount: 100,
                  newAmount: 130,
                  currency: 'USD',
                  previousCurrency: 'USD',
                  previousNote: 'Direct loan owed',
                  newNote: 'Direct loan owed updated',
                  modifiedAt: new Date(Date.now() + 2000).toISOString(),
                  status: 'APPLIED_DIRECTLY',
                  editKind: 'DIRECT_EDIT',
                },
              ],
            },
          ],
        });
      expect(dupBkp.status).toBe(200);

      const rest2 = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ userId: userAId, mode: 'ONLINE' });
      expect(rest2.body.transactions.find((t: any) => t.id === dirIncId).amountModificationHistory.length).toBe(1);
      expect(rest2.body.transactions.find((t: any) => t.id === dirDebtCredId).amountModificationHistory.length).toBe(1);
      expect(rest2.body.transactions.find((t: any) => t.id === dirDebtDebId).amountModificationHistory.length).toBe(1);
      expect(rest2.body.transactions.find((t: any) => t.id === dirDebtCredId).extensionHistory.length).toBe(1);

      // Client dedup helpers on DIRECT_EDIT and extensionHistory
      const mergedExt = mergeClientExtensionHistories(dCredTx.extensionHistory, [
        {
          extId: `client_opt_ext_${ts}`,
          extendedBy: userA,
          previousDueDate: dueFuture,
          newDueDate: dCredTx.dueDate,
          extendedAt: new Date(Date.now() + 3000).toISOString(),
          status: 'DIRECT',
          reason: 'Direct extend check',
        },
      ]);
      expect(mergedExt?.length).toBe(1);

      const reconciledDirect = reconcilePendingAmountModification(dDebTx, {
        amountModificationHistory: [
          {
            modId: `client_opt_ddeb_${ts}`,
            modifiedBy: userA,
            previousAmount: 100,
            newAmount: 130,
            currency: 'USD',
            previousCurrency: 'USD',
            previousNote: 'Direct loan owed',
            newNote: 'Direct loan owed updated',
            modifiedAt: new Date(Date.now() + 3000).toISOString(),
            status: 'APPLIED_DIRECTLY',
            editKind: 'DIRECT_EDIT',
          },
        ],
      });
      expect(reconciledDirect.amountModificationHistory?.length).toBe(1);
    });

    test('Dated Request Cashflow (INCOME & EXPENSE) & Request Debt THEY_GAVE_YOU never duplicate modification logs on EITHER party across edit, negotiate & restore', async () => {
      const reqIncId = `tx_mx_req_inc_${ts}`;
      const reqExpId = `tx_mx_req_exp_${ts}`;
      const reqDebId = `tx_mx_req_deb_${ts}`;
      const dueDate = new Date(Date.now() + 12 * 86400000).toISOString();

      for (const [id, flowType, signedAmt, isReqCf] of [
        [reqIncId, 'INCOME', 150, true],
        [reqExpId, 'EXPENSE', -120, true],
        [reqDebId, 'THEY_GAVE_YOU', 180, false],
      ] as Array<[string, string, number, boolean]>) {
        clearRateLimits();
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokenA}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userAId,
            senderUsername: userA,
            senderName: 'Matrix User A',
            targetUsername: userB,
            transaction: {
              id,
              contactName: `@${userB}`,
              signedAmount: signedAmt,
              originalAmount: Math.abs(signedAmt),
              originalCurrency: 'USD',
              category: 'Service',
              reasons: ['Service'],
              note: `Init ${id} `,
              date: new Date().toISOString(),
              dueDate,
              flowType,
              isDirectCashflow: false,
              ...(isReqCf ? { isRequestCashflow: true, requestCashflowKind: flowType } : {}),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);
      }

      // Edit pending Dated Request INCOME & EXPENSE via edit-direct, and THEY_GAVE_YOU via edit-pending
      clearRateLimits();
      expect(
        (
          await request(app)
            .post('/api/transactions/edit-direct')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({
              userId: userAId,
              accountId: userAId,
              transactionId: reqIncId,
              modId: `mod_p_inc_${ts}`,
              updates: { originalAmount: 170, note: 'Inc pending edit ' },
            })
        ).status
      ).toBe(200);

      clearRateLimits();
      expect(
        (
          await request(app)
            .post('/api/transactions/edit-direct')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({
              userId: userAId,
              accountId: userAId,
              transactionId: reqExpId,
              modId: `mod_p_exp_${ts}`,
              updates: { originalAmount: 140, note: 'Exp pending edit ' },
            })
        ).status
      ).toBe(200);

      clearRateLimits();
      expect(
        (
          await request(app)
            .post('/api/transactions/edit-pending')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({
              senderUserId: userAId,
              senderUsername: userA,
              transactionId: reqDebId,
              modId: `mod_p_deb_${ts}`,
              newAmount: 200,
              newCurrency: 'USD',
              newNote: 'Deb pending edit ',
            })
        ).status
      ).toBe(200);

      // User B confirms all 3
      for (const id of [reqIncId, reqExpId, reqDebId]) {
        clearRateLimits();
        const cf = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({
            responderUsername: userB,
            senderUsername: userA,
            actionType: 'CONFIRM',
            transactionId: id,
          });
        expect(cf.status).toBe(200);
      }

      // Negotiate all 3 after confirmation (PROPOSE_OR_APPLY by A + ACCEPT by B)
      for (const [id, newAmt] of [
        [reqIncId, 190],
        [reqExpId, 160],
        [reqDebId, 220],
      ] as Array<[string, number]>) {
        clearRateLimits();
        const prop = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({
            transactionId: id,
            actorUsername: userA,
            counterpartyUsername: userB,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: newAmt,
            currency: 'USD',
            newNote: `Neg ${id}`,
          });
        expect(prop.status).toBe(200);
        expect(prop.body.requiresApproval).toBe(true);

        clearRateLimits();
        const acc = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({
            transactionId: id,
            actorUsername: userB,
            counterpartyUsername: userA,
            actionType: 'ACCEPT',
          });
        expect(acc.status).toBe(200);
      }

      const [restA1, restB1] = await Promise.all([
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokenA}`).send({ userId: userAId, mode: 'ONLINE' }),
        request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokenB}`).send({ userId: userBId, mode: 'ONLINE' }),
      ]);

      for (const id of [reqIncId, reqExpId, reqDebId]) {
        const txA = restA1.body.transactions.find((t: any) => t.id === id);
        const txB = restB1.body.transactions.find((t: any) => t.id === id || t.originalTxId === id);
        expect(txA?.amountModificationHistory?.length).toBe(2);
        expect(txB?.amountModificationHistory?.length).toBe(2);
      }

      // Push backup from A containing near-duplicate entries with mismatched modIds & trimmed notes
      const incA = restA1.body.transactions.find((t: any) => t.id === reqIncId);
      const expA = restA1.body.transactions.find((t: any) => t.id === reqExpId);
      const debA = restA1.body.transactions.find((t: any) => t.id === reqDebId);

      clearRateLimits();
      const bkpDup = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          userId: userAId,
          accountId: userAId,
          mode: 'ONLINE',
          transactions: [incA, expA, debA].map((txItem: any) => ({
            ...txItem,
            amountModificationHistory: txItem.amountModificationHistory.map((h: any, idx: number) => ({
              ...h,
              modId: `dup_client_${txItem.id}_${idx}`,
              newNote: typeof h.newNote === 'string' ? h.newNote.trim() : h.newNote,
              previousNote: typeof h.previousNote === 'string' ? h.previousNote.trim() : h.previousNote,
              modifiedAt: new Date(new Date(h.modifiedAt).getTime() + 3000).toISOString(),
            })),
          })),
        });
      expect(bkpDup.status).toBe(200);

      const restA2 = await request(app).post('/api/sync/restore').set('Authorization', `Bearer ${tokenA}`).send({ userId: userAId, mode: 'ONLINE' });
      for (const id of [reqIncId, reqExpId, reqDebId]) {
        expect(restA2.body.transactions.find((t: any) => t.id === id).amountModificationHistory.length).toBe(2);
      }
    });
  });

  describe('Fix 2: Request Transactions ALWAYS Require Approval to Settle (Even Creditor & INCOME) vs Direct Immediate Settle', () => {
    test('UI renders request-only settlement across all 4 Request types (YOU_PAID_THEM, THEY_GAVE_YOU, INCOME, EXPENSE) & multi-debt, while Direct types settle immediately', () => {
      const friendContact: Contact = {
        id: `c-online-${userB}`,
        name: `@${userB}`,
        username: userB,
        isFriend: true,
        isOnlineVerified: true,
        netBalanceUSD: -100,
        totalGivenUSD: 100,
        totalPaidUSD: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      const localContact: Contact = {
        id: `c-online-local-ui-${ts}`,
        name: 'Local Peer UI',
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        netBalanceUSD: -100,
        totalGivenUSD: 100,
        totalPaidUSD: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
      };
      const futureDue = new Date(Date.now() + 7 * 86400000).toISOString();

      const reqDebtCred: Transaction = {
        id: `tx_ui_rdc_${ts}`,
        contactId: friendContact.id,
        contactName: `@${userB}`,
        senderUsername: userA,
        targetUsername: userB,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'CONFIRMED',
        date: new Date().toISOString(),
        category: 'Loan',
      };
      const reqDebtDeb: Transaction = {
        ...reqDebtCred,
        id: `tx_ui_rdd_${ts}`,
        signedAmount: 100,
        flowType: 'THEY_GAVE_YOU',
      };
      const reqIncome: Transaction = {
        ...reqDebtCred,
        id: `tx_ui_rinc_${ts}`,
        signedAmount: 90,
        originalAmount: 90,
        remainingAmount: 90,
        flowType: 'INCOME',
        requestCashflowKind: 'INCOME',
        isRequestCashflow: true,
        isDirectCashflow: false,
        dueDate: futureDue,
      };
      const reqExpense: Transaction = {
        ...reqIncome,
        id: `tx_ui_rexp_${ts}`,
        signedAmount: -90,
        flowType: 'EXPENSE',
        requestCashflowKind: 'EXPENSE',
      };
      const directDebt: Transaction = {
        id: `tx_ui_dd_${ts}`,
        contactId: localContact.id,
        contactName: localContact.name,
        signedAmount: -100,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        isDirectDebt: true,
        mode: 'ONLINE',
        status: 'CONFIRMED',
        date: new Date().toISOString(),
        category: 'Loan',
      };

      for (const reqTx of [reqDebtCred, reqDebtDeb, reqIncome, reqExpense]) {
        const modalHtml = renderToStaticMarkup(
          React.createElement(SettleConfirmModal, {
            isOpen: true,
            contact: friendContact,
            transaction: reqTx,
            transactions: [reqTx],
            currencyCode: 'USD',
            lang: 'ar',
            currentUsername: userA,
            activeSyncMode: 'ONLINE',
            walletCash: 500,
            walletCurrency: 'USD',
            onClose: () => {},
            onConfirm: () => {},
          })
        );
        expect(modalHtml).toContain('طلب تأكيد السداد');
      }

      // Multi-tx settlement for online friend also requires approval request
      const multiModalHtml = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          contact: friendContact,
          netBalance: { netAmount: -190, status: 'OWED_TO_YOU' },
          transactions: [reqDebtCred, reqIncome],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: userA,
          activeSyncMode: 'ONLINE',
          walletCash: 0,
          walletCurrency: 'USD',
          onClose: () => {},
          onConfirm: () => {},
        })
      );
      expect(multiModalHtml).toContain('طلب تأكيد السداد');

      // Direct Debt settles immediately without request
      const dirModalHtml = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          contact: localContact,
          transaction: directDebt,
          transactions: [directDebt],
          currencyCode: 'USD',
          lang: 'ar',
          currentUsername: userA,
          activeSyncMode: 'ONLINE',
          walletCash: 500,
          walletCurrency: 'USD',
          onClose: () => {},
          onConfirm: () => {},
        })
      );
      expect(dirModalHtml).not.toContain('طلب تأكيد السداد');
      expect(dirModalHtml).toContain('تأكيد السداد');

      // UnifiedExpensesAndGroups & ContactCardList show request actions for Creditor & Debtor Request txs
      const feedHtml = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: [reqIncome, reqExpense, reqDebtCred],
          contacts: [friendContact],
          currencyCode: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          onSettleSingleTransaction: () => {},
          currentUsername: userA,
          activeSyncMode: 'ONLINE',
          highlightedTxId: reqExpense.id,
        })
      );
      expect(feedHtml).toContain('<span>طلب تأكيد السداد</span>');

      const contactsHtml = renderToStaticMarkup(
        React.createElement(ContactCardList, {
          contacts: [friendContact, localContact],
          transactions: [reqIncome, directDebt],
          currencyCode: 'USD',
          lang: 'ar',
          onQuickSettle: () => {},
          onShareWhatsApp: () => {},
          onOpenQuickInputForContact: () => {},
          onUpdateContact: () => {},
          currentUsername: userA,
          activeSyncMode: 'ONLINE',
          viewCategory: 'FRIENDS',
          initialExpandedContactId: friendContact.id,
        })
      );
      expect(contactsHtml).toContain('طلب تصفية الحساب');
    });

    test('Backend enforces approval request for Dated Request INCOME (Creditor), Dated Request EXPENSE (Debtor/Creditor), Request Debt THEY_GAVE_YOU & Partial Settlement, and blocks unapproved direct debtor settles', async () => {
      const rIncId = `tx_s2_rinc_${ts}`;
      const rExpId = `tx_s2_rexp_${ts}`;
      const rDebId = `tx_s2_rdeb_${ts}`;
      const dueDate = new Date(Date.now() + 9 * 86400000).toISOString();

      // Create & confirm all 3 Request transactions (A->B)
      for (const [id, flowType, signedAmt, isReqCf] of [
        [rIncId, 'INCOME', 80, true],      // A is Creditor, B is Debtor
        [rExpId, 'EXPENSE', -60, true],    // A is Debtor, B is Creditor
        [rDebId, 'THEY_GAVE_YOU', 90, false], // A is Debtor, B is Creditor
      ] as Array<[string, string, number, boolean]>) {
        clearRateLimits();
        const cr = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokenA}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userAId,
            senderUsername: userA,
            senderName: 'Matrix User A',
            targetUsername: userB,
            transaction: {
              id,
              contactName: `@${userB}`,
              signedAmount: signedAmt,
              originalAmount: Math.abs(signedAmt),
              originalCurrency: 'USD',
              category: 'Service',
              date: new Date().toISOString(),
              dueDate,
              flowType,
              isDirectCashflow: false,
              ...(isReqCf ? { isRequestCashflow: true, requestCashflowKind: flowType } : {}),
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
            },
          });
        expect(cr.status).toBe(200);

        clearRateLimits();
        const cf = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({
            responderUsername: userB,
            senderUsername: userA,
            actionType: 'CONFIRM',
            transactionId: id,
          });
        expect(cf.status).toBe(200);
      }

      // Debtor direct settlement bypass attempts MUST fail 403 across partial-repayment, settle-multi-debt, and tri-currency-settle
      clearRateLimits();
      const bypassIncPr = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          debtTransactionId: rIncId,
          payerUsername: userB,
          recipientUsername: userA,
          actorUsername: userB,
          paymentAmount: 40,
          currency: 'USD',
          paymentCurrency: 'USD',
        });
      expect(bypassIncPr.status).toBe(403);
      expect(bypassIncPr.body.debtorDirectSettleForbidden).toBe(true);

      clearRateLimits();
      const bypassExpMulti = await request(app)
        .post('/api/transactions/settle-multi-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          payerUsername: userA,
          recipientUsername: userB,
          paymentAmount: 60,
          currency: 'USD',
          paymentCurrency: 'USD',
          debtTransactionIds: [rExpId],
        });
      expect(bypassExpMulti.status).toBe(403);
      expect(bypassExpMulti.body.debtorDirectSettleForbidden).toBe(true);

      clearRateLimits();
      const bypassDebTri = await request(app)
        .post('/api/transactions/tri-currency-settle')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({
          debtTransactionId: rDebId,
          payerUsername: userA,
          recipientUsername: userB,
          actorUsername: userA,
          paymentAmountInB: 90,
          settlementCurrency: 'USD',
          debtCurrency: 'USD',
        });
      expect(bypassDebTri.status).toBe(403);
      expect(bypassDebTri.body.debtorDirectSettleForbidden).toBe(true);

      // Creditor A sends PARTIAL settlement request (30 / 80) on Dated Request INCOME -> Debtor B confirms
      const partSettleId = `tx-settle-part-${ts}`;
      clearRateLimits();
      const sendPartInc = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: userAId,
          senderUsername: userA,
          senderName: 'Matrix User A',
          targetUsername: userB,
          transaction: {
            id: partSettleId,
            contactName: `@${userB}`,
            signedAmount: 30,
            originalAmount: 30,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            note: `تأكيد استلام دفعة سداد #${rIncId}`,
            date: new Date().toISOString(),
            flowType: 'THEY_GAVE_YOU',
            isDirectCashflow: false,
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            debtTransactionId: rIncId,
            settledDebtIds: [rIncId],
            subType: 'SETTLEMENT',
            fullSettlement: false,
            repaymentMeta: {
              paidAmount: 30,
              paymentCurrency: 'USD',
              debtCurrency: 'USD',
              exchangeRate: 1,
            },
          },
        });
      expect(sendPartInc.status).toBe(200);

      clearRateLimits();
      const confPartInc = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({
          responderUsername: userB,
          senderUsername: userA,
          actionType: 'CONFIRM',
          transactionId: partSettleId,
        });
      expect(confPartInc.status).toBe(200);

      // Remaining on rIncId should now be 50 (not settled)
      const restAfterPart = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ userId: userAId, mode: 'ONLINE' });
      const incAfterPart = restAfterPart.body.transactions.find((t: any) => t.id === rIncId);
      expect(incAfterPart.settled).toBe(false);
      expect(Number(incAfterPart.remainingAmount)).toBeCloseTo(50, 2);

      // Creditor B sends settlement requests for Dated EXPENSE ($60) and THEY_GAVE_YOU ($90) -> Debtor A confirms both
      for (const [targetTxId, amt, flowStr] of [
        [rExpId, 60, 'THEY_GAVE_YOU'],
        [rDebId, 90, 'THEY_GAVE_YOU'],
      ] as Array<[string, number, string]>) {
        const sId = `tx-settle-${targetTxId}`;
        clearRateLimits();
        const crS = await request(app)
          .post('/api/transactions/create-online')
          .set('Authorization', `Bearer ${tokenB}`)
          .set('x-bypass-cooldown', 'true')
          .send({
            senderUserId: userBId,
            senderUsername: userB,
            senderName: 'Matrix User B',
            targetUsername: userA,
            transaction: {
              id: sId,
              contactName: `@${userA}`,
              signedAmount: amt,
              originalAmount: amt,
              originalCurrency: 'USD',
              category: 'Loan & Repayment',
              note: `تأكيد استلام دفعة سداد #${targetTxId}`,
              date: new Date().toISOString(),
              flowType: flowStr,
              isDirectCashflow: false,
              mode: 'ONLINE',
              status: 'PENDING_APPROVAL',
              debtTransactionId: targetTxId,
              settledDebtIds: [targetTxId],
              subType: 'FULL_SETTLEMENT',
              fullSettlement: true,
              repaymentMeta: {
                paidAmount: amt,
                paymentCurrency: 'USD',
                debtCurrency: 'USD',
                exchangeRate: 1,
              },
            },
          });
        expect(crS.status).toBe(200);

        clearRateLimits();
        const cfS = await request(app)
          .post('/api/transactions/respond-online')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({
            responderUsername: userA,
            senderUsername: userB,
            actionType: 'CONFIRM',
            transactionId: sId,
          });
        expect(cfS.status).toBe(200);
      }

      const finalRestA = await request(app)
        .post('/api/sync/restore')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ userId: userAId, mode: 'ONLINE' });
      expect(finalRestA.body.transactions.find((t: any) => t.id === rExpId).settled).toBe(true);
      expect(finalRestA.body.transactions.find((t: any) => t.id === rDebId).settled).toBe(true);
    });
  });

  describe('Fix 3: Deadline Lengthening (Creditor Direct) vs Shortening (Request-Only on Requests, Direct on Direct Debts) Across ALL Dated Types', () => {
    test('UI DebtExtensionModal enforces request approval notice & submit label when shortening Request txs, vs direct button on lengthening or Direct debts', () => {
      const due10Days = new Date(Date.now() + 10 * 86400000).toISOString();
      const due2Days = new Date(Date.now() + 2 * 86400000).toISOString();

      const reqIncome: Transaction = {
        id: `tx_ext_ui_inc_${ts}`,
        contactName: `@${userB}`,
        senderUsername: userA,
        targetUsername: userB,
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'INCOME',
        requestCashflowKind: 'INCOME',
        isRequestCashflow: true,
        dueDate: due10Days,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const reqDebtorDebt: Transaction = {
        id: `tx_ext_ui_deb_${ts}`,
        contactName: `@${userB}`,
        senderUsername: userA,
        targetUsername: userB,
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'THEY_GAVE_YOU',
        dueDate: due10Days,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };
      const directDebtorDebt: Transaction = {
        id: `tx_ext_ui_ddeb_${ts}`,
        contactName: 'Local Peer',
        signedAmount: 100,
        originalAmount: 100,
        originalCurrency: 'USD',
        flowType: 'THEY_GAVE_YOU',
        isDirectDebt: true,
        dueDate: due10Days,
        date: new Date().toISOString(),
        mode: 'ONLINE',
        status: 'CONFIRMED',
      };

      // Creditor lengthening Request INCOME -> direct action ("تمديد المهلة", no approval notice)
      const credLongHtml = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: reqIncome,
          lang: 'ar',
          onExtendDirect: () => {},
          onRequestExtension: () => {},
          isOnlineMode: true,
        })
      );
      expect(credLongHtml).toContain('<span>تمديد المهلة</span>');
      expect(credLongHtml).not.toContain('طلب تمديد المهلة');

      // Creditor with initial dueDate in past/shorter than current dueDate? When dueDate is +2d and default input picks +7d from dueDate (+9d > +2d) -> lengthening,
      // while Debtor on Request THEY_GAVE_YOU always renders request button ("طلب تمديد المهلة")
      const debtorReqHtml = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: reqDebtorDebt,
          lang: 'ar',
          onExtendDirect: () => {},
          onRequestExtension: () => {},
          isOnlineMode: true,
        })
      );
      expect(debtorReqHtml).toContain('طلب تمديد المهلة');

      // Direct Debt (even with THEY_GAVE_YOU / positive signedAmount) renders direct action, NEVER request
      const directHtml = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: { ...directDebtorDebt, dueDate: due2Days },
          lang: 'ar',
          onExtendDirect: () => {},
          onRequestExtension: () => {},
          isOnlineMode: true,
        })
      );
      expect(directHtml).not.toContain('طلب تمديد المهلة');
      expect(directHtml).toContain('تمديد المهلة');
    });

    test('Backend enforces rules across Request INCOME, Request EXPENSE, Request Debt THEY_GAVE_YOU, Direct Debt THEY_GAVE_YOU, and rejects Direct Cashflow extension', async () => {
      const due10Days = new Date(Date.now() + 10 * 86400000).toISOString();
      const due5Days = new Date(Date.now() + 5 * 86400000).toISOString();
      const due15Days = new Date(Date.now() + 15 * 86400000).toISOString();
      const due6Days = new Date(Date.now() + 6 * 86400000).toISOString();

      const extReqIncId = `tx_ext_rinc_${ts}`;
      const extReqExpId = `tx_ext_rexp_${ts}`;
      const extReqDebId = `tx_ext_rdeb_${ts}`;
      const extDirDebId = `tx_ext_ddeb_${ts}`;
      const extDirCfId = `tx_ext_dcf_${ts}`;

      // Create & confirm 3 Request transactions (A -> B)
      for (const [id, flowType, signedAmt, isReqCf] of [
        [extReqIncId, 'INCOME', 150, true],       // Creditor: A, Debtor: B
        [extReqExpId, 'EXPENSE', -150, true],     // Debtor: A, Creditor: B
        [extReqDebId, 'THEY_GAVE_YOU', 150, false], // Debtor: A, Creditor: B
      ] as Array<[string, string, number, boolean]>) {
        clearRateLimits();
        expect(
          (
            await request(app)
              .post('/api/transactions/create-online')
              .set('Authorization', `Bearer ${tokenA}`)
              .set('x-bypass-cooldown', 'true')
              .send({
                senderUserId: userAId,
                senderUsername: userA,
                senderName: 'Matrix User A',
                targetUsername: userB,
                transaction: {
                  id,
                  contactName: `@${userB}`,
                  signedAmount: signedAmt,
                  originalAmount: 150,
                  originalCurrency: 'USD',
                  category: 'Loan',
                  date: new Date().toISOString(),
                  dueDate: due10Days,
                  flowType,
                  isDirectCashflow: false,
                  ...(isReqCf ? { isRequestCashflow: true, requestCashflowKind: flowType } : {}),
                  mode: 'ONLINE',
                  status: 'PENDING_APPROVAL',
                },
              })
          ).status
        ).toBe(200);

        clearRateLimits();
        expect(
          (
            await request(app)
              .post('/api/transactions/respond-online')
              .set('Authorization', `Bearer ${tokenB}`)
              .send({
                responderUsername: userB,
                senderUsername: userA,
                actionType: 'CONFIRM',
                transactionId: id,
              })
          ).status
        ).toBe(200);
      }

      // Backup Direct Debt THEY_GAVE_YOU and Direct Cashflow
      clearRateLimits();
      expect(
        (
          await request(app)
            .post('/api/sync/backup')
            .set('Authorization', `Bearer ${tokenA}`)
            .send({
              userId: userAId,
              accountId: userAId,
              mode: 'ONLINE',
              transactions: [
                {
                  id: extDirDebId,
                  contactName: 'Local Lender',
                  signedAmount: 150,
                  originalAmount: 150,
                  remainingAmount: 150,
                  originalCurrency: 'USD',
                  category: 'Loan',
                  date: new Date().toISOString(),
                  dueDate: due15Days,
                  flowType: 'THEY_GAVE_YOU',
                  isDirectDebt: true,
                  isDirectCashflow: false,
                  mode: 'ONLINE',
                  status: 'CONFIRMED',
                },
                {
                  id: extDirCfId,
                  contactName: 'Direct Expense Item',
                  signedAmount: -40,
                  originalAmount: 40,
                  originalCurrency: 'USD',
                  category: 'Food',
                  date: new Date().toISOString(),
                  flowType: 'EXPENSE',
                  isDirectCashflow: true,
                  mode: 'ONLINE',
                  status: 'CONFIRMED',
                  settled: true,
                },
              ],
            })
        ).status
      ).toBe(200);

      // 1) Dated Request INCOME: Creditor A cannot shorten directly (400), can lengthen directly (200), shortens via REQUEST + B ACCEPT (200)
      //    Debtor B cannot DIRECT_EXTEND at all (403)
      clearRateLimits();
      const debDirectBlockedInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ transactionId: extReqIncId, requestedBy: userB, newDueDate: due15Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userA });
      expect(debDirectBlockedInc.status).toBe(403);

      clearRateLimits();
      const credShortFailInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extReqIncId, requestedBy: userA, newDueDate: due5Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userB });
      expect(credShortFailInc.status).toBe(400);
      expect(credShortFailInc.body.shorteningRequiresRequest).toBe(true);

      clearRateLimits();
      const credLongOkInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extReqIncId, requestedBy: userA, newDueDate: due15Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userB });
      expect(credLongOkInc.status).toBe(200);

      clearRateLimits();
      const credShortReqInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extReqIncId, requestedBy: userA, newDueDate: due6Days, actionType: 'REQUEST', counterpartyUsername: userB });
      expect(credShortReqInc.status).toBe(200);

      clearRateLimits();
      const debAccShortInc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenB}`)
        .send({ transactionId: extReqIncId, requestedBy: userB, newDueDate: '', actionType: 'ACCEPT', counterpartyUsername: userA });
      expect(debAccShortInc.status).toBe(200);

      // 2) Dated Request EXPENSE & Request Debt THEY_GAVE_YOU (Debtor: A, Creditor: B)
      for (const txId of [extReqExpId, extReqDebId]) {
        // Debtor A cannot DIRECT_EXTEND (even lengthening!) -> 403
        clearRateLimits();
        const debDirBlock = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ transactionId: txId, requestedBy: userA, newDueDate: due15Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userB });
        expect(debDirBlock.status).toBe(403);

        // Creditor B CANNOT shorten directly -> 400 shorteningRequiresRequest
        clearRateLimits();
        const credShortBlock = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ transactionId: txId, requestedBy: userB, newDueDate: due5Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userA });
        expect(credShortBlock.status).toBe(400);
        expect(credShortBlock.body.shorteningRequiresRequest).toBe(true);

        // Creditor B CAN lengthen directly -> 200
        clearRateLimits();
        const credLongOk = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ transactionId: txId, requestedBy: userB, newDueDate: due15Days, actionType: 'DIRECT_EXTEND', counterpartyUsername: userA });
        expect(credLongOk.status).toBe(200);

        // Creditor B shortens via REQUEST -> Debtor A ACCEPTS -> 200
        clearRateLimits();
        const credReqShort = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${tokenB}`)
          .send({ transactionId: txId, requestedBy: userB, newDueDate: due6Days, actionType: 'REQUEST', counterpartyUsername: userA });
        expect(credReqShort.status).toBe(200);

        clearRateLimits();
        const debAccShort = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${tokenA}`)
          .send({ transactionId: txId, requestedBy: userA, newDueDate: '', actionType: 'ACCEPT', counterpartyUsername: userB });
        expect(debAccShort.status).toBe(200);
      }

      // 3) Direct Debt THEY_GAVE_YOU allows direct shortening & lengthening directly
      clearRateLimits();
      const dirDebShortOk = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extDirDebId, requestedBy: userA, newDueDate: due5Days, actionType: 'DIRECT_EXTEND' });
      expect(dirDebShortOk.status).toBe(200);

      clearRateLimits();
      const dirDebLongOk = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extDirDebId, requestedBy: userA, newDueDate: due15Days, actionType: 'DIRECT_EXTEND' });
      expect(dirDebLongOk.status).toBe(200);

      // 4) Direct Cashflow cannot be extended (400)
      clearRateLimits();
      const dirCfBlock = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${tokenA}`)
        .send({ transactionId: extDirCfId, requestedBy: userA, newDueDate: due15Days, actionType: 'DIRECT_EXTEND' });
      expect(dirCfBlock.status).toBe(400);
    });
  });
});
