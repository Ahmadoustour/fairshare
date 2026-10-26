import React, { useState } from 'react';
import { X, User, Check } from 'lucide-react';
import { Contact, AppSyncMode } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';

interface NewContactModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddContact: (contact: Contact) => void;
  lang: Language;
  contacts?: Contact[];
  activeSyncMode?: AppSyncMode;
}

const AVATAR_COLORS = [
  'bg-emerald-500',
  'bg-violet-500',
  'bg-amber-500',
  'bg-rose-500',
  'bg-cyan-500',
  'bg-indigo-500',
  'bg-pink-500',
  'bg-teal-500',
];

export const NewContactModal: React.FC<NewContactModalProps> = ({
  isOpen,
  onClose,
  onAddContact,
  lang,
  contacts = [],
  activeSyncMode = 'OFFLINE',
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedColor, setSelectedColor] = useState(AVATAR_COLORS[0]);
  const [duplicateError, setDuplicateError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setDuplicateError(null);
    const trimmedName = name.trim();
    if (!trimmedName) return;

    // Proactive Case 5: Duplicate Contact Protection
    if (activeSyncMode === 'OFFLINE') {
      const isDuplicate = contacts.some(
        (c) => c.name.trim().toLowerCase() === trimmedName.toLowerCase()
      );
      if (isDuplicate) {
        setDuplicateError(
          isArabic
            ? 'يمنع تكرار نفس اسم جهة الاتصال في وضع الأوفلاين منعاً للخلط بين شخصين بنفس الاسم. يرجى اختيار اسم مميز.'
            : 'Duplicate contact names are rejected in Offline mode to prevent confusing two people with the same name.'
        );
        return;
      }
    } else {
      // Online mode: strict reliance on unique Username
      const cleanUser = trimmedName.replace(/^@+/, '').toLowerCase();
      const isDuplicateUser = contacts.some((c) => {
        const existingUser = c.name.replace(/^@+/, '').trim().toLowerCase();
        return existingUser === cleanUser;
      });
      if (isDuplicateUser) {
        setDuplicateError(
          isArabic
            ? `اسم المستخدم @${cleanUser} موجود بالفعل في قائمة جهات اتصالك.`
            : `Username @${cleanUser} already exists in your contacts list.`
        );
        return;
      }
    }

    const newContact: Contact = {
      id: `c-${Date.now()}`,
      name: trimmedName,
      phone: phone.trim() || undefined,
      notes: notes.trim() || undefined,
      avatarColor: selectedColor,
      createdAt: new Date().toISOString(),
      netBalanceUSD: 0,
      totalGivenUSD: 0,
      totalPaidUSD: 0,
    };

    onAddContact(newContact);
    setName('');
    setPhone('');
    setNotes('');
    setDuplicateError(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-200">
      <div className="w-full max-w-md bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-50 dark:bg-zinc-850 border border-emerald-200 dark:border-zinc-750 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shadow-xs">
              <User className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">{t.newContact}</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-full hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5">
              {isArabic ? 'الاسم' : 'Name'}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (duplicateError) setDuplicateError(null);
              }}
              placeholder={isArabic ? 'مثال: طارق، مي، سامر...' : 'e.g. Tariq, Maya, Samer...'}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-sm focus:outline-none focus:border-emerald-500 placeholder-slate-400 dark:placeholder-zinc-500 font-medium"
              required
              autoFocus
            />
            {duplicateError && (
              <p className="mt-1.5 text-xs text-rose-500 dark:text-rose-400 font-semibold leading-relaxed animate-in fade-in">
                ⚠️ {duplicateError}
              </p>
            )}
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5">
              {isArabic ? 'رقم الهاتف (للواتساب)' : 'Phone Number (For WhatsApp)'}
            </label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+966 50 123 4567"
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-sm focus:outline-none focus:border-emerald-500 placeholder-slate-400 dark:placeholder-zinc-500 font-medium text-left"
              dir="ltr"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5">
              {isArabic ? 'لون الصورة الرمزية' : 'Avatar Color'}
            </label>
            <div className="flex items-center gap-2">
              {AVATAR_COLORS.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setSelectedColor(color)}
                  className={`w-7 h-7 rounded-lg ${color} transition-transform ${
                    selectedColor === color ? 'ring-2 ring-slate-900 dark:ring-white scale-110 shadow-sm' : 'opacity-70 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5">
              {isArabic ? 'ملاحظة' : 'Note'}
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={isArabic ? 'مثال: زميل سكن، شريك سفر...' : 'e.g. Roommate, travel partner...'}
              className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-sm focus:outline-none focus:border-emerald-500 placeholder-slate-400 dark:placeholder-zinc-500 font-medium"
            />
          </div>

          <div className="pt-2">
            <button
              type="submit"
              className="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold rounded-xl flex items-center justify-center gap-2 border border-slate-900 dark:border-zinc-200 shadow-md active:scale-[0.99] transition-all"
            >
              <Check className="w-4 h-4 stroke-[2.5]" />
              <span>{isArabic ? 'حفظ جهة الاتصال' : 'Save Contact'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
