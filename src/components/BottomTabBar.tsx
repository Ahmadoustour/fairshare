import React from 'react';
import {
  Receipt,
  Users2,
  Plus,
  ShieldCheck,
  Archive,
} from 'lucide-react';
import { Language, TRANSLATIONS } from '../utils/translations';

export type MainTab = 'CONTACTS' | 'FEED' | 'ACCOUNT_SECURITY';

interface BottomTabBarProps {
  activeTab: MainTab;
  onTabChange: (tab: MainTab) => void;
  onOpenQuickInput: () => void;
  onOpenArchive: () => void;
  archivedCount?: number;
  isArchiveOpen?: boolean;
  lang: Language;
  pendingCount?: number;
}

export const BottomTabBar: React.FC<BottomTabBarProps> = ({
  activeTab,
  onTabChange,
  onOpenQuickInput,
  onOpenArchive,
  archivedCount = 0,
  isArchiveOpen = false,
  lang,
  pendingCount = 0,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  return (
    <div className="fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0E1117]/95 backdrop-blur-xl border-t border-slate-200/90 dark:border-zinc-800/80 px-2 sm:px-4 py-2 sm:py-2.5 transition-colors duration-200">
      <div className="max-w-md mx-auto flex items-center justify-between relative px-1 sm:px-2">
        {/* Tab 1: Contacts & Balances (Default Screen) */}
        <button
          type="button"
          onClick={() => onTabChange('CONTACTS')}
          className={`flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'CONTACTS' && !isArchiveOpen
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <Users2
            className={`w-5 h-5 ${
              activeTab === 'CONTACTS' && !isArchiveOpen
                ? 'text-emerald-600 dark:text-emerald-400 stroke-[2.4]'
                : 'text-slate-400 dark:text-zinc-500'
            }`}
          />
          <span className="text-[10px] sm:text-[11px] tracking-tight whitespace-nowrap">{t.contactsAndNet}</span>
        </button>

        {/* Tab 2: Activity Feed / Records */}
        <button
          type="button"
          onClick={() => onTabChange('FEED')}
          className={`relative flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'FEED' && !isArchiveOpen
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <div className="relative">
            <Receipt
              className={`w-5 h-5 ${
                activeTab === 'FEED' && !isArchiveOpen
                  ? 'text-emerald-600 dark:text-emerald-400 stroke-[2.4]'
                  : 'text-slate-400 dark:text-zinc-500'
              }`}
            />
            {pendingCount > 0 && (
              <span className="absolute -top-1.5 -right-2 px-1.5 py-0.2 min-w-4.5 h-4.5 rounded-full bg-amber-500 text-[10px] font-bold text-slate-950 flex items-center justify-center border-2 border-white dark:border-[#0E1117] animate-pulse">
                {pendingCount}
              </span>
            )}
          </div>
          <span className="text-[10px] sm:text-[11px] tracking-tight whitespace-nowrap">{t.activityLog}</span>
        </button>

        {/* Archive Button: Situated between Transactions Log (FEED) and Quick Input Plus Button */}
        <button
          type="button"
          onClick={onOpenArchive}
          className={`relative flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            isArchiveOpen
              ? 'text-amber-600 dark:text-amber-400 font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
          title={isArabic ? 'غرفة الأرشيف' : 'Archive Room'}
        >
          <div className="relative">
            <Archive
              className={`w-5 h-5 ${
                isArchiveOpen
                  ? 'text-amber-600 dark:text-amber-400 stroke-[2.4]'
                  : 'text-slate-400 dark:text-zinc-500'
              }`}
            />
            {archivedCount > 0 && (
              <span className="absolute -top-1.5 -right-2 px-1.5 py-0.2 min-w-4 h-4 rounded-full bg-amber-500 text-[9px] font-bold text-slate-950 flex items-center justify-center border-2 border-white dark:border-[#0E1117]">
                {archivedCount}
              </span>
            )}
          </div>
          <span className="text-[10px] sm:text-[11px] tracking-tight whitespace-nowrap">
            {isArabic ? 'الأرشيف' : 'Archive'}
          </span>
        </button>

        {/* Floating Plus Quick Input Button */}
        <div className="relative -top-3.5 sm:-top-4">
          <button
            type="button"
            onClick={onOpenQuickInput}
            title={t.quickInput}
            className="w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center justify-center shadow-lg shadow-emerald-500/30 dark:shadow-xl dark:shadow-black/50 hover:scale-105 active:scale-95 transition-all cursor-pointer group"
          >
            <Plus className="w-5 h-5 sm:w-6 sm:h-6 stroke-[3] transition-transform group-hover:rotate-90 duration-200" />
          </button>
          <span className="absolute -bottom-4 left-1/2 -translate-x-1/2 text-[9px] font-bold text-slate-600 dark:text-zinc-400 tracking-tight whitespace-nowrap">
            {t.quickInput}
          </span>
        </div>

        {/* Tab 4: Account & Security */}
        <button
          type="button"
          onClick={() => onTabChange('ACCOUNT_SECURITY')}
          className={`flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'ACCOUNT_SECURITY' && !isArchiveOpen
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <ShieldCheck
            className={`w-5 h-5 ${
              activeTab === 'ACCOUNT_SECURITY' && !isArchiveOpen
                ? 'text-emerald-600 dark:text-emerald-400 stroke-[2.4]'
                : 'text-slate-400 dark:text-zinc-500'
            }`}
          />
          <span className="text-[10px] sm:text-[11px] tracking-tight whitespace-nowrap">
            {isArabic ? 'الحساب والأمان' : 'Account & Security'}
          </span>
        </button>
      </div>
    </div>
  );
};


