/**
 * Storage Service - Local Persistence Layer
 * Simulates SQLite / AsyncStorage schema for offline-first architecture
 * Cleaned of all mock/seed data - starts with a completely fresh, empty ledger
 */

import { Contact, Transaction, Group, CurrencyCode, Language, UserAccount, AppSyncMode } from '../types';

const STORAGE_KEYS = {
  TRANSACTIONS: 'fairshare_clean_txs_v1',
  CONTACTS: 'fairshare_clean_contacts_v1',
  GROUPS: 'fairshare_clean_groups_v1',
  SETTINGS: 'fairshare_clean_settings_v1',
  ACCOUNTS: 'fairshare_user_accounts_v1',
  ACTIVE_ACCOUNT_ID: 'fairshare_active_account_id_v1',
};

// Purge legacy demo keys once on load
try {
  const legacyKeys = [
    'fairshare_transactions_v3',
    'fairshare_contacts_v3',
    'fairshare_groups_v3',
    'fairshare_settings_v3',
    'fairshare_transactions',
    'fairshare_contacts',
    'fairshare_groups',
    'fairshare_settings',
  ];
  legacyKeys.forEach((key) => localStorage.removeItem(key));
} catch {
  // Ignore in non-browser environments
}

export type LockMethod = 'pin' | 'pattern' | 'none';

export interface SecurityConfig {
  isEnabled: boolean;
  method: LockMethod;
  pinCode?: string; // e.g. "1234"
  patternPath?: number[]; // e.g. [0, 1, 2, 4, 7]
  biometricsEnabled: boolean;
  hideBalances: boolean; // Privacy eye toggle!
}

export interface AppSettings {
  currency: CurrencyCode;
  walletCurrency?: CurrencyCode; // Currency of physical cash in pocket
  secondaryCurrency?: CurrencyCode; // Smart secondary currency to compare in wallet card!
  language: Language;
  currentWalletCashUSD: number; // Exact current physical cash in hand (defaults to 0)
  hapticsEnabled: boolean;
  theme: 'dark' | 'light';
  security?: SecurityConfig;
}

const DEFAULT_SECURITY: SecurityConfig = {
  isEnabled: false,
  method: 'none',
  pinCode: '',
  patternPath: [],
  biometricsEnabled: false,
  hideBalances: false,
};

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'USD',
  walletCurrency: 'USD',
  secondaryCurrency: 'LBP',
  language: 'ar',
  currentWalletCashUSD: 0,
  hapticsEnabled: true,
  theme: 'dark',
  security: DEFAULT_SECURITY,
};

type StorageChangeListener = () => void;
let offlineChangeListeners: StorageChangeListener[] = [];

export const storageService = {
  subscribeOfflineChange(fn: StorageChangeListener) {
    offlineChangeListeners.push(fn);
    return () => {
      offlineChangeListeners = offlineChangeListeners.filter((l) => l !== fn);
    };
  },

  notifyOfflineChange() {
    offlineChangeListeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // Ignore listener error
      }
    });
  },

  getStorageKey(prefix: string, accountId?: string, mode?: AppSyncMode): string {
    const accounts = this.getAccounts();
    const activeId = accountId || localStorage.getItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID) || 'acc_main';
    const acc = accounts.find((a) => a.id === activeId);
    const accMode = mode || acc?.mode || 'OFFLINE';
    return `${prefix}_${activeId}_${accMode}`;
  },

  getContacts(accountId?: string, mode?: AppSyncMode): Contact[] {
    const key = this.getStorageKey('fairshare_contacts', accountId, mode);
    const raw = localStorage.getItem(key);
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = localStorage.getItem(STORAGE_KEYS.CONTACTS);
      if (legacy && key.includes('acc_main_OFFLINE')) {
        localStorage.setItem(key, legacy);
        try {
          return JSON.parse(legacy);
        } catch {
          return [];
        }
      }
      return [];
    }
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  saveContacts(contacts: Contact[], accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_contacts', accountId, mode);
    localStorage.setItem(key, JSON.stringify(contacts));
    if (!mode || mode === 'OFFLINE' || key.includes('OFFLINE')) {
      this.notifyOfflineChange();
    }
  },

  getTransactions(accountId?: string, mode?: AppSyncMode): Transaction[] {
    const key = this.getStorageKey('fairshare_txs', accountId, mode);
    const raw = localStorage.getItem(key);
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = localStorage.getItem(STORAGE_KEYS.TRANSACTIONS);
      if (legacy && key.includes('acc_main_OFFLINE')) {
        localStorage.setItem(key, legacy);
        try {
          const parsed = JSON.parse(legacy);
          return parsed.map((tx: any) => ({
            ...tx,
            originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
            originalCurrency: tx.originalCurrency ?? 'USD',
          }));
        } catch {
          return [];
        }
      }
      return [];
    }
    try {
      const parsed: Transaction[] = JSON.parse(raw);
      return parsed.map((tx) => ({
        ...tx,
        originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
        originalCurrency: tx.originalCurrency ?? 'USD',
      }));
    } catch {
      return [];
    }
  },

  saveTransactions(transactions: Transaction[], accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_txs', accountId, mode);
    localStorage.setItem(key, JSON.stringify(transactions));
    if (!mode || mode === 'OFFLINE' || key.includes('OFFLINE')) {
      this.notifyOfflineChange();
    }
  },

  /**
   * Cash Balance in Wallet:
   * Unified across both OFFLINE and ONLINE modes so that cash in pocket is
   * always the exact same balance and never splits or resets!
   */
  getWalletCash(accountId?: string, mode?: AppSyncMode): number {
    const activeId = accountId || localStorage.getItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID) || 'acc_main';
    
    // 1. Try unified key for this account first
    const unifiedKey = `fairshare_wallet_cash_${activeId}`;
    const rawUnified = localStorage.getItem(unifiedKey);
    if (rawUnified !== null) {
      return parseFloat(rawUnified) || 0;
    }

    // 2. Check legacy mode-specific keys for this specific account
    const legacyOffline = localStorage.getItem(`fairshare_wallet_cash_${activeId}_OFFLINE`);
    const legacyOnline = localStorage.getItem(`fairshare_wallet_cash_${activeId}_ONLINE`);
    if (legacyOffline !== null) {
      const val = parseFloat(legacyOffline) || 0;
      localStorage.setItem(unifiedKey, val.toString());
      return val;
    }
    if (legacyOnline !== null) {
      const val = parseFloat(legacyOnline) || 0;
      localStorage.setItem(unifiedKey, val.toString());
      return val;
    }

    // Do NOT inherit cash from other accounts! Default is clean 0 for any new or distinct account.
    return 0;
  },

  saveWalletCash(cash: number, accountId?: string, mode?: AppSyncMode): void {
    const activeId = accountId || localStorage.getItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID) || 'acc_main';
    const unifiedKey = `fairshare_wallet_cash_${activeId}`;
    const cashStr = cash.toString();

    // 1. Save unified key strictly for this account
    localStorage.setItem(unifiedKey, cashStr);

    // 2. Mirror to legacy keys for this account
    localStorage.setItem(`fairshare_wallet_cash_${activeId}_OFFLINE`, cashStr);
    localStorage.setItem(`fairshare_wallet_cash_${activeId}_ONLINE`, cashStr);

    // 4. Mirror into app settings immediately
    try {
      const rawSettings = localStorage.getItem(STORAGE_KEYS.SETTINGS);
      if (rawSettings) {
        const s = JSON.parse(rawSettings);
        if (s.currentWalletCashUSD !== cash) {
          s.currentWalletCashUSD = cash;
          localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(s));
        }
      }
    } catch {}

    this.notifyOfflineChange();
  },

  getGroups(): Group[] {
    const raw = localStorage.getItem(STORAGE_KEYS.GROUPS);
    if (!raw) {
      return [];
    }
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  saveGroups(groups: Group[]): void {
    localStorage.setItem(STORAGE_KEYS.GROUPS, JSON.stringify(groups));
  },

  getSettings(): AppSettings {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) {
      this.saveSettings(DEFAULT_SETTINGS);
      return DEFAULT_SETTINGS;
    }
    try {
      return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
    } catch {
      return DEFAULT_SETTINGS;
    }
  },

  saveSettings(settings: AppSettings): void {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
  },

  resetToDefault(): { contacts: Contact[]; transactions: Transaction[]; groups: Group[] } {
    this.saveContacts([]);
    this.saveTransactions([]);
    this.saveGroups([]);
    return {
      contacts: [],
      transactions: [],
      groups: [],
    };
  },

  clearAll(): void {
    localStorage.removeItem(STORAGE_KEYS.CONTACTS);
    localStorage.removeItem(STORAGE_KEYS.TRANSACTIONS);
    localStorage.removeItem(STORAGE_KEYS.GROUPS);
  },

  getAccounts(): UserAccount[] {
    const raw = localStorage.getItem(STORAGE_KEYS.ACCOUNTS);
    if (!raw) {
      return [];
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Filter out any legacy dummy acc_main or acc_current or unauthenticated 'حسابي' placeholder
        const realAccounts = parsed.filter(
          (a) => a && a.id && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
        );
        // If real accounts exist, ALWAYS discard dummy placeholder accounts completely
        if (realAccounts.length > 0) {
          if (realAccounts.length !== parsed.length) {
            this.saveAccounts(realAccounts);
          }
          return realAccounts;
        }
        return parsed.filter((a) => a && a.id !== 'acc_main');
      }
      return [];
    } catch {
      return [];
    }
  },

  saveAccounts(accounts: UserAccount[]): void {
    localStorage.setItem(STORAGE_KEYS.ACCOUNTS, JSON.stringify(accounts));
  },

  createDefaultAccount(): UserAccount {
    return {
      id: 'acc_current',
      name: 'حسابي',
      phone: '',
      avatarColor: 'from-emerald-500 to-teal-600',
      createdAt: new Date().toISOString(),
      mode: 'OFFLINE',
      isCurrent: true,
    };
  },

  getActiveAccount(): UserAccount {
    const accounts = this.getAccounts();
    const realAccounts = accounts.filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );
    if (realAccounts.length > 0) {
      const activeId = localStorage.getItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
      const found = realAccounts.find((a) => a && a.id === activeId);
      if (found) return found;
      const current = realAccounts.find((a) => a && a.isCurrent) || realAccounts[0];
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    if (accounts.length === 0) {
      const defaultAcc = this.createDefaultAccount();
      this.saveAccounts([defaultAcc]);
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
      return defaultAcc;
    }
    const activeId = localStorage.getItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const found = accounts.find((a) => a && a.id === activeId);
    if (found) return found;
    const current = accounts.find((a) => a && a.isCurrent) || accounts[0];
    if (current) {
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    const defaultAcc = this.createDefaultAccount();
    this.saveAccounts([defaultAcc]);
    localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
    return defaultAcc;
  },

  setActiveAccount(id: string): UserAccount {
    const accounts = this.getAccounts();
    if (accounts.length === 0) {
      const defaultAcc = { ...this.createDefaultAccount(), id };
      this.saveAccounts([defaultAcc]);
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      return defaultAcc;
    }
    const updated = accounts.map((a) => ({
      ...a,
      isCurrent: a.id === id,
    }));
    this.saveAccounts(updated);
    localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
    return updated.find((a) => a.id === id) || accounts[0];
  },

  createAccount(accountData: Partial<UserAccount> & { name: string; avatarColor: string; mode: AppSyncMode }): UserAccount {
    const accounts = this.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );
    const newAccount: UserAccount = {
      id: accountData.id || `acc_${Date.now()}`,
      name: accountData.name,
      username: accountData.username,
      email: accountData.email,
      phone: accountData.phone,
      age: accountData.age,
      avatarColor: accountData.avatarColor,
      createdAt: accountData.createdAt || new Date().toISOString(),
      mode: accountData.mode,
      isCurrent: true,
    };
    const updated: UserAccount[] = accounts.map((a) => ({ ...a, isCurrent: false }));
    updated.push(newAccount);
    this.saveAccounts(updated);
    localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, newAccount.id);
    return newAccount;
  },

  updateAccount(id: string, updates: Partial<UserAccount>): UserAccount {
    const accounts = this.getAccounts();
    const existingIndex = accounts.findIndex((a) => a && a.id === id);
    if (existingIndex === -1) {
      const newAcc: UserAccount = {
        id,
        name: updates.name || 'حسابي',
        phone: updates.phone || '',
        avatarColor: updates.avatarColor || 'from-emerald-500 to-teal-600',
        createdAt: new Date().toISOString(),
        mode: updates.mode || 'OFFLINE',
        isCurrent: true,
        ...updates,
      };
      const updatedList = accounts.length > 0 ? [...accounts, newAcc] : [newAcc];
      this.saveAccounts(updatedList);
      localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      return newAcc;
    }
    const updatedAcc: UserAccount = {
      ...accounts[existingIndex],
      ...updates,
    };
    const updatedList = accounts.map((a, idx) => (idx === existingIndex ? updatedAcc : a));
    this.saveAccounts(updatedList);
    return updatedAcc;
  },

  deleteAccount(id: string): UserAccount {
    const accounts = this.getAccounts();
    if (accounts.length <= 1) {
      return accounts[0] || this.createDefaultAccount();
    }
    const filtered: UserAccount[] = accounts.filter((a) => a && a.id !== id);
    if (filtered.length === 0) {
      const def = this.createDefaultAccount();
      this.saveAccounts([def]);
      return def;
    }
    filtered[0].isCurrent = true;
    this.saveAccounts(filtered);
    localStorage.setItem(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, filtered[0].id);
    return filtered[0];
  },
};
