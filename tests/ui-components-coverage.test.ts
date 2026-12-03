import React from 'react';
import { jest } from '@jest/globals';
import { renderToStaticMarkup } from 'react-dom/server';
import { SecurityLockScreen } from '../src/components/SecurityLockScreen.tsx';
import { PatternLock } from '../src/components/PatternLock.tsx';
import { PinKeypad } from '../src/components/PinKeypad.tsx';
import { NegotiateDebtModal } from '../src/components/NegotiateDebtModal.tsx';
import { SettleConfirmModal } from '../src/components/SettleConfirmModal.tsx';
import { DebtReductionModal } from '../src/components/DebtReductionModal.tsx';
import { LogoutConfirmModal } from '../src/components/LogoutConfirmModal.tsx';
import { VerificationConfirmModal } from '../src/components/VerificationConfirmModal.tsx';
import { BottomTabBar } from '../src/components/BottomTabBar.tsx';
import { ErrorBoundary } from '../src/components/ErrorBoundary.tsx';
import fs from 'node:fs';
import path from 'node:path';
import { PWAInstallBanner } from '../src/components/PWAInstallButton.tsx';
import { PendingOnlineBanner } from '../src/components/PendingOnlineBanner.tsx';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups.tsx';
import { ContactCardList } from '../src/components/ContactCardList.tsx';
import { computeDirectDeletionWalletCash } from '../src/utils/debtMatching.ts';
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
    expect(openHtml).toContain('peer_neg');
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
    expect(verConfirmBlockedHtml).toContain('تأكيد صحة المعلومات');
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
    expect(verRejectHtml).toContain('Reject &amp; Cancel Transaction');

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

  it('renders PendingOnlineBanner with unified header/titles/shaking yellow bell/clean note+category/unified action buttons and single OTP timer', () => {
    const store: Record<string, string> = {};
    if (typeof (global as any).localStorage === 'undefined') {
      (global as any).localStorage = {
        getItem: (k: string) => (k in store ? store[k] : null),
        setItem: (k: string, v: string) => { store[k] = String(v); },
        removeItem: (k: string) => { delete store[k]; },
        clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
        key: (i: number) => Object.keys(store)[i] ?? null,
        get length() { return Object.keys(store).length; },
      };
    }

    const nowIso = new Date().toISOString();
    const futureDue = new Date(Date.now() + 86400000 * 3).toISOString();
    const baseAuthUser = {
      id: 'u_me_banner',
      username: 'me_user',
      email: 'me@example.com',
      name: 'Me',
      emailVerified: true,
      createdAt: nowIso,
    };

    const debtNoTerm: Transaction = {
      id: 'tx_b_debt_noterm',
      contactName: '@ahmad2',
      senderUsername: 'ahmad2',
      targetUsername: 'me_user',
      note: '[معاملة من @ahmad2]',
      signedAmount: -50,
      originalAmount: 50,
      originalCurrency: 'USD',
      category: 'عام',
      date: nowIso,
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };

    const debtWithTerm: Transaction = {
      ...debtNoTerm,
      id: 'tx_b_debt_term',
      dueDate: futureDue,
      note: '[من @ahmad2] سلفة إيجار',
    };

    const debtOwedByYouWithTerm: Transaction = {
      ...debtNoTerm,
      id: 'tx_b_debt_lending_term',
      signedAmount: 75,
      originalAmount: 75,
      flowType: 'THEY_GAVE_YOU',
      dueDate: futureDue,
      note: '[من @ahmad2] قرض شخصي',
    };

    const settleClaim: Transaction = {
      ...debtNoTerm,
      id: 'tx_b_settle',
      category: 'Loan & Repayment',
      note: '[من @ahmad2] طلب تأكيد سداد الدين',
      signedAmount: 50,
    };

    const expenseWithTerm: Transaction = {
      ...debtNoTerm,
      id: 'tx_b_exp_term',
      isRequestCashflow: true,
      flowType: 'EXPENSE',
      dueDate: futureDue,
      note: '[معاملة من @ahmad2]',
    };

    const incomeNoTerm: Transaction = {
      ...debtNoTerm,
      id: 'tx_b_inc_noterm',
      isRequestCashflow: true,
      flowType: 'INCOME',
      signedAmount: 80,
      note: '[معاملة من @ahmad2]',
    };

    const extensionReq: Transaction = {
      id: 'tx_b_ext',
      contactName: '@ahmad2',
      senderUsername: 'me_user',
      targetUsername: 'ahmad2',
      signedAmount: -40,
      originalAmount: 40,
      originalCurrency: 'USD',
      category: 'عام',
      date: nowIso,
      dueDate: futureDue,
      mode: 'ONLINE',
      status: 'CONFIRMED',
      pendingExtension: {
        status: 'PENDING',
        requestedBy: 'ahmad2',
        requestedByRole: 'DEBTOR',
        newDueDate: new Date(Date.now() + 86400000 * 10).toISOString(),
        requestedAt: nowIso,
      },
    };

    const htmlAll = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [debtNoTerm, debtWithTerm, debtOwedByYouWithTerm, settleClaim, expenseWithTerm, incomeNoTerm, extensionReq],
        contacts: [],
        authUser: baseAuthUser,
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onAcceptExtension: () => {},
        onRejectExtension: () => {},
      })
    );

    // Header & removed sort hint
    expect(htmlAll).toContain('الطلبات المعلقة');
    expect(htmlAll).not.toContain('الطلبات المعلقة للبت');
    expect(htmlAll).not.toContain('مرتبة من الأحدث إلى الأقدم');

    // No pulsing status dots anywhere on incoming cards
    expect(htmlAll).not.toContain('animate-ping');

    // Shaking yellow bell icon on incoming cards
    expect(htmlAll).toContain('animate-bell-ring');
    expect(htmlAll).toContain('text-amber-500');

    // Transaction-specific dynamic titles & no legacy generic titles
    expect(htmlAll).toContain('طلب اقتراض منك دون أجل');
    expect(htmlAll).toContain('طلب اقتراض منك بأجل');
    expect(htmlAll).toContain('طلب إقراضك بأجل');
    expect(htmlAll).toContain('طلب منك سداد الدين');
    expect(htmlAll).toContain('طلب منك مصروف بأجل');
    expect(htmlAll).toContain('طلب منك عائد دون أجل');
    expect(htmlAll).not.toContain('طلب اعتماد معاملة مالية واردة (أونلاين)');
    expect(htmlAll).not.toContain('طلب تأكيد استلام سداد دين (أونلاين)');
    expect(htmlAll).not.toContain('طلب اعتماد تسجيل مصروف (أونلاين)');
    expect(htmlAll).not.toContain('طلب اعتماد تسجيل عوائد (أونلاين)');

    // [معاملة من @ahmad2] and [من @ahmad2] stripped, category عام preserved
    expect(htmlAll).not.toContain('[معاملة من @ahmad2]');
    expect(htmlAll).not.toContain('[من @ahmad2]');
    expect(htmlAll).toContain('سلفة إيجار • عام');
    expect(htmlAll).toContain('>عام<');

    // Unified button labels & ensure Negotiate is NOT added to settlement / cashflow / extension cards
    const settleOnlyHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [settleClaim, expenseWithTerm, extensionReq],
        contacts: [],
        authUser: baseAuthUser,
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
        onAcceptExtension: () => {},
        onRejectExtension: () => {},
      })
    );
    expect(settleOnlyHtml).toContain('>قبول<');
    expect(settleOnlyHtml).toContain('>رفض<');
    expect(settleOnlyHtml).not.toContain('>مفاوضة<');
    expect(settleOnlyHtml).not.toContain('موافقة على التمديد');
    expect(settleOnlyHtml).not.toContain('رفض التمديد');
    expect(settleOnlyHtml).not.toContain('تأكيد استلام المبلغ وتصفية الدين');
    expect(settleOnlyHtml).not.toContain('قبول واعتماد المعاملة');

    // Normal debt still retains Negotiate button
    const debtOnlyHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [debtNoTerm],
        contacts: [],
        authUser: baseAuthUser,
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
      })
    );
    expect(debtOnlyHtml).toContain('>قبول<');
    expect(debtOnlyHtml).toContain('>مفاوضة<');
    expect(debtOnlyHtml).toContain('>رفض<');

    // Outgoing cards use concise titles with بأجل / دون أجل and no legacy verbose waiting text
    const outExpenseTerm: Transaction = {
      id: 'tx_out_exp_term',
      contactName: '@ahmad2',
      senderUsername: 'me_user',
      targetUsername: 'ahmad2',
      signedAmount: -35,
      originalAmount: 35,
      originalCurrency: 'USD',
      category: 'عام',
      date: nowIso,
      dueDate: futureDue,
      isRequestCashflow: true,
      flowType: 'EXPENSE',
      status: 'PENDING_APPROVAL',
      mode: 'ONLINE',
    };
    const outIncomeNoTerm: Transaction = {
      ...outExpenseTerm,
      id: 'tx_out_inc_noterm',
      signedAmount: 60,
      originalAmount: 60,
      dueDate: undefined,
      flowType: 'INCOME',
    };
    const outLendTerm: Transaction = {
      ...outExpenseTerm,
      id: 'tx_out_lend_term',
      isRequestCashflow: false,
      flowType: 'YOU_PAID_THEM',
    };
    const outHtml = renderToStaticMarkup(
      React.createElement(PendingOnlineBanner, {
        transactions: [outExpenseTerm, outIncomeNoTerm, outLendTerm],
        contacts: [],
        authUser: baseAuthUser,
        currencyCode: 'USD',
        lang: 'ar',
        onVerifyTransaction: () => {},
      })
    );
    expect(outHtml).toContain('طلب مصروف بأجل');
    expect(outHtml).toContain('طلب عائد دون أجل');
    expect(outHtml).toContain('طلب إقراض بأجل');
    expect(outHtml).not.toContain('أرسلته (بانتظار موافقة الطرف الآخر)');
    expect(outHtml).not.toContain('معاملة دين أرسلتها');

    // AccountSecurityView has no duplicate inline "⏱ 00:" OTP countdown badges
    const accSecSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AccountSecurityView.tsx'), 'utf8');
    expect(accSecSrc).not.toContain('⏱ 00:');
  });

  it('removes peer-request badge, shows clean cancelled/rejected messages, stops due-date timers, and enables delete for both parties', () => {
    const nowIso = new Date().toISOString();
    const futureDue = new Date(Date.now() + 86400000 * 5).toISOString();

    const cancelledDatedCashflow: Transaction = {
      id: 'tx_ui_cancel_1',
      contactId: 'cnt_ahmad2',
      contactName: '@ahmad2',
      senderUsername: 'me_user',
      targetUsername: 'ahmad2',
      signedAmount: -100,
      originalAmount: 100,
      originalCurrency: 'USD',
      flowType: 'EXPENSE',
      isRequestCashflow: true,
      requestCashflowKind: 'EXPENSE',
      isImmutable: true,
      category: 'General',
      dueDate: futureDue,
      date: nowIso,
      status: 'REJECTED',
      canceledBy: 'me_user',
      rejectedBy: 'me_user',
      rejectionReason: 'ملغاة بواسطة صاحب المعاملة',
      mode: 'ONLINE',
    };

    const rejectedDatedDebt: Transaction = {
      id: 'tx_ui_reject_1',
      contactId: 'cnt_ahmad2',
      contactName: '@ahmad2',
      senderUsername: 'me_user',
      targetUsername: 'ahmad2',
      signedAmount: -250,
      originalAmount: 250,
      originalCurrency: 'USD',
      flowType: 'YOU_PAID_THEM',
      isImmutable: true,
      category: 'Loan',
      dueDate: futureDue,
      date: nowIso,
      status: 'REJECTED',
      rejectedBy: 'ahmad2',
      confirmedBy: 'ahmad2',
      rejectionReason: 'مرفوضة من الطرف الآخر',
      mode: 'ONLINE',
    };

    const htmlCancelSender = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [cancelledDatedCashflow],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        highlightedTxId: cancelledDatedCashflow.id,
      })
    );

    // 1. Peer Request (Non-debt) badge removed
    expect(htmlCancelSender).not.toContain('طلب متبادل (غير دين)');
    // 2. Cancelled message is ONLY "المعاملة تم إلغائها من طرفك" (no official rejection boilerplate)
    expect(htmlCancelSender).toContain('المعاملة تم إلغائها من طرفك');
    expect(htmlCancelSender).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(htmlCancelSender).not.toContain('سبب الرفض');
    expect(htmlCancelSender).not.toContain('رُفِضت بواسطة');
    // 3. Countdown timer stopped completely -> no remaining/overdue countdown text, no pulse, date displayed
    expect(htmlCancelSender).not.toContain('متبقي');
    expect(htmlCancelSender).not.toContain('متأخر');
    expect(htmlCancelSender).not.toContain('animate-pulse');
    expect(htmlCancelSender).toContain('التاريخ:');
    // 4. Delete button enabled (not disabled)
    expect(htmlCancelSender).toContain('حذف المعاملة');
    expect(htmlCancelSender).not.toContain('cursor-not-allowed');

    // Rejected by peer (@ahmad2)
    const htmlRejectedPeer = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejectedDatedDebt],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'me_user',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejectedDatedDebt.id,
      })
    );
    expect(htmlRejectedPeer).toContain('قام @ahmad2 برفض طلبك');
    expect(htmlRejectedPeer).not.toContain('المعاملة مرفوضة رسمياً من الطرفين');
    expect(htmlRejectedPeer).not.toContain('رُفِضت بواسطة');
    expect(htmlRejectedPeer).not.toContain('متبقي');
    expect(htmlRejectedPeer).not.toContain('متأخر');
    expect(htmlRejectedPeer).not.toContain('animate-pulse');
    expect(htmlRejectedPeer).not.toContain('cursor-not-allowed');

    // Recipient deleting/viewing rejected transaction also has enabled delete button
    const htmlRejectedAsRecipient = renderToStaticMarkup(
      React.createElement(UnifiedExpensesAndGroups, {
        transactions: [rejectedDatedDebt],
        currencyCode: 'USD',
        lang: 'ar',
        onDeleteTransaction: () => {},
        currentUsername: 'ahmad2',
        activeSyncMode: 'ONLINE',
        highlightedTxId: rejectedDatedDebt.id,
      })
    );
    expect(htmlRejectedAsRecipient).toContain('تم رفض الطلب من طرفك');
    expect(htmlRejectedAsRecipient).not.toContain('cursor-not-allowed');

    // ContactCardList also stops countdown timer and renders only formatted date on rejected/cancelled txs
    const contactObj: Contact = {
      id: 'cnt_ahmad2',
      name: '@ahmad2',
      username: 'ahmad2',
      isFriend: true,
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
      createdAt: nowIso,
      mode: 'ONLINE',
    };
    const contactHtml = renderToStaticMarkup(
      React.createElement(ContactCardList, {
        contacts: [contactObj],
        transactions: [rejectedDatedDebt, cancelledDatedCashflow],
        currencyCode: 'USD',
        lang: 'ar',
        onQuickSettle: () => {},
        onShareWhatsApp: () => {},
        onOpenQuickInputForContact: () => {},
        onUpdateContact: () => {},
        onDeleteContact: () => {},
        onArchiveContact: () => {},
        initialExpandedContactId: contactObj.id,
      })
    );
    expect(contactHtml).not.toContain('متبقي');
    expect(contactHtml).not.toContain('متأخر');

    // Wallet sufficiency check never blocks deleting cancelled or rejected inflows even when walletCash is 0
    const cancelledIncome: Transaction = {
      ...cancelledDatedCashflow,
      flowType: 'INCOME',
      signedAmount: 500,
      originalAmount: 500,
    };
    const delCheck = computeDirectDeletionWalletCash({
      tx: cancelledIncome,
      currentCash: 0,
      walletCurrency: 'USD',
    });
    expect(delCheck.allowed).toBe(true);
    expect(delCheck.nextCash).toBe(0);
  });
});
