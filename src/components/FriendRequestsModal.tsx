import React, { useState, useEffect } from 'react';
import {
  X,
  UserPlus,
  UserCheck,
  Clock,
  Send,
  Check,
  AlertCircle,
  Shield,
  RotateCcw,
  Users,
} from 'lucide-react';
import { FriendRequest } from '../types';
import { Language, TRANSLATIONS, translateServerMessage } from '../utils/translations';
import { apiService } from '../services/apiService';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass } from '../utils/avatarColors';

interface FriendRequestsModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  currentUsername?: string;
  currentUserId?: string;
  existingFriends?: string[];
  isVerified?: boolean;
  onOpenVerification?: () => void;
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
  onOpenVerification,
  onFriendAccepted,
  onShowToast,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [activeTab, setActiveTab] = useState<'INCOMING' | 'SEND'>('INCOMING');
  const [incomingRequests, setIncomingRequests] = useState<FriendRequest[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  // New Request Form State
  const [targetUsernameInput, setTargetUsernameInput] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ success: boolean; message: string } | null>(null);

  // Quota & Ban status
  const [quotaStatus, setQuotaStatus] = useState<{
    remainingDailyQuota: number;
    dailyQuotaTotal: number;
    isBanned: boolean;
    bannedRemainingMinutes?: number;
    emailVerified?: boolean;
  }>({
    remainingDailyQuota: 15,
    dailyQuotaTotal: 15,
    isBanned: false,
    emailVerified: isVerified,
  });

  const effectiveIsVerified = Boolean(isVerified && quotaStatus.emailVerified !== false);

  const isFetchingRef = React.useRef(false);
  const fetchSeqRef = React.useRef(0);
  const hasLoadedOnceRef = React.useRef(false);
  const respondedIdsRef = React.useRef<Map<string, number>>(new Map());

  const fetchRequestsAndStatus = async (silent = false, force = false) => {
    if (!currentUsername && !currentUserId) return;
    if (isFetchingRef.current && !force) return;
    isFetchingRef.current = true;
    const seq = ++fetchSeqRef.current;
    if (!silent && !hasLoadedOnceRef.current) setIsLoading(true);
    try {
      const [reqData, statusData] = await Promise.all([
        apiService.getFriendRequests(currentUsername, currentUserId),
        apiService.getFriendStatus(currentUsername, currentUserId),
      ]);

      // Ignore out-of-order responses superseded by a newer mutation or refresh
      if (seq !== fetchSeqRef.current) {
        return;
      }

      const now = Date.now();
      for (const [rid, ts] of respondedIdsRef.current.entries()) {
        if (now - ts > 15000) {
          respondedIdsRef.current.delete(rid);
        }
      }

      if (reqData.success) {
        hasLoadedOnceRef.current = true;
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
      }
      if (statusData.success) {
        setQuotaStatus({
          remainingDailyQuota: statusData.remainingDailyQuota ?? 15,
          dailyQuotaTotal: statusData.dailyQuotaTotal ?? 15,
          isBanned: Boolean(statusData.isBanned),
          bannedRemainingMinutes: statusData.bannedRemainingMinutes,
          emailVerified: statusData.emailVerified !== undefined ? Boolean(statusData.emailVerified) : isVerified,
        });
      }
    } catch {} finally {
      if (seq === fetchSeqRef.current) {
        setIsLoading(false);
      }
      isFetchingRef.current = false;
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchRequestsAndStatus(hasLoadedOnceRef.current, true);
      setSendResult(null);
      setTargetUsernameInput('');
      const interval = setInterval(() => {
        fetchRequestsAndStatus(true, false);
      }, 4000);
      return () => clearInterval(interval);
    }
  }, [isOpen, currentUsername, currentUserId, isVerified]);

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
    setActionLoadingId(requestId);
    fetchSeqRef.current += 1;
    try {
      const res = await apiService.respondFriendRequest({
        requestId,
        action,
        username: currentUsername,
        userId: currentUserId,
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
              : 'Friend request accepted'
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
      setActionLoadingId(null);
    }
  };

  // Handle Send New Friend Request
  const handleSendRequest = async (e: React.FormEvent) => {
    e.preventDefault();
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

    if (quotaStatus.isBanned) {
      setSendResult({
        success: false,
        message: isArabic
          ? `حسابك محظور مؤقتاً لتكرار محاولات عشوائية. يرجى الانتظار ${quotaStatus.bannedRemainingMinutes || 60} دقيقة.`
          : `Temporarily banned from sending requests. Wait ${quotaStatus.bannedRemainingMinutes || 60}m.`,
      });
      return;
    }

    setIsSending(true);
    setSendResult(null);

    try {
      const res = await apiService.sendFriendRequest({
        senderUserId: currentUserId,
        senderUsername: currentUsername,
        targetUsername: cleanTarget,
      });

      if (res.success) {
        const localizedMsg = res.message
          ? translateServerMessage(res.message, lang)
          : isArabic
          ? '✓ تم إرسال طلب الصداقة بنجاح'
          : 'Friend request sent successfully';
        setSendResult({
          success: true,
          message: localizedMsg,
        });
        setTargetUsernameInput('');
        onShowToast?.(localizedMsg);
        fetchRequestsAndStatus(true);
        if (res.autoAccepted && res.request) {
          onFriendAccepted?.({
            id: `c-online-${cleanTarget}`,
            name: `@${cleanTarget}`,
            avatarColor: DEFAULT_AVATAR_COLOR,
            notes: isArabic ? 'صديق أونلاين موثق بالسيرفر' : 'Verified Online Friend',
            isOnline: true,
            username: cleanTarget,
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
      setIsSending(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-in fade-in-50 duration-150">
      <div className="w-full max-w-md md:max-w-xl bg-white dark:bg-[#12151D] border border-slate-200 dark:border-zinc-800 rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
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
                {isArabic ? 'إدارة الأصدقاء الموثقين بالسيرفر مع مهلة 48 ساعة' : 'Manage verified online friends with 48h TTL'}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors"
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
            <span>{isArabic ? 'إرسال طلب' : 'Send New'}</span>
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {/* Unverified Account Global Warning */}
          {!effectiveIsVerified && (
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 space-y-2.5">
              <div className="flex items-start gap-2.5">
                <Shield className="w-5 h-5 text-amber-600 dark:text-amber-400 mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <h4 className="text-xs font-bold text-amber-900 dark:text-amber-200">
                    {isArabic ? 'الحساب غير موثق' : 'Account Not Verified'}
                  </h4>
                  <p className="text-[11px] text-amber-700 dark:text-amber-300/90 mt-0.5 leading-relaxed">
                    {isArabic
                      ? 'لا يمكنك إرسال أو استقبال طلبات الصداقة إلا بعد توثيق حسابك بالبريد الإلكتروني لحماية أمان الحسابات المشتركة.'
                      : 'You cannot send or receive friend requests until your account is verified with your email address.'}
                  </p>
                </div>
              </div>
              {onOpenVerification && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenVerification();
                  }}
                  className="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <span>{isArabic ? 'توثيق الحساب الآن' : 'Verify Account Now'}</span>
                </button>
              )}
            </div>
          )}

          {/* TAB 1: INCOMING REQUESTS */}
          {activeTab === 'INCOMING' && (
            <div className="space-y-2.5">
              {!effectiveIsVerified ? (
                <div className="py-10 text-center space-y-2">
                  <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center mx-auto text-amber-600 dark:text-amber-400">
                    <Shield className="w-6 h-6 stroke-[1.8]" />
                  </div>
                  <h4 className="text-sm font-bold text-slate-700 dark:text-zinc-300">
                    {isArabic ? 'استقبال الطلبات مقفل حتى التوثيق' : 'Incoming Requests Locked'}
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-zinc-500 max-w-xs mx-auto leading-relaxed">
                    {isArabic
                      ? 'لا يمكنك استقبال طلبات الصداقة من الآخرين حتى تقوم بتوثيق حسابك بالبريد الإلكتروني.'
                      : 'You cannot receive friend requests from others until your email is verified.'}
                  </p>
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
                      : 'When someone sends you a friend request via your @username, it will appear here for 48 hours.'}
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
                            <img src={req.senderAvatarImage} alt={req.senderUsername} className="w-full h-full object-cover" />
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
                      {isArabic ? 'قام أحد بطلب صداقتك' : 'Someone sent you a friend request'}
                    </p>

                    {/* Action Buttons */}
                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-200/60 dark:border-zinc-800/60">
                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleRespond(req.id, 'REJECT')}
                        className="py-2 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>{isArabic ? 'تجاهل' : 'Dismiss'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={actionLoadingId === req.id}
                        onClick={() => handleRespond(req.id, 'ACCEPT')}
                        className="py-2 px-3 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs cursor-pointer active:scale-98 disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>{isArabic ? 'قبول الصداقة' : 'Accept Friend'}</span>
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
              {/* Ban Warning if triggered */}
              {quotaStatus.isBanned && (
                <div className="p-3 rounded-2xl bg-rose-500/10 border border-rose-500/20 flex items-start gap-2 text-rose-600 dark:text-rose-400 text-xs">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <p>
                    {isArabic
                      ? `⚠️ تم حظر إرسال الطلبات مؤقتاً لتكرار محاولات عشوائية. متبقي: ${quotaStatus.bannedRemainingMinutes || 60} دقيقة.`
                      : `⚠️ Temporarily banned due to repeated invalid attempts. Remaining: ${quotaStatus.bannedRemainingMinutes || 60}m.`}
                  </p>
                </div>
              )}

              {/* Unverified Notice for Send Tab */}
              {!effectiveIsVerified && (
                <div className="p-3 rounded-2xl bg-amber-500/10 border border-amber-500/25 text-amber-800 dark:text-amber-300 text-xs space-y-2">
                  <p className="leading-relaxed">
                    {isArabic
                      ? '⚠️ لا يمكنك إرسال طلبات صداقة جديدة حتى توثق حسابك بالبريد الإلكتروني.'
                      : '⚠️ You cannot send friend requests until your account is verified with your email address.'}
                  </p>
                  {onOpenVerification && (
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenVerification();
                      }}
                      className="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <span>{isArabic ? 'توثيق الحساب الآن' : 'Verify Account Now'}</span>
                    </button>
                  )}
                </div>
              )}

              <form onSubmit={handleSendRequest} className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 dark:text-zinc-400 mb-1">
                    {isArabic ? 'اسم المعرف (@username)' : 'Username (@username)'}
                  </label>
                  <div className="relative flex items-center">
                    <span className="absolute left-3 text-slate-400 font-mono text-sm font-bold">@</span>
                    <input
                      type="text"
                      value={targetUsernameInput}
                      onChange={(e) => setTargetUsernameInput(e.target.value)}
                      placeholder="username"
                      disabled={!effectiveIsVerified || isSending || quotaStatus.isBanned}
                      className="w-full pl-8 pr-3 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 text-xs font-mono focus:outline-none focus:border-blue-500 disabled:opacity-50"
                      required
                    />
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
                  disabled={!effectiveIsVerified || isSending || quotaStatus.isBanned || !targetUsernameInput.trim()}
                  className="w-full py-2.5 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs transition-all flex items-center justify-center gap-1.5 shadow-xs cursor-pointer active:scale-98 disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{isSending ? (isArabic ? 'جاري الإرسال...' : 'Sending...') : (isArabic ? 'إرسال طلب الصداقة' : 'Send Friend Request')}</span>
                </button>
              </form>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-3 bg-slate-50 dark:bg-zinc-900/60 border-t border-slate-200 dark:border-zinc-800 flex items-center justify-between">
          <button
            type="button"
            onClick={() => fetchRequestsAndStatus(false)}
            disabled={isLoading}
            className="text-[11px] text-slate-500 dark:text-zinc-400 hover:text-slate-800 dark:hover:text-white flex items-center gap-1 cursor-pointer"
          >
            <RotateCcw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{isArabic ? 'تحديث' : 'Refresh'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="py-1.5 px-3 rounded-xl bg-slate-200 hover:bg-slate-300 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 text-xs font-semibold transition-colors cursor-pointer"
          >
            {t.cancel}
          </button>
        </div>
      </div>
    </div>
  );
};
