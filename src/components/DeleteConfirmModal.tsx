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
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-sm bg-[#12151D] border border-zinc-800 rounded-2xl shadow-2xl p-6 space-y-4">
        <div className="w-10 h-10 rounded-xl bg-zinc-850 border border-zinc-750 flex items-center justify-center text-rose-400 mx-auto">
          <AlertTriangle className="w-5 h-5 stroke-[2.2]" />
        </div>

        <div className="text-center space-y-1.5">
          <h3 className="text-base font-bold text-zinc-100">{t.deleteConfirmTitle}</h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            {t.deleteConfirmMessage}
          </p>
          {itemTitle && (
            <p className="text-xs font-mono font-semibold text-rose-300 bg-rose-950/20 border border-rose-900/30 py-1.5 px-3 rounded-lg mt-2 truncate">
              "{itemTitle}"
            </p>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2.5 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="py-2.5 px-4 rounded-xl bg-zinc-800 hover:bg-zinc-750 text-zinc-300 font-semibold text-xs transition-colors border border-zinc-700/60"
          >
            {t.cancel}
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            className="py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs shadow-md transition-all flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{t.confirmDelete}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
