/**
 * Storage Service - Local Persistence Layer
 * Simulates SQLite / AsyncStorage schema for offline-first architecture
 * Cleaned of all mock/seed data - starts with a completely fresh, empty ledger
 */

import { Contact, Transaction, Group, CurrencyCode, Language } from '../types';

const STORAGE_KEYS = {
  TRANSACTIONS: 'fairshare_clean_txs_v1',
  CONTACTS: 'fairshare_clean_contacts_v1',
  GROUPS: 'fairshare_clean_groups_v1',
  SETTINGS: 'fairshare_clean_settings_v1',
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

export interface AppSettings {
  currency: CurrencyCode;
  walletCurrency?: CurrencyCode; // Currency of physical cash in pocket
  secondaryCurrency?: CurrencyCode; // Smart secondary currency to compare in wallet card!
  language: Language;
  currentWalletCashUSD: number; // Exact current physical cash in hand (defaults to 0)
  hapticsEnabled: boolean;
  theme: 'dark' | 'light';
}

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'USD',
  walletCurrency: 'USD',
  secondaryCurrency: 'LBP',
  language: 'ar',
  currentWalletCashUSD: 0,
  hapticsEnabled: true,
  theme: 'dark',
};

export const storageService = {
  getContacts(): Contact[] {
    const raw = localStorage.getItem(STORAGE_KEYS.CONTACTS);
    if (!raw) {
      return [];
    }
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  saveContacts(contacts: Contact[]): void {
    localStorage.setItem(STORAGE_KEYS.CONTACTS, JSON.stringify(contacts));
  },

  getTransactions(): Transaction[] {
    const raw = localStorage.getItem(STORAGE_KEYS.TRANSACTIONS);
    if (!raw) {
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

  saveTransactions(transactions: Transaction[]): void {
    localStorage.setItem(STORAGE_KEYS.TRANSACTIONS, JSON.stringify(transactions));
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
};
