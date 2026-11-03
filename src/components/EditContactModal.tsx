import React, { useState, useEffect } from 'react';
import { X, User, Phone, FileText, Check, Palette, Archive, Trash2 } from 'lucide-react';
import { Contact } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';

interface EditContactModalProps {
  isOpen: boolean;
  contact: Contact | null;
  onClose: () => void;
  onSaveContact: (updatedContact: Contact) => void;
  onArchiveContact?: (contactId: string) => void;
  onDeleteContact?: (contactId: string) => void;
  lang: Language;
  activeSyncMode?: 'OFFLINE' | 'ONLINE';
}

const AVATAR_COLORS = [
  { name: 'Emerald Gradient', bg: 'from-emerald-500 to-teal-600' },
  { name: 'Blue Gradient', bg: 'from-blue-500 to-indigo-600' },
  { name: 'Violet Gradient', bg: 'from-violet-500 to-purple-600' },
  { name: 'Amber Gradient', bg: 'from-amber-500 to-orange-600' },
  { name: 'Rose Gradient', bg: 'from-rose-500 to-pink-600' },
  { name: 'Cyan Gradient', bg: 'from-cyan-500 to-sky-600' },
  { name: 'Emerald', bg: 'bg-emerald-600' },
  { name: 'Violet', bg: 'bg-violet-600' },
  { name: 'Amber', bg: 'bg-amber-600' },
  { name: 'Rose', bg: 'bg-rose-600' },
  { name: 'Blue', bg: 'bg-blue-600' },
  { name: 'Teal', bg: 'bg-teal-600' },
  { name: 'Orange', bg: 'bg-orange-600' },
  { name: 'Indigo', bg: 'bg-indigo-600' },
];

export const EditContactModal: React.FC<EditContactModalProps> = ({
  isOpen,
  contact,
  onClose,
  onSaveContact,
  onArchiveContact,
  onDeleteContact,
  lang,
  activeSyncMode = 'OFFLINE',
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [name, setName] = useState(contact?.name || '');
  const [phone, setPhone] = useState(contact?.phone || '');
  const [notes, setNotes] = useState(contact?.notes || '');
  const [selectedColor, setSelectedColor] = useState(contact?.avatarColor || 'from-emerald-500 to-teal-600');
  const [avatarImage, setAvatarImage] = useState<string | undefined>(contact?.avatarImage);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const isOnline = activeSyncMode === 'ONLINE';

  useEffect(() => {
    if (contact) {
      setName(contact.name);
      setPhone(contact.phone || '');
      setNotes(contact.notes || '');
      setSelectedColor(contact.avatarColor || 'from-emerald-500 to-teal-600');
      setAvatarImage(contact.avatarImage);
    }
  }, [contact]);

  if (!isOpen || !contact) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;

    const updated: Contact = {
      ...contact,
      name: name.trim(),
      phone: phone.trim() || undefined,
      notes: notes.trim() || undefined,
      avatarColor: selectedColor,
      avatarImage: avatarImage,
      customColorSet: true,
    };

    onSaveContact(updated);
    onClose();
  };

  const isOnlineContact = Boolean(
    isOnline && (contact?.name.trim().startsWith('@') || contact?.isOnline || contact?.isOnlineVerified || contact?.id?.startsWith('c-online-'))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-sm shadow-xs overflow-hidden ${
              selectedColor.includes('from-') ? `bg-gradient-to-br ${selectedColor}` : selectedColor
            }`}>
              {avatarImage ? (
                <img src={avatarImage} alt={name} className="w-full h-full object-cover rounded-xl" />
              ) : (
                name.trim() ? name.trim().charAt(0).toUpperCase() : '?'
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {t.editContact}
              </h3>
              {avatarImage && (
                <button
                  type="button"
                  onClick={() => setAvatarImage(undefined)}
                  className="text-[10px] text-rose-500 hover:text-rose-600 font-semibold cursor-pointer"
                >
                  {isArabic ? 'إزالة الصورة واستخدام اللون' : 'Remove Photo & Use Color'}
                </button>
              )}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {/* Name / Official Username */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-semibold text-slate-500 dark:text-zinc-400">
                {isOnlineContact ? (isArabic ? 'اسم المستخدم الموثق (بالسيرفر)' : 'Verified Username (Server)') : t.contactName}
              </label>
              {isOnlineContact && (
                <span className="text-[10px] text-amber-600 dark:text-amber-400 font-semibold flex items-center gap-1">
                  🔒 {isArabic ? 'مقفل بالسيرفر' : 'Locked'}
                </span>
              )}
            </div>
            <div className="relative flex items-center">
              <User className={`absolute ${isArabic ? 'right-3' : 'left-3'} w-4 h-4 text-slate-400 dark:text-zinc-400`} />
              <input
                type="text"
                value={name}
                onChange={(e) => !isOnlineContact && setName(e.target.value)}
                readOnly={isOnlineContact}
                placeholder={t.contactPlaceholder}
                className={`w-full ${isArabic ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 font-medium ${
                  isOnlineContact ? 'bg-slate-100/70 dark:bg-zinc-900 text-slate-500 dark:text-zinc-400 cursor-not-allowed select-none font-mono' : ''
                }`}
                required
              />
            </div>
            {isOnlineContact && (
              <p className="text-[10px] text-slate-500 dark:text-zinc-500 mt-1 leading-tight">
                {isArabic
                  ? '🔒 اسم المستخدم الرسمي مقفل ومربوط بالهوية المشفرة بالسيرفر لمنع انتقال الديون أو الخلط المالي.'
                  : '🔒 Official username is locked to protect bilateral financial integrity.'}
              </p>
            )}
          </div>

          {/* Phone */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-zinc-400 mb-1">
              {t.phone}
            </label>
            <div className="relative flex items-center">
              <Phone className={`absolute ${isArabic ? 'right-3' : 'left-3'} w-4 h-4 text-slate-400 dark:text-zinc-400`} />
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+966 50 000 0000"
                className={`w-full ${isArabic ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 font-medium`}
              />
            </div>
          </div>

          {/* Color & Photo Picker */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-400" />
                <span>{t.chooseColor}</span>
              </label>
              <label className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline cursor-pointer flex items-center gap-1">
                <span>{avatarImage ? (isArabic ? 'تغيير الصورة' : 'Change Photo') : (isArabic ? 'إضافة صورة' : 'Add Photo')}</span>
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = (loadEvent) => {
                      const img = new Image();
                      img.onload = () => {
                        const canvas = document.createElement('canvas');
                        const maxDim = 200;
                        let w = img.width;
                        let h = img.height;
                        if (w > maxDim || h > maxDim) {
                          if (w > h) {
                            h = Math.round((h * maxDim) / w);
                            w = maxDim;
                          } else {
                            w = Math.round((w * maxDim) / h);
                            h = maxDim;
                          }
                        }
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d');
                        if (ctx) {
                          ctx.drawImage(img, 0, 0, w, h);
                          const compressed = canvas.toDataURL('image/jpeg', 0.8);
                          setAvatarImage(compressed);
                        }
                      };
                      img.src = String(loadEvent.target?.result || '');
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {AVATAR_COLORS.map((col) => {
                const isGrad = col.bg.includes('from-');
                const isSelected = !avatarImage && (selectedColor === col.bg || (isGrad && selectedColor.includes(col.bg)));
                return (
                  <button
                    key={col.name}
                    type="button"
                    onClick={() => {
                      setSelectedColor(col.bg);
                      setAvatarImage(undefined);
                    }}
                    className={`w-7 h-7 rounded-xl ${
                      isGrad ? `bg-gradient-to-br ${col.bg}` : col.bg
                    } transition-all flex items-center justify-center flex-shrink-0 cursor-pointer ${
                      isSelected
                        ? 'ring-2 ring-slate-900 dark:ring-white scale-110 shadow-sm'
                        : 'opacity-70 hover:opacity-100'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-slate-500 dark:text-zinc-400 mb-1">
              {t.note}
            </label>
            <div className="relative flex items-center">
              <FileText className={`absolute ${isArabic ? 'right-3' : 'left-3'} w-4 h-4 text-slate-400 dark:text-zinc-400`} />
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={isArabic ? 'صديق، زميل عمل، سفر...' : 'Friend, colleague, travel...'}
                className={`w-full ${isArabic ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 font-medium`}
              />
            </div>
          </div>

          {/* Archive Room Section (Contact deletion is permanently removed) */}
          <div className="pt-2 border-t border-slate-200 dark:border-zinc-800 space-y-2">
            <button
              type="button"
              onClick={() => {
                if (isOnline && Math.abs(contact.netBalanceUSD || 0) > 0.01) {
                  setDeleteError(
                    isArabic
                      ? `⚠️ في وضع الأونلاين: لا يمكن أرشفة جهة اتصال لها أو عليها ديون قائمة (${contact.netBalanceUSD > 0 ? `مدين لك: ${contact.netBalanceUSD}` : `أنت مدين له: ${Math.abs(contact.netBalanceUSD)}`} USD). يجب تصفية وسداد الرصيد بالكامل ليصبح 0.00 أولاً.`
                      : `⚠️ In Online mode: Cannot archive contact with active debt balance (${contact.netBalanceUSD} USD). Balance must be fully settled (0.00) first.`
                  );
                  return;
                }
                onArchiveContact?.(contact.id);
                onClose();
              }}
              className={`w-full py-2.5 px-3 rounded-xl border text-xs font-bold flex items-center justify-center gap-2 transition-all shadow-xs ${
                isOnline && Math.abs(contact.netBalanceUSD || 0) > 0.01
                  ? 'bg-slate-100 text-slate-500 border-slate-200 dark:bg-zinc-850 dark:text-zinc-400 dark:border-zinc-800 cursor-pointer'
                  : 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/30 cursor-pointer active:scale-[0.99]'
              }`}
            >
              <Archive className="w-4 h-4 stroke-[2.2]" />
              <span>{isArabic ? 'نقل إلى غرفة الأرشيف (حفظ السجل)' : 'Move to Archive Room'}</span>
            </button>

            {/* In OFFLINE mode only: Delete contact only if balance is settled (0.00) */}
            {!isOnline && onDeleteContact && (
              <button
                type="button"
                onClick={() => {
                  if (Math.abs(contact.netBalanceUSD || 0) > 0.01) {
                    setDeleteError(
                      isArabic
                        ? `⚠️ لا يمكن حذف جهة اتصال لها أو عليها رصيد قائم (${contact.netBalanceUSD > 0 ? `مدين لك: ${contact.netBalanceUSD}` : `أنت مدين له: ${Math.abs(contact.netBalanceUSD)}`} USD). يجب تصفية وسداد الرصيد بالكامل ليصبح 0.00 أولاً.`
                        : `⚠️ Cannot delete contact with active debt balance (${contact.netBalanceUSD} USD). Balance must be fully settled (0.00) first.`
                    );
                    return;
                  }
                  onDeleteContact(contact.id);
                  onClose();
                }}
                className="w-full py-2 px-3 rounded-xl border border-rose-200 dark:border-rose-900/40 bg-rose-50/50 hover:bg-rose-50 text-rose-600 dark:bg-rose-950/20 dark:hover:bg-rose-950/30 dark:text-rose-400 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isArabic ? 'حذف جهة الاتصال نهائياً (أوفلاين)' : 'Permanently Delete Contact (Offline)'}</span>
              </button>
            )}

            <p className="text-[10px] text-slate-500 dark:text-zinc-500 text-center mt-1">
              {isOnline
                ? (isArabic
                    ? '🔒 في وضع الأونلاين: الحذف النهائي معطل تماماً ولا يوجد خيار للحذف. تُتاح أرشفة السجل فقط بعد تصفية كافة الديون (الرصيد 0.00) لحماية الحقوق المشتركة.'
                    : '🔒 In Online mode: Deletion is permanently disabled with no delete option. Archiving is allowed only when balance is 0.00.')
                : (isArabic
                    ? '📁 في وضع الأوفلاين: لديك حرية تامة بين الأرشفة لحفظ السجل أو الحذف المباشر.'
                    : '📁 In Offline mode: You have full freedom to archive or delete directly.')}
            </p>

            {deleteError && (
              <p className="mt-2 text-xs text-rose-500 font-semibold text-center leading-relaxed animate-in fade-in">
                {deleteError}
              </p>
            )}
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
              type="submit"
              className="py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs border border-slate-900 dark:border-zinc-200 transition-all flex items-center justify-center gap-1.5 shadow-xs"
            >
              <Check className="w-4 h-4 stroke-[2.2]" />
              <span>{t.saveContactChanges}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
