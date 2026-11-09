import React, { useState, useEffect } from 'react';
import { X, Calendar, Clock, AlertCircle, CheckCircle2, Send, ShieldCheck, ChevronRight } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency } from '../utils/currencyRates';
import { getRemainingTimeText } from '../services/notificationService';
import { Language } from '../utils/translations';
import { addMonthsSmart } from '../utils/dateUtils';

interface DebtExtensionModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onExtendDirect: (txId: string, newDueDate: string, reason?: string) => void;
  onRequestExtension: (txId: string, newDueDate: string, reason?: string) => void;
  isOnlineMode: boolean;
  currentUsername?: string;
}

export const DebtExtensionModal: React.FC<DebtExtensionModalProps> = ({
  isOpen,
  onClose,
  transaction,
  currencyCode,
  lang,
  onExtendDirect,
  onRequestExtension,
  isOnlineMode,
  currentUsername,
}) => {
  const isArabic = lang === 'ar';

  const [newDueDate, setNewDueDate] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen && transaction) {
      // Default initial date to +7 days from now or future current due date (never in the past)
      const currentDueMs = transaction.dueDate ? new Date(transaction.dueDate).getTime() : 0;
      const baseMs = !isNaN(currentDueMs) && currentDueMs > Date.now() ? currentDueMs : Date.now();
      const nextWeek = new Date(baseMs + 7 * 24 * 60 * 60 * 1000);
      const isoLocal = new Date(nextWeek.getTime() - nextWeek.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      setNewDueDate(isoLocal);
      setReason('');
      setError(null);
      setIsSubmitting(false);
    }
  }, [isOpen, transaction]);

  if (!isOpen || !transaction) return null;

  const isDirect = Boolean(
    transaction.isDirectCashflow ||
    transaction.flowType === 'EXPENSE' ||
    transaction.flowType === 'INCOME' ||
    (!transaction.targetUsername && !transaction.senderUsername)
  );
  const isCreditor = transaction.signedAmount < 0; // they owe you -> YOU are the creditor
  const isDebtor = transaction.signedAmount > 0; // you owe them -> YOU are the debtor

  const isOffline = !isOnlineMode || transaction.mode === 'OFFLINE';
  // User rule:
  // "الذي له الدين لا يطلب موافقة الاخر اما الذي الدين عليه يجب ان يقبل موافقة الاخر"
  // If creditor or direct transaction: direct extension without approval.
  // If debtor in online mode with peer counterparty: request extension requiring creditor approval.
  const requiresApproval = !isDirect && isDebtor && isOnlineMode && !isOffline;

  const quickAddDays = (days: number) => {
    const currentDueMs = transaction.dueDate ? new Date(transaction.dueDate).getTime() : 0;
    const baseMs = !isNaN(currentDueMs) && currentDueMs > Date.now() ? currentDueMs : Date.now();
    const future = new Date(baseMs + days * 24 * 60 * 60 * 1000);
    const isoLocal = new Date(future.getTime() - future.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    setNewDueDate(isoLocal);
    setError(null);
  };

  const quickAddMonths = (months: number) => {
    const currentDueMs = transaction.dueDate ? new Date(transaction.dueDate).getTime() : 0;
    const baseDate = !isNaN(currentDueMs) && currentDueMs > Date.now() ? new Date(currentDueMs) : new Date();
    const future = addMonthsSmart(baseDate, months);
    const isoLocal = new Date(future.getTime() - future.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    setNewDueDate(isoLocal);
    setError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (transaction.settled) {
      setError(isArabic ? 'لا يمكن تمديد أجل دين تم سداده وتسويته بالفعل' : 'Cannot extend a debt that is already settled');
      return;
    }
    if (transaction.status === 'REJECTED') {
      setError(isArabic ? 'لا يمكن تمديد معاملة مالية مرفوضة أو ملغاة' : 'Cannot extend a rejected transaction');
      return;
    }
    if (requiresApproval && transaction.pendingExtension?.status === 'PENDING') {
      setError(isArabic ? 'يوجد طلب تمديد قيد الانتظار بالفعل، يرجى انتظار رد الدائن' : 'An extension request is already pending creditor response');
      return;
    }
    if (!newDueDate) {
      setError(isArabic ? 'يرجى اختيار الموعد الجديد' : 'Please select a new date and time');
      return;
    }

    const selectedTime = new Date(newDueDate).getTime();
    const minAllowedTime = Date.now() + 3 * 3600 * 1000 - 60000;
    if (isNaN(selectedTime) || selectedTime < minAllowedTime) {
      setError(
        isArabic
          ? 'يجب أن يكون أجل سداد الدين بعد 3 ساعات على الأقل من الوقت الحالي'
          : 'New due date must be at least 3 hours into the future'
      );
      return;
    }

    if (transaction.dueDate) {
      const currentDueTime = new Date(transaction.dueDate).getTime();
      if (!isNaN(currentDueTime) && selectedTime <= currentDueTime) {
        setError(
          isArabic
            ? 'يجب أن يكون موعد الاستحقاق الجديد لاحقاً لتاريخ الاستحقاق الحالي للدين'
            : 'New extended due date must be later than the current due date'
        );
        return;
      }
    }

    const isoString = new Date(newDueDate).toISOString();

    if (requiresApproval) {
      onRequestExtension(transaction.id, isoString, reason.trim() || undefined);
    } else {
      onExtendDirect(transaction.id, isoString, reason.trim() || undefined);
    }

    onClose();
  };

  const currentDueInfo = transaction.dueDate
    ? getRemainingTimeText(transaction.dueDate, isArabic)
    : null;

  const effectiveDebtAmount =
    transaction.remainingAmount !== undefined
      ? transaction.remainingAmount
      : Math.abs(transaction.originalAmount || transaction.signedAmount);

  const formattedAmount = formatRawInCurrency(
    effectiveDebtAmount,
    transaction.originalCurrency || currencyCode,
    isArabic
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        dir={isArabic ? 'rtl' : 'ltr'}
        className="w-full max-w-md bg-white dark:bg-[#121721] rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 max-h-[92vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/50 dark:bg-[#0D1118]/50">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isOffline || isDirect
                  ? (transaction.flowType === 'EXPENSE' || (transaction.isDirectCashflow && transaction.signedAmount < 0)
                      ? (isArabic ? 'تمديد مهلة المصروف' : 'Extend Expense Due Date')
                      : transaction.flowType === 'INCOME' || (transaction.isDirectCashflow && transaction.signedAmount > 0)
                      ? (isArabic ? 'تمديد موعد استلام العائد' : 'Extend Income Due Date')
                      : (isArabic ? 'تمديد مهلة الدين' : 'Extend Debt Due Date'))
                  : isCreditor
                  ? (isArabic ? 'تمديد مهلة الدين (مباشر)' : 'Extend Debt Due Date (Direct)')
                  : (isArabic ? 'طلب تمديد مهلة الدين' : 'Request Debt Extension')}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isOffline || isDirect
                  ? (isArabic ? 'تحديد موعد استحقاق جديد' : 'Set a new due date')
                  : isCreditor
                  ? (isArabic ? 'بصفتك الدائن: يمكنك تمديد الأجل مباشرة دون الحاجة لموافقة' : 'As creditor: you can extend directly')
                  : (isArabic ? 'بصفتك المدين: سيتم إرسال الطلب للدائن للموافقة عليه' : 'As debtor: request will be sent to creditor for approval')}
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
        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          {/* Transaction Summary Card */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-[#0D1118] border border-slate-200/80 dark:border-slate-800 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                {isArabic ? 'المعاملة والطرف الآخر:' : 'Transaction & Party:'}
              </span>
              <span className="font-bold text-slate-900 dark:text-white">
                {transaction.contactName}
              </span>
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-500 dark:text-slate-400 font-medium">
                {isArabic
                  ? (transaction.flowType === 'EXPENSE' || (transaction.isDirectCashflow && transaction.signedAmount < 0)
                      ? 'مبلغ المصروف:'
                      : transaction.flowType === 'INCOME' || (transaction.isDirectCashflow && transaction.signedAmount > 0)
                      ? 'مبلغ العائد:'
                      : 'مبلغ الدين:')
                  : (transaction.flowType === 'EXPENSE' || transaction.flowType === 'INCOME' ? 'Amount:' : 'Debt Amount:')}
              </span>
              <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400 text-sm">
                {formattedAmount}
              </span>
            </div>
            {currentDueInfo && (
              <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-200/60 dark:border-slate-800/60">
                <span className="text-slate-500 dark:text-slate-400 font-medium">
                  {isArabic ? 'المهلة الحالية:' : 'Current Due Date:'}
                </span>
                <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${currentDueInfo.badgeColor}`}>
                  {currentDueInfo.text}
                </span>
              </div>
            )}
          </div>

          {/* Quick Presets */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              {isArabic ? 'اختصارات التمديد السريع:' : 'Quick Presets:'}
            </label>
            <div className="grid grid-cols-4 gap-2">
              <button
                type="button"
                onClick={() => quickAddDays(3)}
                className="py-1.5 px-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 transition-all active:scale-95 text-center cursor-pointer"
              >
                {isArabic ? '+3 أيام' : '+3 Days'}
              </button>
              <button
                type="button"
                onClick={() => quickAddDays(7)}
                className="py-1.5 px-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 transition-all active:scale-95 text-center cursor-pointer"
              >
                {isArabic ? '+أسبوع' : '+1 Week'}
              </button>
              <button
                type="button"
                onClick={() => quickAddDays(14)}
                className="py-1.5 px-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 transition-all active:scale-95 text-center cursor-pointer"
              >
                {isArabic ? '+أسبوعين' : '+2 Weeks'}
              </button>
              <button
                type="button"
                onClick={() => quickAddMonths(1)}
                className="py-1.5 px-2 rounded-xl text-xs font-semibold bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 transition-all active:scale-95 text-center cursor-pointer"
              >
                {isArabic ? '+شهر' : '+1 Month'}
              </button>
            </div>
          </div>

          {/* Date Picker Input */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              {isArabic ? 'الموعد والوقت الجديد للاستحقاق:' : 'New Due Date & Time:'}
            </label>
            <div className="relative">
              <input
                type="datetime-local"
                value={newDueDate}
                min={new Date(Date.now() + 3 * 3600 * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                onChange={(e) => {
                  setNewDueDate(e.target.value);
                  setError(null);
                }}
                className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#121721] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white text-xs font-medium focus:outline-none focus:border-amber-500 dark:focus:border-amber-500 transition-colors"
                required
              />
            </div>
          </div>

          {/* Optional Reason / Message */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              {isArabic ? 'ملاحظة أو سبب التمديد (اختياري):' : 'Reason / Note for Extension (Optional):'}
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={
                isCreditor
                  ? (isArabic ? 'مثال: تم التوافق على إمهال الطرف الآخر أسبوعاً إضافياً' : 'e.g. Agreed to give another week')
                  : (isArabic ? 'مثال: أرجو المعذرة وتمديد الأجل حتى نزول الراتب القادم' : 'e.g. Kindly request extension until payday')
              }
              rows={2}
              className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#121721] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white text-xs placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:border-amber-500 transition-colors resize-none"
            />
          </div>

          {/* Policy Info Note */}
          <div className="p-3 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-800 dark:text-blue-200 text-xs flex items-start gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 flex-shrink-0 mt-0.5" />
            <p className="text-[11px] leading-relaxed">
              {isOffline
                ? (isArabic
                    ? 'يتم تمديد موعد استحقاق الدين وحفظه في سجلك المالي.'
                    : 'The debt due date will be updated in your ledger.')
                : requiresApproval
                ? (isArabic
                    ? 'سيتم إشعار الدائن بطلب التمديد. لن يتم تعديل موعد الاستحقاق رسمياً إلا بعد موافقة وقبول الدائن للطلب.'
                    : 'The creditor will be notified of the extension request. It will only take effect once accepted.')
                : (isArabic
                    ? 'بما أنك الدائن صاحب الحق، يتم تمديد المهلة فوراً في السجل المالي دون الحاجة لطلب موافقة الطرف الآخر.'
                    : 'As creditor, the extension takes effect immediately in your ledger.')}
            </p>
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-600 dark:text-rose-400 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex items-center gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs transition-colors cursor-pointer"
            >
              {isArabic ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="submit"
              className="flex-1 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white font-bold text-xs transition-all shadow-md flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isOffline ? (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تأكيد تمديد المهلة' : 'Confirm Extension'}</span>
                </>
              ) : requiresApproval ? (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'إرسال طلب التمديد للدائن' : 'Send Extension Request'}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تأكيد تمديد المهلة الآن' : 'Confirm Extension Now'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
