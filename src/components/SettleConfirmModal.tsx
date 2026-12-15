import React, { useState, useEffect } from 'react';
import { CheckCircle2, ShieldCheck, ArrowRightLeft, AlertTriangle, Lock, Loader2 } from 'lucide-react';
import { Contact, NetBalance, CurrencyCode, Transaction } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';
import {
  formatRawInCurrency,
  convertFromBase,
  convertForTransaction,
  getTxEffectiveRateFromUSD,
  hasFixedRateSnapshotForCurrencies,
  FixedRateTxContext,
  CURRENCY_CONFIG,
  isRateStale,
  getStaleRatesWarning,
  isZeroDecimalCurrency,
} from '../utils/currencyRates';
import { parseSignedAmount } from '../utils/smartParser';
import {
  getNormalizedSignedAmount,
  isTransactionForContact,
  isTransactionAssociatedWithContact,
  isFriendContact,
  isSettlementTransaction,
  getSettlementRequestCountInLast24Hours,
  isDirectSettlementLimitReachedInLast24Hours,
  getUnifiedLimitReachedMessage,
  getTransactionCashflowKind,
  hasTransactionDueDate,
  isDebtTransaction,
  isTransactionUnsettled,
} from '../utils/debtMatching';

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
  onConfirm: (
    customAmount?: number,
    paymentMeta?: RepaymentPaymentMeta
  ) => Promise<{ ok: boolean; error?: string } | boolean | void> | { ok: boolean; error?: string } | boolean | void;
}

export const SettleConfirmModal: React.FC<SettleConfirmModalProps> = (props) => {
  if (!props.isOpen || (!props.contact && !props.transaction)) return null;
  return <SettleConfirmModalContent {...props} />;
};

export interface SettlePaymentValidationResult {
  rawConvertedInDebt: number;
  enteredInDebtCurrency: number;
  isExact: boolean;
  isOver: boolean;
  isPartial: boolean;
  isBelowMin: boolean;
  remainingInDebt: number;
  isRemainingBelowMin: boolean;
  excessInDebt: number;
  excessInPay: number;
}

export function computeSettlePaymentValidation(params: {
  hasOpposingDebts: boolean;
  offsetAmount: number;
  validPayAmt: number;
  paymentCurrency: CurrencyCode;
  debtCurrency: CurrencyCode;
  rawAmount: number;
  transaction?: FixedRateTxContext;
}): SettlePaymentValidationResult {
  const { hasOpposingDebts, offsetAmount, validPayAmt, paymentCurrency, debtCurrency, rawAmount, transaction } = params;
  const rawConvertedInDebt = hasOpposingDebts
    ? offsetAmount
    : (paymentCurrency === debtCurrency
        ? validPayAmt
        : convertForTransaction(transaction, validPayAmt, paymentCurrency, debtCurrency));

  const isZeroDecDebt = isZeroDecimalCurrency(debtCurrency);
  const isZeroDecPay = isZeroDecimalCurrency(paymentCurrency);

  const enteredInDebtCurrency = isZeroDecDebt
    ? Math.round(rawConvertedInDebt)
    : Math.round(rawConvertedInDebt * 100) / 100;

  const EPSILON = isZeroDecDebt ? 1 : 0.005;
  const isExact = !hasOpposingDebts && validPayAmt > 0 && Math.abs(rawConvertedInDebt - rawAmount) <= EPSILON;
  const isOver = !hasOpposingDebts && (rawConvertedInDebt - rawAmount > EPSILON);
  const isPartial = !hasOpposingDebts && validPayAmt > 0 && !isExact && !isOver && rawConvertedInDebt > 0;

  const minPayAmt = isZeroDecPay ? 1 : 0.05;
  const minDebtAmt = isZeroDecDebt ? 1 : 0.05;

  // Strict minimum amount guard: Both payment currency and debt currency equivalent must meet currency minimum (1 for zero-decimal, 0.05 otherwise)
  const isBelowMin =
    !hasOpposingDebts &&
    validPayAmt > 0 &&
    (validPayAmt < minPayAmt || (isZeroDecDebt ? rawConvertedInDebt < 1 : rawConvertedInDebt < 0.05));

  const remainingInDebt = isPartial
    ? Math.max(0, isZeroDecDebt ? Math.round(rawAmount - rawConvertedInDebt) : Math.round((rawAmount - rawConvertedInDebt) * 100) / 100)
    : 0;
  const isRemainingBelowMin = isPartial && remainingInDebt > 0 && remainingInDebt < minDebtAmt;
  const excessInDebt = isOver
    ? (isZeroDecDebt ? Math.round(rawConvertedInDebt - rawAmount) : Math.round((rawConvertedInDebt - rawAmount) * 100) / 100)
    : 0;
  const rawExcessInPay = isOver ? convertForTransaction(transaction, excessInDebt, debtCurrency, paymentCurrency) : 0;
  const excessInPay = isOver
    ? (isZeroDecPay ? Math.round(rawExcessInPay) : Math.round(rawExcessInPay * 100) / 100)
    : 0;

  return {
    rawConvertedInDebt,
    enteredInDebtCurrency,
    isExact,
    isOver,
    isPartial,
    isBelowMin,
    remainingInDebt,
    isRemainingBelowMin,
    excessInDebt,
    excessInPay,
  };
}

const SettleConfirmModalContent: React.FC<SettleConfirmModalProps> = ({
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
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const targetName = transaction?.contactName || contact?.name || '';
  const isSingleTx = !!transaction;
  const isExpense = Boolean(transaction?.flowType === 'EXPENSE' || ((transaction?.isDirectCashflow || transaction?.isRequestCashflow) && (transaction?.signedAmount ?? 0) < 0));
  const isIncome = Boolean(transaction?.flowType === 'INCOME' || ((transaction?.isDirectCashflow || transaction?.isRequestCashflow) && (transaction?.signedAmount ?? 0) > 0));

  const myClean = (currentUsername || '').replace(/^@+/, '').trim().toLowerCase();
  const isYouOwe = transaction
    ? (() => {
        if (isExpense) return true;
        if (isIncome) return false;
        const norm = getNormalizedSignedAmount(transaction, myClean);
        return norm > 0 || (norm === 0 && (transaction.flowType === 'THEY_GAVE_YOU' || (transaction.targetUsername && transaction.targetUsername.toLowerCase() === myClean)));
      })()
    : (netBalance?.status === 'YOU_OWE');

  const debtCurrency: CurrencyCode = transaction?.originalCurrency || currencyCode;

  // Check for opposing debts (Stage 1 Mutual Offset)
  const { hasOpposingDebts, totalOwedToYouUSD, totalYouOweUSD, contactActiveDebts } = (isOpen && !isSingleTx && contact) ? (() => {
    const activeList = (transactions || []).filter((t) => {
      if (!t || !isTransactionUnsettled(t)) return false;
      const isMatch = isTransactionForContact(t, contact, myClean) || isTransactionAssociatedWithContact(t, contact, myClean);
      if (!isMatch) return false;
      const cfKind = getTransactionCashflowKind(t);
      const isDated = hasTransactionDueDate(t);
      const isDatedExpense = cfKind === 'EXPENSE' && isDated;
      const isDatedIncome = cfKind === 'INCOME' && isDated;
      const isRegularDebt = isDebtTransaction(t);
      return isRegularDebt || isDatedExpense || isDatedIncome;
    });

    let sumYouOweBase = 0;
    let sumOwedToYouBase = 0;
    activeList.forEach((t) => {
      const cfKind = getTransactionCashflowKind(t);
      const isDated = hasTransactionDueDate(t);
      const isDatedExpense = cfKind === 'EXPENSE' && isDated;
      const isDatedIncome = cfKind === 'INCOME' && isDated;
      const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, myClean);
      const rem = typeof t.remainingAmount === 'number' ? t.remainingAmount : (t.originalAmount || Math.abs(t.signedAmount || 0));
      const base = convertForTransaction(t, rem, t.originalCurrency || 'USD', 'USD');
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
      contactActiveDebts: activeList,
    };
  })() : { hasOpposingDebts: false, totalOwedToYouUSD: 0, totalYouOweUSD: 0, contactActiveDebts: [] as Transaction[] };

  const effectiveRateTx: Transaction | null | undefined = isSingleTx
    ? transaction
    : (!hasOpposingDebts && contactActiveDebts.length === 1 && contactActiveDebts[0]?.settlementRateType === 'FIXED_AT_CREATION'
        ? contactActiveDebts[0]
        : undefined);

  const rawAmount = transaction
    ? (transaction.remainingAmount !== undefined
        ? transaction.remainingAmount
        : Math.abs(transaction.originalAmount || transaction.signedAmount))
    : (() => {
        if (effectiveRateTx) {
          if (effectiveRateTx.originalCurrency === debtCurrency) {
            return effectiveRateTx.remainingAmount !== undefined
              ? effectiveRateTx.remainingAmount
              : Math.abs(effectiveRateTx.originalAmount || effectiveRateTx.signedAmount);
          }
          const convertedFixed = convertForTransaction(effectiveRateTx, Math.abs(netBalance?.netAmount || 0), 'USD', debtCurrency);
          return ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurrency)
            ? Math.round(convertedFixed)
            : Math.round(convertedFixed * 100) / 100;
        }
        const converted = convertFromBase(Math.abs(netBalance?.netAmount || 0), debtCurrency);
        return ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurrency)
          ? Math.round(converted)
          : Math.round(converted * 100) / 100;
      })();

  const offsetUSD = hasOpposingDebts ? Math.min(totalOwedToYouUSD, totalYouOweUSD) : 0;
  const rawOffsetAmount = hasOpposingDebts ? convertFromBase(offsetUSD, debtCurrency) : 0;
  const offsetAmount = ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurrency)
    ? Math.round(rawOffsetAmount)
    : Math.round(rawOffsetAmount * 100) / 100;
  const formattedOffsetAmount = formatRawInCurrency(offsetAmount, debtCurrency, isArabic);

  const netRemainingUSD = hasOpposingDebts ? Math.abs(totalYouOweUSD - totalOwedToYouUSD) : 0;
  const rawNetRemaining = hasOpposingDebts ? convertFromBase(netRemainingUSD, debtCurrency) : 0;
  const netRemainingAmount = ['LBP', 'IQD', 'JPY', 'IRR'].includes(debtCurrency)
    ? Math.round(rawNetRemaining)
    : Math.round(rawNetRemaining * 100) / 100;
  const formattedNetRemaining = formatRawInCurrency(netRemainingAmount, debtCurrency, isArabic);

  const [paymentCurrency, setPaymentCurrency] = useState<CurrencyCode>(debtCurrency);
  const [paymentAmountInput, setPaymentAmountInput] = useState<string>(String(hasOpposingDebts ? offsetAmount : rawAmount));
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setPaymentAmountInput(String(hasOpposingDebts ? offsetAmount : rawAmount));
    setPaymentCurrency(debtCurrency);
    setIsSubmitting(false);
    setErrorMessage(null);
  }, [rawAmount, debtCurrency, isOpen, hasOpposingDebts, offsetAmount]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  const handlePaymentCurrencyChange = (newCurrency: CurrencyCode) => {
    const prevCurrency = paymentCurrency;
    setPaymentCurrency(newCurrency);
    if (prevCurrency === newCurrency) return;

    const parsed = parseSignedAmount(paymentAmountInput);
    const prevAmt = parsed.isValid && parsed.amount > 0 ? parsed.amount : rawAmount;
    
    // Check if the previous entered amount was equal to the full debt in the previous currency
    const fullDebtInPrev = convertForTransaction(effectiveRateTx, rawAmount, debtCurrency, prevCurrency);
    const epsilonPrev = ['LBP', 'IQD', 'JPY', 'IRR'].includes(prevCurrency) ? 2 : 0.01;
    const wasFullDebt = Math.abs(prevAmt - fullDebtInPrev) <= epsilonPrev;

    const converted = wasFullDebt
      ? convertForTransaction(effectiveRateTx, rawAmount, debtCurrency, newCurrency)
      : convertForTransaction(effectiveRateTx, prevAmt, prevCurrency, newCurrency);

    const formatted = isZeroDecimalCurrency(newCurrency)
      ? String(Math.round(converted))
      : String(Math.round(converted * 100) / 100);

    setPaymentAmountInput(formatted);
  };

  const parsedPay = parseSignedAmount(paymentAmountInput);
  const validPayAmt = hasOpposingDebts ? offsetAmount : (parsedPay.isValid && parsedPay.amount > 0 ? parsedPay.amount : 0);

  // Real-time currency conversion from payment currency into debt currency equivalent
  const {
    rawConvertedInDebt,
    enteredInDebtCurrency,
    isExact,
    isOver,
    isPartial,
    isBelowMin,
    remainingInDebt,
    isRemainingBelowMin,
    excessInDebt,
    excessInPay,
  } = computeSettlePaymentValidation({
    hasOpposingDebts,
    offsetAmount,
    validPayAmt,
    paymentCurrency,
    debtCurrency,
    rawAmount,
    transaction: effectiveRateTx,
  });

  const effWalletCurr = walletCurrency || 'USD';
  const requiredCashInWallet = convertForTransaction(effectiveRateTx, validPayAmt, paymentCurrency, effWalletCurr);
  const isDirectOutflow = isExpense || (isYouOwe && !hasOpposingDebts);
  const isInsufficientWallet = !hasOpposingDebts && isDirectOutflow && typeof walletCash === 'number' && validPayAmt > 0 && (walletCash - requiredCashInWallet < -0.001);

  const formattedRawAmount = formatRawInCurrency(rawAmount, debtCurrency, isArabic);
  const formattedEnteredPay = formatRawInCurrency(validPayAmt, paymentCurrency, isArabic);
  const formattedEnteredInDebt = formatRawInCurrency(enteredInDebtCurrency, debtCurrency, isArabic);
  const formattedRemaining = formatRawInCurrency(remainingInDebt, debtCurrency, isArabic);
  const formattedExcessInPay = formatRawInCurrency(excessInPay, paymentCurrency, isArabic);
  const formattedExcessInDebt = formatRawInCurrency(excessInDebt, debtCurrency, isArabic);

  const isBilateralDatedRequest = Boolean(
    isSingleTx &&
    transaction?.isRequestCashflow &&
    transaction?.dueDate &&
    (Boolean(transaction?.targetUsername) || Boolean(transaction?.senderUsername))
  );
  const isDirectTx = Boolean(
    isSingleTx
      ? (
          transaction?.isDirectDebt ||
          (transaction?.isDirectCashflow && !transaction?.isRequestCashflow) ||
          ((transaction?.flowType === 'INCOME' || transaction?.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
          (!transaction?.targetUsername && !transaction?.senderUsername) ||
          transaction?.contactId?.startsWith('c-local-') ||
          transaction?.contactId?.startsWith('c-online-local-')
        )
      : !(contact && isFriendContact(contact) && (activeSyncMode ?? 'ONLINE') === 'ONLINE')
  );
  const isRequestTransaction = !isDirectTx;
  const requiresPeerApproval = isRequestTransaction && (activeSyncMode ?? 'ONLINE') === 'ONLINE';

  const isSettlementLimitReached = (() => {
    if (hasOpposingDebts) {
      return false;
    }
    if (requiresPeerApproval) {
      if (isSingleTx && transaction) {
        return getSettlementRequestCountInLast24Hours(transaction, transactions) >= 3;
      }
      if (!isSingleTx && contact) {
        const contactDebts = (transactions || []).filter((t) => {
          if (!t || t.settled || t.isDirectDebt || t.status === 'REJECTED' || t.status === 'CANCELLED' || Boolean(t.canceledBy) || t.status === 'PENDING_APPROVAL') return false;
          if (t.isDirectCashflow && !t.isRequestCashflow) return false;
          if (isSettlementTransaction(t)) return false;
          const isMatch = isTransactionForContact(t, contact, myClean) || isTransactionAssociatedWithContact(t, contact, myClean);
          if (!isMatch) return false;
          const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isRequestCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
          const isDatedIncome = (t.flowType === 'INCOME' || (t.isRequestCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
          const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
          if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;
          if (isYouOwe) {
            return isDatedExpense || (isRegularDebt && getNormalizedSignedAmount(t, myClean) > 0);
          }
          return isDatedIncome || (isRegularDebt && getNormalizedSignedAmount(t, myClean) < 0);
        });
        if (contactDebts.length > 0 && contactDebts.every((d) => getSettlementRequestCountInLast24Hours(d, transactions) >= 3)) {
          return true;
        }
      }
      return false;
    }
    if (isDirectTx) {
      if (isSingleTx && transaction) {
        return isDirectSettlementLimitReachedInLast24Hours(transaction);
      }
      if (!isSingleTx && contact) {
        const contactDirectDebts = (transactions || []).filter((t) => {
          if (!t || t.settled || t.status === 'REJECTED' || t.status === 'CANCELLED' || Boolean(t.canceledBy) || t.status === 'PENDING_APPROVAL') return false;
          if (t.isDirectCashflow && !t.dueDate) return false;
          if (isSettlementTransaction(t)) return false;
          const isMatch = isTransactionForContact(t, contact, myClean) || isTransactionAssociatedWithContact(t, contact, myClean);
          if (!isMatch) return false;
          const isDatedExpense = (t.flowType === 'EXPENSE' || (t.isDirectCashflow && t.signedAmount < 0)) && Boolean(t.dueDate);
          const isDatedIncome = (t.flowType === 'INCOME' || (t.isDirectCashflow && t.signedAmount > 0)) && Boolean(t.dueDate);
          const isRegularDebt = !t.isDirectCashflow && t.flowType !== 'INCOME' && t.flowType !== 'EXPENSE';
          if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return false;
          if (isYouOwe) {
            return isDatedExpense || (isRegularDebt && getNormalizedSignedAmount(t, myClean) > 0);
          }
          return isDatedIncome || (isRegularDebt && getNormalizedSignedAmount(t, myClean) < 0);
        });
        if (contactDirectDebts.length > 0 && contactDirectDebts.every((d) => isDirectSettlementLimitReachedInLast24Hours(d))) {
          return true;
        }
      }
    }
    return false;
  })();

  const accentText = isRequestTransaction ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400';
  const accentBg = isRequestTransaction ? 'bg-blue-500/10' : 'bg-emerald-500/10';
  const accentBorder = isRequestTransaction ? 'border-blue-500/20' : 'border-emerald-500/20';
  const accentBadgeText = isRequestTransaction ? 'text-blue-700 dark:text-blue-400' : 'text-emerald-700 dark:text-emerald-400';
  const accentFocus = isRequestTransaction ? 'focus:border-blue-500' : 'focus:border-emerald-500';
  const accentIconBox = isRequestTransaction
    ? 'bg-blue-50 dark:bg-blue-950/30 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-800/40'
    : 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/40';
  const accentBtn = isRequestTransaction
    ? 'bg-blue-600 hover:bg-blue-500 text-white border-blue-600 dark:border-blue-500 shadow-blue-500/20'
    : 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-600 dark:border-emerald-500 shadow-emerald-500/20';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-xs md:backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4 isolate transform-gpu"
        role="dialog"
        aria-modal="true"
      >
        {/* Icon */}
        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto border ${accentIconBox}`}>
          {isYouOwe ? (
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
                ? (targetName ? `مقاصة الحساب مع ${targetName}` : 'مقاصة الحساب')
                : isSingleTx
                ? (targetName ? `تصفية المعاملة مع ${targetName}` : 'تصفية المعاملة')
                : (targetName ? `تصفية الحساب مع ${targetName}` : 'تصفية الحساب')
              : hasOpposingDebts
              ? (targetName ? `Account Offset with ${targetName}` : 'Account Offset')
              : isSingleTx
              ? (targetName ? `Transaction Settlement with ${targetName}` : 'Transaction Settlement')
              : (targetName ? `Account Settlement with ${targetName}` : 'Account Settlement')}
          </h3>

          {/* Amount Box: Stage 1 Offset vs Stage 2 Standard Payment */}
          {hasOpposingDebts ? (
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 mt-2 space-y-2.5 text-right" dir={isArabic ? 'rtl' : 'ltr'}>
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                <span>{isArabic ? 'مبلغ المقاصة:' : 'Offset Amount:'}</span>
                <span className={`font-mono text-[10px] ${accentText}`}>
                  {debtCurrency}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  disabled
                  value={offsetAmount}
                  className="w-full px-3 py-2 text-center text-lg font-bold font-mono bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white cursor-default select-none focus:outline-none"
                />
                <div className="font-mono font-bold text-xs text-slate-800 dark:text-zinc-200 px-3 py-2.5 bg-slate-200 dark:bg-zinc-800 border border-slate-300 dark:border-zinc-700 rounded-xl select-none">
                  {debtCurrency}
                </div>
              </div>

              <div className={`p-2 rounded-lg ${accentBg} border ${accentBorder} ${accentBadgeText} text-[11px] font-medium text-center`}>
                <span>✓ {isArabic ? `سيتم إسقاط ${formattedOffsetAmount} مباشرة من ديون الطرفين` : `${formattedOffsetAmount} will be offset directly between both parties`}</span>
              </div>

              <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-200 dark:border-zinc-800 font-semibold">
                <span className="text-slate-600 dark:text-zinc-400">{isArabic ? 'المتبقي بعد المقاصة:' : 'Remaining after offset:'}</span>
                <span className={`font-mono font-bold ${accentText} text-sm`}>
                  {formattedNetRemaining}
                </span>
              </div>
            </div>
          ) : (
            /* Stage 2 Standard Payment Interface */
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 mt-2 space-y-2 text-right" dir={isArabic ? 'rtl' : 'ltr'}>
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                <span>{isArabic ? 'مبلغ وعملة السداد:' : 'Payment Amount & Currency:'}</span>
                {paymentCurrency !== debtCurrency && (
                  <span className={`font-mono text-[10px] ${accentText}`}>
                    {isArabic ? `عملة أصل الدين: ${debtCurrency}` : `Debt principal currency: ${debtCurrency}`}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={isZeroDecimalCurrency(paymentCurrency) ? '1' : '0.05'}
                  step="any"
                  disabled={isSubmitting}
                  value={paymentAmountInput}
                  onChange={(e) => {
                    setPaymentAmountInput(e.target.value);
                    if (errorMessage) setErrorMessage(null);
                  }}
                  className={`w-full px-3 py-2 text-center text-lg font-bold font-mono bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white focus:outline-none disabled:opacity-60 ${accentFocus}`}
                />
                <select
                  disabled={isSubmitting}
                  value={paymentCurrency}
                  onChange={(e) => handlePaymentCurrencyChange(e.target.value as CurrencyCode)}
                  className="font-mono font-bold text-xs text-slate-800 dark:text-zinc-200 px-2.5 py-2.5 bg-slate-200 dark:bg-zinc-800 hover:bg-slate-300 dark:hover:bg-zinc-700 border border-slate-300 dark:border-zinc-700 rounded-xl cursor-pointer focus:outline-none transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
                  title={isArabic ? 'اختر عملة السداد' : 'Choose payment currency'}
                >
                  {Object.keys(CURRENCY_CONFIG).map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </div>

              {/* Below Minimum Alert */}
              {isBelowMin && (() => {
                const minPayStr = isZeroDecimalCurrency(paymentCurrency) ? '1' : '0.05';
                const minDebtStr = isZeroDecimalCurrency(debtCurrency) ? '1' : '0.05';
                const minPayNum = isZeroDecimalCurrency(paymentCurrency) ? 1 : 0.05;
                const minDebtNum = isZeroDecimalCurrency(debtCurrency) ? 1 : 0.05;
                return (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-center leading-relaxed">
                  <span>
                    ⛔{' '}
                    {isArabic
                      ? (rawConvertedInDebt < minDebtNum && validPayAmt >= minPayNum
                          ? `قيمة الدفعة (${formattedEnteredPay}) تعادل أقل من ${minDebtStr} ${debtCurrency}`
                          : `الحد الأدنى للسداد هو ${minPayStr} ${paymentCurrency}`)
                      : (rawConvertedInDebt < minDebtNum && validPayAmt >= minPayNum
                          ? `Payment amount (${formattedEnteredPay}) is less than ${minDebtStr} ${debtCurrency}.`
                          : `Minimum settlement amount is ${minPayStr} ${paymentCurrency}`)}
                  </span>
                </div>
                );
              })()}


              {/* Prominent Overpayment Alert */}
              {isOver && (
                <div className="p-3 rounded-xl bg-rose-500/10 border-2 border-rose-500/40 text-rose-800 dark:text-rose-300 text-xs font-semibold space-y-2 text-right isolate overflow-hidden transform-gpu">
                  <div className="flex items-center gap-2 text-rose-700 dark:text-rose-400 font-bold text-xs">
                    <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                    <span>{isArabic ? 'تنبيه ورفض: المبلغ المدخل أكبر من قيمة الدين المتبقي!' : 'Warning & Rejection: Entered amount exceeds remaining debt!'}</span>
                  </div>
                  <div className="space-y-1 bg-rose-500/5 dark:bg-rose-950/20 p-2 rounded-lg border border-rose-500/20 text-[11px] leading-relaxed">
                    <div className="flex justify-between items-center">
                      <span className="opacity-80">{isArabic ? 'أصل الدين المتبقي:' : 'Remaining Debt Principal:'}</span>
                      <strong className={`font-mono ${accentText}`}>{formattedRawAmount}</strong>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="opacity-80">{isArabic ? 'المبلغ المراد دفعه:' : 'Amount to pay:'}</span>
                      <strong className="font-mono text-rose-700 dark:text-rose-300">
                        {formattedEnteredPay}
                        {paymentCurrency !== debtCurrency && ` (${formattedEnteredInDebt})`}
                      </strong>
                    </div>
                    <div className="flex justify-between items-center pt-1 border-t border-rose-500/20 font-bold">
                      <span className="text-rose-900 dark:text-rose-200">{isArabic ? 'قيمة الزيادة المرفوضة:' : 'Rejected excess amount:'}</span>
                      <strong className="font-mono text-rose-600 dark:text-rose-400">
                        +{formattedExcessInPay}
                        {paymentCurrency !== debtCurrency && ` (${isArabic ? 'يعادل' : 'equiv.'} +${formattedExcessInDebt})`}
                      </strong>
                    </div>
                  </div>
                  <p className="text-[10px] text-rose-700/90 dark:text-rose-300/80 leading-normal">
                    {isArabic
                      ? '⛔ غير مسموح بسداد مبلغ يتجاوز قيمة الدين. تم تعطيل زر التأكيد، يرجى تعديل المبلغ ليكون مساوياً للدين أو أقل منه للسداد الجزئي.'
                      : '⛔ Paying an amount exceeding the debt value is not allowed. The confirmation button is disabled; please adjust the amount to equal the debt or be less for partial settlement.'}
                  </p>
                </div>
              )}

              {isPartial && !isRemainingBelowMin && (
                <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium text-center isolate overflow-hidden transform-gpu">
                  <span>{isArabic ? `⚡ سيتبقى ${formattedRemaining}` : `⚡ Remaining ${formattedRemaining}`}</span>
                </div>
              )}

              {isRemainingBelowMin && (() => {
                const minDebtStr = isZeroDecimalCurrency(debtCurrency) ? '1' : '0.05';
                return (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-center leading-relaxed isolate overflow-hidden transform-gpu">
                  <span>⛔ {isArabic ? `المبلغ المتبقي بعد السداد الجزئي (${formattedRemaining}) أقل من ${minDebtStr}، يرجى سداد كامل المبلغ (${formattedRawAmount}) لتصفية الدين بالكامل.` : `Remaining amount after payment (${formattedRemaining}) is less than ${minDebtStr}. Please pay the full amount (${formattedRawAmount}) to settle completely.`}</span>
                </div>
                );
              })()}

              {isExact && (
                <div className={`p-2 rounded-lg ${accentBg} border ${accentBorder} ${accentBadgeText} text-[11px] font-medium text-center isolate overflow-hidden transform-gpu flex items-center justify-center gap-1.5`}>
                  <span>✓</span>
                  <span>{isArabic ? 'سداد وتصفية كامل الدين' : 'Pay & settle full debt'}</span>
                  <bdi className="font-mono font-bold" dir="ltr">100%</bdi>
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
                        : `Current balance: ${formatRawInCurrency(walletCash ?? 0, effWalletCurr, false)}, Required: ${formatRawInCurrency(requiredCashInWallet, effWalletCurr, false)}. You cannot settle a debt without sufficient wallet funds.`}
                    </p>
                  </div>
                </div>
              )}

              {/* Fixed Creation Rate Notice when FIXED_AT_CREATION applies */}
              {effectiveRateTx?.settlementRateType === 'FIXED_AT_CREATION' && (
                <div className="p-2 rounded-lg bg-slate-100 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-700/70 text-slate-700 dark:text-zinc-300 text-[10px] flex items-center gap-1.5 leading-tight">
                  <Lock className="w-3.5 h-3.5 flex-shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span className="font-medium">
                    {isArabic
                      ? `السعر المثبت عند الإنشاء مُعتمد${debtCurrency !== 'USD' ? ` (1 USD = ${getTxEffectiveRateFromUSD(effectiveRateTx, debtCurrency)} ${debtCurrency})` : ''}`
                      : `Creation-time locked exchange rate active${debtCurrency !== 'USD' ? ` (1 USD = ${getTxEffectiveRateFromUSD(effectiveRateTx, debtCurrency)} ${debtCurrency})` : ''}`}
                  </span>
                </div>
              )}

              {/* Stale Exchange Rates Drift Warning Badge (Requirement 3) */}
              {isRateStale() && !hasFixedRateSnapshotForCurrencies(effectiveRateTx, paymentCurrency, debtCurrency) && (paymentCurrency !== debtCurrency || debtCurrency !== 'USD') && (
                <div className="p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] flex items-center gap-1.5 leading-tight">
                  <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500" />
                  <span className="font-medium">{getStaleRatesWarning(isArabic)}</span>
                </div>
              )}

              {/* Per-Transaction Settlement Request Limit Warning */}
              {isSettlementLimitReached && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-2 leading-relaxed">
                  <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-500" />
                  <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                </div>
              )}
            </div>
          )}
          {errorMessage && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-start gap-2 text-start">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 text-rose-500 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        {/* Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onClick={() => {
              if (!isSubmitting) onClose();
            }}
            disabled={isSubmitting}
            className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t.close}
          </button>
          <button
            type="button"
            disabled={
              isSubmitting ||
              isSettlementLimitReached ||
              (hasOpposingDebts
                ? offsetAmount <= 0
                : validPayAmt <= 0 || isBelowMin || isOver || isRemainingBelowMin || isInsufficientWallet)
            }
            onClick={async () => {
              if (
                isSubmitting ||
                isSettlementLimitReached ||
                (hasOpposingDebts
                  ? offsetAmount <= 0
                  : validPayAmt <= 0 || isBelowMin || isOver || isRemainingBelowMin || isInsufficientWallet)
              )
                return;

              setIsSubmitting(true);
              setErrorMessage(null);
              try {
                let res: { ok: boolean; error?: string } | boolean | void;
                if (hasOpposingDebts) {
                  res = await onConfirm(offsetAmount);
                } else {
                  const settledInDebt = isExact ? rawAmount : enteredInDebtCurrency;
                  const computedRate =
                    paymentCurrency === debtCurrency || validPayAmt <= 0
                      ? 1
                      : Math.round((settledInDebt / validPayAmt) * 1000000) / 1000000;
                  // Pass the debt-currency equivalent amount and cross-currency payment metadata
                  res = await onConfirm(settledInDebt, {
                    paidAmount: validPayAmt,
                    paymentCurrency,
                    debtCurrency,
                    exchangeRate: computedRate,
                  });
                }
                if (res === false) {
                  setErrorMessage(isArabic ? 'تعذر إتمام السداد، يرجى المحاولة مجدداً' : 'Settlement failed, please try again');
                  return;
                }
                if (res && typeof res === 'object' && res.ok === false) {
                  setErrorMessage(res.error || (isArabic ? 'تعذر إتمام السداد، يرجى المحاولة مجدداً' : 'Settlement failed, please try again'));
                  return;
                }
                onClose();
              } catch (err: any) {
                setErrorMessage(err?.message || (isArabic ? 'حدث خطأ أثناء الاتصال بالسيرفر' : 'Failed to reach server'));
              } finally {
                setIsSubmitting(false);
              }
            }}
            className={`py-2.5 px-4 rounded-xl ${accentBtn} font-bold text-xs border transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin stroke-[2.2]" />
            ) : (
              <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            )}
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
                  ? `الحد الأدنى للسداد ${isZeroDecimalCurrency(paymentCurrency) ? '1' : '0.05'} ${paymentCurrency}`
                  : isRemainingBelowMin
                  ? `المتبقي أقل من ${isZeroDecimalCurrency(debtCurrency) ? '1' : '0.05'} (سدد كاملاً)`
                  : requiresPeerApproval
                  ? 'طلب تأكيد السداد'
                  : 'تأكيد السداد'
                : isInsufficientWallet
                ? 'Insufficient wallet balance to settle'
                : isOver
                ? 'Amount exceeds remaining amount (Rejected)'
                : isBelowMin
                ? `Min amount is ${isZeroDecimalCurrency(paymentCurrency) ? '1' : '0.05'} ${paymentCurrency}`
                : isRemainingBelowMin
                ? `Remainder < ${isZeroDecimalCurrency(debtCurrency) ? '1' : '0.05'} (Pay in full)`
                : requiresPeerApproval
                ? 'Request Settlement Confirmation'
                : 'Confirm Settlement'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
