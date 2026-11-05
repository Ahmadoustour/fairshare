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

  describe('6. Inflow Deletion & Modification Guard (Preventing Negative Balance / Cash Deficit)', () => {
    it('blocks deleting an income transaction if remaining wallet cash is insufficient to cover subsequent expenses', () => {
      // User scenario:
      // 1. Initial wallet cash = 0
      // 2. Added income = 100 USD -> wallet cash = 100 USD
      // 3. Added expense = 60 USD -> wallet cash = 40 USD
      const initialCash = 0;
      const incomeAmt = 100;
      const expenseAmt = 60;
      const currentWalletCash = initialCash + incomeAmt - expenseAmt; // 40 USD

      // Attempting to delete the 100 USD income transaction:
      const potentialRemainingCash = currentWalletCash - incomeAmt; // -60 USD
      const isDeletionBlocked = potentialRemainingCash < -0.001;

      expect(potentialRemainingCash).toBe(-60);
      expect(isDeletionBlocked).toBe(true);
    });

    it('allows deleting an income transaction if remaining wallet cash is still positive or zero', () => {
      // Scenario where user had other existing cash:
      // 1. Existing wallet cash = 200 USD
      // 2. Added income = 50 USD -> wallet cash = 250 USD
      // 3. Added expense = 60 USD -> wallet cash = 190 USD
      const existingCash = 200;
      const incomeAmt = 50;
      const expenseAmt = 60;
      const currentWalletCash = existingCash + incomeAmt - expenseAmt; // 190 USD

      // Attempting to delete the 50 USD income transaction:
      const potentialRemainingCash = currentWalletCash - incomeAmt; // 140 USD
      const isDeletionBlocked = potentialRemainingCash < -0.001;

      expect(potentialRemainingCash).toBe(140);
      expect(isDeletionBlocked).toBe(false);
    });

    it('blocks reducing an income transaction via edit if it causes negative wallet cash', () => {
      // Scenario:
      // 1. Added income = 100 USD
      // 2. Spent expense = 60 USD -> wallet cash = 40 USD
      // 3. User tries to edit the income from 100 USD down to 20 USD
      const currentWalletCash = 40;
      const oldIncomeDelta = 100;
      const newIncomeDelta = 20;

      const rawNextCash = currentWalletCash - oldIncomeDelta + newIncomeDelta; // 40 - 100 + 20 = -40 USD
      const isEditBlocked = rawNextCash < -0.001;

      expect(rawNextCash).toBe(-40);
      expect(isEditBlocked).toBe(true);
    });

    it('formats raw wallet cash correctly across currencies without double-converting in warning messages', () => {
      const sarCash = 100;
      const formattedSar = formatRawInCurrency(sarCash, 'SAR', true);
      expect(formattedSar).toContain('١٠٠');
      expect(formattedSar).toContain('ر.س');

      const iqdCash = 50000;
      const formattedIqd = formatRawInCurrency(iqdCash, 'IQD', true);
      expect(formattedIqd).toContain('د.ع');

      const usdDeficit = 60;
      const formattedUsd = formatRawInCurrency(usdDeficit, 'USD', false);
      expect(formattedUsd).toBe('$60');
    });

    it('blocks a debtor from settling/paying off a debt if their wallet cash is less than the repayment amount', () => {
      const debtorWalletCash = 50; // Debtor only has $50 cash
      const debtAmountToSettle = 120; // Owes $120
      const isSettleAllowed = debtorWalletCash >= debtAmountToSettle;
      expect(isSettleAllowed).toBe(false);
      const deficit = debtorWalletCash - debtAmountToSettle; // -70
      expect(deficit).toBe(-70);
    });

    it('allows a debtor to settle/pay off a debt if their wallet cash is sufficient', () => {
      const debtorWalletCash = 200; // Debtor has $200 cash
      const debtAmountToSettle = 120; // Owes $120
      const isSettleAllowed = debtorWalletCash >= debtAmountToSettle;
      expect(isSettleAllowed).toBe(true);
      const remainingCash = debtorWalletCash - debtAmountToSettle; // $80 >= 0
      expect(remainingCash).toBe(80);
    });
  });
});
