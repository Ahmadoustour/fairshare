import React, { useState, useEffect } from 'react';
import {
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Lock,
  Calendar,
  User,
  FileText,
  X,
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency, convertForTransaction, formatRawInCurrency } from '../utils/currencyRates';
import { isConfirmOutflowTransaction, getRecordedTransactionNoteText } from '../utils/debtMatching';
import { Language, translateServerMessage } from '../utils/translations';

interface VerificationConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  actionType: 'CONFIRM' | 'REJECT';
  onExecute: (transactionId: string, actionType: 'CONFIRM' | 'REJECT', reason?: string) => void;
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
  const isArabic = lang === 'ar';

  useEffect(() => {
    if (isOpen) {
      setRejectReason('');
      setIsDoubleConfirmed(false);
    }
  }, [isOpen, transaction?.id, actionType]);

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

  const handleFinalSubmit = () => {
    if (isConfirm && isInsufficientFunds) return;
    onExecute(transaction.id, actionType, rejectReason);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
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
                {isConfirm
                  ? isArabic
                    ? 'تأكيد صحة المعلومات (أونلاين)'
                    : 'Confirm Information Accuracy (Online)'
                  : isArabic
                  ? 'رفض وإلغاء المعاملة'
                  : 'Reject & Cancel Transaction'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isArabic ? 'تأكيد إضافي قبل اعتماد القيد المالي' : 'Additional confirmation before approving the financial entry'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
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

            <div className="text-[10px] text-slate-400 dark:text-slate-500 flex items-center gap-1">
              <Calendar className="w-3 h-3" />
              <span>{new Date(transaction.date).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US')}</span>
            </div>
          </div>

          {/* Prominent Warning / Explanation */}
          <div
            className={`p-3.5 rounded-2xl border text-xs leading-relaxed space-y-1.5 ${
              isConfirm
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-800 dark:text-amber-300'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-300'
            }`}
          >
            <div className="flex items-center gap-1.5 font-bold">
              {isConfirm ? (
                <>
                  <Lock className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0" />
                  <span>{isArabic ? 'سجل غير قابل للحذف (أمان مالي):' : 'Non-Deletable Record (Financial Security):'}</span>
                </>
              ) : (
                <>
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 flex-shrink-0" />
                  <span>{isArabic ? 'تنبيه الرفض والإلغاء:' : 'Rejection & Cancellation Warning:'}</span>
                </>
              )}
            </div>
            <p className="text-[11px] opacity-90">
              {isConfirm
                ? isArabic
                  ? 'بمجرد التأكيد، سيتم اعتماد هذا السجل رسميًا بين الطرفين ولن يتمكن أي طرف من حذف السجل نهائيًا لمنع التلاعب.'
                  : 'Once confirmed, this record will be officially verified between both parties and neither party will be able to permanently delete the record to prevent tampering.'
                : isArabic
                ? 'عند الرفض، سيتم إلغاء تأثير هذه الحركة ولن يتم احتسابها في الرصيد الصافي بين الطرفين.'
                : 'Upon rejection, the impact of this transaction will be cancelled and it will not be counted in the net balance between both parties.'}
            </p>
          </div>

          {/* If Rejecting: optional reason */}
          {!isConfirm && (
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                {isArabic ? 'سبب الرفض (اختياري):' : 'Reason for rejection (optional):'}
              </label>
              <input
                type="text"
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder={isArabic ? 'مثال: المبلغ غير دقيق أو تم السداد مسبقاً' : 'e.g. Inaccurate amount or already settled'}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-[#161B28] border border-slate-200 dark:border-slate-800 text-xs focus:outline-none focus:border-rose-500 text-slate-900 dark:text-white"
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

          {/* Double Confirmation Checkbox (Explicit safety check requested by user) */}
          <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-slate-100/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={isDoubleConfirmed}
              onChange={(e) => setIsDoubleConfirmed(e.target.checked)}
              className="mt-0.5 rounded text-emerald-600 focus:ring-emerald-500 cursor-pointer w-4 h-4"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300 font-medium leading-snug">
              {isConfirm
                ? isArabic
                  ? 'أؤكد بصفتي الشخصية صحة تفاصيل هذا القيد والمبلغ المذكور.'
                  : 'I personally confirm the accuracy of this entry’s details and the stated amount.'
                : isArabic
                ? 'أؤكد رغبتي في إلغاء ورفض هذه المعاملة وعدم احتسابها.'
                : 'I confirm my wish to cancel and reject this transaction and exclude it from calculations.'}
            </span>
          </label>
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2">
          <button
            type="button"
            disabled={!isDoubleConfirmed || (isConfirm && isInsufficientFunds)}
            onClick={handleFinalSubmit}
            className={`flex-1 py-3 rounded-2xl font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] ${
              !isDoubleConfirmed || (isConfirm && isInsufficientFunds)
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : isConfirm
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white cursor-pointer shadow-emerald-600/25'
                : 'bg-rose-600 hover:bg-rose-500 text-white cursor-pointer shadow-rose-600/25'
            }`}
          >
            {isConfirm ? (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>{isArabic ? 'نعم، أؤكد واعتمد السجل' : 'Yes, Confirm & Approve Record'}</span>
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4" />
                <span>{isArabic ? 'نعم، رفض القيد نهائياً' : 'Yes, Reject Entry Permanently'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold text-xs transition-colors cursor-pointer"
          >
            {isArabic ? 'إلغاء' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>
  );
};
