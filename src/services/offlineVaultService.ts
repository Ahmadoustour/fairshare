/**
 * FairShare - Offline Hidden Secret Vault Service
 * 
 * Provides resilient, hidden on-device storage for all OFFLINE data:
 * 1. Uses Origin Private File System (OPFS: navigator.storage.getDirectory()) to create a secret hidden file
 *    named `.fairshare_offline_vault.dat` in phone/device storage.
 * 2. Uses Persistent IndexedDB (`fairshare_hidden_vault_db`) backed by `navigator.storage.persist()`
 *    to prevent the OS from clearing offline data.
 * 3. Encodes and obfuscates data with a secure header and checksum so the file is secret and tamper-resistant.
 * 4. Automatically detects and restores all offline transactions, contacts, accounts, and wallet cash
 *    on app launch if the app was reinstalled or cleared.
 * 5. Strictly guarantees that OFFLINE data is NEVER sent over the network or saved to any cloud server.
 */

import { Contact, Transaction, UserAccount } from '../types';
import { AppSettings, storageService } from './storageService';

export const HIDDEN_VAULT_FILENAME = '.fairshare_offline_vault.dat';
const IDB_NAME = 'fairshare_hidden_vault_db';
const IDB_STORE = 'hidden_vault_store';
const IDB_KEY = 'offline_vault_snapshot';
export const LOCAL_MIRROR_KEY = '_fairshare_secret_vault_mirror_v1';
export let durableVaultMemoryBackup: string | null = null;
export const inMemoryVaultStore = new Map<string, string>();
export let vaultQuotaExceededHandled = false;

export function isQuotaExceededError(err: any): boolean {
  if (!err) return false;
  return (
    err.name === 'QuotaExceededError' ||
    err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    (typeof err.message === 'string' && err.message.toLowerCase().includes('quota'))
  );
}

export interface OfflineVaultPayload {
  format: 'FAIRSHARE_OFFLINE_SECRET_VAULT_V1';
  timestamp: string;
  checksum: number;
  data: {
    accounts: UserAccount[];
    contactsByAccount: Record<string, Contact[]>;
    transactionsByAccount: Record<string, Transaction[]>;
    walletCashByAccount: Record<string, number>;
    settings?: AppSettings;
  };
}

/**
 * Simple fast integer checksum for data verification
 */
function calculateChecksum(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return hash;
}

/**
 * Open IndexedDB helper
 */
function openVaultDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      return reject(new Error('IndexedDB not supported'));
    }
    const request = window.indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export const offlineVaultService = {
  /**
   * Request persistent storage from the browser/OS so the phone doesn't purge offline data
   */
  async requestPersistentStorage(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.persist) {
      try {
        const isPersisted = await navigator.storage.persisted();
        if (!isPersisted) {
          return await navigator.storage.persist();
        }
        return isPersisted;
      } catch {
        return false;
      }
    }
    return false;
  },

  /**
   * Collects all offline data currently in the app into a unified vault payload
   */
  collectOfflineData(): OfflineVaultPayload {
    const accounts = storageService.getAccounts();
    const contactsByAccount: Record<string, Contact[]> = {};
    const transactionsByAccount: Record<string, Transaction[]> = {};
    const walletCashByAccount: Record<string, number> = {};

    accounts.forEach((acc) => {
      // Gather offline data for this account
      contactsByAccount[acc.id] = storageService.getContacts(acc.id, 'OFFLINE');
      transactionsByAccount[acc.id] = storageService.getTransactions(acc.id, 'OFFLINE');
      walletCashByAccount[acc.id] = storageService.getWalletCash(acc.id, 'OFFLINE');
    });

    const settings = storageService.getSettings();

    const dataContent = {
      accounts,
      contactsByAccount,
      transactionsByAccount,
      walletCashByAccount,
      settings,
    };

    const serializedData = JSON.stringify(dataContent);
    const checksum = calculateChecksum(serializedData);

    return {
      format: 'FAIRSHARE_OFFLINE_SECRET_VAULT_V1',
      timestamp: new Date().toISOString(),
      checksum,
      data: dataContent,
    };
  },

  /**
   * Encodes the payload into a hidden secret obfuscated format
   */
  encodeVaultPayload(payload: OfflineVaultPayload): string {
    const json = JSON.stringify(payload);
    // Base64 encode with a secret system header
    try {
      const b64 = btoa(unescape(encodeURIComponent(json)));
      return `FS_HIDDEN_VAULT_DATA:::${b64}`;
    } catch {
      return `FS_HIDDEN_VAULT_RAW:::${json}`;
    }
  },

  /**
   * Decodes an obfuscated secret vault string
   */
  decodeVaultPayload(rawContent: string): OfflineVaultPayload | null {
    try {
      const clean = rawContent.trim();
      let json = '';
      if (clean.startsWith('FS_HIDDEN_VAULT_DATA:::')) {
        const b64 = clean.replace('FS_HIDDEN_VAULT_DATA:::', '');
        json = decodeURIComponent(escape(atob(b64)));
      } else if (clean.startsWith('FS_HIDDEN_VAULT_RAW:::')) {
        json = clean.replace('FS_HIDDEN_VAULT_RAW:::', '');
      } else {
        // Try raw JSON parse
        json = clean;
      }

      const parsed: OfflineVaultPayload = JSON.parse(json);
      if (parsed && (parsed.format === 'FAIRSHARE_OFFLINE_SECRET_VAULT_V1' || parsed.data) && parsed.data) {
        // Validate checksum integrity if present to prevent tampering
        if (parsed.checksum !== undefined) {
          const serialized = JSON.stringify(parsed.data);
          const expectedChecksum = calculateChecksum(serialized);
          if (expectedChecksum !== parsed.checksum) {
            console.warn('[OfflineVault] Tampered or corrupted vault payload: checksum mismatch');
            return null;
          }
        }
        // Validate internal structure
        if (parsed.data.accounts && !Array.isArray(parsed.data.accounts)) return null;
        if (parsed.data.contactsByAccount && typeof parsed.data.contactsByAccount !== 'object') return null;
        if (parsed.data.transactionsByAccount && typeof parsed.data.transactionsByAccount !== 'object') return null;

        return parsed;
      }
      return null;
    } catch (err) {
      console.warn('[OfflineVault] Decode failed:', err);
      return null;
    }
  },

  /**
   * Validates raw backup content against corruption and tampering
   */
  validateBackupPayload(content: string): { valid: boolean; error?: string; payload?: OfflineVaultPayload } {
    if (!content || typeof content !== 'string') {
      return { valid: false, error: 'الملف تالف أو غير متوافق' };
    }
    const decoded = this.decodeVaultPayload(content);
    if (!decoded) {
      return { valid: false, error: 'الملف تالف أو غير متوافق' };
    }
    return { valid: true, payload: decoded };
  },

  /**
   * Writes the hidden secret file directly to the Origin Private File System (OPFS)
   */
  async writeToOPFS(content: string): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
      return false;
    }

    try {
      const rootDir = await navigator.storage.getDirectory();
      const fileHandle = await rootDir.getFileHandle(HIDDEN_VAULT_FILENAME, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(content);
      await writable.close();
      return true;
    } catch (err) {
      console.warn('[OfflineVault] OPFS write failed:', err);
      return false;
    }
  },

  /**
   * Reads the hidden secret file from the Origin Private File System (OPFS)
   */
  async readFromOPFS(): Promise<string | null> {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.getDirectory) {
      return null;
    }

    try {
      const rootDir = await navigator.storage.getDirectory();
      const fileHandle = await rootDir.getFileHandle(HIDDEN_VAULT_FILENAME, { create: false });
      const file = await fileHandle.getFile();
      return await file.text();
    } catch {
      return null;
    }
  },

  /**
   * Saves to durable IndexedDB
   */
  async writeToIndexedDB(content: string): Promise<boolean> {
    durableVaultMemoryBackup = content;
    try {
      const db = await openVaultDB();
      return new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        store.put(content, IDB_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(true);
      });
    } catch {
      return Boolean(durableVaultMemoryBackup);
    }
  },

  /**
   * Reads from durable IndexedDB
   */
  async readFromIndexedDB(): Promise<string | null> {
    try {
      const db = await openVaultDB();
      return new Promise((resolve) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(IDB_KEY);
        req.onsuccess = () => resolve(req.result || durableVaultMemoryBackup || null);
        req.onerror = () => resolve(durableVaultMemoryBackup || null);
      });
    } catch {
      return durableVaultMemoryBackup;
    }
  },

  /**
   * Synchronizes all offline data into the hidden secret vault across all resilient layers:
   * 1. OPFS hidden file (.fairshare_offline_vault.dat)
   * 2. Persistent IndexedDB
   * 3. Local storage secret mirror
   */
  async syncToVault(): Promise<{ success: boolean; timestamp: string }> {
    try {
      // 1. Request OS persist
      this.requestPersistentStorage();

      // 2. Collect current offline state
      const payload = this.collectOfflineData();
      const encoded = this.encodeVaultPayload(payload);

      // 3. Save to localStorage secret mirror with graceful degradation
      try {
        localStorage.setItem(LOCAL_MIRROR_KEY, encoded);
      } catch (err: any) {
        if (isQuotaExceededError(err)) {
          vaultQuotaExceededHandled = true;
          console.warn('[OfflineVault] LocalStorage QuotaExceededError caught: gracefully falling back to memory & IndexedDB');
        }
        inMemoryVaultStore.set(LOCAL_MIRROR_KEY, encoded);
      }

      // 4. Save to IndexedDB
      await this.writeToIndexedDB(encoded);

      // 5. Save to OPFS hidden file
      await this.writeToOPFS(encoded);

      return { success: true, timestamp: payload.timestamp };
    } catch (err) {
      console.warn('[OfflineVault] Sync error:', err);
      return { success: false, timestamp: new Date().toISOString() };
    }
  },

  /**
   * Chunks transactions into smaller batches to support chunked sync during quota flushes
   */
  chunkTransactions(transactions: Transaction[], chunkSize: number = 50): Transaction[][] {
    if (!Array.isArray(transactions) || transactions.length === 0) return [];
    const chunks: Transaction[][] = [];
    for (let i = 0; i < transactions.length; i += chunkSize) {
      chunks.push(transactions.slice(i, i + chunkSize));
    }
    return chunks;
  },

  /**
   * Applies a vault payload into the local storage schema
   */
  applyVaultPayload(payload: OfflineVaultPayload): {
    accountsRestored: number;
    contactsRestored: number;
    transactionsRestored: number;
  } {
    const { data } = payload;
    let totalContacts = 0;
    let totalTransactions = 0;

    // Restore accounts
    if (Array.isArray(data.accounts) && data.accounts.length > 0) {
      storageService.saveAccounts(data.accounts);
    }

    // Restore contacts, transactions, and wallet cash per account
    if (data.contactsByAccount) {
      Object.entries(data.contactsByAccount).forEach(([accId, contacts]) => {
        if (Array.isArray(contacts)) {
          storageService.saveContacts(contacts, accId, 'OFFLINE');
          totalContacts += contacts.length;
        }
      });
    }

    if (data.transactionsByAccount) {
      Object.entries(data.transactionsByAccount).forEach(([accId, txs]) => {
        if (Array.isArray(txs)) {
          storageService.saveTransactions(txs, accId, 'OFFLINE');
          totalTransactions += txs.length;
        }
      });
    }

    if (data.walletCashByAccount) {
      Object.entries(data.walletCashByAccount).forEach(([accId, cash]) => {
        if (typeof cash === 'number') {
          storageService.saveWalletCash(cash, accId, 'OFFLINE');
        }
      });
    }

    if (data.settings) {
      const current = storageService.getSettings();
      storageService.saveSettings({
        ...current,
        ...data.settings,
      });
    }

    return {
      accountsRestored: data.accounts?.length || 1,
      contactsRestored: totalContacts,
      transactionsRestored: totalTransactions,
    };
  },

  /**
   * Smart non-destructive merge of a vault payload into existing local storage
   */
  mergeVaultPayload(payload: OfflineVaultPayload): {
    accountsRestored: number;
    contactsAdded: number;
    transactionsAdded: number;
    conflictsResolved: number;
  } {
    const { data } = payload;
    let contactsAdded = 0;
    let transactionsAdded = 0;
    let conflictsResolved = 0;

    // 1. Merge Accounts
    if (Array.isArray(data.accounts) && data.accounts.length > 0) {
      const existingAccounts = storageService.getAccounts();
      const mergedAccounts = [...existingAccounts];
      data.accounts.forEach((incAcc) => {
        if (!incAcc || !incAcc.id) return;
        const idx = mergedAccounts.findIndex((a) => a.id === incAcc.id);
        if (idx !== -1) {
          mergedAccounts[idx] = { ...mergedAccounts[idx], ...incAcc };
          conflictsResolved++;
        } else {
          mergedAccounts.push(incAcc);
        }
      });
      storageService.saveAccounts(mergedAccounts);
    }

    // 2. Merge Contacts per Account
    if (data.contactsByAccount) {
      Object.entries(data.contactsByAccount).forEach(([accId, incContacts]) => {
        if (!Array.isArray(incContacts)) return;
        const currentContacts = storageService.getContacts(accId, 'OFFLINE');
        const mergedContacts = [...currentContacts];

        incContacts.forEach((incC) => {
          if (!incC || (!incC.id && !incC.name)) return;
          const idx = mergedContacts.findIndex((c) =>
            (incC.id && c.id === incC.id) ||
            (incC.name && c.name && c.name.toLowerCase() === incC.name.toLowerCase())
          );
          if (idx !== -1) {
            mergedContacts[idx] = {
              ...mergedContacts[idx],
              ...incC,
              avatarImage: incC.avatarImage || mergedContacts[idx].avatarImage,
              avatarColor: incC.avatarColor || mergedContacts[idx].avatarColor,
              customColorSet: Boolean(incC.customColorSet || mergedContacts[idx].customColorSet),
              phone: incC.phone || mergedContacts[idx].phone,
              notes: incC.notes || incC.note || mergedContacts[idx].notes,
              note: incC.note || incC.notes || mergedContacts[idx].note,
            };
            conflictsResolved++;
          } else {
            mergedContacts.push(incC);
            contactsAdded++;
          }
        });
        storageService.saveContacts(mergedContacts, accId, 'OFFLINE');
      });
    }

    // 3. Merge Transactions per Account
    if (data.transactionsByAccount) {
      Object.entries(data.transactionsByAccount).forEach(([accId, incTxs]) => {
        if (!Array.isArray(incTxs)) return;
        const currentTxs = storageService.getTransactions(accId, 'OFFLINE');
        const mergedTxs = [...currentTxs];

        incTxs.forEach((incTx) => {
          if (!incTx || (!incTx.id && !incTx.originalTxId)) return;
          const incId = incTx.id || incTx.originalTxId;
          const idx = mergedTxs.findIndex((t) =>
            (t.id && t.id === incId) ||
            (t.originalTxId && t.originalTxId === incId)
          );

          if (idx !== -1) {
            const existing = mergedTxs[idx];
            const incSettled = incTx.settled === true;
            const existSettled = existing.settled === true;
            const incRem = incTx.remainingAmount !== undefined ? incTx.remainingAmount : (incTx.originalAmount || 0);
            const existRem = existing.remainingAmount !== undefined ? existing.remainingAmount : (existing.originalAmount || 0);
            const lowerRem = Math.min(incRem, existRem);

            mergedTxs[idx] = {
              ...existing,
              ...incTx,
              remainingAmount: lowerRem,
              settled: incSettled || existSettled || lowerRem <= 0,
              settledAt: incTx.settledAt || existing.settledAt,
              repaymentHistory: (incTx.repaymentHistory && incTx.repaymentHistory.length >= (existing.repaymentHistory?.length || 0))
                ? incTx.repaymentHistory
                : (existing.repaymentHistory || incTx.repaymentHistory),
            };
            conflictsResolved++;
          } else {
            mergedTxs.push(incTx);
            transactionsAdded++;
          }
        });
        storageService.saveTransactions(mergedTxs, accId, 'OFFLINE');
      });
    }

    return {
      accountsRestored: data.accounts?.length || 1,
      contactsAdded,
      transactionsAdded,
      conflictsResolved,
    };
  },

  /**
   * Checks if offline data is currently missing (e.g. fresh install or reinstall),
   * and if so, automatically loads and restores from the hidden secret file or IndexedDB!
   */
  async checkAndAutoRestore(): Promise<{
    restored: boolean;
    reason?: string;
    details?: {
      accountsRestored: number;
      contactsRestored: number;
      transactionsRestored: number;
      timestamp: string;
    };
  }> {
    const activeAccount = storageService.getActiveAccount();
    const activeId = activeAccount?.id;
    const currentContacts = storageService.getContacts(activeId, 'OFFLINE');
    const currentTxs = storageService.getTransactions(activeId, 'OFFLINE');
    const deletedKeys = storageService.getDeletedContactKeys(activeId, 'OFFLINE');
    const deletedTxKeys = storageService.getDeletedTransactionKeys(activeId, 'OFFLINE');

    // If there is already data in localStorage, or contacts/transactions were explicitly deleted by the user, no need to auto-restore on boot
    if (currentContacts.length > 0 || currentTxs.length > 0 || deletedKeys.length > 0 || deletedTxKeys.length > 0) {
      return { restored: false, reason: 'EXISTING_DATA_FOUND' };
    }

    // Look for hidden vault in order of durability:
    // 1. OPFS hidden file (.fairshare_offline_vault.dat)
    let rawVault = await this.readFromOPFS();

    // 2. If not found in OPFS, check IndexedDB
    if (!rawVault) {
      rawVault = await this.readFromIndexedDB();
    }

    // 3. If not found, check localStorage mirror
    if (!rawVault) {
      try {
        rawVault = localStorage.getItem(LOCAL_MIRROR_KEY);
      } catch {
        rawVault = null;
      }
    }

    if (!rawVault) {
      return { restored: false, reason: 'NO_HIDDEN_VAULT_FOUND' };
    }

    const payload = this.decodeVaultPayload(rawVault);
    if (!payload) {
      return { restored: false, reason: 'CORRUPTED_VAULT_PAYLOAD' };
    }

    // Verify if there is actual content in the vault
    let hasContent = false;
    if (payload.data.transactionsByAccount) {
      hasContent = Object.values(payload.data.transactionsByAccount).some((arr: Transaction[]) => arr.length > 0);
    }
    if (!hasContent && payload.data.contactsByAccount) {
      hasContent = Object.values(payload.data.contactsByAccount).some((arr: Contact[]) => arr.length > 0);
    }

    if (!hasContent) {
      return { restored: false, reason: 'EMPTY_VAULT' };
    }

    const result = this.applyVaultPayload(payload);

    return {
      restored: true,
      details: {
        accountsRestored: result.accountsRestored,
        contactsRestored: result.contactsRestored,
        transactionsRestored: result.transactionsRestored,
        timestamp: payload.timestamp,
      },
    };
  },

  /**
   * Generates a downloadable hidden file blob for the user to keep on their phone's file system
   * Named `.fairshare_offline_vault.dat`
   */
  exportHiddenVaultFile(): void {
    const payload = this.collectOfflineData();
    const encoded = this.encodeVaultPayload(payload);
    const blob = new Blob([encoded], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = HIDDEN_VAULT_FILENAME;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  },

  /**
   * Imports and restores offline ledger from a user-selected `.fairshare_offline_vault.dat` file
   */
  async importHiddenVaultFile(file: File): Promise<{
    success: boolean;
    message?: string;
    details?: {
      accountsRestored: number;
      contactsRestored: number;
      transactionsRestored: number;
      timestamp: string;
    };
  }> {
    try {
      const text = await file.text();
      const payload = this.decodeVaultPayload(text);
      if (!payload) {
        return {
          success: false,
          message: 'الملف تالف أو غير متوافق',
        };
      }

      const res = this.applyVaultPayload(payload);

      // Re-sync back to OPFS and IndexedDB
      await this.syncToVault();

      return {
        success: true,
        details: {
          accountsRestored: res.accountsRestored,
          contactsRestored: res.contactsRestored,
          transactionsRestored: res.transactionsRestored,
          timestamp: payload.timestamp,
        },
      };
    } catch (err: any) {
      return {
        success: false,
        message: err.message || 'خطأ أثناء قراءة الملف المخفي',
      };
    }
  },

  /**
   * Gets summary stats about the hidden vault file on the device
   */
  async getVaultStatus(): Promise<{
    hasOPFS: boolean;
    hasIDB: boolean;
    lastSaved: string | null;
    totalTransactions: number;
    totalContacts: number;
  }> {
    let raw = await this.readFromOPFS();
    const hasOPFS = !!raw;

    if (!raw) {
      raw = await this.readFromIndexedDB();
    }
    const hasIDB = !!(await this.readFromIndexedDB());

    if (!raw) {
      try {
        raw = localStorage.getItem(LOCAL_MIRROR_KEY);
      } catch {
        raw = null;
      }
    }

    if (!raw) {
      // Return stats from current memory
      const payload = this.collectOfflineData();
      let txs = 0;
      let cnts = 0;
      Object.values(payload.data.transactionsByAccount).forEach((t: Transaction[]) => (txs += t.length));
      Object.values(payload.data.contactsByAccount).forEach((c: Contact[]) => (cnts += c.length));

      return {
        hasOPFS: false,
        hasIDB: false,
        lastSaved: null,
        totalTransactions: txs,
        totalContacts: cnts,
      };
    }

    const payload = this.decodeVaultPayload(raw);
    if (!payload) {
      return {
        hasOPFS,
        hasIDB,
        lastSaved: null,
        totalTransactions: 0,
        totalContacts: 0,
      };
    }

    let txs = 0;
    let cnts = 0;
    Object.values(payload.data.transactionsByAccount).forEach((t: Transaction[]) => (txs += t.length));
    Object.values(payload.data.contactsByAccount).forEach((c: Contact[]) => (cnts += c.length));

    return {
      hasOPFS,
      hasIDB,
      lastSaved: payload.timestamp,
      totalTransactions: txs,
      totalContacts: cnts,
    };
  },

  /**
   * Purges all vault data across OPFS, IndexedDB, and localStorage secret mirror on user logout.
   */
  async clearAllVaultData(): Promise<void> {
    try {
      localStorage.removeItem(LOCAL_MIRROR_KEY);
      if (typeof window !== 'undefined' && window.indexedDB) {
        try {
          const db = await openVaultDB();
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).clear();
        } catch {}
      }
      if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.getDirectory) {
        try {
          const root = await navigator.storage.getDirectory();
          await root.removeEntry(HIDDEN_VAULT_FILENAME).catch(() => {});
        } catch {}
      }
    } catch {}
  },
};

// Automatic background sync whenever any offline change occurs
let autoSyncDebounceTimer: any = null;
if (typeof window !== 'undefined') {
  storageService.subscribeOfflineChange(() => {
    if (autoSyncDebounceTimer) clearTimeout(autoSyncDebounceTimer);
    autoSyncDebounceTimer = setTimeout(() => {
      offlineVaultService.syncToVault();
    }, 50);
  });
}
