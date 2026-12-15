import React, { useState, useEffect } from 'react';
import {
  XCircle,
  User,
  X,
  AlertTriangle,
  Loader2,
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency } from '../utils/currencyRates';
import { Language } from '../utils/translations';

export interface CancelTransactionModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  onConfirm: (transaction: Transaction) => Promise<void> | void;
  currencyCode: CurrencyCode;
  lang: Language;
  isSubmitting?: boolean;
  errorMessage?: string | null;
}

export const CancelTransactionModal: React.FC<CancelTransactionModalProps> = ({
  isOpen,
  onClose,
  transaction,
  onConfirm,
  currencyCode,
  lang,
  isSubmitting = false,
  errorMessage = null,
}) => {
  const [isDoubleConfirmed, setIsDoubleConfirmed] = useState(false);
  const isArabic = lang === 'ar';

  useEffect(() => {
    if (isOpen) {
      setIsDoubleConfirmed(false);
    }
  }, [isOpen, transaction?.id]);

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

  const partyName =
    transaction.contactName ||
    (transaction.targetUsername ? `@${String(transaction.targetUsername).replace(/^@+/, '')}` : '') ||
    (transaction.senderUsername ? `@${String(transaction.senderUsername).replace(/^@+/, '')}` : '');

  const isDirectCash = Boolean(
    transaction.isDirectCashflow ||
    transaction.flowType === 'INCOME' ||
    transaction.flowType === 'EXPENSE'
  );
  const isIncomeTx =
    transaction.flowType === 'INCOME' ||
    (isDirectCash && transaction.signedAmount > 0);
  const isExpenseTx =
    transaction.flowType === 'EXPENSE' ||
    (isDirectCash && transaction.signedAmount < 0);
  const isLentDebtTx =
    !isIncomeTx &&
    !isExpenseTx &&
    (transaction.flowType === 'YOU_PAID_THEM' ||
      transaction.type === 'GIVE' ||
      transaction.signedAmount < 0);
  const isGreenModal = isIncomeTx || isLentDebtTx;

  const handleCloseSafe = () => {
    if (isSubmitting) return;
    onClose();
  };

  const handleConfirmClick = () => {
    if (!isDoubleConfirmed || isSubmitting) return;
    void onConfirm(transaction);
  };

  return (
    <div
      dir={isArabic ? 'rtl' : 'ltr'}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          if (isSubmitting) {
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          onClose();
        }
      }}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-rose-500/15 text-rose-600 dark:text-rose-400">
              <XCircle className="w-5 h-5 stroke-[2.2]" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {isArabic ? 'إلغاء المعاملة' : 'Cancel Transaction'}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleCloseSafe}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content: Party Name + Price ONLY (matches Accept/Reject summary card) */}
        <div className="p-4 sm:p-5 space-y-4 overflow-y-auto">
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/80 dark:border-slate-800/80">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1.5 min-w-0">
                <User className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />
                <span className="truncate">{partyName}</span>
              </span>
              <span
                className={`text-base font-extrabold font-mono flex-shrink-0 ${
                  isGreenModal ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {transaction.signedAmount >= 0 ? '+' : '-'}
                {formatTransactionInCurrency(transaction, currencyCode, isArabic)}
              </span>
            </div>
          </div>

          {errorMessage && (
            <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-start gap-2 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Double Confirmation Checkbox */}
          <label
            className={`flex items-start gap-2.5 p-3 rounded-2xl bg-slate-100/80 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 select-none ${
              isSubmitting ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
            }`}
          >
            <input
              type="checkbox"
              checked={isDoubleConfirmed}
              disabled={isSubmitting}
              onChange={(e) => setIsDoubleConfirmed(e.target.checked)}
              className="mt-0.5 rounded text-rose-600 focus:ring-rose-500 cursor-pointer w-4 h-4 disabled:cursor-not-allowed"
            />
            <span className="text-xs text-slate-700 dark:text-slate-300 font-medium leading-snug">
              {isArabic
                ? 'هل أنت متأكد من إلغاء وسحب هذا الطلب نهائياً؟'
                : 'Are you sure you want to cancel and withdraw this request permanently?'}
            </span>
          </label>
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-5 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-2">
          <button
            type="button"
            disabled={!isDoubleConfirmed || isSubmitting}
            onClick={handleConfirmClick}
            className={`w-full py-3 px-3 rounded-2xl font-bold text-xs flex items-center justify-center gap-1.5 shadow-md transition-all active:scale-[0.98] whitespace-nowrap ${
              !isDoubleConfirmed || isSubmitting
                ? 'bg-slate-200 dark:bg-slate-800 text-slate-400 cursor-not-allowed'
                : 'bg-rose-600 hover:bg-rose-500 text-white cursor-pointer shadow-rose-600/25'
            }`}
          >
            {isSubmitting ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
                <span>{isArabic ? 'جاري التحقق والإلغاء...' : 'Checking & cancelling...'}</span>
              </>
            ) : (
              <>
                <XCircle className="w-4 h-4 flex-shrink-0" />
                <span>{isArabic ? 'إلغاء المعاملة' : 'Cancel Transaction'}</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleCloseSafe}
            className="w-full py-3 px-3 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 font-semibold text-xs flex items-center justify-center transition-colors cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isArabic ? 'إغلاق' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
