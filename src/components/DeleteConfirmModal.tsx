import React from 'react';
import { AlertTriangle, Trash2, X } from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';

interface DeleteConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  lang: Language;
  itemTitle?: string;
}

export const DeleteConfirmModal: React.FC<DeleteConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  lang,
  itemTitle,
}) => {
  if (!isOpen) return null;
  const t = TRANSLATIONS[lang];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl shadow-2xl p-6 space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center justify-center text-rose-400 mx-auto">
          <AlertTriangle className="w-6 h-6 stroke-[2.5]" />
        </div>

        <div className="text-center space-y-1.5">
          <h3 className="text-base font-bold text-white">{t.deleteConfirmTitle}</h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {t.deleteConfirmMessage}
          </p>
          {itemTitle && (
            <p className="text-xs font-semibold text-rose-300 bg-rose-950/30 border border-rose-900/40 py-1.5 px-3 rounded-xl mt-2 truncate">
              "{itemTitle}"
            </p>
          )}
        </div>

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
            className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-lg shadow-rose-600/25 transition-all flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t.confirmDelete}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
