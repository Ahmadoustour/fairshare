import React, { useState } from 'react';
import {
  BellRing,
  Clock,
  CheckCircle2,
  XCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Scale,
  Edit2,
  Undo2,
  Layers,
  AlertCircle,
  Hourglass,
  Loader2,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency, formatRawInCurrency } from '../utils/currencyRates';
import { Language, translateCategory, translateServerMessage } from '../utils/translations';
import { AuthUser } from '../services/apiService';
import { storageService } from '../services/storageService';
import { getNegotiationCountInLast24Hours, getPendingEditCountInLast24Hours, getUnifiedLimitReachedMessage, evaluateIncomingDebtModificationWalletSufficiency, isTransactionImmutableHistoryRecord, isSettlementTransaction, hasTransactionDueDate, getRecordedTransactionNoteText } from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveTransactionAvatar } from '../utils/avatarColors';
import { CancelTransactionModal } from './CancelTransactionModal';

interface PendingOnlineBannerProps {
  transactions: Transaction[];
  contacts?: Contact[];
  authUser: AuthUser | null;
  activeAccount?: any;
  currencyCode: CurrencyCode;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
  lang: Language;
  highlightedTxId?: string | null;
  onVerifyTransaction: (tx: Transaction, action: 'CONFIRM' | 'REJECT') => void;
  onRespondDebtModification?: (tx: Transaction, action: 'ACCEPT' | 'REJECT' | 'CANCEL') => void;
  onOpenNegotiateModal?: (tx: Transaction) => void;
  onStartEditPending?: (tx: Transaction) => void;
  onCancelPendingTransaction?: (tx: Transaction) => Promise<void | boolean | { ok?: boolean; error?: string }> | void | boolean;
  onRequestCancelPendingTransaction?: (tx: Transaction) => void;
  inFlightTxIds?: ReadonlySet<string> | string[];
  inFlightActions?: Record<string, string>;
  onAcceptExtension?: (txId: string) => void;
  onRejectExtension?: (txId: string) => void;
  onCancelExtension?: (txId: string) => void;
}

function formatRelativeTime(ts: number, isArabic: boolean): string {
  if (!ts || isNaN(ts) || ts <= 0) return isArabic ? 'الآن' : 'Just now';
  const diffMs = Date.now() - ts;
  if (diffMs < 0) return isArabic ? 'الآن' : 'Just now';
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 45) return isArabic ? 'الآن' : 'Just now';
  if (diffMin < 60) return isArabic ? `منذ ${diffMin} د` : `${diffMin}m ago`;
  if (diffHour < 24) return isArabic ? `منذ ${diffHour} س` : `${diffHour}h ago`;
  if (diffDay < 7) return isArabic ? `منذ ${diffDay} يوم` : `${diffDay}d ago`;

  const d = new Date(ts);
  return d.toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const PendingOnlineBanner: React.FC<PendingOnlineBannerProps> = ({
  transactions,
  contacts = [],
  authUser,
  activeAccount,
  currencyCode,
  walletCash = 0,
  walletCurrency,
  lang,
  highlightedTxId,
  onVerifyTransaction,
  onRespondDebtModification,
  onOpenNegotiateModal,
  onStartEditPending,
  onCancelPendingTransaction,
  onRequestCancelPendingTransaction,
  inFlightTxIds,
  inFlightActions,
  onAcceptExtension,
  onRejectExtension,
  onCancelExtension,
}) => {
  const isArabic = lang === 'ar';
  const [localCancelTx, setLocalCancelTx] = useState<Transaction | null>(null);
  const [isLocalCancelSubmitting, setIsLocalCancelSubmitting] = useState(false);
  const [localCancelError, setLocalCancelError] = useState<string | null>(null);

  const isTxInFlight = (tx: Transaction): boolean => {
    if (!inFlightTxIds) return false;
    const hasId = (id?: string) => {
      if (!id) return false;
      const mirror = id.startsWith('tx_mirror_') ? id : `tx_mirror_${id}`;
      const base = id.startsWith('tx_mirror_') ? id.slice('tx_mirror_'.length) : id;
      if (Array.isArray(inFlightTxIds)) {
        return inFlightTxIds.includes(id) || inFlightTxIds.includes(mirror) || inFlightTxIds.includes(base);
      }
      return inFlightTxIds.has(id) || inFlightTxIds.has(mirror) || inFlightTxIds.has(base);
    };
    return hasId(tx.id) || hasId(tx.originalTxId);
  };

  const getTxInFlightAction = (tx: Transaction): string | undefined => {
    if (!inFlightActions) return undefined;
    const checkId = (id?: string): string | undefined => {
      if (!id) return undefined;
      const mirror = id.startsWith('tx_mirror_') ? id : `tx_mirror_${id}`;
      const base = id.startsWith('tx_mirror_') ? id.slice('tx_mirror_'.length) : id;
      return inFlightActions[id] || inFlightActions[mirror] || inFlightActions[base];
    };
    return checkId(tx.id) || checkId(tx.originalTxId);
  };

  // Strict identifier sets for current user (NEVER treat display name as an online @username)
  const myUsernames = new Set(
    [
      (authUser?.username || '').toLowerCase().trim().replace(/^@+/, ''),
      (activeAccount?.username || '').toLowerCase().trim().replace(/^@+/, ''),
    ].filter(Boolean)
  );
  const myUserIds = new Set(
    [
      (authUser?.id || '').toLowerCase().trim(),
      (activeAccount?.id || '').toLowerCase().trim(),
    ].filter(Boolean)
  );

  const isMe = (name?: string): boolean => {
    if (!name) return false;
    const clean = name.toLowerCase().trim().replace(/^@+/, '');
    return myUsernames.has(clean);
  };
  const isMyId = (uid?: string): boolean => {
    if (!uid) return false;
    const clean = uid.toLowerCase().trim();
    return myUserIds.has(clean);
  };

  const myHandle = authUser?.username || activeAccount?.username || '';
  const renderPeerAvatar = (tx: Transaction, fallbackName?: string) => {
    const resolved = resolveTransactionAvatar(
      tx,
      contacts,
      myHandle,
      (u) => storageService.getUserProfile(u)
    );
    const cleanFallback = (fallbackName || '').replace(/^@+/, '').trim();
    const fallbackProf = !resolved.avatarImage && cleanFallback ? storageService.getUserProfile(cleanFallback) : null;
    const effImg = resolved.avatarImage || fallbackProf?.avatarImage;
    const effColor = resolved.avatarColor || fallbackProf?.avatarColor || DEFAULT_AVATAR_COLOR;
    const initial =
      (cleanFallback ? cleanFallback.charAt(0).toUpperCase() : '') || resolved.initial || '?';

    return (
      <div
        className={`w-6 h-6 rounded-lg flex items-center justify-center text-[10px] font-bold shadow-xs flex-shrink-0 overflow-hidden ${getAvatarBgClass(
          effColor,
          DEFAULT_AVATAR_COLOR
        )} text-white`}
      >
        {effImg ? (
          <img src={effImg} alt={cleanFallback || tx.contactName} loading="lazy" decoding="async" className="w-full h-full object-cover" />
        ) : (
          initial
        )}
      </div>
    );
  };

  // Track claimed canonical transaction keys across all groups so no transaction ever renders twice
  const claimedCanonicalKeys = new Set<string>();

  const getTxIdentifiers = (tx: Transaction): string[] => {
    const keys: string[] = [tx.id];
    if (tx.originalTxId) keys.push(tx.originalTxId);
    if (tx.parentDebtId) keys.push(tx.parentDebtId);
    return keys;
  };

  const isTxClaimed = (tx: Transaction): boolean => {
    return getTxIdentifiers(tx).some((k) => claimedCanonicalKeys.has(k));
  };

  const claimTx = (tx: Transaction) => {
    getTxIdentifiers(tx).forEach((k) => claimedCanonicalKeys.add(k));
  };

  type PendingItemKind =
    | 'INCOMING_MODIFICATION'
    | 'INCOMING_EXTENSION'
    | 'INCOMING_PENDING'
    | 'OUTGOING_PENDING'
    | 'OUTGOING_MODIFICATION'
    | 'OUTGOING_EXTENSION';

  interface PendingItem {
    kind: PendingItemKind;
    tx: Transaction;
    timestamp: number;
  }

  const getItemTimestamp = (tx: Transaction, kind: PendingItemKind): number => {
    if (kind === 'INCOMING_MODIFICATION' || kind === 'OUTGOING_MODIFICATION') {
      const pmTime = tx.pendingAmountModification?.requestedAt
        ? new Date(tx.pendingAmountModification.requestedAt).getTime()
        : 0;
      if (!isNaN(pmTime) && pmTime > 0) return pmTime;
    }

    if (kind === 'INCOMING_EXTENSION' || kind === 'OUTGOING_EXTENSION') {
      const extTime = tx.pendingExtension?.requestedAt
        ? new Date(tx.pendingExtension.requestedAt).getTime()
        : 0;
      if (!isNaN(extTime) && extTime > 0) return extTime;
    }

    const uTime = tx.updatedAt ? new Date(tx.updatedAt).getTime() : 0;
    const cTime = tx.createdAt ? new Date(tx.createdAt).getTime() : 0;
    const bestKnown = Math.max(isNaN(uTime) ? 0 : uTime, isNaN(cTime) ? 0 : cTime);
    if (bestKnown > 0) return bestKnown;

    // Try parsing timestamp digits from transaction ID (e.g. t-1730... or tx_1730...)
    const numMatch = tx.id?.match(/\d{10,13}/);
    if (numMatch) {
      const idTime = Number(numMatch[0]);
      if (idTime > 1600000000000) return idTime;
      if (idTime > 1600000000) return idTime * 1000;
    }

    const dTime = tx.date ? new Date(tx.date).getTime() : 0;
    if (!isNaN(dTime) && dTime > 0) return dTime;
    return 0;
  };

  const allPendingItems: PendingItem[] = [];

  for (const tx of transactions) {
    if (!tx || tx.isArchived || isTransactionImmutableHistoryRecord(tx) || (tx.isDirectCashflow && !tx.isRequestCashflow) || tx.status === 'REJECTED' || (tx.settled && tx.status !== 'PENDING_APPROVAL')) continue;
    if (isTxClaimed(tx)) continue;

    // 1. Debt amount modification / negotiation request
    if (tx.pendingAmountModification?.status === 'PENDING') {
      const reqBy = (tx.pendingAmountModification.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
      if (reqBy) {
        claimTx(tx);
        const kind: PendingItemKind = isMe(reqBy) ? 'OUTGOING_MODIFICATION' : 'INCOMING_MODIFICATION';
        allPendingItems.push({
          kind,
          tx,
          timestamp: getItemTimestamp(tx, kind),
        });
        continue;
      }
    }

    // 2. Debt extension request (طلب تمديد مهلة الدين)
    if (tx.pendingExtension?.status === 'PENDING') {
      const reqBy = (tx.pendingExtension.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
      if (reqBy) {
        claimTx(tx);
        const kind: PendingItemKind = isMe(reqBy) ? 'OUTGOING_EXTENSION' : 'INCOMING_EXTENSION';
        allPendingItems.push({
          kind,
          tx,
          timestamp: getItemTimestamp(tx, kind),
        });
        continue;
      }
    }

    // 3. Pending debt creation approval request
    if (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') {
      claimTx(tx);
      const isMirror = Boolean(tx.id?.startsWith('tx_mirror_'));
      const targetClean = (tx.targetUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const senderClean = (tx.senderUsername || '').toLowerCase().trim().replace(/^@+/, '');
      const isExplicitSender =
        !isMirror &&
        (isMyId(tx.senderUserId) || isMe(senderClean));
      const isExplicitRecipient =
        isMirror ||
        isMyId(tx.targetUserId) ||
        isMe(targetClean);
      const isIncoming = isExplicitSender
        ? false
        : Boolean(
            isExplicitRecipient ||
            (!isMe(senderClean) && Boolean(senderClean)) ||
            (!senderClean && tx.note && tx.note.includes('[من @'))
          );

      const kind: PendingItemKind = isIncoming ? 'INCOMING_PENDING' : 'OUTGOING_PENDING';
      allPendingItems.push({
        kind,
        tx,
        timestamp: getItemTimestamp(tx, kind),
      });
    }
  }

  // Strictly order all pending requests from NEWEST to OLDEST (من الأحدث إلى الأقدم)
  allPendingItems.sort((a, b) => b.timestamp - a.timestamp);

  if (allPendingItems.length === 0) {
    return null;
  }

  return (
    <section
      aria-label={isArabic ? 'طلبات المعاملات المعلقة' : 'Pending Transaction Requests'}
      className="flex flex-col gap-3.5 animate-in fade-in slide-in-from-top-1 duration-200"
    >
      {/* Clean section header showing count */}
      <div className="flex items-center justify-between px-1 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-slate-200">
          <Layers className="w-3.5 h-3.5 text-amber-500" />
          <span>
            {isArabic ? 'الطلبات المعلقة' : 'Pending Requests'}
          </span>
          <span className="px-2 py-0.5 rounded-full text-[11px] font-mono font-bold bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30">
            {allPendingItems.length}
          </span>
        </div>
      </div>

      {/* Cards container: Single column on mobile, 2-column balanced grid on tablet/desktop when multiple requests exist */}
      <div className={`grid gap-3 items-start ${allPendingItems.length > 1 ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}>
        {allPendingItems.map(({ kind, tx, timestamp }) => {
          const timeBadge = formatRelativeTime(timestamp, isArabic);
          const isHighlighted = Boolean(
            highlightedTxId &&
            (tx.id === highlightedTxId || tx.originalTxId === highlightedTxId)
          );
          const isBannerSettlementClaim = (item: Transaction): boolean =>
            Boolean(
              isSettlementTransaction(item) ||
              (item.category === 'Loan & Repayment' && item.note && /سداد|تصفية|settle|repay/i.test(item.note)) ||
              (item.note && /طلب تأكيد سداد|سداد وتصفية|تصفية كامل الحساب|repayment confirmation|settle|repay/i.test(item.note))
            );

          // CASE 1: INCOMING DEBT MODIFICATION REQUEST
          if (kind === 'INCOMING_MODIFICATION') {
            const pm = tx.pendingAmountModification!;
            const requester = (pm.requestedBy || tx.contactName || '').replace(/^@+/, '');
            const isIncrease = pm.deltaAmount > 0;
            const rounds = getNegotiationCountInLast24Hours(tx);
            const maxRounds = 3;
            const canNegotiate = rounds < maxRounds;
            const effectiveWalletCurr = walletCurrency || currencyCode;
            const acceptWalletCheck = evaluateIncomingDebtModificationWalletSufficiency(
              tx,
              pm,
              walletCash,
              effectiveWalletCurr
            );
            const isInsufficientWalletForAccept = acceptWalletCheck.isInsufficient;
            const maxAllowedFormatted =
              acceptWalletCheck.maxAllowedTotalAmount !== null
                ? formatRawInCurrency(acceptWalletCheck.maxAllowedTotalAmount, acceptWalletCheck.modCurrency, isArabic)
                : formatRawInCurrency(0, acceptWalletCheck.modCurrency, isArabic);
            const requiredFormatted = formatRawInCurrency(acceptWalletCheck.requiredCashInWallet, effectiveWalletCurr, isArabic);
            const availableFormatted = formatRawInCurrency(Math.max(0, walletCash), effectiveWalletCurr, isArabic);

            return (
              <div
                key={`mod-${tx.id}`}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-blue-500/15 via-blue-500/10 to-emerald-500/10 border-2 shadow-md relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : 'border-blue-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                      <BellRing className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0" />
                      {(() => {
                        const isDatedMod = hasTransactionDueDate(tx);
                        if (isArabic) {
                          if (tx.isRequestCashflow) {
                            return isIncrease
                              ? (isDatedMod ? 'طلب منك زيادة مبلغ المعاملة بأجل' : 'طلب منك زيادة مبلغ المعاملة دون أجل')
                              : (isDatedMod ? 'طلب منك تخفيض مبلغ المعاملة بأجل' : 'طلب منك تخفيض مبلغ المعاملة دون أجل');
                          }
                          return isIncrease
                            ? (isDatedMod ? 'طلب منك زيادة مبلغ الدين بأجل' : 'طلب منك زيادة مبلغ الدين دون أجل')
                            : (isDatedMod ? 'طلب منك تخفيض مبلغ الدين بأجل' : 'طلب منك تخفيض مبلغ الدين دون أجل');
                        }
                        if (tx.isRequestCashflow) {
                          return isIncrease
                            ? (isDatedMod ? 'Requested Dated Transaction Increase' : 'Requested Undated Transaction Increase')
                            : (isDatedMod ? 'Requested Dated Transaction Reduction' : 'Requested Undated Transaction Reduction');
                        }
                        return isIncrease
                          ? (isDatedMod ? 'Requested Dated Debt Increase' : 'Requested Undated Debt Increase')
                          : (isDatedMod ? 'Requested Dated Debt Reduction' : 'Requested Undated Debt Reduction');
                      })()}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-800 dark:text-blue-200 font-bold border border-blue-500/30 whitespace-nowrap">
                      {isArabic ? 'بانتظار موافقتك' : 'Awaiting Your Approval'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, requester)}
                      <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{requester}</bdi>
                    </div>
                    <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 flex items-center gap-1">
                      <span>{pm.previousAmount} {pm.currency} {isArabic ? '←' : '→'} {pm.newAmount} {pm.currency}</span>
                      <span className="text-[11px] opacity-80">({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})</span>
                    </div>
                  </div>

                  {pm.reason && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                      {translateServerMessage(pm.reason, lang)}
                    </div>
                  )}
                </div>

                {isInsufficientWalletForAccept && (
                  <div className="mb-3 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 animate-in fade-in-50">
                    <AlertCircle className="w-4 h-4 flex-shrink-0" />
                    <span>
                      {acceptWalletCheck.isCreditorIncrease
                        ? isArabic
                          ? `لا يوجد رصيد كافي في المحفظة لقبول هذه الزيادة أكبر مبلغ مسموح به: ${maxAllowedFormatted}`
                          : `Insufficient wallet balance to approve this increase. Maximum allowed amount: ${maxAllowedFormatted}`
                        : isArabic
                        ? `لا يوجد رصيد كافي في المحفظة لقبول هذا التخفيض (المطلوب: ${requiredFormatted} | المتاح: ${availableFormatted})`
                        : `Insufficient wallet balance to approve this reduction (Required: ${requiredFormatted} | Available: ${availableFormatted})`}
                    </span>
                  </div>
                )}

                {/* 3 Action Buttons: Approve on Right, Negotiate in Middle, Reject on Left */}
                {(() => {
                  const txInFlight = isTxInFlight(tx);
                  const inFlightAct = getTxInFlightAction(tx);
                  const isAcceptSpinning = txInFlight && inFlightAct === 'ACCEPT_MOD';
                  const isRejectSpinning = txInFlight && inFlightAct === 'REJECT_MOD';
                  return (
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                      <button
                        type="button"
                        disabled={isInsufficientWalletForAccept || txInFlight}
                        onClick={() => { if (!isInsufficientWalletForAccept && !txInFlight) onRespondDebtModification?.(tx, 'ACCEPT'); }}
                        className={`py-2 px-1.5 sm:px-3 rounded-xl text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-sm transition-all whitespace-nowrap ${
                          isInsufficientWalletForAccept || txInFlight
                            ? 'bg-slate-400 dark:bg-zinc-700 opacity-50 cursor-not-allowed select-none pointer-events-none'
                            : 'bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] cursor-pointer'
                        }`}
                      >
                        {isAcceptSpinning ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                            <span>{isArabic ? 'جاري التحقق والقبول...' : 'Accepting...'}</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                            <span>{isArabic ? 'قبول' : 'Accept'}</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => { if (!txInFlight && canNegotiate) onOpenNegotiateModal?.(tx); }}
                        disabled={txInFlight || !canNegotiate}
                        title={
                          canNegotiate
                            ? (isArabic ? 'اقتراح تعديل المبلغ' : 'Negotiate amount')
                            : getUnifiedLimitReachedMessage(isArabic)
                        }
                        className={`py-2 px-1.5 sm:px-3 rounded-xl font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border transition-all whitespace-nowrap ${
                          !txInFlight && canNegotiate
                            ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30 cursor-pointer'
                            : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                        }`}
                      >
                        <Scale className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>{isArabic ? 'مفاوضة' : 'Negotiate'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={txInFlight}
                        onClick={() => { if (!txInFlight) onRespondDebtModification?.(tx, 'REJECT'); }}
                        className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isRejectSpinning ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                            <span>{isArabic ? 'جاري التحقق والرفض...' : 'Rejecting...'}</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                            <span>{isArabic ? 'رفض' : 'Reject'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })()}
                {!canNegotiate && (
                  <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                    <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                  </div>
                )}
              </div>
            );
          }

          // CASE 2: INCOMING EXTENSION REQUEST (طلب تمديد مهلة الدين)
          if (kind === 'INCOMING_EXTENSION') {
            const ext = tx.pendingExtension!;
            const requester = (ext.requestedBy || tx.contactName || '').replace(/^@+/, '');
            const newDueFormatted = ext.newDueDate
              ? new Date(ext.newDueDate).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : '';
            const oldDueFormatted = tx.dueDate
              ? new Date(tx.dueDate).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : (isArabic ? 'غير محدد' : 'Not set');

            return (
              <div
                key={`ext-${tx.id}`}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-violet-500/15 via-purple-500/10 to-indigo-500/10 border-2 shadow-md relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : 'border-violet-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-violet-700 dark:text-violet-300 flex items-center gap-1.5">
                      <BellRing className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0" />
                      {isArabic ? 'طلب منك تمديد مهلة الدين' : 'Requested Debt Deadline Extension'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-800 dark:text-violet-200 font-bold border border-violet-500/30 whitespace-nowrap">
                      {isArabic ? 'بانتظار موافقتك' : 'Awaiting Your Approval'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2 mb-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, requester)}
                      <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'من المدين:' : 'From Debtor:'}</span>
                      <bdi className="font-mono dir-ltr font-bold text-violet-600 dark:text-violet-400 break-all">@{requester}</bdi>
                    </div>
                    <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-500/30 flex items-center gap-1">
                      <span>{oldDueFormatted} ← {newDueFormatted}</span>
                    </div>
                  </div>

                  {ext.reason && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                      {ext.reason}
                    </div>
                  )}
                </div>

                {/* Approve on Right, Reject on Left */}
                {(() => {
                  const txInFlight = isTxInFlight(tx);
                  const inFlightAct = getTxInFlightAction(tx);
                  const isAcceptExtSpin = txInFlight && inFlightAct === 'ACCEPT_EXT';
                  const isRejectExtSpin = txInFlight && inFlightAct === 'REJECT_EXT';
                  return (
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={txInFlight}
                        onClick={() => { if (!txInFlight) onAcceptExtension?.(tx.id); }}
                        className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1 shadow-sm transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isAcceptExtSpin ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                            <span>{isArabic ? 'جاري التحقق والقبول...' : 'Accepting...'}</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                            <span>{isArabic ? 'قبول' : 'Accept'}</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={txInFlight}
                        onClick={() => { if (!txInFlight) onRejectExtension?.(tx.id); }}
                        className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {isRejectExtSpin ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                            <span>{isArabic ? 'جاري التحقق والرفض...' : 'Rejecting...'}</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                            <span>{isArabic ? 'رفض' : 'Reject'}</span>
                          </>
                        )}
                      </button>
                    </div>
                  );
                })()}
              </div>
            );
          }

          // CASE 3: INCOMING NEW DEBT TRANSACTION OR SETTLEMENT REQUEST
          if (kind === 'INCOMING_PENDING') {
            const sender = (tx.senderUsername || tx.contactName || (isArabic ? 'صديقك' : 'Friend')).replace(/^@+/, '');
            const isPlusSign = tx.signedAmount >= 0;
            const isSettlementClaim = isBannerSettlementClaim(tx);
            const isGreenBadge = tx.isRequestCashflow
              ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
              : isSettlementClaim
              ? tx.signedAmount >= 0
              : (tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0);
            const rounds = getNegotiationCountInLast24Hours(tx);
            const maxRounds = 3;
            const canNegotiate = !isSettlementClaim && rounds < maxRounds;

            return (
              <div
                key={tx.id}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-emerald-500/10 border-2 shadow-md relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : isSettlementClaim
                    ? 'border-emerald-500/50'
                    : 'border-amber-500/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className={`text-xs font-bold flex items-center gap-1.5 ${isSettlementClaim ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                      <BellRing className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-bell-shake flex-shrink-0" />
                      {(() => {
                        const isDatedTx = hasTransactionDueDate(tx);
                        const termSuffixAr = isDatedTx ? 'بأجل' : 'دون أجل';
                        const termSuffixEn = isDatedTx ? 'Dated' : 'Undated';
                        const isLoanGiven = tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0;
                        const isExpenseReq = tx.flowType === 'EXPENSE' || tx.requestCashflowKind === 'EXPENSE';
                        if (isSettlementClaim) {
                          return isArabic ? 'طلب منك سداد الدين' : 'Requested Debt Repayment';
                        }
                        if (tx.isRequestCashflow) {
                          return isExpenseReq
                            ? (isArabic ? `طلب سداد مصروف ${termSuffixAr}` : `Expense Request (${termSuffixEn})`)
                            : (isArabic ? `طلب عائد ${termSuffixAr}` : `Income Request (${termSuffixEn})`);
                        }
                        return isLoanGiven
                          ? (isArabic ? `طلب قرض ${termSuffixAr}` : `Loan Request (${termSuffixEn})`)
                          : (isArabic ? `طلب إقراضك ${termSuffixAr}` : `Borrowing Request (${termSuffixEn})`);
                      })()}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold border border-amber-500/30 whitespace-nowrap">
                      {isArabic ? 'بانتظار موافقتك' : 'Awaiting Your Approval'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, sender)}
                      <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{sender}</bdi>
                    </div>
                    <div
                      className={`px-2.5 py-1 rounded-lg font-mono text-xs font-bold flex items-center gap-1 border flex-shrink-0 ${
                        isGreenBadge
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                          : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                      }`}
                    >
                      {isPlusSign ? (
                        <ArrowDownLeft
                          className={`w-3.5 h-3.5 stroke-[2.2] ${
                            isGreenBadge ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        />
                      ) : (
                        <ArrowUpRight
                          className={`w-3.5 h-3.5 stroke-[2.2] ${
                            isGreenBadge ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        />
                      )}
                      <span>
                        {isPlusSign ? '+' : '-'}
                        {formatTransactionInCurrency(tx, currencyCode, isArabic)}
                      </span>
                    </div>
                  </div>

                  {(() => {
                    const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
                    const catLabel = translateCategory(tx.category, lang);
                    if (!noteInfo.hasNote && !catLabel) return null;
                    return (
                      <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                        {noteInfo.hasNote
                          ? `${translateServerMessage(noteInfo.displayNote, lang)} • ${catLabel}`
                          : catLabel}
                      </div>
                    );
                  })()}
                </div>

                {/* Action Buttons: For settlement claims & request cashflows, Accept / Reject buttons */}
                {(() => {
                  const txInFlight = isTxInFlight(tx);
                  if (isSettlementClaim || tx.isRequestCashflow) {
                    return (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          disabled={txInFlight}
                          onClick={() => { if (!txInFlight) onVerifyTransaction(tx, 'CONFIRM'); }}
                          className="py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                          <span>{isArabic ? 'قبول' : 'Accept'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={txInFlight}
                          onClick={() => { if (!txInFlight) onVerifyTransaction(tx, 'REJECT'); }}
                          className="py-2.5 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <XCircle className="w-4 h-4 flex-shrink-0" />
                          <span>{isArabic ? 'رفض' : 'Reject'}</span>
                        </button>
                      </div>
                    );
                  }
                  return (
                    <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                      <button
                        type="button"
                        disabled={txInFlight}
                        onClick={() => { if (!txInFlight) onVerifyTransaction(tx, 'CONFIRM'); }}
                        className="py-2 px-1.5 sm:px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-sm transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>{isArabic ? 'قبول' : 'Accept'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => { if (!txInFlight && canNegotiate) onOpenNegotiateModal?.(tx); }}
                        disabled={txInFlight || !canNegotiate}
                        title={
                          canNegotiate
                            ? (isArabic ? 'اقتراح تعديل المبلغ' : 'Negotiate amount')
                            : getUnifiedLimitReachedMessage(isArabic)
                        }
                        className={`py-2 px-1.5 sm:px-3 rounded-xl font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border transition-all whitespace-nowrap ${
                          !txInFlight && canNegotiate
                            ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30 cursor-pointer'
                            : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                        }`}
                      >
                        <Scale className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>{isArabic ? 'مفاوضة' : 'Negotiate'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={txInFlight}
                        onClick={() => { if (!txInFlight) onVerifyTransaction(tx, 'REJECT'); }}
                        className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                        <span>{isArabic ? 'رفض' : 'Reject'}</span>
                      </button>
                    </div>
                  );
                })()}
                {!isSettlementClaim && !canNegotiate && (
                  <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                    <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                  </div>
                )}
              </div>
            );
          }

          // CASE 4: OUTGOING PENDING TRANSACTION (Sent by You, Awaiting Counterparty)
          if (kind === 'OUTGOING_PENDING') {
            const counterName = (tx.targetUsername || tx.contactName || '').replace(/^@+/, '');
            const isPlusSign = tx.signedAmount >= 0;
            const isSettlementClaim = isBannerSettlementClaim(tx);
            const isGreenBadge = tx.isRequestCashflow
              ? (tx.flowType === 'INCOME' || tx.requestCashflowKind === 'INCOME' || tx.signedAmount > 0)
              : isSettlementClaim
              ? tx.signedAmount >= 0
              : (tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0);

            const isDatedTx = hasTransactionDueDate(tx);
            const termSuffixAr = isDatedTx ? 'بأجل' : 'دون أجل';
            const termSuffixEn = isDatedTx ? 'Dated' : 'Undated';
            const isLoanGiven = tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0;
            const isExpenseReq = tx.flowType === 'EXPENSE' || tx.requestCashflowKind === 'EXPENSE';
            const outgoingTitle = isSettlementClaim
              ? (isArabic ? 'طلب سداد دين' : 'Debt Repayment Request')
              : tx.isRequestCashflow
              ? (isExpenseReq
                  ? (isArabic ? `طلب سداد مصروف ${termSuffixAr}` : `Expense Request (${termSuffixEn})`)
                  : (isArabic ? `طلب عائد ${termSuffixAr}` : `Income Request (${termSuffixEn})`))
              : (isLoanGiven
                  ? (isArabic ? `طلب قرض ${termSuffixAr}` : `Loan Request (${termSuffixEn})`)
                  : (isArabic ? `طلب إقراضك ${termSuffixAr}` : `Borrowing Request (${termSuffixEn})`));

            return (
              <div
                key={`outgoing-${tx.id}`}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-amber-500/5 border-2 shadow-sm relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : isSettlementClaim
                    ? 'border-amber-500/50 bg-amber-500/5'
                    : 'border-amber-500/30'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Hourglass className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-hourglass-flip flex-shrink-0" />
                    <span className="text-xs font-bold text-amber-700 dark:text-amber-300">
                      {outgoingTitle}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30 whitespace-nowrap">
                      {isArabic ? 'قيد الانتظار' : 'Pending'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, counterName)}
                      <bdi className="font-mono dir-ltr font-bold text-slate-900 dark:text-white break-all">@{counterName}</bdi>
                    </div>
                    <div
                      className={`px-2.5 py-1 rounded-lg font-mono text-xs font-bold flex items-center gap-1 border flex-shrink-0 ${
                        isGreenBadge
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                          : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                      }`}
                    >
                      {isPlusSign ? (
                        <ArrowDownLeft
                          className={`w-3.5 h-3.5 stroke-[2.2] ${
                            isGreenBadge ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        />
                      ) : (
                        <ArrowUpRight
                          className={`w-3.5 h-3.5 stroke-[2.2] ${
                            isGreenBadge ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                          }`}
                        />
                      )}
                      <span>
                        {isPlusSign ? '+' : '-'}
                        {formatTransactionInCurrency(tx, currencyCode, isArabic)}
                      </span>
                    </div>
                  </div>

                  {(() => {
                    const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
                    const catLabel = translateCategory(tx.category, lang);
                    if (!noteInfo.hasNote && !catLabel) return null;
                    return (
                      <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                        {noteInfo.hasNote
                          ? `${translateServerMessage(noteInfo.displayNote, lang)} • ${catLabel}`
                          : catLabel}
                      </div>
                    );
                  })()}
                </div>

                {(() => {
                  const isPendingEditLimitReached = !isSettlementClaim && getPendingEditCountInLast24Hours(tx) >= 3;
                  const txInFlight = isTxInFlight(tx);
                  return (
                    <>
                      <div className={`grid gap-2 ${isSettlementClaim ? 'grid-cols-1' : 'grid-cols-2'}`}>
                        {!isSettlementClaim && (
                          <button
                            type="button"
                            disabled={txInFlight || isPendingEditLimitReached}
                            onClick={() => {
                              if (!txInFlight && !isPendingEditLimitReached) onStartEditPending?.(tx);
                            }}
                            title={isPendingEditLimitReached ? getUnifiedLimitReachedMessage(isArabic) : undefined}
                            className={`w-full py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 border transition-all whitespace-nowrap ${
                              txInFlight || isPendingEditLimitReached
                                ? 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                                : 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30 cursor-pointer'
                            }`}
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                            <span>{isArabic ? 'تعديل' : 'Edit'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={txInFlight}
                          onClick={() => {
                            if (txInFlight) return;
                            if (onRequestCancelPendingTransaction) {
                              onRequestCancelPendingTransaction(tx);
                            } else {
                              setLocalCancelError(null);
                              setLocalCancelTx(tx);
                            }
                          }}
                          className="w-full py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'إلغاء الطلب' : 'Cancel Request'}</span>
                        </button>
                      </div>
                      {isPendingEditLimitReached && (
                        <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-bold flex items-center gap-1.5 leading-snug">
                          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0 text-rose-500" />
                          <span>{getUnifiedLimitReachedMessage(isArabic)}</span>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            );
          }

          // CASE 5: OUTGOING DEBT MODIFICATION REQUEST (Sent by You, Awaiting Counterparty)
          if (kind === 'OUTGOING_MODIFICATION') {
            const pm = tx.pendingAmountModification!;
            const rawTgt = (tx.targetUsername || '').replace(/^@+/, '');
            const rawSnd = (tx.senderUsername || '').replace(/^@+/, '');
            const counterName = (
              (rawTgt && !isMe(rawTgt) ? rawTgt : '') ||
              (rawSnd && !isMe(rawSnd) ? rawSnd : '') ||
              (tx.contactName || '').replace(/^@+/, '')
            );
            const isIncrease = pm.deltaAmount > 0;

            return (
              <div
                key={`outmod-${tx.id}`}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-blue-500/10 via-amber-500/5 to-transparent border-2 shadow-sm relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : 'border-blue-500/30'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Hourglass className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-hourglass-flip flex-shrink-0" />
                    <span className="text-xs font-bold text-amber-700 dark:text-amber-300">
                      {isArabic
                        ? (isIncrease ? '📈 طلب زيادة مبلغ الدين (أرسلته وبانتظار موافقته)' : '📉 طلب تخفيض مبلغ الدين (أرسلته وبانتظار موافقته)')
                        : (isIncrease ? '📈 Debt Increase Request (Sent, Awaiting Their Approval)' : '📉 Debt Reduction Request (Sent, Awaiting Their Approval)')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-800 dark:text-blue-200 border border-blue-500/30">
                      {isArabic ? 'قيد الانتظار' : 'Pending'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, counterName)}
                      <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{counterName}</bdi>
                    </div>
                    <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 flex items-center gap-1">
                      <span>{pm.previousAmount} {pm.currency} {isArabic ? '←' : '→'} {pm.newAmount} {pm.currency}</span>
                      <span className="text-[11px] opacity-80">({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})</span>
                    </div>
                  </div>

                  {pm.reason && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                      {translateServerMessage(pm.reason, lang)}
                    </div>
                  )}
                </div>

                {(() => {
                  const txInFlight = isTxInFlight(tx);
                  const inFlightAct = getTxInFlightAction(tx);
                  const isCancelModSpin = txInFlight && inFlightAct === 'CANCEL_MOD';
                  return (
                    <button
                      type="button"
                      disabled={txInFlight}
                      onClick={() => { if (!txInFlight) onRespondDebtModification?.(tx, 'CANCEL'); }}
                      className="w-full py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isCancelModSpin ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                          <span>{isArabic ? 'جاري السحب والإلغاء...' : 'Withdrawing...'}</span>
                        </>
                      ) : (
                        <>
                          <Undo2 className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'سحب وإلغاء طلب التعديل' : 'Withdraw & Cancel Modification Request'}</span>
                        </>
                      )}
                    </button>
                  );
                })()}
              </div>
            );
          }

          // CASE 6: OUTGOING DEBT EXTENSION REQUEST (Sent by You, Awaiting Creditor)
          if (kind === 'OUTGOING_EXTENSION') {
            const ext = tx.pendingExtension!;
            const rawExtTgt = (tx.targetUsername || '').replace(/^@+/, '');
            const rawExtSnd = (tx.senderUsername || '').replace(/^@+/, '');
            const counterName = (
              (rawExtTgt && !isMe(rawExtTgt) ? rawExtTgt : '') ||
              (rawExtSnd && !isMe(rawExtSnd) ? rawExtSnd : '') ||
              (tx.contactName || '').replace(/^@+/, '')
            );
            const newDueFormatted = ext.newDueDate
              ? new Date(ext.newDueDate).toLocaleDateString(isArabic ? 'ar-SA' : 'en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })
              : '';

            return (
              <div
                key={`outext-${tx.id}`}
                id={`pending-tx-${tx.id}`}
                data-canonical-id={tx.originalTxId || tx.id}
                className={`p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-violet-500/10 via-amber-500/5 to-transparent border-2 shadow-sm relative overflow-hidden transition-all duration-300 ${
                  isHighlighted
                    ? 'border-emerald-500 ring-2 ring-emerald-500/60 shadow-emerald-500/20 scale-[1.01]'
                    : 'border-violet-500/30'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Hourglass className="w-4 h-4 text-amber-500 dark:text-amber-400 animate-hourglass-flip flex-shrink-0" />
                    <span className="text-xs font-bold text-amber-700 dark:text-amber-300">
                      {isArabic
                        ? 'طلب تمديد مهلة الدين (بانتظار الموافقة)'
                        : 'Debt Extension Request (Awaiting Approval)'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span>{timeBadge}</span>
                    </span>
                    <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-violet-500/20 text-violet-800 dark:text-violet-200 border border-violet-500/30">
                      {isArabic ? 'قيد الانتظار' : 'Pending'}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-white/95 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
                      {renderPeerAvatar(tx, counterName)}
                      <bdi className="font-mono dir-ltr font-bold text-violet-600 dark:text-violet-400 break-all">@{counterName}</bdi>
                    </div>
                    <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-violet-50 text-violet-700 border border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-500/30">
                      <span>{newDueFormatted}</span>
                    </div>
                  </div>

                  {ext.reason && (
                    <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                      {ext.reason}
                    </div>
                  )}
                </div>

                {onCancelExtension && (() => {
                  const txInFlight = isTxInFlight(tx);
                  const inFlightAct = getTxInFlightAction(tx);
                  const isCancelExtSpin = txInFlight && inFlightAct === 'CANCEL_EXT';
                  return (
                    <button
                      type="button"
                      disabled={txInFlight}
                      onClick={() => { if (!txInFlight) onCancelExtension(tx.id); }}
                      className="mt-2.5 w-full py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isCancelExtSpin ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                          <span>{isArabic ? 'جاري السحب والإلغاء...' : 'Withdrawing...'}</span>
                        </>
                      ) : (
                        <>
                          <Undo2 className="w-3.5 h-3.5" />
                          <span>{isArabic ? 'سحب وإلغاء طلب التمديد' : 'Withdraw & Cancel Extension Request'}</span>
                        </>
                      )}
                    </button>
                  );
                })()}
              </div>
            );
          }

          return null;
        })}
      </div>

      {!onRequestCancelPendingTransaction && localCancelTx && (
        <CancelTransactionModal
          isOpen={Boolean(localCancelTx)}
          onClose={() => {
            if (isLocalCancelSubmitting) return;
            setLocalCancelTx(null);
            setLocalCancelError(null);
          }}
          transaction={localCancelTx}
          currencyCode={currencyCode}
          lang={lang}
          isSubmitting={isLocalCancelSubmitting}
          errorMessage={localCancelError}
          onConfirm={async (txToCancel) => {
            if (!onCancelPendingTransaction) {
              setLocalCancelTx(null);
              return;
            }
            setIsLocalCancelSubmitting(true);
            setLocalCancelError(null);
            try {
              const res = await onCancelPendingTransaction(txToCancel);
              if (res === false || (res && typeof res === 'object' && res.ok === false)) {
                setLocalCancelError(
                  (typeof res === 'object' && res.error) ||
                  (isArabic ? 'تعذر إلغاء المعاملة، حاول مجدداً' : 'Failed to cancel transaction. Please try again.')
                );
                return;
              }
              setLocalCancelTx(null);
            } catch (err: any) {
              setLocalCancelError(err?.message || (isArabic ? 'تعذر إلغاء المعاملة، حاول مجدداً' : 'Failed to cancel transaction. Please try again.'));
            } finally {
              setIsLocalCancelSubmitting(false);
            }
          }}
        />
      )}
    </section>
  );
};
