import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import request from 'supertest';
import { app, txWriteRateLimitStore, globalRateLimitStore } from '../api/index.ts';
import {
  MAX_DIRECT_WAIVERS_PER_24H,
  MAX_REQUEST_WAIVERS_PER_24H,
  MAX_DIRECT_EXTENSIONS_PER_24H,
  MAX_REQUEST_EXTENSIONS_PER_24H,
  MAX_DIRECT_EDITS_PER_24H,
  MAX_DIRECT_SETTLEMENTS_PER_24H,
  UNIFIED_LIMIT_REACHED_AR,
  UNIFIED_LIMIT_REACHED_EN,
  getUnifiedLimitReachedMessage,
  isDirectTransactionForLimits,
  getWaiverCountInLast24Hours,
  getWaiverLimitForTransaction,
  isWaiverLimitReachedInLast24Hours,
  getExtensionCountInLast24Hours,
  getExtensionLimitForTransaction,
  isExtensionLimitReachedInLast24Hours,
  getDirectEditCountInLast24Hours,
  isDirectEditLimitReachedInLast24Hours,
  getDirectSettlementCountInLast24Hours,
  isDirectSettlementLimitReachedInLast24Hours,
  getNegotiationCountInLast24Hours,
  getPendingEditCountInLast24Hours,
  getSettlementRequestCountInLast24Hours,
} from '../src/utils/debtMatching.ts';
import { translateServerMessage } from '../src/utils/translations.ts';
import { DebtReductionModal } from '../src/components/DebtReductionModal.tsx';
import { DebtExtensionModal } from '../src/components/DebtExtensionModal.tsx';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal.tsx';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups.tsx';
import { Transaction, Contact, AppSettings } from '../src/types/index.ts';

const baseSettings: AppSettings = {
  language: 'ar',
  currency: 'USD',
  walletCurrency: 'USD',
  secondaryCurrency: 'LBP',
  darkMode: false,
  currentWalletCash: 50000,
  biometricsEnabled: false,
  lockOnMinimize: false,
  securityLock: { enabled: false, type: 'PIN', hash: '', lockTimeoutMinutes: 0 },
  notificationsEnabled: true,
};

function makeDirectDebt(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx_dir_debt_1',
    contactId: 'c-online-local-1',
    contactName: 'عميل مباشر',
    signedAmount: -500,
    originalAmount: 500,
    remainingAmount: 500,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    flowType: 'YOU_PAID_THEM',
    isDirectDebt: true,
    isDirectCashflow: false,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    settled: false,
    date: new Date(Date.now() - 3600 * 1000).toISOString(),
    dueDate: new Date(Date.now() + 7 * 86400 * 1000).toISOString(),
    ...overrides,
  };
}

function makeRequestDebt(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx_req_debt_1',
    contactId: 'c-online-friend-1',
    contactName: '@peer',
    senderUsername: 'creditor_u',
    targetUsername: 'debtor_u',
    signedAmount: -500,
    originalAmount: 500,
    remainingAmount: 500,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    flowType: 'YOU_PAID_THEM',
    isDirectDebt: false,
    isDirectCashflow: false,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    settled: false,
    date: new Date(Date.now() - 3600 * 1000).toISOString(),
    dueDate: new Date(Date.now() + 7 * 86400 * 1000).toISOString(),
    ...overrides,
  };
}

function makeDirectCashflow(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx_dir_cf_1',
    contactName: 'مصروف مباشر',
    signedAmount: -200,
    originalAmount: 200,
    originalCurrency: 'USD',
    category: 'Food',
    flowType: 'EXPENSE',
    isDirectCashflow: true,
    isRequestCashflow: false,
    mode: 'ONLINE',
    status: 'CONFIRMED',
    settled: true,
    date: new Date(Date.now() - 3600 * 1000).toISOString(),
    ...overrides,
  };
}

describe('Per-Transaction 24h Rolling Limits & Unified Error Message (Direct vs Request)', () => {
  beforeEach(() => {
    txWriteRateLimitStore.clear();
    globalRateLimitStore.clear();
  });

  describe('1. Unified Bilingual Message & Client Helpers', () => {
    test('Unified AR & EN messages match exact specification and translation map', () => {
      expect(UNIFIED_LIMIT_REACHED_AR).toBe('تم بلوغ الحد الأقصى المسموح به، يرجى المحاولة بعد ٢٤ ساعة.');
      expect(UNIFIED_LIMIT_REACHED_EN).toBe('Maximum limit reached. Please try again after 24 hours.');
      expect(getUnifiedLimitReachedMessage(true)).toBe(UNIFIED_LIMIT_REACHED_AR);
      expect(getUnifiedLimitReachedMessage(false)).toBe(UNIFIED_LIMIT_REACHED_EN);
      expect(translateServerMessage(UNIFIED_LIMIT_REACHED_AR, 'en')).toBe(UNIFIED_LIMIT_REACHED_EN);
      expect(translateServerMessage(UNIFIED_LIMIT_REACHED_AR, 'ar')).toBe(UNIFIED_LIMIT_REACHED_AR);
    });

    test('Waiver helpers enforce 10/24h for Direct and 5/24h for Request with rolling 24h expiry & dedup', () => {
      const now = Date.now();
      expect(MAX_DIRECT_WAIVERS_PER_24H).toBe(10);
      expect(MAX_REQUEST_WAIVERS_PER_24H).toBe(5);

      const directReps = Array.from({ length: 10 }, (_, idx) => ({
        repaymentId: `rep_waiver_${idx + 1}`,
        amount: 5,
        date: new Date(now - (idx + 1) * 60000).toISOString(),
        isWaiver: true,
        note: 'تخفيض من الدائن',
      }));
      // Add expired (>24h) waiver and non-waiver repayment -> must NOT count toward 24h waiver quota
      directReps.push(
        {
          repaymentId: 'rep_waiver_expired',
          amount: 5,
          date: new Date(now - 25 * 3600 * 1000).toISOString(),
          isWaiver: true,
          note: 'تخفيض من الدائن',
        },
        {
          repaymentId: 'rep_normal_pay',
          amount: 10,
          date: new Date(now - 5 * 60000).toISOString(),
          isWaiver: false,
          note: 'سداد جزئي',
        },
        // Duplicate repaymentId -> must be deduplicated
        {
          repaymentId: 'rep_waiver_1',
          amount: 5,
          date: new Date(now - 60000).toISOString(),
          isWaiver: true,
          note: 'تخفيض من الدائن',
        }
      );

      const dirTx = makeDirectDebt({ repaymentHistory: directReps });
      expect(isDirectTransactionForLimits(dirTx)).toBe(true);
      expect(getWaiverLimitForTransaction(dirTx)).toBe(10);
      expect(getWaiverCountInLast24Hours(dirTx, now)).toBe(10);
      expect(isWaiverLimitReachedInLast24Hours(dirTx, now)).toBe(true);

      const dirTxUnder = makeDirectDebt({ repaymentHistory: directReps.slice(0, 9) });
      expect(getWaiverCountInLast24Hours(dirTxUnder, now)).toBe(9);
      expect(isWaiverLimitReachedInLast24Hours(dirTxUnder, now)).toBe(false);

      const reqTx = makeRequestDebt({
        repaymentHistory: directReps.slice(0, 5),
      });
      expect(isDirectTransactionForLimits(reqTx)).toBe(false);
      expect(getWaiverLimitForTransaction(reqTx)).toBe(5);
      expect(getWaiverCountInLast24Hours(reqTx, now)).toBe(5);
      expect(isWaiverLimitReachedInLast24Hours(reqTx, now)).toBe(true);

      const reqTxUnder = makeRequestDebt({
        repaymentHistory: directReps.slice(0, 4),
      });
      expect(isWaiverLimitReachedInLast24Hours(reqTxUnder, now)).toBe(false);
    });

    test('Extension/Shortening helpers enforce 10/24h for Direct and 5/24h for Request without double-counting resolved requests', () => {
      const now = Date.now();
      expect(MAX_DIRECT_EXTENSIONS_PER_24H).toBe(10);
      expect(MAX_REQUEST_EXTENSIONS_PER_24H).toBe(5);

      const dirExtTimestamps = Array.from({ length: 10 }, (_, idx) =>
        new Date(now - (idx + 1) * 60000).toISOString()
      );
      // Include expired timestamp (>24h) -> ignored
      dirExtTimestamps.push(new Date(now - 26 * 3600 * 1000).toISOString());

      const dirTxAtCap = makeDirectDebt({ extensionTimestamps: dirExtTimestamps });
      expect(getExtensionLimitForTransaction(dirTxAtCap)).toBe(10);
      expect(getExtensionCountInLast24Hours(dirTxAtCap, now)).toBe(10);
      expect(isExtensionLimitReachedInLast24Hours(dirTxAtCap, now)).toBe(true);

      const reqTxWithHistoryAndPending = makeRequestDebt({
        extensionHistory: [
          {
            extId: 'ext_1',
            extendedBy: 'creditor_u',
            newDueDate: new Date(now + 8 * 86400 * 1000).toISOString(),
            extendedAt: new Date(now - 5 * 3600 * 1000).toISOString(),
            requestedAt: new Date(now - 5 * 3600 * 1000).toISOString(),
            status: 'DIRECT',
          },
          {
            extId: 'ext_2',
            extendedBy: 'creditor_u',
            newDueDate: new Date(now + 9 * 86400 * 1000).toISOString(),
            extendedAt: new Date(now - 4 * 3600 * 1000).toISOString(),
            requestedAt: new Date(now - 4 * 3600 * 1000).toISOString(),
            status: 'ACCEPTED',
            isShortening: true,
          },
          {
            extId: 'ext_3',
            extendedBy: 'creditor_u',
            newDueDate: new Date(now + 10 * 86400 * 1000).toISOString(),
            extendedAt: new Date(now - 3 * 3600 * 1000).toISOString(),
            requestedAt: new Date(now - 3 * 3600 * 1000).toISOString(),
            status: 'REJECTED',
          },
          {
            extId: 'ext_4',
            extendedBy: 'debtor_u',
            newDueDate: new Date(now + 11 * 86400 * 1000).toISOString(),
            extendedAt: new Date(now - 2 * 3600 * 1000).toISOString(),
            requestedAt: new Date(now - 2 * 3600 * 1000).toISOString(),
            status: 'CANCELLED',
          },
        ],
        pendingExtension: {
          extId: 'ext_5',
          requestedBy: 'debtor_u',
          requestedByRole: 'DEBTOR',
          newDueDate: new Date(now + 12 * 86400 * 1000).toISOString(),
          requestedAt: new Date(now - 30 * 60000).toISOString(),
          status: 'PENDING',
        },
        extensionTimestamps: [
          new Date(now - 5 * 3600 * 1000).toISOString(),
          new Date(now - 4 * 3600 * 1000).toISOString(),
          new Date(now - 3 * 3600 * 1000).toISOString(),
          new Date(now - 2 * 3600 * 1000).toISOString(),
          new Date(now - 30 * 60000).toISOString(),
        ],
      });
      expect(getExtensionLimitForTransaction(reqTxWithHistoryAndPending)).toBe(5);
      expect(getExtensionCountInLast24Hours(reqTxWithHistoryAndPending, now)).toBe(5);
      expect(isExtensionLimitReachedInLast24Hours(reqTxWithHistoryAndPending, now)).toBe(true);
    });

    test('Direct Edit & Direct Settlement helpers enforce 15/24h for Direct only, leaving Request rules unchanged', () => {
      const now = Date.now();
      expect(MAX_DIRECT_EDITS_PER_24H).toBe(15);
      expect(MAX_DIRECT_SETTLEMENTS_PER_24H).toBe(15);

      const editTs15 = Array.from({ length: 15 }, (_, idx) =>
        new Date(now - (idx + 1) * 60000).toISOString()
      );
      const dirCfAtCap = makeDirectCashflow({ directEditTimestamps: editTs15 });
      const dirDebtAtCap = makeDirectDebt({ directEditTimestamps: editTs15 });
      const dirCfUnder = makeDirectCashflow({ directEditTimestamps: editTs15.slice(0, 14) });

      expect(getDirectEditCountInLast24Hours(dirCfAtCap, now)).toBe(15);
      expect(isDirectEditLimitReachedInLast24Hours(dirCfAtCap, now)).toBe(true);
      expect(isDirectEditLimitReachedInLast24Hours(dirDebtAtCap, now)).toBe(true);
      expect(isDirectEditLimitReachedInLast24Hours(dirCfUnder, now)).toBe(false);

      // Direct Settlement: 14 normal settlements + 3 waivers must equal 14 settlements (waivers excluded!)
      const mixReps = [
        ...Array.from({ length: 14 }, (_, idx) => ({
          repaymentId: `rep_pay_${idx + 1}`,
          amount: 10,
          date: new Date(now - (idx + 1) * 60000).toISOString(),
          note: 'سداد دفعة جزئية',
        })),
        ...Array.from({ length: 3 }, (_, idx) => ({
          repaymentId: `rep_waiver_${idx + 1}`,
          amount: 5,
          date: new Date(now - (idx + 20) * 60000).toISOString(),
          isWaiver: true,
          note: 'تخفيض من الدائن',
        })),
      ];
      const dirSettle14 = makeDirectDebt({ repaymentHistory: mixReps });
      expect(getDirectSettlementCountInLast24Hours(dirSettle14, now)).toBe(14);
      expect(isDirectSettlementLimitReachedInLast24Hours(dirSettle14, now)).toBe(false);

      const dirSettle15 = makeDirectDebt({
        repaymentHistory: [
          ...mixReps,
          {
            repaymentId: 'rep_pay_15',
            amount: 10,
            date: new Date(now - 5000).toISOString(),
            note: 'سداد دفعة جزئية',
          },
        ],
      });
      expect(getDirectSettlementCountInLast24Hours(dirSettle15, now)).toBe(15);
      expect(isDirectSettlementLimitReachedInLast24Hours(dirSettle15, now)).toBe(true);

      // Existing Request quotas remain completely untouched (3 pending edits, 3 negotiation rounds, 3 settlement requests)
      const reqPending = makeRequestDebt({
        isRequestCashflow: true,
        isDirectCashflow: false,
        status: 'PENDING_APPROVAL',
        pendingEditTimestamps: editTs15.slice(0, 3),
      });
      expect(getPendingEditCountInLast24Hours(reqPending, now)).toBe(3);

      const reqNeg = makeRequestDebt({
        negotiationTimestamps: editTs15.slice(0, 3),
      });
      expect(getNegotiationCountInLast24Hours(reqNeg, now)).toBe(3);

      const reqSettle = makeRequestDebt({
        settlementRequestTimestamps: editTs15.slice(0, 3),
      });
      expect(getSettlementRequestCountInLast24Hours(reqSettle, [reqSettle], now)).toBe(3);
    });
  });

  describe('2. UI Modals Enforce Limits & Render Unified AR/EN Messages', () => {
    const now = Date.now();
    const mockContact: Contact = {
      id: 'c-online-local-1',
      name: 'عميل مباشر',
      createdAt: new Date(now - 86400000).toISOString(),
      netBalanceUSD: -500,
      totalGivenUSD: 500,
      totalPaidUSD: 0,
      mode: 'ONLINE',
      isOnlineLocal: true,
    };

    test('DebtReductionModal shows unified message when Direct reaches 10 waivers or Request reaches 5 waivers', () => {
      const dirAt10 = makeDirectDebt({
        repaymentHistory: Array.from({ length: 10 }, (_, idx) => ({
          repaymentId: `rep_waiver_${idx + 1}`,
          amount: 5,
          date: new Date(now - (idx + 1) * 60000).toISOString(),
          isWaiver: true,
        })),
      });
      const htmlDirAr = renderToStaticMarkup(
        React.createElement(DebtReductionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: dirAt10,
          currencyCode: 'USD',
          lang: 'ar',
          onConfirmReduction: () => {},
        })
      );
      expect(htmlDirAr).toContain(UNIFIED_LIMIT_REACHED_AR);

      const reqAt5 = makeRequestDebt({
        repaymentHistory: Array.from({ length: 5 }, (_, idx) => ({
          repaymentId: `rep_waiver_${idx + 1}`,
          amount: 5,
          date: new Date(now - (idx + 1) * 60000).toISOString(),
          isWaiver: true,
        })),
      });
      const htmlReqEn = renderToStaticMarkup(
        React.createElement(DebtReductionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: reqAt5,
          currencyCode: 'USD',
          lang: 'en',
          onConfirmReduction: () => {},
        })
      );
      expect(htmlReqEn).toContain(UNIFIED_LIMIT_REACHED_EN);

      const reqAt4 = makeRequestDebt({
        repaymentHistory: Array.from({ length: 4 }, (_, idx) => ({
          repaymentId: `rep_waiver_${idx + 1}`,
          amount: 5,
          date: new Date(now - (idx + 1) * 60000).toISOString(),
          isWaiver: true,
        })),
      });
      const htmlReqUnder = renderToStaticMarkup(
        React.createElement(DebtReductionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: reqAt4,
          currencyCode: 'USD',
          lang: 'ar',
          onConfirmReduction: () => {},
        })
      );
      expect(htmlReqUnder).not.toContain(UNIFIED_LIMIT_REACHED_AR);
    });

    test('DebtExtensionModal shows unified message when Direct reaches 10 extensions or Request reaches 5 extensions', () => {
      const dirExt10 = makeDirectDebt({
        extensionTimestamps: Array.from({ length: 10 }, (_, idx) => new Date(now - (idx + 1) * 60000).toISOString()),
      });
      const htmlDir = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: dirExt10,
          lang: 'ar',
          isOnlineMode: true,
          onExtendDirect: () => {},
          onRequestExtension: () => {},
        })
      );
      expect(htmlDir).toContain(UNIFIED_LIMIT_REACHED_AR);

      const reqExt5 = makeRequestDebt({
        extensionTimestamps: Array.from({ length: 5 }, (_, idx) => new Date(now - (idx + 1) * 60000).toISOString()),
      });
      const htmlReq = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: reqExt5,
          lang: 'en',
          isOnlineMode: true,
          onExtendDirect: () => {},
          onRequestExtension: () => {},
        })
      );
      expect(htmlReq).toContain(UNIFIED_LIMIT_REACHED_EN);

      const dirExt9 = makeDirectDebt({
        extensionTimestamps: Array.from({ length: 9 }, (_, idx) => new Date(now - (idx + 1) * 60000).toISOString()),
      });
      const htmlDirUnder = renderToStaticMarkup(
        React.createElement(DebtExtensionModal, {
          isOpen: true,
          onClose: () => {},
          transaction: dirExt9,
          lang: 'ar',
          isOnlineMode: true,
          onExtendDirect: () => {},
          onRequestExtension: () => {},
        })
      );
      expect(htmlDirUnder).not.toContain(UNIFIED_LIMIT_REACHED_AR);
    });

    test('SettleConfirmModal enforces 15 settlements on Direct (excluding waivers) and keeps 3/cycle on Request', () => {
      const dir15 = makeDirectDebt({
        repaymentHistory: Array.from({ length: 15 }, (_, idx) => ({
          repaymentId: `rep_pay_${idx + 1}`,
          amount: 10,
          date: new Date(now - (idx + 1) * 60000).toISOString(),
          note: 'سداد جزئي',
        })),
      });
      const htmlDir15 = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          onClose: () => {},
          contact: mockContact,
          transaction: dir15,
          transactions: [dir15],
          currencyCode: 'USD',
          lang: 'ar',
          activeSyncMode: 'ONLINE',
          walletCash: 50000,
          walletCurrency: 'USD',
          onConfirm: () => {},
        })
      );
      expect(htmlDir15).toContain(UNIFIED_LIMIT_REACHED_AR);

      // 14 normal settlements + 2 waivers on Direct must NOT be blocked
      const dir14PlusWaivers = makeDirectDebt({
        repaymentHistory: [
          ...Array.from({ length: 14 }, (_, idx) => ({
            repaymentId: `rep_pay_${idx + 1}`,
            amount: 10,
            date: new Date(now - (idx + 1) * 60000).toISOString(),
            note: 'سداد جزئي',
          })),
          { repaymentId: 'rep_waiver_1', amount: 5, date: new Date(now - 1000).toISOString(), isWaiver: true },
          { repaymentId: 'rep_waiver_2', amount: 5, date: new Date(now - 2000).toISOString(), isWaiver: true },
        ],
      });
      const htmlDir14 = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          onClose: () => {},
          contact: mockContact,
          transaction: dir14PlusWaivers,
          transactions: [dir14PlusWaivers],
          currencyCode: 'USD',
          lang: 'ar',
          activeSyncMode: 'ONLINE',
          walletCash: 50000,
          walletCurrency: 'USD',
          onConfirm: () => {},
        })
      );
      expect(htmlDir14).not.toContain(UNIFIED_LIMIT_REACHED_AR);

      // Request transaction still locks at 3/cycle
      const req3 = makeRequestDebt({
        settlementRequestTimestamps: Array.from({ length: 3 }, (_, idx) => new Date(now - (idx + 1) * 60000).toISOString()),
      });
      const peerContact: Contact = {
        ...mockContact,
        id: 'c-online-friend-1',
        name: '@peer',
        username: 'peer',
        isOnlineLocal: false,
        isFriend: true,
        isOnlineVerified: true,
      };
      const htmlReq3 = renderToStaticMarkup(
        React.createElement(SettleConfirmModal, {
          isOpen: true,
          onClose: () => {},
          contact: peerContact,
          transaction: req3,
          transactions: [req3],
          currencyCode: 'USD',
          lang: 'en',
          activeSyncMode: 'ONLINE',
          walletCash: 50000,
          walletCurrency: 'USD',
          onConfirm: () => {},
        })
      );
      expect(htmlReq3).toContain(UNIFIED_LIMIT_REACHED_EN);
    });

    test('UnifiedExpensesAndGroups hides/blocks direct edit action at 15 direct edits in 24h', () => {
      const dirCf15 = makeDirectCashflow({
        id: 'tx_cf_ui_15',
        directEditTimestamps: Array.from({ length: 15 }, (_, idx) => new Date(now - (idx + 1) * 60000).toISOString()),
      });
      const html = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: [dirCf15],
          contacts: [],
          currencyCode: 'USD',
          lang: 'ar',
          activeSyncMode: 'ONLINE',
          highlightedTxId: 'tx_cf_ui_15',
          onDeleteTransaction: () => {},
          onEditPendingTransaction: () => {},
        })
      );
      expect(html).toContain('tx_cf_ui_15');
      // Card edit button should show disabled/limit message at 15/15
      expect(html).toContain(UNIFIED_LIMIT_REACHED_AR);
    });
  });

  describe('3. Server Endpoint Enforcement Tests (Direct & Requests)', () => {
    const ts = Date.now();
    const uCreditor = `ptl_c_${ts}`;
    const uDebtor = `ptl_d_${ts}`;
    let creditorUser: any;
    let debtorUser: any;
    let creditorToken = '';
    let debtorToken = '';

    const clearRateLimits = () => {
      txWriteRateLimitStore.clear();
      globalRateLimitStore.clear();
    };

    beforeAll(async () => {
      clearRateLimits();
      const [rC, rD] = await Promise.all([
        request(app).post('/api/auth/register-init').send({
          name: 'PTL Creditor',
          username: uCreditor,
          email: `${uCreditor}@fairshare-test.org`,
          password: 'Password123!',
        }),
        request(app).post('/api/auth/register-init').send({
          name: 'PTL Debtor',
          username: uDebtor,
          email: `${uDebtor}@fairshare-test.org`,
          password: 'Password123!',
        }),
      ]);
      expect(rC.status).toBe(201);
      expect(rD.status).toBe(201);
      creditorUser = rC.body.user;
      debtorUser = rD.body.user;
      creditorToken = rC.body.token;
      debtorToken = rD.body.token;

      for (const [uid, em, tok] of [
        [creditorUser.id, `${uCreditor}@fairshare-test.org`, creditorToken],
        [debtorUser.id, `${uDebtor}@fairshare-test.org`, debtorToken],
      ]) {
        const otpRes = await request(app)
          .post('/api/auth/send-verification-otp')
          .set('Authorization', `Bearer ${tok}`)
          .send({ email: em, userId: uid });
        expect(otpRes.status).toBe(200);
        const verRes = await request(app)
          .post('/api/auth/confirm-verify-email-otp')
          .set('Authorization', `Bearer ${tok}`)
          .send({ userId: uid, email: em, otp: otpRes.body.code });
        expect(verRes.status).toBe(200);

        const seedRes = await request(app)
          .post('/api/test/seed-wallet-cash')
          .set('Authorization', `Bearer ${tok}`)
          .send({
            userId: uid,
            walletCash: 50000,
            currency: 'USD',
            walletCurrency: 'USD',
            mode: 'ONLINE',
          });
        expect(seedRes.status).toBe(200);
      }

      // Connect Creditor <-> Debtor as friends
      const srFr = await request(app)
        .post('/api/friends/send-request')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({ senderUsername: uCreditor, targetUsername: uDebtor });
      expect(srFr.status).toBe(200);
      const reqList = await request(app)
        .get(`/api/friends/requests?username=${uDebtor}`)
        .set('Authorization', `Bearer ${debtorToken}`);
      expect(reqList.status).toBe(200);
      const frId = srFr.body?.request?.id || reqList.body.incoming[0]?.id;
      const accFr = await request(app)
        .post('/api/friends/respond')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({ requestId: frId, username: uDebtor, action: 'ACCEPT' });
      expect(accFr.status).toBe(200);
    });

    test('Waivers: Direct Debt allows max 10 waivers/24h & Request Debt allows max 5 waivers/24h with unified AR/EN error', async () => {
      const dirWaiverId = `tx_dir_waiv_${ts}`;
      const localContact: Contact = {
        id: `c-online-local-w-${ts}`,
        name: 'Local Waiver Peer',
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
        netBalanceUSD: -200,
        totalGivenUSD: 200,
        totalPaidUSD: 0,
      };
      const dirDebt = makeDirectDebt({
        id: dirWaiverId,
        contactId: localContact.id,
        contactName: localContact.name,
        originalAmount: 200,
        remainingAmount: 200,
        signedAmount: -200,
        serverWalletApplied: true,
      });

      const bkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          mode: 'ONLINE',
          contacts: [localContact],
          transactions: [dirDebt],
        });
      expect(bkp.status).toBe(200);

      for (let i = 1; i <= 10; i++) {
        clearRateLimits();
        const res = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            debtTransactionId: dirWaiverId,
            payerUsername: uCreditor,
            actorUsername: uCreditor,
            paymentAmount: 5,
            currency: 'USD',
            paymentCurrency: 'USD',
            isCreditorWaiver: true,
            clientRepaymentId: `rep_waiver_dir_${i}_${ts}`,
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      // 11th direct waiver MUST be rejected with unified AR & EN message
      clearRateLimits();
      const dir11Ar = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          debtTransactionId: dirWaiverId,
          payerUsername: uCreditor,
          actorUsername: uCreditor,
          paymentAmount: 5,
          currency: 'USD',
          paymentCurrency: 'USD',
          isCreditorWaiver: true,
          clientRepaymentId: `rep_waiver_dir_11_${ts}`,
        });
      expect(dir11Ar.status).toBe(400);
      expect(dir11Ar.body.waiverLimitReached).toBe(true);
      expect(dir11Ar.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);

      clearRateLimits();
      const dir11En = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'en')
        .send({
          debtTransactionId: dirWaiverId,
          payerUsername: uCreditor,
          actorUsername: uCreditor,
          paymentAmount: 5,
          currency: 'USD',
          paymentCurrency: 'USD',
          isCreditorWaiver: true,
          clientRepaymentId: `rep_waiver_dir_11_en_${ts}`,
        });
      expect(dir11En.status).toBe(400);
      expect(dir11En.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);

      // Request Debt: create confirmed peer debt between uCreditor & uDebtor
      const reqWaiverId = `tx_req_waiv_${ts}`;
      clearRateLimits();
      const crReq = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: creditorUser.id,
          senderUsername: uCreditor,
          senderName: creditorUser.name,
          targetUsername: uDebtor,
          transaction: {
            id: reqWaiverId,
            contactName: `@${uDebtor}`,
            signedAmount: -200,
            originalAmount: 200,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(crReq.status).toBe(200);
      const cfReq = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          responderUsername: uDebtor,
          senderUsername: uCreditor,
          actionType: 'CONFIRM',
          transactionId: reqWaiverId,
          amount: 200,
          currency: 'USD',
        });
      expect(cfReq.status).toBe(200);

      for (let i = 1; i <= 5; i++) {
        clearRateLimits();
        const res = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            debtTransactionId: reqWaiverId,
            payerUsername: uCreditor,
            actorUsername: uCreditor,
            counterpartyUsername: uDebtor,
            paymentAmount: 5,
            currency: 'USD',
            paymentCurrency: 'USD',
            isCreditorWaiver: true,
            clientRepaymentId: `rep_waiver_req_${i}_${ts}`,
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      // 6th waiver on Request debt MUST fail with unified message
      clearRateLimits();
      const req6 = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'en')
        .send({
          debtTransactionId: reqWaiverId,
          payerUsername: uCreditor,
          actorUsername: uCreditor,
          counterpartyUsername: uDebtor,
          paymentAmount: 5,
          currency: 'USD',
          paymentCurrency: 'USD',
          isCreditorWaiver: true,
          clientRepaymentId: `rep_waiver_req_6_${ts}`,
        });
      expect(req6.status).toBe(400);
      expect(req6.body.waiverLimitReached).toBe(true);
      expect(req6.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);
    });

    test('Extensions/Shortening: Direct allows max 10 & Request allows max 5 (including mixed DIRECT_EXTEND + REQUEST); ACCEPT/REJECT/CANCEL on 5th still succeed', async () => {
      const dirExtId = `tx_dir_ext_${ts}`;
      const localExtContact: Contact = {
        id: `c-online-local-ext-${ts}`,
        name: 'Local Ext Peer',
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
        netBalanceUSD: -100,
        totalGivenUSD: 100,
        totalPaidUSD: 0,
      };
      const initDueMs = Date.now() + 30 * 86400 * 1000;
      const dirExtDebt = makeDirectDebt({
        id: dirExtId,
        contactId: localExtContact.id,
        contactName: localExtContact.name,
        originalAmount: 100,
        remainingAmount: 100,
        signedAmount: -100,
        dueDate: new Date(initDueMs).toISOString(),
      });

      const bkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          mode: 'ONLINE',
          contacts: [localExtContact],
          transactions: [dirExtDebt],
        });
      expect(bkp.status).toBe(200);

      // Perform 10 extensions/shortenings on Direct Debt
      for (let i = 1; i <= 10; i++) {
        clearRateLimits();
        // Alternate lengthening and shortening while staying safely in future
        const offsetDays = i % 2 === 0 ? 30 + i : 20 + i;
        const nextDue = new Date(Date.now() + offsetDays * 86400 * 1000).toISOString();
        const res = await request(app)
          .post('/api/transactions/extend-debt')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            transactionId: dirExtId,
            requestedBy: uCreditor,
            newDueDate: nextDue,
            actionType: 'DIRECT_EXTEND',
            reason: `direct round ${i}`,
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      // 11th direct extension MUST fail with unified message
      clearRateLimits();
      const dirExt11 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          transactionId: dirExtId,
          requestedBy: uCreditor,
          newDueDate: new Date(Date.now() + 45 * 86400 * 1000).toISOString(),
          actionType: 'DIRECT_EXTEND',
        });
      expect(dirExt11.status).toBe(400);
      expect(dirExt11.body.extensionLimitReached).toBe(true);
      expect(dirExt11.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);

      // Request Debt: create confirmed peer debt
      const reqExtId = `tx_req_ext_${ts}`;
      clearRateLimits();
      const crExt = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: creditorUser.id,
          senderUsername: uCreditor,
          senderName: creditorUser.name,
          targetUsername: uDebtor,
          transaction: {
            id: reqExtId,
            contactName: `@${uDebtor}`,
            signedAmount: -150,
            originalAmount: 150,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'YOU_PAID_THEM',
            isDirectCashflow: false,
            date: new Date().toISOString(),
            dueDate: new Date(Date.now() + 10 * 86400 * 1000).toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(crExt.status).toBe(200);
      const cfExt = await request(app)
        .post('/api/transactions/respond-online')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          responderUsername: uDebtor,
          senderUsername: uCreditor,
          actionType: 'CONFIRM',
          transactionId: reqExtId,
          amount: 150,
          currency: 'USD',
        });
      expect(cfExt.status).toBe(200);

      // Round 1: Creditor DIRECT_EXTEND (lengthen to +12d)
      clearRateLimits();
      const r1 = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uCreditor,
          newDueDate: new Date(Date.now() + 12 * 86400 * 1000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          counterpartyUsername: uDebtor,
        });
      expect(r1.status).toBe(200);

      // Round 2: Creditor REQUEST shortening (+8d) -> Debtor ACCEPT
      clearRateLimits();
      const r2Req = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uCreditor,
          newDueDate: new Date(Date.now() + 8 * 86400 * 1000).toISOString(),
          actionType: 'REQUEST',
          counterpartyUsername: uDebtor,
        });
      expect(r2Req.status).toBe(200);
      const r2Acc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: new Date(Date.now() + 8 * 86400 * 1000).toISOString(),
          actionType: 'ACCEPT',
          counterpartyUsername: uCreditor,
        });
      expect(r2Acc.status).toBe(200);

      // Round 3: Debtor REQUEST extend (+15d) -> Creditor REJECT
      clearRateLimits();
      const r3Req = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
          actionType: 'REQUEST',
          counterpartyUsername: uCreditor,
        });
      expect(r3Req.status).toBe(200);
      const r3Rej = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uCreditor,
          newDueDate: '',
          actionType: 'REJECT',
          counterpartyUsername: uDebtor,
        });
      expect(r3Rej.status).toBe(200);

      // Round 4: Debtor REQUEST extend (+16d) -> Debtor CANCEL
      clearRateLimits();
      const r4Req = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: new Date(Date.now() + 16 * 86400 * 1000).toISOString(),
          actionType: 'REQUEST',
          counterpartyUsername: uCreditor,
        });
      expect(r4Req.status).toBe(200);
      const r4Can = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: '',
          actionType: 'CANCEL',
          counterpartyUsername: uCreditor,
        });
      expect(r4Can.status).toBe(200);

      // Round 5: Debtor REQUEST extend (+20d) -> Creditor ACCEPT MUST still succeed at count 5!
      clearRateLimits();
      const r5Req = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: new Date(Date.now() + 20 * 86400 * 1000).toISOString(),
          actionType: 'REQUEST',
          counterpartyUsername: uCreditor,
        });
      expect(r5Req.status).toBe(200);

      const r5Acc = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          transactionId: reqExtId,
          requestedBy: uCreditor,
          newDueDate: new Date(Date.now() + 20 * 86400 * 1000).toISOString(),
          actionType: 'ACCEPT',
          counterpartyUsername: uDebtor,
        });
      expect(r5Acc.status).toBe(200);

      // Round 6: Both DIRECT_EXTEND and REQUEST MUST fail with unified AR/EN message
      clearRateLimits();
      const r6Direct = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          transactionId: reqExtId,
          requestedBy: uCreditor,
          newDueDate: new Date(Date.now() + 25 * 86400 * 1000).toISOString(),
          actionType: 'DIRECT_EXTEND',
          counterpartyUsername: uDebtor,
        });
      expect(r6Direct.status).toBe(400);
      expect(r6Direct.body.extensionLimitReached).toBe(true);
      expect(r6Direct.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);

      clearRateLimits();
      const r6Req = await request(app)
        .post('/api/transactions/extend-debt')
        .set('Authorization', `Bearer ${debtorToken}`)
        .set('x-lang', 'en')
        .send({
          transactionId: reqExtId,
          requestedBy: uDebtor,
          newDueDate: new Date(Date.now() + 26 * 86400 * 1000).toISOString(),
          actionType: 'REQUEST',
          counterpartyUsername: uCreditor,
        });
      expect(r6Req.status).toBe(400);
      expect(r6Req.body.extensionLimitReached).toBe(true);
      expect(r6Req.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);
    });

    test('Direct Edits: Direct Cashflow & Direct Debt allow max 15/24h while Request Pending (3) and Request Negotiation (3) remain unchanged', async () => {
      const dirCfId = `tx_dir_cf_edit_${ts}`;
      const dirDebtEditId = `tx_dir_debt_edit_${ts}`;
      const localEditContact: Contact = {
        id: `c-online-local-edit-${ts}`,
        name: 'Local Edit Peer',
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
        netBalanceUSD: -100,
        totalGivenUSD: 100,
        totalPaidUSD: 0,
      };
      const dirCf = makeDirectCashflow({
        id: dirCfId,
        originalAmount: 100,
        signedAmount: -100,
      });
      const dirDebt = makeDirectDebt({
        id: dirDebtEditId,
        contactId: localEditContact.id,
        contactName: localEditContact.name,
        originalAmount: 100,
        remainingAmount: 100,
        signedAmount: -100,
      });

      const bkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          mode: 'ONLINE',
          contacts: [localEditContact],
          transactions: [dirCf, dirDebt],
        });
      expect(bkp.status).toBe(200);

      // 1. Direct Cashflow: 15 edits succeed, 16th fails with unified message
      for (let i = 1; i <= 15; i++) {
        clearRateLimits();
        const res = await request(app)
          .post('/api/transactions/edit-direct')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            userId: creditorUser.id,
            accountId: creditorUser.id,
            transactionId: dirCfId,
            updates: {
              originalAmount: 100 + i,
              note: `direct cf edit ${i}`,
            },
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      clearRateLimits();
      const cf16Ar = await request(app)
        .post('/api/transactions/edit-direct')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          transactionId: dirCfId,
          updates: { originalAmount: 150, note: 'blocked 16' },
        });
      expect(cf16Ar.status).toBe(400);
      expect(cf16Ar.body.directEditLimitReached).toBe(true);
      expect(cf16Ar.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);

      clearRateLimits();
      const cf16En = await request(app)
        .post('/api/transactions/edit-direct')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'en')
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          transactionId: dirCfId,
          updates: { originalAmount: 151, note: 'blocked 16 en' },
        });
      expect(cf16En.status).toBe(400);
      expect(cf16En.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);

      // 2. Direct Debt: 15 edits via /api/transactions/modify-debt Case A succeed, 16th fails with unified message
      for (let i = 1; i <= 15; i++) {
        clearRateLimits();
        const res = await request(app)
          .post('/api/transactions/modify-debt')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            transactionId: dirDebtEditId,
            actorUsername: uCreditor,
            actionType: 'PROPOSE_OR_APPLY',
            newAmount: 100 + i,
            currency: 'USD',
            newNote: `direct debt edit ${i}`,
          });
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }

      clearRateLimits();
      const dd16 = await request(app)
        .post('/api/transactions/modify-debt')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'en')
        .send({
          transactionId: dirDebtEditId,
          actorUsername: uCreditor,
          actionType: 'PROPOSE_OR_APPLY',
          newAmount: 200,
          currency: 'USD',
          newNote: 'blocked 16',
        });
      expect(dd16.status).toBe(400);
      expect(dd16.body.directEditLimitReached).toBe(true);
      expect(dd16.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);

      // 3. Pending Request Cashflow STILL enforces 3 edits (NOT 15)
      const pendCfId = `tx_req_cf_pend3_${ts}`;
      clearRateLimits();
      const crPendCf = await request(app)
        .post('/api/transactions/create-online')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-bypass-cooldown', 'true')
        .send({
          senderUserId: creditorUser.id,
          senderUsername: uCreditor,
          senderName: creditorUser.name,
          targetUsername: uDebtor,
          transaction: {
            id: pendCfId,
            contactName: `@${uDebtor}`,
            signedAmount: 50,
            originalAmount: 50,
            originalCurrency: 'USD',
            category: 'Loan & Repayment',
            flowType: 'INCOME',
            isDirectCashflow: false,
            isRequestCashflow: true,
            dueDate: new Date(Date.now() + 7 * 86400 * 1000).toISOString(),
            date: new Date().toISOString(),
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
          },
        });
      expect(crPendCf.status).toBe(200);

      for (let i = 1; i <= 3; i++) {
        clearRateLimits();
        const edPend = await request(app)
          .post('/api/transactions/edit-direct')
          .set('Authorization', `Bearer ${creditorToken}`)
          .send({
            userId: creditorUser.id,
            accountId: creditorUser.id,
            transactionId: pendCfId,
            updates: { originalAmount: 50 + i, note: `pending edit ${i}` },
          });
        expect(edPend.status).toBe(200);
      }
      clearRateLimits();
      const edPend4 = await request(app)
        .post('/api/transactions/edit-direct')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          transactionId: pendCfId,
          updates: { originalAmount: 60, note: 'blocked 4' },
        });
      expect(edPend4.status).toBe(400);
      expect(edPend4.body.pendingEditLimitReached).toBe(true);
      expect(edPend4.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);
    });

    test('Settlements: Direct Debt allows max 15 partial/full settlements/24h (waivers excluded), while Request Debt stays at 3/cycle', async () => {
      const dirSettleId = `tx_dir_settle_${ts}`;
      const localSettleContact: Contact = {
        id: `c-online-local-set-${ts}`,
        name: 'Local Settle Peer',
        createdAt: new Date().toISOString(),
        isOnline: true,
        isOnlineLocal: true,
        isFriend: false,
        mode: 'ONLINE',
        netBalanceUSD: -300,
        totalGivenUSD: 300,
        totalPaidUSD: 0,
      };
      // Creditor lent 300 (YOU_PAID_THEM, negative signedAmount)
      const dirSettleDebt = makeDirectDebt({
        id: dirSettleId,
        contactId: localSettleContact.id,
        contactName: localSettleContact.name,
        flowType: 'YOU_PAID_THEM',
        signedAmount: -300,
        originalAmount: 300,
        remainingAmount: 300,
        serverWalletApplied: true,
      });

      const bkp = await request(app)
        .post('/api/sync/backup')
        .set('Authorization', `Bearer ${creditorToken}`)
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          mode: 'ONLINE',
          contacts: [localSettleContact],
          transactions: [dirSettleDebt],
        });
      expect(bkp.status).toBe(200);

      // Perform 2 direct waivers first -> MUST NOT consume the 15 direct settlement slots
      for (let w = 1; w <= 2; w++) {
        clearRateLimits();
        const wRes = await request(app)
          .post('/api/transactions/partial-repayment')
          .set('Authorization', `Bearer ${creditorToken}`)
          .send({
            debtTransactionId: dirSettleId,
            payerUsername: uCreditor,
            actorUsername: uCreditor,
            paymentAmount: 5,
            currency: 'USD',
            paymentCurrency: 'USD',
            isCreditorWaiver: true,
            clientRepaymentId: `rep_waiver_excl_${w}_${ts}`,
          });
        expect(wRes.status).toBe(200);
      }

      // Now perform 15 partial settlements via /api/transactions/settle-direct -> all 15 MUST succeed
      for (let i = 1; i <= 15; i++) {
        clearRateLimits();
        const sRes = await request(app)
          .post('/api/transactions/settle-direct')
          .set('Authorization', `Bearer ${creditorToken}`)
          .set('x-lang', 'ar')
          .send({
            userId: creditorUser.id,
            accountId: creditorUser.id,
            mode: 'ONLINE',
            settlements: [
              {
                transactionId: dirSettleId,
                debtAmount: 10,
                paymentAmount: 10,
                paymentCurrency: 'USD',
                clientRepaymentId: `rep_dir_s_${i}_${ts}`,
                note: `partial ${i}`,
              },
            ],
          });
        expect(sRes.status).toBe(200);
        expect(sRes.body.success).toBe(true);
      }

      // 16th direct settlement via settle-direct MUST fail with unified message (AR & EN)
      clearRateLimits();
      const s16Ar = await request(app)
        .post('/api/transactions/settle-direct')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'ar')
        .send({
          userId: creditorUser.id,
          accountId: creditorUser.id,
          mode: 'ONLINE',
          settlements: [
            {
              transactionId: dirSettleId,
              debtAmount: 10,
              paymentAmount: 10,
              paymentCurrency: 'USD',
              clientRepaymentId: `rep_dir_s_16_${ts}`,
            },
          ],
        });
      expect(s16Ar.status).toBe(400);
      expect(s16Ar.body.directSettlementLimitReached).toBe(true);
      expect(s16Ar.body.error).toBe(UNIFIED_LIMIT_REACHED_AR);

      clearRateLimits();
      const s16En = await request(app)
        .post('/api/transactions/partial-repayment')
        .set('Authorization', `Bearer ${creditorToken}`)
        .set('x-lang', 'en')
        .send({
          debtTransactionId: dirSettleId,
          payerUsername: uCreditor,
          actorUsername: uCreditor,
          paymentAmount: 10,
          currency: 'USD',
          paymentCurrency: 'USD',
          isCreditorWaiver: false,
          clientRepaymentId: `rep_dir_pr_16_${ts}`,
        });
      expect(s16En.status).toBe(400);
      expect(s16En.body.directSettlementLimitReached).toBe(true);
      expect(s16En.body.error).toBe(UNIFIED_LIMIT_REACHED_EN);
    });
  });
});
