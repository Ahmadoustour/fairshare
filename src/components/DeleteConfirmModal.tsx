import React from 'react';
import { AlertTriangle, Trash2, Loader2 } from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';

interface DeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => Promise<{ ok: boolean; error?: string } | boolean | void> | { ok: boolean; error?: string } | boolean | void;
  lang: Language;
  itemTitle?: string;
  customTitle?: string;
  customMessage?: string;
  confirmBtnText?: string;
  isBlocked?: boolean;
  blockedReason?: string;
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  lang,
  itemTitle,
  customTitle,
  customMessage,
  confirmBtnText,
  isBlocked = false,
  blockedReason,
}) => {
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (isOpen) {
      setIsSubmitting(false);
      setErrorMessage(null);
    }
  }, [isOpen]);

  React.useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSubmitting, onClose]);

  if (!isOpen) return null;
  const t = TRANSLATIONS[lang];
  const isArabic = lang === 'ar';

  const handleSafeClose = () => {
    if (isSubmitting) return;
    onClose();
  };

  const handleConfirmClick = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const res = await onConfirm();
      if (res === false) {
        setErrorMessage(isArabic ? 'تعذر إتمام الحذف، يرجى المحاولة مجدداً' : 'Failed to delete, please try again');
        return;
      }
      if (res && typeof res === 'object' && res.ok === false) {
        setErrorMessage(res.error || (isArabic ? 'تعذر إتمام الحذف، يرجى المحاولة مجدداً' : 'Failed to delete, please try again'));
        return;
      }
      onClose();
    } catch (err: any) {
      setErrorMessage(err?.message || (isArabic ? 'حدث خطأ أثناء الاتصال بالسيرفر' : 'Failed to reach server'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="w-full max-w-sm bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4"
        role="dialog"
        aria-modal="true"
      >
        <div className={`w-10 h-10 rounded-xl ${isBlocked ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400' : 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/20 text-rose-600 dark:text-rose-400'} border flex items-center justify-center mx-auto`}>
          <AlertTriangle className="w-5 h-5 stroke-[2.2]" />
        </div>

        <div className="text-center space-y-1.5">
          <h3 className="text-base font-bold text-slate-900 dark:text-zinc-100">
            {customTitle || t.deleteConfirmTitle}
          </h3>
          <p className="text-xs text-slate-600 dark:text-zinc-400 leading-relaxed">
            {customMessage || t.deleteConfirmMessage}
          </p>
          {itemTitle && (
            <p className="text-xs font-mono font-semibold text-rose-700 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/20 border border-rose-200 dark:border-rose-900/30 py-1.5 px-3 rounded-lg mt-2 truncate">
              "{itemTitle}"
            </p>
          )}

          {isBlocked && blockedReason && (
            <div className="mt-3 p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-xs text-start leading-relaxed font-medium">
              {blockedReason}
            </div>
          )}

          {errorMessage && (
            <div className="mt-3 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs text-start leading-relaxed font-semibold flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-500 flex-shrink-0 mt-0.5" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleSafeClose}
            className={`py-2.5 px-4 rounded-xl font-semibold text-xs transition-colors border ${
              isBlocked
                ? 'col-span-2 bg-slate-900 hover:bg-slate-800 dark:bg-zinc-100 dark:hover:bg-zinc-200 text-white dark:text-zinc-900'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
            } disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {isBlocked ? (isArabic ? 'فهمت ذلك (إغلاق)' : 'Understood (Close)') : t.close}
          </button>
          {!isBlocked && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={handleConfirmClick}
              className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>{isSubmitting ? (isArabic ? 'جاري الحذف...' : 'Deleting...') : (confirmBtnText || t.confirmDelete)}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
