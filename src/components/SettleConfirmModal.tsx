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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl p-6 space-y-4">
        {/* Icon */}
        <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 mx-auto">
          <CheckCircle2 className="w-6 h-6 stroke-[2.5]" />
        </div>

        {/* Text */}
        <div className="text-center space-y-1.5">
          <h3 className="text-base font-bold text-white">
            {isArabic ? `تأكيد تسوية الحساب مع ${contact.name}` : `Confirm Settlement with ${contact.name}`}
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {isArabic
              ? isYouOwe
                ? `هل أنت متأكد من تسجيل سداد وتصفية كامل المبلغ (${formattedAmount}) لـ ${contact.name}؟ سيصبح الحساب متسوياً (0.00).`
                : `هل أنت متأكد من تسجيل استلام وتصفية كامل المبلغ (${formattedAmount}) من ${contact.name}؟ سيصبح الحساب متسوياً (0.00).`
              : `Are you sure you want to settle the full balance of ${formattedAmount} with ${contact.name}? The net balance will become 0.00.`}
          </p>

          <div className="p-2.5 rounded-xl bg-slate-800/80 border border-slate-700/80 mt-2">
            <span className="text-[11px] text-slate-400 block">
              {isArabic ? 'المبلغ المطلوب تسويته:' : 'Settlement Amount:'}
            </span>
            <span className="text-lg font-bold font-mono text-emerald-400">
              {formattedAmount}
            </span>
          </div>
        </div>

        {/* Buttons */}
        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-750 text-slate-300 font-semibold text-xs transition-colors"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className="py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs shadow-lg shadow-emerald-500/25 transition-all flex items-center justify-center gap-1.5"
          >
            <CheckCircle2 className="w-4 h-4 stroke-[2.5]" />
            <span>{isArabic ? 'تأكيد التسوية' : 'Confirm'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
