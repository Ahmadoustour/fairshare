/**
 * Notification Service for FairShare
 * Manages in-app notifications, debt due-date alerts (expiries & due soon),
 * security events (password, email, logins), and transaction activity.
 */

import { AppNotification, NotificationType, Transaction } from '../types';

const NOTIFICATIONS_PREFIX = 'fairshare_notifications_v1';
const NOTIFIED_CACHE_KEY = 'fairshare_notified_debt_deadlines_v1';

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

class NotificationService {
  private getStorageKey(accountId?: string): string {
    const acc = accountId || 'default';
    return `${NOTIFICATIONS_PREFIX}_${acc}`;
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
      const oneWeekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const valid = list.filter((n) => {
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
    const list = this.getNotifications(accountId);
    const newNotif: AppNotification = {
      ...notification,
      id: notification.id || `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      createdAt: notification.createdAt || new Date().toISOString(),
      read: notification.read ?? false,
      accountId: accountId || notification.accountId,
    };

    // Avoid exact duplicate within short window
    const isDup = list.some(
      (n) =>
        n.type === newNotif.type &&
        n.title === newNotif.title &&
        n.message === newNotif.message &&
        Math.abs(new Date(n.createdAt).getTime() - new Date(newNotif.createdAt).getTime()) < 5000
    );

    if (!isDup) {
      const updated = [newNotif, ...list].slice(0, 80); // Keep latest 80
      try {
        const storage = this.getStorage();
        if (storage) {
          storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
        }
      } catch {}
      this.dispatchUpdateEvent();
    }

    return newNotif;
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
    this.dispatchUpdateEvent();
  }

  deleteNotification(id: string, accountId?: string): void {
    const list = this.getNotifications(accountId);
    const updated = list.filter((n) => n.id !== id);
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    this.dispatchUpdateEvent();
  }

  removePendingNotifications(_transactionId: string, _accountId?: string): void {
    // Retain notifications: Online notifications must never disappear automatically.
    // They are preserved in the user's notification center until explicitly deleted by the user or 7 days expire.
  }

  clearAll(accountId?: string): void {
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.removeItem(this.getStorageKey(accountId));
      }
    } catch {}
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

    const now = Date.now();

    for (const tx of transactions) {
      // Only debt transactions with due date and not settled
      if (!tx.dueDate || tx.settled || tx.isDirectCashflow || tx.signedAmount === 0 || tx.status === 'REJECTED') {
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

      const isCreditor = tx.signedAmount < 0; // counterparty owes you
      const isDebtor = tx.signedAmount > 0; // you owe counterparty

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

          if (isDebtor) {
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
                  ? `انقضت مهلة سداد الدين المستحق لك على ${contact} بمبلغ (${amtStr}). يمكنك الآن إرسال تذكير بالسداد أو تمديد الوقت.`
                  : `Debt of (${amtStr}) owed by ${contact} has passed its due date. You may send a polite reminder or extend the time.`,
                transactionId: tx.id,
                meta: {
                  amount: effectiveAmt,
                  currency: tx.originalCurrency || 'USD',
                  contactName: contact,
                  dueDate: tx.dueDate,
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
          if (isDebtor) {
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
