import React, { useState, useEffect } from 'react';
import { X, Calendar, AlertCircle, CheckCircle2, Send } from 'lucide-react';
import { Transaction } from '../types';
import { Language } from '../utils/translations';
import { addMonthsSmart } from '../utils/dateUtils';

interface DebtExtensionModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  lang: Language;
  onExtendDirect: (txId: string, newDueDate: string, reason?: string) => void;
  onRequestExtension: (txId: string, newDueDate: string, reason?: string) => void;
  isOnlineMode: boolean;
}

export const DebtExtensionModal: React.FC<DebtExtensionModalProps> = ({
  isOpen,
  onClose,
  transaction,
  lang,
  onExtendDirect,
  onRequestExtension,
  isOnlineMode,
}) => {
  const isArabic = lang === 'ar';

  const [newDueDate, setNewDueDate] = useState<string>('');
  const [reason, setReason] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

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
    }
  }, [isOpen, transaction]);

  if (!isOpen || !transaction) return null;

  const isBilateralDatedRequest = Boolean(
    transaction.isRequestCashflow &&
    transaction.dueDate &&
    !transaction.isDirectCashflow &&
    (Boolean(transaction.targetUsername) || Boolean(transaction.senderUsername))
  );
  const isDirect = Boolean(
    transaction.isDirectDebt ||
    transaction.isDirectCashflow ||
    ((transaction.flowType === 'INCOME' || transaction.flowType === 'EXPENSE') && !isBilateralDatedRequest) ||
    (!transaction.targetUsername && !transaction.senderUsername) ||
    transaction.contactId?.startsWith('c-local-') ||
    transaction.contactId?.startsWith('c-online-local-')
  );
  const isCreditor = transaction.isRequestCashflow
    ? (transaction.flowType === 'INCOME' || transaction.requestCashflowKind === 'INCOME' || transaction.signedAmount > 0)
    : transaction.signedAmount < 0; // creditor / receiver of deferred income extends directly
  const isDebtor = !isCreditor; // debtor / payer of deferred expense must request extension

  // User rule:
  // "الذي له الدين او العائد المؤجل لا يطلب موافقة الاخر اما الذي عليه الدين او المصروف المؤجل يجب ان يطلب موافقة الاخر"
  // If creditor or direct transaction: direct extension without approval.
  // If debtor in online mode with peer counterparty: request extension requiring creditor approval.
  const requiresApproval = !isDirect && isDebtor && isOnlineMode;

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
      setError(isArabic ? 'لا يمكن تمديد أجل دين تم سداده وتصفيته بالفعل' : 'Cannot extend a debt that is already settled');
      return;
    }
    if (transaction.status === 'REJECTED' || transaction.status === 'CANCELLED' || Boolean(transaction.canceledBy)) {
      setError(isArabic ? 'لا يمكن تمديد معاملة مالية مرفوضة أو ملغاة' : 'Cannot extend a rejected or cancelled financial transaction');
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
          : 'Debt due date must be at least 3 hours from now'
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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        dir={isArabic ? 'rtl' : 'ltr'}
        className="w-full max-w-md md:max-w-lg bg-white dark:bg-[#121721] rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 max-h-[92vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/50 dark:bg-[#0D1118]/50">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-amber-500/10 dark:bg-amber-500/15 border border-amber-500/20 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <Calendar className="w-5 h-5" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {isArabic ? 'تمديد المهلة' : 'Extend Deadline'}
            </h3>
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
          {/* Date Picker Input */}
          <div className="space-y-2.5">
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

            {/* Quick Presets (no title, directly under due date & time) */}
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
                  ? (isArabic ? 'مثال: تم التوافق على إمهال الطرف الآخر أسبوعاً إضافياً' : 'e.g. Agreed to grant the counterparty an additional week')
                  : (isArabic ? 'مثال: أرجو المعذرة وتمديد الأجل حتى نزول الراتب القادم' : 'e.g. Please excuse me and extend the deadline until next payday')
              }
              rows={2}
              className="w-full px-3.5 py-2.5 rounded-xl bg-white dark:bg-[#121721] border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-white text-xs placeholder:text-slate-400 dark:placeholder:text-slate-600 focus:outline-none focus:border-amber-500 transition-colors resize-none"
            />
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
              {requiresApproval ? (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'طلب تمديد المهلة' : 'Request Deadline Extension'}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تمديد المهلة' : 'Extend Deadline'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
