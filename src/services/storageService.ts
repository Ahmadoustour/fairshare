/**
 * Storage Service - Local Persistence Layer
 * Simulates SQLite / AsyncStorage schema for offline-first architecture
 * Cleaned of all mock/seed data - starts with a completely fresh, empty ledger
 */

import { Contact, Transaction, Group, CurrencyCode, Language, UserAccount, AppSyncMode } from '../types';
import { isContactOnline, isContactOffline, isTransactionOnline, isTransactionOffline } from '../utils/debtMatching';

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
  hasManualBaseCash?: boolean; // Set to true when user explicitly sets base cash manually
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

export const inMemoryStorage = new Map<string, string>();
export let quotaExceededDetected = false;

export function resetQuotaExceededState(): void {
  quotaExceededDetected = false;
  inMemoryStorage.clear();
}

export function safeLocalStorageSet(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    if (quotaExceededDetected) {
      inMemoryStorage.delete(key);
    }
    return true;
  } catch (err: any) {
    const isQuota =
      err?.name === 'QuotaExceededError' ||
      err?.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err?.code === 22 ||
      err?.code === 1014 ||
      (err?.message && String(err.message).toLowerCase().includes('quota'));
    
    if (isQuota) {
      quotaExceededDetected = true;
      console.warn('[StorageService] QuotaExceededError intercepted: seamlessly degrading to in-memory store.');
      inMemoryStorage.set(key, value);
      return false;
    }
    inMemoryStorage.set(key, value);
    return false;
  }
}

export function safeLocalStorageGet(key: string): string | null {
  try {
    const val = localStorage.getItem(key);
    if (val !== null) return val;
    if (!quotaExceededDetected) {
      return null;
    }
  } catch {
    return inMemoryStorage.get(key) ?? null;
  }
  return inMemoryStorage.get(key) ?? null;
}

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
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const acc = accounts.find((a) => a.id === activeId);
    const accMode = mode || acc?.mode || 'OFFLINE';
    return `${prefix}_${activeId}_${accMode}`;
  },

  getDeletedContactKeys(accountId?: string, mode?: AppSyncMode): string[] {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const raw = safeLocalStorageGet(key);
    if (!raw) return [];
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  addDeletedContact(contactId: string, contactName?: string, accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const current = this.getDeletedContactKeys(accountId, mode);
    const idKey = contactId.trim().toLowerCase();
    const nameKey = (contactName || '').trim().toLowerCase().replace(/^@+/, '');
    const set = new Set(current);
    if (idKey) set.add(idKey);
    if (nameKey) set.add(nameKey);
    safeLocalStorageSet(key, JSON.stringify(Array.from(set)));
  },

  isContactDeleted(contactId: string, contactName?: string, accountId?: string, mode?: AppSyncMode): boolean {
    const deleted = this.getDeletedContactKeys(accountId, mode);
    if (deleted.length === 0) return false;
    const set = new Set(deleted);
    const idKey = contactId.trim().toLowerCase();
    const nameKey = (contactName || '').trim().toLowerCase().replace(/^@+/, '');
    return set.has(idKey) || (Boolean(nameKey) && set.has(nameKey));
  },

  clearDeletedContact(contactId: string, contactName?: string, accountId?: string, mode?: AppSyncMode): void {
    const key = this.getStorageKey('fairshare_deleted_contacts', accountId, mode);
    const current = this.getDeletedContactKeys(accountId, mode);
    const idKey = contactId.trim().toLowerCase();
    const nameKey = (contactName || '').trim().toLowerCase().replace(/^@+/, '');
    const filtered = current.filter((k) => k !== idKey && k !== nameKey);
    safeLocalStorageSet(key, JSON.stringify(filtered));
  },

  getDeletedTransactionKeys(accountId?: string, mode?: AppSyncMode): string[] {
    const key = this.getStorageKey('fairshare_deleted_txs', accountId, mode);
    const raw = safeLocalStorageGet(key);
    let list: string[] = [];
    if (raw) {
      try {
        list = JSON.parse(raw);
      } catch {
        list = [];
      }
    }
    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const globalKey = `fairshare_deleted_txs_${cleanAcc}`;
    const rawGlobal = safeLocalStorageGet(globalKey);
    if (rawGlobal) {
      try {
        const globalList: string[] = JSON.parse(rawGlobal);
        for (const id of globalList) {
          if (!list.includes(id)) list.push(id);
        }
      } catch {}
    }
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        for (const id of masterList) {
          if (!list.includes(id)) list.push(id);
        }
      } catch {}
    }
    return list;
  },

  getGlobalDeletedTransactionKeys(): string[] {
    const set = new Set<string>();
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const parsed = JSON.parse(masterRaw);
        if (Array.isArray(parsed)) parsed.forEach((id) => set.add(String(id).trim()));
      } catch {}
    }
    // Also scan any existing account-level deleted tx keys
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('fairshare_deleted_txs')) {
          const raw = localStorage.getItem(k);
          if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) arr.forEach((id) => set.add(String(id).trim()));
          }
        }
      }
    } catch {}
    return Array.from(set);
  },

  trackDeletedTransactionKey(txId: string, accountId?: string, mode?: AppSyncMode): void {
    if (!txId) return;
    const cleanId = String(txId).trim();

    // 1. Master global deleted transactions registry (survives any account or mode change)
    const masterKey = 'fairshare_master_deleted_txs';
    const rawMaster = safeLocalStorageGet(masterKey);
    let masterList: string[] = [];
    try {
      if (rawMaster) masterList = JSON.parse(rawMaster);
    } catch {}
    if (!masterList.includes(cleanId)) {
      masterList.push(cleanId);
      safeLocalStorageSet(masterKey, JSON.stringify(masterList));
    }

    // 2. Both OFFLINE and ONLINE modes for this account
    const modes: AppSyncMode[] = ['OFFLINE', 'ONLINE'];
    const accList = Array.from(new Set([accountId, 'acc_main', 'acc_current'].filter(Boolean) as string[]));
    for (const acc of accList) {
      for (const m of modes) {
        const key = this.getStorageKey('fairshare_deleted_txs', acc, m);
        const existing = this.getDeletedTransactionKeys(acc, m);
        if (!existing.includes(cleanId)) {
          existing.push(cleanId);
          safeLocalStorageSet(key, JSON.stringify(existing));
        }
        // Also purge immediately from fairshare_txs of both modes so switching never resurrects
        const txKey = this.getStorageKey('fairshare_txs', acc, m);
        const rawTxs = safeLocalStorageGet(txKey);
        if (rawTxs) {
          try {
            const txs: Transaction[] = JSON.parse(rawTxs);
            const remaining = txs.filter((t) => t && t.id !== cleanId && t.originalTxId !== cleanId);
            safeLocalStorageSet(txKey, JSON.stringify(remaining));
          } catch {}
        }
      }
      const globalKey = `fairshare_deleted_txs_${acc}`;
      const rawGlobal = safeLocalStorageGet(globalKey);
      let globalList: string[] = [];
      try {
        if (rawGlobal) globalList = JSON.parse(rawGlobal);
      } catch {}
      if (!globalList.includes(cleanId)) {
        globalList.push(cleanId);
        safeLocalStorageSet(globalKey, JSON.stringify(globalList));
      }
    }
  },

  isTransactionDeleted(txId: string, accountId?: string, mode?: AppSyncMode): boolean {
    if (!txId) return false;
    const cleanId = String(txId).trim();

    // Check master global list first
    const masterRaw = safeLocalStorageGet('fairshare_master_deleted_txs');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        if (masterList.includes(cleanId)) return true;
      } catch {}
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const globalKey = `fairshare_deleted_txs_${cleanAcc}`;
    const rawGlobal = safeLocalStorageGet(globalKey);
    if (rawGlobal) {
      try {
        const list: string[] = JSON.parse(rawGlobal);
        if (list.includes(cleanId)) return true;
      } catch {}
    }
    const list = this.getDeletedTransactionKeys(accountId, mode);
    return list.includes(cleanId);
  },

  getArchivedContactKeys(accountId?: string): string[] {
    const listSet = new Set<string>();
    const masterRaw = safeLocalStorageGet('fairshare_master_archived_contacts');
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        if (Array.isArray(masterList)) masterList.forEach((k) => listSet.add(k.toLowerCase().replace(/^@+/, '')));
      } catch {}
    }
    const cleanId = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const key = `fairshare_archived_contacts_${cleanId}`;
    const raw = safeLocalStorageGet(key);
    if (raw) {
      try {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) arr.forEach((k: string) => listSet.add(k.toLowerCase().replace(/^@+/, '')));
      } catch {}
    }
    // Also scan all local storage archived contact keys
    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('fairshare_archived_contacts')) {
            const r = localStorage.getItem(k);
            if (r) {
              const parsed = JSON.parse(r);
              if (Array.isArray(parsed)) {
                parsed.forEach((item) => listSet.add(String(item).toLowerCase().replace(/^@+/, '')));
              }
            }
          }
        }
      }
    } catch {}
    return Array.from(listSet);
  },

  trackArchivedContactKey(contactId: string, accountId?: string): void {
    if (!contactId) return;
    const clean = String(contactId).trim().toLowerCase().replace(/^@+/, '');

    // Master global archived contacts
    const masterKey = 'fairshare_master_archived_contacts';
    const masterRaw = safeLocalStorageGet(masterKey);
    let masterList: string[] = [];
    try {
      if (masterRaw) masterList = JSON.parse(masterRaw);
    } catch {}
    if (!masterList.includes(clean)) {
      masterList.push(clean);
      safeLocalStorageSet(masterKey, JSON.stringify(masterList));
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const accList = Array.from(new Set([cleanAcc, 'acc_current', 'acc_main'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = `fairshare_archived_contacts_${acc}`;
      const list = this.getArchivedContactKeys(acc);
      if (!list.includes(clean)) {
        list.push(clean);
        safeLocalStorageSet(key, JSON.stringify(list));
      }
    }
    // Cross-mode sync: mark isArchived in both OFFLINE and ONLINE contacts and transactions
    const modes: AppSyncMode[] = ['OFFLINE', 'ONLINE'];
    for (const acc of accList) {
      for (const m of modes) {
        const cKey = this.getStorageKey('fairshare_contacts', acc, m);
        const rawC = safeLocalStorageGet(cKey);
        if (rawC) {
          try {
            const clist: Contact[] = JSON.parse(rawC);
            let changed = false;
            const updated = clist.map((c) => {
              const matches = (c.id && c.id.toLowerCase() === clean) || (c.name && c.name.toLowerCase().replace(/^@+/, '') === clean);
              if (matches && !c.isArchived) {
                changed = true;
                return { ...c, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
              }
              return c;
            });
            if (changed) safeLocalStorageSet(cKey, JSON.stringify(updated));
          } catch {}
        }
        const tKey = this.getStorageKey('fairshare_txs', acc, m);
        const rawT = safeLocalStorageGet(tKey);
        if (rawT) {
          try {
            const tlist: Transaction[] = JSON.parse(rawT);
            let changed = false;
            const updated = tlist.map((tx) => {
              const matches = (tx.contactId && tx.contactId.toLowerCase() === clean) || (tx.contactName && tx.contactName.toLowerCase().replace(/^@+/, '') === clean);
              if (matches && !tx.isArchived) {
                changed = true;
                return { ...tx, isArchived: true, archivedAt: tx.archivedAt || new Date().toISOString() };
              }
              return tx;
            });
            if (changed) safeLocalStorageSet(tKey, JSON.stringify(updated));
          } catch {}
        }
      }
    }
  },

  untrackArchivedContactKey(contactId: string, accountId?: string): void {
    if (!contactId) return;
    const clean = String(contactId).trim().toLowerCase().replace(/^@+/, '');

    // Master global untrack
    const masterKey = 'fairshare_master_archived_contacts';
    const masterRaw = safeLocalStorageGet(masterKey);
    if (masterRaw) {
      try {
        const masterList: string[] = JSON.parse(masterRaw);
        const updated = masterList.filter((id) => id.toLowerCase().replace(/^@+/, '') !== clean);
        safeLocalStorageSet(masterKey, JSON.stringify(updated));
      } catch {}
    }

    const cleanAcc = (!accountId || accountId === 'acc_main') ? 'acc_current' : accountId;
    const accList = Array.from(new Set([cleanAcc, 'acc_current', 'acc_main'].filter(Boolean) as string[]));
    for (const acc of accList) {
      const key = `fairshare_archived_contacts_${acc}`;
      const list = this.getArchivedContactKeys(acc).filter((id) => id.toLowerCase().replace(/^@+/, '') !== clean);
      safeLocalStorageSet(key, JSON.stringify(list));
    }

    try {
      if (typeof localStorage !== 'undefined') {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('fairshare_archived_contacts')) {
            const raw = localStorage.getItem(k);
            if (raw) {
              try {
                const arr = JSON.parse(raw);
                if (Array.isArray(arr)) {
                  const filtered = arr.filter((item) => String(item).toLowerCase().replace(/^@+/, '').trim() !== clean);
                  safeLocalStorageSet(k, JSON.stringify(filtered));
                }
              } catch {}
            }
          }
        }
      }
    } catch {}

    // Cross-mode sync: restore isArchived in both OFFLINE and ONLINE contacts and transactions
    const modes: AppSyncMode[] = ['OFFLINE', 'ONLINE'];
    for (const acc of accList) {
      for (const m of modes) {
        const cKey = this.getStorageKey('fairshare_contacts', acc, m);
        const rawC = safeLocalStorageGet(cKey);
        if (rawC) {
          try {
            const clist: Contact[] = JSON.parse(rawC);
            let changed = false;
            const updated = clist.map((c) => {
              const matches = (c.id && c.id.toLowerCase() === clean) || (c.name && c.name.toLowerCase().replace(/^@+/, '') === clean);
              if (matches && c.isArchived) {
                changed = true;
                return { ...c, isArchived: false, archivedAt: undefined };
              }
              return c;
            });
            if (changed) safeLocalStorageSet(cKey, JSON.stringify(updated));
          } catch {}
        }
        const tKey = this.getStorageKey('fairshare_txs', acc, m);
        const rawT = safeLocalStorageGet(tKey);
        if (rawT) {
          try {
            const tlist: Transaction[] = JSON.parse(rawT);
            let changed = false;
            const updated = tlist.map((tx) => {
              const matches = (tx.contactId && tx.contactId.toLowerCase() === clean) || (tx.contactName && tx.contactName.toLowerCase().replace(/^@+/, '') === clean);
              if (matches && tx.isArchived) {
                changed = true;
                return { ...tx, isArchived: false, archivedAt: undefined };
              }
              return tx;
            });
            if (changed) safeLocalStorageSet(tKey, JSON.stringify(updated));
          } catch {}
        }
      }
    }
  },

  isContactArchivedInOtherMode(contactId: string, contactName?: string, accountId?: string, currentMode?: AppSyncMode): boolean {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const effectiveCurrent = currentMode || 'OFFLINE';
    const otherMode: AppSyncMode = effectiveCurrent === 'OFFLINE' ? 'ONLINE' : 'OFFLINE';
    const otherKey = this.getStorageKey('fairshare_contacts', activeId, otherMode);
    const raw = safeLocalStorageGet(otherKey);
    if (!raw) return false;
    try {
      const list: Contact[] = JSON.parse(raw);
      const cleanId = (contactId || '').toLowerCase();
      const cleanName = (contactName || '').toLowerCase().replace(/^@+/, '');
      return list.some((c) => {
        if (!c || !c.isArchived) return false;
        const cId = (c.id || '').toLowerCase();
        const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
        return (cleanId && cId === cleanId) || (cleanName && cName === cleanName);
      });
    } catch {
      return false;
    }
  },

  getContacts(accountId?: string, mode?: AppSyncMode): Contact[] {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const effectiveMode: AppSyncMode = mode || acc?.mode || 'OFFLINE';
    const primaryKey = `fairshare_contacts_${activeId}_${effectiveMode}`;
    let raw = safeLocalStorageGet(primaryKey);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (!raw && isAlias) {
      const fallbackIds = ['acc_current', 'acc_main'];
      for (const fbId of fallbackIds) {
        const fbKey = `fairshare_contacts_${fbId}_${effectiveMode}`;
        const cand = safeLocalStorageGet(fbKey);
        if (cand) {
          raw = cand;
          break;
        }
      }
    }
    if (!raw && !mode && (!acc || acc.mode !== 'OFFLINE')) {
      const altKey = `fairshare_contacts_${activeId}_ONLINE`;
      const altRaw = safeLocalStorageGet(altKey);
      if (altRaw) {
        raw = altRaw;
      }
    }
    const isOffline = effectiveMode === 'OFFLINE';
    let contacts: Contact[] = [];
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = safeLocalStorageGet(STORAGE_KEYS.CONTACTS);
      if (legacy && primaryKey.includes('acc_main_OFFLINE')) {
        safeLocalStorageSet(primaryKey, legacy);
        try {
          contacts = JSON.parse(legacy);
        } catch {
          contacts = [];
        }
      }
    } else {
      try {
        contacts = JSON.parse(raw);
      } catch {
        contacts = [];
      }
    }
    const deletedKeys = this.getDeletedContactKeys(accountId, mode);
    const deletedSet = new Set(deletedKeys.map((k) => k.toLowerCase().replace(/^@+/, '')));
    contacts = contacts.filter((c) => {
      if (!c) return false;
      const cId = (c.id || '').toLowerCase();
      const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
      return !deletedSet.has(cId) && !deletedSet.has(cName);
    });
    const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    if (archivedKeys.size > 0) {
      contacts = contacts.map((c) => {
        const cId = (c.id || '').toLowerCase();
        const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
        const cUser = (c.username || '').toLowerCase().replace(/^@+/, '');
        const isArchivedInOther = this.isContactArchivedInOtherMode(c.id, c.name, accountId, mode);
        const isArchivedByKey = archivedKeys.has(cId) || (cName && archivedKeys.has(cName)) || (cUser && archivedKeys.has(cUser));
        if (c.isArchived === false && !isArchivedInOther && !isArchivedByKey) {
          return c;
        }
        if (isArchivedByKey || isArchivedInOther || c.isArchived) {
          return { ...c, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
        }
        return c;
      });
    }
    // Ensure avatarImage and custom styling are enriched from profile cache if missing
    contacts = contacts.map((c) => {
      if (!c) return c;
      const prof = c.username || c.name ? this.getUserProfile(c.username || c.name) : null;
      if (prof) {
        return {
          ...c,
          avatarImage: c.avatarImage || prof.avatarImage,
          avatarColor: (c.customColorSet ? c.avatarColor : undefined) || prof.avatarColor || c.avatarColor,
        };
      }
      return c;
    });

    if (effectiveMode === 'OFFLINE') {
      return contacts.filter(isContactOffline);
    }
    if (effectiveMode === 'ONLINE') {
      return contacts.filter(isContactOnline);
    }
    return isOffline ? contacts.filter(isContactOffline) : contacts;
  },

  saveContacts(contacts: Contact[], accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const inferredMode = (!mode && contacts && contacts.length > 0 && contacts.every((c) => isContactOnline(c)) && !contacts.some((c) => c.mode === 'OFFLINE')) ? 'ONLINE' : undefined;
    const effectiveMode: AppSyncMode = mode || inferredMode || acc?.mode || 'OFFLINE';
    const primaryKey = `fairshare_contacts_${activeId}_${effectiveMode}`;
    const deletedKeys = this.getDeletedContactKeys(accountId, mode);
    const deletedSet = new Set(deletedKeys.map((k) => k.toLowerCase().replace(/^@+/, '')));
    const filtered = (contacts || []).filter((c) => {
      if (!c) return false;
      const cId = (c.id || '').toLowerCase();
      const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
      return !deletedSet.has(cId) && !deletedSet.has(cName);
    });

    // Record contacts avatar and styling in user profile cache for instant retrieval without flickering
    for (const c of filtered) {
      if (c && (c.avatarImage || c.avatarColor)) {
        const u = c.username || c.name;
        if (u) {
          this.saveUserProfile({
            username: u,
            name: c.name,
            avatarColor: c.avatarColor,
            avatarImage: c.avatarImage,
            phone: c.phone,
          });
        }
      }
    }

    for (const c of filtered) {
      const isArchivedInOther = this.isContactArchivedInOtherMode(c.id, c.name, accountId, mode);
      if (c.isArchived) {
        if (c.id) this.trackArchivedContactKey(c.id, accountId);
        if (c.name) this.trackArchivedContactKey(c.name, accountId);
      } else if (c.isArchived === false && !isArchivedInOther) {
        if (c.id) this.untrackArchivedContactKey(c.id, accountId);
        if (c.name) this.untrackArchivedContactKey(c.name, accountId);
      }
    }

    // Re-query after tracking or untracking archived contacts
    const activeArchivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    const processed = filtered.map((c) => {
      const cId = (c.id || '').toLowerCase();
      const cName = (c.name || '').toLowerCase().replace(/^@+/, '');
      const isArchivedInOther = this.isContactArchivedInOtherMode(c.id, c.name, accountId, mode);
      const enrichedMode = c.mode || (effectiveMode === 'ONLINE' ? 'ONLINE' : c.mode);
      if (c.isArchived === false && !isArchivedInOther) {
        return { ...c, mode: enrichedMode, isArchived: false, archivedAt: undefined };
      }
      if (c.isArchived || activeArchivedKeys.has(cId) || (cName && activeArchivedKeys.has(cName)) || isArchivedInOther) {
        return { ...c, mode: enrichedMode, isArchived: true, archivedAt: c.archivedAt || new Date().toISOString() };
      }
      return { ...c, mode: enrichedMode, isArchived: false, archivedAt: undefined };
    });

    let toSave = processed;
    if (effectiveMode === 'OFFLINE') {
      toSave = processed.filter(isContactOffline);
    } else if (effectiveMode === 'ONLINE') {
      toSave = processed.filter(isContactOnline);
    }
    const jsonStr = JSON.stringify(toSave);
    safeLocalStorageSet(primaryKey, jsonStr);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeLocalStorageSet(`fairshare_contacts_acc_current_${effectiveMode}`, jsonStr);
      safeLocalStorageSet(`fairshare_contacts_acc_main_${effectiveMode}`, jsonStr);
    }
    if (!effectiveMode || effectiveMode === 'OFFLINE' || primaryKey.includes('OFFLINE')) {
      this.notifyOfflineChange();
    }
  },

  getFriends(accountId: string): string[] {
    const raw = safeLocalStorageGet(`fairshare_friends_${accountId}`);
    if (!raw) return [];
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  },

  saveFriends(accountId: string, friends: string[]): void {
    safeLocalStorageSet(`fairshare_friends_${accountId}`, JSON.stringify(friends));
  },

  /**
   * User Profiles Cache: Stores peer usernames, avatar images, avatar colors and display names
   * so avatars are consistently rendered across all friend interactions and accounts
   */
  getUserProfile(username: string): { username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string } | null {
    if (!username) return null;
    const clean = username.toLowerCase().replace(/^@+/, '').trim();
    const raw = safeLocalStorageGet('fairshare_user_profiles_cache');
    if (!raw) return null;
    try {
      const map = JSON.parse(raw);
      return map[clean] || null;
    } catch {
      return null;
    }
  },

  saveUserProfile(profile: { username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string }): void {
    if (!profile?.username) return;
    const clean = profile.username.toLowerCase().replace(/^@+/, '').trim();
    const raw = safeLocalStorageGet('fairshare_user_profiles_cache');
    let map: Record<string, any> = {};
    try {
      if (raw) map = JSON.parse(raw);
    } catch {}
    map[clean] = {
      ...map[clean],
      ...profile,
      username: clean,
    };
    safeLocalStorageSet('fairshare_user_profiles_cache', JSON.stringify(map));
  },

  saveUserProfiles(profiles: Array<{ username: string; name?: string; avatarColor?: string; avatarImage?: string; phone?: string }>): void {
    if (!Array.isArray(profiles) || profiles.length === 0) return;
    const raw = safeLocalStorageGet('fairshare_user_profiles_cache');
    let map: Record<string, any> = {};
    try {
      if (raw) map = JSON.parse(raw);
    } catch {}
    for (const p of profiles) {
      if (!p?.username) continue;
      const clean = p.username.toLowerCase().replace(/^@+/, '').trim();
      map[clean] = {
        ...map[clean],
        ...p,
        username: clean,
      };
    }
    safeLocalStorageSet('fairshare_user_profiles_cache', JSON.stringify(map));
  },

  getTransactions(accountId?: string, mode?: AppSyncMode): Transaction[] {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const effectiveMode: AppSyncMode = mode || acc?.mode || 'OFFLINE';
    const primaryKey = `fairshare_txs_${activeId}_${effectiveMode}`;
    let raw = safeLocalStorageGet(primaryKey);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (!raw && isAlias) {
      const fallbackIds = ['acc_current', 'acc_main'];
      for (const fbId of fallbackIds) {
        const fbKey = `fairshare_txs_${fbId}_${effectiveMode}`;
        const cand = safeLocalStorageGet(fbKey);
        if (cand) {
          raw = cand;
          break;
        }
      }
    }
    let loadedMode = effectiveMode;
    if (!raw && !mode && (!acc || acc.mode !== 'OFFLINE')) {
      const altKey = `fairshare_txs_${activeId}_ONLINE`;
      const altRaw = safeLocalStorageGet(altKey);
      if (altRaw) {
        raw = altRaw;
        loadedMode = 'ONLINE';
      }
    }
    if (!raw) {
      // Check legacy once for initial migration
      const legacy = safeLocalStorageGet(STORAGE_KEYS.TRANSACTIONS);
      if (legacy && primaryKey.includes('acc_main_OFFLINE')) {
        safeLocalStorageSet(primaryKey, legacy);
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
      const isOffline = effectiveMode === 'OFFLINE';
      const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
      const processed = parsed
        .filter((tx) => !this.isTransactionDeleted(tx.id, accountId, mode) && (!tx.originalTxId || !this.isTransactionDeleted(tx.originalTxId, accountId, mode)))
        .map((tx) => {
          const cId = (tx.contactId || '').toLowerCase();
          const cName = (tx.contactName || '').toLowerCase().replace(/^@+/, '');
          const sUser = (tx.senderUsername || '').toLowerCase().replace(/^@+/, '');
          const tgUser = (tx.targetUsername || '').toLowerCase().replace(/^@+/, '');
          const isArchivedByKey = archivedKeys.size > 0 && (
            archivedKeys.has(cId) ||
            (cName && archivedKeys.has(cName)) ||
            (sUser && archivedKeys.has(sUser)) ||
            (tgUser && archivedKeys.has(tgUser))
          );
          const shouldBeArchived = Boolean(tx.isArchived) || isArchivedByKey;
          return {
            ...tx,
            mode: tx.mode || loadedMode,
            settled: Boolean(tx.settled),
            isArchived: shouldBeArchived ? true : tx.isArchived,
            originalAmount: tx.originalAmount ?? Math.abs(tx.signedAmount),
            originalCurrency: tx.originalCurrency ?? 'USD',
          };
        });

      let modeFiltered = processed;
      if (mode) {
        if (mode === 'ONLINE') {
          modeFiltered = processed.filter(isTransactionOnline);
        } else if (mode === 'OFFLINE') {
          modeFiltered = processed.filter(isTransactionOffline);
        }
      } else if (loadedMode === 'ONLINE') {
        modeFiltered = processed.filter(isTransactionOnline);
      } else if (loadedMode === 'OFFLINE') {
        modeFiltered = processed.filter(isTransactionOffline);
      }

      return modeFiltered;
    } catch {
      return [];
    }
  },

  saveTransactions(transactions: Transaction[], accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const inferredMode = (!mode && transactions && transactions.length > 0 && transactions.every((t) => t.mode === 'ONLINE')) ? 'ONLINE' : undefined;
    const effectiveMode: AppSyncMode = mode || inferredMode || acc?.mode || 'OFFLINE';
    const primaryKey = `fairshare_txs_${activeId}_${effectiveMode}`;
    const archivedKeys = new Set(this.getArchivedContactKeys(accountId).map((k) => k.toLowerCase().replace(/^@+/, '')));
    const filtered = (transactions || [])
      .filter(
        (tx) => !this.isTransactionDeleted(tx.id, accountId, mode) && (!tx.originalTxId || !this.isTransactionDeleted(tx.originalTxId, accountId, mode))
      )
      .map((tx) => {
        const enrichedTx = {
          ...tx,
          mode: tx.mode || effectiveMode,
        };
        if (enrichedTx.isArchived === false) {
          return { ...enrichedTx, isArchived: false, archivedAt: undefined };
        }
        const cId = (enrichedTx.contactId || '').toLowerCase();
        const cName = (enrichedTx.contactName || '').toLowerCase().replace(/^@+/, '');
        const shouldBeArchived = Boolean(enrichedTx.isArchived) || (archivedKeys.size > 0 && (archivedKeys.has(cId) || (cName && archivedKeys.has(cName))));
        return shouldBeArchived ? { ...enrichedTx, isArchived: true } : enrichedTx;
      });

    let toSave = filtered;
    if (effectiveMode === 'OFFLINE') {
      toSave = filtered.filter(isTransactionOffline);
    } else if (effectiveMode === 'ONLINE') {
      toSave = filtered.filter(isTransactionOnline);
    }

    const jsonStr = JSON.stringify(toSave);
    safeLocalStorageSet(primaryKey, jsonStr);
    const isAlias = !accountId || accountId === 'acc_main' || accountId === 'acc_current';
    if (isAlias) {
      safeLocalStorageSet(`fairshare_txs_acc_current_${effectiveMode}`, jsonStr);
      safeLocalStorageSet(`fairshare_txs_acc_main_${effectiveMode}`, jsonStr);
    }
    if (!effectiveMode || effectiveMode === 'OFFLINE' || primaryKey.includes('OFFLINE')) {
      this.notifyOfflineChange();
    }
  },

  /**
   * Cash Balance in Wallet:
   * Separate wallet for OFFLINE and ONLINE modes so that offline operations
   * affect only the offline wallet, and online operations affect only the online wallet!
   */
  getWalletCash(accountId?: string, mode?: AppSyncMode): number {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const effectiveMode: AppSyncMode = mode || acc?.mode || 'OFFLINE';
    
    // 1. Read mode-specific key strictly for this account and mode (OFFLINE or ONLINE)
    const modeKey = `fairshare_wallet_cash_${activeId}_${effectiveMode}`;
    const rawModeVal = safeLocalStorageGet(modeKey);
    if (rawModeVal !== null) {
      return parseFloat(rawModeVal) || 0;
    }

    // 2. Fallback check for alternate guest alias keys for the SAME mode
    const fallbackIds = Array.from(new Set([activeId, 'acc_current', 'acc_main'].filter(Boolean)));
    for (const fbId of fallbackIds) {
      const fbKey = `fairshare_wallet_cash_${fbId}_${effectiveMode}`;
      const fbVal = safeLocalStorageGet(fbKey);
      if (fbVal !== null) {
        return parseFloat(fbVal) || 0;
      }
    }

    // Strictly return 0 when no cash has been stored for this mode. Never fall back to shared settings or cross-mode keys!
    return 0;
  },

  saveWalletCash(cash: number, accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const activeId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const accounts = this.getAccounts();
    const acc = accounts.find((a) => a.id === activeId);
    const effectiveMode: AppSyncMode = mode || acc?.mode || 'OFFLINE';
    const modeKey = `fairshare_wallet_cash_${activeId}_${effectiveMode}`;
    const cashStr = cash.toString();

    // 1. Save strictly to this mode's wallet key (separate wallet for OFFLINE and ONLINE)
    safeLocalStorageSet(modeKey, cashStr);

    // Keep standard alias keys in lockstep for the SAME mode
    safeLocalStorageSet(`fairshare_wallet_cash_acc_current_${effectiveMode}`, cashStr);
    safeLocalStorageSet(`fairshare_wallet_cash_acc_main_${effectiveMode}`, cashStr);

    // 2. Mirror into app settings only if this mode strictly matches current active account mode
    try {
      const activeAccount = this.getActiveAccount();
      const currentActiveMode = activeAccount?.mode || 'OFFLINE';
      if (effectiveMode === currentActiveMode) {
        const rawSettings = safeLocalStorageGet(STORAGE_KEYS.SETTINGS);
        if (rawSettings) {
          const s = JSON.parse(rawSettings);
          if (s.currentWalletCashUSD !== cash) {
            s.currentWalletCashUSD = cash;
            safeLocalStorageSet(STORAGE_KEYS.SETTINGS, JSON.stringify(s));
          }
        }
      }
    } catch {}

    this.notifyOfflineChange();
  },

  getGroups(): Group[] {
    const raw = safeLocalStorageGet(STORAGE_KEYS.GROUPS);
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
    safeLocalStorageSet(STORAGE_KEYS.GROUPS, JSON.stringify(groups));
  },

  getSettings(accountId?: string, mode?: AppSyncMode): AppSettings {
    const raw = safeLocalStorageGet(STORAGE_KEYS.SETTINGS);
    const parsed: AppSettings = raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const effectiveAccId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const effectiveMode: AppSyncMode = mode || this.getActiveAccount()?.mode || 'OFFLINE';
    parsed.currentWalletCashUSD = this.getWalletCash(effectiveAccId, effectiveMode);
    return parsed;
  },

  saveSettings(settings: AppSettings, accountId?: string, mode?: AppSyncMode): void {
    const rawActive = accountId || safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const effectiveAccId = (!rawActive || rawActive === 'acc_main') ? 'acc_current' : rawActive;
    const effectiveMode: AppSyncMode = mode || this.getActiveAccount()?.mode || 'OFFLINE';
    if (typeof settings.currentWalletCashUSD === 'number') {
      this.saveWalletCash(settings.currentWalletCashUSD, effectiveAccId, effectiveMode);
    }
    safeLocalStorageSet(STORAGE_KEYS.SETTINGS, JSON.stringify(settings));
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
    try {
      localStorage.removeItem(STORAGE_KEYS.CONTACTS);
      localStorage.removeItem(STORAGE_KEYS.TRANSACTIONS);
      localStorage.removeItem(STORAGE_KEYS.GROUPS);
    } catch {}
    inMemoryStorage.delete(STORAGE_KEYS.CONTACTS);
    inMemoryStorage.delete(STORAGE_KEYS.TRANSACTIONS);
    inMemoryStorage.delete(STORAGE_KEYS.GROUPS);
  },

  getAccounts(): UserAccount[] {
    const raw = safeLocalStorageGet(STORAGE_KEYS.ACCOUNTS);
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
    if (!Array.isArray(accounts)) return;
    const seenIds = new Set<string>();
    const seenUsers = new Set<string>();
    const seenEmails = new Set<string>();
    const deduplicated: UserAccount[] = [];

    for (const acc of accounts) {
      if (!acc || !acc.id) continue;
      const cleanId = String(acc.id).trim().toLowerCase();
      if (seenIds.has(cleanId)) continue;

      const cleanU = (acc.username || '').trim().toLowerCase().replace(/^@+/, '');
      const cleanE = (acc.email || '').trim().toLowerCase();

      // Never allow two local accounts to share the same non-empty username or email
      if (cleanU && seenUsers.has(cleanU)) continue;
      if (cleanE && seenEmails.has(cleanE)) continue;

      seenIds.add(cleanId);
      if (cleanU) seenUsers.add(cleanU);
      if (cleanE) seenEmails.add(cleanE);
      deduplicated.push(acc);
    }
    safeLocalStorageSet(STORAGE_KEYS.ACCOUNTS, JSON.stringify(deduplicated));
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
      const activeId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
      const found = realAccounts.find((a) => a && a.id === activeId);
      if (found) return found;
      const current = realAccounts.find((a) => a && a.isCurrent) || realAccounts[0];
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    if (accounts.length === 0) {
      const defaultAcc = this.createDefaultAccount();
      this.saveAccounts([defaultAcc]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
      return defaultAcc;
    }
    const activeId = safeLocalStorageGet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID);
    const normalizedActiveId = (!activeId || activeId === 'acc_main') ? 'acc_current' : activeId;
    const found = accounts.find((a) => a && (a.id === normalizedActiveId || a.id === activeId));
    if (found) {
      if (found.id === 'acc_main') {
        const normalized = { ...found, id: 'acc_current' };
        safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, 'acc_current');
        return normalized;
      }
      return found;
    }
    const current = accounts.find((a) => a && a.isCurrent) || accounts[0];
    if (current) {
      if (current.id === 'acc_main') {
        const normalized = { ...current, id: 'acc_current' };
        safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, 'acc_current');
        return normalized;
      }
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, current.id);
      return current;
    }
    const defaultAcc = this.createDefaultAccount();
    this.saveAccounts([defaultAcc]);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, defaultAcc.id);
    return defaultAcc;
  },

  setActiveAccount(id: string): UserAccount {
    const accounts = this.getAccounts();
    if (accounts.length === 0) {
      const defaultAcc = { ...this.createDefaultAccount(), id };
      this.saveAccounts([defaultAcc]);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      return defaultAcc;
    }
    const updated = accounts.map((a) => ({
      ...a,
      isCurrent: a.id === id,
    }));
    this.saveAccounts(updated);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
    return updated.find((a) => a.id === id) || accounts[0];
  },

  createAccount(accountData: Partial<UserAccount> & { name: string; avatarColor: string; mode: AppSyncMode }): UserAccount {
    const accounts = this.getAccounts().filter(
      (a) => a && a.id !== 'acc_main' && a.id !== 'acc_current' && !(a.name === 'حسابي' && !a.username && !a.email)
    );

    const cleanUser = (accountData.username || '').trim().toLowerCase().replace(/^@+/, '');
    const cleanEmail = (accountData.email || '').trim().toLowerCase();
    const incomingId = (accountData.id || '').trim().toLowerCase();

    // Check if an account already exists with the same ID, username, or email
    const existingIndex = accounts.findIndex(
      (a) =>
        (incomingId && a && a.id && a.id.toLowerCase() === incomingId) ||
        (cleanUser && a && a.username && a.username.trim().toLowerCase().replace(/^@+/, '') === cleanUser) ||
        (cleanEmail && a && a.email && a.email.trim().toLowerCase() === cleanEmail)
    );

    if (existingIndex !== -1) {
      const existing = accounts[existingIndex];
      const merged: UserAccount = {
        ...existing,
        ...accountData,
        id: existing.id,
        isCurrent: true,
      };
      const updated = accounts.map((a, idx) => ({ ...a, isCurrent: idx === existingIndex }));
      updated[existingIndex] = merged;
      this.saveAccounts(updated);
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, merged.id);
      this.notifyOfflineChange();
      return merged;
    }

    const newAccount: UserAccount = {
      id: accountData.id || `acc_${Date.now()}`,
      name: accountData.name,
      username: accountData.username,
      email: accountData.email,
      phone: accountData.phone,
      age: accountData.age,
      avatarColor: accountData.avatarColor,
      avatarImage: accountData.avatarImage,
      createdAt: accountData.createdAt || new Date().toISOString(),
      mode: accountData.mode,
      isCurrent: true,
    };
    const updated: UserAccount[] = accounts.map((a) => ({ ...a, isCurrent: false }));
    updated.push(newAccount);
    this.saveAccounts(updated);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, newAccount.id);
    this.notifyOfflineChange();
    return newAccount;
  },

  updateAccount(id: string, updates: Partial<UserAccount>): UserAccount {
    const accounts = this.getAccounts();
    const existingIndex = accounts.findIndex((a) => a && a.id === id);

    // Prevent collision with another existing account's username or email
    const cleanU = (updates.username || '').trim().toLowerCase().replace(/^@+/, '');
    const cleanE = (updates.email || '').trim().toLowerCase();
    if (cleanU || cleanE) {
      const isDup = accounts.some((a) => {
        if (!a || a.id === id) return false;
        const uMatch = cleanU && a.username && a.username.trim().toLowerCase().replace(/^@+/, '') === cleanU;
        const eMatch = cleanE && a.email && a.email.trim().toLowerCase() === cleanE;
        return uMatch || eMatch;
      });
      if (isDup) {
        console.warn('[StorageService] Refusing updateAccount with duplicate username/email');
        if (cleanU) delete (updates as any).username;
        if (cleanE) delete (updates as any).email;
      }
    }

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
      safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, id);
      this.notifyOfflineChange();
      return newAcc;
    }
    const updatedAcc: UserAccount = {
      ...accounts[existingIndex],
      ...updates,
    };
    const updatedList = accounts.map((a, idx) => (idx === existingIndex ? updatedAcc : a));
    this.saveAccounts(updatedList);
    this.notifyOfflineChange();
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
      this.notifyOfflineChange();
      return def;
    }
    filtered[0].isCurrent = true;
    this.saveAccounts(filtered);
    safeLocalStorageSet(STORAGE_KEYS.ACTIVE_ACCOUNT_ID, filtered[0].id);
    this.notifyOfflineChange();
    return filtered[0];
  },

  /**
   * Comprehensive Online Vault Purge:
   * Wipes all online data keys for the given account from browser localStorage,
   * guaranteeing no exposed financial transactions remain on shared devices,
   * while completely preserving all offline accounts and offline vaults.
   */
  purgeOnlineVault(accountId: string): void {
    if (!accountId) return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (
          (k.includes(accountId) && k.includes('ONLINE')) ||
          k.startsWith(`fairshare_notifications_${accountId}`) ||
          k.startsWith(`fairshare_notifications_v1_${accountId}`) ||
          k.startsWith(`fairshare_notified_debt_deadlines_v1_${accountId}`) ||
          k.startsWith(`fairshare_txs_${accountId}`) ||
          k.startsWith(`fairshare_contacts_${accountId}`) ||
          k.startsWith(`fairshare_wallet_cash_${accountId}`) ||
          k.startsWith(`fairshare_vault_${accountId}`) ||
          k === 'fairshare_draft_ONLINE' ||
          k === `fairshare_draft_${accountId}` ||
          k === 'fairshare_wallet_cash_acc_current_ONLINE' ||
          k === 'fairshare_wallet_cash_acc_main_ONLINE' ||
          k === 'fairshare_contacts_acc_current_ONLINE' ||
          k === 'fairshare_contacts_acc_main_ONLINE' ||
          k === 'fairshare_txs_acc_current_ONLINE' ||
          k === 'fairshare_txs_acc_main_ONLINE'
        ) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach((k) => localStorage.removeItem(k));
      localStorage.removeItem('fairshare_draft_ONLINE');
      localStorage.removeItem('fairshare_wallet_cash_acc_current_ONLINE');
      localStorage.removeItem('fairshare_wallet_cash_acc_main_ONLINE');
      localStorage.removeItem('fairshare_contacts_acc_current_ONLINE');
      localStorage.removeItem('fairshare_contacts_acc_main_ONLINE');
      localStorage.removeItem('fairshare_txs_acc_current_ONLINE');
      localStorage.removeItem('fairshare_txs_acc_main_ONLINE');
    } catch {}
  },
};
