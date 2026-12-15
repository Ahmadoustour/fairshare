import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Calendar,
  User,
  FileText,
  X,
  Loader2,
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency, convertForTransaction, formatRawInCurrency } from '../utils/currencyRates';
import {
  isConfirmOutflowTransaction,
  getRecordedTransactionNoteText,
  hasTransactionDueDate,
  isSettlementTransaction,
} from '../utils/debtMatching';
import { Language, translateServerMessage } from '../utils/translations';

interface VerificationConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  actionType: 'CONFIRM' | 'REJECT';
  onExecute: (
    transactionId: string,
    actionType: 'CONFIRM' | 'REJECT',
    reason?: string
  ) =>
    | Promise<{ ok: boolean; error?: string; conflict?: boolean } | boolean | void>
    | { ok: boolean; error?: string; conflict?: boolean }
    | boolean
    | void;
  currencyCode: CurrencyCode;
  lang: Language;
  currentWalletCash?: number;
  walletCurrency?: CurrencyCode;
}

export const VerificationConfirmModal: React.FC<VerificationConfirmModalProps> = ({
  isOpen,
  onClose,
  transaction,
  actionType,
  onExecute,
  currencyCode,
  lang,
  currentWalletCash,
  walletCurrency,
}) => {
  const [rejectReason, setRejectReason] = useState('');
  const [isDoubleConfirmed, setIsDoubleConfirmed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isArabic = lang === 'ar';

  useEffect(() => {
    if (isOpen) {
      setRejectReason('');
      setIsDoubleConfirmed(false);
      setIsSubmitting(false);
      setErrorMessage(null);
    }
  }, [isOpen, transaction?.id, actionType]);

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

  const isConfirm = actionType === 'CONFIRM';
  const effWalletCurr = walletCurrency || currencyCode;
  const isOutflow = isConfirm && isConfirmOutflowTransaction(transaction);
  const outflowInWallet = isOutflow && typeof currentWalletCash === 'number'
    ? convertForTransaction(
        transaction,
        transaction.originalAmount !== undefined ? transaction.originalAmount : Math.abs(transaction.signedAmount),
        transaction.originalCurrency || currencyCode,
        effWalletCurr
      )
    : 0;
  const isInsufficientFunds = isOutflow && typeof currentWalletCash === 'number' && (currentWalletCash - outflowInWallet) < -0.001;

  const isDatedTx = hasTransactionDueDate(transaction);
  const termSuffixAr = isDatedTx ? 'بأجل' : 'بدون أجل';
  const termSuffixEn = isDatedTx ? 'Dated' : 'Undated';
  const isSettlementClaim = Boolean(
    isSettlementTransaction(transaction) ||
    (transaction.category === 'Loan & Repayment' && transaction.note && /سداد|تصفية|settle|repay/i.test(transaction.note)) ||
    (transaction.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب|repayment confirmation|settle|repay/i.test(transaction.note))
  );
  const isLoanGiven =
    transaction.flowType === 'YOU_PAID_THEM' ||
    transaction.type === 'GIVE' ||
    (transaction.signedAmount ?? 0) < 0;
  const isExpenseReq =
    transaction.flowType === 'EXPENSE' ||
    transaction.requestCashflowKind === 'EXPENSE';

  const getModalHeaderTitle = () => {
    if (isConfirm) {
      if (isSettlementClaim) {
        return isArabic ? 'الموافقة على طلب سداد الدين' : 'Approve Debt Repayment Request';
      }
      if (transaction.isRequestCashflow) {
        return isExpenseReq
          ? isArabic ? `الموافقة على طلب سداد المصروف ${termSuffixAr}` : `Approve Expense Request (${termSuffixEn})`
          : isArabic ? `الموافقة على طلب العائد ${termSuffixAr}` : `Approve Income Request (${termSuffixEn})`;
      }
      return isLoanGiven
        ? isArabic ? `الموافقة على طلب القرض ${termSuffixAr}` : `Approve Loan Request (${termSuffixEn})`
        : isArabic ? `الموافقة على طلب الإقراض ${termSuffixAr}` : `Approve Borrowing Request (${termSuffixEn})`;
    }
    if (isSettlementClaim) {
      return isArabic ? 'رفض طلب سداد الدين' : 'Reject Debt Repayment Request';
    }
    if (transaction.isRequestCashflow) {
      return isExpenseReq
        ? isArabic ? `رفض طلب سداد المصروف ${termSuffixAr}` : `Reject Expense Request (${termSuffixEn})`
        : isArabic ? `رفض طلب العائد ${termSuffixAr}` : `Reject Income Request (${termSuffixEn})`;
    }
    return isLoanGiven
      ? isArabic ? `رفض طلب القرض ${termSuffixAr}` : `Reject Loan Request (${termSuffixEn})`
      : isArabic ? `رفض طلب الإقراض ${termSuffixAr}` : `Reject Borrowing Request (${termSuffixEn})`;
  };

  const handleSafeClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  const handleFinalSubmit = async () => {
    if (isSubmitting || !isDoubleConfirmed || (isConfirm && isInsufficientFunds)) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await onExecute(transaction.id, actionType, rejectReason);
      if (res === false) {
        setErrorMessage(isArabic ? 'تعذر تنفيذ الطلب، يرجى المحاولة مجدداً' : 'Request failed, please try again');
        return;
      }
      if (res && typeof res === 'object') {
        if (res.conflict) {
          onClose();
          return;
        }
        if (!res.ok) {
          setErrorMessage(res.error || (isArabic ? 'تعذر تنفيذ الطلب، يرجى المحاولة مجدداً' : 'Request failed, please try again'));
          return;
        }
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
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        role="dialog"
        aria-modal="true"
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                isConfirm
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                  : 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
              }`}
            >
              {isConfirm ? (
                <ShieldCheck className="w-5 h-5 stroke-[2.2]" />
              ) : (
                <XCircle className="w-5 h-5 stroke-[2.2]" />
              )}
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {getModalHeaderTitle()}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleSafeClose}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          {/* Transaction Summary Card */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-slate-400" />
                <span>{transaction.contactName}</span>
              </span>
              {(() => {
                const isDirectCash = Boolean(transaction.isDirectCashflow || transaction.flowType === 'INCOME' || transaction.flowType === 'EXPENSE');
                const isIncomeTx = transaction.flowType === 'INCOME' || (isDirectCash && transaction.signedAmount > 0);
                const isExpenseTx = transaction.flowType === 'EXPENSE' || (isDirectCash && transaction.signedAmount < 0);
                const isLentDebtTx = !isIncomeTx && !isExpenseTx && (transaction.flowType === 'YOU_PAID_THEM' || transaction.type === 'GIVE' || transaction.signedAmount < 0);
                const isGreenModal = isIncomeTx || isLentDebtTx;
                return (
                  <span
                    className={`text-base font-extrabold font-mono ${
                      isGreenModal ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {transaction.signedAmount >= 0 ? '+' : '-'}
                    {formatTransactionInCurrency(transaction, currencyCode, isArabic)}
                  </span>
                );
              })()}
            </div>

            {(() => {
              const noteInfo = getRecordedTransactionNoteText(transaction.note, isArabic);
              if (!noteInfo.hasNote) return null;
              return (
                <p className="text-xs text-slate-600 dark:text-slate-300 flex items-start gap-1.5 pt-1 border-t border-slate-200/60 dark:border-slate-800">
                  <FileText className="w-3.5 h-3.5 text-slate-400 flex-shrink-0 mt-0.5" />
                  <span>{translateServerMessage(noteInfo.displayNote, lang)}</span>
                </p>
              );
            })()}

            {isDatedTx && transaction.dueDate && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center gap-1.5 pt-1 border-t border-slate-200/60 dark:border-slate-800">
                <Calendar className="w-3.5 h-3.5 text-amber-500 flex-shrink-0" />
                <span>
                  {isArabic ? 'مهلة سداد الدين:' : 'Debt Due Date:'}{' '}
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {new Date(transaction.dueDate).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </span>
              </div>
            )}
          </div>

          {/* If Rejecting: optional reason */}
          {!isConfirm && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {isArabic ? 'سبب الرفض (اختياري):' : 'Reason for rejection (optional):'}
              </label>
              <input
                type="text"
                disabled={isSubmitting}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={isArabic ? 'مثال: المبلغ غير دقيق أو تم السداد مسبقاً' : 'e.g. Inaccurate amount or already settled'}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs focus:outline-none focus:border-rose-500 text-slate-900 dark:text-white disabled:opacity-60"
              />
            </div>
          )}

          {/* Insufficient Funds Warning Banner for Outflow Confirmation */}
          {isInsufficientFunds && (
            <div className="p-3.5 rounded-2xl bg-rose-500/15 border border-rose-500/40 text-rose-800 dark:text-rose-300 text-xs space-y-1">
              <div className="flex items-center gap-1.5 font-bold">
                <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 flex-shrink-0" />
                <span>{isArabic ? '⛔ رصيد المحفظة غير كافٍ للموافقة:' : '⛔ Insufficient Wallet Balance to Approve:'}</span>
              </div>
              <p className="text-[11px] leading-relaxed">
                {isArabic
                  ? `رصيد محفظتك الحالي هو (${formatRawInCurrency(currentWalletCash ?? 0, effWalletCurr, true)}) بينما المبلغ المطلوب دفعه/إقراضه هو (${formatRawInCurrency(outflowInWallet, effWalletCurr, true)}). لا يمكنك اعتماد دفع أو إقراض أموال لا تملكها في محفظتك.`
                  : `Your current wallet balance is (${formatRawInCurrency(currentWalletCash ?? 0, effWalletCurr, false)}), whereas the required amount to pay/lend is (${formatRawInCurrency(outflowInWallet, effWalletCurr, false)}). You cannot approve paying or lending money you do not have in your wallet.`}
              </p>
            </div>
          )}

          {errorMessage && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Double Confirmation Checkbox (Explicit safety check requested by user) */}
          <label className={`flex items-start gap-2.5 p-3 rounded-2xl bg-slate-100/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 select-none ${isSubmitting ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}`}>
            <input
              type="checkbox"
              disabled={isSubmitting}
              checked={isDoubleConfirmed}
              onChange={(e) => setIsDoubleConfirmed(e.target.checked)}
              className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer w-4 h-4 disabled:cursor-not-allowed"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300 font-medium leading-snug">
              {isConfirm
                ? isArabic
                  ? 'أوافق على هذا الطلب وعلى عدم السماح بحذف المعاملة نهائيا'
                  : 'I approve this request and agree that the transaction cannot be permanently deleted'
                : isArabic
                ? 'أؤكد رغبتي في رفض هذه المعاملة'
                : 'I confirm my wish to reject this transaction'}
            </span>
          </label>
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={isSubmitting || !isDoubleConfirmed || (isConfirm && isInsufficientFunds)}
            onClick={handleFinalSubmit}
            className={`w-full py-3 px-3 rounded-2xl font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] whitespace-nowrap ${
              isSubmitting || !isDoubleConfirmed || (isConfirm && isInsufficientFunds)
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : isConfirm
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer shadow-emerald-600/25'
                : 'bg-rose-600 hover:bg-rose-500 text-white cursor-pointer shadow-rose-600/25'
            }`}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 flex-shrink-0 animate-spin" />
                <span>
                  {isConfirm
                    ? isArabic
                      ? 'جاري التحقق والموافقة...'
                      : 'Verifying & approving...'
                    : isArabic
                    ? 'جاري التحقق والرفض...'
                    : 'Verifying & rejecting...'}
                </span>
              </>
            ) : isConfirm ? (
              <>
                <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                <span>{isArabic ? 'الموافقة على الطلب' : 'Approve Request'}</span>
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4 flex-shrink-0" />
                <span>{isArabic ? 'رفض الطلب' : 'Reject Request'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleSafeClose}
            className="w-full py-3 px-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold text-xs flex items-center justify-center transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isArabic ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
