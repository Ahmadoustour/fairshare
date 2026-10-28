import React, { useState } from 'react';
import {
  ArrowUpRight,
  ArrowDownLeft,
  Scale,
  ShieldCheck,
  Shield,
  Lock,
  Eye,
  EyeOff,
  Wallet,
  Edit2,
  Check,
  Globe,
  TrendingUp,
  RefreshCw,
  Sun,
  Moon,
  Bell,
  AlertTriangle,
  User,
  UserPlus,
  LogIn,
  ChevronDown,
} from 'lucide-react';
import { CurrencyCode, Transaction, Contact, UserAccount } from '../types';
import {
  CURRENCY_CONFIG,
  formatCurrencyValue,
  formatRawInCurrency,
  convertToBase,
  getExchangeRateFromUSD,
  syncRealExchangeRates,
  isRateStale,
  getStaleRatesWarning,
  setCustomManualRate,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS, formatAccountName } from '../utils/translations';
import { parseSignedAmount } from '../utils/smartParser';

interface HeaderProps {
  currentCurrency: CurrencyCode;
  onCurrencyChange: (code: CurrencyCode) => void;
  walletCurrency: CurrencyCode;
  onWalletCurrencyChange: (code: CurrencyCode) => void;
  secondaryCurrency: CurrencyCode;
  onSecondaryCurrencyChange: (code: CurrencyCode) => void;
  lang: Language;
  onLanguageChange: (lang: Language) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onResetData?: () => void;
  transactions: Transaction[];
  contacts: Contact[];
  currentWalletCashUSD: number;
  onUpdateWalletCash: (newWalletCash: number, newWalletCurrency?: CurrencyCode) => void;
  onShowToast: (msg: string) => void;
  hideBalances?: boolean;
  onToggleHideBalances?: () => void;
  showBalanceCards?: boolean;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  activeAccount?: UserAccount;
  accounts?: UserAccount[];
  onSwitchAccount?: (id: string) => void;
  onOpenAddAccount?: (mode?: 'LOGIN' | 'REGISTER') => void;
  onNavigateToAccountSecurity?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  currentCurrency,
  onCurrencyChange,
  walletCurrency,
  onWalletCurrencyChange,
  secondaryCurrency,
  onSecondaryCurrencyChange,
  lang,
  onLanguageChange,
  theme,
  onToggleTheme,
  transactions = [],
  contacts,
  currentWalletCashUSD,
  onUpdateWalletCash,
  onShowToast,
  hideBalances = false,
  onToggleHideBalances,
  showBalanceCards = true,
  unreadNotificationsCount = 0,
  onOpenNotifications,
  activeAccount,
  accounts = [],
  onSwitchAccount,
  onOpenAddAccount,
  onNavigateToAccountSecurity,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [isAccountDropdownOpen, setIsAccountDropdownOpen] = useState(false);
  const [isEditingWallet, setIsEditingWallet] = useState(false);
  const [walletInput, setWalletInput] = useState(currentWalletCashUSD.toString());
  const [editWalletCurrency, setEditWalletCurrency] = useState<CurrencyCode>(walletCurrency);
  const [isSyncingRates, setIsSyncingRates] = useState(false);
  const [isEditingRate, setIsEditingRate] = useState(false);
  const [customRateInput, setCustomRateInput] = useState('');

  // 1. Calculate persistent Net Debt Position from contacts (debts only!)
  let netDebtPositionUSD = 0; // Positive = you owe people; Negative = people owe you
  contacts.forEach((c) => {
    netDebtPositionUSD += (c.netBalanceUSD ?? 0);
  });

  // Calculate total cash inflows and outflows across all transactions (including direct income and expenses)
  let totalCashInflowUSD = 0;
  let totalCashOutflowUSD = 0;
  transactions.forEach((tx) => {
    if (tx.signedAmount > 0) {
      totalCashInflowUSD += tx.signedAmount;
    } else {
      totalCashOutflowUSD += Math.abs(tx.signedAmount);
    }
  });

  // 2. Active Wallet Cash (Physical cash in hand - stays raw and unaffected by top currency view!):
  const activeWalletCash = currentWalletCashUSD;
  const walletCashInBaseUSD = convertToBase(activeWalletCash, walletCurrency);

  // 3. Real Net Worth = Cash in hand minus debts you owe to people
  const trueNetWorthUSD = walletCashInBaseUSD - netDebtPositionUSD;

  const isNetOwe = netDebtPositionUSD > 0.01;
  const isNetOwed = netDebtPositionUSD < -0.01;

  const handleSaveWallet = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseSignedAmount(walletInput);
    if (parsed.isValid && parsed.amount >= 0) {
      onUpdateWalletCash(parsed.amount, editWalletCurrency);
      setIsEditingWallet(false);
    }
  };

  const handleSyncRates = async () => {
    setIsSyncingRates(true);
    const res = await syncRealExchangeRates();
    setIsSyncingRates(false);
    if (res.success) {
      onShowToast(t.ratesUpdated);
    } else {
      onShowToast(t.ratesOffline);
    }
  };

  const secondaryRate = getExchangeRateFromUSD(secondaryCurrency);

  return (
    <header className="space-y-4">
      {/* Top Navbar */}
      <div className="flex items-center justify-between gap-1 sm:gap-2 pb-1.5 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Brand Logo & Name */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0 min-w-0">
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 flex-shrink-0 shadow-xs">
            <Scale className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.2]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-lg font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
              {t.appName}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium hidden sm:block">
              {t.tagline}
            </p>
          </div>
        </div>

        {/* Right Controls: Notification Bell, Privacy Eye, Theme, Language & Currency */}
        <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
          {/* Account Profile Badge & Quick Switcher */}
          {activeAccount && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setIsAccountDropdownOpen((prev) => !prev)}
                className="h-8 sm:h-9 px-1.5 sm:px-2 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200/90 dark:border-slate-800 transition-all cursor-pointer shadow-xs active:scale-95 flex items-center gap-1.5"
                title={isArabic ? 'الحسابات والمصادقة' : 'Accounts & Auth'}
                aria-label={isArabic ? 'الحسابات والمصادقة' : 'Accounts & Auth'}
              >
                <div className={`w-5.5 h-5.5 sm:w-6 sm:h-6 rounded-lg bg-gradient-to-br ${activeAccount.avatarColor || 'from-emerald-500 to-teal-600'} flex items-center justify-center text-white text-[10px] sm:text-xs font-bold shrink-0 shadow-2xs overflow-hidden`}>
                  {activeAccount.avatarImage ? (
                    <img src={activeAccount.avatarImage} alt={activeAccount.name} className="w-full h-full object-cover" />
                  ) : (
                    formatAccountName(activeAccount.name, lang).charAt(0).toUpperCase()
                  )}
                </div>
                <div className="hidden md:flex flex-col text-left rtl:text-right leading-tight max-w-[70px]">
                  <span className="text-[11px] font-bold text-slate-900 dark:text-white truncate">
                    {formatAccountName(activeAccount.name, lang)}
                  </span>
                </div>
                <ChevronDown className="w-3 h-3 text-slate-400 shrink-0" />
              </button>

              {/* Account Dropdown Menu */}
              {isAccountDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-40 bg-transparent"
                    onClick={() => setIsAccountDropdownOpen(false)}
                  />
                  <div
                    dir={isArabic ? 'rtl' : 'ltr'}
                    className="absolute right-0 rtl:right-auto rtl:left-0 top-full mt-2 w-64 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800 shadow-xl z-50 p-2.5 space-y-2 animate-in fade-in zoom-in-95 duration-100"
                  >
                    {/* Current Account Card */}
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 flex items-center gap-2.5">
                      <div className={`w-9 h-9 rounded-xl bg-gradient-to-br ${activeAccount.avatarColor || 'from-emerald-500 to-teal-600'} flex items-center justify-center text-white text-xs font-bold shrink-0 shadow-xs overflow-hidden`}>
                        {activeAccount.avatarImage ? (
                          <img src={activeAccount.avatarImage} alt={activeAccount.name} className="w-full h-full object-cover" />
                        ) : (
                          formatAccountName(activeAccount.name, lang).charAt(0).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <h4 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                            {formatAccountName(activeAccount.name, lang)}
                          </h4>
                          <span className="px-1.5 py-0.2 rounded-full text-[8px] font-bold bg-emerald-500 text-white shrink-0">
                            {isArabic ? 'النشط' : 'Active'}
                          </span>
                        </div>
                        {activeAccount.username && (
                          <p className="text-[10px] text-emerald-600 dark:text-emerald-400 font-mono truncate">
                            @{activeAccount.username.replace(/^@+/, '')}
                          </p>
                        )}
                        {activeAccount.email && (
                          <p className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                            {activeAccount.email}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* Other Accounts List */}
                    {accounts.filter((a) => a && a.id !== activeAccount.id).length > 0 && (
                      <div className="space-y-1 pt-1 border-t border-slate-100 dark:border-slate-800">
                        <p className="text-[10px] font-bold text-slate-400 px-1">
                          {isArabic ? 'التبديل إلى حساب آخر:' : 'Switch to account:'}
                        </p>
                        <div className="space-y-1 max-h-32 overflow-y-auto pr-0.5">
                          {accounts
                            .filter((a) => a && a.id !== activeAccount.id)
                            .map((acc) => (
                              <button
                                key={acc.id}
                                type="button"
                                onClick={() => {
                                  if (onSwitchAccount) onSwitchAccount(acc.id);
                                  setIsAccountDropdownOpen(false);
                                }}
                                className="w-full p-1.5 rounded-lg flex items-center justify-between text-left rtl:text-right hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer group"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className={`w-6 h-6 rounded-lg bg-gradient-to-br ${acc.avatarColor || 'from-emerald-500 to-teal-600'} flex items-center justify-center text-white text-[10px] font-bold shrink-0 overflow-hidden`}>
                                    {acc.avatarImage ? (
                                      <img src={acc.avatarImage} alt={acc.name} className="w-full h-full object-cover" />
                                    ) : (
                                      formatAccountName(acc.name, lang).charAt(0).toUpperCase()
                                    )}
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                      {formatAccountName(acc.name, lang)}
                                    </p>
                                    {acc.username && (
                                      <p className="text-[9px] text-slate-400 font-mono truncate">
                                        @{acc.username.replace(/^@+/, '')}
                                      </p>
                                    )}
                                  </div>
                                </div>
                                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 opacity-0 group-hover:opacity-100 transition-opacity">
                                  {isArabic ? 'دخول' : 'Switch'}
                                </span>
                              </button>
                            ))}
                        </div>
                      </div>
                    )}

                    {/* Action Links */}
                    <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
                      {onOpenAddAccount && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenAddAccount('REGISTER');
                              setIsAccountDropdownOpen(false);
                            }}
                            className="w-full px-2 py-1.5 rounded-lg text-left rtl:text-right text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 transition-colors flex items-center gap-2 cursor-pointer"
                          >
                            <UserPlus className="w-3.5 h-3.5" />
                            <span>{isArabic ? '+ تسجيل حساب جديد' : '+ Register New Account'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              onOpenAddAccount('LOGIN');
                              setIsAccountDropdownOpen(false);
                            }}
                            className="w-full px-2 py-1.5 rounded-lg text-left rtl:text-right text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-2 cursor-pointer"
                          >
                            <LogIn className="w-3.5 h-3.5" />
                            <span>{isArabic ? 'تسجيل الدخول بحساب آخر' : 'Sign In with Another'}</span>
                          </button>
                        </>
                      )}
                      {onNavigateToAccountSecurity && (
                        <button
                          type="button"
                          onClick={() => {
                            onNavigateToAccountSecurity();
                            setIsAccountDropdownOpen(false);
                          }}
                          className="w-full px-2 py-1.5 rounded-lg text-left rtl:text-right text-[11px] font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-2 cursor-pointer"
                        >
                          <User className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'إدارة الحسابات والأمان' : 'Manage Accounts & Security'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Notification Bell Button */}
          {onOpenNotifications && (
            <button
              type="button"
              onClick={onOpenNotifications}
              className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border transition-all active:scale-95 cursor-pointer relative flex-shrink-0 flex items-center justify-center ${
                unreadNotificationsCount > 0
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : 'bg-white dark:bg-[#121721] text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border-slate-200/90 dark:border-slate-800'
              }`}
              title={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications'}
              aria-label={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications'}
            >
              <Bell className="w-4.5 h-4.5 sm:w-5 sm:h-5 stroke-[2]" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-500 text-white font-mono text-[9px] font-bold flex items-center justify-center shadow-xs">
                  {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
                </span>
              )}
            </button>
          )}

          {/* Privacy Eye Toggle (ONLY security control in the top bar!) */}
          {onToggleHideBalances && (
            <button
              type="button"
              onClick={onToggleHideBalances}
              className={`w-8 h-8 sm:w-9 sm:h-9 rounded-xl border transition-all active:scale-95 cursor-pointer flex-shrink-0 flex items-center justify-center ${
                hideBalances
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                  : 'bg-white dark:bg-[#121721] text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border-slate-200/90 dark:border-slate-800'
              }`}
              title={hideBalances ? (isArabic ? 'إظهار الأرصدة' : 'Show balances') : (isArabic ? 'إخفاء الأرصدة للسرية' : 'Hide balances for privacy')}
            >
              {hideBalances ? (
                <EyeOff className="w-4.5 h-4.5 sm:w-5 sm:h-5 stroke-[2.2]" />
              ) : (
                <Eye className="w-4.5 h-4.5 sm:w-5 sm:h-5 stroke-[2]" />
              )}
            </button>
          )}

          {/* Theme Mode Toggle (Night / Day) */}
          <button
            type="button"
            onClick={onToggleTheme}
            className="w-8 h-8 sm:w-auto sm:h-9 sm:px-2.5 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-800 shadow-xs flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5 transition-all active:scale-95 flex-shrink-0"
            title={theme === 'dark' ? t.themeLight : t.themeDark}
            aria-label={t.themeToggle}
          >
            {theme === 'dark' ? (
              <Sun className="w-4.5 h-4.5 sm:w-5 sm:h-5 text-amber-400 stroke-[2.2]" />
            ) : (
              <Moon className="w-4.5 h-4.5 sm:w-5 sm:h-5 text-slate-700 stroke-[2.2]" />
            )}
            <span className="hidden sm:inline text-xs font-semibold">
              {theme === 'dark' ? t.themeLight : t.themeDark}
            </span>
          </button>

          {/* Language Toggle */}
          <button
            type="button"
            onClick={() => onLanguageChange(isArabic ? 'en' : 'ar')}
            className="h-8 sm:h-9 px-2 sm:px-2.5 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] sm:text-xs font-semibold text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-800 shadow-xs flex items-center gap-1 transition-all active:scale-95 flex-shrink-0"
            title="Switch Language / تغيير اللغة"
          >
            <Globe className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-slate-500 dark:text-slate-400 flex-shrink-0" />
            <span className="hidden xs:inline">{isArabic ? 'English' : 'عربي'}</span>
            <span className="xs:hidden font-mono text-[10px] sm:text-[11px] font-bold">{isArabic ? 'EN' : 'ع'}</span>
          </button>

          {/* Currency Switcher for App Views */}
          <div className="relative flex-shrink-0">
            <select
              value={currentCurrency}
              onChange={(e) => onCurrencyChange(e.target.value as CurrencyCode)}
              aria-label={isArabic ? 'اختيار العملة' : 'Select currency'}
              dir="ltr"
              className="h-8 sm:h-9 appearance-none bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800 text-[11px] sm:text-xs font-mono font-bold text-slate-800 dark:text-slate-200 pl-2 pr-5 rtl:pl-5 rtl:pr-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus:outline-none focus:border-slate-400 dark:focus:border-slate-600 shadow-xs cursor-pointer text-center"
            >
              {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-mono">
                  {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-1.5 rtl:right-auto rtl:left-1.5 top-1/2 -translate-y-1/2 text-[7px] sm:text-[8px] text-slate-400">
              ▼
            </span>
          </div>
        </div>
      </div>

      {/* Financial Overview Cards Grid - Only rendered on Contacts & Balances page! */}
      {showBalanceCards && (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* CARD 1: ACTIVE WALLET CASH (Physical cash in pocket that NEVER changes when switching app currency) */}
        <div className="p-4 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 shadow-xs dark:shadow-md flex flex-col justify-between relative overflow-hidden transition-colors">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <Wallet className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
                <span>{t.activeWalletTitle}</span>
              </span>

              {/* Direct Currency Selector & Edit Button for Wallet Cash */}
              <div className="flex items-center gap-1.5">
                <select
                  value={walletCurrency}
                  onChange={(e) => onWalletCurrencyChange(e.target.value as CurrencyCode)}
                  className="bg-slate-50 dark:bg-[#0D1118]/80 border border-slate-200 dark:border-slate-800 text-xs font-mono font-semibold text-slate-800 dark:text-slate-300 py-1 px-2 rounded-lg focus:outline-none focus:border-slate-400 dark:focus:border-slate-700 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors"
                  title={isArabic ? 'تغيير عملة الكاش الفعلي' : 'Change wallet cash currency'}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>

                <button
                  onClick={() => {
                    setIsEditingWallet(!isEditingWallet);
                    setWalletInput(activeWalletCash.toString());
                    setEditWalletCurrency(walletCurrency);
                  }}
                  className="text-[11px] font-medium text-slate-700 dark:text-zinc-300 hover:text-slate-900 dark:hover:text-white flex items-center gap-1 bg-slate-100 dark:bg-slate-800/80 px-2 py-1 rounded-lg border border-slate-200 dark:border-zinc-750 transition-colors"
                  title={t.enterWalletAmount}
                >
                  <Edit2 className="w-3 h-3 text-slate-500 dark:text-zinc-400" />
                  <span>{t.editWallet}</span>
                </button>
              </div>
            </div>

            {isEditingWallet ? (
              <form onSubmit={handleSaveWallet} className="pt-2 space-y-2">
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    step="any"
                    value={walletInput}
                    onChange={(e) => setWalletInput(e.target.value)}
                    placeholder="0.00"
                    className="w-full px-3 py-1.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-750 rounded-xl text-slate-900 dark:text-white font-mono text-sm focus:outline-none focus:border-emerald-500 font-bold"
                    autoFocus
                  />
                  <select
                    value={editWalletCurrency}
                    onChange={(e) => setEditWalletCurrency(e.target.value as CurrencyCode)}
                    className="bg-slate-100 dark:bg-zinc-900 border border-slate-300 dark:border-zinc-750 text-xs font-mono font-bold text-slate-800 dark:text-zinc-200 py-1.5 px-2 rounded-xl focus:outline-none cursor-pointer"
                  >
                    {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                      <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                        {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 text-xs font-bold flex items-center gap-1 shadow-xs"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t.saveWallet}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingWallet(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-200 dark:bg-zinc-850 text-slate-700 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200 text-xs"
                  >
                    {t.cancel}
                  </button>
                </div>
              </form>
            ) : (
              <div>
                <div className="flex items-baseline gap-2 pt-1">
                  {/* Exact Cash in Hand: DOES NOT MULTIPLY OR CHANGE WHEN TOP CURRENCY SWITCHES */}
                  <span className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-slate-950 dark:text-white tabular-nums">
                    {hideBalances ? '••••••' : formatRawInCurrency(activeWalletCash, walletCurrency, isArabic)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-zinc-400 font-medium">
                    {isArabic ? 'كاش متاح بيدك' : 'Liquid cash'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
                  {t.activeWalletSub}
                </p>
              </div>
            )}
          </div>

          {/* SMART REAL-RATE SECONDARY CURRENCY COUNTER (Calculates what this exact cash is worth in another currency via real web rate!) */}
          <div className="mt-3 p-2.5 rounded-xl bg-slate-50/80 dark:bg-zinc-950/70 border border-slate-200/90 dark:border-zinc-850 space-y-1.5">
            <div className="flex items-center justify-between gap-1 text-[11px]">
              <span className="font-medium text-slate-700 dark:text-zinc-300 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-400 flex-shrink-0" />
                <span className="truncate">{t.secondaryCurrencyTitle}</span>
              </span>

              <div className="flex items-center gap-1 flex-shrink-0">
                {/* Secondary currency selector */}
                <select
                  value={secondaryCurrency}
                  onChange={(e) => onSecondaryCurrencyChange(e.target.value as CurrencyCode)}
                  className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-[10px] font-mono font-bold text-slate-800 dark:text-zinc-300 py-0.5 px-1.5 rounded-md focus:outline-none cursor-pointer shadow-xs"
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>

                {/* Free open rate sync button */}
                <button
                  type="button"
                  onClick={handleSyncRates}
                  disabled={isSyncingRates}
                  title={t.refreshRates}
                  className="p-1 rounded-md bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-zinc-800 border border-slate-200/80 dark:border-transparent transition-colors flex-shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncingRates ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <div className="flex items-baseline justify-between pt-0.5 gap-2">
              <span className="text-base sm:text-lg font-bold font-mono text-slate-900 dark:text-zinc-200 truncate tabular-nums">
                {hideBalances ? '••••••' : `≈ ${formatCurrencyValue(walletCashInBaseUSD, secondaryCurrency, isArabic)}`}
              </span>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className="text-[10px] text-slate-500 dark:text-zinc-400 font-mono whitespace-nowrap">
                  1 USD = {secondaryRate.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[secondaryCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomRateInput(String(secondaryRate));
                    setIsEditingRate(!isEditingRate);
                  }}
                  title={isArabic ? 'مراجعة وتعديل سعر الصرف يدوياً' : 'Review and edit exchange rate manually'}
                  className="p-1 rounded text-slate-500 hover:text-slate-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-slate-200/60 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
                >
                  <Edit2 className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* Manual Exchange Rate Inline Editor */}
            {isEditingRate && (
              <div className="p-2 rounded-lg bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 space-y-1.5 animate-in fade-in-50 duration-150">
                <div className="text-[10px] font-medium text-slate-600 dark:text-zinc-300">
                  {isArabic ? `تعديل يدوي لسعر 1 USD مقابل ${CURRENCY_CONFIG[secondaryCurrency]?.[isArabic ? 'nameAr' : 'nameEn']}:` : `Manual rate for 1 USD to ${secondaryCurrency}:`}
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    step="any"
                    value={customRateInput}
                    onChange={(e) => setCustomRateInput(e.target.value)}
                    placeholder="Rate"
                    className="flex-1 px-2 py-1 text-xs font-mono font-bold bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-700 rounded-md focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      const parsed = Number(customRateInput);
                      if (parsed > 0) {
                        setCustomManualRate(secondaryCurrency, parsed);
                        setIsEditingRate(false);
                        onShowToast(isArabic ? 'تم حفظ سعر الصرف اليدوي بنجاح' : 'Custom rate saved successfully');
                      }
                    }}
                    className="px-2.5 py-1 text-[11px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-md cursor-pointer transition-colors"
                  >
                    {isArabic ? 'حفظ' : 'Save'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingRate(false)}
                    className="px-2 py-1 text-[11px] bg-slate-200 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400 rounded-md cursor-pointer"
                  >
                    {isArabic ? 'إلغاء' : 'Cancel'}
                  </button>
                </div>
              </div>
            )}

            {/* Stale Exchange Rates Drift Warning Badge (Requirement 3) */}
            {isRateStale() && (
              <div className="flex items-start gap-1.5 p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] leading-tight">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500 mt-0.5" />
                <span className="flex-1 font-medium">{getStaleRatesWarning(isArabic)}</span>
                <button
                  type="button"
                  onClick={() => {
                    setCustomRateInput(String(secondaryRate));
                    setIsEditingRate(true);
                  }}
                  className="underline hover:text-amber-900 dark:hover:text-amber-100 cursor-pointer whitespace-nowrap font-bold flex-shrink-0"
                >
                  {isArabic ? 'تعديل يدوياً' : 'Edit'}
                </button>
              </div>
            )}
          </div>

          {/* Cash flow indicators */}
          <div className="grid grid-cols-2 gap-2 pt-2.5 mt-2 border-t border-slate-100 dark:border-zinc-850 text-[11px]">
            <div className="flex items-center gap-1 text-slate-700 dark:text-zinc-300 truncate">
              <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <span className="text-slate-500 dark:text-zinc-400">{isArabic ? 'دخل المحفظة:' : 'In:'}</span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                {hideBalances ? '••••' : `+${formatCurrencyValue(totalCashInflowUSD, currentCurrency, isArabic)}`}
              </span>
            </div>
            <div className="flex items-center gap-1 text-slate-700 dark:text-zinc-300 truncate">
              <ArrowUpRight className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 flex-shrink-0" />
              <span className="text-slate-500 dark:text-zinc-400">{isArabic ? 'خرج منها:' : 'Out:'}</span>
              <span className="font-semibold text-rose-600 dark:text-rose-400 font-mono tabular-nums">
                {hideBalances ? '••••' : `-${formatCurrencyValue(totalCashOutflowUSD, currentCurrency, isArabic)}`}
              </span>
            </div>
          </div>
        </div>

        {/* CARD 2: OUTSTANDING NET DEBTS */}
        <div className="p-4 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 shadow-xs dark:shadow-md flex flex-col justify-between transition-colors">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-slate-500 dark:text-zinc-300" />
                <span>{t.overallNetTitle}</span>
              </span>
            </div>

            <div className="flex items-baseline gap-2 pt-1">
              <span
                className={`text-2xl sm:text-3xl font-extrabold font-mono tracking-tight tabular-nums ${
                  isNetOwe ? 'text-amber-600 dark:text-amber-400' : isNetOwed ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-900 dark:text-white'
                }`}
              >
                {hideBalances ? '••••••' : formatCurrencyValue(netDebtPositionUSD, currentCurrency, isArabic)}
              </span>
              <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                {isNetOwe
                  ? t.youOweInTotal
                  : isNetOwed
                  ? t.youAreOwedInTotal
                  : t.allSettled}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
              {isArabic
                ? 'الحركات المسجلة مع الأشخاص: الكاش المستلم يزيد الدين، والكاش المدفوع يسدده.'
                : 'Transactions recorded with people: received cash increases debt, paid cash reduces it.'}
            </p>
          </div>

          {/* Bottom stats: True Liquid Net Worth */}
          <div className="pt-2.5 mt-2 border-t border-slate-100 dark:border-zinc-850 text-[11px] flex items-center justify-between text-slate-700 dark:text-zinc-300">
            <span className="text-slate-500 dark:text-zinc-400">{t.netWorthTitle}:</span>
            <span className="font-bold text-slate-900 dark:text-zinc-100 font-mono tabular-nums">
              {hideBalances ? '••••••' : formatCurrencyValue(trueNetWorthUSD, currentCurrency, isArabic)}
            </span>
          </div>
        </div>
      </div>
      )}
    </header>
  );
};

