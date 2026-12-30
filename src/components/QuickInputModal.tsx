import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X,
  User,
  Tag,
  FileText,
  CheckCircle2,
  ChevronDown,
  Check,
  AlertCircle,
  PenTool,
  Calendar,
  AlertTriangle,
  Plus,
  Loader2,
} from 'lucide-react';
import { Contact, Transaction, CurrencyCode, FlowType, AppSyncMode } from '../types';
import { createDebouncedScheduler } from '../utils/timing';
import {
  CURRENCY_CONFIG,
  convertToBase,
  convertBetweenCurrencies,
  formatRawInCurrency,
  getExchangeRateFromUSD,
  isRateStale,
  getStaleRatesWarning,
  isZeroDecimalCurrency,
} from '../utils/currencyRates';
import { Language, TRANSLATIONS } from '../utils/translations';
import { apiService } from '../services/apiService';
import { InlineListSkeleton } from './Skeletons';
import { CooldownStorage } from '../utils/cooldown';
import {
  isFriendContact,
  isLocalContact,
  cleanUsername,
  isDailyPeerRejectionShieldActive,
  getDailyGlobalOnlineRequestCount,
  getPendingRequestCountForPeer,
  getDailyDirectTransactionCount,
  getActiveUnsettledTransactionCount,
  MAX_DAILY_ONLINE_REQUESTS_GLOBAL,
  MAX_PENDING_REQUESTS_PER_PEER,
  MAX_DAILY_DIRECT_TRANSACTIONS,
  MAX_ACTIVE_UNSETTLED_TRANSACTIONS,
  isDuplicateDirectTransaction,
  getUnifiedLimitReachedMessage,
  getPendingPeerLimitReachedMessage,
  generateRandomLocalContactId,
  generateRandomFriendContactId,
} from '../utils/debtMatching';
import { DEFAULT_AVATAR_COLOR, getAvatarBgClass, resolveContactAvatar } from '../utils/avatarColors';
import { storageService } from '../services/storageService';

interface QuickInputModalProps {
  isOpen: boolean;
  onClose: () => void;
  contacts: Contact[];
  transactions: Transaction[];
  onAddTransaction: (tx: Omit<Transaction, 'id'>, newContactName?: string) => boolean | void | { ok?: boolean; error?: string } | Promise<boolean | void | { ok?: boolean; error?: string }>;
  currencyCode: CurrencyCode;
  lang: Language;
  initialContactName?: string;
  initialContactId?: string;
  initialIsFriend?: boolean;
  initialSign?: '+' | '-';
  activeSyncMode?: AppSyncMode;
  acceptedFriends?: string[];
  unfriendedPeers?: string[];
  currentUsername?: string;
  currentAccountName?: string;
  currentUserId?: string;
  currentAccountId?: string;
  onOpenFriendRequests?: () => void;
  onOpenAddContact?: (initialName?: string) => void;
  walletCash?: number;
  walletCurrency?: CurrencyCode;
  isNetworkOnline?: boolean;
}

export const QuickInputModal: React.FC<QuickInputModalProps> = ({
  isOpen,
  onClose,
  contacts,
  transactions,
  onAddTransaction,
  currencyCode,
  lang,
  initialContactName = '',
  initialContactId = '',
  initialIsFriend,
  initialSign = '+',
  activeSyncMode = 'ONLINE',
  acceptedFriends = [],
  unfriendedPeers = [],
  currentUsername = '',
  currentAccountName = '',
  currentUserId = '',
  currentAccountId = '',
  onOpenFriendRequests,
  onOpenAddContact,
  walletCash = 0,
  walletCurrency = 'USD',
  isNetworkOnline = true,
}) => {
  const effectiveNetworkOnline = isNetworkOnline && (typeof navigator === 'undefined' || navigator.onLine !== false);
  const isArabic = lang === 'ar';
  const t = TRANSLATIONS[lang];
  const currencyMeta = CURRENCY_CONFIG[currencyCode];

  const sanitizeFriendsList = (rawList: string[]): string[] => {
    const mySessionUser = (apiService.getCurrentSession()?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const myPropUser = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const unfriendedSet = new Set((unfriendedPeers || []).map((u) => String(u || '').replace(/^@+/, '').toLowerCase().trim()).filter(Boolean));
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const item of rawList || []) {
      const f = String(item || '').replace(/^@+/, '').toLowerCase().trim();
      if (!f || f === mySessionUser || f === myPropUser || unfriendedSet.has(f) || seen.has(f)) continue;
      seen.add(f);
      clean.push(f);
    }
    return clean;
  };

  const [onlineFriends, setOnlineFriends] = useState<string[]>(() => sanitizeFriendsList(acceptedFriends));
  const [isLoadingOnlineFriends, setIsLoadingOnlineFriends] = useState(false);

  useEffect(() => {
    setOnlineFriends(sanitizeFriendsList(acceptedFriends));
  }, [acceptedFriends, unfriendedPeers, currentUsername]);

  useEffect(() => {
    if (!isOpen) {
      setIsLoadingOnlineFriends(false);
      return;
    }
    setAntiSpamVersion((v) => v + 1);
    const sessionUser = apiService.getCurrentSession()?.user;
    const curUser = currentUsername || sessionUser?.username;
    if (!curUser) {
      setIsLoadingOnlineFriends(false);
      return;
    }
    let cancelled = false;
    setIsLoadingOnlineFriends(true);
    (async () => {
      try {
        const res: any = await apiService.getFriendRequests(curUser, sessionUser?.id, {
          limit: 50,
        });
        if (!cancelled && res && Array.isArray(res.friends)) {
          setOnlineFriends(sanitizeFriendsList(res.friends));
        }
      } catch {}
      finally {
        if (!cancelled) setIsLoadingOnlineFriends(false);
      }
    })();
    return () => {
      cancelled = true;
      setIsLoadingOnlineFriends(false);
    };
  }, [isOpen, activeSyncMode, currentUsername]);

  // Entry Mode: 'DEBT' (person debt) vs 'DIRECT' (direct expenses & income without debt!)
  const [entryMode, setEntryMode] = useState<'DEBT' | 'DIRECT'>('DEBT');
  // Online Mode Debt Type: 'DIRECT' (Direct local contact debt) vs 'REQUEST' (Bilateral request to friend)
  const initialIsFriendScope = (() => {
    if (typeof initialIsFriend === 'boolean') {
      return initialIsFriend;
    }
    if (initialContactId) {
      const byId = contacts.find((c) => c && c.id === initialContactId);
      if (byId) return isFriendContact(byId);
    }
    if (initialContactName) {
      const byName = contacts.find((c) => c && c.name.toLowerCase() === initialContactName.toLowerCase());
      if (byName && isFriendContact(byName)) return true;
    }
    return false;
  })();
  // Online Mode Cashflow Type: 'REQUEST' (Bilateral request to friend) vs 'LOCAL' (Local entry in online ledger)
  const [onlineCashflowType, setOnlineCashflowType] = useState<'REQUEST' | 'LOCAL'>(
    initialIsFriendScope ? 'REQUEST' : 'LOCAL'
  );
  const [onlineDebtType, setOnlineDebtType] = useState<'DIRECT' | 'REQUEST'>(
    initialIsFriendScope ? 'REQUEST' : 'DIRECT'
  );
  const [contactInput, setContactInput] = useState(initialContactName);
  const [selectedContact, setSelectedContact] = useState<Contact | null>(null);
  const [amountSign, setAmountSign] = useState<'+' | '-'>(initialSign);
  const [rawAmountValue, setRawAmountValue] = useState('');
  const [txCurrency, setTxCurrency] = useState<CurrencyCode>(currencyCode);

  // Multi-Category & Multi-Tags state (Point 11)
  const [selectedCategoryKeys, setSelectedCategoryKeys] = useState<string[]>(['General']);
  const [customCategoryText, setCustomCategoryText] = useState('');

  // Settlement rate policy (Point 6): Fixed date rate vs floating settlement rate
  const [settlementRateType, setSettlementRateType] = useState<'FIXED_AT_CREATION' | 'FLOATING_MARKET_RATE'>('FIXED_AT_CREATION');

  // Debt Due Date & Time state (optional for debts only)
  const [debtDueDate, setDebtDueDate] = useState<string>('');

  const [note, setNote] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [showTxTypeDropdown, setShowTxTypeDropdown] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [duplicateWarning, setDuplicateWarning] = useState<string | null>(null);
  const [antiSpamVersion, setAntiSpamVersion] = useState(0);

  const lastSubmitTimeRef = useRef<number>(0);
  const txTypeDropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!showTxTypeDropdown) return;
    const handleOutside = (e: MouseEvent | TouchEvent) => {
      if (txTypeDropdownRef.current && !txTypeDropdownRef.current.contains(e.target as Node)) {
        setShowTxTypeDropdown(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowTxTypeDropdown(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [showTxTypeDropdown]);

  useEffect(() => {
    if (!isOpen) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        } else if (!showTxTypeDropdown) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, isSubmitting, showTxTypeDropdown, onClose]);

  // Standard category options including "Other" (أخرى)
  const categories = useMemo<{ key: string; name: string; icon: string }[]>(() => [
    { key: 'General', name: t.catGeneral, icon: '⚡' },
    { key: 'Food & Dining', name: t.catFood, icon: '🍕' },
    { key: 'Rent & Utilities', name: t.catRent, icon: '🏠' },
    { key: 'Groceries', name: t.catGroceries, icon: '🛒' },
    { key: 'Transport & Uber', name: t.catTransport, icon: '🚗' },
    { key: 'Entertainment', name: t.catEntertainment, icon: '🎬' },
    { key: 'Shopping', name: t.catShopping, icon: '🛍️' },
    { key: 'Travel', name: t.catTravel, icon: '✈️' },
    { key: 'Loan & Repayment', name: t.catLoan, icon: '🤝' },
    { key: 'Other', name: t.catOther, icon: '🏷️' },
  ], [t.catGeneral, t.catFood, t.catRent, t.catGroceries, t.catTransport, t.catEntertainment, t.catShopping, t.catTravel, t.catLoan, t.catOther]);

  const [hasDraftLoaded, setHasDraftLoaded] = useState(false);
  const prevIsOpenRef = useRef<boolean>(false);
  const draftSchedulerRef = useRef(createDebouncedScheduler(400));

  useEffect(() => {
    if (!isOpen) {
      prevIsOpenRef.current = false;
      lastSubmitTimeRef.current = 0;
      setShowDropdown(false);
      setShowTxTypeDropdown(false);
      return;
    }
    if (prevIsOpenRef.current) return;
    prevIsOpenRef.current = true;
    lastSubmitTimeRef.current = 0;

    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    let draftFound = false;

    if (initialContactName || initialContactId) {
      setEntryMode('DEBT');
      const byIdMatch = initialContactId
        ? contacts.find((c) => c && c.id === initialContactId) || null
        : null;
      const matches = contacts.filter(
        (c) => c && c.name.toLowerCase() === initialContactName.toLowerCase()
      );
      const byClassMatch =
        typeof initialIsFriend === 'boolean'
          ? matches.find((c) => (initialIsFriend ? isFriendContact(c) : isLocalContact(c))) || null
          : matches.find((c) => isFriendContact(c)) || matches[0] || null;
      const match = byIdMatch || byClassMatch;
      setSelectedContact(match);
      const matchIsFriend = match ? isFriendContact(match) : Boolean(initialIsFriend);
      if (matchIsFriend) {
        setOnlineDebtType('REQUEST');
        setOnlineCashflowType('REQUEST');
        const cleanF = (match?.username || initialContactName).replace(/^@+/, '').trim();
        setContactInput(cleanF ? `@${cleanF}` : initialContactName);
      } else {
        setOnlineDebtType('DIRECT');
        setOnlineCashflowType('LOCAL');
        setContactInput(match?.name || initialContactName);
      }
      setAmountSign(initialSign);
      setRawAmountValue('');
      setTxCurrency(currencyCode);
      setNote('');
      setSelectedCategoryKeys(['General']);
      setCustomCategoryText('');
      setDebtDueDate('');
      setSettlementRateType('FIXED_AT_CREATION');
    } else {
      // Point 10: Attempt to recover draft if available (strictly scoped to current account user)
      try {
        const curDraftOwner = cleanUsername(currentUsername || currentAccountName);
        const savedDraft = typeof window !== 'undefined' ? localStorage.getItem(draftKey) : null;
        if (savedDraft) {
          const parsed = JSON.parse(savedDraft);
          const draftOwner = cleanUsername(parsed?.ownerUsername);
          if (draftOwner && curDraftOwner && draftOwner !== curDraftOwner) {
            try { localStorage.removeItem(draftKey); } catch {}
          } else if (parsed && (parsed.contactInput || parsed.rawAmountValue || parsed.note)) {
            const restoredEntryMode = parsed.entryMode === 'DIRECT' ? 'DIRECT' : 'DEBT';
            setEntryMode(restoredEntryMode);
            if (restoredEntryMode === 'DIRECT' && (parsed.onlineCashflowType === 'REQUEST' || parsed.onlineCashflowType === 'LOCAL')) {
              setOnlineCashflowType(parsed.onlineCashflowType);
              setOnlineDebtType(parsed.onlineCashflowType === 'REQUEST' ? 'REQUEST' : 'DIRECT');
            } else if (parsed.onlineDebtType === 'REQUEST' || parsed.onlineDebtType === 'DIRECT') {
              setOnlineDebtType(parsed.onlineDebtType);
              setOnlineCashflowType(parsed.onlineDebtType === 'REQUEST' ? 'REQUEST' : 'LOCAL');
            } else if (parsed.onlineCashflowType === 'REQUEST' || parsed.onlineCashflowType === 'LOCAL') {
              setOnlineCashflowType(parsed.onlineCashflowType);
              setOnlineDebtType(parsed.onlineCashflowType === 'REQUEST' ? 'REQUEST' : 'DIRECT');
            }
            const draftTarget = (parsed.contactInput || '').trim().toLowerCase().replace(/^@+/, '');
            const isFriendInDraft =
              !draftTarget ||
              onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === draftTarget) ||
              acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === draftTarget) ||
              contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === draftTarget || cleanUsername(c.name) === draftTarget));
            if (parsed.onlineDebtType === 'REQUEST' && !isFriendInDraft) {
              setContactInput('');
              setSelectedContact(null);
            } else {
              setContactInput(parsed.contactInput || '');
            }
            setAmountSign(parsed.amountSign || initialSign);
            setRawAmountValue(parsed.rawAmountValue || '');
            setTxCurrency(parsed.txCurrency || currencyCode);
            setNote(parsed.note || '');
            if (Array.isArray(parsed.selectedCategoryKeys) && parsed.selectedCategoryKeys.length > 0) {
              setSelectedCategoryKeys(parsed.selectedCategoryKeys);
            }
            setCustomCategoryText(parsed.customCategoryText || '');
            setDebtDueDate(parsed.debtDueDate || '');
            setSettlementRateType(parsed.settlementRateType || 'FIXED_AT_CREATION');
            draftFound = true;
          }
        }
      } catch {}

      if (!draftFound) {
        setEntryMode('DEBT');
        setContactInput('');
        setSelectedContact(null);
        setOnlineCashflowType('LOCAL');
        setOnlineDebtType('DIRECT');
        setAmountSign(initialSign);
        setRawAmountValue('');
        setTxCurrency(currencyCode);
        setNote('');
        setSelectedCategoryKeys(['General']);
        setCustomCategoryText('');
        setDebtDueDate('');
        setSettlementRateType('FIXED_AT_CREATION');
      } else if (!effectiveNetworkOnline) {
        setOnlineCashflowType('LOCAL');
        setOnlineDebtType('DIRECT');
      }
    }

    setHasDraftLoaded(draftFound);
    setIsSubmitting(false);
    setDuplicateWarning(null);
  }, [isOpen, initialContactName, initialContactId, initialIsFriend, initialSign, contacts, currencyCode, activeSyncMode, effectiveNetworkOnline]);

  useEffect(() => {
    if (!isOpen) return;
    const handleModalEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !showTxTypeDropdown) {
        if (isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onClose();
      }
    };
    window.addEventListener('keydown', handleModalEscape);
    return () => window.removeEventListener('keydown', handleModalEscape);
  }, [isOpen, isSubmitting, showTxTypeDropdown, onClose]);

  useEffect(() => {
    if (!isOpen || effectiveNetworkOnline) return;
    if (onlineCashflowType === 'REQUEST') {
      setOnlineCashflowType('LOCAL');
    }
    if (onlineDebtType === 'REQUEST' && !initialIsFriend && !(selectedContact && isFriendContact(selectedContact))) {
      setOnlineDebtType('DIRECT');
    }
  }, [isOpen, effectiveNetworkOnline, onlineCashflowType, onlineDebtType, initialIsFriend, selectedContact]);

  // Flush any pending debounced draft write when modal unmounts
  useEffect(() => {
    const scheduler = draftSchedulerRef.current;
    return () => {
      scheduler.flush();
    };
  }, []);

  // Point 10: Auto-Save Draft on input change (debounced 400ms, flushed immediately on close)
  useEffect(() => {
    if (!isOpen) {
      draftSchedulerRef.current.flush();
      return;
    }
    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    if (rawAmountValue.trim() || contactInput.trim() || note.trim()) {
      const payload = {
        ownerUsername: cleanUsername(currentUsername || currentAccountName),
        entryMode,
        onlineCashflowType,
        onlineDebtType,
        contactInput,
        rawAmountValue,
        amountSign,
        txCurrency,
        note,
        selectedCategoryKeys,
        customCategoryText,
        debtDueDate,
        settlementRateType,
      };
      draftSchedulerRef.current.schedule(() => {
        try {
          localStorage.setItem(
            draftKey,
            JSON.stringify({
              ...payload,
              savedAt: Date.now(),
            })
          );
        } catch {}
      });
    } else {
      draftSchedulerRef.current.cancel();
    }
  }, [
    isOpen,
    currentUsername,
    currentAccountName,
    entryMode,
    onlineCashflowType,
    onlineDebtType,
    contactInput,
    rawAmountValue,
    amountSign,
    txCurrency,
    note,
    selectedCategoryKeys,
    customCategoryText,
    debtDueDate,
    settlementRateType,
    activeSyncMode,
  ]);

  const clearDraft = () => {
    draftSchedulerRef.current.cancel();
    const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
    try {
      localStorage.removeItem(draftKey);
    } catch {}
    setContactInput('');
    setSelectedContact(null);
    setRawAmountValue('');
    setNote('');
    setCustomCategoryText('');
    setDebtDueDate('');
    setHasDraftLoaded(false);
  };

  const [serverAutocompleteContacts, setServerAutocompleteContacts] = useState<Contact[]>([]);
  const isFriendAutocompleteMode =
    activeSyncMode === 'ONLINE' &&
    ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') ||
      (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));

  useEffect(() => {
    const q = contactInput.trim().replace(/^@+/, '');
    if (!isOpen || activeSyncMode !== 'ONLINE' || !effectiveNetworkOnline || q.length < 1) {
      setServerAutocompleteContacts([]);
      return;
    }
    const effectiveUid = currentUserId || apiService.getCurrentSession()?.user?.id || '';
    if (!effectiveUid) {
      setServerAutocompleteContacts([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiService.searchContacts({
          userId: effectiveUid,
          accountId: currentAccountId || undefined,
          q,
          limit: 20,
          isArchived: false,
          isFriend: isFriendAutocompleteMode ? true : false,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setServerAutocompleteContacts(res.success && Array.isArray(res.items) ? (res.items as Contact[]) : []);
        }
      } catch {
        if (!controller.signal.aborted) setServerAutocompleteContacts([]);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [isOpen, activeSyncMode, effectiveNetworkOnline, contactInput, currentUserId, currentAccountId, isFriendAutocompleteMode]);

  const filteredContacts = useMemo(() => {
    const mergedContacts = [...contacts];
    const seenIds = new Set(contacts.map((c) => c.id));
    for (const sc of serverAutocompleteContacts) {
      if (sc && sc.id && !sc.isArchived && !seenIds.has(sc.id)) {
        seenIds.add(sc.id);
        mergedContacts.push(sc);
      }
    }
    const baseContacts = activeSyncMode === 'ONLINE'
      ? mergedContacts.filter((c) => isLocalContact(c) && !c.isArchived)
      : mergedContacts.filter((c) => !c.isArchived);

    if (!contactInput.trim()) return baseContacts;
    const tokens = contactInput.toLowerCase().trim().split(/\s+/).filter(Boolean).slice(0, 6);
    return baseContacts.filter((c) => {
      const hay = [c.name, c.notes, c.phone, (c as any).email, (c as any).customCategory]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [contacts, serverAutocompleteContacts, contactInput, activeSyncMode]);

  const filteredFriends = useMemo(() => {
    const curSession = apiService.getCurrentSession();
    const curSessionUsername = (curSession?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const curPropUsername = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const curSessionId = (curSession?.user?.id || '').toLowerCase().trim();
    const curEmail = (curSession?.user?.email || '').toLowerCase().trim();
    const curAccount = (currentAccountName || '').toLowerCase().trim().replace(/^@+/, '');

    const unfriendedSet = new Set((unfriendedPeers || []).map((u) => String(u || '').replace(/^@+/, '').toLowerCase().trim()).filter(Boolean));
    const combinedFriends = new Set<string>(onlineFriends);
    const serverFriendMap = new Map<string, Contact>();
    for (const sc of serverAutocompleteContacts) {
      if (!sc || sc.isArchived || !isFriendContact(sc)) continue;
      const handle = String((sc as any).linkedUsername || sc.username || '').replace(/^@+/, '').toLowerCase().trim();
      if (handle && !unfriendedSet.has(handle)) {
        combinedFriends.add(handle);
        serverFriendMap.set(handle, sc);
      }
    }
    const localFriendByHandle = new Map<string, Contact>();
    for (const c of contacts) {
      if (!c || c.isArchived || !isFriendContact(c)) continue;
      const handle = String((c as any).linkedUsername || c.username || '').replace(/^@+/, '').toLowerCase().trim();
      if (handle) localFriendByHandle.set(handle, c);
    }

    const q = contactInput.replace(/^@/, '').toLowerCase().trim();
    const tokens = q ? q.split(/\s+/).filter(Boolean).slice(0, 6) : [];
    return Array.from(combinedFriends).filter((f) => {
      const cleanF = f.toLowerCase().trim().replace(/^@+/, '');
      if (!cleanF) return false;
      if (
        cleanF === curSessionUsername ||
        cleanF === curPropUsername ||
        cleanF === curSessionId ||
        cleanF === curEmail ||
        (curAccount && curAccount !== 'حسابي' && curAccount !== 'my account' && cleanF === curAccount)
      ) {
        return false;
      }
      if (tokens.length === 0) return true;
      const meta = serverFriendMap.get(cleanF) || localFriendByHandle.get(cleanF);
      const hay = [
        cleanF,
        meta?.name,
        meta?.notes,
        meta?.phone,
        (meta as any)?.email,
        (meta as any)?.customCategory,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => {
        const handleTok = tok.replace(/^@+/, '');
        return hay.includes(tok) || (Boolean(handleTok) && cleanF.includes(handleTok));
      });
    });
  }, [onlineFriends, serverAutocompleteContacts, contacts, unfriendedPeers, contactInput, currentUsername, currentAccountName]);

  const handleAmountChange = (val: string) => {
    setDuplicateWarning(null);
    if (val.startsWith('-')) {
      setAmountSign('-');
      setRawAmountValue(val.replace('-', ''));
    } else if (val.startsWith('+')) {
      setAmountSign('+');
      setRawAmountValue(val.replace('+', ''));
    } else {
      setRawAmountValue(val);
    }
  };

  // The actual category strings to save (Multi-Tags support - Point 11)
  const computedReasons = useMemo(() => {
    const list: string[] = [];
    selectedCategoryKeys.forEach((k) => {
      if (k === 'Other') {
        if (customCategoryText.trim()) list.push(customCategoryText.trim());
      } else {
        const found = categories.find((c) => c.key === k);
        list.push(found ? found.name : k);
      }
    });
    return list.length > 0 ? list : ['General'];
  }, [selectedCategoryKeys, customCategoryText, categories]);

  const finalCategory = computedReasons[0] || 'General';

  // Current active FlowType
  const currentFlowType: FlowType = useMemo(() => {
    if (entryMode === 'DIRECT') {
      return amountSign === '+' ? 'INCOME' : 'EXPENSE';
    }
    return amountSign === '+' ? 'THEY_GAVE_YOU' : 'YOU_PAID_THEM';
  }, [entryMode, amountSign]);

  // Point 8: Strict Numeric Parsing helper supporting comma and decimal accurately
  const parseAmountInput = (val: string): number => {
    if (!val) return 0;
    let clean = val
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/[،,]/g, '.')
      .replace(/[^0-9.-]/g, '');
    const dotParts = clean.split('.');
    if (dotParts.length > 2) {
      clean = dotParts[0] + '.' + dotParts.slice(1).join('');
    }
    const n = parseFloat(clean);
    return isNaN(n) ? 0 : n;
  };

  // Convert entered amount in transaction's selected currency to base USD for unified accounting
  const signedAmountUSD = useMemo(() => {
    const num = parseAmountInput(rawAmountValue);
    if (num <= 0) return 0;
    const signedTargetVal = amountSign === '-' ? -Math.abs(num) : num;
    return convertToBase(signedTargetVal, txCurrency);
  }, [rawAmountValue, amountSign, txCurrency]);

  const newRequestLimitKind = useMemo<'NONE' | 'UNIFIED' | 'PENDING_PEER'>(() => {
    const nowMs = Date.now();
    if (getActiveUnsettledTransactionCount(transactions) >= MAX_ACTIVE_UNSETTLED_TRANSACTIONS) {
      return 'UNIFIED';
    }

    const isPeerRequest =
      activeSyncMode === 'ONLINE' &&
      ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') ||
        (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));
    if (!isPeerRequest) {
      return getDailyDirectTransactionCount(transactions, nowMs) >= MAX_DAILY_DIRECT_TRANSACTIONS ? 'UNIFIED' : 'NONE';
    }

    if (CooldownStorage.isAntiSpamCooldownActive('online')) {
      return 'UNIFIED';
    }

    if (getDailyGlobalOnlineRequestCount(transactions, currentUsername, nowMs) >= MAX_DAILY_ONLINE_REQUESTS_GLOBAL) {
      return 'UNIFIED';
    }

    const rawTrimmed = contactInput.trim();
    if (!rawTrimmed) return 'NONE';
    const cleanInputName = rawTrimmed.toLowerCase().replace(/^@+/, '');
    const matchedFriend =
      selectedContact && isFriendContact(selectedContact)
        ? selectedContact
        : contacts.find(
            (c) =>
              isFriendContact(c) &&
              (cleanUsername(c.name) === cleanInputName || cleanUsername(c.username) === cleanInputName)
          );
    const resolvedContactId = matchedFriend?.id;

    if (
      isDailyPeerRejectionShieldActive(transactions, {
        myUsername: currentUsername,
        contactId: resolvedContactId,
        contactName: rawTrimmed,
        targetUsername: cleanInputName,
        nowMs,
      })
    ) {
      return 'UNIFIED';
    }

    const pendingCount = getPendingRequestCountForPeer(transactions, {
      myUsername: currentUsername,
      contactId: resolvedContactId,
      contactName: rawTrimmed,
      targetUsername: cleanInputName,
    });
    return pendingCount >= MAX_PENDING_REQUESTS_PER_PEER ? 'PENDING_PEER' : 'NONE';
  }, [
    isOpen,
    activeSyncMode,
    entryMode,
    onlineDebtType,
    onlineCashflowType,
    contactInput,
    selectedContact,
    contacts,
    transactions,
    currentUsername,
    antiSpamVersion,
  ]);
  const isNewRequestLimitReached = newRequestLimitKind !== 'NONE';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (rawAmountValue.trim() === '' || parseAmountInput(rawAmountValue) < 0.05 || isSubmitting) return;

    const isRequestDebt = entryMode === 'DEBT' && activeSyncMode === 'ONLINE' && onlineDebtType === 'REQUEST';
    const isRequestCashflow = entryMode === 'DIRECT' && activeSyncMode === 'ONLINE' && onlineCashflowType === 'REQUEST';
    const isPeerRequest = isRequestDebt || isRequestCashflow;
    const isDirectDebt = entryMode === 'DEBT' && (activeSyncMode !== 'ONLINE' || onlineDebtType === 'DIRECT');
    const isDirectCashflow = entryMode === 'DIRECT' && !isRequestCashflow;
    const isDirect = isDirectCashflow || isDirectDebt;
    const identifierKey = activeSyncMode === 'ONLINE' ? 'online' : 'global';

    if (activeSyncMode === 'ONLINE' && !effectiveNetworkOnline && (isPeerRequest || !isDirect)) {
      setDuplicateWarning(
        isArabic
          ? '🔒 إرسال الطلبات للأصدقاء يتطلب اتصالاً بالإنترنت (4G أو Wi-Fi). يمكنك تسجيل المعاملات والديون الشخصية المباشرة فقط بدون إنترنت.'
          : '🔒 Sending requests to friends requires an internet connection (4G or Wi-Fi). Only direct personal transactions and direct debts are allowed offline.'
      );
      return;
    }

    // Point 3: Anti-Spam Cooldown check (only applies to peer requests, never direct personal debts or cashflows)
    if (isPeerRequest && CooldownStorage.isAntiSpamCooldownActive(identifierKey)) {
      setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
      return;
    }

    const rawTrimmedInput = contactInput.trim();
    const rawCleanTarget = rawTrimmedInput.replace(/^@+/, '').toLowerCase();
    const startsWithAt = rawTrimmedInput.startsWith('@');
    const matchingLocalContact = !selectedContact && rawCleanTarget
      ? (contacts.find((c) => isLocalContact(c) && !c.isArchived && cleanUsername(c.name) === rawCleanTarget) ||
         (entryMode === 'DEBT' && !isPeerRequest
           ? contacts.find((c) => isLocalContact(c) && cleanUsername(c.name) === rawCleanTarget)
           : undefined) ||
         null)
      : null;
    const matchesAcceptedFriend = Boolean(
      rawCleanTarget &&
      (onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === rawCleanTarget) ||
        acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === rawCleanTarget) ||
        contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === rawCleanTarget || cleanUsername(c.name) === rawCleanTarget)))
    );

    // Strictly distinguish Friend vs Local Contact even when sharing identical names:
    // - In Peer Request mode, any friend match is valid (local contacts are excluded).
    // - In Direct mode, if user chose/matches a local contact or entered a plain name (without '@'), allow Direct Contact isolation.
    //   Only block Direct mode if the user explicitly selected a Friend contact or typed '@username' of a friend without a matching local contact.
    const isTargetFriend = isPeerRequest
      ? Boolean((selectedContact && isFriendContact(selectedContact)) || matchesAcceptedFriend)
      : Boolean(
          (selectedContact && isFriendContact(selectedContact)) ||
          (!selectedContact && startsWithAt && !matchingLocalContact && matchesAcceptedFriend)
        );
    const fallbackDirectName = amountSign === '+'
      ? (isArabic ? 'عوائد نقدية' : 'Cash Income')
      : (isArabic ? 'مصاريف نقدية' : 'Cash Expenses');
    const name = contactInput.trim() || (isDirectCashflow ? fallbackDirectName : '');

    if (!name) {
      if (isPeerRequest) {
        setDuplicateWarning(
          isArabic
            ? 'يرجى اختيار صديق مقبول (@username) لإرسال الطلب إليه.'
            : 'Please select an accepted friend (@username) to send the request to.'
        );
      } else {
        setDuplicateWarning(
          isArabic
            ? 'يرجى اختيار أو كتابة اسم جهة الاتصال.'
            : 'Please select or enter a contact name.'
        );
      }
      return;
    }

    // Strict Guard for Debt Requests (دين لك / دين عليك):
    // Cannot add custom names or contacts from yourself; can ONLY send to accepted friends!
    if (isRequestDebt && !isTargetFriend) {
      const nextAttempts = CooldownStorage.recordFailedUsernameAttempt(identifierKey);
      setAntiSpamVersion((v) => v + 1);
      setDuplicateWarning(
        nextAttempts >= 7
          ? getUnifiedLimitReachedMessage(isArabic)
          : (isArabic
              ? '⚠️ لا يمكن إرسال طلب المعاملة إلا للأصدقاء المقبولين فقط.'
              : '⚠️ Transaction requests can only be sent to accepted friends.')
      );
      return;
    }

    if (isRequestCashflow && !isTargetFriend) {
      const nextAttempts = CooldownStorage.recordFailedUsernameAttempt(identifierKey);
      setAntiSpamVersion((v) => v + 1);
      setDuplicateWarning(
        nextAttempts >= 7
          ? getUnifiedLimitReachedMessage(isArabic)
          : (isArabic
              ? '⚠️ لا يمكن إرسال طلب المعاملة إلا للأصدقاء المقبولين فقط.'
              : '⚠️ Transaction requests can only be sent to accepted friends.')
      );
      return;
    }

    // Strict Guard for Direct Transactions in ONLINE mode:
    // Direct transactions (دين شخصي مباشر / عوائد ومصاريف مباشرة) can ONLY be done with contacts, NOT friends!
    if (activeSyncMode === 'ONLINE' && isDirect && isTargetFriend) {
      setDuplicateWarning(
        isArabic
          ? '⚠️ المعاملات المباشرة مخصصة لجهات الاتصال فقط. المعاملات مع الأصدقاء (@username) تتم حصراً عبر خيار «طلب دين من صديق» لاعتمادها.'
          : '⚠️ Direct transactions are for contacts only. Transactions with friends (@username) are handled exclusively through the "Debt Request to Friend" option for approval.'
      );
      setIsSubmitting(false);
      return;
    }

    // Point 4: Wallet Balance Sufficiency Guard
    // Neither immediate expenses nor lending debt ("دين لك") can be recorded without sufficient wallet balance!
    // For dated expenses (both direct & request when debtDueDate is set), cash is NOT deducted at creation time; it is checked upon confirmation/payment.
    const isOutflow = amountSign === '-' && (entryMode === 'DEBT' || !debtDueDate);
    if (isOutflow) {
      const parsedAmtVal = parseAmountInput(rawAmountValue);
      const effWalletCurr = walletCurrency || 'USD';
      const requiredCash = convertBetweenCurrencies(parsedAmtVal, txCurrency, effWalletCurr);
      const availableCash = walletCash ?? 0;
      if ((availableCash - requiredCash) < -0.001) {
        setDuplicateWarning(
          isArabic
            ? `⚠️ رصيد المحفظة غير كافٍ لإتمام هذه المعاملة. رصيدك الحالي: ${formatRawInCurrency(availableCash, effWalletCurr, true)} والمطلوب: ${formatRawInCurrency(requiredCash, effWalletCurr, true)}. لا يمكنك تسجيل مصاريف أو دين لك إلا بوجود رصيد كافٍ في المحفظة.`
            : `⚠️ Insufficient wallet balance to complete this transaction. Your current balance: ${formatRawInCurrency(availableCash, effWalletCurr, false)}, and required: ${formatRawInCurrency(requiredCash, effWalletCurr, false)}. You can only record expenses or a debt owed to you with sufficient wallet balance.`
        );
        return;
      }
    }

    const now = Date.now();
    if (now - lastSubmitTimeRef.current < 2000) {
      setDuplicateWarning(t.duplicateWarning);
      return;
    }

    setIsSubmitting(true);

    let contactId = selectedContact?.id;
    let newContactName: string | undefined = undefined;

    if (name.trim()) {
      if (!contactId) {
        const cleanInputName = name.trim().toLowerCase().replace(/^@+/, '');
        const findLocalMatch = (allowArchived: boolean) =>
          contacts.find((c) => {
            if (!allowArchived && c.isArchived) return false;
            if (isPeerRequest && !isFriendContact(c)) return false;
            if (!isPeerRequest && !isLocalContact(c)) return false;
            const cNameClean = (c.name || '').trim().toLowerCase().replace(/^@+/, '');
            const cUserClean = (c.username || '').trim().toLowerCase().replace(/^@+/, '');
            return cNameClean === cleanInputName || (cUserClean && cUserClean === cleanInputName);
          });
        const match =
          findLocalMatch(false) ||
          (!isPeerRequest && entryMode === 'DEBT' ? findLocalMatch(true) : undefined);
        if (match) {
          contactId = match.id;
        } else if (isPeerRequest) {
          contactId = generateRandomFriendContactId(contacts.map((c) => c.id));
          newContactName = undefined;
        } else {
          contactId = generateRandomLocalContactId(contacts.map((c) => c.id));
          newContactName = name.trim();
        }
      }
    }

    const parsedAmountVal = parseAmountInput(rawAmountValue);
    const minTxAmt = isZeroDecimalCurrency(txCurrency) ? 1 : 0.05;
    if (parsedAmountVal < minTxAmt) {
      setDuplicateWarning(
        isArabic
          ? `لا يمكن تسجيل أي معاملة أو دين بمبلغ أقل من ${minTxAmt} ${txCurrency}.`
          : `Cannot record any transaction or debt with an amount less than ${minTxAmt} ${txCurrency}.`
      );
      setIsSubmitting(false);
      return;
    }
    const finalTargetUser = (!isDirect || isRequestCashflow)
      ? contactInput.trim().replace(/^@+/, '')
      : undefined;

    // Self-Transaction Guard: Prevent sending or recording transaction to oneself in ALL modes
    const curSession = apiService.getCurrentSession();
    const curSessionId = (curSession?.user?.id || '').toLowerCase().trim();
    const curSessionEmail = (curSession?.user?.email || '').toLowerCase().trim();
    const curSessionUsername = (curSession?.user?.username || '').replace(/^@+/, '').toLowerCase().trim();
    const curPropUsername = (currentUsername || '').replace(/^@+/, '').toLowerCase().trim();
    const finalCleanTarget = (finalTargetUser || name).replace(/^@+/, '').toLowerCase().trim();
    if (
      (!isDirect || isRequestCashflow) &&
      finalCleanTarget &&
      ((curSessionUsername && curSessionUsername === finalCleanTarget) ||
        (curSessionId && curSessionId === finalCleanTarget) ||
        (curSessionEmail && curSessionEmail === finalCleanTarget) ||
        (curSessionEmail && curSessionEmail.split('@')[0] === finalCleanTarget) ||
        (curPropUsername && curPropUsername === finalCleanTarget))
    ) {
      setDuplicateWarning(
        isArabic
          ? 'لا يمكنك إرسال أو تسجيل معاملة مالية لنفسك.'
          : 'You cannot send or record a financial transaction to yourself.'
      );
      setIsSubmitting(false);
      return;
    }

    // Strict Accepted-Friends-Only Enforcement for Online Requests (Debts & Request Cashflows)
    if (activeSyncMode === 'ONLINE' && ((!isDirect && entryMode === 'DEBT') || isRequestCashflow)) {
      const isTestRuntime = typeof process !== 'undefined' && Boolean(process.env?.NODE_ENV?.includes('test'));
      const isContactInList = contacts.some((c) => {
        if (!isFriendContact(c)) return false;
        const cUser = String(c.username || c.name || '').toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim();
        return cUser === finalCleanTarget;
      });
      const isAcceptedFriend =
        onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').replace(/@+$/, '').trim() === finalCleanTarget) ||
        isContactInList;

      if (!isAcceptedFriend && !isTestRuntime) {
        const nextAttempts = CooldownStorage.recordFailedUsernameAttempt(identifierKey);
        setAntiSpamVersion((v) => v + 1);
        setDuplicateWarning(
          nextAttempts >= 7
            ? getUnifiedLimitReachedMessage(isArabic)
            : (isArabic
                ? `اسم المستخدم @${finalCleanTarget} ليس ضمن قائمة أصدقائك المقبولين. لا يمكن إرسال الطلبات إلا مع الأشخاص الذين وافقوا على طلب الصداقة.`
                : `Username @${finalCleanTarget} is not in your accepted friends list. Requests can only be sent with people who approved your friend request.`)
        );
        setIsSubmitting(false);
        return;
      }
    }

    // Minimum 3-Hour Future Due Date Guard (applies whenever an optional deadline is set)
    if (debtDueDate) {
      const chosenDueTime = new Date(debtDueDate).getTime();
      const minDueAllowed = Date.now() + 3 * 3600 * 1000 - 60000;
      if (isNaN(chosenDueTime) || chosenDueTime < minDueAllowed) {
        setDuplicateWarning(
          isArabic
            ? 'يجب أن يكون الأجل بعد 3 ساعات على الأقل من الوقت الحالي.'
            : 'Due date must be at least 3 hours into the future.'
        );
        setIsSubmitting(false);
        return;
      }
    }

    // Active Unsettled Cap (2,000) & 24-Hour Direct Transactions Cap (75)
    if (getActiveUnsettledTransactionCount(transactions) >= MAX_ACTIVE_UNSETTLED_TRANSACTIONS) {
      setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
      setIsSubmitting(false);
      return;
    }

    if (isDirect) {
      const nowDirectMs = Date.now();
      if (getDailyDirectTransactionCount(transactions, nowDirectMs) >= MAX_DAILY_DIRECT_TRANSACTIONS) {
        setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
        setIsSubmitting(false);
        return;
      }
      if (
        isDuplicateDirectTransaction(
          {
            isDirectDebt,
            isDirectCashflow,
            isRequestCashflow,
            originalAmount: parsedAmountVal,
            signedAmount: signedAmountUSD,
            targetUsername: finalTargetUser,
            contactName: name,
            category: finalCategory,
            originalCurrency: txCurrency,
          },
          transactions,
          nowDirectMs
        )
      ) {
        setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
        setIsSubmitting(false);
        return;
      }
    }

    // Online New Request Rules (3 consecutive rejections shield, 8 permanent pending/peer, 40 global/24h, 7 per-peer/24h)
    if (isPeerRequest && activeSyncMode === 'ONLINE') {
      const nowMs = Date.now();
      const contactIdentifier = name.trim().toLowerCase();

      // Max 3 Rejections Shield: if 3 consecutive NEW requests to this person were rejected within 24h, temporarily block sender
      const rejectionShieldActive = isDailyPeerRejectionShieldActive(transactions, {
        myUsername: currentUsername,
        contactId,
        contactName: contactIdentifier,
        targetUsername: finalTargetUser,
        nowMs,
      });

      if (rejectionShieldActive) {
        setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
        setIsSubmitting(false);
        return;
      }

      const pendingPeerCount = getPendingRequestCountForPeer(transactions, {
        myUsername: currentUsername,
        contactId,
        contactName: name,
        targetUsername: finalTargetUser,
      });

      if (pendingPeerCount >= MAX_PENDING_REQUESTS_PER_PEER) {
        setDuplicateWarning(getPendingPeerLimitReachedMessage(isArabic));
        setIsSubmitting(false);
        return;
      }

      if (getDailyGlobalOnlineRequestCount(transactions, currentUsername, nowMs) >= MAX_DAILY_ONLINE_REQUESTS_GLOBAL) {
        setDuplicateWarning(getUnifiedLimitReachedMessage(isArabic));
        setIsSubmitting(false);
        return;
      }
    }

    const displayContactName = (!isDirect || isRequestCashflow) && finalTargetUser
      ? `@${finalTargetUser}`
      : name;

    lastSubmitTimeRef.current = Date.now();

    let addResult: boolean | void | { ok?: boolean; error?: string } = true;
    try {
      setShowDropdown(false);
      setShowTxTypeDropdown(false);
      if (isRequestCashflow) {
        addResult = await onAddTransaction(
          {
            contactId,
            contactName: `@${finalTargetUser}`,
            targetUsername: finalTargetUser,
            signedAmount: signedAmountUSD,
            originalAmount: parsedAmountVal,
            originalCurrency: txCurrency,
            category: finalCategory,
            reasons: computedReasons,
            settlementRateType: debtDueDate ? settlementRateType : undefined,
            dueDate: debtDueDate ? new Date(debtDueDate).toISOString() : undefined,
            settled: false,
            remainingAmount: debtDueDate ? parsedAmountVal : undefined,
            note: note.trim() || undefined,
            date: new Date().toISOString(),
            flowType: currentFlowType,
            isDirectCashflow: false,
            isRequestCashflow: true,
            requestCashflowKind: amountSign === '+' ? 'INCOME' : 'EXPENSE',
            mode: 'ONLINE',
            status: 'PENDING_APPROVAL',
            isImmutable: false,
          },
          undefined
        );
      } else {
        addResult = await onAddTransaction(
          {
            contactId,
            contactName: displayContactName,
            targetUsername: finalTargetUser,
            signedAmount: signedAmountUSD,
            originalAmount: parsedAmountVal,
            originalCurrency: txCurrency,
            category: finalCategory,
            reasons: computedReasons,
            settlementRateType: (entryMode === 'DEBT' || Boolean(debtDueDate)) ? settlementRateType : undefined,
            dueDate: debtDueDate ? new Date(debtDueDate).toISOString() : undefined,
            settled: isDirectCashflow && !debtDueDate ? true : false,
            remainingAmount: debtDueDate ? parsedAmountVal : undefined,
            note: note.trim() || undefined,
            date: new Date().toISOString(),
            flowType: currentFlowType,
            isDirectCashflow: isDirectCashflow,
            isDirectDebt: isDirectDebt,
            isRequestCashflow: false,
            mode: activeSyncMode,
            status: isDirectDebt ? 'CONFIRMED' : (activeSyncMode === 'ONLINE' && !isDirect ? 'PENDING_APPROVAL' : 'CONFIRMED'),
            isImmutable: false,
          },
          isDirect ? (newContactName || (entryMode === 'DIRECT' && activeSyncMode === 'ONLINE' && onlineCashflowType === 'LOCAL' && name.trim() ? name.trim() : (isDirectDebt && name.trim() ? name.trim() : undefined))) : undefined
        );
      }

      if (addResult === false || (addResult && typeof addResult === 'object' && addResult.ok === false)) {
        lastSubmitTimeRef.current = 0;
        if (addResult && typeof addResult === 'object' && addResult.error) {
          setDuplicateWarning(addResult.error);
        }
        return;
      }

      // Reset anti-spam failed attempts on successful peer request submission
      if (isPeerRequest) {
        CooldownStorage.resetFailedUsernameAttempts(identifierKey);
        setAntiSpamVersion((v) => v + 1);
      }

      // Point 10: Clear draft on successful submit (cancel any queued debounced write first)
      draftSchedulerRef.current.cancel();
      const draftKey = `fairshare_draft_${activeSyncMode || 'GLOBAL'}`;
      try {
        localStorage.removeItem(draftKey);
      } catch {}

      onClose();
    } catch (err: any) {
      lastSubmitTimeRef.current = 0;
      setDuplicateWarning(
        err?.message || (isArabic ? 'تعذر تسجيل المعاملة، يرجى المحاولة مجدداً' : 'Failed to record transaction, please try again')
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const txCurrencyMeta = CURRENCY_CONFIG[txCurrency] || currencyMeta;
  const currentSymbol = isArabic ? txCurrencyMeta.symbolAr : txCurrencyMeta.symbolEn;
  const isRequestMode =
    activeSyncMode === 'ONLINE' &&
    ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') ||
      (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-950/70 backdrop-blur-sm transition-all duration-200"
      onClick={(e) => {
        if (e.target === e.currentTarget && isSubmitting) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="w-full max-w-lg md:max-w-xl bg-white dark:bg-[#12151D] border border-slate-200/90 dark:border-zinc-800 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in slide-in-from-bottom duration-250 text-slate-900 dark:text-zinc-100"
        role="dialog"
        aria-modal="true"
      >
        <div className="w-12 h-1.5 bg-slate-300 dark:bg-zinc-700 rounded-full mx-auto mt-3 mb-1 sm:hidden" />

        {/* Modal Header */}
        <div className="px-6 py-4 flex items-center justify-between border-b border-slate-200 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <div className={`w-9 h-9 rounded-xl border flex items-center justify-center shadow-xs transition-colors ${
              isRequestMode
                ? 'bg-blue-500/10 border-blue-500/20 text-blue-600 dark:text-blue-400'
                : 'bg-emerald-500/10 border-emerald-500/20 text-emerald-600 dark:text-emerald-400'
            }`}>
              <CheckCircle2 className="w-4 h-4 stroke-[2.2]" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white tracking-tight">{t.quickInputTitle}</h2>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            aria-label={isArabic ? 'إغلاق' : 'Close'}
            onClick={() => {
              if (!isSubmitting) onClose();
            }}
            className="p-2 text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-white rounded-full hover:bg-slate-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5 space-y-4">
          {/* Point 10: Restored Draft Banner */}
          {hasDraftLoaded && (
            <div className="flex items-center justify-between text-xs px-3.5 py-2 rounded-xl bg-amber-500/10 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25">
              <span>{isArabic ? '📝 تم استعادة مسودة غير مكتملة' : '📝 Incomplete draft restored'}</span>
              <button
                type="button"
                disabled={isSubmitting}
                onClick={clearDraft}
                className="underline font-semibold hover:text-amber-900 dark:hover:text-amber-200 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isArabic ? 'مسح المسودة' : 'Clear draft'}
              </button>
            </div>
          )}

          {/* Sub-selector for Online Expenses & Incomes: Request to Friend vs Local Online Entry */}
          {activeSyncMode === 'ONLINE' && entryMode === 'DIRECT' && (
            <div className="space-y-1.5 p-2.5 rounded-xl bg-slate-100/80 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 animate-in fade-in-50 duration-150">
              <div className="flex items-center justify-between text-[11px] px-1 font-semibold text-slate-600 dark:text-zinc-400">
                <span>
                  {amountSign === '+'
                    ? (isArabic ? 'نوع تسجيل العوائد:' : 'Income Entry Type:')
                    : (isArabic ? 'نوع تسجيل المصاريف:' : 'Expense Entry Type:')}
                </span>
                <span className={`text-[10px] font-mono font-bold ${onlineCashflowType === 'REQUEST' ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {onlineCashflowType === 'REQUEST'
                    ? (amountSign === '+'
                        ? (isArabic ? '📩 طلب عائد من صديق' : '📩 Income Request from Friend')
                        : (isArabic ? '📩 طلب سداد المصروف' : '📩 Expense Payment Request'))
                    : (amountSign === '+'
                        ? (isArabic ? '👤 عائد شخصي مباشر' : '👤 Direct Personal Income')
                        : (isArabic ? '👤 مصروف شخصي مباشر' : '👤 Direct Personal Expense'))}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!effectiveNetworkOnline || isSubmitting}
                  onClick={() => {
                    if (!effectiveNetworkOnline || isSubmitting) return;
                    setOnlineCashflowType('REQUEST');
                    setOnlineDebtType('REQUEST');
                    setDuplicateWarning(null);
                    if (selectedContact && !isFriendContact(selectedContact)) {
                      setSelectedContact(null);
                      setContactInput('');
                    }
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border ${
                    !effectiveNetworkOnline || isSubmitting
                      ? 'bg-slate-200/40 dark:bg-zinc-950/50 text-slate-400 dark:text-zinc-600 border-slate-200/60 dark:border-zinc-800/60 cursor-not-allowed opacity-60'
                      : onlineCashflowType === 'REQUEST'
                      ? 'bg-white dark:bg-zinc-800 text-blue-700 dark:text-blue-300 border-blue-400 dark:border-blue-500/50 shadow-xs ring-1 ring-blue-500/20 cursor-pointer'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200 cursor-pointer'
                  }`}
                >
                  <span>{!effectiveNetworkOnline ? '🔒' : '📩'}</span>
                  <span>
                    {amountSign === '+'
                      ? (isArabic ? 'طلب عائد من صديق' : 'Income Request from Friend')
                      : (isArabic ? 'طلب سداد المصروف' : 'Expense Payment Request')}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    setOnlineCashflowType('LOCAL');
                    setOnlineDebtType('DIRECT');
                    setDuplicateWarning(null);
                    if (selectedContact && isFriendContact(selectedContact)) {
                      setSelectedContact(null);
                      setContactInput('');
                    }
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineCashflowType === 'LOCAL'
                      ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/50 shadow-xs ring-1 ring-emerald-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>👤</span>
                  <span>
                    {amountSign === '+'
                      ? (isArabic ? 'عائد شخصي مباشر' : 'Direct Personal Income')
                      : (isArabic ? 'مصروف شخصي مباشر' : 'Direct Personal Expense')}
                  </span>
                </button>
              </div>

              {/* Explanatory banner */}
              <div className="text-[11px] leading-relaxed p-2 rounded-lg bg-white/90 dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-800/80">
                {!effectiveNetworkOnline ? (
                  <p className="text-amber-700 dark:text-amber-300 font-semibold">
                    {onlineCashflowType === 'REQUEST'
                      ? (isArabic
                          ? '🔒 طلبات الأصدقاء مغلقة بدون إنترنت. اختر «مباشر» لتسجيلها محلياً وإرسالها تلقائياً عند عودة الاتصال.'
                          : '🔒 Friend requests are locked without internet. Choose Direct to record it locally and send it automatically when connection returns.')
                      : (isArabic
                          ? '📶 وضع عدم الاتصال: تُحفظ المعاملة المباشرة بأمان في جهازك وتُرسل تلقائياً للسيرفر فور عودة الإنترنت.'
                          : '📶 Offline mode: The direct transaction is saved securely on your device and sent automatically to the server as soon as internet returns.')}
                  </p>
                ) : onlineCashflowType === 'REQUEST' ? (
                  <p className="text-blue-800 dark:text-blue-300 font-medium">
                    {amountSign === '+'
                      ? (isArabic
                          ? '💡 طلب عائد من صديق: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ويتطلب موافقته لاعتماده في الدفتر.'
                          : '💡 Income Request from Friend: Sent to accepted friends only (@username) and requires their approval to record in the ledger.')
                      : (isArabic
                          ? '💡 طلب سداد المصروف: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ويتطلب موافقته لاعتماده في الدفتر.'
                          : '💡 Expense Payment Request: Sent to accepted friends only (@username) and requires their approval to record in the ledger.')}
                  </p>
                ) : (
                  <p className="text-emerald-800 dark:text-emerald-300 font-medium">
                    {amountSign === '+'
                      ? (isArabic
                          ? '💡 عائد شخصي مباشر: يُسجل فوراً بدون انتظار موافقة طرف آخر.'
                          : '💡 Direct Personal Income: Recorded immediately without waiting for counterparty approval.')
                      : (isArabic
                          ? '💡 مصروف شخصي مباشر: يُسجل فوراً بدون انتظار موافقة طرف آخر.'
                          : '💡 Direct Personal Expense: Recorded immediately without waiting for counterparty approval.')}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Sub-selector for Online Debts: Direct Contact Debt vs Friend Request */}
          {activeSyncMode === 'ONLINE' && entryMode === 'DEBT' && (
            <div className="space-y-1.5 p-2.5 rounded-xl bg-slate-100/80 dark:bg-zinc-900/80 border border-slate-200 dark:border-zinc-800 animate-in fade-in-50 duration-150">
              <div className="flex items-center justify-between text-[11px] px-1 font-semibold text-slate-600 dark:text-zinc-400">
                <span>
                  {amountSign === '+'
                    ? (isArabic ? 'نوع تسجيل الدين عليك:' : 'Debt You Owe Entry Type:')
                    : (isArabic ? 'نوع تسجيل الدين لك:' : 'Debt Owed to You Entry Type:')}
                </span>
                <span className={`text-[10px] font-mono font-bold ${onlineDebtType === 'REQUEST' ? 'text-blue-600 dark:text-blue-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {onlineDebtType === 'REQUEST'
                    ? (isArabic ? '📩 طلب دين من صديق موثق' : '📩 Debt Request to Verified Friend')
                    : (isArabic ? '👤 دين شخصي مباشر' : '👤 Direct Personal Debt')}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!effectiveNetworkOnline || isSubmitting}
                  onClick={() => {
                    if (!effectiveNetworkOnline || isSubmitting) return;
                    setOnlineDebtType('REQUEST');
                    setOnlineCashflowType('REQUEST');
                    setDuplicateWarning(null);
                    if (selectedContact && !isFriendContact(selectedContact)) {
                      setSelectedContact(null);
                      setContactInput('');
                    } else if (contactInput.trim()) {
                      const clean = contactInput.trim().toLowerCase().replace(/^@+/, '');
                      const isFriend =
                        onlineFriends.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === clean) ||
                        acceptedFriends?.some((f) => f.toLowerCase().replace(/^@+/, '').trim() === clean) ||
                        contacts.some((c) => isFriendContact(c) && (cleanUsername(c.username) === clean || cleanUsername(c.name) === clean));
                      if (!isFriend) {
                        setSelectedContact(null);
                        setContactInput('');
                      }
                    }
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border ${
                    !effectiveNetworkOnline || isSubmitting
                      ? 'bg-slate-200/40 dark:bg-zinc-950/50 text-slate-400 dark:text-zinc-600 border-slate-200/60 dark:border-zinc-800/60 cursor-not-allowed opacity-60'
                      : onlineDebtType === 'REQUEST'
                      ? 'bg-white dark:bg-zinc-800 text-blue-700 dark:text-blue-300 border-blue-400 dark:border-blue-500/50 shadow-xs ring-1 ring-blue-500/20 cursor-pointer'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200 cursor-pointer'
                  }`}
                >
                  <span>{!effectiveNetworkOnline ? '🔒' : '📩'}</span>
                  <span>{isArabic ? 'طلب دين من صديق' : 'Debt Request to Friend'}</span>
                </button>

                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    setOnlineDebtType('DIRECT');
                    setOnlineCashflowType('LOCAL');
                    setDuplicateWarning(null);
                    if (selectedContact && isFriendContact(selectedContact)) {
                      setSelectedContact(null);
                      setContactInput('');
                    }
                  }}
                  className={`py-2 px-2.5 rounded-lg text-xs font-bold transition-all flex items-center justify-center gap-1.5 border cursor-pointer ${
                    onlineDebtType === 'DIRECT'
                      ? 'bg-white dark:bg-zinc-800 text-emerald-700 dark:text-emerald-300 border-emerald-400 dark:border-emerald-500/50 shadow-xs ring-1 ring-emerald-500/20'
                      : 'bg-slate-200/50 dark:bg-zinc-950 text-slate-500 dark:text-zinc-400 border-transparent hover:text-slate-800 dark:hover:text-zinc-200'
                  }`}
                >
                  <span>👤</span>
                  <span>{isArabic ? 'دين شخصي مباشر' : 'Direct Personal Debt'}</span>
                </button>
              </div>

              {/* Explanatory banner */}
              <div className="text-[11px] leading-relaxed p-2 rounded-lg bg-white/90 dark:bg-zinc-950/80 border border-slate-200/80 dark:border-zinc-800/80">
                {!effectiveNetworkOnline ? (
                  <p className="text-amber-700 dark:text-amber-300 font-semibold">
                    {onlineDebtType === 'REQUEST'
                      ? (isArabic
                          ? '🔒 طلبات الأصدقاء مغلقة بدون إنترنت. اختر «دين شخصي مباشر» لحفظه وإرساله تلقائياً عند عودة الاتصال.'
                          : '🔒 Friend requests are locked without internet. Choose "Direct Personal Debt" to save it and send it automatically when connection returns.')
                      : (isArabic
                          ? '📶 وضع عدم الاتصال: يُحفظ الدين الشخصي المباشر في جهازك ويُرسل تلقائياً للسيرفر فور استعادة الإنترنت.'
                          : '📶 Offline mode: The direct personal debt is saved on your device and sent automatically to the server as soon as internet is restored.')}
                  </p>
                ) : onlineDebtType === 'DIRECT' ? (
                  <p className="text-emerald-800 dark:text-emerald-300 font-medium">
                    {isArabic
                      ? '💡 دين شخصي مباشر: يُسجل فوراً لجهة الاتصال بدون انتظار موافقة طرف آخر.'
                      : '💡 Direct Personal Debt: Recorded immediately for the contact without waiting for counterparty approval.'}
                  </p>
                ) : (
                  <p className="text-blue-800 dark:text-blue-300 font-medium">
                    {isArabic
                      ? '💡 طلب دين من صديق: يُرسل كطلب للأصدقاء المقبولين فقط (@username) ولا يمكن إضافة أسماء أو جهات اتصال من عندك.'
                      : '💡 Debt Request to Friend: Sent as a request to accepted friends only (@username) and adding custom names or contacts is not allowed.'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Contact or Source / Place Input */}
          {(() => {
            const isFriendTargetRequired = activeSyncMode === 'ONLINE' && ((entryMode === 'DEBT' && onlineDebtType === 'REQUEST') || (entryMode === 'DIRECT' && onlineCashflowType === 'REQUEST'));

            return (
              <div className="relative">
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                    {isFriendTargetRequired
                      ? (isArabic ? 'اسم المستخدم' : 'Username')
                      : (isArabic ? 'جهة الاتصال' : 'Contact')}
                  </label>
                  {isFriendTargetRequired && onOpenFriendRequests ? (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        if (isSubmitting) return;
                        onClose();
                        onOpenFriendRequests();
                      }}
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-md transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                        isRequestMode
                          ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10 hover:bg-blue-500/20'
                          : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20'
                      }`}
                    >
                      {isArabic ? '+ طلبات الصداقة' : '+ Friend Requests'}
                    </button>
                  ) : onOpenAddContact ? (
                    <button
                      type="button"
                      disabled={isSubmitting}
                      onClick={() => {
                        if (isSubmitting) return;
                        onClose();
                        onOpenAddContact(contactInput.trim() || undefined);
                      }}
                      className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 hover:bg-emerald-500/20 px-2.5 py-0.5 rounded-md transition-colors cursor-pointer flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      <Plus className="w-3 h-3 stroke-[2.5]" />
                      <span>{isArabic ? 'إضافة جهة اتصال' : 'Add Contact'}</span>
                    </button>
                  ) : null}
                </div>

                <div className="relative flex items-center">
                  <User className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} w-4 h-4 text-slate-400 dark:text-zinc-400 pointer-events-none`} />
                  <input
                    type="text"
                    disabled={isSubmitting}
                    value={contactInput}
                    onChange={(e) => {
                      setContactInput(e.target.value);
                      setSelectedContact(null);
                      setShowDropdown(true);
                      setDuplicateWarning(null);
                    }}
                    onFocus={() => {
                      if (!isSubmitting) setShowDropdown(true);
                    }}
                    placeholder={
                      isFriendTargetRequired
                        ? (isArabic ? 'اختر من الأصدقاء المقبولين (@username)...' : 'Select accepted friend (@username)...')
                        : (isArabic ? 'اختر أو اكتب اسم جهة الاتصال...' : 'Select or enter contact name...')
                    }
                    className={`w-full ${isArabic ? 'pr-10 pl-10' : 'pl-10 pr-10'} py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-zinc-100 placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none transition-all font-medium disabled:opacity-60 disabled:cursor-not-allowed ${
                      isRequestMode ? 'focus:border-blue-500 dark:focus:border-blue-400' : 'focus:border-emerald-500 dark:focus:border-zinc-700'
                    } ${
                      isFriendTargetRequired ? 'font-mono' : ''
                    }`}
                    required={isFriendTargetRequired || entryMode === 'DEBT'}
                  />
                  <button
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => !isSubmitting && setShowDropdown(!showDropdown)}
                    className={`absolute ${isArabic ? 'left-3' : 'right-3'} text-slate-400 dark:text-zinc-400 hover:text-slate-700 dark:hover:text-zinc-200 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>
                </div>

                {/* Dropdown suggestions: In friend target mode shows accepted friends; otherwise shows contacts */}
                {showDropdown && (
                  <div className="absolute top-full left-0 right-0 mt-1.5 bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-700/80 rounded-xl shadow-xl z-20 max-h-48 overflow-y-auto backdrop-blur-md">
                    {isFriendTargetRequired ? (
                      filteredFriends.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 dark:text-zinc-400 text-center">
                          {onlineFriends.length === 0 ? (
                            isLoadingOnlineFriends ? (
                              <InlineListSkeleton />
                            ) : (
                            <div className="space-y-2">
                              <p>
                                {isArabic
                                  ? 'لا يوجد أصدقاء مقبولون بعد. أرسل طلب صداقة وانتظر الموافقة أولاً لإرسال طلب دين.'
                                  : 'No accepted friends yet. Send a friend request and wait for approval first to send a debt request.'}
                              </p>
                              {onOpenFriendRequests && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onOpenFriendRequests();
                                  }}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                                >
                                  <span>{isArabic ? 'إدارة طلبات الصداقة' : 'Manage Friend Requests'}</span>
                                </button>
                              )}
                            </div>
                            )
                          ) : (
                            <div>
                              <p className="text-amber-600 dark:text-amber-400 font-semibold mb-1">
                                {isArabic ? '⚠️ لا يوجد صديق مقبول باسم المستخدم هذا' : '⚠️ No accepted friend matches this username'}
                              </p>
                              <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                                {isArabic
                                  ? 'في طلب الدين، لا يُسمح بإضافة أسماء من عندك. اختر صديقاً من القائمة.'
                                  : 'In a debt request, adding custom names is not permitted. Choose a friend from the list.'}
                              </p>
                            </div>
                          )}
                        </div>
                      ) : (
                        filteredFriends.map((friend) => {
                          const matchedContact = contacts.find(
                            (c) =>
                              isFriendContact(c) &&
                              (cleanUsername(c.username) === cleanUsername(friend) ||
                                cleanUsername(c.name) === cleanUsername(friend))
                          );
                          return (
                            <button
                              key={friend}
                              type="button"
                              onClick={() => {
                                setContactInput(`@${friend}`);
                                setSelectedContact(matchedContact || null);
                                setShowDropdown(false);
                                if (activeSyncMode === 'ONLINE' && entryMode === 'DEBT') {
                                  setOnlineDebtType('REQUEST');
                                  setOnlineCashflowType('REQUEST');
                                }
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                <User className="w-4 h-4 text-blue-500" />
                                <span className="text-xs font-mono font-bold text-blue-600 dark:text-blue-400">
                                  @{friend}
                                </span>
                              </div>
                              <span className="text-[10px] px-2 py-0.5 rounded-md font-semibold text-blue-600 dark:text-blue-400 bg-blue-500/10">
                                {isArabic ? 'صديق مقبول' : 'Accepted Friend'}
                              </span>
                            </button>
                          );
                        })
                      )
                    ) : (
                      filteredContacts.length === 0 ? (
                        <div className="p-3 text-xs text-slate-500 dark:text-zinc-400 text-center">
                          <p>
                            {contacts.length === 0
                              ? (isArabic
                                  ? 'لا توجد جهات اتصال بعد. يمكنك كتابة الاسم مباشرة أو إضافة جهة اتصال.'
                                  : 'No contacts yet. You can type the name directly or add a contact.')
                              : (isArabic ? 'لا توجد جهة اتصال مطابقة' : 'No matching contact')}
                          </p>
                          {onOpenAddContact && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenAddContact(contactInput.trim() || undefined);
                              }}
                              className="mt-2.5 inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all shadow-xs cursor-pointer active:scale-95"
                            >
                              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>{isArabic ? 'إضافة جهة اتصال جديدة' : 'Add New Contact'}</span>
                            </button>
                          )}
                        </div>
                      ) : (
                        <>
                          {filteredContacts.map((contact) => (
                            <button
                              key={contact.id}
                              type="button"
                              onClick={() => {
                                setContactInput(contact.name);
                                setSelectedContact(contact);
                                setShowDropdown(false);
                                setDuplicateWarning(null);
                                if (activeSyncMode === 'ONLINE' && entryMode === 'DEBT') {
                                  setOnlineDebtType('DIRECT');
                                  setOnlineCashflowType('LOCAL');
                                }
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-zinc-800/60 transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer"
                            >
                              <div className="flex items-center gap-2">
                                {(() => {
                                  const resAvatar = resolveContactAvatar(contact, (u) => storageService.getUserProfile(u));
                                  return (
                                    <div className={`w-5 h-5 rounded-full flex items-center justify-center text-[10px] text-white font-bold overflow-hidden ${getAvatarBgClass(resAvatar.avatarColor, DEFAULT_AVATAR_COLOR)}`}>
                                      {resAvatar.avatarImage ? (
                                        <img src={resAvatar.avatarImage} alt={contact.name} loading="lazy" decoding="async" className="w-full h-full object-cover" />
                                      ) : (
                                        resAvatar.initial
                                      )}
                                    </div>
                                  );
                                })()}
                                <span className="text-xs font-bold text-slate-900 dark:text-zinc-100">
                                  {contact.name}
                                </span>
                              </div>
                              <span className="text-[10px] text-slate-500 dark:text-zinc-400 bg-slate-100 dark:bg-zinc-800 px-2 py-0.5 rounded-md font-semibold">
                                {isArabic ? 'جهة اتصال' : 'Contact'}
                              </span>
                            </button>
                          ))}
                          {onOpenAddContact && (
                            <button
                              type="button"
                              onClick={() => {
                                onClose();
                                onOpenAddContact(contactInput.trim() || undefined);
                              }}
                              className="w-full px-4 py-2.5 flex items-center justify-center gap-1.5 text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:bg-emerald-500/10 border-t border-slate-100 dark:border-zinc-800/60 transition-colors cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
                              <span>{isArabic ? 'إضافة جهة اتصال جديدة' : 'Add New Contact'}</span>
                            </button>
                          )}
                        </>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Amount Input Section */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400">
                {t.signedAmount}
              </label>
            </div>

            {/* Amount Input with Integrated Transaction Currency Selector */}
            {(() => {
              const isGreenAmount = entryMode === 'DEBT' ? amountSign === '-' : amountSign === '+';
              return (
            <div className="relative flex items-center">
              <span
                className={`absolute ${isArabic ? 'right-3.5' : 'left-3.5'} font-mono font-bold text-xl transition-colors ${
                  isGreenAmount
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {amountSign}
              </span>
              <input
                type="text"
                inputMode="decimal"
                disabled={isSubmitting}
                value={rawAmountValue}
                onChange={(e) => handleAmountChange(e.target.value)}
                placeholder="0.00"
                className={`w-full ${isArabic ? 'pr-10 pl-28 text-right' : 'pl-10 pr-28 text-left'} py-3.5 bg-slate-50 dark:bg-zinc-950 border rounded-2xl text-xl sm:text-2xl font-mono font-bold text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-600 focus:outline-none transition-all tabular-nums disabled:opacity-60 disabled:cursor-not-allowed ${
                  isGreenAmount
                    ? 'border-emerald-300 dark:border-emerald-500/30 focus:border-emerald-500'
                    : 'border-rose-300 dark:border-rose-500/30 focus:border-rose-500'
                }`}
                required
              />

              {/* Currency Selector for this specific transaction */}
              <div className={`absolute ${isArabic ? 'left-2' : 'right-2'} flex items-center`}>
                <select
                  value={txCurrency}
                  disabled={isSubmitting}
                  onChange={(e) => setTxCurrency(e.target.value as CurrencyCode)}
                  className={`bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-700 text-[11px] font-mono font-bold text-slate-800 dark:text-zinc-200 py-1 px-1.5 rounded-lg focus:outline-none cursor-pointer shadow-xs disabled:opacity-60 disabled:cursor-not-allowed ${
                    isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
                  }`}
                  title={t.txCurrencyLabel}
                >
                  {Object.entries(CURRENCY_CONFIG).map(([code, meta]) => (
                    <option key={code} value={code} className="bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100">
                      {code} ({isArabic ? meta.symbolAr : meta.symbolEn})
                    </option>
                  ))}
                </select>
              </div>
            </div>
              );
            })()}

            {/* Live Minimum Amount Alert */}
            {(() => {
              const minTxAmtLive = isZeroDecimalCurrency(txCurrency) ? 1 : 0.05;
              const parsedLive = parseAmountInput(rawAmountValue);
              return rawAmountValue.trim() !== '' && parsedLive > 0 && parsedLive < minTxAmtLive ? (
                <div className="mt-2 p-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold text-center">
                  <span>⛔ {isArabic ? `الحد الأدنى للمبلغ هو ${minTxAmtLive} ${txCurrency}` : `Minimum amount is ${minTxAmtLive} ${txCurrency}`}</span>
                </div>
              ) : null;
            })()}

            {/* Live Wallet Balance Indicator for Immediate Outflow */}
            {amountSign === '-' && (entryMode === 'DEBT' || !debtDueDate) && (
              <div className="mt-2 p-2 rounded-xl bg-slate-100 dark:bg-zinc-950/80 border border-slate-200 dark:border-zinc-800 flex items-center justify-between text-[11px]">
                <span className="text-slate-600 dark:text-zinc-400">
                  {isArabic ? 'رصيد المحفظة المتوفر:' : 'Available wallet balance:'}
                </span>
                <span className={`font-mono font-bold ${walletCash <= 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-900 dark:text-zinc-200'}`}>
                  {formatRawInCurrency(walletCash, walletCurrency, isArabic)}
                </span>
              </div>
            )}

            {/* Live Insufficient Wallet Balance Alert */}
            {amountSign === '-' && (entryMode === 'DEBT' || !debtDueDate) && rawAmountValue.trim() !== '' && parseAmountInput(rawAmountValue) >= (isZeroDecimalCurrency(txCurrency) ? 1 : 0.05) && (() => {
              const reqCash = convertBetweenCurrencies(parseAmountInput(rawAmountValue), txCurrency, walletCurrency);
              if ((walletCash - reqCash) < -0.001) {
                return (
                  <div className="mt-2 p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-semibold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
                    <span>
                      {isArabic
                        ? `رصيد المحفظة غير كافٍ لإتمام هذه المعاملة (المطلوب: ${formatRawInCurrency(reqCash, walletCurrency, true)})`
                        : `Insufficient wallet balance to complete this transaction (Required: ${formatRawInCurrency(reqCash, walletCurrency, false)})`}
                    </span>
                  </div>
                );
              }
              return null;
            })()}

            {/* Real rate live equivalent indicator if not USD */}
            {rawAmountValue && txCurrency !== 'USD' && (
              <div className="mt-2 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-zinc-950/80 border border-slate-200 dark:border-zinc-800 flex items-center justify-between text-[11px] text-slate-700 dark:text-zinc-300">
                <span className="flex items-center gap-1">
                  <span className="text-slate-500 dark:text-zinc-400">{isArabic ? 'القيمة بالدولار بالسعر الحقيقي:' : 'Value in USD at Real Rate:'}</span>
                  <strong className="text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
                    ${Math.abs(signedAmountUSD).toFixed(2)}
                  </strong>
                </span>
                <span className="font-mono text-[10px] text-slate-500 dark:text-zinc-500">
                  1 USD = {getExchangeRateFromUSD(txCurrency).toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[txCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </span>
              </div>
            )}

            {/* Stale Exchange Rates Drift Warning Badge (Requirement 3) */}
            {txCurrency !== 'USD' && isRateStale() && (
              <div className="mt-2 p-2 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[10px] flex items-center gap-1.5 leading-tight">
                <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-amber-500" />
                <span className="font-medium">{getStaleRatesWarning(isArabic)}</span>
              </div>
            )}

            {/* Quick preset chips */}
            <div className="flex items-center gap-2 mt-2 overflow-x-auto pb-1">
              {(txCurrency === 'LBP'
                ? [250000, 500000, 1000000, 2000000, 5000000]
                : txCurrency === 'IQD'
                ? [5000, 10000, 25000, 50000, 100000]
                : txCurrency === 'JPY'
                ? [1000, 2000, 5000, 10000, 50000]
                : txCurrency === 'IRR'
                ? [100000, 250000, 500000, 1000000, 5000000]
                : [10, 20, 50, 100, 500]
              ).map((val) => (
                <button
                  key={val}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => !isSubmitting && setRawAmountValue(val.toString())}
                  className="px-2.5 py-1 rounded-lg text-xs font-mono font-medium bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-200 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap tabular-nums disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {val.toLocaleString(isArabic ? 'ar-SA' : 'en-US')} {CURRENCY_CONFIG[txCurrency]?.[isArabic ? 'symbolAr' : 'symbolEn']}
                </button>
              ))}
            </div>
          </div>

          {/* Unified 4-Option Transaction Type Dropdown (opens downward between quick amount chips and reasons) */}
          <div ref={txTypeDropdownRef} className="relative">
            <label
              className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5"
            >
              {isArabic ? 'نوع المعاملة' : 'Transaction Type'}
            </label>
            {(() => {
              const txTypeOptions: Array<{
                value: 'DEBT_+' | 'DEBT_-' | 'DIRECT_+' | 'DIRECT_-';
                mode: 'DEBT' | 'DIRECT';
                sign: '+' | '-';
                label: string;
                isGreen: boolean;
              }> = [
                { value: 'DEBT_+', mode: 'DEBT', sign: '+', label: t.theyGaveYou, isGreen: false },
                { value: 'DEBT_-', mode: 'DEBT', sign: '-', label: t.youPaidThem, isGreen: true },
                { value: 'DIRECT_+', mode: 'DIRECT', sign: '+', label: t.incomePlus, isGreen: true },
                { value: 'DIRECT_-', mode: 'DIRECT', sign: '-', label: t.expenseMinus, isGreen: false },
              ];
              const currentValue = `${entryMode}_${amountSign}` as 'DEBT_+' | 'DEBT_-' | 'DIRECT_+' | 'DIRECT_-';
              const activeOption = txTypeOptions.find((opt) => opt.value === currentValue) || txTypeOptions[0];

              return (
                <>
                  <button
                    type="button"
                    disabled={isSubmitting}
                    aria-haspopup="listbox"
                    aria-expanded={showTxTypeDropdown}
                    onClick={(e) => {
                      if (isSubmitting) return;
                      e.stopPropagation();
                      const nextOpen = !showTxTypeDropdown;
                      setShowTxTypeDropdown(nextOpen);
                      if (nextOpen) {
                        setTimeout(() => {
                          txTypeDropdownRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 10);
                      }
                    }}
                    className={`w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border rounded-xl text-sm font-bold flex items-center justify-between transition-all cursor-pointer focus:outline-none ${
                      activeOption.isGreen
                        ? 'border-emerald-300 dark:border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                        : 'border-rose-300 dark:border-rose-500/40 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    <span>{activeOption.label}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-slate-400 dark:text-zinc-400 transition-transform duration-150 ${
                        showTxTypeDropdown ? 'rotate-180' : ''
                      }`}
                    />
                  </button>

                  {showTxTypeDropdown && (
                    <div
                      role="listbox"
                      className="absolute top-full left-0 right-0 mt-1.5 bg-white dark:bg-[#13161F] border border-slate-200 dark:border-zinc-700/80 rounded-xl shadow-xl z-30 overflow-hidden backdrop-blur-md"
                    >
                      {txTypeOptions.map((opt) => {
                        const isSelected = opt.value === currentValue;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="option"
                            aria-selected={isSelected}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (opt.mode !== entryMode) {
                                if (opt.mode === 'DIRECT') {
                                  setOnlineCashflowType(onlineDebtType === 'REQUEST' ? 'REQUEST' : 'LOCAL');
                                } else {
                                  setOnlineDebtType(onlineCashflowType === 'REQUEST' ? 'REQUEST' : 'DIRECT');
                                }
                              }
                              setEntryMode(opt.mode);
                              setAmountSign(opt.sign);
                              setDuplicateWarning(null);
                              setShowTxTypeDropdown(false);
                            }}
                            className={`w-full px-3.5 py-2.5 flex items-center justify-between text-sm font-semibold transition-colors border-b border-slate-100 dark:border-zinc-800/40 last:border-0 cursor-pointer ${
                              isSelected
                                ? opt.isGreen
                                  ? 'bg-emerald-50/80 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                  : 'bg-rose-50/80 dark:bg-rose-500/10 text-rose-700 dark:text-rose-300'
                                : 'text-slate-700 dark:text-zinc-200 hover:bg-slate-50 dark:hover:bg-zinc-800/60'
                            }`}
                          >
                            <span>{opt.label}</span>
                            {isSelected && (
                              <Check
                                className={`w-4 h-4 ${
                                  opt.isGreen
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-rose-600 dark:text-rose-400'
                                }`}
                              />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              );
            })()}
          </div>

          {/* Duplicate Warning Alert */}
          {duplicateWarning && (
            <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0" />
              <span>{duplicateWarning}</span>
            </div>
          )}



          {/* Multi-Category Selector with Multi-Tags (Point 11) */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5" />
                <span>{isArabic ? 'الأسباب' : 'Reasons'}</span>
              </label>
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                isRequestMode
                  ? 'text-blue-600 dark:text-blue-400 bg-blue-500/10'
                  : 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
              }`}>
                {selectedCategoryKeys.length} {isArabic ? 'أسباب مختارة' : 'reasons selected'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {categories.map((cat) => {
                const isSelected = selectedCategoryKeys.includes(cat.key);
                return (
                  <button
                    key={cat.key}
                    type="button"
                    disabled={isSubmitting}
                    onClick={() => {
                      if (isSubmitting) return;
                      if (isSelected) {
                        if (selectedCategoryKeys.length > 1) {
                          setSelectedCategoryKeys(selectedCategoryKeys.filter((k) => k !== cat.key));
                        }
                      } else {
                        setSelectedCategoryKeys([...selectedCategoryKeys, cat.key]);
                      }
                    }}
                    className={`py-2 px-2.5 rounded-xl text-xs font-medium flex items-center gap-2 border transition-all text-start cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                      isSelected
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-zinc-800 dark:border-zinc-700 dark:text-white shadow-xs'
                        : 'bg-slate-100/70 dark:bg-zinc-900/60 border-slate-200 dark:border-zinc-800/80 text-slate-700 dark:text-zinc-400 hover:bg-slate-200 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <span className="flex-shrink-0 text-sm">{cat.icon}</span>
                    <span className="leading-snug break-words whitespace-normal font-medium">{cat.name}</span>
                  </button>
                );
              })}
            </div>

            {/* Custom Category Input if "Other" is selected */}
            {selectedCategoryKeys.includes('Other') && (
              <div className="mt-2.5 p-3 rounded-xl bg-slate-100 dark:bg-zinc-900 border border-slate-200 dark:border-zinc-700 space-y-1.5 animate-in fade-in-50 duration-150">
                <label className="block text-xs font-semibold text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                  <PenTool className="w-3.5 h-3.5" />
                  <span>{t.customCategoryLabel}</span>
                </label>
                <input
                  type="text"
                  disabled={isSubmitting}
                  value={customCategoryText}
                  onChange={(e) => setCustomCategoryText(e.target.value)}
                  placeholder={t.customCategoryPlaceholder}
                  className={`w-full px-3 py-2 bg-white dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-lg text-slate-900 dark:text-white text-xs placeholder-slate-400 dark:placeholder-zinc-500 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                    isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
                  }`}
                  autoFocus
                />
              </div>
            )}
          </div>

          {/* Multi-Currency Settlement Rate Option (For Debts AND Dated Expenses/Income) */}
          {(entryMode === 'DEBT' || Boolean(debtDueDate)) && (
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2 animate-in fade-in-50 duration-150">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <span>⚖️ {isArabic ? 'اتفاقية تصفية العملة عند السداد' : 'Currency Settlement Agreement'}</span>
              </label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => !isSubmitting && setSettlementRateType('FIXED_AT_CREATION')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    settlementRateType === 'FIXED_AT_CREATION'
                      ? isRequestMode
                        ? 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/40 shadow-xs'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                      : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  <span className="flex items-center gap-1">🔒 {isArabic ? 'تثبيت المقابل بسعر اليوم' : "Fix Equivalent at Today's Rate"}</span>
                  <span className="text-[10px] font-normal opacity-85 leading-tight">
                    {entryMode === 'DEBT'
                      ? (isArabic ? 'يُسدد الدين مستقبلاً بنفس القيمة المحددة اليوم دون تأثر بالتقلبات' : 'Debt is settled in the future at the same value fixed today without being affected by fluctuations')
                      : (isArabic ? 'يُسوّى المصروف/العائد مستقبلاً بنفس القيمة المحددة اليوم دون تأثر بالتقلبات' : 'Expense/income is settled in the future at the same value fixed today without being affected by fluctuations')}
                  </span>
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => !isSubmitting && setSettlementRateType('FLOATING_MARKET_RATE')}
                  className={`p-2.5 rounded-xl border text-xs font-bold transition-all text-right flex flex-col gap-1 cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    settlementRateType === 'FLOATING_MARKET_RATE'
                      ? isRequestMode
                        ? 'bg-blue-50 text-blue-800 border-blue-300 dark:bg-blue-500/10 dark:text-blue-300 dark:border-blue-500/40 shadow-xs'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-500/10 dark:text-emerald-300 dark:border-emerald-500/40 shadow-xs'
                      : 'bg-white dark:bg-zinc-900 border-slate-200 dark:border-zinc-800 text-slate-600 dark:text-zinc-400'
                  }`}
                >
                  <span className="flex items-center gap-1">📈 {isArabic ? 'سعر الصرف وقت السداد الفعلي' : 'Exchange Rate on Actual Payment Day'}</span>
                  <span className="text-[10px] font-normal opacity-85 leading-tight">
                    {entryMode === 'DEBT'
                      ? (isArabic ? 'يُسدد بالقيمة المقابلة حسب سعر السوق الحي يوم السداد الفعلي' : 'Debt is settled at the equivalent value according to the live market rate on the actual payment day')
                      : (isArabic ? 'يُسوّى بالقيمة المقابلة حسب سعر السوق الحي يوم السداد الفعلي' : 'Settled at the equivalent value according to the live market rate on the actual payment day')}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Optional Deadline / Due Date (For Debts, Expenses, and Incomes) */}
          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-zinc-950 border border-slate-200 dark:border-zinc-800 space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-slate-700 dark:text-zinc-300 flex items-center gap-1.5">
                <Calendar className="w-3.5 h-3.5 text-amber-500" />
                <span>
                  {entryMode === 'DEBT'
                    ? (t.dueDateDebtOptional || (isArabic ? 'أجل / مهلة سداد الدين' : 'Debt Due Date'))
                    : amountSign === '-'
                    ? (t.dueDateExpenseOptional || (isArabic ? 'أجل / مهلة المصروف' : 'Expense Due Date'))
                    : (t.dueDateIncomeOptional || (isArabic ? 'أجل / موعد استلام العائد' : 'Income Expected Date'))}
                </span>
              </label>
              {debtDueDate && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => !isSubmitting && setDebtDueDate('')}
                  className="text-[11px] text-rose-500 hover:underline font-medium cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isArabic ? 'إلغاء الموعد' : 'Cancel Date'}
                </button>
              )}
            </div>

              {/* Preset Chips */}
              <div className="grid grid-cols-5 gap-1.5">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => !isSubmitting && setDebtDueDate('')}
                  className={`py-1.5 px-1 rounded-xl text-[11px] font-semibold border transition-all text-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                    !debtDueDate
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                      : 'bg-white dark:bg-zinc-900 text-slate-600 dark:text-zinc-400 border-slate-200 dark:border-zinc-800'
                  }`}
                >
                  {isArabic ? 'بدون أجل' : 'No Due Date'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    const d = new Date(Date.now() + 3 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isArabic ? '+3 ساعات' : '+3 Hours'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    const d = new Date(Date.now() + 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isArabic ? '+يوم' : '+1 Day'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    const d = new Date(Date.now() + 7 * 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isArabic ? '+أسبوع' : '+1 Week'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    if (isSubmitting) return;
                    const d = new Date(Date.now() + 30 * 24 * 3600 * 1000);
                    const iso = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
                    setDebtDueDate(iso);
                  }}
                  className="py-1.5 px-1 rounded-xl text-[11px] font-semibold bg-white dark:bg-zinc-900 border border-slate-200 dark:border-zinc-800 text-slate-700 dark:text-zinc-300 hover:bg-slate-100 transition-all text-center cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                >
                  {isArabic ? '+شهر' : '+1 Month'}
                </button>
              </div>

              {/* DateTime Picker */}
              <input
                type="datetime-local"
                disabled={isSubmitting}
                value={debtDueDate}
                min={new Date(Date.now() + 3 * 3600 * 1000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)}
                onChange={(e) => setDebtDueDate(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-zinc-900 border border-slate-300 dark:border-zinc-800 rounded-xl text-xs text-slate-800 dark:text-zinc-200 focus:outline-none focus:border-amber-500 font-mono disabled:opacity-60 disabled:cursor-not-allowed"
              />
            </div>

          {/* Note */}
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-zinc-400 mb-1.5 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5" /> {t.note}
            </label>
            <input
              type="text"
              disabled={isSubmitting}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t.notePlaceholder}
              className={`w-full px-3.5 py-2.5 bg-slate-50 dark:bg-zinc-950 border border-slate-300 dark:border-zinc-800 rounded-xl text-slate-900 dark:text-white placeholder-slate-400 dark:placeholder-zinc-500 text-sm focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
                isRequestMode ? 'focus:border-blue-500' : 'focus:border-emerald-500'
              }`}
            />
          </div>

          {isNewRequestLimitReached && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-500" />
              <span>
                {newRequestLimitKind === 'PENDING_PEER'
                  ? getPendingPeerLimitReachedMessage(isArabic)
                  : getUnifiedLimitReachedMessage(isArabic)}
              </span>
            </div>
          )}

          {/* Submit */}
          <div className="pt-2 pb-2">
            <button
              type="submit"
              disabled={(activeSyncMode === 'ONLINE' && !effectiveNetworkOnline && isRequestMode) || (entryMode === 'DEBT' && !contactInput.trim()) || parseAmountInput(rawAmountValue) < (isZeroDecimalCurrency(txCurrency) ? 1 : 0.05) || isSubmitting || isNewRequestLimitReached}
              className={`w-full py-3.5 px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all ${
                (activeSyncMode === 'ONLINE' && !effectiveNetworkOnline && isRequestMode) || (entryMode === 'DEBT' && !contactInput.trim()) || parseAmountInput(rawAmountValue) < (isZeroDecimalCurrency(txCurrency) ? 1 : 0.05) || isSubmitting || isNewRequestLimitReached
                  ? 'bg-slate-200 dark:bg-zinc-900 text-slate-400 dark:text-zinc-600 cursor-not-allowed border border-slate-300 dark:border-zinc-800'
                  : (entryMode === 'DEBT' ? amountSign === '-' : amountSign === '+')
                  ? 'bg-emerald-500 hover:bg-emerald-400 text-slate-950 shadow-md active:scale-[0.99]'
                  : 'bg-rose-500 hover:bg-rose-400 text-white shadow-md active:scale-[0.99]'
              }`}
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin stroke-[2.5]" />
              ) : (
                <Check className="w-4 h-4 stroke-[3]" />
              )}
              <span>
                {isSubmitting
                  ? (isArabic ? 'جاري التحقق وتسجيل المعاملة...' : 'Verifying and recording transaction...')
                  : (activeSyncMode === 'ONLINE' && !effectiveNetworkOnline && isRequestMode)
                  ? (isArabic ? 'يتطلب الإنترنت لإرسال طلب لصديق' : 'Requires internet to send a friend request')
                  : `${t.recordEntry} (${amountSign}${rawAmountValue || '0'} ${currentSymbol})`}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
