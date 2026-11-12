import React, { useState, useEffect } from 'react';
import { CheckCircle2, ShieldCheck, ArrowRightLeft, AlertTriangle } from 'lucide-react';
import { Contact, NetBalance, CurrencyCode, Transaction } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';
import { formatRawInCurrency, convertFromBase, convertToBase, convertBetweenCurrencies, CURRENCY_CONFIG, isRateStale, getStaleRatesWarning } from '../utils/currencyRates';
import { parseSignedAmount } from '../utils/smartParser';
import { getNormalizedSignedAmount, isTransactionForContact, isTransactionAssociatedWithContact } from '../utils/debtMatching';

export interface RepaymentPaymentMeta {
  paidAmount: number;
  paymentCurrency: CurrencyCode;
  debtCurrency: CurrencyCode;
  exchangeRate: number;
}

interface SettleConfirmModalProps {
  isOpen: boolean;
  contact?: Contact | null;
  netBalance?: NetBalance | null;
  transaction?: Transaction | null;
  transactions?: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  currentUsername?: string;
  activeSyncMode?: 'ONLINE';
  walletCash?: number;
  walletCurrency?: CurrencyCode;
  onClose: () => void;
  onConfirm: (customAmount?: number, paymentMeta?: RepaymentPaymentMeta) => void;
}

export const SettleConfirmModal: React.FC<SettleConfirmModalProps> = ({
  isOpen,
  contact,
  netBalance,
  transaction,
  transactions = [],
  currencyCode,
  lang,
  currentUsername,
  activeSyncMode,
  walletCash,
  walletCurrency,
  onClose,
  onConfirm,
}) => {
  if (!isOpen || (!contact && !transaction)) return null;
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const targetName = transaction?.contactName || contact?.name || '';
  const isSingleTx = !!transaction;
  const isExpense = Boolean(transaction?.flowType === 'EXPENSE' || (transaction?.isDirectCashflow && (transaction?.signedAmount ?? 0) < 0));
  const isIncome = Boolean(transaction?.flowType === 'INCOME' || (transaction?.isDirectCashflow && (transaction?.signedAmount ?? 0) > 0));

  const myClean = (currentUsername || '').replace(/^@+/, '').trim().toLowerCase();
  const isYouOwe = isSingleTx
    ? (() => {
        if (isExpense) return true;
        if (isIncome) return false;
        const norm = getNormalizedSignedAmount(transaction, myClean);
        return norm > 0 || (norm === 0 && (transaction.flowType === 'THEY_GAVE_YOU' || (transaction.targetUsername && transaction.targetUsername.toLowerCase() === myClean)));
      })()
    : (netBalance?.status === 'YOU_OWE');

  const debtCurrency: CurrencyCode = transaction?.originalCurrency || currencyCode;

  // Check for opposing debts (Stage 1 Mutual Offset)
  const { hasOpposingDebts, totalOwedToYouUSD, totalYouOweUSD } = (!isSingleTx && contact) ? (() => {
    const contactActiveDebts = (transactions || []).filter((t) => {
      if (!t || t.settled || t.status === 'REJECTED' || t.status === 'PENDING_APPROVAL') return false;
      const isMatch = isTransactionForContact(t, contact, myClean) || isTransactionAssociatedWithContact(t, contact, myClean);
      if (!isMatch) return false;
      const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
      const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
      const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
      return isRegularDebt || isDatedExpense || isDatedIncome;
    });

    let sumYouOweBase = 0;
    let sumOwedToYouBase = 0;
    contactActiveDebts.forEach((t) => {
      const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
      const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
      const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, myClean);
      const rem = typeof t.remainingAmount === 'number' ? t.remainingAmount : (t.originalAmount || Math.abs(t.signedAmount || 0));
      const base = convertToBase(rem, t.originalCurrency || 'USD');
      if (norm < 0 || isDatedIncome) {
        sumOwedToYouBase += base;
      } else {
        sumYouOweBase += base;
      }
    });
    return {
      hasOpposingDebts: sumYouOweBase > 0.005 && sumOwedToYouBase > 0.005,
      totalOwedToYouUSD: sumOwedToYouBase,
      totalYouOweUSD: sumYouOweBase,
    };
  })() : { hasOpposingDebts: false, totalOwedToYouUSD: 0, totalYouOweUSD: 0 };

  const rawAmount = isSingleTx
    ? (transaction.remainingAmount !== undefined
        ? transaction.remainingAmount
        : Math.abs(transaction.originalAmount || transaction.signedAmount))
    : (() => {
        const converted = convertFromBase(Math.abs(netBalance?.netAmount || 0), debtCurrency);
        return ['LBP', 'IQD'].includes(debtCurrency)
          ? Math.round(converted)
          : Math.round(converted * 100) / 100;
      })();

  const offsetUSD = hasOpposingDebts ? Math.min(totalOwedToYouUSD, totalYouOweUSD) : 0;
  const rawOffsetAmount = hasOpposingDebts ? convertFromBase(offsetUSD, debtCurrency) : 0;
  const offsetAmount = ['LBP', 'IQD'].includes(debtCurrency)
    ? Math.round(rawOffsetAmount)
    : Math.round(rawOffsetAmount * 100) / 100;
  const formattedOffsetAmount = formatRawInCurrency(offsetAmount, debtCurrency, isArabic);

  const netRemainingUSD = hasOpposingDebts ? Math.abs(totalYouOweUSD - totalOwedToYouUSD) : 0;
  const rawNetRemaining = hasOpposingDebts ? convertFromBase(netRemainingUSD, debtCurrency) : 0;
  const netRemainingAmount = ['LBP', 'IQD'].includes(debtCurrency)
    ? Math.round(rawNetRemaining)
    : Math.round(rawNetRemaining * 100) / 100;
  const formattedNetRemaining = formatRawInCurrency(netRemainingAmount, debtCurrency, isArabic);
  const remainingIsYouOwe = totalYouOweUSD > totalOwedToYouUSD;

  const totalOwedToYouInDebt = convertFromBase(totalOwedToYouUSD, debtCurrency);
  const totalYouOweInDebt = convertFromBase(totalYouOweUSD, debtCurrency);
  const formattedTotalOwedToYou = formatRawInCurrency(
    ['LBP', 'IQD'].includes(debtCurrency) ? Math.round(totalOwedToYouInDebt) : Math.round(totalOwedToYouInDebt * 100) / 100,
    debtCurrency,
    isArabic
  );
  const formattedTotalYouOwe = formatRawInCurrency(
    ['LBP', 'IQD'].includes(debtCurrency) ? Math.round(totalYouOweInDebt) : Math.round(totalYouOweInDebt * 100) / 100,
    debtCurrency,
    isArabic
  );

  const [paymentCurrency, setPaymentCurrency] = useState<CurrencyCode>(debtCurrency);
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>(String(hasOpposingDebts ? offsetAmount : rawAmount));
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    setPaymentAmountInput(String(hasOpposingDebts ? offsetAmount : rawAmount));
    setPaymentCurrency(debtCurrency);
    setIsSubmitting(false);
  }, [rawAmount, debtCurrency, isOpen, hasOpposingDebts, offsetAmount]);

  const handlePaymentCurrencyChange = (newCurrency: CurrencyCode) => {
    const prevCurrency = paymentCurrency;
    setPaymentCurrency(newCurrency);
    if (prevCurrency === newCurrency) return;

    const parsed = parseSignedAmount(paymentAmountInput);
    const prevAmt = parsed.isValid && parsed.amount > 0 ? parsed.amount : rawAmount;
    
    // Check if the previous entered amount was equal to the full debt in the previous currency
    const fullDebtInPrev = convertBetweenCurrencies(rawAmount, debtCurrency, prevCurrency);
    const epsilonPrev = ['LBP', 'IQD'].includes(prevCurrency) ? 2 : 0.01;
    const wasFullDebt = Math.abs(prevAmt - fullDebtInPrev) <= epsilonPrev;

    const converted = wasFullDebt
      ? convertBetweenCurrencies(rawAmount, debtCurrency, newCurrency)
      : convertBetweenCurrencies(prevAmt, prevCurrency, newCurrency);

    const formatted = ['LBP', 'IQD'].includes(newCurrency)
      ? String(Math.round(converted))
      : String(Math.round(converted * 100) / 100);

    setPaymentAmountInput(formatted);
  };

  const parsedPay = parseSignedAmount(paymentAmountInput);
  const validPayAmt = hasOpposingDebts ? offsetAmount : (parsedPay.isValid && parsedPay.amount > 0 ? parsedPay.amount : 0);

  // Real-time currency conversion from payment currency into debt currency equivalent
  const rawConvertedInDebt = hasOpposingDebts
    ? offsetAmount
    : (paymentCurrency === debtCurrency
        ? validPayAmt
        : convertBetweenCurrencies(validPayAmt, paymentCurrency, debtCurrency));

  const enteredInDebtCurrency = ['LBP', 'IQD'].includes(debtCurrency)
    ? Math.round(rawConvertedInDebt)
    : Math.round(rawConvertedInDebt * 100) / 100;

  const EPSILON = ['LBP', 'IQD'].includes(debtCurrency) ? 1 : 0.005;
  const isExact = !hasOpposingDebts && validPayAmt > 0 && Math.abs(rawConvertedInDebt - rawAmount) <= EPSILON;
  const isOver = !hasOpposingDebts && (rawConvertedInDebt - rawAmount > EPSILON);
  const isPartial = !hasOpposingDebts && validPayAmt > 0 && !isExact && !isOver && rawConvertedInDebt > 0;

  // Strict minimum amount guard: Both payment currency and debt currency equivalent must be >= 0.05
  const isBelowMin = !hasOpposingDebts && validPayAmt > 0 && (validPayAmt < 0.05 || rawConvertedInDebt < 0.05);

  const remainingInDebt = isPartial ? Math.max(0, Math.round((rawAmount - rawConvertedInDebt) * 100) / 100) : 0;
  const isRemainingBelowMin = isPartial && remainingInDebt > 0 && remainingInDebt < 0.05;
  const excessInDebt = isOver ? Math.round((rawConvertedInDebt - rawAmount) * 100) / 100 : 0;
  const excessInPay = isOver
    ? Math.round(convertBetweenCurrencies(excessInDebt, debtCurrency, paymentCurrency) * 100) / 100
    : 0;

  const effWalletCurr = walletCurrency || 'USD';
  const requiredCashInWallet = convertBetweenCurrencies(validPayAmt, paymentCurrency, effWalletCurr);
  const isDirectOutflow = isExpense || (!isSingleTx && isYouOwe && !hasOpposingDebts);
  const isInsufficientWallet = !hasOpposingDebts && isDirectOutflow && typeof walletCash === 'number' && validPayAmt > 0 && (walletCash - requiredCashInWallet < -0.001);

  const formattedRawAmount = formatRawInCurrency(rawAmount, debtCurrency, isArabic);
  const formattedEnteredPay = formatRawInCurrency(validPayAmt, paymentCurrency, isArabic);
  const formattedEnteredInDebt = formatRawInCurrency(enteredInDebtCurrency, debtCurrency, isArabic);
  const formattedRemaining = formatRawInCurrency(remainingInDebt, debtCurrency, isArabic);
  const formattedExcessInPay = formatRawInCurrency(excessInPay, paymentCurrency, isArabic);
  const formattedExcessInDebt = formatRawInCurrency(excessInDebt, debtCurrency, isArabic);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        {/* Icon */}
        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto border ${
          hasOpposingDebts
            ? 'bg-blue-50 dark:bg-blue-950/30 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/40'
            : isYouOwe
            ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/40'
            : 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/40'
        }`}>
          {hasOpposingDebts ? (
            <ArrowRightLeft className="w-6 h-6 stroke-[2.2]" />
          ) : isYouOwe ? (
            <ArrowRightLeft className="w-6 h-6 stroke-[2.2]" />
          ) : (
            <ShieldCheck className="w-6 h-6 stroke-[2.2]" />
          )}
        </div>

        {/* Text */}
        <div className="text-center space-y-2">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            {isArabic
              ? hasOpposingDebts
                ? `المرحلة الأولى: مقاصة الحساب مع ${targetName}`
                : isSingleTx
                ? isExpense
                  ? (targetName ? `تأكيد دفع المصروف لـ ${targetName}` : 'تأكيد دفع المصروف')
                  : isIncome
                  ? (targetName ? `تأكيد قبض واستلام العائد من ${targetName}` : 'تأكيد قبض واستلام العائد')
                  : `تسوية المعاملة مع ${targetName}`
                : `تصفية الحساب مع ${targetName}`
              : hasOpposingDebts
              ? `Stage 1: Mutual Debt Offset with ${targetName}`
              : isSingleTx
              ? isExpense
                ? (targetName ? `Confirm Expense Payment to ${targetName}` : 'Confirm Expense Payment')
                : isIncome
                ? (targetName ? `Confirm Collection from ${targetName}` : 'Confirm Collection')
                : `Debt Settlement with ${targetName}`
              : `Account Settlement with ${targetName}`}
          </h3>
          <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
            {isArabic ? (
              hasOpposingDebts ? (
                <span>
                  يوجد معاملات متعارضة (لك وعليك) مع <strong className="text-slate-900 dark:text-zinc-200">{targetName}</strong>.
                  <br />
                  سيتم أولاً إجراء مقاصة تبادلية لإسقاط المعاملات المتقابلة دون أي خصم من محفظتك.
                </span>
              ) : isExpense ? (
                <span>
                  المبلغ المستحق للدفع: (<strong className="font-mono text-rose-600 dark:text-rose-400">{formattedRawAmount}</strong>){targetName ? ` لصالح ${targetName}` : ''}.
                  <br />
                  يمكنك دفع المبلغ كاملاً أو إدخال دفعة جزئية بأي عملة أدناه (مع خصمها من المحفظة).
                </span>
              ) : isIncome ? (
                <span>
                  المبلغ المتوقع استلامه: (<strong className="font-mono text-emerald-600 dark:text-emerald-400">{formattedRawAmount}</strong>){targetName ? ` من ${targetName}` : ''}.
                  <br />
                  حدد المبلغ المقبوض لإيداعه في المحفظة وتحديث المعاملة.
                </span>
              ) : isYouOwe ? (
                <span>
                  إجمالي المبلغ المستحق لـ <strong className="text-slate-900 dark:text-zinc-200">{targetName}</strong> هو (<strong className="font-mono text-emerald-600 dark:text-emerald-400">{formattedRawAmount}</strong>).
                  <br />
                  يمكنك سداد المبلغ كاملاً أو إدخال دفعة جزئية بأي عملة أدناه.
                </span>
              ) : (
                <span>
                  أنت صاحب الحق (<strong>الدائن</strong>) ولديك (<strong className="font-mono text-emerald-600 dark:text-emerald-400">{formattedRawAmount}</strong>) على <strong className="text-slate-900 dark:text-zinc-200">{targetName}</strong>.
                  <br />
                  حدد المبلغ المستلم لتسجيله وتحديث الحساب فوراً.
                </span>
              )
            ) : hasOpposingDebts ? (
              <span>
                Opposing debts exist with <strong>{targetName}</strong>. Settle will first perform internal mutual offset without wallet impact.
              </span>
            ) : (
              <span>
                Total amount: <strong>{formattedRawAmount}</strong> {targetName ? `with ${targetName}` : ''}.
              </span>
            )}
          </p>

          {/* Stage 1 Mutual Offset Breakdown Banner */}
          {hasOpposingDebts && (
            <div className="p-3.5 rounded-xl bg-blue-500/10 border border-blue-500/25 text-blue-900 dark:text-blue-300 text-xs space-y-2 text-right" dir={isArabic ? 'rtl' : 'ltr'}>
              <div className="font-bold flex items-center justify-between">
                <div className="flex items-center gap-1.5 justify-start">
                  <ArrowRightLeft className="w-4 h-4 text-blue-600 dark:text-blue-400 flex-shrink-0" />
                  <span>{isArabic ? 'المرحلة الأولى: مقاصة وتنقيص المعاملات' : 'Stage 1: Internal Mutual Offset'}</span>
                </div>
                <span className="text-[10px] px-2 py-0.5 rounded-md bg-blue-500/20 text-blue-700 dark:text-blue-300 font-semibold">
                  {isArabic ? 'المرحلة 1 من 2' : 'Stage 1 of 2'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-blue-500/20">
                <div className="bg-white/70 dark:bg-zinc-900/70 p-2 rounded-lg border border-blue-500/20">
                  <span className="text-slate-500 dark:text-zinc-400 block text-[10px]">{isArabic ? 'ديون لك (أعطيتهم):' : 'Owed to you:'}</span>
                  <strong className="text-emerald-600 dark:text-emerald-400 font-mono text-xs">{formattedTotalOwedToYou}</strong>
                </div>
                <div className="bg-white/70 dark:bg-zinc-900/70 p-2 rounded-lg border border-blue-500/20">
                  <span className="text-slate-500 dark:text-zinc-400 block text-[10px]">{isArabic ? 'ديون عليك (أخذت منهم):' : 'You owe:'}</span>
                  <strong className="text-rose-600 dark:text-rose-400 font-mono text-xs">{formattedTotalYouOwe}</strong>
                </div>
              </div>

              <div className="p-2 rounded-lg bg-blue-500/15 border border-blue-500/30 text-[11px] leading-relaxed flex items-center justify-between">
                <span className="font-semibold text-blue-950 dark:text-blue-200">{isArabic ? 'المتبقي بعد المقاصة:' : 'Net after offset:'}</span>
                <span className="font-mono font-bold text-slate-900 dark:text-white">
                  {formattedNetRemaining} {remainingIsYouOwe ? (isArabic ? '(دين عليك)' : '(you owe)') : (isArabic ? '(دين لك)' : '(owed to you)')}
                </span>
              </div>
            </div>
          )}

          {/* Amount Box: Stage 1 Locked Offset vs Stage 2 Standard Payment */}
          {hasOpposingDebts ? (
            <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-[#0f1422] border-2 border-blue-500/40 space-y-2 text-right" dir={isArabic ? 'rtl' : 'ltr'}>
              <div className="flex items-center justify-between text-[11px] font-bold text-blue-900 dark:text-blue-300">
                <div className="flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>{isArabic ? 'مبلغ المقاصة التبادلية المسقط:' : 'Amount to be offset:'}</span>
                </div>
                <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 bg-blue-500/10 px-2 py-0.5 rounded-md border border-blue-500/20">
                  {isArabic ? '🔒 رقم مقفل للمقاصة' : '🔒 Locked for offset'}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  disabled
                  value={formattedOffsetAmount}
                  className="w-full px-3 py-2.5 text-center text-xl font-black font-mono bg-white dark:bg-zinc-900 border-2 border-blue-400 dark:border-blue-700 rounded-xl text-blue-600 dark:text-blue-400 cursor-not-allowed select-none shadow-xs"
                />
                <div className="font-mono font-bold text-xs text-blue-700 dark:text-blue-300 px-3.5 py-3 bg-blue-100 dark:bg-blue-950/60 border-2 border-blue-400 dark:border-blue-700 rounded-xl select-none">
                  {debtCurrency}
                </div>
              </div>

              <div className="text-[10px] text-blue-800 dark:text-blue-300/90 leading-relaxed font-medium bg-blue-500/10 p-2 rounded-lg border border-blue-500/20">
                {isArabic
                  ? `💡 سيتم إسقاط هذا المبلغ (${formattedOffsetAmount}) مباشرة من ديون الطرفين دون سحب فلس واحد من محفظتك. بعد المقاصة ستتمكن من سداد الباقي (${formattedNetRemaining}) بالواجهة العادية.`
                  : `💡 This amount (${formattedOffsetAmount}) will be cancelled equally from both parties without deducting from your wallet. Settle remaining (${formattedNetRemaining}) afterwards.`}
              </div>
            </div>
          ) : (
            /* Stage 2 Standard Payment Interface */
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 mt-2 space-y-2 text-right" dir={isArabic ? 'rtl' : 'ltr'}>
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                <span>{isArabic ? 'مبلغ وعملة السداد:' : 'Payment Amount & Currency:'}</span>
                {paymentCurrency !== debtCurrency && (
                  <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                    {isArabic ? `عملة أصل الدين: ${debtCurrency}` : `Base debt: ${debtCurrency}`}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0.05"
                  step="any"
                  value={paymentAmountInput}
                  onChange={(e) => setPaymentAmountInput(e.target.value)}
                  className="w-full px-3 py-2 text-center text-lg font-bold font-mono bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
                />
                <select
                  value={paymentCurrency}
                  onChange={(e) => handlePaymentCurrencyChange(e.target.value as CurrencyCode)}
                  className="font-mono font-bold text-xs text-slate-800 dark:text-zinc-200 px-2.5 py-2.5 bg-slate-200 dark:bg-zinc-800 hover:bg-slate-300 dark:hover:bg-zinc-700 border border-slate-300 dark:border-zinc-700 rounded-xl cursor-pointer focus:outline-none transition-colors"
                  title={isArabic ? 'اختر عملة السداد' : 'Choose payment currency'}
                >
                  {Object.keys(CURRENCY_CONFIG).map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>

              {/* Below Minimum 0.05 Alert */}
              {isBelowMin && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-center leading-relaxed">
                  <span>
                    ⛔{' '}
                    {isArabic
                      ? (rawConvertedInDebt < 0.05 && validPayAmt >= 0.05
                          ? `قيمة الدفعة (${formattedEnteredPay}) تعادل أقل من 0.05 ${debtCurrency}، الحد الأدنى للسداد هو 0.05`
                          : 'الحد الأدنى للسداد هو 0.05 بأي عملة')
                      : (rawConvertedInDebt < 0.05 && validPayAmt >= 0.05
                          ? `Payment amount (${formattedEnteredPay}) is less than 0.05 ${debtCurrency}. Min payment is 0.05.`
                          : 'Minimum settlement amount is 0.05 in any currency')}
                  </span>
                </div>
              )}

              {/* Status Feedback / Warnings */}
              {transaction?.settlementRateType && (
                <div className="p-2 rounded-lg bg-slate-100 dark:bg-zinc-800 text-slate-700 dark:text-zinc-300 text-[11px] font-semibold flex items-center justify-center gap-1.5 border border-slate-200 dark:border-zinc-700">
                  {transaction.settlementRateType === 'FIXED_AT_CREATION' ? (
                    <span>🔒 {isArabic ? 'اتفاق السداد: مثبت بسعر تاريخ الإنشاء' : 'Settlement: Fixed at creation date rate'}</span>
                  ) : (
                    <span>📈 {isArabic ? 'اتفاق السداد: سعر الصرف الحي وقت السداد الفعلي' : 'Settlement: Floating market rate upon payment'}</span>
                  )}
                </div>
              )}

              {/* Prominent Overpayment Alert */}
              {isOver && (
                <div className="p-3 rounded-xl bg-rose-500/10 border-2 border-rose-500/40 text-rose-800 dark:text-rose-300 text-xs font-semibold space-y-2 text-right animate-in fade-in-50 duration-200">
                  <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-bold text-xs">
                    <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                    <span>{isArabic ? 'تنبيه ورفض: المبلغ المدخل أكبر من قيمة الدين المتبقي!' : 'Warning: Amount exceeds remaining debt!'}</span>
                  </div>
                  <div className="space-y-1 bg-rose-500/5 dark:bg-rose-950/20 p-2 rounded-lg border border-rose-500/20 text-[11px] leading-relaxed">
                    <div className="flex justify-between items-center">
                      <span className="opacity-80">{isArabic ? 'أصل الدين المتبقي:' : 'Remaining Debt:'}</span>
                      <strong className="font-mono text-emerald-700 dark:text-emerald-400">{formattedRawAmount}</strong>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="opacity-80">{isArabic ? 'المبلغ المراد دفعه:' : 'Entered Payment:'}</span>
                      <strong className="font-mono text-rose-700 dark:text-rose-300">
                        {formattedEnteredPay}
                        {paymentCurrency !== debtCurrency && ` (${formattedEnteredInDebt})`}
                      </strong>
                    </div>
                    <div className="flex justify-between items-center pt-1 border-t border-rose-500/20 font-bold">
                      <span className="text-rose-900 dark:text-rose-200">{isArabic ? 'قيمة الزيادة المرفوضة:' : 'Excess Amount (Blocked):'}</span>
                      <strong className="font-mono text-rose-600 dark:text-rose-400">
                        +{formattedExcessInPay}
                        {paymentCurrency !== debtCurrency && ` (يعادل +${formattedExcessInDebt})`}
                      </strong>
                    </div>
                  </div>
                  <p className="text-[10px] text-rose-700/90 dark:text-rose-300/80 leading-normal">
                    {isArabic
                      ? '⛔ غير مسموح بسداد مبلغ يتجاوز قيمة الدين. تم تعطيل زر التأكيد، يرجى تعديل المبلغ ليكون مساوياً للدين أو أقل منه للسداد الجزئي.'
                      : '⛔ Overpayment is not allowed. The confirmation button is disabled; adjust the payment to equal or be less than the remaining debt.'}
                  </p>
                </div>
              )}

              {isPartial && !isRemainingBelowMin && (
                <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium text-center">
                  <span>⚡ {isArabic ? `سداد جزئي: سيتبقى (${formattedRemaining}) مع بقاء موعد الاستحقاق الأصلي سارياً` : `Partial: (${formattedRemaining}) remains with original due date active`}</span>
                </div>
              )}

              {isRemainingBelowMin && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-center leading-relaxed">
                  <span>⛔ {isArabic ? `المبلغ المتبقي بعد السداد الجزئي (${formattedRemaining}) أقل من 0.05، يرجى سداد كامل المبلغ (${formattedRawAmount}) لتصفية الدين بالكامل.` : `Remaining amount after payment (${formattedRemaining}) is less than 0.05. Please pay the full amount (${formattedRawAmount}) to settle completely.`}</span>
                </div>
              )}

              {isExact && (
                <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 text-[11px] font-medium text-center">
                  <span>✓ {isArabic ? 'سداد وتصفية كامل الدين 100%' : 'Full 100% debt clearance'}</span>
                </div>
              )}

              {/* Insufficient Wallet Cash Warning Badge */}
              {isInsufficientWallet && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] flex items-start gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-500 mt-0.5" />
                  <div>
                    <p className="font-bold">
                      {isArabic ? 'رصيد المحفظة غير كافٍ لإتمام السداد' : 'Insufficient wallet balance to settle'}
                    </p>
                    <p className="font-normal text-[10px] mt-0.5 text-slate-600 dark:text-zinc-400">
                      {isArabic
                        ? `رصيدك الحالي: ${formatRawInCurrency(walletCash ?? 0, effWalletCurr, true)} والمطلوب: ${formatRawInCurrency(requiredCashInWallet, effWalletCurr, true)}. لا يمكنك سداد دين إلا بوجود رصيد كافٍ في المحفظة.`
                        : `Current balance: ${formatRawInCurrency(walletCash ?? 0, effWalletCurr, false)}, Required: ${formatRawInCurrency(requiredCashInWallet, effWalletCurr, false)}. You cannot settle a debt without sufficient funds.`}
                    </p>
                  </div>
                </div>
              )}

              {/* Stale Exchange Rates Drift Warning Badge (Requirement 3) */}
              {isRateStale() && (paymentCurrency !== debtCurrency || debtCurrency !== 'USD') && (
                <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] flex items-center gap-1.5 leading-tight">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500" />
                  <span className="font-medium">{getStaleRatesWarning(isArabic)}</span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors cursor-pointer disabled:opacity-50"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            disabled={
              isSubmitting ||
              (hasOpposingDebts
                ? offsetAmount <= 0
                : validPayAmt <= 0 || isBelowMin || isOver || isRemainingBelowMin || isInsufficientWallet)
            }
            onClick={() => {
              if (
                isSubmitting ||
                (hasOpposingDebts
                  ? offsetAmount <= 0
                  : validPayAmt <= 0 || isBelowMin || isOver || isRemainingBelowMin || isInsufficientWallet)
              )
                return;

              setIsSubmitting(true);
              try {
                if (hasOpposingDebts) {
                  onConfirm(offsetAmount);
                } else {
                  const settledInDebt = isExact ? rawAmount : enteredInDebtCurrency;
                  const computedRate =
                    paymentCurrency === debtCurrency || validPayAmt <= 0
                      ? 1
                      : Math.round((settledInDebt / validPayAmt) * 1000000) / 1000000;
                  // Pass the debt-currency equivalent amount and cross-currency payment metadata
                  onConfirm(settledInDebt, {
                    paidAmount: validPayAmt,
                    paymentCurrency,
                    debtCurrency,
                    exchangeRate: computedRate,
                  });
                }
                onClose();
              } finally {
                setIsSubmitting(false);
              }
            }}
            className={`py-2.5 px-4 rounded-xl font-bold text-xs border transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${
              hasOpposingDebts
                ? 'bg-blue-600 hover:bg-blue-700 text-white border-blue-600 dark:bg-blue-500 dark:hover:bg-blue-600 dark:border-blue-500'
                : 'bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 border-slate-900 dark:border-zinc-200'
            }`}
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            <span>
              {isSubmitting
                ? (isArabic ? 'جاري التنفيذ...' : 'Processing...')
                : hasOpposingDebts
                ? (isArabic ? `إجراء المقاصة (${formattedOffsetAmount}) ✓` : `Execute Offset (${formattedOffsetAmount}) ✓`)
                : isArabic
                ? isInsufficientWallet
                  ? 'رصيد المحفظة غير كافٍ للسداد'
                  : isOver
                  ? 'المبلغ يتجاوز المبلغ المتبقي (مرفوض)'
                  : isBelowMin
                  ? 'الحد الأدنى للسداد 0.05'
                  : isRemainingBelowMin
                  ? 'المتبقي أقل من 0.05 (سدد كاملاً)'
                  : isPartial
                  ? 'تسجيل الدفعة الجزئية'
                  : isExpense
                  ? 'تأكيد الدفع والصرف الآن 💳'
                  : isIncome
                  ? 'تأكيد الاستلام والقبض 💰'
                  : isYouOwe
                  ? 'إرسال طلب السداد للدائن'
                  : 'تأكيد الاستلام وإغلاق الدين'
                : isInsufficientWallet
                ? 'Insufficient Wallet Funds'
                : isOver
                ? 'Exceeds Debt (Blocked)'
                : validPayAmt < 0.05
                ? 'Min amount is 0.05'
                : isRemainingBelowMin
                ? 'Remainder < 0.05 (Pay in full)'
                : isPartial
                ? 'Save Partial Payment'
                : isExpense
                ? 'Confirm Expense Payment 💳'
                : isIncome
                ? 'Confirm Collection 💰'
                : isYouOwe
                ? 'Send Settle Request'
                : 'Confirm & Settle'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
