import React, { useState, useEffect } from 'react';
import { HeartHandshake, CheckCircle2, X, Sparkles, ArrowDown } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatRawInCurrency, convertForTransaction, roundCurrencyAmount, isZeroDecimalCurrency } from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';
import { parseSignedAmount } from '../utils/smartParser';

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
  ) => void;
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

  const [actionType, setActionType] = useState<'FULL_WAIVER' | 'PARTIAL_REDUCTION'>('FULL_WAIVER');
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
      setActionType('FULL_WAIVER');
      setReductionInput('');
      setMemo('');
      setError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, transaction]);

  if (!isOpen || !transaction) return null;

  // Strict Numeric Parsing
  const parsedRed = parseSignedAmount(reductionInput);
  const validReduction = parsedRed.isValid && parsedRed.amount > 0 ? parsedRed.amount : 0;
  const remainingAfter = Math.max(0, roundCurrencyAmount(rawOriginalAmount - validReduction, activeCurrency));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    if (actionType === 'PARTIAL_REDUCTION') {
      const minCurrUnit = isZeroDecimalCurrency(activeCurrency) ? 1 : 0.05;
      const reductionUSD = convertForTransaction(transaction, validReduction, activeCurrency, 'USD');
      if (validReduction < minCurrUnit || reductionUSD <= 0.05) {
        setError(
          isArabic
            ? `يجب أن يكون مبلغ التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو اختر التنازل الكامل لتصفير المعاملة`
            : `Reduction amount must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or choose Full Waiver to zero out the transaction`
        );
        return;
      }
      if (validReduction >= rawOriginalAmount) {
        setError(
          isArabic
            ? 'مبلغ التخفيض يغطي كامل المبلغ أو يزيد عنه، يرجى اختيار التنازل الكامل لتصفير المعاملة'
            : 'Reduction amount covers or exceeds the entire amount, please choose Full Waiver to zero out the transaction'
        );
        return;
      }
      const remainingUSD = convertForTransaction(transaction, remainingAfter, activeCurrency, 'USD');
      if (remainingAfter > 0 && (remainingAfter < minCurrUnit || remainingUSD <= 0.05)) {
        setError(
          isArabic
            ? `يجب أن يكون المبلغ المتبقي بعد التخفيض ${minCurrUnit} ${activeCurrency} وأكبر من 0.05$، أو اختر التنازل الكامل لتصفير المعاملة`
            : `Remaining amount after reduction must be at least ${minCurrUnit} ${activeCurrency} and greater than $0.05, or choose Full Waiver to zero out the transaction`
        );
        return;
      }
    }

    setIsSubmitting(true);
    onConfirmReduction(
      transaction,
      actionType,
      actionType === 'PARTIAL_REDUCTION' ? validReduction : rawOriginalAmount,
      memo.trim() || undefined
    );
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-md md:max-w-lg bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-2xl p-6 space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center border border-emerald-200 dark:border-emerald-500/30">
              <HeartHandshake className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'التنازل أو التخفيض من طرف الدائن' : 'Creditor Waiver & Reduction'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {isArabic
                  ? 'إجراء أحادي مباشر لصالح المدين - لا يتطلب موافقته'
                  : 'Direct unilateral action in the debtor\'s favor - requires no approval'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-300 transition-colors"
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

        {/* Action Toggle */}
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                setActionType('FULL_WAIVER');
                setError(null);
              }}
              className={`p-3 rounded-2xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer ${
                actionType === 'FULL_WAIVER'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                  : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 text-emerald-500" />
                <span>{isArabic ? 'تنازل كامل (إبراء ذمة)' : 'Full Waiver (Debt Forgiveness)'}</span>
              </span>
              <span className="text-[10px] font-normal opacity-85 leading-tight">
                {isArabic ? 'مسامحة وتصفية كامل الدين وإغلاقه فوراً' : 'Forgive and settle the entire debt and close it immediately'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setActionType('PARTIAL_REDUCTION');
                setError(null);
              }}
              className={`p-3 rounded-2xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer ${
                actionType === 'PARTIAL_REDUCTION'
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                  : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <ArrowDown className="w-3.5 h-3.5 text-emerald-500" />
                <span>{isArabic ? 'تخفيض جزء من الدين' : 'Partial Reduction'}</span>
              </span>
              <span className="text-[10px] font-normal opacity-85 leading-tight">
                {isArabic ? 'إنقاص مبلغ محدد من الدين وبقاء الباقي' : 'Reduce specific amount & keep remainder'}
              </span>
            </button>
          </div>

          {/* Partial Reduction Input */}
          {actionType === 'PARTIAL_REDUCTION' && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2 animate-in fade-in-50 duration-150">
              <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block">
                {isArabic ? 'المبلغ المراد خصمه / التنازل عنه:' : 'Amount to reduce / forgive:'}
              </label>
              <div className="relative flex items-center">
                <input
                  type="text"
                  inputMode="decimal"
                  value={reductionInput}
                  onChange={(e) => {
                    setReductionInput(e.target.value);
                    setError(null);
                  }}
                  placeholder="0.00"
                  className="w-full py-2.5 px-3 bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl text-lg font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 text-center"
                  required
                />
                <span className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-xs font-mono font-bold text-slate-500 dark:text-zinc-400`}>
                  {activeCurrency}
                </span>
              </div>

              {validReduction > 0 && (
                <div className="pt-1 text-xs space-y-1">
                  <div className="flex items-center justify-between text-slate-500 dark:text-zinc-400">
                    <span>{isArabic ? 'المبلغ المخفض:' : 'Reduced Amount:'}</span>
                    <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      -{formatRawInCurrency(validReduction, activeCurrency, isArabic)}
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
          )}

          {/* Optional Note / Reason */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-slate-700 dark:text-zinc-300 block">
              {isArabic ? 'ملاحظة أو سبب التنازل / التخفيض (اختياري):' : 'Note / Reason for Waiver or Reduction (Optional):'}
            </label>
            <input
              type="text"
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              placeholder={isArabic ? 'مثال: مراعاة لظروفه / إبراء ذمة لوجه الله / خصم ودي' : 'e.g. Considering their circumstances / goodwill waiver / friendly discount'}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500"
            />
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/40 text-rose-700 dark:text-rose-300 text-xs">
              {error}
            </div>
          )}

          {/* Actions */}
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
              type="submit"
              disabled={isSubmitting}
              className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
              <span>
                {isSubmitting
                  ? (isArabic ? 'جاري الاعتماد...' : 'Processing...')
                  : actionType === 'FULL_WAIVER'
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
