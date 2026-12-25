import React, { useState, useEffect } from 'react';
import { X, User, Phone, FileText, Check, Palette, Loader2 } from 'lucide-react';
import { Contact } from '../types';
import { Language, TRANSLATIONS } from '../utils/translations';
import { isFriendContact, isSelfAccountName, cleanUsername } from '../utils/debtMatching';
import { storageService } from '../services/storageService';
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

interface EditContactModalProps {
  isOpen: boolean;
  contact: Contact | null;
  onClose: () => void;
  onSaveContact: (updatedContact: Contact) => void;
  lang: Language;
  activeSyncMode?: 'ONLINE';
  existingContactNames?: string[];
  currentAccountName?: string;
  currentUsername?: string;
  currentUserEmail?: string;
  currentUserId?: string;
}

export const EditContactModal: React.FC<EditContactModalProps> = ({
  isOpen,
  contact,
  onClose,
  onSaveContact,
  lang,
  activeSyncMode = 'ONLINE',
  existingContactNames = [],
  currentAccountName,
  currentUsername,
  currentUserEmail,
  currentUserId,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [name, setName] = useState(contact?.name || '');
  const [phone, setPhone] = useState(contact?.phone || '');
  const [notes, setNotes] = useState(contact?.notes || '');
  const [selectedColor, setSelectedColor] = useState(contact?.avatarColor || DEFAULT_AVATAR_COLOR);
  const [avatarImage, setAvatarImage] = useState<string | undefined>(contact?.avatarImage);
  const [isCompressingPhoto, setIsCompressingPhoto] = useState(false);
  const photoCompressSeqRef = React.useRef(0);
  const [error, setError] = useState<string | null>(null);
  const isOnline = activeSyncMode === 'ONLINE';

  useEffect(() => {
    photoCompressSeqRef.current += 1;
    setIsCompressingPhoto(false);
    if (isOpen && contact) {
      setName(contact.name);
      setPhone(contact.phone || '');
      setNotes(contact.notes || '');
      setSelectedColor(contact.avatarColor || DEFAULT_AVATAR_COLOR);
      const prof = contact.username || contact.name ? storageService.getUserProfile(contact.username || contact.name) : null;
      setAvatarImage(
        contact.avatarImage !== undefined
          ? contact.avatarImage
          : (isFriendContact(contact) ? prof?.avatarImage : '')
      );
      setError(null);
    }
  }, [isOpen, contact?.id]);

  if (!isOpen || !contact) return null;

  const isOnlineContact = Boolean(
    isOnline && contact && isFriendContact(contact)
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError(isArabic ? 'يرجى إدخال اسم جهة الاتصال' : 'Please enter contact name');
      return;
    }

    if (!isOnlineContact && isSelfAccountName(cleanName, {
      name: currentAccountName,
      username: currentUsername,
      email: currentUserEmail,
      id: currentUserId,
    })) {
      setError(
        isArabic
          ? 'لا يمكنك تسمية جهة اتصال بنفس اسم المستخدم الخاص بك'
          : 'You cannot name a contact with your own username'
      );
      return;
    }

    if (!isOnlineContact && existingContactNames && existingContactNames.some(
      (n) => cleanUsername(n) === cleanUsername(cleanName) && cleanUsername(n) !== cleanUsername(contact.name)
    )) {
      setError(
        isArabic
          ? `جهة الاتصال "${cleanName}" موجودة بالفعل مسبقاً`
          : `Contact "${cleanName}" already exists`
      );
      return;
    }

    const updated: Contact = {
      ...contact,
      name: isOnlineContact ? contact.name : cleanName,
      phone: phone.trim(),
      notes: notes.trim(),
      avatarColor: selectedColor,
      avatarImage: avatarImage || '',
      customColorSet: true,
    };

    onSaveContact(updated);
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
              ) : (
                name.trim() ? name.trim().charAt(0).toUpperCase() : '?'
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {t.editContact}
              </h3>
              {avatarImage && !isOnlineContact && (
                <button
                  type="button"
                  onClick={() => setAvatarImage('')}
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
                  🔒 {isArabic ? 'مقفل بالسيرفر' : 'Locked on Server'}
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
                  : '🔒 Official username is locked and tied to encrypted server identity to prevent debt transfer or financial mix-up.'}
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
              {!isOnlineContact && (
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
              )}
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
                      setAvatarImage('');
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

          {error && (
            <p className="text-xs text-rose-500 font-semibold text-center leading-relaxed animate-in fade-in">
              {error}
            </p>
          )}

          {/* Buttons */}
          <div className="grid grid-cols-2 gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 font-semibold text-xs border border-slate-200 dark:border-zinc-700/60 transition-colors"
            >
              {t.close}
            </button>
            <button
              type="submit"
              disabled={isCompressingPhoto}
              className="py-2.5 px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold text-xs border border-slate-900 dark:border-zinc-200 transition-all flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-60 disabled:cursor-not-allowed"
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
