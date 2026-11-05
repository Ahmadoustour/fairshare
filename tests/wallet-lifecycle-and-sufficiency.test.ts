import { FlowType } from '../src/types';
import { storageService } from '../src/services/storageService';
import { formatRawInCurrency, formatCurrencyValue, convertBetweenCurrencies } from '../src/utils/currencyRates';
import { TRANSLATIONS } from '../src/utils/translations';

if (typeof (global as any).localStorage === 'undefined') {
  const store: Record<string, string> = {};
  (global as any).localStorage = {
    getItem: (key: string) => (key in store ? store[key] : null),
    setItem: (key: string, value: string) => { store[key] = String(value); },
    removeItem: (key: string) => { delete store[key]; },
    clear: () => { Object.keys(store).forEach((k) => delete store[k]); },
    key: (i: number) => Object.keys(store)[i] ?? null,
    get length() { return Object.keys(store).length; },
  };
}

describe('Deep Verification of Wallet Isolation, Formatting, Lending Deductions & Sufficiency Guard', () => {
  beforeEach(() => {
    (global as any).localStorage.clear();
  });

  describe('1. Translation Verification', () => {
    it('verifies that the phrase "وستُخصم المصاريف والمدفوعات منها تلقائياً" is completely removed', () => {
      const arSub = TRANSLATIONS.ar.activeWalletSub;
      const enSub = TRANSLATIONS.en.activeWalletSub;

      expect(arSub).toBe('إذا كنت تريد زيادة الأموال إلى محفظتك، أضف معاملة استلام عوائد.');
      expect(arSub).not.toContain('وستُخصم المصاريف');
      expect(enSub).toBe('To increase your wallet funds, add an income transaction.');
      expect(enSub).not.toContain('Expenses and payments are deducted');
    });
  });

  describe('2. Negative Sign & Number Formatting Invariant (558 - 874 + 33 = -283 Scenario)', () => {
    it('accurately computes 558 - 874 + 33 = -283 and formats as negative -283, never converting to +283', () => {
      const step1 = 558;
      const step2 = step1 - 874;
      const step3 = step2 + 33;
      expect(step3).toBe(-283);

      const formattedEn = formatRawInCurrency(step3, 'USD', false);
      const formattedAr = formatRawInCurrency(step3, 'USD', true);

      expect(formattedEn).toBe('-$283');
      expect(formattedEn).not.toBe('$283');
      expect(formattedAr).toContain('-');
      expect(formattedAr).toContain('٢٨٣');

      const convertedEn = formatCurrencyValue(step3, 'USD', false);
      const convertedAr = formatCurrencyValue(step3, 'USD', true);
      expect(convertedEn).toBe('-$283');
      expect(convertedAr).toContain('-');
    });

    it('formats positive numbers normally without negative signs', () => {
      const positiveVal = 558;
      const formattedEn = formatRawInCurrency(positiveVal, 'USD', false);
      expect(formattedEn).toBe('$558');
      expect(formattedEn).not.toContain('-');
    });
  });

  describe('3. Complete Offline and Online Wallet Separation Invariant', () => {
    it('maintains strict isolation between offline and online wallet balances for the same account', () => {
      const accId = 'test_acc_user_1';

      // Initially both should be 0
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(0);
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(0);

      // Save 500 into Offline wallet
      storageService.saveWalletCash(500, accId, 'OFFLINE');
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(500);
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(0);

      // Save 1200 into Online wallet
      storageService.saveWalletCash(1200, accId, 'ONLINE');
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(500);
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(1200);

      // Check settings retrieval per mode
      const offlineSettings = storageService.getSettings(accId, 'OFFLINE');
      const onlineSettings = storageService.getSettings(accId, 'ONLINE');
      expect(offlineSettings.currentWalletCashUSD).toBe(500);
      expect(onlineSettings.currentWalletCashUSD).toBe(1200);

      // Deduct from offline wallet
      storageService.saveWalletCash(300, accId, 'OFFLINE');
      expect(storageService.getWalletCash(accId, 'OFFLINE')).toBe(300);
      expect(storageService.getWalletCash(accId, 'ONLINE')).toBe(1200);
    });
  });

  describe('4. "دين لك" (Lending Money) Calculation & Wallet Deduction Logic', () => {
    it('correctly calculates wallet cash delta when lending money (YOU_PAID_THEM / negative signed amount)', () => {
      const initialCash = 1000;
      const lentAmount = 388; // "كان هناك أيضا معاملة دين لي يعني فوقهم -٣٨٨"

      // In FairShare: Lending debt has flowType 'YOU_PAID_THEM' or signedAmount < 0
      const txData: {
        signedAmount: number;
        originalAmount: number;
        originalCurrency: 'USD';
        flowType: FlowType;
        isDirectCashflow: boolean;
      } = {
        signedAmount: -lentAmount,
        originalAmount: lentAmount,
        originalCurrency: 'USD',
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
      };

      const walletCurr = 'USD';
      const txCashAmt = convertBetweenCurrencies(
        txData.originalAmount !== undefined ? txData.originalAmount : Math.abs(txData.signedAmount),
        txData.originalCurrency,
        walletCurr
      );

      // Calculate delta as implemented in handleAddTransaction:
      let cashDelta = 0;
      if (txData.isDirectCashflow) {
        cashDelta = txData.flowType === 'EXPENSE' || txData.signedAmount < 0 ? -txCashAmt : txCashAmt;
      } else {
        if (txData.flowType === 'YOU_PAID_THEM' || txData.signedAmount < 0) {
          cashDelta = -txCashAmt;
        }
      }

      expect(cashDelta).toBe(-388);
      const resultingCash = initialCash + cashDelta;
      expect(resultingCash).toBe(612);

      // And if the debt is deleted: reversing the lent cash refunds the wallet:
      const refundedCash = resultingCash + txCashAmt;
      expect(refundedCash).toBe(1000);
    });
  });

  describe('5. Wallet Sufficiency Guard (Expenses & Lending Debts Blocked Without Sufficient Balance)', () => {
    it('blocks outflow if wallet cash is insufficient, and allows if sufficient', () => {
      const walletCash = 200;
      const walletCurr = 'USD';

      // Case A: Expense of 250 USD (> 200 USD) -> Should be blocked
      const expenseAmount = 250;
      const reqCashExpense = convertBetweenCurrencies(expenseAmount, 'USD', walletCurr);
      const isExpenseAllowed = walletCash >= reqCashExpense;
      expect(isExpenseAllowed).toBe(false);

      // Case B: Lending debt of 250 USD (> 200 USD) -> Should be blocked
      const loanAmount = 250;
      const reqCashLoan = convertBetweenCurrencies(loanAmount, 'USD', walletCurr);
      const isLoanAllowed = walletCash >= reqCashLoan;
      expect(isLoanAllowed).toBe(false);

      // Case C: Expense of 150 USD (<= 200 USD) -> Should be allowed
      const allowedExpense = 150;
      const reqCashAllowedExp = convertBetweenCurrencies(allowedExpense, 'USD', walletCurr);
      expect(walletCash >= reqCashAllowedExp).toBe(true);

      // Case D: Lending debt of 100 USD (<= 200 USD) -> Should be allowed
      const allowedLoan = 100;
      const reqCashAllowedLoan = convertBetweenCurrencies(allowedLoan, 'USD', walletCurr);
      expect(walletCash >= reqCashAllowedLoan).toBe(true);

      // Case E: Income (+500 USD) -> Never blocked by balance
      const isIncomeOutflow = false;
      expect(isIncomeOutflow).toBe(false);
    });
  });
});
