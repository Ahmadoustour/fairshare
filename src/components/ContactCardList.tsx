import React, { useState, useMemo, useEffect, useDeferredValue } from 'react';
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
  UserMinus,
  Scale,
  TrendingUp,
  Loader2,
} from 'lucide-react';
import { Contact, Transaction, NetBalance, CurrencyCode } from '../types';
import {
  formatCurrencyValue,
  formatRawInCurrency,
  getTransactionTermBadge,
  convertForTransaction,
  getExchangeRatesRevision,
  subscribeExchangeRates,
} from '../utils/currencyRates';
import { getRemainingTimeText } from '../services/notificationService';
import { Language, TRANSLATIONS, translateCategory, translateServerMessage } from '../utils/translations';
import { SettleConfirmModal, RepaymentPaymentMeta } from './SettleConfirmModal';
import { EditContactModal } from './EditContactModal';
import { AddContactModal } from './AddContactModal';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { formatLocalDate, formatLocalDateTime } from '../utils/dateUtils';
import { generateTransactionWhatsAppUrl } from '../utils/smartParser';
import {
  isTransactionAssociatedWithContact,
  calculateContactDebtMetrics,
  isFriendContact,
  isLocalContact,
  getNormalizedSignedAmount,
  getRepaymentCreditInDebtCurrency,
  ContactsViewCategory,
  CONTACTS_VIEW_TAB_STORAGE_KEY,
  deduplicateContactsForCategory,
  filterContactsForTab,
  hasTransactionDueDate,
  getTransactionCashflowKind,
  isDebtTransaction,
  isUndatedConfirmedCashflow,
  isTransactionSettled,
  isTransactionUnsettled,
  getRecordedTransactionNoteText,
  getTransactionCancelOrRejectDisplay,
} from '../utils/debtMatching';
import { matchesContact } from '../utils/searchUtils';
import { storageService } from '../services/storageService';
import { apiService } from '../services/apiService';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveContactAvatar } from '../utils/avatarColors';
import { ContactCardsSkeleton } from './Skeletons';

interface ContactCardListProps {
  contacts: Contact[];
  transactions: Transaction[];
  currencyCode: CurrencyCode;
  lang: Language;
  onQuickSettle: (contact: Contact, netBalance: NetBalance, customAmount?: number, paymentMeta?: RepaymentPaymentMeta) => Promise<{ ok: boolean; error?: string } | void> | void;
  onShareWhatsApp: (contact: Contact, netBalance: NetBalance) => void;
  onOpenQuickInputForContact: (contactName: string, defaultSign: '+' | '-', contactId?: string, isFriend?: boolean) => void;
  onUpdateContact: (updatedContact: Contact) => void;
  onAddContact?: (newContact: { name: string; phone?: string; notes?: string; avatarColor?: string; avatarImage?: string }) => void;
  onOpenAddContactModal?: () => void;
  onArchiveContact?: (id: string) => void | boolean | { ok: boolean; error?: string } | Promise<void | boolean | { ok: boolean; error?: string }>;
  onDeleteContact?: (id: string) => void | Promise<void | { ok: boolean; error?: string }>;
  onUnfriendPeer?: (contact: Contact) => Promise<{ success: boolean; error?: string; blockers?: any } | void> | void;
  onOpenFriendRequests?: () => void;
  friendRequestsCount?: number;
  hideBalances?: boolean;
  activeSyncMode?: 'ONLINE';
  currentUsername?: string;
  currentAccountName?: string;
  currentUserEmail?: string;
  currentUserId?: string;
  currentAccountId?: string;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
  viewCategory?: ContactsViewCategory;
  onViewCategoryChange?: (category: ContactsViewCategory) => void;
  initialExpandedContactId?: string | null;
  unfriendedPeers?: string[];
  isLoading?: boolean;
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
  onDeleteContact,
  onUnfriendPeer,
  onOpenFriendRequests,
  friendRequestsCount = 0,
  hideBalances = false,
  activeSyncMode = 'ONLINE',
  currentUsername,
  currentAccountName,
  currentUserEmail,
  currentUserId,
  currentAccountId,
  walletCash,
  walletCurrency,
  viewCategory: controlledViewCategory,
  onViewCategoryChange,
  initialExpandedContactId = null,
  unfriendedPeers = [],
  isLoading = false,
}) => {
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];

  const [ratesRevision, setRatesRevision] = useState<number>(() => getExchangeRatesRevision());
  useEffect(() => {
    return subscribeExchangeRates(() => {
      setRatesRevision(getExchangeRatesRevision());
    });
  }, []);

  // Search state for contacts
  const [contactSearchQuery, setContactSearchQuery] = useState('');
  const deferredContactSearchQuery = useDeferredValue(contactSearchQuery);
  const CONTACTS_PAGE_SIZE = 30;
  const [visibleContactsCount, setVisibleContactsCount] = useState(CONTACTS_PAGE_SIZE);
  const [serverSearchContacts, setServerSearchContacts] = useState<Contact[]>([]);
  const [isSearchingServerContacts, setIsSearchingServerContacts] = useState(false);

  // Track expanded contact
  const [expandedContactId, setExpandedContactId] = useState<string | null>(initialExpandedContactId);

  // Settle confirmation modal
  const [settleTarget, setSettleTarget] = useState<{
    contact: Contact;
    netBalance: NetBalance;
  } | null>(null);

  // Edit contact modal
  const [contactToEdit, setContactToEdit] = useState<Contact | null>(null);

  // Add contact modal
  const [isAddContactOpen, setIsAddContactOpen] = useState(false);

  // Delete contact confirmation modal
  const [contactToDelete, setContactToDelete] = useState<Contact | null>(null);

  // Mutual unfriend confirmation modal
  const [friendToUnfriend, setFriendToUnfriend] = useState<Contact | null>(null);
  const [unfriendSubmitting, setUnfriendSubmitting] = useState(false);
  const [unfriendError, setUnfriendError] = useState<string | null>(null);
  const [archivingContactId, setArchivingContactId] = useState<string | null>(null);

  useEffect(() => {
    if (!friendToUnfriend) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (unfriendSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        setFriendToUnfriend(null);
        setUnfriendError(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [friendToUnfriend, unfriendSubmitting]);

  // Category view filter: 2 distinct tabs - Friends only vs Contacts only
  const [internalViewCategory, setInternalViewCategory] = useState<ContactsViewCategory>(() => {
    try {
      const saved = localStorage.getItem(CONTACTS_VIEW_TAB_STORAGE_KEY);
      if (saved === 'FRIENDS' || saved === 'CONTACTS') return saved;
    } catch {}
    return activeSyncMode === 'ONLINE' ? 'FRIENDS' : 'CONTACTS';
  });

  const viewCategory = controlledViewCategory ?? internalViewCategory;

  const handleSelectCategory = (cat: ContactsViewCategory) => {
    setInternalViewCategory(cat);
    try {
      localStorage.setItem(CONTACTS_VIEW_TAB_STORAGE_KEY, cat);
    } catch {}
    onViewCategoryChange?.(cat);
  };

  useEffect(() => {
    setServerSearchContacts([]);
    setIsSearchingServerContacts(false);
    setVisibleContactsCount(CONTACTS_PAGE_SIZE);
  }, [currentAccountId, currentUserId]);

  useEffect(() => {
    setVisibleContactsCount(CONTACTS_PAGE_SIZE);
  }, [viewCategory, deferredContactSearchQuery]);

  useEffect(() => {
    const q = deferredContactSearchQuery.trim();
    if (activeSyncMode !== 'ONLINE' || q.length < 1) {
      setServerSearchContacts([]);
      setIsSearchingServerContacts(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setIsSearchingServerContacts(true);
      try {
        const res = await apiService.searchContacts({
          userId: currentUserId,
          accountId: currentAccountId,
          q,
          limit: 30,
          isArchived: false,
          isFriend: viewCategory === 'FRIENDS',
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setServerSearchContacts(res.success && Array.isArray(res.items) ? (res.items as Contact[]) : []);
        }
      } catch {
        if (!controller.signal.aborted) setServerSearchContacts([]);
      } finally {
        if (!controller.signal.aborted) setIsSearchingServerContacts(false);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [deferredContactSearchQuery, activeSyncMode, currentUserId, currentAccountId, viewCategory]);

  const mergedSourceContacts = useMemo(() => {
    if (!deferredContactSearchQuery.trim() || serverSearchContacts.length === 0) return contacts;
    const seen = new Set(contacts.map((c) => c.id));
    const extras = serverSearchContacts.filter((c) => c && c.id && !c.isArchived && !seen.has(c.id));
    return extras.length > 0 ? [...contacts, ...extras] : contacts;
  }, [contacts, serverSearchContacts, deferredContactSearchQuery]);

  const activeContacts = useMemo(
    () => deduplicateContactsForCategory(mergedSourceContacts, transactions, currentUsername, DEFAULT_AVATAR_COLOR, unfriendedPeers),
    [mergedSourceContacts, transactions, currentUsername, unfriendedPeers]
  );

  const friendsCount = useMemo(() => {
    return activeContacts.filter(isFriendContact).length;
  }, [activeContacts]);

  const localContactsCount = useMemo(() => {
    return activeContacts.filter(isLocalContact).length;
  }, [activeContacts]);

  const toggleExpand = (contactId: string) => {
    setExpandedContactId((prev) => (prev === contactId ? null : contactId));
  };

  // Pre-compute balances once per contact/transaction change so typing in search never recalculates debt metrics
  const allContactsWithBalancesById = useMemo(() => {
    const map = new Map<string, { contact: Contact; net: NetBalance; contactTxs: Transaction[] }>();
    for (const contact of activeContacts) {
      if (!contact || !contact.id || !contact.name) continue;
      const contactTxs = (transactions || [])
        .filter(
          (tx) =>
            tx &&
            tx.id &&
            isTransactionAssociatedWithContact(tx, contact, currentUsername, currentUserId)
        )
        .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

      let netAmount = contact.netBalanceUSD ?? 0;
      let totalGiven = contact.totalGivenUSD ?? 0;
      let totalPaid = contact.totalPaidUSD ?? 0;

      // Authoritatively calculate from active confirmed debt transactions
      const metrics = calculateContactDebtMetrics(contact, transactions, currentUsername, currentUserId);
      if (contactTxs.length > 0) {
        netAmount = metrics.netBalanceUSD;
        totalGiven = metrics.totalGivenUSD;
        totalPaid = metrics.totalPaidUSD;
      } else if (Math.abs(metrics.netBalanceUSD) > 0.001 || Math.abs(netAmount) < 0.001) {
        netAmount = metrics.netBalanceUSD;
        totalGiven = metrics.totalGivenUSD;
        totalPaid = metrics.totalPaidUSD;
      }

      const formattedAbs = formatCurrencyValue(Math.abs(netAmount), currencyCode, isArabic);

      let status: 'YOU_OWE' | 'OWES_YOU' | 'SETTLED' = 'SETTLED';
      let humanReadableText = '';
      let shortSummary = isArabic ? 'مسوّى 0.00 ✓' : 'Settled 0.00 ✓';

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

      map.set(contact.id, { contact, net, contactTxs });
    }
    return map;
  }, [activeContacts, transactions, currencyCode, isArabic, t, currentUsername, currentUserId, ratesRevision]);

  // Filter contacts based on category view filter and deferred search query
  const filteredContacts = useMemo(
    () => filterContactsForTab(activeContacts, viewCategory, deferredContactSearchQuery, matchesContact),
    [activeContacts, viewCategory, deferredContactSearchQuery]
  );

  const contactsWithBalances = useMemo(() => {
    const result: { contact: Contact; net: NetBalance; contactTxs: Transaction[] }[] = [];
    for (const contact of filteredContacts) {
      if (!contact || !contact.id || !contact.name) continue;
      const entry = allContactsWithBalancesById.get(contact.id);
      if (entry) result.push(entry);
    }
    return result;
  }, [filteredContacts, allContactsWithBalancesById]);

  const visibleContactsWithBalances = useMemo(
    () => (deferredContactSearchQuery.trim() ? contactsWithBalances : contactsWithBalances.slice(0, visibleContactsCount)),
    [contactsWithBalances, deferredContactSearchQuery, visibleContactsCount]
  );

  return (
    <div className="space-y-3.5">
      {/* Toolbar: Action Buttons + Category Switcher (Stacked on Mobile, Inline on Tablet/Desktop) */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5 md:gap-3">
        {/* Action Buttons: Friend Requests & Add Contact */}
        <div className={`order-1 md:order-2 grid gap-2 flex-shrink-0 ${activeSyncMode === 'ONLINE' && onOpenFriendRequests ? 'grid-cols-2 md:flex md:items-center' : 'grid-cols-1 md:flex md:items-center'}`}>
          {activeSyncMode === 'ONLINE' ? (
            <>
              {onOpenFriendRequests && (
                <button
                  onClick={onOpenFriendRequests}
                  className="relative px-3 md:px-3.5 py-2 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/25 text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs whitespace-nowrap active:scale-95 cursor-pointer"
                  title={isArabic ? 'طلبات الصداقة' : 'Friend Requests'}
                >
                  <Plus className="w-3.5 h-3.5 text-blue-700 dark:text-blue-300 stroke-[2.5]" />
                  <span>{isArabic ? 'طلبات الصداقة' : 'Friend Requests'}</span>
                  {friendRequestsCount > 0 && (
                    <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[10px] font-bold flex items-center justify-center font-mono animate-pulse">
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
                className="relative px-3 md:px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs whitespace-nowrap active:scale-95 cursor-pointer"
                title={isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}
              >
                <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 stroke-[2.5]" />
                <span>{isArabic ? 'جهة اتصال' : 'Contact'}</span>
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
              className="relative px-3 md:px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-xs font-bold flex items-center justify-center gap-1.5 transition-all shadow-xs whitespace-nowrap active:scale-95 cursor-pointer"
              title={isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}
            >
              <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 stroke-[2.5]" />
              <span>{isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}</span>
            </button>
          )}
        </div>

        {/* Category View Filter: Friends Only vs Contacts Only */}
        {true && (
          <div className="order-2 md:order-1 bg-slate-100/90 dark:bg-[#121721] p-1.5 rounded-2xl border border-slate-200/90 dark:border-zinc-800 grid grid-cols-2 gap-1.5 shadow-xs md:min-w-[300px] lg:min-w-[340px]">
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
        )}
      </div>

      {/* SEARCH BAR FOR CONTACTS */}
      <div className="relative">
        <Search className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 dark:text-zinc-400`} />
        <input
          type="text"
          value={contactSearchQuery}
          onChange={(e) => setContactSearchQuery(e.target.value)}
          placeholder={t.searchContactsPlaceholder}
          className={`w-full ${isArabic ? 'pr-10 pl-4' : 'pl-10 pr-4'} py-2.5 bg-white dark:bg-[#121721] border border-slate-200/90 dark:border-zinc-800 rounded-xl text-xs sm:text-sm text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none ${
            viewCategory === 'FRIENDS' ? 'focus:border-blue-500' : 'focus:border-emerald-500'
          } shadow-xs`}
        />
        {contactSearchQuery && (
          <button
            onClick={() => setContactSearchQuery('')}
            className={`absolute ${isArabic ? 'left-3' : 'right-3'} top-1/2 -translate-y-1/2 text-xs text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white`}
          >
            {isArabic ? 'مسح البحث' : 'Clear'}
          </button>
        )}
      </div>

      {/* Grid of Contact Cards (1 column on Mobile, 2 balanced columns on Tablet & Desktop) */}
      <div className={contactsWithBalances.length === 0 ? '' : 'grid grid-cols-1 md:grid-cols-2 gap-2.5 md:gap-3.5 items-start'}>
        {isLoading && contacts.length === 0 && contactsWithBalances.length === 0 && !contactSearchQuery.trim() ? (
          <ContactCardsSkeleton count={4} />
        ) : contactsWithBalances.length === 0 ? (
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
                    className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25 text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-300 stroke-[2.5]" />
                    <span>{isArabic ? `إضافة "${contactSearchQuery.trim()}" كجهة اتصال` : `Add "${contactSearchQuery.trim()}" as Contact`}</span>
                  </button>
                )}
              </>
            ) : activeSyncMode === 'ONLINE' && viewCategory === 'FRIENDS' ? (
              // Empty State for Friends View Tab in ONLINE mode
              <>
                <Users className="w-8 h-8 text-blue-500/70 dark:text-blue-400/70 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                  {isArabic ? 'لا يوجد أصدقاء موثقون بعد' : 'No verified friends yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                  {isArabic
                    ? 'أضف أصدقاءك باسم المستخدم (@username) أو اقبل طلبات الصداقة للمزامنة الحية المتبادلة'
                    : 'Add your friends via username (@username) or accept friend requests for live mutual sync'}
                </p>
                {onOpenFriendRequests && (
                  <button
                    type="button"
                    onClick={onOpenFriendRequests}
                    className="mt-3 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                  >
                    <Users className="w-3.5 h-3.5 text-white stroke-[2.2]" />
                    <span>{isArabic ? 'فتح طلبات الصداقة والبحث' : 'Open Friend Requests & Search'}</span>
                  </button>
                )}
              </>
            ) : (
              // Empty State for Contacts
              <>
                <User className="w-8 h-8 text-emerald-500/70 dark:text-emerald-400/70 mx-auto mb-2 stroke-[1.5]" />
                <p className="text-sm font-semibold text-slate-800 dark:text-zinc-300">
                  {isArabic ? 'لا توجد جهات اتصال بعد' : 'No contacts yet'}
                </p>
                <p className="text-xs text-slate-500 dark:text-zinc-500 mt-1 max-w-sm mx-auto">
                  {isArabic
                    ? 'أضف جهة اتصال لتسجيل معاملات خاصة بك دون الحاجة لربطها بحساب أونلاين'
                    : 'Add contacts to record personal transactions without needing an online account'}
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
          visibleContactsWithBalances.map(({ contact, net, contactTxs }) => {
            const isExpanded = expandedContactId === contact.id;
            const isYouOwe = net.status === 'YOU_OWE';
            const isOwesYou = net.status === 'OWES_YOU';
            const isHasPendingOrUnsettled = contactTxs.some(
              (tx) =>
                tx &&
                tx.status !== 'REJECTED' &&
                tx.status !== 'CANCELLED' &&
                !tx.canceledBy &&
                (tx.status === 'PENDING_APPROVAL' ||
                  tx.status === 'PENDING' ||
                  tx.pendingSettlement?.status === 'PENDING' ||
                  tx.pendingAmountModification?.status === 'PENDING' ||
                  tx.pendingExtension?.status === 'PENDING' ||
                  isTransactionUnsettled(tx))
            );
            const isSettled = net.status === 'SETTLED' && !isHasPendingOrUnsettled && Math.abs(contact.netBalanceUSD || 0) <= 0.01;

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
                  className="p-3 sm:p-3.5 flex items-center justify-between gap-2 cursor-pointer hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors select-none"
                >
                  {/* Left: Avatar & Names (Strict min-w-0 flex-1 so right side never overflows) */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    {(() => {
                      const resolvedAvatar = resolveContactAvatar(contact, (u) => storageService.getUserProfile(u));
                      const effImg = resolvedAvatar.avatarImage;
                      const effColor = resolvedAvatar.avatarColor;

                      return (
                        <div
                          className={`w-9 h-9 rounded-xl flex items-center justify-center text-xs font-bold shadow-xs flex-shrink-0 border border-slate-200/50 dark:border-slate-700/60 overflow-hidden ${
                            effColor
                              ? `${getAvatarBgClass(effColor)} ${effColor.includes('text-') ? '' : 'text-white'}`
                              : 'bg-slate-100 border-slate-200 text-slate-700 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-200'
                          }`}
                        >
                          {effImg ? (
                            <img src={effImg} alt={contact.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                          ) : (
                            resolvedAvatar.initial
                          )}
                        </div>
                      );
                    })()}
                    <div className="min-w-0 flex-1">
                      <h4 className="text-sm font-semibold text-slate-900 dark:text-zinc-100 flex items-center gap-1.5 truncate">
                        <span className="truncate">{contact.name}</span>
                        <span className="text-[10px] text-slate-500 dark:text-zinc-500 font-normal flex-shrink-0">
                          ({contactTxs.length})
                        </span>
                      </h4>
                    </div>
                  </div>

                  {/* Right: Badge & Prominent Chevron Arrow (Always visible on all screen sizes!) */}
                  <div className="flex items-center gap-1.5 flex-shrink-0">
                    {Boolean(net.shortSummary) && (
                      <div
                        className={`px-2 py-1 rounded-xl text-[11px] font-bold border flex items-center gap-1 font-mono whitespace-nowrap shadow-xs tabular-nums ${
                          isYouOwe
                            ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                            : isOwesYou
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                            : 'bg-emerald-500/10 text-emerald-700 border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/25'
                        }`}
                      >
                        {isYouOwe && <ArrowUpRight className="w-3 h-3 text-rose-600 dark:text-rose-400 stroke-[2.2]" />}
                        {isOwesYou && <ArrowDownLeft className="w-3 h-3 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />}
                        {isSettled && <CheckCircle className="w-3 h-3 text-emerald-600 dark:text-emerald-400 stroke-[2.2]" />}
                        <span>{hideBalances ? '••••' : net.shortSummary}</span>
                      </div>
                    )}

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
                      const isDebtSettled = Math.abs(net.netAmount) <= 0.001 && (net.totalGivenToYou ?? 0) <= 0.001 && (net.totalPaidByYou ?? 0) <= 0.001;
                      const activeDebtGiven = isDebtSettled ? 0 : net.totalGivenToYou;
                      const activeDebtPaid = isDebtSettled ? 0 : net.totalPaidByYou;

                      let cashflowIn = 0;
                      let cashflowOut = 0;
                      for (const tx of contactTxs) {
                        if (
                          !tx ||
                          tx.status === 'REJECTED' ||
                          tx.status === 'CANCELLED' ||
                          Boolean(tx.canceledBy) ||
                          tx.status === 'PENDING_APPROVAL' ||
                          tx.status === 'PENDING'
                        ) {
                          continue;
                        }

                        // Strict Invariant: Only genuine expenses and returns belong in "المصاريف والعوائد"!
                        // Regular debts (قرض / سلفة / دين عادي) strictly belong to the Debts section and NEVER transfer to expenses or returns when settled.
                        const cfKind = getTransactionCashflowKind(tx);
                        if (!cfKind && !tx.isDirectCashflow) {
                          continue;
                        }

                        const isDated = hasTransactionDueDate(tx);
                        const curr = tx.originalCurrency || 'USD';
                        const rawAmt = Math.abs(tx.originalAmount !== undefined ? tx.originalAmount : (tx.signedAmount || 0));
                        const amtBase = convertForTransaction(tx, rawAmt, curr, 'USD');
                        const normSigned = tx.signedAmount || 0;
                        const isExpKind = cfKind === 'EXPENSE' || (!cfKind && normSigned < 0);

                        // 1. Deferred transactions with due dates (مصاريف أو عوائد بأجل):
                        // Invariant: Do NOT count in cashflow (Returns / Expenses) before actual collection or payment!
                        // The expiration of the due date / timer does NOT count as collection or payment.
                        // While unsettled, they belong strictly in Active Debts (دين لك / دين عليك).
                        if (isDated) {
                          if (Array.isArray(tx.repaymentHistory) && tx.repaymentHistory.length > 0) {
                            for (const rep of tx.repaymentHistory) {
                              const repAmt = getRepaymentCreditInDebtCurrency(rep, curr as CurrencyCode, tx);
                              const repBase = convertForTransaction(tx, repAmt, curr as CurrencyCode, 'USD');
                              if (isExpKind) {
                                cashflowOut += repBase;
                              } else {
                                cashflowIn += repBase;
                              }
                            }
                          } else if (isTransactionSettled(tx)) {
                            if (isExpKind) {
                              cashflowOut += amtBase;
                            } else {
                              cashflowIn += amtBase;
                            }
                          }
                          // If unsettled with no repayments: 0 cashflow impact!
                          continue;
                        }

                        // 2. Immediate/confirmed undated cashflows (مصاريف وعوائد من دون أجل - مباشر وطلبات مؤكدة):
                        if (isExpKind) {
                          cashflowOut += amtBase;
                        } else if (cfKind === 'INCOME' || (!cfKind && normSigned > 0)) {
                          cashflowIn += amtBase;
                        }
                      }

                      return (
                        <div className="space-y-2.5 pt-1">
                          {/* 1. Debt Section (Zeroed upon settlement) */}
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-zinc-300">
                              <span className="flex items-center gap-1.5">
                                <Scale className="w-3.5 h-3.5 text-amber-500" />
                                <span>{isArabic ? 'الديون القائمة' : 'Active Debts'}</span>
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'دين عليك' : 'Debt You Owe'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-rose-600 dark:text-rose-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `+${formatCurrencyValue(activeDebtGiven, currencyCode, isArabic)}`}
                                </span>
                              </div>

                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'دين لك' : 'Debt Owed to You'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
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
                                <span>{isArabic ? 'المصاريف والعوائد' : 'Expenses & Income'}</span>
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'عوائد' : 'Income'}
                                </span>
                                <span className="text-xs sm:text-sm font-bold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                                  {hideBalances ? '••••' : `+${formatCurrencyValue(cashflowIn, currencyCode, isArabic)}`}
                                </span>
                              </div>

                              <div className="p-2.5 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800 shadow-xs">
                                <span className="text-[10px] font-medium text-slate-500 dark:text-zinc-400 block mb-0.5 truncate">
                                  {isArabic ? 'مصاريف' : 'Expenses'}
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
                          onClick={() => onOpenQuickInputForContact(contact.name, '+', contact.id, isFriendContact(contact))}
                          className="py-1 px-2.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 dark:border-emerald-500/30 text-xs font-semibold transition-colors flex items-center gap-1 shadow-xs active:scale-95 cursor-pointer"
                        >
                          <span>+</span>
                          <span>{isArabic ? 'استلمت (+)' : 'Received (+)'}</span>
                        </button>

                        <button
                          onClick={() => onOpenQuickInputForContact(contact.name, '-', contact.id, isFriendContact(contact))}
                          className="py-1 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-400 border border-rose-500/25 dark:border-rose-500/30 text-xs font-semibold transition-colors flex items-center gap-1 shadow-xs active:scale-95 cursor-pointer"
                        >
                          <span>-</span>
                          <span>{isArabic ? 'دفعت (-)' : 'Paid (-)'}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {/* Edit Person Button */}
                        <button
                          onClick={() => setContactToEdit(contact)}
                          className="py-1 px-2 rounded-xl bg-blue-500/10 hover:bg-blue-500/20 text-blue-700 dark:text-blue-300 border border-blue-500/25 dark:border-blue-500/30 text-xs font-medium flex items-center gap-1 transition-colors shadow-xs active:scale-95 cursor-pointer"
                          title={t.editContact}
                        >
                          <Edit2 className="w-3 h-3 text-blue-600 dark:text-blue-400" />
                          <span>{t.editPersonBtn}</span>
                        </button>

                        <button
                          onClick={() => onShareWhatsApp(contact, net)}
                          className="py-1 px-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/25 dark:border-emerald-500/30 text-xs font-medium flex items-center gap-1 transition-colors shadow-xs active:scale-95 cursor-pointer"
                          title={t.whatsappShare}
                        >
                          <Share2 className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                          <span>{isArabic ? 'واتساب' : 'WhatsApp'}</span>
                        </button>

                        {!isSettled ? (
                          <div className="flex items-center gap-1.5">
                            {(() => {
                              const activeContactTxs = contactTxs.filter((t) => {
                                if (!t || !isTransactionUnsettled(t)) return false;
                                const cfKind = getTransactionCashflowKind(t);
                                const isDated = hasTransactionDueDate(t);
                                const isDatedExpense = cfKind === 'EXPENSE' && isDated;
                                const isDatedIncome = cfKind === 'INCOME' && isDated;
                                const isRegularDebt = isDebtTransaction(t);
                                return isRegularDebt || isDatedExpense || isDatedIncome;
                              });

                              let sumOwedToYouBase = 0;
                              let sumYouOweBase = 0;
                              activeContactTxs.forEach((t) => {
                                const cfKind = getTransactionCashflowKind(t);
                                const isDated = hasTransactionDueDate(t);
                                const isDatedExpense = cfKind === 'EXPENSE' && isDated;
                                const isDatedIncome = cfKind === 'INCOME' && isDated;
                                const norm = isDatedExpense ? 1 : isDatedIncome ? -1 : getNormalizedSignedAmount(t, currentUsername);
                                const rem = typeof t.remainingAmount === 'number' ? t.remainingAmount : (t.originalAmount || Math.abs(t.signedAmount || 0));
                                const base = convertForTransaction(t, rem, t.originalCurrency || 'USD', 'USD');
                                if (norm < 0 || isDatedIncome) {
                                  sumOwedToYouBase += base;
                                } else {
                                  sumYouOweBase += base;
                                }
                              });
                              const hasOpposingDebts = sumOwedToYouBase > 0.005 && sumYouOweBase > 0.005;

                              const pendingSettlementTx = contactTxs.find(
                                (t) =>
                                  t.pendingSettlement?.status === 'PENDING' ||
                                  (t.status === 'PENDING_APPROVAL' && (
                                    t.debtTransactionId ||
                                    (t.id && t.id.startsWith('tx-settle-')) ||
                                    (t.originalTxId && t.originalTxId.startsWith('tx-settle-')) ||
                                    t.subType === 'SETTLEMENT' ||
                                    (t.category === 'Loan & Repayment' && t.note && /سداد|تصفية|settle|repay/i.test(t.note))
                                  ))
                              );

                              if (pendingSettlementTx && activeSyncMode === 'ONLINE') {
                                const myClean = (currentUsername || '').replace(/^@+/, '').toLowerCase();
                                const senderClean = (pendingSettlementTx.senderUsername || '').replace(/^@+/, '').toLowerCase();
                                const isInitiatedByMe = senderClean === myClean;

                                return (
                                  <div
                                    className="py-1 px-2.5 rounded-xl bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 text-xs font-bold flex items-center gap-1 select-none"
                                    title={isInitiatedByMe
                                      ? (isArabic ? 'طلب السداد قيد الانتظار' : 'Settlement request pending')
                                      : (isArabic ? 'لديك طلب سداد وارد من هذا الصديق وبانتظار موافقتك' : 'Incoming settlement request from this friend awaiting your approval')}
                                  >
                                    <Clock className="w-3 h-3 text-amber-500 animate-pulse" />
                                    <span>
                                      {isInitiatedByMe
                                        ? (isArabic ? 'طلب السداد قيد الانتظار ⏳' : 'Settlement Request Pending ⏳')
                                        : (isArabic ? 'طلب سداد وارد بانتظارك ⏳' : 'Incoming Settlement Request Awaiting You ⏳')}
                                    </span>
                                  </div>
                                );
                              }

                              const isOnlineFriend = activeSyncMode === 'ONLINE' && isFriendContact(contact);
                              const buttonLabel = hasOpposingDebts
                                ? (isArabic ? 'تصفية المقاصة' : 'Offset Settlement')
                                : isOnlineFriend
                                ? (isArabic ? 'طلب تصفية الحساب' : 'Request Account Settlement')
                                : (isArabic ? 'تصفية الحساب' : 'Settle Account');

                              return (
                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={() => setSettleTarget({ contact, netBalance: net })}
                                    className="py-1 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold border border-emerald-600 text-xs flex items-center gap-1 transition-colors shadow-xs active:scale-95 cursor-pointer"
                                  >
                                    <CheckCircle className="w-3 h-3 stroke-[2.5]" />
                                    <span>{buttonLabel}</span>
                                  </button>
                                </div>
                              );
                            })()}

                          </div>
                        ) : (() => {
                          const isArchivingRow = archivingContactId === contact.id;
                          return (
                          <div className="flex items-center gap-1.5">
                            {onArchiveContact && (
                              <button
                                type="button"
                                disabled={isArchivingRow}
                                onClick={async (e) => {
                                  e.stopPropagation();
                                  if (archivingContactId) return;
                                  setArchivingContactId(contact.id);
                                  try {
                                    await onArchiveContact(contact.id);
                                  } finally {
                                    setArchivingContactId(null);
                                  }
                                }}
                                className="py-1 px-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-amber-700 dark:text-amber-400 border border-amber-500/30 font-bold text-xs flex items-center gap-1 transition-all shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                title={isArabic ? 'نقل الحساب المسوى إلى غرفة الأرشيف' : 'Move settled account to Archive Room'}
                              >
                                {isArchivingRow ? (
                                  <>
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                    <span>{isArabic ? 'جاري الأرشفة...' : 'Archiving...'}</span>
                                  </>
                                ) : (
                                  <>
                                    <Archive className="w-3 h-3 stroke-[2.2]" />
                                    <span>{isArabic ? 'أرشفة' : 'Archive'}</span>
                                  </>
                                )}
                              </button>
                            )}
                            {activeSyncMode === 'ONLINE' &&
                              isFriendContact(contact) &&
                              !isLocalContact(contact) &&
                              !contact.isOnlineLocal &&
                              onUnfriendPeer &&
                              !contactTxs.some(
                                (tx) =>
                                  tx &&
                                  tx.status !== 'REJECTED' &&
                                  tx.status !== 'CANCELLED' &&
                                  !tx.canceledBy &&
                                  (tx.status === 'PENDING_APPROVAL' ||
                                    tx.status === 'PENDING' ||
                                    Boolean(tx.pendingSettlement) ||
                                    Boolean(tx.pendingAmountModification) ||
                                    Boolean(tx.pendingExtension) ||
                                    isTransactionUnsettled(tx))
                              ) && (
                              <button
                                type="button"
                                disabled={isArchivingRow}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isArchivingRow) return;
                                  setUnfriendError(null);
                                  setFriendToUnfriend(contact);
                                }}
                                className="py-1 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 font-bold text-xs flex items-center gap-1 transition-all shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                title={isArabic ? 'إلغاء الصداقة من الطرفين مع حفظ السجل التاريخي مقفلاً' : 'Mutual Unfriend while keeping locked history'}
                              >
                                <UserMinus className="w-3 h-3 stroke-[2.2]" />
                                <span>{isArabic ? 'إلغاء الصداقة' : 'Unfriend'}</span>
                              </button>
                            )}
                            {(activeSyncMode !== 'ONLINE' || isLocalContact(contact) || Boolean(contact.isOnlineLocal)) && onDeleteContact && (
                              <button
                                type="button"
                                disabled={isArchivingRow}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (isArchivingRow) return;
                                  setContactToDelete(contact);
                                }}
                                className="py-1 px-2.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/30 font-bold text-xs flex items-center gap-1 transition-all shadow-xs cursor-pointer active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                                title={isArabic ? 'حذف جهة الاتصال نهائياً' : 'Delete Contact Permanently'}
                              >
                                <Trash2 className="w-3 h-3 stroke-[2.2]" />
                                <span>{isArabic ? 'حذف' : 'Delete'}</span>
                              </button>
                            )}
                          </div>
                          );
                        })()}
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
                            const cfKind = getTransactionCashflowKind(tx);
                            const isActualExpense = cfKind === 'EXPENSE';
                            const isActualIncome = cfKind === 'INCOME';
                            const isLentDebt = !isActualExpense && !isActualIncome && (tx.flowType === 'YOU_PAID_THEM' || tx.type === 'GIVE' || (tx.signedAmount ?? 0) < 0);
                            const isGreenItem = isActualIncome || isLentDebt;
                            const isPlusSign = isActualIncome || (!isActualExpense && !isLentDebt);
                            const isUndatedConfirmedCf = isUndatedConfirmedCashflow(tx);
                            const isCancelledOrRejected = tx.status === 'REJECTED' || tx.status === 'CANCELLED' || Boolean(tx.canceledBy);
                            const isSettledTx = isTransactionSettled(tx);
                            const isDebtOrDatedSettled = isSettledTx && !isUndatedConfirmedCf;
                            const translatedCat = translateCategory(tx.category, lang);
                            const noteInfo = getRecordedTransactionNoteText(tx.note, isArabic);

                            return (
                              <div
                                key={tx.id}
                                className="p-2 rounded-xl bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-800/80 flex items-center justify-between text-xs shadow-xs"
                              >
                                <div className="min-w-0 flex-1">
                                  <span className="font-medium text-slate-800 dark:text-zinc-200 block truncate">
                                    {noteInfo.hasNote ? translateServerMessage(noteInfo.displayNote, lang) : translatedCat}
                                  </span>
                                  <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                    <span
                                      className={`text-[9px] px-1.5 py-0.5 rounded font-medium border ${
                                        isGreenItem
                                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200/70 dark:bg-emerald-500/10 dark:text-emerald-400 dark:border-emerald-500/20'
                                          : 'bg-rose-50 text-rose-700 border-rose-200/70 dark:bg-rose-500/10 dark:text-rose-400 dark:border-rose-500/20'
                                      }`}
                                    >
                                      {getTransactionTermBadge(tx, isArabic)}
                                    </span>

                                    {isCancelledOrRejected && (() => {
                                      const cleanU = (v?: string) => String(v || '').trim().replace(/^@+/, '').toLowerCase();
                                      const myClean = cleanU(currentUsername);
                                      const canceledClean = cleanU(tx.canceledBy);
                                      const senderClean = cleanU(tx.senderUsername);
                                      const isCancellation = Boolean(
                                        canceledClean ||
                                        tx.status === 'CANCELLED' ||
                                        (tx.rejectionReason && (tx.rejectionReason.includes('ملغاة') || tx.rejectionReason.toLowerCase().includes('cancel')))
                                      );
                                      const wasCancelledByMe = isCancellation && (canceledClean === myClean || (!canceledClean && senderClean === myClean));
                                      if (isCancellation && !wasCancelledByMe) {
                                        return null;
                                      }
                                      return (
                                        <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-rose-500/10 text-rose-700 border-rose-500/30 dark:text-rose-300">
                                          <span>{getTransactionCancelOrRejectDisplay(tx, currentUsername, isArabic)}</span>
                                        </span>
                                      );
                                    })()}

                                    {isSettledTx && (
                                      <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300">
                                        <CheckCircle className="w-2.5 h-2.5 stroke-[2.5]" />
                                        <span>{isArabic ? 'مسدد بالكامل ✓' : 'Settled in full ✓'}</span>
                                      </span>
                                    )}

                                    <span className="text-[10px] text-slate-500 dark:text-zinc-500 font-medium">
                                      {formatLocalDate(tx.date, isArabic)}
                                      {tx.settledAt && (
                                        <span className="text-emerald-600 dark:text-emerald-400 font-semibold mr-1">
                                          {' • '}{isArabic ? 'سُدد: ' : 'Settled: '}{formatLocalDateTime(tx.settledAt, isArabic)}
                                        </span>
                                      )}
                                      {(noteInfo.hasNote || (tx.reasons && tx.reasons.length > 0)) && (
                                        <>
                                          {' • '}{(tx.reasons && tx.reasons.length > 0 ? tx.reasons : [translatedCat]).map((r) => translateCategory(r, lang)).join(', ')}
                                        </>
                                      )}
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
                                      if (isCancelledOrRejected) {
                                        return (
                                          <span className="inline-flex items-center gap-1 text-[9px] font-bold px-1.5 py-0.5 rounded border bg-slate-100 text-slate-600 border-slate-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700">
                                            <Clock className="w-2.5 h-2.5" />
                                            <span>{formatLocalDate(tx.dueDate, isArabic)}</span>
                                          </span>
                                        );
                                      }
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
                                {(() => {
                                  const isPartiallyRepaid = !isCancelledOrRejected && !tx.settled && tx.remainingAmount !== undefined && tx.remainingAmount < (tx.originalAmount ?? Math.abs(tx.signedAmount));
                                  return (
                                    <div className="flex flex-col items-center flex-shrink-0 text-center">
                                      <div className="flex items-center gap-1.5">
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
                                            isCancelledOrRejected
                                              ? 'text-slate-400 dark:text-zinc-500 line-through decoration-[1px] decoration-current/35'
                                              : isDebtOrDatedSettled || isPartiallyRepaid
                                              ? `line-through decoration-[1px] decoration-current/35 ${isGreenItem ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`
                                              : isGreenItem
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-rose-600 dark:text-rose-400'
                                          }`}
                                        >
                                          {isPlusSign ? '+' : '-'}
                                          {tx.originalAmount && tx.originalCurrency
                                            ? formatRawInCurrency(tx.originalAmount, tx.originalCurrency, isArabic)
                                            : formatCurrencyValue(Math.abs(tx.signedAmount), currencyCode, isArabic)}
                                        </span>
                                      </div>
                                      {isPartiallyRepaid && (
                                        <span
                                          className={`text-[9px] font-mono font-bold mt-0.5 whitespace-nowrap tabular-nums text-center ${
                                            isGreenItem
                                              ? 'text-emerald-600 dark:text-emerald-400'
                                              : 'text-rose-600 dark:text-rose-400'
                                          }`}
                                        >
                                          {isArabic ? 'المتبقي: ' : 'Remaining: '}{formatRawInCurrency(tx.remainingAmount, tx.originalCurrency || currencyCode, isArabic)}
                                        </span>
                                      )}
                                    </div>
                                  );
                                })()}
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
      {isSearchingServerContacts && deferredContactSearchQuery.trim().length >= 2 && (
        <div className="flex items-center justify-center gap-2 py-2 text-xs text-slate-500 dark:text-zinc-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          <span>{isArabic ? 'جاري البحث في جهات الاتصال...' : 'Searching contacts...'}</span>
        </div>
      )}
      {!deferredContactSearchQuery.trim() && contactsWithBalances.length > visibleContactsCount && (
        <div className="pt-1 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleContactsCount((prev) => prev + CONTACTS_PAGE_SIZE)}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-slate-700 dark:text-zinc-200 border border-slate-200 dark:border-zinc-700 transition-colors cursor-pointer"
          >
            {isArabic
              ? `عرض المزيد (${contactsWithBalances.length - visibleContactsCount})`
              : `Show more (${contactsWithBalances.length - visibleContactsCount})`}
          </button>
        </div>
      )}

      {/* Settle Confirmation Modal */}
      {!!settleTarget && (
        <SettleConfirmModal
          isOpen={!!settleTarget}
          contact={settleTarget.contact}
          netBalance={settleTarget.netBalance}
          currencyCode={currencyCode}
          lang={lang}
          currentUsername={currentUsername}
          activeSyncMode={activeSyncMode}
          walletCash={walletCash}
          walletCurrency={walletCurrency}
          transactions={transactions}
          onClose={() => setSettleTarget(null)}
          onConfirm={async (customAmount, paymentMeta) => {
            if (!settleTarget) return { ok: false };
            const res = await onQuickSettle(settleTarget.contact, settleTarget.netBalance, customAmount, paymentMeta);
            if (res && typeof res === 'object' && res.ok === false) {
              return res;
            }
            setSettleTarget(null);
            return res ?? { ok: true };
          }}
        />
      )}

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
        existingContactNames={activeContacts.map((c) => c.name)}
        currentAccountName={currentAccountName}
        currentUsername={currentUsername}
        currentUserEmail={currentUserEmail}
        currentUserId={currentUserId}
      />

      {/* Delete Contact Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={Boolean(contactToDelete)}
        onClose={() => setContactToDelete(null)}
        onConfirm={async () => {
          if (!contactToDelete || !onDeleteContact) return false;
          return await onDeleteContact(contactToDelete.id);
        }}
        lang={lang}
        itemTitle={contactToDelete?.name}
        customTitle={isArabic ? 'تأكيد حذف جهة الاتصال' : 'Confirm Delete Contact'}
        customMessage={
          isArabic
            ? `هل أنت متأكد من رغبتك في حذف جهة الاتصال "${contactToDelete?.name}" نهائياً من سجلاتك؟ سيتم إزالة كافة معاملاتها نهائياً.`
            : `Are you sure you want to permanently delete contact "${contactToDelete?.name}" from your records? All its transactions will be permanently removed.`
        }
        confirmBtnText={isArabic ? 'نعم، احذف نهائياً' : 'Yes, Delete Permanently'}
      />

      {/* Mutual Unfriend Confirmation Modal */}
      {friendToUnfriend && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs"
          onClick={() => {
            if (!unfriendSubmitting) {
              setFriendToUnfriend(null);
              setUnfriendError(null);
            }
          }}
        >
          <div
            dir={isArabic ? 'rtl' : 'ltr'}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm p-6 rounded-3xl bg-white dark:bg-[#121622] border border-slate-200 dark:border-slate-800 shadow-2xl space-y-4 animate-in fade-in zoom-in-95 duration-150"
          >
            <div className="w-12 h-12 rounded-2xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto">
              <UserMinus className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1.5">
              <h4 className="text-base font-bold text-slate-900 dark:text-white">
                {isArabic ? 'إلغاء الصداقة المتبادل' : 'Mutual Unfriend'}
              </h4>
              <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {isArabic
                  ? `هل تريد إلغاء الصداقة مع ${friendToUnfriend.name}؟ ستختفي البطاقة من الطرفين وتبقى المعاملات الموثقة في السجل بوسم (صديق سابق).`
                  : `Unfriend ${friendToUnfriend.name}? The card will disappear from both sides while verified records stay locked under (Former Friend).`}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {isArabic
                  ? 'يُشترط صافي رصيد 0.00 وعدم وجود طلبات أو ديون معلقة.'
                  : 'Requires 0.00 net balance and no pending requests or debts.'}
              </p>
            </div>
            {unfriendError && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-semibold text-start">
                {unfriendError}
              </div>
            )}
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                disabled={unfriendSubmitting}
                onClick={() => {
                  if (unfriendSubmitting) return;
                  setFriendToUnfriend(null);
                  setUnfriendError(null);
                }}
                className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isArabic ? 'إغلاق' : 'Close'}
              </button>
              <button
                type="button"
                disabled={unfriendSubmitting}
                onClick={async () => {
                  if (!onUnfriendPeer || !friendToUnfriend || unfriendSubmitting) return;
                  setUnfriendSubmitting(true);
                  setUnfriendError(null);
                  try {
                    const res = await onUnfriendPeer(friendToUnfriend);
                    if (res && res.success === false) {
                      setUnfriendError(
                        translateServerMessage(
                          res.error ||
                            (isArabic
                              ? 'تعذر إلغاء الصداقة: يرجى تصفية جميع الأرصدة والطلبات المعلقة أولاً'
                              : 'Could not unfriend: please settle all balances and pending requests first'),
                          lang
                        )
                      );
                    } else {
                      setFriendToUnfriend(null);
                      setUnfriendError(null);
                    }
                  } catch (err: any) {
                    setUnfriendError(
                      err?.message ||
                        (isArabic
                          ? 'تعذر إلغاء الصداقة حالياً، يرجى المحاولة مجدداً'
                          : 'Could not unfriend right now, please try again.')
                    );
                  } finally {
                    setUnfriendSubmitting(false);
                  }
                }}
                className="flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-500 disabled:opacity-60 disabled:cursor-not-allowed text-white shadow-sm transition-colors cursor-pointer flex items-center justify-center gap-1.5"
              >
                {unfriendSubmitting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                    <span>{isArabic ? 'جارٍ التنفيذ...' : 'Processing...'}</span>
                  </>
                ) : (
                  <span>{isArabic ? 'تأكيد إلغاء الصداقة' : 'Confirm Unfriend'}</span>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Contact Modal */}
      {onAddContact && (
        <AddContactModal
          isOpen={isAddContactOpen}
          onClose={() => setIsAddContactOpen(false)}
          onAddContact={(newC) => {
            onAddContact(newC);
            handleSelectCategory('CONTACTS');
            setIsAddContactOpen(false);
            setContactSearchQuery('');
          }}
          lang={lang}
          existingContactNames={activeContacts.filter(isLocalContact).map((c) => c.name)}
          initialName={contactSearchQuery.trim()}
          currentAccountName={currentAccountName}
          currentUsername={currentUsername}
          currentUserEmail={currentUserEmail}
          currentUserId={currentUserId}
        />
      )}
    </div>
  );
};
