import React from 'react';
import {
  BellRing,
  Clock,
  CheckCircle2,
  XCircle,
  ArrowDownLeft,
  ArrowUpRight,
  ShieldAlert,
  Send,
  Scale,
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency } from '../utils/currencyRates';
import { Language, translateCategory } from '../utils/translations';
import { AuthUser } from '../services/apiService';

interface PendingOnlineBannerProps {
  transactions: Transaction[];
  authUser: AuthUser | null;
  currencyCode: CurrencyCode;
  lang: Language;
  onVerifyTransaction: (tx: Transaction, action: 'CONFIRM' | 'REJECT') => void;
  onRespondDebtModification?: (tx: Transaction, action: 'ACCEPT' | 'REJECT' | 'CANCEL') => void;
  onOpenNegotiateModal?: (tx: Transaction) => void;
}

export const PendingOnlineBanner: React.FC<PendingOnlineBannerProps> = ({
  transactions,
  authUser,
  currencyCode,
  lang,
  onVerifyTransaction,
  onRespondDebtModification,
  onOpenNegotiateModal,
}) => {
  const isArabic = lang === 'ar';
  const myUsername = authUser?.username?.toLowerCase().trim().replace(/^@+/, '');

  // Filter incoming pending debt amount modifications (waiting for current user's approval)
  const seenModKeys = new Set<string>();
  const incomingModifications = transactions.filter((tx) => {
    if (!tx || tx.isArchived || tx.mode !== 'ONLINE' || tx.settled || tx.isDirectCashflow) return false;
    if (tx.status === 'REJECTED') return false;
    if (tx.pendingAmountModification?.status !== 'PENDING') return false;
    const reqBy = (tx.pendingAmountModification.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
    if (!myUsername || !reqBy || reqBy === myUsername) return false;
    const canonicalKey = tx.originalTxId || tx.id;
    if (seenModKeys.has(canonicalKey)) return false;
    seenModKeys.add(canonicalKey);
    return true;
  });

  // Filter incoming pending transactions (waiting for current user's approval) and deduplicate by canonical key
  const seenIncomingKeys = new Set<string>();
  const incomingPending = transactions.filter((tx) => {
    if (!tx || tx.isArchived || tx.isDirectCashflow) return false;
    if (tx.mode !== 'ONLINE' || tx.status !== 'PENDING_APPROVAL') return false;
    // If an active negotiation/modification is pending on this transaction, it is handled by incomingModifications or outgoingPending
    if (tx.pendingAmountModification?.status === 'PENDING') return false;
    const targetClean = tx.targetUsername?.toLowerCase().trim().replace(/^@+/, '');
    const senderClean = tx.senderUsername?.toLowerCase().trim().replace(/^@+/, '');
    const isIncoming =
      (myUsername && targetClean && targetClean === myUsername) ||
      (myUsername && senderClean && senderClean !== myUsername) ||
      (!senderClean && tx.note && tx.note.includes('[من @'));
    if (!isIncoming) return false;
    const canonicalKey = tx.originalTxId || tx.id;
    if (seenIncomingKeys.has(canonicalKey) || seenModKeys.has(canonicalKey)) return false;
    seenIncomingKeys.add(canonicalKey);
    return true;
  });

  // Filter outgoing pending transactions or negotiations (initiated by current user, waiting for other party)
  const seenOutgoingKeys = new Set<string>();
  const outgoingPending = transactions.filter((tx) => {
    if (!tx || tx.isArchived || tx.isDirectCashflow || tx.settled || tx.status === 'REJECTED') return false;
    if (tx.mode !== 'ONLINE') return false;
    const canonicalKey = tx.originalTxId || tx.id;
    if (seenOutgoingKeys.has(canonicalKey)) return false;

    if (tx.pendingAmountModification?.status === 'PENDING') {
      const reqBy = (tx.pendingAmountModification.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
      if (myUsername && reqBy && reqBy === myUsername) {
        seenOutgoingKeys.add(canonicalKey);
        return true;
      }
      return false;
    }

    if (tx.status !== 'PENDING_APPROVAL') return false;
    const senderClean = tx.senderUsername?.toLowerCase().trim().replace(/^@+/, '');
    const targetClean = tx.targetUsername?.toLowerCase().trim().replace(/^@+/, '');
    if (myUsername && senderClean && senderClean === myUsername) {
      seenOutgoingKeys.add(canonicalKey);
      return true;
    }
    if (myUsername && !senderClean && targetClean && targetClean !== myUsername) {
      seenOutgoingKeys.add(canonicalKey);
      return true;
    }
    return false;
  });

  if (incomingPending.length === 0 && incomingModifications.length === 0 && outgoingPending.length === 0) {
    return null;
  }

  return (
    <div className="space-y-2.5 animate-in fade-in slide-in-from-top-1 duration-200">
      {/* 1. INCOMING REQUESTS (High Priority Alert directly on the website) */}
      {incomingPending.map((tx) => {
        const sender = (tx.senderUsername || tx.contactName || (isArabic ? 'صديقك' : 'Friend')).replace(/^@+/, '');
        const isCredit = tx.signedAmount >= 0;

        return (
          <div
            key={tx.id}
            id={`tx-${tx.id}`}
            className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-emerald-500/10 border-2 border-amber-500/40 shadow-lg dark:shadow-amber-950/20 relative overflow-hidden"
          >
            {/* Top alert bar */}
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-amber-500" />
                </span>
                <span className="text-xs font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                  <BellRing className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  {isArabic
                    ? 'طلب اعتماد معاملة مالية واردة (أونلاين)'
                    : 'Incoming Transaction Request (Online)'}
                </span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold border border-amber-500/30">
                {isArabic ? 'بانتظار موافقتك' : 'Action Required'}
              </span>
            </div>

            {/* Transaction details card */}
            <div className="p-2.5 rounded-xl bg-white/80 dark:bg-[#121622]/90 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 mb-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {isArabic ? `من المستخدم: @${sender}` : `From: @${sender}`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {tx.note || (isArabic ? 'معاملة مالية جديدة' : 'New transaction')} • {translateCategory(tx.category, lang)}
                </p>
              </div>

              <div
                className={`px-2.5 py-1 rounded-lg font-mono text-xs font-bold flex items-center gap-1 border flex-shrink-0 ${
                  isCredit
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                    : 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                }`}
              >
                {isCredit ? (
                  <ArrowDownLeft className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
                ) : (
                  <ArrowUpRight className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400 stroke-[2.2]" />
                )}
                <span>
                  {isCredit ? '+' : '-'}
                  {formatTransactionInCurrency(tx, currencyCode, isArabic)}
                </span>
              </div>
            </div>

            {/* 3 Action Buttons: Accept, Negotiate (Max 3 rounds), Reject */}
            {(() => {
              const rounds = Number(
                tx.negotiationCount ??
                (Array.isArray(tx.amountModificationHistory) ? tx.amountModificationHistory.length : 0)
              );
              const maxRounds = 3;
              const canNegotiate = rounds < maxRounds;

              return (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => onVerifyTransaction(tx, 'CONFIRM')}
                    className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{isArabic ? 'قبول واعتماد' : 'Accept & Verify'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenNegotiateModal?.(tx)}
                    disabled={!canNegotiate}
                    title={
                      canNegotiate
                        ? (isArabic ? `اقتراح تعديل المبلغ (الجولة ${rounds + 1} من ${maxRounds})` : 'Negotiate amount')
                        : (isArabic ? 'تم استنفاد جولات التفاوض (3/3)' : 'Negotiation limit reached')
                    }
                    className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 border transition-all cursor-pointer ${
                      canNegotiate
                        ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30'
                        : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                    }`}
                  >
                    <Scale className="w-4 h-4" />
                    <span>
                      {canNegotiate
                        ? isArabic
                          ? `مفاوضة (${maxRounds - rounds} متبقية)`
                          : `Negotiate (${maxRounds - rounds} left)`
                        : isArabic
                        ? 'المفاوضة مكتملة (3/3)'
                        : 'Max Negotiated (3/3)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onVerifyTransaction(tx, 'REJECT')}
                    className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer"
                  >
                    <XCircle className="w-4 h-4" />
                    <span>{isArabic ? 'رفض' : 'Reject'}</span>
                  </button>
                </div>
              );
            })()}
          </div>
        );
      })}

      {/* 1B. INCOMING DEBT AMOUNT MODIFICATION REQUESTS */}
      {incomingModifications.map((tx) => {
        const pm = tx.pendingAmountModification!;
        const requester = (pm.requestedBy || tx.contactName || '').replace(/^@+/, '');
        const isIncrease = pm.deltaAmount > 0;

        return (
          <div
            key={`mod-${tx.id}`}
            id={`tx-${tx.id}`}
            className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-blue-500/15 via-blue-500/10 to-emerald-500/10 border-2 border-blue-500/40 shadow-lg relative overflow-hidden"
          >
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2">
                <span className="relative flex h-3 w-3">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-3 w-3 bg-blue-500" />
                </span>
                <span className="text-xs font-bold text-blue-700 dark:text-blue-300 flex items-center gap-1.5">
                  <BellRing className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  {isArabic
                    ? (isIncrease ? '📈 طلب زيادة مبلغ الدين' : '📉 طلب تخفيض مبلغ الدين')
                    : (isIncrease ? '📈 Debt Increase Request' : '📉 Debt Reduction Request')}
                </span>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-800 dark:text-blue-200 font-bold border border-blue-500/30">
                {isArabic ? 'بانتظار موافقتك' : 'Action Required'}
              </span>
            </div>

            <div className="p-2.5 rounded-xl bg-white/80 dark:bg-[#121622]/90 border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3 mb-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                  {isArabic ? `من المستخدم: @${requester}` : `From: @${requester}`}
                </p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                  {pm.reason || (isArabic
                    ? (isIncrease ? 'طلب زيادة المبلغ القائم' : 'طلب تخفيض المبلغ القائم')
                    : (isIncrease ? 'Debt increase request' : 'Debt reduction request'))}
                </p>
              </div>
              <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 flex-shrink-0">
                {pm.previousAmount} ← {pm.newAmount} {pm.currency} ({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onRespondDebtModification?.(tx, 'ACCEPT')}
                className="flex-1 py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-md shadow-emerald-600/20 transition-all cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isArabic ? 'موافقة واعتماد التعديل' : 'Approve Change'}</span>
              </button>
              <button
                type="button"
                onClick={() => onRespondDebtModification?.(tx, 'REJECT')}
                className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer"
              >
                <XCircle className="w-4 h-4" />
                <span>{isArabic ? 'رفض' : 'Reject'}</span>
              </button>
            </div>
          </div>
        );
      })}

      {/* 2. OUTGOING REQUESTS (Discreet pending notification for the initiator) */}
      {outgoingPending.length > 0 && incomingPending.length === 0 && incomingModifications.length === 0 && (
        <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 animate-pulse flex-shrink-0" />
            <div className="min-w-0 flex-1 text-xs">
              <p className="font-semibold text-amber-800 dark:text-amber-200 truncate">
                {isArabic
                  ? `لديك ${outgoingPending.length} معاملة أرسلتها وبانتظار تأكيد الطرف الآخر`
                  : `You have ${outgoingPending.length} pending transaction(s) awaiting approval`}
              </p>
              <p className="text-[11px] text-amber-700/80 dark:text-amber-300/80 truncate">
                {isArabic
                  ? 'ستتحول المعاملة إلى "موثقة رسمياً" فور قبول الطرف الآخر'
                  : 'Status will become "Verified" once accepted'}
              </p>
            </div>
          </div>
          <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-md bg-amber-500/20 text-amber-800 dark:text-amber-200 flex-shrink-0">
            {isArabic ? 'قيد الانتظار' : 'Pending'}
          </span>
        </div>
      )}
    </div>
  );
};
