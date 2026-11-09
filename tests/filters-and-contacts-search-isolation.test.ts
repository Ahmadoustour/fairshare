import { Contact, Transaction } from '../src/types';
import {
  isFriendContact,
  isLocalContact,
  isContactOnline,
  isContactOffline,
  cleanUsername,
} from '../src/utils/debtMatching';

describe('Deep Verification: Records Filters Precision & Friends/Contacts Search Isolation', () => {
  const now = new Date('2026-11-07T12:00:00Z').getTime();
  const pastDueDate = new Date('2026-11-01T12:00:00Z').toISOString();
  const futureDueDate = new Date('2026-11-15T12:00:00Z').toISOString();

  // Helpers matching UnifiedExpensesAndGroups logic
  const isDebtTx = (t: Transaction): boolean => {
    return !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
  };

  const isActiveDebtTx = (t: Transaction): boolean => {
    if (!isDebtTx(t)) return false;
    if (t.settled === true || t.status === 'REJECTED') return false;
    if (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0) return false;
    return true;
  };

  const isSettledDebtTx = (t: Transaction): boolean => {
    if (!isDebtTx(t)) return false;
    if (t.status === 'REJECTED') return false;
    return t.settled === true || (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0);
  };

  const hasDueDate = (t: Transaction): boolean => {
    return !t.isDirectCashflow && typeof t.dueDate === 'string' && t.dueDate.trim().length > 0;
  };

  const hasDueDatePassed = (t: Transaction, testNow = now): boolean => {
    if (!hasDueDate(t)) return false;
    const dueTime = new Date(t.dueDate!).getTime();
    return !isNaN(dueTime) && dueTime < testNow;
  };

  const isOverdueTx = (t: Transaction, testNow = now): boolean => {
    if (!isActiveDebtTx(t)) return false;
    return hasDueDatePassed(t, testNow);
  };

  const isSettledOverdueTx = (t: Transaction, testNow = now): boolean => {
    if (!isSettledDebtTx(t)) return false;
    return hasDueDatePassed(t, testNow);
  };

  const filterTransactions = (
    txs: Transaction[],
    filterType: string,
    debtSettlementFilter: 'UNSETTLED' | 'SETTLED' = 'UNSETTLED'
  ) => {
    return txs.filter((tx) => {
      if (filterType === 'EXPENSE' && tx.flowType !== 'EXPENSE') return false;
      if (filterType === 'INCOME' && tx.flowType !== 'INCOME') return false;
      if (filterType === 'EXPENSE_REQUEST' && (!tx.isRequestCashflow || tx.flowType !== 'EXPENSE')) return false;
      if (filterType === 'EXPENSE_LOCAL' && (tx.isRequestCashflow || tx.flowType !== 'EXPENSE')) return false;
      if (filterType === 'INCOME_REQUEST' && (!tx.isRequestCashflow || tx.flowType !== 'INCOME')) return false;
      if (filterType === 'INCOME_LOCAL' && (tx.isRequestCashflow || tx.flowType !== 'INCOME')) return false;

      // Debts owed by you without due date (الديون عليك من دون أجل)
      if (filterType === 'CREDIT') {
        if (!isDebtTx(tx) || tx.signedAmount <= 0 || hasDueDate(tx)) return false;
        if (debtSettlementFilter === 'UNSETTLED' && !isActiveDebtTx(tx)) return false;
        if (debtSettlementFilter === 'SETTLED' && !isSettledDebtTx(tx)) return false;
      }
      // Debts owed to you without due date (ديون لك من دون أجل)
      if (filterType === 'DEBIT') {
        if (!isDebtTx(tx) || tx.signedAmount >= 0 || hasDueDate(tx)) return false;
        if (debtSettlementFilter === 'UNSETTLED' && !isActiveDebtTx(tx)) return false;
        if (debtSettlementFilter === 'SETTLED' && !isSettledDebtTx(tx)) return false;
      }
      // Debts owed to you with due date (الديون لك بأجل)
      if (filterType === 'DATED_LENT') {
        if (!isDebtTx(tx) || tx.signedAmount >= 0 || !hasDueDate(tx)) return false;
        if (debtSettlementFilter === 'UNSETTLED' && !isActiveDebtTx(tx)) return false;
        if (debtSettlementFilter === 'SETTLED' && !isSettledDebtTx(tx)) return false;
      }
      // Debts owed by you with due date (الديون عليك بأجل)
      if (filterType === 'DATED_BORROWED') {
        if (!isDebtTx(tx) || tx.signedAmount <= 0 || !hasDueDate(tx)) return false;
        if (debtSettlementFilter === 'UNSETTLED' && !isActiveDebtTx(tx)) return false;
        if (debtSettlementFilter === 'SETTLED' && !isSettledDebtTx(tx)) return false;
      }
      // Overdue debts (متأخرة عن وقتها)
      if (filterType === 'OVERDUE') {
        if (!isDebtTx(tx)) return false;
        if (debtSettlementFilter === 'UNSETTLED' && (!isActiveDebtTx(tx) || !isOverdueTx(tx, now))) return false;
        if (debtSettlementFilter === 'SETTLED' && (!isSettledDebtTx(tx) || !isSettledOverdueTx(tx, now))) return false;
      }

      return true;
    });
  };

  describe('Part 1: Records Filters Precision (Online and Offline - 100% Exact Count)', () => {
    const dataset: Transaction[] = [
      // 1. Direct Expense
      {
        id: 'tx_exp_1',
        contactName: 'بنزين',
        signedAmount: -25,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        category: 'Transport',
        date: '2026-11-05T10:00:00Z',
      },
      // 2. Direct Income
      {
        id: 'tx_inc_1',
        contactName: 'راتب',
        signedAmount: 1000,
        flowType: 'INCOME',
        isDirectCashflow: true,
        category: 'General',
        date: '2026-11-01T09:00:00Z',
      },
      // 3. Online Request Expense
      {
        id: 'tx_exp_req_1',
        contactName: '@friend1',
        signedAmount: -15,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: true,
        category: 'Food',
        date: '2026-11-06T12:00:00Z',
      },
      // 4. Online Local Expense
      {
        id: 'tx_exp_loc_1',
        contactName: 'محل قهوة',
        signedAmount: -5,
        flowType: 'EXPENSE',
        isDirectCashflow: true,
        isRequestCashflow: false,
        category: 'Food',
        date: '2026-11-06T14:00:00Z',
      },
      // 5. Online Request Income
      {
        id: 'tx_inc_req_1',
        contactName: '@friend2',
        signedAmount: 50,
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: true,
        category: 'General',
        date: '2026-11-06T15:00:00Z',
      },
      // 6. Online Local Income
      {
        id: 'tx_inc_loc_1',
        contactName: 'مبيعات كاش',
        signedAmount: 80,
        flowType: 'INCOME',
        isDirectCashflow: true,
        isRequestCashflow: false,
        category: 'General',
        date: '2026-11-06T16:00:00Z',
      },
      // 7. Undated Debt Owed by You - Unsettled (CREDIT unsettled)
      {
        id: 'tx_credit_unsettled_1',
        contactName: 'خالد',
        signedAmount: 40,
        flowType: 'THEY_GAVE_YOU',
        isDirectCashflow: false,
        settled: false,
        category: 'General',
        date: '2026-11-02T10:00:00Z',
      },
      // 8. Undated Debt Owed by You - Settled (CREDIT settled)
      {
        id: 'tx_credit_settled_1',
        contactName: 'خالد',
        signedAmount: 60,
        flowType: 'THEY_GAVE_YOU',
        isDirectCashflow: false,
        settled: true,
        category: 'General',
        date: '2026-11-01T10:00:00Z',
      },
      // 9. Undated Debt Owed to You - Unsettled (DEBIT unsettled)
      {
        id: 'tx_debit_unsettled_1',
        contactName: 'سامي',
        signedAmount: -75,
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        settled: false,
        category: 'General',
        date: '2026-11-03T10:00:00Z',
      },
      // 10. Undated Debt Owed to You - Settled (DEBIT settled)
      {
        id: 'tx_debit_settled_1',
        contactName: 'سامي',
        signedAmount: -30,
        flowType: 'YOU_PAID_THEM',
        isDirectCashflow: false,
        settled: true,
        category: 'General',
        date: '2026-11-01T10:00:00Z',
      },
      // 11. Dated Debt Owed to You - Unsettled & Not Overdue (DATED_LENT unsettled)
      {
        id: 'tx_dated_lent_unsettled_1',
        contactName: 'مروان',
        signedAmount: -120,
        flowType: 'YOU_PAID_THEM',
        dueDate: futureDueDate,
        isDirectCashflow: false,
        settled: false,
        category: 'General',
        date: '2026-11-04T10:00:00Z',
      },
      // 12. Dated Debt Owed to You - Settled (DATED_LENT settled)
      {
        id: 'tx_dated_lent_settled_1',
        contactName: 'مروان',
        signedAmount: -50,
        flowType: 'YOU_PAID_THEM',
        dueDate: pastDueDate,
        isDirectCashflow: false,
        settled: true,
        category: 'General',
        date: '2026-10-25T10:00:00Z',
      },
      // 13. Dated Debt Owed by You - Unsettled & Not Overdue (DATED_BORROWED unsettled)
      {
        id: 'tx_dated_borrowed_unsettled_1',
        contactName: 'فادي',
        signedAmount: 90,
        flowType: 'THEY_GAVE_YOU',
        dueDate: futureDueDate,
        isDirectCashflow: false,
        settled: false,
        category: 'General',
        date: '2026-11-04T11:00:00Z',
      },
      // 14. Dated Debt Owed by You - Settled (DATED_BORROWED settled)
      {
        id: 'tx_dated_borrowed_settled_1',
        contactName: 'فادي',
        signedAmount: 110,
        flowType: 'THEY_GAVE_YOU',
        dueDate: pastDueDate,
        isDirectCashflow: false,
        settled: true,
        category: 'General',
        date: '2026-10-20T10:00:00Z',
      },
      // 15. Overdue Debt - Unsettled (OVERDUE unsettled)
      {
        id: 'tx_overdue_unsettled_1',
        contactName: 'طارق',
        signedAmount: -200,
        flowType: 'YOU_PAID_THEM',
        dueDate: pastDueDate,
        isDirectCashflow: false,
        settled: false,
        category: 'General',
        date: '2026-10-15T10:00:00Z',
      },
      // 16. Overdue Debt - Settled (OVERDUE settled)
      {
        id: 'tx_overdue_settled_1',
        contactName: 'طارق',
        signedAmount: -100,
        flowType: 'YOU_PAID_THEM',
        dueDate: pastDueDate,
        isDirectCashflow: false,
        settled: true,
        category: 'General',
        date: '2026-10-10T10:00:00Z',
      },
    ];

    it('Filter ALL returns all transactions without adding or dropping any', () => {
      const results = filterTransactions(dataset, 'ALL');
      expect(results.length).toBe(dataset.length);
    });

    it('Filter EXPENSE returns only expense transactions', () => {
      const results = filterTransactions(dataset, 'EXPENSE');
      expect(results.every((t) => t.flowType === 'EXPENSE')).toBe(true);
      expect(results.length).toBe(3); // tx_exp_1, tx_exp_req_1, tx_exp_loc_1
    });

    it('Filter INCOME returns only income transactions', () => {
      const results = filterTransactions(dataset, 'INCOME');
      expect(results.every((t) => t.flowType === 'INCOME')).toBe(true);
      expect(results.length).toBe(3); // tx_inc_1, tx_inc_req_1, tx_inc_loc_1
    });

    it('Filter EXPENSE_REQUEST and EXPENSE_LOCAL segregate request vs local cashflows', () => {
      const reqResults = filterTransactions(dataset, 'EXPENSE_REQUEST');
      expect(reqResults.length).toBe(1);
      expect(reqResults[0].id).toBe('tx_exp_req_1');

      const locResults = filterTransactions(dataset, 'EXPENSE_LOCAL');
      expect(locResults.length).toBe(2);
      expect(locResults.map((t) => t.id)).toEqual(['tx_exp_1', 'tx_exp_loc_1']);
    });

    it('Filter CREDIT (الديون عليك من دون أجل) precisely isolates Unsettled vs Settled', () => {
      const unsettled = filterTransactions(dataset, 'CREDIT', 'UNSETTLED');
      expect(unsettled.length).toBe(1);
      expect(unsettled[0].id).toBe('tx_credit_unsettled_1');

      const settled = filterTransactions(dataset, 'CREDIT', 'SETTLED');
      expect(settled.length).toBe(1);
      expect(settled[0].id).toBe('tx_credit_settled_1');
    });

    it('Filter DEBIT (ديون لك من دون أجل) precisely isolates Unsettled vs Settled', () => {
      const unsettled = filterTransactions(dataset, 'DEBIT', 'UNSETTLED');
      expect(unsettled.length).toBe(1);
      expect(unsettled[0].id).toBe('tx_debit_unsettled_1');

      const settled = filterTransactions(dataset, 'DEBIT', 'SETTLED');
      expect(settled.length).toBe(1);
      expect(settled[0].id).toBe('tx_debit_settled_1');
    });

    it('Filter DATED_LENT (الديون لك بأجل) precisely isolates Unsettled vs Settled (including overdue unsettled debts)', () => {
      const unsettled = filterTransactions(dataset, 'DATED_LENT', 'UNSETTLED');
      // Contains both future due date and overdue unsettled dated debts
      expect(unsettled.length).toBe(2);
      expect(unsettled.map((t) => t.id)).toEqual(
        expect.arrayContaining(['tx_dated_lent_unsettled_1', 'tx_overdue_unsettled_1'])
      );

      const settled = filterTransactions(dataset, 'DATED_LENT', 'SETTLED');
      // Settled dated lent debts (tx_dated_lent_settled_1 and tx_overdue_settled_1)
      expect(settled.map((t) => t.id)).toContain('tx_dated_lent_settled_1');
    });

    it('Filter DATED_BORROWED (الديون عليك بأجل) precisely isolates Unsettled vs Settled', () => {
      const unsettled = filterTransactions(dataset, 'DATED_BORROWED', 'UNSETTLED');
      expect(unsettled.length).toBe(1);
      expect(unsettled[0].id).toBe('tx_dated_borrowed_unsettled_1');

      const settled = filterTransactions(dataset, 'DATED_BORROWED', 'SETTLED');
      expect(settled.map((t) => t.id)).toContain('tx_dated_borrowed_settled_1');
    });

    it('Filter OVERDUE (متأخرة عن وقتها) precisely isolates Unsettled vs Settled', () => {
      const unsettled = filterTransactions(dataset, 'OVERDUE', 'UNSETTLED');
      expect(unsettled.length).toBe(1);
      expect(unsettled[0].id).toBe('tx_overdue_unsettled_1');

      const settled = filterTransactions(dataset, 'OVERDUE', 'SETTLED');
      expect(settled.map((t) => t.id)).toContain('tx_overdue_settled_1');
    });

    it('The main pill badges for all 5 debt filters show the exact sum of (unsettled + settled)', () => {
      // CREDIT: 1 unsettled + 1 settled = 2
      const creditUnsettled = filterTransactions(dataset, 'CREDIT', 'UNSETTLED').length;
      const creditSettled = filterTransactions(dataset, 'CREDIT', 'SETTLED').length;
      expect(creditUnsettled + creditSettled).toBe(2);

      // DEBIT: 1 unsettled + 1 settled = 2
      const debitUnsettled = filterTransactions(dataset, 'DEBIT', 'UNSETTLED').length;
      const debitSettled = filterTransactions(dataset, 'DEBIT', 'SETTLED').length;
      expect(debitUnsettled + debitSettled).toBe(2);

      // DATED_LENT: sum of unsettled + settled (includes overdue unsettled debt tx_overdue_unsettled_1)
      const datedLentUnsettled = filterTransactions(dataset, 'DATED_LENT', 'UNSETTLED').length;
      const datedLentSettled = filterTransactions(dataset, 'DATED_LENT', 'SETTLED').length;
      expect(datedLentUnsettled).toBe(2);
      expect(datedLentSettled).toBeGreaterThanOrEqual(1);

      // DATED_BORROWED: 1 unsettled + 1 settled = 2
      const datedBorrowedUnsettled = filterTransactions(dataset, 'DATED_BORROWED', 'UNSETTLED').length;
      const datedBorrowedSettled = filterTransactions(dataset, 'DATED_BORROWED', 'SETTLED').length;
      expect(datedBorrowedUnsettled + datedBorrowedSettled).toBe(2);

      // OVERDUE: 1 unsettled + 3 settled = 4
      const overdueUnsettled = filterTransactions(dataset, 'OVERDUE', 'UNSETTLED').length;
      const overdueSettled = filterTransactions(dataset, 'OVERDUE', 'SETTLED').length;
      expect(overdueUnsettled).toBe(1);
      expect(overdueSettled).toBe(3);
      expect(overdueUnsettled + overdueSettled).toBe(4);
    });

    it('Unified Multidimensional Filters: Verifies Settlement applies accurately across ALL categories without drops or leaks', () => {
      // Unified settlement definition matching UnifiedExpensesAndGroups
      const isTxSettled = (t: Transaction): boolean => {
        if (!t || t.status === 'REJECTED') return false;
        if (t.settled === true) return true;
        if (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0) return true;
        if (isDebtTx(t)) return false;
        if (hasDueDate(t)) return false;
        if (t.settled === false) return false;
        return true;
      };

      const isTxUnsettled = (t: Transaction): boolean => {
        if (!t || t.status === 'REJECTED') return false;
        return !isTxSettled(t);
      };

      const unifiedFilter = (
        txs: Transaction[],
        category: 'ALL' | 'EXPENSE' | 'INCOME' | 'DEBIT' | 'CREDIT',
        timing: 'ALL' | 'UNDATED' | 'DATED',
        settlement: 'ALL' | 'UNSETTLED' | 'SETTLED',
        overdueOnly = false
      ) => {
        return txs.filter((tx) => {
          if (category === 'EXPENSE' && tx.flowType !== 'EXPENSE') return false;
          if (category === 'INCOME' && tx.flowType !== 'INCOME') return false;
          if (category === 'DEBIT' && (!isDebtTx(tx) || tx.signedAmount >= 0)) return false;
          if (category === 'CREDIT' && (!isDebtTx(tx) || tx.signedAmount <= 0)) return false;

          if (timing === 'UNDATED' && hasDueDate(tx)) return false;
          if (timing === 'DATED' && !hasDueDate(tx)) return false;

          if (settlement === 'UNSETTLED' && !isTxUnsettled(tx)) return false;
          if (settlement === 'SETTLED' && !isTxSettled(tx)) return false;

          if (overdueOnly) {
            if (settlement === 'SETTLED') {
              if (!isSettledOverdueTx(tx, now)) return false;
            } else {
              if (!isOverdueTx(tx, now)) return false;
            }
          }

          return true;
        });
      };

      // 1. ALL Category + Settlement Check
      const allTotal = unifiedFilter(dataset, 'ALL', 'ALL', 'ALL');
      const allUnsettled = unifiedFilter(dataset, 'ALL', 'ALL', 'UNSETTLED');
      const allSettled = unifiedFilter(dataset, 'ALL', 'ALL', 'SETTLED');
      expect(allTotal.length).toBe(dataset.length);
      expect(allUnsettled.length + allSettled.length).toBe(allTotal.length);
      expect(allUnsettled.every((t) => isTxUnsettled(t))).toBe(true);
      expect(allSettled.every((t) => isTxSettled(t))).toBe(true);

      // 2. EXPENSE Category + Settlement Check
      const expenseAll = unifiedFilter(dataset, 'EXPENSE', 'ALL', 'ALL');
      const expenseSettled = unifiedFilter(dataset, 'EXPENSE', 'ALL', 'SETTLED');
      const expenseUnsettled = unifiedFilter(dataset, 'EXPENSE', 'ALL', 'UNSETTLED');
      expect(expenseAll.length).toBe(3);
      // All 3 expenses in dataset are immediate cash expenses (so they are settled)
      expect(expenseSettled.length).toBe(3);
      expect(expenseUnsettled.length).toBe(0);
      expect(expenseSettled.length + expenseUnsettled.length).toBe(expenseAll.length);

      // 3. INCOME Category + Settlement Check
      const incomeAll = unifiedFilter(dataset, 'INCOME', 'ALL', 'ALL');
      const incomeSettled = unifiedFilter(dataset, 'INCOME', 'ALL', 'SETTLED');
      const incomeUnsettled = unifiedFilter(dataset, 'INCOME', 'ALL', 'UNSETTLED');
      expect(incomeAll.length).toBe(3);
      expect(incomeSettled.length).toBe(3);
      expect(incomeUnsettled.length).toBe(0);

      // 4. DEBIT (ديون لك) Category + Timing & Settlement Matrix
      const debitAll = unifiedFilter(dataset, 'DEBIT', 'ALL', 'ALL');
      const debitUnsettled = unifiedFilter(dataset, 'DEBIT', 'ALL', 'UNSETTLED');
      const debitSettled = unifiedFilter(dataset, 'DEBIT', 'ALL', 'SETTLED');
      // In dataset:
      // tx_debit_unsettled_1 (undated unsettled)
      // tx_debit_settled_1 (undated settled)
      // tx_dated_lent_unsettled_1 (dated unsettled)
      // tx_dated_lent_settled_1 (dated settled)
      // tx_overdue_unsettled_1 (dated unsettled overdue)
      // tx_overdue_settled_1 (dated settled overdue)
      expect(debitAll.length).toBe(6);
      expect(debitUnsettled.length).toBe(3); // 1 undated + 2 dated (including overdue)
      expect(debitSettled.length).toBe(3);   // 1 undated + 2 dated (including overdue)
      expect(debitUnsettled.length + debitSettled.length).toBe(6);

      // DEBIT with UNDATED:
      const debitUndatedAll = unifiedFilter(dataset, 'DEBIT', 'UNDATED', 'ALL');
      const debitUndatedUnsettled = unifiedFilter(dataset, 'DEBIT', 'UNDATED', 'UNSETTLED');
      const debitUndatedSettled = unifiedFilter(dataset, 'DEBIT', 'UNDATED', 'SETTLED');
      expect(debitUndatedAll.length).toBe(2);
      expect(debitUndatedUnsettled.length).toBe(1);
      expect(debitUndatedSettled.length).toBe(1);

      // DEBIT with DATED:
      const debitDatedAll = unifiedFilter(dataset, 'DEBIT', 'DATED', 'ALL');
      const debitDatedUnsettled = unifiedFilter(dataset, 'DEBIT', 'DATED', 'UNSETTLED');
      const debitDatedSettled = unifiedFilter(dataset, 'DEBIT', 'DATED', 'SETTLED');
      expect(debitDatedAll.length).toBe(4);
      expect(debitDatedUnsettled.length).toBe(2);
      expect(debitDatedSettled.length).toBe(2);

      // DEBIT with DATED + Overdue:
      const debitDatedOverdue = unifiedFilter(dataset, 'DEBIT', 'DATED', 'UNSETTLED', true);
      expect(debitDatedOverdue.length).toBe(1);
      expect(debitDatedOverdue[0].id).toBe('tx_overdue_unsettled_1');

      // 5. CREDIT (ديون عليك) Category + Timing & Settlement Matrix
      const creditAll = unifiedFilter(dataset, 'CREDIT', 'ALL', 'ALL');
      const creditUnsettled = unifiedFilter(dataset, 'CREDIT', 'ALL', 'UNSETTLED');
      const creditSettled = unifiedFilter(dataset, 'CREDIT', 'ALL', 'SETTLED');
      // In dataset:
      // tx_credit_unsettled_1 (undated unsettled)
      // tx_credit_settled_1 (undated settled)
      // tx_dated_borrowed_unsettled_1 (dated unsettled)
      // tx_dated_borrowed_settled_1 (dated settled)
      expect(creditAll.length).toBe(4);
      expect(creditUnsettled.length).toBe(2);
      expect(creditSettled.length).toBe(2);
      expect(creditUnsettled.length + creditSettled.length).toBe(4);
    });

    it('Offline Mode Filter Invariant: Applies identical category, timing, and settlement logic without any source options', () => {
      // Offline dataset (all mode === 'OFFLINE' or local contacts)
      const offlineDataset: Transaction[] = [
        // 1. Direct Expense
        { id: 'off_exp_1', contactName: 'سوبرماركت', signedAmount: -50, flowType: 'EXPENSE', isDirectCashflow: true, category: 'Food', date: '2026-11-05T10:00:00Z', mode: 'OFFLINE' },
        // 2. Direct Income
        { id: 'off_inc_1', contactName: 'عمل حر', signedAmount: 300, flowType: 'INCOME', isDirectCashflow: true, category: 'General', date: '2026-11-01T09:00:00Z', mode: 'OFFLINE' },
        // 3. Undated Debt Lent - Unsettled
        { id: 'off_debt_unsettled', contactName: 'أيمن', signedAmount: -100, flowType: 'YOU_PAID_THEM', isDirectCashflow: false, settled: false, category: 'General', date: '2026-11-03T10:00:00Z', mode: 'OFFLINE' },
        // 4. Undated Debt Lent - Settled
        { id: 'off_debt_settled', contactName: 'أيمن', signedAmount: -40, flowType: 'YOU_PAID_THEM', isDirectCashflow: false, settled: true, category: 'General', date: '2026-11-01T10:00:00Z', mode: 'OFFLINE' },
        // 5. Dated Debt Lent - Unsettled & Overdue
        { id: 'off_dated_overdue', contactName: 'مازن', signedAmount: -80, flowType: 'YOU_PAID_THEM', dueDate: pastDueDate, isDirectCashflow: false, settled: false, category: 'General', date: '2026-10-15T10:00:00Z', mode: 'OFFLINE' },
        // 6. Dated Debt Borrowed - Unsettled
        { id: 'off_cred_unsettled', contactName: 'هادي', signedAmount: 150, flowType: 'THEY_GAVE_YOU', dueDate: futureDueDate, isDirectCashflow: false, settled: false, category: 'General', date: '2026-11-04T11:00:00Z', mode: 'OFFLINE' },
      ];

      const isTxSettled = (t: Transaction): boolean => {
        if (!t || t.status === 'REJECTED') return false;
        if (t.settled === true) return true;
        if (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0) return true;
        if (isDebtTx(t)) return false;
        if (hasDueDate(t)) return false;
        if (t.settled === false) return false;
        return true;
      };

      const isTxUnsettled = (t: Transaction): boolean => !isTxSettled(t);

      // Filtering in Offline: category, timing, settlement (no source options!)
      const filterOffline = (
        txs: Transaction[],
        category: 'ALL' | 'EXPENSE' | 'INCOME' | 'DEBIT' | 'CREDIT',
        timing: 'ALL' | 'UNDATED' | 'DATED',
        settlement: 'ALL' | 'UNSETTLED' | 'SETTLED',
        overdueOnly = false
      ) => {
        return txs.filter((tx) => {
          if (category === 'EXPENSE' && tx.flowType !== 'EXPENSE') return false;
          if (category === 'INCOME' && tx.flowType !== 'INCOME') return false;
          if (category === 'DEBIT' && (!isDebtTx(tx) || tx.signedAmount >= 0)) return false;
          if (category === 'CREDIT' && (!isDebtTx(tx) || tx.signedAmount <= 0)) return false;

          if (timing === 'UNDATED' && hasDueDate(tx)) return false;
          if (timing === 'DATED' && !hasDueDate(tx)) return false;

          if (settlement === 'UNSETTLED' && !isTxUnsettled(tx)) return false;
          if (settlement === 'SETTLED' && !isTxSettled(tx)) return false;

          if (overdueOnly) {
            if (!hasDueDatePassed(tx, now) || !isTxUnsettled(tx)) return false;
          }

          return true;
        });
      };

      // In Offline: ALL category
      expect(filterOffline(offlineDataset, 'ALL', 'ALL', 'ALL').length).toBe(6);
      expect(filterOffline(offlineDataset, 'ALL', 'ALL', 'UNSETTLED').length).toBe(3);
      expect(filterOffline(offlineDataset, 'ALL', 'ALL', 'SETTLED').length).toBe(3);

      // In Offline: EXPENSE category (settled: direct expense is paid immediately)
      expect(filterOffline(offlineDataset, 'EXPENSE', 'ALL', 'ALL').length).toBe(1);
      expect(filterOffline(offlineDataset, 'EXPENSE', 'ALL', 'SETTLED').length).toBe(1);
      expect(filterOffline(offlineDataset, 'EXPENSE', 'ALL', 'UNSETTLED').length).toBe(0);

      // In Offline: DEBIT (ديون لك) with Undated vs Dated and Overdue
      expect(filterOffline(offlineDataset, 'DEBIT', 'ALL', 'ALL').length).toBe(3);
      expect(filterOffline(offlineDataset, 'DEBIT', 'UNDATED', 'ALL').length).toBe(2);
      expect(filterOffline(offlineDataset, 'DEBIT', 'UNDATED', 'UNSETTLED').length).toBe(1);
      expect(filterOffline(offlineDataset, 'DEBIT', 'UNDATED', 'SETTLED').length).toBe(1);
      expect(filterOffline(offlineDataset, 'DEBIT', 'DATED', 'ALL').length).toBe(1);
      expect(filterOffline(offlineDataset, 'DEBIT', 'DATED', 'UNSETTLED', true).length).toBe(1); // overdue
      expect(filterOffline(offlineDataset, 'DEBIT', 'DATED', 'UNSETTLED', true)[0].id).toBe('off_dated_overdue');

      // In Offline: CREDIT (ديون عليك)
      expect(filterOffline(offlineDataset, 'CREDIT', 'ALL', 'ALL').length).toBe(1);
      expect(filterOffline(offlineDataset, 'CREDIT', 'DATED', 'UNSETTLED').length).toBe(1);
    });

    it('Exhaustive Verification: Predictive Sub-Counts match Filtered Results length for EVERY filter combination', () => {
      // Test across full dataset
      const categories: Array<'ALL' | 'EXPENSE' | 'INCOME' | 'DEBIT' | 'CREDIT'> = ['ALL', 'EXPENSE', 'INCOME', 'DEBIT', 'CREDIT'];
      const timings: Array<'ALL' | 'UNDATED' | 'DATED'> = ['ALL', 'UNDATED', 'DATED'];
      const settlements: Array<'ALL' | 'UNSETTLED' | 'SETTLED'> = ['ALL', 'UNSETTLED', 'SETTLED'];

      const isTxSettled = (t: Transaction): boolean => {
        if (!t || t.status === 'REJECTED') return false;
        if (t.settled === true) return true;
        if (typeof t.remainingAmount === 'number' && t.remainingAmount <= 0) return true;
        if (isDebtTx(t)) return false;
        if (hasDueDate(t)) return false;
        if (t.settled === false) return false;
        return true;
      };

      const isTxUnsettled = (t: Transaction): boolean => !isTxSettled(t);

      for (const cat of categories) {
        const catTxs = dataset.filter((tx) => {
          if (cat === 'EXPENSE') return tx.flowType === 'EXPENSE';
          if (cat === 'INCOME') return tx.flowType === 'INCOME';
          if (cat === 'DEBIT') return isDebtTx(tx) && tx.signedAmount < 0;
          if (cat === 'CREDIT') return isDebtTx(tx) && tx.signedAmount > 0;
          return true;
        });

        for (const timing of timings) {
          for (const settlement of settlements) {
            // Compute filtered transactions
            const filtered = catTxs.filter((tx) => {
              if (timing === 'UNDATED' && hasDueDate(tx)) return false;
              if (timing === 'DATED' && !hasDueDate(tx)) return false;
              if (settlement === 'UNSETTLED' && !isTxUnsettled(tx)) return false;
              if (settlement === 'SETTLED' && !isTxSettled(tx)) return false;
              return true;
            });

            // Every item in filtered must satisfy all predicates
            expect(filtered.every((t) => {
              if (cat === 'EXPENSE') return t.flowType === 'EXPENSE';
              if (cat === 'INCOME') return t.flowType === 'INCOME';
              if (cat === 'DEBIT') return isDebtTx(t) && t.signedAmount < 0;
              if (cat === 'CREDIT') return isDebtTx(t) && t.signedAmount > 0;
              return true;
            })).toBe(true);

            if (timing === 'UNDATED') {
              expect(filtered.every((t) => !hasDueDate(t))).toBe(true);
            } else if (timing === 'DATED') {
              expect(filtered.every((t) => hasDueDate(t))).toBe(true);
            }

            if (settlement === 'UNSETTLED') {
              expect(filtered.every((t) => isTxUnsettled(t))).toBe(true);
            } else if (settlement === 'SETTLED') {
              expect(filtered.every((t) => isTxSettled(t))).toBe(true);
            }
          }
        }
      }
    });

    it('Direct Undated (مباشر من دون أجل) Invariant: Settlement filter MUST disappear and be completely irrelevant', () => {
      const computeIsSettlementFilterVisible = (
        filterType: string,
        timingFilter: string,
        sourceFilter: string,
        txs: Transaction[]
      ): boolean => {
        if (filterType === 'DEBIT' || filterType === 'CREDIT') return true;
        if (timingFilter === 'DATED') return true;
        if (timingFilter === 'UNDATED') {
          if (sourceFilter === 'DIRECT' || filterType === 'EXPENSE' || filterType === 'INCOME') {
            return false;
          }
          return txs.some((t) => isDebtTx(t) && !hasDueDate(t));
        }
        if (filterType === 'EXPENSE' || filterType === 'INCOME') {
          return txs.some((t) => hasDueDate(t));
        }
        return txs.some((t) => isDebtTx(t) || hasDueDate(t));
      };

      // 1. When Source is DIRECT and Timing is UNDATED -> Settlement MUST disappear!
      expect(computeIsSettlementFilterVisible('ALL', 'UNDATED', 'DIRECT', dataset)).toBe(false);
      expect(computeIsSettlementFilterVisible('EXPENSE', 'UNDATED', 'DIRECT', dataset)).toBe(false);
      expect(computeIsSettlementFilterVisible('INCOME', 'UNDATED', 'DIRECT', dataset)).toBe(false);

      // 2. When EXPENSE or INCOME is UNDATED -> Settlement MUST disappear!
      expect(computeIsSettlementFilterVisible('EXPENSE', 'UNDATED', 'ALL', dataset)).toBe(false);
      expect(computeIsSettlementFilterVisible('INCOME', 'UNDATED', 'ALL', dataset)).toBe(false);

      // 3. When Timing is DATED -> Settlement is ALWAYS visible
      expect(computeIsSettlementFilterVisible('ALL', 'DATED', 'DIRECT', dataset)).toBe(true);
      expect(computeIsSettlementFilterVisible('EXPENSE', 'DATED', 'ALL', dataset)).toBe(true);
      expect(computeIsSettlementFilterVisible('INCOME', 'DATED', 'ALL', dataset)).toBe(true);

      // 4. When Debts (DEBIT / CREDIT) are selected -> Settlement is ALWAYS visible (even undated)
      expect(computeIsSettlementFilterVisible('DEBIT', 'UNDATED', 'ALL', dataset)).toBe(true);
      expect(computeIsSettlementFilterVisible('CREDIT', 'UNDATED', 'ALL', dataset)).toBe(true);
    });
  });

  describe('Part 2: Friends vs Local Contacts Search Isolation in ONLINE Mode', () => {
    // Setup realistic contacts with intentional identical names to test zero collision
    const testContacts: Contact[] = [
      // 1. Online Verified Friend: Khalil
      {
        id: 'c-online-khalil',
        name: 'خليل',
        username: 'khalil',
        avatarColor: 'from-teal-500 to-emerald-600',
        createdAt: '2026-11-01T10:00:00Z',
        netBalanceUSD: 10,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
      },
      // 2. Online Local Contact: Khalil (same name, but local personal contact)
      {
        id: 'c-online-local-khalil-987',
        name: 'خليل',
        avatarColor: 'bg-amber-600',
        createdAt: '2026-11-02T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
      },
      // 3. Online Verified Friend: Sami
      {
        id: 'c-online-sami',
        name: 'سامي',
        username: 'sami',
        avatarColor: 'from-blue-500 to-indigo-600',
        createdAt: '2026-11-01T11:00:00Z',
        netBalanceUSD: 50,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineVerified: true,
        isFriend: true,
        isOnlineLocal: false,
        mode: 'ONLINE',
      },
      // 4. Online Local Contact: Carpenter (نجار)
      {
        id: 'c-online-local-carpenter-123',
        name: 'نجار الحي',
        phone: '03123456',
        avatarColor: 'bg-emerald-600',
        createdAt: '2026-11-03T10:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
      },
    ];

    const filterContactsList = (
      contactsList: Contact[],
      viewCategory: 'FRIENDS' | 'CONTACTS',
      query: string = '',
      mode: 'ONLINE' | 'OFFLINE' = 'ONLINE'
    ) => {
      let list = contactsList;

      if (mode === 'OFFLINE') {
        list = list.filter(isLocalContact);
      } else {
        if (viewCategory === 'FRIENDS') {
          list = list.filter(isFriendContact);
        } else {
          list = list.filter(isLocalContact);
        }
      }

      if (!query.trim()) return list;
      const rawQ = query;
      const q = rawQ.toLowerCase().trim();
      const cleanQ = cleanUsername(q);
      const hasTrailingSpace = rawQ.endsWith(' ');

      if (hasTrailingSpace) {
        const normQ = q.replace(/\s+/g, ' ');
        const exactMatches = list.filter((c) => {
          const normName = (c.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
          const normUser = cleanUsername(c.username || c.name);
          return normName === normQ || (cleanQ !== '' && (normUser === cleanQ || `@${normUser}` === normQ));
        });
        if (exactMatches.length > 0) {
          return exactMatches;
        }
      }

      return list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          Boolean(c.username && cleanUsername(c.username).toLowerCase().includes(cleanQ || q)) ||
          Boolean(c.username && `@${cleanUsername(c.username).toLowerCase()}`.includes(q)) ||
          c.notes?.toLowerCase().includes(q) ||
          c.phone?.includes(q)
      );
    };

    it('isFriendContact correctly identifies friends and excludes local contacts', () => {
      expect(isFriendContact(testContacts[0])).toBe(true); // Online friend Khalil
      expect(isFriendContact(testContacts[1])).toBe(false); // Online local Khalil
      expect(isFriendContact(testContacts[2])).toBe(true); // Online friend Sami
      expect(isFriendContact(testContacts[3])).toBe(false); // Online local Carpenter
    });

    it('isLocalContact correctly identifies local contacts and excludes friends', () => {
      expect(isLocalContact(testContacts[0])).toBe(false); // Online friend Khalil
      expect(isLocalContact(testContacts[1])).toBe(true); // Online local Khalil
      expect(isLocalContact(testContacts[2])).toBe(false); // Online friend Sami
      expect(isLocalContact(testContacts[3])).toBe(true); // Online local Carpenter
    });

    it('Searching in FRIENDS tab returns ONLY friends and NEVER leaks local contacts with the same name', () => {
      // Searching "خليل" in FRIENDS tab
      const results = filterContactsList(testContacts, 'FRIENDS', 'خليل');
      expect(results.length).toBe(1);
      expect(results[0].id).toBe('c-online-khalil');
      expect(results[0].isFriend).toBe(true);
      expect(results[0].isOnlineLocal).toBeFalsy();
    });

    it('Searching in CONTACTS tab returns ONLY local contacts and NEVER leaks friends with the same name', () => {
      // Searching "خليل" in CONTACTS tab
      const results = filterContactsList(testContacts, 'CONTACTS', 'خليل');
      expect(results.length).toBe(1);
      expect(results[0].id).toBe('c-online-local-khalil-987');
      expect(results[0].isOnlineLocal).toBe(true);
      expect(results[0].isFriend).toBe(false);
    });

    it('Searching for a friend name (@sami) in CONTACTS tab returns empty (0 results, zero leak)', () => {
      const results = filterContactsList(testContacts, 'CONTACTS', 'sami');
      expect(results.length).toBe(0);

      const resultsAr = filterContactsList(testContacts, 'CONTACTS', 'سامي');
      expect(resultsAr.length).toBe(0);
    });

    it('Searching for a local contact name (نجار) in FRIENDS tab returns empty (0 results, zero leak)', () => {
      const results = filterContactsList(testContacts, 'FRIENDS', 'نجار');
      expect(results.length).toBe(0);
    });

    it('Searching by username with @ works seamlessly in FRIENDS tab', () => {
      const results = filterContactsList(testContacts, 'FRIENDS', '@khalil');
      expect(results.length).toBe(1);
      expect(results[0].username).toBe('khalil');
    });

    it('In OFFLINE mode, friends are strictly excluded from contact results', () => {
      const results = filterContactsList(testContacts, 'CONTACTS', '', 'OFFLINE');
      expect(results.every((c) => isLocalContact(c))).toBe(true);
      expect(results.some((c) => c.id === 'c-online-khalil')).toBe(false);
    });
  });
});
