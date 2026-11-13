import React, { useState, useMemo } from 'react';
import { X, Scale, ArrowRightLeft, AlertCircle, CheckCircle2 } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatRawInCurrency } from '../utils/currencyRates';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';
import { getNegotiationCountInLast24Hours, getTimeUntilNextNegotiationSlot, evaluateEditAmountWalletSufficiency } from '../utils/debtMatching';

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
  ) => void;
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
  const t = TRANSLATIONS[lang];

  const currentAmt = transaction
    ? (transaction.originalAmount !== undefined
        ? Number(transaction.originalAmount)
        : (transaction.remainingAmount !== undefined
        ? Number(transaction.remainingAmount)
        : Number(Math.abs(transaction.signedAmount || 0))))
    : 0;
  const currentCurr = (transaction?.originalCurrency || currencyCode) as CurrencyCode;

  const [proposedAmount, setProposedAmount] = useState<string>(() => String(currentAmt || ''));
  const [selectedCurrency, setSelectedCurrency] = useState<CurrencyCode>(currentCurr);
  const [negotiationNote, setNegotiationNote] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');

  if (!isOpen || !transaction) return null;

  // Calculate negotiation rounds within the last 24 hours (rolling window)
  const existingRounds = getNegotiationCountInLast24Hours(transaction);
  const MAX_ROUNDS_24H = 3;
  const isLimitReached = existingRounds >= MAX_ROUNDS_24H;
  const currentRound = Math.min(existingRounds + 1, MAX_ROUNDS_24H);
  const nextSlotTime = isLimitReached ? getTimeUntilNextNegotiationSlot(transaction, isArabic) : null;

  const actualRepaid = useMemo(() => {
    if (!transaction) return 0;
    let repaid = 0;
    if (Array.isArray(transaction.repaymentHistory) && transaction.repaymentHistory.length > 0) {
      repaid = transaction.repaymentHistory.reduce((s: number, r: any) => s + Number(r.paidAmount || r.amount || 0), 0);
    } else if (Array.isArray(transaction.repayments) && transaction.repayments.length > 0) {
      repaid = transaction.repayments.reduce((s: number, r: any) => s + Number(r.paidAmount || r.amount || 0), 0);
    }
    const orig = Number(transaction.originalAmount);
    const rem = Number(transaction.remainingAmount);
    if (!isNaN(orig) && !isNaN(rem) && orig > rem && rem >= 0) {
      repaid = Math.max(repaid, Math.round((orig - rem) * 100) / 100);
    }
    return Math.round(repaid * 100) / 100;
  }, [transaction]);

  const parsedProposedAmt = useMemo(() => {
    const cleanAmt = proposedAmount
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[،,]/g, '.');
    return Number(cleanAmt);
  }, [proposedAmount]);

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

  const cleanMyUser = (currentUsername || '').toLowerCase().trim().replace(/^@+/, '');
  const otherParty = (
    transaction.senderUsername && transaction.senderUsername.toLowerCase().replace(/^@+/, '') !== cleanMyUser
      ? transaction.senderUsername
      : transaction.targetUsername || transaction.contactName
  ).replace(/^@+/, '');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');

    if (isLimitReached) {
      setErrorMessage(
        isArabic
          ? `تم استنفاد الحد الأقصى للمفاوضات (3 مرات كل 24 ساعة).${nextSlotTime ? ` يتاح التفاوض مجدداً بعد ${nextSlotTime}.` : ''} يمكنك إما قبول المعاملة بالمبلغ الحالي أو رفضها.`
          : `Maximum negotiation limit reached (3 times per 24 hours).${nextSlotTime ? ` Available again in ${nextSlotTime}.` : ''} Please accept or reject.`
      );
      return;
    }

    const val = parseFloat(proposedAmount);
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
            : `The amount is less than the settled amount (Minimum allowed amount: ${actualRepaid} ${selectedCurrency})`
        );
        return;
      }
      const remAfter = Math.round((val - actualRepaid) * 100) / 100;
      if (remAfter > 0.0001 && remAfter < 0.0499) {
        setErrorMessage(
          isArabic
            ? `المبلغ المقترح يترك رصيداً متبقياً (${remAfter} ${selectedCurrency}) وهو أقل من الحد الأدنى 0.05.`
            : `Remaining debt after previous repayments would be less than 0.05.`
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

    onProposeNegotiation(transaction, val, selectedCurrency, negotiationNote.trim() || undefined);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        dir={isArabic ? 'rtl' : 'ltr'}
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
                {isArabic
                  ? (transaction.isRequestCashflow ? 'مفاوضة على مبلغ المعاملة بأجل' : 'مفاوضة على مبلغ الدين')
                  : (transaction.isRequestCashflow ? 'Negotiate Dated Transaction Amount' : 'Negotiate Debt Amount')}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isArabic ? `اقتراح تعديل المبلغ مع @${otherParty}` : `Propose amount change with @${otherParty}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {/* Round Indicator Badge */}
          <div className="p-3 rounded-2xl bg-blue-50/70 dark:bg-blue-950/20 border border-blue-200/80 dark:border-blue-800/40 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <ArrowRightLeft className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span className="font-semibold text-blue-900 dark:text-blue-200">
                {isArabic
                  ? `جولات التفاوض: (${existingRounds} من أصل ${MAX_ROUNDS_24H} خلال 24 ساعة)`
                  : `Negotiations: (${existingRounds} of ${MAX_ROUNDS_24H} per 24h)`}
              </span>
            </div>
            <span
              className={`font-mono text-[11px] font-bold px-2 py-0.5 rounded-full ${
                isLimitReached
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                  : 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30'
              }`}
            >
              {isLimitReached
                ? isArabic
                  ? (nextSlotTime ? `يتاح بعد ${nextSlotTime}` : 'استُنفدت الـ 24 ساعة')
                  : (nextSlotTime ? `In ${nextSlotTime}` : 'Limit Reached')
                : isArabic
                ? `متبقي ${MAX_ROUNDS_24H - existingRounds}`
                : `${MAX_ROUNDS_24H - existingRounds} left`}
            </span>
          </div>

          {/* Current Amount Display */}
          <div className="p-3.5 rounded-2xl bg-slate-100/70 dark:bg-[#161C28] border border-slate-200 dark:border-zinc-800 flex items-center justify-between">
            <span className="text-xs text-slate-600 dark:text-zinc-400 font-medium">
              {isArabic ? 'المبلغ الحالي المسجل:' : 'Current Listed Amount:'}
            </span>
            <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
              {formatRawInCurrency(currentAmt, currentCurr, isArabic)}
            </span>
          </div>

          {isLimitReached ? (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs space-y-2">
              <div className="flex items-center gap-2 font-bold text-sm">
                <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>
                  {isArabic ? 'الحد الأقصى (3 مرات كل 24 ساعة)' : 'Limit Reached (3 per 24 hours)'}
                </span>
              </div>
              <p className="leading-relaxed">
                {isArabic
                  ? `تم استنفاد الحد الأقصى لجولات التفاوض والتعديل (3 جولات خلال 24 ساعة).${nextSlotTime ? ` يمكنك إرسال اقتراح جديد بعد مرور 24 ساعة (يتاح بعد ${nextSlotTime}).` : ''} يمكنك الآن إما قبول المعاملة بالمبلغ الحالي أو رفضها.`
                  : `Maximum negotiation limit reached (3 times in 24 hours).${nextSlotTime ? ` You can negotiate again after 24h (available in ${nextSlotTime}).` : ''} Please accept or reject current amount.`}
              </p>
            </div>
          ) : (
            <>
              {/* Proposed Amount Input */}
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
                  {isArabic ? 'المبلغ المقترح للتفاوض:' : 'New Proposed Amount:'}
                </label>
                <div className="relative">
                  <input
                    type="number"
                    min="0.05"
                    step="any"
                    value={proposedAmount}
                    onChange={(e) => setProposedAmount(e.target.value)}
                    placeholder="0.00"
                    autoFocus
                    className={`w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#121721] border font-mono text-base font-bold text-slate-900 dark:text-white transition-colors ${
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
                        : `The amount is less than the settled amount (Minimum allowed amount: ${actualRepaid} ${selectedCurrency})`}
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
                  value={negotiationNote}
                  onChange={(e) => setNegotiationNote(e.target.value)}
                  placeholder={
                    isArabic
                      ? 'مثال: خصم تكلفة وجبة الغداء، أو الاتفاق كان على 25 دولار...'
                      : 'e.g. Lunch expense deduction, or agreed amount was $25...'
                  }
                  rows={2}
                  className="w-full px-3.5 py-2 rounded-xl bg-white dark:bg-[#121721] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white text-xs focus:outline-none focus:border-blue-500 resize-none"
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
          <div className="pt-2 flex items-center gap-2">
            {!isLimitReached && (
              <button
                type="submit"
                disabled={isSubmitDisabled}
                className={`flex-1 py-2.5 px-4 rounded-xl text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition-all ${
                  isSubmitDisabled
                    ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                    : 'bg-blue-600 hover:bg-blue-500 active:scale-[0.98] shadow-blue-600/20 cursor-pointer'
                }`}
              >
                <ArrowRightLeft className="w-4 h-4" />
                <span>
                  {isArabic
                    ? `إرسال عرض التفاوض (${currentRound}/3)`
                    : `Send Negotiation Proposal (${currentRound}/3)`}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className={`${
                isLimitReached ? 'w-full' : 'px-4'
              } py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-800 dark:hover:bg-zinc-700 dark:text-zinc-300 font-bold text-xs transition-all cursor-pointer`}
            >
              {isArabic ? 'إغلاق' : 'Close'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
