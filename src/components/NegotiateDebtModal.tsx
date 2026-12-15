import React, { useState, useMemo, useEffect } from 'react';
import { X, Scale, ArrowRightLeft, AlertCircle, Loader2 } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatRawInCurrency, roundCurrencyAmount } from '../utils/currencyRates';
import { Language } from '../utils/translations';
import { getNegotiationCountInLast24Hours, evaluateEditAmountWalletSufficiency, getUnifiedLimitReachedMessage, getTotalRepaidInDebtCurrency } from '../utils/debtMatching';

interface NegotiateDebtModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onProposeNegotiation: (
    tx: Transaction,
    proposedAmount: number,
    currency: CurrencyCode,
    reason?: string
  ) => Promise<{ ok: boolean; error?: string } | boolean | void> | { ok: boolean; error?: string } | boolean | void;
  currentUsername?: string;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
}

export const NegotiateDebtModal: React.FC<NegotiateDebtModalProps> = ({
  isOpen,
  onClose,
  transaction,
  currencyCode,
  lang,
  onProposeNegotiation,
  currentUsername,
  walletCash = 0,
  walletCurrency,
}) => {
  const isArabic = lang === 'ar';

  const currentAmt = transaction
    ? (transaction.originalAmount !== undefined
        ? Number(transaction.originalAmount)
        : (transaction.remainingAmount !== undefined
        ? Number(transaction.remainingAmount)
        : Number(Math.abs(transaction.signedAmount || 0))))
    : 0;
  const currentCurr = (transaction?.originalCurrency || currencyCode) as CurrencyCode;

  const [proposedAmount, setProposedAmount] = useState<string>(() => String(currentAmt || ''));
  const selectedCurrency: CurrencyCode = currentCurr;
  const [negotiationNote, setNegotiationNote] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setProposedAmount(String(currentAmt || ''));
      setNegotiationNote('');
      setErrorMessage('');
      setIsSubmitting(false);
    }
  }, [isOpen, transaction?.id, currentAmt]);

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

  const actualRepaid = useMemo(() => {
    return getTotalRepaidInDebtCurrency(transaction, currentCurr);
  }, [transaction, currentCurr]);

  const parsedProposedAmt = useMemo(() => {
    const cleanAmt = proposedAmount
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/[،,]/g, '.');
    return Number(cleanAmt);
  }, [proposedAmount]);

  if (!isOpen || !transaction) return null;

  // Calculate negotiation rounds within the last 24 hours (rolling window)
  const existingRounds = getNegotiationCountInLast24Hours(transaction);
  const MAX_ROUNDS_24H = 3;
  const isLimitReached = existingRounds >= MAX_ROUNDS_24H;

  const effectiveWalletCurr = walletCurrency || currencyCode;
  const walletCheck = evaluateEditAmountWalletSufficiency(
    transaction,
    parsedProposedAmt,
    selectedCurrency,
    walletCash,
    effectiveWalletCurr
  );
  const isInsufficientWallet = walletCheck.isExceedingWallet;
  const maxAllowedFormatted =
    walletCheck.maxAllowedAmount !== null
      ? formatRawInCurrency(walletCheck.maxAllowedAmount, selectedCurrency, isArabic)
      : formatRawInCurrency(0, selectedCurrency, isArabic);

  const isAmountBelowSettled = actualRepaid > 0 && !isNaN(parsedProposedAmt) && parsedProposedAmt < actualRepaid - 0.0001;
  const isSubmitDisabled = isLimitReached || isAmountBelowSettled || isInsufficientWallet || isNaN(parsedProposedAmt) || parsedProposedAmt < 0.05;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    setErrorMessage('');

    if (isLimitReached) {
      setErrorMessage(getUnifiedLimitReachedMessage(isArabic));
      return;
    }

    const val = parsedProposedAmt;
    if (isNaN(val) || val < 0.05) {
      setErrorMessage(
        isArabic
          ? 'لا يمكن أن يكون المبلغ المقترح أقل من 0.05 بأي عملة'
          : 'Proposed amount cannot be less than 0.05 in any currency'
      );
      return;
    }

    if (actualRepaid > 0) {
      if (val < actualRepaid - 0.0001) {
        setErrorMessage(
          isArabic
            ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${actualRepaid} ${selectedCurrency})`
            : `The amount is less than the paid amount (Minimum allowed amount: ${actualRepaid} ${selectedCurrency})`
        );
        return;
      }
      const remAfter = roundCurrencyAmount(val - actualRepaid, selectedCurrency);
      if (remAfter > 0.0001 && remAfter < 0.0499) {
        setErrorMessage(
          isArabic
            ? `المبلغ المقترح يترك رصيداً متبقياً (${remAfter} ${selectedCurrency}) وهو أقل من الحد الأدنى 0.05.`
            : `Proposed amount leaves a remaining balance (${remAfter} ${selectedCurrency}) below the 0.05 minimum.`
        );
        return;
      }
    }

    if (walletCheck.isExceedingWallet) {
      setErrorMessage(
        isArabic
          ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxAllowedFormatted}`
          : `Insufficient wallet balance. Maximum allowed amount: ${maxAllowedFormatted}`
      );
      return;
    }

    if (Math.abs(val - currentAmt) < 0.0001 && selectedCurrency === currentCurr) {
      setErrorMessage(
        isArabic
          ? 'المبلغ المقترح يطابق المبلغ الحالي، يرجى إدخال المبلغ الجديد الذي تود التفاوض عليه'
          : 'Proposed amount equals current amount. Please enter your new negotiated amount.'
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await onProposeNegotiation(transaction, val, selectedCurrency, negotiationNote.trim() || undefined);
      if (res === false) {
        setErrorMessage(isArabic ? 'تعذر إرسال عرض التفاوض، يرجى المحاولة مجدداً' : 'Failed to send negotiation proposal');
        return;
      }
      if (res && typeof res === 'object' && res.ok === false) {
        setErrorMessage(res.error || (isArabic ? 'تعذر إرسال عرض التفاوض، يرجى المحاولة مجدداً' : 'Failed to send negotiation proposal'));
        return;
      }
      onClose();
    } catch (err: any) {
      setErrorMessage(err?.message || (isArabic ? 'حدث خطأ أثناء الاتصال بالسيرفر' : 'Failed to reach server'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        dir={isArabic ? 'rtl' : 'ltr'}
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md md:max-w-lg bg-white dark:bg-[#121721] rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/50 dark:bg-[#0D1118]/50">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-blue-500/10 dark:bg-blue-500/15 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Scale className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'مفاوضة على المبلغ' : 'Negotiate Amount'}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            onClick={() => {
              if (!isSubmitting) onClose();
            }}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Current Amount Display */}
          <div className="p-3.5 rounded-2xl bg-slate-100/70 dark:bg-[#161C28] border border-slate-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
              {isArabic ? 'المبلغ الحالي المسجل:' : 'Current Recorded Amount:'}
            </span>
            <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {formatRawInCurrency(currentAmt, currentCurr, isArabic)}
            </span>
          </div>

          {isLimitReached ? (
            <div className="p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2 leading-relaxed">
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
              <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
            </div>
          ) : (
            <>
              {/* Proposed Amount Input */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  {isArabic ? 'المبلغ المقترح للتفاوض:' : 'Proposed Negotiation Amount:'}
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min="0.05"
                    step="any"
                    disabled={isSubmitting}
                    value={proposedAmount}
                    onChange={(e) => {
                      setProposedAmount(e.target.value);
                      if (errorMessage) setErrorMessage('');
                    }}
                    placeholder="0.00"
                    autoFocus
                    className={`w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#121721] border font-mono text-base font-bold text-slate-900 dark:text-white transition-colors disabled:opacity-60 ${
                      isAmountBelowSettled || isInsufficientWallet
                        ? 'border-rose-500 focus:border-rose-500 focus:ring-1 focus:ring-rose-500 text-rose-600 dark:text-rose-400'
                        : 'border-slate-200 dark:border-slate-800 focus:border-blue-500 focus:ring-1 focus:ring-blue-500'
                    }`}
                  />
                  <div className="absolute top-1/2 -translate-y-1/2 end-3 text-xs font-mono font-bold text-slate-500 dark:text-slate-400">
                    {selectedCurrency}
                  </div>
                </div>
                {isAmountBelowSettled && (
                  <div className="mt-1.5 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in-50">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>
                      {isArabic
                        ? `المبلغ أقل من المبلغ المسدد (أقل مبلغ مسموح به: ${actualRepaid} ${selectedCurrency})`
                        : `The amount is less than the paid amount (Minimum allowed amount: ${actualRepaid} ${selectedCurrency})`}
                    </span>
                  </div>
                )}
                {isInsufficientWallet && (
                  <div className="mt-1.5 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in-50">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>
                      {isArabic
                        ? `لا يوجد رصيد كافي في المحفظة أكبر مبلغ مسموح به: ${maxAllowedFormatted}`
                        : `Insufficient wallet balance. Maximum allowed amount: ${maxAllowedFormatted}`}
                    </span>
                  </div>
                )}
              </div>

              {/* Reason / Note Input */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  {isArabic ? 'سبب التعديل أو رسالة للطرف الآخر (اختياري):' : 'Reason / Note for Counterparty (optional):'}
                </label>
                <textarea
                  disabled={isSubmitting}
                  value={negotiationNote}
                  onChange={(e) => setNegotiationNote(e.target.value)}
                  placeholder={
                    isArabic
                      ? 'مثال: خصم تكلفة وجبة الغداء، أو الاتفاق كان على 25 دولار...'
                      : 'e.g. Deduct lunch cost, or agreed amount was $25...'
                  }
                  rows={2}
                  className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#121721] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white text-xs focus:outline-none focus:border-blue-500 resize-none disabled:opacity-60"
                />
              </div>

              {errorMessage && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{errorMessage}</span>
                </div>
              )}
            </>
          )}

          {/* Action Buttons */}
          <div className="pt-2 grid grid-cols-2 gap-2">
            <button
              type="submit"
              disabled={isSubmitting || isSubmitDisabled}
              className={`w-full py-2.5 px-3 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition-all whitespace-nowrap ${
                isSubmitting || isSubmitDisabled
                  ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                  : 'bg-blue-600 hover:bg-blue-500 active:scale-[0.98] shadow-blue-600/20 cursor-pointer'
              }`}
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 flex-shrink-0 animate-spin" />
              ) : (
                <ArrowRightLeft className="w-4 h-4 flex-shrink-0" />
              )}
              <span>
                {isSubmitting
                  ? isArabic
                    ? 'جاري إرسال العرض...'
                    : 'Sending proposal...'
                  : isArabic
                  ? 'إرسال عرض التفاوض'
                  : 'Send Negotiation Proposal'}
              </span>
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => {
                if (!isSubmitting) onClose();
              }}
              className="w-full py-2.5 px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-800 dark:hover:bg-zinc-700 dark:text-zinc-300 font-bold text-xs flex items-center justify-center transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isArabic ? 'إغلاق' : 'Close'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
