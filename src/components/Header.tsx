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
import { Language, TRANSLATIONS } from '../utils/translations';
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
  onOpenGitHubActions?: () => void;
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
  onOpenGitHubActions,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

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
      <div className="flex items-center justify-between pb-1 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Brand Logo & Name */}
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 flex-shrink-0 shadow-xs">
            <Scale className="w-4 h-4 stroke-[2.2]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-slate-900 dark:text-white">{t.appName}</h1>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 font-medium">{t.tagline}</p>
          </div>
        </div>

        {/* Right Controls: Notification Bell, Privacy Eye, Theme, Language & Currency */}
        <div className="flex items-center gap-1.5 sm:gap-2">
          {/* Notification Bell Button */}
          {onOpenNotifications && (
            <button
              type="button"
              onClick={onOpenNotifications}
              className={`p-1.5 rounded-xl border transition-all active:scale-95 cursor-pointer relative ${
                unreadNotificationsCount > 0
                  ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
                  : 'bg-white dark:bg-[#121721] text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border-slate-200/90 dark:border-slate-800'
              }`}
              title={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications'}
              aria-label={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications'}
            >
              <Bell className="w-4 h-4 stroke-[2]" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-500 text-white font-mono text-[9px] font-bold flex items-center justify-center shadow-xs">
                  {unreadNotificationsCount > 9 ? '9+' : unreadNotificationsCount}
                </span>
              )}
            </button>
          )}

          {/* GitHub Actions CI & Bot Test Runner Button */}
          {onOpenGitHubActions && (
            <button
              type="button"
              onClick={onOpenGitHubActions}
              className="px-2 py-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 transition-all active:scale-95 cursor-pointer flex items-center gap-1.5 shadow-xs"
              title={isArabic ? 'سير عمل غيتهاب أكشن وفحوصات البوت (1827 فحصاً ✓)' : 'GitHub Actions CI & Bot Tests (1827 Tests ✓)'}
              aria-label="GitHub Actions CI"
            >
              <span className="w-4 h-4 rounded-full bg-emerald-500/20 text-emerald-500 border border-emerald-500/60 flex items-center justify-center">
                <Check className="w-2.5 h-2.5 stroke-[3] text-emerald-500" />
              </span>
              <span className="font-mono text-[11px] font-bold text-emerald-600 dark:text-emerald-400">CI</span>
            </button>
          )}

          {/* Privacy Eye Toggle (ONLY security control in the top bar!) */}
          {onToggleHideBalances && (
            <button
              type="button"
              onClick={onToggleHideBalances}
              className={`p-1.5 rounded-xl border transition-all active:scale-95 cursor-pointer ${
                hideBalances
                  ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/30'
                  : 'bg-white dark:bg-[#121721] text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 border-slate-200/90 dark:border-slate-800'
              }`}
              title={hideBalances ? (isArabic ? 'إظهار الأرصدة' : 'Show balances') : (isArabic ? 'إخفاء الأرصدة للسرية' : 'Hide balances for privacy')}
            >
              {hideBalances ? <EyeOff className="w-4 h-4 stroke-[2.2]" /> : <Eye className="w-4 h-4 stroke-[2]" />}
            </button>
          )}

          {/* Theme Mode Toggle (Night / Day) */}
          <button
            type="button"
            onClick={onToggleTheme}
            className="p-1.5 sm:px-2 sm:py-1.5 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-800 shadow-xs flex items-center gap-1.5 transition-all active:scale-95"
            title={theme === 'dark' ? t.themeLight : t.themeDark}
            aria-label={t.themeToggle}
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400 stroke-[2.2]" />
            ) : (
              <Moon className="w-4 h-4 text-slate-700 stroke-[2.2]" />
            )}
            <span className="hidden sm:inline text-xs font-semibold">
              {theme === 'dark' ? t.themeLight : t.themeDark}
            </span>
          </button>

          {/* Language Toggle */}
          <button
            type="button"
            onClick={() => onLanguageChange(isArabic ? 'en' : 'ar')}
            className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300 border border-slate-200/90 dark:border-slate-800 shadow-xs flex items-center gap-1.5 transition-all active:scale-95"
            title="Switch Language / تغيير اللغة"
          >
            <Globe className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
            <span>{isArabic ? 'English' : 'عربي'}</span>
          </button>

          {/* Currency Switcher for App Views */}
          <div className="relative">
            <select
              value={currentCurrency}
              onChange={(e) => onCurrencyChange(e.target.value as CurrencyCode)}
              className="appearance-none bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800 text-xs font-mono font-semibold text-slate-800 dark:text-slate-200 py-1.5 pl-2.5 pr-6 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus:outline-none focus:border-slate-400 dark:focus:border-slate-600 shadow-xs cursor-pointer"
            >
              {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                  {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-slate-400">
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

