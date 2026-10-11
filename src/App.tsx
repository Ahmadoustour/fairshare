/**
 * FairShare - Smart Expense & Settlement Tracker
 * Full Cross-Platform Implementation: Exact Wallet Cash, Contact Search, Custom Category, Accurate Localization
 */

import React, { useState, useEffect } from 'react';
import { Contact, Transaction, Group, CurrencyCode, NetBalance, Language, UserAccount, AppSyncMode } from './types';
import { storageService, AppSettings, SecurityConfig } from './services/storageService';
import { offlineVaultService } from './services/offlineVaultService';
import { generateWhatsAppSummary } from './utils/smartParser';
import {
  formatCurrencyValue,
  syncRealExchangeRates,
  convertFromBase,
  convertBetweenCurrencies,
} from './utils/currencyRates';
import { TRANSLATIONS, formatAccountName, translateServerMessage } from './utils/translations';

import { Header } from './components/Header';
import { BottomTabBar, MainTab } from './components/BottomTabBar';
import { QuickInputModal } from './components/QuickInputModal';
import { UnifiedExpensesAndGroups } from './components/UnifiedExpensesAndGroups';
import { ContactCardList } from './components/ContactCardList';
import { NewContactModal } from './components/NewContactModal';
import { PWAInstallBanner } from './components/PWAInstallButton';
import { SecurityLockScreen } from './components/SecurityLockScreen';
import { VerificationConfirmModal } from './components/VerificationConfirmModal';
import { SettleConfirmModal } from './components/SettleConfirmModal';
import { AccountSecurityView } from './components/AccountSecurityView';
import { AuthScreen } from './components/AuthScreen';
import { PendingOnlineBanner } from './components/PendingOnlineBanner';
import { apiService, AuthUser, findLocalRegisteredUser, removeLocalCredential, freeEmailFromLocalRegistries } from './services/apiService';
import { areEmailsEqual } from './utils/canonicalEmail';
import { CheckCircle2, AlertCircle } from 'lucide-react';

export default function App() {
  const [authUser, setAuthUser] = useState<AuthUser | null>(() => {
    const session = apiService.getCurrentSession();
    return session ? session.user : null;
  });

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<UserAccount[]>([]);
  const [activeAccount, setActiveAccount] = useState<UserAccount>(() => {
    const session = apiService.getCurrentSession();
    if (session?.user) {
      return {
        id: session.user.id,
        name: session.user.name || session.user.username,
        username: session.user.username,
        email: session.user.email,
        phone: session.user.phone || '',
        age: session.user.age,
        avatarColor: session.user.avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: session.user.createdAt || new Date().toISOString(),
        mode: session.user.emailVerified ? 'ONLINE' : 'OFFLINE',
        isCurrent: true,
      };
    }
    const saved = storageService.getActiveAccount();
    if (saved && saved.id !== 'acc_main') return saved;
    return {
      id: 'acc_current',
      name: 'حسابي',
      phone: '',
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'OFFLINE',
      isCurrent: true,
    };
  });
  const [verificationModalState, setVerificationModalState] = useState<{
    isOpen: boolean;
    transaction: Transaction | null;
    actionType: 'CONFIRM' | 'REJECT';
  }>({
    isOpen: false,
    transaction: null,
    actionType: 'CONFIRM',
  });
  const [singleTxToSettle, setSingleTxToSettle] = useState<Transaction | null>(null);
  const [settings, setSettings] = useState<AppSettings>({
    currency: 'USD',
    secondaryCurrency: 'LBP',
    language: 'ar',
    currentWalletCashUSD: 0,
    hapticsEnabled: true,
    theme: 'dark',
    security: {
      isEnabled: false,
      method: 'none',
      pinCode: '',
      patternPath: [],
      biometricsEnabled: false,
      hideBalances: false,
    },
  });

  // Default initial screen is strictly 'CONTACTS' (الأشخاص والأرصدة) as requested!
  const [activeTab, setActiveTab] = useState<MainTab>('CONTACTS');
  const [autoOpenVerifyEmail, setAutoOpenVerifyEmail] = useState(false);
  const [isQuickInputOpen, setIsQuickInputOpen] = useState(false);
  const [isNewContactOpen, setIsNewContactOpen] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  const [quickInputPrefill, setQuickInputPrefill] = useState<{
    contactName: string;
    sign: '+' | '-';
  }>({
    contactName: '',
    sign: '+',
  });

  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    const translated = translateServerMessage(msg, settings.language);
    setToastMessage(translated || msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  // Load persisted state on mount and sync free real exchange rates
  useEffect(() => {
    // 1. Request persistent phone storage to prevent OS eviction
    offlineVaultService.requestPersistentStorage();

    // 2. Check and auto-restore from hidden secret vault if reinstalled or wiped
    offlineVaultService.checkAndAutoRestore().then((vaultRes) => {
      if (vaultRes.restored && vaultRes.details) {
        const loadedAccounts = storageService.getAccounts();
        const loadedActiveAccount = storageService.getActiveAccount();
        setAccounts(loadedAccounts);
        if (loadedActiveAccount) {
          setActiveAccount(loadedActiveAccount);

          const loadedSettings = storageService.getSettings();
          const loadedContacts = storageService.getContacts(loadedActiveAccount.id, loadedActiveAccount.mode);
          const loadedTransactions = storageService.getTransactions(loadedActiveAccount.id, loadedActiveAccount.mode);
          const loadedWalletCash = storageService.getWalletCash(loadedActiveAccount.id, loadedActiveAccount.mode);

          setContacts(loadedContacts);
          setTransactions(loadedTransactions);
          setSettings({
            ...loadedSettings,
            currentWalletCashUSD: loadedWalletCash,
          });

          showToast(
            loadedSettings.language === 'ar'
              ? `✓ تم استعادة بياناتك الأوفلاين تلقائياً من الملف السري المخفي (${vaultRes.details.transactionsRestored} معاملة، ${vaultRes.details.contactsRestored} صديق)`
              : `✓ Restored offline data from secret vault (${vaultRes.details.transactionsRestored} transactions, ${vaultRes.details.contactsRestored} contacts)`
          );
        }
      }
    }).catch(() => {});

    let loadedAccounts = storageService.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );
    let loadedActiveAccount = storageService.getActiveAccount();
    if (authUser) {
      // If user is authenticated, ensure any placeholder dummy accounts are completely eliminated
      loadedAccounts = loadedAccounts.filter(
        (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
      );
      const userAccIndex = loadedAccounts.findIndex((a) => a.id === authUser.id);
      if (userAccIndex === -1) {
        const userAcc: UserAccount = {
          id: authUser.id,
          name: authUser.name || authUser.username,
          username: authUser.username,
          email: authUser.email,
          phone: authUser.phone || '',
          age: authUser.age,
          avatarColor: authUser.avatarColor || 'from-emerald-500 to-teal-600',
          createdAt: authUser.createdAt || new Date().toISOString(),
          mode: authUser.emailVerified ? 'ONLINE' : 'OFFLINE',
          isCurrent: true,
        };
        // Ensure only valid user profiles are kept on mount, eliminating any second dummy accounts
        const validProfiles = loadedAccounts.filter((a) => a && (a.username || a.email));
        loadedAccounts = validProfiles.length === 0 ? [userAcc] : [userAcc, ...validProfiles];
        loadedActiveAccount = userAcc;
      } else {
        loadedAccounts[userAccIndex] = {
          ...loadedAccounts[userAccIndex],
          name: authUser.name || authUser.username,
          username: authUser.username || loadedAccounts[userAccIndex].username,
          email: authUser.email || loadedAccounts[userAccIndex].email,
          phone: authUser.phone || loadedAccounts[userAccIndex].phone,
          age: authUser.age ?? loadedAccounts[userAccIndex].age,
          avatarColor: authUser.avatarColor || loadedAccounts[userAccIndex].avatarColor,
        };
        loadedActiveAccount = loadedAccounts[userAccIndex];
      }
      const activeId = loadedActiveAccount.id;
      const finalAccounts = loadedAccounts.map((a) => ({ ...a, isCurrent: a.id === activeId }));
      storageService.saveAccounts(finalAccounts);
      storageService.setActiveAccount(activeId);
      loadedAccounts = finalAccounts;
    }
    setAccounts(loadedAccounts);
    if (loadedActiveAccount) {
      setActiveAccount(loadedActiveAccount);
    }

    const currentAcc = loadedActiveAccount || {
      id: authUser?.id || 'acc_current',
      name: authUser?.name || 'حسابي',
      phone: authUser?.phone || '',
      avatarColor: authUser?.avatarColor || 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'ONLINE',
      isCurrent: true,
    };

    const loadedSettings = storageService.getSettings();
    const loadedContacts = storageService.getContacts(currentAcc.id, currentAcc.mode);
    const loadedTransactions = storageService.getTransactions(currentAcc.id, currentAcc.mode);
    const loadedWalletCash = storageService.getWalletCash(currentAcc.id, currentAcc.mode);

    setContacts(loadedContacts);
    setTransactions(loadedTransactions);
    setSettings({
      ...loadedSettings,
      currentWalletCashUSD: loadedWalletCash,
    });

    if (loadedSettings.security?.isEnabled) {
      setIsLocked(true);
    }

    // Ensure hidden vault is synced with current data
    offlineVaultService.syncToVault().catch(() => {});

    // Sync real market rates from free open web endpoint (no api key required)
    syncRealExchangeRates().catch(() => {});

    // Sync fresh user state from Firestore / Server (e.g. emailVerified, preferredCurrency, walletCash)
    apiService.refreshSessionUser().then((fresh) => {
      if (fresh) {
        setAuthUser(fresh);
        if (typeof fresh.walletCash === 'number') {
          storageService.saveWalletCash(fresh.walletCash, currentAcc.id, currentAcc.mode);
          setSettings((prev) => ({ ...prev, currentWalletCashUSD: fresh.walletCash ?? 0 }));
        }
        if (fresh.preferredCurrency) {
          setSettings((prev) => {
            const next = {
              ...prev,
              currency: fresh.preferredCurrency || prev.currency,
              walletCurrency: fresh.walletCurrency || prev.walletCurrency || fresh.preferredCurrency,
              secondaryCurrency: fresh.secondaryCurrency || prev.secondaryCurrency,
            };
            storageService.saveSettings(next);
            return next;
          });
        }
      }
    }).catch(() => {});

    // Also pull latest records and wallet cash from server if authenticated
    if (authUser) {
      apiService.restoreLedger({
        userId: authUser.id,
        accountId: currentAcc.id,
        mode: currentAcc.mode,
      }).then((res) => {
        if (res.success) {
          if (typeof res.walletCash === 'number') {
            storageService.saveWalletCash(res.walletCash, currentAcc.id, currentAcc.mode);
            setSettings((prev) => ({ ...prev, currentWalletCashUSD: res.walletCash ?? 0 }));
          }
          if (res.hasData) {
            if (res.contacts && res.contacts.length > 0) {
              setContacts(res.contacts);
              storageService.saveContacts(res.contacts, currentAcc.id, currentAcc.mode);
            }
            if (res.transactions && res.transactions.length > 0) {
              setTransactions(res.transactions);
              storageService.saveTransactions(res.transactions, currentAcc.id, currentAcc.mode);
            }
          }
        }
      }).catch(() => {});
    }
  }, []);

  // Enforce: Prevent using ONLINE mode if user email is not verified
  useEffect(() => {
    if (activeAccount?.mode === 'ONLINE' && (!authUser || !authUser.emailVerified)) {
      const downgraded = storageService.updateAccount(activeAccount.id, { mode: 'OFFLINE' });
      if (downgraded) {
        setActiveAccount(downgraded);
        setAccounts(storageService.getAccounts());
        loadAccountLedger(downgraded);
      }
    }
  }, [authUser?.emailVerified, activeAccount?.id, activeAccount?.mode]);

  // Helper to dynamically switch and isolate ledgers per account and per mode
  const loadAccountLedger = (acc: UserAccount | null | undefined) => {
    if (!acc || !acc.id) return;
    const accContacts = storageService.getContacts(acc.id, acc.mode);
    const accTxs = storageService.getTransactions(acc.id, acc.mode);
    const accCash = storageService.getWalletCash(acc.id, acc.mode);

    setContacts(accContacts);
    setTransactions(accTxs);
    setSettings((prev) => ({
      ...prev,
      currentWalletCashUSD: accCash,
    }));

    if (authUser) {
      apiService.restoreLedger({
        userId: authUser.id,
        accountId: acc.id,
        mode: acc.mode,
      }).then((res) => {
        if (res.success && res.hasData) {
          if (res.transactions && res.transactions.length > 0) {
            setTransactions(res.transactions);
            storageService.saveTransactions(res.transactions, acc.id, acc.mode);
          }
          if (res.contacts && res.contacts.length > 0) {
            setContacts(res.contacts);
            storageService.saveContacts(res.contacts, acc.id, acc.mode);
          }
          if (typeof res.walletCash === 'number') {
            const freshCash = res.walletCash;
            storageService.saveWalletCash(freshCash, acc.id, acc.mode);
            setSettings((prev) => ({
              ...prev,
              currentWalletCashUSD: freshCash,
            }));
          }
          if (res.currency || res.walletCurrency || res.secondaryCurrency) {
            setSettings((prev) => {
              const next = {
                ...prev,
                currency: res.currency || prev.currency,
                walletCurrency: res.walletCurrency || prev.walletCurrency,
                secondaryCurrency: res.secondaryCurrency || prev.secondaryCurrency,
              };
              storageService.saveSettings(next);
              return next;
            });
          }
        }
      });
    }
  };

  // Background sync for online mode to receive transactions and status updates in real time
  useEffect(() => {
    if (activeAccount.mode !== 'ONLINE' || !authUser) return;

    const interval = setInterval(async () => {
      const res = await apiService.restoreLedger({
        userId: authUser.id,
        accountId: activeAccount.id,
        mode: 'ONLINE',
      });
      if (res.success) {
        // Real-time synchronization of wallet cash balance across browsers
        if (typeof res.walletCash === 'number' && res.walletCash !== settings.currentWalletCashUSD) {
          storageService.saveWalletCash(res.walletCash, activeAccount.id, activeAccount.mode);
          setSettings((prev) => ({ ...prev, currentWalletCashUSD: res.walletCash! }));
        }

        if (res.hasData && Array.isArray(res.transactions)) {
          const newTxs = res.transactions;
          const lengthChanged = newTxs.length !== transactions.length;
          const statusChanged = newTxs.some((ntx) => {
            const match = transactions.find((otx) => otx.id === ntx.id);
            return match && match.status !== ntx.status;
          });

          if (lengthChanged || statusChanged) {
            // If a pending transaction just got confirmed or rejected by the other party, notify the user!
            newTxs.forEach((ntx) => {
              const match = transactions.find((otx) => otx.id === ntx.id);
              if (match && match.status === 'PENDING_APPROVAL' && ntx.status === 'CONFIRMED') {
                showToast(
                  settings.language === 'ar'
                    ? `✓ تم تأكيد واعتماد المعاملة المالية رسمياً من الطرف الآخر (${Math.abs(ntx.originalAmount || ntx.signedAmount)} ${ntx.originalCurrency || 'USD'})!`
                    : `✓ Transaction confirmed by counterparty!`
                );
              } else if (match && match.status === 'PENDING_APPROVAL' && ntx.status === 'REJECTED') {
                showToast(
                  settings.language === 'ar'
                    ? `✕ قام الطرف الآخر برفض المعاملة المالية${ntx.rejectionReason ? `: "${ntx.rejectionReason}"` : ''}`
                    : `✕ Transaction rejected by counterparty`
                );
              }
            });

            setTransactions(newTxs);
            storageService.saveTransactions(newTxs, activeAccount.id, 'ONLINE');
            if (Array.isArray(res.contacts) && res.contacts.length > 0) {
              setContacts(res.contacts);
              storageService.saveContacts(res.contacts, activeAccount.id, 'ONLINE');
            }
          }
        }
      }
    }, 4500);

    return () => clearInterval(interval);
  }, [activeAccount.mode, activeAccount.id, authUser, transactions, settings.language]);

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

  // Synchronize ledger (contacts, transactions, wallet cash, currencies) to cloud & server
  const syncCurrentLedger = (
    updatedContacts: Contact[] = contacts,
    updatedTransactions: Transaction[] = transactions,
    updatedCash: number = settings.currentWalletCashUSD ?? 0,
    currentSettings: AppSettings = settings
  ) => {
    if (authUser) {
      apiService.backupLedger({
        userId: authUser.id,
        accountId: activeAccount.id,
        mode: activeAccount.mode,
        contacts: updatedContacts,
        transactions: updatedTransactions,
        walletCash: updatedCash,
        currency: currentSettings.currency || 'USD',
        walletCurrency: currentSettings.walletCurrency || 'USD',
        secondaryCurrency: currentSettings.secondaryCurrency || 'LBP',
      }).catch((e) => console.warn('[Backup ledger warning]', e));
    }
  };

  // Synchronize user accounts list to server & Firestore
  const syncUserAccounts = (updatedAccounts: UserAccount[]) => {
    if (authUser) {
      apiService.saveUserAccounts(authUser.id, updatedAccounts).catch(() => {});
    }
  };

  // Record a new transaction (updates contact balance if debt, and updates wallet cash directly)
  const handleAddTransaction = (
    txData: Omit<Transaction, 'id'>,
    newContactName?: string
  ) => {
    const isDirect = !!txData.isDirectCashflow;
    let currentContacts = [...contacts];

    if (!isDirect) {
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
      storageService.saveContacts(currentContacts, activeAccount.id, activeAccount.mode);
    }

    const isOnline = activeAccount.mode === 'ONLINE';

    const newTx: Transaction = {
      ...txData,
      id: `tx-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      mode: isOnline ? 'ONLINE' : 'OFFLINE',
      status: isOnline ? 'PENDING_APPROVAL' : 'CONFIRMED',
      initiatedBy: activeAccount.name,
      isImmutable: false,
    };

    const updatedTxs = [newTx, ...transactions];
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);

    // Update active wallet cash with the exact cashflow in wallet's currency
    // Both debt payments/receipts and direct expenses/returns impact wallet cash!
    const walletCurr = settings.walletCurrency || 'USD';
    const cashDelta = convertFromBase(txData.signedAmount, walletCurr);
    const updatedWalletCash = (settings.currentWalletCashUSD ?? 0) + cashDelta;
    const updatedSettings = { ...settings, currentWalletCashUSD: updatedWalletCash };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(currentContacts, updatedTxs, updatedWalletCash);

    const formatted = formatCurrencyValue(Math.abs(txData.signedAmount), currencyCode, isArabic);
    if (isOnline) {
      if (authUser) {
        apiService.createOnlineTransaction({
          senderUserId: authUser.id,
          senderUsername: authUser.username,
          senderName: activeAccount.name,
          targetUsername: newTx.targetUsername || newTx.contactName,
          transaction: newTx,
        }).then((res) => {
          if (res.success && res.message) {
            showToast(res.message);
          }
        });
      } else {
        showToast(
          isArabic
            ? `تم إرسال القيد (${formatted}) وبانتظار تأكيد وصحة المعلومات من الطرف الآخر`
            : `Online entry sent (+${formatted}) - awaiting peer verification`
        );
      }
    } else if (isDirect) {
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
    const tx = transactions.find((t) => t.id === id);
    if (tx?.isImmutable || (tx?.mode === 'ONLINE' && tx?.status === 'CONFIRMED')) {
      showToast(
        isArabic
          ? 'عذراً! لا يمكن حذف المعاملات المؤكدة في وضع الأونلاين لحماية النزاهة المالية'
          : 'Cannot delete verified online transactions'
      );
      return;
    }
    const updated = transactions.filter((t) => t.id !== id);
    setTransactions(updated);
    storageService.saveTransactions(updated, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(contacts, updated);
    // contacts & wallet cash remain 100% UNTOUCHED!
    showToast(t.txDeletedSuccess);
  };

  // Quick Settle from Contacts page
  const handleQuickSettle = (contact: Contact, netBalance: NetBalance) => {
    if (Math.abs(netBalance.netAmount) <= 0.01) return;

    const balancingSignedAmount = -netBalance.netAmount;
    const isOnline = activeAccount.mode === 'ONLINE';
    const isCreditor = netBalance.status === 'OWES_YOU'; // The contact owes money to user (user is the creditor)
    const isDebtor = netBalance.status === 'YOU_OWE'; // User owes money to contact (user is the debtor)

    // CASE 1: In Online mode AND current user is DEBTOR (أنت مديون للطرف الآخر)
    // Debtor CANNOT unilaterally erase their debt without creditor's approval!
    // Must send a settlement request with PENDING_APPROVAL!
    if (isOnline && isDebtor) {
      const settlementTx: Transaction = {
        id: `tx-settle-${Date.now()}`,
        contactId: contact.id,
        contactName: contact.name,
        signedAmount: balancingSignedAmount,
        originalAmount: Math.abs(balancingSignedAmount),
        originalCurrency: settings.currency || 'USD',
        category: 'Loan & Repayment',
        note: isArabic ? 'طلب تأكيد سداد وتصفية كامل الدين' : 'Full debt settlement claim',
        date: new Date().toISOString(),
        settled: true,
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        initiatedBy: activeAccount.name,
        targetUsername: contact.name.replace(/^@/, ''),
        senderUsername: authUser?.username,
        isImmutable: false,
      };

      const updatedTxs = [settlementTx, ...transactions];
      setTransactions(updatedTxs);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
      syncCurrentLedger(contacts, updatedTxs);

      if (authUser) {
        apiService.createOnlineTransaction({
          senderUserId: authUser.id,
          senderUsername: authUser.username,
          senderName: activeAccount.name,
          targetUsername: contact.name.replace(/^@/, ''),
          transaction: settlementTx,
        });
      }

      showToast(
        isArabic
          ? `تم إرسال طلب سداد وتصفية الحساب إلى الدائن (${contact.name}) وبانتظار تأكيد استلامه للمبلغ`
          : `Settlement request sent to creditor - awaiting approval`
      );
      return;
    }

    // CASE 2: Current user is CREDITOR (or in OFFLINE mode)
    // The creditor received their money and confirms settlement directly!
    // Balance is immediately cleared to 0.00!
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
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    // Update wallet cash with received payment
    const updatedWalletCash = (settings.currentWalletCashUSD ?? 0) + balancingSignedAmount;
    const updatedSettings = { ...settings, currentWalletCashUSD: updatedWalletCash };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    const settlementTx: Transaction = {
      id: `tx-settle-${Date.now()}`,
      contactId: contact.id,
      contactName: contact.name,
      signedAmount: balancingSignedAmount,
      originalAmount: Math.abs(balancingSignedAmount),
      originalCurrency: settings.currency || 'USD',
      category: 'Loan & Repayment',
      note: isArabic
        ? (isCreditor ? 'تأكيد استلام كامل المبلغ وتصفية الدين بواسطة الدائن ✓' : 'تسديد وتصفية كامل الحساب')
        : (isCreditor ? 'Full payment received and settled by creditor ✓' : 'Full settlement payment'),
      date: new Date().toISOString(),
      settled: true,
      flowType: balancingSignedAmount > 0 ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM',
      mode: isOnline ? 'ONLINE' : 'OFFLINE',
      status: 'CONFIRMED',
      confirmedBy: activeAccount.name,
      targetUsername: contact.name.replace(/^@/, ''),
      senderUsername: authUser?.username,
      isImmutable: isOnline,
    };

    const updated = [settlementTx, ...transactions];
    setTransactions(updated);
    storageService.saveTransactions(updated, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(updatedContacts, updated, updatedWalletCash, updatedSettings);

    if (isOnline && authUser) {
      apiService.createOnlineTransaction({
        senderUserId: authUser.id,
        senderUsername: authUser.username,
        senderName: activeAccount.name,
        targetUsername: contact.name.replace(/^@/, ''),
        transaction: settlementTx,
      });
    }

    showToast(
      isArabic
        ? `تم تأكيد استلام المبلغ وتصفية الحساب مع ${contact.name}! الرصيد 0.00 ✓`
        : `Settled up with ${contact.name}! Balance is now 0.00`
    );
  };

  // Prompt confirmation before settling an individual debt transaction
  const handlePromptSettleSingleTransaction = (tx: Transaction) => {
    if (tx.isDirectCashflow || tx.settled || tx.signedAmount === 0) return;
    setSingleTxToSettle(tx);
  };

  // Execute settling an individual debt transaction after confirmation
  const handleExecuteSettleSingleTransaction = (tx: Transaction) => {
    if (tx.isDirectCashflow || tx.settled || tx.signedAmount === 0) return;

    const isOnline = activeAccount.mode === 'ONLINE';
    const isCreditor = tx.signedAmount < 0; // Negative signedAmount: You paid them -> they owe you -> YOU are CREDITOR
    const isDebtor = tx.signedAmount > 0; // Positive signedAmount: They gave you -> you owe them -> YOU are DEBTOR

    const targetContact = contacts.find(
      (c) => c.id === tx.contactId || c.name.toLowerCase() === tx.contactName.toLowerCase()
    );

    // CASE 1: Online and DEBTOR -> send settlement request to creditor
    if (isOnline && isDebtor) {
      const settlementTx: Transaction = {
        id: `tx-settle-single-${Date.now()}`,
        contactId: tx.contactId,
        contactName: tx.contactName,
        signedAmount: -tx.signedAmount,
        originalAmount: tx.originalAmount || Math.abs(tx.signedAmount),
        originalCurrency: tx.originalCurrency || settings.currency || 'USD',
        category: 'Loan & Repayment',
        note: isArabic ? `طلب تأكيد سداد المعاملة #${tx.id.slice(-6)}` : `Settlement payment claim for tx #${tx.id.slice(-6)}`,
        date: new Date().toISOString(),
        settled: true,
        flowType: 'YOU_PAID_THEM',
        mode: 'ONLINE',
        status: 'PENDING_APPROVAL',
        initiatedBy: activeAccount.name,
        targetUsername: tx.contactName.replace(/^@/, ''),
        senderUsername: authUser?.username,
        isImmutable: false,
      };

      const updatedTxs = [settlementTx, ...transactions];
      setTransactions(updatedTxs);
      storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
      syncCurrentLedger(contacts, updatedTxs);

      if (authUser) {
        apiService.createOnlineTransaction({
          senderUserId: authUser.id,
          senderUsername: authUser.username,
          senderName: activeAccount.name,
          targetUsername: tx.contactName.replace(/^@/, ''),
          transaction: settlementTx,
        });
      }

      showToast(
        isArabic
          ? `تم إرسال إشعار سداد المعاملة إلى الدائن (${tx.contactName}) وبانتظار تأكيد استلامه`
          : `Settlement request sent to creditor - awaiting receipt confirmation`
      );
      return;
    }

    // CASE 2: CREDITOR (or Offline mode) -> direct settlement confirmation
    const balancingDelta = -tx.signedAmount;
    let updatedContacts = [...contacts];

    if (targetContact) {
      updatedContacts = contacts.map((c) => {
        if (c.id === targetContact.id || c.name.toLowerCase() === targetContact.name.toLowerCase()) {
          const updatedNet = (c.netBalanceUSD || 0) + balancingDelta;
          const updatedPaid = balancingDelta < 0 ? (c.totalPaidUSD || 0) + Math.abs(balancingDelta) : (c.totalPaidUSD || 0);
          const updatedGiven = balancingDelta > 0 ? (c.totalGivenUSD || 0) + balancingDelta : (c.totalGivenUSD || 0);
          return {
            ...c,
            netBalanceUSD: updatedNet,
            totalPaidUSD: updatedPaid,
            totalGivenUSD: updatedGiven,
          };
        }
        return c;
      });
      setContacts(updatedContacts);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    }

    // Update wallet cash
    const updatedWalletCash = (settings.currentWalletCashUSD ?? 0) + balancingDelta;
    const updatedSettings = { ...settings, currentWalletCashUSD: updatedWalletCash };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);
    storageService.saveWalletCash(updatedWalletCash, activeAccount.id, activeAccount.mode);

    // Mark current transaction as settled
    const updatedTxs = transactions.map((t) =>
      t.id === tx.id ? { ...t, settled: true } : t
    );

    // Record confirmation entry
    const settlementTx: Transaction = {
      id: `tx-settle-single-${Date.now()}`,
      contactId: tx.contactId,
      contactName: tx.contactName,
      signedAmount: balancingDelta,
      originalAmount: tx.originalAmount || Math.abs(balancingDelta),
      originalCurrency: tx.originalCurrency || settings.currency || 'USD',
      category: 'Loan & Repayment',
      note: isArabic
        ? `تأكيد استلام وسداد المعاملة #${tx.id.slice(-6)} بواسطة الدائن ✓`
        : `Confirmed receipt & settled for tx #${tx.id.slice(-6)} ✓`,
      date: new Date().toISOString(),
      settled: true,
      flowType: balancingDelta > 0 ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM',
      mode: isOnline ? 'ONLINE' : 'OFFLINE',
      status: 'CONFIRMED',
      confirmedBy: activeAccount.name,
      targetUsername: tx.contactName.replace(/^@/, ''),
      senderUsername: authUser?.username,
      isImmutable: isOnline,
    };

    const finalTxs = [settlementTx, ...updatedTxs];
    setTransactions(finalTxs);
    storageService.saveTransactions(finalTxs, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(updatedContacts, finalTxs, updatedWalletCash, updatedSettings);

    if (isOnline && authUser) {
      apiService.createOnlineTransaction({
        senderUserId: authUser.id,
        senderUsername: authUser.username,
        senderName: activeAccount.name,
        targetUsername: tx.contactName.replace(/^@/, ''),
        transaction: settlementTx,
      });
    }

    showToast(
      isArabic
        ? `✓ تم تأكيد استلام المبلغ وتسوية المعاملة بنجاح وتحديث الرصيد!`
        : `Payment received and transaction settled successfully!`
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
    syncCurrentLedger(contacts, transactions, settings.currentWalletCashUSD ?? 0, newSettings);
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
    storageService.saveWalletCash(newCash, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(contacts, transactions, newCash, newSettings);
    if (authUser) {
      apiService.syncWalletCash({
        userId: authUser.id,
        walletCash: newCash,
        currency: newSettings.currency,
        walletCurrency: newSettings.walletCurrency,
        secondaryCurrency: newSettings.secondaryCurrency,
      });
    }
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
    syncCurrentLedger(contacts, transactions, settings.currentWalletCashUSD ?? 0, newSettings);
  };

  // Update secondary comparison currency
  const handleSecondaryCurrencyChange = (newSec: CurrencyCode) => {
    const newSettings = { ...settings, secondaryCurrency: newSec };
    setSettings(newSettings);
    storageService.saveSettings(newSettings);
    syncCurrentLedger(contacts, transactions, settings.currentWalletCashUSD ?? 0, newSettings);
  };

  // Update Contact Details (name, phone, color, notes)
  const handleUpdateContact = (updatedContact: Contact) => {
    const updatedContacts = contacts.map((c) =>
      c.id === updatedContact.id ? updatedContact : c
    );
    setContacts(updatedContacts);
    storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);

    // If name changed, update transaction references
    const updatedTxs = transactions.map((tx) =>
      tx.contactId === updatedContact.id
        ? { ...tx, contactName: updatedContact.name }
        : tx
    );
    setTransactions(updatedTxs);
    storageService.saveTransactions(updatedTxs, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(updatedContacts, updatedTxs);

    showToast(t.contactUpdated);
  };

  const handleOpenQuickInputForContact = (contactName: string, defaultSign: '+' | '-') => {
    setQuickInputPrefill({ contactName, sign: defaultSign });
    setIsQuickInputOpen(true);
  };

  const handleSaveSecurity = (updatedSecurity: SecurityConfig) => {
    const updatedSettings: AppSettings = {
      ...settings,
      security: updatedSecurity,
    };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);
    showToast(
      isArabic ? 'تم حفظ إعدادات حماية وقفل التطبيق' : 'App security settings updated'
    );
  };

  const handleToggleHideBalances = () => {
    const currentHide = !!settings.security?.hideBalances;
    const updatedSecurity: SecurityConfig = {
      ...(settings.security || {
        isEnabled: false,
        method: 'none',
        pinCode: '',
        patternPath: [],
        biometricsEnabled: false,
        hideBalances: false,
      }),
      hideBalances: !currentHide,
    };
    const updatedSettings: AppSettings = { ...settings, security: updatedSecurity };
    setSettings(updatedSettings);
    storageService.saveSettings(updatedSettings);
    showToast(
      !currentHide
        ? (isArabic ? 'تم إخفاء الأرصدة لوضع السرية' : 'Balances hidden for privacy')
        : (isArabic ? 'تم إظهار الأرصدة' : 'Balances revealed')
    );
  };

  const handleLockNow = () => {
    if (settings.security?.isEnabled) {
      setIsLocked(true);
      showToast(isArabic ? 'تم قفل التطبيق' : 'App locked');
    }
  };

  const handleResetSecurity = () => {
    const updatedSecurity: SecurityConfig = {
      isEnabled: false,
      method: 'none',
      pinCode: '',
      patternPath: [],
      biometricsEnabled: false,
      hideBalances: false,
    };
    const updated: AppSettings = { ...settings, security: updatedSecurity };
    setSettings(updated);
    storageService.saveSettings(updated);
    setIsLocked(false);
    showToast(isArabic ? 'تم إلغاء وإعادة تعيين القفل' : 'Security lock reset');
  };

  const handleOpenVerifyModal = (tx: Transaction, action: 'CONFIRM' | 'REJECT') => {
    setVerificationModalState({
      isOpen: true,
      transaction: tx,
      actionType: action,
    });
  };

  const handleExecuteVerification = (
    txId: string,
    actionType: 'CONFIRM' | 'REJECT',
    reason?: string
  ) => {
    let updatedContacts = [...contacts];
    const targetTx = transactions.find((t) => t.id === txId);

    const updated = transactions.map((tx) => {
      if (tx.id !== txId) return tx;
      if (actionType === 'CONFIRM') {
        return {
          ...tx,
          status: 'CONFIRMED' as const,
          confirmedBy: activeAccount.name,
          isImmutable: true,
        };
      } else {
        return {
          ...tx,
          status: 'REJECTED' as const,
          rejectionReason: reason,
        };
      }
    });

    // If confirming, update contact balance immediately
    if (actionType === 'CONFIRM' && targetTx) {
      updatedContacts = updatedContacts.map((c) => {
        if (
          c.id === targetTx.contactId ||
          c.name.toLowerCase() === targetTx.contactName.toLowerCase() ||
          (targetTx.senderUsername && c.name.toLowerCase().includes(targetTx.senderUsername.toLowerCase()))
        ) {
          const updatedNet = (c.netBalanceUSD || 0) + targetTx.signedAmount;
          const updatedGiven = targetTx.signedAmount > 0 ? (c.totalGivenUSD || 0) + targetTx.signedAmount : (c.totalGivenUSD || 0);
          const updatedPaid = targetTx.signedAmount < 0 ? (c.totalPaidUSD || 0) + Math.abs(targetTx.signedAmount) : (c.totalPaidUSD || 0);
          return {
            ...c,
            netBalanceUSD: updatedNet,
            totalGivenUSD: updatedGiven,
            totalPaidUSD: updatedPaid,
          };
        }
        return c;
      });
      setContacts(updatedContacts);
      storageService.saveContacts(updatedContacts, activeAccount.id, activeAccount.mode);
    }

    setTransactions(updated);
    storageService.saveTransactions(updated, activeAccount.id, activeAccount.mode);
    syncCurrentLedger(updatedContacts, updated);

    if (activeAccount.mode === 'ONLINE' && authUser) {
      const senderUser = targetTx?.senderUsername || targetTx?.contactName?.replace(/^@/, '');
      if (senderUser) {
        apiService.respondOnlineTransaction({
          responderUsername: authUser.username,
          senderUsername: senderUser,
          actionType,
          transactionId: txId,
          amount: Math.abs(targetTx?.originalAmount || targetTx?.signedAmount || 0),
          currency: targetTx?.originalCurrency || currencyCode,
          reason,
        });
      }
    }

    showToast(
      actionType === 'CONFIRM'
        ? (isArabic
            ? '✓ تم تأكيد صحة المعاملة رسمياً، وأصبح السجل موثقاً وغير قابل للحذف!'
            : 'Transaction verified and permanently locked!')
        : (isArabic ? 'تم إلغاء ورفض المعاملة' : 'Transaction rejected')
    );
  };

  const handleUpdateAccount = (id: string, updates: Partial<UserAccount>) => {
    const target = storageService.getAccounts().find((a) => a.id === id);
    const matchedUser = findLocalRegisteredUser(id) ||
                        (target?.email ? findLocalRegisteredUser(target.email) : null) ||
                        (target?.username ? findLocalRegisteredUser(target.username) : null);
    const isTargetVerified = Boolean(target?.emailVerified || matchedUser?.user?.emailVerified);

    // Prevent switching to ONLINE if this specific account has not verified its email
    if (updates.mode === 'ONLINE' && !isTargetVerified) {
      showToast(
        isArabic
          ? '⚠️ غير مسموح بتفعيل وضع الأونلاين لهذا الحساب قبل توثيق بريد الجيميل الخاص به.'
          : '⚠️ Online mode is only selectable if this account is fully verified.'
      );
      return;
    }

    if (updates.email && target?.email && !areEmailsEqual(updates.email, target.email)) {
      freeEmailFromLocalRegistries(target.email, updates.email, id);
    }

    const updated = storageService.updateAccount(id, updates);
    setActiveAccount(updated);
    const updatedAccountsList = storageService.getAccounts();
    setAccounts(updatedAccountsList);
    syncUserAccounts(updatedAccountsList);
    loadAccountLedger(updated);
    showToast(
      isArabic
        ? `تم تحديث بروفايل "${updated.name}" (${updated.mode === 'ONLINE' ? 'أونلاين' : 'أوفلاين'}) بنجاح!`
        : `Profile "${updated.name}" updated!`
    );
  };

  const handleSwitchAccount = (id: string) => {
    let target = storageService.getAccounts().find((a) => a.id === id);
    if (!target) return;

    // Dynamically evaluate target account verification
    const matchedUser = findLocalRegisteredUser(target.id) ||
                        (target.email ? findLocalRegisteredUser(target.email) : null) ||
                        (target.username ? findLocalRegisteredUser(target.username) : null);
    const isTargetVerified = Boolean(target.emailVerified || matchedUser?.user?.emailVerified);

    // If target account is unverified, enforce OFFLINE mode so online features are restricted
    if (!isTargetVerified && target.mode === 'ONLINE') {
      target = storageService.updateAccount(target.id, { mode: 'OFFLINE' });
      showToast(
        isArabic
          ? '⚠️ هذا الحساب غير موثق؛ تم تفعيل وضع الأوفلاين وتقييد الميزات السحابية حتى توثيق الجيميل.'
          : '⚠️ Account is unverified; operating in Offline mode until email is verified.'
      );
    }

    const switched = storageService.setActiveAccount(id);
    setActiveAccount(switched);
    setAccounts(storageService.getAccounts());
    loadAccountLedger(switched);

    // Update active authUser session so header and profile match the active account!
    if (matchedUser && matchedUser.user) {
      const updatedUser: AuthUser = {
        ...matchedUser.user,
        emailVerified: isTargetVerified,
      };
      setAuthUser(updatedUser);
      apiService.saveSession(updatedUser, `tok_${updatedUser.id}_${Date.now()}`);
    } else if (switched.username || switched.email) {
      const newAuth: AuthUser = {
        id: switched.id,
        username: switched.username || switched.name,
        email: switched.email || '',
        name: switched.name,
        avatarColor: switched.avatarColor,
        createdAt: switched.createdAt,
        emailVerified: isTargetVerified,
      };
      setAuthUser(newAuth);
      apiService.saveSession(newAuth, `tok_${switched.id}_${Date.now()}`);
    }

    showToast(
      isArabic
        ? `تم التبديل إلى: ${switched.name} (${switched.mode === 'ONLINE' ? 'أونلاين' : 'أوفلاين'})`
        : `Switched to ${switched.name} (${switched.mode === 'ONLINE' ? 'Online' : 'Offline'})`
    );
  };

  const handleCreateAccount = (data: Partial<UserAccount> & { name: string; avatarColor: string; mode?: AppSyncMode }) => {
    // New sub-accounts start in OFFLINE mode until email verification is complete
    const created = storageService.createAccount({ ...data, mode: 'OFFLINE' });
    setActiveAccount(created);
    const newAccountsList = storageService.getAccounts();
    setAccounts(newAccountsList);
    syncUserAccounts(newAccountsList);
    loadAccountLedger(created);

    // If account has registered user credentials or username/email, activate session
    if (data.username || data.email || created.username || created.email) {
      const matchedUser =
        findLocalRegisteredUser(created.id) ||
        findLocalRegisteredUser(data.username || created.username || '') ||
        findLocalRegisteredUser(data.email || created.email || '');
      if (matchedUser && matchedUser.user) {
        setAuthUser(matchedUser.user);
        apiService.saveSession(matchedUser.user, `tok_${matchedUser.user.id}_${Date.now()}`);
      } else {
        const newAuth: AuthUser = {
          id: created.id,
          username: created.username || data.username || created.name,
          email: created.email || data.email || '',
          name: created.name,
          phone: created.phone || data.phone || '',
          age: created.age || data.age,
          avatarColor: created.avatarColor,
          createdAt: created.createdAt,
          emailVerified: Boolean(created.mode === 'ONLINE'),
        };
        setAuthUser(newAuth);
        apiService.saveSession(newAuth, `tok_${created.id}_${Date.now()}`);
      }
    }

    showToast(
      isArabic
        ? `✓ تم إنشاء وتفعيل حساب "${created.name}" بنجاح!`
        : `Created account "${created.name}"`
    );
  };

  const handleDeleteAccount = (id: string) => {
    const nextActive = storageService.deleteAccount(id);
    setActiveAccount(nextActive);
    const updatedAccountsList = storageService.getAccounts();
    setAccounts(updatedAccountsList);
    syncUserAccounts(updatedAccountsList);
    loadAccountLedger(nextActive);
    showToast(isArabic ? 'تم حذف الحساب' : 'Account deleted');
  };

  const handleAuthSuccess = async (user: AuthUser) => {
    setAuthUser(user);

    // Completely clear prior ledger state in React so no balances from prior account bleed into this one!
    setContacts([]);
    setTransactions([]);
    const initialCash = typeof user.walletCash === 'number' ? user.walletCash : 0;
    setSettings((prev) => ({ ...prev, currentWalletCashUSD: initialCash }));

    // Target account for this user
    const targetAcc: UserAccount = {
      id: user.id,
      name: user.name || user.username,
      username: user.username,
      email: user.email,
      phone: user.phone || '',
      age: user.age,
      avatarColor: user.avatarColor || 'from-emerald-500 to-teal-600',
      createdAt: user.createdAt || new Date().toISOString(),
      mode: user.emailVerified ? 'ONLINE' : 'OFFLINE',
      isCurrent: true,
    };

    // Clean out any dummy placeholder accounts ('acc_current', 'acc_main', or 'حسابي' placeholders)
    const existingAccounts = storageService.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );

    // 1. Try restoring all user accounts (profiles) list from Cloud / Server
    let restoredAccounts: UserAccount[] = [];
    try {
      const cloudAccounts = await apiService.getUserAccounts(user.id);
      if (cloudAccounts && cloudAccounts.length > 0) {
        restoredAccounts = cloudAccounts.filter(
          (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
        );
      }
    } catch {}

    // When a user signs up or logs in fresh:
    // If they already have saved profiles in cloud, restore them; otherwise create ONLY this one account!
    // NEVER leave a second dummy account or duplicate account!
    let finalAccounts: UserAccount[];
    if (restoredAccounts.length > 0) {
      const exists = restoredAccounts.find((a) => a.id === targetAcc.id);
      finalAccounts = exists
        ? restoredAccounts.map((a) => ({ ...a, isCurrent: a.id === targetAcc.id }))
        : [targetAcc, ...restoredAccounts.map((a) => ({ ...a, isCurrent: false }))];
    } else {
      finalAccounts = [targetAcc];
    }

    storageService.saveAccounts(finalAccounts);
    setAccounts(finalAccounts);
    storageService.setActiveAccount(targetAcc.id);
    setActiveAccount(targetAcc);

    // Load THIS specific user's local ledger
    const localContacts = storageService.getContacts(targetAcc.id, targetAcc.mode);
    const localTxs = storageService.getTransactions(targetAcc.id, targetAcc.mode);
    const localCash = storageService.getWalletCash(targetAcc.id, targetAcc.mode);

    setContacts(localContacts);
    setTransactions(localTxs);
    if (typeof user.walletCash === 'number') {
      storageService.saveWalletCash(user.walletCash, targetAcc.id, targetAcc.mode);
      setSettings((prev) => ({ ...prev, currentWalletCashUSD: user.walletCash ?? 0 }));
    } else if (localCash > 0) {
      setSettings((prev) => ({ ...prev, currentWalletCashUSD: localCash }));
    }

    // 2. Try restoring ledger from server / Firestore if exists
    const restored = await apiService.restoreLedger({
      userId: user.id,
      accountId: targetAcc.id,
      mode: targetAcc.mode,
    });
    if (restored.success && (restored.hasData || (restored.contacts && restored.contacts.length > 0) || (restored.transactions && restored.transactions.length > 0) || typeof restored.walletCash === 'number')) {
      if (restored.contacts) {
        setContacts(restored.contacts);
        storageService.saveContacts(restored.contacts, targetAcc.id, targetAcc.mode);
      }
      if (restored.transactions) {
        setTransactions(restored.transactions);
        storageService.saveTransactions(restored.transactions, targetAcc.id, targetAcc.mode);
      }
      if (typeof restored.walletCash === 'number') {
        storageService.saveWalletCash(restored.walletCash, targetAcc.id, targetAcc.mode);
        setSettings((prev) => ({ ...prev, currentWalletCashUSD: restored.walletCash ?? 0 }));
      }
      // Restore user's selected currency and wallet currency (never resets automatically!)
      if (restored.currency || restored.walletCurrency || restored.secondaryCurrency || user.preferredCurrency) {
        const chosenCurrency = (restored.currency || user.preferredCurrency || settings.currency || 'USD') as CurrencyCode;
        const chosenWalletCurrency = (restored.walletCurrency || user.walletCurrency || chosenCurrency) as CurrencyCode;
        const chosenSec = (restored.secondaryCurrency || user.secondaryCurrency || (chosenCurrency === 'USD' ? 'LBP' : 'USD')) as CurrencyCode;
        setSettings((prev) => {
          const next = {
            ...prev,
            currency: chosenCurrency,
            walletCurrency: chosenWalletCurrency,
            secondaryCurrency: chosenSec,
            currentWalletCashUSD: typeof restored.walletCash === 'number' ? restored.walletCash : (user.walletCash ?? prev.currentWalletCashUSD),
          };
          storageService.saveSettings(next);
          return next;
        });
      }
      showToast(
        isArabic
          ? `أهلاً بك يا ${user.name}! تم استرجاع حسابك وسجلاتك ورصيدك والعملة المختارة بنجاح ✓`
          : `Welcome back ${user.name}! Your balance, records, and currency were restored successfully.`
      );
    } else {
      // If user has a preferred currency saved in profile, restore it directly
      if (user.preferredCurrency) {
        const chosenCurrency = user.preferredCurrency as CurrencyCode;
        setSettings((prev) => {
          const next = {
            ...prev,
            currency: chosenCurrency,
            walletCurrency: (user.walletCurrency || chosenCurrency) as CurrencyCode,
          };
          storageService.saveSettings(next);
          return next;
        });
      }
      showToast(isArabic ? `مرحباً بك يا ${user.name}! تم الدخول بنجاح` : `Welcome ${user.name}!`);
    }
  };

  const handleLogout = () => {
    apiService.clearSession();
    setAuthUser(null);
    setContacts([]);
    setTransactions([]);
    setSettings((prev) => ({ ...prev, currentWalletCashUSD: 0 }));
    localStorage.removeItem('fairshare_active_account_id_v1');
    localStorage.removeItem('fairshare_user_accounts_v1');
    setAccounts([]);
    showToast(isArabic ? 'تم تسجيل الخروج بنجاح' : 'Logged out successfully');
  };

  const incomingPendingCount = transactions.filter((tx) => {
    if (tx.mode !== 'ONLINE' || tx.status !== 'PENDING_APPROVAL') return false;
    const myU = authUser?.username?.toLowerCase().trim();
    if (myU && tx.targetUsername && tx.targetUsername.toLowerCase() === myU) return true;
    if (myU && tx.senderUsername && tx.senderUsername.toLowerCase() !== myU) return true;
    if (tx.note && tx.note.includes('[من @')) return true;
    return false;
  }).length;

  if (!authUser) {
    return (
      <div dir={isArabic ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">
        {toastMessage && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-50 animate-in fade-in slide-in-from-top-2 duration-200 w-11/12 max-w-sm pointer-events-none">
            <div className="px-4 py-2.5 rounded-xl bg-white/95 dark:bg-[#121721]/95 border border-slate-200/90 dark:border-slate-800 text-slate-900 dark:text-slate-100 font-semibold text-xs shadow-xl dark:shadow-2xl flex items-center gap-2 backdrop-blur-md justify-center text-center">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 flex-shrink-0" />
              <span>{toastMessage}</span>
            </div>
          </div>
        )}

        <AuthScreen
          onSuccess={handleAuthSuccess}
          lang={lang}
          onLanguageChange={(newLang) => {
            const updated = { ...settings, language: newLang };
            setSettings(updated);
            storageService.saveSettings(updated);
          }}
        />
      </div>
    );
  }

  return (
    <div dir={isArabic ? 'rtl' : 'ltr'} className="min-h-screen bg-slate-50 text-slate-900 dark:bg-[#0B0E14] dark:text-slate-100 flex flex-col justify-between selection:bg-emerald-500/20 selection:text-emerald-800 dark:selection:text-emerald-300 overflow-x-hidden transition-colors duration-200">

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
        {/* Header with Exact Wallet Cash and Net Debts strictly shown only on CONTACTS page */}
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
          hideBalances={!!settings.security?.hideBalances}
          onToggleHideBalances={handleToggleHideBalances}
          showBalanceCards={activeTab === 'CONTACTS'}
        />

        {/* Unverified Account Warning Banner with Direct Action */}
        {authUser && !authUser.emailVerified && (
          <div className="p-3 sm:p-3.5 rounded-2xl bg-amber-500/10 border-2 border-amber-500/30 dark:bg-amber-500/15 text-amber-800 dark:text-amber-200 flex items-center justify-between gap-3 shadow-xs animate-in fade-in">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="p-2 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex-shrink-0">
                <AlertCircle className="w-4 h-4" />
              </span>
              <div className="min-w-0 text-xs">
                <p className="font-bold truncate">
                  {isArabic ? 'الحساب غير موثق بعد في الجيميل' : 'Account Email Not Verified'}
                </p>
                <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80 truncate">
                  {isArabic ? 'وثق بريدك لتفعيل وضع الأونلاين ومشاركة المعاملات' : 'Verify email to unlock Online mode & sync'}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setAutoOpenVerifyEmail(true);
                setActiveTab('ACCOUNT_SECURITY');
              }}
              className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 active:scale-95 text-white text-xs font-bold whitespace-nowrap cursor-pointer transition-all shadow-xs flex-shrink-0"
            >
              {isArabic ? 'توثيق الآن' : 'Verify Now'}
            </button>
          </div>
        )}

        {/* Smart In-App Direct Notification Banner for Online Approvals */}
        {activeAccount.mode === 'ONLINE' && (
          <PendingOnlineBanner
            transactions={transactions}
            authUser={authUser}
            currencyCode={currencyCode}
            lang={lang}
            onVerifyTransaction={handleOpenVerifyModal}
          />
        )}

        {/* View Switcher: 3 Unified Clean Screens */}
        <main className="space-y-4">
          {/* TAB 1: Contacts & Balances (Default Screen upon opening!) */}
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
              hideBalances={!!settings.security?.hideBalances}
            />
          )}

          {/* TAB 2: Unified Activity Feed / Records (Without duplicate balance cards!) */}
          {activeTab === 'FEED' && (
            <UnifiedExpensesAndGroups
              transactions={transactions}
              currencyCode={currencyCode}
              lang={lang}
              onDeleteTransaction={handleDeleteTransaction}
              hideBalances={!!settings.security?.hideBalances}
              onVerifyTransaction={handleOpenVerifyModal}
              onSettleSingleTransaction={handlePromptSettleSingleTransaction}
              currentUsername={authUser?.username}
            />
          )}

          {/* TAB 3: Dedicated Account & Security Screen (Moved to bottom bar) */}
          {activeTab === 'ACCOUNT_SECURITY' && (
            <AccountSecurityView
              authUser={authUser}
              onUpdateAuthUser={(u) => setAuthUser(u)}
              accounts={accounts}
              activeAccount={activeAccount}
              onUpdateAccount={handleUpdateAccount}
              onSwitchAccount={handleSwitchAccount}
              onCreateAccount={handleCreateAccount}
              onDeleteAccount={handleDeleteAccount}
              security={
                settings.security || {
                  isEnabled: false,
                  method: 'none',
                  pinCode: '',
                  patternPath: [],
                  biometricsEnabled: false,
                  hideBalances: false,
                }
              }
              onSaveSecurity={handleSaveSecurity}
              onLockNow={handleLockNow}
              onLogout={handleLogout}
              contacts={contacts}
              transactions={transactions}
              walletCash={settings.currentWalletCashUSD ?? 0}
              onShowToast={showToast}
              lang={lang}
              autoOpenVerifyEmail={autoOpenVerifyEmail}
            />
          )}
        </main>
      </div>

      {/* Floating PWA Install Banner */}
      <PWAInstallBanner lang={lang} />

      {/* Mobile Bottom Tab Bar (3 Unified Tabs + Floating Quick Input) */}
      <BottomTabBar
        activeTab={activeTab}
        onTabChange={(tab) => setActiveTab(tab)}
        onOpenQuickInput={() => {
          setQuickInputPrefill({ contactName: '', sign: '+' });
          setIsQuickInputOpen(true);
        }}
        lang={lang}
        pendingCount={incomingPendingCount}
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
        activeSyncMode={activeAccount.mode}
      />

      {/* New Contact Creation Modal */}
      <NewContactModal
        isOpen={isNewContactOpen}
        onClose={() => setIsNewContactOpen(false)}
        onAddContact={(newContact) => {
          const updated = [...contacts, newContact];
          setContacts(updated);
          storageService.saveContacts(updated, activeAccount.id, activeAccount.mode);
          showToast(
            isArabic ? `تمت إضافة ${newContact.name}` : `Added ${newContact.name}`
          );
        }}
        lang={lang}
      />

      {/* Device Lock Screen when locked */}
      {isLocked && settings.security?.isEnabled && (
        <SecurityLockScreen
          security={settings.security}
          lang={lang}
          onUnlock={() => setIsLocked(false)}
          onResetSecurity={handleResetSecurity}
        />
      )}

      {/* Online Verification Double-Confirmation Modal */}
      <VerificationConfirmModal
        isOpen={verificationModalState.isOpen}
        onClose={() =>
          setVerificationModalState((prev) => ({ ...prev, isOpen: false, transaction: null }))
        }
        transaction={verificationModalState.transaction}
        actionType={verificationModalState.actionType}
        onExecute={handleExecuteVerification}
        currencyCode={currencyCode}
        lang={lang}
      />

      {/* Single Debt Transaction Settle Confirm Modal */}
      <SettleConfirmModal
        isOpen={!!singleTxToSettle}
        transaction={singleTxToSettle}
        currencyCode={currencyCode}
        lang={lang}
        onClose={() => setSingleTxToSettle(null)}
        onConfirm={() => {
          if (singleTxToSettle) {
            handleExecuteSettleSingleTransaction(singleTxToSettle);
            setSingleTxToSettle(null);
          }
        }}
      />
    </div>
  );
}
