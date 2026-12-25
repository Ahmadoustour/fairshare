import React, { useState } from 'react';
import {
  ArrowUpRight,
  ArrowDownLeft,
  Scale,
  ShieldCheck,
  Eye,
  EyeOff,
  Wallet,
  Globe,
  TrendingUp,
  RefreshCw,
  Sun,
  Moon,
  Bell,
  AlertTriangle,
  Clock,
} from 'lucide-react';
import { CurrencyCode, Transaction, Contact, UserAccount, Language } from '../types';
import { TRANSLATIONS } from '../utils/translations';
import {
  CURRENCY_CONFIG,
  formatCurrencyValue,
  formatRawInCurrency,
  convertToBase,
  convertForTransaction,
  getExchangeRateFromUSD,
  syncRealExchangeRates,
  isRateStale,
  getStaleRatesWarning,
} from '../utils/currencyRates';
import {
  getNormalizedSignedAmount,
  cleanUsername,
  isContactOnline,
  isTransactionOnline,
  getRepaymentCreditInDebtCurrency,
  hasTransactionDueDate,
  getTransactionCashflowKind,
  isDebtTransaction,
  isTransactionSettled,
} from '../utils/debtMatching';
import { HeaderBalanceSkeleton } from './Skeletons';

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
  transactions: Transaction[];
  contacts: Contact[];
  currentWalletCash?: number;
  /** @deprecated Use currentWalletCash instead */
  currentWalletCashUSD?: number;
  onShowToast: (msg: string) => void;
  hideBalances?: boolean;
  onToggleHideBalances?: () => void;
  showBalanceCards?: boolean;
  unreadNotificationsCount?: number;
  onOpenNotifications?: () => void;
  activeAccount?: UserAccount;
  currentUsername?: string;
  desktopTitle?: string;
  desktopSubtitle?: string;
  hideBrandOnDesktop?: boolean;
  tabletNav?: React.ReactNode;
  isLoadingBalance?: boolean;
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
  currentWalletCash,
  currentWalletCashUSD,
  onShowToast,
  hideBalances = false,
  onToggleHideBalances,
  showBalanceCards = true,
  unreadNotificationsCount = 0,
  onOpenNotifications,
  activeAccount,
  currentUsername,
  desktopTitle,
  desktopSubtitle,
  hideBrandOnDesktop = false,
  tabletNav,
  isLoadingBalance = false,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [isSyncingRates, setIsSyncingRates] = useState(false);

  const rawMyUser = cleanUsername(currentUsername || activeAccount?.username || (activeAccount?.name !== 'حسابي' && activeAccount?.name !== 'my account' ? activeAccount?.name : ''));
  const myUsername = rawMyUser;
  const myId = (activeAccount?.id || '').toLowerCase().trim();

  const effectiveContacts = (contacts || []).filter(isContactOnline);
  const effectiveTransactions = (transactions || []).filter(isTransactionOnline);

  // 1. Calculate persistent Net Debt Position from active confirmed debts
  let netDebtPositionUSD = 0; // Positive = you owe people; Negative = people owe you
  let directConfirmedNetUSD = 0;
  let totalDebtYouOweUSD = 0;
  let totalDebtOwedToYouUSD = 0;
  const seenDirectConfirmed = new Set<string>();

  effectiveTransactions.forEach((tx) => {
    if (tx.status !== 'CONFIRMED' || isTransactionSettled(tx)) return;
    const cfKind = getTransactionCashflowKind(tx);
    const isDated = hasTransactionDueDate(tx);
    const isDatedExpense = cfKind === 'EXPENSE' && isDated;
    const isDatedIncome = cfKind === 'INCOME' && isDated;
    const isRegularDebt = isDebtTransaction(tx);

    if (!isRegularDebt && !isDatedExpense && !isDatedIncome) return;

    const cKey = tx.originalTxId || tx.id;
    if (!cKey || seenDirectConfirmed.has(cKey)) return;
    seenDirectConfirmed.add(cKey);

    const normSigned = isDatedExpense
      ? 1 // You owe
      : isDatedIncome
      ? -1 // Owed to you
      : getNormalizedSignedAmount(tx, myUsername);

    const curr = tx.originalCurrency || 'USD';
    const baseAmt = Math.abs(
      tx.originalAmount !== undefined ? tx.originalAmount : convertForTransaction(tx, Math.abs(tx.signedAmount || 0), 'USD', curr)
    );
    const effAmt = tx.remainingAmount !== undefined ? convertForTransaction(tx, tx.remainingAmount, curr, 'USD') : convertForTransaction(tx, baseAmt, curr, 'USD');
    const effSign = normSigned > 0 ? 1 : -1;
    directConfirmedNetUSD += effSign * effAmt;
    if (normSigned > 0) {
      totalDebtYouOweUSD += effAmt;
    } else {
      totalDebtOwedToYouUSD += effAmt;
    }
  });

  if (effectiveTransactions.length > 0) {
    // When transactions are present, directConfirmedNetUSD is the single authoritative source of truth.
    // If all debts/dated obligations are settled, directConfirmedNetUSD is exactly 0.00!
    netDebtPositionUSD = Math.round(directConfirmedNetUSD * 100) / 100;
  } else {
    // Fallback only if no transactions exist in ledger yet
    let fallbackContactNet = 0;
    const seenContactNames = new Set<string>();
    effectiveContacts.forEach((c) => {
      const cClean = cleanUsername(c.name || c.username);
      if (cClean && seenContactNames.has(cClean)) return;
      if (cClean) seenContactNames.add(cClean);
      fallbackContactNet += (c.netBalanceUSD ?? 0);
    });
    netDebtPositionUSD = Math.round(fallbackContactNet * 100) / 100;
  }

  // Calculate pending net debts waiting for confirmation/approval (strictly deduplicated so multiple revisions never accumulate)
  let pendingNetDebtUSD = 0;
  const seenPendingTxKeys = new Set<string>();
  const peerPendingMap = new Map<string, Transaction>();

  // 1. Gather all confirmed transaction IDs and confirmed peer identifiers
  const confirmedTxKeys = new Set<string>();
  const confirmedPeerKeys = new Set<string>();

  effectiveTransactions.forEach((tx) => {
    if (tx.status === 'CONFIRMED' && !tx.settled && !tx.isDirectCashflow) {
      if (tx.id) confirmedTxKeys.add(tx.id);
      if (tx.originalTxId) confirmedTxKeys.add(tx.originalTxId);
      const peerA = String(tx.targetUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const peerB = String(tx.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const peerC = String(tx.contactName || '').toLowerCase().trim().replace(/^@+/, '');
      if (peerA) confirmedPeerKeys.add(peerA);
      if (peerB) confirmedPeerKeys.add(peerB);
      if (peerC) confirmedPeerKeys.add(peerC);
      if (tx.contactId) confirmedPeerKeys.add(tx.contactId.toLowerCase().trim());

      // Map through contacts so contact name and contact id are in confirmedPeerKeys
      const matchedC = effectiveContacts.find((c) => {
        const cName = String(c.name || '').toLowerCase().trim().replace(/^@+/, '');
        const cUsername = String(c.username || '').toLowerCase().trim().replace(/^@+/, '');
        const cId = String(c.id || '').toLowerCase().trim();
        return (
          (tx.contactId && cId === tx.contactId.toLowerCase().trim()) ||
          (peerA && (cName === peerA || cUsername === peerA)) ||
          (peerB && (cName === peerB || cUsername === peerB)) ||
          (peerC && (cName === peerC || cUsername === peerC))
        );
      });
      if (matchedC) {
        if (matchedC.id) confirmedPeerKeys.add(matchedC.id.toLowerCase().trim());
        if (matchedC.name) confirmedPeerKeys.add(matchedC.name.toLowerCase().trim().replace(/^@+/, ''));
      }
    }
  });

  effectiveTransactions.forEach((tx) => {
    if (tx.status === 'PENDING_APPROVAL' && isDebtTransaction(tx)) {
      const canonicalKey = tx.originalTxId || tx.id;
      if (!canonicalKey || seenPendingTxKeys.has(canonicalKey)) return;

      // If this transaction or its original ID has already been confirmed, it is no longer pending!
      if (
        confirmedTxKeys.has(canonicalKey) ||
        (tx.id && confirmedTxKeys.has(tx.id)) ||
        (tx.originalTxId && confirmedTxKeys.has(tx.originalTxId))
      ) {
        return;
      }

      // Canonical peer normalization: map peer through contacts list or normalize target/sender/contactName
      const targetClean = String(tx.targetUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const senderClean = String(tx.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const contactNameClean = String(tx.contactName || '').toLowerCase().trim().replace(/^@+/, '');
      const contactIdClean = String(tx.contactId || '').toLowerCase().trim();

      // Determine the counterparty (who is NOT the active user)
      let peerIdentifier = '';
      if (targetClean && targetClean !== myUsername && targetClean !== myId) {
        peerIdentifier = targetClean;
      } else if (senderClean && senderClean !== myUsername && senderClean !== myId) {
        peerIdentifier = senderClean;
      } else if (contactNameClean && contactNameClean !== myUsername && contactNameClean !== myId) {
        peerIdentifier = contactNameClean;
      }

      const matchedContact = contacts.find((c) => {
        const cName = String(c.name || '').toLowerCase().trim().replace(/^@+/, '');
        const cUsername = String(c.username || '').toLowerCase().trim().replace(/^@+/, '');
        const cId = String(c.id || '').toLowerCase().trim();
        return (
          (contactIdClean && cId === contactIdClean) ||
          (peerIdentifier && (cName === peerIdentifier || cUsername === peerIdentifier)) ||
          (targetClean && (cName === targetClean || cUsername === targetClean)) ||
          (senderClean && (cName === senderClean || cUsername === senderClean)) ||
          (contactNameClean && (cName === contactNameClean || cUsername === contactNameClean))
        );
      });

      const peerKey = (matchedContact && matchedContact.name ? matchedContact.name.toLowerCase().trim().replace(/^@+/, '') : '') ||
        peerIdentifier ||
        targetClean ||
        senderClean ||
        contactNameClean ||
        contactIdClean ||
        canonicalKey;

      // If a confirmed debt already exists for this peer, skip any pending draft for this peer
      if (
        confirmedPeerKeys.has(peerKey) ||
        (peerIdentifier && confirmedPeerKeys.has(peerIdentifier)) ||
        (targetClean && confirmedPeerKeys.has(targetClean)) ||
        (senderClean && confirmedPeerKeys.has(senderClean)) ||
        (contactNameClean && confirmedPeerKeys.has(contactNameClean)) ||
        (contactIdClean && confirmedPeerKeys.has(contactIdClean)) ||
        (matchedContact && (confirmedPeerKeys.has(matchedContact.id.toLowerCase().trim()) || confirmedPeerKeys.has(matchedContact.name.toLowerCase().trim().replace(/^@+/, ''))))
      ) {
        return;
      }

      seenPendingTxKeys.add(canonicalKey);
      if (tx.id) seenPendingTxKeys.add(tx.id);
      if (tx.originalTxId) seenPendingTxKeys.add(tx.originalTxId);

      // Group by peer contact so that if multiple pending debt edits/revisions between the same two users exist, ONLY the single newest revision is taken
      const existingPeerTx = peerPendingMap.get(peerKey);
      if (existingPeerTx) {
        const txTime = tx.updatedAt ? new Date(tx.updatedAt).getTime() : (tx.date ? new Date(tx.date).getTime() : 0);
        const existingTime = existingPeerTx.updatedAt
          ? new Date(existingPeerTx.updatedAt).getTime()
          : (existingPeerTx.date ? new Date(existingPeerTx.date).getTime() : 0);
        if (txTime >= existingTime) {
          peerPendingMap.set(peerKey, tx);
        }
      } else {
        peerPendingMap.set(peerKey, tx);
      }
    }
  });

  peerPendingMap.forEach((tx) => {
    const curr = tx.originalCurrency || 'USD';
    const baseAmt = tx.originalAmount !== undefined ? convertForTransaction(tx, Math.abs(tx.originalAmount), curr, 'USD') : Math.abs(tx.signedAmount || 0);
    const effAmt = tx.remainingAmount !== undefined ? convertForTransaction(tx, tx.remainingAmount, curr, 'USD') : baseAmt;
    const normSigned = getNormalizedSignedAmount(tx, myUsername);
    if (normSigned > 0) {
      pendingNetDebtUSD += effAmt;
    } else if (normSigned < 0) {
      pendingNetDebtUSD -= effAmt;
    }
  });

  // Calculate total cash inflows and outflows strictly from physical cash movements (direct income/expenses without active due date, or collected dated repayments), ignoring pending/unapproved debts
  let totalCashInflowUSD = 0;
  let totalCashOutflowUSD = 0;
  effectiveTransactions.forEach((tx) => {
    if (tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy) || tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') return;
    const cfKind = getTransactionCashflowKind(tx);
    if (tx.isDirectCashflow || cfKind !== null) {
      const curr = (tx.originalCurrency || 'USD') as CurrencyCode;
      const isDated = hasTransactionDueDate(tx);
      const isExpKind = cfKind === 'EXPENSE' || (!cfKind && tx.signedAmount < 0);
      if (isDated) {
        if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
          for (const rep of tx.repaymentHistory) {
            const repAmt = getRepaymentCreditInDebtCurrency(rep, curr, tx);
            const repBase = convertForTransaction(tx, repAmt, curr, 'USD');
            if (isExpKind) {
              totalCashOutflowUSD += repBase;
            } else {
              totalCashInflowUSD += repBase;
            }
          }
          return;
        }
        if (!isTransactionSettled(tx)) return;
      }
      const amtBase = tx.originalAmount !== undefined ? convertForTransaction(tx, Math.abs(tx.originalAmount), curr, 'USD') : Math.abs(tx.signedAmount || 0);
      if (isExpKind) {
        totalCashOutflowUSD += amtBase;
      } else {
        totalCashInflowUSD += amtBase;
      }
    }
  });

  // 2. Active Wallet Cash (Physical cash in hand - stays raw and unaffected by top currency view!):
  const activeWalletCash = typeof currentWalletCash === 'number' ? currentWalletCash : (currentWalletCashUSD ?? 0);
  const walletCashInBaseUSD = convertToBase(activeWalletCash, walletCurrency);

  // 3. Real Net Worth = Cash in hand minus debts you owe to people
  const trueNetWorthUSD = walletCashInBaseUSD - netDebtPositionUSD;

  const isNetOwe = netDebtPositionUSD > 0.01;
  const isNetOwed = netDebtPositionUSD < -0.01;

  const handleSyncRates = async () => {
    setIsSyncingRates(true);
    const res = await syncRealExchangeRates(true);
    setIsSyncingRates(false);
    if (res.success) {
      onShowToast(t.ratesUpdated);
    } else {
      onShowToast(t.ratesOutdatedWarning);
    }
  };


  const secondaryRate = getExchangeRateFromUSD(secondaryCurrency);

  return (
    <header className="space-y-4">
      {/* Top Navbar */}
      <div className="flex items-center justify-between gap-1 sm:gap-2 pb-1.5 md:pb-2.5 border-b border-slate-200/80 dark:border-slate-800/80">
        {/* Brand Logo & Name (Mobile & Tablet, or Desktop when sidebar is absent) */}
        <div className={`flex items-center gap-1.5 sm:gap-2 flex-shrink-0 min-w-0 ${hideBrandOnDesktop ? 'lg:hidden' : ''}`}>
          <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-xl bg-[linear-gradient(135deg,#3b82f6_0%,#1d4ed8_50%,#10b981_50%,#047857_100%)] flex items-center justify-center text-yellow-300 flex-shrink-0 shadow-xs overflow-hidden">
            <Scale className="w-3.5 h-3.5 sm:w-4 sm:h-4 stroke-[2.3] drop-shadow-[0_1px_1.5px_rgba(15,23,42,0.45)]" />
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

        {/* Desktop Active Section Heading (Replaces duplicate logo when sidebar is visible) */}
        {hideBrandOnDesktop && (
          <div className="hidden lg:flex flex-col min-w-0">
            <h1 className="text-lg xl:text-xl font-extrabold tracking-tight text-slate-900 dark:text-white leading-tight truncate">
              {desktopTitle || t.appName}
            </h1>
            {desktopSubtitle && (
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium truncate">
                {desktopSubtitle}
              </p>
            )}
          </div>
        )}

        {/* Right Controls: Notification Bell, Privacy Eye, Theme, Language & Currency */}
        <div className="flex items-center gap-1 sm:gap-1.5 md:gap-2 flex-shrink-0">
          {/* Notification Bell Button */}
          {onOpenNotifications && (
            <button
              type="button"
              onClick={onOpenNotifications}
              className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl border bg-white dark:bg-[#121721] hover:bg-slate-100 dark:hover:bg-slate-800 border-slate-200/90 dark:border-slate-800 transition-all active:scale-95 cursor-pointer relative flex-shrink-0 flex items-center justify-center"
              title={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications & Alerts'}
              aria-label={isArabic ? 'الإشعارات والتنبيهات' : 'Notifications & Alerts'}
            >
              <Bell
                className={`w-4.5 h-4.5 sm:w-5 sm:h-5 stroke-[2] ${
                  unreadNotificationsCount > 0
                    ? 'text-yellow-500 dark:text-yellow-400'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                }`}
              />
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
              className="h-7 sm:h-8 appearance-none bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800 text-[10px] sm:text-[11px] font-mono font-bold text-slate-800 dark:text-slate-200 pl-1.5 pr-4 rtl:pl-4 rtl:pr-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors focus:outline-none focus:border-slate-400 dark:focus:border-slate-600 shadow-xs cursor-pointer text-center"
            >
              {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 font-mono">
                  {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                </option>
              ))}
            </select>
            <span className="pointer-events-none absolute right-1 rtl:right-auto rtl:left-1 top-1/2 -translate-y-1/2 text-[7px] text-slate-400">
              ▼
            </span>
          </div>
        </div>
      </div>

      {/* Tablet Horizontal Navigation Slot (768px - 1023px) */}
      {tabletNav}

      {/* Financial Overview Cards Grid - Only rendered on Contacts & Balances page! */}
      {showBalanceCards && (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 md:gap-4">
        {/* CARD 1: ACTIVE WALLET CASH (Physical cash in pocket that NEVER changes when switching app currency) */}
        <div className="p-4 md:p-5 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 shadow-xs dark:shadow-md flex flex-col justify-between relative overflow-hidden transition-colors">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-400 flex items-center gap-1.5 flex-wrap">
                <Wallet className="w-3.5 h-3.5 text-slate-500 dark:text-slate-300" />
                <span>{t.activeWalletTitle}</span>
              </span>

              {/* Direct Currency Selector for Wallet */}
              <div className="relative flex items-center flex-shrink-0">
                <select
                  value={walletCurrency}
                  onChange={(e) => onWalletCurrencyChange(e.target.value as CurrencyCode)}
                  dir="ltr"
                  className="w-[68px] appearance-none bg-slate-50 dark:bg-[#0D1118]/80 border border-slate-200 dark:border-slate-800 text-[10px] sm:text-[11px] font-mono font-semibold text-slate-800 dark:text-slate-300 py-0.5 pl-1 pr-3.5 rtl:pl-3.5 rtl:pr-1 rounded-md focus:outline-none focus:border-slate-400 dark:focus:border-slate-700 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-900 transition-colors text-center truncate"
                  title={isArabic ? 'تغيير عملة المحفظة' : 'Change wallet currency'}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>
                <span className="pointer-events-none absolute right-1 rtl:right-auto rtl:left-1 top-1/2 -translate-y-1/2 text-[6px] text-slate-400">
                  ▼
                </span>
              </div>
            </div>

            <div>
              <div className="flex items-baseline gap-2 pt-1">
                {/* Exact Cash in Hand: DOES NOT MULTIPLY OR CHANGE WHEN TOP CURRENCY SWITCHES */}
                <span className={`text-2xl sm:text-3xl font-extrabold font-mono tracking-tight tabular-nums ${
                  activeWalletCash < -0.00001 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-950 dark:text-white'
                }`}>
                  {isLoadingBalance ? (
                    <HeaderBalanceSkeleton className="h-8 sm:h-9 w-32" />
                  ) : hideBalances ? (
                    '••••••'
                  ) : (
                    formatRawInCurrency(activeWalletCash, walletCurrency, isArabic)
                  )}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-1 leading-relaxed">
                {t.activeWalletSub}
              </p>
            </div>
          </div>

          {/* SMART REAL-RATE SECONDARY CURRENCY COUNTER (Calculates what this exact cash is worth in another currency via real web rate!) */}
          <div className="mt-3 p-2.5 rounded-xl bg-slate-50/80 dark:bg-zinc-950/70 border border-slate-200/90 dark:border-zinc-800 space-y-1.5">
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
                  className="bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-[9px] sm:text-[10px] font-mono font-bold text-slate-800 dark:text-zinc-300 py-0.5 px-1 rounded-md focus:outline-none cursor-pointer shadow-xs"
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
              <span className={`text-base sm:text-lg font-bold font-mono text-slate-900 dark:text-zinc-200 tabular-nums ${isLoadingBalance ? 'shrink-0' : 'truncate min-w-0'}`}>
                {isLoadingBalance ? (
                  <HeaderBalanceSkeleton className="h-5 w-24" />
                ) : hideBalances ? (
                  '••••••'
                ) : (
                  `≈ ${formatCurrencyValue(walletCashInBaseUSD, secondaryCurrency, isArabic)}`
                )}
              </span>
              <div className="flex items-center gap-1.5 flex-shrink-0">
                <span className="text-[10px] text-slate-500 dark:text-zinc-400 font-mono whitespace-nowrap">
                  1 USD = {secondaryRate.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[secondaryCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </span>
              </div>
            </div>

            {/* Stale Exchange Rates Drift Warning Badge */}
            {isRateStale() && (
              <div className="flex items-start gap-1.5 p-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] leading-tight">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500 mt-0.5" />
                <span className="flex-1 font-medium">{getStaleRatesWarning(isArabic)}</span>
              </div>
            )}
          </div>

          {/* Cash flow indicators (Expenses & Returns) */}
          <div className="grid grid-cols-2 gap-2 pt-2.5 mt-2 border-t border-slate-100 dark:border-zinc-800 text-[11px]">
            <div className="flex items-center gap-1 min-w-0 text-slate-700 dark:text-zinc-300">
              <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
              <span className="text-slate-500 dark:text-zinc-400 truncate min-w-0">{isArabic ? 'العوائد (دخل المحفظة):' : 'Income (Wallet Inflow):'}</span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums shrink-0">
                {isLoadingBalance ? (
                  <HeaderBalanceSkeleton className="h-3.5 w-12" />
                ) : hideBalances ? (
                  '••••'
                ) : (
                  `+${formatCurrencyValue(totalCashInflowUSD, currentCurrency, isArabic)}`
                )}
              </span>
            </div>
            <div className="flex items-center gap-1 min-w-0 text-slate-700 dark:text-zinc-300">
              <ArrowUpRight className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 flex-shrink-0" />
              <span className="text-slate-500 dark:text-zinc-400 truncate min-w-0">{isArabic ? 'المصاريف (خرج منها):' : 'Expenses (Wallet Outflow):'}</span>
              <span className="font-semibold text-rose-600 dark:text-rose-400 font-mono tabular-nums shrink-0">
                {isLoadingBalance ? (
                  <HeaderBalanceSkeleton className="h-3.5 w-12" />
                ) : hideBalances ? (
                  '••••'
                ) : (
                  `-${formatCurrencyValue(totalCashOutflowUSD, currentCurrency, isArabic)}`
                )}
              </span>
            </div>
          </div>
        </div>

        {/* CARD 2: OUTSTANDING NET DEBTS */}
        <div className="p-4 md:p-5 rounded-2xl bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-slate-800/80 shadow-xs dark:shadow-md flex flex-col justify-between transition-colors">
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
                {isLoadingBalance ? (
                  <HeaderBalanceSkeleton className="h-8 sm:h-9 w-28" />
                ) : hideBalances ? (
                  '••••••'
                ) : (
                  formatCurrencyValue(netDebtPositionUSD, currentCurrency, isArabic)
                )}
              </span>
              {!isLoadingBalance && (
                <span className="text-xs font-semibold text-slate-700 dark:text-zinc-300">
                  {isNetOwe
                    ? t.youOweInTotal
                    : isNetOwed
                    ? t.youAreOwedInTotal
                    : t.allSettled}
                </span>
              )}
            </div>

            {/* 2 Debt Indicators (Zeroed upon settlement) */}
            <div className="grid grid-cols-2 gap-2 mt-2 pt-2 border-t border-slate-100 dark:border-zinc-800 text-[11px]">
              <div className="flex items-center gap-1 min-w-0 text-slate-700 dark:text-zinc-300">
                <ArrowDownLeft className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 flex-shrink-0" />
                <span className="text-slate-500 dark:text-zinc-400 truncate min-w-0">{isArabic ? 'عليك (أخذت منهم):' : 'You owe (Took from them):'}</span>
                <span className="font-semibold text-rose-600 dark:text-rose-400 font-mono tabular-nums shrink-0">
                  {isLoadingBalance ? (
                    <HeaderBalanceSkeleton className="h-3.5 w-12" />
                  ) : hideBalances ? (
                    '••••'
                  ) : (
                    `+${formatCurrencyValue(totalDebtYouOweUSD, currentCurrency, isArabic)}`
                  )}
                </span>
              </div>
              <div className="flex items-center gap-1 min-w-0 text-slate-700 dark:text-zinc-300">
                <ArrowUpRight className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 flex-shrink-0" />
                <span className="text-slate-500 dark:text-zinc-400 truncate min-w-0">{isArabic ? 'لك (أعطيتهم):' : 'Owed to you (Gave them):'}</span>
                <span className="font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums shrink-0">
                  {isLoadingBalance ? (
                    <HeaderBalanceSkeleton className="h-3.5 w-12" />
                  ) : hideBalances ? (
                    '••••'
                  ) : (
                    `-${formatCurrencyValue(totalDebtOwedToYouUSD, currentCurrency, isArabic)}`
                  )}
                </span>
              </div>
            </div>

            {/* Pending Net Debts (Waiting for counterparty approval) */}
            {!isLoadingBalance && Math.abs(pendingNetDebtUSD) > 0.01 && (
              <div className="flex items-center gap-1.5 mt-2 py-1 px-2.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-300">
                <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 animate-pulse flex-shrink-0" />
                <span className="font-medium">
                  {isArabic ? 'صافي الديون المعلقة (بانتظار الموافقة):' : 'Pending Net Debts (Awaiting Approval):'}
                </span>
                <span className="font-mono font-bold">
                  {hideBalances ? '••••' : formatCurrencyValue(pendingNetDebtUSD, currentCurrency, isArabic)}
                </span>
              </div>
            )}
          </div>

          {/* Bottom stats: True Liquid Net Worth */}
          <div className="pt-2.5 mt-2 border-t border-slate-100 dark:border-zinc-800 text-[11px] flex items-center justify-between text-slate-700 dark:text-zinc-300">
            <span className="text-slate-500 dark:text-zinc-400">{t.netWorthTitle}:</span>
            <span className="font-bold text-slate-900 dark:text-zinc-100 font-mono tabular-nums">
              {isLoadingBalance ? (
                <HeaderBalanceSkeleton className="h-4 w-20" />
              ) : hideBalances ? (
                '••••••'
              ) : (
                formatCurrencyValue(trueNetWorthUSD, currentCurrency, isArabic)
              )}
            </span>
          </div>
        </div>
      </div>
      )}
    </header>
  );
};

