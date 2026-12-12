import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Contact, Transaction } from '../src/types';
import {
  isFriendContact,
  isLocalContact,
  deduplicateContactsForCategory,
  filterContactsForTab,
  resolveCategoryAfterContactCreation,
  hasTransactionDueDate,
  getTransactionCashflowKind,
  isDebtTransaction,
  isUndatedConfirmedCashflow,
  isTransactionSettled,
  isTransactionUnsettled,
  isOverdueTransaction,
  isSettledOverdueTransaction,
  computeIsSettlementFilterVisible,
  filterLedgerTransactions,
  computeLedgerPredictiveSubCounts,
} from '../src/utils/debtMatching';
import { UnifiedExpensesAndGroups } from '../src/components/UnifiedExpensesAndGroups';
import { getTransactionTermBadge } from '../src/utils/currencyRates';
import { matchesContact } from '../src/utils/searchUtils';

describe('Deep Verification: Records Filters Precision & Friends/Contacts Search Isolation', () => {
  const now = new Date('2026-11-07T12:00:00Z').getTime();
  const pastDueDate = new Date('2026-11-01T12:00:00Z').toISOString();
  const futureDueDate = new Date('2026-11-15T12:00:00Z').toISOString();

  const filterTransactions = (
    txs: Transaction[],
    filterType: string,
    debtSettlementFilter?: 'UNSETTLED' | 'SETTLED'
  ) => {
    const mapTiming =
      filterType === 'CREDIT' || filterType === 'DEBIT'
        ? 'UNDATED'
        : (filterType === 'DATED_LENT' || filterType === 'DATED_BORROWED' ? 'DATED' : 'ALL');
    const mappedFilter =
      filterType === 'DATED_LENT'
        ? 'DEBIT'
        : filterType === 'DATED_BORROWED'
        ? 'CREDIT'
        : filterType;
    const resolvedSettlement =
      debtSettlementFilter ??
      (filterType === 'ALL' || filterType === 'EXPENSE' || filterType === 'INCOME' || filterType.startsWith('EXPENSE_') || filterType.startsWith('INCOME_')
        ? 'ALL'
        : 'UNSETTLED');
    return filterLedgerTransactions(txs, {
      filterType: mappedFilter,
      timingFilter: mapTiming,
      debtSettlementFilter: resolvedSettlement,
      nowMs: now,
    }).filteredTransactions;
  };

  describe('Part 1: Records Filters Precision (Online - 100% Exact Count)', () => {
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
      expect(locResults.map((t) => t.id)).toEqual(expect.arrayContaining(['tx_exp_1', 'tx_exp_loc_1']));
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
      const unifiedFilter = (
        txs: Transaction[],
        category: 'ALL' | 'EXPENSE' | 'INCOME' | 'DEBIT' | 'CREDIT',
        timing: 'ALL' | 'UNDATED' | 'DATED',
        settlement: 'ALL' | 'UNSETTLED' | 'SETTLED',
        overdueOnly = false
      ) =>
        filterLedgerTransactions(txs, {
          filterType: category,
          timingFilter: timing,
          debtSettlementFilter: settlement,
          isOverdueOnly: overdueOnly,
          nowMs: now,
        }).filteredTransactions;

      // 1. ALL Category + Settlement Check
      const allTotal = unifiedFilter(dataset, 'ALL', 'ALL', 'ALL');
      const allUnsettled = unifiedFilter(dataset, 'ALL', 'ALL', 'UNSETTLED');
      const allSettled = unifiedFilter(dataset, 'ALL', 'ALL', 'SETTLED');
      expect(allTotal.length).toBe(dataset.length);
      expect(allUnsettled.length + allSettled.length).toBe(allTotal.length);
      expect(allUnsettled.every((t) => isTransactionUnsettled(t))).toBe(true);
      expect(allSettled.every((t) => isTransactionSettled(t))).toBe(true);

      // 2. EXPENSE Category (immediate undated cashflows hide settlement pills via computeIsSettlementFilterVisible -> returns all 3)
      const expenseAll = unifiedFilter(dataset, 'EXPENSE', 'ALL', 'ALL');
      const expenseSettled = unifiedFilter(dataset, 'EXPENSE', 'ALL', 'SETTLED');
      expect(expenseAll.length).toBe(3);
      expect(expenseSettled.length).toBe(3);
      expect(computeIsSettlementFilterVisible({ filterType: 'EXPENSE', categoryTransactions: expenseAll })).toBe(false);

      // 3. INCOME Category
      const incomeAll = unifiedFilter(dataset, 'INCOME', 'ALL', 'ALL');
      const incomeSettled = unifiedFilter(dataset, 'INCOME', 'ALL', 'SETTLED');
      expect(incomeAll.length).toBe(3);
      expect(incomeSettled.length).toBe(3);
      expect(computeIsSettlementFilterVisible({ filterType: 'INCOME', categoryTransactions: incomeAll })).toBe(false);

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

    it('Exhaustive Verification: Predictive Sub-Counts match Filtered Results length for EVERY filter combination', () => {
      // Test across full dataset
      const categories: Array<'ALL' | 'EXPENSE' | 'INCOME' | 'DEBIT' | 'CREDIT'> = ['ALL', 'EXPENSE', 'INCOME', 'DEBIT', 'CREDIT'];
      const sources: Array<'ALL' | 'DIRECT' | 'REQUEST'> = ['ALL', 'DIRECT', 'REQUEST'];
      const timings: Array<'ALL' | 'UNDATED' | 'DATED'> = ['ALL', 'UNDATED', 'DATED'];
      const settlements: Array<'ALL' | 'UNSETTLED' | 'SETTLED'> = ['ALL', 'UNSETTLED', 'SETTLED'];

      for (const cat of categories) {
        for (const source of sources) {
          for (const timing of timings) {
            for (const settlement of settlements) {
              const {
                categoryTransactions,
                filteredTransactions: filtered,
                isSettlementFilterVisible: settleVis,
              } = filterLedgerTransactions(dataset, {
                filterType: cat,
                sourceFilter: source,
                timingFilter: timing,
                debtSettlementFilter: settlement,
                nowMs: now,
              });

              const subCounts = computeLedgerPredictiveSubCounts(categoryTransactions, {
                filterType: cat,
                sourceFilter: source,
                timingFilter: timing,
                debtSettlementFilter: settlement,
                nowMs: now,
              });

              // 1. Source predictive sub-counts must match exact length when switching sourceFilter
              expect(subCounts.sourceAll).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: 'ALL',
                  timingFilter: timing,
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );
              expect(subCounts.sourceDirect).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: 'DIRECT',
                  timingFilter: timing,
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );
              expect(subCounts.sourceRequest).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: 'REQUEST',
                  timingFilter: timing,
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );

              // 2. Timing predictive sub-counts must match exact length when switching timingFilter
              expect(subCounts.timingAll).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: source,
                  timingFilter: 'ALL',
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );
              expect(subCounts.timingUndated).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: source,
                  timingFilter: 'UNDATED',
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );
              expect(subCounts.timingDated).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: source,
                  timingFilter: 'DATED',
                  debtSettlementFilter: settlement,
                  nowMs: now,
                }).filteredTransactions.length
              );

              // 3. Settlement predictive sub-counts match filtered length when switching debtSettlementFilter (for active timing)
              expect(subCounts.statusAll).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: source,
                  timingFilter: timing,
                  debtSettlementFilter: 'ALL',
                  nowMs: now,
                }).filteredTransactions.length
              );
              if (settleVis) {
                expect(subCounts.statusUnsettled).toBe(
                  filterLedgerTransactions(dataset, {
                    filterType: cat,
                    sourceFilter: source,
                    timingFilter: timing,
                    debtSettlementFilter: 'UNSETTLED',
                    nowMs: now,
                  }).filteredTransactions.length
                );
                expect(subCounts.statusSettled).toBe(
                  filterLedgerTransactions(dataset, {
                    filterType: cat,
                    sourceFilter: source,
                    timingFilter: timing,
                    debtSettlementFilter: 'SETTLED',
                    nowMs: now,
                  }).filteredTransactions.length
                );
              }

              // 4. Predictive overdue count matches exact length when toggling isOverdueOnly: true
              expect(subCounts.overdueCount).toBe(
                filterLedgerTransactions(dataset, {
                  filterType: cat,
                  sourceFilter: source,
                  timingFilter: timing,
                  debtSettlementFilter: settlement,
                  isOverdueOnly: true,
                  nowMs: now,
                }).filteredTransactions.length
              );

              // 5. Every item in filtered must satisfy all predicates
              expect(filtered.every((t) => {
                const cfKind = getTransactionCashflowKind(t);
                if (cat === 'EXPENSE') return cfKind === 'EXPENSE';
                if (cat === 'INCOME') return cfKind === 'INCOME';
                if (cat === 'DEBIT') return isDebtTransaction(t) && t.signedAmount < 0;
                if (cat === 'CREDIT') return isDebtTransaction(t) && t.signedAmount > 0;
                return true;
              })).toBe(true);

              if (timing === 'UNDATED') {
                expect(filtered.every((t) => !hasTransactionDueDate(t))).toBe(true);
              } else if (timing === 'DATED') {
                expect(filtered.every((t) => hasTransactionDueDate(t))).toBe(true);
              }

              if (settleVis && settlement === 'UNSETTLED') {
                expect(filtered.every((t) => isTransactionUnsettled(t))).toBe(true);
              } else if (settleVis && settlement === 'SETTLED') {
                expect(filtered.every((t) => isTransactionSettled(t))).toBe(true);
              }
            }
          }
        }
      }
    });

    it('Both Undated INCOME & Undated EXPENSE (Friends & Contacts, legacy/mirrored/requestCashflowKind) classify identically as SETTLED and appear together in SETTLED filter', () => {
      const makeTx = (overrides: Partial<Transaction> & Pick<Transaction, 'id' | 'signedAmount'>): Transaction => ({
        contactName: 'peer',
        category: 'General',
        date: '2026-11-10T10:00:00Z',
        ...overrides,
      });

      const mixedCashflows: Transaction[] = [
        // 1. Contacts direct undated expense (legacy settled: false + stale remainingAmount after storage reload)
        makeTx({ id: 'cf_contact_exp', flowType: 'EXPENSE', signedAmount: -40, originalAmount: 40, remainingAmount: 40, isDirectCashflow: true, status: 'CONFIRMED', settled: false }),
        // 2. Contacts direct undated income (legacy settled: false + stale remainingAmount after storage reload)
        makeTx({ id: 'cf_contact_inc', flowType: 'INCOME', signedAmount: 60, originalAmount: 60, remainingAmount: 60, isDirectCashflow: true, status: 'CONFIRMED', settled: false }),
        // 3. Friend confirmed undated expense request (settled: undefined)
        makeTx({ id: 'cf_friend_exp', flowType: 'EXPENSE', signedAmount: -30, originalAmount: 30, isDirectCashflow: false, isRequestCashflow: true, targetUsername: 'ali', status: 'CONFIRMED', settled: undefined }),
        // 4. Friend confirmed undated mirrored income request (no flowType, only requestCashflowKind + legacy settled: false)
        makeTx({ id: 'cf_friend_inc', requestCashflowKind: 'INCOME', signedAmount: 30, originalAmount: 30, isDirectCashflow: false, isRequestCashflow: true, senderUsername: 'ali', status: 'CONFIRMED', settled: false }),
        // 5. Friend confirmed undated mirrored expense request (no flowType, only isRequestCashflow + negative signedAmount)
        makeTx({ id: 'cf_friend_exp_mirror', signedAmount: -22, originalAmount: 22, isDirectCashflow: false, isRequestCashflow: true, targetUsername: 'ali', status: 'CONFIRMED', settled: false }),
        // 6. Dated unpaid income & expense (must stay UNSETTLED)
        makeTx({ id: 'cf_dated_inc', flowType: 'INCOME', signedAmount: 80, originalAmount: 80, isDirectCashflow: true, dueDate: new Date(now + 86400000).toISOString(), status: 'CONFIRMED', settled: false, remainingAmount: 80 }),
        makeTx({ id: 'cf_dated_exp', flowType: 'EXPENSE', signedAmount: -90, originalAmount: 90, isDirectCashflow: true, dueDate: new Date(now + 86400000).toISOString(), status: 'CONFIRMED', settled: false, remainingAmount: 90 }),
        // 7. Dated paid income & expense (must be SETTLED)
        makeTx({ id: 'cf_dated_inc_paid', flowType: 'INCOME', signedAmount: 55, originalAmount: 55, isDirectCashflow: true, dueDate: new Date(now + 86400000).toISOString(), status: 'CONFIRMED', settled: true, remainingAmount: 0 }),
        makeTx({ id: 'cf_dated_exp_paid', flowType: 'EXPENSE', signedAmount: -45, originalAmount: 45, isDirectCashflow: true, dueDate: new Date(now + 86400000).toISOString(), status: 'CONFIRMED', settled: true, remainingAmount: 0 }),
        // 8. Pending / Rejected / Cancelled undated cashflows (must NOT appear as SETTLED or UNSETTLED)
        makeTx({ id: 'cf_pending_inc', flowType: 'INCOME', signedAmount: 25, originalAmount: 25, isDirectCashflow: false, isRequestCashflow: true, status: 'PENDING_APPROVAL', settled: false }),
        makeTx({ id: 'cf_pending_exp', flowType: 'EXPENSE', signedAmount: -25, originalAmount: 25, isDirectCashflow: false, isRequestCashflow: true, status: 'PENDING', settled: false }),
        makeTx({ id: 'cf_rejected_inc', flowType: 'INCOME', signedAmount: 25, originalAmount: 25, isDirectCashflow: false, isRequestCashflow: true, status: 'REJECTED', settled: false }),
        makeTx({ id: 'cf_cancelled_exp', flowType: 'EXPENSE', signedAmount: -25, originalAmount: 25, isDirectCashflow: false, isRequestCashflow: true, status: 'CANCELLED' as Transaction['status'], settled: false }),
      ];

      const settledIds = mixedCashflows.filter(isTransactionSettled).map((t) => t.id);
      const unsettledIds = mixedCashflows.filter(isTransactionUnsettled).map((t) => t.id);

      expect(settledIds).toEqual([
        'cf_contact_exp',
        'cf_contact_inc',
        'cf_friend_exp',
        'cf_friend_inc',
        'cf_friend_exp_mirror',
        'cf_dated_inc_paid',
        'cf_dated_exp_paid',
      ]);
      expect(unsettledIds).toEqual(['cf_dated_inc', 'cf_dated_exp']);

      // Symmetrical classification in ALL + SETTLED filter
      const bothUndatedInSettled = mixedCashflows.filter(
        (t) =>
          (getTransactionCashflowKind(t) === 'INCOME' || getTransactionCashflowKind(t) === 'EXPENSE') &&
          !hasTransactionDueDate(t) &&
          isTransactionSettled(t)
      );
      expect(bothUndatedInSettled.map((t) => t.id)).toEqual([
        'cf_contact_exp',
        'cf_contact_inc',
        'cf_friend_exp',
        'cf_friend_inc',
        'cf_friend_exp_mirror',
      ]);

      // Undated confirmed cashflows also pass isUndatedConfirmedCashflow symmetrically
      expect(mixedCashflows.filter(isUndatedConfirmedCashflow).map((t) => t.id)).toEqual([
        'cf_contact_exp',
        'cf_contact_inc',
        'cf_friend_exp',
        'cf_friend_inc',
        'cf_friend_exp_mirror',
      ]);

      // Term badge detects Friend mirrored requestCashflowKind symmetrically without classifying as debt
      expect(getTransactionTermBadge(mixedCashflows[3], true)).toBe('طلب استلام عائد من دون أجل');
      expect(getTransactionTermBadge(mixedCashflows[4], true)).toBe('طلب سداد المصروف من دون أجل');
      expect(getTransactionTermBadge(mixedCashflows[5], true)).toBe('عوائد بأجل ⏳');
      expect(getTransactionTermBadge(mixedCashflows[6], true)).toBe('مصاريف بأجل ⏳');
    });

    it('Settlement filter visibility invariant (production helper + UnifiedExpensesAndGroups UI rendering)', () => {
      const checkVis = (
        filterType: string,
        timingFilter: string,
        sourceFilter: string,
        txs: Transaction[]
      ) =>
        computeIsSettlementFilterVisible({
          filterType,
          timingFilter,
          sourceFilter,
          categoryTransactions: txs,
        });

      // 1. When Type is ALL (even with Source DIRECT and Timing UNDATED, or empty list) -> Settlement is visible (direct debts can be undated)
      expect(checkVis('ALL', 'UNDATED', 'DIRECT', dataset)).toBe(true);
      expect(checkVis('ALL', 'UNDATED', 'DIRECT', [])).toBe(true);
      expect(checkVis('EXPENSE', 'UNDATED', 'DIRECT', dataset)).toBe(false);
      expect(checkVis('INCOME', 'UNDATED', 'DIRECT', dataset)).toBe(false);

      // 2. When EXPENSE or INCOME is UNDATED -> Settlement MUST disappear!
      expect(checkVis('EXPENSE', 'UNDATED', 'ALL', dataset)).toBe(false);
      expect(checkVis('INCOME', 'UNDATED', 'ALL', dataset)).toBe(false);

      // 3. When Timing is DATED -> Settlement is ALWAYS visible
      expect(checkVis('ALL', 'DATED', 'DIRECT', dataset)).toBe(true);
      expect(checkVis('EXPENSE', 'DATED', 'ALL', dataset)).toBe(true);
      expect(checkVis('INCOME', 'DATED', 'ALL', dataset)).toBe(true);

      // 4. When Debts (DEBIT / CREDIT) are selected -> Settlement is ALWAYS visible (even undated)
      expect(checkVis('DEBIT', 'UNDATED', 'ALL', dataset)).toBe(true);
      expect(checkVis('CREDIT', 'UNDATED', 'ALL', dataset)).toBe(true);

      // 5. Real UnifiedExpensesAndGroups SSR render shows settlement filter controls and rendered dataset records
      const html = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: dataset,
          contacts: [],
          currencyCode: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          activeSyncMode: 'ONLINE',
        })
      );
      expect(html).toContain('غير مسدد');
      expect(html).toContain('مسدد');
      expect(html).toContain('بنزين');
    });

    it('Inline ALL feed includes PENDING, CONFIRMED, and REJECTED chronologically, excludes pending/rejected from filteredNetBalance, and renders inline pending/mod/ext controls', () => {
      const makeOnlineTx = (overrides: Partial<Transaction> & Pick<Transaction, 'id' | 'signedAmount'>): Transaction => ({
        contactName: '@peer_bob',
        category: 'Loan & Repayment',
        date: '2026-11-12T10:00:00Z',
        mode: 'ONLINE',
        originalCurrency: 'USD',
        ...overrides,
      });

      const mixedStatusTxs: Transaction[] = [
        makeOnlineTx({
          id: 'tx_conf_mod',
          signedAmount: 100,
          originalAmount: 100,
          remainingAmount: 100,
          flowType: 'THEY_GAVE_YOU',
          targetUsername: 'peer_bob',
          status: 'CONFIRMED',
          date: '2026-11-12T12:00:00Z',
          note: 'ConfWithMod',
          pendingAmountModification: {
            requestedBy: 'peer_bob',
            requestedByRole: 'CREDITOR',
            previousAmount: 100,
            newAmount: 40,
            deltaAmount: -60,
            currency: 'USD',
            status: 'PENDING',
            requestedAt: '2026-11-12T12:05:00Z',
          },
        }),
        makeOnlineTx({
          id: 'tx_in_pend',
          signedAmount: 75,
          originalAmount: 75,
          remainingAmount: 75,
          flowType: 'YOU_PAID_THEM',
          senderUsername: 'peer_bob',
          targetUsername: 'me_alice',
          status: 'PENDING_APPROVAL',
          date: '2026-11-12T11:30:00Z',
          note: 'IncomingPendingDebt',
        }),
        makeOnlineTx({
          id: 'tx_out_pend',
          signedAmount: -55,
          originalAmount: 55,
          remainingAmount: 55,
          flowType: 'YOU_PAID_THEM',
          senderUsername: 'me_alice',
          targetUsername: 'peer_bob',
          status: 'PENDING_APPROVAL',
          date: '2026-11-12T11:00:00Z',
          note: 'OutgoingPendingDebt',
        }),
        makeOnlineTx({
          id: 'tx_in_ext',
          signedAmount: -90,
          originalAmount: 90,
          remainingAmount: 90,
          flowType: 'YOU_PAID_THEM',
          targetUsername: 'peer_bob',
          dueDate: '2026-11-20T10:00:00Z',
          status: 'CONFIRMED',
          date: '2026-11-12T10:30:00Z',
          note: 'ConfWithExt',
          pendingExtension: {
            requestedBy: 'peer_bob',
            newDueDate: '2026-11-27T10:00:00Z',
            status: 'PENDING',
            requestedAt: '2026-11-12T10:40:00Z',
          },
        }),
        makeOnlineTx({
          id: 'tx_rej_1',
          signedAmount: -40,
          originalAmount: 40,
          remainingAmount: 40,
          flowType: 'YOU_PAID_THEM',
          targetUsername: 'peer_bob',
          status: 'REJECTED',
          date: '2026-11-12T10:00:00Z',
          note: 'RejectedRequest',
        }),
      ];

      const allRes = filterLedgerTransactions(mixedStatusTxs, {
        txStatusFilter: 'ALL',
        activeSyncMode: 'ONLINE',
        nowMs: now,
      });

      // All 5 transactions appear together in 'ALL' sorted newest-first, NOT excluding PENDING_APPROVAL
      expect(allRes.filteredTransactions.map((t) => t.id)).toEqual([
        'tx_conf_mod',
        'tx_in_pend',
        'tx_out_pend',
        'tx_in_ext',
        'tx_rej_1',
      ]);
      // Only confirmed active debts (+100 and -90 = +10) contribute to filteredNetBalance; pending (+75 / -55) & rejected (-40) do NOT
      expect(allRes.filteredNetBalance).toBe(10);

      // SSR render shows all three status groups inline with inline action bars and wallet sufficiency check
      const inlineFeedHtml = renderToStaticMarkup(
        React.createElement(UnifiedExpensesAndGroups, {
          transactions: mixedStatusTxs,
          contacts: [],
          currencyCode: 'USD',
          lang: 'ar',
          onDeleteTransaction: () => {},
          onVerifyTransaction: () => {},
          onRespondDebtModification: () => {},
          onAcceptExtension: () => {},
          onRejectExtension: () => {},
          onOpenNegotiateModal: () => {},
          currentUsername: 'me_alice',
          walletCash: 20,
          walletCurrency: 'USD',
          activeSyncMode: 'ONLINE',
        })
      );

      expect(inlineFeedHtml).toContain('ConfWithMod');
      expect(inlineFeedHtml).toContain('IncomingPendingDebt');
      expect(inlineFeedHtml).toContain('OutgoingPendingDebt');
      expect(inlineFeedHtml).toContain('ConfWithExt');
      expect(inlineFeedHtml).toContain('RejectedRequest');
      expect(inlineFeedHtml).toContain('بانتظار موافقتك على هذه المعاملة');
      expect(inlineFeedHtml).toContain('قيد انتظار موافقة الطرف الآخر');
      expect(inlineFeedHtml).toContain('إلغاء الطلب');
      expect(inlineFeedHtml).toContain('طلب منك تخفيض مبلغ الدين دون أجل');
      expect(inlineFeedHtml).toContain('لا يوجد رصيد كافي في المحفظة لقبول هذا التخفيض');
      expect(inlineFeedHtml).toContain('طلب منك تمديد مهلة الدين');
      expect(inlineFeedHtml).not.toContain('Invalid Date');
      expect(inlineFeedHtml).toContain('مفاوضة');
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
      query: string = ''
    ) => {
      const deduped = deduplicateContactsForCategory(contactsList, [], undefined);
      return filterContactsForTab(deduped, viewCategory, query, matchesContact);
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

    it('Adding a new local contact routes to CONTACTS tab and appears strictly in CONTACTS even with @ or matching friend name', () => {
      const newLocal: Contact = {
        id: 'c-online-local-new-555',
        name: '@sami',
        createdAt: '2026-11-15T12:00:00Z',
        netBalanceUSD: 0,
        totalGivenUSD: 0,
        totalPaidUSD: 0,
        isOnline: true,
        isOnlineLocal: true,
        isOnlineVerified: false,
        isFriend: false,
        mode: 'ONLINE',
      };

      expect(resolveCategoryAfterContactCreation(newLocal)).toBe('CONTACTS');
      const all = [...testContacts, newLocal];
      const contactsTab = filterContactsList(all, 'CONTACTS');
      const friendsTab = filterContactsList(all, 'FRIENDS');

      expect(contactsTab.some((c) => c.id === 'c-online-local-new-555')).toBe(true);
      expect(friendsTab.some((c) => c.id === 'c-online-local-new-555')).toBe(false);
    });
  });
});
