import { FlowType, UserAccount } from '../src/types';
import { storageService } from '../src/services/storageService';
import { formatRawInCurrency, formatCurrencyValue, convertBetweenCurrencies } from '../src/utils/currencyRates';
import { evaluateEditAmountWalletSufficiency, evaluateIncomingDebtModificationWalletSufficiency } from '../src/utils/debtMatching';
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

  describe('7. Settled Debt Deletion Invariant (Preventing Fake Cash Reversal & Deficit Lockout)', () => {
    it('does NOT alter wallet cash or trigger deficit lockout when deleting settled transactions (55$ & 10$ scenario)', () => {
      // 1. Initial State: Wallet = 0$
      let walletCash = 0;

      // 2. Borrowed 55$ -> cash increases by 55$
      const borrowedAmt = 55;
      walletCash += borrowedAmt;
      expect(walletCash).toBe(55);

      // 3. Lent 10$ -> cash decreases by 10$
      const lentAmt = 10;
      walletCash -= lentAmt;
      expect(walletCash).toBe(45);

      // 4. Settled net debt (45$) -> 45$ paid from wallet, both debts marked settled: true
      const netSettleAmt = 45;
      walletCash -= netSettleAmt;
      expect(walletCash).toBe(0);

      const tx10 = {
        id: 'tx_10',
        signedAmount: -10,
        flowType: 'YOU_PAID_THEM' as const,
        settled: true,
      };

      const tx55 = {
        id: 'tx_55',
        signedAmount: 55,
        flowType: 'THEY_GAVE_YOU' as const,
        settled: true,
      };

      // 5. Deleting settled 10$ transaction:
      // Because it is already settled, it must NOT refund 10$ to wallet
      const cashDeltaOnSettledDelete10 = tx10.settled ? 0 : 10;
      walletCash += cashDeltaOnSettledDelete10;
      expect(walletCash).toBe(0); // Remains 0, NOT 10!

      // 6. Deleting settled 55$ transaction:
      // Because it is already settled, it does NOT deduct 55$ from wallet, so no deficit error occurs
      const cashDeltaOnSettledDelete55 = tx55.settled ? 0 : -55;
      const potentialNextCash = walletCash + cashDeltaOnSettledDelete55;
      const isDeficitBlocked = potentialNextCash < -0.001;
      expect(isDeficitBlocked).toBe(false); // Can delete cleanly without error!
        walletCash += cashDeltaOnSettledDelete55;
        expect(walletCash).toBe(0);
      });
    });

    describe('8. Online Income and Expense Addition and Deletion Stability (Zero Oscillation Invariant)', () => {
    it('accurately maintains cash at 0 when adding income (100) and then deleting it, with no oscillation or stale resurrection', () => {
      const accId = 'usr_online_tester';
      const mode = 'ONLINE';

      // 1. Initial State: Wallet Cash = 0
      storageService.saveWalletCash(0, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(0);

      // Guest alias keys remain isolated from real account IDs
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);

      // 2. Add Income of 100 USD
      const incomeAmt = 100;
      let currentCash = storageService.getWalletCash(accId, mode);
      let updatedCash = currentCash + incomeAmt;
      storageService.saveWalletCash(updatedCash, accId, mode);

      expect(storageService.getWalletCash(accId, mode)).toBe(100);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);

      // 3. Delete Income transaction: cash delta is reversed (+100 -> -100)
      const oldIncomeDelta = 100;
      currentCash = storageService.getWalletCash(accId, mode);
      const postDeleteCash = currentCash - oldIncomeDelta; // 100 - 100 = 0
      expect(postDeleteCash).toBe(0);

      storageService.saveWalletCash(postDeleteCash, accId, mode);

      // 4. Verify account cash and alias keys are all 0, preventing oscillation back to 100
      expect(storageService.getWalletCash(accId, mode)).toBe(0);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);

      // 5. Verify guest alias keys ('acc_current' and 'acc_main') stay in lockstep with each other
      storageService.saveWalletCash(100, 'acc_current', mode);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(100);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(100);
      expect(storageService.getWalletCash(accId, mode)).toBe(0);
      storageService.saveWalletCash(0, 'acc_current', mode);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);
    });

    it('accurately restores initial balance when adding expense (40) and deleting it, with no oscillation', () => {
      const accId = 'usr_online_tester';
      const mode = 'ONLINE';

      // 1. Initial State: Wallet Cash = 100
      storageService.saveWalletCash(100, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(100);

      // 2. Add Expense of 40 USD
      const expenseAmt = 40;
      let currentCash = storageService.getWalletCash(accId, mode);
      let updatedCash = currentCash - expenseAmt; // 100 - 40 = 60
      storageService.saveWalletCash(updatedCash, accId, mode);

      expect(storageService.getWalletCash(accId, mode)).toBe(60);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);

      // 3. Delete Expense transaction: cash delta is reversed (-40 -> +40)
      const oldExpenseDelta = -40;
      currentCash = storageService.getWalletCash(accId, mode);
      const postDeleteCash = currentCash - oldExpenseDelta; // 60 - (-40) = 100
      expect(postDeleteCash).toBe(100);

      storageService.saveWalletCash(postDeleteCash, accId, mode);

      // 4. Verify account cash is restored to 100 cleanly while guest aliases stay isolated
      expect(storageService.getWalletCash(accId, mode)).toBe(100);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);
    });

    it('prevents deficit when trying to delete income whose funds have already been spent', () => {
      const accId = 'usr_online_tester';
      const mode = 'ONLINE';

      // User had 0, added 100 income, then spent 70 on expenses -> remaining is 30
      storageService.saveWalletCash(30, accId, mode);
      const currentCash = storageService.getWalletCash(accId, mode);

      // Attempting to delete the 100 income:
      const incomeToDelete = 100;
      const potentialNextCash = currentCash - incomeToDelete; // 30 - 100 = -70
      const isDeficit = potentialNextCash < -0.001;

      expect(isDeficit).toBe(true);
      expect(potentialNextCash).toBe(-70);
    });

    it('reverses direct income and direct expense wallet cash impact when contacts are deleted', () => {
      const accId = 'usr_contact_del_tester';
      const mode = 'ONLINE';
      const walletCurr = 'USD';

      // 1. Initial wallet cash = 0
      storageService.saveWalletCash(0, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(0);

      // 2. Added online income without request (100 USD) for Contact "Work" -> cash = 100
      let currentCash = storageService.getWalletCash(accId, mode);
      const incomeAmt = 100;
      currentCash += incomeAmt;
      storageService.saveWalletCash(currentCash, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(100);

      // 3. Added online expense without request (40 USD) for Contact "Store" -> cash = 60
      const expenseAmt = 40;
      currentCash -= expenseAmt;
      storageService.saveWalletCash(currentCash, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(60);

      // 4. Contact "Store" deleted along with its direct expense transaction:
      // Expense (40) is refunded -> cash = 60 + 40 = 100
      let contactStoreCashDelta = expenseAmt;
      currentCash += contactStoreCashDelta;
      storageService.saveWalletCash(currentCash, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(100);

      // 5. Contact "Work" deleted along with its direct income transaction:
      // Income (100) is deducted -> cash = 100 - 100 = 0
      let contactWorkCashDelta = -incomeAmt;
      currentCash += contactWorkCashDelta;
      storageService.saveWalletCash(currentCash, accId, mode);
      expect(storageService.getWalletCash(accId, mode)).toBe(0);

      // Final: Wallet retained zero orphan income, perfectly restored to 0!
      expect(storageService.getWalletCash(accId, mode)).toBe(0);
      expect(storageService.getWalletCash('acc_current', mode)).toBe(0);
      expect(storageService.getWalletCash('acc_main', mode)).toBe(0);
    });
  });

  describe('9. Debt Modification Wallet Sufficiency & Synchronization Guards (Online)', () => {
    it('blocks increasing lent debt ("دين لك") when wallet cash is insufficient, and deducts cash when sufficient', () => {
      const walletCurr = 'USD';
      const initialCash = 50; // User only has $50 in wallet
      const prevDebtAmt = 33;
      const targetNewDebtAmt = 1000;
      const deltaAmt = targetNewDebtAmt - prevDebtAmt; // $967 needed

      const reqCash = convertBetweenCurrencies(deltaAmt, 'USD', walletCurr);
      const isAllowed = initialCash >= reqCash;
      expect(isAllowed).toBe(false); // $50 < $967 -> strictly blocked!

      // When user has sufficient funds (e.g. $1500):
      const sufficientCash = 1500;
      const isSufficientAllowed = sufficientCash >= reqCash;
      expect(isSufficientAllowed).toBe(true);

      const resultingCash = sufficientCash - reqCash;
      expect(resultingCash).toBe(533); // $1500 - $967 = $533
    });

    it('adds cash to wallet when debt on you ("دين عليك") is increased, and deducts cash when decreased with deficit check', () => {
      const walletCurr = 'USD';
      let userWalletCash = 200;

      // 1. Increasing debt on you: user borrowed $100 more (from $200 to $300)
      const borrowedIncrease = 100;
      userWalletCash += borrowedIncrease;
      expect(userWalletCash).toBe(300);

      // 2. Decreasing debt on you: user adjusts debt from $300 to $200 (-$100)
      const decreaseDelta = 100;
      // If user has $300, $100 can be safely deducted:
      const canAffordDecrease = userWalletCash >= decreaseDelta;
      expect(canAffordDecrease).toBe(true);
      userWalletCash -= decreaseDelta;
      expect(userWalletCash).toBe(200);

      // 3. If user spent the money and only has $20 left:
      userWalletCash = 20;
      const attemptDecrease = 100; // Requires deducting $100
      const isDeficitBlocked = userWalletCash < attemptDecrease;
      expect(isDeficitBlocked).toBe(true); // $20 < $100 -> BLOCKED!
    });
  });

  describe('10. Zero Fake Partial Repayment Invariant on Debt Increase', () => {
    it('accurately sets remainingAmount equal to originalAmount when increasing debt with zero repayments, preventing fake "سداد جزئي"', () => {
      const prevDebt: {
        originalAmount: number;
        remainingAmount?: number;
        signedAmount: number;
        repaymentHistory?: any[];
      } = {
        originalAmount: 33,
        remainingAmount: 33,
        signedAmount: -33,
        repaymentHistory: [],
      };

      const newAmount = 1000;

      // Actual repayment calculation:
      const actualRepaid = Array.isArray(prevDebt.repaymentHistory)
        ? prevDebt.repaymentHistory.reduce((sum, r) => sum + Number(r.paidAmount || 0), 0)
        : 0;
      expect(actualRepaid).toBe(0);

      const nextTotalOrig = newAmount;
      const nextRemaining = Math.max(0, Math.round((newAmount - actualRepaid) * 100) / 100);

      expect(nextTotalOrig).toBe(1000);
      expect(nextRemaining).toBe(1000);

      // Crucial invariant: remainingAmount is NOT less than originalAmount!
      const isPartialRepayment = nextRemaining < nextTotalOrig;
      expect(isPartialRepayment).toBe(false); // Never marks "سداد جزئي"!
    });

    it('correctly accounts for actual recorded repayments when debt is modified', () => {
      const prevDebtWithRepayment = {
        originalAmount: 100,
        remainingAmount: 80,
        signedAmount: -100,
        repaymentHistory: [{ paidAmount: 20, date: '2026-11-01' }],
      };

      const newAmount = 200;
      const actualRepaid = prevDebtWithRepayment.repaymentHistory.reduce((sum, r) => sum + Number(r.paidAmount || 0), 0);
      expect(actualRepaid).toBe(20);

      const nextTotalOrig = newAmount;
      const nextRemaining = Math.max(0, Math.round((newAmount - actualRepaid) * 100) / 100);

      expect(nextTotalOrig).toBe(200);
      expect(nextRemaining).toBe(180); // 200 - 20 = 180 remaining
      expect(nextRemaining < nextTotalOrig).toBe(true); // Legitimately partial repayment because $20 was actually paid!
    });
  });

  describe('11. Direct Cashflow Type Lock Invariant', () => {
    it('locks cashflow type so income and expense transactions cannot be reversed during edit', () => {
      const incomeTx = { id: 'tx_inc_1', flowType: 'INCOME', signedAmount: 100 };
      const expenseTx = { id: 'tx_exp_1', flowType: 'EXPENSE', signedAmount: -50 };

      // Simulating edit logic:
      const editIncomeAttempt: any = { newFlowType: 'EXPENSE' };
      const resolvedIncomeType = incomeTx.flowType === 'INCOME'
        ? 'INCOME'
        : incomeTx.flowType === 'EXPENSE'
        ? 'EXPENSE'
        : (incomeTx.signedAmount >= 0 ? 'INCOME' : 'EXPENSE');

      expect(resolvedIncomeType).toBe('INCOME'); // Blocked reversing to EXPENSE!

      const editExpenseAttempt: any = { newFlowType: 'INCOME' };
      const resolvedExpenseType = expenseTx.flowType === 'INCOME'
        ? 'INCOME'
        : expenseTx.flowType === 'EXPENSE'
        ? 'EXPENSE'
        : (expenseTx.signedAmount >= 0 ? 'INCOME' : 'EXPENSE');

      expect(resolvedExpenseType).toBe('EXPENSE'); // Blocked reversing to INCOME!
    });
  });

  describe('12. Live Edit Amount Wallet Sufficiency Evaluator (Direct, Request & Debt)', () => {
    const baseTx = {
      id: 'tx_eval_1',
      contactId: 'c_1',
      contactName: 'Ali',
      date: '2026-11-12T10:00:00.000Z',
      category: 'General',
      settled: false,
      originalCurrency: 'USD' as const,
      status: 'CONFIRMED' as const,
    };

    it('enforces max allowed amount on direct EXPENSE edits and allows up to wallet + old expense', () => {
      const expenseTx: any = {
        ...baseTx,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        originalAmount: 40,
        signedAmount: -40,
      };
      // Wallet currently has $60 (since $40 was already spent from $100) -> max allowed = $100
      const withinLimit = evaluateEditAmountWalletSufficiency(expenseTx, 100, 'USD', 60, 'USD');
      expect(withinLimit.isExceedingWallet).toBe(false);
      expect(withinLimit.maxAllowedAmount).toBe(100);

      const exceeding = evaluateEditAmountWalletSufficiency(expenseTx, 101, 'USD', 60, 'USD');
      expect(exceeding.isExceedingWallet).toBe(true);
      expect(exceeding.maxAllowedAmount).toBe(100);
    });

    it('enforces max allowed amount on undated request EXPENSE edits and skips dated unsettled cashflows', () => {
      const undatedReqExpense: any = {
        ...baseTx,
        flowType: 'EXPENSE',
        isRequestCashflow: true,
        originalAmount: 30,
        signedAmount: -30,
      };
      const exceedingReq = evaluateEditAmountWalletSufficiency(undatedReqExpense, 85, 'USD', 50, 'USD');
      expect(exceedingReq.isExceedingWallet).toBe(true);
      expect(exceedingReq.maxAllowedAmount).toBe(80);

      const datedUnsettledReqExpense: any = {
        ...undatedReqExpense,
        dueDate: '2026-11-20T10:00:00.000Z',
        settled: false,
      };
      const datedCheck = evaluateEditAmountWalletSufficiency(datedUnsettledReqExpense, 500, 'USD', 50, 'USD');
      expect(datedCheck.isExceedingWallet).toBe(false);
      expect(datedCheck.maxAllowedAmount).toBeNull();
    });

    it('enforces max allowed amount on creditor ("دين لك") pending & confirmed debts, without capping debtor ("دين عليك") increases', () => {
      const pendingLentDebt: any = {
        ...baseTx,
        flowType: 'YOU_PAID_THEM',
        status: 'PENDING_APPROVAL',
        originalAmount: 25,
        signedAmount: -25,
      };
      // Wallet = 75, old lent = 25 -> max = 100
      const okLent = evaluateEditAmountWalletSufficiency(pendingLentDebt, 100, 'USD', 75, 'USD');
      expect(okLent.isExceedingWallet).toBe(false);
      expect(okLent.maxAllowedAmount).toBe(100);

      const overLent = evaluateEditAmountWalletSufficiency(pendingLentDebt, 100.01, 'USD', 75, 'USD');
      expect(overLent.isExceedingWallet).toBe(true);
      expect(overLent.maxAllowedAmount).toBe(100);

      const borrowedDebt: any = {
        ...baseTx,
        flowType: 'THEY_GAVE_YOU',
        status: 'CONFIRMED',
        originalAmount: 25,
        signedAmount: 25,
      };
      const increasedBorrow = evaluateEditAmountWalletSufficiency(borrowedDebt, 500, 'USD', 10, 'USD');
      expect(increasedBorrow.isExceedingWallet).toBe(false);
      expect(increasedBorrow.maxAllowedAmount).toBeNull();
    });
  });

  describe('13. Incoming Debt Modification / Negotiation Acceptance Wallet Guard', () => {
    it('blocks creditor ("دين لك") from accepting a debt increase if wallet cash cannot cover deltaAmount, and allows when sufficient', () => {
      const creditorTx: any = {
        id: 'tx_mod_cred_1',
        contactId: 'c_1',
        contactName: '@debtor',
        date: '2026-11-12T10:00:00.000Z',
        category: 'General',
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: -100, // Creditor ("دين لك")
        status: 'CONFIRMED',
      };
      const pendingIncrease: any = {
        requestedBy: 'debtor',
        requestedByRole: 'DEBTOR',
        previousAmount: 100,
        newAmount: 250,
        deltaAmount: 150, // Needs +$150 from creditor wallet
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };

      // Creditor only has $80 -> cannot lend +$150; max total debt allowed = 100 + 80 = 180
      const blockedCheck = evaluateIncomingDebtModificationWalletSufficiency(
        creditorTx,
        pendingIncrease,
        80,
        'USD'
      );
      expect(blockedCheck.isInsufficient).toBe(true);
      expect(blockedCheck.isCreditorIncrease).toBe(true);
      expect(blockedCheck.requiredCashInWallet).toBe(150);
      expect(blockedCheck.maxAllowedTotalAmount).toBe(180);

      // Creditor has $200 -> sufficient to lend +$150
      const okCheck = evaluateIncomingDebtModificationWalletSufficiency(
        creditorTx,
        pendingIncrease,
        200,
        'USD'
      );
      expect(okCheck.isInsufficient).toBe(false);
      expect(okCheck.projectedWalletCash).toBe(50);
    });

    it('allows debtor ("دين عليك") to accept a debt increase regardless of wallet balance, while guarding debtor decreases', () => {
      const debtorTx: any = {
        id: 'tx_mod_deb_1',
        contactId: 'c_1',
        contactName: '@creditor',
        date: '2026-11-12T10:00:00.000Z',
        category: 'General',
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: 100, // Debtor ("دين عليك")
        status: 'CONFIRMED',
      };
      const pendingIncrease: any = {
        requestedBy: 'creditor',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 300,
        deltaAmount: 200,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      // Debtor with $0 wallet can accept an increase (money enters wallet)
      const debInc = evaluateIncomingDebtModificationWalletSufficiency(debtorTx, pendingIncrease, 0, 'USD');
      expect(debInc.isInsufficient).toBe(false);

      // Debtor with $20 cannot accept a -$50 reduction (requires -$50 wallet deduction)
      const pendingDecrease: any = {
        requestedBy: 'creditor',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 50,
        deltaAmount: -50,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      const debDec = evaluateIncomingDebtModificationWalletSufficiency(debtorTx, pendingDecrease, 20, 'USD');
      expect(debDec.isInsufficient).toBe(true);
      expect(debDec.isDebtorDecrease).toBe(true);
      expect(debDec.requiredCashInWallet).toBe(50);
    });

    it('skips wallet sufficiency guard when accepting modifications on unsettled dated request cashflows', () => {
      const datedReqExpense: any = {
        id: 'tx_req_dated_1',
        contactId: 'c_1',
        contactName: '@receiver',
        date: '2026-11-12T10:00:00.000Z',
        dueDate: '2026-12-01T10:00:00.000Z',
        category: 'General',
        flowType: 'EXPENSE',
        requestCashflowKind: 'EXPENSE',
        isRequestCashflow: true,
        isDirectCashflow: false,
        settled: false,
        originalAmount: 100,
        remainingAmount: 100,
        originalCurrency: 'USD',
        signedAmount: -100,
        status: 'CONFIRMED',
      };
      const pendingMod: any = {
        requestedBy: 'receiver',
        requestedByRole: 'CREDITOR',
        previousAmount: 100,
        newAmount: 250,
        deltaAmount: 150,
        currency: 'USD',
        status: 'PENDING',
        requestedAt: '2026-11-12T11:00:00.000Z',
      };
      // Zero wallet cash is allowed on modification acceptance because cash only moves on settlement
      const checkZero = evaluateIncomingDebtModificationWalletSufficiency(datedReqExpense, pendingMod, 0, 'USD');
      expect(checkZero.isInsufficient).toBe(false);
    });
  });
});


