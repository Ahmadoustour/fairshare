import React, { useState } from 'react';
import { X, User, Phone, FileText, Check, Palette, Plus, Loader2 } from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';
import { isSelfAccountName, cleanUsername } from '../utils/debtMatching';
import {
  UNIFIED_AVATAR_COLORS,
  DEFAULT_AVATAR_COLOR,
  getAvatarBgClass,
  isAvatarColorSelected,
} from '../utils/avatarColors';
import {
  compressImageFileToBase64,
  isAllowedImageUploadFile,
  MAX_AVATAR_FILE_BYTES,
} from '../utils/imageUtils';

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
  currentAccountName?: string;
  currentUsername?: string;
  currentUserEmail?: string;
  currentUserId?: string;
}

export const AddContactModal: React.FC<AddContactModalProps> = ({
  isOpen,
  onClose,
  onAddContact,
  lang,
  existingContactNames = [],
  initialName = '',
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
  const [selectedColor, setSelectedColor] = useState(DEFAULT_AVATAR_COLOR);
  const [avatarImage, setAvatarImage] = useState<string | undefined>(undefined);
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);
  const photoCompressSeqRef = React.useRef(0);
  const [error, setError] = useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      photoCompressSeqRef.current += 1;
      setIsCompressingPhoto(false);
      setName(initialName || '');
      setPhone('');
      setNotes('');
      setAvatarImage(undefined);
      setSelectedColor(DEFAULT_AVATAR_COLOR);
      setError(null);
    } else {
      photoCompressSeqRef.current += 1;
      setIsCompressingPhoto(false);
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
    setSelectedColor(DEFAULT_AVATAR_COLOR);
    setError(null);
    onClose();
  };

  const handleClose = () => {
    photoCompressSeqRef.current += 1;
    setIsCompressingPhoto(false);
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
            <div className={`w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-sm shadow-xs overflow-hidden ${getAvatarBgClass(selectedColor)}`}>
              {avatarImage ? (
                <img src={avatarImage} alt={name} decoding="async" className="w-full h-full object-cover rounded-xl" />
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
                {isArabic ? 'جهة اتصال شخصية ومباشرة في حسابك' : 'Personal direct contact in your account'}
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
                <label className={`text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 ${isCompressingPhoto ? 'opacity-60 pointer-events-none' : 'hover:underline cursor-pointer'}`}>
                  {isCompressingPhoto && <Loader2 className="w-3 h-3 animate-spin" />}
                  <span>
                    {isCompressingPhoto
                      ? (isArabic ? 'جارٍ المعالجة...' : 'Processing...')
                      : avatarImage
                      ? (isArabic ? 'تغيير الصورة' : 'Change Photo')
                      : (isArabic ? 'إضافة صورة' : 'Add Photo')}
                  </span>
                  <input
                    type="file"
                    accept="image/*"
                    disabled={isCompressingPhoto}
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (!isAllowedImageUploadFile(file)) {
                        setError(isArabic ? 'يرجى اختيار ملف صورة صالح (JPEG, PNG, WebP, AVIF)' : 'Please select a valid image file (JPEG, PNG, WebP, AVIF)');
                        e.target.value = '';
                        return;
                      }
                      if (file.size > MAX_AVATAR_FILE_BYTES) {
                        setError(isArabic ? 'حجم الصورة كبير جداً (الحد الأقصى 10 ميجابايت)' : 'Image too large (max 10MB)');
                        e.target.value = '';
                        return;
                      }
                      setError(null);
                      const seq = ++photoCompressSeqRef.current;
                      setIsCompressingPhoto(true);
                      compressImageFileToBase64(file, 200, 0.8)
                        .then((compressed) => {
                          if (photoCompressSeqRef.current === seq) {
                            setAvatarImage(compressed);
                          }
                        })
                        .catch((err: unknown) => {
                          if (photoCompressSeqRef.current !== seq) return;
                          const msg = String((err as Error)?.message || '');
                          if (msg === 'FILE_READ_ERROR') {
                            setError(isArabic ? 'تعذر تحميل الصورة' : 'Could not load image');
                          } else {
                            setError(isArabic ? 'تعذر قراءة ملف الصورة' : 'Could not read image file');
                          }
                        })
                        .finally(() => {
                          if (photoCompressSeqRef.current === seq) {
                            setIsCompressingPhoto(false);
                          }
                        });
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap p-0.5">
              {UNIFIED_AVATAR_COLORS.map((col) => {
                const isSelected = !avatarImage && isAvatarColorSelected(selectedColor, col);
                return (
                  <button
                    key={col.id}
                    type="button"
                    title={isArabic ? col.labelAr : col.labelEn}
                    aria-label={isArabic ? col.labelAr : col.labelEn}
                    onClick={() => {
                      setSelectedColor(col.bg);
                      setAvatarImage(undefined);
                    }}
                    className={`w-7 h-7 rounded-xl bg-gradient-to-br ${col.bg} transition-all flex items-center justify-center flex-shrink-0 cursor-pointer ${
                      isSelected
                        ? 'ring-2 ring-slate-900 dark:ring-white scale-110 shadow-sm'
                        : 'opacity-75 hover:opacity-100'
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
              className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors cursor-pointer"
            >
              {t.close}
            </button>
            <button
              type="submit"
              disabled={isCompressingPhoto}
              className="py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs border border-emerald-600 transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed"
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
