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
    <div className="fixed bottom-0 left-0 right-0 z-40 bg-[#0E1117]/90 backdrop-blur-xl border-t border-zinc-800/80 px-6 py-2.5 sm:py-3">
      <div className="max-w-md mx-auto flex items-center justify-around relative">
        {/* Feed & Groups Tab (Unified) */}
        <button
          onClick={() => onTabChange('FEED')}
          className={`flex flex-col items-center gap-1 py-1 px-4 rounded-xl transition-all ${
            activeTab === 'FEED'
              ? 'text-white font-semibold'
              : 'text-zinc-500 hover:text-zinc-300 font-medium'
          }`}
        >
          <Receipt className={`w-5 h-5 ${activeTab === 'FEED' ? 'text-emerald-400' : 'text-zinc-500'}`} />
          <span className="text-xs tracking-tight">{t.activityLog}</span>
        </button>

        {/* Center Floating Plus Quick Input Button */}
        <div className="relative -top-5">
          <button
            onClick={onOpenQuickInput}
            title={t.quickInput}
            className="w-13 h-13 rounded-full bg-emerald-500 hover:bg-emerald-400 text-zinc-950 flex items-center justify-center shadow-xl shadow-black/50 hover:scale-105 active:scale-95 transition-all group"
          >
            <Plus className="w-6 h-6 stroke-[3] transition-transform group-hover:rotate-90 duration-200" />
          </button>
          <span className="absolute -bottom-4 left-1/2 -translate-x-1/2 text-[10px] font-semibold text-zinc-400 tracking-tight whitespace-nowrap">
            {t.quickInput}
          </span>
        </div>

        {/* Contacts & Balances Tab (Inline Details) */}
        <button
          onClick={() => onTabChange('CONTACTS')}
          className={`flex flex-col items-center gap-1 py-1 px-4 rounded-xl transition-all ${
            activeTab === 'CONTACTS'
              ? 'text-white font-semibold'
              : 'text-zinc-500 hover:text-zinc-300 font-medium'
          }`}
        >
          <Users2 className={`w-5 h-5 ${activeTab === 'CONTACTS' ? 'text-emerald-400' : 'text-zinc-500'}`} />
          <span className="text-xs tracking-tight">{t.contactsAndNet}</span>
        </button>
      </div>
    </div>
  );
};
