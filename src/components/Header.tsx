import React, { useState } from 'react';
import {
  ArrowUpRight,
  ArrowDownLeft,
  Scale,
  ShieldCheck,
  Wallet,
  Edit2,
  Check,
  Globe,
  TrendingUp,
  RefreshCw,
} from 'lucide-react';
import { CurrencyCode, Transaction, Contact } from '../types';
import {
  CURRENCY_CONFIG,
  formatCurrencyValue,
  formatRawInCurrency,
  convertToBase,
  getExchangeRateFromUSD,
  syncRealExchangeRates,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';

interface HeaderProps {
  currentCurrency: CurrencyCode;
  onCurrencyChange: (code: CurrencyCode) => void;
  walletCurrency: CurrencyCode;
  onWalletCurrencyChange: (code: CurrencyCode) => void;
  secondaryCurrency: CurrencyCode;
  onSecondaryCurrencyChange: (code: CurrencyCode) => void;
  lang: Language;
  onLanguageChange: (lang: Language) => void;
  onResetData?: () => void;
  transactions: Transaction[];
  contacts: Contact[];
  currentWalletCashUSD: number;
  onUpdateWalletCash: (newWalletCash: number, newWalletCurrency?: CurrencyCode) => void;
  onShowToast: (msg: string) => void;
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
  transactions = [],
  contacts,
  currentWalletCashUSD,
  onUpdateWalletCash,
  onShowToast,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [isEditingWallet, setIsEditingWallet] = useState(false);
  const [walletInput, setWalletInput] = useState(currentWalletCashUSD.toString());
  const [editWalletCurrency, setEditWalletCurrency] = useState<CurrencyCode>(walletCurrency);
  const [isSyncingRates, setIsSyncingRates] = useState(false);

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
    const val = parseFloat(walletInput.replace(/[^0-9.]/g, ''));
    if (!isNaN(val) && val >= 0) {
      onUpdateWalletCash(val, editWalletCurrency);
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
      <div className="flex items-center justify-between pb-1 border-b border-slate-800/80">
        {/* Brand Logo & Name */}
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-emerald-400 via-emerald-500 to-teal-600 flex items-center justify-center text-slate-950 font-extrabold shadow-md shadow-emerald-500/25 flex-shrink-0">
            <Scale className="w-5 h-5 stroke-[2.5]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-extrabold tracking-tight text-white">{t.appName}</h1>
            </div>
            <p className="text-xs text-slate-400 font-medium">{t.tagline}</p>
          </div>
        </div>

        {/* Right Controls: Language & Currency */}
        <div className="flex items-center gap-2">
          {/* Language Toggle */}
          <button
            onClick={() => onLanguageChange(isArabic ? 'en' : 'ar')}
            className="px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-xs font-bold text-emerald-400 border border-slate-800 flex items-center gap-1.5 transition-colors"
            title="Switch Language / تغيير اللغة"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{isArabic ? 'English' : 'عربي'}</span>
          </button>

          {/* Currency Switcher for App Views */}
          <div className="relative">
            <select
              value={currentCurrency}
              onChange={(e) => onCurrencyChange(e.target.value as CurrencyCode)}
              className="appearance-none bg-slate-900 border border-slate-800 text-xs font-mono font-bold text-slate-200 py-1.5 pl-2.5 pr-6 rounded-xl hover:bg-slate-800 transition-colors focus:outline-none focus:ring-1 focus:ring-emerald-500/50 cursor-pointer"
            >
              {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                <option key={code} value={code}>
                  {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[9px] text-slate-500">
              ▼
            </span>
          </div>
        </div>
      </div>

      {/* Financial Overview Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {/* CARD 1: ACTIVE WALLET CASH (Physical cash in pocket that NEVER changes when switching app currency) */}
        <div className="p-4 rounded-3xl bg-gradient-to-br from-teal-950/40 via-slate-900 to-slate-950 border border-teal-500/30 shadow-xl flex flex-col justify-between relative overflow-hidden">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-teal-300 flex items-center gap-1.5">
                <Wallet className="w-4 h-4 text-teal-400" />
                <span>{t.activeWalletTitle}</span>
              </span>

              {/* Direct Currency Selector & Edit Button for Wallet Cash */}
              <div className="flex items-center gap-1.5">
                <select
                  value={walletCurrency}
                  onChange={(e) => onWalletCurrencyChange(e.target.value as CurrencyCode)}
                  className="bg-slate-900/90 border border-teal-500/40 text-xs font-mono font-bold text-teal-300 py-1 px-2 rounded-xl focus:outline-none focus:ring-1 focus:ring-teal-400 cursor-pointer shadow-sm hover:bg-slate-800 transition-colors"
                  title={isArabic ? 'تغيير عملة الكاش الفعلي' : 'Change wallet cash currency'}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code}>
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
                  className="text-[11px] font-semibold text-teal-400 hover:text-teal-300 flex items-center gap-1 bg-teal-950/60 px-2 py-1 rounded-xl border border-teal-800/60 transition-colors"
                  title={t.enterWalletAmount}
                >
                  <Edit2 className="w-3 h-3" />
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
                    className="w-full px-3 py-1.5 bg-slate-950 border border-teal-500/50 rounded-xl text-white font-mono text-sm focus:outline-none focus:ring-1 focus:ring-teal-400 font-bold"
                    autoFocus
                  />
                  <select
                    value={editWalletCurrency}
                    onChange={(e) => setEditWalletCurrency(e.target.value as CurrencyCode)}
                    className="bg-slate-900 border border-teal-500/50 text-xs font-mono font-bold text-teal-300 py-1.5 px-2 rounded-xl focus:outline-none cursor-pointer"
                  >
                    {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                      <option key={code} value={code}>
                        {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="submit"
                    className="px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-bold flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{t.saveWallet}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingWallet(false)}
                    className="px-3 py-1.5 rounded-lg bg-slate-800 text-slate-400 text-xs"
                  >
                    {t.cancel}
                  </button>
                </div>
              </form>
            ) : (
              <div>
                <div className="flex items-baseline gap-2 pt-1">
                  {/* Exact Cash in Hand: DOES NOT MULTIPLY OR CHANGE WHEN TOP CURRENCY SWITCHES */}
                  <span className="text-2xl sm:text-3xl font-extrabold font-mono tracking-tight text-teal-300">
                    {formatRawInCurrency(activeWalletCash, walletCurrency, isArabic)}
                  </span>
                  <span className="text-xs text-teal-400/80 font-medium">
                    {isArabic ? 'كاش متاح بيدك' : 'Liquid cash'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                  {t.activeWalletSub}
                </p>
              </div>
            )}
          </div>

          {/* SMART REAL-RATE SECONDARY CURRENCY COUNTER (Calculates what this exact cash is worth in another currency via real web rate!) */}
          <div className="mt-3 p-2.5 rounded-2xl bg-teal-950/60 border border-teal-500/25 space-y-1.5">
            <div className="flex items-center justify-between gap-1 text-[11px]">
              <span className="font-semibold text-teal-300 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5 text-teal-400 flex-shrink-0" />
                <span className="truncate">{t.secondaryCurrencyTitle}</span>
              </span>

              <div className="flex items-center gap-1 flex-shrink-0">
                {/* Secondary currency selector */}
                <select
                  value={secondaryCurrency}
                  onChange={(e) => onSecondaryCurrencyChange(e.target.value as CurrencyCode)}
                  className="bg-slate-900 border border-teal-500/30 text-[10px] font-mono font-bold text-teal-200 py-0.5 px-1.5 rounded-lg focus:outline-none cursor-pointer"
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code}>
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
                  className="p-1 rounded-lg bg-slate-900/80 text-teal-400 hover:text-white hover:bg-slate-800 transition-colors flex-shrink-0"
                >
                  <RefreshCw className={`w-3 h-3 ${isSyncingRates ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            <div className="flex items-baseline justify-between pt-0.5 gap-2">
              <span className="text-base sm:text-lg font-extrabold font-mono text-emerald-300 truncate">
                ≈ {formatCurrencyValue(walletCashInBaseUSD, secondaryCurrency, isArabic)}
              </span>
              <span className="text-[10px] text-teal-400/80 font-mono whitespace-nowrap">
                1 USD = {secondaryRate.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[secondaryCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
              </span>
            </div>
          </div>

          {/* Cash flow indicators */}
          <div className="grid grid-cols-2 gap-2 pt-2.5 mt-2 border-t border-slate-800/80 text-[11px]">
            <div className="flex items-center gap-1 text-slate-300 truncate">
              <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-400 flex-shrink-0" />
              <span className="text-slate-400">{isArabic ? 'دخل المحفظة:' : 'In:'}</span>
              <span className="font-bold text-emerald-400 font-mono">
                +{formatCurrencyValue(totalCashInflowUSD, currentCurrency, isArabic)}
              </span>
            </div>
            <div className="flex items-center gap-1 text-slate-300 truncate">
              <ArrowUpRight className="w-3.5 h-3.5 text-rose-400 flex-shrink-0" />
              <span className="text-slate-400">{isArabic ? 'خرج منها:' : 'Out:'}</span>
              <span className="font-bold text-rose-400 font-mono">
                -{formatCurrencyValue(totalCashOutflowUSD, currentCurrency, isArabic)}
              </span>
            </div>
          </div>
        </div>

        {/* CARD 2: OUTSTANDING NET DEBTS */}
        <div className="p-4 rounded-3xl bg-slate-900 border border-slate-800 shadow-xl flex flex-col justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>{t.overallNetTitle}</span>
              </span>
            </div>

            <div className="flex items-baseline gap-2 pt-1">
              <span
                className={`text-2xl sm:text-3xl font-extrabold font-mono tracking-tight ${
                  isNetOwe ? 'text-amber-400' : isNetOwed ? 'text-emerald-400' : 'text-white'
                }`}
              >
                {formatCurrencyValue(netDebtPositionUSD, currentCurrency, isArabic)}
              </span>
              <span className="text-xs font-semibold text-slate-300">
                {isNetOwe
                  ? t.youOweInTotal
                  : isNetOwed
                  ? t.youAreOwedInTotal
                  : t.allSettled}
              </span>
            </div>
            <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
              {isArabic
                ? 'الحركات المسجلة مع الأشخاص: الكاش المستلم يزيد الدين، والكاش المدفوع يسدده.'
                : 'Transactions recorded with people: received cash increases debt, paid cash reduces it.'}
            </p>
          </div>

          {/* Bottom stats: True Liquid Net Worth */}
          <div className="pt-2.5 mt-2 border-t border-slate-800 text-[11px] flex items-center justify-between text-slate-300">
            <span className="text-slate-400">{t.netWorthTitle}:</span>
            <span className="font-bold text-slate-100 font-mono">
              {formatCurrencyValue(trueNetWorthUSD, currentCurrency, isArabic)}
            </span>
          </div>
        </div>
      </div>
    </header>
  );
};
