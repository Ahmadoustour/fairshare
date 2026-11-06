import React, { useState, useMemo } from 'react';
import {
  ArrowUpRight,
  ArrowDownLeft,
  CheckCircle,
  Share2,
  ChevronDown,
  ChevronUp,
  Plus,
  Search,
  User,
  Edit2,
  Clock,
  Archive,
  Trash2,
  Users,
  Scale,
  TrendingUp,
} from 'lucide-react';
import { Contact, Transaction, NetBalance, CurrencyCode } from '../types';
import { formatCurrencyValue, formatRawInCurrency, getPaymentMethodPhrase, convertToBase } from '../utils/currencyRates';
import { getRemainingTimeText } from '../services/notificationService';
import { Language, TRANSLATIONS, translateCategory } from '../utils/translations';
import { SettleConfirmModal } from './SettleConfirmModal';
import { EditContactModal } from './EditContactModal';
import { AddContactModal } from './AddContactModal';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { formatLocalDate, formatLocalDateTime } from '../utils/dateUtils';
import { generateTransactionWhatsAppUrl } from '../utils/smartParser';
import { isTransactionForContact, isTransactionAssociatedWithContact, calculateContactDebtMetrics, cleanUsername, isContactOnline, isContactOffline, isTransactionOnline, isFriendContact, isLocalContact } from '../utils/debtMatching';
import { storageService } from '../services/storageService';

interface ContactCardListProps {
  contacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onQuickSettle: (contact: Contact, netBalance: NetBalance, customAmount?: number) => void;
  onShareWhatsApp: (contact: Contact, netBalance: NetBalance) => void;
  onOpenQuickInputForContact: (contactName: string, defaultSign: '+' | '-') => void;
  onUpdateContact: (updatedContact: Contact) => void;
  onAddContact?: (newContact: { name: string; phone?: string; notes?: string; avatarColor?: string }) => void;
  onOpenAddContactModal?: () => void;
  onArchiveContact?: (id: string) => void;
  onRestoreContact?: (id: string) => void;
  onDeleteContact?: (id: string) => void;
  onOpenFriendRequests?: () => void;
  friendRequestsCount?: number;
  hideBalances?: boolean;
  activeSyncMode?: 'OFFLINE' | 'ONLINE';
  currentUsername?: string;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
}

export const ContactCardList: React.FC<ContactCardListProps> = ({
  contacts,
  transactions,
  currencyCode,
  lang,
  onQuickSettle,
  onShareWhatsApp,
  onOpenQuickInputForContact,
  onUpdateContact,
  onAddContact,
  onOpenAddContactModal,
  onArchiveContact,
  onRestoreContact,
  onDeleteContact,
  onOpenFriendRequests,
  friendRequestsCount = 0,
  hideBalances = false,
  activeSyncMode = 'OFFLINE',
  currentUsername,
  walletCash,
  walletCurrency,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  // Search state for contacts
  const [contactSearchQuery, setContactSearchQuery] = useState('');

  // Track expanded contact
  const [expandedContactId, setExpandedContactId] = useState<string | null>(null);

  // Settle confirmation modal
  const [settleTarget, setSettleTarget] = useState<{
    contact: Contact;
    netBalance: NetBalance;
  } | null>(null);

  // Edit contact modal
  const [contactToEdit, setContactToEdit] = useState<Contact | null>(null);

  // Add contact modal (Offline mode)
  const [isAddContactOpen, setIsAddContactOpen] = useState(false);

  // Delete contact confirmation modal
  const [contactToDelete, setContactToDelete] = useState<Contact | null>(null);

  // Category view filter: Friends only vs Contacts only vs All
  const [viewCategory, setViewCategory] = useState<'ALL' | 'FRIENDS' | 'CONTACTS'>('ALL');

  const activeContacts = useMemo(() => {
    let unarchived = contacts.filter((c) => !c.isArchived);
    if (activeSyncMode === 'OFFLINE') {
      unarchived = unarchived.filter(isContactOffline);
    } else if (activeSyncMode === 'ONLINE') {
      unarchived = unarchived.filter(isContactOnline);
    }
    const seen = new Set<string>();
    const deduplicated: Contact[] = [];
    for (const c of unarchived) {
      if (!c) continue;
      const cleanName = String(c.username || c.name || '')
        .trim()
        .toLowerCase()
        .replace(/^@+/, '')
        .replace(/@+$/, '');
      const isOnlineContact = isContactOnline(c);
      const isFriend = isFriendContact(c);
      // Friends key uses username; local contact key uses unique contact ID to guarantee that identical names never collide!
      const key = isFriend
        ? `friend:${cleanName}`
        : (isOnlineContact ? `online:local:${c.id || cleanName}` : `offline:${c.id || cleanName}`);
      if (seen.has(key)) continue;
      seen.add(key);
      deduplicated.push(c);
    }

    // Ensure counterparties of confirmed active debts are never missing from contact list (ONLINE mode only)
    if (activeSyncMode === 'ONLINE') {
      const myClean = cleanUsername(currentUsername);
      for (const tx of transactions || []) {
        if (!tx || !isTransactionOnline(tx) || tx.mode === 'OFFLINE' || tx.settled || tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE' || tx.status !== 'CONFIRMED') continue;
        const sClean = cleanUsername(tx.senderUsername);
        const tgClean = cleanUsername(tx.targetUsername);
        const isSenderMe = Boolean(myClean && sClean === myClean);
        const isTargetMe = Boolean(myClean && tgClean === myClean);
        let peer = '';
        if (isSenderMe) peer = tgClean || cleanUsername(tx.contactName);
        else if (isTargetMe) peer = sClean || cleanUsername(tx.contactName);
        else peer = sClean !== myClean ? sClean : tgClean;

        if (!peer || peer === 'حسابي' || peer === 'my account' || peer === myClean) continue;
        const onlineKey = `friend:${peer}`;
        if (!seen.has(onlineKey)) {
          seen.add(onlineKey);
          const existingMatch = contacts.find((c) => isFriendContact(c) && cleanUsername(c.username || c.name) === peer);
          deduplicated.push({
            id: `c-online-${peer}`,
            name: `@${peer}`,
            username: peer,
            avatarColor: existingMatch?.avatarColor || 'from-emerald-500 to-teal-600',
            avatarImage: existingMatch?.avatarImage,
            createdAt: tx.date || new Date().toISOString(),
            netBalanceUSD: 0,
            totalGivenUSD: 0,
            totalPaidUSD: 0,
            isOnline: true,
            isOnlineVerified: true,
          });
        }
      }
    }

    return deduplicated;
  }, [contacts, transactions, currentUsername, activeSyncMode]);

  const friendsCount = useMemo(() => {
    return activeContacts.filter(isFriendContact).length;
  }, [activeContacts]);

  const localContactsCount = useMemo(() => {
    return activeContacts.filter(isLocalContact).length;
  }, [activeContacts]);

  const toggleExpand = (contactId: string) => {
    setExpandedContactId((prev) => (prev === contactId ? null : contactId));
  };

  // Filter contacts based on category view filter and search query
  const filteredContacts = useMemo(() => {
    let list = activeContacts;

    if (viewCategory === 'FRIENDS') {
      list = list.filter(isFriendContact);
    } else if (viewCategory === 'CONTACTS') {
      list = list.filter(isLocalContact);
    }

    if (!contactSearchQuery.trim()) return list;
    const rawQ = contactSearchQuery;
    const q = rawQ.toLowerCase().trim();
    const hasTrailingSpace = rawQ.endsWith(' ');

    if (hasTrailingSpace) {
      const normQ = q.replace(/\s+/g, ' ');
      const cleanQ = cleanUsername(q);
      const exactMatches = list.filter((c) => {
        const normName = (c.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
        const normUser = cleanUsername(c.username || c.name);
        return normName === normQ || (cleanQ !== '' && (normUser === cleanQ || `@${normUser}` === normQ));
      });
      if (exactMatches.length > 0) {
        return exactMatches;
      }
    }

    return list.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.notes?.toLowerCase().includes(q) ||
        c.phone?.includes(q)
    );
  }, [activeContacts, viewCategory, contactSearchQuery]);

  const contactsWithBalances = useMemo(() => {
    return filteredContacts
      .filter((contact): contact is Contact => Boolean(contact && contact.id && contact.name))
      .map((contact) => {
        const contactTxs = (transactions || [])
          .filter(
            (tx) =>
              tx &&
              tx.id &&
              isTransactionAssociatedWithContact(tx, contact, currentUsername)
          )
          .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

        let netAmount = contact.netBalanceUSD ?? 0;
        let totalGiven = contact.totalGivenUSD ?? 0;
        let totalPaid = contact.totalPaidUSD ?? 0;

        // Authoritatively calculate from active confirmed debt transactions
        const metrics = calculateContactDebtMetrics(contact, transactions, currentUsername);
        if (Math.abs(metrics.netBalanceUSD) > 0.001 || Math.abs(netAmount) < 0.001) {
          netAmount = metrics.netBalanceUSD;
          totalGiven = metrics.totalGivenUSD;
          totalPaid = metrics.totalPaidUSD;
        }

        const formattedAbs = formatCurrencyValue(Math.abs(netAmount), currencyCode, isArabic);

        let status: 'YOU_OWE' | 'OWES_YOU' | 'SETTLED' = 'SETTLED';
        let humanReadableText = isArabic
          ? `الحساب متسوي بالكامل مع ${contact.name}`
          : `All settled up with ${contact.name}`;
        let shortSummary = isArabic ? 'خالص' : 'Settled';

        if (netAmount > 0.01) {
          status = 'YOU_OWE';
          humanReadableText = isArabic
            ? `النتيجة الصافية: أنت مدين لـ ${contact.name} بـ ${formattedAbs}`
            : `Net Result: You owe ${contact.name} ${formattedAbs}`;
          shortSummary = `${t.youOwe} ${formattedAbs}`;
        } else if (netAmount < -0.01) {
          status = 'OWES_YOU';
          humanReadableText = isArabic
            ? `النتيجة الصافية: ${contact.name} مدين لك بـ ${formattedAbs}`
            : `Net Result: ${contact.name} owes you ${formattedAbs}`;
          shortSummary = `${t.owesYou} ${formattedAbs}`;
        }

        const net: NetBalance = {
          contactId: contact.id,
          contactName: contact.name,
          netAmount,
          status,
          formattedAmount: formattedAbs,
          humanReadableText,
          shortSummary,
          totalGivenToYou: totalGiven,
          totalPaidByYou: totalPaid,
          transactionCount: contactTxs.length,
        };

        return { contact, net, contactTxs };
      });
  }, [filteredContacts, transactions, currencyCode, isArabic, t]);

  return (
    <div className="space-y-3.5">
      {/* Header with Title and Friend Requests */}
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-slate-900 dark:text-white uppercase tracking-wider truncate">
            {t.contactsTitle} ({activeContacts.length})
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-zinc-400 truncate leading-tight">
            {t.contactsSubtitle}
          </p>
        </div>
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {activeSyncMode === 'ONLINE' ? (
            <>
              {onOpenFriendRequests && (
                <button
                  onClick={onOpenFriendRequests}
                  className="relative px-2.5 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 text-xs font-bold flex items-center gap-1.5 transition-all shadow-xs whitespace-nowrap active:scale-95 cursor-pointer"
                  title={isArabic ? 'طلبات الصداقة' : 'Friend Requests'}
                >
                  <Users className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />
                  <span>{isArabic ? 'طلبات الصداقة' : 'Friend Requests'}</span>
                  {friendRequestsCount > 0 && (
                    <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-bold flex items-center justify-center font-mono animate-pulse">
                      {friendRequestsCount}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (onOpenAddContactModal) {
                    onOpenAddContactModal();
                  } else {
                    setIsAddContactOpen(true);
                  }
                }}
                className="relative px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 transition-all shadow-xs whitespace-nowrap active:scale-95 cursor-pointer"
                title={isArabic ? 'إضافة جهة اتصال محلية في سجلات الأونلاين' : 'Add Local Online Contact'}
              >
                <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                <span>{isArabic ? '+ جهة اتصال محلية' : '+ Local Contact'}</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (onOpenAddContactModal) {
                  onOpenAddContactModal();
                } else {
                  setIsAddContactOpen(true);
                }
              }}
              className="relative px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm hover:shadow whitespace-nowrap active:scale-95 cursor-pointer"
              title={isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}
            >
              <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
              <span>{isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Category View Filter: Friends vs Contacts vs All */}
      <div className="bg-slate-100/90 dark:bg-[#121721] p-1 rounded-2xl border border-slate-200/90 dark:border-zinc-800 grid grid-cols-3 gap-1 shadow-xs">
        <button
          type="button"
          onClick={() => setViewCategory('FRIENDS')}
          className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            viewCategory === 'FRIENDS'
              ? 'bg-white dark:bg-zinc-800 text-teal-700 dark:text-teal-300 shadow-xs border border-slate-200/60 dark:border-zinc-700'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          <Users className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate">{isArabic ? 'الأصدقاء' : 'Friends'}</span>
          <span
            className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
              viewCategory === 'FRIENDS'
                ? 'bg-teal-500/15 text-teal-700 dark:text-teal-300'
                : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
            }`}
          >
            {friendsCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setViewCategory('CONTACTS')}
          className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            viewCategory === 'CONTACTS'
              ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 shadow-xs border border-slate-200/60 dark:border-zinc-700'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          <User className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="truncate">{isArabic ? 'جهات الاتصال' : 'Contacts'}</span>
          <span
            className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
              viewCategory === 'CONTACTS'
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
            }`}
          >
            {localContactsCount}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setViewCategory('ALL')}
          className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${
            viewCategory === 'ALL'
              ? 'bg-white dark:bg-zinc-800 text-slate-900 dark:text-white shadow-xs border border-slate-200/60 dark:border-zinc-700'
              : 'text-slate-600 dark:text-zinc-400 hover:text-slate-900 dark:hover:text-zinc-200'
          }`}
        >
          <span className="truncate">{isArabic ? 'الكل' : 'All'}</span>
          <span
            className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono font-bold ${
              viewCategory === 'ALL'
                ? 'bg-slate-200 dark:bg-zinc-700 text-slate-900 dark:text-white'
                : 'bg-slate-200/80 dark:bg-zinc-800 text-slate-600 dark:text-zinc-400'
            }`}
          >
            {activeContacts.length}
          </span>
        </button>
      </div>

      {/* SEARCH BAR FOR CONTACTS */}
      <div className="relative">
        <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
        <input
          type="text"
          value={contactSearchQuery}
          onChange={(e) => setContactSearchQuery(e.target.value)}
          placeholder={t.searchContactsPlaceholder}
          className={`w-full ${isArabic ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none focus:border-emerald-500 shadow-xs`}
        />
        {contactSearchQuery && (
          <button
            onClick={() => setContactSearchQuery('')}
            className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-xs text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white`}
          >
            {t.cancel}
          </button>
        )}
      </div>

      {/* Grid of Contact Cards with Perfectly Fitted Mobile Proportions & Visible Arrows */}
      <div className="space-y-2.5">
        {contactsWithBalances.length === 0 ? (
          <div className="py-10 px-4 text-center rounded-2xl bg-white/60 dark:bg-[#121721]/40 border border-slate-200/90 dark:border-zinc-800 shadow-xs">
            {contactSearchQuery.trim() ? (
              <>
                <User className="w-8 h-8 text-slate-400 dark:text-zinc-600 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">{t.noContactsFound}</p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1">"{contactSearchQuery}"</p>
                {activeSyncMode !== 'ONLINE' && (
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenAddContactModal) {
                        onOpenAddContactModal();
                      } else {
                        setIsAddContactOpen(true);
                      }
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                    <span>{isArabic ? `إضافة "${contactSearchQuery.trim()}" كجهة اتصال` : `Add "${contactSearchQuery.trim()}" as Contact`}</span>
                  </button>
                )}
              </>
            ) : viewCategory === 'FRIENDS' ? (
              activeSyncMode === 'ONLINE' ? (
                <>
                  <Users className="w-8 h-8 text-teal-500/70 dark:text-teal-400/70 mx-auto mb-2 stroke-[1.5]" />
                  <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                    {isArabic ? 'لا يوجد أصدقاء موثقون بعد' : 'No verified friends yet'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                    {isArabic
                      ? 'أضف أصدقاءك بالمعرف الشخصي (@username) أو اقبل طلبات الصداقة للمزامنة الحية المتبادلة'
                      : 'Add friends via @username or accept incoming friend requests for mutual sync'}
                  </p>
                  {onOpenFriendRequests && (
                    <button
                      type="button"
                      onClick={onOpenFriendRequests}
                      className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                    >
                      <Users className="w-3.5 h-3.5 text-white stroke-[2.2]" />
                      <span>{isArabic ? 'فتح طلبات الصداقة والبحث' : 'Open Friend Requests & Search'}</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  <Users className="w-8 h-8 text-slate-400 dark:text-zinc-600 mx-auto mb-2 stroke-[1.5]" />
                  <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                    {isArabic ? 'الأصدقاء متاحون في وضع الأونلاين' : 'Friends available in Online Mode'}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                    {isArabic
                      ? 'وضع الأوفلاين مخصص لجهات الاتصال والديون الشخصية. انتقل إلى وضع الأونلاين للمزامنة مع الأصدقاء.'
                      : 'Offline mode is for local contacts. Switch to Online mode to sync with friends.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => setViewCategory('CONTACTS')}
                    className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-slate-200 dark:bg-zinc-800 hover:bg-slate-300 dark:hover:bg-zinc-700 text-slate-800 dark:text-zinc-200 text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                  >
                    <User className="w-3.5 h-3.5 stroke-[2]" />
                    <span>{isArabic ? 'عرض جهات الاتصال المحلية' : 'View Local Contacts'}</span>
                  </button>
                </>
              )
            ) : viewCategory === 'CONTACTS' ? (
              <>
                <User className="w-8 h-8 text-emerald-500/70 dark:text-emerald-400/70 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                  {isArabic ? 'لا توجد جهات اتصال محلية بعد' : 'No local contacts yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                  {isArabic
                    ? 'أضف جهة اتصال محلية لتسجيل معاملات خاصة بك دون الحاجة لربطها بحساب أونلاين'
                    : 'Add local contacts to record personal transactions without needing an online account'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenAddContactModal) {
                      onOpenAddContactModal();
                    } else {
                      setIsAddContactOpen(true);
                    }
                  }}
                  className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                >
                  <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                  <span>{isArabic ? 'إضافة جهة اتصال محلية' : 'Add Local Contact'}</span>
                </button>
              </>
            ) : activeSyncMode === 'ONLINE' ? (
              <>
                <User className="w-8 h-8 text-slate-400 dark:text-zinc-600 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                  {isArabic ? 'لا يوجد أصدقاء أو جهات اتصال بعد' : 'No friends or contacts yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                  {isArabic
                    ? 'أضف أصدقاءك بالمعرف (@username) أو أضف جهات اتصال محلية لتسجيل المعاملات'
                    : 'Add friends via @username or add local contacts to record transactions'}
                </p>
                <div className="mt-3 flex items-center justify-center gap-2 flex-wrap">
                  {onOpenFriendRequests && (
                    <button
                      type="button"
                      onClick={onOpenFriendRequests}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                    >
                      <Users className="w-3.5 h-3.5 text-white stroke-[2.2]" />
                      <span>{isArabic ? 'طلبات الصداقة' : 'Friend Requests'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (onOpenAddContactModal) {
                        onOpenAddContactModal();
                      } else {
                        setIsAddContactOpen(true);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                    <span>{isArabic ? '+ جهة اتصال محلية' : '+ Local Contact'}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <User className="w-8 h-8 text-slate-400 dark:text-zinc-600 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                  {isArabic ? 'لا توجد جهات اتصال بعد' : 'No contacts yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1">
                  {isArabic
                    ? 'أضف جهة اتصال جديدة لتسجيل المعاملات والديون المحلية'
                    : 'Add a new contact to record local debts & transactions'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (onOpenAddContactModal) {
                      onOpenAddContactModal();
                    } else {
                      setIsAddContactOpen(true);
                    }
                  }}
                  className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                >
                  <Plus className="w-3.5 h-3.5 text-white stroke-[2.5]" />
                  <span>{isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}</span>
                </button>
              </>
            )}
          </div>
        ) : (
          contactsWithBalances.map(({ contact, net, contactTxs }) => {
            const isExpanded = expandedContactId === contact.id;
            const isYouOwe = net.status === 'YOU_OWE';
            const isOwesYou = net.status === 'OWES_YOU';
            const isHasUnsettledDebt = contactTxs.some(
              (tx) =>
                !tx.settled &&
                !tx.isDirectCashflow &&
                tx.signedAmount !== 0 &&
                tx.status !== 'REJECTED'
            );
            const isSettled = net.status === 'SETTLED' && !isHasUnsettledDebt && Math.abs(contact.netBalanceUSD || 0) <= 0.01;

            return (
              <div
                key={contact.id}
                className={`rounded-2xl border transition-all duration-200 overflow-hidden bg-white dark:bg-[#121721]/80 shadow-xs ${
                  isExpanded
                    ? 'border-slate-300 dark:border-zinc-700 ring-1 ring-slate-200 dark:ring-zinc-700/30'
                    : 'border-slate-200/90 dark:border-zinc-800/80 hover:border-slate-300 dark:hover:border-zinc-700/80'
                }`}
              >
                {/* Card Header: Guaranteed Arrow Positioning & Mobile-Fitted Width */}
                <div
                  onClick={() => toggleExpand(contact.id)}
                  className="p-3 sm:p-3.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-zinc-850/40 transition-colors select-none"
                >
                  {/* Left: Avatar & Names (Strict min-w-0 flex-1 so right side never overflows) */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {(() => {
                      const prof = contact.username || contact.name ? storageService.getUserProfile(contact.username || contact.name) : null;
                      const effImg = contact.avatarImage || prof?.avatarImage;
                      const effColor = contact.avatarColor || prof?.avatarColor;
                      const isGrad = effColor && (effColor.includes('gradient') || effColor.includes('from-'));

                      return (
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 border border-slate-200/50 dark:border-zinc-750 overflow-hidden ${
                            effColor
                              ? (isGrad
                                  ? `bg-gradient-to-tr ${effColor} text-white`
                                  : `${effColor} ${effColor.includes('text-') ? '' : 'text-white'}`)
                              : 'bg-slate-100 border-slate-200 text-slate-700 dark:bg-zinc-850 dark:border-zinc-750 dark:text-zinc-200'
                          }`}
                        >
                          {effImg ? (
                            <img src={effImg} alt={contact.name} className="w-full h-full object-cover" />
                          ) : (
                            contact.name.charAt(0).toUpperCase()
                          )}
                        </div>
                      );
                    })()}
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5 truncate">
                        <span className="truncate">{contact.name}</span>
                        {isFriendContact(contact) ? (
                          <span className="text-[10px] font-bold text-teal-700 dark:text-teal-300 bg-teal-500/10 border border-teal-500/25 px-1.5 py-0.5 rounded-md flex-shrink-0">
                            {isArabic ? '👥 صديق' : 'Friend'}
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 px-1.5 py-0.5 rounded-md flex-shrink-0">
                            {isArabic ? '👤 جهة اتصال' : 'Contact'}
                          </span>
                        )}
                        <span className="text-[10px] text-slate-500 dark:text-zinc-500 font-normal flex-shrink-0">
                          ({contactTxs.length})
                        </span>
                      </h4>
                      <p className="text-[11px] font-medium text-slate-500 dark:text-zinc-400 mt-0.5 truncate">
                        {hideBalances ? '••••••' : net.humanReadableText}
                      </p>
                    </div>
                  </div>

                  {/* Right: Badge & Prominent Chevron Arrow (Always visible on all screen sizes!) */}
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    <div
                      className={`px-2 py-1 rounded-xl text-[11px] font-bold border flex items-center gap-1 font-mono whitespace-nowrap shadow-xs tabular-nums ${
                        isYouOwe
                          ? 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:border-amber-500/20'
                          : isOwesYou
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/20'
                          : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-850 dark:text-zinc-400 dark:border-zinc-750'
                      }`}
                    >
                      {isYouOwe && <ArrowUpRight className="w-3 h-3 text-amber-600 dark:text-amber-400 stroke-[2.2]" />}
                      {isOwesYou && <ArrowDownLeft className="w-3 h-3 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />}
                      {isSettled && <CheckCircle className="w-3 h-3 text-slate-500 dark:text-zinc-400" />}
                      <span>{hideBalances ? '••••' : net.shortSummary}</span>
                    </div>

                    {/* Arrow Button */}
                    <div
                      className="w-6 h-6 flex items-center justify-center text-slate-400 dark:text-zinc-500 hover:text-slate-700 dark:hover:text-zinc-300 rounded-lg transition-colors flex-shrink-0"
                      title={isExpanded ? t.hideDetails : t.showDetails}
                    >
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-slate-600 dark:text-zinc-300 stroke-[2.2]" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-slate-400 dark:text-zinc-500 stroke-[2]" />
                      )}
                    </div>
                  </div>
                </div>

                {/* INLINE EXPANDED BREAKDOWN (No Popups!) */}
                {isExpanded && (
                  <div className="px-3.5 pb-3.5 pt-2 border-t border-slate-200/90 dark:border-zinc-800/80 bg-slate-50/70 dark:bg-[#0E1117] space-y-3 animate-in fade-in-50 duration-150">
                    {/* Numbers: 2 for Debt (zeroed upon settlement) and 2 for Expenses & Returns */}
                    {(() => {
                      const isDebtSettled = Math.abs(net.netAmount) <= 0.001;
                      const activeDebtGiven = isDebtSettled ? 0 : net.totalGivenToYou;
                      const activeDebtPaid = isDebtSettled ? 0 : net.totalPaidByYou;

                      let cashflowIn = 0;
                      let cashflowOut = 0;
                      for (const tx of contactTxs) {
                        if (!tx || tx.status === 'REJECTED') continue;
                        const isDirect = Boolean(tx.isDirectCashflow || tx.flowType === 'INCOME' || tx.flowType === 'EXPENSE');
                        const isSettlement = Boolean(
                          tx.debtTransactionId ||
                          tx.id?.startsWith('tx-settle-') ||
                          (tx.originalTxId && tx.originalTxId.startsWith('tx-settle-')) ||
                          tx.subType === 'SETTLEMENT' ||
                          (tx.note && /سداد|تصفية/i.test(tx.note))
                        );
                        const curr = tx.originalCurrency || 'USD';
                        const rawAmt = Math.abs(tx.originalAmount !== undefined ? tx.originalAmount : (tx.signedAmount || 0));
                        const amtBase = convertToBase(rawAmt, curr);
                        const normSigned = tx.signedAmount || 0;

                        if (isDirect || isSettlement) {
                          if (normSigned > 0 || tx.flowType === 'INCOME') {
                            cashflowIn += amtBase;
                          } else {
                            cashflowOut += amtBase;
                          }
                        } else if (tx.settled) {
                          if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
                            for (const rep of tx.repaymentHistory) {
                              const repBase = convertToBase(rep.amount, curr);
                              const payerClean = cleanUsername(rep.payerUsername);
                              const myClean = cleanUsername(currentUsername);
                              if (payerClean && myClean && payerClean === myClean) {
                                cashflowOut += repBase;
                              } else {
                                cashflowIn += repBase;
                              }
                            }
                          } else {
                            if (normSigned > 0) {
                              cashflowOut += amtBase;
                            } else {
                              cashflowIn += amtBase;
                            }
                          }
                        }
                      }

                      return (
                        <div className="space-y-2.5 pt-1">
                          {/* 1. Debt Section (Zeroed upon settlement) */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                              <span className="flex items-center gap-1.5">
                                <Scale className="w-3.5 h-3.5 text-amber-500" />
                                <span>{isArabic ? 'الديون القائمة (يتم التصفير عند السداد)' : 'Active Debts (Zeroed upon settlement)'}</span>
                              </span>
                              {isDebtSettled && (
                                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-1.5 py-0.2 rounded-md">
                                  {isArabic ? 'مسوّى 0.00 ✓' : 'Settled 0.00 ✓'}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'كم أعطاك (أخذت منه):' : 'What he gave you (took from him):'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `+${formatCurrencyValue(activeDebtGiven, currencyCode, isArabic)}`}
                                </span>
                              </div>

                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'كم دفعت له (أخذ منك):' : 'What you paid him (took from you):'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-rose-600 dark:text-rose-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `-${formatCurrencyValue(activeDebtPaid, currencyCode, isArabic)}`}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* 2. Expenses and Returns Section */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                              <span className="flex items-center gap-1.5">
                                <TrendingUp className="w-3.5 h-3.5 text-blue-500" />
                                <span>{isArabic ? 'المصاريف والعوائد' : 'Expenses & Returns'}</span>
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'العوائد (دخل المحفظة):' : 'Returns (Cash Inflow):'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `+${formatCurrencyValue(cashflowIn, currencyCode, isArabic)}`}
                                </span>
                              </div>

                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'المصاريف (خرج من المحفظة):' : 'Expenses (Cash Outflow):'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-rose-600 dark:text-rose-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `-${formatCurrencyValue(cashflowOut, currencyCode, isArabic)}`}
                                </span>
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Actions Bar (Includes Edit Button!) */}
                    <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-200/80 dark:border-zinc-800/60 flex-wrap">
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={() => onOpenQuickInputForContact(contact.name, '+')}
                          className="py-1 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-850 dark:hover:bg-zinc-800 text-emerald-700 dark:text-emerald-400 border border-slate-200 dark:border-zinc-750 text-xs font-semibold transition-colors flex items-center gap-1"
                        >
                          <span>+</span>
                          <span>{isArabic ? 'استلمت (+)' : 'Got (+)'}</span>
                        </button>

                        <button
                          onClick={() => onOpenQuickInputForContact(contact.name, '-')}
                          className="py-1 px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-zinc-850 dark:hover:bg-zinc-800 text-rose-700 dark:text-rose-400 border border-slate-200 dark:border-zinc-750 text-xs font-semibold transition-colors flex items-center gap-1"
                        >
                          <span>-</span>
                          <span>{isArabic ? 'دفعت (-)' : 'Paid (-)'}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {/* Edit Person Button */}
                        <button
                          onClick={() => setContactToEdit(contact)}
                          className="py-1 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-850 dark:hover:bg-zinc-800 dark:text-zinc-300 border border-slate-200 dark:border-zinc-750 text-xs font-medium flex items-center gap-1 transition-colors"
                          title={t.editContact}
                        >
                          <Edit2 className="w-3 h-3 text-slate-500 dark:text-zinc-400" />
                          <span>{t.editPersonBtn}</span>
                        </button>

                        <button
                          onClick={() => onShareWhatsApp(contact, net)}
                          className="py-1 px-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 dark:bg-zinc-850 dark:hover:bg-zinc-800 dark:text-zinc-300 border border-slate-200 dark:border-zinc-750 text-xs font-medium flex items-center gap-1 transition-colors"
                          title={t.whatsappShare}
                        >
                          <Share2 className="w-3 h-3 text-slate-500 dark:text-zinc-400" />
                          <span>{isArabic ? 'واتساب' : 'WhatsApp'}</span>
                        </button>

                        {!isSettled ? (
                          <div className="flex items-center gap-1.5">
                            {(() => {
                              const hasPendingSettlement = contactTxs.some(
                                (t) =>
                                  t.pendingSettlement?.status === 'PENDING' ||
                                  (t.status === 'PENDING_APPROVAL' && (
                                    t.debtTransactionId ||
                                    (t.id && t.id.startsWith('tx-settle-')) ||
                                    (t.category === 'Loan & Repayment' && t.note && (t.note.includes('سداد') || t.note.includes('settle')))
                                  ))
                              );
                              if (hasPendingSettlement && isYouOwe && activeSyncMode === 'ONLINE') {
                                return (
                                  <div
                                    className="py-1 px-2.5 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1 select-none"
                                    title={isArabic ? 'طلب السداد قيد المراجعة وبانتظار موافقة الدائن' : 'Settlement request pending creditor approval'}
                                  >
                                    <Clock className="w-3 h-3 text-amber-500 animate-pulse" />
                                    <span>{isArabic ? 'طلب السداد قيد الانتظار ⏳' : 'Settlement Pending ⏳'}</span>
                                  </div>
                                );
                              }
                              return (
                                <button
                                  onClick={() => setSettleTarget({ contact, netBalance: net })}
                                  className="py-1 px-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-bold border border-slate-900 dark:border-zinc-200 text-xs flex items-center gap-1 transition-colors shadow-xs"
                                >
                                  <CheckCircle className="w-3 h-3 stroke-[2.5]" />
                                  <span>{t.settleBtn}</span>
                                </button>
                              );
                            })()}

                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5">
                            {onArchiveContact && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onArchiveContact(contact.id);
                                }}
                                className="py-1 px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 font-bold text-xs flex items-center gap-1 transition-all shadow-xs cursor-pointer active:scale-95"
                                title={isArabic ? 'نقل الحساب المسوى إلى غرفة الأرشيف' : 'Move settled contact to Archive Room'}
                              >
                                <Archive className="w-3 h-3 stroke-[2.2]" />
                                <span>{isArabic ? 'أرشفة' : 'Archive'}</span>
                              </button>
                            )}
                            {(activeSyncMode !== 'ONLINE' || isLocalContact(contact) || Boolean(contact.isOnlineLocal)) && onDeleteContact && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setContactToDelete(contact);
                                }}
                                className="py-1 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 font-bold text-xs flex items-center gap-1 transition-all shadow-xs cursor-pointer active:scale-95"
                                title={isArabic ? 'حذف جهة الاتصال نهائياً' : 'Delete Contact Permanently'}
                              >
                                <Trash2 className="w-3 h-3 stroke-[2.2]" />
                                <span>{isArabic ? 'حذف' : 'Delete'}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Inline list of recent transactions */}
                    {contactTxs.length > 0 && (
                      <div className="pt-2 border-t border-slate-200/80 dark:border-zinc-800/60">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-500 block mb-1.5">
                          {t.inlineRecentActivity}
                        </span>
                        <div className="space-y-1.5">
                          {contactTxs.slice(0, 4).map((tx) => {
                            const isCredit = tx.signedAmount >= 0;
                            const translatedCat = translateCategory(tx.category, lang);

                            return (
                              <div
                                key={tx.id}
                                className="p-2 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800/80 flex items-center justify-between text-xs shadow-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <span className="font-medium text-slate-800 dark:text-zinc-200 block truncate">
                                    {tx.note || translatedCat}
                                  </span>
                                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    {tx.settled ? (
                                      <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300">
                                        <CheckCircle className="w-2.5 h-2.5 stroke-[2.5]" />
                                        <span>{isArabic ? 'مسدد بالكامل ✓' : 'Settled ✓'}</span>
                                      </span>
                                    ) : (
                                      <span
                                        className={`text-[9px] px-1.5 py-0.5 rounded font-medium border ${
                                          isCredit
                                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-zinc-850 dark:text-emerald-400 dark:border-zinc-750'
                                            : 'bg-rose-50 text-rose-700 border-rose-200/70 dark:bg-zinc-850 dark:text-rose-400 dark:border-zinc-750'
                                        }`}
                                      >
                                        {getPaymentMethodPhrase(tx.flowType || isCredit, tx.originalCurrency || 'USD', isArabic)}
                                      </span>
                                    )}

                                    {!tx.settled && tx.remainingAmount !== undefined && tx.remainingAmount < (tx.originalAmount ?? Math.abs(tx.signedAmount)) && (
                                      <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-700 border-amber-500/30 dark:text-amber-300">
                                        <span>{isArabic ? 'سداد جزئي' : 'Partially Repaid'}</span>
                                        <span className="font-normal text-[8px] opacity-80">
                                          ({isArabic ? 'المتبقي: ' : 'Rem: '}{formatRawInCurrency(tx.remainingAmount, tx.originalCurrency || currencyCode, isArabic)})
                                        </span>
                                      </span>
                                    )}

                                    <span className="text-[10px] text-slate-500 dark:text-zinc-500 font-medium">
                                      {formatLocalDate(tx.date, isArabic)}
                                      {tx.settledAt && (
                                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold mr-1">
                                          {' • '}{isArabic ? 'سُدد: ' : 'Settled: '}{formatLocalDateTime(tx.settledAt, isArabic)}
                                        </span>
                                      )}
                                      {' • '}{(tx.reasons && tx.reasons.length > 0 ? tx.reasons : [translatedCat]).map((r) => translateCategory(r, lang)).join(', ')}
                                    </span>
                                    {tx.settlementRateType && (
                                      <span
                                        className={`inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                                          tx.settlementRateType === 'FIXED_AT_CREATION'
                                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                            : 'bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/30'
                                        }`}
                                      >
                                        <span>{tx.settlementRateType === 'FIXED_AT_CREATION' ? '🔒' : '📈'}</span>
                                        <span>
                                          {tx.settlementRateType === 'FIXED_AT_CREATION'
                                            ? (isArabic ? 'سعر مثبت' : 'Fixed Rate')
                                            : (isArabic ? 'سعر عائم' : 'Floating Rate')}
                                        </span>
                                      </span>
                                    )}
                                    {tx.dueDate && !tx.settled && tx.signedAmount !== 0 && (() => {
                                      const dueInfo = getRemainingTimeText(tx.dueDate, isArabic);
                                      return (
                                        <span className={`inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border ${dueInfo.badgeColor}`}>
                                          <Clock className="w-2.5 h-2.5" />
                                          <span>{dueInfo.text}</span>
                                        </span>
                                      );
                                    })()}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 flex-shrink-0">
                                  <a
                                    href={generateTransactionWhatsAppUrl(tx, contact.name, isArabic)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    title={isArabic ? 'مشاركة المعاملة عبر واتساب' : 'Share via WhatsApp'}
                                    className="p-1 text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors rounded hover:bg-slate-100 dark:hover:bg-zinc-800"
                                  >
                                    <Share2 className="w-3.5 h-3.5" />
                                  </a>
                                  <span
                                    className={`font-mono font-bold text-xs tabular-nums ${
                                      tx.settled
                                        ? 'text-slate-400 dark:text-zinc-500 line-through'
                                        : isCredit
                                        ? 'text-emerald-600 dark:text-emerald-400'
                                        : 'text-rose-600 dark:text-rose-400'
                                    }`}
                                  >
                                    {isCredit ? '+' : '-'}
                                    {tx.originalAmount && tx.originalCurrency
                                      ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                                      : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                                  </span>
                                </div>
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
          })
        )}
      </div>

      {/* Settle Confirmation Modal */}
      <SettleConfirmModal
        isOpen={!!settleTarget}
        contact={settleTarget?.contact || null}
        netBalance={settleTarget?.netBalance || null}
        currencyCode={currencyCode}
        lang={lang}
        currentUsername={currentUsername}
        activeSyncMode={activeSyncMode}
        walletCash={walletCash}
        walletCurrency={walletCurrency}
        onClose={() => setSettleTarget(null)}
        onConfirm={(customAmount) => {
          if (settleTarget) {
            onQuickSettle(settleTarget.contact, settleTarget.netBalance, customAmount);
            setSettleTarget(null);
          }
        }}
      />

      {/* Edit Person Details Modal */}
      <EditContactModal
        isOpen={!!contactToEdit}
        contact={contactToEdit}
        onClose={() => setContactToEdit(null)}
        onSaveContact={(updated) => {
          onUpdateContact(updated);
          setContactToEdit(null);
        }}
        lang={lang}
        activeSyncMode={activeSyncMode}
      />

      {/* Delete Contact Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={Boolean(contactToDelete)}
        onClose={() => setContactToDelete(null)}
        onConfirm={() => {
          if (contactToDelete && onDeleteContact) {
            onDeleteContact(contactToDelete.id);
          }
          setContactToDelete(null);
        }}
        lang={lang}
        itemTitle={contactToDelete?.name}
        customTitle={isArabic ? 'تأكيد حذف جهة الاتصال' : 'Confirm Delete Contact'}
        customMessage={
          isArabic
            ? `هل أنت متأكد من رغبتك في حذف جهة الاتصال "${contactToDelete?.name}" نهائياً من سجلاتك؟ سيتم إزالة كافة معاملاتها نهائياً.`
            : `Are you sure you want to permanently delete "${contactToDelete?.name}"? All associated transactions will be removed.`
        }
        confirmBtnText={isArabic ? 'نعم، احذف نهائياً' : 'Yes, Delete'}
      />

      {/* Add Contact Modal */}
      {onAddContact && (
        <AddContactModal
          isOpen={isAddContactOpen}
          onClose={() => setIsAddContactOpen(false)}
          onAddContact={(newC) => {
            onAddContact(newC);
            setIsAddContactOpen(false);
            setContactSearchQuery('');
          }}
          lang={lang}
          mode={activeSyncMode}
          existingContactNames={activeContacts.filter(isLocalContact).map((c) => c.name)}
          initialName={contactSearchQuery.trim()}
        />
      )}
    </div>
  );
};
