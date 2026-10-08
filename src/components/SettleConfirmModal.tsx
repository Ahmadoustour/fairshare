import React from 'react';
import { CheckCircle2, ShieldCheck, ArrowRightLeft } from 'lucide-react';
import { Contact, NetBalance, CurrencyCode, Transaction } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';
import { formatCurrencyValue } from '../utils/currencyRates';

interface SettleConfirmModalProps {
  isOpen: boolean;
  contact?: Contact | null;
  netBalance?: NetBalance | null;
  transaction?: Transaction | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onClose: () => void;
  onConfirm: () => void;
}

export const SettleConfirmModal: React.FC<SettleConfirmModalProps> = ({
  isOpen,
  contact,
  netBalance,
  transaction,
  currencyCode,
  lang,
  onClose,
  onConfirm,
}) => {
  if (!isOpen || (!contact && !transaction)) return null;
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const targetName = transaction?.contactName || contact?.name || '';
  const isSingleTx = !!transaction;

  // For single transaction: signedAmount < 0 means current user paid them -> current user is CREDITOR
  // signedAmount > 0 means they paid current user -> current user is DEBTOR
  const isYouOwe = isSingleTx
    ? (transaction.signedAmount > 0)
    : (netBalance?.status === 'YOU_OWE');

  const rawAmount = isSingleTx
    ? Math.abs(transaction.originalAmount || transaction.signedAmount)
    : Math.abs(netBalance?.netAmount || 0);

  const formattedAmount = formatCurrencyValue(
    rawAmount,
    transaction?.originalCurrency || currencyCode,
    isArabic
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/65 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        {/* Icon */}
        <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto border ${
          isYouOwe
            ? 'bg-amber-50 dark:bg-amber-950/30 text-amber-600 dark:text-amber-400 border-amber-200 dark:border-amber-800/40'
            : 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800/40'
        }`}>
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
              ? isSingleTx
                ? `تأكيد تسوية المعاملة مع ${targetName}`
                : `تأكيد تصفية الحساب بالكامل مع ${targetName}`
              : isSingleTx
              ? `Confirm Debt Settlement with ${targetName}`
              : `Confirm Full Settlement with ${targetName}`}
          </h3>
          <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
            {isArabic ? (
              isYouOwe ? (
                <span>
                  أنت مدين لـ <strong className="text-slate-900 dark:text-zinc-200">{targetName}</strong> بمبلغ (<strong className="font-mono text-emerald-600 dark:text-emerald-400">{formattedAmount}</strong>).
                  <br />
                  هل قمت بالدفع وتريد إرسال <strong>طلب تأكيد استلام السداد</strong> إلى الدائن؟
                  في وضع الأونلاين يلزم <strong>موافقة الدائن وتأكيده</strong> لاستلام المال قبل تصفير هذا الدين منعاً للادعاء غير المؤكد.
                </span>
              ) : (
                <span>
                  أنت صاحب الحق (<strong>الدائن</strong>) ولديك (<strong className="font-mono text-emerald-600 dark:text-emerald-400">{formattedAmount}</strong>) على <strong className="text-slate-900 dark:text-zinc-200">{targetName}</strong>.
                  <br />
                  هل استلمت المال بالفعل وتريد إبراء ذمته وتسوية الدين؟
                  <strong> سيتم إغلاق الدين وتصفيره فوراً </strong> دون انتظار موافقة الطرف الآخر لأنك أنت المستلم وصاحب الحق.
                </span>
              )
            ) : (
              isYouOwe ? (
                <span>
                  You owe <strong>{targetName}</strong> ({formattedAmount}).
                  <br />
                  Confirm sending settlement payment claim to the creditor? In online mode, the creditor must confirm receiving the money before this debt is cleared.
                </span>
              ) : (
                <span>
                  You are the <strong>creditor</strong> owed ({formattedAmount}) by <strong>{targetName}</strong>.
                  <br />
                  Confirm you received the funds? The balance will be settled immediately to 0.00 without requiring debtor confirmation since you are the recipient.
                </span>
              )
            )}
          </p>

          <div className="p-3 rounded-xl bg-slate-50 dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 mt-2">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 block mb-0.5">
              {isArabic ? 'المبلغ المراد تسويته:' : 'Settlement Amount:'}
            </span>
            <span className="text-lg font-bold font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
              {formattedAmount}
            </span>
          </div>
        </div>

        {/* Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-750 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors cursor-pointer"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className="py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs border border-slate-900 dark:border-zinc-200 transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95"
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            <span>
              {isArabic
                ? isYouOwe
                  ? 'إرسال طلب السداد للدائن'
                  : 'تأكيد الاستلام وإغلاق الدين'
                : isYouOwe
                ? 'Send Settle Request'
                : 'Confirm Receipt & Settle'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
