/**
 * Notification Service for FairShare
 * Manages in-app notifications, debt due-date alerts (expiries & due soon),
 * security events (password, email, logins), and transaction activity.
 */

import { AppNotification, NotificationType, Transaction } from '../types';
import { apiService } from './apiService';

const NOTIFICATIONS_PREFIX = 'fairshare_notifications_v1';
const DELETED_NOTIFICATIONS_PREFIX = 'fairshare_deleted_notifications_v1';
const NOTIFIED_CACHE_KEY = 'fairshare_notified_debt_deadlines_v1';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function getRemainingTimeText(
  dueDateStr: string,
  isArabic: boolean
): { text: string; isOverdue: boolean; diffMs: number; badgeColor: string } {
  const now = Date.now();
  const due = new Date(dueDateStr).getTime();
  const diffMs = due - now;

  if (isNaN(due)) {
    return {
      text: isArabic ? 'تاريخ غير صالح' : 'Invalid date',
      isOverdue: false,
      diffMs: 0,
      badgeColor: 'bg-slate-500/10 text-slate-600 border-slate-500/20',
    };
  }

  const absDiff = Math.abs(diffMs);
  const totalMinutes = Math.floor(absDiff / (1000 * 60));
  const totalHours = Math.floor(totalMinutes / 60);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  const minutes = totalMinutes % 60;

  if (diffMs <= 0) {
    // Overdue
    let timeStr = '';
    if (days > 0) {
      timeStr = isArabic
        ? `${days} ${days === 1 ? 'يوم' : days === 2 ? 'يومين' : 'أيام'}${hours > 0 ? ` و${hours} س` : ''}`
        : `${days}d ${hours > 0 ? `${hours}h` : ''}`.trim();
    } else if (totalHours > 0) {
      timeStr = isArabic ? `${totalHours} ساعة` : `${totalHours}h`;
    } else {
      timeStr = isArabic ? `${Math.max(1, totalMinutes)} دقيقة` : `${Math.max(1, totalMinutes)}m`;
    }

    return {
      text: isArabic ? `انقضت المهلة (منذ ${timeStr})` : `Overdue (by ${timeStr})`,
      isOverdue: true,
      diffMs,
      badgeColor: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30',
    };
  }

  // Not overdue yet
  let timeStr = '';
  if (days > 0) {
    timeStr = isArabic
      ? `${days} ${days === 1 ? 'يوم' : days === 2 ? 'يومين' : 'أيام'}${hours > 0 ? ` و${hours} س` : ''}`
      : `${days}d ${hours > 0 ? `${hours}h` : ''}`.trim();
  } else if (totalHours > 0) {
    timeStr = isArabic
      ? `${totalHours} ساعة${minutes > 0 ? ` و${minutes} د` : ''}`
      : `${totalHours}h ${minutes > 0 ? `${minutes}m` : ''}`.trim();
  } else {
    timeStr = isArabic ? `${Math.max(1, totalMinutes)} دقيقة` : `${Math.max(1, totalMinutes)}m`;
  }

  const isDueToday = totalHours < 24;
  const badgeColor = isDueToday
    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';

  return {
    text: isArabic ? `متبقي: ${timeStr}` : `${timeStr} remaining`,
    isOverdue: false,
    diffMs,
    badgeColor,
  };
}

export function isSettlementNotification(n?: { type?: string; title?: string; message?: string } | null): boolean {
  if (!n) return false;
  if (n.type === 'TRANSACTION_SETTLED') return true;
  const t = (n.title || '').toLowerCase();
  const m = (n.message || '').toLowerCase();
  const settlementKeywords = [
    'تم تسوية',
    'تصفير الرصيد',
    'تسوية وتصفير',
    'سداد وتصفية',
    'تسوية الدين',
    'تم سداد وتصفية',
    'إبراء ذمة',
    'تخفيض جزء من الدين',
    'debt settled',
    'settled in full',
    'full debt waiver',
    'debt reduction applied',
  ];
  return settlementKeywords.some((kw) => t.includes(kw) || m.includes(kw));
}

class NotificationService {
  private getStorageKey(accountId?: string): string {
    const acc = accountId || 'default';
    return `${NOTIFICATIONS_PREFIX}_${acc}`;
  }

  private getDeletedStorageKey(accountId?: string): string {
    const acc = accountId || 'default';
    return `${DELETED_NOTIFICATIONS_PREFIX}_${acc}`;
  }

  private getDeletedIdsMap(accountId?: string): Record<string, number> {
    try {
      const storage = this.getStorage();
      if (!storage) return {};
      const raw = storage.getItem(this.getDeletedStorageKey(accountId));
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return {};
      const cutoff = Date.now() - 14 * 24 * 60 * 60 * 1000;
      const cleaned: Record<string, number> = {};
      let modified = false;
      for (const [k, ts] of Object.entries(parsed)) {
        if (typeof ts === 'number' && ts >= cutoff) {
          cleaned[k] = ts;
        } else {
          modified = true;
        }
      }
      if (modified) {
        storage.setItem(this.getDeletedStorageKey(accountId), JSON.stringify(cleaned));
      }
      return cleaned;
    } catch {
      return {};
    }
  }

  private markDeletedLocally(ids: string[], accountId?: string): void {
    if (!ids.length) return;
    try {
      const storage = this.getStorage();
      if (!storage) return;
      const map = this.getDeletedIdsMap(accountId);
      const now = Date.now();
      for (const id of ids) {
        if (id) map[id] = now;
      }
      storage.setItem(this.getDeletedStorageKey(accountId), JSON.stringify(map));
    } catch {}
  }

  private getStorage(): Storage | null {
    if (typeof localStorage !== 'undefined') return localStorage;
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    return null;
  }

  private dispatchUpdateEvent() {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('fairshare_notifications_updated'));
    }
  }

  getNotifications(accountId?: string): AppNotification[] {
    try {
      const storage = this.getStorage();
      if (!storage) return [];
      const key = this.getStorageKey(accountId);
      const raw = storage.getItem(key);
      if (!raw) return [];
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];

      // Retain notifications for at least 7 days (1 week) unless explicitly deleted by user
      const oneWeekAgo = Date.now() - SEVEN_DAYS_MS;
      const deletedMap = this.getDeletedIdsMap(accountId);
      const valid = list.filter((n) => {
        if (!n || !n.id) return false;
        if (deletedMap[n.id]) return false;
        if (isSettlementNotification(n)) return false;
        const time = new Date(n.createdAt).getTime();
        return isNaN(time) || time >= oneWeekAgo;
      });

      if (valid.length !== list.length) {
        storage.setItem(key, JSON.stringify(valid));
      }
      return valid;
    } catch {
      return [];
    }
  }

  getUnreadCount(accountId?: string): number {
    const list = this.getNotifications(accountId);
    return list.filter((n) => !n.read).length;
  }

  addNotification(
    notification: Omit<AppNotification, 'id' | 'createdAt' | 'read'> & {
      id?: string;
      createdAt?: string;
      read?: boolean;
    },
    accountId?: string
  ): AppNotification {
    const newId = notification.id || `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const newNotif: AppNotification = {
      ...notification,
      id: newId,
      createdAt: notification.createdAt || new Date().toISOString(),
      read: notification.read ?? false,
      accountId: accountId || notification.accountId,
    };

    // Strict Guard: Permanently eliminate any settlement notifications on full or partial repayment
    if (isSettlementNotification(newNotif)) {
      return newNotif;
    }

    const deletedMap = this.getDeletedIdsMap(accountId);
    const list = this.getNotifications(accountId);

    // Never re-add a notification the user explicitly deleted
    if (deletedMap[newId]) {
      return newNotif;
    }

    // Avoid duplicate by ID, identical content, or transactionId + type for pending request notifications
    const existingIdx = list.findIndex(
      (n) =>
        n.id === newNotif.id ||
        (newNotif.transactionId && n.transactionId === newNotif.transactionId && n.type === newNotif.type) ||
        (newNotif.id.startsWith('mod_req_') && n.id.startsWith('mod_req_') && newNotif.transactionId && n.transactionId === newNotif.transactionId) ||
        (n.type === newNotif.type &&
          n.title === newNotif.title &&
          n.message === newNotif.message &&
          Math.abs(new Date(n.createdAt).getTime() - new Date(newNotif.createdAt).getTime()) < 5000)
    );

    if (existingIdx !== -1) {
      // Update existing notification in place with latest proposal without spamming duplicates
      list[existingIdx] = {
        ...list[existingIdx],
        id: newNotif.id,
        title: newNotif.title,
        message: newNotif.message,
        createdAt: newNotif.createdAt,
        meta: newNotif.meta,
      };
      const cleaned = list.filter(
        (n, idx) => idx === existingIdx || !(newNotif.transactionId && n.transactionId === newNotif.transactionId && n.type === newNotif.type)
      );
      try {
        const storage = this.getStorage();
        if (storage) {
          storage.setItem(this.getStorageKey(accountId), JSON.stringify(cleaned));
        }
      } catch {}
      this.dispatchUpdateEvent();
      return list[existingIdx];
    }

    const updated = [newNotif, ...list].slice(0, 150);
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    this.dispatchUpdateEvent();

    return newNotif;
  }

  mergeServerNotifications(serverItems: any[], accountId?: string): void {
    if (!Array.isArray(serverItems) || serverItems.length === 0) return;
    const deletedMap = this.getDeletedIdsMap(accountId);
    const oneWeekAgo = Date.now() - SEVEN_DAYS_MS;
    const current = this.getNotifications(accountId);
    const byId = new Map<string, AppNotification>();
    for (const item of current) {
      if (item && item.id) byId.set(item.id, item);
    }

    let changed = false;
    for (const sItem of serverItems) {
      if (!sItem || !sItem.id) continue;
      if (deletedMap[sItem.id]) continue;
      const createdMs = new Date(sItem.createdAt).getTime();
      if (!isNaN(createdMs) && createdMs < oneWeekAgo) continue;

      // Deduplicate request notifications by transactionId + type (e.g. pending debt modification or approval)
      let matchedKey = sItem.id;
      if (sItem.transactionId && (sItem.type === 'DEBT_MODIFICATION_REQUESTED' || sItem.type === 'TRANSACTION_PENDING')) {
        for (const [k, existingItem] of byId.entries()) {
          if (
            existingItem.transactionId === sItem.transactionId &&
            existingItem.type === sItem.type
          ) {
            matchedKey = k;
            break;
          }
        }
      }

      const existing = byId.get(matchedKey) || byId.get(sItem.id);
      if (!existing) {
        byId.set(sItem.id, {
          id: sItem.id,
          type: sItem.type as NotificationType,
          title: sItem.title || '',
          message: sItem.message || '',
          createdAt: sItem.createdAt || new Date().toISOString(),
          read: Boolean(sItem.read),
          transactionId: sItem.transactionId,
          accountId: accountId || sItem.accountId,
          meta: sItem.meta,
        });
        changed = true;
      } else {
        // Update in-place to reflect updated amount or message without spamming duplicate cards
        if (existing.message !== sItem.message || existing.title !== sItem.title || (sItem.read && !existing.read)) {
          byId.set(matchedKey, {
            ...existing,
            id: sItem.id,
            title: sItem.title || existing.title,
            message: sItem.message || existing.message,
            createdAt: sItem.createdAt || existing.createdAt,
            meta: sItem.meta || existing.meta,
            read: sItem.read ? true : existing.read,
          });
          changed = true;
        }
      }
    }

    if (changed) {
      const merged = Array.from(byId.values())
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 150);
      try {
        const storage = this.getStorage();
        if (storage) {
          storage.setItem(this.getStorageKey(accountId), JSON.stringify(merged));
        }
      } catch {}
      this.dispatchUpdateEvent();
    }
  }

  markAsRead(id: string, accountId?: string): void {
    const list = this.getNotifications(accountId);
    const updated = list.map((n) => (n.id === id ? { ...n, read: true } : n));
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username) {
      apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  markAllAsRead(accountId?: string): void {
    const list = this.getNotifications(accountId);
    const updated = list.map((n) => ({ ...n, read: true }));
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username) {
      apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        markAll: true,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  deleteNotification(id: string, accountId?: string): void {
    this.markDeletedLocally([id], accountId);
    const list = this.getNotifications(accountId);
    const updated = list.filter((n) => n.id !== id);
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username) {
      apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  removeNotification(id: string, accountId?: string): void {
    this.deleteNotification(id, accountId);
  }

  removePendingNotifications(_transactionId: string, _accountId?: string): void {
    // Retain notifications: Online notifications must never disappear automatically.
    // They are preserved in the user's notification center until explicitly deleted by the user or 7 days expire.
  }

  clearAll(accountId?: string): void {
    const existing = this.getNotifications(accountId);
    if (existing.length > 0) {
      this.markDeletedLocally(existing.map((n) => n.id), accountId);
    }
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.removeItem(this.getStorageKey(accountId));
      }
    } catch {}
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username) {
      apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        clearAll: true,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  /**
   * Scans transactions and triggers notifications for expired deadlines or due soon deadlines.
   */
  checkDebtDeadlines(
    transactions: Transaction[],
    accountId: string,
    currentUsername?: string,
    isArabic: boolean = true
  ): void {
    if (!Array.isArray(transactions) || transactions.length === 0) return;

    let notifiedMap: Record<string, number> = {};
    const storage = this.getStorage();
    try {
      if (storage) {
        const raw = storage.getItem(NOTIFIED_CACHE_KEY);
        if (raw) notifiedMap = JSON.parse(raw);
      }
    } catch {}

    // Helper to identify debts that have not yet been accepted/confirmed by the counterparty
    const isUnconfirmedDebt = (tx: Transaction): boolean => {
      if (tx.status === 'PENDING_APPROVAL' || tx.status === 'REJECTED' || (tx as any).status === 'PENDING') {
        return true;
      }
      if (tx.mode === 'ONLINE' && tx.status !== 'CONFIRMED') {
        return true;
      }
      if ((tx.targetUsername || tx.senderUsername) && tx.status !== 'CONFIRMED') {
        return true;
      }
      return false;
    };

    // Prune any existing premature deadline alerts (DEBT_DUE_SOON, DEBT_EXPIRED) for transactions that are unconfirmed/pending approval!
    const unconfirmedTxIdSet = new Set<string>();
    transactions.forEach((tx) => {
      const isUnsettledDatedObligation =
        (tx.flowType === 'EXPENSE' || tx.flowType === 'INCOME') && tx.settled === false;
      const isRegularDebt = !tx.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE';
      if (isUnconfirmedDebt(tx) || (!isRegularDebt && !isUnsettledDatedObligation) || tx.settled) {
        if (tx.id) unconfirmedTxIdSet.add(tx.id);
        if (tx.originalTxId) unconfirmedTxIdSet.add(tx.originalTxId);
      }
    });

    if (unconfirmedTxIdSet.size > 0) {
      const allNotifs = this.getNotifications(accountId);
      const filtered = allNotifs.filter((n) => {
        const notifTxId = n.transactionId || (n.meta as any)?.transactionId;
        if ((n.type === 'DEBT_DUE_SOON' || n.type === 'DEBT_EXPIRED') && notifTxId && unconfirmedTxIdSet.has(notifTxId)) {
          return false;
        }
        return true;
      });
      if (filtered.length !== allNotifs.length) {
        try {
          const storage = this.getStorage();
          if (storage) {
            storage.setItem(this.getStorageKey(accountId), JSON.stringify(filtered));
          }
        } catch {}
        this.dispatchUpdateEvent();
      }
    }

    const now = Date.now();

    for (const tx of transactions) {
      // STRICT REQUIREMENT: Debts that are pending approval, settled, or direct cashflows without active deferred term MUST NEVER trigger deadline alerts!
      const isUnsettledDatedObligation =
        (tx.flowType === 'EXPENSE' || tx.flowType === 'INCOME') && tx.settled === false;
      const isRegularDebt = !tx.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE';

      if (
        isUnconfirmedDebt(tx) ||
        (!isRegularDebt && !isUnsettledDatedObligation) ||
        !tx.dueDate ||
        tx.settled ||
        tx.signedAmount === 0 ||
        (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0)
      ) {
        continue;
      }

      const dueDateObj = new Date(tx.dueDate);
      if (isNaN(dueDateObj.getTime())) continue;

      // Grace period: ensure deadline extends through the entire due date day
      if (dueDateObj.getUTCHours() === 0 && dueDateObj.getUTCMinutes() === 0 && dueDateObj.getUTCSeconds() === 0) {
        dueDateObj.setUTCHours(23, 59, 59, 999);
      }
      const dueTime = dueDateObj.getTime();

      const diff = dueTime - now;
      const isOverdue = diff <= 0;
      const isDueSoon = diff > 0 && diff <= 24 * 60 * 60 * 1000; // Less than 24h

      const isDatedExpense = tx.flowType === 'EXPENSE' || (tx.isDirectCashflow && tx.signedAmount < 0);
      const isDatedIncome = tx.flowType === 'INCOME' || (tx.isDirectCashflow && tx.signedAmount > 0);
      const isCreditor = !isDatedExpense && !isDatedIncome && tx.signedAmount < 0; // counterparty owes you
      const isDebtor = isDatedExpense || (!isDatedIncome && tx.signedAmount > 0); // you owe

      const effectiveAmt =
        tx.remainingAmount !== undefined
          ? tx.remainingAmount
          : Math.abs(tx.originalAmount || tx.signedAmount);
      const amtStr = `${effectiveAmt} ${tx.originalCurrency || 'USD'}`;
      const contact = tx.contactName || (isArabic ? 'الطرف الآخر' : 'Counterparty');

      // 1. Overdue Alert
      if (isOverdue) {
        const cacheKey = `overdue_${accountId}_${tx.id}_${Math.floor(dueTime / (1000 * 3600 * 24))}`;
        if (!notifiedMap[cacheKey]) {
          notifiedMap[cacheKey] = now;

          if (isDatedExpense) {
            this.addNotification(
              {
                type: 'DEBT_EXPIRED',
                title: isArabic ? '🚨 انقضت مهلة سداد المصروف!' : '🚨 Expense Payment Overdue!',
                message: isArabic
                  ? `🚨 انقضت مهلة المصروف المستحق بمبلغ (${amtStr}) دون دفع.`
                  : `🚨 Expense of (${amtStr}) is overdue without payment.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          } else if (isDatedIncome) {
            this.addNotification(
              {
                type: 'DEBT_EXPIRED',
                title: isArabic ? '🚨 انقضت مهلة استلام العائد' : '🚨 Expected Income Overdue',
                message: isArabic
                  ? `🚨 انقضت مهلة العائد المتوقع بمبلغ (${amtStr}) دون استلام.`
                  : `🚨 Expected income of (${amtStr}) is overdue without receipt.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          } else if (isDebtor) {
            this.addNotification(
              {
                type: 'DEBT_EXPIRED',
                title: isArabic ? '🚨 انقضت مهلة سداد الدين!' : '🚨 Debt Payment Overdue!',
                message: isArabic
                  ? `انقضت مهلة سداد الدين المستحق عليك لـ ${contact} بمبلغ (${amtStr}). يرجى المبادرة بالسداد أو طلب تمديد الأجل.`
                  : `Payment of (${amtStr}) owed to ${contact} is overdue. Please settle or request an extension.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          } else if (isCreditor) {
            this.addNotification(
              {
                type: 'DEBT_EXPIRED',
                title: isArabic ? '⏰ انقضت مهلة استحقاق دين لك' : '⏰ Debt Due Date Reached',
                message: isArabic
                  ? (tx.mode === 'OFFLINE'
                      ? `انقضت مهلة سداد الدين المستحق لك على ${contact} بمبلغ (${amtStr}). يمكنك الآن تمديد الوقت أو تسجيل السداد.`
                      : `انقضت مهلة سداد الدين المستحق لك على ${contact} بمبلغ (${amtStr}). يمكنك الآن إرسال تذكير بالسداد أو تمديد الوقت.`)
                  : (tx.mode === 'OFFLINE'
                      ? `Debt of (${amtStr}) owed by ${contact} has passed its due date. You may extend the time or settle.`
                      : `Debt of (${amtStr}) owed by ${contact} has passed its due date. You may send a polite reminder or extend the time.`),
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          }
        }
      }

      // 2. Due Soon Alert (Within 24 Hours)
      if (isDueSoon) {
        const cacheKey = `due_soon_${accountId}_${tx.id}`;
        if (!notifiedMap[cacheKey]) {
          notifiedMap[cacheKey] = now;

          const hoursLeft = Math.max(1, Math.round(diff / (1000 * 60 * 60)));
          if (isDatedExpense) {
            this.addNotification(
              {
                type: 'DEBT_DUE_SOON',
                title: isArabic ? '⏰ اقترب موعد استحقاق المصروف' : '⏰ Expense Due Soon',
                message: isArabic
                  ? `⏰ تذكير: يحل موعد استحقاق مصروف (${amtStr}) غداً.`
                  : `⏰ Reminder: Expense of (${amtStr}) is due tomorrow.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          } else if (isDatedIncome) {
            this.addNotification(
              {
                type: 'DEBT_DUE_SOON',
                title: isArabic ? '⏰ اقترب موعد استلام العائد' : '⏰ Expected Income Due Soon',
                message: isArabic
                  ? `⏰ تذكير: يحل موعد استلام عائد (${amtStr}) غداً.`
                  : `⏰ Reminder: Expected income of (${amtStr}) is due tomorrow.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          } else if (isDebtor) {
            this.addNotification(
              {
                type: 'DEBT_DUE_SOON',
                title: isArabic ? '⏳ اقترب موعد سداد الدين' : '⏳ Debt Payment Due Soon',
                message: isArabic
                  ? `تذكير: يحل موعد سداد دينك لـ ${contact} (${amtStr}) خلال ${hoursLeft} ساعة تقريباً.`
                  : `Reminder: Your payment of (${amtStr}) to ${contact} is due in approx ${hoursLeft} hours.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
                  mode: tx.mode,
                },
              },
              accountId
            );
          }
        }
      }
    }

    try {
      if (storage) {
        storage.setItem(NOTIFIED_CACHE_KEY, JSON.stringify(notifiedMap));
      }
    } catch {}
  }
}

export const notificationService = new NotificationService();
