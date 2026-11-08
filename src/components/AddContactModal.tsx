import React, { useState } from 'react';
import { X, User, Phone, FileText, Check, Palette, Plus } from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';
import { AppSyncMode } from '../types';
import { isSelfAccountName, cleanUsername } from '../utils/debtMatching';

interface AddContactModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAddContact: (contact: {
    name: string;
    phone?: string;
    notes?: string;
    avatarColor?: string;
    avatarImage?: string;
  }) => void;
  lang: Language;
  existingContactNames?: string[];
  initialName?: string;
  mode?: AppSyncMode;
  currentAccountName?: string;
  currentUsername?: string;
  currentUserEmail?: string;
  currentUserId?: string;
}

const AVATAR_COLORS = [
  { name: 'Emerald', bg: 'bg-emerald-600', ring: 'ring-emerald-500' },
  { name: 'Violet', bg: 'bg-violet-600', ring: 'ring-violet-500' },
  { name: 'Amber', bg: 'bg-amber-600', ring: 'ring-amber-500' },
  { name: 'Rose', bg: 'bg-rose-600', ring: 'ring-rose-500' },
  { name: 'Blue', bg: 'bg-blue-600', ring: 'ring-blue-500' },
  { name: 'Teal', bg: 'bg-teal-600', ring: 'ring-teal-500' },
  { name: 'Orange', bg: 'bg-orange-600', ring: 'ring-orange-500' },
  { name: 'Indigo', bg: 'bg-indigo-600', ring: 'ring-indigo-500' },
];

export const AddContactModal: React.FC<AddContactModalProps> = ({
  isOpen,
  onClose,
  onAddContact,
  lang,
  existingContactNames = [],
  initialName = '',
  mode = 'OFFLINE',
  currentAccountName,
  currentUsername,
  currentUserEmail,
  currentUserId,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedColor, setSelectedColor] = useState('bg-emerald-600');
  const [avatarImage, setAvatarImage] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setName(initialName || '');
      setPhone('');
      setNotes('');
      setAvatarImage(undefined);
      setSelectedColor('bg-emerald-600');
      setError(null);
    }
  }, [isOpen, initialName]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError(isArabic ? 'يرجى إدخال اسم جهة الاتصال' : 'Please enter contact name');
      return;
    }

    if (
      isSelfAccountName(cleanName, {
        name: currentAccountName,
        username: currentUsername,
        email: currentUserEmail,
        id: currentUserId,
      })
    ) {
      setError(
        isArabic
          ? 'لا يمكنك إضافة جهة اتصال بنفس اسم المستخدم الخاص بك'
          : 'You cannot add a contact with your own username'
      );
      return;
    }

    const isDuplicate = existingContactNames.some(
      (n) => cleanUsername(n) === cleanUsername(cleanName)
    );
    if (isDuplicate) {
      setError(
        isArabic
          ? `جهة الاتصال "${cleanName}" موجودة بالفعل مسبقاً`
          : `Contact "${cleanName}" already exists`
      );
      return;
    }

    onAddContact({
      name: cleanName,
      phone: phone.trim() || undefined,
      notes: notes.trim() || undefined,
      avatarColor: selectedColor,
      avatarImage: avatarImage,
    });

    setName('');
    setPhone('');
    setNotes('');
    setAvatarImage(undefined);
    setSelectedColor('bg-emerald-600');
    setError(null);
    onClose();
  };

  const handleClose = () => {
    setName('');
    setPhone('');
    setNotes('');
    setAvatarImage(undefined);
    setError(null);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between pb-2 border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-sm shadow-xs overflow-hidden ${selectedColor}`}>
              {avatarImage ? (
                <img src={avatarImage} alt={name} className="w-full h-full object-cover rounded-xl" />
              ) : name.trim() ? (
                name.trim().charAt(0).toUpperCase()
              ) : (
                <Plus className="w-5 h-5 stroke-[2.5]" />
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {isArabic
                  ? (mode === 'ONLINE' ? 'جهة اتصال محلية (وضع الأونلاين)' : 'جهة اتصال محلية (وضع الأوفلاين)')
                  : (mode === 'ONLINE' ? 'Local Contact (Online Mode)' : 'Local Contact (Offline Mode)')}
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            className="p-1.5 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {/* Name */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-zinc-300 mb-1">
              {t.contactName} <span className="text-rose-500">*</span>
            </label>
            <div className="relative flex items-center">
              <User className={`absolute ${isArabic ? 'right-3' : 'left-3'} w-4 h-4 text-slate-400 dark:text-zinc-400`} />
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setError(null);
                }}
                placeholder={isArabic ? 'مثال: أحمد، محمد، زميل العمل...' : 'e.g. John, Alex, Colleague...'}
                className={`w-full ${isArabic ? 'pr-9 pl-3' : 'pl-9 pr-3'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 font-medium`}
                required
                autoFocus
              />
            </div>
          </div>

          {/* Phone */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-zinc-300 mb-1">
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
              <label className="text-xs font-semibold text-slate-600 dark:text-zinc-300 flex items-center gap-1.5">
                <Palette className="w-3.5 h-3.5 text-slate-400 dark:text-zinc-400" />
                <span>{t.chooseColor}</span>
              </label>
              <div className="flex items-center gap-2">
                {avatarImage && (
                  <button
                    type="button"
                    onClick={() => setAvatarImage(undefined)}
                    className="text-[10px] text-rose-500 hover:text-rose-600 font-semibold cursor-pointer"
                  >
                    {isArabic ? 'إزالة الصورة' : 'Remove Photo'}
                  </button>
                )}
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
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              {AVATAR_COLORS.map((col) => (
                <button
                  key={col.name}
                  type="button"
                  onClick={() => setSelectedColor(col.bg)}
                  className={`w-7 h-7 rounded-xl ${col.bg} transition-all flex items-center justify-center flex-shrink-0 cursor-pointer ${
                    !avatarImage && selectedColor === col.bg
                      ? 'ring-2 ring-slate-900 dark:ring-white scale-110 shadow-sm'
                      : 'opacity-70 hover:opacity-100'
                  }`}
                >
                  {!avatarImage && selectedColor === col.bg && <Check className="w-3.5 h-3.5 text-white stroke-[3]" />}
                </button>
              ))}
            </div>
          </div>

          {/* Notes */}
          <div>
            <label className="block text-xs font-semibold text-slate-600 dark:text-zinc-300 mb-1">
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

          {error && (
            <p className="text-xs text-rose-500 font-semibold text-center leading-relaxed animate-in fade-in">
              {error}
            </p>
          )}

          {/* Buttons */}
          <div className="grid grid-cols-2 gap-2.5 pt-2">
            <button
              type="button"
              onClick={handleClose}
              className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-750 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors cursor-pointer"
            >
              {t.cancel}
            </button>
            <button
              type="submit"
              className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs border border-emerald-600 transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95"
            >
              <Plus className="w-4 h-4 stroke-[2.5]" />
              <span>{isArabic ? 'إضافة جهة الاتصال' : 'Add Contact'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
