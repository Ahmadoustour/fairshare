import React, { useState } from 'react';
import {
  X,
  Bell,
  CheckCheck,
  Trash2,
  Calendar,
  Clock,
  ShieldAlert,
  UserCheck,
  Coins,
  Send,
  CheckCircle2,
  XCircle,
  HeartHandshake,
  Loader2,
  AlertCircle,
} from 'lucide-react';
import { AppNotification, NotificationType } from '../types';
import {
  notificationService,
  isSettlementNotification,
  buildUnifiedRequestNotification,
  buildUnifiedDeadlineNotification,
  buildExtensionAppliedNotification,
  formatNotificationActorHandle,
  isDeletedAccountActorLabel,
  RequestKind,
  DeadlineStage,
} from '../services/notificationService';
import { Language } from '../utils/translations';
import { NotificationsListSkeleton } from './Skeletons';

interface NotificationCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: AppNotification[];
  onRefreshNotifications: () => void;
  lang: Language;
  accountId?: string;
  onOpenReminderModal?: (txId: string) => void | Promise<void>;
  onOpenTransactionDetails?: (txId: string) => void;
  onOpenFriendRequests?: () => void;
  isLoading?: boolean;
  hasMoreServer?: boolean;
  serverUnreadCount?: number | null;
  onServerUnreadDelta?: (delta: number | 'ZERO') => void;
  onLoadMoreServer?: () => Promise<void> | void;
}

export const NotificationCenterModal: React.FC<NotificationCenterModalProps> = ({
  isOpen,
  onClose,
  notifications,
  onRefreshNotifications,
  lang,
  accountId,
  onOpenReminderModal,
  onOpenTransactionDetails,
  onOpenFriendRequests,
  isLoading = false,
  hasMoreServer = false,
  serverUnreadCount = null,
  onServerUnreadDelta,
  onLoadMoreServer,
}) => {
  const isArabic = lang === 'ar';
  type FilterCategory = 'ALL' | 'DEBT' | 'SECURITY' | 'TRANSACTIONS';
  const [filter, setFilter] = useState<FilterCategory>('ALL');
  const [showConfirmClear, setShowConfirmClear] = useState(false);
  const [isMarkingAll, setIsMarkingAll] = useState(false);
  const [isClearingAll, setIsClearingAll] = useState(false);
  const [busyNotifIds, setBusyNotifIds] = useState<string[]>([]);
  const [remindingNotifId, setRemindingNotifId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const NOTIF_PAGE_SIZE = 30;
  const [visibleCount, setVisibleCount] = useState(NOTIF_PAGE_SIZE);
  const [isLoadingMoreServer, setIsLoadingMoreServer] = useState(false);

  React.useEffect(() => {
    setVisibleCount(NOTIF_PAGE_SIZE);
  }, [filter, isOpen]);

  React.useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isClearingAll || isMarkingAll || busyNotifIds.length > 0 || remindingNotifId) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (showConfirmClear) {
        setShowConfirmClear(false);
        return;
      }
      onClose();
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, showConfirmClear, isClearingAll, isMarkingAll, busyNotifIds.length, remindingNotifId, onClose]);

  if (!isOpen) return null;

  const isGlobalBusy = isMarkingAll || isClearingAll || Boolean(remindingNotifId);

  const handleMarkAllRead = async () => {
    if (isGlobalBusy) return;
    setActionError(null);
    setIsMarkingAll(true);
    try {
      const res = await notificationService.markAllAsReadAsync(accountId);
      if (!res.ok) {
        setActionError(
          res.error ||
            (isArabic ? 'تعذر تحديد الإشعارات كمقروءة على السيرفر' : 'Could not mark notifications as read on server')
        );
        return;
      }
      onServerUnreadDelta?.('ZERO');
      onRefreshNotifications();
    } finally {
      setIsMarkingAll(false);
    }
  };

  const handleClearAll = async () => {
    if (isClearingAll || isMarkingAll) return;
    setActionError(null);
    setIsClearingAll(true);
    try {
      const res = await notificationService.clearAllAsync(accountId);
      if (!res.ok) {
        setActionError(
          res.error ||
            (isArabic ? 'تعذر مسح الإشعارات من السيرفر' : 'Could not clear notifications from server')
        );
        return;
      }
      setShowConfirmClear(false);
      onServerUnreadDelta?.('ZERO');
      onRefreshNotifications();
    } finally {
      setIsClearingAll(false);
    }
  };

  const handleItemClick = async (n: AppNotification) => {
    if (isClearingAll || isMarkingAll || busyNotifIds.includes(n.id)) return;
    setActionError(null);
    if (!n.read) {
      setBusyNotifIds((prev) => (prev.includes(n.id) ? prev : [...prev, n.id]));
      try {
        const res = await notificationService.markAsReadAsync(n.id, accountId);
        if (!res.ok) {
          setActionError(
            res.error ||
              (isArabic ? 'تعذر تحديث حالة الإشعار على السيرفر' : 'Could not update notification status on server')
          );
          return;
        }
        onServerUnreadDelta?.(-1);
        onRefreshNotifications();
      } finally {
        setBusyNotifIds((prev) => prev.filter((item) => item !== n.id));
      }
    }
    if ((n.type === 'FRIEND_REQUEST_RECEIVED' || n.type === 'FRIEND_REQUEST_ACCEPTED') && onOpenFriendRequests) {
      onClose();
      onOpenFriendRequests();
      return;
    }
    if (n.transactionId && onOpenTransactionDetails) {
      onClose();
      onOpenTransactionDetails(n.transactionId);
    }
  };

  const handleDeleteItem = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (isClearingAll || isMarkingAll || busyNotifIds.includes(id)) return;
    setActionError(null);
    setBusyNotifIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
    try {
      const target = notifications.find((item) => item.id === id);
      const res = await notificationService.deleteNotificationAsync(id, accountId);
      if (!res.ok) {
        setActionError(
          res.error ||
            (isArabic ? 'تعذر حذف الإشعار من السيرفر' : 'Could not delete notification from server')
        );
        return;
      }
      if (target && !target.read) onServerUnreadDelta?.(-1);
      onRefreshNotifications();
    } finally {
      setBusyNotifIds((prev) => prev.filter((item) => item !== id));
    }
  };

  const filtered = notifications.filter((n) => {
    if (!n) return false;
    if (isSettlementNotification(n)) return false;

    if (filter === 'DEBT') {
      return (
        n.type === 'DEBT_DUE_SOON' ||
        n.type === 'DEBT_EXPIRED' ||
        n.type === 'DEBT_REMINDER_RECEIVED' ||
        n.type === 'DEBT_EXTENSION_REQUESTED' ||
        n.type === 'DEBT_EXTENSION_ACCEPTED' ||
        n.type === 'DEBT_EXTENSION_REJECTED' ||
        n.type === 'DEBT_EXTENDED' ||
        n.type === 'DEBT_REDUCED' ||
        n.type === 'DEBT_MODIFICATION_REQUESTED' ||
        n.type === 'DEBT_MODIFICATION_ACCEPTED' ||
        n.type === 'DEBT_MODIFICATION_REJECTED'
      );
    }
    if (filter === 'SECURITY') {
      return (
        n.type === 'SECURITY_EMAIL_CHANGED' ||
        n.type === 'SECURITY_PASSWORD_CHANGED' ||
        n.type === 'SECURITY_LOGIN_DETECTED' ||
        n.type === 'ACCOUNT_CREATED'
      );
    }
    if (filter === 'TRANSACTIONS') {
      return (
        n.type === 'TRANSACTION_PENDING' ||
        n.type === 'TRANSACTION_CONFIRMED' ||
        n.type === 'TRANSACTION_REJECTED' ||
        n.type === 'FRIEND_REQUEST_RECEIVED' ||
        n.type === 'FRIEND_REQUEST_ACCEPTED'
      );
    }
    return true;
  });

  // Strictly sort notifications from newest to oldest (من الأحدث إلى الأقدم)
  const sortedFiltered = [...filtered].sort((a, b) => {
    const tA = new Date(a.createdAt).getTime();
    const tB = new Date(b.createdAt).getTime();
    return (isNaN(tB) ? 0 : tB) - (isNaN(tA) ? 0 : tA);
  });

  const localUnreadCount = notifications.filter((n) => !n.read).length;
  const unreadCount =
    typeof serverUnreadCount === 'number' && Number.isFinite(serverUnreadCount) && serverUnreadCount >= 0
      ? Math.max(serverUnreadCount, localUnreadCount)
      : localUnreadCount;

  const getNotificationIcon = (type: NotificationType) => {
    switch (type) {
      case 'DEBT_EXPIRED':
        return <Clock className="w-4 h-4 text-rose-500" />;
      case 'DEBT_DUE_SOON':
        return <Calendar className="w-4 h-4 text-amber-500" />;
      case 'DEBT_EXTENSION_REQUESTED':
      case 'DEBT_EXTENDED':
        return <Calendar className="w-4 h-4 text-blue-500" />;
      case 'DEBT_EXTENSION_ACCEPTED':
      case 'DEBT_MODIFICATION_ACCEPTED':
        return <CheckCircle2 className="w-4 h-4 text-emerald-500" />;
      case 'DEBT_REDUCED':
        return <HeartHandshake className="w-4 h-4 text-emerald-500" />;
      case 'DEBT_EXTENSION_REJECTED':
      case 'DEBT_MODIFICATION_REJECTED':
        return <XCircle className="w-4 h-4 text-rose-500" />;
      case 'DEBT_MODIFICATION_REQUESTED':
        return <Coins className="w-4 h-4 text-blue-500" />;
      case 'SECURITY_EMAIL_CHANGED':
      case 'SECURITY_PASSWORD_CHANGED':
        return <ShieldAlert className="w-4 h-4 text-amber-500" />;
      case 'SECURITY_LOGIN_DETECTED':
      case 'ACCOUNT_CREATED':
        return <UserCheck className="w-4 h-4 text-emerald-500" />;
      case 'FRIEND_REQUEST_RECEIVED':
      case 'FRIEND_REQUEST_ACCEPTED':
        return <UserCheck className="w-4 h-4 text-blue-500" />;
      case 'TRANSACTION_CONFIRMED':
      case 'TRANSACTION_SETTLED':
        return <CheckCircle2 className="w-4 h-4 text-emerald-500" />;
      case 'TRANSACTION_REJECTED':
        return <XCircle className="w-4 h-4 text-rose-500" />;
      default:
        return <Bell className="w-4 h-4 text-slate-500 dark:text-slate-400" />;
    }
  };

  const formatRelativeTime = (isoString: string): string => {
    const diff = Date.now() - new Date(isoString).getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) return isArabic ? `منذ ${days} ${days === 1 ? 'يوم' : 'أيام'}` : `${days}d ago`;
    if (hours > 0) return isArabic ? `منذ ${hours} ${hours === 1 ? 'ساعة' : 'ساعات'}` : `${hours}h ago`;
    if (minutes > 0) return isArabic ? `منذ ${minutes} دقيقة` : `${minutes}m ago`;
    return isArabic ? 'الآن' : 'Just now';
  };

  const getLocalizedNotification = (item: AppNotification, arabicMode: boolean): { title: string; message: string } => {
    switch (item.type) {
      case 'SECURITY_LOGIN_DETECTED': {
        const nameMatch = item.message?.match(/account "([^"]+)"/i) || item.message?.match(/حساب "([^"]+)"/i);
        const name = nameMatch ? nameMatch[1] : (item.meta?.contactName || '');
        return {
          title: arabicMode ? '🔑 تسجيل دخول ناجح' : '🔑 Successful Login',
          message: arabicMode
            ? (name
                ? `تم تسجيل الدخول بنجاح إلى حساب "${name}" في تطبيق FairShare.`
                : 'تم تسجيل الدخول بنجاح إلى حسابك في تطبيق FairShare.')
            : (name
                ? `Signed in to account "${name}" successfully in FairShare app.`
                : 'Signed in to your account successfully in FairShare app.'),
        };
      }
      case 'ACCOUNT_CREATED': {
        const nameMatch = item.message?.match(/account "([^"]+)"/i) || item.message?.match(/حسابك الجديد "([^"]+)"/i) || item.message?.match(/حساب "([^"]+)"/i);
        const name = nameMatch ? nameMatch[1] : '';
        return {
          title: arabicMode ? '✨ تم إنشاء حساب جديد' : '✨ New Account Created',
          message: arabicMode
            ? `مرحباً بك! تم تسجيل حسابك الجديد${name ? ` "${name}"` : ''} بنجاح في تطبيق FairShare.`
            : `Welcome! Your new account${name ? ` "${name}"` : ''} was registered successfully in FairShare app.`,
        };
      }
      case 'SECURITY_PASSWORD_CHANGED': {
        return {
          title: arabicMode ? '🔐 تم تغيير كلمة المرور' : '🔐 Password Changed',
          message: arabicMode
            ? 'تم تغيير كلمة مرور حسابك بنجاح.'
            : 'Your account password has been changed successfully.',
        };
      }
      case 'SECURITY_EMAIL_CHANGED': {
        const email = item.meta?.email || '';
        return {
          title: arabicMode ? '✉️ تم تغيير البريد الإلكتروني' : '✉️ Email Address Changed',
          message: arabicMode
            ? (email
                ? `تم تحديث عنوان البريد الإلكتروني لحسابك إلى (${email}) بنجاح.`
                : 'تم تحديث عنوان البريد الإلكتروني لحسابك بنجاح.')
            : (email
                ? `Your account email address was successfully updated to (${email}).`
                : 'Your account email address was successfully updated.'),
        };
      }
      case 'TRANSACTION_CONFIRMED': {
        const rk = (item.meta?.requestKind as RequestKind) || (
          item.title?.includes('سداد جزئي') || item.message?.includes('طلب سداد جزئي')
            ? 'PARTIAL_SETTLEMENT'
            : item.title?.includes('سداد كلي') || item.message?.includes('طلب سداد كلي')
            ? 'FULL_SETTLEMENT'
            : 'NEW_TRANSACTION'
        );
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: rk,
            phase: 'ACCEPTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '✅ تم قبول معاملة مالية جديدة' : '✅ New Financial Transaction Accepted'),
          message: item.message,
        };
      }
      case 'TRANSACTION_REJECTED': {
        const rawCName = item.meta?.contactName || '';
        const cName = (item.meta?.isDeletedPeerSnapshot || isDeletedAccountActorLabel(rawCName))
          ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
          : rawCName;
        const isCancel = Boolean(
          item.meta?.isCancellation ||
          /إلغاء|الغاء|ملغا|ملغى|سحب الطلب|cancel/i.test(
            `${item.title || ''} ${item.message || ''} ${item.meta?.reason || ''}`
          )
        );
        if (isCancel) {
          return {
            title: arabicMode ? '✕ تم إلغاء المعاملة' : '✕ Transaction Cancelled',
            message: arabicMode
              ? ((item.meta?.isDeletedPeerSnapshot && cName) ? `تم إلغاء المعاملة المالية مع ${cName}.` : (item.message || (cName ? `تم إلغاء المعاملة المالية مع ${cName}.` : 'المعاملة ملغاة.')))
              : (cName ? `Transaction with ${cName} was cancelled.` : 'Transaction cancelled.'),
          };
        }
        const rk = (item.meta?.requestKind as RequestKind) || (
          item.title?.includes('سداد جزئي') || item.message?.includes('طلب سداد جزئي')
            ? 'PARTIAL_SETTLEMENT'
            : item.title?.includes('سداد كلي') || item.message?.includes('طلب سداد كلي')
            ? 'FULL_SETTLEMENT'
            : 'NEW_TRANSACTION'
        );
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: rk,
            phase: 'REJECTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '❌ تم رفض معاملة مالية جديدة' : '❌ New Financial Transaction Rejected'),
          message: item.message,
        };
      }
      case 'TRANSACTION_PENDING': {
        const rk = (item.meta?.requestKind as RequestKind) || (
          item.title?.includes('سداد جزئي') || item.message?.includes('طلب سداد جزئي')
            ? 'PARTIAL_SETTLEMENT'
            : item.title?.includes('سداد كلي') || item.message?.includes('طلب سداد كلي')
            ? 'FULL_SETTLEMENT'
            : 'NEW_TRANSACTION'
        );
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor && item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: rk,
            phase: 'INCOMING',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '📩 لديك معاملة مالية جديدة' : '📩 You Have a New Financial Transaction'),
          message: item.message,
        };
      }
      case 'TRANSACTION_SETTLED': {
        return {
          title: item.title || (arabicMode ? '🤝 تم سداد المعاملة' : '🤝 Transaction Settled'),
          message: item.message || (arabicMode ? 'تم تسجيل المعاملة بنجاح.' : 'Transaction recorded successfully.'),
        };
      }
      case 'DEBT_EXTENDED': {
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        const newDue = item.meta?.dueDate || item.meta?.requestedDueDate;
        if (newDue || item.meta?.previousDueDate) {
          return buildExtensionAppliedNotification({
            actorUsername: actor,
            previousDueDate: item.meta?.previousDueDate,
            newDueDate: newDue,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: arabicMode ? 'تم تمديد مهلة المعاملة' : 'Transaction Deadline Extended',
          message: item.message,
        };
      }
      case 'DEBT_EXTENSION_ACCEPTED': {
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'ACCEPTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '✅ تم قبول طلب تمديد مهلة' : '✅ Accepted: extension request'),
          message: item.message,
        };
      }
      case 'DEBT_REDUCED': {
        const rawActor = item.meta?.isDeletedPeerSnapshot
          ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
          : (item.meta?.counterUsername || item.meta?.contactName);
        const handle = formatNotificationActorHandle(rawActor, arabicMode);
        const curr = item.meta?.currency || 'USD';
        const oldAmt = item.meta?.previousAmount;
        const newAmt = item.meta?.amount;
        if (oldAmt !== undefined && newAmt !== undefined) {
          return {
            title: arabicMode ? 'تم تخفيض مبلغ المعاملة' : 'Transaction Amount Reduced',
            message: arabicMode
              ? `قام ${handle} بتخفيض مبلغ المعاملة من ${oldAmt} ${curr} الى ${newAmt} ${curr}`
              : `${handle} reduced the transaction amount from ${oldAmt} ${curr} to ${newAmt} ${curr}`,
          };
        }
        return {
          title: item.title || (arabicMode ? 'تم تخفيض مبلغ المعاملة' : 'Transaction Amount Reduced'),
          message: item.message,
        };
      }
      case 'DEBT_EXTENSION_REJECTED': {
        const isExtCancel = Boolean(
          item.meta?.isCancellation ||
          /إلغاء|الغاء|ملغا|ملغى|سحب|cancel/i.test(
            `${item.title || ''} ${item.message || ''} ${item.meta?.reason || ''}`
          )
        );
        if (isExtCancel) {
          return {
            title: arabicMode ? '✕ تم إلغاء طلب التمديد' : '✕ Extension Request Cancelled',
            message: item.message || (arabicMode ? 'تم إلغاء طلب تمديد المهلة.' : 'Deadline extension request cancelled.'),
          };
        }
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'REJECTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '❌ تم رفض طلب تمديد مهلة' : '❌ Rejected: extension request'),
          message: item.message,
        };
      }
      case 'DEBT_EXTENSION_REQUESTED': {
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'EXTENSION',
            phase: 'INCOMING',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '📩 لديك طلب تمديد مهلة جديد' : '📩 New extension request'),
          message: item.message,
        };
      }
      case 'DEBT_REMINDER_RECEIVED': {
        const sender = String(item.meta?.counterUsername || item.meta?.contactName || '').trim().replace(/^@+/, '');
        const amt = item.meta?.amount !== undefined ? `${item.meta.amount} ${item.meta.currency || 'USD'}` : '';
        let msg = item.message;
        if (sender && amt) {
          const senderHandle = item.meta?.isDeletedPeerSnapshot || isDeletedAccountActorLabel(sender)
            ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
            : `@${sender}`;
          msg = arabicMode
            ? `أذكركم لسداد المبلغ بقيمة ${amt} ل${senderHandle} في أسرع وقت ،وشكرا`
            : `Reminder to pay the amount of ${amt} to ${senderHandle} as soon as possible, thank you`;
        }
        return {
          title: arabicMode ? '🔔 تذكير بموعد سداد الدين' : '🔔 Debt Payment Reminder',
          message: msg,
        };
      }
      case 'DEBT_EXPIRED':
      case 'DEBT_DUE_SOON': {
        const stage = (item.meta?.deadlineStage as DeadlineStage) || (item.type === 'DEBT_EXPIRED' ? 'EXPIRED' : 'DAY');
        const deadlineContactName = (item.meta?.isDeletedPeerSnapshot || isDeletedAccountActorLabel(item.meta?.contactName))
          ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
          : item.meta?.contactName;
        if (item.meta?.amount !== undefined) {
          const isCred = item.meta?.role === 'CREDITOR' || Boolean(item.message?.includes('استحقاق الدين')) || Boolean(item.message?.includes('debt due'));
          const isExp = Boolean(item.message?.includes('سداد المصروف')) || Boolean(item.message?.includes('expense payment'));
          const isInc = Boolean(item.message?.includes('استلام العائد')) || Boolean(item.message?.includes('income'));
          const txKindLabelAr = isExp ? 'سداد المصروف' : isInc ? 'استلام العائد' : isCred ? 'استحقاق الدين' : 'سداد الدين';
          const txKindLabelEn = isExp ? 'expense payment due date' : isInc ? 'income collection due date' : isCred ? 'debt due date' : 'debt repayment due date';
          return buildUnifiedDeadlineNotification({
            stage,
            txKindLabelAr,
            txKindLabelEn,
            contactName: deadlineContactName,
            includeParty: Boolean(deadlineContactName),
            amount: item.meta.amount,
            currency: item.meta?.currency || 'USD',
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title,
          message: item.message,
        };
      }
      case 'FRIEND_REQUEST_RECEIVED': {
        const rawSender = item.meta?.isDeletedPeerSnapshot
          ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
          : String(item.meta?.counterUsername || item.meta?.contactName || '').trim().replace(/^@+/, '');
        const senderHandle = rawSender ? formatNotificationActorHandle(rawSender, arabicMode) : '';
        return {
          title: arabicMode ? 'قام أحد بطلب صداقتك' : 'Someone sent you a friend request',
          message: arabicMode
            ? (senderHandle ? `قام ${senderHandle} بطلب صداقتك` : 'قام أحد بطلب صداقتك')
            : (senderHandle ? `${senderHandle} sent you a friend request` : 'Someone sent you a friend request'),
        };
      }
      case 'FRIEND_REQUEST_ACCEPTED': {
        const rawSender = item.meta?.isDeletedPeerSnapshot
          ? (arabicMode ? 'حساب محذوف' : 'Deleted Account')
          : String(item.meta?.counterUsername || item.meta?.contactName || '').trim().replace(/^@+/, '');
        const senderHandle = rawSender ? formatNotificationActorHandle(rawSender, arabicMode) : '';
        return {
          title: arabicMode ? '✓ تم قبول طلب الصداقة' : '✓ Friend Request Accepted',
          message: arabicMode
            ? (senderHandle ? `وافق ${senderHandle} على طلب صداقتك` : 'تم قبول طلب الصداقة')
            : (senderHandle ? `${senderHandle} accepted your friend request` : 'Friend request accepted'),
        };
      }
      case 'DEBT_MODIFICATION_REQUESTED': {
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'MODIFICATION',
            phase: 'INCOMING',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '📩 لديك طلب تعديل جديد' : '📩 New modification request'),
          message: item.message,
        };
      }
      case 'DEBT_MODIFICATION_ACCEPTED': {
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'MODIFICATION',
            phase: 'ACCEPTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '✅ تم قبول طلب تعديل' : '✅ Accepted: modification request'),
          message: item.message,
        };
      }
      case 'DEBT_MODIFICATION_REJECTED': {
        const isModCancel = Boolean(
          item.meta?.isCancellation ||
          /إلغاء|الغاء|ملغا|ملغى|سحب|cancel/i.test(
            `${item.title || ''} ${item.message || ''} ${item.meta?.reason || ''}`
          )
        );
        if (isModCancel) {
          return {
            title: arabicMode ? '✕ تم إلغاء طلب التعديل' : '✕ Modification Request Cancelled',
            message: item.message || (arabicMode ? 'تم إلغاء طلب تعديل مبلغ الدين.' : 'Debt amount modification request cancelled.'),
          };
        }
        const actor = item.meta?.counterUsername || item.meta?.contactName;
        if (actor || item.meta?.amount !== undefined) {
          return buildUnifiedRequestNotification({
            kind: 'MODIFICATION',
            phase: 'REJECTED',
            actorUsername: actor,
            amount: item.meta?.amount,
            currency: item.meta?.currency,
            isArabic: arabicMode,
          });
        }
        return {
          title: item.title || (arabicMode ? '❌ تم رفض طلب تعديل' : '❌ Rejected: modification request'),
          message: item.message,
        };
      }
      default:
        return {
          title: item.title,
          message: item.message,
        };
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3.5 sm:p-4 bg-black/60 backdrop-blur-xs animate-in fade-in duration-200">
      <div
        dir={isArabic ? 'rtl' : 'ltr'}
        className="w-full max-w-lg md:max-w-2xl bg-white dark:bg-[#121721] rounded-3xl border border-slate-200/90 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col animate-in zoom-in-95 duration-200 h-[85vh] max-h-[700px]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80 flex items-center justify-between bg-slate-50/70 dark:bg-[#0D1118]/70 flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 dark:bg-emerald-500/15 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 relative">
              <Bell className="w-5 h-5 stroke-[2.2]" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-rose-500 text-white font-mono text-[10px] font-bold flex items-center justify-center shadow-xs">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'الإشعارات' : 'Notifications'}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={isGlobalBusy || busyNotifIds.length > 0}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter Tabs & Quick Actions */}
        <div className="px-5 py-2.5 border-b border-slate-200/60 dark:border-slate-800/60 bg-white dark:bg-[#121721] flex items-center justify-between gap-2 flex-wrap flex-shrink-0">
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
            <button
              type="button"
              onClick={() => setFilter('ALL')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                filter === 'ALL'
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isArabic ? 'الكل' : 'All'}
            </button>
            <button
              type="button"
              onClick={() => setFilter('DEBT')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                filter === 'DEBT'
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isArabic ? 'الديون والمواعيد' : 'Debts & Deadlines'}
            </button>
            <button
              type="button"
              onClick={() => setFilter('SECURITY')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                filter === 'SECURITY'
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isArabic ? 'الأمان والحساب' : 'Security & Account'}
            </button>
            <button
              type="button"
              onClick={() => setFilter('TRANSACTIONS')}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                filter === 'TRANSACTIONS'
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isArabic ? 'المعاملات' : 'Transactions'}
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            {unreadCount > 0 && (
              <button
                type="button"
                disabled={isGlobalBusy || busyNotifIds.length > 0}
                onClick={handleMarkAllRead}
                className="px-2.5 py-1 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                title={isArabic ? 'تحديد الكل كمقروء' : 'Mark all as read'}
              >
                {isMarkingAll ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>{isArabic ? 'جاري التحديد...' : 'Updating...'}</span>
                  </>
                ) : (
                  <>
                    <CheckCheck className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">{isArabic ? 'تحديد كمقروء' : 'Mark as read'}</span>
                  </>
                )}
              </button>
            )}
            {notifications.length > 0 && (
              <button
                type="button"
                disabled={isGlobalBusy || busyNotifIds.length > 0}
                onClick={() => {
                  setActionError(null);
                  setShowConfirmClear(true);
                }}
                className="p-1.5 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title={isArabic ? 'مسح كل الإشعارات' : 'Clear all notifications'}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {actionError && !showConfirmClear && (
          <div className="mx-4 mt-3 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-2 flex-shrink-0">
            <AlertCircle className="w-4 h-4 flex-shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Clear All Confirmation Modal */}
        {showConfirmClear && (
          <div
            className="fixed inset-0 z-60 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
            onClick={() => {
              if (!isClearingAll) setShowConfirmClear(false);
            }}
          >
            <div
              dir={isArabic ? 'rtl' : 'ltr'}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm p-6 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl text-center space-y-4 animate-in fade-in zoom-in-95 duration-150"
            >
              <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto">
                <Trash2 className="w-6 h-6" />
              </div>
              <div>
                <h4 className="text-base font-bold text-slate-900 dark:text-white">
                  {isArabic ? 'مسح جميع الإشعارات' : 'Clear All Notifications'}
                </h4>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                  {isArabic
                    ? 'هل أنت متأكد من مسح جميع الإشعارات والتنبيهات نهائياً؟'
                    : 'Are you sure you want to permanently clear all notifications?'}
                </p>
              </div>
              {actionError && (
                <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-start flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{actionError}</span>
                </div>
              )}
              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isClearingAll}
                  onClick={() => {
                    if (!isClearingAll) setShowConfirmClear(false);
                  }}
                  className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isArabic ? 'إغلاق' : 'Close'}
                </button>
                <button
                  type="button"
                  disabled={isClearingAll}
                  onClick={handleClearAll}
                  className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-rose-500 hover:bg-rose-600 text-white shadow-sm transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isClearingAll ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                      <span>{isArabic ? 'جاري المسح...' : 'Clearing...'}</span>
                    </>
                  ) : (
                    <span>{isArabic ? 'نعم، مسح الكل' : 'Yes, Clear All'}</span>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {isLoading && notifications.length === 0 && sortedFiltered.length === 0 ? (
            <NotificationsListSkeleton count={4} />
          ) : sortedFiltered.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-8 space-y-3">
              <div className="w-14 h-14 rounded-3xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center text-slate-400 dark:text-slate-500">
                <Bell className="w-6 h-6 stroke-[1.6]" />
              </div>
              <h4 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                {isArabic ? 'لا توجد إشعارات حالياً' : 'No notifications right now'}
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
                {isArabic
                  ? 'ستظهر هنا تنبيهات مواعيد الديون، طلبات التمديد، وتأكيدات الأمان عند حدوث أي نشاط.'
                  : 'Alerts for debt due dates, extension requests, and security confirmations will appear here upon any activity.'}
              </p>
            </div>
          ) : (
            sortedFiltered.slice(0, visibleCount).map((item) => {
              const localized = getLocalizedNotification(item, isArabic);
              const isItemBusy = busyNotifIds.includes(item.id);
              const isRemindingThis = remindingNotifId === item.id;
              return (
              <div
                key={item.id}
                onClick={() => handleItemClick(item)}
                className={`p-3.5 rounded-2xl border transition-all relative group ${
                  isItemBusy || isClearingAll || isMarkingAll
                    ? 'opacity-70 cursor-wait'
                    : 'cursor-pointer'
                } ${
                  item.read
                    ? 'bg-white dark:bg-[#121721] border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                    : 'bg-emerald-50/40 dark:bg-emerald-950/15 border-emerald-500/30 hover:border-emerald-500/50 shadow-xs'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-[#0D1118] border border-slate-200 dark:border-slate-800 flex items-center justify-center flex-shrink-0 mt-0.5">
                      {getNotificationIcon(item.type)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h5 className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {localized.title}
                        </h5>
                        {isItemBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin text-emerald-500 flex-shrink-0" />
                        ) : !item.read ? (
                          <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0 animate-pulse" />
                        ) : null}
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed break-words">
                        {localized.message}
                      </p>
                      <span className="text-[10px] text-slate-400 dark:text-slate-500 font-medium mt-1.5 block">
                        {formatRelativeTime(item.createdAt)}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={isItemBusy || isGlobalBusy}
                    onClick={(e) => handleDeleteItem(e, item.id)}
                    className="p-1 text-slate-400 hover:text-rose-500 opacity-60 hover:opacity-100 transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    title={isArabic ? 'حذف هذا الإشعار' : 'Delete this notification'}
                  >
                    {isItemBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-rose-500" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>

                {/* Direct link to transaction page for resolving requests exclusively per transaction */}
                {item.transactionId && onOpenTransactionDetails && (
                  item.type === 'DEBT_EXTENSION_REQUESTED' ||
                  item.type === 'DEBT_MODIFICATION_REQUESTED' ||
                  item.type === 'TRANSACTION_PENDING'
                ) && (
                  <div className="mt-3 pt-2.5 border-t border-slate-200/60 dark:border-slate-800/60 flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isItemBusy || isGlobalBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isItemBusy || isGlobalBusy) return;
                        onClose();
                        onOpenTransactionDetails(item.transactionId!);
                      }}
                      className="px-3 py-1.5 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border border-blue-200 dark:border-blue-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Clock className="w-3 h-3 flex-shrink-0" />
                      <span>{isArabic ? 'عرض في صفحة المعاملات 📋' : 'View in Transactions page 📋'}</span>
                    </button>
                  </div>
                )}

                {item.type === 'DEBT_EXPIRED' && item.transactionId && (() => {
                  const isCreditorAlert = item.meta?.role === 'CREDITOR' || item.message?.includes('استحقاق الدين') || item.message?.includes('استلام العائد');
                  return (
                  <div className="mt-3 pt-2.5 border-t border-slate-200/60 dark:border-slate-800/60 flex items-center gap-2">
                    {isCreditorAlert && !item.meta?.isDirect && onOpenReminderModal ? (
                      <button
                        type="button"
                        disabled={isItemBusy || isGlobalBusy}
                        onClick={async (e) => {
                          e.stopPropagation();
                          if (isItemBusy || isGlobalBusy) return;
                          setRemindingNotifId(item.id);
                          try {
                            await onOpenReminderModal(item.transactionId!);
                          } finally {
                            setRemindingNotifId(null);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        {isRemindingThis ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>{isArabic ? 'جاري الإرسال...' : 'Sending...'}</span>
                          </>
                        ) : (
                          <>
                            <Send className="w-3 h-3" />
                            <span>{isArabic ? 'تذكير' : 'Remind'}</span>
                          </>
                        )}
                      </button>
                    ) : onOpenTransactionDetails ? (
                      <button
                        type="button"
                        disabled={isItemBusy || isGlobalBusy}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isItemBusy || isGlobalBusy) return;
                          onClose();
                          onOpenTransactionDetails(item.transactionId!);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs flex items-center gap-1.5 shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Clock className="w-3 h-3" />
                        <span>{isArabic ? 'عرض تفاصيل الدين والمهلة 📋' : 'View Debt Details & Due Date 📋'}</span>
                      </button>
                    ) : null}
                  </div>
                  );
                })()}
              </div>
            );
          })
          )}
          {(sortedFiltered.length > visibleCount || (hasMoreServer && Boolean(onLoadMoreServer))) && (
            <div className="pt-2 pb-1 flex justify-center">
              <button
                type="button"
                disabled={isLoadingMoreServer}
                onClick={async () => {
                  const hasMoreLocal = sortedFiltered.length > visibleCount;
                  setVisibleCount((prev) => prev + NOTIF_PAGE_SIZE);
                  if (!hasMoreLocal && hasMoreServer && onLoadMoreServer) {
                    setIsLoadingMoreServer(true);
                    try {
                      await onLoadMoreServer();
                    } finally {
                      setIsLoadingMoreServer(false);
                    }
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors cursor-pointer disabled:opacity-60 inline-flex items-center gap-1.5"
              >
                {isLoadingMoreServer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {isArabic
                    ? sortedFiltered.length > visibleCount
                      ? `عرض المزيد (${sortedFiltered.length - visibleCount})`
                      : 'تحميل إشعارات أقدم'
                    : sortedFiltered.length > visibleCount
                    ? `Show more (${sortedFiltered.length - visibleCount})`
                    : 'Load older notifications'}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
