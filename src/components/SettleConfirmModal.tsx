import React from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { Contact, NetBalance, CurrencyCode } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';
import { formatCurrencyValue } from '../utils/currencyRates';

interface SettleConfirmModalProps {
  isOpen: boolean;
  contact: Contact | null;
  netBalance: NetBalance | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onClose: () => void;
  onConfirm: () => void;
}

export const SettleConfirmModal: React.FC<SettleConfirmModalProps> = ({
  isOpen,
  contact,
  netBalance,
  currencyCode,
  lang,
  onClose,
  onConfirm,
}) => {
  if (!isOpen || !contact || !netBalance) return null;
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const formattedAmount = formatCurrencyValue(
    Math.abs(netBalance.netAmount),
    currencyCode,
    isArabic
  );

  const isYouOwe = netBalance.status === 'YOU_OWE';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        {/* Icon */}
        <div className="w-10 h-10 rounded-xl bg-emerald-50 dark:bg-zinc-850 border border-emerald-200 dark:border-zinc-750 flex items-center justify-center text-emerald-600 dark:text-emerald-400 mx-auto">
          <CheckCircle2 className="w-5 h-5 stroke-[2.2]" />
        </div>

        {/* Text */}
        <div className="text-center space-y-1.5">
          <h3 className="text-base font-bold text-slate-900 dark:text-white">
            {isArabic ? `تأكيد تسوية الحساب مع ${contact.name}` : `Confirm Settlement with ${contact.name}`}
          </h3>
          <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
            {isArabic
              ? isYouOwe
                ? `هل أنت متأكد من تسجيل سداد وتصفية كامل المبلغ (${formattedAmount}) لـ ${contact.name}؟ سيصبح الحساب متسوياً (0.00).`
                : `هل أنت متأكد من تسجيل استلام وتصفية كامل المبلغ (${formattedAmount}) من ${contact.name}؟ سيصبح الحساب متسوياً (0.00).`
              : `Are you sure you want to settle the full balance of ${formattedAmount} with ${contact.name}? The net balance will become 0.00.`}
          </p>

          <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 mt-2">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 block">
              {isArabic ? 'المبلغ المطلوب تسويته:' : 'Settlement Amount:'}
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
            className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-750 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className="py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs border border-slate-900 dark:border-zinc-200 transition-all flex items-center justify-center gap-1.5 shadow-xs"
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            <span>{isArabic ? 'تأكيد التسوية' : 'Confirm'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
