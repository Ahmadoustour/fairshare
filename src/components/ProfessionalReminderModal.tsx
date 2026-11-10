import React, { useState } from 'react';
import { X, Bell, Share2, Copy, Send, CheckCircle2, MessageSquare, Shield, Clock } from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency } from '../utils/currencyRates';
import { Language } from '../utils/translations';

interface ProfessionalReminderModalProps {
  isOpen: boolean;
  onClose: () => void;
  transaction: Transaction | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onSendOnlineReminder?: (tx: Transaction, customMessage: string) => void;
  onRecordReminderSent: (txId: string) => void;
  isOnlineMode: boolean;
}

export const ProfessionalReminderModal: React.FC<ProfessionalReminderModalProps> = ({
  isOpen,
  onClose,
  transaction,
  currencyCode,
  lang,
  onSendOnlineReminder,
  onRecordReminderSent,
  isOnlineMode,
}) => {
  const isArabic = lang === 'ar';

  const [reminderTone, setReminderTone] = useState<'FORMAL' | 'FRIENDLY' | 'BRIEF'>('FORMAL');
  const [copied, setCopied] = useState(false);
  const [sentOnline, setSentOnline] = useState(false);
  const [isConfirmingSend, setIsConfirmingSend] = useState(false);

  if (!isOpen || !transaction) return null;

  const effectiveDebtAmount =
    transaction.remainingAmount !== undefined
      ? transaction.remainingAmount
      : Math.abs(transaction.originalAmount || transaction.signedAmount);

  const formattedAmount = formatRawInCurrency(
    effectiveDebtAmount,
    transaction.originalCurrency || currencyCode,
    isArabic
  );

  const contactName = transaction.contactName || (isArabic ? 'الصديق' : 'Friend');
  const dueDateFormatted = transaction.dueDate
    ? new Date(transaction.dueDate).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      })
    : '';

  const getMessageTemplate = (): string => {
    if (isArabic) {
      if (reminderTone === 'FORMAL') {
        return `تحية طيبة عزيزي ${contactName}،\n\nنود تذكيركم بلطف بأن موعد استحقاق مبلغ (${formattedAmount})${dueDateFormatted ? ` كان بتاريخ ${dueDateFormatted}` : ''} الخاص بمعاملة "${transaction.note || transaction.category}".\n\nنرجو التكرم بالاطلاع والسداد عند تيسر الأمر، أو التواصل في حال الرغبة بطلب تمديد المهلة.\n\nمع فائق الاحترام والتقدير،\nعبر تطبيق FairShare المالي`;
      }
      if (reminderTone === 'FRIENDLY') {
        return `السلام عليكم يا ${contactName} يا غالي،\n\nأتمنى تكون بأفضل حال. حبيت أذكرك بلطف بخصوص مبلغ (${formattedAmount})${dueDateFormatted ? ` اللي كان موعده ${dueDateFormatted}` : ''}.\n\nخبرني إذا ناسبك نسدد أو حابب نمدد المهلة بكل سرور وبدون أي إحراج، تسلم يا طيب! 👍`;
      }
      return `تذكير بلطف: حان موعد استحقاق مبلغ (${formattedAmount}) لصالح حساب ${contactName}${dueDateFormatted ? ` (تاريخ الاستحقاق: ${dueDateFormatted})` : ''}. نرجو السداد أو التمديد عند تيسر الأمر.`;
    } else {
      if (reminderTone === 'FORMAL') {
        return `Dear ${contactName},\n\nThis is a polite reminder regarding the scheduled debt settlement of ${formattedAmount}${dueDateFormatted ? ` which was due on ${dueDateFormatted}` : ''} for "${transaction.note || transaction.category}".\n\nPlease let us know once settled, or feel free to request an extension if needed.\n\nWarm regards,\nSent via FairShare`;
      }
      if (reminderTone === 'FRIENDLY') {
        return `Hey ${contactName}! Hope you're doing well. Just wanted to gently remind you about the ${formattedAmount}${dueDateFormatted ? ` from ${dueDateFormatted}` : ''}. Let me know if you want to settle now or extend the time - totally easy! Cheers!`;
      }
      return `Gentle reminder: Payment of ${formattedAmount} for ${contactName} was due on ${dueDateFormatted || 'recently'}. Thank you for keeping things fair and timely.`;
    }
  };

  const messageText = getMessageTemplate();

  const reminderCount = transaction.reminderCount || 0;
  const maxReminders = 3;
  const isMaxRemindersReached = reminderCount >= maxReminders;
  const lastSentTime = transaction.lastReminderSentAt ? new Date(transaction.lastReminderSentAt).getTime() : 0;
  // Strictly once every 24 hours per transaction
  const cooldownMs = 24 * 60 * 60 * 1000;
  const isUnderCooldown = !isMaxRemindersReached && lastSentTime > 0 && Date.now() - lastSentTime < cooldownMs;
  const cooldownHoursLeft = Math.max(1, Math.ceil((cooldownMs - (Date.now() - lastSentTime)) / (60 * 60 * 1000)));

  const handleCopy = () => {
    if (isMaxRemindersReached) return;
    if (navigator.clipboard) {
      navigator.clipboard.writeText(messageText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  };

  const cleanPhone = (transaction.contactName || '').replace(/[^0-9]/g, '');
  const whatsappUrl =
    cleanPhone && cleanPhone.length >= 8
      ? `https://wa.me/${cleanPhone}?text=${encodeURIComponent(messageText)}`
      : `https://api.whatsapp.com/send?text=${encodeURIComponent(messageText)}`;

  const handleInitiateSend = () => {
    if (isMaxRemindersReached || isUnderCooldown) return;
    setIsConfirmingSend(true);
  };

  const handleExecuteConfirmedSend = () => {
    if (isMaxRemindersReached || isUnderCooldown) return;
    setIsConfirmingSend(false);
    if (onSendOnlineReminder) {
      onSendOnlineReminder(transaction, messageText);
      setSentOnline(true);
      setTimeout(() => setSentOnline(false), 2500);
    } else {
      onRecordReminderSent(transaction.id);
    }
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
            <div className="w-10 h-10 rounded-2xl bg-blue-500/10 dark:bg-blue-500/15 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Bell className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'تذكير بالسداد' : 'Payment Reminder'}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isArabic ? 'إرسال تذكير مهذب وراقٍ للمدين (مرة كل 24 ساعة كحد أقصى)' : 'Polite payment reminder (once every 24h max)'}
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
        <div className="p-5 space-y-4 overflow-y-auto">
          {/* Reminder Limit Status Banner */}
          <div className="p-3 rounded-2xl bg-blue-50/70 dark:bg-blue-950/20 border border-blue-200/80 dark:border-blue-800/40 flex items-center justify-between text-xs">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400" />
              <span className="font-semibold text-blue-900 dark:text-blue-200">
                {isArabic
                  ? `التذكيرات المرسلة: (${reminderCount} من أصل ${maxReminders} كحد أقصى)`
                  : `Reminders Sent: (${reminderCount} of ${maxReminders} max)`}
              </span>
            </div>
            <span
              className={`font-mono text-[11px] font-bold px-2 py-0.5 rounded-full ${
                isMaxRemindersReached
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'
                  : 'bg-blue-500/15 text-blue-700 dark:text-blue-300 border border-blue-500/30'
              }`}
            >
              {isMaxRemindersReached
                ? isArabic
                  ? 'تم استنفاد الحد'
                  : 'Limit reached'
                : isArabic
                ? `متبقي ${maxReminders - reminderCount}`
                : `${maxReminders - reminderCount} left`}
            </span>
          </div>

          {isMaxRemindersReached && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs">
              {isArabic
                ? '⚠️ تم إرسال 3 تذكيرات سابقة لهذا الدين (الحد الأقصى المسموح). لمنع الإزعاج، لا يمكن إرسال تذكيرات إضافية عبر النظام.'
                : '⚠️ Maximum of 3 reminders sent for this debt. To prevent spam, no further automated reminders can be sent.'}
            </div>
          )}

          {isUnderCooldown && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs space-y-1">
              <p className="font-bold">
                {isArabic ? '⏳ مهلة الـ 24 ساعة نشطة:' : '⏳ 24h Cooldown Active:'}
              </p>
              <p>
                {isArabic
                  ? `تم إرسال تذكير مؤخراً لهذا الدين. منعاً للإزعاج، يُسمح بإرسال تذكير واحد كل 24 ساعة (المتبقي: ${cooldownHoursLeft} ساعة).`
                  : `A reminder was recently sent. Only one reminder every 24 hours is allowed (${cooldownHoursLeft}h remaining).`}
              </p>
            </div>
          )}

          {/* Tone Selector Tabs */}
          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 block">
              {isArabic ? 'اختر صيغة التذكير:' : 'Select Reminder Tone:'}
            </label>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setReminderTone('FORMAL')}
                className={`py-2 px-2.5 rounded-xl text-xs font-bold transition-all text-center cursor-pointer border ${
                  reminderTone === 'FORMAL'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 shadow-xs'
                    : 'bg-white dark:bg-[#121721] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-50'
                }`}
              >
                {isArabic ? 'رسمي مهذب' : 'Formal'}
              </button>
              <button
                type="button"
                onClick={() => setReminderTone('FRIENDLY')}
                className={`py-2 px-2.5 rounded-xl text-xs font-bold transition-all text-center cursor-pointer border ${
                  reminderTone === 'FRIENDLY'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 shadow-xs'
                    : 'bg-white dark:bg-[#121721] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-50'
                }`}
              >
                {isArabic ? 'ودي وأخوي' : 'Friendly'}
              </button>
              <button
                type="button"
                onClick={() => setReminderTone('BRIEF')}
                className={`py-2 px-2.5 rounded-xl text-xs font-bold transition-all text-center cursor-pointer border ${
                  reminderTone === 'BRIEF'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30 shadow-xs'
                    : 'bg-white dark:bg-[#121721] text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-800 hover:bg-slate-50'
                }`}
              >
                {isArabic ? 'موجز وسريع' : 'Brief'}
              </button>
            </div>
          </div>

          {/* Generated Message Preview */}
          <div className="relative">
            <div className="p-4 rounded-2xl bg-slate-50 dark:bg-[#0D1118] border border-slate-200 dark:border-slate-800 text-xs font-sans text-slate-800 dark:text-slate-200 whitespace-pre-wrap leading-relaxed shadow-xs">
              {messageText}
            </div>
          </div>

          {/* Explicit Confirmation Dialog before sending */}
          {isConfirmingSend && (
            <div className="p-4 rounded-2xl bg-amber-500/15 border-2 border-amber-500/40 text-amber-900 dark:text-amber-100 space-y-3 animate-in zoom-in-95 duration-150">
              <div className="flex items-center gap-2 font-bold text-xs">
                <Bell className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>{isArabic ? 'تأكيد إرسال التذكير بالسداد' : 'Confirm Sending Reminder'}</span>
              </div>
              <p className="text-xs leading-relaxed text-amber-800 dark:text-amber-200">
                {isArabic
                  ? `هل أنت متأكد من رغبتك في إرسال هذا التذكير إلى @${contactName.replace(/^@+/, '')} الآن؟ سيتم تسجيل التذكير ولن تتمكن من إرسال تذكير آخر إلا بعد مرور 24 ساعة كاملة.`
                  : `Are you sure you want to send this payment reminder to @${contactName.replace(/^@+/, '')} now? You will not be able to send another reminder for 24 hours.`}
              </p>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleExecuteConfirmedSend}
                  className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-md transition-all cursor-pointer"
                >
                  {isArabic ? 'نعم، تأكيد وإرسال التذكير' : 'Yes, Send Reminder'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsConfirmingSend(false)}
                  className="px-3 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs transition-all cursor-pointer"
                >
                  {isArabic ? 'تراجع' : 'Cancel'}
                </button>
              </div>
            </div>
          )}

          {/* Action Buttons */}
          <div className="space-y-2 pt-1">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={handleCopy}
                className="py-2.5 px-3 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-all active:scale-95 cursor-pointer shadow-xs"
              >
                {copied ? (
                  <>
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    <span>{isArabic ? 'تم النسخ!' : 'Copied!'}</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 text-slate-500" />
                    <span>{isArabic ? 'نسخ النص للحافظة' : 'Copy Text'}</span>
                  </>
                )}
              </button>

              <a
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleCopy}
                className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md cursor-pointer"
              >
                <Share2 className="w-4 h-4" />
                <span>{isArabic ? 'إرسال عبر واتساب' : 'Open in WhatsApp'}</span>
              </a>
            </div>

            {isOnlineMode && onSendOnlineReminder && !isConfirmingSend && (
              <button
                type="button"
                onClick={handleInitiateSend}
                disabled={isMaxRemindersReached || isUnderCooldown}
                className={`w-full py-2.5 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md ${
                  isMaxRemindersReached || isUnderCooldown
                    ? 'bg-slate-200 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 cursor-not-allowed opacity-60'
                    : 'bg-blue-600 hover:bg-blue-500 active:scale-95 text-white cursor-pointer'
                }`}
              >
                {sentOnline ? (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isArabic ? 'تم إرسال التذكير بنجاح!' : 'Reminder Sent!'}</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>
                      {isMaxRemindersReached
                        ? isArabic
                          ? 'تم إرسال الحد الأقصى (3 تذكيرات)'
                          : 'Max Reminders Reached (3)'
                        : isUnderCooldown
                        ? isArabic
                          ? `انتظر ${cooldownHoursLeft} ساعة للتذكير القادم`
                          : `Wait ${cooldownHoursLeft}h before next reminder`
                        : isArabic
                        ? 'إرسال تذكير مباشر أونلاين للمدين 🔔'
                        : 'Send In-App Payment Reminder 🔔'}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
