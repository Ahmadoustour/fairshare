import React, { useState, useMemo } from 'react';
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
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency } from '../utils/currencyRates';
import { formatLocalDate } from '../utils/dateUtils';
import { Language, translateCategory } from '../utils/translations';
import { matchesContact } from '../utils/searchUtils';
import { isTransactionOnline, isFriendContact, isLocalContact, isTransactionAssociatedWithContact, cleanUsername, getTransactionCounterpartyDisplayName } from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveContactAvatar } from '../utils/avatarColors';
import { storageService } from '../services/storageService';

interface ArchiveViewProps {
  archivedContacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onRestoreContact: (contactId: string) => void;
  activeSyncMode?: 'ONLINE';
  currentUsername?: string;
}

export const ArchiveView: React.FC<ArchiveViewProps> = ({
  archivedContacts,
  transactions,
  currencyCode,
  lang,
  onRestoreContact,
  activeSyncMode = 'ONLINE',
  currentUsername,
}) => {
  const isArabic = lang === 'ar';

  const [searchQuery, setSearchQuery] = useState('');
  const [expandedContactId, setExpandedContactId] = useState<string | null>(null);
  const [viewCategory, setViewCategory] = useState<'FRIENDS' | 'CONTACTS'>(() => {
    try {
      const saved = localStorage.getItem('fairshare_archive_view_tab_v1');
      if (saved === 'FRIENDS' || saved === 'CONTACTS') return saved;
    } catch {}
    return 'FRIENDS';
  });

  const handleSelectCategory = (cat: 'FRIENDS' | 'CONTACTS') => {
    setViewCategory(cat);
    try {
      localStorage.setItem('fairshare_archive_view_tab_v1', cat);
    } catch {}
  };

  const effectiveTransactions = useMemo(() => {
    return (transactions || []).filter(isTransactionOnline);
  }, [transactions]);

  const orphanArchivedDeletedPeerTxs = useMemo(() => {
    return effectiveTransactions.filter(
      (tx) =>
        Boolean(tx.isArchived) &&
        Boolean(tx.isDeletedPeerSnapshot) &&
        !archivedContacts.some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername))
    );
  }, [archivedContacts, effectiveTransactions, currentUsername]);

  const showOrphanDeletedCard = useMemo(() => {
    if (viewCategory !== 'FRIENDS' || orphanArchivedDeletedPeerTxs.length === 0) return false;
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    const labelAr = 'حساب محذوف';
    const labelEn = 'deleted account';
    return (
      labelAr.includes(q) ||
      labelEn.includes(q) ||
      orphanArchivedDeletedPeerTxs.some(
        (tx) =>
          String(tx.note || '').toLowerCase().includes(q) ||
          String(tx.category || '').toLowerCase().includes(q)
      )
    );
  }, [viewCategory, orphanArchivedDeletedPeerTxs, searchQuery]);

  const orphanArchivedFormerFriendGroups = useMemo(() => {
    const groups = new Map<string, { peerKey: string; peerHandle: string; txs: Transaction[] }>();
    for (const tx of effectiveTransactions) {
      if (!tx.isArchived || !tx.isFormerFriendTx || tx.isDeletedPeerSnapshot) continue;
      if (archivedContacts.some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername))) continue;
      const peerKey = cleanUsername(tx.formerFriendUsername || tx.targetUsername || tx.senderUsername || tx.contactName) || 'former_friend';
      const existing = groups.get(peerKey);
      if (existing) {
        existing.txs.push(tx);
      } else {
        groups.set(peerKey, {
          peerKey,
          peerHandle: peerKey === 'former_friend' ? (isArabic ? 'صديق سابق' : 'Former Friend') : `@${peerKey}`,
          txs: [tx],
        });
      }
    }
    return Array.from(groups.values());
  }, [archivedContacts, effectiveTransactions, currentUsername, isArabic]);

  const filteredOrphanFormerGroups = useMemo(() => {
    if (viewCategory !== 'FRIENDS') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return orphanArchivedFormerFriendGroups;
    return orphanArchivedFormerFriendGroups.filter(
      (g) =>
        g.peerHandle.toLowerCase().includes(q) ||
        g.peerKey.toLowerCase().includes(q) ||
        'صديق سابق'.includes(q) ||
        'former friend'.includes(q) ||
        g.txs.some(
          (tx) =>
            String(tx.note || '').toLowerCase().includes(q) ||
            String(tx.category || '').toLowerCase().includes(q)
        )
    );
  }, [viewCategory, orphanArchivedFormerFriendGroups, searchQuery]);

  const friendsCount = useMemo(() => {
    return (
      archivedContacts.filter(isFriendContact).length +
      (orphanArchivedDeletedPeerTxs.length > 0 ? 1 : 0) +
      orphanArchivedFormerFriendGroups.length
    );
  }, [archivedContacts, orphanArchivedDeletedPeerTxs.length, orphanArchivedFormerFriendGroups.length]);

  const localContactsCount = useMemo(() => {
    return archivedContacts.filter(isLocalContact).length;
  }, [archivedContacts]);

  const filteredContacts = useMemo(() => {
    const categoryList = archivedContacts.filter((c) =>
      viewCategory === 'FRIENDS' ? isFriendContact(c) : isLocalContact(c)
    );
    if (!searchQuery.trim()) return categoryList;
    return categoryList.filter((c) => matchesContact(c, searchQuery));
  }, [archivedContacts, viewCategory, searchQuery]);

  const totalArchivedPersonsCount = useMemo(() => {
    return (
      archivedContacts.length +
      (orphanArchivedDeletedPeerTxs.length > 0 ? 1 : 0) +
      orphanArchivedFormerFriendGroups.length
    );
  }, [archivedContacts.length, orphanArchivedDeletedPeerTxs.length, orphanArchivedFormerFriendGroups.length]);

  // Total archived transactions
  const totalArchivedTxsCount = useMemo(() => {
    return effectiveTransactions.filter(
      (tx) =>
        Boolean(tx.isArchived) ||
        archivedContacts.some((c) => isTransactionAssociatedWithContact(tx, c, currentUsername))
    ).length;
  }, [archivedContacts, effectiveTransactions, currentUsername]);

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
              {isArabic
                ? 'سجلات الأشخاص والمعاملات المسوّاة'
                : 'Archived settled persons & records'}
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
              {isArabic ? 'المعاملات المؤرشفة' : 'Archived Records'}
            </span>
            <span className="font-mono font-bold text-xs sm:text-sm text-slate-900 dark:text-white tabular-nums">
              {totalArchivedTxsCount}
            </span>
          </div>
        </div>
      </div>

      {/* Category Filter + Search Bar Row (Stacked on Mobile, Side-by-Side on Tablet/Desktop) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3 items-center">
        {/* Category View Filter: Friends Only vs Contacts Only */}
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

        {/* Search Bar (Scoped strictly to selected category tab) */}
        <div className="relative">
          <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={
              viewCategory === 'FRIENDS'
                ? (isArabic ? 'بحث في الأصدقاء المؤرشفين بالاسم أو الملاحظات...' : 'Search archived friends by name or notes...')
                : (isArabic ? 'بحث في جهات الاتصال المؤرشفة بالاسم أو الهاتف...' : 'Search archived contacts by name or phone...')
            }
            className={`w-full py-2.5 bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 rounded-2xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 focus:outline-none ${
              viewCategory === 'FRIENDS' ? 'focus:border-blue-500' : 'focus:border-emerald-500'
            } shadow-xs placeholder-slate-400 font-medium ${
              isArabic ? 'pr-10 pl-9 text-right' : 'pl-10 pr-9 text-left'
            }`}
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 p-1 rounded-full text-slate-400 hover:text-slate-700 dark:text-zinc-400 dark:hover:text-white transition-colors cursor-pointer`}
              title={isArabic ? 'مسح البحث' : 'Clear search'}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Archived Contacts List */}
      <div className={filteredContacts.length === 0 && !showOrphanDeletedCard && filteredOrphanFormerGroups.length === 0 ? '' : 'grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3.5 items-start'}>
        {filteredContacts.length === 0 && !showOrphanDeletedCard && filteredOrphanFormerGroups.length === 0 ? (
          <div className="p-8 sm:p-12 text-center rounded-3xl bg-white dark:bg-[#121622] border border-slate-200/90 dark:border-slate-800 space-y-3 shadow-xs">
            <div
              className={`w-16 h-16 rounded-3xl flex items-center justify-center mx-auto border ${
                viewCategory === 'FRIENDS'
                  ? 'bg-blue-500/10 border-blue-500/20 text-blue-600 dark:text-blue-400'
                  : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {viewCategory === 'FRIENDS' ? (
                <Users className="w-8 h-8 stroke-[1.8]" />
              ) : (
                <User className="w-8 h-8 stroke-[1.8]" />
              )}
            </div>
            <h4 className="text-sm sm:text-base font-bold text-slate-800 dark:text-zinc-200">
              {searchQuery.trim()
                ? viewCategory === 'FRIENDS'
                  ? (isArabic ? 'لا توجد نتائج مطابقة في الأصدقاء المؤرشفين' : 'No matching archived friends found')
                  : (isArabic ? 'لا توجد نتائج مطابقة في جهات الاتصال المؤرشفة' : 'No matching archived contacts found')
                : viewCategory === 'FRIENDS'
                  ? (isArabic ? 'لا يوجد أصدقاء مؤرشفون حالياً' : 'No archived friends found')
                  : (isArabic ? 'لا توجد جهات اتصال مؤرشفة حالياً' : 'No archived contacts found')}
            </h4>
            <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
              {searchQuery.trim()
                ? (isArabic
                    ? 'البحث مقتصر على الخانة المختارة حالياً. جرّب التبديل بين خانة الأصدقاء وجهات الاتصال أو تغيير عبارة البحث.'
                    : 'Search is scoped to the selected tab. Try switching between Friends and Contacts or changing your query.')
                : (isArabic
                    ? 'عند أرشفة أي شخص مسوّى الحساب، سينتقل هو وجميع معاملاته إلى هنا تلقائياً، لحفظ ونظافة شاشتك الرئيسية، ويمكنك استعادته في أي لحظة.'
                    : 'When you archive any settled person, they and all their transactions will be safely kept here to keep your main dashboard clean. You can restore them anytime.')}
            </p>
          </div>
        ) : (
          <>
          {showOrphanDeletedCard && (
            <div
              key="archive_deleted_peer_snapshot"
              className="rounded-3xl border border-slate-200/90 dark:border-slate-800 bg-white dark:bg-[#121622] shadow-xs overflow-hidden transition-all"
            >
              <div className="p-3.5 sm:p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-11 h-11 rounded-2xl flex items-center justify-center bg-slate-500 text-white font-black text-base shadow-xs flex-shrink-0">
                    ؟
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                        {isArabic ? 'حساب محذوف' : 'Deleted Account'}
                      </h4>
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-500/15 text-slate-700 dark:text-zinc-300 border border-slate-400/30 flex-shrink-0">
                        {isArabic ? 'مؤرشف • مقفل' : 'Archived • Locked'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                      <span className="font-mono">
                        {orphanArchivedDeletedPeerTxs.length} {isArabic ? 'معاملة' : 'txs'}
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setExpandedContactId(
                      expandedContactId === 'archive_deleted_peer_snapshot' ? null : 'archive_deleted_peer_snapshot'
                    )
                  }
                  className="p-1.5 text-slate-400 hover:text-slate-600 dark:hover:text-zinc-200 rounded-lg hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  {expandedContactId === 'archive_deleted_peer_snapshot' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
              </div>
              {expandedContactId === 'archive_deleted_peer_snapshot' && (
                <div className="px-4 pb-4 pt-1 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-zinc-950/40 space-y-2">
                  <div className="text-[11px] font-bold text-slate-500 dark:text-zinc-400 pt-2 flex items-center justify-between">
                    <span>{isArabic ? 'سجلات مؤرشفة لحساب محذوف:' : 'Archived deleted-account records:'}</span>
                    <span className="font-mono">{orphanArchivedDeletedPeerTxs.length}</span>
                  </div>
                  <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                    {orphanArchivedDeletedPeerTxs.map((tx) => {
                      const isCredit = tx.signedAmount >= 0;
                      return (
                        <div
                          key={tx.id}
                          className="p-2.5 rounded-xl bg-white dark:bg-[#12151E] border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 dark:text-zinc-100 truncate">
                              {translateCategory(tx.category, lang)}
                              <span className="text-[10px] font-bold text-slate-500 ms-1.5">
                                ({getTransactionCounterpartyDisplayName(tx, isArabic)})
                              </span>
                              {tx.note && <span className="text-slate-400 font-normal"> - {tx.note}</span>}
                            </div>
                            <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                              <Clock className="w-2.5 h-2.5" />
                              <span>{formatLocalDate(tx.date, isArabic)}</span>
                            </div>
                          </div>
                          <span
                            className={`font-mono font-bold text-xs tabular-nums ${
                              isCredit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {isCredit ? '+' : '-'}
                            {tx.originalAmount && tx.originalCurrency
                              ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                              : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
          {filteredOrphanFormerGroups.map((group) => {
            const cardId = `archive_former_friend_${group.peerKey}`;
            const isGroupExpanded = expandedContactId === cardId;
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
                        <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                          {group.peerHandle}
                        </h4>
                        <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-slate-500/15 text-slate-700 dark:text-zinc-300 border border-slate-400/30 flex-shrink-0">
                          {isArabic ? 'صديق سابق • مؤرشف ومقفل' : 'Former Friend • Archived & Locked'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                        <span className="font-mono">
                          {group.txs.length} {isArabic ? 'معاملة' : 'txs'}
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
                      <span>{isArabic ? 'سجلات مؤرشفة لصديق سابق:' : 'Archived former-friend records:'}</span>
                      <span className="font-mono">{group.txs.length}</span>
                    </div>
                    <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                      {group.txs.map((tx) => {
                        const isCredit = tx.signedAmount >= 0;
                        return (
                          <div
                            key={tx.id}
                            className="p-2.5 rounded-xl bg-white dark:bg-[#12151E] border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900 dark:text-zinc-100 truncate">
                                {translateCategory(tx.category, lang)}
                                <span className="text-[10px] font-bold text-slate-500 ms-1.5">
                                  ({isArabic ? 'صديق سابق' : 'Former Friend'})
                                </span>
                                {tx.note && <span className="text-slate-400 font-normal"> - {tx.note}</span>}
                              </div>
                              <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                <Clock className="w-2.5 h-2.5" />
                                <span>{formatLocalDate(tx.date, isArabic)}</span>
                              </div>
                            </div>
                            <span
                              className={`font-mono font-bold text-xs tabular-nums ${
                                isCredit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                              }`}
                            >
                              {isCredit ? '+' : '-'}
                              {tx.originalAmount && tx.originalCurrency
                                ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                                : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
          {filteredContacts.map((contact) => {
            const isExpanded = expandedContactId === contact.id;
            const friendPeerClean = isFriendContact(contact)
              ? cleanUsername(contact.username || contact.name)
              : '';
            const contactTxs = effectiveTransactions.filter(
              (tx) =>
                isTransactionAssociatedWithContact(tx, contact, currentUsername) ||
                Boolean(
                  friendPeerClean &&
                    !tx.isDirectDebt &&
                    !(tx.isDirectCashflow && !tx.isRequestCashflow) &&
                    !String(tx.contactId || '').toLowerCase().startsWith('c-online-local-') &&
                    (cleanUsername(tx.senderUsername) === friendPeerClean ||
                      cleanUsername(tx.targetUsername) === friendPeerClean)
                )
            );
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
                        <img src={resolvedAvatar.avatarImage} alt={contact.name} className="w-full h-full object-cover rounded-2xl" />
                      ) : (
                        resolvedAvatar.initial
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h4 className="font-bold text-sm text-slate-900 dark:text-white truncate">
                          {contact.name}
                        </h4>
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
                        <span>•</span>
                        <span className="font-mono">
                          {contactTxs.length} {isArabic ? 'معاملة' : 'txs'}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Actions & Balance */}
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <div className="text-right hidden sm:block">
                      <div className="text-[10px] text-slate-400 font-medium">
                        {netBalance > 0.01
                          ? isArabic ? 'مدين له' : 'You owe'
                          : netBalance < -0.01
                          ? isArabic ? 'مدين لك' : 'Owes you'
                          : isArabic ? '' : 'Settled'}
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
                    <button
                      type="button"
                      onClick={() => onRestoreContact(contact.id)}
                      className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 font-bold text-xs flex items-center gap-1.5 transition-all cursor-pointer shadow-xs active:scale-95"
                      title={isArabic ? 'استعادة من الأرشيف' : 'Restore from Archive'}
                    >
                      <RotateCcw className="w-3.5 h-3.5 stroke-[2.2]" />
                      <span>{isArabic ? 'استعادة' : 'Restore'}</span>
                    </button>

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
                      <span>{isArabic ? 'المعاملات المؤرشفة لهذا الشخص:' : 'Archived transactions:'}</span>
                      <span className="font-mono">{contactTxs.length}</span>
                    </div>

                    {contactTxs.length === 0 ? (
                      <p className="text-xs text-slate-400 italic py-2 text-center">
                        {isArabic ? 'لا توجد معاملات مسجلة' : 'No transactions recorded'}
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pr-1">
                        {contactTxs.map((tx) => {
                          const isCredit = tx.signedAmount >= 0;
                          const isDirectCashflow = Boolean(tx.isDirectCashflow);
                          const isDirectDebt = Boolean(tx.isDirectDebt);
                          const isRequestCashflow = Boolean(tx.isRequestCashflow);
                          const hasPeerUser = Boolean(
                            (tx.targetUsername && tx.targetUsername.trim().length > 0) ||
                            (tx.senderUsername && tx.senderUsername.trim().length > 0)
                          );
                          const isFriend = !isDirectCashflow && !isDirectDebt && (hasPeerUser || isRequestCashflow || (tx.contactName && tx.contactName.startsWith('@')));

                          const isIncome = tx.flowType === 'INCOME' || (isDirectCashflow && tx.signedAmount > 0);
                          const isExpense = tx.flowType === 'EXPENSE' || (isDirectCashflow && tx.signedAmount < 0);
                          const hasTerm = typeof tx.dueDate === 'string' && tx.dueDate.trim().length > 0;

                          let badgeText = '';
                          let badgeColor = '';

                          if (isExpense) {
                            badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
                            if (isFriend) {
                              badgeText = isArabic
                                ? (hasTerm ? 'طلب سداد المصروف بأجل ⏳' : 'طلب سداد المصروف من دون أجل')
                                : (hasTerm ? 'Expense Request (Dated) ⏳' : 'Expense Request (Undated)');
                            } else {
                              badgeText = isArabic
                                ? (hasTerm ? 'مصروف مباشر بأجل ⏳' : 'مصروف مباشر من دون أجل')
                                : (hasTerm ? 'Direct Expense (Dated) ⏳' : 'Direct Expense (Undated)');
                            }
                          } else if (isIncome) {
                            badgeColor = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                            if (isFriend) {
                              badgeText = isArabic
                                ? (hasTerm ? 'طلب استلام عائد بأجل ⏳' : 'طلب استلام عائد من دون أجل')
                                : (hasTerm ? 'Income Request (Dated) ⏳' : 'Income Request (Undated)');
                            } else {
                              badgeText = isArabic
                                ? (hasTerm ? 'عائد مباشر بأجل ⏳' : 'عائد مباشر من دون أجل')
                                : (hasTerm ? 'Direct Income (Dated) ⏳' : 'Direct Income (Undated)');
                            }
                          } else if (!isCredit) {
                            badgeColor = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30';
                            if (isFriend) {
                              badgeText = isArabic
                                ? (hasTerm ? 'طلب دين لك بأجل ⏳' : 'طلب دين لك من دون أجل')
                                : (hasTerm ? 'Debt Request (Owed to You) ⏳' : 'Debt Request (Owed to You)');
                            } else {
                              badgeText = isArabic
                                ? (hasTerm ? 'دين مباشر لك بأجل ⏳' : 'دين مباشر لك من دون أجل')
                                : (hasTerm ? 'Direct Debt (Owed to You) ⏳' : 'Direct Debt (Owed to You)');
                            }
                          } else {
                            badgeColor = 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30';
                            if (isFriend) {
                              badgeText = isArabic
                                ? (hasTerm ? 'طلب دين عليك بأجل ⏳' : 'طلب دين عليك من دون أجل')
                                : (hasTerm ? 'Debt Request (You Owe) ⏳' : 'Debt Request (You Owe)');
                            } else {
                              badgeText = isArabic
                                ? (hasTerm ? 'دين مباشر عليك بأجل ⏳' : 'دين مباشر عليك من دون أجل')
                                : (hasTerm ? 'Direct Debt (You Owe) ⏳' : 'Direct Debt (You Owe)');
                            }
                          }

                          return (
                            <div
                              key={tx.id}
                              className="p-2.5 rounded-xl bg-white dark:bg-[#12151E] border border-slate-200/80 dark:border-zinc-800 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-slate-900 dark:text-zinc-100 truncate">
                                  {translateCategory(tx.category, lang)}
                                  {tx.isDeletedPeerSnapshot && (
                                    <span className="text-[10px] font-bold text-slate-500 ms-1.5">
                                      ({getTransactionCounterpartyDisplayName(tx, isArabic)})
                                    </span>
                                  )}
                                  {tx.isFormerFriendTx && !tx.isDeletedPeerSnapshot && (
                                    <span className="text-[10px] font-bold text-slate-500 ms-1.5">
                                      ({isArabic ? 'صديق سابق' : 'Former Friend'})
                                    </span>
                                  )}
                                  {tx.note && <span className="text-slate-400 font-normal"> - {tx.note}</span>}
                                </div>
                                <div className="my-1">
                                  <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border ${badgeColor}`}>
                                    {hasTerm && <Clock className="w-2.5 h-2.5" />}
                                    <span>{badgeText}</span>
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-400 flex items-center gap-1 mt-0.5">
                                  <Clock className="w-2.5 h-2.5" />
                                  <span>{formatLocalDate(tx.date, isArabic)}</span>
                                </div>
                              </div>
                              <span
                                className={`font-mono font-bold text-xs tabular-nums ${
                                  isCredit ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                                }`}
                              >
                                {isCredit ? '+' : '-'}
                                {tx.originalAmount && tx.originalCurrency
                                  ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                                  : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                  </div>
                )}
              </div>
            );
          })}
          </>
        )}
      </div>
    </div>
  );
};
