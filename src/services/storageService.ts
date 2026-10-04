/**
 * Storage Service - Local Persistence Layer
 * Simulates SQLite / AsyncStorage schema for offline-first architecture
 */

import { Contact, Transaction, Group, CurrencyCode, Language } from '../types';

const STORAGE_KEYS = {
  TRANSACTIONS: 'fairshare_transactions_v3',
  CONTACTS: 'fairshare_contacts_v3',
  GROUPS: 'fairshare_groups_v3',
  SETTINGS: 'fairshare_settings_v3',
};

export interface AppSettings {
  currency: CurrencyCode;
  walletCurrency?: CurrencyCode; // Currency of physical cash in pocket
  secondaryCurrency?: CurrencyCode; // Smart secondary currency to compare in wallet card!
  language: Language;
  currentWalletCashUSD: number; // Exact current physical cash in hand
  hapticsEnabled: boolean;
  theme: 'dark' | 'light';
}

// Initial seed data matching the user's explicit prompt examples:
// Ahmad: +10, -5, +500, -444 => Net = +61 ("You owe Ahmad $61")
const SEED_CONTACTS: Contact[] = [
  {
    id: 'c-ahmad',
    name: 'Ahmad',
    phone: '+1 (555) 234-5678',
    avatarColor: 'bg-emerald-500',
    notes: 'Roommate & travel buddy',
    createdAt: new Date(Date.now() - 14 * 86400000).toISOString(),
    netBalanceUSD: 61,
    totalGivenUSD: 510,
    totalPaidUSD: 449,
  },
  {
    id: 'c-sara',
    name: 'Sara',
    phone: '+1 (555) 345-6789',
    avatarColor: 'bg-violet-500',
    notes: 'Colleague & lunch partner',
    createdAt: new Date(Date.now() - 10 * 86400000).toISOString(),
    netBalanceUSD: -85,
    totalGivenUSD: 35,
    totalPaidUSD: 120,
  },
  {
    id: 'c-omar',
    name: 'Omar',
    phone: '+1 (555) 456-7890',
    avatarColor: 'bg-amber-500',
    notes: 'Gym subscription split',
    createdAt: new Date(Date.now() - 7 * 86400000).toISOString(),
    netBalanceUSD: -30,
    totalGivenUSD: 0,
    totalPaidUSD: 30,
  },
  {
    id: 'c-elena',
    name: 'Elena',
    phone: '+1 (555) 567-8901',
    avatarColor: 'bg-rose-500',
    notes: 'Weekend trip planner',
    createdAt: new Date(Date.now() - 5 * 86400000).toISOString(),
    netBalanceUSD: 0,
    totalGivenUSD: 50,
    totalPaidUSD: 50,
  },
];

const SEED_TRANSACTIONS: Transaction[] = [
  // Ahmad: Net is +61 (You owe Ahmad $61)
  {
    id: 'tx-1',
    contactId: 'c-ahmad',
    contactName: 'Ahmad',
    signedAmount: 10, // Ahmad gave you $10
    originalAmount: 10,
    originalCurrency: 'USD',
    category: 'Food & Dining',
    note: 'Morning coffee & bagels',
    date: new Date(Date.now() - 4 * 86400000).toISOString(),
  },
  {
    id: 'tx-2',
    contactId: 'c-ahmad',
    contactName: 'Ahmad',
    signedAmount: -5, // You paid Ahmad $5
    originalAmount: 5,
    originalCurrency: 'USD',
    category: 'Transport & Uber',
    note: 'Subway pass refund',
    date: new Date(Date.now() - 3 * 86400000).toISOString(),
  },
  {
    id: 'tx-3',
    contactId: 'c-ahmad',
    contactName: 'Ahmad',
    signedAmount: 500, // Ahmad gave you $500
    originalAmount: 500,
    originalCurrency: 'USD',
    category: 'Rent & Utilities',
    note: 'Apartment deposit advance',
    date: new Date(Date.now() - 2 * 86400000).toISOString(),
  },
  {
    id: 'tx-4',
    contactId: 'c-ahmad',
    contactName: 'Ahmad',
    signedAmount: -444, // You paid Ahmad $444
    originalAmount: 444,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    note: 'Bank transfer partial payback',
    date: new Date(Date.now() - 1 * 86400000).toISOString(),
  },
  // Sara: Net is -85 (Sara owes you $85)
  {
    id: 'tx-5',
    contactId: 'c-sara',
    contactName: 'Sara',
    signedAmount: -120, // You paid Sara $120
    originalAmount: 120,
    originalCurrency: 'USD',
    category: 'Groceries',
    note: 'Weekly Costco grocery haul',
    date: new Date(Date.now() - 6 * 86400000).toISOString(),
  },
  {
    id: 'tx-6',
    contactId: 'c-sara',
    contactName: 'Sara',
    signedAmount: 35, // Sara gave you $35
    originalAmount: 35,
    originalCurrency: 'USD',
    category: 'Food & Dining',
    note: 'Thai dinner share',
    date: new Date(Date.now() - 2 * 86400000).toISOString(),
  },
  // Omar: Net is -30 (Omar owes you $30)
  {
    id: 'tx-7',
    contactId: 'c-omar',
    contactName: 'Omar',
    signedAmount: -30,
    originalAmount: 30,
    originalCurrency: 'USD',
    category: 'Entertainment',
    note: 'Concert movie tickets',
    date: new Date(Date.now() - 5 * 86400000).toISOString(),
  },
  // Elena: Net is 0 (Settled)
  {
    id: 'tx-8',
    contactId: 'c-elena',
    contactName: 'Elena',
    signedAmount: 50,
    originalAmount: 50,
    originalCurrency: 'USD',
    category: 'Shopping',
    note: 'Supplies for trip',
    date: new Date(Date.now() - 3 * 86400000).toISOString(),
  },
  {
    id: 'tx-9',
    contactId: 'c-elena',
    contactName: 'Elena',
    signedAmount: -50,
    originalAmount: 50,
    originalCurrency: 'USD',
    category: 'Loan & Repayment',
    note: 'Cash settled',
    date: new Date(Date.now() - 1 * 86400000).toISOString(),
  },
];

const SEED_GROUPS: Group[] = [
  {
    id: 'g-weekend',
    name: 'Weekend Cabin Trip',
    description: 'Shared expenses for 4 friends',
    memberIds: ['c-ahmad', 'c-sara', 'c-omar', 'c-elena'],
    createdAt: new Date(Date.now() - 10 * 86400000).toISOString(),
    currency: 'USD',
  },
];

const DEFAULT_SETTINGS: AppSettings = {
  currency: 'USD',
  walletCurrency: 'USD',
  secondaryCurrency: 'LBP',
  language: 'ar',
  currentWalletCashUSD: 1000,
  hapticsEnabled: true,
  theme: 'dark',
};

export const storageService = {
  getContacts(): Contact[] {
    const raw = localStorage.getItem(STORAGE_KEYS.CONTACTS);
    if (!raw) {
      this.saveContacts(SEED_CONTACTS);
      return SEED_CONTACTS;
    }
    try {
      return JSON.parse(raw);
    } catch {
      return SEED_CONTACTS;
    }
  },

  saveContacts(contacts: Contact[]): void {
    localStorage.setItem(STORAGE_KEYS.CONTACTS, JSON.stringify(contacts));
  },

  getTransactions(): Transaction[] {
    const raw = localStorage.getItem(STORAGE_KEYS.TRANSACTIONS);
    if (!raw) {
      this.saveTransactions(SEED_TRANSACTIONS);
      return SEED_TRANSACTIONS;
    }
    try {
      const parsed: Transaction[] = JSON.parse(raw);
      return parsed.map((tx) => ({
        ...tx,
        originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
        originalCurrency: tx.originalCurrency ?? 'USD',
      }));
    } catch {
      return SEED_TRANSACTIONS;
    }
  },

  saveTransactions(transactions: Transaction[]): void {
    localStorage.setItem(STORAGE_KEYS.TRANSACTIONS, JSON.stringify(transactions));
  },

  getGroups(): Group[] {
    const raw = localStorage.getItem(STORAGE_KEYS.GROUPS);
    if (!raw) {
      this.saveGroups(SEED_GROUPS);
      return SEED_GROUPS;
    }
    try {
      return JSON.parse(raw);
    } catch {
      return SEED_GROUPS;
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
    this.saveContacts(SEED_CONTACTS);
    this.saveTransactions(SEED_TRANSACTIONS);
    this.saveGroups(SEED_GROUPS);
    return {
      contacts: SEED_CONTACTS,
      transactions: SEED_TRANSACTIONS,
      groups: SEED_GROUPS,
    };
  },

  clearAll(): void {
    localStorage.removeItem(STORAGE_KEYS.CONTACTS);
    localStorage.removeItem(STORAGE_KEYS.TRANSACTIONS);
    localStorage.removeItem(STORAGE_KEYS.GROUPS);
  },
};
