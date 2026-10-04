import React from 'react';
import {
  Receipt,
  Users2,
  Plus,
} from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';

export type MainTab = 'FEED' | 'CONTACTS';

interface BottomTabBarProps {
  activeTab: MainTab;
  onTabChange: (tab: MainTab) => void;
  onOpenQuickInput: () => void;
  lang: Language;
}

export const BottomTabBar: React.FC<BottomTabBarProps> = ({
  activeTab,
  onTabChange,
  onOpenQuickInput,
  lang,
}) => {
  const t = TRANSLATIONS[lang];

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 bg-slate-950/95 backdrop-blur-md border-t border-slate-800/80 px-6 py-2 sm:py-3">
      <div className="max-w-md mx-auto flex items-center justify-around relative">
        {/* Feed & Groups Tab (Unified) */}
        <button
          onClick={() => onTabChange('FEED')}
          className={`flex flex-col items-center gap-1 py-1 px-4 rounded-2xl transition-all ${
            activeTab === 'FEED'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200 font-medium'
          }`}
        >
          <Receipt className="w-5 h-5" />
          <span className="text-xs tracking-tight">{t.activityLog}</span>
        </button>

        {/* Center Floating Plus Quick Input Button */}
        <div className="relative -top-5">
          <button
            onClick={onOpenQuickInput}
            title={t.quickInput}
            className="w-14 h-14 rounded-full bg-gradient-to-tr from-emerald-500 via-emerald-400 to-teal-400 text-slate-950 flex items-center justify-center shadow-lg shadow-emerald-500/35 hover:scale-105 active:scale-95 transition-all group"
          >
            <Plus className="w-7 h-7 stroke-[3] transition-transform group-hover:rotate-90 duration-300" />
          </button>
          <span className="absolute -bottom-4 left-1/2 -translate-x-1/2 text-[10px] font-bold text-emerald-400 tracking-wide uppercase whitespace-nowrap">
            {t.quickInput}
          </span>
        </div>

        {/* Contacts & Balances Tab (Inline Details) */}
        <button
          onClick={() => onTabChange('CONTACTS')}
          className={`flex flex-col items-center gap-1 py-1 px-4 rounded-2xl transition-all ${
            activeTab === 'CONTACTS'
              ? 'text-emerald-400 font-bold'
              : 'text-slate-400 hover:text-slate-200 font-medium'
          }`}
        >
          <Users2 className="w-5 h-5" />
          <span className="text-xs tracking-tight">{t.contactsAndNet}</span>
        </button>
      </div>
    </div>
  );
};
