/**
 * FairShare - Smart Expense & Settlement Tracker
 * Full Cross-Platform Implementation: Exact Wallet Cash, Contact Search, Custom Category, Accurate Localization
 */

import React, { useState, useEffect } from 'react';
import { Contact, Transaction, Group, CurrencyCode, NetBalance, Language } from './types';
import { storageService, AppSettings } from './services/storageService';
import { generateWhatsAppSummary } from './utils/smartParser';
import {
  formatCurrencyValue,
  syncRealExchangeRates,
  convertFromBase,
  convertBetweenCurrencies,
} from './utils/currencyRates';
import { TRANSLATIONS } from './utils/translations';

import { Header } from './components/Header';
import { BottomTabBar, MainTab } from './components/BottomTabBar';
import { QuickInputModal } from './components/QuickInputModal';
import { UnifiedExpensesAndGroups } from './components/UnifiedExpensesAndGroups';
import { ContactCardList } from './components/ContactCardList';
import { NewContactModal } from './components/NewContactModal';
import { PWAInstallBanner } from './components/PWAInstallButton';
import { CheckCircle2 } from 'lucide-react';

export default function App() {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    currency: 'USD',
    secondaryCurrency: 'LBP',
    language: 'ar',
    currentWalletCashUSD: 0,
    hapticsEnabled: true,
    theme: 'dark',
  });

  const [activeTab, setActiveTab] = useState<MainTab>('FEED');
  const [isQuickInputOpen, setIsQuickInputOpen] = useState(false);
  const [isNewContactOpen, setIsNewContactOpen] = useState(false);

  const [quickInputPrefill, setQuickInputPrefill] = useState<{
    contactName: string;
    sign: '+' | '-';
  }>({
    contactName: '',
    sign: '+',
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Load persisted state on mount and sync free real exchange rates
  useEffect(() => {
    const loadedContacts = storageService.getContacts();
    const loadedTransactions = storageService.getTransactions();
    const loadedSettings = storageService.getSettings();

    setContacts(loadedContacts);
    setTransactions(loadedTransactions);
    setSettings(loadedSettings);

    // Sync real market rates from free open web endpoint (no api key required)
    syncRealExchangeRates();
  }, []);

  // Update HTML dir and lang based on selected language
  useEffect(() => {
    const isAr = settings.language === 'ar';
    document.documentElement.dir = isAr ? 'rtl' : 'ltr';
    document.documentElement.lang = isAr ? 'ar' : 'en';
  }, [settings.language]);

  // Update HTML class based on selected theme
  useEffect(() => {
    const currentTheme = settings.theme || 'dark';
    if (currentTheme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    }
  }, [settings.theme]);

  const handleToggleTheme = () => {
    const nextTheme: 'dark' | 'light' = settings.theme === 'light' ? 'dark' : 'light';
    const updated = { ...settings, theme: nextTheme };
    setSettings(updated);
    storageService.saveSettings(updated);
    showToast(
      nextTheme === 'dark'
        ? (settings.language === 'ar' ? 'تم تفعيل الوضع الليلي' : 'Dark mode enabled')
        : (settings.language === 'ar' ? 'تم تفعيل الوضع الصباحي' : 'Light mode enabled')
    );
  };

  const lang = settings.language || 'ar';
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyCode = settings.currency || 'USD';

  // Record a new transaction (updates contact balance if debt, and updates wallet cash directly)
  const handleAddTransaction = (
    txData: Omit<Transaction, 'id'>,
    newContactName?: string
  ) => {
    const isDirect = !!txData.isDirectCashflow;

    if (!isDirect) {
      let currentContacts = [...contacts];

      if (newContactName) {
        const newContact: Contact = {
          id: txData.contactId || `c-${Date.now()}`,
          name: newContactName,
          avatarColor: 'bg-emerald-600',
          createdAt: new Date().toISOString(),
          netBalanceUSD: txData.signedAmount,
          totalGivenUSD: txData.signedAmount > 0 ? txData.signedAmount : 0,
          totalPaidUSD: txData.signedAmount < 0 ? Math.abs(txData.signedAmount) : 0,
        };
        currentContacts.push(newContact);
      } else if (txData.contactId) {
        currentContacts = currentContacts.map((c) => {
          if (c.id === txData.contactId || c.name.toLowerCase() === txData.contactName.toLowerCase()) {
            const updatedNet = (c.netBalanceUSD || 0) + txData.signedAmount;
            const updatedGiven = txData.signedAmount > 0 ? (c.totalGivenUSD || 0) + txData.signedAmount : (c.totalGivenUSD || 0);
            const updatedPaid = txData.signedAmount < 0 ? (c.totalPaidUSD || 0) + Math.abs(txData.signedAmount) : (c.totalPaidUSD || 0);
            return {
              ...c,
              netBalanceUSD: updatedNet,
              totalGivenUSD: updatedGiven,
              totalPaidUSD: updatedPaid,
            };
          }
          return c;
        });
      }

      setContacts(currentContacts);
      storageService.saveContacts(currentContacts);
    }

    const newTx: Transaction = {
      ...txData,
      id: `tx-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
    };

    const updatedTxs = [newTx, ...transactions];
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs);

    // Update active wallet cash with the exact cashflow in wallet's currency
    // Both debt payments/receipts and direct expenses/returns impact wallet cash!
    const walletCurr = settings.walletCurrency || 'USD';
    const cashDelta = convertFromBase(txData.signedAmount, walletCurr);
    const updatedWalletCash = (settings.currentWalletCashUSD ?? 0) + cashDelta;
    const updatedSettings = { ...settings, currentWalletCashUSD: updatedWalletCash };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);

    const formatted = formatCurrencyValue(Math.abs(txData.signedAmount), currencyCode, isArabic);
    if (isDirect) {
      if (txData.flowType === 'INCOME') {
        showToast(
          isArabic
            ? `تم تسجيل العوائد بنجاح (+${formatted}) في رصيد الكاش`
            : `Income recorded (+${formatted}) to cash balance`
        );
      } else {
        showToast(
          isArabic
            ? `تم تسجيل المصاريف بنجاح (-${formatted}) من رصيد الكاش`
            : `Expense recorded (-${formatted}) from cash balance`
        );
      }
    } else {
      showToast(
        isArabic
          ? `تم تسجيل المعاملة بنجاح: ${txData.contactName} (${formatted})`
          : `Recorded successfully: ${txData.contactName} (${formatted})`
      );
    }
  };

  // Delete transaction from history feed (NEVER alters contact balance or wallet cash!)
  const handleDeleteTransaction = (id: string) => {
    const updated = transactions.filter((t) => t.id !== id);
    setTransactions(updated);
    storageService.saveTransactions(updated);
    // contacts & wallet cash remain 100% UNTOUCHED!
    showToast(t.txDeletedSuccess);
  };

  // Quick Settle from Contacts page
  const handleQuickSettle = (contact: Contact, netBalance: NetBalance) => {
    if (Math.abs(netBalance.netAmount) <= 0.01) return;

    const balancingSignedAmount = -netBalance.netAmount;

    // Update contact balance to exactly 0.00
    const updatedContacts = contacts.map((c) => {
      if (c.id === contact.id || c.name.toLowerCase() === contact.name.toLowerCase()) {
        return {
          ...c,
          netBalanceUSD: 0,
          totalPaidUSD: balancingSignedAmount < 0 ? (c.totalPaidUSD || 0) + Math.abs(balancingSignedAmount) : (c.totalPaidUSD || 0),
          totalGivenUSD: balancingSignedAmount > 0 ? (c.totalGivenUSD || 0) + balancingSignedAmount : (c.totalGivenUSD || 0),
        };
      }
      return c;
    });

    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts);

    // Update wallet cash with settlement payment
    const updatedWalletCash = (settings.currentWalletCashUSD ?? 0) + balancingSignedAmount;
    const updatedSettings = { ...settings, currentWalletCashUSD: updatedWalletCash };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);

    const settlementTx: Transaction = {
      id: `tx-settle-${Date.now()}`,
      contactId: contact.id,
      contactName: contact.name,
      signedAmount: balancingSignedAmount,
      category: 'Loan & Repayment',
      note: isArabic ? 'تسديد وتصفية كامل الحساب' : 'Full settlement payment',
      date: new Date().toISOString(),
      settled: true,
    };

    const updated = [settlementTx, ...transactions];
    setTransactions(updated);
    storageService.saveTransactions(updated);

    showToast(
      isArabic
        ? `تمت تصفية الحساب مع ${contact.name}! الرصيد متسوي 0.00`
        : `Settled up with ${contact.name}! Balance is now 0.00`
    );
  };

  // WhatsApp share
  const handleShareWhatsApp = (contact: Contact, netBalance: NetBalance) => {
    const text = generateWhatsAppSummary(contact, transactions, netBalance, currencyCode, isArabic);
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text);
      showToast(
        isArabic
          ? `تم نسخ تقرير واتساب الخاص بـ ${contact.name} للحافظة!`
          : `WhatsApp report for ${contact.name} copied!`
      );
    }
  };

  // Reset data
  const handleResetData = () => {
    const fresh = storageService.resetToDefault();
    setContacts(fresh.contacts);
    setTransactions(fresh.transactions);
    setSettings({
      ...settings,
      currentWalletCashUSD: 0,
    });
    storageService.saveSettings({
      ...settings,
      currentWalletCashUSD: 0,
    });
    showToast(t.resetSuccess);
  };

  // Currency change - Requirement 1: The cash number must NEVER change when changing currency!
  const handleCurrencyChange = (code: CurrencyCode) => {
    const oldCurr = settings.currency || 'USD';
    const newSettings: AppSettings = {
      ...settings,
      currency: code,
      walletCurrency: code,
      // currentWalletCashUSD remains exactly untouched!
      secondaryCurrency:
        settings.secondaryCurrency === code ? oldCurr : settings.secondaryCurrency,
    };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
    showToast(
      isArabic ? `تم تحويل العملة إلى ${code}` : `Currency changed to ${code}`
    );
  };

  // Language change
  const handleLanguageChange = (newLang: Language) => {
    const newSettings = { ...settings, language: newLang };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
    showToast(newLang === 'ar' ? 'تم تحويل اللغة إلى العربية' : 'Switched to English');
  };

  // Update physical wallet balance and currency directly (NEVER altered when switching app view currency!)
  const handleUpdateWalletCash = (newCash: number, newCurrency?: CurrencyCode) => {
    const newSettings: AppSettings = {
      ...settings,
      currentWalletCashUSD: newCash,
      ...(newCurrency ? { walletCurrency: newCurrency } : {}),
    };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
    showToast(t.walletUpdated);
  };

  const handleWalletCurrencyChange = (newCurr: CurrencyCode) => {
    const oldCurr = settings.walletCurrency || 'USD';
    if (oldCurr === newCurr) return;

    // Requirement 1: The cash number must NEVER change when changing currency!
    const newSettings: AppSettings = {
      ...settings,
      walletCurrency: newCurr,
      // currentWalletCashUSD remains exactly untouched!
      secondaryCurrency:
        settings.secondaryCurrency === newCurr ? oldCurr : settings.secondaryCurrency,
    };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
  };

  // Update secondary comparison currency
  const handleSecondaryCurrencyChange = (newSec: CurrencyCode) => {
    const newSettings = { ...settings, secondaryCurrency: newSec };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
  };

  // Update Contact Details (name, phone, color, notes)
  const handleUpdateContact = (updatedContact: Contact) => {
    const updatedContacts = contacts.map((c) =>
      c.id === updatedContact.id ? updatedContact : c
    );
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts);

    // If name changed, update transaction references
    const updatedTxs = transactions.map((tx) =>
      tx.contactId === updatedContact.id
        ? { ...tx, contactName: updatedContact.name }
        : tx
    );
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs);

    showToast(t.contactUpdated);
  };

  const handleOpenQuickInputForContact = (contactName: string, defaultSign: '+' | '-') => {
    setQuickInputPrefill({ contactName, sign: defaultSign });
    setIsQuickInputOpen(true);
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">
      {/* Toast Notification Banner */}
      {toastMessage && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 w-11/12 max-w-sm pointer-events-none">
          <div className="px-4 py-2.5 rounded-xl bg-white/95 dark:bg-[#121721]/95 border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-xs shadow-xl dark:shadow-2xl flex items-center gap-2 backdrop-blur-md justify-center text-center">
            <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
            <span>{toastMessage}</span>
          </div>
        </div>
      )}

      {/* Main Container - Optimized for Mobile Screen Fitting */}
      <div className="w-full max-w-md mx-auto px-3.5 pt-3 pb-28 sm:py-5 flex flex-col gap-4 sm:gap-5">
        {/* Header with Exact Wallet Cash, Smart Secondary Currency Counter, and Net Debts */}
        <Header
          currentCurrency={currencyCode}
          onCurrencyChange={handleCurrencyChange}
          walletCurrency={settings.walletCurrency || 'USD'}
          onWalletCurrencyChange={handleWalletCurrencyChange}
          secondaryCurrency={settings.secondaryCurrency || 'LBP'}
          onSecondaryCurrencyChange={handleSecondaryCurrencyChange}
          lang={lang}
          onLanguageChange={handleLanguageChange}
          theme={settings.theme || 'dark'}
          onToggleTheme={handleToggleTheme}
          transactions={transactions}
          contacts={contacts}
          currentWalletCashUSD={settings.currentWalletCashUSD ?? 0}
          onUpdateWalletCash={handleUpdateWalletCash}
          onShowToast={showToast}
        />

        {/* View Switcher: 2 Clean Unified Screens */}
        <main className="space-y-4">
          {/* TAB 1: Unified Activity Feed with Counts on All Filter Pills */}
          {activeTab === 'FEED' && (
            <UnifiedExpensesAndGroups
              transactions={transactions}
              currencyCode={currencyCode}
              lang={lang}
              onDeleteTransaction={handleDeleteTransaction}
            />
          )}

          {/* TAB 2: Contacts with Real-Time Search, Inline Details, and Edit Person */}
          {activeTab === 'CONTACTS' && (
            <ContactCardList
              contacts={contacts}
              transactions={transactions}
              currencyCode={currencyCode}
              lang={lang}
              onQuickSettle={handleQuickSettle}
              onShareWhatsApp={handleShareWhatsApp}
              onAddNewContact={() => setIsNewContactOpen(true)}
              onOpenQuickInputForContact={handleOpenQuickInputForContact}
              onUpdateContact={handleUpdateContact}
            />
          )}
        </main>
      </div>

      {/* Floating PWA Install Banner */}
      <PWAInstallBanner lang={lang} />

      {/* Mobile Bottom Tab Bar (2 Unified Tabs + Floating Quick Input) */}
      <BottomTabBar
        activeTab={activeTab}
        onTabChange={(tab) => setActiveTab(tab)}
        onOpenQuickInput={() => {
          setQuickInputPrefill({ contactName: '', sign: '+' });
          setIsQuickInputOpen(true);
        }}
        lang={lang}
      />

      {/* Quick Input Bottom Sheet with 'Other' Category support */}
      <QuickInputModal
        isOpen={isQuickInputOpen}
        onClose={() => setIsQuickInputOpen(false)}
        contacts={contacts}
        transactions={transactions}
        onAddTransaction={handleAddTransaction}
        currencyCode={currencyCode}
        lang={lang}
        initialContactName={quickInputPrefill.contactName}
        initialSign={quickInputPrefill.sign}
      />

      {/* New Contact Creation Modal */}
      <NewContactModal
        isOpen={isNewContactOpen}
        onClose={() => setIsNewContactOpen(false)}
        onAddContact={(newContact) => {
          const updated = [...contacts, newContact];
          setContacts(updated);
          storageService.saveContacts(updated);
          showToast(
            isArabic ? `تمت إضافة ${newContact.name}` : `Added ${newContact.name}`
          );
        }}
        lang={lang}
      />
    </div>
  );
}
