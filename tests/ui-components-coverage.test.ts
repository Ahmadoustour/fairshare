import React from 'react';
import { jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server';
import { SecurityLockScreen } from '../src/components/SecurityLockScreen.tsx';
import { PatternLock } from '../src/components/PatternLock.tsx';
import { PinKeypad } from '../src/components/PinKeypad.tsx';
import { NegotiateDebtModal } from '../src/components/NegotiateDebtModal.tsx';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal.tsx';
import { DebtReductionModal } from '../src/components/DebtReductionModal.tsx';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups.tsx';
import { LogoutConfirmModal } from '../src/components/LogoutConfirmModal.tsx';
import { VerificationConfirmModal } from '../src/components/VerificationConfirmModal.tsx';
import { BottomTabBar } from '../src/components/BottomTabBar.tsx';
import { ErrorBoundary } from '../src/components/ErrorBoundary.tsx';
import { PWAInstallBanner } from '../src/components/PWAInstallButton.tsx';
import { Contact, Transaction } from '../src/types/index.ts';
import { calculateNetBalance } from '../src/utils/smartParser.ts';

if (typeof (global as any).sessionStorage === 'undefined') {
  const sessStore: Record<string, string> = {};
  (global as any).sessionStorage = {
    getItem: (key: string) => (key in sessStore ? sessStore[key] : null),
    setItem: (key: string, value: string) => { sessStore[key] = String(value); },
    removeItem: (key: string) => { delete sessStore[key]; },
    clear: () => { Object.keys(sessStore).forEach((k) => delete sessStore[k]); },
  };
}

describe('UI Components Render & Guard Verification Suite', () => {
  beforeEach(() => {
    (global as any).sessionStorage.clear();
  });

  it('renders SecurityLockScreen, PinKeypad, and PatternLock accurately across PIN, Pattern, Error, and Biometric modes', () => {
    const pinLockHtml = renderToStaticMarkup(
      React.createElement(SecurityLockScreen, {
        security: {
          isEnabled: true,
          method: 'pin',
          pinCode: '5678',
          patternPath: [],
          biometricsEnabled: true,
          hideBalances: false,
        },
        lang: 'ar',
        onUnlock: () => {},
        onResetSecurity: () => {},
      })
    );
    expect(pinLockHtml).toContain('حسابك مقفل بأمان');
    expect(pinLockHtml).toContain('اكتب الكود لفتح حسابك');
    expect(pinLockHtml).toContain('ABC');
    expect(pinLockHtml).toContain('هل نسيت الرمز أو النمط؟');

    const patternLockHtml = renderToStaticMarkup(
      React.createElement(SecurityLockScreen, {
        security: {
          isEnabled: true,
          method: 'pattern',
          pinCode: '',
          patternPath: [0, 1, 2, 5],
          biometricsEnabled: true,
          hideBalances: true,
        },
        lang: 'en',
        onUnlock: () => {},
        onResetSecurity: () => {},
      })
    );
    expect(patternLockHtml).toContain('Account Securely Locked');
    expect(patternLockHtml).toContain('Draw pattern to unlock your account');
    expect(patternLockHtml).toContain('Unlock with Fingerprint');
    expect(patternLockHtml).toContain('<svg');

    const keypadErrHtml = renderToStaticMarkup(
      React.createElement(PinKeypad, {
        pin: '123',
        maxDigits: 4,
        onKeyPress: () => {},
        onDelete: () => {},
        onBiometric: () => {},
        showBiometric: true,
        isError: true,
        lang: 'en',
      })
    );
    expect(keypadErrHtml).toContain('bg-rose-500');
    expect(keypadErrHtml).toContain('WXYZ');

    const patternDirectHtml = renderToStaticMarkup(
      React.createElement(PatternLock, {
        onComplete: () => {},
        isError: false,
        disabled: true,
        size: 280,
      })
    );
    expect(patternDirectHtml).toContain('width="280" height="280"');
    expect(patternDirectHtml).toContain('patternGlow');
    expect((patternDirectHtml.match(/width:52px/g) || []).length).toBe(9);

    const patternErrHtml = renderToStaticMarkup(
      React.createElement(PatternLock, {
        onComplete: () => {},
        isError: true,
        size: 280,
      })
    );
    expect(patternErrHtml).toContain('animate-shake');
  });

  it('renders NegotiateDebtModal with rolling 24h round counter, wallet sufficiency check, and 3-round limit block', () => {
    const baseTx: Transaction = {
      id: 'tx_neg_ui_1',
      contactName: '@peer_neg',
      senderUsername: 'cred_user',
      targetUsername: 'peer_neg',
      signedAmount: -100,
      originalAmount: 100,
      remainingAmount: 100,
      originalCurrency: 'USD',
      category: 'Loan',
      flowType: 'YOU_PAID_THEM',
      date: new Date().toISOString(),
      mode: 'ONLINE',
      status: 'CONFIRMED',
      amountModificationHistory: [
        {
          modifiedBy: 'peer_neg',
          modifiedByRole: 'DEBTOR',
          previousAmount: 90,
          newAmount: 100,
          deltaAmount: 10,
          currency: 'USD',
          modifiedAt: new Date().toISOString(),
          status: 'ACCEPTED',
        },
      ],
    };

    const closedHtml = renderToStaticMarkup(
      React.createElement(NegotiateDebtModal, {
        isOpen: false,
        onClose: () => {},
        transaction: baseTx,
        currencyCode: 'USD',
        lang: 'ar',
        onProposeNegotiation: () => {},
        currentUsername: 'cred_user',
        walletCash: 500,
        walletCurrency: 'USD',
      })
    );
    expect(closedHtml).toBe('');

    const openHtml = renderToStaticMarkup(
      React.createElement(NegotiateDebtModal, {
        isOpen: true,
        onClose: () => {},
        transaction: baseTx,
        currencyCode: 'USD',
        lang: 'ar',
        onProposeNegotiation: () => {},
        currentUsername: 'cred_user',
        walletCash: 500,
        walletCurrency: 'USD',
      })
    );
    expect(openHtml).toContain('مفاوضة على المبلغ');
    expect(openHtml).toContain('إرسال عرض التفاوض');
    expect(openHtml).toContain('إغلاق');
    expect(openHtml).not.toContain('اقتراح تعديل المبلغ');
    expect(openHtml).toContain('100');

    // Limit reached state (3/3 rounds in last 24h) must disable submission & show unified Arabic limit message
    const nowIso = new Date().toISOString();
    const maxedTx: Transaction = {
      ...baseTx,
      negotiationTimestamps: [
        new Date(Date.now() - 3000).toISOString(),
        new Date(Date.now() - 2000).toISOString(),
        nowIso,
      ],
      amountModificationHistory: undefined,
    };
    const maxedHtml = renderToStaticMarkup(
      React.createElement(NegotiateDebtModal, {
        isOpen: true,
        onClose: () => {},
        transaction: maxedTx,
        currencyCode: 'USD',
        lang: 'ar',
        onProposeNegotiation: () => {},
        currentUsername: 'cred_user',
        walletCash: 500,
        walletCurrency: 'USD',
      })
    );
    expect(maxedHtml).toContain('disabled');
    expect(maxedHtml).toContain('٢٤ ساعة');
  });

  it('renders SettleConfirmModal with wallet sufficiency guard (disabled when cash < debt, enabled when sufficient) and mutual offset UI', () => {
    const creditorContact: Contact = {
      id: 'cnt_settle_1',
      name: '@creditor_peer',
      username: 'creditor_peer',
      isFriend: true,
      netBalanceUSD: 150,
      totalGivenUSD: 0,
      totalPaidUSD: 150,
      createdAt: new Date().toISOString(),
    };
    const borrowedTx: Transaction = {
      id: 'tx_borrowed_ui_1',
      contactId: creditorContact.id,
      contactName: creditorContact.name,
      senderUsername: 'creditor_peer',
      targetUsername: 'me_user',
      signedAmount: 150,
      originalAmount: 150,
      remainingAmount: 150,
      originalCurrency: 'USD',
      flowType: 'THEY_GAVE_YOU',
      category: 'Loan',
      date: new Date().toISOString(),
      mode: 'ONLINE',
      status: 'CONFIRMED',
    };
    const netOwe = calculateNetBalance(creditorContact.id, creditorContact.name, [borrowedTx], 'USD', true);

    // Insufficient wallet cash ($20 < $150) -> warning banner + disabled button
    const blockedHtml = renderToStaticMarkup(
      React.createElement(SettleConfirmModal, {
        isOpen: true,
        contact: creditorContact,
        netBalance: netOwe,
        transactions: [borrowedTx],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        walletCash: 20,
        walletCurrency: 'USD',
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(blockedHtml).toContain('رصيد المحفظة غير كافٍ');
    expect(blockedHtml).toContain('disabled');

    // Sufficient wallet cash ($300 >= $150) -> ready to settle
    const allowedHtml = renderToStaticMarkup(
      React.createElement(SettleConfirmModal, {
        isOpen: true,
        contact: creditorContact,
        netBalance: netOwe,
        transactions: [borrowedTx],
        currencyCode: 'USD',
        lang: 'ar',
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        walletCash: 300,
        walletCurrency: 'USD',
        onClose: () => {},
        onConfirm: () => {},
      })
    );
    expect(allowedHtml).not.toContain('رصيد المحفظة غير كافٍ لإتمام السداد');
    expect(allowedHtml).toContain('تأكيد السداد');
  });

  it('renders DebtReductionModal, VerificationConfirmModal, LogoutConfirmModal, BottomTabBar, ErrorBoundary, and PWAInstallBanner properly', () => {
    const debtTx: Transaction = {
      id: 'tx_red_ui_1',
      contactName: '@debtor_peer',
      senderUsername: 'me_user',
      targetUsername: 'debtor_peer',
      signedAmount: -200,
      originalAmount: 200,
      remainingAmount: 200,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      category: 'Loan',
      date: new Date().toISOString(),
      mode: 'ONLINE',
      status: 'CONFIRMED',
    };

    const redHtml = renderToStaticMarkup(
      React.createElement(DebtReductionModal, {
        isOpen: true,
        transaction: debtTx,
        currencyCode: 'USD',
        lang: 'ar',
        onClose: () => {},
        onConfirmReduction: () => {},
      })
    );
    expect(redHtml).toContain('200');
    expect(redHtml).toContain('debtor_peer');
    expect(redHtml).toContain('تخفيض المبلغ');
    expect(redHtml).toContain('مبلغ المتنازل عنه:');
    expect(redHtml).not.toContain('التنازل أو التخفيض من طرف الدائن');
    expect(redHtml).not.toContain('تنازل كامل (إبراء ذمة)');
    expect(redHtml).not.toContain('تخفيض جزء من الدين');

    // UnifiedExpensesAndGroups: friend debt places logs, settle, extend BEFORE remind & waive; 24h creation guard disables remind until >=24h; local direct debt keeps waive
    const friendPeerContact: Contact = {
      id: 'c-online-debtor_peer',
      name: 'Nickname Debtor',
      username: 'debtor_peer',
      isFriend: true,
      netBalanceUSD: -200,
      totalGivenUSD: 200,
      totalPaidUSD: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const oldFriendDebtTx: Transaction = {
      ...debtTx,
      contactId: friendPeerContact.id,
      contactName: friendPeerContact.name,
      dueDate: new Date(Date.now() + 7 * 86400000).toISOString(),
      createdAt: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
      date: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString(),
      repaymentHistory: [
        {
          id: 'rep_ui_1',
          amount: 20,
          currency: 'USD',
          usdAmount: 20,
          paidAt: '2026-01-02T00:00:00.000Z',
          isWaiver: true,
        },
      ],
    };
    const friendFeedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [oldFriendDebtTx],
        contacts: [friendPeerContact],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        onSettleSingleTransaction: () => {},
        onOpenExtendModal: () => {},
        onOpenDebtReductionModal: () => {},
        onDirectSendReminder: () => {},
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        highlightedTxId: oldFriendDebtTx.id,
      })
    );
    const logsIdx = friendFeedHtml.indexOf('سجل التعديلات وتمديد المهلة والدفع');
    const settleBtnIdx = friendFeedHtml.indexOf('<span>طلب تأكيد السداد</span>');
    const extendBtnIdx = friendFeedHtml.indexOf('<span>تمديد المهلة</span>');
    const remindBtnIdx = friendFeedHtml.indexOf('<span>تذكير</span>');
    const waiveBtnIdx = friendFeedHtml.indexOf('<span>تنازل</span>');
    expect(logsIdx).toBeGreaterThan(-1);
    expect(settleBtnIdx).toBeGreaterThan(logsIdx);
    expect(extendBtnIdx).toBeGreaterThan(settleBtnIdx);
    expect(remindBtnIdx).toBeGreaterThan(extendBtnIdx);
    expect(waiveBtnIdx).toBeGreaterThan(remindBtnIdx);

    // Newly created friend debt (<24h) has Remind button disabled with 24h tooltip
    const freshFriendDebtTx: Transaction = {
      ...oldFriendDebtTx,
      id: 'tx_red_ui_fresh',
      createdAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      date: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    };
    const freshFeedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [freshFriendDebtTx],
        contacts: [friendPeerContact],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        onSettleSingleTransaction: () => {},
        onOpenExtendModal: () => {},
        onOpenDebtReductionModal: () => {},
        onDirectSendReminder: () => {},
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        highlightedTxId: freshFriendDebtTx.id,
      })
    );
    expect(freshFeedHtml).toContain('يمكن إرسال التذكير بعد مرور 24 ساعة من إنشاء المعاملة');

    // Local direct debt keeps direct settlement and Waive button
    const localContact: Contact = {
      id: 'c-online-local-1',
      name: 'Local Friend',
      isOnlineLocal: true,
      netBalanceUSD: -100,
      totalGivenUSD: 100,
      totalPaidUSD: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const localDirectTx: Transaction = {
      id: 'tx_local_waive_1',
      contactId: localContact.id,
      contactName: localContact.name,
      signedAmount: -100,
      originalAmount: 100,
      remainingAmount: 100,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      isDirectDebt: true,
      category: 'Loan',
      date: '2026-01-01T00:00:00.000Z',
      mode: 'ONLINE',
      status: 'CONFIRMED',
    };
    const localFeedHtml = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [localDirectTx],
        contacts: [localContact],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        onSettleSingleTransaction: () => {},
        onOpenDebtReductionModal: () => {},
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        highlightedTxId: localDirectTx.id,
      })
    );
    expect(localFeedHtml).toContain('<span>تأكيد السداد</span>');
    expect(localFeedHtml).toContain('تنازل');
    expect(localFeedHtml).not.toContain('<span>تذكير</span>');

    // VerificationConfirmModal: CONFIRM outflow exceeding wallet cash vs REJECT flow
    const outflowPendingTx: Transaction = {
      ...debtTx,
      id: 'tx_ver_ui_1',
      senderUsername: 'debtor_peer',
      targetUsername: 'me_user',
      flowType: 'YOU_PAID_THEM',
      signedAmount: -120,
      originalAmount: 120,
      status: 'PENDING_APPROVAL',
    };
    const verConfirmBlockedHtml = renderToStaticMarkup(
      React.createElement(VerificationConfirmModal, {
        isOpen: true,
        onClose: () => {},
        transaction: outflowPendingTx,
        actionType: 'CONFIRM',
        onExecute: () => {},
        currencyCode: 'USD',
        lang: 'ar',
        currentWalletCash: 50,
        walletCurrency: 'USD',
      })
    );
    expect(verConfirmBlockedHtml).toContain('الموافقة على طلب القرض');
    expect(verConfirmBlockedHtml).toContain('الموافقة على الطلب');
    expect(verConfirmBlockedHtml).toContain('إغلاق');
    expect(verConfirmBlockedHtml).toContain('disabled');

    const verRejectHtml = renderToStaticMarkup(
      React.createElement(VerificationConfirmModal, {
        isOpen: true,
        onClose: () => {},
        transaction: outflowPendingTx,
        actionType: 'REJECT',
        onExecute: () => {},
        currencyCode: 'USD',
        lang: 'en',
        currentWalletCash: 50,
        walletCurrency: 'USD',
      })
    );
    expect(verRejectHtml).toContain('Reject Loan Request');
    expect(verRejectHtml).toContain('Reject Request');
    expect(verRejectHtml).toContain('Close');

    // LogoutConfirmModal
    const logoutHtml = renderToStaticMarkup(
      React.createElement(LogoutConfirmModal, {
        isOpen: true,
        onClose: () => {},
        onConfirm: () => {},
        lang: 'ar',
        userName: 'Ahmad',
      })
    );
    expect(logoutHtml).toContain('Ahmad');
    expect(logoutHtml).toContain('الحساب الحالي');

    // BottomTabBar with pending badge count
    const tabBarHtml = renderToStaticMarkup(
      React.createElement(BottomTabBar, {
        activeTab: 'FEED',
        onTabChange: () => {},
        onOpenQuickInput: () => {},
        lang: 'ar',
        pendingCount: 7,
      })
    );
    expect(tabBarHtml).toContain('>7<');

    // ErrorBoundary: healthy children & error fallback state
    const healthyEbHtml = renderToStaticMarkup(
      React.createElement(ErrorBoundary, null, React.createElement('div', null, 'SafeChild'))
    );
    expect(healthyEbHtml).toContain('SafeChild');

    expect(ErrorBoundary.getDerivedStateFromError(new Error('Boom UI'))).toEqual({
      hasError: true,
      error: expect.objectContaining({ message: 'Boom UI' }),
    });

    // PWAInstallBanner: clean empty render when not installable in non-browser SSR
    const pwaHtml = renderToStaticMarkup(React.createElement(PWAInstallBanner, { lang: 'ar' }));
    expect(pwaHtml).toBe('');
  });

  it('renders PWAInstallBanner install prompt UI in Arabic and English when installable or on iOS, and hides when already installed', async () => {
    let mockPwaState = {
      isInstallable: true,
      isInstalled: false,
      isIOS: false,
      install: async () => true,
    };
    try {
      jest.resetModules();
      jest.unstable_mockModule('../src/hooks/usePWAInstall.ts', () => ({
        usePWAInstall: () => mockPwaState,
      }));
      const [{ default: DynReact }, { renderToStaticMarkup: dynRender }, { PWAInstallBanner: MockedPWAInstallBanner }] =
        await Promise.all([
          import('react'),
          import('react-dom/server'),
          import('../src/components/PWAInstallButton.tsx'),
        ]);

      const arInstallHtml = dynRender(DynReact.createElement(MockedPWAInstallBanner, { lang: 'ar' }));
      expect(arInstallHtml).toContain('تثبيت FairShare كبرنامج');
      expect(arInstallHtml).toContain('مجاناً');
      expect(arInstallHtml).toContain('تثبيت');
      expect(arInstallHtml).toContain('إغلاق');

      mockPwaState = {
        isInstallable: false,
        isInstalled: false,
        isIOS: true,
        install: async () => false,
      };
      const enIosHtml = dynRender(DynReact.createElement(MockedPWAInstallBanner, { lang: 'en' }));
      expect(enIosHtml).toContain('Install FairShare as an App');
      expect(enIosHtml).toContain('Free');
      expect(enIosHtml).toContain('Install');
      expect(enIosHtml).toContain('Dismiss');

      mockPwaState = {
        isInstallable: true,
        isInstalled: true,
        isIOS: false,
        install: async () => true,
      };
      expect(dynRender(DynReact.createElement(MockedPWAInstallBanner, { lang: 'en' }))).toBe('');
    } finally {
      jest.resetModules();
    }
  });
});
