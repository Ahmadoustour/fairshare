import React, { useState, useEffect } from 'react';
import { HeartHandshake, CheckCircle2, X, AlertCircle, Loader2 } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatRawInCurrency, convertForTransaction, roundCurrencyAmount, isZeroDecimalCurrency } from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';
import { parseSignedAmount } from '../utils/smartParser';
import { isWaiverLimitReachedInLast24Hours, getUnifiedLimitReachedMessage } from '../utils/debtMatching';

interface DebtReductionModalProps {
  isOpen: boolean;
  transaction: Transaction | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onClose: () => void;
  onConfirmReduction: (
    tx: Transaction,
    action: 'FULL_WAIVER' | 'PARTIAL_REDUCTION',
    reductionAmount?: number,
    reason?: string
  ) => Promise<{ ok: boolean; error?: string } | boolean | void> | { ok: boolean; error?: string } | boolean | void;
}

export const DebtReductionModal: React.FC<DebtReductionModalProps> = ({
  isOpen,
  transaction,
  currencyCode,
  lang,
  onClose,
  onConfirmReduction,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [reductionInput, setReductionInput] = useState<string>('');
  const [memo, setMemo] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeCurrency = transaction?.originalCurrency || currencyCode;
  const rawOriginalAmount = transaction
    ? (transaction.remainingAmount !== undefined
        ? transaction.remainingAmount
        : transaction.originalAmount || Math.abs(transaction.signedAmount))
    : 0;

  useEffect(() => {
    if (isOpen) {
      setReductionInput('');
      setMemo('');
      setError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, transaction]);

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

  if (!isOpen || !transaction) return null;

  const isWaiveLimitReached = isWaiverLimitReachedInLast24Hours(transaction);

  const fullTol = isZeroDecimalCurrency(activeCurrency) ? 0.5 : 0.005;
  const parsedRed = parseSignedAmount(reductionInput);
  const validReduction = parsedRed.isValid && parsedRed.amount > 0 ? parsedRed.amount : 0;
  const isFullAmountEntered = validReduction > 0 && Math.abs(rawOriginalAmount - validReduction) <= fullTol;
  const remainingAfter = isFullAmountEntered
    ? 0
    : Math.max(0, roundCurrencyAmount(rawOriginalAmount - validReduction, activeCurrency));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting || isWaiveLimitReached) return;

    if (!parsedRed.isValid || validReduction <= 0) {
      setError(
        isArabic
          ? 'يرجى إدخال مبلغ صحيح أكبر من الصفر'
          : 'Please enter a valid amount greater than zero'
      );
      return;
    }

    if (validReduction - rawOriginalAmount > fullTol) {
      setError(
        isArabic
          ? 'مبلغ المتنازل عنه أكبر من قيمة الدين الحالية'
          : 'Waived amount exceeds the current debt amount'
      );
      return;
    }

    const detectedAction: 'FULL_WAIVER' | 'PARTIAL_REDUCTION' = isFullAmountEntered
      ? 'FULL_WAIVER'
      : 'PARTIAL_REDUCTION';

    if (detectedAction === 'PARTIAL_REDUCTION') {
      const minCurrUnit = isZeroDecimalCurrency(activeCurrency) ? 1 : 0.05;
      const reductionUSD = convertForTransaction(transaction, validReduction, activeCurrency, 'USD');
      if (validReduction < minCurrUnit || reductionUSD <= 0.05) {
        setError(
          isArabic
            ? `يجب أن يكون مبلغ التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو أدخل كامل المبلغ لتصفير المعاملة`
            : `Reduction amount must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or enter the full amount to zero out the transaction`
        );
        return;
      }
      const remainingUSD = convertForTransaction(transaction, remainingAfter, activeCurrency, 'USD');
      if (remainingAfter > 0 && (remainingAfter < minCurrUnit || remainingUSD <= 0.05)) {
        setError(
          isArabic
            ? `يجب أن يكون المبلغ المتبقي بعد التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو أدخل كامل المبلغ لتصفير المعاملة`
            : `Remaining amount after reduction must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or enter the full amount to zero out the transaction`
        );
        return;
      }
    }

    setIsSubmitting(true);
    setError(null);
    try {
      const res = await onConfirmReduction(
        transaction,
        detectedAction,
        detectedAction === 'PARTIAL_REDUCTION' ? validReduction : rawOriginalAmount,
        memo.trim() || undefined
      );
      if (res === false) {
        setError(isArabic ? 'تعذر اعتماد التخفيض، يرجى المحاولة مجدداً' : 'Failed to confirm reduction, please try again');
        return;
      }
      if (res && typeof res === 'object' && res.ok === false) {
        setError(res.error || (isArabic ? 'تعذر اعتماد التخفيض، يرجى المحاولة مجدداً' : 'Failed to confirm reduction, please try again'));
        return;
      }
      onClose();
    } catch (err: any) {
      setError(err?.message || (isArabic ? 'حدث خطأ أثناء الاتصال بالسيرفر' : 'Failed to reach server'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in-50 duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md md:max-w-lg bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-2xl p-6 space-y-4"
      >
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-200 dark:border-emerald-500/30">
              <HeartHandshake className="w-5 h-5 stroke-[2.2]" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {isArabic ? 'تخفيض المبلغ' : 'Reduce Amount'}
            </h3>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            onClick={() => {
              if (!isSubmitting) onClose();
            }}
            className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-300 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Current Debt Card */}
        <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-1">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
            <span>{transaction.isRequestCashflow ? (isArabic ? 'الطرف الآخر:' : 'Counterparty:') : (isArabic ? 'الطرف المدين:' : 'Debtor:')}</span>
            <span className="font-bold text-slate-800 dark:text-zinc-200">{transaction.contactName}</span>
          </div>
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-zinc-400">
            <span>{transaction.isRequestCashflow ? (isArabic ? 'القيمة الحالية:' : 'Current Amount:') : (isArabic ? 'قيمة الدين الحالية:' : 'Current Debt Amount:')}</span>
            <span className="font-mono font-bold text-sm text-rose-600 dark:text-rose-400">
              {formatRawInCurrency(rawOriginalAmount, activeCurrency, isArabic)}
            </span>
          </div>
        </div>

        {/* Waived Amount Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2 animate-in fade-in-50 duration-150">
            <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block">
              {isArabic ? 'مبلغ المتنازل عنه:' : 'Waived Amount:'}
            </label>
            <div className="relative flex items-center">
              <input
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                value={reductionInput}
                onChange={(e) => {
                  setReductionInput(e.target.value);
                  setError(null);
                }}
                placeholder="0.00"
                className="w-full py-2.5 px-3 bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl text-lg font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 text-center disabled:opacity-60"
                required
              />
              <span className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-xs font-mono font-bold text-slate-500 dark:text-zinc-400`}>
                {activeCurrency}
              </span>
            </div>

            {validReduction > 0 && validReduction - rawOriginalAmount <= fullTol && (
              <div className="pt-1 text-xs space-y-1">
                <div className="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                  <span>{isArabic ? 'المبلغ المخفض:' : 'Reduced Amount:'}</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                    -{formatRawInCurrency(isFullAmountEntered ? rawOriginalAmount : validReduction, activeCurrency, isArabic)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-slate-700 dark:text-zinc-200 font-semibold border-t border-slate-200 dark:border-zinc-800 pt-1">
                  <span>{isArabic ? 'المتبقي على المدين بعد التخفيض:' : 'Remaining Debt After Reduction:'}</span>
                  <span className="font-mono font-bold text-rose-600 dark:text-rose-400">
                    {formatRawInCurrency(remainingAfter, activeCurrency, isArabic)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Optional Note / Reason */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block">
              {isArabic ? 'ملاحظة أو سبب التنازل / التخفيض (اختياري):' : 'Note / Reason for Waiver or Reduction (Optional):'}
            </label>
            <input
              type="text"
              disabled={isSubmitting}
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder={isArabic ? 'مثال: مراعاة لظروفه / إبراء ذمة لوجه الله / خصم ودي' : 'e.g. Considering their circumstances / goodwill waiver / friendly discount'}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 disabled:opacity-60"
            />
          </div>

          {isWaiveLimitReached && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
              <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 text-rose-700 dark:text-rose-300 text-xs">
              {error}
            </div>
          )}

          {/* Actions */}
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
              type="submit"
              disabled={isSubmitting || isWaiveLimitReached}
              className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin stroke-[2.2]" />
              ) : (
                <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
              )}
              <span>
                {isSubmitting
                  ? (isArabic ? 'جاري الاعتماد...' : 'Processing...')
                  : isFullAmountEntered
                  ? (isArabic ? 'تأكيد التنازل الكامل' : 'Confirm Full Waiver')
                  : (isArabic ? 'تأكيد تخفيض الدين' : 'Confirm Reduction')}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
