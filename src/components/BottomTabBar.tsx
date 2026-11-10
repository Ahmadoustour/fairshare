import React from 'react';
import {
  Receipt,
  Users2,
  Plus,
  ShieldCheck,
  Archive,
  Scale,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Language, TRANSLATIONS, formatAccountName } from '../utils/translations';
import { getAvatarBgClass } from '../utils/avatarColors';

export type MainTab = 'CONTACTS' | 'FEED' | 'ARCHIVE' | 'ACCOUNT_SECURITY';

interface BottomTabBarProps {
  activeTab: MainTab;
  onTabChange: (tab: MainTab) => void;
  onOpenQuickInput: () => void;
  archivedCount?: number;
  lang: Language;
  pendingCount?: number;
}

export const BottomTabBar: React.FC<BottomTabBarProps> = ({
  activeTab,
  onTabChange,
  onOpenQuickInput,
  archivedCount = 0,
  lang,
  pendingCount = 0,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  return (
    <div className="fixed md:hidden bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0E1117]/95 backdrop-blur-xl border-t border-slate-200/90 dark:border-zinc-800/80 px-2 sm:px-4 py-2 sm:py-2.5 transition-colors duration-200">
      <div className="max-w-md mx-auto flex items-center justify-between relative px-1 sm:px-2">
        {/* Tab 1: Contacts & Balances (Default Screen) */}
        <button
          type="button"
          onClick={() => onTabChange('CONTACTS')}
          className={`flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'CONTACTS'
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <Users2
            className={`w-5 h-5 ${
              activeTab === 'CONTACTS'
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
            activeTab === 'FEED'
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <div className="relative">
            <Receipt
              className={`w-5 h-5 ${
                activeTab === 'FEED'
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

        {/* Floating Plus Quick Input Button (Between Transactions Log and Archive Room) */}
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

        {/* Tab 3: Archive Room Page */}
        <button
          type="button"
          onClick={() => onTabChange('ARCHIVE')}
          className={`relative flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'ARCHIVE'
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
          title={isArabic ? 'غرفة الأرشيف' : 'Archive Room'}
        >
          <div className="relative">
            <Archive
              className={`w-5 h-5 ${
                activeTab === 'ARCHIVE'
                  ? 'text-emerald-600 dark:text-emerald-400 stroke-[2.4]'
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

        {/* Tab 4: Account & Security */}
        <button
          type="button"
          onClick={() => onTabChange('ACCOUNT_SECURITY')}
          className={`flex flex-col items-center gap-1 py-1 px-1.5 sm:px-2.5 rounded-xl transition-all cursor-pointer ${
            activeTab === 'ACCOUNT_SECURITY'
              ? 'text-slate-950 dark:text-white font-bold'
              : 'text-slate-500 dark:text-zinc-500 hover:text-slate-800 dark:hover:text-zinc-300 font-medium'
          }`}
        >
          <ShieldCheck
            className={`w-5 h-5 ${
              activeTab === 'ACCOUNT_SECURITY'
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

/* ============================================================================
 * TABLET NAVIGATION BAR (md: 768px - 1023px)
 * Anchored seamlessly under Header top navbar across all screens.
 * Preserves the centered (+) Quick Input button between Feed & Archive.
 * ============================================================================ */
export const TabletNavBar: React.FC<BottomTabBarProps> = ({
  activeTab,
  onTabChange,
  onOpenQuickInput,
  archivedCount = 0,
  lang,
  pendingCount = 0,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  return (
    <nav
      aria-label={isArabic ? 'التنقل الرئيسي للتابلت' : 'Tablet navigation'}
      className="hidden md:flex lg:hidden items-center justify-between gap-1.5 bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 rounded-2xl p-1.5 shadow-xs overflow-x-auto no-scrollbar"
    >
      {/* Tab 1: Contacts & Balances */}
      <button
        type="button"
        onClick={() => onTabChange('CONTACTS')}
        className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
          activeTab === 'CONTACTS'
            ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shadow-xs'
            : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-200 border border-transparent'
        }`}
      >
        <Users2 className="w-4 h-4 flex-shrink-0" />
        <span>{t.contactsAndNet}</span>
      </button>

      {/* Tab 2: Activity Feed */}
      <button
        type="button"
        onClick={() => onTabChange('FEED')}
        className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
          activeTab === 'FEED'
            ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shadow-xs'
            : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-200 border border-transparent'
        }`}
      >
        <Receipt className="w-4 h-4 flex-shrink-0" />
        <span>{t.activityLog}</span>
        {pendingCount > 0 && (
          <span className="px-1.5 py-0.2 min-w-4.5 h-4.5 rounded-full bg-amber-500 text-[10px] font-bold text-slate-950 flex items-center justify-center font-mono">
            {pendingCount}
          </span>
        )}
      </button>

      {/* Center Action: Quick Input (+) between Feed & Archive */}
      <button
        type="button"
        onClick={onOpenQuickInput}
        className="flex items-center justify-center gap-1.5 py-2 px-3.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 font-bold text-xs shadow-sm shadow-emerald-500/25 transition-all cursor-pointer whitespace-nowrap flex-shrink-0"
      >
        <Plus className="w-4 h-4 stroke-[2.8]" />
        <span>{t.quickInput}</span>
      </button>

      {/* Tab 3: Archive Room */}
      <button
        type="button"
        onClick={() => onTabChange('ARCHIVE')}
        className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
          activeTab === 'ARCHIVE'
            ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shadow-xs'
            : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-200 border border-transparent'
        }`}
      >
        <Archive className="w-4 h-4 flex-shrink-0" />
        <span>{isArabic ? 'الأرشيف' : 'Archive'}</span>
        {archivedCount > 0 && (
          <span className="px-1.5 py-0.2 min-w-4.5 h-4.5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[10px] font-bold flex items-center justify-center font-mono">
            {archivedCount}
          </span>
        )}
      </button>

      {/* Tab 4: Account & Security */}
      <button
        type="button"
        onClick={() => onTabChange('ACCOUNT_SECURITY')}
        className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-xl text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${
          activeTab === 'ACCOUNT_SECURITY'
            ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 shadow-xs'
            : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-200 border border-transparent'
        }`}
      >
        <ShieldCheck className="w-4 h-4 flex-shrink-0" />
        <span>{isArabic ? 'الحساب والأمان' : 'Security'}</span>
      </button>
    </nav>
  );
};

/* ============================================================================
 * DESKTOP STICKY SIDEBAR (lg+: 1024px+)
 * Clean two-column financial workspace rail respecting RTL & LTR automatically.
 * ============================================================================ */
interface DesktopSidebarProps extends BottomTabBarProps {
  accountName?: string;
  accountUsername?: string;
  accountAvatarImage?: string;
  accountAvatarColor?: string;
}

export const DesktopSidebar: React.FC<DesktopSidebarProps> = ({
  activeTab,
  onTabChange,
  onOpenQuickInput,
  archivedCount = 0,
  lang,
  pendingCount = 0,
  accountName,
  accountUsername,
  accountAvatarImage,
  accountAvatarColor,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const displayName = formatAccountName(accountName, lang);
  const cleanUser = (accountUsername || '').replace(/^@+/, '');

  return (
    <aside
      aria-label={isArabic ? 'القائمة الجانبية' : 'Sidebar navigation'}
      className="hidden lg:flex lg:flex-col lg:w-64 xl:w-72 lg:sticky lg:top-6 lg:shrink-0 gap-4"
    >
      <div className="rounded-3xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 shadow-xs dark:shadow-md p-4 space-y-4">
        {/* Brand Identity */}
        <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800/80">
          <div className="w-10 h-10 rounded-xl bg-[linear-gradient(135deg,#3b82f6_0%,#1d4ed8_50%,#10b981_50%,#047857_100%)] border border-white/20 flex items-center justify-center text-yellow-300 flex-shrink-0 shadow-sm">
            <Scale className="w-5 h-5 stroke-[2.3] drop-shadow-[0_1px_1.5px_rgba(15,23,42,0.45)]" />
          </div>
          <div className="min-w-0">
            <div className="text-lg font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight">
              {t.appName}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium leading-snug line-clamp-2">
              {t.tagline}
            </p>
          </div>
        </div>

        {/* Primary CTA: Quick Input */}
        <button
          type="button"
          onClick={onOpenQuickInput}
          className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 active:scale-[0.98] text-slate-950 font-bold text-sm flex items-center justify-center gap-2 shadow-md shadow-emerald-500/20 transition-all cursor-pointer group"
        >
          <Plus className="w-4.5 h-4.5 stroke-[2.8] transition-transform group-hover:rotate-90 duration-200" />
          <span>{t.quickInput}</span>
        </button>

        {/* Workspace Links */}
        <nav className="space-y-1.5">
          <button
            type="button"
            onClick={() => onTabChange('CONTACTS')}
            className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-xs sm:text-sm transition-all cursor-pointer ${
              activeTab === 'CONTACTS'
                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-bold shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent font-semibold'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Users2
                className={`w-4.5 h-4.5 flex-shrink-0 ${
                  activeTab === 'CONTACTS' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-zinc-500'
                }`}
              />
              <span className="truncate">{t.contactsAndNet}</span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => onTabChange('FEED')}
            className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-xs sm:text-sm transition-all cursor-pointer ${
              activeTab === 'FEED'
                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-bold shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent font-semibold'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Receipt
                className={`w-4.5 h-4.5 flex-shrink-0 ${
                  activeTab === 'FEED' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-zinc-500'
                }`}
              />
              <span className="truncate">{t.activityLog}</span>
            </span>
            {pendingCount > 0 && (
              <span className="px-2 py-0.5 min-w-5 h-5 rounded-full bg-amber-500 text-[11px] font-bold text-slate-950 flex items-center justify-center font-mono">
                {pendingCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onTabChange('ARCHIVE')}
            className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-xs sm:text-sm transition-all cursor-pointer ${
              activeTab === 'ARCHIVE'
                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-bold shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent font-semibold'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <Archive
                className={`w-4.5 h-4.5 flex-shrink-0 ${
                  activeTab === 'ARCHIVE' ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400 dark:text-zinc-500'
                }`}
              />
              <span className="truncate">{isArabic ? 'الأرشيف' : 'Archive'}</span>
            </span>
            {archivedCount > 0 && (
              <span className="px-2 py-0.5 min-w-5 h-5 rounded-full bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-[11px] font-bold flex items-center justify-center font-mono">
                {archivedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => onTabChange('ACCOUNT_SECURITY')}
            className={`w-full px-3.5 py-2.5 rounded-xl flex items-center justify-between text-xs sm:text-sm transition-all cursor-pointer ${
              activeTab === 'ACCOUNT_SECURITY'
                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 font-bold shadow-2xs'
                : 'text-slate-600 dark:text-zinc-400 hover:bg-slate-100/80 dark:hover:bg-slate-800/50 hover:text-slate-900 dark:hover:text-zinc-100 border border-transparent font-semibold'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <ShieldCheck
                className={`w-4.5 h-4.5 flex-shrink-0 ${
                  activeTab === 'ACCOUNT_SECURITY'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-slate-400 dark:text-zinc-500'
                }`}
              />
              <span className="truncate">{isArabic ? 'الحساب والأمان' : 'Account & Security'}</span>
            </span>
          </button>
        </nav>

        {/* Active Account Footer Card */}
        <button
          type="button"
          onClick={() => onTabChange('ACCOUNT_SECURITY')}
          className="w-full pt-3 border-t border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2.5 text-start group cursor-pointer"
          title={isArabic ? 'إدارة الحساب والأمان' : 'Manage account & security'}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl overflow-hidden flex-shrink-0 border border-slate-200/80 dark:border-slate-700 shadow-2xs bg-slate-100 dark:bg-slate-800">
              {accountAvatarImage ? (
                <img src={accountAvatarImage} alt={displayName} className="w-full h-full object-cover" />
              ) : (
                <div
                  className={`w-full h-full ${getAvatarBgClass(
                    accountAvatarColor
                  )} flex items-center justify-center text-white text-sm font-black`}
                >
                  {displayName.charAt(0).toUpperCase()}
                </div>
              )}
            </div>
            <div className="min-w-0">
              <div className="text-xs font-bold text-slate-900 dark:text-white truncate group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors">
                {displayName}
              </div>
              {cleanUser && (
                <div className="text-[11px] font-mono text-blue-600 dark:text-blue-400 truncate">
                  @{cleanUser}
                </div>
              )}
            </div>
          </div>
          {isArabic ? (
            <ChevronLeft className="w-4 h-4 text-slate-400 group-hover:text-emerald-500 transition-colors flex-shrink-0" />
          ) : (
            <ChevronRight className="w-4 h-4 text-slate-400 group-hover:text-emerald-500 transition-colors flex-shrink-0" />
          )}
        </button>
      </div>
    </aside>
  );
};

