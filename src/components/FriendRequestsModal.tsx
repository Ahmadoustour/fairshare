import React, { useState, useEffect } from 'react';
import {
  X,
  UserPlus,
  UserCheck,
  Clock,
  Send,
  Check,
  AlertCircle,
  RotateCcw,
  Users,
  Loader2,
} from 'lucide-react';
import { FriendRequest } from '../types';
import { Language, TRANSLATIONS, translateServerMessage } from '../utils/translations';
import { apiService } from '../services/apiService';
import { FriendRequestsListSkeleton, SendFriendRequestFormSkeleton } from './Skeletons';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass } from '../utils/avatarColors';
import { getUnifiedLimitReachedMessage, generateRandomFriendContactId } from '../utils/debtMatching';

interface FriendRequestsModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  currentUsername?: string;
  currentUserId?: string;
  existingFriends?: string[];
  isVerified?: boolean;
  onFriendAccepted?: (friendContact: any) => void;
  onShowToast?: (msg: string) => void;
}

export const FriendRequestsModal: React.FC<FriendRequestsModalProps> = ({
  isOpen,
  onClose,
  lang,
  currentUsername = '',
  currentUserId = '',
  existingFriends = [],
  isVerified = true,
  onFriendAccepted,
  onShowToast,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [activeTab, setActiveTab] = useState<'INCOMING' | 'SEND'>('INCOMING');
  const [incomingRequests, setIncomingRequests] = useState<FriendRequest[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [hasLoadedStatus, setHasLoadedStatus] = useState(false);
  const [initialLoadError, setInitialLoadError] = useState<string | null>(null);
  const [statusLoadError, setStatusLoadError] = useState<string | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [activeRequestAction, setActiveRequestAction] = useState<{ id: string; action: 'ACCEPT' | 'REJECT' } | null>(null);

  // New Request Form State
  const [targetUsernameInput, setTargetUsernameInput] = useState('');
  const [userSuggestions, setUserSuggestions] = useState<Array<{ id?: string; username: string; name?: string; avatarColor?: string; avatarImage?: string }>>([]);
  const [isSearchingUsers, setIsSearchingUsers] = useState(false);
  const [showUserSuggestions, setShowUserSuggestions] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ success: boolean; message: string } | null>(null);
  const isModalBusy = isSending || actionLoadingId !== null;

  // Quota & Ban status
  const [quotaStatus, setQuotaStatus] = useState<{
    remainingDailyQuota: number;
    dailyQuotaTotal: number;
    isBanned: boolean;
    bannedRemainingMinutes?: number;
    emailVerified?: boolean;
  }>({
    remainingDailyQuota: 30,
    dailyQuotaTotal: 30,
    isBanned: false,
    emailVerified: isVerified,
  });

  const effectiveIsVerified = Boolean(isVerified && quotaStatus.emailVerified !== false);
  const isFriendLimitReached = Boolean(quotaStatus.isBanned || quotaStatus.remainingDailyQuota <= 0);

  const isFetchingRef = React.useRef(false);
  const fetchSeqRef = React.useRef(0);
  const hasLoadedOnceRef = React.useRef(false);
  const hasLoadedStatusRef = React.useRef(false);
  const lastOwnerKeyRef = React.useRef<string>(`${currentUserId || ''}::${currentUsername || ''}`);
  const lastFriendsSyncVersionRef = React.useRef<string>('');
  const respondedIdsRef = React.useRef<Map<string, number>>(new Map());
  const actionInFlightRef = React.useRef(false);
  const isSendingRef = React.useRef(false);

  const fetchRequestsAndStatus = async (silent = false, force = false) => {
    const requestOwnerKey = `${currentUserId || ''}::${currentUsername || ''}`;
    if (!currentUsername && !currentUserId) {
      setIsLoading(false);
      isFetchingRef.current = false;
      return;
    }
    if (isFetchingRef.current && !force) return;
    isFetchingRef.current = true;
    const seq = ++fetchSeqRef.current;
    if (!silent && !hasLoadedOnceRef.current) {
      setIsLoading(true);
      setInitialLoadError(null);
    }
    if (!silent && !hasLoadedStatusRef.current) {
      setStatusLoadError(null);
    }
    try {
      const [reqData, statusData] = await Promise.all([
        apiService.getFriendRequests(currentUsername, currentUserId, {
          useDelta: silent && hasLoadedOnceRef.current,
          sinceVersion: silent && hasLoadedOnceRef.current ? lastFriendsSyncVersionRef.current : '',
          ...(silent && hasLoadedOnceRef.current ? {} : { limit: 50 }),
        }),
        apiService.getFriendStatus(currentUsername, currentUserId),
      ]);

      // Ignore out-of-order or stale-account responses superseded by a newer mutation, refresh, or account switch
      if (seq !== fetchSeqRef.current || lastOwnerKeyRef.current !== requestOwnerKey) {
        return;
      }

      const now = Date.now();
      for (const [rid, ts] of respondedIdsRef.current.entries()) {
        if (now - ts > 15000) {
          respondedIdsRef.current.delete(rid);
        }
      }

      if (reqData.success && !reqData.unchanged) {
        if (reqData.syncVersion) lastFriendsSyncVersionRef.current = reqData.syncVersion;
        hasLoadedOnceRef.current = true;
        setInitialLoadError(null);
        const dedupRequests = (list: any[]) => {
          const seen = new Set<string>();
          const out: any[] = [];
          for (const r of list || []) {
            if (!r || !r.id) continue;
            const s = String(r.senderUsername || '').toLowerCase().replace(/^@+/, '');
            const t = String(r.targetUsername || '').toLowerCase().replace(/^@+/, '');
            const pair = `${s}:::${t}`;
            if (seen.has(r.id) || (s && t && seen.has(pair))) continue;
            seen.add(r.id);
            if (s && t) seen.add(pair);
            out.push(r);
          }
          return out.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
        };

        const knownFriendsList = Array.isArray(reqData.friends) ? reqData.friends : [];
        const friendsSet = new Set([
          ...knownFriendsList.map((f: string) => String(f || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim()),
          ...(existingFriends || []).map((f: string) => String(f || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim()),
        ]);

        setIncomingRequests((prev) => {
          const raw = (reqData.incoming || []).filter(
            (r: any) => {
              if (respondedIdsRef.current.has(r.id)) return false;
              const s = String(r.senderUsername || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim();
              if (friendsSet.has(s)) return false;
              return true;
            }
          );
          const next = dedupRequests(raw);
          const prevSig = prev.map((r: any) => `${r.id}:${r.status}`).join('|');
          const nextSig = next.map((r: any) => `${r.id}:${r.status}`).join('|');
          return prevSig === nextSig ? prev : next;
        });
      } else if (!hasLoadedOnceRef.current) {
        setInitialLoadError(
          isArabic
            ? 'تعذر تحميل طلبات الصداقة، يرجى المحاولة مجدداً'
            : 'Failed to load friend requests. Please try again.'
        );
      }
      if (statusData.success) {
        hasLoadedStatusRef.current = true;
        setHasLoadedStatus(true);
        setStatusLoadError(null);
        setQuotaStatus({
          remainingDailyQuota: statusData.remainingDailyQuota ?? 30,
          dailyQuotaTotal: statusData.dailyQuotaTotal ?? 30,
          isBanned: Boolean(statusData.isBanned),
          bannedRemainingMinutes: statusData.bannedRemainingMinutes,
          emailVerified: statusData.emailVerified !== undefined ? Boolean(statusData.emailVerified) : isVerified,
        });
      } else if (!hasLoadedStatusRef.current) {
        setStatusLoadError(
          isArabic
            ? 'تعذر التحقق من حالة الإرسال، يرجى المحاولة مجدداً'
            : 'Failed to check sending status. Please try again.'
        );
      }
    } catch {
      if (seq === fetchSeqRef.current && lastOwnerKeyRef.current === requestOwnerKey && !hasLoadedOnceRef.current) {
        setInitialLoadError(
          isArabic
            ? 'تعذر الاتصال بالسيرفر لتحميل طلبات الصداقة'
            : 'Unable to reach the server to load friend requests.'
        );
      }
      if (seq === fetchSeqRef.current && lastOwnerKeyRef.current === requestOwnerKey && !hasLoadedStatusRef.current) {
        setStatusLoadError(
          isArabic
            ? 'تعذر الاتصال بالسيرفر للتحقق من حالة الإرسال'
            : 'Unable to reach the server to check sending status.'
        );
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setIsLoading(false);
        isFetchingRef.current = false;
      }
    }
  };

  useEffect(() => {
    const ownerKey = `${currentUserId || ''}::${currentUsername || ''}`;
    if (lastOwnerKeyRef.current !== ownerKey) {
      lastOwnerKeyRef.current = ownerKey;
      fetchSeqRef.current += 1;
      isFetchingRef.current = false;
      hasLoadedOnceRef.current = false;
      hasLoadedStatusRef.current = false;
      lastFriendsSyncVersionRef.current = '';
      setIsLoading(false);
      setHasLoadedStatus(false);
      setInitialLoadError(null);
      setStatusLoadError(null);
      setIncomingRequests([]);
      setQuotaStatus({
        remainingDailyQuota: 30,
        dailyQuotaTotal: 30,
        isBanned: false,
        emailVerified: isVerified,
      });
      respondedIdsRef.current.clear();
    }
    if (isOpen) {
      fetchRequestsAndStatus(hasLoadedOnceRef.current, true);
      setSendResult(null);
      setTargetUsernameInput('');
      setUserSuggestions([]);
      setShowUserSuggestions(false);
      const interval = setInterval(() => {
        fetchRequestsAndStatus(true, false);
      }, 4000);
      return () => clearInterval(interval);
    }
  }, [isOpen, currentUsername, currentUserId, isVerified]);

  useEffect(() => {
    const cleanQ = targetUsernameInput.trim().replace(/^@+/, '');
    if (!isOpen || activeTab !== 'SEND' || !showUserSuggestions || cleanQ.length < 2) {
      if (!showUserSuggestions || cleanQ.length < 2) setUserSuggestions([]);
      setIsSearchingUsers(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearchingUsers(true);
      try {
        const res = await apiService.searchUsers({ q: cleanQ, userId: currentUserId, signal: controller.signal });
        if (!controller.signal.aborted) {
          const myClean = String(currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
          const list = (res.success && Array.isArray(res.users) ? res.users : []).filter((u) => {
            const uName = String(u?.username || '').replace(/^@+/, '').toLowerCase().trim();
            return Boolean(uName) && uName !== myClean;
          });
          setUserSuggestions(list.slice(0, 8));
        }
      } catch {
        if (!controller.signal.aborted) setUserSuggestions([]);
      } finally {
        if (!controller.signal.aborted) setIsSearchingUsers(false);
      }
    }, 280);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, activeTab, showUserSuggestions, targetUsernameInput, currentUserId, currentUsername]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isModalBusy) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isModalBusy, onClose]);

  if (!isOpen) return null;

  // Format 48-Hour Expiration countdown
  const getRemainingTimeText = (expiresAtIso: string): string => {
    try {
      const diffMs = new Date(expiresAtIso).getTime() - Date.now();
      if (diffMs <= 0) {
        return isArabic ? 'انتهت الصلاحية' : 'Expired';
      }
      const totalHours = Math.floor(diffMs / (1000 * 60 * 60));
      const totalMins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

      if (totalHours > 0) {
        return isArabic
          ? `⏳ متبقي ${totalHours} ساعة و ${totalMins} دقيقة`
          : `⏳ ${totalHours}h ${totalMins}m remaining`;
      }
      return isArabic ? `⏳ متبقي ${totalMins} دقيقة` : `⏳ ${totalMins}m remaining`;
    } catch {
      return '';
    }
  };

  // Handle Response (Accept / Reject)
  const handleRespond = async (requestId: string, action: 'ACCEPT' | 'REJECT') => {
    if (actionInFlightRef.current || actionLoadingId) return;
    actionInFlightRef.current = true;
    setActionLoadingId(requestId);
    setActiveRequestAction({ id: requestId, action });
    fetchSeqRef.current += 1;
    try {
      const res = await apiService.respondFriendRequest({
        requestId,
        action,
        username: currentUsername,
        userId: currentUserId,
        lang,
      });

      if (res.success) {
        respondedIdsRef.current.set(requestId, Date.now());
        const targetReq = incomingRequests.find((r) => r.id === requestId);
        const counterUser = targetReq
          ? String(targetReq.senderUsername || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim()
          : '';
        setIncomingRequests((prev) =>
          prev.filter((r) => {
            if (r.id === requestId) return false;
            if (counterUser) {
              const s = String(r.senderUsername || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim();
              if (s === counterUser) return false;
            }
            return true;
          })
        );

        if (action === 'ACCEPT') {
          onShowToast?.(
            res.message
              ? translateServerMessage(res.message, lang)
              : isArabic
              ? 'تم قبول طلب الصداقة بنجاح'
              : 'Friend request accepted successfully'
          );
          if (res.friendContact) {
            onFriendAccepted?.(res.friendContact);
          }
        } else {
          onShowToast?.(
            res.message
              ? translateServerMessage(res.message, lang)
              : isArabic
              ? 'تم تجاهل طلب الصداقة'
              : 'Friend request dismissed'
          );
        }
        // Force fresh sync overriding any stale in-flight poll
        fetchRequestsAndStatus(true, true);
      } else {
        onShowToast?.(
          res.error
            ? translateServerMessage(res.error, lang)
            : isArabic
            ? 'حدث خطأ في معالجة الطلب'
            : 'Error processing request'
        );
      }
    } catch (err: any) {
      onShowToast?.(err.message || 'Error');
    } finally {
      actionInFlightRef.current = false;
      setActionLoadingId(null);
      setActiveRequestAction(null);
    }
  };

  // Handle Send New Friend Request
  const handleSendRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSendingRef.current || isSending) return;
    const cleanTarget = targetUsernameInput.trim().replace(/^@+/, '');
    if (!cleanTarget) return;

    const myCleanUser = (currentUsername || '').trim().toLowerCase().replace(/^@+/, '');
    const myCleanId = (currentUserId || '').trim().toLowerCase();
    if (
      (myCleanUser && cleanTarget.toLowerCase() === myCleanUser) ||
      (myCleanId && cleanTarget.toLowerCase() === myCleanId)
    ) {
      setSendResult({
        success: false,
        message: isArabic
          ? 'لا يمكنك إرسال طلب صداقة لنفسك'
          : 'You cannot send a friend request to yourself',
      });
      return;
    }

    if (!effectiveIsVerified) {
      setSendResult({
        success: false,
        message: isArabic
          ? 'لا يمكنك إرسال طلب صداقة إلا بعد توثيق حسابك بالبريد الإلكتروني'
          : 'You cannot send a friend request until your account is verified with your email address',
      });
      return;
    }

    if (isFriendLimitReached) {
      setSendResult({
        success: false,
        message: getUnifiedLimitReachedMessage(isArabic),
      });
      return;
    }

    isSendingRef.current = true;
    setIsSending(true);
    setSendResult(null);

    try {
      const res = await apiService.sendFriendRequest({
        senderUserId: currentUserId,
        senderUsername: currentUsername,
        targetUsername: cleanTarget,
        lang,
      });

      if (res.success) {
        const localizedMsg = res.message
          ? translateServerMessage(res.message, lang)
          : isArabic
          ? '✓ تم إرسال طلب الصداقة بنجاح'
          : '✓ Friend request sent successfully';
        setSendResult({
          success: true,
          message: localizedMsg,
        });
        setTargetUsernameInput('');
        onShowToast?.(localizedMsg);
        fetchRequestsAndStatus(true);
        if (res.autoAccepted && res.request) {
          const fc = (res as any).friendContact;
          onFriendAccepted?.({
            id: fc?.id || generateRandomFriendContactId(),
            name: fc?.name || `@${cleanTarget}`,
            avatarColor: fc?.avatarColor || DEFAULT_AVATAR_COLOR,
            avatarImage: fc?.avatarImage,
            notes: isArabic ? 'صديق أونلاين موثق بالسيرفر' : 'Server-verified online friend',
            isOnline: true,
            isOnlineVerified: true,
            isFriend: true,
            isOnlineLocal: false,
            mode: 'ONLINE',
            username: fc?.username || cleanTarget,
            ...(fc?.userId ? { userId: fc.userId } : {}),
          });
        }
      } else {
        setSendResult({
          success: false,
          message: res.error
            ? translateServerMessage(res.error, lang)
            : isArabic
            ? 'تعذر إرسال الطلب'
            : 'Failed to send request',
        });
      }
    } catch (err: any) {
      setSendResult({
        success: false,
        message: err.message || 'Network error',
      });
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150"
      onClick={(e) => {
        if (e.target === e.currentTarget && isModalBusy) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-md md:max-w-xl bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-2xl bg-blue-50 dark:bg-blue-500/10 border border-blue-200 dark:border-blue-500/20 text-blue-600 dark:text-blue-400 flex items-center justify-center shadow-xs">
              <Users className="w-4 h-4 stroke-[2.2]" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white leading-tight">
                {isArabic ? 'طلبات الصداقة والربط' : 'Friend & Connection Requests'}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                {isArabic ? 'إدارة الأصدقاء الموثقين بالسيرفر مع مهلة 48 ساعة' : 'Manage server-verified friends with a 48-hour deadline'}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isModalBusy}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            onClick={() => {
              if (!isModalBusy) onClose();
            }}
            className="p-1.5 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Switcher - Only Incoming and Send Request */}
        <div className="grid grid-cols-2 gap-1.5 p-2 bg-slate-100/80 dark:bg-zinc-900/80 border-b border-slate-200 dark:border-zinc-800 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('INCOMING')}
            className={`py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeTab === 'INCOMING'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <span>{isArabic ? 'الواردة' : 'Incoming'}</span>
            {incomingRequests.length > 0 && (
              <span className="w-5 h-5 rounded-full bg-blue-500 text-white text-[10px] font-bold flex items-center justify-center font-mono">
                {incomingRequests.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('SEND')}
            className={`py-2 px-3 rounded-xl flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
              activeTab === 'SEND'
                ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs font-bold'
                : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <UserPlus className="w-3.5 h-3.5 text-blue-500" />
            <span>{isArabic ? 'إرسال طلب' : 'Send Request'}</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {/* TAB 1: INCOMING REQUESTS */}
          {activeTab === 'INCOMING' && (
            <div className="space-y-2.5">
              {isLoading && incomingRequests.length === 0 ? (
                <FriendRequestsListSkeleton count={3} />
              ) : initialLoadError && incomingRequests.length === 0 ? (
                <div className="py-10 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-rose-500/10 flex items-center justify-center mx-auto text-rose-500">
                    <AlertCircle className="w-6 h-6 stroke-[1.8]" />
                  </div>
                  <p className="text-xs font-semibold text-slate-700 dark:text-zinc-300 max-w-xs mx-auto">
                    {initialLoadError}
                  </p>
                  <button
                    type="button"
                    onClick={() => fetchRequestsAndStatus(false, true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{isArabic ? 'إعادة المحاولة' : 'Retry'}</span>
                  </button>
                </div>
              ) : incomingRequests.length === 0 ? (
                <div className="py-12 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-zinc-800 flex items-center justify-center mx-auto text-slate-400 dark:text-zinc-500">
                    <UserCheck className="w-6 h-6 stroke-[1.8]" />
                  </div>
                  <h4 className="text-sm font-bold text-slate-700 dark:text-zinc-300">
                    {isArabic ? 'لا توجد طلبات صداقة واردة حالياً' : 'No incoming friend requests'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-zinc-500 max-w-xs mx-auto">
                    {isArabic
                      ? 'عندما يرسل لك شخص طلب صداقة عبر اسم المستخدم الخاص بك، سيظهر هنا للموافقة عليه خلال 48 ساعة.'
                      : 'When someone sends you a friend request via your username, it will appear here for approval within 48 hours.'}
                  </p>
                </div>
              ) : (
                incomingRequests.map((req) => (
                  <div
                    key={req.id}
                    className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-900/60 border border-slate-200 dark:border-zinc-800/80 space-y-2.5 animate-in fade-in"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center text-white font-bold text-xs shadow-xs overflow-hidden ${getAvatarBgClass(
                            req.senderAvatar || req.senderAvatarColor,
                            DEFAULT_AVATAR_COLOR
                          )}`}
                        >
                          {req.senderAvatarImage ? (
                            <img src={req.senderAvatarImage} alt={req.senderUsername} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                          ) : (
                            req.senderUsername.replace(/^@+/, '').charAt(0).toUpperCase()
                          )}
                        </div>
                        <div>
                          <span className="text-xs font-bold text-blue-600 dark:text-blue-400 block font-mono">
                            @{req.senderUsername}
                          </span>
                          {req.senderName && req.senderName !== req.senderUsername && (
                            <span className="text-[11px] text-slate-500 dark:text-zinc-400 block">
                              {req.senderName}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* 48-Hour TTL Countdown Badge */}
                      <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/20 text-[10px] font-semibold">
                        <Clock className="w-3 h-3 flex-shrink-0" />
                        <span>{getRemainingTimeText(req.expiresAt)}</span>
                      </div>
                    </div>

                    <p className="text-xs font-semibold text-slate-700 dark:text-zinc-300 leading-tight">
                      {isArabic
                        ? (req.senderUsername ? `قام @${req.senderUsername.replace(/^@+/, '')} بطلب صداقتك` : 'قام أحد بطلب صداقتك')
                        : (req.senderUsername ? `@${req.senderUsername.replace(/^@+/, '')} sent you a friend request` : 'Someone sent you a friend request')}
                    </p>

                    {/* Action Buttons */}
                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id || isSending}
                        onClick={() => handleRespond(req.id, 'REJECT')}
                        className="py-2 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {activeRequestAction?.id === req.id && activeRequestAction.action === 'REJECT' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <X className="w-3.5 h-3.5" />
                        )}
                        <span>{isArabic ? 'تجاهل' : 'Dismiss'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionLoadingId === req.id || isSending}
                        onClick={() => handleRespond(req.id, 'ACCEPT')}
                        className="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer active:scale-98 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {activeRequestAction?.id === req.id && activeRequestAction.action === 'ACCEPT' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        )}
                        <span>{isArabic ? 'قبول الصداقة' : 'Accept Friendship'}</span>
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* TAB 2: SEND NEW REQUEST */}
          {activeTab === 'SEND' && (
            <div className="space-y-3.5">
              {!hasLoadedStatus && isLoading ? (
                <SendFriendRequestFormSkeleton />
              ) : !hasLoadedStatus && statusLoadError ? (
                <div className="py-10 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-rose-500/10 flex items-center justify-center mx-auto text-rose-500">
                    <AlertCircle className="w-6 h-6 stroke-[1.8]" />
                  </div>
                  <p className="text-xs font-semibold text-slate-700 dark:text-zinc-300 max-w-xs mx-auto">
                    {statusLoadError}
                  </p>
                  <button
                    type="button"
                    onClick={() => fetchRequestsAndStatus(false, true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer transition-colors"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>{isArabic ? 'إعادة المحاولة' : 'Retry'}</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* Limit Reached Warning */}
                  {isFriendLimitReached && (
                    <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-center gap-2 text-rose-600 dark:text-rose-400 text-xs font-bold">
                      <AlertCircle className="w-4 h-4 flex-shrink-0" />
                      <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                    </div>
                  )}

                  <form onSubmit={handleSendRequest} className="space-y-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-zinc-400 mb-1">
                        {isArabic ? 'اسم المستخدم' : 'Username'}
                      </label>
                      <div className="relative flex items-center">
                        <span className="absolute left-3 text-slate-400 font-mono text-sm font-bold">@</span>
                        <input
                          type="text"
                          value={targetUsernameInput}
                          onChange={(e) => {
                            setTargetUsernameInput(e.target.value);
                            setShowUserSuggestions(true);
                          }}
                          onFocus={() => setShowUserSuggestions(true)}
                          onBlur={() => window.setTimeout(() => setShowUserSuggestions(false), 120)}
                          placeholder="username"
                          disabled={isSending || isFriendLimitReached || !hasLoadedStatus}
                          className="w-full pl-8 pr-8 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs font-mono focus:outline-none focus:border-blue-500 disabled:opacity-50"
                          required
                        />
                        {isSearchingUsers && (
                          <Loader2 className="w-3.5 h-3.5 text-slate-400 animate-spin absolute right-3" />
                        )}
                        {showUserSuggestions && userSuggestions.length > 0 && (
                          <div className="absolute top-full left-0 right-0 mt-1 bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-700 rounded-xl shadow-lg z-20 max-h-44 overflow-y-auto">
                            {userSuggestions.map((u) => {
                              const cleanU = String(u.username || '').replace(/^@+/, '');
                              const isAlreadyFriend = (existingFriends || []).some(
                                (f) => String(f || '').replace(/^@+/, '').toLowerCase() === cleanU.toLowerCase()
                              );
                              return (
                                <button
                                  key={u.id || cleanU}
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    setTargetUsernameInput(cleanU);
                                    setShowUserSuggestions(false);
                                    setUserSuggestions([]);
                                  }}
                                  className="w-full px-3 py-2 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/70 transition-colors border-b border-slate-100 dark:border-zinc-800/50 last:border-0 cursor-pointer"
                                >
                                  <div className="min-w-0">
                                    <span className="text-xs font-mono font-bold text-blue-600 dark:text-blue-400 block truncate">
                                      @{cleanU}
                                    </span>
                                    {u.name && u.name.toLowerCase() !== cleanU.toLowerCase() && (
                                      <span className="text-[11px] text-slate-500 dark:text-zinc-400 block truncate">
                                        {u.name}
                                      </span>
                                    )}
                                  </div>
                                  {isAlreadyFriend && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold flex-shrink-0">
                                      {isArabic ? 'صديق' : 'Friend'}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5 font-medium">
                      <Clock className="w-3.5 h-3.5 flex-shrink-0 text-amber-600 dark:text-amber-400" />
                      <p className="leading-snug">
                        {isArabic
                          ? 'إذا لم يقبل الطرف الآخر الطلب خلال 48 ساعة، سيتم حذفه تلقائياً.'
                          : 'If the other party does not accept the request within 48 hours, it will be automatically deleted.'}
                      </p>
                    </div>

                    {sendResult && (
                      <div
                        className={`p-3 rounded-xl border text-xs font-medium ${
                          sendResult.success
                            ? 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border-blue-500/20'
                            : 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20'
                        }`}
                      >
                        {sendResult.message}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={isSending || isFriendLimitReached || !hasLoadedStatus || !targetUsernameInput.trim()}
                      className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-98 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isSending ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>{isSending ? (isArabic ? 'جاري الإرسال...' : 'Sending...') : (isArabic ? 'إرسال طلب الصداقة' : 'Send Friend Request')}</span>
                    </button>
                  </form>
                </>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 bg-slate-50 dark:bg-zinc-900/60 border-t border-slate-200 dark:border-zinc-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => fetchRequestsAndStatus(false)}
            disabled={isLoading || isModalBusy}
            className="text-[11px] text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-white flex items-center gap-1 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <RotateCcw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isArabic ? 'تحديث' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            disabled={isModalBusy}
            onClick={() => {
              if (!isModalBusy) onClose();
            }}
            className="py-1.5 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
