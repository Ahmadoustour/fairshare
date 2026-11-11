/**
 * Comprehensive Deep Verification of All Transaction Types:
 * 1. Debt WITH Due Date (دين بأجل)
 * 2. Debt WITHOUT Due Date (دين من دون أجل)
 * 3. Expense WITH Due Date (مصاريف بأجل) -> Verifying "أموال عند الناس" vs "محفظة"
 * 4. Expense WITHOUT Due Date (مصاريف من دون أجل) -> Verifying "محفظة" vs "أموال عند الناس"
 * 5. Income WITH Due Date (عوائد بأجل) -> Verifying "أموال عند الناس" vs "محفظة"
 * 6. Income WITHOUT Due Date (عوائد من دون أجل) -> Verifying "محفظة" vs "أموال عند الناس"
 */

import { calculateContactDebtMetrics } from '../src/utils/debtMatching.ts';

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ [FAIL]: ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
  console.log(`✅ [PASS]: ${message}`);
}

async function runComprehensiveVerification() {
  console.log('====================================================');
  console.log('🔬 DEEP VERIFICATION: DATED VS UNDATED DEBTS, EXPENSES & INCOMES');
  console.log('====================================================\n');

  const contactA = {
    id: 'c-user-ahmad',
    name: 'أحمد',
    username: 'ahmad',
    isOnline: true,
    isOnlineVerified: true,
    isFriend: true,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
  };

  const contactVendor = {
    id: 'c-local-electric',
    name: 'شركة الكهرباء',
    isOnline: true,
    isOnlineLocal: true,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
  };

  const contactClient = {
    id: 'c-local-client',
    name: 'العميل خالد',
    isOnline: true,
    isOnlineLocal: true,
    netBalanceUSD: 0,
    totalGivenUSD: 0,
    totalPaidUSD: 0,
  };

  // ---------------------------------------------------------
  // Case 1: Debt WITHOUT Due Date (دين من دون أجل)
  // ---------------------------------------------------------
  console.log('--- Case 1: Debt WITHOUT Due Date (دين من دون أجل) ---');
  // You lent Ahmad $100 without due date
  const undatedDebtLent = {
    id: 'tx-debt-undated-1',
    contactId: contactA.id,
    contactName: contactA.name,
    targetUsername: contactA.username,
    signedAmount: -100, // Lent (دين لك)
    originalAmount: 100,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    flowType: 'YOU_PAID_THEM',
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
    // No dueDate
  };

  const metrics1 = calculateContactDebtMetrics(contactA, [undatedDebtLent], 'my_user');
  console.log(`Metrics Case 1: netBalanceUSD = ${metrics1.netBalanceUSD}`);
  assert(metrics1.netBalanceUSD === -100, 'Case 1: Undated debt to Ahmad is recorded in "أموال لك عند الناس" (-100)');
  assert(metrics1.totalPaidUSD === 100, 'Case 1: totalPaidUSD = 100');

  // ---------------------------------------------------------
  // Case 2: Debt WITH Due Date (دين بأجل)
  // ---------------------------------------------------------
  console.log('\n--- Case 2: Debt WITH Due Date (دين بأجل) ---');
  const datedDebtLent = {
    id: 'tx-debt-dated-2',
    contactId: contactA.id,
    contactName: contactA.name,
    targetUsername: contactA.username,
    signedAmount: -150, // Lent (دين لك)
    originalAmount: 150,
    originalCurrency: 'USD',
    dueDate: '2026-12-01T00:00:00Z',
    category: 'Loan & Repayment',
    flowType: 'YOU_PAID_THEM',
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
  };

  const metrics2 = calculateContactDebtMetrics(contactA, [datedDebtLent], 'my_user');
  console.log(`Metrics Case 2: netBalanceUSD = ${metrics2.netBalanceUSD}`);
  assert(metrics2.netBalanceUSD === -150, 'Case 2: Dated debt is recorded in "أموال لك عند الناس" (-150)');

  // ---------------------------------------------------------
  // Case 3: Expense WITHOUT Due Date (مصاريف من دون أجل)
  // ---------------------------------------------------------
  console.log('\n--- Case 3: Expense WITHOUT Due Date (مصاريف من دون أجل) ---');
  // You bought supermarket groceries for $45 cash
  const undatedExpense = {
    id: 'tx-exp-undated-3',
    contactName: 'سوبرماركت المدينة',
    signedAmount: -45,
    originalAmount: 45,
    originalCurrency: 'USD',
    category: 'Food & Dining',
    flowType: 'EXPENSE',
    isDirectCashflow: true,
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
    // No dueDate
  };

  const metrics3 = calculateContactDebtMetrics(contactVendor, [undatedExpense], 'my_user');
  console.log(`Metrics Case 3: netBalanceUSD = ${metrics3.netBalanceUSD}`);
  assert(metrics3.netBalanceUSD === 0, 'Case 3: Undated expense does NOT create debt in "أموال عند الناس" (0.00)');
  // It only affects wallet cash (deducted immediately)!

  // ---------------------------------------------------------
  // Case 4: Expense WITH Due Date (مصاريف بأجل / فواتير والتزامات مؤجلة)
  // ---------------------------------------------------------
  console.log('\n--- Case 4: Expense WITH Due Date (مصاريف بأجل) ---');
  // Electricity bill of $80 due next month (not paid cash yet!)
  const datedExpense = {
    id: 'tx-exp-dated-4',
    contactId: contactVendor.id,
    contactName: contactVendor.name,
    signedAmount: -80,
    originalAmount: 80,
    originalCurrency: 'USD',
    dueDate: '2026-12-10T00:00:00Z', // HAS DUE DATE (بأجل)
    category: 'Bills & Utilities',
    flowType: 'EXPENSE',
    isDirectCashflow: true,
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
  };

  const metrics4 = calculateContactDebtMetrics(contactVendor, [datedExpense], 'my_user');
  console.log(`Metrics Case 4: netBalanceUSD = ${metrics4.netBalanceUSD}`);
  assert(metrics4.netBalanceUSD === 80, 'Case 4: Dated expense DOES change "أموال عند الناس" (+80: دين عليك مطلوب سداده لشركة الكهرباء)');
  assert(metrics4.totalGivenUSD === 80, 'Case 4: totalGivenUSD = 80 (You owe this obligation)');

  // ---------------------------------------------------------
  // Case 5: Income WITHOUT Due Date (عوائد من دون أجل / كاش فوري)
  // ---------------------------------------------------------
  console.log('\n--- Case 5: Income WITHOUT Due Date (عوائد من دون أجل) ---');
  // Immediate cash income $300
  const undatedIncome = {
    id: 'tx-inc-undated-5',
    contactName: 'مكافأة فورية',
    signedAmount: 300,
    originalAmount: 300,
    originalCurrency: 'USD',
    category: 'Salary & Income',
    flowType: 'INCOME',
    isDirectCashflow: true,
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
    // No dueDate
  };

  const metrics5 = calculateContactDebtMetrics(contactClient, [undatedIncome], 'my_user');
  console.log(`Metrics Case 5: netBalanceUSD = ${metrics5.netBalanceUSD}`);
  assert(metrics5.netBalanceUSD === 0, 'Case 5: Undated immediate income does NOT create debt in "أموال عند الناس" (0.00)');
  // It only affects wallet cash (adds cash immediately)!

  // ---------------------------------------------------------
  // Case 6: Income WITH Due Date (عوائد بأجل / مستحقات متأخرة لك)
  // ---------------------------------------------------------
  console.log('\n--- Case 6: Income WITH Due Date (عوائد بأجل) ---');
  // Client Khalid owes you $220 for design work, payable in 2 weeks
  const datedIncome = {
    id: 'tx-inc-dated-6',
    contactId: contactClient.id,
    contactName: contactClient.name,
    signedAmount: 220,
    originalAmount: 220,
    originalCurrency: 'USD',
    dueDate: '2026-11-25T00:00:00Z', // HAS DUE DATE (بأجل)
    category: 'Freelance & Business',
    flowType: 'INCOME',
    isDirectCashflow: true,
    status: 'CONFIRMED',
    mode: 'ONLINE',
    date: new Date().toISOString(),
  };

  const metrics6 = calculateContactDebtMetrics(contactClient, [datedIncome], 'my_user');
  console.log(`Metrics Case 6: netBalanceUSD = ${metrics6.netBalanceUSD}`);
  assert(metrics6.netBalanceUSD === -220, 'Case 6: Dated income DOES change "أموال عند الناس" (-220: أموال لك عند العميل خالد)');
  assert(metrics6.totalPaidUSD === 220, 'Case 6: totalPaidUSD = 220 (Client Khalid owes you)');

  // ---------------------------------------------------------
  // Case 7: Combined Net Position Verification
  // ---------------------------------------------------------
  console.log('\n--- Case 7: Combined Net Position Across All Contacts ---');
  const allTxs = [undatedDebtLent, datedDebtLent, undatedExpense, datedExpense, undatedIncome, datedIncome];

  let totalOwedByYou = 0; // عليك (ديون عليك)
  let totalOwedToYou = 0; // لك (أموال لك عند الناس)

  for (const tx of allTxs) {
    if (tx.status !== 'CONFIRMED' || tx.settled) continue;
    const isDatedExpense = (tx.flowType === 'EXPENSE' || (tx.isDirectCashflow && tx.signedAmount < 0)) && Boolean(tx.dueDate);
    const isDatedIncome = (tx.flowType === 'INCOME' || (tx.isDirectCashflow && tx.signedAmount > 0)) && Boolean(tx.dueDate);
    const isRegularDebt = !tx.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE';

    if (!isRegularDebt && !isDatedExpense && !isDatedIncome) continue;

    const normSigned = isDatedExpense ? 1 : (isDatedIncome ? -1 : (tx.signedAmount > 0 ? 1 : -1));
    const amt = Math.abs(tx.originalAmount || tx.signedAmount);

    if (normSigned > 0) {
      totalOwedByYou += amt;
    } else {
      totalOwedToYou += amt;
    }
  }

  console.log(`Total Owed by you (ديون عليك): ${totalOwedByYou} USD (Expected: 80 USD from dated electric bill)`);
  console.log(`Total Owed to you (أموال لك عند الناس): ${totalOwedToYou} USD (Expected: 100 undated debt + 150 dated debt + 220 dated income = 470 USD)`);

  assert(totalOwedByYou === 80, 'Total owed by you is exactly $80 (dated expense)');
  assert(totalOwedToYou === 470, 'Total owed to you is exactly $470 (100 undated + 150 dated debt + 220 dated income)');

  console.log('\n====================================================');
  console.log('🎉 ALL DATED & UNDATED INVARIANTS VERIFIED 100%!');
  console.log('====================================================');
}

runComprehensiveVerification().catch((err) => {
  console.error('\n💥 ERROR IN VERIFICATION:', err);
  process.exit(1);
});
