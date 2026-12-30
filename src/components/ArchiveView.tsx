import React, { useState, useMemo, useDeferredValue, useEffect } from 'react';
import {
  Archive,
  RotateCcw,
  Search,
  Clock,
  ChevronDown,
  ChevronUp,
  Users,
  User,
  X,
  FileText,
  Tag,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  History,
  Loader2,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency, convertForTransaction } from '../utils/currencyRates';
import { formatLocalDate, formatLocalDateTime } from '../utils/dateUtils';
import { Language, translateCategory, translateServerMessage } from '../utils/translations';
import { matchesContact, matchesTransaction } from '../utils/searchUtils';
import {
  isTransactionOnline,
  isFriendContact,
  isLocalContact,
  isTransactionAssociatedWithContact,
  cleanUsername,
  getTransactionCounterpartyDisplayName,
  hasTransactionDueDate,
  getTransactionCashflowKind,
  isTransactionSettled,
  getRecordedTransactionNoteText,
  getTransactionCancelOrRejectDisplay,
} from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveContactAvatar } from '../utils/avatarColors';
import { storageService } from '../services/storageService';
import { apiService } from '../services/apiService';
import { ArchiveViewSkeleton } from './Skeletons';

interface ArchiveViewProps {
  archivedContacts: Contact[];
  activeFriends?: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onRestoreContact: (contactId: string) => void | boolean | { ok: boolean; error?: string } | Promise<void | boolean | { ok: boolean; error?: string }>;
  onRestoreFormerFriend?: (formerPeerUserId: string, peerUsername?: string) => void | boolean | { ok: boolean; error?: string } | Promise<void | boolean | { ok: boolean; error?: string }>;
  currentUsername?: string;
  currentUserId?: string;
  currentAccountId?: string;
  initialExpandedGroupKey?: string | null;
  initialExpandedTxId?: string | null;
  isLoading?: boolean;
}

interface DeletedPeerArchiveGroup {
  groupKey: string;
  deletedPeerUserId?: string;
  peerUsername: string;
  txs: Transaction[];
}

interface FormerFriendArchiveGroup {
  groupKey: string;
  peerUserId?: string;
  peerKey: string;
  peerHandle: string;
  txs: Transaction[];
}

export const ArchiveView: React.FC<ArchiveViewProps> = ({
  archivedContacts,
  activeFriends = [],
  transactions,
  currencyCode,
  lang,
  onRestoreContact,
  onRestoreFormerFriend,
  currentUsername,
  currentUserId,
  currentAccountId,
  initialExpandedGroupKey = null,
  initialExpandedTxId = null,
  isLoading = false,
}) => {
  const myUidClean = String(currentUserId || '').trim().toLowerCase();
  const isArabic = lang === 'ar';

  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [serverArchivedContacts, setServerArchivedContacts] = useState<Contact[]>([]);
  const [serverArchivedTxs, setServerArchivedTxs] = useState<Transaction[]>([]);
  const [isSearchingArchiveServer, setIsSearchingArchiveServer] = useState(false);
  const [expandedContactId, setExpandedContactId] = useState<string | null>(initialExpandedGroupKey);
  const [expandedTxId, setExpandedTxId] = useState<string | null>(initialExpandedTxId);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);
  const [viewCategory, setViewCategory] = useState<'FRIENDS' | 'CONTACTS'>(() => {
    try {
      const saved = localStorage.getItem('fairshare_archive_view_tab_v1');
      if (saved === 'FRIENDS' || saved === 'CONTACTS') return saved;
    } catch {}
    return 'FRIENDS';
  });

  const ARCHIVE_PAGE_SIZE = 25;
  const EXPANDED_TX_PAGE_SIZE = 20;
  const [visibleContactsCount, setVisibleContactsCount] = useState(ARCHIVE_PAGE_SIZE);
  const [visibleDeletedCount, setVisibleDeletedCount] = useState(ARCHIVE_PAGE_SIZE);
  const [visibleFormerCount, setVisibleFormerCount] = useState(ARCHIVE_PAGE_SIZE);
  const [visibleExpandedTxsByCard, setVisibleExpandedTxsByCard] = useState<Record<string, number>>({});

  const getCardTxLimit = (cardId: string) => visibleExpandedTxsByCard[cardId] ?? EXPANDED_TX_PAGE_SIZE;
  const showMoreCardTxs = (cardId: string) => {
    setVisibleExpandedTxsByCard((prev) => ({
      ...prev,
      [cardId]: (prev[cardId] ?? EXPANDED_TX_PAGE_SIZE) + EXPANDED_TX_PAGE_SIZE,
    }));
  };

  const handleSelectCategory = (cat: 'FRIENDS' | 'CONTACTS') => {
    setViewCategory(cat);
    setVisibleContactsCount(ARCHIVE_PAGE_SIZE);
    setVisibleDeletedCount(ARCHIVE_PAGE_SIZE);
    setVisibleFormerCount(ARCHIVE_PAGE_SIZE);
    try {
      localStorage.setItem('fairshare_archive_view_tab_v1', cat);
    } catch {}
  };

  const activeFriendUserIdsMap = useMemo(() => {
    const map = new Map<string, Contact>();
    for (const f of activeFriends || []) {
      if (!f || f.isArchived || !isFriendContact(f)) continue;
      const uid = String(f.userId || '').trim().toLowerCase();
      if (uid) map.set(uid, f);
    }
    return map;
  }, [activeFriends]);

  useEffect(() => {
    setServerArchivedContacts([]);
    setServerArchivedTxs([]);
    setIsSearchingArchiveServer(false);
  }, [currentAccountId, currentUserId]);

  useEffect(() => {
    const q = deferredSearchQuery.trim();
    if (!currentUserId || q.length < 1) {
      setServerArchivedContacts([]);
      setServerArchivedTxs([]);
      setIsSearchingArchiveServer(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearchingArchiveServer(true);
      try {
        const [cRes, tRes] = await Promise.all([
          apiService.searchContacts({
            userId: currentUserId,
            accountId: currentAccountId,
            q,
            limit: 30,
            isArchived: true,
            isFriend: viewCategory === 'FRIENDS',
            signal: controller.signal,
          }),
          apiService.searchTransactions({
            userId: currentUserId,
            accountId: currentAccountId,
            q,
            limit: 40,
            isArchived: true,
            signal: controller.signal,
          }),
        ]);
        if (!controller.signal.aborted) {
          setServerArchivedContacts(cRes.success && Array.isArray(cRes.items) ? (cRes.items as Contact[]) : []);
          setServerArchivedTxs(tRes.success && Array.isArray(tRes.items) ? (tRes.items as Transaction[]) : []);
        }
      } catch {
        if (!controller.signal.aborted) {
          setServerArchivedContacts([]);
          setServerArchivedTxs([]);
        }
      } finally {
        if (!controller.signal.aborted) setIsSearchingArchiveServer(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [deferredSearchQuery, currentUserId, currentAccountId, viewCategory]);

  const effectiveArchivedContacts = useMemo(() => {
    if (!deferredSearchQuery.trim() || serverArchivedContacts.length === 0) return archivedContacts;
    const seen = new Set((archivedContacts || []).map((c) => c.id));
    const extras = serverArchivedContacts.filter((c) => c && c.id && c.isArchived && !seen.has(c.id));
    return extras.length > 0 ? [...(archivedContacts || []), ...extras] : archivedContacts;
  }, [archivedContacts, serverArchivedContacts, deferredSearchQuery]);

  const effectiveTransactions = useMemo(() => {
    const base = transactions || [];
    let merged = base;
    if (deferredSearchQuery.trim() && serverArchivedTxs.length > 0) {
      const seen = new Set(base.map((t) => t.id));
      const extras = serverArchivedTxs.filter((t) => t && t.id && !seen.has(t.id));
      if (extras.length > 0) merged = [...base, ...extras];
    }
    return merged
      .filter(isTransactionOnline)
      .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime());
  }, [transactions, serverArchivedTxs, deferredSearchQuery]);

  // Group deleted-account transactions strictly per deletedPeerUserId (so distinct deleted users stay separated)
  const deletedPeerGroups = useMemo<DeletedPeerArchiveGroup[]>(() => {
    const groups = new Map<string, DeletedPeerArchiveGroup>();
    for (const tx of effectiveTransactions) {
      if (!tx.isDeletedPeerSnapshot) continue;
      if (!tx.isArchived && archivedContacts.some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername, currentUserId))) {
        continue;
      }
      const deletedUid = String(tx.deletedPeerUserId || '').trim().toLowerCase();
      const rawContactClean = cleanUsername(tx.contactName);
      const isGenericLabel = ['حساب محذوف', 'الحساب محذوف', 'deleted account', ''].includes(rawContactClean);
      const peerUsername = cleanUsername(tx.deletedPeerUsername || (!isGenericLabel ? rawContactClean : ''));
      const groupKey = deletedUid || (peerUsername ? `user:${peerUsername}` : 'deleted_unknown');
      const existing = groups.get(groupKey);
      if (existing) {
        existing.txs.push(tx);
        if (!existing.peerUsername && peerUsername) existing.peerUsername = peerUsername;
      } else {
        groups.set(groupKey, {
          groupKey,
          deletedPeerUserId: deletedUid || undefined,
          peerUsername,
          txs: [tx],
        });
      }
    }
    return Array.from(groups.values());
  }, [archivedContacts, effectiveTransactions, currentUsername, currentUserId]);

  const filteredDeletedPeerGroups = useMemo(() => {
    if (viewCategory !== 'FRIENDS') return [];
    const q = deferredSearchQuery.trim();
    if (!q) return deletedPeerGroups;
    const qLow = q.toLowerCase();
    return deletedPeerGroups.filter(
      (g) =>
        'حساب محذوف'.includes(qLow) ||
        'الحساب محذوف'.includes(qLow) ||
        'deleted account'.includes(qLow) ||
        (g.peerUsername && (g.peerUsername.includes(qLow.replace(/^@+/, '')) || `@${g.peerUsername}`.includes(qLow))) ||
        g.txs.some((tx) => matchesTransaction(tx, q, lang))
    );
  }, [viewCategory, deletedPeerGroups, deferredSearchQuery, lang]);

  const { dedupedArchivedContacts, mergedContactIdsByPrimaryId } = useMemo(() => {
    const seenFriendUids = new Map<string, Contact>();
    const idsMap = new Map<string, Set<string>>();
    const result: Contact[] = [];
    for (const c of effectiveArchivedContacts || []) {
      if (!c) continue;
      if (isFriendContact(c)) {
        const uid = String(c.userId || '').trim().toLowerCase();
        if (uid) {
          const existing = seenFriendUids.get(uid);
          if (existing) {
            const set = idsMap.get(existing.id) || new Set<string>([existing.id]);
            if (c.id) set.add(c.id);
            idsMap.set(existing.id, set);
            continue;
          }
          seenFriendUids.set(uid, c);
        }
      }
      if (c.id) idsMap.set(c.id, new Set<string>([c.id]));
      result.push(c);
    }
    return { dedupedArchivedContacts: result, mergedContactIdsByPrimaryId: idsMap };
  }, [effectiveArchivedContacts]);

  const archivedFriendUserIdsMap = useMemo(() => {
    const map = new Map<string, Contact>();
    for (const c of dedupedArchivedContacts) {
      if (!c || !isFriendContact(c)) continue;
      const uid = String(c.userId || '').trim().toLowerCase();
      if (uid) map.set(uid, c);
    }
    return map;
  }, [dedupedArchivedContacts]);

  // Group former-friend transactions strictly by formerFriendPeerUserId (falling back to handle only if legacy without ID),
  // excluding groups that already match an archived friend card with the exact same userId (so they display merged inside one card)
  const orphanArchivedFormerFriendGroups = useMemo<FormerFriendArchiveGroup[]>(() => {
    const groups = new Map<string, FormerFriendArchiveGroup>();
    for (const tx of effectiveTransactions) {
      if (!tx.isArchived || !tx.isFormerFriendTx || tx.isDeletedPeerSnapshot) continue;
      let peerUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
      if (!peerUid) {
        const sUid = String(tx.senderUserId || '').trim().toLowerCase();
        const tUid = String(tx.targetUserId || '').trim().toLowerCase();
        if (sUid && archivedFriendUserIdsMap.has(sUid)) peerUid = sUid;
        else if (tUid && archivedFriendUserIdsMap.has(tUid)) peerUid = tUid;
      }
      if (peerUid && archivedFriendUserIdsMap.has(peerUid)) continue;
      const peerKey = cleanUsername(tx.formerFriendUsername || tx.targetUsername || tx.senderUsername || tx.contactName) || 'former_friend';
      const groupKey = peerUid || `handle:${peerKey}`;
      const existing = groups.get(groupKey);
      if (existing) {
        existing.txs.push(tx);
      } else {
        groups.set(groupKey, {
          groupKey,
          peerUserId: peerUid || undefined,
          peerKey,
          peerHandle: peerKey === 'former_friend' ? (isArabic ? 'صديق سابق' : 'Former Friend') : `@${peerKey}`,
          txs: [tx],
        });
      }
    }
    return Array.from(groups.values());
  }, [effectiveTransactions, isArabic, archivedFriendUserIdsMap]);

  const filteredOrphanFormerGroups = useMemo(() => {
    if (viewCategory !== 'FRIENDS') return [];
    const q = deferredSearchQuery.trim();
    if (!q) return orphanArchivedFormerFriendGroups;
    const qLow = q.toLowerCase();
    return orphanArchivedFormerFriendGroups.filter(
      (g) =>
        g.peerHandle.toLowerCase().includes(qLow) ||
        g.peerKey.toLowerCase().includes(qLow) ||
        'صديق سابق'.includes(qLow) ||
        'former friend'.includes(qLow) ||
        g.txs.some((tx) => matchesTransaction(tx, q, lang))
    );
  }, [viewCategory, orphanArchivedFormerFriendGroups, deferredSearchQuery, lang]);

  const friendsCount = useMemo(() => {
    return (
      dedupedArchivedContacts.filter(isFriendContact).length +
      deletedPeerGroups.length +
      orphanArchivedFormerFriendGroups.length
    );
  }, [dedupedArchivedContacts, deletedPeerGroups.length, orphanArchivedFormerFriendGroups.length]);

  const localContactsCount = useMemo(() => {
    return dedupedArchivedContacts.filter(isLocalContact).length;
  }, [dedupedArchivedContacts]);

  const filteredContacts = useMemo(() => {
    const categoryList = dedupedArchivedContacts.filter((c) =>
      viewCategory === 'FRIENDS' ? isFriendContact(c) : isLocalContact(c)
    );
    if (!deferredSearchQuery.trim()) return categoryList;
    return categoryList.filter((c) => matchesContact(c, deferredSearchQuery));
  }, [dedupedArchivedContacts, viewCategory, deferredSearchQuery]);

  useEffect(() => {
    if (!expandedContactId) return;
    const idx = filteredContacts.findIndex((c) => c.id === expandedContactId);
    if (idx >= visibleContactsCount) {
      setVisibleContactsCount(idx + ARCHIVE_PAGE_SIZE);
    }
  }, [expandedContactId, filteredContacts, visibleContactsCount]);

  const totalArchivedPersonsCount = useMemo(() => {
    return (
      dedupedArchivedContacts.length +
      deletedPeerGroups.length +
      orphanArchivedFormerFriendGroups.length
    );
  }, [dedupedArchivedContacts.length, deletedPeerGroups.length, orphanArchivedFormerFriendGroups.length]);

  const totalArchivedTxsCount = useMemo(() => {
    return effectiveTransactions.filter(
      (tx) =>
        Boolean(tx.isArchived) ||
        Boolean(tx.isDeletedPeerSnapshot) ||
        dedupedArchivedContacts.some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername, currentUserId))
    ).length;
  }, [dedupedArchivedContacts, effectiveTransactions, currentUsername, currentUserId]);

  const renderArchiveTransactionRow = (tx: Transaction) => {
    const isCredit = tx.signedAmount >= 0;
    const isDirectCashflow = Boolean(tx.isDirectCashflow);
    const isDirectDebt = Boolean(tx.isDirectDebt);
    const isRequestCashflow = Boolean(tx.isRequestCashflow);
    const hasPeerUser = Boolean(
      (tx.targetUsername && tx.targetUsername.trim().length > 0) ||
        (tx.senderUsername && tx.senderUsername.trim().length > 0)
    );
    const isFriend =
      !isDirectCashflow &&
      !isDirectDebt &&
      (hasPeerUser || isRequestCashflow || tx.isFormerFriendTx || tx.isDeletedPeerSnapshot || (tx.contactName && tx.contactName.startsWith('@')));

    const cfKind = getTransactionCashflowKind(tx);
    const isIncome = cfKind === 'INCOME';
    const isExpense = cfKind === 'EXPENSE';
    const hasTerm = hasTransactionDueDate(tx);

    let badgeText = '';
    let badgeColor = '';

    if (isExpense) {
      badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
      if (isFriend) {
        badgeText = isArabic
          ? hasTerm
            ? 'طلب سداد المصروف بأجل ⏳'
            : 'طلب سداد المصروف من دون أجل'
          : hasTerm
          ? 'Expense Payment Request (Dated) ⏳'
          : 'Expense Payment Request (Undated)';
      } else {
        badgeText = isArabic
          ? hasTerm
            ? 'مصروف مباشر بأجل ⏳'
            : 'مصروف مباشر من دون أجل'
          : hasTerm
          ? 'Direct Expense (Dated) ⏳'
          : 'Direct Expense (Undated)';
      }
    } else if (isIncome) {
      badgeColor = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      if (isFriend) {
        badgeText = isArabic
          ? hasTerm
            ? 'طلب استلام عائد بأجل ⏳'
            : 'طلب استلام عائد من دون أجل'
          : hasTerm
          ? 'Income Receipt Request (Dated) ⏳'
          : 'Income Receipt Request (Undated)';
      } else {
        badgeText = isArabic
          ? hasTerm
            ? 'عائد مباشر بأجل ⏳'
            : 'عائد مباشر من دون أجل'
          : hasTerm
          ? 'Direct Income (Dated) ⏳'
          : 'Direct Income (Undated)';
      }
    } else if (!isCredit) {
      badgeColor = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
      if (isFriend) {
        badgeText = isArabic
          ? hasTerm
            ? 'طلب دين لك بأجل ⏳'
            : 'طلب دين لك من دون أجل'
          : hasTerm
          ? 'Debt Request Owed to You (Dated) ⏳'
          : 'Debt Request Owed to You (Undated)';
      } else {
        badgeText = isArabic
          ? hasTerm
            ? 'دين مباشر لك بأجل ⏳'
            : 'دين مباشر لك من دون أجل'
          : hasTerm
          ? 'Direct Debt Owed to You (Dated) ⏳'
          : 'Direct Debt Owed to You (Undated)';
      }
    } else {
      badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
      if (isFriend) {
        badgeText = isArabic
          ? hasTerm
            ? 'طلب دين عليك بأجل ⏳'
            : 'طلب دين عليك من دون أجل'
          : hasTerm
          ? 'Debt Request You Owe (Dated) ⏳'
          : 'Debt Request You Owe (Undated)';
      } else {
        badgeText = isArabic
          ? hasTerm
            ? 'دين مباشر عليك بأجل ⏳'
            : 'دين مباشر عليك من دون أجل'
          : hasTerm
          ? 'Direct Debt You Owe (Dated) ⏳'
          : 'Direct Debt You Owe (Undated)';
      }
    }

    const isTxExpanded = expandedTxId === tx.id;
    const debtCurr = (tx.originalCurrency || currencyCode) as CurrencyCode;
    const origAmtVal = tx.originalAmount !== undefined ? Number(tx.originalAmount) : Math.abs(tx.signedAmount || 0);
    const formattedOrigAmount =
      tx.originalAmount !== undefined && tx.originalCurrency
        ? formatRawInCurrency(origAmtVal, tx.originalCurrency, isArabic)
        : formatCurrencyValue(Math.abs(tx.signedAmount || 0), currencyCode, isArabic);

    const unifiedLogItems: Array<
      | { kind: 'REPAYMENT'; ts: number; rep: any }
      | { kind: 'EXTENSION'; ts: number; ext: any }
      | { kind: 'MODIFICATION'; ts: number; mod: any }
    > = [];
    for (const r of tx.repaymentHistory || []) {
      unifiedLogItems.push({ kind: 'REPAYMENT', ts: r.date ? new Date(r.date).getTime() : 0, rep: r });
    }
    for (const h of tx.extensionHistory || []) {
      unifiedLogItems.push({ kind: 'EXTENSION', ts: h.extendedAt ? new Date(h.extendedAt).getTime() : 0, ext: h });
    }
    for (const m of tx.amountModificationHistory || []) {
      const mTime = m.modifiedAt || m.requestedAt || '';
      unifiedLogItems.push({ kind: 'MODIFICATION', ts: mTime ? new Date(mTime).getTime() : 0, mod: m });
    }
    unifiedLogItems.sort((a, b) => b.ts - a.ts);

    const isDirectTxForLog = Boolean(
      tx.isDirectDebt ||
        tx.isDirectCashflow ||
        (!tx.targetUsername && !tx.senderUsername && !tx.isDeletedPeerSnapshot && !tx.isFormerFriendTx) ||
        tx.contactId?.startsWith('c-local-') ||
        tx.contactId?.startsWith('c-online-local-')
    );

    const formatActorLabel = (raw?: string): string => {
      const cleanActor = String(raw || '').trim();
      if (!cleanActor) return '';
      const stripped = cleanActor.replace(/^@+/, '');
      if (
        cleanActor.includes('الحساب محذوف') ||
        cleanActor.includes('حساب محذوف') ||
        cleanActor.toLowerCase().includes('deleted account')
      ) {
        return cleanActor.startsWith('@') ? cleanActor : (isArabic ? 'الحساب محذوف' : 'Deleted Account');
      }
      return `@${stripped}`;
    };

    return (
      <div
        key={tx.id}
        className="rounded-xl bg-white dark:bg-[#12151E] border border-slate-200/80 dark:border-zinc-800 overflow-hidden transition-all"
      >
        {/* Clickable Summary Header */}
        <button
          type="button"
          onClick={() => setExpandedTxId(isTxExpanded ? null : tx.id)}
          className="w-full p-2.5 flex items-center justify-between gap-2 text-xs text-start hover:bg-slate-50/80 dark:hover:bg-zinc-900/50 transition-colors cursor-pointer"
        >
          <div className="min-w-0 flex-1">
            {(() => {
              const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
              const hasExtraHeader = tx.isDeletedPeerSnapshot || tx.isFormerFriendTx || noteInfo.hasNote;
              if (!hasExtraHeader) return null;
              return (
                <div className="font-semibold text-slate-900 dark:text-zinc-100 truncate">
                  {tx.isDeletedPeerSnapshot && (
                    <span className="text-[10px] font-bold text-slate-500">
                      {getTransactionCounterpartyDisplayName(tx, isArabic)}
                    </span>
                  )}
                  {tx.isFormerFriendTx && !tx.isDeletedPeerSnapshot && (
                    <span className="text-[10px] font-bold text-slate-500">
                      ({isArabic ? 'صديق سابق' : 'Former Friend'})
                    </span>
                  )}
                  {noteInfo.hasNote && (
                    <span className={tx.isDeletedPeerSnapshot || tx.isFormerFriendTx ? 'text-slate-400 font-normal ms-1.5' : ''}>
                      {tx.isDeletedPeerSnapshot || tx.isFormerFriendTx
                        ? `- ${translateServerMessage(noteInfo.displayNote, lang)}`
                        : translateServerMessage(noteInfo.displayNote, lang)}
                    </span>
                  )}
                </div>
              );
            })()}
            <div className="my-1 flex items-center gap-1.5 flex-wrap">
              <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${badgeColor}`}>
                {hasTerm && <Clock className="w-2.5 h-2.5" />}
                <span>{badgeText}</span>
              </span>
              {isTransactionSettled(tx) && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/15 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                  <CheckCircle2 className="w-2.5 h-2.5" />
                  <span>{isArabic ? 'مسدد بالكامل ✓' : 'Settled in full ✓'}</span>
                </span>
              )}
              {(tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy)) && (() => {
                const myClean = cleanUsername(currentUsername);
                const rejectedClean = cleanUsername(tx.rejectedBy);
                const canceledClean = cleanUsername(tx.canceledBy);
                const senderClean = cleanUsername(tx.senderUsername);
                const isCancellation = Boolean(
                  canceledClean ||
                    tx.status === 'CANCELLED' ||
                    (tx.rejectionReason && (tx.rejectionReason.includes('ملغاة') || tx.rejectionReason.toLowerCase().includes('cancel')))
                );
                const wasCancelledByMe = isCancellation && ((Boolean(canceledClean) && canceledClean === myClean) || (Boolean(senderClean) && senderClean === myClean));
                const wasRejectedByMe = !isCancellation && Boolean(rejectedClean) && rejectedClean === myClean;
                if (!wasCancelledByMe && !wasRejectedByMe) {
                  return null;
                }
                const statusBadgeLabel = wasCancelledByMe
                  ? (isArabic ? 'ملغاة من قِبلك' : 'Cancelled by you')
                  : (isArabic ? 'مرفوضة من قِبلك' : 'Rejected by you');
                return (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-700 dark:text-rose-300 bg-rose-500/15 border border-rose-500/30 px-2 py-0.5 rounded-md">
                    <XCircle className="w-2.5 h-2.5" />
                    <span>{statusBadgeLabel}</span>
                  </span>
                );
              })()}
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1.5 mt-0.5">
              <Clock className="w-2.5 h-2.5" />
              <span>{formatLocalDateTime(tx.date, isArabic)}</span>
              {unifiedLogItems.length > 0 && (
                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 font-mono text-[9px]">
                  <History className="w-2.5 h-2.5" />
                  <span>{unifiedLogItems.length}</span>
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-shrink-0">
            <span
              className={`font-mono font-bold text-xs tabular-nums ${
                isIncome || (!isExpense && !isCredit)
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-rose-600 dark:text-rose-400'
              }`}
            >
              {isCredit ? '+' : '-'}
              {formattedOrigAmount}
            </span>
            <span className="text-slate-400">
              {isTxExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </span>
          </div>
        </button>

        {/* Expanded Full Historical Details (Read-Only) */}
        {isTxExpanded && (
          <div className="px-3 pb-3 pt-2 border-t border-slate-100 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-[#0E1117] space-y-2 text-xs">
            {/* Status / Verification Badges */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(tx.reasons && tx.reasons.length > 0 ? tx.reasons : [tx.category]).map((tag, idx) => (
                <span
                  key={idx}
                  className="inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-medium border border-slate-200 dark:border-slate-700"
                >
                  <Tag className="w-2.5 h-2.5" />
                  <span>{translateCategory(tag, lang)}</span>
                </span>
              ))}
              {tx.isDeletedPeerSnapshot && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-700 dark:text-zinc-300 bg-slate-500/15 border border-slate-400/30 px-2 py-0.5 rounded-md">
                  <ShieldCheck className="w-2.5 h-2.5" />
                  <span>{getTransactionCounterpartyDisplayName(tx, isArabic)}</span>
                </span>
              )}
              {(tx.isImmutable || tx.isFormerFriendTx || tx.isDeletedPeerSnapshot) && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold text-slate-600 dark:text-zinc-300 bg-slate-200/70 dark:bg-zinc-800 border border-slate-300/70 dark:border-zinc-700 px-2 py-0.5 rounded-md">
                  <span>🔒 {isArabic ? 'مقفل للقراءة فقط' : 'Read-Only Locked'}</span>
                </span>
              )}
            </div>

            {/* Rejected / Cancelled Info */}
            {(tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy)) && (
              <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300">
                <div className="font-bold text-[11px] flex items-center gap-1.5">
                  <XCircle className="w-3.5 h-3.5" />
                  <span>{getTransactionCancelOrRejectDisplay(tx, currentUsername, isArabic)}</span>
                </div>
              </div>
            )}

            {/* Memo */}
            {(() => {
              const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);
              return (
                <div className="flex items-start gap-2 text-[11px] text-slate-700 dark:text-zinc-300 p-2.5 rounded-lg bg-white dark:bg-[#13161F]/80 border border-slate-200/80 dark:border-zinc-800">
                  <FileText className="w-3.5 h-3.5 text-slate-400 flex-shrink-0 mt-0.5" />
                  <div>
                    <span className="text-slate-500 dark:text-zinc-400 block font-semibold text-[10px]">
                      {isArabic ? 'الملاحظة المسجلة:' : 'Recorded Note:'}
                    </span>
                    <p className={`break-words mt-0.5 ${!noteInfo.hasNote ? 'text-slate-400 dark:text-zinc-500 italic' : ''}`}>
                      {noteInfo.hasNote ? translateServerMessage(noteInfo.displayNote, lang) : noteInfo.displayNote}
                    </p>
                  </div>
                </div>
              );
            })()}

            {/* Multi-Currency Agreement */}
            {tx.settlementRateType && (
              <div className="flex items-center justify-between text-[11px] py-1.5 px-2.5 rounded-lg bg-white dark:bg-[#13161F]/80 border border-slate-200/80 dark:border-zinc-800">
                <span className="text-slate-500 dark:text-zinc-400">
                  {isArabic ? '⚖️ اتفاقية سعر الصرف:' : '⚖️ Exchange Rate Agreement:'}
                </span>
                <span className="font-bold text-slate-800 dark:text-zinc-200">
                  {tx.settlementRateType === 'FIXED_AT_CREATION'
                    ? isArabic
                      ? '🔒 سعر مثبت وقت الإنشاء'
                      : '🔒 Fixed rate at creation'
                    : isArabic
                    ? '📈 سعر عائم وقت السداد'
                    : '📈 Floating rate at settlement'}
                </span>
              </div>
            )}

            {/* Complete Chronological History Log */}
            {unifiedLogItems.length > 0 && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-[#13161F]/80 border border-slate-200/80 dark:border-zinc-800 space-y-1.5">
                <div className="text-[11px] font-bold text-slate-700 dark:text-zinc-200 flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-indigo-500" />
                  <span>
                    {isArabic
                      ? `سجل التعديلات وتمديد المهلة والدفع (${unifiedLogItems.length})`
                      : `Modifications, Extensions & Payments (${unifiedLogItems.length})`}
                  </span>
                </div>
                <div className="space-y-1">
                  {unifiedLogItems.map((item, uIdx) => {
                    if (item.kind === 'REPAYMENT') {
                      const rep = item.rep;
                      const displayPaidCurrency = (rep.paymentCurrency || debtCurr) as CurrencyCode;
                      const displayPaidAmount =
                        typeof rep.paidAmount === 'number' && rep.paidAmount > 0 ? rep.paidAmount : rep.amount;
                      const hasCrossCurr = Boolean(
                        rep.paymentCurrency &&
                          rep.debtCurrency &&
                          rep.paymentCurrency !== rep.debtCurrency &&
                          rep.amount > 0
                      );
                      return (
                        <div
                          key={`arch-rep-${rep.repaymentId || uIdx}`}
                          className="p-2 rounded-lg bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/60 dark:border-emerald-800/40 text-[10px] flex items-center justify-between gap-2"
                        >
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <span className="font-bold font-mono text-emerald-700 dark:text-emerald-400">
                              {formatRawInCurrency(displayPaidAmount, displayPaidCurrency, isArabic)}
                              {hasCrossCurr && (
                                <span className="text-slate-500 dark:text-zinc-400 font-normal mx-1">
                                  ({isArabic ? 'يعادل ' : 'equiv. '}
                                  {formatRawInCurrency(rep.amount, debtCurr, isArabic)})
                                </span>
                              )}
                            </span>
                            {rep.note && <span className="text-slate-600 dark:text-zinc-400 break-words">{translateServerMessage(rep.note, lang)}</span>}
                          </div>
                          <span className="font-mono text-[9px] text-slate-500 dark:text-zinc-400 flex-shrink-0">
                            {rep.date ? formatLocalDateTime(rep.date, isArabic) : ''}
                          </span>
                        </div>
                      );
                    }

                    if (item.kind === 'EXTENSION') {
                      const h = item.ext;
                      const isCancelExt = h.status === 'CANCELLED' || Boolean(h.reason && /ملغاة|ملغى|إلغاء|cancel/i.test(h.reason));
                      const isRej = isCancelExt || h.status === 'REJECTED' || Boolean(h.reason?.includes('مرفوض'));
                      const showStatus = !isDirectTxForLog && h.status !== 'DIRECT';
                      const newDueFormatted = h.newDueDate ? formatLocalDateTime(h.newDueDate, isArabic) : '';
                      return (
                        <div
                          key={`arch-ext-${h.extendedAt || uIdx}`}
                          className={`p-2 rounded-lg border text-[10px] flex items-start justify-between gap-2 ${
                            isRej
                              ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-200/80 dark:border-rose-800/40'
                              : 'bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className={`font-bold ${isRej ? 'text-slate-800 dark:text-zinc-200' : 'text-amber-700 dark:text-amber-300'}`}>
                                {isArabic
                                  ? `📅 ${isRej ? 'طلب تمديد المهلة' : 'تم تمديد المهلة'}${newDueFormatted ? ` إلى ${newDueFormatted}` : ''}`
                                  : `📅 ${isRej ? 'Extension request' : 'Deadline extended'}${newDueFormatted ? ` to ${newDueFormatted}` : ''}`}
                              </span>
                              {showStatus && (
                                <span
                                  className={`px-1.5 py-0.5 rounded font-bold ${
                                    isRej
                                      ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                      : 'bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300'
                                  }`}
                                >
                                  {isRej ? '✕ ' : '✓ '}
                                  {isCancelExt ? (isArabic ? 'ملغاة' : 'Cancelled') : isRej ? (isArabic ? 'مرفوضة' : 'Rejected') : isArabic ? 'مقبولة' : 'Accepted'}
                                </span>
                              )}
                            </div>
                            {h.extendedBy && !isDirectTxForLog && (
                              <span className={`font-semibold ${isRej ? 'text-slate-600 dark:text-zinc-400' : 'text-amber-700 dark:text-amber-300'}`}>
                                {formatActorLabel(h.extendedBy)}
                              </span>
                            )}
                            {h.reason && (
                              <span className={`${isRej ? 'text-slate-600 dark:text-zinc-400' : 'text-amber-700 dark:text-amber-300'} break-words`}>
                                {isArabic ? `السبب: "${translateServerMessage(h.reason, lang)}"` : `Reason: "${translateServerMessage(h.reason, lang)}"`}
                              </span>
                            )}
                          </div>
                          <span className={`font-mono text-[9px] flex-shrink-0 ${isRej ? 'text-slate-500 dark:text-zinc-400' : 'text-amber-700 dark:text-amber-300'}`}>
                            {h.extendedAt ? formatLocalDateTime(h.extendedAt, isArabic) : ''}
                          </span>
                        </div>
                      );
                    }

                    const m = item.mod;
                    const isPendingEditForTx = m.editKind === 'PENDING_REQUEST_EDIT';
                    const isCancelMod =
                      m.status === 'CANCELLED' ||
                      Boolean(m.reason && /ملغاة|ملغى|إلغاء|سحب|cancel/i.test(m.reason)) ||
                      (isPendingEditForTx && (
                        Boolean(tx.canceledBy) ||
                        tx.status === 'CANCELLED' ||
                        Boolean(tx.rejectionReason && /ملغاة|ملغى|إلغاء|cancel/i.test(tx.rejectionReason))
                      ));
                    const isRej = isCancelMod || m.status === 'REJECTED' || (isPendingEditForTx && tx.status === 'REJECTED');
                    const showModStatus = !(isDirectTxForLog || m.editKind === 'DIRECT_EDIT');
                    const prevNum = Number(m.previousAmount ?? 0);
                    const newNum = Number(m.newAmount ?? 0);
                    const curr = (m.currency || debtCurr) as CurrencyCode;
                    const prevCurr = (m.previousCurrency || curr) as CurrencyCode;
                    const amountOrCurrChanged = prevNum !== newNum || prevCurr !== curr;
                    const isIncrease =
                      amountOrCurrChanged &&
                      (prevCurr === curr ? newNum > prevNum : convertForTransaction(tx, newNum, curr, 'USD') > convertForTransaction(tx, prevNum, prevCurr, 'USD'));
                    const isDecrease =
                      amountOrCurrChanged &&
                      (prevCurr === curr ? newNum < prevNum : convertForTransaction(tx, newNum, curr, 'USD') < convertForTransaction(tx, prevNum, prevCurr, 'USD'));
                    const prevFormatted = formatRawInCurrency(prevNum, prevCurr, isArabic);
                    const newFormatted = formatRawInCurrency(newNum, curr, isArabic);
                    const mainSummaryText = amountOrCurrChanged
                      ? isIncrease
                        ? isArabic
                          ? `تم زيادة المبلغ من ${prevFormatted} إلى ${newFormatted}`
                          : `Amount increased from ${prevFormatted} to ${newFormatted}`
                        : isDecrease
                        ? isArabic
                          ? `تم تخفيض المبلغ من ${prevFormatted} إلى ${newFormatted}`
                          : `Amount decreased from ${prevFormatted} to ${newFormatted}`
                        : isArabic
                        ? `تم تعديل المبلغ من ${prevFormatted} إلى ${newFormatted}`
                        : `Amount updated from ${prevFormatted} to ${newFormatted}`
                      : isArabic
                      ? 'تم تعديل البيانات'
                      : 'Details updated';
                    const noteChanged =
                      m.previousNote !== undefined &&
                      m.newNote !== undefined &&
                      m.previousNote !== m.newNote;
                    const dueDateChanged =
                      m.previousDueDate !== undefined &&
                      m.newDueDate !== undefined &&
                      m.previousDueDate !== m.newDueDate;
                    const reasonsChanged =
                      Array.isArray(m.previousReasons) &&
                      Array.isArray(m.newReasons) &&
                      JSON.stringify(m.previousReasons) !== JSON.stringify(m.newReasons);

                    const modTimestamp = m.modifiedAt || m.requestedAt || '';

                    return (
                      <div
                        key={`arch-mod-${m.modId || uIdx}`}
                        className={`p-2 rounded-lg border text-[10px] flex items-start justify-between gap-2 ${
                          isRej
                            ? 'bg-rose-50/90 dark:bg-rose-950/30 border-rose-200/80 dark:border-rose-800/40'
                            : 'bg-amber-50/80 dark:bg-amber-950/20 border-amber-200/70 dark:border-amber-800/40'
                        }`}
                      >
                        <div className="flex flex-col gap-0.5 min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold font-mono text-slate-800 dark:text-zinc-200">{mainSummaryText}</span>
                            {showModStatus && (
                              <span
                                className={`px-1.5 py-0.5 rounded font-bold ${
                                  isRej
                                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                }`}
                              >
                                {isRej ? '✕ ' : '✓ '}
                                {isCancelMod ? (isArabic ? 'ملغاة' : 'Cancelled') : isRej ? (isArabic ? 'مرفوضة' : 'Rejected') : isArabic ? 'مقبولة' : 'Accepted'}
                              </span>
                            )}
                          </div>
                          {m.modifiedBy && !(isDirectTxForLog || m.editKind === 'DIRECT_EDIT') && (
                            <span className="font-semibold text-slate-600 dark:text-zinc-400">
                              {formatActorLabel(m.modifiedBy)}
                            </span>
                          )}
                          {noteChanged && (
                            <span className="text-slate-600 dark:text-zinc-400 break-words">
                              {isArabic
                                ? `الملاحظة: "${m.previousNote || 'بدون'}" ← "${m.newNote || 'بدون'}"`
                                : `Note: "${m.previousNote || 'None'}" -> "${m.newNote || 'None'}"`}
                            </span>
                          )}
                          {dueDateChanged && (
                            <span className="text-slate-600 dark:text-zinc-400">
                              {isArabic
                                ? `الأجل: ${m.previousDueDate ? formatLocalDateTime(m.previousDueDate, true) : 'بدون'} ← ${m.newDueDate ? formatLocalDateTime(m.newDueDate, true) : 'بدون'}`
                                : `Due date: ${m.previousDueDate ? formatLocalDateTime(m.previousDueDate, false) : 'None'} -> ${m.newDueDate ? formatLocalDateTime(m.newDueDate, false) : 'None'}`}
                            </span>
                          )}
                          {reasonsChanged && (
                            <span className="text-slate-600 dark:text-zinc-400 break-words">
                              {isArabic
                                ? `التصنيفات: ${(m.newReasons || []).map((r: string) => translateCategory(r, 'ar')).join('، ') || 'بدون'}`
                                : `Categories: ${(m.newReasons || []).map((r: string) => translateCategory(r, 'en')).join(', ') || 'None'}`}
                            </span>
                          )}
                          {m.reason && (
                            <span className="text-slate-600 dark:text-zinc-400 break-words">
                              {isArabic ? `السبب: "${translateServerMessage(m.reason, lang)}"` : `Reason: "${translateServerMessage(m.reason, lang)}"`}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-[9px] text-slate-500 dark:text-zinc-400 flex-shrink-0">
                          {modTimestamp ? formatLocalDateTime(modTimestamp, isArabic) : ''}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const hasAnyRenderedCards =
    filteredContacts.length > 0 || filteredDeletedPeerGroups.length > 0 || filteredOrphanFormerGroups.length > 0;

  return (
    <div className="space-y-4 pb-24 md:pb-6 animate-in fade-in duration-200">
      {/* Top Header Card */}
      <div className="p-4 sm:p-5 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-3 md:gap-4">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400 shadow-xs flex-shrink-0">
            <Archive className="w-5 h-5 stroke-[2.2]" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight">
                {isArabic ? 'غرفة الأرشيف المالي' : 'Financial Archive Room'}
              </h2>
            </div>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              {isArabic ? 'سجلات الأشخاص والمعاملات المسوّاة' : 'Settled persons and transaction records'}
            </p>
          </div>
        </div>

        {/* Quick Stat Highlights */}
        <div className="grid grid-cols-2 gap-2 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100 dark:border-slate-800/80 md:min-w-[300px]">
          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/70 dark:border-slate-800/60 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
              {isArabic ? 'الأشخاص المؤرشفون' : 'Archived Persons'}
            </span>
            <span className="font-mono font-bold text-xs sm:text-sm text-slate-900 dark:text-white tabular-nums">
              {totalArchivedPersonsCount}
            </span>
          </div>

          <div className="p-2.5 rounded-2xl bg-slate-50 dark:bg-[#161B28] border border-slate-200/70 dark:border-slate-800/60 flex items-center justify-between gap-2">
            <span className="text-[11px] text-slate-500 dark:text-zinc-400 font-medium">
              {isArabic ? 'المعاملات المؤرشفة' : 'Archived Transactions'}
            </span>
            <span className="font-mono font-bold text-xs sm:text-sm text-slate-900 dark:text-white tabular-nums">
              {totalArchivedTxsCount}
            </span>
          </div>
        </div>
      </div>

      {/* Category Filter + Search Bar Row */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3 items-center">
        <div className="bg-slate-100/90 dark:bg-[#121721] p-1.5 rounded-2xl border border-slate-200/90 dark:border-zinc-800 grid grid-cols-2 gap-1.5 shadow-xs">
          <button
            type="button"
            onClick={() => handleSelectCategory('FRIENDS')}
            className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              viewCategory === 'FRIENDS'
                ? 'bg-blue-500/10 dark:bg-blue-500/15 text-blue-700 dark:text-blue-300 shadow-sm border border-blue-500/25'
                : 'text-slate-600 dark:text-zinc-400 hover:text-blue-700 dark:hover:text-blue-300'
            }`}
          >
            <Users className="w-4 h-4 flex-shrink-0" />
            <span className="truncate">{isArabic ? 'الأصدقاء' : 'Friends'}</span>
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full font-mono font-bold ${
                viewCategory === 'FRIENDS'
                  ? 'bg-blue-500/15 text-blue-700 dark:text-blue-300'
                  : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
              }`}
            >
              {friendsCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectCategory('CONTACTS')}
            className={`flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-bold transition-all cursor-pointer ${
              viewCategory === 'CONTACTS'
                ? 'bg-emerald-500/10 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shadow-sm border border-emerald-500/25'
                : 'text-slate-600 dark:text-zinc-400 hover:text-emerald-700 dark:hover:text-emerald-300'
            }`}
          >
            <User className="w-4 h-4 flex-shrink-0" />
            <span className="truncate">{isArabic ? 'جهات الاتصال' : 'Contacts'}</span>
            <span
              className={`text-[10px] px-2 py-0.5 rounded-full font-mono font-bold ${
                viewCategory === 'CONTACTS'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
              }`}
            >
              {localContactsCount}
            </span>
          </button>
        </div>

        {/* Search Bar */}
        <div className="relative">
          <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              viewCategory === 'FRIENDS'
                ? isArabic
                  ? 'بحث في الأصدقاء المؤرشفين بالاسم أو الملاحظات...'
                  : 'Search archived friends by name or notes...'
                : isArabic
                ? 'بحث في جهات الاتصال المؤرشفة بالاسم أو الهاتف...'
                : 'Search archived contacts by name or phone...'
            }
            className={`w-full py-2.5 bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 rounded-2xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 focus:outline-none ${
              viewCategory === 'FRIENDS' ? 'focus:border-blue-500' : 'focus:border-emerald-500'
            } shadow-xs placeholder-slate-400 font-medium ${isArabic ? 'pr-10 pl-9 text-right' : 'pl-10 pr-9 text-left'}`}
          />
          <div className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 flex items-center gap-1`}>
            {isSearchingArchiveServer && (
              <Loader2 className="w-3.5 h-3.5 text-slate-400 animate-spin" />
            )}
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="p-1 rounded-full text-slate-400 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer"
                title={isArabic ? 'مسح البحث' : 'Clear search'}
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Archived Contacts & Snapshot Groups List */}
      <div className={!hasAnyRenderedCards ? '' : 'grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3.5 items-start'}>
        {isLoading &&
        archivedContacts.length === 0 &&
        activeFriends.length === 0 &&
        transactions.length === 0 &&
        !hasAnyRenderedCards &&
        !searchQuery.trim() ? (
          <ArchiveViewSkeleton count={4} />
        ) : !hasAnyRenderedCards ? (
          <div className="p-8 sm:p-12 text-center rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 space-y-3 shadow-xs">
            <div
              className={`w-16 h-16 rounded-3xl flex items-center justify-center mx-auto border ${
                viewCategory === 'FRIENDS'
                  ? 'bg-blue-500/10 border-blue-500/20 text-blue-600 dark:text-blue-400'
                  : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {viewCategory === 'FRIENDS' ? <Users className="w-8 h-8 stroke-[1.8]" /> : <User className="w-8 h-8 stroke-[1.8]" />}
            </div>
            <h4 className="text-sm sm:text-base font-bold text-slate-800 dark:text-zinc-200">
              {searchQuery.trim()
                ? viewCategory === 'FRIENDS'
                  ? isArabic
                    ? 'لا توجد نتائج مطابقة في الأصدقاء المؤرشفين'
                    : 'No matching archived friends found'
                  : isArabic
                  ? 'لا توجد نتائج مطابقة في جهات الاتصال المؤرشفة'
                  : 'No matching archived contacts found'
                : viewCategory === 'FRIENDS'
                ? isArabic
                  ? 'لا يوجد أصدقاء مؤرشفون حالياً'
                  : 'No archived friends right now'
                : isArabic
                ? 'لا توجد جهات اتصال مؤرشفة حالياً'
                : 'No archived contacts right now'}
            </h4>
            <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
              {searchQuery.trim()
                ? isArabic
                  ? 'البحث مقتصر على الخانة المختارة حالياً. جرّب التبديل بين خانة الأصدقاء وجهات الاتصال أو تغيير عبارة البحث.'
                  : 'Search is scoped to the selected tab. Try switching between Friends and Contacts or changing your query.'
                : isArabic
                ? 'عند أرشفة أي شخص مسوّى الحساب أو إلغاء الصداقة، سينتقل هو وجميع معاملاته إلى هنا تلقائياً، ويمكنك تصفح تفاصيل كل معاملة أو استعادتها متى توفرت الشروط.'
                : 'When you archive any settled person or unfriend a peer, they and all their transactions move here automatically. You can inspect each transaction in detail or restore them whenever eligible.'}
            </p>
          </div>
        ) : (
          <>
            {/* 1. Permanently Deleted Account Snapshot Groups (Per deletedPeerUserId, NO Restore button) */}
            {(deferredSearchQuery.trim() ? filteredDeletedPeerGroups : filteredDeletedPeerGroups.slice(0, visibleDeletedCount)).map((group) => {
              const cardId = `archive_deleted_peer_${group.groupKey}`;
              const isGroupExpanded = expandedContactId === cardId;
              const headingLabel = group.peerUsername
                ? `@${group.peerUsername}`
                : isArabic
                ? 'الحساب محذوف'
                : 'Deleted Account';
              const avatarChar = group.peerUsername ? group.peerUsername.charAt(0).toUpperCase() : '؟';
              return (
                <div
                  key={cardId}
                  className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#121622] shadow-xs overflow-hidden transition-all"
                >
                  <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-2xl flex items-center justify-center bg-slate-500 text-white font-black text-base shadow-xs flex-shrink-0">
                        {avatarChar}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">{headingLabel}</h4>
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/25 flex-shrink-0">
                            {isArabic ? 'الحساب محذوف • مؤرشف ومقفل' : 'Deleted Account • Archived & Locked'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          <span className="font-mono">
                            {group.txs.length} {isArabic ? 'معاملة' : 'transactions'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setExpandedContactId(isGroupExpanded ? null : cardId)}
                      className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      {isGroupExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                  {isGroupExpanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                        <span>{isArabic ? 'سجلات مؤرشفة لحساب محذوف:' : 'Archived records for a deleted account:'}</span>
                        <span className="font-mono">{group.txs.length}</span>
                      </div>
                      <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
                        {(deferredSearchQuery.trim() ? group.txs : group.txs.slice(0, getCardTxLimit(cardId))).map((tx) => renderArchiveTransactionRow(tx))}
                      </div>
                      {!deferredSearchQuery.trim() && group.txs.length > getCardTxLimit(cardId) && (
                        <div className="pt-1 flex justify-center">
                          <button
                            type="button"
                            onClick={() => showMoreCardTxs(cardId)}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-200/70 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer"
                          >
                            {isArabic
                              ? `عرض المزيد (${group.txs.length - getCardTxLimit(cardId)})`
                              : `Show more (${group.txs.length - getCardTxLimit(cardId)})`}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!deferredSearchQuery.trim() && filteredDeletedPeerGroups.length > visibleDeletedCount && (
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleDeletedCount((prev) => prev + ARCHIVE_PAGE_SIZE)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 transition-colors cursor-pointer"
                >
                  {isArabic
                    ? `عرض المزيد (${filteredDeletedPeerGroups.length - visibleDeletedCount})`
                    : `Show more (${filteredDeletedPeerGroups.length - visibleDeletedCount})`}
                </button>
              </div>
            )}

            {/* 2. Former-Friend Archived Groups (Restore button ONLY enabled if exact peerUserId is active friend!) */}
            {(deferredSearchQuery.trim() ? filteredOrphanFormerGroups : filteredOrphanFormerGroups.slice(0, visibleFormerCount)).map((group) => {
              const cardId = `archive_former_friend_${group.groupKey}`;
              const isGroupExpanded = expandedContactId === cardId;
              const matchedActiveFriend = group.peerUserId
                ? activeFriendUserIdsMap.get(group.peerUserId)
                : undefined;
              const canRestoreThisFormerFriend = Boolean(matchedActiveFriend && group.peerUserId && onRestoreFormerFriend);

              return (
                <div
                  key={cardId}
                  className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#121622] shadow-xs overflow-hidden transition-all"
                >
                  <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-11 h-11 rounded-2xl flex items-center justify-center bg-slate-600 text-white font-black text-base shadow-xs flex-shrink-0">
                        {group.peerKey.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">{group.peerHandle}</h4>
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-500/15 text-slate-700 dark:text-zinc-300 border border-slate-400/30 flex-shrink-0">
                            {isArabic ? 'صديق سابق • مؤرشف ومقفل' : 'Former Friend • Archived & Locked'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          <span className="font-mono">
                            {group.txs.length} {isArabic ? 'معاملة' : 'transactions'}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      {canRestoreThisFormerFriend && (() => {
                        const restoreId = `former:${group.peerUserId}`;
                        const isRestoringThis = restoringKey === restoreId;
                        return (
                          <button
                            type="button"
                            disabled={isRestoringThis}
                            onClick={async () => {
                              if (restoringKey) return;
                              setRestoringKey(restoreId);
                              try {
                                await onRestoreFormerFriend?.(group.peerUserId!, group.peerKey);
                              } finally {
                                setRestoringKey(null);
                              }
                            }}
                            className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                            title={
                              isArabic
                                ? 'استعادة ودمج السجل التاريخي مع نفس الصديق'
                                : 'Restore & merge historical transactions with this active friend'
                            }
                          >
                            {isRestoringThis ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>{isArabic ? 'جاري الاستعادة...' : 'Restoring...'}</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3.5 h-3.5 stroke-[2.2]" />
                                <span>{isArabic ? 'استعادة' : 'Restore'}</span>
                              </>
                            )}
                          </button>
                        );
                      })()}
                      <button
                        type="button"
                        onClick={() => setExpandedContactId(isGroupExpanded ? null : cardId)}
                        className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                      >
                        {isGroupExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                  {isGroupExpanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                        <span>{isArabic ? 'سجلات مؤرشفة لصديق سابق:' : 'Archived records for a former friend:'}</span>
                        <span className="font-mono">{group.txs.length}</span>
                      </div>
                      <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
                        {(deferredSearchQuery.trim() ? group.txs : group.txs.slice(0, getCardTxLimit(cardId))).map((tx) => renderArchiveTransactionRow(tx))}
                      </div>
                      {!deferredSearchQuery.trim() && group.txs.length > getCardTxLimit(cardId) && (
                        <div className="pt-1 flex justify-center">
                          <button
                            type="button"
                            onClick={() => showMoreCardTxs(cardId)}
                            className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-200/70 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer"
                          >
                            {isArabic
                              ? `عرض المزيد (${group.txs.length - getCardTxLimit(cardId)})`
                              : `Show more (${group.txs.length - getCardTxLimit(cardId)})`}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!deferredSearchQuery.trim() && filteredOrphanFormerGroups.length > visibleFormerCount && (
              <div className="pt-1 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleFormerCount((prev) => prev + ARCHIVE_PAGE_SIZE)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 transition-colors cursor-pointer"
                >
                  {isArabic
                    ? `عرض المزيد (${filteredOrphanFormerGroups.length - visibleFormerCount})`
                    : `Show more (${filteredOrphanFormerGroups.length - visibleFormerCount})`}
                </button>
              </div>
            )}

            {/* 3. Standard Archived Contacts & Archived Friends */}
            {(deferredSearchQuery.trim() ? filteredContacts : filteredContacts.slice(0, visibleContactsCount)).map((contact) => {
              const isExpanded = expandedContactId === contact.id;
              const friendPeerClean = isFriendContact(contact) ? cleanUsername(contact.username || contact.name) : '';
              const cUidClean = String(contact.userId || '').trim().toLowerCase();
              const mergedIdsForCard = mergedContactIdsByPrimaryId.get(contact.id) || new Set([contact.id]);
              const contactTxs = effectiveTransactions.filter((tx) => {
                if (tx.isDeletedPeerSnapshot) return false;
                if (tx.isFormerFriendTx) {
                  const fUid = String(tx.formerFriendPeerUserId || '').trim().toLowerCase();
                  const sUid = String(tx.senderUserId || '').trim().toLowerCase();
                  const tUid = String(tx.targetUserId || '').trim().toLowerCase();
                  return Boolean(
                    isFriendContact(contact) &&
                      cUidClean &&
                      (fUid === cUidClean || (!fUid && (sUid === cUidClean || tUid === cUidClean)))
                  );
                }
                if (tx.contactId && mergedIdsForCard.has(tx.contactId)) return true;
                return (
                  isTransactionAssociatedWithContact(tx, contact, currentUsername, currentUserId) ||
                  Boolean(
                    friendPeerClean &&
                      !tx.isDirectDebt &&
                      !(tx.isDirectCashflow && !tx.isRequestCashflow) &&
                      !String(tx.contactId || '').toLowerCase().startsWith('c-online-local-') &&
                      (() => {
                        if (!cUidClean) return true;
                        const sUid = String(tx.senderUserId || '').trim().toLowerCase();
                        const tUid = String(tx.targetUserId || '').trim().toLowerCase();
                        if (myUidClean) {
                          const hasOtherPeerUid =
                            (sUid && sUid !== myUidClean && sUid !== cUidClean) ||
                            (tUid && tUid !== myUidClean && tUid !== cUidClean);
                          return !hasOtherPeerUid;
                        }
                        return (!sUid && !tUid) || sUid === cUidClean || tUid === cUidClean;
                      })() &&
                      (cleanUsername(tx.senderUsername) === friendPeerClean ||
                        cleanUsername(tx.targetUsername) === friendPeerClean)
                  )
                );
              });
              const netBalance = contact.netBalanceUSD || 0;
              const formattedNet = formatCurrencyValue(Math.abs(netBalance), currencyCode, isArabic);
              const resolvedAvatar = resolveContactAvatar(contact, (u) => storageService.getUserProfile(u));

              return (
                <div
                  key={contact.id}
                  className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#121622] shadow-xs overflow-hidden transition-all"
                >
                  <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-11 h-11 rounded-2xl flex items-center justify-center text-white font-black text-base shadow-xs flex-shrink-0 overflow-hidden ${getAvatarBgClass(
                          resolvedAvatar.avatarColor,
                          DEFAULT_AVATAR_COLOR
                        )}`}
                      >
                        {resolvedAvatar.avatarImage ? (
                          <img src={resolvedAvatar.avatarImage} alt={contact.name} loading="lazy" decoding="async" className="w-full h-full object-cover rounded-2xl" />
                        ) : (
                          resolvedAvatar.initial
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">{contact.name}</h4>
                          <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/25 flex-shrink-0">
                            {isArabic ? 'مؤرشف' : 'Archived'}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                          {contact.archivedAt && (
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              <span>{formatLocalDate(contact.archivedAt, isArabic)}</span>
                            </span>
                          )}
                          {contact.archivedAt && <span>•</span>}
                          <span className="font-mono">
                            {contactTxs.length} {isArabic ? 'معاملة' : 'transactions'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Actions & Balance */}
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <div className="text-right hidden sm:block">
                        <div className="text-[10px] text-slate-400 font-medium">
                          {netBalance > 0.01
                            ? isArabic
                              ? 'مدين له'
                              : 'You owe'
                            : netBalance < -0.01
                            ? isArabic
                              ? 'مدين لك'
                              : 'Owes you'
                            : ''}
                        </div>
                        <div
                          className={`font-mono font-bold text-xs tabular-nums ${
                            netBalance > 0.01
                              ? 'text-rose-600 dark:text-rose-400'
                              : netBalance < -0.01
                              ? 'text-emerald-600 dark:text-emerald-400'
                              : 'text-slate-500'
                          }`}
                        >
                          {formattedNet}
                        </div>
                      </div>

                      {/* Restore Button */}
                      {(() => {
                        const restoreId = `contact:${contact.id}`;
                        const isRestoringThis = restoringKey === restoreId;
                        return (
                          <button
                            type="button"
                            disabled={isRestoringThis}
                            onClick={async () => {
                              if (restoringKey) return;
                              setRestoringKey(restoreId);
                              try {
                                await onRestoreContact(contact.id);
                              } finally {
                                setRestoringKey(null);
                              }
                            }}
                            className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                            title={isArabic ? 'استعادة من الأرشيف' : 'Restore from Archive'}
                          >
                            {isRestoringThis ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>{isArabic ? 'جاري الاستعادة...' : 'Restoring...'}</span>
                              </>
                            ) : (
                              <>
                                <RotateCcw className="w-3.5 h-3.5 stroke-[2.2]" />
                                <span>{isArabic ? 'استعادة' : 'Restore'}</span>
                              </>
                            )}
                          </button>
                        );
                      })()}

                      {/* Expand/Collapse Toggle */}
                      <button
                        type="button"
                        onClick={() => setExpandedContactId(isExpanded ? null : contact.id)}
                        className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                      >
                        {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Transactions for this contact */}
                  {isExpanded && (
                    <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                      <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                        <span>{isArabic ? 'المعاملات المؤرشفة لهذا الشخص:' : 'Archived transactions for this person:'}</span>
                        <span className="font-mono">{contactTxs.length}</span>
                      </div>

                      {contactTxs.length === 0 ? (
                        <p className="text-xs text-slate-400 italic py-2 text-center">
                          {isArabic ? 'لا توجد معاملات مسجلة' : 'No transactions recorded'}
                        </p>
                      ) : (
                        <>
                          <div className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
                            {(deferredSearchQuery.trim() ? contactTxs : contactTxs.slice(0, getCardTxLimit(contact.id))).map((tx) => renderArchiveTransactionRow(tx))}
                          </div>
                          {!deferredSearchQuery.trim() && contactTxs.length > getCardTxLimit(contact.id) && (
                            <div className="pt-1 flex justify-center">
                              <button
                                type="button"
                                onClick={() => showMoreCardTxs(contact.id)}
                                className="px-3 py-1.5 rounded-lg text-[11px] font-bold bg-slate-200/70 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 transition-colors cursor-pointer"
                              >
                                {isArabic
                                  ? `عرض المزيد (${contactTxs.length - getCardTxLimit(contact.id)})`
                                  : `Show more (${contactTxs.length - getCardTxLimit(contact.id)})`}
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            {!deferredSearchQuery.trim() && filteredContacts.length > visibleContactsCount && (
              <div className="pt-2 flex justify-center">
                <button
                  type="button"
                  onClick={() => setVisibleContactsCount((prev) => prev + ARCHIVE_PAGE_SIZE)}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 transition-colors cursor-pointer"
                >
                  {isArabic
                    ? `عرض المزيد (${filteredContacts.length - visibleContactsCount})`
                    : `Show more (${filteredContacts.length - visibleContactsCount})`}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
