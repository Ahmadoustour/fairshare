import React from 'react';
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
} from 'lucide-react';
import { Transaction, CurrencyCode } from '../types';
import { formatTransactionInCurrency } from '../utils/currencyRates';
import { Language, translateCategory } from '../utils/translations';
import { AuthUser } from '../services/apiService';

interface PendingOnlineBannerProps {
  transactions: Transaction[];
  authUser: AuthUser | null;
  activeAccount?: any;
  currencyCode: CurrencyCode;
  lang: Language;
  onVerifyTransaction: (tx: Transaction, action: 'CONFIRM' | 'REJECT') => void;
  onRespondDebtModification?: (tx: Transaction, action: 'ACCEPT' | 'REJECT' | 'CANCEL') => void;
  onOpenNegotiateModal?: (tx: Transaction) => void;
  onStartEditPending?: (tx: Transaction) => void;
  onCancelPendingTransaction?: (tx: Transaction) => void;
}

export const PendingOnlineBanner: React.FC<PendingOnlineBannerProps> = ({
  transactions,
  authUser,
  activeAccount,
  currencyCode,
  lang,
  onVerifyTransaction,
  onRespondDebtModification,
  onOpenNegotiateModal,
  onStartEditPending,
  onCancelPendingTransaction,
}) => {
  const isArabic = lang === 'ar';
  const myUsername = (
    authUser?.username ||
    activeAccount?.username ||
    activeAccount?.name ||
    ''
  )
    .toLowerCase()
    .trim()
    .replace(/^@+/, '');

  // Track claimed canonical transaction keys across all groups so no transaction ever renders twice!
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
    | 'INCOMING_PENDING'
    | 'OUTGOING_PENDING'
    | 'OUTGOING_MODIFICATION';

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
    const cTime = tx.createdAt ? new Date(tx.createdAt).getTime() : 0;
    if (!isNaN(cTime) && cTime > 0) return cTime;
    const uTime = tx.updatedAt ? new Date(tx.updatedAt).getTime() : 0;
    if (!isNaN(uTime) && uTime > 0) return uTime;
    const dTime = tx.date ? new Date(tx.date).getTime() : 0;
    if (!isNaN(dTime) && dTime > 0) return dTime;
    return 0;
  };

  const allPendingItems: PendingItem[] = [];

  for (const tx of transactions) {
    if (!tx || tx.isArchived || tx.isDirectCashflow || tx.settled || tx.status === 'REJECTED') continue;
    if (isTxClaimed(tx)) continue;

    // 1. Debt amount modification / negotiation request
    if (tx.pendingAmountModification?.status === 'PENDING') {
      const reqBy = (tx.pendingAmountModification.requestedBy || '').toLowerCase().trim().replace(/^@+/, '');
      if (myUsername && reqBy) {
        claimTx(tx);
        const kind: PendingItemKind = reqBy === myUsername ? 'OUTGOING_MODIFICATION' : 'INCOMING_MODIFICATION';
        allPendingItems.push({
          kind,
          tx,
          timestamp: getItemTimestamp(tx, kind),
        });
        continue;
      }
    }

    // 2. Pending debt creation approval request
    if (tx.status === 'PENDING_APPROVAL' || tx.status === 'PENDING') {
      claimTx(tx);
      const targetClean = tx.targetUsername?.toLowerCase().trim().replace(/^@+/, '');
      const senderClean = tx.senderUsername?.toLowerCase().trim().replace(/^@+/, '');
      const isIncoming =
        (myUsername && targetClean && targetClean === myUsername) ||
        (myUsername && senderClean && senderClean !== myUsername) ||
        (!senderClean && tx.note && tx.note.includes('[من @'));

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
    <div className="flex flex-col gap-3.5 animate-in fade-in slide-in-from-top-1 duration-200">
      {allPendingItems.map(({ kind, tx }) => {
        // CASE 1: INCOMING DEBT MODIFICATION REQUEST
        if (kind === 'INCOMING_MODIFICATION') {
          const pm = tx.pendingAmountModification!;
          const requester = (pm.requestedBy || tx.contactName || '').replace(/^@+/, '');
          const isIncrease = pm.deltaAmount > 0;
          const rounds = Number(
            tx.negotiationCount ??
            (Array.isArray(tx.amountModificationHistory) ? tx.amountModificationHistory.length : 0)
          );
          const maxRounds = 3;
          const canNegotiate = rounds < maxRounds;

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
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-800 dark:text-blue-200 font-bold border border-blue-500/30 whitespace-nowrap">
                  {isArabic ? 'بانتظار موافقتك' : 'Action Required'}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-white/90 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'من المستخدم:' : 'From:'}</span>
                    <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{requester}</bdi>
                  </div>
                  <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 flex items-center gap-1">
                    <span>{pm.previousAmount} {pm.currency} ← {pm.newAmount} {pm.currency}</span>
                    <span className="text-[11px] opacity-80">({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})</span>
                  </div>
                </div>

                {pm.reason && (
                  <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                    {pm.reason}
                  </div>
                )}
              </div>

              {/* 3 Action Buttons: Approve on Right, Negotiate in Middle, Reject on Left */}
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => onRespondDebtModification?.(tx, 'ACCEPT')}
                  className="py-2 px-1.5 sm:px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-md shadow-emerald-600/20 transition-all cursor-pointer whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{isArabic ? 'موافقة واعتماد' : 'Approve'}</span>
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
                  className={`py-2 px-1.5 sm:px-3 rounded-xl font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border transition-all cursor-pointer whitespace-nowrap ${
                    canNegotiate
                      ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30'
                      : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                  }`}
                >
                  <Scale className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>
                    {canNegotiate
                      ? isArabic
                        ? `مفاوضة (${maxRounds - rounds} متبقية)`
                        : `Negotiate (${maxRounds - rounds} left)`
                      : isArabic
                      ? 'المفاوضة مكتملة'
                      : 'Max Negotiated'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onRespondDebtModification?.(tx, 'REJECT')}
                  className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap"
                >
                  <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{isArabic ? 'رفض' : 'Reject'}</span>
                </button>
              </div>
            </div>
          );
        }

        // CASE 2: INCOMING NEW DEBT TRANSACTION REQUEST
        if (kind === 'INCOMING_PENDING') {
          const sender = (tx.senderUsername || tx.contactName || (isArabic ? 'صديقك' : 'Friend')).replace(/^@+/, '');
          const isCredit = tx.signedAmount >= 0;
          const rounds = Number(
            tx.negotiationCount ??
            (Array.isArray(tx.amountModificationHistory) ? tx.amountModificationHistory.length : 0)
          );
          const maxRounds = 3;
          const canNegotiate = rounds < maxRounds;

          return (
            <div
              key={tx.id}
              id={`tx-${tx.id}`}
              className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-emerald-500/10 border-2 border-amber-500/40 shadow-lg dark:shadow-amber-950/20 relative overflow-hidden"
            >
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
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 font-bold border border-amber-500/30 whitespace-nowrap">
                  {isArabic ? 'بانتظار موافقتك' : 'Action Required'}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-white/90 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'من المستخدم:' : 'From:'}</span>
                    <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{sender}</bdi>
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

                {tx.note && (
                  <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                    {tx.note} • {translateCategory(tx.category, lang)}
                  </div>
                )}
              </div>

              {/* 3 Action Buttons: Accept on Right, Negotiate in Middle, Reject on Left */}
              <div className="grid grid-cols-3 gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => onVerifyTransaction(tx, 'CONFIRM')}
                  className="py-2 px-1.5 sm:px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 shadow-md shadow-emerald-600/20 transition-all cursor-pointer whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{isArabic ? 'قبول واعتماد' : 'Accept'}</span>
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
                  className={`py-2 px-1.5 sm:px-3 rounded-xl font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border transition-all cursor-pointer whitespace-nowrap ${
                    canNegotiate
                      ? 'bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 border-blue-200 dark:border-blue-500/30'
                      : 'bg-slate-100 text-slate-400 dark:bg-zinc-800 dark:text-zinc-500 border-slate-200 dark:border-zinc-700 cursor-not-allowed opacity-60'
                  }`}
                >
                  <Scale className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>
                    {canNegotiate
                      ? isArabic
                        ? `مفاوضة (${maxRounds - rounds} متبقية)`
                        : `Negotiate (${maxRounds - rounds} left)`
                      : isArabic
                      ? 'المفاوضة مكتملة'
                      : 'Max Negotiated'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => onVerifyTransaction(tx, 'REJECT')}
                  className="py-2 px-1.5 sm:px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-[11px] sm:text-xs flex items-center justify-center gap-1 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap"
                >
                  <XCircle className="w-3.5 h-3.5 flex-shrink-0" />
                  <span>{isArabic ? 'رفض' : 'Reject'}</span>
                </button>
              </div>
            </div>
          );
        }

        // CASE 3: OUTGOING PENDING TRANSACTION (Sent by You, Awaiting Counterparty)
        if (kind === 'OUTGOING_PENDING') {
          const counterName = (tx.targetUsername || tx.contactName || '').replace(/^@+/, '');
          const isCredit = tx.signedAmount >= 0;

          return (
            <div
              key={`outgoing-${tx.id}`}
              id={`tx-${tx.id}`}
              className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-amber-500/15 via-amber-500/10 to-amber-500/5 border-2 border-amber-500/30 shadow-md relative overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 animate-pulse flex-shrink-0" />
                  <span className="text-xs font-bold text-amber-800 dark:text-amber-200">
                    {isArabic
                      ? '⏳ معاملة أرسلتها (بانتظار موافقة الطرف الآخر)'
                      : '⏳ Outgoing Request (Awaiting Approval)'}
                  </span>
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-800 dark:text-amber-200 border border-amber-500/30 whitespace-nowrap">
                  {isArabic ? 'قيد الانتظار' : 'Pending'}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-white/90 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'أرسلت المعاملة إلى:' : 'Sent to:'}</span>
                    <bdi className="font-mono dir-ltr font-bold text-amber-700 dark:text-amber-300 break-all">@{counterName}</bdi>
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

                {tx.note && (
                  <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                    {tx.note} • {translateCategory(tx.category, lang)}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onStartEditPending?.(tx)}
                  className="flex-1 py-2 px-3 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-500/10 dark:hover:bg-blue-500/20 dark:text-blue-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-blue-200 dark:border-blue-500/30 transition-all cursor-pointer whitespace-nowrap"
                >
                  <Edit2 className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'تعديل المعاملة' : 'Edit'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCancelPendingTransaction?.(tx)}
                  className="py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer whitespace-nowrap"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{isArabic ? 'إلغاء وسحب الطلب' : 'Cancel Request'}</span>
                </button>
              </div>
            </div>
          );
        }

        // CASE 4: OUTGOING DEBT MODIFICATION REQUEST (Sent by You, Awaiting Counterparty)
        if (kind === 'OUTGOING_MODIFICATION') {
          const pm = tx.pendingAmountModification!;
          const counterName = (tx.targetUsername || tx.contactName || '').replace(/^@+/, '');
          const isIncrease = pm.deltaAmount > 0;

          return (
            <div
              key={`outmod-${tx.id}`}
              id={`tx-${tx.id}`}
              className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-blue-500/10 via-amber-500/5 to-transparent border-2 border-blue-500/30 shadow-md relative overflow-hidden"
            >
              <div className="flex items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400 animate-pulse flex-shrink-0" />
                  <span className="text-xs font-bold text-blue-800 dark:text-blue-200">
                    {isArabic
                      ? (isIncrease ? '📈 طلب زيادة مبلغ الدين (أرسلته وبانتظار موافقته)' : '📉 طلب تخفيض مبلغ الدين (أرسلته وبانتظار موافقته)')
                      : 'Modification Proposal Sent'}
                  </span>
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded-full bg-blue-500/20 text-blue-800 dark:text-blue-200 border border-blue-500/30">
                  {isArabic ? 'قيد الانتظار' : 'Pending'}
                </span>
              </div>

              <div className="p-3 rounded-xl bg-white/90 dark:bg-[#121622]/95 border border-slate-200/80 dark:border-slate-800 flex flex-col gap-2.5 mb-3">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-white">
                    <span className="text-slate-500 dark:text-slate-400">{isArabic ? 'المرسل إليه:' : 'Sent to:'}</span>
                    <bdi className="font-mono dir-ltr font-bold text-blue-600 dark:text-blue-400 break-all">@{counterName}</bdi>
                  </div>
                  <div className="px-2.5 py-1 rounded-lg font-mono text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/30 flex items-center gap-1">
                    <span>{pm.previousAmount} {pm.currency} ← {pm.newAmount} {pm.currency}</span>
                    <span className="text-[11px] opacity-80">({isIncrease ? `+${pm.deltaAmount}` : `${pm.deltaAmount}`} {pm.currency})</span>
                  </div>
                </div>

                {pm.reason && (
                  <div className="text-xs text-slate-700 dark:text-slate-300 font-medium break-words whitespace-normal leading-relaxed bg-slate-50/70 dark:bg-zinc-900/70 p-2.5 rounded-lg border border-slate-200/70 dark:border-zinc-800/70">
                    {pm.reason}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => onRespondDebtModification?.(tx, 'CANCEL')}
                className="w-full py-2 px-3 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 dark:bg-rose-500/10 dark:hover:bg-rose-500/20 dark:text-rose-300 font-bold text-xs flex items-center justify-center gap-1.5 border border-rose-200 dark:border-rose-500/30 transition-all cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
                <span>{isArabic ? 'سحب وإلغاء طلب التعديل' : 'Cancel Proposal'}</span>
              </button>
            </div>
          );
        }

        return null;
      })}
    </div>
  );
};
