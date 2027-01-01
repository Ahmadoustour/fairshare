/**
 * Notification Service for FairShare
 * Manages in-app notifications, debt due-date alerts (expiries & due soon),
 * security events (password, email, logins), and transaction activity.
 */

import { AppNotification, NotificationType, Transaction } from '../types';
import { apiService } from './apiService';
import { createUuidV4 } from '../utils/debtMatching';

const NOTIFICATIONS_PREFIX = 'fairshare_notifications_v1';
const DELETED_NOTIFICATIONS_PREFIX = 'fairshare_deleted_notifications_v1';
const NOTIFIED_CACHE_KEY = 'fairshare_notified_debt_deadlines_v1';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function canonicalNotifTxId(txId?: string | null): string {
  return String(txId || '').trim().replace(/^tx_mirror_/, '');
}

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

  const badgeColor = 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30';

  return {
    text: isArabic ? `متبقي: ${timeStr}` : `${timeStr} remaining`,
    isOverdue: false,
    diffMs,
    badgeColor,
  };
}

export type RequestKind =
  | 'NEW_TRANSACTION'
  | 'MODIFICATION'
  | 'PARTIAL_SETTLEMENT'
  | 'FULL_SETTLEMENT'
  | 'EXTENSION';

export type DeadlineStage = 'WEEK' | 'DAY' | 'HOUR' | 'EXPIRED';

const REQUEST_LABELS_AR: Record<RequestKind, string> = {
  NEW_TRANSACTION: 'معاملة مالية جديدة',
  MODIFICATION: 'طلب تعديل',
  PARTIAL_SETTLEMENT: 'طلب سداد جزئي',
  FULL_SETTLEMENT: 'طلب سداد كلي',
  EXTENSION: 'طلب تمديد مهلة',
};

const REQUEST_LABELS_EN: Record<RequestKind, string> = {
  NEW_TRANSACTION: 'new financial transaction',
  MODIFICATION: 'modification request',
  PARTIAL_SETTLEMENT: 'partial settlement request',
  FULL_SETTLEMENT: 'full settlement request',
  EXTENSION: 'extension request',
};

export function getRequestKindLabel(kind: RequestKind, isArabic: boolean = true): string {
  return isArabic ? REQUEST_LABELS_AR[kind] : REQUEST_LABELS_EN[kind];
}

export function isDeletedAccountActorLabel(actor?: string | null): boolean {
  const clean = String(actor || '').trim().replace(/^@+/, '');
  return clean === 'حساب محذوف' || clean.toLowerCase() === 'deleted account';
}

export function formatNotificationActorHandle(actor?: string | null, isArabic: boolean = true): string {
  const cleanActor = String(actor || '').trim().replace(/^@+/, '');
  if (!cleanActor) {
    return isArabic ? 'الطرف الآخر' : 'counterparty';
  }
  if (isDeletedAccountActorLabel(cleanActor)) {
    return isArabic ? 'حساب محذوف' : 'Deleted Account';
  }
  return `@${cleanActor}`;
}

export function buildUnifiedRequestNotification(params: {
  kind: RequestKind;
  phase: 'INCOMING' | 'ACCEPTED' | 'REJECTED';
  actorUsername?: string;
  amount?: number | string;
  currency?: string;
  isArabic?: boolean;
  isShortening?: boolean;
}): { title: string; message: string } {
  const isArabic = params.isArabic ?? true;
  const handle = formatNotificationActorHandle(params.actorUsername, isArabic);
  const label =
    params.kind === 'EXTENSION' && params.isShortening
      ? (isArabic ? 'طلب تقصير مهلة' : 'deadline shortening request')
      : getRequestKindLabel(params.kind, isArabic);
  const curr = params.currency || 'USD';
  const hasAmt = params.amount !== undefined && params.amount !== null && params.amount !== '' && !isNaN(Number(params.amount));
  const amtPartAr = hasAmt ? ` بمبلغ (${params.amount} ${curr})` : '';
  const amtPartEn = hasAmt ? ` for (${params.amount} ${curr})` : '';

  if (params.phase === 'INCOMING') {
    const title = isArabic
      ? (params.kind === 'NEW_TRANSACTION' ? '📩 لديك معاملة مالية جديدة' : `📩 لديك ${label} جديد`)
      : (params.kind === 'NEW_TRANSACTION' ? '📩 New Financial Transaction' : `📩 New ${label}`);
    const message = isArabic
      ? `أرسل لك ${handle} ${label}${amtPartAr} بانتظار موافقتك.`
      : `${handle} sent you a ${label}${amtPartEn} awaiting your approval.`;
    return { title, message };
  }

  if (params.phase === 'ACCEPTED') {
    const title = isArabic ? `✅ تم قبول ${label}` : `✅ Accepted: ${label}`;
    const message = isArabic
      ? `وافق ${handle} على ${label}${amtPartAr}.`
      : `${handle} accepted your ${label}${amtPartEn}.`;
    return { title, message };
  }

  const title = isArabic ? `❌ تم رفض ${label}` : `❌ Rejected: ${label}`;
  const message = isArabic
    ? `رفض ${handle} ${label}${amtPartAr}.`
    : `${handle} rejected your ${label}${amtPartEn}.`;
  return { title, message };
}

export function formatNotificationDateTime(dateInput?: string | null, isArabic: boolean = true): string {
  const raw = String(dateInput || '').trim();
  if (!raw) return isArabic ? 'غير محدد' : 'N/A';
  const d = new Date(raw);
  if (isNaN(d.getTime())) return raw;
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hours = String(d.getHours()).padStart(2, '0');
  const minutes = String(d.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

export function buildExtensionAppliedNotification(params: {
  actorUsername?: string;
  previousDueDate?: string | null;
  newDueDate?: string | null;
  amount?: number | string;
  currency?: string;
  isArabic?: boolean;
  isShortening?: boolean;
}): { title: string; message: string } {
  const isArabic = params.isArabic ?? true;
  const handle = formatNotificationActorHandle(params.actorUsername, isArabic);
  const oldStr = formatNotificationDateTime(params.previousDueDate, isArabic);
  const newStr = formatNotificationDateTime(params.newDueDate, isArabic);
  const curr = params.currency || 'USD';
  const hasAmt =
    params.amount !== undefined &&
    params.amount !== null &&
    params.amount !== '' &&
    !isNaN(Number(params.amount));
  const amtPart = hasAmt ? ` (${params.amount} ${curr})` : '';
  const prevMs = params.previousDueDate ? new Date(params.previousDueDate).getTime() : NaN;
  const newMs = params.newDueDate ? new Date(params.newDueDate).getTime() : NaN;
  const isShort = Boolean(params.isShortening || (!isNaN(prevMs) && !isNaN(newMs) && newMs < prevMs));

  if (isArabic) {
    return {
      title: isShort ? 'تم تقصير مهلة المعاملة' : 'تم تمديد مهلة المعاملة',
      message: isShort
        ? `قام ${handle} بتقصير مهلة المعاملة من ${oldStr} الى ${newStr} بمبلغ${amtPart}`
        : `قام ${handle} بتمديد مهلة المعاملة من ${oldStr} الى ${newStr} بمبلغ${amtPart}`,
    };
  }
  return {
    title: isShort ? 'Transaction Deadline Shortened' : 'Transaction Deadline Extended',
    message: isShort
      ? `${handle} shortened the transaction deadline from ${oldStr} to ${newStr} for amount${amtPart}`
      : `${handle} extended the transaction deadline from ${oldStr} to ${newStr} for amount${amtPart}`,
  };
}

export function buildUnifiedDeadlineNotification(params: {
  stage: DeadlineStage;
  txKindLabelAr: string;
  txKindLabelEn: string;
  contactName?: string;
  includeParty?: boolean;
  amount: number | string;
  currency?: string;
  isArabic?: boolean;
}): { title: string; message: string } {
  const isArabic = params.isArabic ?? true;
  const curr = params.currency || 'USD';
  const amtStr = `${params.amount} ${curr}`;
  const cleanContact = String(params.contactName || '').trim();
  const partyAr = params.includeParty !== false && cleanContact ? ` مع ${cleanContact}` : '';
  const partyEn = params.includeParty !== false && cleanContact ? ` with ${cleanContact}` : '';

  if (params.stage === 'WEEK') {
    return {
      title: isArabic ? '⏳ متبقي أسبوع على موعد الاستحقاق' : '⏳ 1 Week Left Until Due Date',
      message: isArabic
        ? `تذكير: يتبقى أسبوع على موعد ${params.txKindLabelAr}${partyAr} بمبلغ (${amtStr}).`
        : `Reminder: 1 week left until ${params.txKindLabelEn}${partyEn} for (${amtStr}).`,
    };
  }
  if (params.stage === 'DAY') {
    return {
      title: isArabic ? '⏳ متبقي يوم واحد على موعد الاستحقاق' : '⏳ 1 Day Left Until Due Date',
      message: isArabic
        ? `تذكير: يتبقى يوم واحد على موعد ${params.txKindLabelAr}${partyAr} بمبلغ (${amtStr}).`
        : `Reminder: 1 day left until ${params.txKindLabelEn}${partyEn} for (${amtStr}).`,
    };
  }
  if (params.stage === 'HOUR') {
    return {
      title: isArabic ? '⏰ متبقي ساعة واحدة على موعد الاستحقاق' : '⏰ 1 Hour Left Until Due Date',
      message: isArabic
        ? `تذكير: يتبقى ساعة واحدة على موعد ${params.txKindLabelAr}${partyAr} بمبلغ (${amtStr}).`
        : `Reminder: 1 hour left until ${params.txKindLabelEn}${partyEn} for (${amtStr}).`,
    };
  }
  return {
    title: isArabic ? '🚨 انتهى موعد الاستحقاق' : '🚨 Due Date Expired',
    message: isArabic
      ? `انتهى موعد ${params.txKindLabelAr}${partyAr} بمبلغ (${amtStr}) دون سداد حتى الآن.`
      : `Due date expired for ${params.txKindLabelEn.replace(/\s+due\s+date$/i, '')}${partyEn} in the amount of (${amtStr}) without settlement yet.`,
  };
}

export function inferTransactionRequestKind(tx?: Partial<Transaction> | null): RequestKind {
  if (!tx) return 'NEW_TRANSACTION';
  const isSettlement = Boolean(
    tx.subType === 'SETTLEMENT' ||
    tx.debtTransactionId ||
    String(tx.id || '').startsWith('tx-settle-') ||
    String(tx.originalTxId || '').startsWith('tx-settle-') ||
    (tx.note && /طلب تأكيد سداد|تصفية حساب|سداد وتصفية|settlement claim/i.test(tx.note))
  );
  if (isSettlement) {
    const isPartial = Boolean(
      tx.pendingSettlement?.isPartial === true ||
      (tx.note && /جزئي|جزئية|partial/i.test(tx.note))
    );
    return isPartial ? 'PARTIAL_SETTLEMENT' : 'FULL_SETTLEMENT';
  }
  return 'NEW_TRANSACTION';
}

export function isDirectOnlyTransaction(tx?: Partial<Transaction> | null): boolean {
  if (!tx) return false;
  if (tx.isRequestCashflow) return false;
  if (tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE') return true;
  if (tx.isDirectDebt) return true;
  if (!tx.targetUsername && !tx.senderUsername && tx.status !== 'PENDING_APPROVAL') return true;
  return false;
}

export function isSettlementNotification(n?: { type?: string; title?: string; message?: string; meta?: any } | null): boolean {
  if (!n) return false;
  if (n.type === 'DEBT_REDUCED') return false;
  if (n.type === 'TRANSACTION_SETTLED') return true;
  const rk = n.meta?.requestKind;
  if (rk === 'PARTIAL_SETTLEMENT' || rk === 'FULL_SETTLEMENT') {
    return false;
  }
  const t = (n.title || '').toLowerCase();
  const m = (n.message || '').toLowerCase();
  if (
    t.includes('طلب سداد جزئي') ||
    m.includes('طلب سداد جزئي') ||
    t.includes('طلب سداد كلي') ||
    m.includes('طلب سداد كلي') ||
    t.includes('partial settlement request') ||
    m.includes('partial settlement request') ||
    t.includes('full settlement request') ||
    m.includes('full settlement request')
  ) {
    return false;
  }
  const settlementKeywords = [
    'تم تصفية',
    'تصفير الرصيد',
    'تصفية وتصفير',
    'سداد وتصفية',
    'تصفية الدين',
    'تصفية الحساب',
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
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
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
        if ((n.type as string) === 'ACCOUNT_SWITCHED') return false;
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
    const newId = notification.id || `notif_${createUuidV4()}`;
    const newNotif: AppNotification = {
      ...notification,
      id: newId,
      createdAt: notification.createdAt || new Date().toISOString(),
      read: notification.read ?? false,
      accountId: accountId || notification.accountId,
    };

    // Strict Guard: Permanently eliminate settlement & deprecated account switch notifications
    if ((newNotif.type as string) === 'ACCOUNT_SWITCHED' || isSettlementNotification(newNotif)) {
      return newNotif;
    }

    const deletedMap = this.getDeletedIdsMap(accountId);
    const list = this.getNotifications(accountId);

    // Never re-add a notification the user explicitly deleted
    if (deletedMap[newId]) {
      return newNotif;
    }

    // Avoid duplicate by ID, identical content, or transactionId + type for pending request notifications
    const isDeadlineNotif = newNotif.type === 'DEBT_DUE_SOON' || newNotif.type === 'DEBT_EXPIRED';
    const newCanonTxId = canonicalNotifTxId(newNotif.transactionId);
    const existingIdx = list.findIndex((n) => {
      if (n.id === newNotif.id) return true;
      const itemCanonTxId = canonicalNotifTxId(n.transactionId);
      if (isDeadlineNotif) {
        return Boolean(
          newCanonTxId &&
          itemCanonTxId === newCanonTxId &&
          n.type === newNotif.type &&
          n.meta?.deadlineStage === newNotif.meta?.deadlineStage &&
          n.meta?.dueDate === newNotif.meta?.dueDate
        );
      }
      if (newCanonTxId && itemCanonTxId === newCanonTxId && n.type === newNotif.type) {
        return true;
      }
      if (newNotif.id.startsWith('mod_req_') && n.id.startsWith('mod_req_') && newCanonTxId && itemCanonTxId === newCanonTxId) {
        return true;
      }
      return (
        n.type === newNotif.type &&
        n.title === newNotif.title &&
        n.message === newNotif.message &&
        Math.abs(new Date(n.createdAt).getTime() - new Date(newNotif.createdAt).getTime()) < 5000
      );
    });

    if (existingIdx !== -1) {
      // Update existing notification in place with latest proposal without spamming duplicates
      const prevItem = list[existingIdx];
      const contentChanged =
        prevItem.title !== newNotif.title ||
        prevItem.message !== newNotif.message ||
        prevItem.meta?.amount !== newNotif.meta?.amount ||
        prevItem.meta?.currency !== newNotif.meta?.currency;
      const shouldResetUnread =
        newNotif.read === false &&
        (contentChanged || newNotif.type === 'TRANSACTION_PENDING' || newNotif.type === 'DEBT_MODIFICATION_REQUESTED');

      // Never clobber an existing server/deterministic notification ID with a random local notif_ UUID
      // or a tx_mirror_-prefixed client ID.
      const prevIsServerOrDet = Boolean(prevItem.id && !prevItem.id.startsWith('notif_'));
      const newIsLocalRandom = !notification.id || newNotif.id.startsWith('notif_');
      const newIsMirrorForCanonical =
        newNotif.id.includes('tx_mirror_') && !prevItem.id.includes('tx_mirror_');
      const effectiveId =
        prevIsServerOrDet && (newIsLocalRandom || newIsMirrorForCanonical)
          ? prevItem.id
          : newNotif.id;
      const effectiveCreatedAt =
        effectiveId === prevItem.id && !contentChanged && prevItem.createdAt
          ? prevItem.createdAt
          : newNotif.createdAt;

      list[existingIdx] = {
        ...prevItem,
        id: effectiveId,
        title: newNotif.title,
        message: newNotif.message,
        createdAt: effectiveCreatedAt,
        meta: newNotif.meta,
        read: shouldResetUnread ? false : prevItem.read,
      };
      const cleaned = isDeadlineNotif
        ? list.filter((n, idx) => idx === existingIdx || n.id !== effectiveId)
        : list.filter(
            (n, idx) =>
              idx === existingIdx ||
              !(newCanonTxId && canonicalNotifTxId(n.transactionId) === newCanonTxId && n.type === newNotif.type)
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

  mergeServerNotifications(
    serverItems: any[],
    accountId?: string,
    deletedIds?: string[],
    options?: { ownerUserId?: string; minCreatedAt?: string }
  ): void {
    const ownerIdLow = String(options?.ownerUserId || '').trim().toLowerCase();
    const minCreatedMs = options?.minCreatedAt ? new Date(options.minCreatedAt).getTime() : NaN;
    const incomingDeletedSet = new Set(
      (Array.isArray(deletedIds) ? deletedIds : []).filter(Boolean).map(String)
    );
    if (incomingDeletedSet.size > 0) {
      this.markDeletedLocally(Array.from(incomingDeletedSet), accountId);
    }
    const hasServerItems = Array.isArray(serverItems) && serverItems.length > 0;
    if (!hasServerItems && incomingDeletedSet.size === 0 && !ownerIdLow) return;

    const deletedMap = this.getDeletedIdsMap(accountId);
    const oneWeekAgo = Date.now() - SEVEN_DAYS_MS;
    const current = this.getNotifications(accountId);
    const byId = new Map<string, AppNotification>();
    let changed = false;
    for (const item of current) {
      if (!item || !item.id) continue;
      if (incomingDeletedSet.has(item.id)) {
        changed = true;
        continue;
      }
      if (ownerIdLow && item.ownerUserId && String(item.ownerUserId).trim().toLowerCase() !== ownerIdLow) {
        changed = true;
        continue;
      }
      byId.set(item.id, item);
    }

    for (const sItem of hasServerItems ? serverItems : []) {
      if (!sItem || !sItem.id) continue;
      if (sItem.type === 'ACCOUNT_SWITCHED') continue;
      if (deletedMap[sItem.id] || incomingDeletedSet.has(String(sItem.id))) continue;
      if (isSettlementNotification(sItem)) continue;
      if (ownerIdLow && sItem.ownerUserId && String(sItem.ownerUserId).trim().toLowerCase() !== ownerIdLow) {
        continue;
      }
      const createdMs = new Date(sItem.createdAt).getTime();
      if (!sItem.ownerUserId && !Number.isNaN(minCreatedMs) && !isNaN(createdMs) && createdMs < minCreatedMs) {
        continue;
      }
      if (!isNaN(createdMs) && createdMs < oneWeekAgo) continue;

      // Deduplicate request & deadline notifications by transactionId + type so client sync polling & server push never stack duplicates
      let matchedKey = sItem.id;
      const isServerDeadline = sItem.type === 'DEBT_DUE_SOON' || sItem.type === 'DEBT_EXPIRED';
      const isServerRequestNotif =
        sItem.type === 'DEBT_MODIFICATION_REQUESTED' ||
        sItem.type === 'DEBT_MODIFICATION_ACCEPTED' ||
        sItem.type === 'DEBT_MODIFICATION_REJECTED' ||
        sItem.type === 'TRANSACTION_PENDING' ||
        sItem.type === 'TRANSACTION_CONFIRMED' ||
        sItem.type === 'TRANSACTION_REJECTED' ||
        sItem.type === 'DEBT_EXTENSION_REQUESTED' ||
        sItem.type === 'DEBT_EXTENSION_ACCEPTED' ||
        sItem.type === 'DEBT_EXTENSION_REJECTED' ||
        sItem.type === 'DEBT_EXTENDED' ||
        sItem.type === 'DEBT_REDUCED';

      const serverCanonTxId = canonicalNotifTxId(sItem.transactionId);
      if (serverCanonTxId && isServerDeadline) {
        for (const [k, existingItem] of byId.entries()) {
          if (
            canonicalNotifTxId(existingItem.transactionId) === serverCanonTxId &&
            existingItem.type === sItem.type &&
            existingItem.meta?.deadlineStage === sItem.meta?.deadlineStage &&
            existingItem.meta?.dueDate === sItem.meta?.dueDate
          ) {
            matchedKey = k;
            break;
          }
        }
      } else if (serverCanonTxId && isServerRequestNotif) {
        for (const [k, existingItem] of byId.entries()) {
          if (
            canonicalNotifTxId(existingItem.transactionId) === serverCanonTxId &&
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
          ...(sItem.ownerUserId
            ? { ownerUserId: sItem.ownerUserId }
            : options?.ownerUserId
              ? { ownerUserId: options.ownerUserId }
              : {}),
          ...(sItem.ownerCreatedAt ? { ownerCreatedAt: sItem.ownerCreatedAt } : {}),
          meta: sItem.meta,
        });
        changed = true;
      } else {
        // Update in-place to reflect updated amount, message, or unread status without spamming duplicate cards
        const serverUnreadReset =
          sItem.read === false &&
          (existing.message !== sItem.message ||
            existing.title !== sItem.title ||
            existing.createdAt !== sItem.createdAt ||
            existing.meta?.amount !== sItem.meta?.amount);
        const metaChanged =
          existing.id !== sItem.id ||
          existing.meta?.contactName !== sItem.meta?.contactName ||
          existing.meta?.counterUsername !== sItem.meta?.counterUsername ||
          existing.meta?.reason !== sItem.meta?.reason ||
          Boolean(existing.meta?.isDeletedPeerSnapshot) !== Boolean(sItem.meta?.isDeletedPeerSnapshot);
        if (
          existing.message !== sItem.message ||
          existing.title !== sItem.title ||
          existing.createdAt !== sItem.createdAt ||
          existing.meta?.amount !== sItem.meta?.amount ||
          metaChanged ||
          (sItem.read && !existing.read) ||
          serverUnreadReset
        ) {
          if (matchedKey !== sItem.id) {
            byId.delete(matchedKey);
          }
          byId.set(sItem.id, {
            ...existing,
            id: sItem.id,
            title: sItem.title || existing.title,
            message: sItem.message || existing.message,
            createdAt: sItem.createdAt || existing.createdAt,
            meta: sItem.meta || existing.meta,
            read: serverUnreadReset ? false : (sItem.read ? true : existing.read),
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
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  async markAsReadAsync(id: string, accountId?: string): Promise<{ ok: boolean; error?: string }> {
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      const res = await apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      });
      if (!res?.success) {
        return { ok: false, error: res?.error };
      }
    }
    const list = this.getNotifications(accountId);
    const updated = list.map((n) => (n.id === id ? { ...n, read: true } : n));
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    this.dispatchUpdateEvent();
    return { ok: true };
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
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        markAll: true,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  async markAllAsReadAsync(accountId?: string): Promise<{ ok: boolean; error?: string }> {
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      const res = await apiService.markServerNotificationRead({
        username: sessionUser.username,
        userId: sessionUser.id,
        markAll: true,
      });
      if (!res?.success) {
        return { ok: false, error: res?.error };
      }
    }
    const list = this.getNotifications(accountId);
    const updated = list.map((n) => ({ ...n, read: true }));
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    this.dispatchUpdateEvent();
    return { ok: true };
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
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  async deleteNotificationAsync(id: string, accountId?: string): Promise<{ ok: boolean; error?: string }> {
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      const res = await apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        notificationId: id,
      });
      if (!res?.success) {
        return { ok: false, error: res?.error };
      }
    }
    this.markDeletedLocally([id], accountId);
    const list = this.getNotifications(accountId);
    const updated = list.filter((n) => n.id !== id);
    try {
      const storage = this.getStorage();
      if (storage) {
        storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
      }
    } catch {}
    this.dispatchUpdateEvent();
    return { ok: true };
  }

  removeNotification(id: string, accountId?: string): void {
    this.deleteNotification(id, accountId);
  }

  removePendingNotifications(_transactionId: string, _accountId?: string): void {
    // Retain notifications: Online notifications must never disappear automatically.
    // They are preserved in the user's notification center until explicitly deleted by the user or 7 days expire.
  }

  pruneExpiredPendingRequestNotifications(
    expired: {
      expiredPendingTxIds?: string[];
      expiredSettleTxIds?: string[];
      expiredModTxIds?: string[];
      expiredExtTxIds?: string[];
      pendingTxIds?: string[];
      settleTxIds?: string[];
      modTxIds?: string[];
      extTxIds?: string[];
    },
    accountId?: string
  ): void {
    const toCanonSet = (ids: string[]) => {
      const set = new Set<string>();
      for (const raw of ids) {
        if (!raw) continue;
        const s = String(raw);
        set.add(s);
        const stripped = s.replace(/^tx_mirror_/, '');
        if (stripped) set.add(stripped);
      }
      return set;
    };
    const hasCanon = (set: Set<string>, id: string) => {
      if (!id) return false;
      if (set.has(id)) return true;
      const stripped = id.replace(/^tx_mirror_/, '');
      return Boolean(stripped && set.has(stripped));
    };

    const pendingSet = toCanonSet(expired.expiredPendingTxIds || expired.pendingTxIds || []);
    const settleSet = toCanonSet(expired.expiredSettleTxIds || expired.settleTxIds || []);
    const modSet = toCanonSet(expired.expiredModTxIds || expired.modTxIds || []);
    const extSet = toCanonSet(expired.expiredExtTxIds || expired.extTxIds || []);
    if (pendingSet.size === 0 && settleSet.size === 0 && modSet.size === 0 && extSet.size === 0) return;

    const list = this.getNotifications(accountId);
    const removedIds: string[] = [];
    const updated = list.filter((n) => {
      const txId = n.transactionId ? String(n.transactionId) : '';
      if (!txId) return true;
      const shouldRemove =
        (n.type === 'TRANSACTION_PENDING' && hasCanon(pendingSet, txId)) ||
        (n.type === 'DEBT_SETTLEMENT_REQUESTED' && (hasCanon(settleSet, txId) || hasCanon(pendingSet, txId))) ||
        (n.type === 'DEBT_MODIFICATION_REQUESTED' && hasCanon(modSet, txId)) ||
        (n.type === 'DEBT_EXTENSION_REQUESTED' && hasCanon(extSet, txId));
      if (shouldRemove) {
        removedIds.push(n.id);
        return false;
      }
      return true;
    });
    if (removedIds.length > 0) {
      this.markDeletedLocally(removedIds, accountId);
      try {
        const storage = this.getStorage();
        if (storage) {
          storage.setItem(this.getStorageKey(accountId), JSON.stringify(updated));
        }
      } catch {}
      this.dispatchUpdateEvent();
    }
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
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        clearAll: true,
      }).catch(() => {});
    }
    this.dispatchUpdateEvent();
  }

  async clearAllAsync(accountId?: string): Promise<{ ok: boolean; error?: string }> {
    const sessionUser = apiService.getCurrentSession()?.user;
    if (sessionUser?.username && (!accountId || !sessionUser.id || accountId === sessionUser.id)) {
      const res = await apiService.deleteServerNotification({
        username: sessionUser.username,
        userId: sessionUser.id,
        clearAll: true,
      });
      if (!res?.success) {
        return { ok: false, error: res?.error };
      }
    }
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
    this.dispatchUpdateEvent();
    return { ok: true };
  }

  clearAccountNotifications(accountId: string): void {
    if (!accountId) return;
    try {
      const storage = this.getStorage();
      if (storage) {
        const trimmed = String(accountId).trim();
        const cleanLow = trimmed.toLowerCase().replace(/^@+/, '');
        const candidates = Array.from(
          new Set([accountId, trimmed, trimmed.toLowerCase(), cleanLow, cleanLow ? `@${cleanLow}` : ''].filter(Boolean))
        );
        for (const cand of candidates) {
          storage.removeItem(this.getStorageKey(cand));
          storage.removeItem(this.getDeletedStorageKey(cand));
          storage.removeItem(`fairshare_notifications_${cand}`);
        }
        const deadlineRaw = storage.getItem(NOTIFIED_CACHE_KEY);
        if (deadlineRaw) {
          try {
            const parsed = JSON.parse(deadlineRaw);
            if (parsed && typeof parsed === 'object') {
              const prefixes = candidates.map((c) => `deadline_${c}_`);
              let changed = false;
              for (const k of Object.keys(parsed)) {
                if (prefixes.some((p) => k.startsWith(p))) {
                  delete parsed[k];
                  changed = true;
                }
              }
              if (changed) {
                storage.setItem(NOTIFIED_CACHE_KEY, JSON.stringify(parsed));
              }
            }
          } catch {}
        }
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
    _currentUsername?: string,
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
      if (tx.status === 'PENDING_APPROVAL' || tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy) || (tx as any).status === 'PENDING') {
        return true;
      }
      if ((tx.targetUsername || tx.senderUsername) && tx.status !== 'CONFIRMED') {
        return true;
      }
      return false;
    };

    // Prune any existing premature or stale deadline alerts (unconfirmed, settled, or extended to a different dueDate)
    const inactiveDeadlineTxIds = new Set<string>();
    const activeTxDueDateById = new Map<string, string>();
    transactions.forEach((tx) => {
      const isUnsettledDatedObligation =
        (tx.flowType === 'EXPENSE' || tx.flowType === 'INCOME') && tx.settled === false;
      const isRegularDebt = !tx.isDirectCashflow && tx.flowType !== 'INCOME' && tx.flowType !== 'EXPENSE';
      const isSettledOrZero =
        Boolean(tx.settled) ||
        tx.signedAmount === 0 ||
        (typeof tx.remainingAmount === 'number' && tx.remainingAmount <= 0);
      if (isUnconfirmedDebt(tx) || (!isRegularDebt && !isUnsettledDatedObligation) || isSettledOrZero || !tx.dueDate) {
        if (tx.id) inactiveDeadlineTxIds.add(tx.id);
        if (tx.originalTxId) inactiveDeadlineTxIds.add(tx.originalTxId);
      } else {
        if (tx.id) activeTxDueDateById.set(tx.id, tx.dueDate);
        if (tx.originalTxId) activeTxDueDateById.set(tx.originalTxId, tx.dueDate);
      }
    });

    if (inactiveDeadlineTxIds.size > 0 || activeTxDueDateById.size > 0) {
      const allNotifs = this.getNotifications(accountId);
      const filtered = allNotifs.filter((n) => {
        if (n.type !== 'DEBT_DUE_SOON' && n.type !== 'DEBT_EXPIRED') return true;
        const notifTxId = n.transactionId || (n.meta as any)?.transactionId;
        if (!notifTxId) return true;
        if (inactiveDeadlineTxIds.has(notifTxId)) return false;
        const activeDue = activeTxDueDateById.get(notifTxId);
        if (activeDue && n.meta?.dueDate && n.meta.dueDate !== activeDue) {
          return false;
        }
        return true;
      });
      if (filtered.length !== allNotifs.length) {
        try {
          const st = this.getStorage();
          if (st) {
            st.setItem(this.getStorageKey(accountId), JSON.stringify(filtered));
          }
        } catch {}
        this.dispatchUpdateEvent();
      }
    }

    const now = Date.now();
    const ONE_HOUR_MS = 60 * 60 * 1000;
    const ONE_DAY_MS = 24 * ONE_HOUR_MS;
    const ONE_WEEK_MS = 7 * ONE_DAY_MS;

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

      // Grace period: ensure deadline extends through the entire date-only due day
      if (dueDateObj.getUTCHours() === 0 && dueDateObj.getUTCMinutes() === 0 && dueDateObj.getUTCSeconds() === 0) {
        dueDateObj.setUTCHours(23, 59, 59, 999);
      }
      const dueTime = dueDateObj.getTime();
      const diff = dueTime - now;

      let stage: DeadlineStage | null = null;
      if (diff <= 0) {
        stage = 'EXPIRED';
      } else if (diff <= ONE_HOUR_MS) {
        stage = 'HOUR';
      } else if (diff <= ONE_DAY_MS) {
        stage = 'DAY';
      } else if (diff <= ONE_WEEK_MS) {
        stage = 'WEEK';
      }

      if (!stage) continue;

      // Non-retroactive / total-duration check:
      // E.g. if a 20h deadline is created, NEVER fire 'WEEK' or 'DAY' — only 'HOUR' and 'EXPIRED'!
      let baselineStartMs: number | null = null;
      if (Array.isArray(tx.extensionHistory) && tx.extensionHistory.length > 0) {
        const validExtTimes = tx.extensionHistory
          .filter((h) => h && h.status !== 'REJECTED' && h.extendedAt)
          .map((h) => new Date(h.extendedAt).getTime())
          .filter((t) => !isNaN(t));
        if (validExtTimes.length > 0) {
          baselineStartMs = Math.max(...validExtTimes);
        }
      }
      if (baselineStartMs === null) {
        const createdIso = (tx as any).createdAt || tx.date;
        if (createdIso) {
          const parsedCreated = new Date(createdIso).getTime();
          if (!isNaN(parsedCreated)) {
            baselineStartMs = parsedCreated;
          }
        }
      }

      const totalTermMs =
        baselineStartMs !== null && baselineStartMs < dueTime ? dueTime - baselineStartMs : null;

      if (totalTermMs !== null) {
        if (stage === 'WEEK' && totalTermMs < ONE_WEEK_MS - 15 * 60 * 1000) continue;
        if (stage === 'DAY' && totalTermMs < ONE_DAY_MS - 15 * 60 * 1000) continue;
        if (stage === 'HOUR' && totalTermMs < ONE_HOUR_MS - 5 * 60 * 1000) continue;
      }

      const canonicalId = tx.originalTxId || tx.id;
      const cacheKey = `deadline_${accountId}_${canonicalId}_${dueTime}_${stage}`;
      if (notifiedMap[cacheKey]) continue;

      notifiedMap[cacheKey] = now;

      const isDatedExpense =
        tx.flowType === 'EXPENSE' || tx.requestCashflowKind === 'EXPENSE' || (tx.isDirectCashflow && tx.signedAmount < 0);
      const isDatedIncome =
        tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || (tx.isDirectCashflow && tx.signedAmount > 0);
      const isCreditor = !isDatedExpense && !isDatedIncome && tx.signedAmount < 0;

      const txKindLabelAr = isDatedExpense
        ? 'سداد المصروف'
        : isDatedIncome
        ? 'استلام العائد'
        : isCreditor
        ? 'استحقاق الدين'
        : 'سداد الدين';
      const txKindLabelEn = isDatedExpense
        ? 'expense payment due date'
        : isDatedIncome
        ? 'income collection due date'
        : isCreditor
        ? 'debt due date'
        : 'debt repayment due date';

      const isDirectTx = isDirectOnlyTransaction(tx);
      const rawContact = String(tx.contactName || '').trim();
      const genericNames = new Set(['حسابي', 'my account', 'الطرف الآخر', 'counterparty', 'مصروف', 'عائد', 'expense', 'income']);
      const hasMeaningfulParty = Boolean(
        rawContact && !((isDatedExpense || isDatedIncome) && !tx.isRequestCashflow && genericNames.has(rawContact.toLowerCase()))
      );

      const effectiveAmt =
        tx.remainingAmount !== undefined
          ? tx.remainingAmount
          : Math.abs(tx.originalAmount || tx.signedAmount);
      const curr = tx.originalCurrency || 'USD';
      const { title, message } = buildUnifiedDeadlineNotification({
        stage,
        txKindLabelAr,
        txKindLabelEn,
        contactName: rawContact,
        includeParty: hasMeaningfulParty,
        amount: effectiveAmt,
        currency: curr,
        isArabic,
      });

      this.addNotification(
        {
          id: cacheKey,
          type: stage === 'EXPIRED' ? 'DEBT_EXPIRED' : 'DEBT_DUE_SOON',
          title,
          message,
          transactionId: tx.id,
          meta: {
            amount: effectiveAmt,
            currency: curr,
            contactName: rawContact || (isArabic ? 'الطرف الآخر' : 'Counterparty'),
            dueDate: tx.dueDate,
            mode: tx.mode,
            deadlineStage: stage,
            txKindLabel: isArabic ? txKindLabelAr : txKindLabelEn,
            isDirect: isDirectTx,
            role: (isDatedIncome || isCreditor) ? 'CREDITOR' : 'DEBTOR',
          },
        },
        accountId
      );
    }

    try {
      if (storage) {
        storage.setItem(NOTIFIED_CACHE_KEY, JSON.stringify(notifiedMap));
      }
    } catch {}
  }
}

export const notificationService = new NotificationService();
